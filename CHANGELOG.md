# Changelog

All notable changes to DellOS | NDR Rescue are recorded here.

## Unreleased — 2026-12-27

### Added
- `src/lib/workspace-seed.ts`: permanently checked-in 14-case read-only synthetic baseline (all 5 NDR reasons, 4 languages, 6 cities, active exceptions & terminal history, `final_delivery_status: null`) rendered on `/` when a session has zero live operational cases, strictly separate from `Explore Demo Cases` and never written to Redis/SQLite.
- Unified deep-navy sidebar (`#0f1f38`) and crisp light dashboard canvas (`#f4f6fa`) with single-brand hierarchy, unified white `Recovery activity` card, `NDR reason distribution` segment chart, and `Cases by city` horizontal bar chart.
- `eval/stop-policy.ts`: checks STOP detection and every assistant turn on or after `STOP` (not only the final turn) when scoring pilot fixtures.
- `eval/run-eval.ts`: asserts reminder/handoff timers are cleared on `STOP` and outputs anonymized `policy_conflict_ids`.
- End-to-end STOP regression tests in `tests/integration.test.ts` (pending reminder, pending handoff, STOP racing active confirmation, repeated STOP across locales).
- Practice-example isolation regression test covering metrics exclusion, skipped reminders/handoffs, zero external writes, and unaffected real cases.
- Opt-in **Explore Demo Cases** modal replacing auto-displayed first-visit guide and one-click immediate loading.
- Documentation suite: refreshed `README.md`, `ARCHITECTURE.md` (7 Mermaid diagrams), `docs/security.md`, `docs/deployment.md`, `docs/api-contracts.md`, `docs/engineering-decisions.md`, `docs/testing.md`, `CHANGELOG.md`, `CONTRIBUTING.md`.

### Removed
- Removed `docs/screenshots/` folder from the repository and all screenshot references from `README.md` / `docs/PROGRESS.md`.

### Fixed
- Excluded `sandbox_example: true` cases from `computeMetrics` (contacted, resolved, rescued %, cost totals) and from automated reminder/handoff sweeps (`getReminderAction`, `processAllDueReminders`).
- Preserved `opted_out` and `human_takeover` skip reasons ahead of `sandbox_example` in `getReminderAction`.
- Cleared initial `reminder_due_at` for `sandbox_example` cases at intake.

## Earlier Milestones (Git History)

- `8235983` (2026-12-27): Publish read-only judge showcases verified against mock TMS.
- `c18d59f` / `68293cc` (2026-12-27): Redesign logistics control center and clarify workspace branding.
- `83bf70f` / `19a0250` (2026-12-27): Add isolated judge examples and document sandbox provenance.
- `0ccf4aa` / `78f3cde` (2026-12-26): Show reminder eligibility and city triage in workspace.
- `3225975` / `6a8ad87` (2026-12-26): Correct transcript, payment, address, and import behavior; place KPIs above workspace.
- `a0628d6` (2026-12-21): Initial discovery, sandbox probe, core implementation, and documentation.
