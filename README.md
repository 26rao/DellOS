<div align="center">

# DellOS

### Intelligent NDR Recovery & Delivery Operations

Multilingual cash-on-delivery exception recovery workspace that turns failed deliveries into confirmed mock-TMS actions with strict safety policies and operator control.

[Live Demo](https://dellos-ndr-rescue.vercel.app/) · [Architecture](ARCHITECTURE.md) · [Discovery](docs/discovery.md) · [API Documentation](docs/api-contracts.md)

![Next.js 15](https://img.shields.io/badge/Next.js-15-0f172a?logo=nextdotjs)
![TypeScript 5.8](https://img.shields.io/badge/TypeScript-5.8-1d4ed8?logo=typescript&logoColor=white)
![Node 24+](https://img.shields.io/badge/Node-24+-0f766e?logo=nodedotjs&logoColor=white)
![Upstash Redis](https://img.shields.io/badge/Upstash-Redis-0f766e)

</div>

![DellOS Operations Console](docs/screenshots/dashboard.png)

## 1. Product overview

DellOS handles failed cash-on-delivery (COD) attempts end to end: it ingests Non-Delivery Reports (NDRs) from the competition mock TMS, engages customers in a simulated multilingual web chat, validates structured outcomes on the server, writes confirmed actions back idempotently, and gives operations teams priority triage, audit timelines, and human takeover.

Opening the dashboard immediately displays a calm deep-navy sidebar, light operations canvas, KPI cards, **Recovery activity** chart, **Operations brief**, **NDR reason distribution**, **Cases by city**, and a **14-case read-only synthetic baseline** (`src/lib/workspace-seed.ts`) so visitors immediately see how every workflow works. The baseline is strictly separate from live session cases and opt-in **Explore Demo Cases** (`sandbox_example: true`).

### Product screenshots

| Operations console | Explore Demo Cases |
|---|---|
| ![DellOS operations console](docs/screenshots/dashboard.png) | ![Explore Demo Cases modal](docs/screenshots/explore-demo-modal.png) |
| Operational overview with KPIs, recovery activity, and breakdowns | Optional isolated demonstration cases excluded from KPIs and sweeps |

| Shared showcase | Customer conversation |
|---|---|
| ![Verified showcase recording](docs/screenshots/showcase-reattempt.png) | ![Simulated customer web chat](docs/screenshots/customer-chat.png) |
| Sanitized mock-TMS recording and activity timeline | Labeled multilingual web chat simulation |

## 2. Problem and users

About 18% of COD shipments fail on the first attempt. Manual spreadsheet calling reaches roughly 35% of customers, while each return-to-origin (RTO) costs brands ₹150–₹200.

| User | Need |
|---|---|
| **Customer** | Reply in English, Hinglish, Hindi, or Tamil to reschedule, fix an address, switch to prepaid, cancel, or opt out. |
| **NDR Ops Desk** | Review priority cases, inspect recorded evidence, pause automation via human takeover, and intervene safely. |
| **Ops Lead** | Monitor outreach, confirmed TMS actions, resolution time, and honest rescue metrics when final delivery data exists. |

## 3. Key capabilities

- **Unified operations workspace (M5):** Deep-navy sidebar navigation (`OPERATIONS` & `WORKSPACE`), single-brand responsive header, crisp KPI cards, **Recovery activity** bar chart, **Operations brief**, **NDR reason distribution**, **Cases by city**, searchable/filterable queue, Active/History separation, case workspace, timeline, and human takeover.
- **Reason-specific multilingual agent (M3):** Handles all 5 NDR failure codes in English, Hinglish, Hindi (Devanagari), and Tamil (script).
- **Hard server validation (M3/M6):** Enforces IST today–+3 day window (no Sundays), morning/afternoon/evening slots, 6-digit pincode format + live TMS serviceability check, and explicit customer confirmation.
- **Reliable TMS integration (M2/M4):** Paginated cursor polling, retries with backoff, `Retry-After`, shared atomic 30 req/min/key Redis limiter, `ndr_id` deduplication, idempotent write-backs, and lost-response reconciliation with read-back.
- **Safety & brand rules (M6/G2):** PII masking, AES-256-GCM encrypted private address review, forbidden-promise guard (including operator replies), per-brand tone/languages/actions, and strict zero-message `STOP`.

## 4. Recovery workflow

```mermaid
flowchart LR
    A[NDR Event] --> B[Reason Classification]
    B --> C[Customer Conversation]
    C --> D[Structured Outcome]
    D --> E{Customer Confirms?}
    E -->|Yes| F[Validated TMS Write]
    E -->|No| G[Clarify or Escalate]
    F --> H[Shipment Read-back]
    H --> I[Activity Timeline]
    C -->|STOP| J[Silent Opt-out]
```

On silence, DellOS sends **one** reminder (default 20 min) and then hands the case to ops (default 20 min later). Replies, takeover, closed states, and `sandbox_example` flags skip automated follow-up.

## 5. Architecture overview

```mermaid
flowchart TB
    U[Operations User] --> UI[Next.js Operations Console]
    C[Customer] --> CHAT[Simulated Customer Chat]

    UI --> API[Next.js API Routes]
    CHAT --> API

    API --> ORCH[Conversation Orchestrator]
    ORCH --> POLICY[Agent and Safety Policies]
    ORCH --> TMS[TMS Client]
    TMS --> EXT[Organizer Mock TMS]

    API --> REDIS[Upstash Redis or SQLite]
    REDIS --> STORE[Session and Case State]

    Q[QStash Scheduler] --> API
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for all seven detailed Mermaid diagrams (system context, components, write-back sequence, lost-response recovery, ER diagram, scheduler/STOP lifecycle, and deployment topology) and the separation between the 14-case UI baseline, static showcase, and live session cases.

## 6. Engineering highlights

- **Deterministic engine:** Rule-based intent and entity extraction with zero third-party LLM calls at runtime (`₹0.00` token spend) and zero PII sent to external AI APIs.
- **Fail-closed reliability:** `REQUIRE_SHARED_REDIS=true` returns HTTP `503` in production rather than falling back to per-instance rate limiting; unverifiable TMS writes stay `ACTION_UNCERTAIN`.
- **Clean separation of sample data:** The 14 permanently visible UI baseline cases (`src/lib/workspace-seed.ts`) never write to Redis/SQLite, never enter `/api/cases` or `/api/metrics`, and never mix with opt-in **Explore Demo Cases** (`sandbox_example: true`).
- **Honest telemetry:** TMS-confirmed actions are never counted as delivered shipments. Rescue rate stays **Unavailable** without final POD data.
- **Strict silent `STOP`:** Local opt-out blocks persist before calling TMS opt-out; zero outbound messages are sent on or after `STOP`.

## 7. Technology stack

| Responsibility | Stack |
|---|---|
| Web & API | Next.js 15 (App Router), React 19, TypeScript 5.8, Tailwind CSS v4, Lucide Icons |
| Storage & Coordination | Upstash Redis REST (atomic Lua leases/rate limits), Node 24 `node:sqlite` (local) |
| Security | Node `crypto` (AES-256-GCM address envelope, SHA-256 session hash, `timingSafeEqual`) |
| Scheduling & Hosting | Upstash QStash (UTC cron), Vercel (Node runtime) |
| Verification | Node built-in test runner (`node --import tsx --test`), custom 300-case eval harness |

## 8. Verification and evaluation

| Check | Result |
|---|---|
| Automated suite (`npm test`) | **65 / 65 passed** (`0` failed, `0` skipped) |
| Pilot evaluation (`npm run eval`) | **285 strict passes / 0 ordinary failures / 15 STOP-policy conflicts** (`300` exact supplied conversations) |
| Live mock-TMS pagination | **2,000 / 2,000 unique NDR records** across 40 pages × 50, `0` duplicates, HTTP `500` retries recovered, 30 req/min enforced |
| Modeled cost estimate *(not billed)* | **₹319.40** across 300 cases (`₹1.06`/case; `0` runtime LLM calls) |

The 15 STOP-policy conflicts reflect a disagreement between the stricter brief ("must not be messaged again") and supplied fixtures expecting one acknowledgment; DellOS preserves strict silence. Full evidence lives in [docs/testing.md](docs/testing.md) and [docs/PROGRESS.md](docs/PROGRESS.md).

## 9. Run locally

Requires **Node.js 24+** and `npm`.

```bash
npm ci
cp .env.example .env.local
# Generate ADDRESS_DATA_KEY for private address correction:
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npm run dev
```

Verification commands:

```bash
npm test
npm run eval
npm run typecheck
npm run build
```

See [docs/deployment.md](docs/deployment.md) for Vercel, Upstash Redis, and QStash configuration.

## 10. Demo access

No login or operator token is required on the public sandbox:

- Open `/` to immediately inspect the populated **14-case read-only baseline** (all 5 NDR reasons, 4 languages, 6 cities, active exceptions, and terminal history).
- Check **Shared showcase** (`/showcase/[slug]`) for 3 read-only snapshots captured from disposable mock-TMS tenants.
- Click **Create test case** to provision a live isolated shipment and open **Customer chat** (`/chat`) to test interactive replies, confirmations, and real mock-TMS write-backs (your live cases replace the baseline in KPIs and charts).
- Click **Explore Demo Cases** separately to load up to 6 isolated mock-TMS practice records tagged `Sandbox example` (excluded from KPIs, charts, and automated reminder/handoff sweeps).
- Open an incognito window to verify independent session isolation (foreign case IDs return `404`).

## 11. Evaluator API

Enabled via `ENABLE_EVAL_HOOKS=true` (returns `403` when disabled). No browser cookie required. Full contract: [docs/api-contracts.md](docs/api-contracts.md).

```http
POST /api/eval/conversations
{ "awb": "DLV12345678", "tms_api_key": "<tenant-api-key>" }
```

```json
{ "conversation_id": "conv_...", "messages": [{ "text": "..." }] }
```

```http
POST /api/eval/conversations/{id}/messages
{ "text": "Yes, correct" }
```

```json
{ "messages": [{ "text": "..." }] }
```

## 12. Feature status and limitations

- **Implemented & verified:** M1–M6, G1 (300-case harness), G2 (brand config), pincode serviceability, Hindi & Tamil scripts, exact evaluator hooks, opt-in demo isolation, and 14-case read-only UI baseline.
- **Simulated / unavailable:** The 14 baseline cases are synthetic UI records; customer chat is a web simulation; prepaid links are simulated; final proof-of-delivery (POD), payment receipts, and billed spend are unavailable in the mock TMS.
- **Not implemented:** Outbound voice calling bonus.
- **Pending live evidence:** Authenticated QStash schedule delivery bodies (`POST /api/cron/poll` and `POST /api/cron/reminders`) were not directly inspected from the QStash dashboard in this pass.

## 13. AI usage and transparency

DellOS runs **zero third-party LLM calls** in evaluation or production. All runtime logic is deterministic TypeScript rules. AI coding tools (Antigravity/Gemini and Codex) assisted during engineering, testing, review, and documentation; all behavior and claims were verified against the source and executed checks.

## 14. Supporting documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — detailed design and 7 Mermaid diagrams
- [docs/discovery.md](docs/discovery.md) — M1 discovery note (2 A4 pages)
- [docs/api-contracts.md](docs/api-contracts.md) — evaluator and application endpoints
- [docs/deployment.md](docs/deployment.md) — hosting, env vars, and QStash runbook
- [docs/security.md](docs/security.md) — privacy, encryption, and threat disclosures
- [docs/engineering-decisions.md](docs/engineering-decisions.md) — ADRs and trade-offs
- [docs/testing.md](docs/testing.md) — test matrix and evaluation evidence
- [docs/PROGRESS.md](docs/PROGRESS.md) — full audit and verification log

## 15. License

No license file is currently present in this repository. All rights are reserved by the repository owner unless a license is added.
