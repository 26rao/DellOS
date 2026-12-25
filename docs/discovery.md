# DellOS | NDR Rescue Discovery Note

Prepared for Dellivery Last-Mile Operations. Five-day FDE build for a four-week pilot. Sources are the Dellivery client brief, kick-off transcript, pilot pack v1.1 and mock TMS API documentation.

## Problem and users

About 18% of COD shipments fail at the first attempt. Dellivery’s 40-person NDR desk in Gurugram calls from spreadsheets and reaches about 35% of customers, often after the courier has started the return. Each return-to-origin (RTO) costs the brand ₹150–₹200 in freight.

| User | Need |
|---|---|
| Customer | Reply in English, Hinglish, Hindi or Tamil. Choose a new slot, correct an address, switch to prepaid, decline or opt out. |
| NDR desk | See the case priority, reply and handoff evidence, and take over the conversation. |
| Ops lead | Track outreach, confirmed resolutions, elapsed time, final delivery and RTO rates when the data is available. |
| TMS and compliance | Handle flaky writes, protect customer details and prevent duplicate bookings, unwanted contact and unauthorized promises. |

## Pilot workflow

1. Poll open NDRs in pages of 50 and accept authenticated webhook events. Deduplicate by NDR ID. Track outreach from the failed-attempt timestamp.
2. Open a localized conversation for one of five feed reasons. Use a labeled browser simulation for the FDE build.
3. Collect and confirm a structured outcome. Reattempts are today through three days ahead in IST, excluding Sundays. Slots are morning, afternoon and evening. For address changes, collect the house or flat number, landmark and six-digit pincode, then check serviceability in TMS.
4. Write confirmed changes to TMS and record an audit timeline. Retry transient errors using the same idempotency key. Reconcile a missing write response against the shipment. Route an unverifiable write to the desk.
5. On no reply, send one reminder and then hand off. A reply cancels both timers. Takeover pauses automation. STOP cancels reminders, blocks outbound contact, and triggers TMS opt-out.

## Measure the four-week pilot

| Metric | Pilot target and evidence |
|---|---|
| First outreach | Within 30 minutes of the failed attempt. Compare TMS attempt and first-message timestamps. |
| Median time to resolve | Under two hours. Track elapsed time to a confirmed outcome. |
| Final RTO rate | Below 24% from a 31% baseline. Requires final shipment outcomes. |
| Reattempt success | Above 70%. Requires delivery outcomes after the reattempt. |
| Cost per rescued shipment | Up to ₹10 per the kick-off. Join actual messaging and infrastructure spend to verified deliveries. |

## Week-one measurement

Start with one sandbox cohort. Measure daily case counts and first outreach within 30 minutes, median and 95th-percentile resolution time, handoff reasons, duplicate writes and messages after STOP. Review unresolved cases by brand, reason and language. Inspect sample confirmations against TMS and investigate safety exceptions immediately. In a live pilot, join AWBs to final delivery or RTO events and provider bills before reporting rescue rate, reattempt success or cost per rescue.

## Scope, controls and dependencies

- The build covers the sandbox TMS, multilingual web chat, queue and filters, timeline, operator takeover, reminder and handoff, and evaluation HTTP hooks. Real WhatsApp, live voice, payment settlement and a final proof-of-delivery feed are outside the FDE scope.
- The mock TMS allows 30 requests per minute per key and can return 429 or 5xx. Share the key budget across serverless instances, respect Retry-After, and keep booking retries idempotent.
- The app follows the client brief’s zero-message STOP rule. Fifteen supplied examples expect a one-time acknowledgement and are reported as policy conflicts.
- The conversation engine runs locally with deterministic rules. Phone numbers and addresses stay out of third-party AI prompts. Brand settings cannot override STOP or permit refund, discount or free-delivery promises.
- Public judging uses disposable sandbox data. Browser sessions own their case queues and brand settings. Live scheduler execution, real outreach and final delivery still need independent verification.
