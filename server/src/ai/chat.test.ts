/**
 * Tests for the tool loop, using a scripted mock model. Run with `pnpm test`.
 *
 * The mock returns replies we write by hand, in order, so these tests need no
 * API key and are deterministic. They check OUR code's behaviour around the
 * model (the loop, the allowlist, the step limit), not whether a real model
 * picks good arguments. That second question is what evals answer in M5.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

import { loadTransactions } from '../data/transactions';
import { answerQuestion, MAX_STEPS } from './chat';

const transactions = loadTransactions();
const now = new Date('2026-11-29T10:00:00Z');

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** A model reply that asks for a tool call. `input` is JSON text, as on the wire. */
const toolCallReply = (toolName: string, input: unknown) => ({
  content: [
    { type: 'tool-call' as const, toolCallId: 'call_1', toolName, input: JSON.stringify(input) },
  ],
  finishReason: { unified: 'tool-calls' as const, raw: undefined },
  usage,
  warnings: [],
});

/** A model reply that is a plain text answer. */
const textReply = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: undefined },
  usage,
  warnings: [],
});

/**
 * A mock model that returns `replies` in order (repeating the last one), and
 * records every request so tests can inspect what was sent.
 */
function scriptedModel(replies: (ReturnType<typeof toolCallReply> | ReturnType<typeof textReply>)[]) {
  const requests: { tools?: { name: string }[]; prompt: { role: string }[] }[] = [];
  let index = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      requests.push(options as (typeof requests)[number]);
      const reply = replies[Math.min(index, replies.length - 1)];
      index += 1;
      assert.ok(reply);
      return reply;
    },
  });
  return { model: model as LanguageModel, requests };
}

const foodInOctober = { category: 'food_dining', from: '2026-10-01', to: '2026-10-31' };

test('two steps: the model calls the tool, then answers from its result', async () => {
  const { model, requests } = scriptedModel([
    toolCallReply('get_spending', foodInOctober),
    textReply('You spent ₦18,500.00 on food in October.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, question: 'food in Oct?', now });

  assert.equal(outcome.answer, 'You spent ₦18,500.00 on food in October.');
  assert.equal(outcome.stepCount, 2);
  assert.equal(outcome.hitStepLimit, false);

  // Our code ran the tool, and the number is the one from the fixtures.
  assert.equal(outcome.toolCalls.length, 1);
  assert.deepEqual(outcome.toolCalls[0]?.input, foodInOctober);
  assert.equal((outcome.toolCalls[0]?.output as { totalKobo: number }).totalKobo, 1_850_000);

  // The second request carries the whole conversation so far: the model is
  // stateless, so the tool call and its result have to be sent back to it.
  assert.deepEqual(
    requests[1]?.prompt.map((message) => message.role),
    ['system', 'user', 'assistant', 'tool'],
  );
});

test('only allowlisted tools are described to the model', async () => {
  const { model, requests } = scriptedModel([textReply('ok')]);
  await answerQuestion({ model, transactions, question: 'hello', now });

  assert.deepEqual(
    requests[0]?.tools?.map((tool) => tool.name),
    ['get_spending'],
  );
});

test('a tool name that is not on the allowlist is refused, not run', async () => {
  // What a prompt injection in a memo might try to trigger.
  const { model } = scriptedModel([
    toolCallReply('delete_account', {}),
    textReply('I cannot do that.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, question: 'q', now });

  const call = outcome.toolCalls[0];
  assert.equal(call?.toolName, 'delete_account');
  assert.equal(call?.output, undefined); // nothing ran
  assert.match(call?.error ?? '', /unavailable tool/);
});

test('arguments that fail the schema never reach our function', async () => {
  const { model } = scriptedModel([
    toolCallReply('get_spending', { category: 'food', from: 'October', to: 'soon' }),
    textReply('Let me try again.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, question: 'q', now });

  assert.equal(outcome.toolCalls[0]?.output, undefined);
  assert.match(outcome.toolCalls[0]?.error ?? '', /Invalid input/);
});

test('a model that never stops calling tools is cut off at MAX_STEPS', async () => {
  // The same tool call forever: the mock repeats its last reply.
  const { model, requests } = scriptedModel([toolCallReply('get_spending', foodInOctober)]);

  const outcome = await answerQuestion({ model, transactions, question: 'q', now });

  assert.equal(requests.length, MAX_STEPS); // no fourth request was made
  assert.equal(outcome.stepCount, MAX_STEPS);
  assert.equal(outcome.hitStepLimit, true);
  assert.match(outcome.answer, /step limit/);
});
