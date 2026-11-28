/**
 * The same categorise call as src/ai/categorise.ts, made with the raw `openai`
 * package instead of the AI SDK.
 *
 *   pnpm --filter server openai:categorise            # txn_004
 *   pnpm --filter server openai:categorise txn_015    # any fixture id
 *
 * A learning script: nothing imports it and the app never uses it. Read it next
 * to src/ai/categorise.ts. Each numbered comment says which part of the AI SDK
 * call it replaces. The short version of what the SDK does for us:
 *
 *   1. builds the HTTP client from the key           (createOpenAI)
 *   2. converts the Zod schema to JSON Schema        (Output.object)
 *   3. shapes the request for this provider's API    (generateText)
 *   4. retries failed requests                       (maxRetries, default 2)
 *   5. finds the text in the provider's response     (result.text)
 *   6. JSON.parses it and validates it with Zod      (result.output)
 *   7. normalises errors and token usage             (NoObjectGeneratedError, result.usage)
 *
 * Steps 3, 5 and 7 are different for every provider. That is the SDK's main
 * value: swapping OpenAI for another provider changes one line, not this file.
 *
 * Try `txn_015` (a fuel station) a few times. It can come back as `transport`
 * on one run and `utilities` on the next, here and through the AI SDK alike:
 * temperature 0 makes output far more repeatable, but it is not a guarantee.
 */
import { CategorisationSchema, CategoriseInputSchema } from '@spending-assistant/shared';
import OpenAI from 'openai';
import { z } from 'zod';

import { CATEGORISE_INSTRUCTIONS } from '../src/ai/categorise';
import { MODEL_ID } from '../src/ai/model';
import { loadTransactions } from '../src/data/transactions';
import { env } from '../src/env';

if (env.OPENAI_API_KEY === undefined) {
  console.error('OPENAI_API_KEY is not set. Add it to the repo-root .env, then run again.');
  process.exit(1);
}

const wantedId = process.argv[2] ?? 'txn_004';
const fixture = loadTransactions().find((transaction) => transaction.id === wantedId);
if (fixture === undefined) {
  console.error(`No fixture with id ${wantedId}`);
  process.exit(1);
}
// Same input parsing as the endpoint, so the label is stripped here too.
const transaction = CategoriseInputSchema.parse(fixture);

// [1] AI SDK: createOpenAI({ apiKey }) in src/ai/model.ts.
// Both just hold the key and base URL. No request is made yet.
const client = new OpenAI({
  apiKey: env.OPENAI_API_KEY,
  // [4] AI SDK: `maxRetries` on generateText (default 2). The openai package
  // has the same idea: it retries 429s, 5xx and connection errors with backoff.
  maxRetries: 2,
});

// [2] AI SDK: Output.object({ schema }) does this conversion for us.
// The model cannot read Zod. What goes over the wire is JSON Schema: the enum
// of categories, the nullable merchant, the 0–1 range, and the .describe() texts.
const jsonSchema = z.toJSONSchema(CategorisationSchema);

// Identical user message to categoriseTransaction().
const userMessage = JSON.stringify({
  narration: transaction.narration,
  amountNaira: transaction.amountKobo / 100,
  direction: transaction.direction,
  channel: transaction.channel,
});

// [3] AI SDK: generateText({ model, instructions, prompt, output, temperature, maxOutputTokens }).
//
// `openai(MODEL_ID)` in the AI SDK calls OpenAI's Responses API (POST /v1/responses),
// so this script does too. Many tutorials (including the DL.AI courses) use the
// older Chat Completions API. Same idea, different field names:
//
//   Responses API (here)            Chat Completions (older tutorials)
//   input: [{ role, content }]      messages: [{ role, content }]
//   text.format                     response_format
//   max_output_tokens               max_completion_tokens
//   response.output_text            choices[0].message.content
const request = {
  model: MODEL_ID,

  // The conversation, as a list of role-tagged messages. This is the "messages
  // array" every chat model API is built on.
  input: [
    // AI SDK `instructions` → a system message. The Responses API also has a
    // top-level `instructions` field that does the same job; the AI SDK sends
    // it as a message, so we do too. The text is imported, so both versions
    // send exactly the same prompt.
    { role: 'system' as const, content: CATEGORISE_INSTRUCTIONS },
    // AI SDK `prompt` → one user message.
    { role: 'user' as const, content: userMessage },
  ],

  // AI SDK `output: Output.object(...)` → this block. This is "structured
  // output": with strict mode the provider constrains token sampling so the
  // reply always parses as JSON matching the schema. Without it we would only
  // be asking nicely in the prompt.
  text: {
    format: {
      type: 'json_schema' as const,
      name: 'categorisation',
      schema: jsonSchema,
      strict: true,
    },
  },

  // Same settings, provider-specific spellings.
  temperature: 0,
  max_output_tokens: 200,
};

console.log('--- request body (what the AI SDK builds for us) ---');
console.log(JSON.stringify(request, null, 2));

try {
  const response = await client.responses.create(request);

  // [5] AI SDK: `result.text`. The Responses API returns a list of output
  // items (messages, tool calls, reasoning); `output_text` is the SDK-side
  // shortcut that joins the text parts. With Chat Completions this would be
  // `choices[0].message.content`.
  const rawText = response.output_text;

  console.log('\n--- raw model text (a string, not an object yet) ---');
  console.log(rawText);

  // The reply can be cut off (max_output_tokens) or refused. The AI SDK folds
  // both cases into "no valid object" errors; here we must check by hand.
  if (response.status !== 'completed') {
    console.error(`\nmodel did not finish: status ${response.status}`, response.incomplete_details);
    process.exit(1);
  }

  // [6] AI SDK: `result.output`. Two separate steps the SDK hides:
  //   a. JSON.parse      → can throw on malformed JSON
  //   b. schema.safeParse → can fail on a wrong shape or value
  // Strict mode makes failures rare, but we still validate: this is the same
  // rule as for any external input, and it is what gives us a typed object.
  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch {
    // AI SDK equivalent: NoObjectGeneratedError with a JSON parse error as `cause`.
    console.error('\nmodel output is not valid JSON');
    process.exit(1);
  }

  const parsed = CategorisationSchema.safeParse(json);
  if (!parsed.success) {
    // AI SDK equivalent: NoObjectGeneratedError with a validation error as `cause`.
    console.error('\nmodel output does not match the schema:');
    for (const issue of parsed.error.issues) {
      console.error(`  ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }

  console.log('\n--- validated categorisation (typed as Categorisation) ---');
  console.log({ id: transaction.id, ...parsed.data });
  console.log(`labelled in the fixture as: ${fixture.category ?? '(none)'}`);

  // [7] AI SDK: `result.usage.inputTokens` / `outputTokens`. Every provider
  // names these differently; the SDK gives them one shape.
  console.log('\n--- usage ---');
  console.log(
    `${response.usage?.input_tokens ?? '?'} input tokens, ${response.usage?.output_tokens ?? '?'} output tokens`,
  );
} catch (error) {
  // [7] AI SDK: APICallError with `statusCode`. Here it is OpenAI.APIError with
  // `status`. Print the status only: the error body can echo request details.
  if (error instanceof OpenAI.APIError) {
    console.error(`\nOpenAI request failed (status ${error.status ?? 'none'})`);
    process.exit(1);
  }
  throw error;
}
