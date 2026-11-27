# services

Empty in M1. Reserved for a later Python backend (FastAPI + Postgres), planned after M8.

The M1-M8 build stays TypeScript. When this service is added, the Zod schemas in `packages/shared` can be exported as JSON Schema so the Python models are checked against them instead of retyped.
