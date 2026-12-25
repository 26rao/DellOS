# DellOS architecture

DellOS is a Next.js App Router app. The console and web chat use browser-scoped routes. The evaluator uses its exact two HTTP endpoints and passes its own mock-TMS key at conversation start. Authenticated cron or webhook requests ingest the dedicated scheduler tenant.

| Boundary | Implementation |
|---|---|
| Public browser | Random HttpOnly, SameSite cookie with a 24-hour lifetime. The server uses its hash to scope case access, metrics, polling and brand settings. Other sessions receive 404 for individual resources. Scoped browser writes have request budgets. Sandbox case creation has a global cap when Redis is configured. |
| Evaluator | `ENABLE_EVAL_HOOKS` gates both endpoints. Only evaluator conversation IDs work on its message endpoint. Existing browser endpoint fields remain available and no evaluator session cookie is needed. |
| Machines | `CRON_SECRET` protects poll, reminder and server-key intake. `WEBHOOK_SECRET` protects webhook intake. Requests fail closed if required secrets are missing. |
| Storage | Redis REST when configured, SQLite on a local shared filesystem, and in-memory fallback for single-process development. Legacy records stay stored and unscoped records are outside the public browser queue. |
| Customer data | The browser workspace is sandbox-only. Case serializers omit raw phones and credential references and mask known street text. Simulated customer replies can confirm the customer’s own supplied address. The runtime has no external model prompt path. |

In customer chat, the selected case ID controls the transcript, composer and retry notice. The view cancels obsolete reads and only accepts responses for the selected case. It keeps the newest snapshot when a read and write complete out of order. A completed write can still update the case list while another case is open.

The operations client ranks the browser-scoped case list before paging it and separates active work from terminal history. A human takeover stays in active work until the case is released or the customer opts out. The desktop workspace and mobile drawer share one case view, and operator drafts are keyed by case ID. TMS write evidence and final delivery status come from separate persisted fields.

Public create provisions a separate TMS tenant and persists the brand returned by the mock. The documented create payload has reason, language and customer name, and the mock currently defaults to Wakefit. Imported events use their TMS brand and the associated session-scoped policy.

## Conversation and write-back

The deterministic agent detects language and handles date, slot, pincode, refusal, cancellation and payment requests. A proposal carries a semantic action key, and the orchestrator compares the proposal seen at request entry to the one held under the lock. A stale confirmation replays the new proposal. Human takeover pauses replies and STOP is processed during takeover. Explicit refusals may lead to an RTO proposal requiring confirmation.

Customer messages, reminders, takeover and operator messages share the same storage lease for a TMS tenant and shipment, with a case-ID fallback when no key is attached. Redis acquires a lease with SET NX EX and checks the holder token before deletion. SQLite does the same with a conditional UPSERT and DELETE. Each mutation reloads the case inside the lease. An earlier committed reminder can precede STOP. When STOP takes the lease first, the case and phone block are saved before the TMS opt-out call, and later reminders or messages are suppressed. Tenant-scoped phone blocks cover future intake and later activity for that customer. Opt-out persistence across simultaneously running operations on different shipments is bounded by when each operation checks the block.

Each TMS write gets an idempotency key. On a missing or uncertain result the TMS client reads shipment state and may retry the original action. A new reattempt checks the live shipment under the lease for an existing booking. Same-slot repeats retain that booking and changed slots go to ops. Vercel uses Redis for a shared 30 requests/minute/key budget. Retry-After is shared through Redis, with a process-local limiter for development. Separate worker tests verified serialization against the same SQLite file and against real local Redis through a loopback REST bridge. Hosted Upstash execution of the new code remains pending. App-level idempotency is distinct from an external provider’s retention or exactly-once delivery guarantees.

The release review also exercised the public evaluator routes across two local production server processes using disposable competition mock-TMS records. A concurrent duplicate confirmation and a competing slot produced one booking and retained both customer confirmations in the original case.

Leases have a 180-second expiry and callers wait up to nine seconds to acquire a busy case. The TMS client bounds its usual case network work to 35 seconds. A process crash can leave a lease until expiry. Long runtime stalls and mutations made outside DellOS are beyond that lease’s guarantee.

## Scheduling and outcomes

Cron polling checks the first page for recent arrivals and stores a cursor for the rest of the backlog. Intake dedupes by NDR ID within the workspace. Due reminders and handoffs are processed oldest first, in batches of up to 100 cases per run. Manual requests and scheduled jobs share the same eligibility rules. The server checks the due time and case state after acquiring the case lock. A customer reply clears both timers. A TMS-confirmed action, takeover or opt-out stops reminder automation. Machine-run counts can be verified using authenticated cron responses and scheduler events.

The app tracks simulated contacts, terminal case resolutions, confirmed TMS actions and time to resolve. Rescued shipments require final delivery or POD information. Rescheduled, prepaid-pending and address-corrected shipments never count as delivered. Unit costs are estimates. See the [runbook](README.md#manual-hosting-and-automation-after-review) and [verification record](docs/PROGRESS.md).
