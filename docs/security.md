# Security and Privacy

This document describes the security controls actually implemented in DellOS and the residual risks inherent to a public competition sandbox.

## Implemented Controls

- **Fail-closed machine authentication:** `/api/cron/poll`, `/api/cron/reminders`, server-key `/api/tms/poll`, and `POST /api/cases` require `Authorization: Bearer <CRON_SECRET>`. `/api/tms/webhook` requires `x-webhook-secret`. Secrets are compared with `crypto.timingSafeEqual` (`src/lib/auth.ts`) and return `503` when unconfigured.
- **Session-scoped browser isolation:** Each browser receives an HttpOnly, SameSite=Lax cookie (`dellos_demo_session`, `Secure` on HTTPS/Vercel, 24h maxAge). Its SHA-256 hash scopes cases, brand rules, metrics, polling, and demo examples. Foreign case reads and mutations return `404`.
- **Cross-site & write rate protections:** Public writes reject `sec-fetch-site: cross-site` (`403`) and apply per-IP and global rate caps via `limitPublicWrite` (`src/lib/demo-session.ts`).
- **PII masking:** `maskPiiInText`, `maskPhone`, `maskAddress`, and `safeLog` (`src/lib/safety.ts`) redact phones, emails, pincodes, bearer tokens, and free-text street patterns (English, Hindi, Tamil). `sanitizeCase` strips `customer_phone_raw`, `eval_tms_api_key_ref`, `demo_session_id`, `protected_address_data`, `address_data_unreadable`, and `courier_remark` from HTTP responses.
- **Encrypted private address storage:** When `ADDRESS_DATA_KEY` (32-byte base64) is set, `encodeCase` (`src/lib/address-protection.ts`) seals address fields, drafts, pending proposals, message text, and courier remarks with AES-256-GCM (fresh 12-byte nonce, associated data bound to `conversation_id` and `demo_session_id`). Address review returns only the current pending proposal to the owning browser with `Cache-Control: private, no-store, max-age=0`.
- **No third-party LLM PII exposure:** The conversation engine is fully deterministic (`llm_calls: 0`). Customer phone numbers and addresses are never sent to external AI APIs.
- **Safety policy enforcement in code:**
  - Zero outbound messages on or after `STOP` (persisted locally before calling TMS opt-out).
  - Forbidden-promise guard checks agent and operator messages for unauthorized refunds, discounts, cashback, coupons, or free delivery.
  - Strict date, slot, pincode, and brand action allowlist validation prior to every TMS write.
- **Production fail-closed storage/rate limit:** With `REQUIRE_SHARED_REDIS=true` (auto-enabled on Vercel), missing or unreachable Redis returns `503` instead of falling back to process-local memory.
- **No secrets in repo:** `.env`, `.env.*` (except `.env.example`), local SQLite files, and `.vercel` are gitignored. Automated working-tree and full-history scans found zero real credentials (the only regex hit is the synthetic literal `Bearer sk-secret-12345` in the PII masking unit test in `tests/integration.test.ts`).

## Residual Risks & Disclosures

- **Public sandbox demo:** By competition requirement, the console and evaluator endpoints are accessible without operator login. Use synthetic sandbox data only.
- **Server-side fields outside the AES envelope:** Raw customer phone numbers (used for local tenant-scoped STOP blocking), customer names, cities, and ephemeral TMS sandbox keys remain stored server-side (24h TTL for Redis ephemeral keys).
- **External mock TMS retention:** Confirmed addresses submitted to the organizer's mock TMS persist in that sandbox tenant.
- **No automated history rewrite:** Never commit secrets; if a real credential is ever exposed, rotate it immediately before deciding on any repository history rewrite.
