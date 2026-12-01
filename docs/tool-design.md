# Tool design: questions asked while building

Questions that came up while building the tool loop (M3–M4), with the answers as they were given at the time, kept word for word. They explain the thinking behind [the design rule for tools](../README.md#the-design-rule-for-tools) in the README. Q4 covers the limits around the loop and conversation history, and Q5 covers answer length and tone.

The background: with one tool, `get_spending(category, from, to)`, the question "Most expensive spend cat?" made the model try one call per category until its reply was cut off, and "Month I spent the most?" was answered from two categories as if it were all spending. Both are in the [findings log](findings.md#the-tool-loop) as F5 and F7. A prompt rule then made the model decline such questions; the tool change that lets it answer them was built in P1.

## What was built (updated 1 December 2026)

The answers below are kept as they were given, so several say "planned", "not built" or "what I'd build". This is where things stand now.

| Discussed in | Then | Now |
|---|---|---|
| Q1 to Q3 | One tool, `get_spending`, and a prompt rule to decline questions across categories | Built. `query_transactions` replaced `get_spending` on the allowlist, and the decline rule is gone. `get_spending` stays in the code for the learning scripts |
| Q2 | "This is what I'd build at P1" | Built as described, with three settings added: `direction`, `order` and the `net` measure (see the notes under Q2) |
| Q4 | Answer-only last step, with a higher step limit | Built. The limit is 5; on the fifth step tool calling is switched off and the model answers from what it has. One addition to what Q4 describes: the server adds a fixed "this may be incomplete" sentence to such an answer, because on real runs the model did not say what it had left unchecked |
| Q5 | Transaction rows under the answer; follow-up chips | Built. The app shows what was looked up, the period and the transactions under each answer, from the tool result. The follow-up is not a sentence in the answer, as Q5 first suggests ("Want me to compare that with November?"): a second model call picks from a fixed catalog and server code writes and checks the questions, so no model wording reaches a button ([README](../README.md#under-the-answer-rows-the-period-and-follow-up-chips)) |

The tool as built, in [`server/src/tools/query.ts`](../server/src/tools/query.ts):

| Setting | Values |
|---|---|
| `direction` | `debit` (the default) or `credit` |
| `from`, `to` | dates, or none for all the data |
| `category`, `merchant`, `minAmountNaira` | optional filters |
| `groupBy` | `category`, `month`, `merchant`, or none |
| `measure` | `sum`, `count`, `max`, or `net` (money in minus money out) |
| `order` | `desc` (biggest first, the default) or `asc` |
| `limit` | 1 to 20; 10 when not given |

Next to it are three account tools, in [`server/src/tools/account.ts`](../server/src/tools/account.ts): `get_balance`, `get_upcoming_bills` and `check_affordability`. They are separate tools, not more settings on the query, because they read different data (the balance, the payday rule and the recurring bills in `fixtures/account.json`) and return a different kind of answer. That follows the rule in Q2: one tool per kind of data, with parameters covering a family of questions.

A user-facing description of all four is in the README: [The tools (P1)](../README.md#the-tools-p1).

---

## Q1. Why a different tool? Couldn't the existing tool be used, even if it means looping through all the categories? Isn't that the same logic a second tool would use?

You're right that the logic is the same: add up each category, then compare. The difference is who runs that loop. With today's tool the model runs it, one tool call per category; with a totals tool our code runs it, in one call.

You're also right that it doesn't have to be a second tool. Making `category` optional on `get_spending` ("leave it out to get every category") would do the same job, and I'd lean that way: fewer tools means fewer chances for the model to pick the wrong one.

What moving the loop into code buys:

| | Model loops over `get_spending` | Code loops, one call |
|---|---|---|
| Tool calls for "biggest category, Oct vs Nov" | 28 (14 categories × 2 months) | 1 or 2 |
| Output tokens to write the calls | about 1,000 (36 each) | about 40 |
| Input tokens for step 2 | every result re-sent, with transaction lists: several thousand | one compact table |
| Who finds the maximum | the model, comparing 28 numbers | code |
| Who guarantees no category is skipped | nobody | code, by construction |

Three things follow from that table:

- **Cost and speed.** Every call is written by the model token by token and every result is sent back to it. That is why it hit the 400-token cap half-way through. We could raise the cap and it would often work, but each such question would cost roughly ten times a normal one.
- **Correctness.** Picking the largest of 28 amounts is arithmetic, and the project's rule is that code does the maths. Models do slip on comparisons across long lists, and nothing would tell you when it happened.
- **Completeness.** The model has to remember to ask for all 14 categories. What you saw on the phone is the realistic failure: it checked the two categories already in the conversation and called that "overall". Code cannot forget a category.

The general rule this illustrates: if answering needs a loop, a sort, a sum or a comparison over data, put it inside a tool. The model should make a small number of decisions (which tool, which arguments) and then explain a result, not orchestrate dozens of calls. Each extra call is another place for it to skip, mis-copy or run out of room.

When looping through the existing tool is fine: a handful of calls where the model is combining different things, such as October versus November for one category. That is two calls and it handled it correctly every time.

---

## Q2. Was the prompt stopgap the optional-category fix, or something different? And what about loops that are not about categories: in production there will be dynamic cases outside the tool. Do we keep creating a separate tool for every loop?

The stopgap and the optional-category fix are two different things, and only the stopgap exists today.

- **Stopgap (built in batch 3):** one sentence in the system prompt telling the model that `get_spending` covers one category at a time, and to say so and ask which category. No tool or code changed. The model still cannot answer the question; it now declines honestly.
- **P1 fix (not built):** a change to the tools so the question can be answered. Your understanding is right: that could be an optional `category` on the existing tool or a separate tool.

On your main question: no, you don't create a tool per loop. You create a tool per kind of data and give it parameters that cover a family of questions.

### Design the tool around dimensions, not questions

"Biggest category", "month I spent the most", "top merchant", "how many Bolt rides", "largest single purchase" look like five loops. They are one operation with different settings: filter some transactions, group them by something, compute something, sort.

So one tool can take:

| Parameter | Values | Covers |
|---|---|---|
| Filters | date range, category, merchant, minimum amount (all optional) | "on Bolt", "in October", "over ₦10,000" |
| `groupBy` | `category`, `month`, `merchant`, or none | "per category", "per month" |
| Measure | `sum`, `count`, `max` | "how much", "how many", "largest" |
| Sort and limit | top N | "biggest", "top three" |

> **Added 1 December 2026, when P1 was planned: a direction filter.** The table above is the answer as first given. One filter was added to it before building: `direction`, either `debit` (the default) or `credit`.
>
> Why: every transaction is money out or money in, and the fixture has both (two salary credits). A tool that only ever looks at debits cannot answer "how much was I paid in October?", so the model would decline a question whose answer is in the data. Direction is one more dimension of the same operation (filter, group, compute, sort), so it belongs in this tool as a filter. A separate `get_income` tool would repeat the same code and give the model two overlapping tools to choose between.
>
> Why it defaults to `debit`: "spending" must never include a salary or a refund. With the default, the model has to ask for credits on purpose, and the tool result states which direction was counted so the answer can be checked.

> **Added 1 December 2026, after the tool was built and the question bank was run: `order` and `net`.** All 76 questions in [`evals/questions.md`](../evals/questions.md) were run against the real model. Two wrong answers, both given in a confident voice, were gaps in the table above.
>
> `order` (`desc` by default, or `asc`): "Sort and limit, top N" only ever sorted biggest first. Asked for the smallest category, the model asked for the top 1 and called it the smallest ([F18](findings.md)). A ranking needs both directions because users ask for both.
>
> `net` (a fourth measure, money in minus money out): asked "how much did I save in October?", the model looked up income and reported the salary as savings ([F19](findings.md)). Saving is two lookups and a subtraction, and the prompt forbids the model to subtract. `net` does it in code and also returns a word for which side is bigger, so the model does not compare either.
>
> Both are the last paragraph of "What handles everything else" below, in practice: the tool set grew from questions that were seen to fail, not from guessing every case in advance.

The model's job stays small: pick the settings. The loop, the sort and the comparison all run in code, every value is still an enum or a validated field, and one tool answers dozens of question shapes. This is what I'd build at P1 instead of bolting `category?` onto `get_spending` and stopping there.

### When even that isn't enough

Production systems with truly open-ended questions use one of two escape hatches, and both have real costs:

- **The model writes a query (text-to-SQL).** It can ask anything the schema can express. The risks are a wrong query that returns a plausible number, and access control: it must run read-only and be limited to that user's rows by the server, never by the prompt. It is also much harder to evaluate.
- **The model writes code in a sandbox.** Most flexible of all, with the same risks plus the cost of running a sandbox.

Neither fits this project yet. There is no database until the Postgres service after M8, and a parameterised tool covers the questions a spending app realistically gets.

### What handles everything else

Some questions will always fall outside the tools. Three things deal with that:

- **A general refusal rule.** The prompt already has one: for anything no tool covers, say you do not have that information. It is why "What's my balance" was declined correctly. The one-category sentence I added was needed because that case is different: the model believed it could cover it by looping, so the general rule did not trigger.
- **The step limit and the token cap.** These are the backstop when the model tries to loop anyway. With the batch 3 fallback, the user gets a sentence instead of an empty reply.
- **The log of what was declined.** In production you look at which questions were refused most often, and that tells you which parameter or tool to add next. That is how the tool set grows: from observed demand, not by guessing every loop in advance.

So the golden rule holds, with one refinement: put the loop in a tool, and make the tool general enough that one of them serves a whole family of loops.

---

## Q3. So the P1 fix is not just an optional category? Would the narrower fix have hit the same problem on some of those questions? And is text-to-SQL needed here?

Yes to the first two.

**The P1 fix is the parameterised tool from Q2**, not only an optional `category`. Here is what each version could answer, for the five questions above:

| Question | Optional `category` only | Parameterised tool |
|---|---|---|
| Biggest category | Yes: one call returns every category's total | Yes: `groupBy: category`, sorted |
| Month I spent the most | Partly: one call per month, then the model compares the totals itself | Yes: `groupBy: month`, sorted |
| Top merchant | No: nothing groups or filters by merchant | Yes: `groupBy: merchant`, top 1 |
| How many Bolt rides | No: no merchant filter and no count | Yes: merchant filter, `count` |
| Largest single purchase | No: totals only, no `max` | Yes: `max` |

So with the narrower fix, three of the five would have failed in the same two ways as before: the model declines, or it tries to work the answer out from the transaction lists inside a tool result, which is arithmetic by the model again.

**Text-to-SQL is not needed for this app.** The parameterised tool covers what a spending assistant is realistically asked, and there is no database to query until the Postgres service after M8. It is noted as an optional extra for that stage in [`services/README.md`](../services/README.md). Model-written code in a sandbox is out of scope.

---

## Q4. The step limit and the token cap make sense for security and cost. But in the real world, won't they be restrictive for honest users? How is that handled? And where is the conversation length capped: is that where a summariser comes in, so the history is kept without restricting it?

Yes, limits this tight would be restrictive in a real product, and real systems handle it with bigger budgets, softer landings, and smarter history. First, though, two of our limits are narrower than they sound.

### What our limits apply to

| Limit | Value | Applies to | Where |
|---|---|---|---|
| Step limit | 3 model requests | one question, not the conversation | `MAX_STEPS` in `server/src/ai/chat.ts` |
| Output cap | 400 tokens | one model reply (about 300 words) | `maxOutputTokens`, same file |
| Question length | 500 characters | one message | `packages/shared/src/chat.ts` |
| History window | last 20 messages | what the model sees of the conversation | `MAX_CHAT_HISTORY`, applied in `server/src/ai/history.ts` |

So a user can ask as many questions as they like. Nothing caps the conversation's length; the app keeps and shows all of it. What is capped is how much of it the model is sent: after 20 messages, the oldest ones are silently dropped from the model's view.

### How this is handled in real products

**Step limits become budgets with a soft landing.**
- The cap is higher (often 10 to 50 steps for agents) and usually expressed as a budget per request: tokens, time or cost, plus rate limits per user.
- When the budget runs out, the system does not just stop. A common technique is to make the last step answer-only: tools are switched off for that step, so the model must write the best answer it can from what it has. The AI SDK supports this per step.
- General tools reduce the need for steps in the first place. Our limit of 3 feels tight mainly because `get_spending` is narrow; the parameterised tool planned for P1 turns many multi-call questions into one call.

**Output caps are sized to the expected answer**, with a "continue" affordance for long ones. Ours suits one-sentence answers.

**Conversation length is managed, not capped.** The usual options, from simplest to most involved:

| Approach | How it works | Trade-off |
|---|---|---|
| Sliding window (what we have) | Send only the last N messages | Cheap and predictable; older context vanishes without warning |
| Token-based trimming | Same, but cut by token count, not message count | Fairer when messages vary in length |
| Rolling summary | Summarise older turns into a short note, keep recent turns in full | Keeps the gist; costs an extra model call, and a summary can drop or distort details |
| Retrieval over history | Store past turns, fetch only the relevant ones per question | Scales to very long histories; more machinery |
| Prompt caching | Does not shorten anything; makes re-sending the same prefix cheaper | Reduces cost, not context size |

### The LangChain course connection

You're remembering the right idea, but it is in the Memory lesson, not Question and Answer (that one is about retrieval over documents). The Memory lesson walks through exactly this ladder:

- `ConversationBufferMemory`: keep everything
- `ConversationBufferWindowMemory`: keep the last k turns, which is what our 20-message window is
- `ConversationTokenBufferMemory`: trim by tokens
- `ConversationSummaryMemory` and the summary-buffer variant: summarise the old part, keep the recent part

Those class names are from the older Python API the course uses; current LangChain does the same thing with different building blocks, but the concepts carry over unchanged.

### What I'd do for this app

- **Keep the window for M4.** Spending questions are mostly independent lookups, and the facts live in the tools, not the conversation. Losing message 3 rarely matters when the model can call the tool again.
- **Never let a summary carry numbers.** If we add summarising, the summary is for context ("the user has been asking about transport") and amounts still come from a fresh tool call. That is the same reason we drop client-sent tool results today.
- **Make the last step answer-only when steps go up.** This is the improvement worth making, and P1 is the natural place, since three tools will need a higher step limit.
- **Treat a rolling summary as optional and late.** It is a good interview topic, but it adds a model call per long conversation and a new thing to evaluate. After M8, or as part of the eval work if long conversations show up as failures.

---

## Q5. Is the output cap the reason the answers are so direct? Would raising the temperature, or the output tokens, tune that? Niche LLM apps often feel rigid like this, and ours does too.

It isn't the output cap, and temperature wouldn't fix it. The answers are short because the system prompt tells the model to be: "Keep the answer to one or two sentences and mention the period and category you used."

What each setting does:

| Setting | What it controls | Effect on "rigid" answers |
|---|---|---|
| Output cap (`maxOutputTokens`) | A hard cut-off. The model is not told the number and does not write towards it | None, until an answer is long enough to be cut. 400 tokens is about 300 words, far more than we use |
| Temperature | How much randomness there is in word choice | More varied wording between runs, not longer or warmer. It also makes tool arguments less repeatable, which is why we keep it at 0 |
| System prompt | What the model is asked to do: length, tone, what to include | This is the lever |

So raising the cap changes nothing today, and raising temperature would trade reliability for variety without making the answers feel less terse.

### Why niche apps feel this way

It is usually deliberate, for the reasons we have been applying:

- **Less text means less room to be wrong.** Every extra sentence is something the model could invent. A one-line answer that quotes a tool result is easy to check.
- **Predictable output is easier to evaluate.** "Contains ₦18,500.00 and names the period" can be asserted in M5. "Was friendly and insightful" needs a model-graded rubric.
- **Cost and speed**, a little.

The price is the feel you noticed: correct, but like a receipt.

### How to loosen it without losing the grounding

All of these are prompt changes, plus one UI option:

- **Allow a little more length**, for example two to four sentences.
- **Let it add one observation, drawn only from the tool result.** The result already lists the transactions, so "across three purchases, the largest was ₦7,200.00 at Chicken Republic" is still grounded.
- **Give it a tone line**, such as "friendly and plain, like a helpful bank app".
- **Let it suggest one follow-up** it can answer ("Want me to compare that with November?").
- **Show detail in the UI, not in prose.** The app already has the transaction list from the tool part; it could render those rows under the answer. That adds richness with no extra model text at all.

The rule that stays fixed: any amount in the answer must come from a tool result, quoted as returned.

One caution on the observation idea: "the largest was…" is a comparison by the model, which the design rule says belongs in code. Over three rows the risk is small, but the cleaner version is to have the tool return fields such as the largest transaction, and let the model mention them.
