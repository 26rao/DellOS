# DellOS takeover verification

The takeover started from baseline `f3a2afd` on `main`. The client brief, kickoff transcript and pilot pack v1.1 were read. The checked-in 300 conversations match the supplied pilot pack byte for byte. At the start of the audit the public deployment served the earlier open sandbox version.

## Shared judge showcase

- Fresh browsers see the same three reviewed recordings without inheriting another visitor's cases. The static detail pages carry sanitized conversations, recorded activity, and verified TMS results. The examples are excluded from queue metrics, mutations and scheduler work.
- Captured against a new organizer mock-TMS tenant with synthetic customer turns and DellOS's regular confirmation flow. Separate shipment reads verified a morning reattempt for Bombay Shaving Co in Pune, `PREPAID_PENDING` for Plum in Hyderabad, and `RTO_CONFIRMED` for Sugar Cosmetics in Bengaluru. The recorded TMS state is historical. The preload requires no live tenant key.
- Chrome checked a fresh session, direct links, refresh, a second independent session and private case creation with a disposable loopback fixture. Both sessions saw matching snapshots, and the second session could not read or mutate the first session's case. The local database hash was unchanged. Four focused checks, 62 tests, typecheck and production build passed. The pilot eval returned 285 passes, zero failures and 15 STOP-policy conflicts.

## Logistics control center redesign

- Started from `19a0250`. The dashboard now has an icon rail, header search, four session KPIs, a staged recovery chart and an Operations Brief above the issue and city breakdowns. The queue and case workspace keep their existing data and actions. The Brief separates recorded desk attention from unblocked confirmation proposals. The chart uses session counts and retains the final-delivery evidence requirement.
- Chrome at 1440px and true 390px used a disposable SQLite database and loopback TMS with the same six synthetic records for both designs. Verified search, chart, city and queue filters, onboarding, keyboard focus, reduced motion, opening from the Brief, test case creation, example replay, chat confirmation, reminder gating, timeline, STOP and foreign-session denial. Seven priority text and background pairs met 4.5:1 in a targeted contrast check. The chart and case interaction sequence was captured from Chrome.
- Four focused checks, the full 61-test suite, typecheck and production build passed. The supplied evaluation returned 285 passes, zero failures and 15 STOP-policy conflicts. The existing local database hash was unchanged. No API handlers, scheduler settings or dependencies changed.

## Representative judge workspace

- Started from clean `main` at `78f3cde`. A freshly provisioned competition tenant returned 2,000 open cases and zero closed cases. Its first two pages had all five pilot issues, ten brands and ten recorded cities. Address records had city, street and pincode fields. The public TMS contract supports paginated open or closed intake and a separate create endpoint for reason, language and customer name. The TMS selects the brand and city when creating a case.
- Added a one-click sample load from up to two pages of a dedicated mock tenant. Cases use normal intake and retain upstream identities. The initial workflow states are waiting and local human takeover, with no fabricated replies, shipment writes or final outcomes. Tests exercise in-flight conflicts, interrupted retries, same-session replay, rate limiting, encrypted address projection and foreign-session denial. The browser receives counts and sanitized case reads.
- A session-wide chart now uses case counts and a shared scale, explains overlapping stages and filters across Active and History. The queue keeps search and city visible, groups secondary filters with removable chips, and offers a History shortcut when Active is clear. The first-visit guide stores only its dismissal setting. Chat drafts stay in memory. Case links remain bound to the owning browser session.
- Chrome at 1440px and 390px used the same six synthetic shipments for before and after captures. Verified example loading and replay, stage and city filters, keyboard and reduced motion, draft retention, reminder gating, a single reattempt write, the Activity timeline, foreign-link and mutation denial, and the History shortcut after silent STOP. Typecheck, all 60 tests and production build passed. The 300-case evaluation returned 285 passes, zero failures and 15 STOP-policy conflicts.
- The earlier hosted observer saw one automatic reminder and verified cancellation on reply and STOP. It did not observe the subsequent handoff within its 65-minute observation window. Scheduled handoff and production polling cursor progress remain open. No scheduler settings were changed.

## Reminder timing and city triage

- Started from clean `main` at `6a8ad87`. The client kickoff specifies one reminder then ops handoff. Public health reported 20 minutes to the reminder and 20 more to handoff. The case panel now displays the eligibility countdown, absolute IST deadline and the reason each action is unavailable. The server still rechecks the same policy under the case lock.
- All 2,000 pilot records have a city. A fresh mock-TMS feed confirmed city, street and pincode fields and no coordinates. The documented create-case fields exclude city. Case creation uses the city returned by TMS. The compact active-city breakdown and queue filter use the current session's recorded cases.
- Local Chrome on desktop and 390px verified the due-time rollover, exactly one manual reminder, handoff, the city filter and attention shortcut, keyboard focus and reduced motion. Typecheck, all 58 tests and the production build passed. The supplied evaluation returned 285 passes, zero failures and 15 STOP-policy conflicts.
- Fresh hosted intake imported 40 cases across two pages and a retry deduplicated all 40. Hindi and Tamil openings passed. A Hindi reattempt completed after explicit confirmation and appeared in independent TMS read-back and the timeline. Brand action restriction, serviceable and unserviceable pincodes, owner isolation, both evaluator response shapes and silent TMS opt-out passed. Disposable hosted reply and STOP cases cancelled their timers. Scheduled no-reply execution was checked separately from local handoff.

## Workspace and judge flow correction

- Started from clean `main` at `cc55f7d`. Public health reported both sandbox configuration keys present. A new disposable tenant opened successfully. A hosted two-page import fetched 10 cases. A blank key returned 401 and an invalid key had been flattened into 502. The import now identifies missing or rejected credentials, quota waits and incomplete pages. Retrying deduplicates completed intake.
- Case-owner reads expose retained customer text with PII masking after authorization. The queue still uses safe summaries. The app explicitly labels absent originals. Payment follow-up reads the TMS shipment mode and describes `PREPAID_PENDING` as pending. Payment links are simulated and the mock exposes no verified receipt. Confirmed address corrections close the form. An identical correction makes no new write or reattempt.
- Moved the recovery overview above the queue with a direct queue link and compact status styling across desktop and mobile. Chrome at desktop and 390px used a disposable loopback TMS to verify both transcript views, import retry, payment, address closure, queue priority, keyboard dismissal and reduced motion.
- Four focused regressions, typecheck, all 56 tests and the production build passed. The supplied evaluation returned 285 passes, zero failures and 15 STOP-policy conflicts. The demonstrated gaps required context and data handling fixes within the deterministic engine.

## Sandbox creation and retry

- Started from clean `main` at `b81b84f`. A fresh public creation returned 502 while direct mock-TMS tenant provisioning returned 500. Chrome confirmed the old form had no inline error and the timed toast was outside the modal.
- The dashboard and customer chat show loading and persistent failure text. A session-scoped request lock and record prevent overlapping submissions, replay a case after a lost browser response and suppress a repeat upstream case POST after an uncertain result. Retry is safe after a failed tenant provision. The app logs the failing creation stage without request bodies or credentials.
- Focused route tests covered session negotiation, upstream failure, concurrent retry, stored case replay, session isolation and a lost case response. Typecheck, 52 tests and production build passed. The supplied evaluation returned 285 passes, zero failures and 15 STOP-policy conflicts.
- Chrome on the production candidate used a loopback fixture that failed the first provision and accepted one case after retry. Customer chat, confirmation, TMS read-back and timeline passed. Live success depends on the competition mock tenant provisioning endpoint.

## Hosted judge follow-up

- Started from clean `main` at `ed3be99`. Public health reported both Production keys configured, reachable Redis and enabled evaluator hooks. The landing page and mock documentation were reachable. Repeated attempts to provision a fresh competition mock tenant returned HTTP 500 from the upstream API, and public test creation returned 502. Scheduled intake and follow-up activity still require authenticated scheduler evidence.
- New English, Hinglish, Hindi and Tamil examples cover competing actions and hesitation in a confirmation. The agent asks for clarification and clears the old proposal before any write. Guard, privacy and evaluator response contracts are preserved.
- The operator workspace now surfaces the recorded request, TMS resolution source and ops priority. It distinguishes confirmed TMS opt-out from a local block and distinguishes final return from delivery. The before-and-after Chrome checks used the same synthetic scenarios at desktop and 390px touch. Reduced motion, Escape, case priority, History, owner-only address review, exact loopback TMS read-back and evaluator STOP all passed.
- Typecheck, 50 tests and production build passed. The supplied 300-case file matches the pilot pack and produced 285 passes, zero failures and 15 STOP-policy conflicts. The two-page discovery note remains unchanged.

## Scheduler readiness follow-up

- Started from clean `main` at `f2d1d41`. Re-read the pilot brief and verified the discovery note source still matches the two-page Chrome print. At the start of the review, public health reported reachable shared Redis and enabled evaluator hooks, with address protection and the polling key both absent.
- Reproduced and fixed three issues with synthetic data. An invalid Redis decision no longer grants a TMS request. A failed import waits for its in-flight siblings before the next poll can retry. Cases already ineligible for reminders stay outside the batch cap.
- Simulated a stable 2,000-case backlog. It took 20 polls and 59 feed reads, imported 2,000 unique cases, refreshed 950 existing rows, and reset the cursor. A five-minute cadence models about 100 minutes of intake with retries and service latency excluded. Live scheduler timing remains unverified. Test and production environments retain the same per-key request limit.
- Six targeted checks, typecheck, all 49 tests and production build passed. The supplied 300-case evaluation had 285 passes, zero failures and 15 STOP-policy conflicts. Local authenticated scheduler HTTP exercised cursor progress, replay deduplication, one reminder followed by handoff, and cancellation on reply or STOP.
- Chrome verified the judge flow through private address review, separate-session denial, invalid and unserviceable pincodes, stale confirmation rejection and exact mock-TMS write-back. The 390-pixel touch layout passed. The reattempt appeared in History with the recorded customer confirmation and TMS evidence. Actual hosted address write-back still needs the Production key.

## Competition audit

- Started from clean `main` at `4077764`. The discovery note at `docs/discovery.md` includes the users, workflow, scope, pilot targets, risks, STOP conflict and week-one measurement. Its A4 print was verified at two pages.
- Reproduced an incomplete TMS success response being treated as a confirmed action. The client now verifies the shipment identity and requested state against the response or shipment read-back. An unverifiable result stays uncertain and goes to ops. An evaluator route regression loses a successful write response, holds read-back, and verifies the HTTP reply waits for reconciliation and records it after one POST.
- Reproduced a reply switching to a disabled brand language. Openings, replies and reminders now honor the language setting, while incoming intents remain multilingual. Brand tones are distinct in the opening. Tests confirm the action allowlist and STOP precedence.
- Typecheck and 46 tests passed in a disposable copy. The supplied 300-case evaluation returned 285 passes, zero failures and 15 STOP-policy conflicts. The model cost remains ₹0.00 because there are no runtime LLM calls. The ₹319.40 figure models infrastructure and hypothetical messages. The sandbox cannot measure cost per rescued shipment without final delivery data and actual billing.
- The production build passed. Local production HTTP with disposable competition mock-TMS tenants verified all five writes, repeat booking prevention, two-page deduplication, two-session access, takeover and quiet STOP. A separate authenticated scheduler run verified cursor continuation, webhook replay deduplication, one reminder then handoff, and cancellation on reply or STOP.
- At the start of this audit, public health reported session-scoped access, reachable Redis, evaluator hooks and both machine secrets. It reported neither the address protection key nor the scheduled polling key. Hosted address confirmation and actual QStash deliveries depend on that setup. The standalone judge rubric and tool manifest were unavailable. Exact G1, G2, bonus and tool-name compliance remains open.

## Correctness and judge release pass

- Reviewed the deployed address implementation at `35eafa4` and confirmed public health reported no address key and no scheduler TMS key. This pass requires no new key or encryption format. The existing key still enables address correction.
- Missing or unreadable address storage now preserves the customer-reply event, cancels reminder timers and keeps recoverable ciphertext. Customer free text projects as a safe acknowledgment or request summary. Known address details are available only through owner review. TMS reads bypass request caching, and upstream booking errors no longer enter the case timeline.
- A conditional confirmation or courier dispute can no longer lead to a stale write. A different action is held while a previous write is uncertain. The case panel reports recorded confirmation, resolution source, courier dispute and simulated outreach timing. Missing attempt timestamps leave the target unavailable.
- The scheduler checkpoints each fully imported backfill page. A local 150-case interruption fixture confirmed resume without duplicate cases. Provider limits, offset pagination and timing implications are in the [scheduler setup](../README.md#manual-hosting-and-automation-after-review).
- A local production HTTP audit with a disposable mock-TMS tenant verified authenticated polling, private intake, webhook replay deduplication, one reminder then handoff, and cancellation on reply or STOP. Hosted QStash delivery remains unverified.
- Seven focused regressions, typecheck, all 43 tests and the production build passed. The pilot evaluation returned 285 passes, zero failures and 15 STOP-policy conflicts. Chrome with disposable mock-TMS cases verified private review, independent session denial, invalid and unserviceable pincodes, a blocked stale confirmation, exact write-back, reminder eligibility and evidence in History. The production build also started keyless and served safe projections for both encrypted and legacy fixtures without erasing stored data.

## Private address review

- The case store protects street, landmark, pincode, drafts and original message text with a server-only AES-256-GCM key. Public operations responses use the case projection. Only the owning browser can request its pending proposal, using a non-cacheable response.
- Local Chrome used two isolated browser contexts and disposable mock-TMS data. It verified owner disclosure, second-session read and edit denial, invalid and unserviceable pincodes, review at 390 px, and a stale confirmation rejected after an edit. Independent shipment read-back matched all four confirmed fields. The synthetic values were absent from the raw SQLite row, operations responses and server logs.
- Focused regressions cover legacy row sealing, unavailable or wrong keys, preservation of ciphertext and STOP. Typecheck, 38 tests, the production build and the 300-case eval passed. The eval returned 285 passes, zero failures and 15 STOP-policy conflicts.
- Production requires `ADDRESS_DATA_KEY` for browser and evaluator address corrections. Other routes remain available without it. See [key setup and legacy migration](../README.md#private-address-correction).

## Date, reminders and brand follow-up

- Reproduced the earlier preview proposing December 25 after the customer requested `28-12-26`. The agent now recognizes Indian day-first, ISO and supported ordinal or relative dates, checks the IST booking window, and asks about conflicting or missing choices. Clock times can suggest a slot, and the confirmation makes clear that the slot gives no exact arrival time.
- Reproduced the numeric redaction collision with a synthetic order ID and adjacent ISO date. In generated case replies, the sanitizer treats the verified order ID as its own token. Customer free text retains full PII masking.
- Resolved cases are ineligible for reminders. Removed the manual timing override so reminder and handoff requests follow the same due-time and case-lock rules as the scheduler. The UI states why an action is unavailable and shows the next due time in IST.
- The [mock-TMS documentation](https://d2fx6o52qv8n2b.cloudfront.net/docs) lists reason, language and customer name for case creation. A normal disposable create and a create with an extra brand field both returned Wakefit. Imported records keep their TMS brand. The create screens explain the default.
- The focused tests passed, followed by typecheck, all 37 tests and the production build. The 300 supplied cases again produced 285 passes, zero failures and 15 STOP-policy conflicts. The no-reply evaluation advances simulated time to the stored reminder and handoff deadlines.
- Chrome verified the exact date and time conversations, confirmed write-back, Wakefit disclosure and the reminder controls in due, early, resolved, STOP, takeover and replied states. Disposable local HTTP tests verified no-login evaluator shapes and silent STOP, session isolation, protected cron polling and webhook replay, one reminder followed by handoff, and cancellation on reply or STOP. Hosted scheduler execution still needs live verification.

## Control-center review

- Verified a local checkpoint of the 32 modified tracked files and four untracked files present at the start of the redesign. The original database fingerprint and the protected backend file fingerprints still match.
- Active work and terminal history now use separate views. Search, issue, language and brand filters apply before paging. Actionable work leads every active sort. The desktop case workspace opens beside the queue, and the mobile case opens in a focused drawer.
- The workspace presents the next step, customer request, customer confirmation, latest TMS write and final delivery as distinct evidence. Chat keeps the selected case and its transcript together. The totals and recovery charts use the existing scoped case data.
- During the redesign review, switching directly from a pending case to a confirmed case exposed a stale heading. The heading and conversation now use separate React keys, and keyboard focus moves after the new heading renders.
- Chrome also exposed a clipped chat composer at 390×844. The mobile layout now gives the transcript the remaining space after the header, case switcher, quick replies and composer.
- Typecheck, all 35 tests and the production build passed on the corrected source. The pilot evaluation returned 285 passes, zero failures and 15 STOP-policy conflicts. The reviewed public health endpoint still reports the earlier open sandbox and no configured scheduler TMS key.
- Final Chrome checks covered empty and populated layouts at 1440×1000 and 390×844 touch emulation. Search, issue filters, sort, reset and paging passed with disposable mock-TMS cases. Case switching, keyboard entry, reverse Tab, Escape, focus return and reduced motion passed. The chat composer and latest reply were visible on mobile. A late reply stayed with its original case, and a simulated send error recovered on retry. Chrome reported zero runtime exceptions.
- A local production audit with a fresh mock-TMS tenant verified both methods on the protected polling route, cursor continuation, private intake, disabled evaluator hooks, webhook replay deduplication, one reminder followed by handoff, and reminder cancellation on reply or STOP. Hosted scheduler delivery remains unverified.

## Earlier release review

- Inspected the original 34 unstaged paths. The review adds the customer-chat page and a shared status-label module. An added-line credential scan found zero matches. The diff contains no deployment configuration, database or generated artifacts.
- Reproduced a chat selection race in Chrome. When case A’s request completed after the operator switched to case B, case A’s transcript reappeared under the new selection. The reviewed chat binds the transcript, composer and status messages to the selected case. It also opens at the newest message and shows the console’s readable status labels.
- Reran typecheck, the 34 integration tests, the supplied pilot evaluation and the production build in an isolated source copy. All four commands exited successfully. The evaluation returned 285 passes, zero failures and 15 STOP-policy conflicts. The run with the documented cost assumptions reproduced the ₹319.40 estimate.
- Used two independently running production server processes, one disposable SQLite database and a loopback relay to the competition mock TMS. Held a reattempt POST while submitting a duplicate confirmation and a competing slot for the same shipment. The evaluator waited for the write, TMS received one POST, the original case retained all three customer turns, and the competing case went to ops. A separate stale-confirmation test held a revised address proposal for fresh confirmation.
- Independent browser sessions verified that reads, chat, takeover, operator messages and reminders were scoped to the owner. STOP during takeover and STOP racing a due scheduler sweep both reached TMS and sent zero replies. The race sent zero reminders. Reattempt, address correction with pincode checks, prepaid, RTO and opt-out passed using fresh tenants. Both evaluator routes returned 403 with the flag off.
- Inspected production desktop and 390×844 touch layouts for the dashboard, case detail and customer chat. The mobile chat showed the latest message and composer without horizontal overflow. The late-response regression passed after the fix. The case drawer passed Enter, reverse Tab, Escape and focus return with reduced motion enabled.
- Public health and the landing page returned HTTP 200 during the review. The public app still reported the earlier open sandbox mode and no scheduler polling key. The hosted reattempt in the table below is from the preceding audit.

| Requirement | Implemented in reviewed code | Local evidence | Live mock-TMS evidence | Existing deployment / remaining |
|---|---|---|---|---|
| Discovery and pilot metrics | Discovery note with scope, users, targets and risks. Dashboard separates confirmed TMS actions from delivered outcomes. | Printed and inspected a 1-page PDF. Rescue and cost per rescue remain unavailable without POD. | Sandbox shipment state used to verify actions. | Final delivery feed and billed cost needed for pilot results. |
| Multilingual agent and cancellation | English, Hinglish, Hindi and Tamil confirmation, refusal, pivot and ambiguity handling. | New conversations plus the 300-case harness. | Tamil reattempt, English address, Hindi prepaid, Hinglish RTO and explicit STOP each confirmed through HTTP and shipment lookup. | Exact hosted reattempt passed. Hidden cases unavailable. |
| TMS reliability | Pagination, event dedupe, idempotency, uncertain-write reconciliation, and 30/min/key Redis window. | Fault fixtures exercised 429, Retry-After, 5xx and lost-write reconciliation. Two local Redis workers together sent 30 of 40 attempted requests. | Two pages returned four cases and a repeat poll deduplicated all four. The repeat afternoon request kept one booking and the changed morning request was held for ops. | Hosted backend reports reachable Upstash. Revised client still needs a deployed check. |
| Cross-process mutations | Tenant/shipment storage lease, fresh case read and stale confirmation guard. | Shared SQLite and real local Redis worker tests. The same duplicate-confirmation test against baseline sent two TMS POSTs. The fix sent one. | Real mock write verification followed the HTTP confirmations. | Multiple hosted instances of the reviewed build remain unverified. |
| Reminders, handoff and STOP | Shared case lease, local opt-out persisted first, one reminder then handoff. | Protected cron HTTP tests verified cursor advance, replay-safe webhook intake, one reminder, one handoff and cancellation on reply or STOP. | TMS confirmed opt-out with zero replies. | Hosted schedule delivery unverified. Public health reports no scheduler TMS key. |
| Public isolation and safety | Session-owned cases, queue metrics and brands. Public rate controls. Machine routes retain their secrets. | Baseline session B could list, open and take over A’s case. Revised test rejected cross-session read, takeover, reminder and chat. Brand changes stayed in A. | Only disposable cases and keys were used. | Public version reports `open-sandbox-demo`. Browser isolation still needs release and deployed verification. |
| Console and chat | Priority queue above charts, labeled case actions, verified resolution evidence and focus management. | Chrome production desktop and 390×844 touch emulation. No horizontal overflow. Enter, reverse Tab, Escape and focus return verified. | Screenshots use actual sandbox cases and a confirmed reattempt. | Hosted UI differs. |
| Automated evaluator | Original two POST routes, JSON shapes and enable flag retained. | Disabled hooks returned 403. Harness used real orchestration with a mocked TMS fetch boundary. | Enabled HTTP hooks and write-back verified with fresh tenants. | Public root and hooks reachable without login. One hosted reattempt confirmed. Standalone tool-name contract was unavailable. |

## Pilot evaluation

The locale breakdown below is from the supplied pilot pack. The earlier 34-test run covered legacy SQLite record preservation. Its separate Redis run passed the concurrency test and skipped the SQLite-specific fixture.

| Locale | Pass | Fail | STOP conflict |
|---|---:|---:|---:|
| English | 87 | 0 | 7 |
| Hinglish | 85 | 0 | 3 |
| Hindi | 67 | 0 | 2 |
| Tamil | 46 | 0 | 3 |
| Total | 285 | 0 | 15 |

The stricter client brief requires zero outbound messages after STOP. Fifteen examples expect an acknowledgment. The run made zero runtime LLM calls. Its ₹319.40 estimate covers 784 simulated outbound messages at ₹0.35 and 300 cases at ₹0.15 of modeled infrastructure. See the [manual scheduler plan](../README.md#manual-hosting-and-automation-after-review) for provider limits, authorization and live follow-up checks.

## Remaining verification

- The last pre-release check of the [public deployment](https://dellos-ndr-rescue.vercel.app/) reported Redis reachable, evaluator hooks enabled, cron and webhook secrets configured, scheduler TMS key absent and runtime LLM configuration absent.
- After release, repeat the two-session isolation and evaluator checks on the public URL. After dashboard scheduling, verify actual QStash delivery and the no-reply and STOP lifecycle. The sandbox does not provide proof of delivery.
- Retain the standalone evaluator and submission requirements as open items until those materials are available. Results cover the supplied 300 examples and the specific independent tests above.
