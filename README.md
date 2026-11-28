# spending-assistant

> **Work in progress: milestone M2 (first structured-output call).** The server can categorise a transaction; the app does not use it yet.
> The name is a placeholder and will change.

An AI spending assistant for Nigerian transactions. You ask a question in plain English ("How much did I spend on food in October?") in a React Native (Expo) app. A small TypeScript server uses an LLM to categorise transactions with structured output, calls tools that compute the real numbers in code, and streams the answer back to the phone. It runs on about 30 fake transactions in naira (₦).

This is a portfolio project, built one small milestone a week.

## Two rules that hold in every milestone

- **The API key is never in the app.** Only `server/` reads `OPENAI_API_KEY`, from a gitignored `.env`. The phone only knows the server's URL. Every `EXPO_PUBLIC_*` value is bundled into the app and is public, so nothing secret goes there.
- **Fake data only.** Every transaction, name, employer and masked account number in this repo is invented. There is no real bank or customer data here.

## What exists today (M2)

| Part | What it does |
|---|---|
| `apps/mobile` | Expo SDK 58 app (TypeScript, Expo Router). Transactions list with ₦ amounts and category chips; Chat tab is a placeholder that shows whether the server is reachable. |
| `server` | Express 5 + TypeScript. `GET /health`, `GET /transactions` and `POST /categorise`, which asks `gpt-4o-mini` for `{ category, merchant, confidence }` as structured output and validates the reply with Zod. Without `OPENAI_API_KEY` it returns 503 and everything else still works. |
| `packages/shared` | Zod schemas, TypeScript types and the category list, imported by both the app and the server. |
| `fixtures/transactions.json` | 32 fake NGN transactions, 1 Oct to 26 Nov 2026. |

## Architecture

```mermaid
flowchart LR
  subgraph Phone["Android phone / emulator"]
    A["Expo app (TS)<br/>Transactions screen<br/>Chat screen (useChat, M4)"]
  end

  subgraph Server["server/ (Node + TS + Express 5, holds the API key)"]
    H["GET /health (M1)"]
    T["GET /transactions (M1)"]
    C["POST /categorise (M2)"]
    CH["POST /chat (M3-M4)"]
    TL["Tools in code (M3)"]
  end

  F[("fixtures/transactions.json")]
  S["packages/shared<br/>Zod schemas, types, categories"]
  O["OpenAI API<br/>gpt-4o-mini"]
  E["evals/ (M5-M7)"]

  A -- "EXPO_PUBLIC_API_BASE_URL" --> H
  A --> T
  A -.-> CH
  CH -.-> TL
  TL -.-> F
  T --> F
  C -.-> O
  CH -.-> O
  E -.-> C
  E -.-> CH
  S --> A
  S --> Server
```

Solid lines exist now. Dotted lines arrive in later milestones.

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

The Transactions tab shows the list. The Chat tab shows **Server: connected** when the phone can reach the server.

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev:server` | Start the server with reload |
| `pnpm dev:mobile` | Start Expo |
| `pnpm build:android` | Build and install a development build on a connected Android device or emulator |
| `pnpm lint` | ESLint for server, shared and the app |
| `pnpm typecheck` | `tsc --noEmit` in every package |
| `pnpm validate:fixtures` | Check the fixture against the shared Zod schema |
| `pnpm categorise:fixtures` | Categorise every fixture with the model and print predicted vs labelled category and the agreement % (needs `OPENAI_API_KEY`; one model call per fixture) |
| `pnpm --filter server openai:categorise [txn_id]` | Learning script: the same categorise call made with the raw `openai` package, with comments mapping each part to the AI SDK |
| `pnpm --filter server langchain:categorise [txn_id]` | Learning script: the same call made with LangChain (`@langchain/openai`), with the same numbered comments as the raw `openai` one |

## Roadmap

| Milestone | What |
|---|---|
| M1 | Repo, Expo app, server with a health endpoint, fixtures |
| **M2** | First structured-output call: `POST /categorise`, validated with Zod (this) |
| M3 | A tool call: `get_spending` computed in code, with an allowlist and a step limit |
| *Optional, after M3* | Tracing with Langfuse (AI SDK telemetry): see every step of a multi-step call. Why, and how it compares with other tools: [`evals/README.md`](evals/README.md#tools-why-promptfoo-and-where-langfuse-fits) |
| M4 | Streaming chat UI on the phone, with tool status |
| M5 | Eval suite v1: 10 promptfoo cases |
| M6 | 20 cases, guardrails (prompt injection, out-of-data), Python re-run script |
| M7 | Evals in GitHub Actions, failing below a threshold |
| M8 | Full README, failure cases, cost per query, 60-second demo |

## Later

- [`evals/`](evals/README.md): promptfoo cases (M5), then a Python re-run script (M6) and a CI gate (M7).
- [`services/`](services/README.md): a Python FastAPI + Postgres backend, after M8.

## Renaming the app

The placeholder name lives in: root `package.json` (`name`), `apps/mobile/app.json` (`name`, `slug`, `scheme`, Android `package`, iOS `bundleIdentifier`), the `@spending-assistant/shared` package name and its imports, and this README's title.
