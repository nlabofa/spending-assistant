# evals

This folder holds the checks that answer "how do you know it works?". So far it has the [question bank](#the-question-bank); the eval suite itself arrives in M5.

| Milestone | What arrives here |
|---|---|
| M5 | `promptfooconfig.yaml`: 10 cases run over HTTP against the local server (expected category, expected tool call, expected amount) |
| M6 | 20 cases, including prompt injection in a memo and out-of-data questions; one LLM-graded rubric; `run.py`, a Python script that re-runs the same cases |
| M7 | The suite runs in GitHub Actions and fails the build below a pass-rate threshold |

Cases come from `fixtures/transactions.json` (which carries hand-assigned category labels) plus hand-written questions whose expected answers are computed in code.

## The question bank

[`questions.json`](questions.json) is a living list of questions for the chat assistant: every one that was run against the real model or typed into the app while building, plus proposed ones written for coverage. It exists so a question that once went wrong is never lost, and so M5's eval cases can be picked from a list instead of invented on the day.

**To read it, open [`questions.md`](questions.md):** the same bank as one table per category, with the question, the expected answer and the status, and the notes underneath. It is generated from the JSON and must not be edited by hand. The JSON stays the single source because a script and M5's eval tool need exact fields; the Markdown is for people.

After editing the JSON, run the check. It validates the JSON, prints a summary by category, and rewrites `questions.md` if the JSON has changed, so the two cannot drift:

```bash
pnpm validate:questions
```

`pnpm questions:md` is the same command under a second name. Neither calls the model.

Each entry has:

| Field | Meaning |
|---|---|
| `category` | One of the groups listed at the top of the file (spending totals, rankings, follow-ups, affordability, safety, the step limit and so on) |
| `question`, `after` | The message, and for a follow-up the earlier user messages in the same conversation |
| `expect.behaviour` | `answer`, `decline`, `ask_for_detail` or `no_data` |
| `expect.tools`, `expect.args` | Which tool should be called, and the arguments that matter |
| `expect.answerIncludesOneOf` | For a question with more than one fair reading: two or more lists, and the answer must contain every string of at least one of them |
| `expect.periodShown` | Text that the line the app shows under the answer must contain (what was looked up and the period). The app draws that line from the tool result, so this checks what the user sees without depending on the model's wording |
| `expect.answerIncludes`, `expect.answerExcludes` | Text the answer must and must not contain. Amounts are worked out from the fixtures in code, not copied from a model answer |
| `status` | `pass`, `flagged` (a run had a defect; the note says what, and how often if it was run more than once) or `not_run` |
| `origin` | `phone` (typed in the app), `run` (a scripted run during a build batch) or `proposed` (never run) |
| `dateSensitive` | The expected answer depends on the server's date; see `today` at the top of the file |
| `lastAnswer` | Optional. The model's answer, word for word, from the latest real run. Shown as "Model said" in `questions.md` |
| `finding` | The entry in [`docs/findings.md`](../docs/findings.md) the question led to, if any |

How to keep it current:

- **A question went wrong on the phone or in a run:** add it with `status: "flagged"` and a note saying what was wrong, before fixing anything. Once a fix is confirmed on a real run, change it to `pass` and keep the note as history.
- **A new tool or parameter:** add a few questions for it as `proposed`.
- **A tool gap** (a question the tools cannot answer yet): add it anyway, with the gap in the note. The list of these is what decides which parameter to add next.

Two things M5 has to deal with before these can run unattended:

- **The date.** About a quarter of the entries depend on "today" (payday, "last month"). Done: see [Pinning the date](#pinning-the-date).
- **Wording.** `answerIncludes` is a plain text match. It can check an amount, but not whether an answer gave advice or sounded sure about something it should not; those need a graded rubric (M6).

### Pinning the date

The expected answers were written for 1 December 2026 (`today` in `questions.json`). Start the server with that date before running them:

```bash
SERVER_TODAY=2026-12-01 PORT=3001 pnpm --filter server start
```

- **Why:** a test should fail only when the thing it tests has changed. Without this, questions start failing because a day has passed.
- **What it changes:** the date in the instructions, in the bills and affordability tools and in the follow-up chips. Durations in the log stay real. The code is [`server/src/clock.ts`](../server/src/clock.ts).
- **Why port 3001:** the everyday server on port 3000 keeps the real date, so the app never shows answers for the wrong day.
- **How to tell:** the server prints a warning when it starts, and `GET /health` returns `today` and `todayPinned`. A date that does not exist stops the server from starting.

Measured on 1 January 2027, one run each of the 19 date-sensitive questions that need no earlier message: 18 passed with the date pinned, 12 on the real date. The one that missed with the date pinned (`q061`) missed on the real date too, because the model called two tools it did not need.

> Every problem found while building, with its cause, fix and the eval case it should become, is in [`docs/findings.md`](../docs/findings.md). The case below is [F1](../docs/findings.md#f1-the-same-transaction-gets-different-categories-on-different-runs) there, and the self-reported confidence problem is [F2](../docs/findings.md#f2-the-models-own-confidence-score-says-nothing).

## Head start for M5: the `txn_015` flip

Found in M2 (November 2026). Keep `txn_015` as an M5 case: it is the first known *ambiguous* case, the clearest example of why one run per case is not enough, and the reason the eval scores uncertainty and not only accuracy (see [Decisions](#decisions-november-2026) and [Revised approach](#revised-approach-design-for-ambiguity-not-case-by-case)).

### What was observed

- Model: `gpt-4o-mini`, temperature 0, strict structured output (Responses API).
- Fixture: `txn_015`, labelled `transport` (it was fuel).
- Results across runs of the same prompt: sometimes `transport`, sometimes `utilities`. It happened in all three ways of calling the model: the AI SDK (`categorise:fixtures`, `POST /categorise`), the raw `openai` script and the LangChain script. One LangChain run returned `{ category: "utilities", merchant: "TotalEnergies", confidence: 0.9 }`.

Reproduce it (each run is one paid model call):

```bash
pnpm --filter server openai:categorise txn_015     # raw openai package
pnpm --filter server langchain:categorise txn_015  # LangChain
pnpm categorise:fixtures                           # all fixtures via the AI SDK; txn_015 shows ✓ or ✗
```

Run it a few times: the flip does not show up on every run.

### Why `txn_015` flips

The narration is `POS PURCHASE TOTALENERGIES LEKKI PH1 LA NG REF 55029`, ₦25,000.

**1. The input really is ambiguous.** Nothing in it says "fuel" or "petrol". The model has to infer from the brand that this was a petrol station, and two of the category descriptions (`CATEGORY_GUIDE` in [`server/src/ai/categorise.ts`](../server/src/ai/categorise.ts)) both fit:

- `transport` explicitly mentions "fuel stations", but the model has to make the jump from TotalEnergies to fuel station.
- `utilities` mentions "electricity". The word "Energies" in the name points that way.
- TotalEnergies stations also sell cooking gas refills, which you could argue is a household utility. ₦25,000 fits fuel or a gas refill.

So the model rates `transport` and `utilities` as almost equally likely. It's a near-tie.

**2. Temperature 0 doesn't make the output fully deterministic.** Temperature 0 means "always pick the most likely token". OpenAI's servers don't compute those likelihoods exactly the same way every time, though. Batching, different GPUs and floating-point rounding all shift the numbers very slightly. For a clear case like Chicken Republic, the top choice wins easily and those tiny shifts don't matter. In a near-tie they can change which one comes out on top, so the answer flips. The LangChain request also differs from the raw one by about 25 tokens, and a different input can shift a near-tie too. But it flips within a single script as well, so that isn't the main cause.

**3. The confidence doesn't warn you.** The model said 0.9 on an answer that flips between runs. That `confidence` is a number the model writes as part of its JSON. It isn't the model's actual probability. Don't treat it as a reliability score.

### How the M5 eval handles it

An eval doesn't fix this. It measures it, so you can tell whether a fix works without breaking anything else.

- **Run each case several times.** For example, run `txn_015` five times and assert `category == transport`. Instead of a single ✓ or ✗, you get a pass rate per case, like 3/5. A case below 100% is unstable, which is a different problem from one that's always wrong.
- **Catch regressions.** When you change the prompt to fix `txn_015`, the same run re-checks all 32 cases. Then you know the fix didn't, say, push Bolt rides into `utilities`.
- **Compare variants side by side.** You can run prompt A against prompt B, or `gpt-4o-mini` against another model, on the same cases and compare scores. Without that, "the new prompt is better" is just a feeling.

`categorise:fixtures` is the manual version of this. It runs everything once, so it can't tell "unstable" from "wrong".

A rough sketch of the case for `promptfooconfig.yaml`. Check the field names against the promptfoo docs when M5 starts; this shows the idea, not tested config:

```yaml
providers:
  - id: http
    config:
      url: http://localhost:3000/categorise
      method: POST
      body: { id: '{{id}}', narration: '{{narration}}', amountKobo: '{{amountKobo}}', direction: '{{direction}}', channel: '{{channel}}' }
      transformResponse: json.results[0]

tests:
  - description: txn_015 fuel station (known near-tie with utilities)
    vars: { id: txn_015, narration: POS PURCHASE TOTALENERGIES LEKKI PH1 LA NG REF 55029, amountKobo: 2500000, direction: debit, channel: pos }
    assert:
      - type: javascript
        value: output.category === 'transport'
```

Run the suite with repeats (promptfoo has a repeat option) so each case reports a pass rate, not a single result.

### Fixes, from cheapest to most robust

1. **Make the prompt explicit.** Name the brands in the transport description, e.g. "fuel and petrol stations (TotalEnergies, Mobil, Conoil, NNPC, MRS, Oando)". Add a rule: "Fuel stations are transport even when the name contains 'energy'; utilities is for electricity, water and internet bills." This removes most of the ambiguity, and it's the fix to try first. The eval then confirms it reaches 5/5 without breaking anything else.
2. **Look up known merchants in code before calling the model.** A small table (`TOTALENERGIES → transport`, `IKEDC → utilities` and so on) gives a 100% stable, free answer for merchants you already know. The model then only handles the unknowns. Real banking apps work this way, and user corrections can feed the same table later.
3. **Let the model reason first.** Add a short `reason` field before `category` in the schema, so the model writes "TotalEnergies is a petrol station…" before it commits to a category. It helps with ambiguous cases and costs a few output tokens.
4. **Detect near-ties from real probabilities.** OpenAI can return the actual probabilities of each token (called logprobs) instead of a self-reported number. A close call between two categories could then be flagged as "unsure" and shown to the user to confirm.

There's also a label question to decide: is a cooking gas refill at a TotalEnergies station `transport` or `utilities`? If the answer is "it depends", the fixture should say so, or you accept that one case can't score 100%.

The first plan was: fix 1 in M5, with the eval proving it works; fix 2 when the app connects to `/categorise`. **This was revised.** See below.

### Decisions (November 2026)

- **Label policy:** fuel at a station is `transport`. A cooking gas refill at a station is `utilities`.
- **`txn_015` was fuel.** Its label stays `transport`; that's the ground truth.
- **But the narration can't show it.** `POS PURCHASE TOTALENERGIES LEKKI PH1 LA NG REF 55029` for ₦25,000 reads the same whether it was fuel or gas. A human reading the statement couldn't tell either. So the model flipping isn't really a bug: it's honestly torn, and then hides that behind `confidence: 0.9`. The correct behaviour is "transport or utilities, ask the user", not a confident guess.

### Revised approach: design for ambiguity, not case by case

Fix 1 (naming brands in the prompt) only patches cases you already know. Real transactions will keep producing narrations that fit two categories, in any category, not just fuel. So the goal isn't "the model is always right". It's **"the system knows when it's unsure, and doesn't hide it."**

1. **A real uncertainty signal.** Self-reported `confidence` is useless, as `txn_015` showed. Two signals that actually work:
   - **logprobs:** the model's actual probability for each category. You get them from the same single call, so it's cheap. A 55/45 split between two categories means "unsure", whatever the JSON says. Confirm how the AI SDK and the Responses API expose logprobs with structured output when building this.
   - **Self-consistency:** ask 3 times and see whether the answers agree. This needs no special API, but costs 3× as much.
2. **Ask the user when it's unsure.** Below a threshold, the app shows the top two as chips, for example *Fuel (transport) · Cooking gas (utilities)*. One tap confirms. Most banking apps already let you recategorise; this just asks up front, and only when it matters.
3. **Learn from the answer.** Remember the user's choice for that merchant (fix 2, adapted). TotalEnergies is a merchant that can mean two different things, so a plain merchant → category table isn't enough. The memory may need to be "this user + this merchant + roughly this amount", or the app always asks for merchants on a short "can mean several things" list (fuel stations, supermarkets, big online stores).
4. **The prompt still helps, with a different job.** Instead of listing brands, a general rule: "if the narration fits more than one category, pick the most likely and give a low confidence". That way the model's own output points at the doubt, and logprobs confirm it. Naming brands (fix 1) is still fine for *clear* merchants (Bolt, IKEDC), just not as the answer to ambiguity.

The API response would gain something like a `needsReview` flag and the alternative categories (names to be decided). `POST /categorise` and the shared schema change; the client shows the chips.

### How the eval scores ambiguity

Accuracy alone rewards confident guessing. The M5 suite reports these instead:

| Metric | What it means | Target |
|---|---|---|
| **Accuracy on clear cases** | Chicken Republic, Bolt and so on: the correct category every run | As high as possible |
| **Flag rate on ambiguous cases** | `txn_015` and future ones: flagged for review, with the correct category among the alternatives offered | 100% |
| **Confidently wrong rate** | Wrong *and* not flagged. The worst error: the user never sees it, and it quietly distorts their spending totals | As close to 0 as possible. This is the metric that matters most. |
| **Review rate** | How often the app asks the user, across all cases | Low enough not to be annoying. A trade-off you tune with the threshold. |

For `txn_015` specifically:

| Model output | Result |
|---|---|
| Flagged, alternatives include `transport` | **Pass** |
| `transport`, not flagged | Correct, but a lucky guess: passes accuracy, fails flagging |
| `utilities`, not flagged | **Confidently wrong**: fail |

So `txn_015` stops being "a case that should score 5/5 as transport" and becomes the reference case for "the system must flag this". Fixtures will need a way to mark ambiguous cases, e.g. an `ambiguous: true` field next to the label, or a separate list in the eval config. Decide which in M5. `validate:fixtures` checks the fixture shape, so a new field means a shared schema change.

The promptfoo sketch above then asserts on the flag instead of the category (field names hypothetical):

```yaml
    assert:
      - type: javascript
        value: output.needsReview === true && [output.category, ...output.alternatives].includes('transport')
```

**Plan:**

- **M5:** add the uncertainty signal and the flag, mark ambiguous fixtures, and score with the metrics above.
- **M5b:** the server categorises on import and stores the result with the flag; the app shows the review chips and remembers the user's corrections (the adapted fix 2). See [Connecting categorisation to the app](../README.md#connecting-categorisation-to-the-app-m5b).

### M5 checklist for this case

- [ ] Measure the baseline first: run the full set with repeats *before* changing anything, and record the four metrics, so changes have numbers to beat.
- [x] Decide the label policy for fuel vs cooking gas. (Fuel → `transport`, cooking gas → `utilities`; `txn_015` stays `transport`.)
- [ ] Choose how fixtures mark ambiguous cases (`ambiguous: true` or a list in the eval config), and mark `txn_015`.
- [ ] Pick the uncertainty signal: check logprobs support first; self-consistency (3 calls) is the fallback.
- [ ] Add the flag and alternatives to the `/categorise` response and the shared schema, plus the general "low confidence when it fits more than one category" rule in `CATEGORISE_INSTRUCTIONS`.
- [ ] Re-run with repeats: `txn_015` flagged every run, confidently wrong rate at or near 0, and clear cases no worse.
- [ ] Look for other ambiguous fixtures (supermarkets, Jumia, transfers with memos) and mark them too.
- [ ] Note the before/after numbers here.

## Tools: why promptfoo, and where Langfuse fits

No single eval tool is the standard. Tools come in two kinds, and most teams use one of each, or start with their own scripts like `categorise:fixtures`.

- **Test runners (offline evals):** run a fixed set of cases before shipping and get a pass/fail score. This is what M5–M7 need.
- **Observability platforms:** record every model call as a *trace* (prompt, reply, tokens, cost, latency, each tool-call step). You score those traces and turn interesting ones into test cases.

The two kinds overlap (observability platforms have eval features too), but the main job of each is different. A test runner proves a prompt change didn't break anything. An observability platform shows what actually happened on a real call.

### Test runners

| Tool | Strengths | Weaknesses |
|---|---|---|
| **promptfoo** (chosen for M5) | Open-source CLI with YAML config. Tests any HTTP endpoint, so it tests the real `POST /categorise`, not a copy of it. Repeat runs give per-case pass rates (the `txn_015` idea). Built-in red-teaming for prompt injection (M6). Runs in CI (M7). Probably the most widely used open-source runner. | YAML gets awkward for complex checks; you fall back to JavaScript asserts. It's only a test runner: it sees nothing from real usage. |
| **Evalite** | TypeScript, built on Vitest: evals look like unit tests and live next to the server code. A good fit for an AI SDK project. | Newer, smaller ecosystem. No built-in red-teaming. TypeScript only. |
| **DeepEval** | Python, pytest-style, with many ready-made metrics. Would suit the Python re-run script in M6. | The server is TypeScript, so cases would run over HTTP or be duplicated. Many metrics are LLM-graded, which costs money and adds noise. |
| **RAGAS** | Metrics made for retrieval (RAG): did it fetch the right context, did the answer stick to it. | RAG-specific. Not useful until the app retrieves documents, which isn't planned. |

### Observability platforms

| Tool | Strengths | Weaknesses |
|---|---|---|
| **Langfuse** (optional, with M8; M6 at the earliest) | Open source and self-hostable. Works with all three ways this repo calls the model: the AI SDK (through its built-in OpenTelemetry telemetry, which is why the AI SDK docs recommend it), the raw `openai` package and LangChain. It's not LangChain-only. Also does prompt management, datasets and scores. | One more service to run: a cloud account, or self-hosting several components (check the current self-host requirements). Its evals are less suited to a CI pass/fail gate than promptfoo's. Traces contain the prompt data, so it needs self-hosting or redaction once real transactions are involved. |
| **LangSmith** | Made by LangChain, so the smoothest experience with LangChain. Polished tracing and eval UI. Also works without LangChain. | Hosted and closed-source. The best integration is reserved for LangChain, which the app doesn't use. Data leaves your infrastructure. |
| **Braintrust** | Strong eval workflow: experiments compared side by side, scoring library (`autoevals`), good UI. Popular with startups. | Hosted and commercial. More platform than this project needs right now. |
| **Arize Phoenix** | Open source, built on OpenTelemetry, runs locally. Tracing plus evals. | Leans towards Python. Less widespread in TypeScript projects than Langfuse. |

### Why Langfuse is the optional add-on

- **M3 makes calls multi-step.** A question becomes model → `get_spending` tool → model. When the answer is wrong, a trace shows which step went wrong: the tool arguments, the tool result or the final wording. Without traces you're reading `console.log`s.
- **It's mostly a config change.** The AI SDK already emits telemetry through OpenTelemetry. Turning it on and pointing it at Langfuse doesn't change `categoriseTransaction()` or the routes. (Check the current AI SDK + Langfuse setup docs when adding it.)
- **It feeds the evals instead of replacing them.** Real calls that look wrong or uncertain (the `txn_015` kind) can be saved as datasets and become new promptfoo cases. promptfoo stays the CI gate; Langfuse is where new cases come from.
- **It's open source and self-hostable.** That matters for a finance app once the data stops being fake.

Not before M3: with one single-step call (`/categorise`), the scripts in `server/scripts/` already show everything a trace would.

**Timing (decided November 2026): with M8, not straight after M3.** M3 shipped a step log (tool name, arguments, result and tokens per step, in the server log and in the `POST /chat` response), which is enough for one tool. Traces earn their setup cost later.

**Reviewed 2 December 2026: still with M8, and M6 is the earlier option.**

- **The log has been enough so far.** With four tools and a five-step limit, the multi-tool problems found in P1 were all found from the step log.
- **The cost log now covers cost per request.** Every chat request logs tokens, cached tokens and dollars per model call, with one total ([`server/src/ai/cost.ts`](../server/src/ai/cost.ts); "What a request costs" in the main README). The M8 cost write-up can be written from that, so it no longer needs traces.
- **What is left for Langfuse:** seeing a whole request in one place instead of reading log lines, and saving real requests that look wrong as new eval cases.
- **Pull it into M6 if finding new cases from the log gets slow.** M6 grows the suite to 20 cases, which is when a source of new cases is worth most.
- **Not M5.** M5 introduces promptfoo, a pinned clock and repeat runs. A second new tool in the same milestone makes it harder to tell which one caused a problem.
