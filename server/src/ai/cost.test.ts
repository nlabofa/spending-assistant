/**
 * Tests for the cost arithmetic. No model and no network: token counts in, dollars out.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addUsage, costUsd, formatUsage, formatUsd, MODEL_PRICES, modelIdOf, NO_USAGE, toChatUsage } from './cost';

// Round numbers, so each expected figure can be checked by eye: $1, $0.50 and $4 per million tokens.
const prices = { 'test-model': { input: 1, cachedInput: 0.5, output: 4 } };

test('cost is fresh input + cached input + output, each at its own price', () => {
  // 1,000,000 input tokens of which 400,000 were cached, and 100,000 output tokens:
  //   600,000 fresh  x $1.00 = $0.60
  //   400,000 cached x $0.50 = $0.20
  //   100,000 output x $4.00 = $0.40
  const usage = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000 };
  assert.equal(costUsd(usage, 'test-model', prices), 1.2);
});

test('cached tokens are part of the input count, not added to it', () => {
  const none = costUsd({ inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 }, 'test-model', prices);
  const all = costUsd({ inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 0 }, 'test-model', prices);
  assert.equal(none, 1);
  assert.equal(all, 0.5); // the same million tokens, all at the cached price
});

test('a missing cached count is charged at the full input price, which can only overstate', () => {
  const usage = { inputTokens: 1_000_000, cachedInputTokens: null, outputTokens: 0 };
  assert.equal(costUsd(usage, 'test-model', prices), 1);
  // A cached count larger than the input (a bad report) never makes the cost negative.
  assert.equal(costUsd({ inputTokens: 100, cachedInputTokens: 500, outputTokens: 0 }, 'test-model', prices), 0.00005);
});

test('no price for the model, or no token counts, gives "cost unknown" and never a guess', () => {
  const usage = { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10 };
  assert.equal(costUsd(usage, 'some-new-model', prices), null);
  assert.equal(costUsd(NO_USAGE, 'test-model', prices), null);
  assert.equal(formatUsd(null), 'cost unknown');
  assert.equal(formatUsage(usage, 'some-new-model'), '100 in (0 cached) / 10 out tokens, cost unknown');
});

test('the gif run of 2 December 2026, at the real gpt-4o-mini prices', () => {
  // The first answer in that recording: 7,366 in and 102 out, with no cached count logged then.
  const answer = { inputTokens: 7366, cachedInputTokens: null, outputTokens: 102 };
  // 7,366 x $0.15/M + 102 x $0.60/M = $0.0011049 + $0.0000612
  assert.equal(formatUsd(costUsd(answer, 'gpt-4o-mini')), '$0.00117');
  // Had step 2's prompt (about 3,500 tokens) been read from the cache, half price on that part:
  assert.equal(formatUsd(costUsd({ ...answer, cachedInputTokens: 3500 }, 'gpt-4o-mini')), '$0.00090');
  assert.equal(formatUsage({ ...answer, cachedInputTokens: 3500 }, 'gpt-4o-mini'), '7366 in (3500 cached) / 102 out tokens, $0.00090');
});

test('the model the app uses has a price', () => {
  // If MODEL_ID changes and nobody adds a row, every log line would say "cost unknown".
  assert.ok(MODEL_PRICES['gpt-4o-mini']);
});

test('usages add up, and "not reported" stays not reported', () => {
  const a = { inputTokens: 10, cachedInputTokens: 4, outputTokens: 5 };
  assert.deepEqual(addUsage(a, a), { inputTokens: 20, cachedInputTokens: 8, outputTokens: 10 });
  assert.deepEqual(addUsage(a, NO_USAGE), a);
  assert.deepEqual(addUsage(NO_USAGE, NO_USAGE), NO_USAGE);
});

test('toChatUsage reads the cached count from the SDK usage object', () => {
  const sdkUsage = {
    inputTokens: 3808,
    inputTokenDetails: { noCacheTokens: 352, cacheReadTokens: 3456, cacheWriteTokens: undefined },
    outputTokens: 36,
    outputTokenDetails: { textTokens: 36, reasoningTokens: undefined },
    totalTokens: 3844,
  };
  assert.deepEqual(toChatUsage(sdkUsage), { inputTokens: 3808, cachedInputTokens: 3456, outputTokens: 36 });
  assert.equal(modelIdOf('gpt-4o-mini'), 'gpt-4o-mini');
});
