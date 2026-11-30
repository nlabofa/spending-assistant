# services

Empty in M1. Reserved for a later Python backend (FastAPI + Postgres), planned after M8.

The M1-M8 build stays TypeScript. When this service is added, the Zod schemas in `packages/shared` can be exported as JSON Schema so the Python models are checked against them instead of retyped.

## Optional extra for this stage: text-to-SQL

Not planned for M1–M8. Noted here (November 2026) because it only becomes possible once the transactions live in Postgres.

- **What it is:** for open-ended questions that no tool parameter covers, the model writes a SQL query and the server runs it.
- **Why it waits:** the parameterised spending tool planned with P1 covers what a spending assistant is realistically asked, and there is no database before this service exists.
- **What it would need before it is safe:** a read-only database role; every query limited to the signed-in user's rows by the server (row-level security or a forced filter), never by the prompt; a statement timeout and a row limit; and eval cases that compare the query's result with totals computed in code, because a wrong query returns a plausible number.
- **Out of scope:** model-written code run in a sandbox.

Background: [`docs/tool-design.md`](../docs/tool-design.md), under "When even that isn't enough".
