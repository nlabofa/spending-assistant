/**
 * The tool loop from src/ai/chat.ts, written by hand with the raw `openai`
 * package, printing the JSON that goes over the wire at every step.
 *
 *   pnpm --filter server openai:tool-call
 *   pnpm --filter server openai:tool-call "Compare my transport spending in October and November"
 *
 * A learning script: nothing imports it and the app never uses it. Read it next
 * to src/ai/chat.ts. Each numbered comment says which part of the AI SDK call
 * it replaces. What `generateText({ tools, stopWhen })` does for us:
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
 * The thing to notice in the output: the model never runs anything. Its reply
 * in step 1 is a small JSON item saying "please call get_spending with these
 * arguments". Everything between that and the next request is our code.
 *
 * FROZEN AT M3: this script uses the first tool, get_spending, and its own
 * prompt from scripts/m3-prompt.ts, not the app's. It shows how the loop
 * works, not how the app answers today. See m3-prompt.ts for why.
 */
import OpenAI from 'openai';
import { z } from 'zod';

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

const client = new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 2 });

// [1] AI SDK: the `tools` object built in src/ai/tools.ts.
// A tool goes over the wire as three pieces of text: a name, a description and
// a JSON Schema for the arguments. `execute` is NOT sent: the model has no way
// to see or run our code. (Chat Completions nests the same fields one level
// deeper: { type: 'function', function: { name, description, parameters } }.)
const tools: OpenAI.Responses.FunctionTool[] = [
  {
    type: 'function',
    name: 'get_spending',
    description:
      "Returns the user's total spending (debits only) in one category between two dates, both inclusive. " +
      'Use it for any question about how much was spent. Never estimate or add up amounts yourself.',
    // The same Zod schema the AI SDK tool uses, converted by hand. The
    // .refine() rule (from <= to) cannot be expressed in JSON Schema, so the
    // model is not told about it; it is still enforced in step [5].
    parameters: z.toJSONSchema(GetSpendingInputSchema) as Record<string, unknown>,
    // Constrain the arguments to the schema while the model generates them.
    strict: true,
  },
];

// The conversation. The model is stateless, so this array IS its memory: every
// request sends all of it again, and we append to it after every reply.
const input: OpenAI.Responses.ResponseInput = [
  { role: 'system', content: buildM3Instructions(lagosDate(new Date()), range.from, range.to) },
  { role: 'user', content: question },
];

const print = (title: string, value: unknown) => {
  console.log(`\n--- ${title} ---`);
  console.log(JSON.stringify(value, null, 2));
};

print('tools sent with every request (name + description + JSON Schema; no code)', tools);
print('conversation at the start (system prompt shortened here, sent in full)', [
  { role: 'system', content: '(the instructions from buildM3Instructions)' },
  input[1],
]);

let inputTokens = 0;
let outputTokens = 0;
let answered = false;

try {
  // [8] AI SDK: stopWhen: isStepCount(M3_MAX_STEPS). Here it is a plain for loop,
  // which is all a "tool loop" or "agent loop" is.
  for (let step = 1; step <= M3_MAX_STEPS; step += 1) {
    // [2] One step = one request. Same settings as answerQuestion().
    const response = await client.responses.create({
      model: MODEL_ID,
      input,
      tools,
      temperature: 0,
      max_output_tokens: 400,
    });

    inputTokens += response.usage?.input_tokens ?? 0;
    outputTokens += response.usage?.output_tokens ?? 0;

    // [3] AI SDK: step.toolCalls. The reply is a list of output items. A
    // `function_call` item is the model asking for a tool; a `message` item is
    // text for the user. Note `arguments` is a JSON *string*, not an object.
    print(
      `step ${step}: model reply (${response.usage?.input_tokens ?? '?'} in / ${response.usage?.output_tokens ?? '?'} out tokens)`,
      response.output,
    );

    // [7a] The model's own reply goes back into the conversation first, so the
    // next request shows it what it asked for. (The cast: the package types
    // output items and input items separately, though the API accepts these back.)
    input.push(...(response.output as OpenAI.Responses.ResponseInputItem[]));

    const calls = response.output.filter((item) => item.type === 'function_call');
    if (calls.length === 0) {
      // No tool requested: the reply is the answer. AI SDK: finishReason "stop".
      console.log(`\n--- answer after ${step} step(s) ---`);
      console.log(response.output_text);
      answered = true;
      break;
    }

    // A model may ask for several tools in one step ("parallel tool calls"),
    // e.g. October and November for a comparison. Each gets its own result.
    for (const call of calls) {
      let output: unknown;

      if (!isAllowedToolName(call.name)) {
        // [4] AI SDK: NoSuchToolError. Our allowlist: an unknown or invented
        // name runs nothing, and the model is told so.
        output = { error: `Tool "${call.name}" is not available` };
      } else {
        // [5] AI SDK: InvalidToolInputError. Two separate checks, as in M2:
        // is it JSON at all, and does it match the schema?
        let args: unknown;
        try {
          args = JSON.parse(call.arguments);
        } catch {
          args = undefined;
        }
        const parsed = GetSpendingInputSchema.safeParse(args);

        output = parsed.success
          ? // [6] AI SDK: execute(). The only place a number is computed.
            getSpending(transactions, parsed.data)
          : { error: `Invalid arguments: ${parsed.error.issues.map((issue) => issue.message).join('; ')}` };
      }

      // [7b] AI SDK: the "tool" message it appends for us. `call_id` ties this
      // result to the request it answers, which matters when there are several.
      // The result is sent as a JSON string: to the model it is just more text.
      const result = {
        type: 'function_call_output' as const,
        call_id: call.call_id,
        output: JSON.stringify(output),
      };
      print(`step ${step}: our code ran ${call.name}; this is appended to the conversation`, result);
      input.push(result);
    }
  }

  if (!answered) {
    // AI SDK: finishReason "tool-calls" on the last step; hitStepLimit in chat.ts.
    console.log(`\n--- no answer: stopped at the limit of ${M3_MAX_STEPS} steps ---`);
  }

  console.log('\n--- usage, summed over all steps ---');
  console.log(`${inputTokens} input tokens, ${outputTokens} output tokens`);
} catch (error) {
  // AI SDK: APICallError. Print the status only: the body can echo request details.
  if (error instanceof OpenAI.APIError) {
    console.error(`\nOpenAI request failed (status ${error.status ?? 'none'})`);
    process.exit(1);
  }
  throw error;
}
