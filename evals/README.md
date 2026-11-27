# evals

Empty in M1. This folder will hold the checks that answer "how do you know it works?".

| Milestone | What arrives here |
|---|---|
| M5 | `promptfooconfig.yaml`: 10 cases run over HTTP against the local server (expected category, expected tool call, expected amount) |
| M6 | 20 cases, including prompt injection in a memo and out-of-data questions; one LLM-graded rubric; `run.py`, a Python script that re-runs the same cases |
| M7 | The suite runs in GitHub Actions and fails the build below a pass-rate threshold |

Cases come from `fixtures/transactions.json` (which carries hand-assigned category labels) plus hand-written questions whose expected answers are computed in code.
