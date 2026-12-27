# Testing and Evaluation Guide

## Commands

| Command | Purpose |
|---|---|
| `npm test` | Runs Node test runner on `tests/integration.test.ts` and `tests/concurrency.test.ts` (65 tests). |
| `npm run eval` | Runs the 300-conversation pilot harness (`eval/run-eval.ts`) via real orchestrator + `TmsClient` behind a mocked TMS fetch boundary. Writes `eval/results/latest.json` (gitignored). |
| `npm run typecheck` | Runs `tsc --noEmit`. |
| `npm run build` | Builds the production Next.js bundle (`next build`). |

There are no Python or Vitest suites in this repository.

## Coverage Highlights

- **Practice-example isolation:** `computeMetrics` excludes `sandbox_example: true`, `processCaseReminder` and `processAllDueReminders` skip overdue reminders and handoffs on practice examples while still processing real cases, `human_takeover` / `opted_out` take precedence in `getReminderAction`, and session ownership isolates reads/writes across browsers.
- **STOP policy:** `eval/stop-policy.ts` inspects **every turn from `stopIndex` onward** (not just the final turn). Regression tests cover immediate post-STOP replies, silence followed by later replies, STOP during pending reminder, STOP during pending handoff, STOP racing an active confirmation, and repeated STOP across English, Hindi, and Tamil.
- **TMS reliability:** Pagination (`next_page` until `null`), scheduled cursor advancement + page-1 refresh, interrupted import recovery, `429` `Retry-After` recovery, atomic Redis Lua rate limiting (and fail-closed `503` when `REQUIRE_SHARED_REDIS=true`), incomplete `2xx` rejection, lost write-response reconciliation via `GET /v1/shipments/{awb}`, and exhausted uncertain writes (`ACTION_UNCERTAIN`).
- **Concurrency & evaluator contract:** Cross-process worker tests (`tests/concurrency.test.ts`) serialize duplicate confirmations, intent pivots, and STOP vs due reminder against SQLite. HTTP handler tests verify exact request/response shapes for `POST /api/eval/conversations` and `POST /api/eval/conversations/{id}/messages`, `ENABLE_EVAL_HOOKS` gating (`403` when off), and waiting for synchronous TMS read-back before returning.
- **Safety & privacy:** PII masking, `sanitizeCase` field stripping, AES-256-GCM encode/decode, owner-only `private, no-store` address review, stale proposal rejection, forbidden-promise guard (including operator replies), brand language/action allowlists, and static showcase non-addressability.

## Latest Local Results (2026-12-27)

- `npm test`: **65/65 pass** (see latest run in `docs/PROGRESS.md`).
- `npm run eval`: **285 pass, 0 fail, 15 STOP-policy conflicts** (`en`: 87/0/7, `hinglish`: 85/0/3, `hi`: 67/0/2, `ta`: 46/0/3; `llm_calls: 0`; modeled estimate ₹319.40).
- Live disposable mock-TMS 2,000-record verification: **40 pages × 50**, **2,000 unique `ndr_id` and `awb`**, **0 duplicates**, `next_page: null`, automatic retries on real HTTP `500`s on pages 19 and 20, 30 req/min wait enforced (**61.5s**).
