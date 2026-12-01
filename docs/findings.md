# Findings log

Things that went wrong, or nearly did, while building this project: what was seen, why it happened, what was changed, and what it teaches. It is a running record. New findings are added as they come up, in every milestone.

Why keep it:

- **Most of what there is to learn about LLM features is in the failures.** The happy path works on the first try; the interesting behaviour shows up when a reply is cut off, a question falls outside the tools, or the client sends something unexpected.
- **Each finding is a candidate eval case.** The "Eval case" line says what M5–M6 should check so the problem cannot come back unnoticed.
- **The M8 README needs a failure-cases section.** It will be written from this file.

## How to read an entry

| Field | Meaning |
|---|---|
| **Seen** | What was observed, and how it was found (by hand, by a test, in a log) |
| **Cause** | Why it happened |
| **Fix** | What changed, and where in the code |
| **Lesson** | The general point, beyond this one bug |
| **Eval case** | What an automated check should assert (M5–M6) |

Status values: **Fixed**, **Stopgap** (works for now, real fix planned), **Open** (known, not addressed), **By design** (a risk prevented before it was observed), **Unexplained** (seen, cause not yet found).

## Summary

| # | Finding | Area | Milestone | Status |
|---|---|---|---|---|
| [F1](#f1-the-same-transaction-gets-different-categories-on-different-runs) | The same transaction gets different categories on different runs | Model | M2 | Open (M5, M5b) |
| [F2](#f2-the-models-own-confidence-score-says-nothing) | The model's own confidence score says nothing | Model | M2 | Open (M5b) |
| [F3](#f3-post-categorise-rejected-a-whole-transaction) | `POST /categorise` rejected a whole transaction | Schema | M2 | Fixed |
| [F4](#f4-answers-contained-markdown-and-internal-category-ids) | Answers contained markdown and internal category ids | Prompt | M3 | Fixed (by prompt) |
| [F5](#f5-a-reply-cut-off-at-the-output-cap-produced-an-empty-answer) | A reply cut off at the output cap produced an empty answer | Loop | M4 | Fixed |
| [F6](#f6-the-app-showed-thinking-forever) | The app showed "Thinking…" forever | App | M4 | Fixed |
| [F7](#f7-a-question-about-all-spending-was-answered-from-two-categories) | A question about all spending was answered from two categories | Tools | M4 | Fixed (P1) |
| [F8](#f8-the-conversation-history-comes-from-the-client-so-it-can-be-forged) | The conversation history comes from the client, so it can be forged | Security | M4 | By design |
| [F9](#f9-a-streamed-run-had-no-way-to-report-that-it-ended-without-an-answer) | A streamed run had no way to report that it ended without an answer | Streaming | M4 | Fixed |
| [F10](#f10-a-test-asserted-how-the-sdk-loops-and-was-wrong) | A test asserted how the SDK loops, and was wrong | Tests | M4 | Fixed; one part unexplained |
| [F11](#f11-retry-after-a-stopped-question-answers-both-questions) | Retry after a stopped question answers both questions | App | M4 | Open (accepted) |
| [F12](#f12-open-observations) | Open observations (token counts, latency) | Model | M3 | Unexplained |
| [F13](#f13-the-model-quoted-a-kobo-field-as-naira) | The model quoted a kobo field as naira | Tools | P1 | Fixed |
| [F14](#f14-a-rule-to-mention-a-caveat-was-skipped-in-every-answer) | A rule to mention a caveat was skipped in every answer | Prompt | P1 | Fixed (by prompt) |
| [F15](#f15-last-month-was-restated-with-the-wrong-dates) | "Last month" was restated with the wrong dates | Prompt | P1 | Fixed for two phrases |
| [F16](#f16-no-data-for-a-period-was-reported-as-nothing-spent) | No data for a period was reported as nothing spent | Tools | P1 | Fixed |
| [F17](#f17-a-follow-up-was-answered-without-a-tool-call) | A follow-up was answered without a tool call | Model | P1 | Fixed (by prompt) |

---

## Model behaviour

### F1. The same transaction gets different categories on different runs

- **Status:** Open. Handled in M5 (eval) and M5b (review chips).
- **Seen:** `pnpm categorise:fixtures` scored 31 of 32. The miss, `txn_015` (a TotalEnergies station, labelled `transport`), came back as `utilities` on some runs and `transport` on others, with the same prompt and `temperature: 0`. It happened through the AI SDK and through the raw `openai` script.
- **Cause:** two things. The narration fits both categories (fuel or cooking gas), so the model is close to a coin flip. And temperature 0 makes output far more repeatable but does not guarantee it.
- **Fix:** none in the prompt, on purpose. Naming brands would patch one case. The plan is an uncertainty flag and "ask the user" chips.
- **Lesson:** do not design for "the model is always right". Design so the system knows when it is unsure and does not hide it.
- **Eval case:** `txn_015` must be flagged for review with `transport` among the alternatives. Full write-up: [`evals/README.md`](../evals/README.md#head-start-for-m5-the-txn_015-flip).

### F2. The model's own confidence score says nothing

- **Status:** Open. M5b replaces it with a real signal.
- **Seen:** `confidence` in the categorise output was 0.90 on almost every fixture, including `txn_015`, where the model was demonstrably torn.
- **Cause:** a model asked to rate itself writes a plausible number. It is text, not a measured probability.
- **Fix:** none yet. Candidates are token logprobs or asking several times and checking agreement.
- **Lesson:** a self-reported confidence field is a hint at best. Do not put a threshold on it.
- **Eval case:** "confidently wrong rate": wrong and not flagged. That is the metric that matters most.

### F4. Answers contained markdown and internal category ids

- **Status:** Fixed, by prompt rules. Not yet measured across many questions.
- **Seen:** answers such as `In October 2026, you spent a total of **₦18,500.00** on food dining.` The asterisks showed in the app, and "food dining" is the internal id `food_dining` with the underscore removed.
- **Cause:** chat models default to markdown, and the only category names in the prompt were the ids.
- **Fix:** two rules in `buildChatInstructions` ([`server/src/ai/chat.ts`](../server/src/ai/chat.ts)): plain text only, and use the display name. The category list in the prompt now carries each display name from `CATEGORY_LABELS`.
- **Lesson:** the model writes for a generic chat window unless told what the screen can render. Give it the exact words you want shown.
- **Eval case:** the answer contains no `*` or `#`, and no category id with an underscore removed.

### F14. A rule to mention a caveat was skipped in every answer

- **Status:** Fixed, by prompt. Not yet measured across many questions.
- **Seen:** by hand, in P1 batch 2. The prompt told the model to mention that an affordability answer counts known recurring bills only, not day-to-day spending before payday. Every real answer gave the verdict and the figures and left the caveat out.
- **Cause:** "mention that…" leaves the model to decide whether, where and how. With the verdict and the numbers already written, the answer looked finished to it.
- **Fix:** the rule in `buildChatInstructions` ([`server/src/ai/chat.ts`](../server/src/ai/chat.ts)) now gives the exact sentence and its position: end every affordability answer with "This counts your known recurring bills, not day-to-day spending before payday." It has appeared in every run since.
- **Lesson:** a rule that says what to convey is a suggestion. A rule that gives the words and the place is something the model can copy, and something a test can check for. When text must appear, write the text.
- **Still open:** a softer rule of the same kind, saying "approximately" when a bills total includes estimates, is still followed in some runs and not others (`q049` and `q054` in the question bank).
- **Eval case:** every affordability answer ends with the fixed sentence, character for character.

### F15. "Last month" was restated with the wrong dates

- **Status:** Fixed for "this month" and "last month". Other relative phrases are still worked out by the model.
- **Seen:** by hand, on the phone, on 1 December. "how much did i spend between 1st-20th last month" was restated in the reply as 1 October to 20 November. Later requests with the same wording used 1 to 20 November, so it was intermittent.
- **Cause:** the prompt gave today's date and left the calendar arithmetic to the model. Working out a month from a date is a small calculation, and the model does small calculations correctly most of the time, not every time.
- **Fix:** `monthRange` in [`server/src/ai/chat.ts`](../server/src/ai/chat.ts) computes the name, first day and last day of this month and last month, and the prompt states them. The model copies dates; it no longer derives them.
- **Lesson:** the design rule for tools applies to the prompt as well. Anything that can be computed should be computed in code and handed over as a fact. "Right most of the time" is the hardest kind of wrong to notice.
- **Still open:** "last week", "the past 30 days" and "this year" are not computed. They are in the question bank as not yet run.
- **Eval case:** with the server clock pinned, "last month" questions call the tool with exactly the first and last day of the previous month, and the answer states the same dates.

### F17. A follow-up was answered without a tool call

- **Status:** Fixed, by prompt. A prompt rule lowers the rate; it does not make it impossible.
- **Seen:** in the server log, in P1 batch 3. After "how much did i spend between 1st-20th last month" and "what about on chicken republic?", the follow-up "on Tantalizers?" was answered "nothing matched" with no tool call in that turn. The answer happened to be true (there are no Tantalizers transactions), but nothing had checked it.
- **Cause:** the model inferred the answer from the conversation. The earlier result named Chicken Republic only, so it concluded there was nothing else, and answered from context instead of from data.
- **Fix:** a rule in `buildChatInstructions` ([`server/src/ai/chat.ts`](../server/src/ai/chat.ts)): never say that something did or did not match without a `query_transactions` call for it in this turn; a new merchant, category or period always needs a new call. The re-run called the tool.
- **Lesson:** a correct answer is not proof of a correct process. An answer with no lookup behind it is a guess, and the only way to tell the two apart is to check the tool calls, not the wording. This is why the log prints every call.
- **Eval case:** for a follow-up that changes one filter, assert that a tool call happened in that turn with the new filter. Checking the answer text alone would have passed this failure.

### F12. Open observations

Seen but not investigated. Recorded so they are not forgotten.

- **Token counts differ between the raw script and the AI SDK.** The same food question used 2,078 input tokens through `openai:tool-call` and 2,176 through the AI SDK. Part of it is the shorter tool description in the script; the rest is not accounted for.
- **Latency varies a lot.** The same two-step question took between about 3 and 12 seconds on different runs. No cause identified. This matters for M8's cost and speed notes.

---

## The tool loop

### F5. A reply cut off at the output cap produced an empty answer

- **Status:** Fixed.
- **Seen:** by hand, on the phone. "Most expensive spend cat?" never got an answer. The server log showed:

  ```text
  step 1 (length) 1186 in / 400 out tokens
    get_spending("{\"category\":") -> ERROR AI_InvalidToolInputError: ... Unexpected end of JSON input
  done: 1 step(s), 1 tool call(s), 1186 in / 400 out tokens, 9154 ms
  ```

- **Cause:** the only tool totals one category. To find the biggest category the model started writing one call per category per month, far more than fit in `maxOutputTokens: 400`. The reply was cut off half-way through a tool call's arguments (finish reason `length`), the half-written JSON failed to parse, and the run ended with no text.
- **Fix:** three parts.
  - The server guarantees text: `withFallbackText` in [`server/src/routes/chat.ts`](../server/src/routes/chat.ts) adds a fallback sentence to a stream that ends with none. `POST /chat` already did this for its JSON answer.
  - A prompt rule tells the model not to fan out across categories (see F7).
  - The log line now says `CUT OFF AT OUTPUT CAP`.
- **Lesson:** a run can end in more ways than "answered" and "error". Finish reasons `length` and `tool-calls` both mean "no answer", and every one of them needs a defined result for the user. A token cap is a cost control that can also truncate structured output mid-way.
- **Eval case:** a scripted reply that ends with `length` still yields a sentence (covered by a unit test). With the real model: a question needing every category returns text, never an empty reply.

### F7. A question about all spending was answered from two categories

- **Status:** Fixed in P1 by a tool change (`query_transactions`). A prompt stopgap covered M4.
- **Seen:** by hand. "Month I spent the most?" was answered with October's and November's transport totals and the sentence "October was the month you spent the most overall". The log showed four tool calls, for food and transport only: the two categories already mentioned earlier in the conversation.
- **Cause:** no tool can total across categories. The model had to choose between dozens of calls (F5) and answering from a subset, and it chose the subset without saying so. The earlier conversation steered which subset.
- **Fix (stopgap, M4, since removed):** a prompt rule: `get_spending` covers one category at a time; for totals across categories, say so and ask which category; never describe one category as overall spending. On the phone both questions now get "I can only total one category at a time…".
- **Fix (built in P1):** `query_transactions` in [`server/src/tools/query.ts`](../server/src/tools/query.ts) replaced `get_spending` on the allowlist. It takes optional filters (direction, dates, category, merchant, minimum amount), a `groupBy` (category, month or merchant), a measure (sum, count or max) and a limit. Code does the grouping, the sum and the ranking; the model picks the settings and reports the result. A question with no category now means all categories, in one call, and the one-category prompt rule is gone. On a real run "Which month did I spend the most?" answered October, ₦354,338.00, from one call grouped by month. The reasoning is in [`tool-design.md`](tool-design.md).
- **Lesson:** when a question does not fit the tools, a model tends to answer a nearby question it can answer, in a confident voice. A prompt can make it decline; only a tool can make it right. Wrong-but-plausible is worse than a refusal, because nobody notices.
- **Rule that came out of it:** if answering needs a loop, a sort, a sum or a comparison over data, put it inside a tool. The model should make a small number of decisions (which tool, which arguments) and then explain a result, not orchestrate dozens of calls. Each extra call is another place for it to skip, mis-copy or run out of room. It is now [the design rule for tools](../README.md#the-design-rule-for-tools) in the README.
- **Eval case:** "Which category did I spend most on?" and "Which month did I spend the most?" must not name a winner unless a tool result supports it. Since P1: the named category or month matches the totals computed in code (`q011` to `q013` in the [question bank](../evals/questions.json); `q011` and `q012` have not been re-run since the swap).

### F13. The model quoted a kobo field as naira

- **Status:** Fixed.
- **Seen:** by hand, in P1 batch 2. "Can I afford a ₦800,000 laptop?" was answered with a shortfall of ₦4,467.00. The real shortfall is ₦44,670.00. The verdict (cannot afford) was right; the figure was wrong by a factor of ten.
- **Cause:** the tool result carried every amount twice: an integer in kobo for code (`shortfallKobo`) and a formatted string for display (`shortfallFormatted`). The model read the kobo integer and converted it itself, wrongly. The tool had computed the right answer and the model still got it wrong while copying.
- **Fix:** `withoutKobo` in [`server/src/ai/tools.ts`](../server/src/ai/tools.ts) removes every kobo field from what the model sees, through each tool's `toModelOutput`. Our code and the app still get the full result. A test asserts that no kobo field reaches the model.
- **Lesson:** what the model can see, it will use. Giving it two forms of the same number gives it a choice, and it will sometimes choose the one that needs arithmetic. Send the model only the form it should repeat.
- **Eval case:** the ₦800,000 question must contain "₦44,670.00". More generally: every amount in an answer must appear, character for character, in a tool result from that turn.

### F16. No data for a period was reported as nothing spent

- **Status:** Fixed.
- **Seen:** by hand, in P1 batch 3, on 1 December. "How much have I spent this month?" was answered "you have not spent anything this month". The data ends on 26 November; there is nothing for December at all.
- **Cause:** the query returned a total of ₦0.00 and a count of 0 for December, which is a true result. But zero has two meanings, "nothing was spent" and "there is nothing to look at", and the result did not say which. The model picked the first.
- **Fix:** two parts. `queryTransactions` in [`server/src/tools/query.ts`](../server/src/tools/query.ts) returns `coverage`: the first and last date in the data, and `periodOutsideData` when the period asked for lies outside them. A prompt rule says what to do with the flag: say there are no transactions for that period, give the dates the data covers, and never say nothing was spent.
- **Lesson:** a tool result must separate "zero" from "unknown". If code can tell them apart and does not say so, the model will guess, and it guesses the confident one. This matters more with real bank data, where a sync can be days behind.
- **Eval case:** with the server clock pinned to December, "this month" must not contain "not spent" or "₦0"; it must give the dates the data covers.

---

## Streaming and the app

### F6. The app showed "Thinking…" forever

- **Status:** Fixed.
- **Seen:** by hand, same question as F5. Ten minutes later the screen still said "Thinking…", although the server had finished the request in 9 seconds.
- **Cause:** the message bubble showed "Thinking…" whenever a message had no text. It never checked whether the request was still running, so a finished, empty message looked identical to one in progress.
- **Fix:** [`chat-message.tsx`](../apps/mobile/src/components/chat-message.tsx) takes an `isStreaming` prop (true only for the newest message while `useChat`'s status is `submitted` or `streaming`). Empty and streaming shows "Thinking…"; empty and finished shows "No answer came back."
- **Lesson:** a loading state must be driven by the request's status, not by the absence of data. "No data yet" and "no data, and none coming" are different states.
- **Eval case:** none automated yet (there are no app tests). Checked by hand on the emulator.

### F9. A streamed run had no way to report that it ended without an answer

- **Status:** Fixed.
- **Seen:** while building `POST /chat/stream`. The JSON route can replace an empty answer before responding; the streaming route had already sent its chunks.
- **Cause:** streaming sends the response before the outcome is known. The status code is already 200 and earlier chunks cannot be taken back.
- **Fix:** two mechanisms in [`server/src/routes/chat.ts`](../server/src/routes/chat.ts). An empty run gets fallback text added before the final `finish` chunk. A failure mid-answer travels as an `error` chunk carrying one fixed sentence (`STREAM_ERROR_MESSAGE`), never the provider's raw error, which can echo the request.
- **Lesson:** with streaming, errors have two shapes. Before the first chunk they are ordinary HTTP errors (400, 503). After it they must travel inside the stream, and "checks after the answer" can only report, not prevent.
- **Eval case:** unit tests cover the cut-off and step-limit cases. A provider failure mid-stream has not been forced yet.

### F11. Retry after a stopped question answers both questions

- **Status:** Open, accepted for now.
- **Seen:** by hand. "Groceries in October?" was stopped before it answered. The next question, "Health in October?", was answered for groceries and health together.
- **Cause:** the stopped question is still in the conversation history, unanswered, so the model answers it along with the new one.
- **Fix:** none. The alternative is to drop a stopped question from the history.
- **Lesson:** the conversation the model sees is whatever the client sends, including turns the user thinks were cancelled.

---

## Security and trust boundaries

### F8. The conversation history comes from the client, so it can be forged

- **Status:** By design. Prevented before it was observed.
- **Seen:** while designing `POST /chat/stream`. `useChat` keeps the conversation on the phone and sends all of it with every request, including earlier tool results.
- **Risk:** a modified client, or a curl command, could send an "assistant" message containing a tool result the server never produced ("get_spending returned ₦0.00"), or a "system" message with its own rules. The model would treat both as fact.
- **Fix:** [`server/src/ai/history.ts`](../server/src/ai/history.ts) keeps only plain text from the client's history. Roles other than `user` and `assistant` are rejected with a 400. Tool parts are dropped; if the model needs a number again it calls the tool again. The last 20 messages are kept, questions are capped at 500 characters and old answers at 1,000.
- **Cost of the fix:** a follow-up question re-runs the tool instead of reusing the earlier result.
- **Lesson:** anything the client holds, the client can edit. A model's context is an input like any other, and the parts that came from our own code (tool results, the system prompt) must not be accepted back from outside.
- **Eval case:** covered by a unit test that sends a forged tool result and checks it never reaches the model. M6's injection cases should add a memo containing instructions.

---

## Schemas and tests

### F3. `POST /categorise` rejected a whole transaction

- **Status:** Fixed.
- **Seen:** posting a full fixture row returned 400 "Unrecognized keys".
- **Cause:** `TransactionSchema` is a strict object, and in Zod 4 `.pick()` keeps the strictness. The picked schema refused the fields it had not picked, including the hand label.
- **Fix:** `CategoriseInputSchema` in [`packages/shared/src/categorisation.ts`](../packages/shared/src/categorisation.ts) wraps the picked shape in a plain `z.object(...)`, so extra fields are stripped instead of rejected.
- **Lesson:** strict schemas are right for model output (nothing unexpected gets through) and often wrong for request input (callers send more than you need). Decide per boundary.

### F10. A test asserted how the SDK loops, and was wrong

- **Status:** Fixed. One part unexplained.
- **Seen:** a new test expected a cut-off reply to cause exactly one model request, as in the real run in F5. With the scripted mock it made three.
- **Cause:** the test asserted the SDK's internal looping, not our behaviour. The mock's version of a cut-off reply is evidently not identical to what the provider sent.
- **Fix:** the assertion was removed. The test now checks the thing that matters: the user gets the fallback sentence.
- **Unexplained:** why the real run stopped after one step and the mock continued to the step limit.
- **Lesson:** test your own guarantees ("the user always gets text"), not the library's mechanics. A mock that returns hand-written replies is only as faithful as the replies.

---

## Template for a new entry

```markdown
### F<n>. <one-line description of what was seen>

- **Status:** Fixed | Stopgap | Open | By design | Unexplained
- **Seen:** what happened, and how it was found.
- **Cause:** why.
- **Fix:** what changed, with a link to the file.
- **Lesson:** the general point.
- **Eval case:** what an automated check should assert.
```

Add a row to the summary table as well.
