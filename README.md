# DellOS | NDR Rescue

Multilingual AI NDR (Non-Delivery Report) rescue agent, reliable TMS integration, WhatsApp-style web chat simulation, and Operations Console built for the **India AI Open — Dellivery NDR Rescue** hackathon (Round 2, FDE Build).

> **Deployment & Persistence Note:** Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` on serverless deployments (such as Vercel) for durable cross-instance state. Without them, local development uses Node 24's built-in `node:sqlite` (`./data/dellos.db`) or an in-memory fallback.

---

## Live Status & Repository

- **Repository:** https://github.com/26rao/DellOS (public, created `2026-12-21T14:22:33Z`)
- **Live deployment:** Pending verification (see [Deployment](#deployment) below)
- **Discovery note:** [docs/discovery.md](./docs/discovery.md)
- **Architecture & trade-offs:** [ARCHITECTURE.md](./ARCHITECTURE.md)
- **Session progress tracker:** [docs/PROGRESS.md](./docs/PROGRESS.md)

---

## Feature Status

### Mandatory Requirements
| Area | Status | Notes |
|---|---|---|
| **M1 Discovery note** | Implemented | [docs/discovery.md](./docs/discovery.md) (≤ 2 pages): users, workflow, measurable goals, scope/non-scope, risks, STOP policy conflict. |
| **M2 TMS integration** | Implemented & tested | Shared per-API-key 30 req/min sliding-window limiter, `429 Retry-After` + `5xx` exponential backoff, pagination (`per_page=50`), `ndr_id` event dedupe, deterministic `Idempotency-Key`, lost-write reconciliation via `GET /v1/shipments/{awb}`, uncertain writes marked `ACTION_UNCERTAIN` (never falsely confirmed). Polling (`POST /api/tms/poll`) runs alongside webhooks (`POST /api/tms/webhook`). |
| **M3 Multilingual agent** | Implemented & evaluated | Supports English, Hinglish, Hindi (Devanagari), and Tamil script for all 5 NDR reason codes. Collects & confirms structured outcomes (`reattempt`, `address_update`, `prepaid`, `rto`), validates IST dates (today..+3 days, no Sundays), slots (`morning\|afternoon\|evening`), and pincode serviceability (`GET /v1/pincodes/{pin}`). Handles unclear, abusive, off-topic, refusal, and max-1 no-reply reminder before ops handoff. |
| **M4 Write-back & timeline** | Implemented & tested | All write-backs update the TMS sandbox and append structured events (calls, retries, reconciliations, safety blocks, operator actions) to the per-shipment timeline. |
| **M5 Ops Console (`/`)** | Implemented | Live case queue with filters & "Needs Attention" view, SLA countdown, split-pane chat/timeline/details view, human takeover (pauses automation), manual operator composer (still promise-filtered), and honest metrics (`contacted`, `resolved`, `rescued %`, `time to resolve`). |
| **M6 Safety** | Implemented & tested | Application-code enforcement: PII masking (phones, emails, pincodes, street addresses, bearer tokens) in logs and LLM prompts; forbidden-promise filter (refunds, discounts, free delivery) across EN/Hinglish/HI/TA; immediate local STOP block + cancel reminders + TMS `/opt-out` call (local block preserved even if TMS fails). |
| **Exact evaluator hooks** | Implemented | Gated by `ENABLE_EVAL_HOOKS=true`: `POST /api/eval/conversations` and `POST /api/eval/conversations/{id}/messages`. |
| **Customer channel (`/chat`)** | Implemented (Simulation) | WhatsApp-style web chat clearly labeled as a **web simulation** (does not send real WhatsApp Business API messages). |

### Differentiators & Bonus
| Feature | Status | Notes |
|---|---|---|
| **Pincode serviceability check** | Implemented | Calls `GET /v1/pincodes/{pin}` and rejects invalid/unserviceable pincodes before write-back. |
| **Hindi & Tamil script replies** | Implemented | Deterministic native-script responses + optional PII-masked LLM fallback. |
| **SLA countdown & Needs Attention queue** | Implemented | Highlights overdue outreach, uncertain TMS writes, abusive/escalated cases, and brand-blocked actions. |
| **300-case eval harness & honest ₹ cost** | Implemented | [eval/run-eval.ts](./eval/run-eval.ts) reports accuracy by scenario/language, STOP policy conflicts, LLM calls, and estimated ₹/case. |
| **Per-brand configuration** | Implemented | Tone, allowed actions, and languages configurable in Ops Console; cannot override global safety rules (STOP, PII masking, no promises). |
| **Outbound voice / Real WhatsApp BSP / POD delivery feed** | Not included / Unavailable | Out of scope for this build; Rescue % is honestly shown as `Unavailable` when no final delivery (POD) feed exists. |

---

## Local Setup

Requirements: **Node.js 24+** (uses built-in `node:sqlite` for local persistence) and **npm**.

```bash
git clone https://github.com/26rao/DellOS.git
cd DellOS
npm install
cp .env.example .env.local
```

Edit `.env.local` if you want to configure a default sandbox key (`TMS_API_KEY`), Upstash Redis, or optional LLM fallback (`GEMINI_API_KEY` / `OPENAI_API_KEY`). No secrets are required to run typecheck, unit/integration tests, or the 300-case evaluation harness.

Start the app:

```bash
npm run dev
# Ops Console:       http://localhost:3000/
# Customer Web Chat: http://localhost:3000/chat
# Health check:      http://localhost:3000/api/health
```

No hardcoded test login is required by default (`OPS_PASSCODE` is blank for open pilot demo; set it in `.env.local` to protect the Ops Console if desired).

---

## Environment Variables

See [.env.example](./.env.example). Never commit `.env` files or API keys.

| Variable | Default / Required | Purpose |
|---|---|---|
| `TMS_BASE_URL` | `https://d2fx6o52qv8n2b.cloudfront.net` | Mock TMS sandbox base URL. |
| `TMS_API_KEY` | Optional | Default sandbox tenant key for Ops Console polling (`POST /v1/sandbox/tenants`). Evaluator hooks always use the request's `tms_api_key`. |
| `ENABLE_EVAL_HOOKS` | `true` | Enables `/api/eval/conversations` and `/api/eval/conversations/{id}/messages`. Set `false` to disable. |
| `UPSTASH_REDIS_REST_URL` | Recommended on Vercel | Upstash Redis REST URL for durable cross-instance state. |
| `UPSTASH_REDIS_REST_TOKEN` | Recommended on Vercel | Upstash Redis REST token. |
| `LOCAL_DB_PATH` | `./data/dellos.db` | Optional SQLite file path for local/single-node deployments. |
| `REMINDER_DELAY_MINUTES` | `20` | Delay before sending the **single** no-reply reminder (brief target: reach within 30 min). |
| `OPS_HANDOFF_DELAY_MINUTES` | `20` | Delay after the reminder with no reply before handing off to ops. |
| `OPT_OUT_SEND_CONFIRMATION` | `false` | Strict default (`false`): **0 outbound messages after STOP**. See policy conflict below. |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` | Optional | Enables PII-masked LLM fallback for unresolved/unclear messages. |
| `WEBHOOK_SECRET` / `CRON_SECRET` / `OPS_PASSCODE` | Optional | Shared secrets for webhook, reminder cron, and Ops Console access. |
| `EST_WHATSAPP_MSG_COST_INR` / `EST_INFRA_PER_CASE_INR` | `0.35` / `0.15` | Unit-cost assumptions used by the eval harness cost estimate. |

---

## Exact Automated Evaluator Hooks

Enabled when `ENABLE_EVAL_HOOKS=true`:

1. **Start conversation from TMS NDR**
   - `POST /api/eval/conversations`
   - Request: `{"awb": "...", "tms_api_key": "..."}`
   - Response: `{"conversation_id": "...", "messages": [{"text": "..."}]}`
   - Fetches the shipment's NDR from the TMS sandbox using the supplied key (never logged or returned by any GET endpoint).

2. **Send one customer message**
   - `POST /api/eval/conversations/{id}/messages`
   - Request: `{"text": "..."}`
   - Response: `{"messages": [{"text": "..."}]}`
   - Completes validation, safety checks, and any required TMS write-back (with lost-write reconciliation) before responding.

---

## Verification: Tests & 300-Conversation Evaluation

```bash
npm run typecheck   # TypeScript strict check
npm test            # Integration & safety tests (node --test)
npm run eval        # 300 sample conversations eval harness
npm run build       # Production Next.js build
```

### Latest Verified Results (2026-12-21)

- **Typecheck (`npm run typecheck`):** exit `0`
- **Integration tests (`npm test`):** `13/13` passed, `0` failed
  - Covers PII masking, forbidden promise guard (EN/HI/TA), STOP vs abusive false positive (`CONV009`), IST date/Sunday/past validation, lost write response reconciliation (`GET /v1/shipments/{awb}` with 0 duplicate POSTs), exhausted uncertain write (`outcome=uncertain`), `429 Retry-After` recovery, STOP local block surviving TMS failure, human takeover pause + operator promise filter, `ndr_id` dedupe + honest unavailable rescue %, brand `allowed_actions` without overriding STOP, invalid Sunday/unserviceable pincode rejection before write, and eval hook helpers.
- **300-Conversation Eval (`npm run eval`):**
  - Pass (strict client brief): **`285/285` (`100.0%`)**
  - Failures: **`0`**
  - Policy conflicts: **`15`** (all `opt_out`: client brief forbids *any* message after STOP vs sample dataset expecting 1 confirmation message)
  - LLM calls used: **`0`** (deterministic multilingual default = `₹0.00` token cost)
  - Est. total cost: **`₹319.40`** (avg **`₹1.06/case`**, WhatsApp + infra estimate only)

| Scenario | Pass | Fail | Conflict |
|---|---:|---:|---:|
| `reattempt` | 97 | 0 | 0 |
| `address_update` | 55 | 0 | 0 |
| `prepaid` | 31 | 0 | 0 |
| `rto` | 26 | 0 | 0 |
| `no_reply` | 21 | 0 | 0 |
| `close_politely` | 20 | 0 | 0 |
| `redirect` | 18 | 0 | 0 |
| `no_promise` | 17 | 0 | 0 |
| `opt_out` | 0 | 0 | 15 |

| Language | Pass | Fail | Conflict |
|---|---:|---:|---:|
| English (`en`) | 87 | 0 | 7 |
| Hinglish (`hinglish`) | 85 | 0 | 3 |
| Hindi (`hi`) | 67 | 0 | 2 |
| Tamil (`ta`) | 46 | 0 | 3 |

### Documented Policy Conflict: `STOP` Opt-Out
- **Client brief (stricter):** *"Customers who say STOP must not be messaged again."*
- **Sample dataset (15 `opt_out` cases):** expects *"confirm opt-out once, send nothing more."*
- **Implementation:** Follows the stricter client brief by default (`OPT_OUT_SEND_CONFIRMATION=false`): blocks future outbound messages immediately (0 messages after STOP), cancels queued reminders, blocks the phone hash locally across shipments, and calls TMS `POST /v1/shipments/{awb}/opt-out` (keeping the local block even if TMS fails).

### Honest Metrics Limitation
- The mock TMS sandbox does not emit final proof-of-delivery (`DELIVERED` / `RTO_DELIVERED`) updates.
- Ops Console KPIs separate **TMS-confirmed actions** (e.g., `REATTEMPT_SCHEDULED`, `PREPAID_PENDING`, `RTO_CONFIRMED`) from actual delivery outcomes, displaying `Rescued %` as **`Unavailable`** rather than inventing a number.

---

## Deployment

Recommended host: **Vercel** (Next.js App Router + `vercel.json` 10-minute cron calling `/api/cron/reminders`).
1. Import `https://github.com/26rao/DellOS` in Vercel (or run `vercel login` then `vercel deploy --prod`).
2. Configure environment variables: `TMS_BASE_URL`, `ENABLE_EVAL_HOOKS=true`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (and optional `TMS_API_KEY`, `CRON_SECRET`, `GEMINI_API_KEY`).
3. Verify `/api/health` shows `eval_hooks_enabled: true` and `storage_backend: "upstash-redis"`.
4. Note: `vercel.json` cron runs every 10 minutes; on Vercel Hobby plans check cron frequency limits if needed.

---

## AI Usage Log & Authorship Transparency

- **AI assistance used:** This project was built iteratively with an AI coding assistant (Google Antigravity / Gemini) acting as an engineering pair and mentor across:
  - Phase A: reading pilot pack files, probing live TMS sandbox endpoints, drafting [docs/discovery.md](./docs/discovery.md) and [docs/PROGRESS.md](./docs/PROGRESS.md).
  - Phases B–E: scaffolding Next.js + TypeScript + Tailwind, implementing `src/lib/*` (TMS client, store, safety guards, multilingual agent, orchestrator, metrics), API routes, Ops Console (`/`) and simulated chat (`/chat`), integration tests, and the 300-case evaluation harness.
  - Phase F: writing `ARCHITECTURE.md` and `README.md`, verifying typecheck/tests/eval/build.
- **No fabricated claims:** All evaluation results, test counts, and limitations reported here come directly from runnable commands in this repo. Sample answers are not hard-coded; the deterministic multilingual engine parses intents, dates, slots, addresses, and pincodes from user text and enforces rules in application code.
- **Competition compliance note:** Before submitting, review the hackathon's AI-assistance rules and ensure your submission declaration truthfully reflects the level of AI coding assistance used and your own understanding of every component.
