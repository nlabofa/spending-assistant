/**
 * The same categorise call as src/ai/categorise.ts, made with LangChain
 * (`@langchain/openai`) instead of the AI SDK.
 *
 *   pnpm --filter server langchain:categorise            # txn_004
 *   pnpm --filter server langchain:categorise txn_015    # any fixture id
 *
 * A learning script: nothing imports it and the app never uses it. Read it next
 * to src/ai/categorise.ts and scripts/raw-openai-categorise.ts. The numbered
 * comments use the same numbers as the raw script, so you can compare one step
 * across all three:
 *
 *   1. builds the HTTP client from the key           (createOpenAI)
 *   2. converts the Zod schema to JSON Schema        (Output.object)
 *   3. shapes the request for this provider's API    (generateText)
 *   4. retries failed requests                       (maxRetries, default 2)
 *   5. finds the text in the provider's response     (result.text)
 *   6. JSON.parses it and validates it with Zod      (result.output)
 *   7. normalises errors and token usage             (NoObjectGeneratedError, result.usage)
 *
 * Like the AI SDK, LangChain does all seven for us. Where they differ: LangChain
 * is a larger framework. A model is a "Runnable" you can chain with prompts,
 * parsers, retrievers and tools. For one call that is more machinery than we
 * need, which is why the app keeps the AI SDK. Its value shows up in multi-step
 * work (tool calls in M3, retrieval later).
 */
import { CategorisationSchema, CategoriseInputSchema } from '@spending-assistant/shared';
import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';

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

// [1] AI SDK: createOpenAI({ apiKey }) + openai(MODEL_ID) in src/ai/model.ts.
// LangChain merges "client" and "model" into one object, and the call settings
// (temperature, token cap) live on it too, not on each call.
const model = new ChatOpenAI({
  model: MODEL_ID,
  apiKey: env.OPENAI_API_KEY,

  // [3] Same settings, LangChain spellings. LangChain maps these to the
  // provider's field names (max_output_tokens for the Responses API).
  temperature: 0,
  maxTokens: 200,

  // [3] ChatOpenAI uses Chat Completions by default and switches to the
  // Responses API only when a feature needs it. The AI SDK and the raw script
  // both call the Responses API, so we force it here to compare like with like.
  useResponsesApi: true,

  // [4] AI SDK: `maxRetries` on generateText (default 2). LangChain does the
  // retrying itself (it turns the openai package's own retries off), with
  // backoff on 429s, 5xx and connection errors. Its default is 6; we match 2.
  maxRetries: 2,
});

// [2] + [6] AI SDK: Output.object({ schema }).
// withStructuredOutput wraps the model in a small pipeline: model → parser.
//   - method 'jsonSchema' sends the Zod schema as JSON Schema in the request
//     (the provider's structured output feature). The other methods are
//     'functionCalling' (the schema becomes a fake tool the model must call)
//     and 'jsonMode' (valid JSON, but any shape).
//   - strict: true is the same strict mode as the raw script.
//   - includeRaw: true returns { raw, parsed } instead of only the parsed
//     object. We need `raw` for the token usage in step 7.
const structuredModel = model.withStructuredOutput(CategorisationSchema, {
  name: 'categorisation',
  method: 'jsonSchema',
  strict: true,
  includeRaw: true,
});

// Identical user message to categoriseTransaction().
const userMessage = JSON.stringify({
  narration: transaction.narration,
  amountNaira: transaction.amountKobo / 100,
  direction: transaction.direction,
  channel: transaction.channel,
});

// [3] AI SDK: `instructions` and `prompt` on generateText.
// LangChain has a class per role. SystemMessage = the system prompt,
// HumanMessage = the user. (The reply comes back as an AIMessage.)
const messages = [new SystemMessage(CATEGORISE_INSTRUCTIONS), new HumanMessage(userMessage)];

try {
  // `.invoke` is the method every LangChain Runnable has: models, prompts,
  // parsers and whole chains all run with it.
  const { raw, parsed } = await structuredModel.invoke(messages);

  // [5] AI SDK: `result.text`. `raw` is the AIMessage. With the Responses API
  // its `content` is a list of content blocks ({ type: 'text', text, ... }),
  // because a reply can mix text, images and tool calls. `.text` joins the
  // text blocks into one string, like `output_text` in the raw script.
  console.log('--- raw model text (from the AIMessage) ---');
  console.log(raw.text);

  // [6] AI SDK: `result.output`. LangChain already ran JSON.parse and the Zod
  // schema in its parser. One trap: with includeRaw, a parse failure does NOT
  // throw. LangChain falls back to `parsed: null`, even though the type says it
  // is a Categorisation. So we validate again here; that also catches null.
  // (Without includeRaw it throws an OutputParserException instead.)
  const validated = CategorisationSchema.safeParse(parsed);
  if (!validated.success) {
    // AI SDK equivalent: NoObjectGeneratedError.
    console.error('\nmodel output is missing or does not match the schema:');
    for (const issue of validated.error.issues) {
      console.error(`  ${issue.path.join('.') || '(root)'}: ${issue.message}`);
    }
    process.exit(1);
  }

  console.log('\n--- validated categorisation (typed as Categorisation) ---');
  console.log({ id: transaction.id, ...validated.data });
  console.log(`labelled in the fixture as: ${fixture.category ?? '(none)'}`);

  // [7] AI SDK: `result.usage.inputTokens` / `outputTokens`. LangChain gives
  // every provider one shape too: `usage_metadata` on the AIMessage. `raw` is
  // typed as the base message class, so we narrow it to an AIMessage first.
  const usage = AIMessage.isInstance(raw) ? raw.usage_metadata : undefined;
  console.log('\n--- usage ---');
  console.log(`${usage?.input_tokens ?? '?'} input tokens, ${usage?.output_tokens ?? '?'} output tokens`);
} catch (error) {
  // [7] AI SDK: APICallError with `statusCode`. LangChain rethrows the openai
  // package's error with extra fields (e.g. lc_error_code MODEL_RATE_LIMIT).
  // We check fields instead of `instanceof`, because LangChain can bring its
  // own copy of the openai package. Print the status only: the error body can
  // echo request details.
  if (error instanceof Error && 'status' in error) {
    const code = 'lc_error_code' in error ? `, ${String(error.lc_error_code)}` : '';
    console.error(`\nOpenAI request failed (status ${String(error.status)}${code})`);
    process.exit(1);
  }
  throw error;
}
