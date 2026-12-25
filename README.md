# DellOS | NDR Rescue

A multilingual delivery-exception console and simulated customer web chat for the India AI Open Dellivery FDE build. The app writes customer-confirmed outcomes to the competition mock TMS. The queue distinguishes a confirmed TMS action from a delivered shipment.

## Local setup and judge access

Use Node 24 and npm. Install dependencies with `npm ci`, copy `.env.example` to `.env.local`, then run `npm run dev`. Leave the TMS key unset to try the normal public demo flow.

1. Open [Operations Console](http://localhost:3000/) and select **Create test case**. The app provisions a disposable mock-TMS tenant. The create endpoint assigns Wakefit. Import existing sandbox cases with **Sandbox tools → Poll TMS** to work with the brands returned on those records.
2. Open a shipment from **Active** or **History**. The case workspace keeps the next step and TMS evidence above the Conversation, Activity timeline, and Shipment details views. On wide screens the queue stays visible alongside the workspace.
3. Select **Customer chat** to try the simulated customer side in the same browser. Use **Take over** in the case workspace to pause automated replies.
4. Start a private browser session to see a separate queue and brand settings. Browser access expires after 24 hours. The app retains existing stored records, including records imported by background jobs.

Customer chat keeps the transcript and composer tied to the selected case, including when a previous request is still in flight. The chat opens at the latest message and uses the same status colors and labels as the operations console.

The case panel labels the courier's reported issue and any recorded customer dispute. It shows customer confirmation and resolution source when the activity supports them. **Shipment details** shows case age and the time from the reported failed attempt to the first simulated message, measured against the 30-minute pilot target. The target is unavailable when the attempt timestamp is missing or unreliable. Simulated outreach measures a sandbox event.

Reattempt dates use Indian Standard Time and the client window of today through three days ahead, excluding Sundays. The agent accepts ISO dates, day-first dates such as `28-12-26` or `28/12/2026`, an ordinal that uniquely identifies a date in the window, and common relative phrases. Unclear choices need clarification. Clock times can suggest a broad slot and never guarantee a precise arrival time.

**Send reminder** is available only when the first follow-up is due and the customer has yet to reply. After one reminder, the next eligible action is ops handoff at its due time. The case workspace shows the reason when an action is disabled. Replies, STOP, takeover and closed cases end or suspend this automation.

Search, filters and sorting run across the full browser-scoped case list before it is divided into pages. Actionable cases lead the active queue even when it is sorted by recency. The **Latest TMS write** and **Final delivery** fields show separate evidence.

The [public demo](https://dellos-ndr-rescue.vercel.app/) is intended for judge access without login. To check which revision is serving, open `/api/health`. The reviewed build reports `ops_auth_mode: session-scoped-sandbox`. An earlier public smoke test verified a disposable evaluator reattempt.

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
3. In QStash, create two schedules with `*/10 * * * *` in UTC. Set destination method **POST**, JSON body `{}`, one retry and a 60-second delivery timeout after checking the host function duration. Use the released HTTPS origin for `/api/cron/poll` and `/api/cron/reminders`. Set destination headers `Content-Type: application/json` and `Authorization: Bearer <CRON_SECRET>`. For the schedule API, set `Upstash-Cron`, `Upstash-Method: POST`, `Upstash-Retries: 1`, `Upstash-Timeout: 60s` and `Upstash-Forward-Authorization: Bearer <CRON_SECRET>`. The schedule API’s own bearer authorization uses the QStash token. Set `Upstash-Redact-Fields: header[Authorization]` on each schedule to hide the destination credential from QStash logs. [QStash schedule fields](https://upstash.com/docs/qstash/api-reference/schedules/create-a-schedule) · [Vercel function duration](https://vercel.com/docs/functions/configuring-functions/duration)
4. Two ten-minute schedules give 288 deliveries/day, or 576 attempts if every delivery uses its one retry. Retries count toward QStash’s 1,000/day Free limit. Vercel Hobby native cron only runs daily. Both app cron routes accept GET and POST. The webhook uses POST with `x-webhook-secret`. Use polling when the sender cannot provide that header. [QStash pricing](https://upstash.com/pricing/qstash) · [Retry behavior](https://upstash.com/docs/qstash/features/retry) · [Vercel cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)
5. Confirm `/api/health` reports reachable Redis, evaluator hooks enabled and a configured polling key. Confirm QStash records 2xx deliveries for both routes and polling returns intake counts. Use three disposable cases to observe one reminder then handoff, cancellation on reply, and silence after STOP. Defaults are 20 minutes to the reminder and 20 more to handoff, with timing rounded to the next scheduler run. Repeat the two-session and evaluator smoke tests on the released origin.

The deployed health endpoint reported reachable Redis and enabled evaluator hooks. It reported no configured scheduler TMS key. Live QStash delivery still needs verification after setup.

Each scheduled poll requests at most three pages of up to 50 cases, shares the mock TMS limit of 30 requests/minute/key with other callers, and has a 30-second TMS request budget. Database writes and locks use additional execution time. The worker saves the cursor after each completely imported backfill page. A failed page remains the first page to resume. Later runs refresh page one when starting deeper in the backlog, leaving up to two pages for backfill. A stable 2,000-case backlog takes about 20 runs at this configuration, or roughly 3 hours 20 minutes including up to one interval before the first run. This estimate assumes full pages and excludes retries and competing traffic. Offset pagination can move when the open list changes. Deduplication and repeating sweeps cover still-open cases, while a missed case that closes between scans may need webhook delivery or reconciliation. A 30-minute outreach target needs monitoring under the real arrival rate and provider quotas.

## AI usage

The client brief specifies the workflows and safety constraints and leaves the engine implementation open. DellOS uses deterministic intent and entity rules for supported English, Hinglish, Hindi and Tamil phrases. It clarifies or hands off ambiguous requests. It has no third-party LLM runtime path. The earlier implementation report credits Antigravity/Gemini for engineering assistance. Codex audited the checkout and ran the documented checks.
