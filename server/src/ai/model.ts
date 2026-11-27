import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';

import { env } from '../env';

/** One model for the whole app. Change it here only. */
export const MODEL_ID = 'gpt-4o-mini';

/**
 * Returns the configured model, or null when OPENAI_API_KEY is not set.
 *
 * This only builds a provider object. It makes no network call: nothing is sent
 * to OpenAI until the model is passed to generateText/streamText.
 *
 * TODO(M2): first use is POST /categorise (structured output with Output.object + Zod).
 */
export function getModel(): LanguageModel | null {
  if (env.OPENAI_API_KEY === undefined) return null;
  const openai = createOpenAI({ apiKey: env.OPENAI_API_KEY });
  return openai(MODEL_ID);
}
