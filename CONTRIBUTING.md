# Contributing

## Development Setup

1. Node 24+ and `npm`.
2. `npm ci`
3. Copy `.env.example` to `.env.local` (leave `UPSTASH_*` empty for local SQLite at `./data/dellos.db`).
4. `npm run dev`

## Guardrails

- Never commit `.env*` secrets, SQLite files, or real customer PII.
- Preserve exact evaluator HTTP routes and JSON shapes: `POST /api/eval/conversations` and `POST /api/eval/conversations/{id}/messages`.
- Never modify `eval/data/sample_conversations.jsonl` or weaken strict `STOP`, forbidden-promise, PII, or validation guards to improve eval scores.
- Keep `sandbox_example: true` cases excluded from operational metrics and automated reminder/handoff sweeps.
- Run before opening a PR or committing:

```bash
npm test
npm run eval
npm run typecheck
npm run build
```

## Documentation Style

- Distinguish local tests, disposable mock-TMS verification, and hosted production evidence explicitly.
- Keep simulated channels (web chat, payment links) and unimplemented features (outbound voice, final POD feed) clearly labeled.
