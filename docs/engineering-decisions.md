# Engineering Decisions

## ADR-001: Deterministic Conversation Engine (No Runtime LLM)
- **Context:** The brief requires multilingual NDR resolution across English, Hinglish, Hindi, and Tamil, strict rule enforcement, zero PII sent to third-party AI logs, and low cost per rescued shipment (target ≤ ₹10).
- **Alternatives:** (a) External LLM with tool calling and prompt guardrails; (b) Hybrid LLM fallback for ambiguous text; (c) Local deterministic intent/entity engine.
- **Decision:** Deterministic rule-based engine (`src/lib/agent.ts`, `src/lib/reattempt-input.ts`) with server-side validation and neutral escalation to ops on ambiguity.
- **Rationale:** Guarantees zero hallucinations, zero unauthorized promises, zero PII leaving the server for inference, ₹0.00 token spend, and reproducible evaluation (`285/285` non-conflict pass).
- **Trade-offs:** Less flexible on novel phrasing than a strong LLM; escalates unclear requests rather than guessing.
- **Consequences:** All runtime costs reflect modeled messaging + infra only (`₹0` LLM spend). Any future LLM fallback must strip PII, propose structured intents only, and stay behind the same server validators.

## ADR-002: Strict Silent STOP Over One-Time Acknowledgment
- **Context:** The client brief and kickoff transcript state customers who say `STOP` must **never be messaged again**. The 15 supplied `opt_out` gold fixtures state `"confirm opt-out once, send nothing more"`.
- **Alternatives:** (a) Send one opt-out confirmation to match sample fixtures; (b) Send zero messages on or after `STOP` to obey the stricter brief.
- **Decision:** Send zero outbound messages on or after `STOP` (`messages: []`), persist the local block before calling TMS opt-out, cancel reminders/handoffs, and report the 15 fixtures separately as policy conflicts.
- **Rationale:** Legal/safety compliance and the authoritative client brief take precedence over conflicting fixture expectations.
- **Trade-offs:** Strict evaluator reports `285` pass / `15` conflicts rather than `300/300`.
- **Consequences:** Documented in `eval/stop-policy.ts`, `docs/discovery.md`, `README.md`, and `docs/PROGRESS.md`.

## ADR-003: Three Separate Sample Surfaces (14-Case Baseline + Static Showcase + Opt-In Demo Cases)
- **Context:** Visitors opening the demo URL expect to see a realistic populated operations dashboard immediately, while judges also need instant read-only TMS proof and isolated interactive mock-TMS cases that never pollute real KPIs or scheduler sweeps.
- **Alternatives:** (a) Auto-seed fake rows into Upstash Redis/SQLite on every visit; (b) Mix `sandbox_example: true` demo cases into operational KPIs and charts; (c) Keep three cleanly separated layers.
- **Decision:** Keep a checked-in 14-case read-only synthetic baseline (`src/lib/workspace-seed.ts`, client-side only when a session has zero live non-example cases), static reviewed `/showcase/[slug]` captures, and opt-in **Explore Demo Cases** (`POST /api/tms/examples`, `sandbox_example: true`) excluded from KPIs, charts, and `processAllDueReminders`.
- **Rationale:** Zero Redis/SQLite bloat, zero risk to `GET /api/cases`, `GET /api/metrics`, `POST /api/eval/*`, or cron jobs, and zero mixing between synthetic baseline records and interactive demo cases.
- **Trade-offs:** Seeded baseline cases are read-only until the user creates a live test case or clicks **Explore Demo Cases**.
- **Consequences:** Verified by client-side separation in `src/app/page.tsx` and backend isolation tests in `tests/integration.test.ts`.

## ADR-004: Upstash Redis REST + Atomic Lua Limiter (Fail-Closed in Production)
- **Context:** Mock TMS enforces 30 requests/minute/key across all callers. Vercel serverless executes multiple ephemeral instances where in-memory limiters drift.
- **Alternatives:** (a) Per-instance token bucket; (b) Postgres advisory locks + external rate-limit SDK; (c) Zero-dep Upstash Redis REST with atomic Lua scripts and `node:sqlite` locally.
- **Decision:** Upstash Redis REST with Lua scripts for fixed-window limiting, `Retry-After` sharing, and compare-and-delete leases. Fail closed (`503`) when `REQUIRE_SHARED_REDIS=true` and Redis is unavailable.
- **Rationale:** Zero extra npm dependencies, works across serverless instances, keeps local development effortless with built-in `node:sqlite`.
- **Trade-offs:** Fixed-window rollover can permit minor edge bursts; requires Redis availability in production.
- **Consequences:** Verified by concurrent multi-process worker tests and production `/api/health`.

## ADR-005: AES-256-GCM Envelope for Private Address Correction
- **Context:** Customer addresses, drafts, and free-text messages must stay protected in storage and out of shared queue projections.
- **Alternatives:** (a) Store plaintext and redact only on read; (b) Seal sensitive fields with server-only AES-256-GCM (`ADDRESS_DATA_KEY`) bound to `conversation_id` and `demo_session_id`.
- **Decision:** AES-256-GCM envelope (`src/lib/address-protection.ts`) with owner-only `private, no-store` review endpoint and proposal revision check before writing to TMS.
- **Rationale:** Prevents accidental leakage in shared projections/backups and rejects stale confirmations after edits.
- **Trade-offs:** Key loss makes sealed address data unreadable (preserved intact rather than overwritten; unrelated flows and STOP remain active).
- **Consequences:** Requires `ADDRESS_DATA_KEY` across all instances of an environment.

## ADR-006: Upstash QStash Over Vercel Hobby Daily Cron
- **Context:** The kickoff requires one reminder (default 20 min) followed by ops handoff (default 20 min) plus recurring NDR polling even when webhooks exist.
- **Alternatives:** (a) Vercel Hobby native cron (once/day); (b) Upstash QStash UTC schedules (`*/5` poll, `*/10` reminders).
- **Decision:** Leave `vercel.json` free of an inadequate daily cron and run two authenticated QStash schedules targeting `/api/cron/poll` and `/api/cron/reminders`.
- **Rationale:** 432 deliveries/day stays within QStash Free's 1,000/day allowance and actually satisfies the 20m/20m workflow.
- **Trade-offs:** Requires external schedule configuration and verification of live delivery bodies.
- **Consequences:** Documented in `docs/deployment.md`.
