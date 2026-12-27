# Deployment Runbook

DellOS is deployed on **Vercel** (Node runtime, Next.js 15 App Router) backed by **Upstash Redis REST** and scheduled via **Upstash QStash**.

Current production URL: `https://dellos-ndr-rescue.vercel.app`

## Required Production Environment Variables

Configure these in **Vercel → Project Settings → Environment Variables → Production**. Never commit or paste secret values in chat/issues. See [`.env.example`](../.env.example) for descriptions.

| Variable | Required in prod | Purpose |
|---|---|---|
| `TMS_BASE_URL` | Yes | Organizer mock TMS origin (`https://d2fx6o52qv8n2b.cloudfront.net`). |
| `TMS_API_KEY` | Yes (for scheduler) | Dedicated sandbox tenant key for automated `/api/cron/poll` ingestion. |
| `ADDRESS_DATA_KEY` | Yes (for address flow) | Standard base64 of 32 random bytes (AES-256-GCM envelope). Keep identical across instances. |
| `ENABLE_EVAL_HOOKS` | Yes (`true`) | Enables exact competition evaluator HTTP hooks. |
| `UPSTASH_REDIS_REST_URL` | Yes | Shared durable storage, locks, and 30 req/min/key limiter. |
| `UPSTASH_REDIS_REST_TOKEN` | Yes | Auth token for Upstash Redis REST. |
| `REQUIRE_SHARED_REDIS` | Recommended (`true`) | Auto-`true` on Vercel (`VERCEL=1`); fails closed (`503`) if Redis is unavailable. |
| `CRON_SECRET` | Yes | Protects `/api/cron/poll`, `/api/cron/reminders`, server-key `/api/tms/poll`, and `POST /api/cases`. |
| `WEBHOOK_SECRET` | Yes | Protects `POST /api/tms/webhook` (`x-webhook-secret`). |
| `REMINDER_DELAY_MINUTES` | Optional (`20`) | Delay before the single allowed no-reply reminder. |
| `OPS_HANDOFF_DELAY_MINUTES` | Optional (`20`) | Delay after the reminder before ops handoff. |
| `EST_WHATSAPP_MSG_COST_INR` | Optional (`0.35`) | Modeled outbound message unit cost (not billed spend). |
| `EST_INFRA_PER_CASE_INR` | Optional (`0.15`) | Modeled per-case infra allocation (not billed spend). |

## Scheduler Setup (Upstash QStash)

Vercel Hobby native cron runs only once daily, which cannot satisfy the 20m/20m reminder-and-handoff policy. Use two UTC QStash schedules instead (432 deliveries/day total, within QStash Free's 1,000/day budget):

1. **Poll schedule:** `POST https://<host>/api/cron/poll` at `*/5 * * * *` with `Authorization: Bearer <CRON_SECRET>`, `Content-Type: application/json`, body `{}`, `Upstash-Retries: 1`, `Upstash-Timeout: 60s`, and `Upstash-Redact-Fields: header[Authorization]`.
2. **Reminder/handoff schedule:** `POST https://<host>/api/cron/reminders` at `2,12,22,32,42,52 * * * *` with the same headers and body.

## Key Rotation Notes

- Do **not** replace `ADDRESS_DATA_KEY` directly in place: existing sealed records require the original key to decrypt. Coordinate an offline re-encryption migration before rotating.
- Rolling back production must target an encryption-aware commit using the same `ADDRESS_DATA_KEY`.

## Post-Deploy Verification Checklist

1. `GET /api/health` returns HTTP `200` with `ok: true`, `storage_backend: "upstash-redis"`, `storage_reachable: true`, `redis_rate_limiter: "upstash-redis"`, `eval_hooks_enabled: true`, `address_protection_configured: true`, `tms_poll_configured: true`, `cron_secret_configured: true`, `webhook_secret_configured: true`.
2. Open `/` in an incognito browser: dashboard loads without login, **Explore Demo Cases** is opt-in (nothing auto-loads), **Shared showcase** renders all 3 read-only snapshots.
3. Click **Explore Demo Cases**, load isolated examples, verify KPIs remain excluded (`0` operational cases), verify a second incognito session cannot access the first session's case ID (`404`).
4. Against a fresh disposable mock-TMS tenant, verify `POST /api/eval/conversations` and `POST /api/eval/conversations/{id}/messages` return exact JSON shapes and persist confirmed write-backs in TMS.
5. Check QStash Events for `2xx` **and** meaningful JSON bodies (`fetched`, `created`, `deduplicated`, `reminders_sent`, `handed_to_ops`) — not merely `skipped: true`.
