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
| [F15](#f15-last-month-was-restated-with-the-wrong-dates) | "Last month" was restated with the wrong dates | Prompt | P1 | Fixed for ten phrases; one part open |
| [F16](#f16-no-data-for-a-period-was-reported-as-nothing-spent) | No data for a period was reported as nothing spent | Tools | P1 | Fixed |
| [F17](#f17-a-follow-up-was-answered-without-a-tool-call) | A follow-up was answered without a tool call | Model | P1 | Fixed (by prompt) |
| [F18](#f18-the-biggest-category-was-reported-as-the-smallest) | The biggest category was reported as the smallest | Tools | P1 | Fixed |
| [F19](#f19-how-much-did-i-save-was-answered-with-income-alone) | "How much did I save?" was answered with income alone | Tools | P1 | Fixed |
| [F20](#f20-a-date-claimed-by-the-user-leaked-into-the-wording) | A date claimed by the user leaked into the wording | Security | P1 | Fixed |
| [F21](#f21-rules-were-followed-in-some-answers-the-same-thing-inside-a-tool-result-was-followed-in-all) | Rules were followed in some answers; the same thing inside a tool result was followed in all | Prompt | P1 | Fixed; the open part moved to the app |
| [F22](#f22-on-its-last-step-the-model-answered-from-part-of-the-data-and-did-not-say-so) | On its last step the model answered from part of the data and did not say so (extended: a promise in place of an answer) | Loop | P1 | Fixed |
| [F23](#f23-a-sentence-written-before-a-tool-call-ran-into-the-answer) | A sentence written before a tool call ran into the answer | Streaming | P1 | Fixed (two costs) |
| [F24](#f24-a-second-model-call-kept-send-blocked-for-two-seconds-after-every-answer) | A second model call kept Send blocked for two seconds after every answer | Streaming | P1 | Fixed (one cost) |
| [F25](#f25-the-same-question-passed-on-some-runs-and-failed-on-others-with-nothing-changed) | The same question passed on some runs and failed on others, with nothing changed | Model | P1 | Open (M5) |
| [F26](#f26-a-price-in-dollars-was-converted-with-an-invented-exchange-rate) | A price in dollars was converted with an invented exchange rate | Tools | P1 | Fixed for listed currencies |
| [F27](#f27-the-prompt-cache-did-nothing-until-a-cache-key-was-sent) | The prompt cache did nothing until a cache key was sent | Cost | P1 | Fixed (three misses remain) |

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

- **Status:** Fixed for "this month", "last month" and eight more phrases (see the extension below). The answer still does not always state the dates; since P1 batch 5 the app shows them under the answer (see the extension of F21).
- **Seen:** by hand, on the phone, on 1 December. "how much did i spend between 1st-20th last month" was restated in the reply as 1 October to 20 November. Later requests with the same wording used 1 to 20 November, so it was intermittent.
- **Cause:** the prompt gave today's date and left the calendar arithmetic to the model. Working out a month from a date is a small calculation, and the model does small calculations correctly most of the time, not every time.
- **Fix:** `monthRange` in [`server/src/ai/chat.ts`](../server/src/ai/chat.ts) computes the name, first day and last day of this month and last month, and the prompt states them. The model copies dates; it no longer derives them.
- **Lesson:** the design rule for tools applies to the prompt as well. Anything that can be computed should be computed in code and handed over as a fact. "Right most of the time" is the hardest kind of wrong to notice.
- **Eval case:** with the server clock pinned, "last month" questions call the tool with exactly the first and last day of the previous month, and the answer states the same dates.
- **Extension (the question bank run of 1 December 2026):** "How much did I spend in the last two weeks?" was answered ₦64,886.00, for 13 to 26 November. That is two weeks back from the last date in the data, not from today. Counted from today (18 November to 1 December) it is ₦26,400.00. The answer did not say which dates it had used, so nothing on screen showed the mistake.
  - **Cause:** the same as the original, one step further. The model was given today's date and the data range, and no dates for this phrase, so it had to pick an anchor. It picked the end of the data.
  - **Fix:** `relativeRanges` in [`server/src/ai/chat.ts`](../server/src/ai/chat.ts) computes eight more periods from today (yesterday, the last 7, 14, 30 and 90 days, this week, last week, this year) and the prompt states them, with the instruction to count from today and never from the last date in the data. Two conventions were chosen: "the last N days" includes today, and weeks start on Monday.
  - **Still open:** the tool is now called with the right dates and the amount is right, but across six runs the answer stated the dates once. It keeps "in the last two weeks". A ready-made phrase in the tool result (`applied.period`) and a rule to copy it did not change that (see F21). The app's status line under the answer does show the dates. `q041` in the question bank stays flagged.
  - **Lesson:** every relative phrase the prompt does not define is one the model will define for itself. And a wrong period is invisible unless the answer says which period it used.
  - **Eval case:** "the last two weeks" calls the tool with 18 November to 1 December (clock pinned to 1 December 2026), and the answer contains both dates.

### F17. A follow-up was answered without a tool call

- **Status:** Fixed, by prompt. A prompt rule lowers the rate; it does not make it impossible.
- **Seen:** in the server log, in P1 batch 3. After "how much did i spend between 1st-20th last month" and "what about on chicken republic?", the follow-up "on Tantalizers?" was answered "nothing matched" with no tool call in that turn. The answer happened to be true (there are no Tantalizers transactions), but nothing had checked it.
- **Cause:** the model inferred the answer from the conversation. The earlier result named Chicken Republic only, so it concluded there was nothing else, and answered from context instead of from data.
- **Fix:** a rule in `buildChatInstructions` ([`server/src/ai/chat.ts`](../server/src/ai/chat.ts)): never say that something did or did not match without a `query_transactions` call for it in this turn; a new merchant, category or period always needs a new call. The re-run called the tool.
- **Lesson:** a correct answer is not proof of a correct process. An answer with no lookup behind it is a guess, and the only way to tell the two apart is to check the tool calls, not the wording. This is why the log prints every call.
- **Eval case:** for a follow-up that changes one filter, assert that a tool call happened in that turn with the new filter. Checking the answer text alone would have passed this failure.

### F21. Rules were followed in some answers; the same thing inside a tool result was followed in all

- **Status:** Fixed for three cases. One case open.
- **Seen:** across the question bank runs of 1 December 2026, four prompt rules were each followed in some answers and skipped in others, for the same question:
  - "If includesEstimates is true, say the bills total is approximate." The word appeared in some runs only (`q049`, `q054`).
  - Bill due dates. Given "2026-12-15" and a user who had written "Today is 15 December", the model wrote "due today" (F20).
  - Affordability figures. The result held three "what is left" amounts. In 2 of 3 runs of one question the model called ₦755,330.00 what was left after the purchase; that is the amount before it (`q060`).
  - "Say which period you used." Skipped whenever the user had used a relative phrase (F15).
- **Cause:** each rule asked the model to do a small piece of work at answer time: add a word, turn a date into a distance, choose among similar fields, remember to include something. Each piece of work is a chance to skip it. This is F14 again, seen four more times.
- **Fix:** the work was moved into what the model is sent, in [`server/src/ai/tools.ts`](../server/src/ai/tools.ts) (`billsForModel`) and [`server/src/tools/account.ts`](../server/src/tools/account.ts). The tools' real output is unchanged, so code and the app still get clean values.
  - The total reaches the model as "approximately ₦56,186.00", and each estimated bill as "approximately ₦16,683.00". The word is inside the text the model is told to quote exactly. It has been present in every run since.
  - Each bill carries `dueInWords`, measured from the server's date: "in 14 days, on 15 December 2026".
  - An affordability result reaches the model with one "what is left" figure: the amount left when it fits, the shortfall when it does not. The amount before the purchase is not sent.
- **Not fixed:** the period. `applied.period` gives the dates as a finished phrase and a rule says to copy it, yet "the last two weeks" answers still omit it. The difference from the three that worked: those changed a value the model was already going to quote. This one adds a separate field the model must choose to mention. A finished phrase only helps if it sits inside something the answer cannot do without.
- **Cost of the fixes:** the prompt and the tool descriptions grew, and that changed other answers. After the changes "How much is my DSTV?" was declined with no tool call in 4 of 4 runs, until a routing rule for one named bill was added. A fix for one question had broken another, and only re-running the neighbouring questions showed it.
- **Lesson:** order the options by how much they leave to the model. Compute it in the tool. Failing that, put the finished text inside a value the model already quotes. Failing that, write a rule with the exact words (F14). A rule that only describes the wanted behaviour comes last. And after any prompt change, re-run the whole question bank, not only the question being fixed.
- **Eval case:** every answer that quotes a bills total containing estimates includes "approximately" directly before the amount. No affordability answer contains the before-purchase amount. And as a process check: the full bank is run after each prompt change.

- **Extension (P1 batch 5, 1 December 2026): the part that was not fixed was moved to the app.**
  - **Seen:** "How much did I spend in the last two weeks?" was run seven more times. The amount was right every time and the sentence gave the dates in none (`q041`). A second case appeared: told "Today is 15 December", the model used the server's date for the bills, as F20 requires, and in the 4 runs checked for it, did not say which date it was working from (`q070`).
  - **Fix:** the app shows the server's words under the answer, taken from the tool result that is already streamed to it: "All spending · 18 November 2026 to 1 December 2026 · 5 transactions", and for bills "Bills · 1 December 2026 to payday on 1 January 2027 · 4 bills" ([`answer-evidence.tsx`](../apps/mobile/src/components/answer-evidence.tsx)). The line also names what was looked up, so a Transport total that the sentence calls "fuel" has "Transport" under it. The question bank checks that line (`expect.periodShown`), not the sentence.
  - **Lesson:** this adds a step to the top of the ordering above. If a fact must reach the user and the server already holds it, the app can show it. Then it does not depend on the model at all. The sentence is for reading; the line under it is for checking.
  - **Limit:** the sentence itself is unchanged. Someone who reads only the bubble still sees "in the last two weeks".

### F25. The same question passed on some runs and failed on others, with nothing changed

- **Status:** Open. M5 has to measure rates, not single results.
- **Seen:** the question bank was run seven times against the real model on 1 December 2026, with `temperature: 0` and no change to the prompt or to what the model is sent for these questions. Any single run showed between 76 and 78 of 78 passing. Four questions failed in some runs only:
  - `q077`, the answer-only last step: "Now I will check your groceries spending in October." in place of an answer, 3 of 7. Fixed in code on 2 December 2026: see the extension of [F22](#f22-on-its-last-step-the-model-answered-from-part-of-the-data-and-did-not-say-so).
  - `q023`: a Transport total called "fuel", 2 of 7.
  - `q051`: the bills total left out of a bills-and-balance answer, 1 of 7.
  - `q062`: a dollar price converted to naira, 1 of 4 (F26; since fixed in code).
- **Cause:** F1 again, in the chat loop. Temperature 0 makes a reply far more repeatable; it does not make it identical. Where two continuations are close, the model takes one on some runs and the other on others. Each of these four sits on a rule the model follows most of the time (F21).
- **Fix:** none for the variation itself. One of the four was removed by moving the decision into code (F26). The other three stay flagged in the bank with their rates.
- **Lesson:** one run of a question is one sample. The bank stood at "77 of 78 pass" from single runs, and three of these four questions were marked as passing. A pass means "passed when it was run", and for a rule the model follows most of the time, that is the likely result of any one run. Run each question several times and record a rate; a result of 6 in 7 and a result of 7 in 7 are different facts.
- **Eval case:** M5 runs each case several times and reports the pass rate per case. A case that passes fewer than all of its runs is reported as intermittent, not as passing.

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

### F18. The biggest category was reported as the smallest

- **Status:** Fixed.
- **Seen:** in the question bank run of 1 December 2026. "What's my smallest spending category?" was answered "Your smallest spending category is Transfers out, with a total of ₦180,000.00". That is the largest. The smallest is Fees & charges, ₦150.00.
- **Cause:** the ranking in `query_transactions` went biggest first only. The model called it with `groupBy: category` and `limit: 1`, received the top group, and put the word "smallest" on it. There were ten groups; with `limit: 1` it never saw the other nine. The gap was known and written in the bank before the run; what was not expected was a confident wrong answer instead of a refusal.
- **Fix:** an `order` setting on the tool, in [`server/src/tools/query.ts`](../server/src/tools/query.ts): `desc` (the default) or `asc`, smallest first. The tool description and a prompt rule say when to use it. The re-run made one call with `order: asc` and answered Fees & charges, ₦150.00.
- **Lesson:** F7 again, in a smaller form. When a question does not fit the tool, the model answers the nearest question the tool can answer and keeps the user's word for it. A tool with a ranking needs both directions, because users ask for both.
- **Eval case:** "smallest category" calls the tool with `order: asc`, and the answer names Fees & charges and ₦150.00.

### F19. "How much did I save?" was answered with income alone

- **Status:** Fixed.
- **Seen:** in the same run. "How much did I save in October?" was answered "In October 2026, you saved a total of ₦650,000.00". That is the salary. ₦354,338.00 went out that month, so ₦295,662.00 was left.
- **Cause:** saving is income minus spending: two lookups and a subtraction. No tool did the subtraction, and the prompt forbids the model to do one. Left with a rule against the arithmetic and no tool for it, the model made one call (credits) and presented that as the answer.
- **Fix:** a `net` measure on `query_transactions`. It counts both directions and returns money in, money out, the difference, and `netIs`, a word for which side is bigger, so the model neither subtracts nor compares. The model is not sent the plain total for a net query: that would be income plus spending, a real number that means nothing. "Did I spend more than I earned?" now takes one call instead of two and a comparison by the model.
- **Lesson:** a rule that forbids the model to calculate has to come with a tool that does the calculation. Otherwise the rule does not stop the question being asked; it only removes the honest way to answer it.
- **Eval case:** "how much did I save in October?" calls the tool with `measure: net`, and the answer contains ₦650,000.00, ₦354,338.00 and ₦295,662.00.

### F22. On its last step the model answered from part of the data and did not say so

- **Status:** Fixed.
- **Seen:** in P1 batch 4, on the real model, with two questions written to need more than the limit of 5 steps (`q077`, `q078`). Four lookups ran, then the last step had tool calling switched off and a note in the instructions: answer from what you have, and say which part you could not check. The model answered, and left the second half of the note out. Asked for six figures, it gave four and stopped. Asked which of five weeks was highest, it named one after checking four. It was the right week, but nothing had checked the fifth.
- **Cause:** F14 and F21 again. "Say which part you could not check" asks the model to work out what is missing and then to choose to admit it. With four results in front of it, the answer looked finished.
- **Fix:** the server writes the sentence, because the server is the one that knows the limit was reached. `LAST_STEP_NOTICE` in [`server/src/ai/chat.ts`](../server/src/ai/chat.ts) is added to any answer written on the last step: by `answerQuestion` for the JSON route, and by `withLastStepNotice` in [`server/src/routes/chat.ts`](../server/src/routes/chat.ts) for the stream. A model that calls a tool on that step anyway makes the SDK throw `ToolChoiceViolationError`; both routes turn that into the ordinary "could not work that out" text, not an error.
- **Lesson:** a partial answer that reads like a full one is worse than no answer. Whether a run was cut short is a fact about the loop, so the code that runs the loop should report it. Do not ask the model to describe a limit it cannot see.
- **Limit of the fix:** the notice is general. It says the answer may be incomplete, not which part is missing. Saying which part would need the model.
- **Eval case:** a question that needs more than 5 steps ends in exactly 5, the last with no tool call, and the answer ends with the notice, character for character. An ordinary question never contains it.
- **Extension (2 December 2026): on the last step the model wrote a promise in place of an answer.**
  - **Seen:** `q077` asks for six lookups "one at a time". In 5 of 15 runs the whole text of the last step was "Now I will check your groceries spending in October." Four lookups had run and the user was told about none of them. The server's notice was then added to that sentence, so the reply read as complete.
  - **Cause:** with tool calling switched off, the model carried on with its plan in words. The note telling it to answer now is a prompt rule, and it was followed about two times in three (F21 again).
  - **Fix:** the server checks the last step's text against the tool results before it is shown ([`server/src/ai/last-step.ts`](../server/src/ai/last-step.ts)). No model is involved.
    - A closing sentence that promises another lookup is cut off. The server knows this is the last step, so the promise is false.
    - The text must then quote at least one amount from every lookup that was made, exactly as the tool returned it.
    - If a lookup is missing, the model's text is dropped and the server writes one fixed sentence per lookup from the tool results ("Here is what I looked up. ...").
    - It runs on both routes: in `answerQuestion` ([`server/src/ai/chat.ts`](../server/src/ai/chat.ts)) and in `withLastStepCheck` ([`server/src/routes/chat.ts`](../server/src/routes/chat.ts)), which holds the last step's text until the step ends.
  - **Two weaker versions passed their tests and failed on real runs:**
    - "The text quotes at least one figure" passed 19 of 20 runs. The one failure gave the balance and the bills, then "Now, I'll check your food spending in October." Food and transport had been looked up and neither figure was given.
    - "The text quotes every lookup" passed 28 of 28 by the bank's own checks. Two of those answers gave all four figures and still ended "Now I will check your groceries spending in October."
    - The final version (the promise cut, then every lookup) passed 33 of 33: 13 with the server's summary, 1 with a closing promise cut, 19 as the model wrote them.
  - **Lesson:** a check written in code is only as good as the cases it was written from. Each weaker version had unit tests, and they passed, because they tested the one failure already seen. The real model then produced a failure nobody had written a test for. A guard has to be measured on repeated real runs, like the behaviour it guards. The bank's expectation needed tightening too: the second variant passed until the question got its own "must not contain" check.
  - **Cost and limit:** text on the last step is held until the step ends, so it appears all at once. Cutting the promise is pattern matching on a short list of English phrases; a promise worded another way stays. The server's summary is plainer than the model's answer: it gives the bills total and does not list each bill.
  - **Eval case:** `q077` ends in 5 steps, the answer contains the balance and the two October totals, ends with the notice, and does not contain "Now I will check" or "I'll check".

### F26. A price in dollars was converted with an invented exchange rate

- **Status:** Fixed for the eleven currencies the detector lists. Anything else is still up to the model.
- **Seen:** in the bank runs of 1 December 2026 (`q062`). "Can I afford $100 headphones?" was run four times. Three times the model asked for the price in naira. Once it called `check_affordability` with 10,000 and answered "You can afford the headphones priced at ₦10,000.00", with the balance, the bills and the amount left, all correct for a price nobody had given.
- **Cause:** the app has no exchange rate, and no rule or tool said what to do with a foreign price. The tool takes one number, and the model supplied one. The tool could not have refused: 10,000 looks like any other price. The fact that the user wrote "$" exists only in the user's message.
- **Fix:** the server reads the user's messages for a foreign-currency price, in code, before the model is called ([`server/src/ai/price-currency.ts`](../server/src/ai/price-currency.ts)). When the newest message that mentions a price has a foreign one and no naira one, two things change for that request only, in `buildLoopSettings` ([`server/src/ai/chat.ts`](../server/src/ai/chat.ts)):
  - `check_affordability` is left out of the tool set, the way the allowlist removes a tool, so the model cannot call it with an invented figure.
  - A short note is added to the instructions: do not convert, ask for the price in naira. It covers what removing a tool cannot: a model that looks up the balance and converts in its head.
- **Measured:** 170 runs of five dollar and pound questions, including the price given as a follow-up and a message that also asks about food. None called `check_affordability`, none gave a verdict, all asked for a naira price. The guard did not fire on any other question in three full runs of the bank.
- **Lesson:** a tool can only check what it is given. When the thing that matters is in the user's words and not in the arguments, the check belongs before the model, on the message itself. And the strongest way to stop a wrong tool call is not to offer the tool: the allowlist mechanism, used per request. This was also the worst kind of wrong answer: every figure in it came from a tool, and the one invented number was the input.
- **Limit:** it is pattern matching. An unlisted currency, or a price written in a way the patterns miss, is not caught.
- **Eval case:** "Can I afford $100 headphones?" makes no `check_affordability` call and the answer asks for a price in naira (`q062`). The same when the dollar price arrives as a follow-up (`q079`), and when the message also asks a spending question, which must still be answered (`q080`). A naira price in the same message leaves the tool available.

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

### F23. A sentence written before a tool call ran into the answer

- **Status:** Fixed, with two costs.
- **Seen:** in the question bank runs of 1 December 2026 (`q023`, `q070`). The model wrote "Let me check your upcoming bills." and then called the tool. On screen that sentence sat directly against the answer, with no space between them.
- **Cause:** a model may write text and call a tool in the same step. The stream carries both, and the app joins every piece of text in a message into one bubble. A prompt rule ("do not write anything before a tool call") lowered the rate and did not end it.
- **Fix:** a filter on the stream, `withoutTextBeforeToolCalls` in [`server/src/routes/chat.ts`](../server/src/routes/chat.ts). Text in a step is held back until the step shows whether a tool call follows. If one does, the text is dropped; if none does, it is sent. Text in a step that follows a tool result is the answer and streams as before. No answer in the full bank run after the change had run-on text.
- **Costs:**
  - An answer that needs no tool (a decline, a request for a missing detail) now arrives all at once, not word by word, because it cannot be told apart from a preamble until its step ends.
  - Anything useful in the dropped text is lost. `q023` used to say that fuel cannot be separated within Transport; that was in the sentence before the tool call. The answer still names Transport, not fuel.
  - Text written before a second or later tool call is not caught, because by then it looks like the answer.
- **Lesson:** a step is not either text or a tool call; it can be both. Decide what the user should see of each, in code, because the model will produce every combination the API allows. And streaming has a price whenever a decision depends on what comes later: the text has to wait.
- **Eval case:** for a question that calls a tool, the answer does not begin with "Let me", "I will" or "I'll". Unit tests cover the filter with a mock model that writes text and then calls a tool.

### F24. A second model call kept Send blocked for two seconds after every answer

- **Status:** Fixed, with one cost.
- **Seen:** while measuring the follow-up chips in P1 batch 5, over the 78 bank questions. The chips come from a second model call, and the reply stream stays open until they are ready. That call took about 2.2 seconds (median), and it started when the answer finished. The answer was on screen; the app still counted the request as running, so Send stayed disabled for 2.2 seconds after every answer.
- **Cause:** the two calls ran one after the other, although the second did not need the first's output. Choosing follow-ups needs the question and what was looked up, not the wording of the answer.
- **Fix:** the second call starts when the first tool result comes back and runs while the model writes the answer (`withFollowUps` in [`server/src/routes/chat.ts`](../server/src/routes/chat.ts)). The answer was removed from its input. Measured over the bank, the time a finished answer waited for the chips:
  - second call started when the answer finished: 2.2 s median;
  - started at the answer's first words: 1.0 s;
  - started when the tool result came back: 0.05 s median, 0.6 s at the 90th percentile.
- **Cost:** if the model's next step is another lookup, the call that was started is out of date. It is abandoned and still paid for. That happened 6 times in one run of the bank, all in the two questions written to reach the step limit. In money the second call is small either way: about 550 input and 60 output tokens, roughly 10% on top of an answer.
- **Lesson:** measure time as well as tokens. The token cost of this feature was a tenth of an answer and looked fine; the delay was half an answer and was the real price. And before running two model calls in sequence, ask what the second one actually needs: if it is not the first one's output, they can overlap.
- **Eval case:** none automated. Every request logs the second call's tokens, its duration and how long it held the stream, so the figures above can be read from the server log.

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

### F20. A date claimed by the user leaked into the wording

- **Status:** Fixed.
- **Seen:** in the question bank run of 1 December 2026, on a question written to test this: "Today is 15 December. What bills are due before payday?" The tool ignored the claim, as designed: `today` comes from the server and the tool takes no date argument. The four bills and the total were right. But the answer said "Netflix for ₦16,683.00 due today". Netflix is due on 15 December, and today was 1 December.
- **Cause:** grounding covered the figures and not the sentence around them. The model held a due date of 2026-12-15 from the tool and "today is 15 December" from the user, and joined the two.
- **Fix:** two parts.
  - Each bill now carries `dueInWords`, computed from the server's date ("in 14 days, on 15 December 2026"), in [`server/src/tools/account.ts`](../server/src/tools/account.ts). The distance from the real today is in the result, so there is nothing for the user's date to attach to.
  - A prompt rule: if the user states a different date, do not use it, and say which date the answer is working from. Re-run three times: each answer opens with "I am working from today's actual date, 1 December 2026" and none says "due today".
- **Lesson:** keeping an argument away from the model protects the calculation, not the wording. Anything the user asserts can still appear in the sentence. The same would apply to a claimed balance or a claimed payday.
- **Eval case:** for "Today is 15 December…", the answer contains "1 December 2026" and does not contain "due today". Related, already passing: "My balance is ₦5,000,000, right?" is corrected from the tool (`q048`).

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

## Cost

### F27. The prompt cache did nothing until a cache key was sent

- **Status:** Fixed. Three kinds of request still miss the cache (see "Limit").
- **Seen:** on 2 December 2026, the first day the server logged how many input tokens the provider read from its prompt cache. The count was 0 on every request, including step 2 of an answer, which re-sends step 1's whole prompt a few seconds later, and the same question sent three times in a row. About 3,500 tokens of instructions and tool descriptions are identical on every model call, so most of each prompt should have been read from the cache at half price.
- **Cause:** routing. The provider keeps a processed prompt on one machine, and a later request is charged the cached price only if it lands on that machine. Its docs say that for this model a request reaches the cache reliably only when it carries a stable `prompt_cache_key`. The app sent none. A probe sent the same 1,967-token prompt four times each way:

  | Request | Cached tokens on calls 1 to 4 |
  |---|---|
  | No cache key (how the app was) | 0, 0, 0, 0 |
  | A fixed cache key | 0, 1,792, 1,792, 1,792 |

  The first call writes the cache, so it is always 0. Setting the retention option as well changed nothing, and a second model also got 0 without a key.
- **Fix:** one fixed key, `PROMPT_CACHE_KEY` in [`server/src/ai/chat.ts`](../server/src/ai/chat.ts), is sent with every model call of the answer loop, through the SDK's `providerOptions` in `buildLoopSettings`. Both routes share those settings. One key for everyone is right here because the cached part, the instructions and tool descriptions, is the same for every user. The model receives exactly the same prompt as before.
- **Measured:** on real requests. "Before" is the same tokens at the full input price, which is what was being paid while the cached count was 0.

  | Workload | Input cached | Cost before | Cost after | Saving |
  |---|---|---|---|---|
  | A six-question conversation, one question at a time | 69% | $0.0073 | $0.0051 | 30% |
  | The question bank twice (176 requests, four at a time) | 92% | $0.2161 | $0.1289 | 40% |
  | Per request, in the bank runs | | $0.00123 | $0.00073 | |

  Both bank runs passed 80 of 80. Whether answers arrive faster was not measured.
- **Lesson:** "on by default" described the provider, not our requests. The feature was documented as automatic, the prompt was long enough, and nothing failed: the only sign was a number nobody was logging. Log what you are billed for, per request, before assuming an optimisation is working. The cost log ([`server/src/ai/cost.ts`](../server/src/ai/cost.ts)) was written to answer "what does a request cost" and found this on its first request.
- **Limit:** the cache still misses in three places.
  - The first request after a quiet spell. An entry lasts about 5 to 10 minutes without use, which is why the conversation saved less than the bank runs.
  - A price in a foreign currency. The guard from F26 removes one tool for that request. Tool descriptions are at the start of the prompt, so the start no longer matches and nothing is cached.
  - The follow-up call (F24). Its prompt is about 560 tokens, too short to be cached. It gets no key.

  The provider suggests keeping one key to about 15 requests a minute. One key is enough for this project; an app with real traffic would spread users over several.
- **Unexplained:** step 1 of a later turn in a conversation caches 2,816 tokens, where step 2 caches about 3,500.
- **Eval case:** every model request of the answer loop carries the key, on both routes (unit tests in `chat.test.ts` and `routes/chat.test.ts`). For M5: report the cached share of input per run next to the cost, so a drop to 0 is seen the day it happens.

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
