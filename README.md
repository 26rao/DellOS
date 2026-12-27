# DellOS | NDR Rescue

Multilingual delivery-exception recovery workspace and simulated customer web chat built for the India AI Open Dellivery FDE challenge. DellOS contacts customers after failed cash-on-delivery attempts, validates structured outcomes in English, Hinglish, Hindi, and Tamil, safely writes confirmed actions back to the competition mock TMS, and gives operations staff visibility, audit timelines, and human takeover.

![Next.js 15](https://img.shields.io/badge/Next.js-15-0f172a?logo=nextdotjs)
![TypeScript 5.8](https://img.shields.io/badge/TypeScript-5.8-1d4ed8?logo=typescript&logoColor=white)
![Node 24](https://img.shields.io/badge/Node-24+-0f766e?logo=nodedotjs&logoColor=white)
![Tests](https://img.shields.io/badge/tests-65%2F65%20passing-0f766e)
![Eval](https://img.shields.io/badge/pilot%20eval-285%20pass%20%7C%2015%20STOP%20conflicts-1e40af)

**Links:** [Live Demo](https://dellos-ndr-rescue.vercel.app/) · [Repository](https://github.com/26rao/DellOS) · [Architecture](ARCHITECTURE.md) · [Discovery Note](docs/discovery.md) · [API Contracts](docs/api-contracts.md) · [Deployment Guide](docs/deployment.md)

![DellOS Operations Console](docs/screenshots/dashboard.png)

---

## Problem and Users

Roughly 18% of COD shipments fail on the first delivery attempt. Dellivery's 40-person NDR desk in Gurugram manually calls customers from spreadsheets, reaching ~35% before returns begin. Each return-to-origin (RTO) costs the brand ₹150–₹200 in freight.

| User | Primary need |
|---|---|
| **Customer** | Reply in English, Hinglish, Hindi (Devanagari), or Tamil (script) to pick a new slot, fix an address, switch to prepaid, cancel/RTO, or opt out. |
| **NDR Ops Desk** | Triage actionable exceptions, inspect customer requests and TMS outcomes, and pause automation via human takeover. |
| **Ops Lead** | Track simulated outreach, confirmed TMS actions, resolution time, and honest rescue/RTO metrics when final delivery data exists. |
| **Platform & Compliance** | Handle flaky TMS writes safely, prevent double bookings, protect PII, block unauthorized promises, and enforce silent `STOP`. |

## Key Capabilities

- **Multilingual deterministic agent** for all 5 NDR reason codes (`CUSTOMER_NOT_REACHABLE`, `FUTURE_DELIVERY_REQUESTED`, `ADDRESS_ISSUE`, `COD_NOT_READY`, `CUSTOMER_REFUSED`) in English, Hinglish, Hindi, and Tamil.
- **Hard rule validation in server code**: IST date window (today through +3 days, excluding Sundays), slots (`morning`/`afternoon`/`evening`), 6-digit pincode format + live TMS serviceability lookup, brand tone/action/language allowlists, and explicit confirmation before writes.
- **Reliable mock-TMS integration**: pagination with cursor checkpointing, retries with exponential backoff, `Retry-After` handling, shared atomic Redis Lua 30 req/min/key limiter (fail-closed `503` in production), `ndr_id` deduplication, idempotent writes, lost-response reconciliation, and shipment read-back verification.
- **Safety and privacy controls**: PII masking in logs and API projections, AES-256-GCM encrypted private address review (`ADDRESS_DATA_KEY`), forbidden-promise guard (including operator replies), human takeover pause, and strict zero-message `STOP` precedence.
- **Dual example systems**: read-only **Shared showcase** snapshots (`/showcase/[slug]`) plus opt-in **Explore Demo Cases** modal loading isolated `sandbox_example: true` mock-TMS cases excluded from KPIs and automated reminder/handoff sweeps.
- **Exact automated evaluator hooks** preserved without login cookies when `ENABLE_EVAL_HOOKS=true`.

## Product Screenshots

| Explore Demo Cases (opt-in modal) | Mobile Operations Console (390×844) |
|---|---|
| ![Explore Demo Cases modal](docs/screenshots/explore-demo-modal.png) | ![Mobile operations console](docs/screenshots/dashboard-mobile.png) |

| Verified Showcase Recording & Timeline | Simulated Customer Web Chat |
|---|---|
| ![Showcase reattempt recording](docs/screenshots/showcase-reattempt.png) | ![Simulated customer web chat](docs/screenshots/customer-chat.png) |

*All screenshots above were captured directly from the local production build of this checkout (`0` runtime exceptions). Customer chat is a labeled web simulation; payment links are simulated.*

## End-to-End NDR Recovery Workflow

1. **Ingest** open NDRs from the mock TMS via authenticated cron polling (`/api/cron/poll`, refreshing page 1 while advancing a backfill cursor) and authenticated webhooks (`/api/tms/webhook`), deduplicated by `ndr_id`.
2. **Engage** in the customer's language with a reason-specific opening message (respecting brand tone and language allowlist).
3. **Collect & validate** structured changes (slot/date, house/flat + landmark + serviceable pincode, prepaid mode switch, or RTO refusal). Clarify ambiguity and route courier-reason disputes neutrally to ops.
4. **Confirm & write back** synchronously under a tenant/shipment lease with `Idempotency-Key`, reconciling dropped write responses via `GET /v1/shipments/{awb}` before retrying or escalating as `ACTION_UNCERTAIN`.
5. **Follow up safely**: on silence, send **one** reminder (default 20 min) and then hand off to ops (default 20 min later). Replies, takeover, closed states, and `sandbox_example` flags cancel/exclude automation. `STOP` persists a local block first, cancels timers, attempts TMS opt-out, and sends **zero** outbound messages.

## Architecture Overview

See [ARCHITECTURE.md](ARCHITECTURE.md) for all 7 Mermaid diagrams (system context, component architecture, write-back sequence, lost-response reconciliation, ER diagram, scheduler/STOP lifecycle, and deployment topology), plus [Engineering Decisions](docs/engineering-decisions.md).

## Engineering Highlights & Trade-Offs

- **Deterministic rules instead of runtime LLM**: zero hallucinations, zero third-party PII leakage, ₹0.00 token cost, reproducible evaluation. Trade-off: ambiguous/novel phrasing escalates neutrally to ops instead of guessing.
- **Strict silent `STOP` precedence**: obeys the stricter client brief ("must not be messaged again"), returning `messages: []` even though 15 supplied gold fixtures expect a one-time confirmation.
- **Honest metrics**: TMS-confirmed actions (`REATTEMPT_SCHEDULED`, `PREPAID_PENDING`, `RTO_CONFIRMED`) are never counted as delivered shipments. Without final POD data from the sandbox, rescue rate and cost per rescued shipment display as **Unavailable**.
- **Cross-instance consistency**: Upstash Redis Lua scripts enforce atomic 30 req/min/key rate limits and compare-and-delete leases; local development uses Node 24's built-in `node:sqlite`.

## Technology Stack

| Layer | Technology |
|---|---|
| Framework & UI | Next.js 15 (App Router), React 19, TypeScript 5.8, Tailwind CSS v4, Lucide Icons |
| Persistence & Locks | Upstash Redis REST (production, atomic Lua), Node 24 `node:sqlite` (local), in-memory store (tests) |
| Cryptography & Auth | Node `crypto` (AES-256-GCM address envelope, SHA-256 session hashing, `timingSafeEqual`) |
| Scheduling | Upstash QStash (UTC HTTP schedules with `Bearer CRON_SECRET`) |
| Hosting | Vercel (Node runtime) |
| Testing | Node built-in test runner (`node --import tsx --test`), custom 300-case eval harness |

## Evaluation Methodology & Results

`npm run eval` executes the exact checked-in pilot dataset (`eval/data/sample_conversations.jsonl`, SHA-256 `1680220df6d1a07415b27e99210f1864b486cbdde5d7f74f1b73819d89527a5e`, byte-for-byte match with pilot pack v1.1) through the **real orchestrator and `TmsClient`** behind a mocked TMS fetch boundary. `eval/stop-policy.ts` checks every assistant turn from `stopIndex` onward (not just the final turn).

| Metric | Result |
|---|---:|
| Total supplied conversations | 300 |
| Pass (strict brief) | **285 / 285** non-conflict (285 / 300 overall) |
| Ordinary failures | **0** |
| STOP-policy conflicts | **15** (brief requires silence; fixtures expect 1 confirmation) |
| Runtime LLM calls | **0** (₹0.00 token spend) |
| Modeled total cost *(estimate, not billed)* | **₹319.40** (₹1.06/case: `300 × ₹0.15` infra + `784 × ₹0.35` assumed WhatsApp msgs) |

| Locale | Pass | Fail | STOP conflict |
|---|---:|---:|---:|
| English (`en`) | 87 | 0 | 7 |
| Hinglish (`hinglish`) | 85 | 0 | 3 |
| Hindi (`hi`) | 67 | 0 | 2 |
| Tamil (`ta`) | 46 | 0 | 3 |

Conflicting fixture IDs (all policy disagreements, zero code defects; local opt-out, single TMS opt-out POST, and cleared timers verified): `CONV008`, `CONV012`, `CONV027`, `CONV031`, `CONV081`, `CONV088`, `CONV125`, `CONV182`, `CONV185`, `CONV218`, `CONV225`, `CONV242`, `CONV245`, `CONV252`, `CONV296`.

## Testing & Reliability Evidence

See [docs/testing.md](docs/testing.md) for full details.

- **Local automated suite (`npm test`):** **65 / 65 passed**, `0` failed, `0` skipped (`tests/integration.test.ts` + `tests/concurrency.test.ts`). No Python or Vitest suites exist in this repo.
- **Typecheck (`npm run typecheck`) & production build (`npm run build`):** exited `0`.
- **Live mock-TMS 2,000-record pagination test (disposable tenant):** fetched all **2,000** open NDR records across **40 pages × 50**, **2,000 unique `ndr_id` and `awb`**, **0 duplicates**, `next_page: null`, automatic retry recovery on real HTTP `500`s (pages 19 and 20), and 30 req/min rate-limit wait enforced (**61.5s**).
- **Discovery note A4 print check:** [docs/discovery.md](docs/discovery.md) rendered to **2 A4 pages** via headless Chrome.
- **Hosted `/api/health` (read-only check):** `ok: true`, `storage_backend: "upstash-redis"`, `storage_reachable: true`, `redis_rate_limiter: "upstash-redis"`, `eval_hooks_enabled: true`, `address_protection_configured: true`, `tms_poll_configured: true`, `cron_secret_configured: true`, `webhook_secret_configured: true`, `llm_fallback_configured: false`.

*Distinction:* local checks, disposable mock-TMS pagination, and the read-only hosted `/api/health` check are verified above. Live hosted end-to-end QStash schedule deliveries and post-release public UI checks depend on the latest deployment (see [docs/PROGRESS.md](docs/PROGRESS.md)).

## Installation & Local Setup

```bash
npm ci
cp .env.example .env.local
# Leave UPSTASH_* empty to use local SQLite (./data/dellos.db).
# Generate ADDRESS_DATA_KEY for address correction:
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npm run dev
```

Useful scripts:

```bash
npm test          # 65 integration + cross-process concurrency tests
npm run eval      # 300-conversation pilot harness
npm run typecheck # tsc --noEmit
npm run build     # Next.js production build
```

## Environment Configuration

See [`.env.example`](.env.example) and [docs/deployment.md](docs/deployment.md). Key variables:

- **TMS & encryption:** `TMS_BASE_URL`, `TMS_API_KEY` (scheduler tenant), `ADDRESS_DATA_KEY` (32-byte base64 AES-256-GCM key).
- **Evaluator:** `ENABLE_EVAL_HOOKS` (`true` for automated grading).
- **Persistence:** `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `REQUIRE_SHARED_REDIS` (auto-`true` on Vercel), `LOCAL_DB_PATH`.
- **Machine secrets:** `CRON_SECRET`, `WEBHOOK_SECRET`.
- **Policy & modeled costs:** `REMINDER_DELAY_MINUTES` (`20`), `OPS_HANDOFF_DELAY_MINUTES` (`20`), `EST_WHATSAPP_MSG_COST_INR` (`0.35`), `EST_INFRA_PER_CASE_INR` (`0.15`).

## Demo Access Instructions

No login or operator token is required for judging:

1. Open `/` (or the live URL). The dashboard loads cleanly with **zero** auto-loaded practice cases.
2. **Shared showcase** displays 3 read-only snapshots captured from disposable mock-TMS tenants (`Delivery slot booked`, `Prepaid request recorded`, `Return to origin confirmed`).
3. Click **Explore Demo Cases** in the header to open the opt-in modal, then click **Load isolated demo cases** to import up to 6 diverse open NDRs into an isolated tenant scoped to your browser session. These records are tagged `Sandbox example` and **excluded** from operational KPI metrics, cost totals, and automated reminder/handoff sweeps.
4. Click **Create test case** to provision a single isolated shipment for a specific reason/language, then open **Customer chat** (`/chat`) to simulate customer replies and confirmations.
5. Open an incognito window to verify independent session isolation (foreign case IDs return `404`).

## Exact Evaluator API Documentation

Gated by `ENABLE_EVAL_HOOKS=true` (returns `403` when disabled). No browser cookie required. See [docs/api-contracts.md](docs/api-contracts.md).

```http
POST /api/eval/conversations
Content-Type: application/json

{ "awb": "DLV12345678", "tms_api_key": "<tenant-api-key>" }
```

```json
{
  "conversation_id": "conv_...",
  "messages": [{ "text": "..." }]
}
```

```http
POST /api/eval/conversations/{id}/messages
Content-Type: application/json

{ "text": "Yes, correct" }
```

```json
{
  "messages": [{ "text": "..." }]
}
```

The second endpoint waits synchronously for validation, TMS write-back, and lost-response reconciliation before replying. On `STOP`, it returns `{ "messages": [] }`.

## Repository Structure

```text
src/
  app/
    page.tsx                          # Operations console
    chat/page.tsx                     # Simulated WhatsApp-style customer chat
    showcase/[slug]/page.tsx          # Static read-only showcase pages
    api/                              # Evaluator, cases, metrics, brands, TMS, cron, health routes
  components/                         # RecoveryHero, OperationsBrief, ExceptionQueue, ShowcaseShelf, address review
  lib/                                # orchestrator, agent, safety, address-protection, tms-client, store, metrics, policies
eval/
  run-eval.ts                         # 300-case harness
  stop-policy.ts                      # Strict post-STOP turn scorer
  data/sample_conversations.jsonl     # Unmodified pilot pack v1.1 gold conversations
tests/
  integration.test.ts                 # Functional, isolation, STOP, contract, and reliability tests
  concurrency.test.ts                 # Cross-process locking & legacy SQLite tests
scripts/
  capture-showcase.ts                 # Offline capture script for static showcase projections
docs/
  discovery.md                        # M1 discovery note (2 A4 pages)
  security.md                         # Security & privacy posture
  deployment.md                       # Vercel + Upstash QStash runbook
  api-contracts.md                    # Exact evaluator & app API specs
  engineering-decisions.md            # Key ADRs
  testing.md                          # Test commands & evidence
  PROGRESS.md                         # Chronological audit & verification log
  screenshots/                        # Actual UI screenshots
ARCHITECTURE.md                       # Full architecture & 7 Mermaid diagrams
CHANGELOG.md / CONTRIBUTING.md / .env.example
```

## Security & Privacy

See [docs/security.md](docs/security.md). Highlights: timing-safe `CRON_SECRET`/`WEBHOOK_SECRET`, HttpOnly session cookies, per-IP and global public write limits, PII masking in logs and API projections, AES-256-GCM envelope for private address review, zero third-party LLM inference, strict silent `STOP`, and clean working-tree + full-history secret scans.

## Feature Implementation Status

| Feature | Status | Notes |
|---|---|---|
| Discovery note (M1) | Implemented & verified | 2 A4 pages printed via headless Chrome |
| TMS integration & reliability (M2) | Implemented & verified | All 2,000 NDRs verified live against mock TMS |
| Multilingual agent (M3) | Implemented & verified | Deterministic EN/Hinglish/HI/TA; no LLM runtime |
| Write-back & timeline (M4) | Implemented & verified | Reattempt, address, prepaid, RTO, opt-out |
| Ops console & takeover (M5) | Implemented & verified | Responsive desktop/mobile, honest metrics |
| Safety, PII & STOP (M6) | Implemented & verified | Strict zero-message `STOP`, encrypted address review |
| 300-case eval harness (G1) | Implemented & verified | 285 pass, 0 fail, 15 documented STOP conflicts |
| Per-brand config (G2) | Implemented & verified | Tone, allowed actions, languages |
| Pincode serviceability & HI/TA script (Bonus) | Implemented & verified | Verified via unit/integration/eval suites |
| Outbound voice calling (Bonus) | **Not implemented** | No telephony integration |
| Real WhatsApp / payment receipts / final POD | **Simulated / unavailable** | Clearly labeled throughout UI and APIs |

## Known Limitations

- Customer chat and prepaid payment links are simulated; final proof-of-delivery (POD) status and real billed spend are unavailable in the mock TMS.
- Outbound voice calling is not implemented.
- Runtime uses deterministic rules (no third-party LLM fallback); unusual phrasing escalates to ops.
- Practice examples (`sandbox_example: true`) are interactive inside their owning session only and excluded from KPIs and automated sweeps.
- Scheduled polling processes 3 pages × 50 per run; reminder sweeps process up to 100 due cases per run.
- Repo visibility is `public`, created `2026-12-21T14:22:33Z` (`19:52:33 IST`, after brief unlock).

## AI Usage & Transparency

DellOS uses **zero runtime LLM calls** in production or evaluation — all conversation logic is deterministic TypeScript rules. Engineering assistance during the hackathon used AI coding tools (Antigravity/Gemini and Codex) for implementation, review, test authoring, and documentation, with all requirements, safety rules, and verification commands run and audited against the actual codebase. Keep authorship statements truthful in competition submissions.

## Future Scope

- Real WhatsApp Business API adapter behind the existing channel boundary.
- Final POD / delivery webhook join for live rescue rate and actual billed cost per rescued shipment.
- Verified payment-gateway webhook to advance `PREPAID_PENDING` to `PREPAID`.
- Optional PII-redacted LLM fallback for unseen phrasing strictly behind the existing deterministic validators.
- Postgres + async worker queue for 100k+ concurrent shipments.

## License

No license file is currently present in this repository. All rights reserved by the repository owner unless a license is added.
