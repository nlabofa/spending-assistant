/**
 * The streaming tool loop from src/ai/chat.ts (streamAnswer), written by hand
 * with the raw `openai` package, printing every event as it arrives.
 *
 *   pnpm --filter server openai:stream
 *   pnpm --filter server openai:stream "Compare my transport spending in October and November"
 *
 * A learning script: nothing imports it and the app never uses it. Read it
 * after scripts/raw-openai-tool-call.ts: the loop, the tool and the conversation
 * are the same. The ONLY change is how one reply is read: not as one finished
 * JSON object, but as a series of small events. What `streamText` plus
 * `toUIMessageStream` do for us, and the chunk the phone receives for each:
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
 * The thing to notice in the output: the `+123ms` on each line. The first
 * event arrives long before the last one. Streaming does not make the model
 * faster; it lets the user see the work while it happens. Also notice that a
 * tool call streams too: its arguments come as fragments of a JSON string that
 * is not valid JSON until the last fragment.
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

// The tool, described exactly as in scripts/raw-openai-tool-call.ts [1].
const tools: OpenAI.Responses.FunctionTool[] = [
  {
    type: 'function',
    name: 'get_spending',
    description:
      "Returns the user's total spending (debits only) in one category between two dates, both inclusive. " +
      'Use it for any question about how much was spent. Never estimate or add up amounts yourself.',
    parameters: z.toJSONSchema(GetSpendingInputSchema) as Record<string, unknown>,
    strict: true,
  },
];

const input: OpenAI.Responses.ResponseInput = [
  { role: 'system', content: buildM3Instructions(lagosDate(new Date()), range.from, range.to) },
  { role: 'user', content: question },
];

/**
 * Allowlist, parse, validate, run: steps [4] to [6] of the tool-call script,
 * folded into one function because they are not what this script is about.
 */
function runTool(name: string, argumentsJson: string): unknown {
  if (!isAllowedToolName(name)) return { error: `Tool "${name}" is not available` };

  let args: unknown;
  try {
    args = JSON.parse(argumentsJson);
  } catch {
    args = undefined;
  }
  const parsed = GetSpendingInputSchema.safeParse(args);
  return parsed.success
    ? getSpending(transactions, parsed.data)
    : { error: `Invalid arguments: ${parsed.error.issues.map((issue) => issue.message).join('; ')}` };
}

console.log(`question: ${question}`);

let inputTokens = 0;
let outputTokens = 0;
let answered = false;

try {
  // [8] The same for loop as the tool-call script. Streaming changes how each
  // step is read, not how many steps there are.
  for (let step = 1; step <= M3_MAX_STEPS; step += 1) {
    console.log(`\n--- step ${step}: request sent ---`);
    const startedAt = Date.now();
    // Each printed line starts with the time since this step's request went out.
    const log = (line: string) => console.log(`+${String(Date.now() - startedAt).padStart(5)}ms  ${line}`);

    // [1] AI SDK: streamText(). One extra field, `stream: true`. The HTTP
    // response then stays open and the body is Server-Sent Events: the same
    // wire format our own /chat/stream route uses towards the phone.
    const stream = await client.responses.create({
      model: MODEL_ID,
      input,
      tools,
      temperature: 0,
      max_output_tokens: 400,
      stream: true,
    });

    // The finished reply. It only exists once the last event has arrived.
    let finished: OpenAI.Responses.Response | undefined;
    let text = '';

    // [2] AI SDK: reading result.stream. The package has already split the SSE
    // body into typed events; `for await` hands us each one as it arrives.
    // There are dozens of event types; these are the ones a tool loop needs.
    for await (const event of stream) {
      switch (event.type) {
        case 'response.output_item.added':
          // [3] AI SDK chunk: tool-input-start. The model has started an output
          // item. For a tool call we learn the NAME now, before any arguments.
          // This is the moment the app could show "Working out what to check…".
          if (event.item.type === 'function_call') {
            log(`tool call begins: ${event.item.name} (call_id ${event.item.call_id})`);
          }
          break;

        case 'response.function_call_arguments.delta':
          // [4] AI SDK chunk: tool-input-delta. A fragment of the arguments
          // JSON string, e.g. `{"category` then `":"food` ... Not parseable
          // until the last one, so nothing can run yet.
          log(`  arguments fragment: ${JSON.stringify(event.delta)}`);
          break;

        case 'response.output_item.done':
          // [5] AI SDK chunk: tool-input-available. The item is complete, so
          // `arguments` is now a whole JSON string. We do not run the tool
          // here: we wait for the step to end, as the AI SDK does.
          if (event.item.type === 'function_call') {
            log(`tool call complete: ${event.item.name}(${event.item.arguments})`);
          }
          break;

        case 'response.output_text.delta':
          // [6] AI SDK chunk: text-delta. A few characters of the answer. A
          // chat UI appends each one to the bubble; here we print them one per
          // line so the timing is visible.
          text += event.delta;
          log(`text: ${JSON.stringify(event.delta)}`);
          break;

        case 'response.completed':
        case 'response.incomplete':
          // [7] AI SDK chunk: finish-step, and our onStepEnd callback. The last
          // event carries the whole reply, with the same `output` items the
          // non-streaming call returns, and the token usage. "incomplete" is
          // how OpenAI reports a reply cut off at max_output_tokens (the AI SDK
          // calls that finishReason "length"; see finding F5).
          finished = event.response;
          log(
            `step ends: ${event.type}` +
              (event.response.incomplete_details?.reason ? ` (${event.response.incomplete_details.reason})` : '') +
              `, ${event.response.usage?.input_tokens ?? '?'} in / ${event.response.usage?.output_tokens ?? '?'} out tokens`,
          );
          break;

        case 'response.failed':
        case 'error':
          // AI SDK chunk: error. The request was accepted (HTTP 200) and failed
          // afterwards, so there is no status code to check: the failure is an
          // event in the stream. This is why /chat/stream needs STREAM_ERROR_MESSAGE.
          log(`stream failed: ${event.type}`);
          break;

        default:
          // response.created, response.in_progress, content_part.added, ...
          // Bookkeeping events we do not need.
          break;
      }
    }

    if (finished === undefined) {
      console.log('\n--- no answer: the stream ended without a finished reply ---');
      break;
    }

    inputTokens += finished.usage?.input_tokens ?? 0;
    outputTokens += finished.usage?.output_tokens ?? 0;

    // From here on this is the tool-call script again: the finished reply goes
    // into the conversation, tools run, results are appended. ([7a], [7b] there.)
    input.push(...(finished.output as OpenAI.Responses.ResponseInputItem[]));

    const calls = finished.output.filter((item) => item.type === 'function_call');
    if (calls.length === 0) {
      console.log(`\n--- answer after ${step} step(s), put together from the text fragments ---`);
      console.log(text);
      answered = true;
      break;
    }

    for (const call of calls) {
      // [5] AI SDK chunk: tool-output-available. Our code runs between two
      // streams. The phone gets this as a chunk; the model gets it as the
      // next request's input.
      const output = runTool(call.name, call.arguments);
      console.log(`our code ran ${call.name}: ${JSON.stringify(output)}`);
      input.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(output) });
    }
  }

  if (!answered) {
    console.log(`\n--- no answer: stopped at the limit of ${M3_MAX_STEPS} steps, or the stream broke ---`);
  }

  console.log('\n--- usage, summed over all steps ---');
  console.log(`${inputTokens} input tokens, ${outputTokens} output tokens`);
} catch (error) {
  // A failure BEFORE the first event is still an ordinary HTTP error (bad key,
  // rate limit). Print the status only: the body can echo request details.
  if (error instanceof OpenAI.APIError) {
    console.error(`\nOpenAI request failed (status ${error.status ?? 'none'})`);
    process.exit(1);
  }
  throw error;
}
