# DellOS | NDR Rescue — Progress Log

Last updated: 2026-12-21 (Phase A)

## Current Phase
- **Phase A complete** (Repo, pilot pack, TMS sandbox probe, discovery note).
- Next: **Phase B** — Project scaffold (Next.js + TS + Tailwind), persistence store, TMS client (rate limit, pagination, retries, idempotency, uncertain-write reconciliation), webhook + poller, and exact evaluator hooks.

## Completed Work
### Phase A — Discovery & Recon
- Inspected workspace: clean repo on `main`, remote `https://github.com/26rao/DellOS`.
- Verified GitHub repo eligibility: **PUBLIC**, created `2026-12-21T14:22:33Z` (after 21 Dec 12 AM IST unlock).
- Toolchain verified: Node `v24.4.1`, npm `11.4.2`, Python `3.13.6`, git `2.50.1`, Vercel CLI `59.0.0`.
- Probed live TMS sandbox (`https://d2fx6o52qv8n2b.cloudfront.net/`):
  - Auth: `Authorization: Bearer <key>` (create via `POST /v1/sandbox/tenants {"name"}` → `tenant_id`, `api_key`, `ndr_events`).
  - `GET /v1/ndr?status=open|closed&page=1&per_page=50` (supports `?awb=`; returns `data`, `page`, `per_page`, `total`, `next_page`). Note: missing AWB returned random 500 `INTERNAL` upstream timeout in probe.
  - `GET /v1/shipments/{awb}` returns shipment state + `timeline`.
  - `GET /v1/pincodes/{pincode}` returns `{pincode, valid, serviceable}` (e.g., `560038` valid+serviceable, `41102` invalid, `999999` valid+not serviceable).
  - `POST /v1/shipments/{awb}/reattempt` returns `status: "REATTEMPT_SCHEDULED"`; bad/Sunday date → `422 BAD_DATE`; bad slot → `422 BAD_SLOT`; opted-out → `409 OPTED_OUT`.
  - `POST /v1/shipments/{awb}/address` updates address; unserviceable pincode → `422 NOT_SERVICEABLE`.
  - `POST /v1/shipments/{awb}/payment-mode` (`{"mode":"prepaid"}`) → `payment_mode: "PREPAID_PENDING"`, `payment_link`.
  - `POST /v1/shipments/{awb}/rto` (`{"reason"}`) → `status: "RTO_CONFIRMED"`.
  - `POST /v1/shipments/{awb}/opt-out` (`{}`) → `opted_out: true`.
  - Writes accept `Idempotency-Key` header.
- Inspected pilot pack v1.1 zip (`dellivery_pack_v1.1.zip`): 2,000 NDR events across 10 brands, 300 sample conversations (EN: 94, Hinglish: 88, HI: 69, TA: 49; 9 action classes).
- Created `docs/discovery.md` (≤ 2 pages) documenting users, workflow, measurable goals, scope/non-scope, risks, and **STOP policy conflict**.
- Created `.gitignore` protecting secrets, DB files, and build artifacts.

## Key Decisions
1. **Stack**: Next.js (App Router, TypeScript, Tailwind CSS) — single unified repo & deployment serving the Ops Console, WhatsApp-style Web Chat, and exact `/api/eval/...` hooks.
2. **Persistence**: Pluggable store supporting:
   - Upstash Redis REST (zero deps, plain `fetch`) when `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` are set (safe across Vercel serverless instances).
   - Local SQLite (`node:sqlite` built into Node 24) / JSON file for local dev, tests, and persistent single-node hosts.
   - Clearly reported backend type on `/api/health`.
3. **Agent architecture**: Deterministic multilingual parser + state machine (EN, Hinglish, Hindi script, Tamil script) enforcing all client rules in code, with **optional** LLM fallback adapter (`GEMINI_API_KEY` or `OPENAI_API_KEY`) that always masks PII before calling the model and filters output before returning. Default mode costs ₹0/msg in LLM tokens and achieves fast, reproducible evals.
4. **STOP policy conflict**: Follow the stricter client brief (**0 outbound messages after STOP**, immediate local block, cancel reminders, call TMS `/opt-out`, preserve local block even on failure). Explicitly report the conflict against the 15 sample cases expecting one confirmation; keep `OPT_OUT_SEND_CONFIRMATION=false` default.
5. **Reminder timing assumption**: Configurable via `REMINDER_DELAY_MINUTES` (default `20` min, since brief requires reaching within 30 min and sending max 1 reminder before ops handoff).
6. **Metrics honesty**: Distinguish *TMS-confirmed actions* from *actual delivered/rescued*; show Rescue % as *Unavailable* when final delivery data is absent.

## Blockers / Open Checks
- No LLM API key set in local env (optional; deterministic multilingual engine works without one).
- Need to verify Vercel CLI login (`vercel whoami` still completing in background or needs login if not authed).

## Commands to Run
- Next phase will initialize `package.json`, `npm run dev`, `npm test`, `npm run eval`.
