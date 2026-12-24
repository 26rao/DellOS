# DellOS | NDR Rescue — Progress Log & Submission Audit

Last updated: 2026-12-24 (Complete FDE Pass: Phases 1–5 finished; live deployment & QStash still manual blockers)

## Phase 2–5 Execution Summary (2026-12-24)
- **Phase 2 bugs found & fixed (`src/lib/agent.ts`, `src/lib/orchestrator.ts`, `src/app/page.tsx`, cron/webhook routes):**
  1. **Cancellation / RTO flow bugs:** Bare `"cancel"` on RTO confirmation matched `isNegativeConfirmation` and cleared `pending_action`; `"yes, cancel it"` / `"haan cancel kar do"` / `"ஆம் ரத்து செய்"` looped confirmation; bare cancel and reasons (`ordered by mistake`, `bought elsewhere`, `delivery delayed`, `no longer needed`) missed `isRtoRequest`; negated cancel (`"don't cancel, send tomorrow"`) / negated prepaid (`"no online payment"`) lacked guards. Fixed with `extractCancelReason`, `isNegatedCancel`, `isNegatedPrepaid`, `isAffirmativeForPending`, and operator-asked-reason multi-turn detection.
  2. **Stale `pending_action` on intent change:** Pivoting from RTO to a partial follow-up (e.g., `"don't cancel, send tomorrow"`) left old `pending_action` active. Added `clearPending: true` on new-intent `ask_followup` decisions.
  3. **Concurrent/duplicate confirmation status regression (caught by new regression test!):** Double-tapping `"Yes, correct"` caused the second turn to fall through to unclear fallback and overwrite `RESOLVED_REATTEMPT` back to `AWAITING_CUSTOMER`. Added `already_confirmed` (`DUPLICATE_CONFIRMATION_IGNORED`) and prevented unclear fallbacks from regressing confirmed statuses.
  4. **In-process per-conversation queue (`withCaseQueue`):** Serializes concurrent turns cleanly on one isolate while deterministic semantic `Idempotency-Key` protects cross-isolate writes.
  5. **Operator takeover clarity:** `sendOperatorMessage` timeline now notes whether automation is paused or still active; composer displays an inline amber warning when `!human_takeover && !opted_out`.
  6. **Timing-safe secret comparison:** Reused existing `isCronAuthorized` and `safeTokenEqual` in `/api/cron/poll`, `/api/cron/reminders`, and `/api/tms/webhook`.
- **Phase 3 live mock-TMS end-to-end verification (fresh isolated tenant, `LOCAL_DB_PATH` scratch DB, ports `3201`/`3202`, stopped afterward):**
  - `POST /api/tms/poll`: Poll 1 `fetched=5, created=5, deduplicated=0` → Poll 2 `fetched=5, created=0, deduplicated=5`.
  - Exact eval hooks (`POST /api/eval/conversations` + `/{id}/messages`):
    - Reschedule + Tamil repeat + different slot: `REATTEMPT_SCHEDULED`, `date=2026-12-25`, `slot=morning`, **`reattempt_events=1`**, `dup_prevented=true`, `change_held=true`, `leaked_key=false`, `line1_redacted=true`.
    - Address correction: invalid 5-digit `41102` rejected, unserviceable `411001` rejected (verified via `GET /v1/pincodes/411001` returning `serviceable: false`), serviceable `400013` proposed + confirmed → TMS updated (`pincode="400013"`, `line1="Flat 302, Green Park"`, `landmark="SBI ATM"`).
    - Prepaid switch: TMS `payment_mode="PREPAID_PENDING"`, `has_link=true`.
    - Cancellation/RTO (`Please cancel` → operator `"Why would you like to cancel?"` → `"Ordered by mistake"` → `"cancel"`): TMS **`status="RTO_CONFIRMED"`**.
    - STOP opt-out: `reply_count_after_stop=0`, TMS **`opted_out=true`**.
  - Timing-safe auth: `cron/reminders` bad=`401`, ok=`200`; `tms/webhook` bad=`401`.
- **Phase 5 verified checks:**
  - `npm run typecheck`: exit `0`
  - `npm test`: **`30/30` passed, `0` failed**
  - `npm run eval`: **`285/285` non-conflict (`285/300` overall), `0` failures, `15` STOP policy conflicts, `0` LLM calls (`₹0.00`), modeled cost `₹319.40`** (avg `₹1.06/case` — NOT billed spend).
  - `npm run build`: exit `0` (Next.js `15.5.31`; `/` = `19.5 kB`, `/chat` = `4.52 kB`).
- **Remaining blockers (external account access):** Live Upstash Redis, Vercel env vars (`TMS_API_KEY`, `ENABLE_EVAL_HOOKS=true`, `CRON_SECRET`, `WEBHOOK_SECRET`), two Upstash QStash `*/10 * * * *` schedules (`/api/cron/poll`, `/api/cron/reminders`), and public incognito verification must be completed manually.

## Phase 1 — Complete Gap Audit (2026-12-24)

> **Status honesty:** This project is **NOT submission-ready yet** while public deployment, live Upstash Redis, and scheduled polling/reminders remain unverified on the hosting account. Local, mock-TMS sandbox, and deployed results are explicitly separated below.

| Requirement | Implemented? | Evidence | Missing / Unverified | Priority |
|---|---|---|---|---|
| **M1 Discovery note (`docs/discovery.md`, ≤ 2 pages)** | Yes | 60 non-empty lines, covers users, workflow, metrics, scope/non-scope, risks, STOP conflict, Week-1 rollout plan. | None | Done |
| **Submission docs (`README.md`, `ARCHITECTURE.md`, `.env.example`, AI log)** | Partial | All files present with architecture diagram, data model, trade-offs, truthful AI usage log. | `README.md` lines 12/178/223 are stale (mention old `vercel.json` daily cron & `25/25` tests instead of `26/26` + latest UI commit `cbe6bfc`). | P2 |
| **TMS ingestion & polling (paginated, deduped)** | Yes (local/sandbox) | `TmsClient.listOpenNdrs` paginates `next_page` (`per_page=50`); `startConversationFromNdr` dedupes by `ndr_id`; `pollTmsOpenNdrs` tested in `tests/integration.test.ts`. | Live automated `*/10 * * * *` polling via QStash not verified on Vercel. | P1 |
| **TMS 30 req/min/key rate limit & retries/backoff** | Yes (local/unit) | `TmsClient` uses atomic Upstash Redis Lua `EVAL` + `Retry-After` block key (`REQUIRE_SHARED_REDIS` fails closed `503`), serialized local sliding-window fallback, `429`/`5xx` exponential backoff. Tested with mocked Redis & fetch. | Live multi-isolate Upstash Redis rate limiting not verified on Vercel. | P1 |
| **TMS idempotency, lost-write reconciliation & no duplicate bookings** | Yes (local/sandbox) | Semantic `Idempotency-Key`, `executeWrite` runs `singleAttempt: true` + `GET /v1/shipments/{awb}` reconcile before retry, exhausts to `ACTION_UNCERTAIN`. Tested locally & on real mock TMS sandbox (`DLVSBE7D8ADA`, `tms_reattempt_events=1`). | Concurrent same-case `handleCustomerMessage` calls rely on TMS `Idempotency-Key` (no per-case lock yet). | P1 |
| **Conversation outcomes (all 5 NDR reasons, EN/Hinglish/HI/TA)** | Partial | Eval `285/285` non-conflict (`0` fail, `15` STOP conflicts) across EN/Hinglish/HI/TA + novel non-copied tests. | **Real bugs found in `agent.ts`:** (1) bare `"cancel"` on RTO confirmation matched `isNegativeConfirmation` & cleared `pending_action`; (2) `"yes cancel it"`/`"haan cancel kar do"` looped confirmation; (3) bare cancel & cancel reasons (`"ordered by mistake"`, `"bought elsewhere"`, `"delayed too much"`) missed `isRtoRequest`; (4) negated cancel (`"don't cancel, send tomorrow"`) / negated prepaid (`"no online"`) lacked guards; (5) stale `pending_action` not cleared on intent switch to partial follow-up; (6) operator-asks-reason follow-up dropped intent when customer replied with a reason. | **P0** |
| **Date/slot/pincode validation & confirmation** | Yes (local/sandbox) | IST today..+3d, no Sundays, `morning/afternoon/evening`, `GET /v1/pincodes/{pin}` verified before write-back; confirmation required. | Re-verify after Phase 2 `agent.ts` fixes. | P0 |
| **Optional LLM fallback (PII-masked, structured/safe)** | Yes (disabled in demo) | `tryMaskedLlmFallback` (`GEMINI_API_KEY`/`OPENAI_API_KEY`) masks PII via `maskPiiInText`, runs only on unclear fallbacks, output filtered by `enforceNoForbiddenPromises`. Tested via fetch intercept. | Disabled in demo (no API key configured; `₹0.00` token cost). Not tested against live LLM endpoint. | P3 |
| **TMS write-back & per-shipment timeline** | Yes (local/sandbox) | Live mock TMS confirmed reattempt, prepaid, and duplicate prevention. Timeline tracks calls, retries, reconciliations, safety blocks, disputes, operator actions. | `sendOperatorMessage` timeline doesn't flag when automation is still active (takeover off). Re-verify all 4 write-backs (reattempt, address, prepaid, RTO) + opt-out on fresh sandbox tenants in Phase 3. | P1 |
| **Human takeover** | Yes (local/unit) | `setHumanTakeover` pauses bot replies (`AUTOMATION_PAUSED`) while allowing `STOP` to execute immediately. | UI composer doesn't warn when sending manual operator msg while takeover is **off**. | P1 |
| **Ops console, filters, recovery flow & required KPIs** | Yes (local/headless Chrome) | Cohesive light-surface UI (`cbe6bfc`) at `1440×900` shows all 4 KPIs (zero truncation, honest `Rescued % = Unavailable`), interactive Recovery Flow (exception branch), clickable donut, tabs, filters, drawer `3×2` clarity grid, top-bar hierarchy. | True `390px` mobile screenshot clamped to `~500px` on Windows headless Chrome; no screen recording captured. | P2 |
| **Customer simulated web chat (`/chat`)** | Yes (local/headless Chrome) | WhatsApp-style simulated chat clearly labeled as simulation, Tamil/HI/Hinglish/EN text, sending/error/retry states, no fake typing/receipts. | Not real WhatsApp BSP (intentionally labeled). | Done |
| **Safety: STOP, PII masking, forbidden promises** | Yes (local/sandbox) | Strict `OPT_OUT_SEND_CONFIRMATION=false` (0 outbound msgs after STOP, local phone-hash block kept even if TMS fails, cancels reminders, runs during takeover); `sanitizeCase` + `safeLog` + `maskPiiInText`; promise filter on bot & operator replies. | Public demo returns unmasked `messages[]` so Ops Console stays readable (acceptable for sandbox, residual risk for real PII — document honestly). | P1 |
| **Exact automated evaluator hooks** | Yes (local multi-server) | `POST /api/eval/conversations` & `POST /api/eval/conversations/{id}/messages` match exact paths/shapes, gated by `ENABLE_EVAL_HOOKS`, wait for TMS write-back before replying. Tested across 2 separate Node processes on same SQLite DB & live mock TMS. | Public Vercel deployment test pending live hosting setup. | P1 |
| **Auth / machine endpoint hardening** | Partial | `OPS_ACCESS_TOKEN` blocker removed for open sandbox demo; `CRON_SECRET` & `WEBHOOK_SECRET` fail closed (`503`/`401`); `sandbox-ndr` isolates public callers onto fresh tenants (`10/min/IP`). | `cron/poll`, `cron/reminders`, and `tms/webhook` use `!==` instead of existing `safeTokenEqual` timing-safe helper. | P1 |
| **Live polling, reminders & public deployment** | **No (blocked on account access)** | Code & distributed locks ready (`/api/cron/poll`, `/api/cron/reminders`, Upstash Redis store). | Vercel env vars, live Upstash Redis, two QStash `*/10 * * * *` schedules, and public incognito verification unverified (user forbade accessing Vercel/Upstash accounts). | **Blocker** |
| **300-case eval & ₹ cost estimate** | Yes (local) | `npm run eval`: `285/285` non-conflict (`285/300` overall), `0` fail, `15` STOP policy conflicts, `0` LLM calls, modeled `₹319.40` (`₹1.06/case`, NOT billed spend). | Must re-run after Phase 2 fixes; cannot claim hidden-test performance. | P0 |

## Current Status
- **UI/UX redesign (`src/app/page.tsx`, `src/app/chat/page.tsx`):** Completed using Delhivery One / Shiprocket layout references (original DellOS styling, zero copied branding/business rules). Zero backend/business/eval-hook changes.
- **Code, tests, build, and local API/TMS smoke checks:** All passing.
- **Deployment:** **Not deployed / untouched per user instruction** (manual dashboard instructions provided; no Vercel/Upstash access performed after user stop).
- **Visual browser QA (desktop/mobile):** **Untested** because Chrome remote debugging (`DevToolsActivePort`) was unavailable in this environment.
- **GitHub repo eligibility (verified via GitHub API):** `26rao/DellOS`, `private: False`, `created_at: 2026-12-21T14:22:33Z`, `default_branch: main`.
- **LLM status in demo:** Disabled / not configured (no `GEMINI_API_KEY` or `OPENAI_API_KEY`); deterministic multilingual engine handles all flows with `₹0.00` token cost.

## Submission Audit Table

| Requirement | Implemented | Evidence / Test | Gap |
|---|---|---|---|
| **M1 Discovery note (`docs/discovery.md`, ≤ 2 pages)** | Yes | 60 non-empty lines, 1,157 words; fixed webhook path to `/api/tms/webhook`. Covers users, workflow, measurable goals, scope/non-scope, risks, STOP conflict, Week-1 rollout metrics. | None |
| **M2 TMS rate limiter (30 req/min/key)** | Yes | `src/lib/tms-client.ts`: atomic Upstash Redis Lua `EVAL` (`dellos:rl:{hash}` + `dellos:rl:block:{hash}` on `429 Retry-After`), fallback to serialized `globalThis` sliding window. Tested in `tests/integration.test.ts` (`Shared atomic Redis rate limiter...`, `429 Retry-After...`). | Fixed 60s Redis window (atomic); live Redis test pending deploy env vars. |
| **M2 Pagination, retries/backoff, dedupe** | Yes | `listOpenNdrs` loops `next_page` (`per_page=50`), `requestJson` retries `429`/`5xx` with backoff+jitter, `startConversationFromNdr` dedupes by `ndr_id`. Tested (`TMS pagination...`, `Duplicate NDR event...`). | None |
| **M2 Idempotency & lost-write reconciliation** | Yes | Deterministic semantic `Idempotency-Key`; `executeWrite` uses `singleAttempt: true` so every uncertain POST calls `GET /v1/shipments/{awb}` before retry. Tested (`Lost write response reconciles...`, `Exhausted uncertain write...`, `Uncertain TMS write marks case ACTION_UNCERTAIN...`). | None |
| **M2 Poll even if webhooks exist** | Yes | `POST /api/tms/poll` + `POST /api/tms/webhook` (both dedupe via `ndr_id`). | Webhook requires public URL to receive live TMS pushes. |
| **M3 All 5 NDR reasons & structured outcomes** | Yes | Reattempt, address+landmark+pincode, prepaid UPI link, RTO, refusal, off-topic, abuse, no-reply reminder. Verified by 300-case eval (`285/285` non-conflict, `0` fail) + novel HI/Hinglish/TA test. | None |
| **M3 Date/slot/pincode validation** | Yes | IST today..+3d, Sunday/past/too-far rejected, `GET /v1/pincodes/{pin}` verified. Tested (`Date validation...`, `Invalid Sunday date & unserviceable pincode...`). | None |
| **M3 Multilingual (EN/Hinglish/HI/TA scripts)** | Yes | Eval across EN (87+7), Hinglish (85+3), HI (67+2), TA (46+3) + **non-copied** Hindi, Hinglish, and Tamil test (`Novel non-copied...`). | Fixed `isAffirmativeConfirmation` for multi-token Hindi (`जी हाँ, ठीक है`). |
| **M3 One reminder then ops handoff** | Yes | `processCaseReminder` sends max 1 reminder, then sets `HANDED_TO_OPS`; `REMINDER_DELAY_MINUTES` configurable (default `20`m). Tested in eval (`no_reply 21/21`) & `CRON_SECRET` HTTP check (`401`/`200`). | `vercel.json` changed to daily (`0 9 * * *`) for Hobby plan; 10m scheduling needs Vercel Pro or external cron hitting `/api/cron/reminders`. |
| **M4 Write-back & per-shipment timeline** | Yes | Verified on live TMS sandbox via HTTP (`DLVSEB39A64C` → `REATTEMPT_SCHEDULED 2026-12-23 afternoon`; earlier `DLVSF7EB7824` → `PREPAID_PENDING`). Timeline records calls, retries, reconciliations, blocks, operator actions. | None |
| **M5 Ops console, takeover & honest metrics** | Yes | `/` returns `200`, live filters, Needs Attention queue, SLA countdown, timeline, brand config modal, takeover pauses automation (`Human takeover pauses bot...`), `rescued_pct: null` (`Unavailable` without POD). | Open pilot demo (`OPS_PASSCODE` reserved/unused, now documented honestly). |
| **M6 PII masking (prompts, logs, APIs)** | Yes | `maskPiiInText` + `safeLog` + `sanitizeCase` (now also redacts `address.line1`/`landmark`, `draft_address`, `pending_action` street fields). Tested via fetch-intercept LLM prompt test, `sanitizeCase` unit test, and live HTTP leak check (`key=False`, `rawPhone=False`, `line1Redacted=True`). | None |
| **M6 No forbidden promises & STOP opt-out** | Yes | Promise filter enforced on bot & operator messages (EN/HI/TA). Strict `OPT_OUT_SEND_CONFIRMATION=false` (0 msgs after STOP), cancels reminders, blocks phone hash locally even if TMS fails, executes even during human takeover. | Documented conflict with 15 sample `opt_out` cases expecting 1 confirmation message. |
| **Exact evaluator hooks (HTTP + persistence)** | Yes | `POST /api/eval/conversations` & `POST /api/eval/conversations/{id}/messages` tested live over HTTP across **two separate server processes** (kill S1, start S2 on same SQLite DB, confirm TMS write-back completed before reply) + `ENABLE_EVAL_HOOKS=false` → `403`. | Public Vercel test pending deploy login + Upstash Redis env vars. |
| **Customer chat simulation (`/chat`)** | Yes | `/chat` returns `200`, clearly labeled as a web chat simulation (no real WhatsApp BSP). | Not real WhatsApp delivery (intentionally labeled). |
| **Eval harness (300 cases) & honest ₹ cost** | Yes | Runs real orchestrator + `TmsClient` with mocked `fetchImpl` boundary. Prints exact modeled breakdown: `300 × ₹0.15 infra (₹45.00) + 784 msgs × ₹0.35 assumed WhatsApp (₹274.40) + ₹0.00 LLM = ₹319.40`. | Modeled estimate, NOT billed spend; 15 STOP policy conflicts reported separately from 285 passes (`285/300` overall). |
| **Docs & AI authorship transparency** | Yes | `README.md`, `ARCHITECTURE.md`, `.env.example`, `docs/discovery.md`, truthful AI usage log. | User must review hackathon AI-assistance rules before checking submission authorship declaration. |
| **Public deployment** | **No** | `vercel whoami` → `Logged out`. | User must run `vercel login` / import repo on Vercel, configure Upstash Redis + `ENABLE_EVAL_HOOKS=true`, and verify live URL. |

## Verified Results (2026-12-22)
- `npm run typecheck`: exit `0`
- `npm test`: **19/19 passed, 0 failed**
- `npm run eval`: **285/285 non-conflict (`285/300` overall), 0 failures, 15 STOP policy conflicts, 0 LLM calls (`₹0.00`)**
  - Cost breakdown (modeled estimate, NOT billed): `300 × ₹0.15 infra = ₹45.00` + `784 outbound msgs × ₹0.35 assumed WhatsApp = ₹274.40` + `₹0.00 LLM = ₹319.40` (avg `₹1.06/case`)
- `npm run build`: exit `0` (Next.js `15.5.31`)
- Multi-server HTTP + live TMS sandbox check:
  - Server #1 (`3102`): created `DLVSEB39A64C` (`CUSTOMER_NOT_REACHABLE`) → `POST /api/eval/conversations` → Turn 1 confirmation prompt (`2026-12-23 afternoon`).
  - Killed Server #1 → started Server #2 (`3103`) on same `LOCAL_DB_PATH` → Turn 2 (`Yes, correct`) completed TMS write-back before replying.
  - Real `GET /v1/shipments/DLVSEB39A64C`: `status=REATTEMPT_SCHEDULED next_date=2026-12-23 next_slot=afternoon`.
  - Leak check on `GET /api/cases/{id}`: `key=False`, `rawPhone=False`, `line1Redacted=True`.
  - Cron auth check on `GET /api/cron/reminders`: `401` without secret, `200` with secret.
  - Server #3 (`3104`, `ENABLE_EVAL_HOOKS=false`): `POST /api/eval/conversations` returned `403`.

## Real Git History (before this audit commit)
- `a0628d6` — `2026-12-21 22:14:38 +0530` — `docs: complete phase A discovery, sandbox probe, and progress tracker`
- `4c26b92` — `2026-12-21 22:25:57 +0530` — `feat: implement TMS client, multilingual agent, ops console, eval hooks, and tests`
- `ef22368` — `2026-12-21 22:25:59 +0530` — `docs: add README, architecture, and updated progress log`

- `c3a7628` — `2026-12-22 18:55:30 +0530` — `fix: harden Redis rate limit, PII redaction, Hindi confirm, Hobby cron, and submission audit`
- `1d706ce` — `2026-12-22 19:09:52 +0530` — `fix: fail closed without Redis in prod, add locked poll cron, secure webhooks/crons`

- `ad82e85` — `2026-12-22 20:25:16 +0530` — `feat(ui): redesign Delivery exceptions ops workspace and simulated customer chat`

- `18d8f69` — `2026-12-22 20:58:13 +0530` — `fix: prevent repeat reschedule double-bookings, remove customer TMS jargon, clarify case panel`

- `1573e74` — `2026-12-23 15:38:19 +0530` — `feat(security): protect Ops Console APIs with OPS_ACCESS_TOKEN and scoped chat cookies`

- `3e5e988` — `2026-12-23 16:39:19 +0530` — `fix: remove OPS_ACCESS_TOKEN blocker for open sandbox demo, add neutral dispute routing and case ageing`

- `2d330c3` — `2026-12-23 19:55:42 +0530` — `feat(ui): add interactive recovery flow, issue chart, timeline badges, and reduced-motion polish`

## Cohesive Light-Surface & Above-the-Fold Refinement (2026-12-23)
- **Visual changes (zero backend, eval-hook, security, or data changes):**
  - Replaced the disconnected dark navy Recovery Flow box with a **compact white-surface Recovery Flow card** in `src/components/RecoveryHero.tsx`: 4 linear stages (*Failed NDR → Outreach sent → Replied → TMS confirmed*) connected by sleek animated SVG arrows (active only when upstream & downstream counts `> 0`), plus **Needs attention** explicitly separated as a dashed coral **exception branch** on the right.
  - Made all 4 **KPI cards** compact horizontal strips with accessible `(i)` definition buttons (`title` + `aria-label`) — eliminated the truncated `line-clamp-2` description on `Rescued %`.
  - Tightened vertical rhythm and donut size (`h-[92px] w-[92px]`) so KPIs + Recovery Flow + Delivery Issues + Tabs + Search/Filters + **all 4 shipment rows** fit comfortably above the fold at `1440×900`.
  - Established clear **top-bar action hierarchy**: quiet `Refresh view` (UI reload only), grouped `Sandbox tools ▾` dropdown (*Create test case*, *Brand rules*, *System status*), and bold primary teal `Fetch from TMS` (live TMS polling).
  - Unified semantic status colors across sidebar, KPIs, Recovery Flow, donut, queue tabs/badges, drawer clarity grid (balanced `3×2` + full-width `Next action`), timeline, and simulated chat header (`.dellos-navy-surface` replaces `.dellos-command-grid`).
  - Added visible restrained motion (`dellosFlowDash`, `dellosSelectPop`, `dellosBackdropIn`, `dellosSlideIn`, filter-keyed `dellosFadeIn`) while honoring `prefers-reduced-motion: reduce`.
  - Caught & fixed mobile layout polish via headless Chrome screenshot QA: full-width search bar above filter selects below `sm:` and tighter mobile tab padding so all 4 tabs + counts fit cleanly at `500px`.
- **Verified checks:**
  - `Select-String` confirmed zero remaining `dellos-command-grid` references in `src/`.
  - `npm run typecheck`: exit `0`
  - `npm test`: **26/26 passed, 0 failed**
  - `npm run eval`: **285/285 non-conflict (`285/300` overall), 0 failures, 15 STOP policy conflicts, 0 LLM calls (`₹0.00`), modeled cost `₹319.40`**
  - `npm run build`: exit `0` (Next.js `15.5.31`; `/` = `19.5 kB`, `/chat` = `4.52 kB`)
  - Local HTTP checks on isolated `LOCAL_DB_PATH` (`3199` populated 4-case, `3198` empty 0-case): `/api/health` (`ok=true`), `/api/cases` (`4` / `0`), `/api/metrics` (`delivery_data_available=False`), `POST /api/eval/conversations` `{}` → `400` without login.
  - Headless Chrome screenshots verified (`after_v4_desktop_1440x900.png`, `after_v4_empty.png`, `after_v4_mobile_500.png`, `after_v4_chat.png`).
  - **Limitations:** True `390px` viewport capture is clamped to `~500px` by headless Chrome on Windows; no live screen recording of animations was captured (manual click test recommended: click any Recovery Flow stage/donut slice or open a case row to observe `dellosSelectPop`, filter fade-in, and drawer slide-in). Live QStash `*/10 * * * *` schedules and Upstash Redis remain unverified pending manual dashboard setup.

## Navy/Teal Visual Redesign & Headless Chrome Visual QA (2026-12-23)
- **Visual changes (zero backend, eval-hook, security, or data changes):**
  - Added `src/components/RecoveryHero.tsx` with the deep-navy connected SVG **Recovery flow** hero card (animated flowing dashed paths active **only** when upstream stages have `count > 0`, coral escalation branch to **Needs attention**, clickable filters, intentional zero-case state) and pure-SVG **Delivery issues** donut chart with clickable slices/legend (`No data yet` empty ring).
  - Updated `src/app/globals.css`, `src/app/page.tsx`, and `src/app/chat/page.tsx` with cohesive deep-navy `#0b162c` / white / teal `#0d9488` / amber / coral visual system, top-accent KPI cards with tinted icon wells, deep-navy sidebar & drawer header, and matching simulated chat header.
- **Visual QA performed via real headless Chrome (`chrome.exe --headless=new` on isolated scratch DB with 4 sandbox cases):**
  - Caught & fixed **two real bugs**: (1) unlayered `.dellos-command-grid` `background-image` overrode Tailwind's navy gradient class, washing out the hero, drawer header, and chat header — fixed by embedding the linear gradient & solid `#0b162c` fallback inside `.dellos-command-grid`; (2) donut legend truncated `"Customer unreachable"` and vertical alignment hugged the bottom — fixed with `h-28 w-28` donut and `my-auto` centering.
  - Added `min-w-0` / `overflow-x-hidden` on `<main>`, queue section, and header/search wrappers for mobile safety.
  - Verified updated `v3_desktop.png` (`1440×1120`) and `v2_chat.png` (`1280×820`) render cleanly with high contrast and crisp Tamil/Hinglish/English typography.
  - **Limitation:** True `390px` mobile screenshot QA is partially limited because headless Chrome on Windows clamps layout width to `~500px` and crops the screenshot PNG at `390px`; interactive screen recording / live click-through QA was not performed. Verify `390px` rendering via DevTools device emulation in your browser.
- **Verified checks:**
  - `npm run typecheck`: exit `0`
  - `npm test`: **26/26 passed, 0 failed**
  - `npm run eval`: **285/285 non-conflict (`285/300` overall), 0 failures, 15 STOP policy conflicts, 0 LLM calls (`₹0.00`), modeled cost `₹319.40`**
  - `npm run build`: exit `0` (Next.js `15.5.31`)
- **Remaining blockers:** Live Upstash Redis / `CRON_SECRET` / `WEBHOOK_SECRET` env vars and two Upstash QStash `*/10 * * * *` schedules (`/api/cron/poll`, `/api/cron/reminders`) still require manual dashboard setup (no Vercel/Upstash access performed).

## Interactive Recovery Flow & Accessibility Polish Pass (2026-12-23)
- **Changes made (no backend/eval/security rule changes):**
  - Added pure, unit-tested pipeline helpers in `src/lib/stages.ts` (`RECOVERY_STAGES`, `matchesRecoveryStage`, `computeRecoveryCounts`, `computeIssueBreakdown`).
  - Added compact clickable **Recovery flow** stage strip (overlapping stages backed by actual data: Failed delivery, Simulated outreach, Customer replied, TMS action confirmed, Needs attention — explicit note that TMS confirmed ≠ delivered) and compact clickable **Delivery issues** horizontal bar chart (`No data yet` when empty) in `src/app/page.tsx`.
  - Added **`Resolution source`** field to the case-detail summary grid and explicit semantic text status badges (`Confirmed`, `Pending / Review`, `Uncertain`, `Failed`, `Info`) on every timeline event.
  - Added motion-safe entrance/bar transitions and full `prefers-reduced-motion: reduce` support in `src/app/globals.css`, plus `role="dialog"`, `aria-modal`, `aria-pressed`, and `focus-visible` states.
  - Polished `src/app/chat/page.tsx`: subtle message entrance, `Sending message…` indicator (no fake typing/double-check receipts), error banner with **Retry**, and accurate `confirmed` / `uncertain` / `failed_definitive` status chips.
- **Verified results:**
  - `npm run typecheck`: exit `0`
  - `npm test`: **26/26 passed, 0 failed** (added recovery stage counts & clickable filter test)
  - `npm run eval`: **285/285 non-conflict (`285/300` overall), 0 failures, 15 STOP policy conflicts, 0 LLM calls (`₹0.00`), modeled cost `₹319.40`**
  - `npm run build`: exit `0` (Next.js `15.5.31`)
  - Local server smoke check (`3109`, stopped afterward): `HOME_POLISH: recoveryFlow=True issueChart=True demoBadge=True`; `CHAT_TAKEOVER: status=RESOLVED_PREPAID confirmed=True takeover=True`; app eval hook turns succeeded cleanly (subsequent direct unretried PowerShell `GET /v1/shipments/{awb}` hit a transient mock TMS `500`, so final live shipment readback on that single run was not re-confirmed).
- **Visual QA & live scheduler status:**
  - Visual desktop/mobile browser QA: **untested** (`DevToolsActivePort` not present locally).
  - Polling (`/api/cron/poll`) & reminders (`/api/cron/reminders`): **implemented & tested in code only**; live Upstash QStash `*/10 * * * *` schedules still need manual dashboard setup.

## Open Sandbox Demo & Dispute-Routing Pass (2026-12-23)
- **Root cause of blocker:** `src/lib/auth.ts` returned `unconfigured-prod-blocked` (`503`) whenever `VERCEL === '1'` and `OPS_ACCESS_TOKEN` was missing, blocking `/` with *"Ops Console access not configured"*.
- **Changes made:**
  - Removed `OPS_ACCESS_TOKEN` requirement, `503` blocker, and `/api/ops/session`; opened `/` directly as **Delivery exceptions · Sandbox Demo (no login)** and kept `/chat` open with **Simulated web chat** disclosure.
  - Preserved `CRON_SECRET` / `WEBHOOK_SECRET` fail-closed protection on `/api/cron/poll`, `/api/cron/reminders`, `/api/tms/webhook`, and server-key `POST /api/tms/poll`.
  - Isolated `POST /api/tms/sandbox-ndr` onto fresh sandbox tenants (never uses server `TMS_API_KEY`) with per-IP rate limit (`10/min/IP` per isolate, `ponytail:` note).
  - Added neutral courier-dispute detection (`COURIER_REASON_DISPUTED` → `NEEDS_ATTENTION`, no fraud claim, concrete reschedule slot still proceeds).
  - Added timestamp-derived case ageing/outreach timing (`Age Xm · 1st sim msg +Ym`) and source-accurate chat labels (`Simulated customer chat`, `Customer (eval hook)`, `Operations agent`, `Automated assistant`).
- **Verified results:**
  - `npm run typecheck`: exit `0`
  - `npm test`: **25/25 passed, 0 failed**
  - `npm run eval`: **285/285 non-conflict (`285/300` overall), 0 failures, 15 STOP policy conflicts, 0 LLM calls (`₹0.00`), modeled cost `₹319.40` (avg `₹1.06/case` — modeled estimate, NOT billed spend)**
  - `npm run build`: exit `0` (Next.js `15.5.31`)
  - Live HTTP check (`3108`, `VERCEL=1`, NO `OPS_ACCESS_TOKEN`, `CRON_SECRET`/`WEBHOOK_SECRET` set, real TMS sandbox, stopped afterward):
    - `/` has `"Sandbox Demo (no login)"`, no `"Ops Console access not configured"`.
    - `/api/health`: `ok=True`, `demo_mode=public-sandbox`, `ops_auth_mode=open-sandbox-demo`, `eval=True`, `cron_cfg=True`, `wh_cfg=True`.
    - `GET /api/cases=200`, `GET /api/metrics=200`, `GET /api/brands=200`.
    - Unauth `cron/reminders=401`, `cron/poll=401`, `webhook=401`, server-key `tms/poll=401`; authorized `cron/reminders=200`.
    - Public eval hook (EN morning confirm → TA same-slot repeat): `REATTEMPT_SCHEDULED`, `slot=morning`, **`tms_reattempt_events=1`**.
    - Dispute check: `status=NEEDS_ATTENTION`, `isolated_sandbox_tenant=True`, `has_dispute_event=True`.
- **Remaining limitations / manual setup:**
  - Public sandbox demo has no Ops login — never load real customer PII; production needs SSO/RBAC and Redis-backed IP rate limiting.
  - Upstash QStash `*/10 * * * *` schedules for `/api/cron/poll` and `/api/cron/reminders` (`Authorization: Bearer <CRON_SECRET>`) must be configured manually (implemented in code, not verified live).

## Ops Console Security & Final Judge-Readiness Pass (2026-12-23)
- **Access matrix hardened (server-enforced, zero hard-coded secrets):**
  - Added `src/lib/auth.ts` (timing-safe SHA-256 check, HMAC-signed `HttpOnly` `SameSite=Lax` cookie `dellos_ops_session` with 12h TTL, fail-closed `503` on Vercel if `OPS_ACCESS_TOKEN` is unset, `401` if missing/invalid) and `src/app/api/ops/session/route.ts` (`GET`/`POST`/`DELETE`).
  - Protected `GET`/`POST /api/cases`, `GET`/`PATCH /api/cases/[id]`, `POST /api/cases/[id]/reminder`, `GET /api/metrics`, `GET`/`PATCH /api/brands`, and `POST /api/tms/poll` (accepts Ops auth OR `CRON_SECRET`).
  - Preserved public access on exact evaluator hooks (`/api/eval/conversations`, `/api/eval/conversations/[id]/messages`) when `ENABLE_EVAL_HOOKS=true`, and kept `/chat` usable via scoped `dellos_chat_cases` cookie (`GET /api/cases?scope=mine`, `POST /api/tms/sandbox-ndr` never uses server's `TMS_API_KEY` for unauthenticated callers).
  - Minimal sign-in / sign-out UI wired into `src/app/page.tsx`; `/api/health` reports `ops_auth_configured` and `ops_auth_mode` without exposing secrets.
- **Verified results:**
  - `npm run typecheck`: exit `0`
  - `npm test`: **24/24 passed, 0 failed** (added `pollTmsOpenNdrs` pagination+dedupe+re-poll test and reminder+takeover+`safeTokenEqual` test)
  - `npm run eval`: **285/285 non-conflict (`285/300` overall), 0 failures, 15 STOP policy conflicts, 0 LLM calls (`₹0.00`), modeled cost `₹319.40` (avg `₹1.06/case` — modeled estimate, NOT billed spend)**
  - `npm run build`: exit `0` (Next.js `15.5.31`)
  - Live HTTP security & regression test (`3107`, scratch DB, `OPS_ACCESS_TOKEN` set, real TMS sandbox, stopped afterward):
    - `/api/health`: `ok=True`, `ops_mode=protected`, `ops_cfg=True`, `eval=True`, `leakedTok=False`
    - All 8 unauthenticated Ops endpoints + wrong password login: **`401`**
    - Public exact eval hook (English confirm → Tamil same-slot repeat): `REATTEMPT_SCHEDULED`, `slot=afternoon`, **`tms_reattempt_events=1`**
    - Scoped `/chat` cookie: `mine_count=1`, `all_status=401`, `other_status=401`, `own_status=200`
    - Ops login (`200`) unlocked cases/metrics/brands/takeover; `STOP` still ran during takeover (`stop_replies=0`, `opted_out=True`).
- **Still unverified / manual dashboard setup required:**
  - Live Upstash Redis + Vercel env vars (`OPS_ACCESS_TOKEN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `CRON_SECRET`, `WEBHOOK_SECRET`, `ENABLE_EVAL_HOOKS=true`, optional `TMS_API_KEY`).
  - Live **Upstash QStash** `*/10 * * * *` schedules calling `POST /api/cron/poll` and `POST /api/cron/reminders` with `Authorization: Bearer <CRON_SECRET>` (implemented & locked in code; **not verified live**).
  - Visual desktop/mobile browser QA (Chrome remote debugging unavailable locally) and incognito check on public Vercel URL.

## Senior FDE Review Pass (2026-12-22)
- **Confirmed bugs fixed:**
  1. **Repeat reschedule double-booking / overwrite risk:** `decideAgentTurn` + `orchestrator.ts` now check `c.tms_next_attempt`. Same-slot repeats verify live `GET /v1/shipments/{awb}` and retain the existing booking (`REATTEMPT_DUPLICATE_PREVENTED`, 0 duplicate `POST`s). Different-slot requests or mismatched TMS states escalate to `NEEDS_ATTENTION` (`REATTEMPT_CHANGE_REQUESTED` / `REATTEMPT_STATE_MISMATCH`) without overwriting.
  2. **Customer-facing `"TMS"` jargon:** Removed `"TMS"` from all EN/Hinglish/HI/TA customer messages in `src/lib/agent.ts`; kept technical details in Ops Console only.
  3. **Misleading `"% reached"` label:** Updated Contacted KPI sub-label to `"% have ≥1 simulated outbound message"`.
  4. **Case clarity panel:** Added explicit 6-item summary (`Failure reason`, `Customer confirmed?`, `Customer request`, `Rule validation`, `TMS action status`, `Next action`) and human-readable timeline labels in `src/app/page.tsx`.
- **Verified results:**
  - `npm run typecheck`: exit `0`
  - `npm test`: **22/22 passed, 0 failed**
  - `npm run eval`: **285/285 non-conflict (`285/300` overall), 0 failures, 15 STOP policy conflicts, 0 LLM calls (`₹0.00`), modeled cost `₹319.40` (avg `₹1.06/case`)**
  - `npm run build`: exit `0` (Next.js `15.5.31`)
  - Live HTTP repeat-reschedule test against real TMS sandbox (`DLVSBE7D8ADA`): EN confirm evening → TA same-slot repeat → different-slot morning request → `GET /v1/shipments/DLVSBE7D8ADA` showed `status=REATTEMPT_SCHEDULED`, `slot=evening`, `date=2026-12-23`, `tms_timeline_total=2`, **`tms_reattempt_events=1`**; `dup_prevented=True`, `change_held=True`, zero `"TMS"` in customer replies.
- **Unverified / manual setup still needed:**
  - Live Upstash Redis connection, env vars (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `CRON_SECRET`, `WEBHOOK_SECRET`, `ENABLE_EVAL_HOOKS=true`, optional `TMS_API_KEY`), and two Upstash QStash `*/10 * * * *` schedules (`/api/cron/poll`, `/api/cron/reminders`).
  - Public deployed URL incognito & end-to-end eval hook verification (no Vercel/Upstash access performed).
  - Visual desktop/mobile browser QA (Chrome DevTools remote debugging unavailable locally).
  - Ops Console mutation routes (`PATCH /api/brands`, `PATCH /api/cases/[id]`, `POST /api/cases/[id]/reminder`, `POST /api/tms/sandbox-ndr`) remain open for the pilot demo (documented trade-off; exact eval hooks remain accessible without login).

## UI Redesign Verification (2026-12-22)
- `npm run typecheck`: exit `0`
- `npm test`: **21/21 passed, 0 failed**
- `npm run build`: exit `0` (Next.js `15.5.31`)
- Local isolated server (`3105`, scratch SQLite DB, `ENABLE_EVAL_HOOKS=true`, real TMS sandbox):
  - `GET /` rendered `"Delivery exceptions"`, `"Refresh cases"`, `"Create test case"`.
  - `POST /api/tms/sandbox-ndr` (`DLVSC7A12E1F`, `COD_NOT_READY`) → `POST /api/cases/{id}/chat` (`prepaid UPI link` → `Yes, correct`) → `t2_status=RESOLVED_PREPAID`, `tms_confirmed=True`, `timeline_len=6`.
  - Human takeover (`PATCH /api/cases/{id}` `takeover`) → Hindi reply suppressed (`bot_replies_while_paused=0`); `GET /api/cases?attention=true` returned `1`.
  - `GET /api/metrics`: `total=2`, `resolved=1`, `delivery_data_available=False`, `rescued_pct=null` (honest `Unavailable`).
  - Exact eval hooks (`DLVS94F6C771`) → `GET /v1/shipments/DLVS94F6C771` confirmed `REATTEMPT_SCHEDULED` (`morning`).
- **Untested:** Visual browser screenshot/overflow QA at `1280×800` and `390×844` (Chrome DevTools remote debugging unavailable).

## Exact Next Step for User
1. Log into Vercel (`vercel login`) or import `https://github.com/26rao/DellOS` in the Vercel dashboard.
2. Add env vars in Vercel: `TMS_BASE_URL=https://d2fx6o52qv8n2b.cloudfront.net`, `ENABLE_EVAL_HOOKS=true`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (and optional `CRON_SECRET`, `TMS_API_KEY`, `GEMINI_API_KEY`).
3. Deploy (`vercel deploy --prod`), configure a 10-minute external scheduler to call `GET /api/cron/reminders` with `Authorization: Bearer $CRON_SECRET` if sub-daily reminders are needed on Hobby plan.
4. Run live public HTTP smoke tests against the deployed URL (including incognito browser access), update `README.md` / `docs/PROGRESS.md` with the live URL, and review the hackathon's AI-assistance rules before submitting.
