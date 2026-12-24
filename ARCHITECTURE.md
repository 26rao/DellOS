# DellOS | NDR Rescue — Architecture

## System Diagram

```mermaid
flowchart LR
  subgraph TMS["Dellivery Mock TMS Sandbox"]
    FEED["GET /v1/ndr (paginated, 50/page)"]
    WH["POST webhook ndr.created"]
    PIN["GET /v1/pincodes/{pin}"]
    SHIP["GET /v1/shipments/{awb}"]
    WRITES["POST reattempt / address / payment-mode / rto / opt-out"]
  end

  subgraph APP["DellOS | NDR Rescue (Next.js App Router)"]
    CLIENT["TmsClient\n30 req/min/key limiter\nRetry+Backoff + Retry-After\nIdempotency-Key + Lost-write reconcile"]
    ORCH["Orchestrator\nEvent dedupe (ndr_id)\n1-reminder scheduler\nHuman takeover pause"]
    AGENT["Multilingual Agent\nEN / Hinglish / HI / TA\nValidation & Confirmation\nOptional PII-masked LLM fallback"]
    SAFE["Global Safety Guardrails\nSTOP block + PII masker\nForbidden-promise filter\nIST date/slot & pincode check"]
    STORE[("Pluggable Store\nUpstash Redis REST (prod)\nLocal SQLite node:sqlite (dev/test)")]
    EVAL["Exact Eval Hooks\nPOST /api/eval/conversations\nPOST /api/eval/conversations/{id}/messages"]
    UI["Ops Console (/)\nLive queue, filters, timeline,\ntakeover, metrics, brand config"]
    CHAT["WhatsApp-style Web Chat (/chat)\nClearly labeled simulation"]
  end

  FEED --> CLIENT
  WH --> ORCH
  CLIENT <--> ORCH
  ORCH <--> AGENT
  AGENT <--> SAFE
  ORCH <--> STORE
  ORCH --> PIN
  CLIENT <--> WRITES
  CLIENT <--> SHIP
  EVAL --> ORCH
  UI <--> ORCH
  CHAT <--> ORCH
```

## Core Data Model (`ConversationCase`)
Stored in either **Upstash Redis REST** (for durable cross-instance state on Vercel serverless) or **local SQLite (`node:sqlite`, built into Node 24)** for local dev, tests, and single-container hosting.

| Field Group | Key Fields | Purpose |
|---|---|---|
| Identity & Shipment | `conversation_id`, `ndr_id` (unique dedupe key), `awb`, `brand`, `reason_code`, `attempt_no`, `cod_amount`, `address`, `items` | Links conversation cleanly to TMS NDR and shipment. |
| Privacy | `customer_phone_masked` (returned to UI/API), `customer_phone_raw` (never exposed or sent to LLM/logs) | Satisfies Legal requirement: zero customer phone numbers/addresses in AI logs or public responses. |
| State & Control | `status`, `language`, `opted_out`, `human_takeover`, `takeover_by`, `pending_action`, `draft_address` | Explicit state machine; confirmation required before any TMS write-back. |
| Reminders & SLA | `sla_due_at`, `reminder_sent`, `reminder_due_at`, `handoff_due_at` | Enforces 30-min outreach SLA indicator and max-1-reminder → ops handoff rule. |
| Reliability | `last_write_outcome` (`confirmed` / `failed_definitive` / `uncertain` + `reconciled` + `idempotency_key`), `tms_action_confirmed` | Distinguishes verified TMS writes from lost/uncertain responses and prevents double bookings. |
| Honest Metrics | `final_delivery_status` (`null` unless POD feed arrives), `llm_calls`, `llm_tokens_in/out`, `estimated_cost_inr` | Separates TMS-confirmed actions from actual rescued deliveries; tracks ₹ cost honestly. |
| Audit | `messages[]`, `timeline[]` | Full per-shipment event log of TMS calls, retries, reconciliations, safety blocks, and operator actions. |

## Key Engineering Decisions & Trade-offs

### 1. Shared 30 req/min/key Rate Limiter + Retry/Backoff
- **Decision:** Atomic **Upstash Redis REST Lua `EVAL`** rate limiter keyed by SHA-256 hash of the TMS API key (`dellos:rl:{keyHash}` + shared `Retry-After` block key `dellos:rl:block:{keyHash}`), enforcing 30 req/60s across serverless instances with zero external deps. Falls back to a serialized `globalThis` sliding-window queue when Redis env vars are absent or transiently unreachable. Honors `429 Retry-After` and retries `5xx` with exponential backoff + jitter.
- **Trade-off:** Uses a fixed 60s Redis window (`INCR` + `PEXPIRE`) for atomicity in one round-trip; a true sliding-window sorted set would smooth boundary bursts further at slightly higher Redis cost.

### 2. Idempotent Write-Backs, Repeat-Reschedule Guard & Lost-Write Reconciliation
- **Decision:** Every write sends a deterministic `Idempotency-Key` (`dellos-{action}-{awb}-{sha256}`). On any network error, timeout, or `5xx`, the client **queries `GET /v1/shipments/{awb}` first** before retrying.
  - If the shipment already matches our intended state → return `outcome: "confirmed", reconciled: true` (zero duplicate writes).
  - If retries exhaust without confirmation → mark case `ACTION_UNCERTAIN` and surface in the Ops Console "Needs Attention" queue. Never silently report success.
  - **Post-confirmation repeat reschedules:** Once `tms_next_attempt` exists, a repeat request for the **same** date+slot verifies `GET /v1/shipments/{awb}` before stating *"existing booking retained"* (0 duplicate `POST`s). A request for a **different** date/slot or a mismatched live TMS booking hands off to ops (`NEEDS_ATTENTION`) without overwriting.
  - **Customer-facing copy:** Plain language without internal jargon (`"TMS"`) across EN/Hinglish/HI/TA; technical details stay in the Ops Console.

### 3. Deterministic Multilingual Engine + Optional PII-Masked LLM Fallback
- **Decision:** Core extraction & response generation for English, Hinglish, Hindi Devanagari, and Tamil script runs deterministically in application code, enforcing strict rules (date range, Sunday block, slot validation, pincode rejection, confirmation turn, forbidden promises, STOP opt-out). An optional LLM adapter (`GEMINI_API_KEY` or `OPENAI_API_KEY`) only runs on unresolved/unclear turns and **always masks PII (`maskPiiInText`)** before calling the provider.
- **Why:** Reproducible accuracy, zero hallucinated promises, instant latency, and **₹0.00/message LLM token cost** by default — comfortably under Ritu's ₹10/rescued-shipment ceiling.
- **Trade-off:** Highly unusual/idiomatic free text benefits from enabling the optional LLM fallback.

### 4. Global Safety Enforced in Application Code
- **PII masking:** Phones, emails, 6-digit pincodes, street addresses, and Bearer keys are redacted in logs and LLM prompts (verified via fetch-intercept test). `sanitizeCase` strips `customer_phone_raw`, `eval_tms_api_key_ref`, and redacts `address.line1` / `landmark` (plus `draft_address` and `pending_action` street fields) in all `/api/cases/**` HTTP responses. *(Residual demo risk: `messages[]` remain unmasked so Ops Console operators can read the simulated chat; production must add SSO/RBAC and avoid real PII in open demos.)*
- **Timing-safe machine auth & serialization:** `/api/cron/poll`, `/api/cron/reminders`, and `/api/tms/webhook` validate secrets using `crypto.timingSafeEqual` (`isCronAuthorized` / `safeTokenEqual`). In-process per-conversation queueing serializes concurrent turns on one isolate, while deterministic semantic `Idempotency-Key` protects against cross-isolate duplicate writes.
- **Forbidden promises:** Both bot replies and manual operator replies pass through `enforceNoForbiddenPromises` blocking affirmative refund/discount/cashback/free-delivery promises across EN/Hinglish/HI/TA while allowing polite refusals.
- **STOP policy conflict (explicitly documented):**
  - Client brief: *"Customers who say STOP must not be messaged again."*
  - Sample dataset (15 `opt_out` cases): *"confirm opt-out once, send nothing more."*
  - **Chosen policy:** Follow the stricter client brief (**0 outbound messages after STOP**, immediate local phone-hash block, cancel queued reminders, call TMS `POST /v1/shipments/{awb}/opt-out`, preserving local block even if TMS fails). Controlled via `OPT_OUT_SEND_CONFIRMATION` (default `false`).

### 5. Poll Even When Webhooks Exist
- Exposes `POST /api/tms/webhook` (deduped by `ndr_id` and `webhook:ndr:{ndr_id}`) AND `POST /api/tms/poll` (paginated `GET /v1/ndr?status=open&per_page=50`), because Karan explicitly flagged that webhooks drop events.

### 6. Honest Metrics
- Never conflates `REATTEMPT_SCHEDULED` with `DELIVERED`.
- `rescued_pct` and `rto_rate_pct` return `null` (`"Unavailable"` in UI) when no shipment has `final_delivery_status`.

## Environment Variables
See [.env.example](./.env.example). Never commit `.env` files or API keys.

| Variable | Required | Purpose |
|---|---|---|
| `TMS_BASE_URL` | Yes | Sandbox base URL (`https://d2fx6o52qv8n2b.cloudfront.net`) |
| `TMS_API_KEY` | Optional | Default sandbox tenant key for Ops Console polling (eval hook always uses the request's `tms_api_key`) |
| `ENABLE_EVAL_HOOKS` | Prod eval | Set `true` to enable exact `/api/eval/conversations` endpoints |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Recommended on Vercel | Durable cross-instance state |
| `REMINDER_DELAY_MINUTES` | Optional | Default `20` (1 reminder max before ops handoff) |
| `OPS_HANDOFF_DELAY_MINUTES` | Optional | Default `20` after reminder with no reply |
| `OPT_OUT_SEND_CONFIRMATION` | Optional | Strict default `false` (0 messages after STOP) |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` | Optional | Enables PII-masked LLM fallback for unclear messages |
| `WEBHOOK_SECRET` / `CRON_SECRET` | Required on Vercel | Secures webhook, polling/reminder cron endpoints, and server-key `POST /api/tms/poll` (fail closed `503`/`401`). |
| *(Ops Console access)* | Open sandbox demo | `OPS_ACCESS_TOKEN` blocker removed so judges access `/` and `/chat` without credentials (clearly labeled Sandbox Demo; add SSO/RBAC before real customer PII). |
