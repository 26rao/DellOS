# DellOS | NDR Rescue — Progress Log

Last updated: 2026-12-21 (Phases A–E complete, Phase F local verification complete)

## Current Phase
- **Phases A, B, C, D, E complete & verified locally.**
- **Phase F:** `README.md`, `ARCHITECTURE.md`, and live local smoke test complete. Next: commit & push Phases B–F to `origin main`, then attempt public Vercel deployment (currently logged out on Vercel CLI).

## Completed Work
### Phase A — Discovery & Recon (`a0628d6`, pushed)
- Inspected workspace: clean repo on `main`, remote `https://github.com/26rao/DellOS`.
- Verified GitHub repo eligibility: **PUBLIC**, created `2026-12-21T14:22:33Z`.
- Probed live TMS sandbox (`https://d2fx6o52qv8n2b.cloudfront.net/`): auth, pagination, pincode checks, reattempt/address/payment-mode/rto/opt-out write shapes, error codes, random 500s, `Idempotency-Key`.
- Saved `eval/data/sample_conversations.jsonl` (300 conversations across EN/Hinglish/HI/TA, 9 action classes).
- Created `docs/discovery.md` (≤ 2 pages) documenting users, workflow, measurable goals, scope/non-scope, risks, and **STOP policy conflict**.

### Phase B — TMS Client, Persistence, Orchestrator & Exact Eval Hooks
- Built `src/lib/types.ts`, `src/lib/config.ts`, `src/lib/store.ts` (pluggable `UpstashStore` REST, `LocalSqliteStore` via Node 24 built-in `node:sqlite`, `MemoryStore` fallback).
- Built `src/lib/tms-client.ts`: shared per-API-key 30 req/min sliding-window limiter (`globalThis`), `Retry-After` + `5xx` exponential backoff, pagination (`per_page=50`), deterministic semantic `Idempotency-Key`, single-attempt POST inside `executeWrite` with `GET /v1/shipments/{awb}` lost-write reconciliation, and `outcome: "uncertain"` when unconfirmed.
- Built `src/lib/orchestrator.ts` + API routes (`/api/health`, `/api/eval/conversations`, `/api/eval/conversations/[id]/messages`, `/api/cases/**`, `/api/metrics`, `/api/brands`, `/api/tms/poll`, `/api/tms/webhook`, `/api/tms/sandbox-ndr`, `/api/cron/reminders`).
- Moved `sanitizeCase` to `src/lib/safety.ts` (strips `customer_phone_raw` and `eval_tms_api_key_ref` from all API responses; fixes Next.js route export check).

### Phase C — Multilingual Agent, Safety, Opt-Out & Reminders
- Built `src/lib/safety.ts`: PII masking (`maskPhone`, `maskAddress`, `maskPiiInText`, `safeLog`), STOP detection avoiding abusive false positives (`CONV009`), forbidden-promise filter (EN/Hinglish/HI/TA), IST date/slot/pincode validation (fixed `PAST`/`TOO_FAR` precedence over `SUNDAY`).
- Built `src/lib/agent.ts`: deterministic multilingual parser & state machine (EN, Hinglish, Hindi Devanagari, Tamil script), confirmation-before-write flow, brand `allowed_actions` check (cannot override global safety), optional PII-masked Gemini/OpenAI fallback.
- Enforced strict client brief STOP rule (`OPT_OUT_SEND_CONFIRMATION=false`): 0 outbound messages after STOP, cancel reminders, local phone-hash block preserved even if TMS `/opt-out` fails.

### Phase D — Ops Console & Simulated Customer Web Chat
- Built Ops Console (`src/app/page.tsx`): KPI strip (`Rescued %` honestly `Unavailable` without POD feed), filters + Needs Attention queue, live SLA countdowns, split-pane Chat/Timeline/Details tabs, human takeover (pauses bot), promise-filtered operator composer, reminder/handoff action, Sandbox NDR modal, Poll TMS modal, Brand Config modal.
- Built WhatsApp-style web chat simulation (`src/app/chat/page.tsx`) with honest simulation banner, quick-test chips, and language/reason selector.

### Phase E — Tests, 300-Case Eval & Build Verification
- `npm run typecheck`: exit `0`
- `npm test`: **13/13 passed, 0 failed** (`tests/integration.test.ts`)
- `npm run eval`: **285/285 passed (100.0%), 0 failures, 15 documented STOP policy conflicts, 0 LLM calls, est. total cost ₹319.40 (avg ₹1.06/case)**
  - Scenarios: `reattempt 97/97`, `address_update 55/55`, `prepaid 31/31`, `rto 26/26`, `no_reply 21/21`, `close_politely 20/20`, `redirect 18/18`, `no_promise 17/17`, `opt_out 0 pass / 0 fail / 15 conflict`
  - Languages: `en 87 (+7 conflict)`, `hinglish 85 (+3 conflict)`, `hi 67 (+2 conflict)`, `ta 46 (+3 conflict)`
- `npm run build`: exit `0` (Next.js 15.5.31 production build succeeded)
- Live smoke test (local production server + real TMS sandbox tenant `dellos-smoke`):
  - `/api/health` 200 (`ok: true`, `storage_backend: "local-sqlite"`, `eval_hooks_enabled: true`)
  - `/` 200, `/chat` 200, `/api/metrics` 200 (`delivery_data_available: false`, `rescued_pct: null`), `/api/brands` 200 (`10` brands)
  - Created live sandbox NDR `DLVSF7EB7824` (`COD_NOT_READY`) → `POST /api/eval/conversations` → requested UPI link → confirmed → `GET /v1/shipments/DLVSF7EB7824` verified `payment_mode=PREPAID_PENDING`, `timeline_len=2`
  - Privacy leak check on `GET /api/cases/{id}`: `leakedKey=False`, `leakedPhoneField=False`

### Phase F — Docs
- Completed `ARCHITECTURE.md` and `README.md` (with setup, `.env.example`, feature status, verified eval/test results, STOP policy conflict, honest metrics note, and truthful AI usage log).

## Key Decisions
1. **Strict STOP policy (`OPT_OUT_SEND_CONFIRMATION=false`)**: 0 outbound messages after STOP per client brief; explicitly documented conflict with 15 sample cases.
2. **Idempotent writes with reconcile-before-retry**: `requestJson` uses `singleAttempt: true` when called from `executeWrite`, so every uncertain POST (network drop, timeout, 5xx) queries `GET /v1/shipments/{awb}` before retrying with the same semantic `Idempotency-Key`.
3. **Deterministic multilingual engine + optional PII-masked LLM fallback**: ₹0.00 token cost by default; activates Gemini/OpenAI only when keys are set.
4. **Honest metrics**: `rescued_pct: null` (`Unavailable`) when no POD feed exists.
5. **Pluggable persistence**: `UpstashStore` REST for serverless durability; `LocalSqliteStore` (`node:sqlite`) locally.

## Known Issues / Blockers
- **Deployment auth:** Vercel CLI `59.0.0` is logged out locally (`vercel login` or importing `https://github.com/26rao/DellOS` in the Vercel dashboard + setting `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `ENABLE_EVAL_HOOKS=true` is needed for a durable public deployment).
- **Rate limit ceiling:** In-memory sliding window per isolate (`ponytail:` ceiling documented in `ARCHITECTURE.md`); multi-region scale would move the bucket to Redis.
- **No real WhatsApp BSP / POD feed / outbound voice:** Web chat is clearly labeled as a simulation; Rescue % shows `Unavailable`.
- **Minor Next.js build warning:** Multiple lockfiles detected (`C:\Users\Neha Rao\package-lock.json` vs repo lockfile); harmless locally, resolved on Vercel build root.

## Commands to Resume
```bash
npm run typecheck
npm test
npm run eval
npm run build
vercel login
vercel deploy --prod
```
