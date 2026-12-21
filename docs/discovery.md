# DellOS | NDR Rescue — Discovery Note

**Prepared for:** Ritu Malhotra (Head of Last-Mile Operations, Dellivery)  
**Pilot scope:** 5-day FDE build, 4-week pilot evaluation  
**Source of truth:** `client_brief.md`, `kickoff_transcript.md`, pilot pack v1.1 (2,000 NDR events, 300 sample conversations), live TMS sandbox docs.

## 1. The Problem
About **18%** of Dellivery's COD shipments fail on the first delivery attempt across ~2,000 D2C brands. Each shipment that falls through to Return-to-Origin (RTO) costs the brand **₹150–₹200** in two-way freight and drives brand churn. Currently, the **40-person NDR desk in Gurugram** manually calls customers from spreadsheets, reaching only **~35%** of them — often after the courier has already initiated return.

## 2. Users & Needs
| User | Role | Primary Need |
|---|---|---|
| **End customer** | COD buyer (English, Hinglish, Hindi script, Tamil script) | Quick, low-friction way to reschedule, fix address/landmark/pincode, switch to prepaid UPI, or decline — in their own language, without spam. |
| **NDR desk agent (Gurugram)** | Ops team (Fatima's desk, 40 staff) | Single live queue with filters, full conversation + TMS timeline, clear "needs attention" / SLA flags, and instant human takeover that pauses automation. |
| **Ops Head (Ritu)** | Decision-maker | Honest visibility into contacted, resolved, rescued %, time-to-resolve, RTO trend, and **cost per rescued shipment (target ≤ ₹10)**. |
| **TMS / Engineering (Karan)** | Platform owner | Strict compliance with 30 req/min/key rate limit, retry safety, idempotent writes (`Idempotency-Key`), and zero double-booked re-attempts. |
| **Legal / Brands** | Compliance & revenue protection | Zero phone numbers/addresses sent to third-party AI logs; zero unauthorized refund/discount/free-delivery promises; immediate STOP opt-out. |

## 3. Current Workflow vs. Pilot Workflow
**Today:** Courier marks attempt failed → NDR logged in TMS → exported to spreadsheet → desk manually dials customer hours later → ~65% unreached or past cutoff → manual TMS edit → courier penalties on retries or brand churn from 31% RTO.

**Pilot ("DellOS | NDR Rescue"):**
1. **Ingest:** Poll TMS `GET /v1/ndr?status=open&per_page=50` (and optionally accept `POST /api/webhooks/tms` `ndr.created`), deduplicating by `ndr_id` and polling continuously because webhooks drop events.
2. **Engage:** Immediately open a tailored chat for the NDR `reason_code` (`CUSTOMER_NOT_REACHABLE`, `FUTURE_DELIVERY_REQUESTED`, `ADDRESS_ISSUE`, `COD_NOT_READY`, `CUSTOMER_REFUSED`) in the customer's preferred/detected language.
3. **Validate & Confirm:** Validate re-attempt dates (**today to +3 days IST, no Sundays**), slots (**morning / afternoon / evening**), and pincode serviceability (`GET /v1/pincodes/{pincode}`) against TMS rules. Confirm the structured outcome with the customer before writing back.
4. **Act safely:** Write back via idempotent TMS endpoints (`reattempt`, `address`, `payment-mode`, `rto`, `opt-out`) with a deterministic `Idempotency-Key`, shared 30 req/min/key limiter, retry/backoff, and lost-write reconciliation (`GET /v1/shipments/{awb}`).
5. **Escalate & Control:** Send **at most one reminder** on no reply (configurable, default 20 min assumption), then hand off to ops with a summary. Allow human takeover at any time (pausing automation).

## 4. Measurable Goals (4-Week Pilot)
| Metric | Baseline | 4-Week Target | Pilot Measurement Honesty |
|---|---|---|---|
| **RTO rate (pilot brands)** | 31% | **< 24%** | Requires final delivery/RTO feed from TMS; shown as *Unavailable* if feed lacks final outcome. |
| **Re-attempt success rate** | — | **> 70%** | Distinguished from *TMS-confirmed reattempt scheduled*. |
| **Median time to resolve** | Hours (manual) | **< 2 hours** | Measured from NDR creation / conversation start to confirmed outcome. |
| **First outreach SLA** | Hours (manual) | **< 30 min** | Tracked via SLA countdown on each case. |
| **Customer reach rate** | ~35% | **> 65%** (pilot aim) | `contacted / total_open_cases`. |
| **Unit cost per rescued shipment** | Manual desk | **≤ ₹10** | Honest breakdown: messaging/infra + LLM token cost (₹0 for deterministic engine). |
| **Double re-attempt incidents** | Occurred last quarter | **0** | Enforced via deterministic `Idempotency-Key` + read-after-uncertain-write. |

## 5. Scope & Non-Scope
**In scope (pilot):**
- Multilingual WhatsApp-style web chat (clearly labeled as a web chat simulation — no real WhatsApp Business API delivery in sandbox).
- All 5 NDR reason codes in the dataset (EN, Hinglish, Hindi Devanagari, Tamil script).
- Full TMS client (pagination, shared rate limiter, retries/backoff, idempotency, uncertain-write reconciliation, webhook + polling).
- Hard-coded safety guardrails (PII masking in prompts/logs, forbidden promises filter, STOP opt-out blocking, date/slot/pincode validation).
- Ops console with live filters, conversation view, timeline, human takeover, metrics, SLA badges, and per-brand config (cannot override global safety).
- Exact automated eval hooks (`/api/eval/conversations`, `/api/eval/conversations/{id}/messages`) gated by `ENABLE_EVAL_HOOKS`.
- 300-conversation eval harness + integration tests for hidden/edge cases.

**Out of scope (pilot):**
- Real WhatsApp BSP / Twilio / Gupshup template approval & live delivery.
- Payment gateway collection/webhooks (TMS generates the mock `payment_link`).
- Automated outbound voice calls (deferred unless consent, telephony access, and the 1-reminder policy explicitly allow; not faked).
- Live final-delivery tracking/courier app UI modifications.
- Offering brand-funded discounts, refunds, or free delivery.

## 6. Key Risks & Mitigations
| Risk | Impact | Mitigation |
|---|---|---|
| **Lost write response on flaky TMS** | Duplicate reschedule → courier penalty | Deterministic `Idempotency-Key` per logical action + `GET /v1/shipments/{awb}` reconciliation on timeout/5xx. Mark `UNCERTAIN` if unverifiable — never silently mark success. |
| **TMS 30 req/min/key limit** | 429 cascade / stalled ops | Shared per-key token-bucket/queue rate limiter honoring `Retry-After`. |
| **STOP policy conflict** *(documented)* | Legal risk vs. sample expectation | Client brief says *"Customers who say STOP must not be messaged again"*, while 15 `opt_out` sample cases say *"confirm opt-out once, send nothing more"*. **Decision:** follow the stricter brief (**0 outbound messages after STOP**, immediate local block + cancel reminders + call `/opt-out`, preserving local block even if TMS fails). Documented flag `OPT_OUT_SEND_CONFIRMATION` (default `false`) exists only if official clarification authorizes one confirmation. |
| **PII leakage to AI vendor** | Legal violation | Mask phones, emails, pincodes, street addresses, and free-text PII **before** any LLM prompt or structured log. Core flow runs deterministically with zero external PII transmission. |
| **False promises (refund/discount/free)** | Brand billing dispute | Application-level output filter blocks promise phrasing in EN/Hinglish/HI/TA before any message is returned. |
| **Wrong reschedule (e.g., Sunday / invalid pincode)** | Wasted courier trip | Server-side IST calendar check (today..+3d, no Sunday) and `GET /v1/pincodes/{pincode}` before any TMS write. |
| **Webhook drops** | Missed NDRs | Always poll `GET /v1/ndr` alongside webhook endpoint; dedupe by `ndr_id`. |
| **Low-confidence / unverified "rescued" metric** | Misleading ops decisions | UI separates *TMS-confirmed actions* from *actual delivered/rescued* and shows *Unavailable* when final delivery status is absent. |

## 7. Week-1 Rollout Measurement Plan
Track daily on pilot brands: (1) NDR-to-first-message p50/p95 latency (<30m target), (2) reply rate & resolution rate by reason code and language, (3) TMS write error/retry/uncertain-outcome count (0 double-bookings), (4) human takeover rate and top handoff triggers, (5) STOP opt-out count, (6) cost per rescued shipment (infra + messaging + AI tokens vs. ₹10 cap), and (7) actual next-attempt delivery rate once courier POD data joins back.
