# spending-assistant

> **Work in progress: extension P1 ("Can I afford this?"), built on milestone M4 (streaming chat on the phone).** You can ask about your spending, income, balance, upcoming bills and whether a purchase fits before payday; the answer streams in, the transactions behind it are listed under it, and it suggests what to ask next. Evals arrive in M5.
> The name is a placeholder and will change.

An AI spending assistant for Nigerian transactions. You ask a question in plain English ("How much did I spend on food in October?") in a React Native (Expo) app. A small TypeScript server uses an LLM to categorise transactions with structured output, calls tools that compute the real numbers in code, and streams the answer back to the phone. It runs on about 30 fake transactions in naira (₦).

![A chat with the assistant: a starter chip, a follow-up chip, the transactions under an answer, upcoming bills, an affordability check and a price in dollars](docs/media/chat-p1.gif)

The app as it is today (P1), on the Android emulator against the real model, recorded on 2 December 2026. Waiting time is cut and the gif loops. In order:

| Step | What it shows |
|---|---|
| A starter chip is tapped: "What did I spend the most on last month?" | A ranking worked out in code, with one line under the answer saying what was looked up and for which dates |
| A follow-up chip is tapped: "What did I spend the most on in October 2026?" | The suggested next questions, picked from a fixed list and checked by the server |
| "How much did I spend in the last two weeks?", then "Show 1 more" | The dates the phrase was turned into, and the transactions behind the total |
| "What bills are due before payday?" | The bills, their total, and the window the server counted |
| "Can I afford 85k shoes before payday?" | The verdict and the figures behind it, computed by `check_affordability` |
| "Can I afford $100 headphones?" | No conversion: the assistant asks for the price in naira |

This is a portfolio project, built one small milestone a week.

## Two rules that hold in every milestone

- **The API key is never in the app.** Only `server/` reads `OPENAI_API_KEY`, from a gitignored `.env`. The phone only knows the server's URL. Every `EXPO_PUBLIC_*` value is bundled into the app and is public, so nothing secret goes there.
- **Fake data only.** Every transaction, name, employer and masked account number in this repo is invented. There is no real bank or customer data here.

## The design rule for tools

> **If answering needs a loop, a sort, a sum or a comparison over data, put it inside a tool.** The model should make a small number of decisions (which tool, which arguments) and then explain a result, not orchestrate dozens of calls. Each extra call is another place for it to skip, mis-copy or run out of room.

Where this came from: asked for the biggest spending category, the model had one tool that totals a single category. It either tried a call per category and was cut off at the token cap, or answered from the two categories it had already checked and called that "overall" ([findings F5 and F7](docs/findings.md#the-tool-loop)). The same loop run in code is one call, cannot skip a category, and does the comparison itself.

It is the tool-design half of the principle this project is built on: code does the maths and detection; the model reads messy input, explains, and reasons across tools.

**One refinement: design the tool around dimensions, not questions.** "Biggest category", "month I spent the most", "top merchant", "how many Bolt rides" and "largest single purchase" look like five loops. They are one operation with different settings: filter some transactions, group them, compute something, sort. So one tool takes those settings as parameters, and you do not write a tool per loop:

| Parameter | Values | Covers |
|---|---|---|
| Filters | date range, category, merchant, minimum amount (all optional) | "on Bolt", "in October", "over ₦10,000" |
| Direction | `debit` (the default) or `credit` | "how much did I spend" vs "how much was I paid" |
| `groupBy` | `category`, `month`, `merchant`, or none | "per category", "per month" |
| Measure | `sum`, `count`, `max`, `net` (money in minus money out) | "how much", "how many", "largest", "how much did I save" |
| Sort and limit | `order` `desc` (the default) or `asc`, and top N | "biggest", "top three", "smallest" |

The direction filter was added to the plan on 1 December 2026. The fixture already holds money in (two salary credits), but a spending-only tool can never return it, so "how much was I paid in October?" would be declined although the answer is in the data. One more filter covers it; a separate income tool would repeat the same filter, group and sum. It defaults to `debit`, so a question about spending can never count a salary by accident.

`order` and `net` were added the same day, after all 76 questions in the [question bank](evals/questions.md) were run against the real model. Two answers were wrong in a confident voice, and both were gaps in this table:

- **"What's my smallest category?"** The ranking only went biggest first, so the model asked for the top 1 and called it the smallest. `order: asc` gives the question a setting of its own.
- **"How much did I save in October?"** The model looked up income and reported the salary as savings. `net` does the subtraction in code and returns money in, money out, the difference, and a word for which side is bigger, so the model neither subtracts nor compares.

The same run led to two prompt changes: eight more relative periods ("the last two weeks", "yesterday", "last week") are computed in code and stated as dates, and a rule tells the model to name a result by what it looked up, not by the user's word.

A second pass moved three more things out of prompt rules and into tool results, because each rule was being followed in some answers and not others. The word "approximately" is now part of an estimated bills total as the model sees it. Each bill carries its due date as a phrase measured from today ("in 14 days, on 15 December 2026"). And an affordability result reaches the model with one "what is left" figure instead of three, after the model put the wrong one in a sentence. The pattern is the same each time: a rule asks the model to do something; a tool result that already contains it leaves nothing to skip.

The model picks the settings; the loop, the sort and the comparison run in code. This tool is `query_transactions`, built in P1. It replaced `get_spending`, the one-category tool from M3, and the prompt rule that made the model decline questions across categories is gone. What the app's tools are today: [The tools (P1)](#the-tools-p1).

The full reasoning, as questions and answers from the build (who should run the loop, why not a tool per loop, when text-to-SQL would come in, and what handles everything else): [`docs/tool-design.md`](docs/tool-design.md).

## What exists today (M4 + P1 so far)

| Part | What it does |
|---|---|
| `apps/mobile` | Expo SDK 58 app (TypeScript, Expo Router). Transactions list with ₦ amounts and category chips; Chat tab where you ask about your spending: the answer streams in, a collapsible row shows what was looked up, the period and the transactions behind the answer are listed under it, up to three follow-up questions appear as chips, and failures have a message with Retry and Stop (see [Chat on the phone](#chat-on-the-phone-m4) and [Under the answer](#under-the-answer-rows-the-period-and-follow-up-chips)). |
| `server` | Express 5 + TypeScript. `GET /health`, `GET /transactions` and `POST /categorise`, which asks `gpt-4o-mini` for `{ category, merchant, confidence }` as structured output and validates the reply with Zod. `POST /chat` answers a question by letting the model call one of four tools that compute the answer from the fixtures in code: `query_transactions`, `get_balance`, `get_upcoming_bills` and `check_affordability` (see [The tools](#the-tools-p1); the loop itself is explained in [Ask a question](#ask-a-question-m3)). `POST /chat/stream` is the same loop streamed to the app as Server-Sent Events, followed by a second, small model call that picks the follow-up chips. Without `OPENAI_API_KEY` these return 503 and everything else still works. |
| `packages/shared` | Zod schemas, TypeScript types and the category list, imported by both the app and the server. |
| `fixtures/transactions.json` | 32 fake NGN transactions, 1 Oct to 26 Nov 2026. |
| `fixtures/account.json` | The same fake account's balance, payday rule and recurring bills (added for P1; read by the three account tools). Must agree with the transactions: see [Editing the fixtures](#editing-the-fixtures). |

## Architecture

```mermaid
flowchart LR
  subgraph Phone["Android phone / emulator"]
    A["Expo app (TS)<br/>Transactions screen<br/>Chat screen (useChat)"]
  end

  subgraph Server["server/ (Node + TS + Express 5, holds the API key)"]
    H["GET /health (M1)"]
    T["GET /transactions (M1)"]
    C["POST /categorise (M2)<br/>not used by the app yet"]
    CH["POST /chat (M3, JSON)<br/>POST /chat/stream (M4, SSE)"]
    TL["4 tools in code (M3, P1)<br/>query_transactions, get_balance,<br/>get_upcoming_bills, check_affordability<br/>allowlist + 5-step limit, last step answer-only"]
    IM["Import: categorise once (M5b)"]
    RV["Save reviewed category (M5b)"]
  end

  F[("fixtures/transactions.json")]
  AC[("fixtures/account.json")]
  ST[("Stored categories<br/>+ needs-review flag (M5b)")]
  S["packages/shared<br/>Zod schemas, types, categories"]
  O["OpenAI API<br/>gpt-4o-mini"]
  E["evals/ (M5-M7)"]

  A -- "EXPO_PUBLIC_API_BASE_URL" --> H
  A --> T
  A -- "expo/fetch, streamed" --> CH
  CH --> TL
  TL -- "hand labels (M3)" --> F
  TL -- "balance, payday, bills (P1)" --> AC
  T --> F
  C --> O
  CH --> O
  E -.-> C
  E -.-> CH
  F -.-> IM
  IM -. "categoriseTransaction()" .-> O
  IM -.-> ST
  T -. "M5b" .-> ST
  TL -. "M5b" .-> ST
  A -. "review chip tap" .-> RV
  RV -.-> ST
  S --> A
  S --> Server

  classDef gap stroke-dasharray: 5 5
  class C gap
```

Solid lines exist now. Dotted lines arrive in later milestones.

**The gap:** `POST /categorise` (dashed border) has no line from the app. Until M5b the app and the chat tool use the hand labels in the fixtures, and the endpoint only serves the evals. From M5b the server categorises on import and everything reads the stored categories. See [Connecting categorisation to the app](#connecting-categorisation-to-the-app-m5b).

**For a refresher:** [`docs/codebase-map.html`](docs/codebase-map.html) follows one chat question from the phone through the server and the tool loop and back, as a metro map, with the files, functions and guards at each stop. GitHub shows the file as source, so open it in a browser (`open docs/codebase-map.html`). It is updated at the end of each milestone, and `pnpm docs:check` fails if a file, function or command it names no longer exists.

## Prerequisites

- **Node 24** (minimum 22.13). With nvm: `nvm use`.
- **pnpm 12** (`packageManager` in `package.json` pins the version).
- **Android**: Android Studio with an emulator, or a phone with USB debugging on. Android is the test platform.

## Setup

```bash
pnpm install
```

### 1. Run the server

```bash
pnpm dev:server
```

It starts on port 3000 without an API key and logs that AI features are disabled. Check it:

```bash
curl http://localhost:3000/health
```

To change the port or (from M2) add a key, copy the example file and edit the copy yourself. Never commit it.

```bash
cp .env.example .env
```

`SERVER_TODAY` in that file is for eval runs only: it fixes the date the chat works from ([Pinning the date](evals/README.md#pinning-the-date)). Leave it empty for normal use.

### 2. Point the app at the server

```bash
cp apps/mobile/.env.example apps/mobile/.env
```

Set `EXPO_PUBLIC_API_BASE_URL` in `apps/mobile/.env` for your device:

| Device | Value |
|---|---|
| Android emulator | `http://10.0.2.2:3000` (also the default when the variable is unset) |
| Phone over USB | `http://localhost:3000`, after running `adb reverse tcp:3000 tcp:3000` |
| Phone on the same Wi-Fi | `http://<your-lan-ip>:3000` |

Restart Expo after changing this file.

### 3. Run the app

```bash
pnpm dev:mobile
```

Press `a` to open it on Android. Expo installs Expo Go on the device if it is missing (a large download the first time).

Tested so far: Expo Go 58.0.6 on an arm64 Android 15 emulator. Not yet tested on a 32-bit (armeabi-v7a) phone. If Expo Go will not install or run there, make a development build instead:

```bash
pnpm --filter mobile android
```

The Transactions tab shows the list. The Chat tab shows **Server: connected** when the phone can reach the server, and with `OPENAI_API_KEY` set on the server you can ask it questions.

## Ask a question (M3)

> **This section is M3 as it was built.** It shows the tool loop with the first tool, `get_spending` (one category, two dates). The loop, the allowlist and the step log are unchanged; the step limit is now 5, with an answer-only last step (see [The step limit and the last step](#the-step-limit-and-the-last-step)). The tool is not: since P1 the app uses [four other tools](#the-tools-p1), and `get_spending` is kept in the code, off the allowlist, for the learning scripts. The sample below is a real M3 run and is left as it was.

With `OPENAI_API_KEY` in `.env` and the server running:

```bash
curl -s -X POST http://localhost:3000/chat -H 'content-type: application/json' -d '{"question":"How much did I spend on food in October?"}'
```

A real response (30 Nov 2026, `gpt-4o-mini`), pretty-printed:

```json
{
  "answer": "In October 2026, you spent a total of ₦18,500.00 on food dining.",
  "hitStepLimit": false,
  "steps": [
    {
      "step": 1,
      "finishReason": "tool-calls",
      "text": "",
      "toolCalls": [
        {
          "step": 1,
          "toolName": "get_spending",
          "input": {
            "category": "food_dining",
            "from": "2026-10-01",
            "to": "2026-10-31"
          },
          "output": {
            "category": "food_dining",
            "from": "2026-10-01",
            "to": "2026-10-31",
            "totalKobo": 1850000,
            "totalFormatted": "₦18,500.00",
            "transactionCount": 3,
            "transactions": [
              {
                "id": "txn_004",
                "date": "2026-10-04T13:22:00+01:00",
                "merchant": "Chicken Republic",
                "amountKobo": 680000,
                "amountFormatted": "₦6,800.00"
              },
              {
                "id": "txn_009",
                "date": "2026-10-11T14:05:00+01:00",
                "merchant": "Mama Put Yaba",
                "amountKobo": 450000,
                "amountFormatted": "₦4,500.00"
              },
              {
                "id": "txn_016",
                "date": "2026-10-26T13:10:00+01:00",
                "merchant": "Chicken Republic",
                "amountKobo": 720000,
                "amountFormatted": "₦7,200.00"
              }
            ]
          },
          "error": null
        }
      ],
      "usage": {
        "inputTokens": 966,
        "outputTokens": 36
      }
    },
    {
      "step": 2,
      "finishReason": "stop",
      "text": "In October 2026, you spent a total of ₦18,500.00 on food dining.",
      "toolCalls": [],
      "usage": {
        "inputTokens": 1210,
        "outputTokens": 24
      }
    }
  ],
  "usage": {
    "inputTokens": 2176,
    "outputTokens": 60
  }
}
```

What the server logged for that request:

```text
[chat e3d46f64] question: "How much did I spend on food in October?"
[chat e3d46f64] step 1 (tool-calls) 966 in / 36 out tokens
[chat e3d46f64]   get_spending({"category":"food_dining","from":"2026-10-01","to":"2026-10-31"}) -> {"category":"food_dining","from":"2026-10-01","to":"2026-10-31","totalKobo":1850000,"totalFormatted":"₦18,500.00","transactionCount":3,"transactions":[{"id":"txn_004","date":"2026-10-04T13:22:00+01:00","merchant":"Chicken Republic","amountKobo":680000,"amountFormatted":"₦6,800.00"},{"id":"txn_009","… (545 chars)
[chat e3d46f64] step 2 (stop) 1210 in / 24 out tokens
[chat e3d46f64]   text: "In October 2026, you spent a total of ₦18,500.00 on food dining."
[chat e3d46f64] done: 2 step(s), 1 tool call(s), 2176 in / 60 out tokens, 4294 ms
```

What happened, in order:

1. **Step 1.** The server sent the question and a description of one tool. The model did not answer; it replied with a request: call `get_spending` with `food_dining`, `2026-10-01`, `2026-10-31`. It chose the category and turned "October" into dates.
2. **The server ran the tool.** It checked the arguments against a Zod schema, then summed the three matching fixture rows in integer kobo. The model does no arithmetic.
3. **Step 2.** The server sent the conversation again with the tool result added. The model wrote one sentence quoting `totalFormatted`.

The controls around the model:

| Control | What it does | Where |
|---|---|---|
| Maths in code | Totals come from `getSpending()`, which has unit tests. The prompt tells the model to quote the result, not calculate | [`server/src/tools/spending.ts`](server/src/tools/spending.ts) |
| Argument validation | Arguments that fail the schema never reach the function; the model gets an error back | same file, `GetSpendingInputSchema` |
| Allowlist | Only listed tool names are described to the model or can run. An invented name runs nothing | [`server/src/ai/tools.ts`](server/src/ai/tools.ts) |
| Step limit | At most 3 model requests per question, then a fixed fallback answer | [`server/src/ai/chat.ts`](server/src/ai/chat.ts) |
| Step log | Tool name, arguments, result and tokens for every step, in the log and in the response | [`server/src/routes/chat.ts`](server/src/routes/chat.ts) |

Cost of this question: 2,176 input and 60 output tokens. Step 2's input (1,210) is step 1's (966) plus the tool call and its result, because the model keeps no memory and the whole conversation is sent again.

Known limits in M3:

- **One tool.** It totals one category over one date range. Questions it cannot cover ("what is my balance?") get "I do not have that information." (Replaced in P1.)
- **Hand labels.** The tool sums the categories written in the fixture, not model predictions (see [M5b](#connecting-categorisation-to-the-app-m5b)).
- **Not measured yet.** The tests cover the code around the model with a scripted mock. Whether the real model picks the right category and dates across many questions is what the evals in M5 measure.
- **Wording varies.** The model sometimes adds markdown bold, and it says "food dining" for the `food_dining` category.

To see the same exchange as raw JSON on the wire, without the AI SDK:

```bash
pnpm --filter server openai:tool-call
```

## Chat on the phone (M4)

![A chat with the assistant: answers streaming in, with chips, the transactions under an answer, bills and an affordability check](docs/media/chat-p1.gif)

Recorded on the Android emulator (Expo Go) against the real model, on 2 December 2026. This is the chat as it is today, so it also shows what P1 added on top of M4: the tools, the lines and rows under an answer, and the chips. What M4 itself built is the part that has not changed: the answer arriving in pieces over one open response, the status line while a lookup runs, and the Stop button. The steps of the recording are listed [at the top](#spending-assistant).

### What streaming changes

`POST /chat` waits for the whole answer and returns one JSON body. `POST /chat/stream` keeps one HTTP response open and sends small typed chunks as things happen. On the wire it is Server-Sent Events, one `data: {json}` line per chunk:

```text
data: {"type":"start"}
data: {"type":"tool-input-available","toolName":"get_spending","input":{"category":"food_dining","from":"2026-10-01","to":"2026-10-31"}}
data: {"type":"tool-output-available","output":{"totalFormatted":"₦18,500.00","transactionCount":3, ...}}
data: {"type":"text-delta","delta":"In"}
data: {"type":"text-delta","delta":" October"}
...
data: {"type":"finish","finishReason":"stop"}
data: [DONE]
```

Watch it yourself with the server running:

```bash
curl -N -X POST http://localhost:3000/chat/stream -H 'content-type: application/json' -d '{"messages":[{"role":"user","parts":[{"type":"text","text":"How much did I spend on food in October?"}]}]}'
```

That is our server's stream to the phone. To see the stream one layer down, from OpenAI to our server, with the time each event arrived (needs `OPENAI_API_KEY`):

```bash
pnpm --filter server openai:stream
```

```text
--- step 1: request sent ---
+ 4762ms  tool call begins: get_spending (call_id call_…)
+ 4763ms    arguments fragment: "{\""
+ 4763ms    arguments fragment: "category"
  …
+ 5075ms  tool call complete: get_spending({"category":"food_dining","from":"2026-10-01","to":"2026-10-31"})
+ 6970ms  step ends: response.completed, 1113 in / 36 out tokens

--- step 2: request sent ---
+  909ms  text: "In"
+  909ms  text: " October"
  …
+ 2239ms  step ends: response.completed, 1357 in / 25 out tokens
```

A tool call streams too: its arguments arrive as fragments of a JSON string that cannot be parsed until the last one. `pnpm --filter server langchain:stream` shows the same run through LangChain.

In the app, the AI SDK's `useChat` hook reads those chunks and keeps a list of messages. Each message is a list of parts: tool parts and text parts. The screen draws the tool parts as the "Checked your transactions" row and the text parts as the bubble.

### How the pieces fit

| Piece | What it does | Where |
|---|---|---|
| One loop, two deliveries | `generateText` (JSON) and `streamText` (stream) share the same prompt, allowlist, step limit and step log, so the controls cannot differ between the routes | `buildLoopSettings` in [`server/src/ai/chat.ts`](server/src/ai/chat.ts) |
| Streaming on a phone | React Native's built-in `fetch` delivers the body in one piece; `expo/fetch` exposes it as a stream | [`apps/mobile/src/lib/chat-transport.ts`](apps/mobile/src/lib/chat-transport.ts) |
| Tool status | Built from the tool's arguments and result, which our code validated or produced, not from the model's wording. Collapsed by default, one tap to open | [`apps/mobile/src/components/chat-message.tsx`](apps/mobile/src/components/chat-message.tsx) |
| History is untrusted | The phone holds the conversation and sends all of it each time. The server keeps only user and assistant text from it: no client-supplied system messages or tool results, last 20 messages | [`server/src/ai/history.ts`](server/src/ai/history.ts) |
| Never an empty reply | If a run ends with no text (step limit, or a reply cut off at the output cap), the server adds a fallback sentence to the stream | `withFallbackText` in [`server/src/routes/chat.ts`](server/src/routes/chat.ts) |
| Errors have two shapes | Before the first chunk: ordinary 400 or 503 JSON. After it: an `error` chunk with one fixed sentence, never the provider's raw error | same file, and [`apps/mobile/src/lib/chat-error.ts`](apps/mobile/src/lib/chat-error.ts) |

### Known limits in M4

- **One narrow tool.** Questions that need totals across categories ("which category did I spend most on?") were declined with "I can only total one category at a time". (Resolved in P1 by `query_transactions`; see [The tools](#the-tools-p1).)
- **The conversation is not saved.** It lives in the screen's memory and is gone when the app restarts. The server stores nothing.
- **The model sees the last 20 messages.** Older ones are dropped from what it is sent, though they stay on screen.
- **Answers are short on purpose.** The prompt asks for one or two plain-text sentences.
- **Tested by hand on one device.** The server side has unit tests (30, with a scripted mock model). The app has no automated tests; it was checked on an arm64 Android 15 emulator in Expo Go. iOS, web and a 32-bit Android phone are untested.
- **Prompt rules are not measured yet.** At M4 the plain-text, display-name and one-category rules had held on a handful of runs. Since then every question in the [question bank](evals/questions.md) has been run by hand; M5's evals will run them automatically.

What went wrong while building this, and what changed: [`docs/findings.md`](docs/findings.md).

## The tools (P1)

P1 is the first extension: "Can I afford this?". All ten steps are built: the tools, the prompt, the answer-only last step, the rows under the answer and the follow-up chips. It has been checked on the Android emulator, not yet on a physical phone.

The model can call four tools. Each is plain code with unit tests, and each is on the allowlist in [`server/src/ai/tools.ts`](server/src/ai/tools.ts).

| Tool | Arguments | What code returns | Example question |
|---|---|---|---|
| `query_transactions` | filters, `groupBy`, `measure`, `order`, `limit` | Totals, counts, a ranking or the rows, plus the filters that were applied | "Which category did I spend most on?" |
| `get_balance` | none | The balance and the date it is from | "How much money do I have?" |
| `get_upcoming_bills` | none | The recurring bills due before the next payday, each with its due date, and their total | "What bills are due before payday?" |
| `check_affordability` | the price in naira | A verdict (`canAfford`), the balance, the bills before payday, and what is left or the shortfall | "Can I buy ₦85k shoes before payday?" |

Code: [`server/src/tools/query.ts`](server/src/tools/query.ts) and [`server/src/tools/account.ts`](server/src/tools/account.ts). The account data is [`fixtures/account.json`](fixtures/account.json).

### `query_transactions`

One tool for every question about transactions. Its settings are the table in [The design rule for tools](#the-design-rule-for-tools): filters (dates, category, merchant, minimum amount, direction), `groupBy`, a measure and a sort order. A few questions, and the settings the model picks for them:

| Question | Settings | Real answer |
|---|---|---|
| How much did I spend in October? | dates only, `measure: sum` | ₦354,338.00 across 16 transactions |
| Which month did I spend the most? | `groupBy: month`, `limit: 1` | October 2026, ₦354,338.00 |
| What's my smallest spending category? | `groupBy: category`, `order: asc`, `limit: 1` | Fees & charges, ₦150.00 |
| How many Bolt rides have I taken? | `merchant: Bolt`, `measure: count` | 2 |
| How much was I paid in October? | `direction: credit` | ₦650,000.00 |
| How much did I save in October? | `measure: net` | ₦650,000.00 in, ₦354,338.00 out, ₦295,662.00 left |

Things to know about it:

- **`order`** is `desc` (biggest first, the default) or `asc`. Rank 1 is the top of whichever order was asked for.
- **`net`** counts both directions and returns money in, money out, the difference and `netIs`, a word for which side is bigger. The model neither subtracts nor compares.
- **Every setting is an enum, a validated date or a bounded number.** The tool is general, but there is no query language for a model, or text planted in a memo, to abuse.
- **The result says what it did.** `applied` echoes the filters with defaults filled in, and `coverage` says which dates the data covers and whether the period asked for is outside them, so "no data" is never reported as "nothing spent" ([F16](docs/findings.md)).

### The account tools

- **"Today" comes from the server**, never from the model or the user. The tools take no date argument.
- **Payday and bills are rules, not dates:** a day of the month (1 to 28) in the fixture, projected forward from today.
- **`check_affordability` does the whole sum:** balance, minus bills due before payday, minus the price. The verdict is a boolean computed in code; the model reports it.
- **Every affordability answer ends with a fixed sentence:** "This counts your known recurring bills, not day-to-day spending before payday."
- **No advice.** The assistant says whether a purchase fits, not whether to make it.

### What the model is sent, and what code keeps

A tool's real output goes to the step log and the app. The model is sent a cut-down copy (`toModelOutput` in [`server/src/ai/tools.ts`](server/src/ai/tools.ts)), because what the model can see, it will use:

| Left out or changed for the model | Why |
|---|---|
| Every amount in kobo | The model once quoted a kobo figure as naira ([F13](docs/findings.md)) |
| The largest transaction, unless that was the question | It was being added to answers nobody asked it for |
| The plain total, for a `net` query | Income plus spending is a real number that means nothing |
| "approximately" is put in front of a bills total that includes estimates | A rule to add the word was followed only some of the time ([F21](docs/findings.md)) |
| Two of the three "what is left" figures in an affordability result | The model put the wrong one in a sentence |

### In the prompt

Dates the model would otherwise work out are computed in code and stated: this month, last month, yesterday, the last 7, 14, 30 and 90 days, this week, last week and this year (`monthRange` and `relativeRanges` in [`server/src/ai/chat.ts`](server/src/ai/chat.ts)).

### A price in another currency

"Can I afford $100 headphones?" was converted once in four runs: the model called `check_affordability` with 10,000 and answered "you can afford the headphones priced at ₦10,000.00". The app has no exchange rate, so that figure was invented.

The tool cannot catch this: by the time it runs it holds one number. Only the user's message says "$". So the server reads the message, in code, before the model is called ([`server/src/ai/price-currency.ts`](server/src/ai/price-currency.ts)).

| When the price under discussion is in a foreign currency | Where |
|---|---|
| `check_affordability` is left out of that request's tools, so it cannot be called with an invented figure | `buildLoopSettings` in [`server/src/ai/chat.ts`](server/src/ai/chat.ts) |
| A short note is added to the instructions for that request only: do not convert, ask for the price in naira | `foreignPriceNote` |
| The request is marked in the server log | [`server/src/routes/chat.ts`](server/src/routes/chat.ts) |

"Under discussion" means the newest of the user's last four messages that mentions a price. A naira amount in the same or a later message switches the guard off, and a currency word with no amount ("what's the dollar rate?") is not a price.

Measured on the real model on 1 December 2026: 170 runs of five dollar and pound questions (a plain one, the price in words, pounds, the price as a follow-up, and a message that also asks about food). None called `check_affordability` and none gave a verdict; all asked for the price in naira. The guard did not fire on any other question in three full runs of the bank.

Its limits: it is pattern matching over a fixed list of eleven currencies, so an unlisted currency or an unusual way of writing a price is not caught. For those, the model is on its own, as it was before.

### The step limit and the last step

A question may use up to 5 model requests (it was 3 with one tool). Most take 2: one to call a tool, one to answer.

| What happens | How | Where |
|---|---|---|
| The last step is answer-only | Before the fifth request the server switches tool calling off (`toolChoice: none`) and adds a note to the instructions: answer from the results you already have | `prepareStep` in [`server/src/ai/chat.ts`](server/src/ai/chat.ts) |
| The last step's text is checked before it is shown | In code: a closing sentence that promises another lookup ("Now I will check...") is cut off, then the text must quote at least one amount from every lookup that was made. If a lookup is missing, the model's text is dropped and the server writes one fixed sentence per lookup from the tool results | [`server/src/ai/last-step.ts`](server/src/ai/last-step.ts); `withLastStepCheck` in [`server/src/routes/chat.ts`](server/src/routes/chat.ts) |
| The answer is marked as possibly incomplete | The server, not the model, adds one fixed sentence to any answer written on the last step | `LAST_STEP_NOTICE` in [`server/src/ai/chat.ts`](server/src/ai/chat.ts) |
| A model that calls a tool anyway gets no further | The SDK rejects the call; the user gets the fallback sentence as ordinary text, not an error | `withFallbackText` in [`server/src/routes/chat.ts`](server/src/routes/chat.ts) |
| Text written before a tool call is not part of the answer | Per step, text is held until the step shows whether a tool call follows it; if one does, the text is dropped | `withoutTextBeforeToolCalls`, same file |

Why the last step is answer-only: before this, a run that spent every step on lookups ended with "I couldn't work that out", after the user had waited through all of them. Now the model must write the best answer it can from what it found.

A real run, asked for six figures one at a time: four lookups ran, and the fifth step answered with the four it had. The server's notice is the last two sentences:

```text
... Food spending in October totaled ₦18,500.00, transport spending in October totaled ₦28,400.00.
I reached the limit of lookups for one question, so this may be incomplete. Ask me about anything
missing as a separate question.
```

Why the server writes the notice: the note to the model also asks it to say what it could not check. On the first real runs it did not. It gave four of six figures and stopped, and it named the highest of five weeks after checking four. The server knows for certain that the limit was reached, so the server says it.

Why the last step's text is checked: asked for six lookups "one at a time", the model sometimes used the last step to carry on with its plan in words. In 5 of 15 runs the whole reply was "Now I will check your groceries spending in October.", after four lookups whose results the user never saw. The server holds those results, so it can tell whether the text reports them, and it can write them out itself when the text does not:

```text
Here is what I looked up. Your balance is ₦811,516.00 as of 26 November 2026. Your bills due from
1 December 2026 to payday on 1 January 2027 total approximately ₦56,186.00 across 4 bills. Food &
dining, 1 October 2026 to 31 October 2026: ₦18,500.00 across 3 transactions. Transport, 1 October
2026 to 31 October 2026: ₦28,400.00 across 2 transactions. I reached the limit of lookups for one
question, so this may be incomplete. Ask me about anything missing as a separate question.
```

The cost of that check: text written on the last step is held until the step ends, so it appears all at once. Only a question that used every lookup step gets there.

The cost of holding text: an answer that needs no tool (a decline, or "what is the price?") now appears all at once when its step ends, instead of word by word. An answer that follows a lookup still streams.

### Under the answer: rows, the period and follow-up chips

![An answer about food spending in October, with one line saying what was looked up and for which period, the three transactions behind the total, and three follow-up chips](docs/media/chat-rows-chips.png)

Android emulator, real model. (The [recording at the top](#spending-assistant) shows the same things in motion.) Three things appear under the answer bubble, and none of them is text the model wrote.

| What | Where it comes from | Why |
|---|---|---|
| One line: what was looked up, the period, how many transactions | `applied` and `overall` in the tool result, which the server streams to the app with the answer | The model's sentence can keep the user's words ("fuel", "the last two weeks"). This line shows what the server actually used ("Transport", "18 November 2026 to 1 December 2026") |
| The transactions behind a total (three shown, the rest one tap away) | `transactions` in the same result | The evidence for the figure, with no extra model text and no extra tokens |
| For a bills answer: the window that was counted | `period` on the bills result, measured from the server's date | A user who typed "today is 15 December" can see the server counted from its own date |
| Up to three follow-up chips | A second model call, then server checks | See below |

The app checks each of these with a shared Zod schema before drawing it ([`packages/shared/src/chat.ts`](packages/shared/src/chat.ts)); a server test parses real tool results with the same schemas, so a renamed field fails a test before it empties the screen. Code: [`answer-evidence.tsx`](apps/mobile/src/components/answer-evidence.tsx).

**The follow-up chips.** The model does not write the questions. It picks from a fixed catalog of seven kinds and fills in a month and a category, each from a closed list; server code writes the text ([`server/src/ai/follow-ups.ts`](server/src/ai/follow-ups.ts)).

```text
model:   { "kind": "spending_in_month", "month": "2026-11", "category": "food_dining" }
server:  "How much did I spend on Food & dining in November 2026?"
```

| Check, in code | Example of what it drops |
|---|---|
| The reply must fit the schema (kinds, months and categories are enums) | A kind that is not in the catalog; a month there is no data for |
| The lookup the question leads to is run, and must find something | "How much did I spend on Health in November 2026?" (nothing matches) |
| Not something the user has asked in this conversation, and not what this turn just looked up | "What bills are due before payday?" under a bills answer |
| At most three, no repeats | |

Why a catalog and not a free sentence: every chip can be checked, no model wording reaches a button, and each template is a question shape the question bank already tests. The price is plainer chips, and nothing outside the catalog is ever offered (for example, no affordability follow-up, because that needs a price).

The chips reach the app as one extra chunk at the end of the stream (`data-follow-ups`), which `useChat` turns into a part on the message. They show under the newest answer only. No second call is made when the answer used no lookup, failed, or came from the answer-only last step.

**What the second call costs**, measured over the 78 questions of the bank on 1 December 2026 (`gpt-4o-mini`; 73 second calls):

| | Answer (with a lookup) | Follow-up call |
|---|---|---|
| Input tokens, mean | 7,824 | 547 |
| Output tokens, mean | 110 | 59 |
| Cost at $0.15 / $0.60 per million tokens | about $0.00124 | about $0.00012 (roughly 10% more per answer) |
| Time | 4.6 s median | 2.1 s median |

The time mattered more than the money. The request stays open until the chips are ready, and in the first version the second call started when the answer finished: Send was blocked for 2.2 seconds after every answer. The call does not need the answer, only the question and the lookups, so it now starts when the first tool result comes back and runs while the model writes the answer.

| When the second call starts | How long the finished answer waits for it (median / 90th percentile) |
|---|---|
| When the answer has finished | 2.2 s / 2.5 s |
| When the answer's first words arrive | 1.0 s / 1.6 s |
| When the tool result comes back (built) | 0.05 s / 0.6 s |

The cost of starting early: when the model's next step is another lookup, the call that was started is out of date and is abandoned, still paid for. That happened 6 times in the run, all in the two questions written to reach the step limit. Every request logs its second call's tokens, its duration and how long it held the stream.

### What a request costs

Every chat request logs what it used and what that cost, per model call and in total. A real request (2 December 2026, the second question of a conversation):

```text
[chat 3d810fd7] step 1 (tool-calls) 3613 in (2816 cached) / 66 out tokens
[chat 3d810fd7] step 2 (stop) 3864 in (3584 cached) / 39 out tokens
[chat 3d810fd7] done: 2 step(s), 1 tool call(s), 7477 in (6400 cached) / 105 out tokens, $0.00070, 7496 ms
[chat 3d810fd7] follow-ups: kept 3 of 3 proposed, 563 in (0 cached) / 62 out tokens, $0.00012, call 3147 ms, held the stream 0 ms
[chat 3d810fd7] cost: $0.00083 for this request (answer $0.00070 + follow-ups $0.00012)
```

| What | How | Where |
|---|---|---|
| Dollars from tokens | A price table per model: input, cached input and output, per million tokens. A model with no row logs "cost unknown", never a guess | [`server/src/ai/cost.ts`](server/src/ai/cost.ts) |
| Cached tokens | The provider reports how many input tokens it read from its prompt cache; that count is kept with the usage and billed at the cached price | `toChatUsage`, same file; `cachedInputTokens` in [`packages/shared/src/chat.ts`](packages/shared/src/chat.ts) |
| A cache key on every request | One fixed key is sent with each model call of the answer loop, so related requests reach the machine that holds the cached prompt | `PROMPT_CACHE_KEY` in [`server/src/ai/chat.ts`](server/src/ai/chat.ts) |
| One total per request | The answer, the follow-up call and any abandoned follow-up calls are added into one `cost:` line | `logCost` in [`server/src/routes/chat.ts`](server/src/routes/chat.ts) |

**Input is nearly all of the cost.** The instructions and the four tool descriptions are about 3,500 tokens and are sent on every model call, so an answer with one lookup sends about 7,500 input tokens to get about 100 back.

**The prompt cache did nothing until a key was sent.** The provider charges half price for the start of a prompt it has processed recently. The first time the cached count was logged it was 0 on every request ([finding F27](docs/findings.md#f27-the-prompt-cache-did-nothing-until-a-cache-key-was-sent)). A probe sent the same 1,967-token prompt four times, with and without a key:

| Request | Cached tokens on calls 1 to 4 |
|---|---|
| No cache key (how the app was) | 0, 0, 0, 0 |
| A fixed cache key | 0, 1,792, 1,792, 1,792 |

The cached prompt lives on one machine, and for this model the key is what routes a request to it. The first call writes the cache, which is why it is always 0.

Before and after, on real requests. "Before" is the same tokens at the full input price, which is what was being paid:

| Workload | Input cached | Cost before | Cost after | Saving |
|---|---|---|---|---|
| A six-question conversation, one question at a time | 69% | $0.0073 | $0.0051 | 30% |
| The question bank twice (176 requests, four at a time) | 92% | $0.2161 | $0.1289 | 40% |
| Per request, in the bank runs | | $0.00123 | $0.00073 | |

The model is sent exactly the same prompt, so answers do not change: both bank runs passed 80 of 80.

Where the cache still misses:

- **The first request after a quiet spell.** An entry lasts about 5 to 10 minutes without use.
- **A price in a foreign currency.** The [currency guard](#a-price-in-another-currency) removes one tool for that request. Tool descriptions are at the start of the prompt, so the prefix no longer matches and nothing is cached.
- **The follow-up call.** Its prompt is about 560 tokens and showed 0 cached on every call. A short prompt is not cached at all; the provider's docs put the minimum at about 1,024 tokens and say it varies by model and settings.

The dollar figure is an estimate from the price table (checked 2 December 2026). The provider's billing page is the true figure.

### Known limits in P1 so far

- **The "may be incomplete" notice is blunt.** It appears on every answer written on the fifth step, including one that happened to be complete, and it does not say which part is missing.
- **Text before a tool call is only caught in a step with no lookup before it.** In a later step it has already been sent by the time the tool call appears. A prompt rule asks the model not to write any.
- **The model's sentence can still keep the user's words.** "How much did I spend in the last two weeks?" gets the right amount, and the sentence does not give the dates in any of four runs. The line under the answer does, which is how that question now passes.
- **Two questions fail some of the time, with nothing changed between runs.** The [question bank](evals/questions.md) was first run seven times against the real model on 1 December 2026, and four questions failed in some runs. Two are now fixed in code: "$100 headphones" treated as ₦10,000 ([the currency guard](#a-price-in-another-currency)) and a non-answer on the last step ([the last-step check](#the-step-limit-and-the-last-step)). Two are open: a Transport total called "fuel" (2 of 7 then, 2 of 10 on 2 December) and a bills total left out (1 of 7). On 2 December, ten runs of the 80 questions passed 80, 79, 80, 80, 80, 79, 80, 80, 79, 80; the third miss was an affordability answer that wrote its amounts without the kobo ("₦44,670"), seen once. One run alone hides most of this. Measuring it as a rate is M5's job.
- **The bank's expected answers are tied to the date they were written on,** 1 December 2026. Asked on another day, a correct answer fails the check. An eval run fixes the date with `SERVER_TODAY` ([how](evals/README.md#pinning-the-date)); the ten runs above, made before that setting existed, had the clock set back from outside the code.
- **The last-step check trims by pattern.** Cutting a closing "Now I will check..." matches a short list of English phrases; a promise worded another way stays. The part that guarantees every lookup is reported does not depend on wording.
- **The chips are plain and repeat themselves.** "What did I spend the most on in October 2026?" was offered under 31 of the 66 answers that got chips in the last run. They are always answerable; they are not always the most interesting next question.
- **Cost is logged, not limited.** There is no budget, alert or per-user limit, and the log is the only place the figure goes. An abandoned follow-up call that has not returned when the request ends is left out of the total, and the line says so.
- **The follow-up call is not on `POST /chat`**, the non-streaming route, only on the stream the app uses.
- **Hand labels.** The tools sum the categories written in the fixture, not model predictions (see [M5b](#connecting-categorisation-to-the-app-m5b)).

## Editing the fixtures

`fixtures/transactions.json` and `fixtures/account.json` describe one account, so they have to agree. **The rule: after editing either file, run `pnpm validate:fixtures`.** If the balance is out of step it fails and prints the figure the transactions give.

| If you change… | Then also… | Checked? |
|---|---|---|
| Add, remove or re-price a transaction dated after 1 November (the last row with `balanceAfterKobo`) | Update `balanceKobo` in `account.json` | Yes |
| Add a transaction that becomes the new last row | Update `balanceAsOf` to that row's date, and the balance | Yes |
| Change `balanceKobo` by hand | Change the transactions that explain it | Yes |
| Edit an October transaction (before that 1 November row) | Nothing in `account.json`; strictly, the 1 November `balanceAfterKobo` should move too | No: the check replays from that row onwards |
| Change a DSTV, Netflix, Spotify or MTN row, or the salary's day or amount | Update the matching bill or the payday rule in `account.json` by hand | No |

How the check works: it takes the last transaction that states a balance, replays every later transaction (credits added, debits subtracted), and compares the result with `balanceKobo`.

Why the last row is not checked: bills and payday are declared rules, copied from the transactions by hand. Detecting recurring charges from history is P4's job, so until then a changed subscription leaves `account.json` quietly out of date.

Why two files: a real bank stores the balance as its own fact and does not derive it from a transaction list in the app. The check is there because two files describing one account drift, and a wrong balance would make every "can I afford this?" answer wrong while still looking plausible.

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev:server` | Start the server with reload |
| `pnpm dev:mobile` | Start Expo |
| `pnpm build:android` | Build and install a development build on a connected Android device or emulator |
| `pnpm lint` | ESLint for server, shared and the app |
| `pnpm test` | Unit tests for the spending tool, the tool loop, the history rules, `POST /chat` and `POST /chat/stream` (scripted mock model, no API key needed) |
| `pnpm typecheck` | `tsc --noEmit` in every package |
| `pnpm validate:fixtures` | Check both fixtures against the shared Zod schemas, and that the account balance agrees with the transactions (see [Editing the fixtures](#editing-the-fixtures)) |
| `pnpm validate:questions` | Check the question bank ([`evals/questions.json`](evals/questions.json)) and print how many questions pass, are flagged or have not been run, by category. Also rewrites the readable copy, [`evals/questions.md`](evals/questions.md), when the JSON has changed. Does not call the model |
| `pnpm questions:md` | The same command as `validate:questions`, under a second name |
| `pnpm docs:check` | Check [`docs/codebase-map.html`](docs/codebase-map.html) against the repo: every file path, every function tied to a file, every `pnpm` command and the question and transaction counts it quotes. Fails with a list of what drifted. Does not check the prose, and calls no model |
| `pnpm categorise:fixtures` | Categorise every fixture with the model and print predicted vs labelled category and the agreement % (needs `OPENAI_API_KEY`; one model call per fixture) |
| `pnpm --filter server openai:categorise [txn_id]` | Learning script: the same categorise call made with the raw `openai` package, with comments mapping each part to the AI SDK |
| `pnpm --filter server openai:tool-call ["question"]` | Learning script: the M3 tool loop written by hand with the raw `openai` package, printing the JSON sent and received at each step (needs `OPENAI_API_KEY`) |
| `pnpm --filter server langchain:tool-call ["question"]` | Learning script: the same tool loop made with LangChain (`tool()`, `bindTools`, `ToolMessage`), with the same numbered comments as the raw `openai` one (needs `OPENAI_API_KEY`) |
| `pnpm --filter server openai:stream ["question"]` | Learning script: the M4 streaming loop written by hand with the raw `openai` package (`stream: true`), printing each event with the time it arrived (needs `OPENAI_API_KEY`) |
| `pnpm --filter server langchain:stream ["question"]` | Learning script: the same streaming loop made with LangChain (`.stream()`, `AIMessageChunk`, `concat`), with the same numbered comments as the raw `openai` one (needs `OPENAI_API_KEY`) |
| `pnpm --filter server langchain:categorise [txn_id]` | Learning script: the same call made with LangChain (`@langchain/openai`), with the same numbered comments as the raw `openai` one |

## Roadmap

| Milestone | What |
|---|---|
| M1 | Repo, Expo app, server with a health endpoint, fixtures |
| M2 | First structured-output call: `POST /categorise`, validated with Zod |
| M3 | A tool call: `get_spending` computed in code, with an allowlist and a step limit, behind `POST /chat` |
| M4 | Streaming chat UI on the phone, with tool status |
| **P1** | (built; not yet on a physical phone) "Can I afford this?": a multi-tool question such as "Can I buy ₦85k shoes before payday?". **Built:** `get_balance`, `get_upcoming_bills` and `check_affordability` (the afford calculation in code) on the allowlist, and `query_transactions`, a parameterised query (filters, `groupBy`, measure including `net`, sort order, top N) that replaced `get_spending`, so questions such as "biggest category" or "top merchant" are answered in code ([what was built](#the-tools-p1), [why](docs/tool-design.md)). The filters include direction (`debit` by default, or `credit`), so the same tool answers income questions such as "how much was I paid in October?". A step limit of 5 with an answer-only last step: tools are switched off for it and the model must write the best answer it can from what it has, instead of the run ending with a fallback sentence (Q4 in [`docs/tool-design.md`](docs/tool-design.md)). In the app, what was looked up, the period and the transactions behind a total are shown under the answer, drawn from the tool result and not written by the model. Suggested follow-ups as tappable chips: after an answer a second, small model call picks up to three next questions from a fixed catalog, server code writes the text and drops any that the tools would answer with "nothing matched", and tapping one sends it as the next message ([Under the answer](#under-the-answer-rows-the-period-and-follow-up-chips); Q5 in [`docs/tool-design.md`](docs/tool-design.md)). An extension pulled forward (decided November 2026) so the new tools are written once against the streaming route and the M5 evals cover multi-tool questions from the start |
| M5 | Eval suite v1: 10 promptfoo cases |
| M5b | Model categories in the app: categorise on import, store, review chips. See [Connecting categorisation to the app](#connecting-categorisation-to-the-app-m5b) |
| M6 | 20 cases, guardrails (prompt injection, out-of-data), Python re-run script |
| M7 | Evals in GitHub Actions, failing below a threshold |
| *Optional, with M8* | Tracing with Langfuse (AI SDK telemetry): see every step of a multi-step call in one place, and save real requests that look wrong as new eval cases. Moved here from "after M3" (decided November 2026) and kept here (reviewed 2 December 2026): the step log has been enough to debug multi-tool answers, and the cost log now covers cost per request ([What a request costs](#what-a-request-costs)), so traces are no longer needed for the M8 cost write-up. The earlier option is M6, where the suite grows to 20 cases: pull it in there if finding new cases from the log gets slow. Not M5, which already introduces promptfoo. Why, and how it compares with other tools: [`evals/README.md`](evals/README.md#tools-why-promptfoo-and-where-langfuse-fits) |
| M8 | Full README, failure cases, cost per query, 60-second demo |

### Connecting categorisation to the app (M5b)

**Today there is a gap.** `POST /categorise` works, but nothing in the app uses its answers. The transactions list shows the hand labels from `fixtures/transactions.json` (all 32 have one), and the chat tools sum those same labels. The endpoint's jobs until M5b are M2's learning goal (the first structured-output call) and being the target of the M5 evals.

**How it works once connected.** In a real spending app the user never asks for categorisation; it runs in the background:

1. New transactions arrive uncategorised (from a bank connection or SMS alerts; here, the fixtures with their labels ignored).
2. The server categorises each one **once**, on import, with `categoriseTransaction()`, and stores the category with the M5 uncertainty flag.
3. `GET /transactions` returns the stored categories, and the chat tools sum them in code.
4. When the model was unsure (the [`txn_015` case](evals/README.md#decisions-november-2026)), the app shows review chips such as *Fuel (transport) · Cooking gas (utilities)*. The user's tap overwrites the stored category and is remembered for that merchant.

**Why not other ways:**

| Who triggers it | When | Verdict |
|---|---|---|
| Server, on import | Once per transaction | **Chosen.** Cheap, stable, realistic |
| App calls `/categorise` | On mount or with a button | No. 32 paid calls on every launch, slower, and an ambiguous transaction like `txn_015` can change category between launches. The phone shouldn't drive AI work. |
| Chat model calls it as a tool | During a question | No. Totals must come from stored, reviewed categories, not a fresh guess mid-answer |

**Why after M5, not in M3:**

- **M3 keeps the hand labels.** The totals are deterministic, so M3 only teaches tool calling: a wrong number is the tool's fault, not a categorisation flip.
- **M5 adds the uncertainty flag.** Without it you would store guesses with no way to mark the unsure ones for review.
- After M5b the fixture labels are only the ground truth for evals, which is what they're for.

**Decided (November 2026):** M2 stays closed as the endpoint plus scripts. The PRD's "categories from the model" in the list (U1) and the "Categorise" action (5.1), first planned for M2, move here to M5b, built as the full pipeline instead of a button.

**How P2 relates to M5b.** P2, bank-alert ingestion (extension, after M8), is a different layer of the same pipeline:

| | P2: the parser | M5b: the store + review chips |
|---|---|---|
| Question it answers | "Turn this messy alert email into a transaction" | "This transaction exists. Categorise it once, keep it, let the user fix it" |
| AI call | **New** structured-output endpoint: alert text → `Transaction` (amount, date, direction, narration, merchant) | **Existing** `categoriseTransaction()` from M2 |
| Eval cases | Parsing: the right amount, date and direction from each alert format | Categorisation and ambiguity: the right category, unsure cases flagged |

- **M5b comes first.** P2's "auto-categorised" step is M5b's categorise-on-import, and P2's de-duplication needs somewhere that keeps imported transactions, which is M5b's store.
- With M5b in place, P2 is only a new source (email alerts instead of the fixtures) plus a parser. Its transactions land in the same store and get the uncertainty flag and review chips for free. An ambiguous TotalEnergies alert gets the same *Fuel · Cooking gas* chips as `txn_015`.
- If P2 were pulled forward before M5b, it would have to build the store itself.

## Findings log

[`docs/findings.md`](docs/findings.md) records what went wrong while building this, why, and what changed: a reply cut off at the token cap, an answer about "overall" spending worked out from two categories, a chat screen stuck on "Thinking…", and more. Each entry ends with the lesson and the eval case it should become. It is updated in every milestone, and the M8 failure-cases section will be written from it.

## Later

- [`evals/`](evals/README.md): promptfoo cases (M5), then a Python re-run script (M6) and a CI gate (M7).
- [`services/`](services/README.md): a Python FastAPI + Postgres backend, after M8.

## Renaming the app

The placeholder name lives in: root `package.json` (`name`), `apps/mobile/app.json` (`name`, `slug`, `scheme`, Android `package`, iOS `bundleIdentifier`), the `@spending-assistant/shared` package name and its imports, and this README's title.
