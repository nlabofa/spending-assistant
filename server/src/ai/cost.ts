/**
 * What a model call cost, in US dollars. No AI in this file: token counts in,
 * a number out.
 *
 * Why it exists. The log already printed tokens per request, and a token
 * count does not say what to worry about. An answer with one lookup uses
 * about 7,400 input tokens and 100 output tokens. Which matters more? Output
 * costs four times as much per token, but there is seventy times more input,
 * so input is nearly all of the bill. A dollar figure makes that comparison
 * for you, and it is the number a budget or an alert is written in.
 *
 * Three kinds of token, three prices:
 *
 *   input          what we send: instructions, tool descriptions, the
 *                  conversation, tool results.
 *   cached input   the part of the input the provider had seen very recently
 *                  and did not have to process again, charged at half price.
 *                  It applies when the START of a prompt matches an earlier
 *                  request. Our instructions and tool descriptions are the
 *                  same on every request, so step 2 of an answer ought to
 *                  read step 1's prompt from the cache. Cached tokens are
 *                  PART OF the input count, not extra.
 *
 *                  MEASURED, 2 December 2026: at first the count was 0 on
 *                  every real request, including the same prompt sent
 *                  several times in a row. Nothing was being cached. The
 *                  cause was routing: the cache lives on one machine, and
 *                  for this model a request reaches that machine reliably
 *                  only when it carries a stable cache key. With the key
 *                  (PROMPT_CACHE_KEY in ai/chat.ts) about 90% of an
 *                  answer's input is cached. It took this log field to see
 *                  either fact.
 *   output         what the model writes: a tool call or the answer.
 *
 * The figure is an estimate from a price table in this file. The provider's
 * billing page is the true figure; this is for seeing, per request, where the
 * money goes.
 */
import type { ChatUsage } from '@spending-assistant/shared';
import type { LanguageModel, LanguageModelUsage } from 'ai';

/** US dollars per one million tokens. */
export type ModelPrice = { input: number; cachedInput: number; output: number };

/**
 * Prices by model id. Checked against OpenAI's model page on 2 December 2026.
 *
 * Prices change, and a new model needs a new row. A model that is not listed
 * here gets "cost unknown" in the log, never a guess.
 */
export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'gpt-4o-mini': { input: 0.15, cachedInput: 0.075, output: 0.6 },
};

/** A usage with nothing reported. The starting point when adding usages up. */
export const NO_USAGE: ChatUsage = { inputTokens: null, cachedInputTokens: null, outputTokens: null };

/** The SDK's usage object, cut down to the three counts we keep. null = the provider did not say. */
export function toChatUsage(usage: LanguageModelUsage): ChatUsage {
  return {
    inputTokens: usage.inputTokens ?? null,
    cachedInputTokens: usage.inputTokenDetails?.cacheReadTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
  };
}

/** null + null stays null ("not reported"); otherwise a missing count is treated as 0. */
const plus = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** Two usages added together, for a per-request total across several model calls. */
export function addUsage(a: ChatUsage, b: ChatUsage): ChatUsage {
  return {
    inputTokens: plus(a.inputTokens, b.inputTokens),
    cachedInputTokens: plus(a.cachedInputTokens, b.cachedInputTokens),
    outputTokens: plus(a.outputTokens, b.outputTokens),
  };
}

/** The id a model object was created with ("gpt-4o-mini"). A model can also be passed as a plain string. */
export function modelIdOf(model: LanguageModel): string {
  return typeof model === 'string' ? model : model.modelId;
}

/**
 * The cost of one usage in dollars, or null when it cannot be worked out: no
 * price for the model, or the provider reported no token counts.
 *
 *   (input − cached) × input price + cached × cached price + output × output price
 *
 * When the cached count is missing it is taken as 0, so every input token is
 * charged at the full price. That can only overstate the cost.
 */
export function costUsd(
  usage: ChatUsage,
  modelId: string,
  prices: Readonly<Record<string, ModelPrice>> = MODEL_PRICES,
): number | null {
  const price = prices[modelId];
  if (price === undefined || usage.inputTokens === null || usage.outputTokens === null) return null;
  // Cached tokens are part of the input count; a bad report must not push the rest below zero.
  const cached = Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens);
  const fresh = usage.inputTokens - cached;
  return (fresh * price.input + cached * price.cachedInput + usage.outputTokens * price.output) / 1_000_000;
}

/**
 * Dollars as text. Five decimal places, because one request costs about a
 * tenth of a cent: "$0.00" would hide every difference worth seeing.
 */
export function formatUsd(amount: number | null): string {
  return amount === null ? 'cost unknown' : `$${amount.toFixed(5)}`;
}

/**
 * One usage as it appears in a log line:
 *
 *   7366 in (3456 cached) / 102 out tokens, $0.00091
 *
 * "?" for a count the provider did not report.
 */
export function formatUsage(usage: ChatUsage, modelId: string): string {
  const show = (count: number | null) => (count === null ? '?' : String(count));
  return (
    `${show(usage.inputTokens)} in (${show(usage.cachedInputTokens)} cached) / ${show(usage.outputTokens)} out tokens, ` +
    formatUsd(costUsd(usage, modelId))
  );
}
