# DellOS | NDR Rescue

A multilingual delivery-exception console and simulated customer web chat for the India AI Open Dellivery FDE build. The app writes customer-confirmed outcomes to the competition mock TMS. The queue distinguishes a confirmed TMS action from a delivered shipment.

## Local setup and judge access

Use Node 24 and npm. Install dependencies with `npm ci`, copy `.env.example` to `.env.local`, then run `npm run dev`. Leave the TMS key unset to try the normal public demo flow.

1. Open the [Operations Console](http://localhost:3000/). **Shared showcase** immediately offers three read-only recordings from disposable organizer mock-TMS cases. Each includes the sanitized conversation, activity timeline, and an independently read-back TMS result. The snapshots show a booked slot, pending prepaid mode, and confirmed return request. These records are independent of your browser session.
2. Select **Create test case** or **Load practice cases** to try the interactive workflow. The practice loader imports up to six open records and starts one in local human takeover when multiple cases are available. Open a waiting case from **Active**, then use **Customer chat** in the same browser to reply and confirm an action. Retrying the practice import deduplicates saved cases. Private case links resolve only in the owning browser session.
3. Return to the case to see **Timeline**, the latest TMS result and the final-delivery field. Use **History** for closed conversations, and **All** to see both. On wide screens the queue stays visible beside the workspace.
4. Start a private browser session to see a separate queue and brand settings. The ownership cookie lasts 24 hours from creation, and clearing it or switching browser profiles also removes access to the original queue. The app does not delete the case rows when their cookie expires. Shared Redis case rows and indexes have no application-set TTL, while Redis sandbox credentials have a 24-hour TTL from their last store. Local SQLite retains rows and keys in its file without application-set expiry. The memory fallback is process-local. Provider retention applies separately. The shared showcase is bundled with the release and remains visible without an originating session or live tenant key.

For a specific issue or language use **Create test case**. The mock create endpoint accepts reason, language and customer name. It assigns Wakefit and the shipment city. The form retains the same request ID across retries and offers **Check previous attempt** if shipment creation has an uncertain outcome. For an existing tenant, use **Sandbox tools → Poll TMS**.

The pilot's `ndr_events.jsonl` describes the 2,000 records seeded into each newly provisioned mock-TMS tenant. DellOS reads that API feed. The checked-in `eval/data/sample_conversations.jsonl` is read by the offline evaluator only. The practice import adds open cases. The showcase is a separate static projection of verified, synthetic interactions with the organizer's mock TMS. Final delivery and real payment receipt evidence are unavailable, and chat is a web simulation.

Customer chat keeps the transcript and composer tied to the selected case, including when a previous request is still in flight. The chat opens at the latest message and uses the same status colors and labels as the operations console. The owning session can see retained message text with PII redacted. Historical messages without an original are labeled unavailable. The case queue shows summaries.

The case panel labels the courier's reported issue and any recorded customer dispute. It shows customer confirmation and resolution source when the activity supports them. **Shipment details** shows case age and the time from the reported failed attempt to the first simulated message, measured against the 30-minute pilot target. The target is unavailable when the attempt timestamp is missing or unreliable. Simulated outreach measures a sandbox event.

A confirmed prepaid write records the payment mode. Sandbox links are labeled simulated. Payment follow-up checks the TMS mode, and receipt verification stays unavailable under the mock contract. A confirmed address correction closes the form. Customers confirm a reattempt separately if they want one.

**Fetch from TMS** takes a disposable mock-TMS tenant key. It reports rejected credentials, quota waits, incomplete pages and retryable import failures. Import up to five pages from the same sandbox key. Retrying deduplicates records already imported in that session.

Reattempt dates use Indian Standard Time and the client window of today through three days ahead, excluding Sundays. The agent accepts ISO dates, day-first dates such as `28-12-26` or `28/12/2026`, an ordinal that uniquely identifies a date in the window, and common relative phrases. Unclear choices need clarification. Clock times can suggest a broad slot and never guarantee a precise arrival time.

**Send reminder** is available only when the first follow-up is due and the customer has yet to reply. After one reminder, the next eligible action is ops handoff at its due time. The case workspace shows the time remaining and the deadline in IST, or the reason follow-up is blocked. At the deadline, the eligible action becomes available. Replies, STOP, takeover and closed cases end or suspend this automation. The deployed default is 20 minutes before the reminder and 20 more before handoff. The brief specifies one reminder and then handoff.

The dashboard pairs the session-wide recovery chart with an **Operations brief**. Each bar filters the queue, and the counts include Active and History. Stages can overlap. The brief separates cases that need desk attention from proposals waiting for customer confirmation and links directly to those case records. The header search works with the queue filters before pagination. **Delivery issues** and **Cases by city** also open filtered views. The mock provides no tracking coordinates. Case timestamps display in IST and amounts in INR. Customer and operator drafts stay in memory while switching cases on the same page.

The [public demo](https://dellos-ndr-rescue.vercel.app/) is intended for judge access without login. The `/api/health` endpoint reports session scoping, Redis reachability, and whether address protection and scheduler intake are configured. Verify workflow outcomes separately with disposable cases.

The customer channel is a web simulation. Use sandbox data exclusively. The protected scheduler tenant and evaluator conversations are outside the browser queue. See the [discovery note](docs/discovery.md), [architecture](ARCHITECTURE.md) and [verification matrix](docs/PROGRESS.md).

## Evaluator HTTP contract

Set `ENABLE_EVAL_HOOKS=true` for judges. The application default is disabled and either route returns 403 when disabled. The two enabled hooks require no browser cookie or operator login.

| Method and route | Request JSON | Success JSON |
|---|---|---|
| `POST /api/eval/conversations` | `{"awb":"…","tms_api_key":"…"}` | `{"conversation_id":"…","messages":[{"text":"…"}]}` |
| `POST /api/eval/conversations/{id}/messages` | `{"text":"…"}` | `{"messages":[{"text":"…"}]}` |

The second hook awaits the applicable mock-TMS write and any synchronous read-back before replying. When the write cannot be verified within the request budget, the case goes to ops and the response does not claim success. STOP returns `{"messages":[]}`. The standalone tool-name contract was unavailable during this audit. These HTTP methods, paths, fields and the existing TMS action methods were retained.

## Private address correction

Set `ADDRESS_DATA_KEY` in the server environment before using address correction. Use a dedicated 32-byte random value in standard base64, including its final `=`. Keep it in the hosting secret configuration and in your password manager. Use the same key across instances of an environment. For local use, set it in your ignored `.env.local`. In Vercel, add it under **Project Settings → Environment Variables** for **Production**, then deploy with that configuration. Check `/api/health` for `address_protection_configured: true`.

Use **Update address** or enter a correction in the simulated customer chat, then open **Review address**. The review shows the proposed street, landmark, city and pincode only in the owning sandbox session. Confirm the displayed proposal or edit it and review again. The server checks serviceability again before the write. Use synthetic address details.

New and subsequently saved cases use Node's AES-256-GCM when the key is configured. Existing plaintext rows migrate on their next successful case save. No bulk migration is run. Historical snapshots or backups may still contain data written by earlier releases. Protect them under your data retention policy. Keep a secure copy of the key. If data becomes unreadable, restore the matching key before retrying. Changing the key directly does not re-encrypt existing records. Coordinate a separate migration before rotating it.

With the key absent, malformed or unable to open the case, the server blocks address review and address writes. Other workflows and STOP remain available. New cases created before key setup retain their city while the existing address stays in the mock TMS. The evaluator's existing conversation-ID contract still returns its address confirmation in the `messages` array for the evaluator caller. It requires the key for address cases and does not grant access to browser reviews.

Customer transcripts show safe acknowledgments or summaries of recorded requests. Unclassified customer free text is not retained for new replies while private storage is unavailable. The address envelope does not cover raw customer phones used by the existing STOP matching logic, customer names, city, or server-side sandbox TMS credentials. SQLite also retains sandbox credentials until the disposable database is removed. Free-form operator replies use address and PII heuristics, so keep this environment synthetic. The mock TMS retains addresses submitted to its write endpoint.

If a deploy needs to be rolled back, use an encryption-aware revision with the same key. A pre-encryption build cannot safely interpret sealed proposals. Keep the encrypted records and matching key together in backups. The next successful case save after key recovery can resume legacy migration.

## Checks and costs

Run `npm run typecheck`, `npm test`, `npm run eval` and `npm run build`. The 300-case harness uses the supplied pilot conversations and the real orchestrator behind a mocked TMS fetch boundary.

In the earlier release audit, separate production server processes verified one TMS booking under concurrent confirmation, and fresh mock-TMS records verified all five write-back flows. See the [latest verification and earlier audit](docs/PROGRESS.md).

| Supplied conversations | Result |
|---|---:|
| Passed | 285 of 300 |
| Failed | 0 |
| STOP-policy conflicts | 15 |

The brief requires silence after STOP. The 15 conflicts expect a one-time acknowledgement. The app uses deterministic rules for English, Hinglish, Hindi and Tamil. The run made zero LLM calls for ₹0 token cost. The modeled ₹319.40 total (₹1.06/case) uses ₹45.00 of assumed infrastructure and ₹274.40 for 784 hypothetical messages at ₹0.35 each. There is no billed WhatsApp or LLM spend in this measurement. Rescue rate and cost per delivered shipment require final delivery data.

## Manual hosting and automation after review

1. Provision a dedicated mock-TMS tenant by sending `POST /v1/sandbox/tenants` to the [competition mock TMS](https://d2fx6o52qv8n2b.cloudfront.net/) with JSON `{"name":"dellos-scheduler"}`. Transfer its returned `api_key` directly to **Project Settings → Environment Variables → Production** as `TMS_API_KEY`. The browser demo creates separate tenants.
2. Use Node 24 with `ENABLE_EVAL_HOOKS=true`. Configure `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `REQUIRE_SHARED_REDIS=true` and separate values for `CRON_SECRET` and `WEBHOOK_SECRET`. Apply the environment settings to the approved release and keep the judge site and evaluator routes publicly reachable.
3. In QStash, create two schedules in UTC. Send `POST` with JSON `{}` and `Content-Type: application/json` to `/api/cron/poll` at `*/5 * * * *` and `/api/cron/reminders` at `2,12,22,32,42,52 * * * *`. The two-minute offset separates the normal start times. Use one retry and a 60-second delivery timeout after verifying that the deployed function can run that long. Forward `Authorization: Bearer <CRON_SECRET>` on both requests. For the schedule API use `Upstash-Cron`, `Upstash-Method: POST`, `Upstash-Retries: 1`, `Upstash-Timeout: 60s`, `Upstash-Forward-Authorization: Bearer <CRON_SECRET>` and `Upstash-Redact-Fields: header[Authorization]`. The schedule API's own bearer credential is the QStash token. [QStash schedule fields](https://upstash.com/docs/qstash/api-reference/schedules/create-a-schedule) · [Vercel function duration](https://vercel.com/docs/functions/configuring-functions/duration)
4. This cadence schedules 432 deliveries/day, or up to 864 attempts with one retry each. QStash Free allows 1,000/day across the account. Check other traffic before enabling the schedules and use ten-minute polling if more headroom is needed. Vercel Hobby native cron only runs daily. The app cron routes accept GET and POST. The webhook accepts POST with `x-webhook-secret`, and polling continues when webhook delivery is unavailable. [QStash pricing](https://upstash.com/pricing/qstash) · [Vercel cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)
5. Verify `/api/health` reports reachable Redis, evaluator hooks enabled and a configured polling key. In QStash Events, confirm 2xx **and** actual work in response bodies. Polling should report `fetched`, `created`, `deduplicated`, `page` and `next_page`. A skipped run gives no intake evidence. With three disposable cases, observe one reminder and handoff, cancellation on reply, and silence after STOP. Defaults are 20 minutes to the reminder and 20 more to handoff. Eligible work runs at the next sweep or later if the batch is full. Public health reports configuration and Redis reachability. Confirm scheduled cursor movement and reminder outcomes with the response bodies and case timelines.

Each poll reads at most three pages of up to 50 cases. Upstream requests, including retries, share the 30 requests/minute/key limit and a 30-second TMS request budget. Storage writes take additional time. The worker checkpoints only completed pages and holds the lease until all started imports settle. Later polls refresh page one and use the remaining two pages for backfill. A local simulation imported a stable 2,000-case backlog in 20 polls, using 59 feed requests and storing 2,000 distinct cases. That is about 100 minutes at five-minute intervals or 200 minutes at ten-minute intervals, including up to one interval before the first run. These are intake estimates. Offset movement, retries, database latency and competition for the key can increase elapsed time. Monitor age at intake and the 30-minute outreach target.

Reminder sweeps process up to 100 due cases per run. A burst can exceed that capacity, especially when each case needs both a reminder and handoff. Watch the returned counts and elapsed time. Browser sessions can observe their own test cases while scheduled intake stays private.

## AI usage

The client brief specifies the workflows and safety constraints and leaves the engine implementation open. DellOS uses deterministic intent and entity rules for supported English, Hinglish, Hindi and Tamil phrases. It clarifies or hands off ambiguous requests. It has no third-party LLM runtime path. The earlier implementation report credits Antigravity/Gemini for engineering assistance. Codex audited the checkout and ran the documented checks.
