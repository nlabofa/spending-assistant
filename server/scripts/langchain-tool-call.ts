/**
 * The tool loop from src/ai/chat.ts, made with LangChain (`@langchain/openai`)
 * instead of the AI SDK.
 *
 *   pnpm --filter server langchain:tool-call
 *   pnpm --filter server langchain:tool-call "Compare my transport spending in October and November"
 *
 * A learning script: nothing imports it and the app never uses it. Read it next
 * to src/ai/chat.ts and scripts/raw-openai-tool-call.ts. The numbered comments
 * use the same numbers as the raw script, so you can compare one step across
 * all three:
 *
 *   1. describes each tool to the model as JSON Schema     (tools: { get_spending: tool(...) })
 *   2. sends the conversation and reads the reply          (one "step")
 *   3. finds the tool calls in the reply                   (step.toolCalls)
 *   4. looks the tool up by name                           (NoSuchToolError)
 *   5. JSON.parses and validates the arguments             (InvalidToolInputError)
 *   6. runs our function                                   (execute)
 *   7. appends the call and its result to the conversation (the "tool" message)
 *   8. goes round again, up to a limit                     (stopWhen: isStepCount(n))
 *
 * Where LangChain sits between the other two: it does 1, 3, 5, 6 and the
 * message for 7 for us, like the AI SDK, but with a bare chat model it does NOT
 * do the loop (8). We write that by hand here, as in the raw script. LangChain's
 * ready-made loop is a separate layer: `createAgent` in the `langchain` package,
 * built on LangGraph. That is the equivalent of `stopWhen`, and it is not
 * installed in this repo.
 *
 * FROZEN AT M3: this script uses the first tool, get_spending, and its own
 * prompt from scripts/m3-prompt.ts, not the app's. It shows how the loop
 * works, not how the app answers today. See m3-prompt.ts for why.
 */
import {
  type AIMessage,
  type BaseMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from '@langchain/core/messages';
import { tool } from '@langchain/core/tools';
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

// Same model settings as answerQuestion(), in LangChain's spellings. See
// scripts/langchain-categorise.ts for what each option does.
const model = new ChatOpenAI({
  model: MODEL_ID,
  apiKey: env.OPENAI_API_KEY,
  temperature: 0,
  maxTokens: 400,
  useResponsesApi: true,
  maxRetries: 2,
});

// [1] + [5] + [6] AI SDK: tool({ description, inputSchema, execute }) in src/ai/tools.ts.
// LangChain's tool() takes the same three things in a different order: the
// function first, then { name, description, schema }. The same Zod schema is
// reused, so the model sees the same arguments as in the other two versions.
const getSpendingTool = tool(
  // [6] AI SDK: execute(). Runs only after LangChain has validated `input`
  // against the schema [5]. A tool's result must be text for the model, so we
  // return JSON; the AI SDK does this stringify for us.
  (input) => JSON.stringify(getSpending(transactions, input)),
  {
    name: 'get_spending',
    description:
      "Returns the user's total spending (debits only) in one category between two dates, both inclusive. " +
      'Use it for any question about how much was spent. Never estimate or add up amounts yourself.',
    schema: GetSpendingInputSchema,
  },
);

// [4] Our allowlist, as a lookup by name. LangChain has no allowlist concept:
// the model can use whatever you bind. So "what we bind" is the list.
const toolsByName = new Map<string, typeof getSpendingTool>([[getSpendingTool.name, getSpendingTool]]);

// [1] AI SDK: passing `tools` to generateText.
// bindTools returns a NEW model object that sends the tool descriptions with
// every request. It converts the Zod schema to JSON Schema for us (the raw
// script did that with z.toJSONSchema). strict: true is the same strict mode.
const modelWithTools = model.bindTools([getSpendingTool], { strict: true });

// The conversation. Same idea as the `input` array in the raw script, but each
// entry is a message object: SystemMessage, HumanMessage, AIMessage, ToolMessage.
const messages: BaseMessage[] = [
  new SystemMessage(buildM3Instructions(lagosDate(new Date()), range.from, range.to)),
  new HumanMessage(question),
];

const print = (title: string, value: unknown) => {
  console.log(`\n--- ${title} ---`);
  console.log(JSON.stringify(value, null, 2));
};

let inputTokens = 0;
let outputTokens = 0;
let answered = false;

try {
  // [8] AI SDK: stopWhen: isStepCount(M3_MAX_STEPS). A plain for loop again.
  for (let step = 1; step <= M3_MAX_STEPS; step += 1) {
    // [2] One step = one request. `.invoke` is the method every Runnable has.
    const reply: AIMessage = await modelWithTools.invoke(messages);

    inputTokens += reply.usage_metadata?.input_tokens ?? 0;
    outputTokens += reply.usage_metadata?.output_tokens ?? 0;

    // [3] AI SDK: step.toolCalls. LangChain has already found the tool calls in
    // the provider's reply and JSON.parsed their arguments: `tool_calls` is a
    // list of { name, args, id }, the same shape for every provider. (In the
    // raw script, `arguments` was still a string. If the JSON is malformed,
    // LangChain puts the call in `invalid_tool_calls` instead.)
    const calls = reply.tool_calls ?? [];
    print(
      `step ${step}: model reply (${reply.usage_metadata?.input_tokens ?? '?'} in / ${reply.usage_metadata?.output_tokens ?? '?'} out tokens)`,
      { text: reply.text, tool_calls: calls },
    );

    // [7a] The model's own reply goes back into the conversation first.
    messages.push(reply);

    if (calls.length === 0) {
      // No tool requested: the reply is the answer. AI SDK: finishReason "stop".
      console.log(`\n--- answer after ${step} step(s) ---`);
      console.log(reply.text);
      answered = true;
      break;
    }

    for (const call of calls) {
      // A ToolMessage must name the call it answers. `id` is the provider's
      // call id (`call_id` in the raw script).
      const callId = call.id ?? '';
      const selected = isAllowedToolName(call.name) ? toolsByName.get(call.name) : undefined;

      let result: ToolMessage;
      if (selected === undefined) {
        // [4] AI SDK: NoSuchToolError. Nothing runs; the model is told so.
        result = new ToolMessage({
          tool_call_id: callId,
          content: JSON.stringify({ error: `Tool "${call.name}" is not available` }),
        });
      } else {
        try {
          // [5] + [6] + [7b] Passing the whole tool call (not just its args) to
          // tool.invoke makes LangChain validate the arguments, run our
          // function, and wrap the result in a ToolMessage with the right id.
          result = (await selected.invoke(call)) as ToolMessage;
        } catch (error) {
          // [5] AI SDK: InvalidToolInputError. LangChain throws when the
          // arguments fail the schema (a ToolInputParsingException) or when our
          // function throws. The AI SDK turns both into an error result for the
          // model automatically; here we have to do it ourselves.
          result = new ToolMessage({
            tool_call_id: callId,
            content: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
          });
        }
      }

      // [7b] AI SDK: the "tool" message it appends for us.
      print(`step ${step}: our code ran ${call.name}; this ToolMessage is appended`, {
        tool_call_id: result.tool_call_id,
        content: result.content,
      });
      messages.push(result);
    }
  }

  if (!answered) {
    // AI SDK: finishReason "tool-calls" on the last step; hitStepLimit in chat.ts.
    console.log(`\n--- no answer: stopped at the limit of ${M3_MAX_STEPS} steps ---`);
  }

  console.log('\n--- usage, summed over all steps ---');
  console.log(`${inputTokens} input tokens, ${outputTokens} output tokens`);
} catch (error) {
  // AI SDK: APICallError. Same field check as scripts/langchain-categorise.ts.
  // Print the status only: the error body can echo request details.
  if (error instanceof Error && 'status' in error) {
    const code = 'lc_error_code' in error ? `, ${String(error.lc_error_code)}` : '';
    console.error(`\nOpenAI request failed (status ${String(error.status)}${code})`);
    process.exit(1);
  }
  throw error;
}
