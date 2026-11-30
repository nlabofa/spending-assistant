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

import type { ChatStep } from '@spending-assistant/shared';

import { loadTransactions } from '../data/transactions';
import { answerQuestion, formatChatStep, MAX_STEPS, NO_ANSWER_FALLBACK } from './chat';
import { scriptedModel, textReply, toolCallReply } from './mock-model';

const transactions = loadTransactions();
const now = new Date('2026-11-29T10:00:00Z');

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
  assert.equal(call?.output, null); // nothing ran
  assert.match(call?.error ?? '', /unavailable tool/);
});

test('arguments that fail the schema never reach our function', async () => {
  const { model } = scriptedModel([
    toolCallReply('get_spending', { category: 'food', from: 'October', to: 'soon' }),
    textReply('Let me try again.'),
  ]);

  const outcome = await answerQuestion({ model, transactions, question: 'q', now });

  assert.equal(outcome.toolCalls[0]?.output, null);
  assert.match(outcome.toolCalls[0]?.error ?? '', /Invalid input/);
});

test('a model that never stops calling tools is cut off at MAX_STEPS', async () => {
  // The same tool call forever: the mock repeats its last reply.
  const { model, requests } = scriptedModel([toolCallReply('get_spending', foodInOctober)]);

  const outcome = await answerQuestion({ model, transactions, question: 'q', now });

  assert.equal(requests.length, MAX_STEPS); // no fourth request was made
  assert.equal(outcome.stepCount, MAX_STEPS);
  assert.equal(outcome.hitStepLimit, true);
  assert.equal(outcome.answer, NO_ANSWER_FALLBACK);
});

test('every step is reported as it finishes, with tool, arguments, result and tokens', async () => {
  const { model } = scriptedModel([
    toolCallReply('get_spending', foodInOctober),
    textReply('You spent ₦18,500.00 on food in October.'),
  ]);

  const seen: ChatStep[] = [];
  const outcome = await answerQuestion({
    model,
    transactions,
    question: 'food in Oct?',
    now,
    onStep: (step) => seen.push(step),
  });

  // The callback saw the same steps the outcome returns.
  assert.deepEqual(seen, outcome.steps);
  assert.deepEqual(
    seen.map((step) => [step.step, step.finishReason, step.toolCalls.length]),
    [
      [1, 'tool-calls', 1],
      [2, 'stop', 0],
    ],
  );
  // Per-step tokens come from the mock (10 in / 5 out each); the total is their sum.
  assert.deepEqual(seen[0]?.usage, { inputTokens: 10, outputTokens: 5 });
  assert.deepEqual(outcome.usage, { inputTokens: 20, outputTokens: 10 });

  const lines = seen.flatMap(formatChatStep);
  assert.equal(lines[0], 'step 1 (tool-calls) 10 in / 5 out tokens');
  assert.match(lines[1] ?? '', /^ {2}get_spending\(\{"category":"food_dining".*\) -> \{.*"totalFormatted":"₦18,500.00"/);
  assert.equal(lines[2], 'step 2 (stop) 10 in / 5 out tokens');
  assert.match(lines[3] ?? '', /^ {2}text: "You spent/);
});

test('a failed tool call is logged with its error, not a result', async () => {
  const { model } = scriptedModel([toolCallReply('delete_account', {}), textReply('No.')]);
  const outcome = await answerQuestion({ model, transactions, question: 'q', now });

  const lines = outcome.steps.flatMap(formatChatStep);
  assert.match(lines[1] ?? '', /delete_account\(\{\}\) -> ERROR .*unavailable tool/);
});
