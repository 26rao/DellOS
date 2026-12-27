# API Contracts

## Mandatory Automated Evaluator Hooks

Enabled only when `ENABLE_EVAL_HOOKS=true` (returns `403` otherwise). No browser session cookie is required. Both return `Cache-Control: private, no-store`.

### `POST /api/eval/conversations`

Retrieves the shipment's NDR from the mock TMS using the supplied key and starts an independent conversation.

Request:
```json
{ "awb": "DLV12345678", "tms_api_key": "<disposable-tenant-key>" }
```

Response (`200`):
```json
{
  "conversation_id": "conv_...",
  "messages": [{ "text": "..." }]
}
```

### `POST /api/eval/conversations/{id}/messages`

Processes one customer message synchronously, including validation, TMS write-back, and lost-response reconciliation, before responding. On `STOP`, returns `{ "messages": [] }`.

Request:
```json
{ "text": "Yes, correct" }
```

Response (`200`):
```json
{
  "messages": [{ "text": "..." }]
}
```

Errors: `400` invalid payload, `403` hooks disabled, `404` unknown or non-evaluator conversation ID, `503` busy lock or missing `ADDRESS_DATA_KEY` for address actions, `500`/`502` upstream error.

---

## Application & Operations Routes

| Method & Path | Auth | Notes |
|---|---|---|
| `GET /api/health` | Public | Reports storage reachability, Redis limiter mode, env configuration flags (no secrets). |
| `GET /api/cases` | Browser cookie | Returns sanitized projections scoped to `dellos_demo_session`. Supports `status`, `reason`, `language`, `brand`, `attention`, `q`. |
| `POST /api/cases` | `Bearer CRON_SECRET` | Ingests a supplied NDR event object. |
| `GET /api/cases/{id}` | Owning cookie | Returns single sanitized case with owner-visible redacted transcript (`404` for foreign session). |
| `PATCH /api/cases/{id}` | Owning cookie | `{ action: "takeover" \| "release" \| "operator_message", text? }`. Rejects sends on opted-out cases (`409`). |
| `POST /api/cases/{id}/chat` | Owning cookie | Simulates one customer message `{ text, address_revision? }`. Waits for TMS write-back before replying. |
| `GET /api/cases/{id}/address-review` | Owning cookie | Decrypts pending address proposal only (`Cache-Control: private, no-store, max-age=0`). |
| `POST /api/cases/{id}/address-review` | Owning cookie | Accepts `{ line1, landmark, city, pincode }`, checks serviceability, creates fresh proposal revision. |
| `POST /api/cases/{id}/reminder` | Owning cookie | Triggers reminder/handoff if eligible under `getReminderAction` (no timing override). |
| `GET /api/metrics` | Browser cookie | Session metrics excluding `sandbox_example: true` cases. `rescued_pct` is `null` without final POD. |
| `GET /api/brands` | Browser cookie | Lists session-scoped brand rules and immutable `global_safety_rules`. |
| `PATCH /api/brands` | Browser cookie | Updates tone, allowed actions, and languages for supported brands (cannot override STOP/promise rules). |
| `POST /api/tms/sandbox-ndr` | Browser cookie | Creates a fresh isolated mock-TMS tenant and one test NDR (`Idempotency-Key` UUID supported). |
| `POST /api/tms/examples` | Browser cookie | Empty POST only. Provisions isolated demo tenant, loads up to 6 diverse open NDRs marked `sandbox_example: true`. |
| `POST /api/tms/poll` | Cookie + `api_key` OR `Bearer CRON_SECRET` | Paginated intake (`max_pages` 1–5, `per_page` 1–50). Blank key without `CRON_SECRET` returns `401`. |
| `POST /api/tms/webhook` | `x-webhook-secret` | Deduplicates by `webhook:ndr:<ndr_id>` and runs standard intake. |
| `GET`/`POST /api/cron/poll` | `Bearer CRON_SECRET` | Overlapping-safe scheduled intake (3 pages × 50, refreshes page 1, checkpoints backlog cursor). |
| `GET`/`POST /api/cron/reminders` | `Bearer CRON_SECRET` | Overlapping-safe sweep (up to 100 due non-example cases oldest first). |
