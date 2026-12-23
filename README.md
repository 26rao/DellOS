# DellOS | NDR Rescue

Multilingual AI NDR (Non-Delivery Report) rescue agent, reliable TMS integration, WhatsApp-style web chat simulation, and Operations Console built for the **India AI Open — Dellivery NDR Rescue** hackathon (Round 2, FDE Build).

> **Deployment & Persistence Note:** Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` on serverless deployments (such as Vercel) for durable cross-instance state. Without them, local development uses Node 24's built-in `node:sqlite` (`./data/dellos.db`) or an in-memory fallback.

---

## Live Status & Repository

- **Repository:** https://github.com/26rao/DellOS (public, created `2026-12-21T14:22:33Z`, verified via GitHub API)
- **Verified commits before this pass:** `a0628d6` (Phase A), `4c26b92` (Phases B–E), `ef22368` (docs)
- **Live deployment:** **Not deployed yet** — Vercel CLI `59.0.0` is logged out locally (see [Deployment](#deployment) below)
- **LLM usage in demo:** **Disabled / not enabled** (no `GEMINI_API_KEY` or `OPENAI_API_KEY` configured; deterministic multilingual engine runs with `₹0.00` token cost)
- **Discovery note:** [docs/discovery.md](./docs/discovery.md)
- **Architecture & trade-offs:** [ARCHITECTURE.md](./ARCHITECTURE.md)
- **Session progress tracker:** [docs/PROGRESS.md](./docs/PROGRESS.md)

---

## Feature Status

### Mandatory Requirements
| Area | Status | Notes |
|---|---|---|
| **M1 Discovery note** | Implemented | [docs/discovery.md](./docs/discovery.md) (≤ 2 pages): users, workflow, measurable goals, scope/non-scope, risks, STOP policy conflict. |
| **M2 TMS integration** | Implemented & tested | Atomic shared per-key 30 req/min rate limiter via Upstash Redis Lua `EVAL` (honors shared `Retry-After` block key; falls back to `globalThis` serialized sliding window locally), `429 Retry-After` + `5xx` exponential backoff, pagination (`per_page=50`), `ndr_id` event dedupe, deterministic semantic `Idempotency-Key`, lost-write reconciliation via `GET /v1/shipments/{awb}`, uncertain writes marked `ACTION_UNCERTAIN` (never falsely confirmed). Polling (`POST /api/tms/poll`) runs alongside webhooks (`POST /api/tms/webhook`). |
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

- **Operations Console (`/`):** Open directly as a **Public Sandbox Demo (no login required)** — clearly badged in the header/sidebar. Judges can inspect cases, filters, timelines, human takeover, brand rules, and metrics in incognito without credentials.
- **Customer Chat (`/chat`):** Open directly with an explicit **Simulated web chat** disclosure. Clicking **Create test case** provisions an isolated sandbox tenant (never touches the server's `TMS_API_KEY`) and enforces a lightweight per-IP rate limit (`10/min/IP` per isolate).
- **Automated Evaluator Hooks (`/api/eval/**`):** Remain **publicly accessible without login** or extra fields when `ENABLE_EVAL_HOOKS=true`, as required by the grader.
- **Protected machine endpoints:** `/api/cron/poll`, `/api/cron/reminders`, `/api/tms/webhook`, and server-key `POST /api/tms/poll` remain strictly protected by `CRON_SECRET` / `WEBHOOK_SECRET` (fail closed `503` on Vercel if unset, `401` if invalid).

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
| `WEBHOOK_SECRET` / `CRON_SECRET` | Required on Vercel | Shared secrets for `POST /api/tms/webhook`, `GET`/`POST /api/cron/poll`, `GET`/`POST /api/cron/reminders`, and server-key `POST /api/tms/poll` (fail closed `503`/`401`). |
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

### Latest Verified Results (2026-12-23 Open Sandbox Demo Pass)

- **Typecheck (`npm run typecheck`):** exit `0`
- **Integration tests (`npm test`):** `25/25` passed, `0` failed
  - Added tests for neutral courier-dispute routing (`COURIER_REASON_DISPUTED`, no fraud label, reschedule still works when slot given) and `allowSandboxCreate` per-IP rate limit (`10/min/IP`), alongside `pollTmsOpenNdrs` pagination+dedupe, one-reminder-then-ops-handoff, Tamil repeat-after-English reschedule, Redis Lua limiter, `REQUIRE_SHARED_REDIS` fail-closed `503`, distributed lock, `sanitizeCase` PII/street redaction, LLM prompt PII masking, `ACTION_UNCERTAIN`, `STOP` during takeover, novel Hindi/Hinglish/Tamil flows, and eval hook helpers.
- **Live HTTP open-sandbox & security check (simulated `VERCEL=1`, NO `OPS_ACCESS_TOKEN`, `CRON_SECRET`/`WEBHOOK_SECRET` set, real TMS sandbox, isolated server `3108` stopped afterward):**
  - `GET /`: contains `"Sandbox Demo (no login)"`; does **not** contain `"Ops Console access not configured"`.
  - `GET /api/health`: `ok=True`, `demo_mode="public-sandbox"`, `ops_auth_mode="open-sandbox-demo"`, `eval_hooks_enabled=True`, `cron_cfg=True`, `wh_cfg=True`.
  - Open Ops APIs (no login): `GET /api/cases=200`, `GET /api/metrics=200`, `GET /api/brands=200`.
  - Protected machine endpoints: `POST /api/cron/reminders=401`, `POST /api/cron/poll=401`, `POST /api/tms/webhook=401`, server-key `POST /api/tms/poll=401`; authorized `POST /api/cron/reminders=200`.
  - Public exact evaluator hooks: English morning confirm → Tamil same-slot repeat → real `GET /v1/shipments/{awb}` confirmed `REATTEMPT_SCHEDULED`, `slot=morning`, **`tms_reattempt_events=1`**.
  - Dispute routing on isolated sandbox case: `I was at home all day and nobody called me` → `status=NEEDS_ATTENTION`, `isolated_sandbox_tenant=True`, `has_dispute_event=True`.
- **300-Conversation Eval (`npm run eval` — deterministic engine, no LLM enabled):**
  - Execution path: real orchestrator (`startConversationFromNdr` + `handleCustomerMessage` + `TmsClient`) with mocked `fetchImpl` TMS boundary. Does **not** measure hidden test performance.
  - Pass (strict client brief): **`285/285` non-conflict (`285/300` overall)** — **do not report as 300/300**
  - Failures: **`0`**
  - Policy conflicts: **`15`** (all `opt_out`: client brief forbids *any* message after STOP vs sample dataset expecting 1 confirmation message)
  - LLM calls used: **`0`** (deterministic engine; no LLM API key enabled → **`₹0.00`** token cost)
  - Modeled est. total cost: **`₹319.40`** (avg **`₹1.06/case` — modeled estimate, NOT billed spend**):
    - `300 cases × ₹0.15` assumed infra = **`₹45.00`**
    - `784 outbound msgs × ₹0.35` assumed WhatsApp Business utility rate = **`₹274.40`**
    - LLM token cost = **`₹0.00`**
- **Production build (`npm run build`):** exit `0` (Next.js `15.5.31`)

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

### Implemented vs. Live Scheduler & Public Ops Security
- **Scheduler code (implemented):** `POST /api/cron/poll` (NDR polling) and `POST /api/cron/reminders` (max-1 reminder → ops handoff) both enforce `CRON_SECRET` (fail-closed `503` on Vercel if unset, `401` on bad token) and acquire distributed Redis `NX EX` locks (`cron:poll`, `cron:reminders`) to prevent overlap. `vercel.json` has **no** Vercel Cron entry (Hobby only allows daily crons).
- **Live scheduler configuration (manual setup required):** Create two **Upstash QStash** schedules (`*/10 * * * *`, free tier: 1,000 msgs/day; 288 msgs/day total) sending `Authorization: Bearer <CRON_SECRET>` to `/api/cron/poll` and `/api/cron/reminders`. **Not yet live-configured** because Vercel/Upstash dashboards are managed manually.
- **Public API posture & remaining limitations:** Both `/` (Ops Console) and `/chat` (simulated customer chat) are intentionally open as a **sandbox demo** so judges need zero credentials. Because Ops read/mutation routes (`/api/cases`, `/api/metrics`, `/api/brands`, takeover, reminders) are open for judging, **do not connect real customer PII to this public demo deployment** — real production must add SSO/RBAC and Redis-backed IP rate limiting. `sanitizeCase` redacts raw phones, ephemeral TMS keys, and street addresses in all API responses; `POST /api/tms/sandbox-ndr` always isolates public callers onto fresh sandbox tenants (`10/min/IP` per isolate) and never touches the server's `TMS_API_KEY`; `/api/cron/*`, `/api/tms/webhook`, and server-key `POST /api/tms/poll` stay strictly protected by `CRON_SECRET` / `WEBHOOK_SECRET`. Exact evaluator hooks (`/api/eval/conversations`, `/api/eval/conversations/{id}/messages`) stay open without login when `ENABLE_EVAL_HOOKS=true`.

### Honest Metrics Limitation
- The mock TMS sandbox does not emit final proof-of-delivery (`DELIVERED` / `RTO_DELIVERED`) updates.
- Ops Console KPIs separate **TMS-confirmed actions** (e.g., `REATTEMPT_SCHEDULED`, `PREPAID_PENDING`, `RTO_CONFIRMED`) from actual delivery outcomes, displaying `Rescued %` as **`Unavailable`** rather than inventing a number.

---

## Deployment

Recommended host: **Vercel** (Next.js App Router).
1. Import `https://github.com/26rao/DellOS` in Vercel (or run `vercel login` then `vercel deploy --prod`).
2. Configure environment variables: `TMS_BASE_URL`, `ENABLE_EVAL_HOOKS=true`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (and optional `TMS_API_KEY`, `CRON_SECRET`, `GEMINI_API_KEY`).
3. **Reminder scheduling note:** `vercel.json` is set to daily (`0 9 * * *`) so it deploys cleanly on **Vercel Hobby**. Because the default reminder delay is `20` minutes, sub-daily reminder execution requires either **Vercel Pro** (change schedule to `*/10 * * * *`) or an external scheduler (cron-job.org, Upstash QStash, or GitHub Actions) calling `GET /api/cron/reminders` every 10 minutes with `Authorization: Bearer $CRON_SECRET`.
4. Verify `/api/health` shows `eval_hooks_enabled: true` and `storage_backend: "upstash-redis"`, then test `POST /api/eval/conversations` and `POST /api/eval/conversations/{id}/messages` from separate public requests against a fresh sandbox tenant.

---

## AI Usage Log & Authorship Transparency

- **AI assistance used:** This project was built iteratively with an AI coding assistant (Google Antigravity / Gemini) acting as an engineering pair and mentor across:
  - Phase A: reading pilot pack files, probing live TMS sandbox endpoints, drafting [docs/discovery.md](./docs/discovery.md) and [docs/PROGRESS.md](./docs/PROGRESS.md).
  - Phases B–E: scaffolding Next.js + TypeScript + Tailwind, implementing `src/lib/*` (TMS client, store, safety guards, multilingual agent, orchestrator, metrics), API routes, Ops Console (`/`) and simulated chat (`/chat`), integration tests, and the 300-case evaluation harness.
  - Phase F: writing `ARCHITECTURE.md` and `README.md`, verifying typecheck/tests/eval/build.
- **No fabricated claims:** All evaluation results, test counts, and limitations reported here come directly from runnable commands in this repo. Sample answers are not hard-coded; the deterministic multilingual engine parses intents, dates, slots, addresses, and pincodes from user text and enforces rules in application code.
- **Competition compliance & submission declaration review REQUIRED:** The submission form includes the statement *"I built this myself and understand every line."* Because AI coding assistance (Google Antigravity / Gemini) wrote substantial scaffolding and code in this repository, **review the hackathon's AI-assistance rules carefully before checking that box or submitting**, and ensure your statement and interview explanation truthfully reflect the AI assistance used and what you personally verified/understand.
