# DellOS | NDR Rescue — Architecture

DellOS is a Next.js 15 App Router application (TypeScript, React 19, Tailwind CSS v4) that turns cash-on-delivery Non-Delivery Reports (NDRs) from the competition mock TMS into multilingual customer recovery conversations, safely executes confirmed write-backs, and gives operations staff visibility and human takeover.

Every diagram and contract below mirrors the implemented code in `src/`, `eval/`, and `tests/`.

---

## 1. Architectural Overview

- **Single runtime, multiple trust boundaries:** The operations console (`/`), simulated customer web chat (`/chat`), static judge showcase (`/showcase/[slug]`), exact evaluator hooks (`/api/eval/...`), and authenticated machine endpoints (`/api/cron/...`, `/api/tms/webhook`) all live inside one Next.js App Router deployment.
- **Deterministic conversation engine:** Incoming messages in English, Hinglish, Hindi (Devanagari), and Tamil (script) are parsed locally by rule-based intent/entity extraction (`src/lib/agent.ts`, `src/lib/reattempt-input.ts`, `src/lib/safety.ts`). There is **no runtime third-party LLM call path** (`llm_calls: 0`, `llm_fallback_configured: false`).
- **Fail-closed safety and reliability:** Business rules (IST date window, no Sundays, pincode serviceability, no forbidden promises, silent STOP precedence, human takeover pause, idempotent write-backs, lost-response reconciliation) are enforced in server code inside `src/lib/orchestrator.ts` and `src/lib/tms-client.ts`, never only in prompts or UI.
- **Pluggable durable persistence:** `src/lib/store.ts` chooses Upstash Redis REST (production serverless), Node 24 built-in `node:sqlite` (local persistence), or an in-memory map (tests / fallback). In production (`REQUIRE_SHARED_REDIS=true`, auto-enabled when `VERCEL=1`), missing or unreachable Redis fails closed with HTTP `503`.

---

## 2. System Context Diagram

```mermaid
flowchart LR
  Customer["Customer (Web Chat Simulation)"]
  Operator["Ops Agent / Judge (Browser)"]
  Grader["Automated Evaluator"]
  Scheduler["Upstash QStash Scheduler"]
  TMS["Competition Mock TMS API"]
  Redis["Upstash Redis REST / Local SQLite"]
  App["DellOS Next.js App"]

  Customer -->|"HTTPS + session cookie"| App
  Operator -->|"HTTPS + session cookie"| App
  Grader -->|"POST /api/eval/conversations*"| App
  Scheduler -->|"POST /api/cron/* (Bearer CRON_SECRET)"| App
  TMS -->|"POST /api/tms/webhook (x-webhook-secret)"| App
  App -->|"REST + Bearer key + Idempotency-Key"| TMS
  App -->|"CAS locks, rate limits, encrypted state"| Redis
```

---

## 3. UI Shell & Component Architecture Diagram

The console pairs a calm deep-navy sidebar (`#0f1f38`, `14.25rem` on `≥1024px` with labeled `OPERATIONS` and `WORKSPACE` groups) against a crisp light canvas (`#f4f6fa`). The desktop topbar displays a breadcrumb (`≥1360px`), search, and actions without repeating the sidebar logo; mobile keeps a single `DellOS` mark in the compact header and drawer. `Recovery activity`, `Operations brief`, `NDR reason distribution`, and `Cases by city` all share unified white hairline-bordered card surfaces and read exclusively from `operationalCases` (excluding `sandbox_example: true`).

```mermaid
flowchart TB
  subgraph UI["Frontend (App Router Pages & Components)"]
    Dash["Operations Console (src/app/page.tsx)"]
    Chat["Simulated Web Chat (src/app/chat/page.tsx)"]
    ShowcaseUI["Static Showcase (/showcase/[slug])"]
    Brief["OperationsBrief / RecoveryHero / ExceptionQueue"]
  end

  subgraph API["API Route Handlers (src/app/api/**)"]
    PublicAPI["/api/cases*, /api/metrics, /api/brands"]
    DemoAPI["/api/tms/sandbox-ndr, /api/tms/examples, /api/tms/poll"]
    EvalAPI["/api/eval/conversations, /[id]/messages"]
    MachineAPI["/api/cron/poll, /api/cron/reminders, /api/tms/webhook"]
    HealthAPI["/api/health"]
  end

  subgraph Core["Domain Core (src/lib/**)"]
    Orch["orchestrator.ts"]
    Agent["agent.ts + reattempt-input.ts"]
    Safety["safety.ts + address-protection.ts"]
    Policy["reminder-policy.ts + config.ts"]
    Session["demo-session.ts + auth.ts"]
    Metrics["metrics.ts + work-queue.ts + stages.ts"]
    Tms["tms-client.ts"]
    Store["store.ts"]
  end

  Dash --> PublicAPI
  Dash --> DemoAPI
  Dash --> Brief
  Chat --> PublicAPI
  ShowcaseUI -->|"static JSON only"| ShowcaseData["showcase-cases.json"]

  PublicAPI --> Session
  DemoAPI --> Session
  MachineAPI --> Session
  PublicAPI --> Orch
  PublicAPI --> Metrics
  DemoAPI --> Orch
  EvalAPI --> Orch
  MachineAPI --> Orch
  HealthAPI --> Store

  Orch --> Agent
  Orch --> Safety
  Orch --> Policy
  Orch --> Tms
  Orch --> Store
  Store --> Safety
```

---

## 4. Component Responsibilities

| Component | File(s) | Responsibility |
|---|---|---|
| Orchestrator | `src/lib/orchestrator.ts` | Intake deduplication, shipment/case lease acquisition, turn execution, pre-write validation, TMS write-back, reminder/handoff processing, takeover, operator messaging. |
| Conversation engine | `src/lib/agent.ts`, `src/lib/reattempt-input.ts` | Reason-specific openings, language detection (`en`, `hinglish`, `hi`, `ta`), date/slot/address/prepaid/RTO/refusal/dispute/ambiguity parsing, confirmation prompts. |
| Safety & PII | `src/lib/safety.ts`, `src/lib/address-protection.ts` | PII masking, forbidden-promise detection/replacement, IST date/slot/pincode validation, STOP detection, AES-256-GCM envelope for private address data. |
| TMS client | `src/lib/tms-client.ts` | Pagination, retries with jittered exponential backoff, `Retry-After` handling, atomic Redis Lua 30 req/min/key limiter, idempotent writes, lost-response reconciliation. |
| Persistence | `src/lib/store.ts` | Upstash Redis REST, `node:sqlite`, and `MemoryStore` adapters; leases, poll cursor, processed-event set, opted-out phone set, ephemeral tenant keys (24h TTL on Redis). |
| Auth & isolation | `src/lib/demo-session.ts`, `src/lib/auth.ts` | HttpOnly `dellos_demo_session` cookie scoping, cross-site check, public rate budgets, timing-safe `CRON_SECRET`/`WEBHOOK_SECRET` checks. |
| Metrics & queue | `src/lib/metrics.ts`, `src/lib/work-queue.ts`, `src/lib/stages.ts`, `src/lib/case-evidence.ts` | Operational KPIs (excluding `sandbox_example`), priority sorting, Active/History separation, overlapping recovery stages, neutral evidence labels. |
| Example & baseline systems | `src/lib/workspace-seed.ts`, `src/lib/sandbox-examples.ts`, `src/lib/showcase.ts`, `src/lib/showcase-cases.json` | Permanently checked-in 14-case read-only UI baseline (zero DB/TMS writes), isolated mock-TMS practice loader (`Explore Demo Cases`), and static reviewed showcase projections. |

---

## 5. Request and Event Data Flow

1. **Intake** arrives via authenticated cron polling (`/api/cron/poll`), authenticated webhook (`/api/tms/webhook`), browser polling (`/api/tms/poll`), sandbox creation (`/api/tms/sandbox-ndr`), opt-in demo loader (`/api/tms/examples`), or evaluator start (`/api/eval/conversations`).
2. `startConversationFromNdr` deduplicates by scoped `ndr_id` (except evaluator runs, which start independent conversations for the supplied key/AWB). It checks brand rules, local opt-out phone blocks, creates the case record, generates a localized opening message (unless blocked by STOP or started in `human_takeover`), persists the ephemeral TMS key, and saves the case (AES-256-GCM encrypted when `ADDRESS_DATA_KEY` is configured).
3. **Customer messages** acquire the tenant/shipment lease (`shipment:<keyHash>:<awb>` or `case:<conversation_id>`), reload the freshest case state, persist the reply, cancel pending reminder/handoff timers, enforce STOP before takeover or agent logic, propose or confirm structured actions, run hard server-side validation, execute TMS write-backs synchronously, and return sanitized projections (or exact `{ messages: [{ text }] }` for evaluator hooks).
4. **Ops console reads** return redacted projections only (`sanitizeCase`). Single-case owner reads decrypt message text for the owning session while still masking PII. Address review (`/api/cases/[id]/address-review`) returns the current pending proposal only to the owning session with `Cache-Control: private, no-store, max-age=0`.

---

## 6. NDR Recovery Lifecycle

1. `AWAITING_CUSTOMER` — Opening message sent in the effective brand language. One reminder scheduled unless `sandbox_example` or `opted_out`.
2. `REMINDER_SENT` — Fired once at `reminder_due_at` if no customer reply, no takeover, no STOP, and not a `sandbox_example`. Next deadline is `handoff_due_at`.
3. `HANDED_TO_OPS` — Fired once at `handoff_due_at` on continued silence.
4. `AWAITING_CONFIRMATION` — Agent proposed a structured action (`reattempt`, `address_update`, `prepaid`, `rto`) with a semantic `idempotency_key` (and `address_review_id` for addresses).
5. **Terminal / exception states:**
   - `RESOLVED_REATTEMPT`, `RESOLVED_ADDRESS`, `RESOLVED_PREPAID`, `RESOLVED_RTO` — TMS confirmed or reconciled. **Never treated as delivered.**
   - `ACTION_UNCERTAIN` — Write response lost and shipment read-back could not verify state.
   - `NEEDS_ATTENTION` — Validation rejection, courier-reason dispute, changed slot after confirmation, brand restriction, or human takeover.
   - `CLOSED_POLITELY` — Abuse/refusal closed without TMS write.
   - `OPTED_OUT` — Local block saved, reminders/handoffs cancelled, TMS opt-out attempted, zero outbound messages sent.

---

## 7. Database Entities and Relationships

DellOS stores JSON documents in Redis keys (or SQLite tables with matching logical entities). There is no external ORM or relational migration layer.

```mermaid
erDiagram
  CONVERSATION_CASE ||--o{ CHAT_MESSAGE : contains
  CONVERSATION_CASE ||--o{ TIMELINE_EVENT : logs
  CONVERSATION_CASE ||--o| PENDING_ACTION : proposes
  CONVERSATION_CASE ||--o| WRITE_OUTCOME : records
  CONVERSATION_CASE }o--|| BRAND_CONFIG : governed_by
  CONVERSATION_CASE ||--o| EPHEMERAL_KEY : uses
  CONVERSATION_CASE }o..o| OPT_OUT_PHONE : blocked_by

  CONVERSATION_CASE {
    string conversation_id PK
    string ndr_id
    string awb
    string demo_session_id
    string brand
    string reason_code
    string language
    string status
    bool opted_out
    bool human_takeover
    bool sandbox_example
    bool tms_action_confirmed
    string final_delivery_status
    string reminder_due_at
    string handoff_due_at
    string protected_address_data
    string source
  }

  CHAT_MESSAGE {
    string id PK
    string role
    string text
    string at
    string language
    bool simulated
  }

  TIMELINE_EVENT {
    string id PK
    string at
    string source
    string event
    string detail
    string status
  }

  PENDING_ACTION {
    string type
    string idempotency_key
    string address_review_id
    string summary_text
  }

  WRITE_OUTCOME {
    string action
    string status
    string idempotency_key
    bool reconciled
    int attempts
    string at
  }

  BRAND_CONFIG {
    string brand PK
    string tone
    string allowed_actions
    string languages
  }

  EPHEMERAL_KEY {
    string conversation_id PK
    string api_key
  }

  OPT_OUT_PHONE {
    string tenant_phone_hash PK
    string created_at
  }
```

Auxiliary coordination keys/tables: `job_locks` / `dellos:lock:*` (leases), `processed_events` / `dellos:events` (webhook dedupe & idempotent sandbox-create markers), `poll_pages` / `dellos:poll-page:*` (backfill cursor), `dellos:rl:*` & `dellos:rl:block:*` (shared 30 req/min/key limiter and `Retry-After` block), and `dellos:public-rate:*` (public endpoint write budgets).

---

## 8. Important API Contracts

See [docs/api-contracts.md](docs/api-contracts.md) for full request/response schemas.

Exact automated evaluator hooks (gated by `ENABLE_EVAL_HOOKS=true`, no browser cookie required):

- `POST /api/eval/conversations` — `{ "awb": "...", "tms_api_key": "..." }` → `{ "conversation_id": "...", "messages": [{ "text": "..." }] }`
- `POST /api/eval/conversations/{id}/messages` — `{ "text": "..." }` → `{ "messages": [{ "text": "..." }] }`

Key application routes: `/api/cases`, `/api/cases/[id]` (`GET`/`PATCH`), `/api/cases/[id]/chat` (`POST`), `/api/cases/[id]/address-review` (`GET`/`POST`), `/api/cases/[id]/reminder` (`POST`), `/api/metrics` (`GET`), `/api/brands` (`GET`/`PATCH`), `/api/tms/sandbox-ndr` (`POST`), `/api/tms/examples` (`POST`), `/api/tms/poll` (`POST`), `/api/tms/webhook` (`POST`), `/api/cron/poll` (`GET`/`POST`), `/api/cron/reminders` (`GET`/`POST`), `/api/health` (`GET`).

---

## 9. Authentication and Authorization

| Surface | Mechanism | Failure Behavior |
|---|---|---|
| Public console & chat | Random 24-byte hex token stored in HttpOnly, SameSite=Lax cookie (`dellos_demo_session`, 24h maxAge, `Secure` on HTTPS/Vercel). Server hashes token with SHA-256 to scope data. | Unowned case IDs return `404`. Cross-site writes return `403`. |
| Evaluator hooks | `ENABLE_EVAL_HOOKS=true` flag only (no login cookie required by spec). Message route enforces `evalOnly: true` (`source === 'eval'`). | Returns `403` when disabled; `404` for non-eval or unknown IDs. |
| Cron routes & server-key poll | `Authorization: Bearer <CRON_SECRET>` compared with `crypto.timingSafeEqual` (`safeTokenEqual`). | Returns `503` if `CRON_SECRET` missing; `401` if invalid. |
| Webhook route | `x-webhook-secret` compared with `crypto.timingSafeEqual`. | Returns `503` if `WEBHOOK_SECRET` missing; `401` if invalid. |
| Public write rate budgets | `limitPublicWrite` enforces per-IP and global caps (`sandbox-create`: 10/min/IP, 40/min global; `sandbox-examples`: 6/min/IP, 30/min global; `demo-poll`: 6/min/IP; `demo-chat`: 90/min/IP; `operator`: 60/min/IP; `demo-reminder`: 30/min/IP; `brand`: 30/min/IP). | Returns `429` with `Retry-After: 60` or `503` if required Redis is unavailable. |

---

## 10. Session Isolation

- Each browser receives an independent `demo_session_id` (SHA-256 of its cookie token).
- Cases, brand configurations, metrics, searches, and practice examples are scoped to that session via `scopedKey(id, demoSessionId)` and Redis per-session sets (`dellos:cases:<sessionId>`) or SQLite `json_extract`.
- `sandbox_example: true` cases are additionally excluded from `computeMetrics` (`src/lib/metrics.ts`) and `getReminderAction` / `processAllDueReminders` (`src/lib/reminder-policy.ts`, `src/lib/orchestrator.ts`) so isolated demos never pollute operational KPIs or automated sweeps.
- Static showcase slugs (`/showcase/reattempt`, `/showcase/prepaid`, `/showcase/rto`) are read from `src/lib/showcase-cases.json` and cannot address `/api/cases/{id}`.
- The 14-case read-only UI baseline (`src/lib/workspace-seed.ts`, IDs prefixed `seed_`) is rendered client-side only when a session has zero real non-example operational cases (`liveOperationalCases.length === 0`). It never writes to Redis/SQLite, never enters `/api/cases` or `/api/metrics`, never fires scheduler/TMS calls, and never mixes with `sandbox_example: true` demo cases. Once a visitor creates a live operational case, their real session cases and `/api/metrics` replace the baseline in KPIs and charts.

---

## 11. Conversation Engine and Policy Engine

- `detectLanguage` identifies Tamil Unicode (`\u0B80-\u0BFF`), Devanagari (`\u0900-\u097F`), Hinglish keywords, or English. `selectBrandLanguage` restricts outbound openings, replies, and reminders to the brand's allowed languages while keeping inbound intent parsing and STOP detection multilingual.
- `buildOpeningMessage` tailors greeting tone (`friendly`, `formal`, `concise`) and reason-specific copy for all 5 NDR codes (`CUSTOMER_NOT_REACHABLE`, `FUTURE_DELIVERY_REQUESTED`, `ADDRESS_ISSUE`, `COD_NOT_READY`, `CUSTOMER_REFUSED`).
- `extractReattemptDate` / `extractReattemptSlot` normalize ISO dates, Indian `DD-MM-YY` / `DD/MM/YYYY`, Devanagari/Tamil numerals, relative phrases (`kal`, `parso`, `tomorrow`), ordinals, and clock times (explicitly stating no exact arrival time is promised).
- Policy guards run before every write: date window (today..+3d IST, no Sundays), valid slot (`morning`/`afternoon`/`evening`), 6-digit pincode format + live TMS serviceability lookup, brand `allowed_actions`, stale proposal key comparison (`observedActionKey !== action.idempotency_key`), address review revision check, and prior-uncertain-write hold.
- Abusive/refusal turns close politely without writes. Courier-reason disputes route neutrally to `NEEDS_ATTENTION` without labelling courier reports fraudulent. Repeat same-slot reschedule requests verify live TMS state and prevent duplicate POSTs; changed-slot requests after confirmation route to ops (`NEEDS_ATTENTION`) rather than booking conflicting trips.

---

## 12. TMS Integration

`TmsClient` (`src/lib/tms-client.ts`) targets `TMS_BASE_URL` (default `https://d2fx6o52qv8n2b.cloudfront.net`):

- `GET /v1/ndr?status=open&page=N&per_page=M` — cursor pagination (`next_page` validated strictly increasing integer or `null`).
- `GET /v1/ndr?awb=...` — evaluator lookup.
- `GET /v1/shipments/{awb}` — preflight booking check, lost-response reconciliation, and payment-mode follow-up.
- `GET /v1/pincodes/{pincode}` — live serviceability check before address confirmation/write.
- `POST /v1/shipments/{awb}/reattempt`, `/address`, `/payment-mode`, `/rto`, `/opt-out` — all carry `Idempotency-Key`.
- `POST /v1/sandbox/tenants` and `POST /v1/sandbox/ndr` — disposable tenant/case creation.
- Retries up to `maxRetries` (default 4) with jittered exponential backoff on network errors, timeouts, `429` (honoring `Retry-After`), and `5xx`. Definitive `4xx` responses (other than `429`) fail fast without retry. Requests are bounded by a per-case deadline (35s in chat/eval, 30s in poll).

---

## 13. Idempotency and Lost-Response Recovery

### Customer confirmation → TMS write-back sequence

```mermaid
sequenceDiagram
  actor Customer
  participant API as Route Handler
  participant Orch as Orchestrator
  participant Store as Redis / SQLite
  participant TMS as Mock TMS API

  Customer->>API: POST message ("Yes, correct")
  API->>Orch: handleCustomerMessage(id, text)
  Orch->>Store: acquireLock("shipment:<keyHash>:<awb>", 180s)
  Store-->>Orch: lease token
  Orch->>Store: getCase(id) (fresh reload)
  Orch->>Orch: verify STOP, takeover, stale key, date/slot/pincode rules
  Orch->>TMS: POST /v1/shipments/{awb}/reattempt + Idempotency-Key
  TMS-->>Orch: 200 OK (shipment JSON)
  Orch->>Orch: verify returned awb + requested state match
  Orch->>Store: saveCase(c) (TMS_WRITE_CONFIRMED)
  Orch->>Store: releaseLock(token)
  Orch-->>API: updated case + reply messages
  API-->>Customer: JSON response
```

### Lost-response reconciliation sequence

```mermaid
sequenceDiagram
  participant Orch as Orchestrator
  participant Client as TmsClient
  participant TMS as Mock TMS API
  participant Store as Redis / SQLite

  Orch->>Client: scheduleReattempt(awb, payload, idempotencyKey)
  Client->>TMS: POST /reattempt (Idempotency-Key: K)
  Note over TMS: Server commits booking, response drops
  TMS--xClient: ECONNRESET / Timeout / 5xx
  Client->>TMS: GET /v1/shipments/{awb}
  alt State matches requested change
    TMS-->>Client: 200 (status=REATTEMPT_SCHEDULED, matching date/slot)
    Client-->>Orch: outcome="confirmed", reconciled=true
    Orch->>Store: saveCase (TMS_WRITE_RECONCILED_CONFIRMED)
  else State does not match
    TMS-->>Client: 200 (old state)
    Client->>TMS: Retry POST /reattempt (same Idempotency-Key: K)
  else Still unverified after retries
    TMS--xClient: 5xx / timeout
    Client-->>Orch: outcome="uncertain"
    Orch->>Store: saveCase (status=ACTION_UNCERTAIN, no false success)
  end
```

A `2xx` response only confirms an action when `data.awb === awb` and the action-specific predicate matches (`REATTEMPT_SCHEDULED` with exact date+slot, all 4 address fields matching, `PREPAID_PENDING`/`PREPAID`, `RTO_CONFIRMED`, or `opted_out === true`).

---

## 14. Redis Coordination and Rate Limiting

- **Shared 30 req/min/key budget:** Atomic Redis Lua script checks `dellos:rl:block:<keyHash>` (`PTTL` for active `Retry-After` pauses) and increments `dellos:rl:<keyHash>` with a 60s `PEXPIRE`. Invalid Redis responses fail closed rather than granting quota.
- **Distributed leases:** `acquireLock` uses `SET dellos:lock:<name> <token> NX EX <ttl>`. `releaseLock` uses a Lua compare-and-delete script so an expired holder cannot delete another worker's lock. SQLite mirrors this with conditional `INSERT ... ON CONFLICT DO UPDATE ... WHERE expires <= ?`.
- **Fail-closed production behavior:** When `REQUIRE_SHARED_REDIS=true` (default on Vercel), absence or failure of Redis raises `TmsApiError` HTTP `503` (`RATE_LIMITER_UNAVAILABLE`) instead of falling back to an unsafe per-instance memory limiter.

---

## 15. Scheduler and Webhook Lifecycle

```mermaid
flowchart TD
  CronPoll["QStash: POST /api/cron/poll (*/5 * * * *)"] --> AuthPoll{"CRON_SECRET valid?"}
  AuthPoll -->|No| Deny["401 / 503"]
  AuthPoll -->|Yes| LockPoll{"acquireLock(cron:poll)"}
  LockPoll -->|Busy| SkipPoll["200 skipped_overlap:true"]
  LockPoll -->|Acquired| Poll["Refresh page 1 + advance backfill cursor (max 3 pages x 50)"]
  Poll --> Checkpoint["Checkpoint poll_page only after batch settles"]
  Checkpoint --> Intake["startConversationFromNdr (dedupe by ndr_id)"]

  Webhook["TMS: POST /api/tms/webhook"] --> AuthWH{"WEBHOOK_SECRET valid?"}
  AuthWH -->|No| Deny
  AuthWH -->|Yes| Dedupe{"webhook:ndr:<id> seen?"}
  Dedupe -->|Yes| DupOK["200 deduplicated:true"]
  Dedupe -->|No| Intake

  CronRem["QStash: POST /api/cron/reminders (every 10m)"] --> LockRem{"acquireLock(cron:reminders)"}
  LockRem -->|Acquired| Sweep["Filter: !sandbox_example && due"]
  Sweep --> CheckCase{"Under case lock: opted_out / takeover / replied?"}
  CheckCase -->|Yes| Skip["Skip (no outbound message)"]
  CheckCase -->|No, reminder not sent| SendRem["Send 1/1 reminder, set handoff_due_at"]
  CheckCase -->|No, reminder already sent| Handoff["Set HANDED_TO_OPS"]
```

- Polling runs **even when webhooks are enabled**, because the mock TMS notes webhooks can drop events.
- At most 3 pages of 50 NDRs are fetched per poll cycle; page 1 refreshes recent arrivals while the cursor advances through the backlog and wraps back to page 1. Failed batches settle all in-flight promises before releasing the lock and do not advance the cursor past an incomplete page.

---

## 16. Reminder and Handoff Policy

Configured via `REMINDER_DELAY_MINUTES` (default `20`) and `OPS_HANDOFF_DELAY_MINUTES` (default `20`). `getReminderAction` (`src/lib/reminder-policy.ts`) is the single authoritative gate shared by the scheduler sweep, the manual reminder route, and the UI countdown:

1. `opted_out` → skip (`opted_out`)
2. `tms_action_confirmed`, `final_delivery_status`, `RESOLVED_*`, `CLOSED_POLITELY`, `HANDED_TO_OPS` → skip
3. `human_takeover` → skip (`human_takeover`)
4. `sandbox_example` → skip (`sandbox_example`)
5. Any customer message exists → skip (`customer_replied`)
6. `dueAt` missing or in the future → skip (`reminder_not_due` / `handoff_not_due`)
7. `reminder_sent === false` → send the single allowed reminder (`1/1`) and set `handoff_due_at`
8. `reminder_sent === true` → transition to `HANDED_TO_OPS`

---

## 17. STOP Enforcement

- Follows the stricter **client brief** rule ("customers who say STOP must not be messaged again"): **zero outbound messages** are sent on or after STOP (no confirmation text).
- Runs **before** human takeover checks and agent decision logic.
- Order of operations inside the case lock:
  1. Persist `opted_out = true`, `status = 'OPTED_OUT'`, clear `pending_action`, `draft_address`, `reminder_due_at`, `handoff_due_at`.
  2. Persist tenant-scoped phone hash block (`stopKey(phone, tenant)`) in durable storage.
  3. Save case state **before** calling `POST /v1/shipments/{awb}/opt-out` so the local block survives even if TMS fails.
  4. Return `[]` (zero outbound messages).
- Repeat STOP messages, future customer turns, scheduled reminders/handoffs, operator manual sends, and new NDRs for the same phone within the tenant are all blocked.
- Avoids false positives on abusive phrasing (e.g., `"stop wasting my time"` routes to `CLOSED_POLITELY` rather than `OPTED_OUT`).

---

## 18. PII Protection and Encrypted Address Review

- **Masking:** `maskPhone`, `maskAddress`, `maskPiiInText`, and `safeLog` strip phone numbers, emails, pincodes, bearer tokens, and free-text street patterns (English, Hindi, Tamil) from logs and API projections. `sanitizeCase` removes `customer_phone_raw`, `eval_tms_api_key_ref`, `demo_session_id`, `protected_address_data`, `address_data_unreadable`, and `courier_remark`.
- **Encryption at rest:** When `ADDRESS_DATA_KEY` (32-byte base64) is set, `encodeCase` seals `address`, `draft_address`, pending `address_update` payload, full message texts, and `courier_remark` with AES-256-GCM using a fresh 12-byte nonce and associated data `[ 'dellos-address', 'v1', conversation_id, demo_session_id ]`.
- **Owner-only review:** `GET /api/cases/[id]/address-review` decrypts and returns only the current pending proposal to the owning browser session with `Cache-Control: private, no-store, max-age=0` and `Vary: Cookie`. Browser confirmations submit `address_revision`; mismatches return `409`.
- **Fail-closed when key missing:** Address corrections and private address reviews fail closed with `503` while unrelated actions and STOP remain operational. Existing ciphertext is never overwritten when unreadable.
- **Known limits:** Phone numbers needed for local STOP matching remain in server-side case records (never returned over HTTP), customer names and cities remain visible in the owning sandbox session, and the mock TMS retains addresses submitted to its write endpoint.

---

## 19. Failure Handling

| Failure | Behavior |
|---|---|
| TMS `5xx` / timeout / dropped write | Reconcile via `GET /v1/shipments/{awb}`, retry with identical `Idempotency-Key`, else mark `ACTION_UNCERTAIN` and escalate to ops (never claim success). |
| TMS `429` | Share `Retry-After` block via Redis `dellos:rl:block:<keyHash>`; retry within deadline budget. |
| TMS `4xx` (non-429) | Fail fast, mark `NEEDS_ATTENTION`, never invent success. |
| Missing/invalid `ADDRESS_DATA_KEY` | Preserve ciphertext, cancel reminders on reply, fail address review/writes closed (`503`), keep STOP working. |
| Concurrent duplicate confirmation | Serialized by storage lease; second request sees confirmed state or stale `observedActionKey` and sends zero duplicate POSTs. |
| Redis unavailable in production | Fail closed with HTTP `503` on protected writes and TMS limiter checks. |
| Sandbox tenant/case creation drop | Session-scoped request ID + `processed_events` guard prevents silent repeat `POST /v1/sandbox/ndr`; UI offers retry/check. |

---

## 20. Deployment Topology

```mermaid
flowchart LR
  Users["Judges / Operators / Evaluator"] --> Edge["Vercel Edge / HTTPS"]
  Edge --> Fn["Next.js 15 Serverless Functions (Node runtime)"]
  QStash["Upstash QStash (UTC schedules)"] -->|"Bearer CRON_SECRET"| Edge
  Fn --> Upstash["Upstash Redis REST (State, Locks, Rate Limit)"]
  Fn --> MockTMS["Competition Mock TMS (CloudFront API)"]
```

- Hosted on Vercel using the existing project (`vercel.json` keeps platform defaults; no Hobby daily cron is relied upon because daily frequency cannot satisfy the 20m/20m reminder-handoff cadence).
- External scheduling uses Upstash QStash (recommended: `/api/cron/poll` every 5 min and `/api/cron/reminders` every 10 min, offset by 2 min — 432 deliveries/day, within QStash Free's 1,000/day budget). See [docs/deployment.md](docs/deployment.md).

---

## 21. Architectural Trade-Offs

| Choice | Benefit | Trade-off |
|---|---|---|
| Deterministic rules over LLM | Zero hallucinations, zero token spend (₹0.00), deterministic tests, no PII leaves server for inference. | Less flexible on unusual/unseen phrasing; escalates ambiguity instead of guessing. |
| Strict silent STOP | Fully satisfies client brief ("must not be messaged again"). | Conflicts with 15 pilot fixtures expecting one confirmation message. |
| Upstash Redis REST + `node:sqlite` | Zero external DB driver deps; serverless-safe across Vercel instances; easy local setup. | No ad-hoc SQL reporting over production Redis; key scans use session sets. |
| Fixed-window Lua rate limiter | Atomic, cross-instance, zero external deps. | Boundary bursts can briefly cluster across window rollover (standard fixed-window trade-off). |
| Separate static showcase + UI baseline + opt-in demo loader | First-time visitors immediately see a realistic 14-case dashboard, instant read-only TMS proof, and safe interactive mock-TMS demos without polluting live KPIs, Redis, or scheduler sweeps. | Baseline records are read-only synthetic snapshots; showcase captures are historical rather than live TMS reads. |

---

## 22. Known Limitations and Scaling Considerations

- **No final POD / delivery feed:** Mock TMS never emits final delivery outcomes, so `rescued_pct`, `rto_rate_pct`, and `cost_per_rescued_inr` remain honestly `null` / Unavailable.
- **No real WhatsApp or payment settlement:** Chat is a labeled web simulation and prepaid links are simulated (`PREPAID_PENDING` only).
- **No outbound voice calling:** Telephony bonus is intentionally unimplemented.
- **Batch caps:** `processAllDueReminders` processes up to 100 due cases per sweep; `pollTmsOpenNdrs` processes up to 3 pages × 50 per scheduled run (2,000-case backlog takes ~20 cycles at 5–10 min intervals).
- **Lease expiry:** Leases expire after 180s (callers wait up to 9s). Runtime stalls beyond 180s or mutations performed outside DellOS fall outside single-lease guarantees.
- **Single-region / small-team scale:** Redis `SMEMBERS` + `MGET` in chunks of 100 is well-suited for thousands of pilot cases; for 100k+ active shipments, move case indexes and timeline logs to Postgres with cursor pagination and an async job queue.
