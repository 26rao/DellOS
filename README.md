# DellOS | NDR Rescue

A multilingual delivery-exception console and simulated customer web chat for the India AI Open Dellivery FDE build. The app writes customer-confirmed outcomes to the competition mock TMS. The queue distinguishes a confirmed TMS action from a delivered shipment.

## Local setup and judge access

Use Node 24 and npm. Install dependencies with `npm ci`, copy `.env.example` to `.env.local`, then run `npm run dev`. Leave the TMS key unset to try the normal public demo flow.

1. Open [Operations Console](http://localhost:3000/) and select **Create test case**. The app provisions a disposable mock-TMS tenant.
2. Open a shipment from **Active** or **History**. The case workspace keeps the next step and TMS evidence above the Conversation, Activity timeline, and Shipment details views. On wide screens the queue stays visible alongside the workspace.
3. Select **Customer chat** to try the simulated customer side in the same browser. Use **Take over** in the case workspace to pause automated replies.
4. Start a private browser session to see a separate queue and brand settings. Browser access expires after 24 hours. The app retains existing stored records, including records imported by background jobs.

Customer chat keeps the transcript and composer tied to the selected case, including when a previous request is still in flight. The chat opens at the latest message and uses the same status colors and labels as the operations console.

Search, filters and sorting run across the full browser-scoped case list before it is divided into pages. Actionable cases lead the active queue even when it is sorted by recency. The **Latest TMS write** and **Final delivery** fields show separate evidence.

The [existing public demo](https://dellos-ndr-rescue.vercel.app/) was reachable without login and passed a disposable evaluator reattempt. It reports the earlier open sandbox mode. The browser isolation described above is in the reviewed local build.

The customer channel is a web simulation. Use sandbox data exclusively. The protected scheduler tenant and evaluator conversations are outside the browser queue. See the [discovery note](docs/discovery.md), [architecture](ARCHITECTURE.md) and [verification matrix](docs/PROGRESS.md).

## Evaluator HTTP contract

Set `ENABLE_EVAL_HOOKS=true` for judges. The application default is disabled and either route returns 403 when disabled. The two enabled hooks require no browser cookie or operator login.

| Method and route | Request JSON | Success JSON |
|---|---|---|
| `POST /api/eval/conversations` | `{"awb":"…","tms_api_key":"…"}` | `{"conversation_id":"…","messages":[{"text":"…"}]}` |
| `POST /api/eval/conversations/{id}/messages` | `{"text":"…"}` | `{"messages":[{"text":"…"}]}` |

The second hook finishes the applicable mock-TMS action before responding. STOP returns `{"messages":[]}`. The standalone tool-name contract was unavailable during this audit. These HTTP methods, paths, fields and the existing TMS action methods were retained.

## Checks and costs

Run `npm run typecheck`, `npm test`, `npm run eval` and `npm run build`. The 300-case harness uses the supplied pilot conversations and the real orchestrator behind a mocked TMS fetch boundary.

The control-center review passed 35 tests. In the earlier release audit, separate production server processes verified one TMS booking under concurrent confirmation, and fresh mock-TMS records verified all five write-back flows. See the [verification matrix](docs/PROGRESS.md#earlier-release-review).

| Supplied conversations | Result |
|---|---:|
| Passed | 285 of 300 |
| Failed | 0 |
| STOP-policy conflicts | 15 |

The brief requires silence after STOP. The 15 conflicts expect a one-time acknowledgement. The app uses deterministic rules for English, Hinglish, Hindi and Tamil. The run made zero LLM calls for ₹0 token cost. The modeled ₹319.40 total (₹1.06/case) uses ₹45.00 of assumed infrastructure and ₹274.40 for 784 hypothetical messages at ₹0.35 each. There is no billed WhatsApp or LLM spend in this measurement. Rescue rate and cost per delivered shipment require final delivery data.

## Manual hosting and automation after review

1. Provision a dedicated mock-TMS tenant by sending `POST /v1/sandbox/tenants` to the [competition mock TMS](https://d2fx6o52qv8n2b.cloudfront.net/) with JSON `{"name":"dellos-scheduler"}`. Transfer its returned `api_key` directly to **Project Settings → Environment Variables → Production** as `TMS_API_KEY`. The browser demo creates separate tenants.
2. Use Node 24 with `ENABLE_EVAL_HOOKS=true`. Configure `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `REQUIRE_SHARED_REDIS=true` and separate values for `CRON_SECRET` and `WEBHOOK_SECRET`. Apply the environment settings to the approved release and keep the judge site and evaluator routes publicly reachable.
3. In QStash, create two schedules with `*/10 * * * *` in UTC. Set destination method **POST**, JSON body `{}`, one retry and a 60-second delivery timeout after checking the host function duration. Use the released HTTPS origin for `/api/cron/poll` and `/api/cron/reminders`. Set destination headers `Content-Type: application/json` and `Authorization: Bearer <CRON_SECRET>`. For the schedule API, set `Upstash-Cron`, `Upstash-Method: POST`, `Upstash-Retries: 1`, `Upstash-Timeout: 60s` and `Upstash-Forward-Authorization: Bearer <CRON_SECRET>`. The schedule API’s own bearer authorization uses the QStash token. [QStash schedule fields](https://upstash.com/docs/qstash/api-reference/schedules/create-a-schedule) · [Vercel function duration](https://vercel.com/docs/functions/configuring-functions/duration)
4. Two ten-minute schedules give 288 deliveries/day, or 576 attempts if every delivery uses its one retry. Retries count toward QStash’s 1,000/day Free limit. Vercel Hobby native cron only runs daily. Both app cron routes accept GET and POST. The webhook uses POST with `x-webhook-secret`. Use polling when the sender cannot provide that header. [QStash pricing](https://upstash.com/pricing/qstash) · [Retry behavior](https://upstash.com/docs/qstash/features/retry) · [Vercel cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)
5. Confirm `/api/health` reports reachable Redis, evaluator hooks enabled and a configured polling key. Confirm QStash records 2xx deliveries for both routes and polling returns intake counts. Use three disposable cases to observe one reminder then handoff, cancellation on reply, and silence after STOP. Defaults are 20 minutes to the reminder and 20 more to handoff, with timing rounded to the next scheduler run. Repeat the two-session and evaluator smoke tests on the released origin.

The deployed health endpoint reported a reachable Redis backend and enabled evaluator hooks. It reported no configured scheduler TMS key. Live QStash delivery still needs verification after setup. The seeded 2,000-case backlog takes multiple polls. A 30-minute outreach target needs monitoring under the real arrival rate, scheduler jitter and provider quotas.

## AI usage

The earlier implementation report credits Antigravity/Gemini for engineering assistance. Codex audited this checkout, reproduced regressions, edited the code and documentation, and ran tests. The application has no third-party LLM runtime path.
