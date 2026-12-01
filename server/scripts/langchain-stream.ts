/**
 * The streaming tool loop from src/ai/chat.ts (streamAnswer), made with
 * LangChain (`@langchain/openai`) instead of the AI SDK.
 *
 *   pnpm --filter server langchain:stream
 *   pnpm --filter server langchain:stream "Compare my transport spending in October and November"
 *
 * A learning script: nothing imports it and the app never uses it. Read it
 * after scripts/langchain-tool-call.ts (same tool, same loop) and next to
 * scripts/raw-openai-stream.ts. The numbered comments use the same numbers as
 * the raw streaming script:
 *
 *   1. asks the provider for a stream                    (streamText instead of generateText)
 *   2. reads the events one at a time                    (result.stream)
 *   3. sees a tool call begin, name first                (chunk: tool-input-start)
 *   4. collects the arguments, which arrive in pieces    (chunk: tool-input-delta)
 *   5. sees the tool call complete, then runs the tool   (chunks: tool-input-available, tool-output-available)
 *   6. passes text on piece by piece                     (chunk: text-delta)
 *   7. reads usage and how the step ended, at the end    (chunk: finish-step; onStepEnd)
 *   8. goes round again, up to a limit                   (stopWhen: isStepCount(n))
 *
 * Where LangChain sits: the raw script had a `switch` over OpenAI's event
 * names. LangChain hides those. Every chunk is the same kind of object, an
 * AIMessageChunk (a partial AIMessage), whatever the provider. You add the
 * chunks together and the sum is the finished AIMessage. So [3], [4] and [6]
 * are fields on a chunk, and [5] and [7] are fields on the sum.
 *
 * What LangChain does NOT give us is the other half of M4: the stream to the
 * phone. `toUIMessageStream` + `useChat` are AI SDK features; with LangChain
 * you would write that wire format yourself or use an adapter.
 *
 * FROZEN AT M3: this script uses the first tool, get_spending, and its own
 * prompt from scripts/m3-prompt.ts, not the app's. It shows how the loop
 * works, not how the app answers today. See m3-prompt.ts for why.
 */
import {
  type AIMessageChunk,
  type BaseMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
import { concat } from '@langchain/core/utils/stream';
import { ChatOpenAI } from '@langchain/openai';

import { dataRange, lagosDate } from '../src/ai/chat';
import { MODEL_ID } from '../src/ai/model';
import { loadTransactions } from '../src/data/transactions';
import { env } from '../src/env';
import { GetSpendingInputSchema, getSpending } from '../src/tools/spending';
import { buildM3Instructions, M3_MAX_STEPS } from './m3-prompt';

if (env.OPENAI_API_KEY === undefined) {
  console.error('OPENAI_API_KEY is not set. Add it to the repo-root .env, then run again.');
  process.exit(1);
}

// This script's own allowlist. The app's list (src/ai/tools.ts) moved on in P1
// to query_transactions; this script still teaches the loop with the simpler
// M3 tool, so it keeps a one-name list of its own.
const isAllowedToolName = (name: string) => name === 'get_spending';

const question = process.argv[2] ?? 'How much did I spend on food in October?';
const transactions = loadTransactions();
const range = dataRange(transactions);

// Model and tool exactly as in scripts/langchain-tool-call.ts. Nothing about
// them changes for streaming: the same object can .invoke() or .stream().
const model = new ChatOpenAI({
  model: MODEL_ID,
  apiKey: env.OPENAI_API_KEY,
  temperature: 0,
  maxTokens: 400,
  useResponsesApi: true,
  maxRetries: 2,
});

const getSpendingTool = tool((input) => JSON.stringify(getSpending(transactions, input)), {
  name: 'get_spending',
  description:
    "Returns the user's total spending (debits only) in one category between two dates, both inclusive. " +
    'Use it for any question about how much was spent. Never estimate or add up amounts yourself.',
  schema: GetSpendingInputSchema,
});

const toolsByName = new Map<string, typeof getSpendingTool>([[getSpendingTool.name, getSpendingTool]]);
const modelWithTools = model.bindTools([getSpendingTool], { strict: true });

const messages: BaseMessage[] = [
  new SystemMessage(buildM3Instructions(lagosDate(new Date()), range.from, range.to)),
  new HumanMessage(question),
];

console.log(`question: ${question}`);

let inputTokens = 0;
let outputTokens = 0;
let answered = false;

try {
  // [8] The same for loop as the tool-call script.
  for (let step = 1; step <= M3_MAX_STEPS; step += 1) {
    console.log(`\n--- step ${step}: request sent ---`);
    const startedAt = Date.now();
    const log = (line: string) => console.log(`+${String(Date.now() - startedAt).padStart(5)}ms  ${line}`);

    // [1] AI SDK: streamText(). In LangChain it is the method that changes:
    // `.stream(messages)` where the tool-call script had `.invoke(messages)`.
    // Every Runnable has both.
    const stream = await modelWithTools.stream(messages);

    // The sum of the chunks so far. After the last chunk it is the whole reply.
    let reply: AIMessageChunk | undefined;

    // [2] AI SDK: reading result.stream.
    for await (const chunk of stream) {
      // [3] + [4] AI SDK chunks: tool-input-start and tool-input-delta.
      // `tool_call_chunks` is the streaming form of `tool_calls`: `args` is a
      // FRAGMENT of a JSON string, and only the first fragment of a call has
      // the name and id. `index` says which call a fragment belongs to when
      // the model asks for several at once.
      for (const part of chunk.tool_call_chunks ?? []) {
        if (part.name !== undefined && part.name !== '') {
          log(`tool call begins: ${part.name} (id ${part.id ?? '?'})`);
        }
        if (part.args !== undefined && part.args !== '') {
          log(`  arguments fragment: ${JSON.stringify(part.args)}`);
        }
      }

      // [6] AI SDK chunk: text-delta. `chunk.text` is only this chunk's piece.
      if (chunk.text !== '') log(`text: ${JSON.stringify(chunk.text)}`);

      // Add this chunk to the running total. concat() joins text, and joins
      // the `args` fragments of tool call chunks that share an index. This one
      // line replaces the bookkeeping the raw script got from the final
      // `response.completed` event.
      reply = reply === undefined ? chunk : concat(reply, chunk);
    }

    if (reply === undefined) {
      console.log('\n--- no answer: the stream ended without any chunk ---');
      break;
    }

    // [5] AI SDK chunk: tool-input-available. On the summed message,
    // `tool_calls` is the fragments joined AND JSON.parsed: { name, args, id }.
    // (A call whose joined JSON does not parse lands in `invalid_tool_calls`.)
    const calls = reply.tool_calls ?? [];

    // [7] AI SDK chunk: finish-step. Usage arrives on the last chunk and ends
    // up on the sum.
    inputTokens += reply.usage_metadata?.input_tokens ?? 0;
    outputTokens += reply.usage_metadata?.output_tokens ?? 0;
    log(
      `step ends: ${calls.length} tool call(s), ` +
        `${reply.usage_metadata?.input_tokens ?? '?'} in / ${reply.usage_metadata?.output_tokens ?? '?'} out tokens`,
    );

    // From here on this is the tool-call script again ([7a], [4] to [7b] there).
    messages.push(reply);

    if (calls.length === 0) {
      console.log(`\n--- answer after ${step} step(s), put together from the text fragments ---`);
      console.log(reply.text);
      answered = true;
      break;
    }

    for (const call of calls) {
      const callId = call.id ?? '';
      const selected = isAllowedToolName(call.name) ? toolsByName.get(call.name) : undefined;

      let result: ToolMessage;
      if (selected === undefined) {
        result = new ToolMessage({
          tool_call_id: callId,
          content: JSON.stringify({ error: `Tool "${call.name}" is not available` }),
        });
      } else {
        try {
          // [5] AI SDK chunk: tool-output-available. Validate, run, wrap.
          result = (await selected.invoke(call)) as ToolMessage;
        } catch (error) {
          result = new ToolMessage({
            tool_call_id: callId,
            content: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
          });
        }
      }

      console.log(`our code ran ${call.name}: ${String(result.content)}`);
      messages.push(result);
    }
  }

  if (!answered) {
    console.log(`\n--- no answer: stopped at the limit of ${M3_MAX_STEPS} steps, or the stream broke ---`);
  }

  console.log('\n--- usage, summed over all steps ---');
  console.log(`${inputTokens} input tokens, ${outputTokens} output tokens`);
} catch (error) {
  // Same field check as the other LangChain scripts. Print the status only.
  if (error instanceof Error && 'status' in error) {
    const code = 'lc_error_code' in error ? `, ${String(error.lc_error_code)}` : '';
    console.error(`\nOpenAI request failed (status ${String(error.status)}${code})`);
    process.exit(1);
  }
  throw error;
}
