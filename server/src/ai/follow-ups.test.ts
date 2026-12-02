/**
 * Tests for the follow-up chips: the server's checks (no model at all), then
 * the second model call with a scripted mock.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAX_FOLLOW_UPS } from '@spending-assistant/shared';

import { loadAccount } from '../data/account';
import { loadTransactions } from '../data/transactions';
import {
  buildFollowUpInstructions,
  monthsWithData,
  suggestFollowUps,
  validateFollowUps,
  type FollowUpChoice,
} from './follow-ups';
import { scriptedModel, textReply } from './mock-model';

const transactions = loadTransactions();
const account = loadAccount();
// 1 December 2026: four bills are due before payday on 1 January.
const data = {
  transactions,
  account,
  today: '2026-12-01',
  asked: [] as string[],
  toolCalls: [] as { toolName: string; input: unknown }[],
};

const choice = (kind: FollowUpChoice['kind'], month: string | null = null, category: FollowUpChoice['category'] = null) => ({
  kind,
  month,
  category,
});

test('monthsWithData: the months the fixtures cover, oldest first', () => {
  assert.deepEqual(monthsWithData(transactions), ['2026-10', '2026-11']);
});

test('validate: the server writes the question text from the choice', () => {
  assert.deepEqual(
    validateFollowUps(
      [choice('spending_in_month', '2026-11', 'food_dining'), choice('saved_in_month', '2026-10'), choice('balance')],
      data,
    ),
    [
      'How much did I spend on Food & dining in November 2026?',
      'How much did I save in October 2026?',
      'What is my balance?',
    ],
  );
});

test('validate: a question the tools would answer with "nothing matched" is dropped', () => {
  // There is Health spending in October and none in November. The check runs
  // the same query the question would lead to.
  assert.deepEqual(
    validateFollowUps(
      [choice('spending_in_month', '2026-11', 'health'), choice('spending_in_month', '2026-10', 'health')],
      data,
    ),
    ['How much did I spend on Health in October 2026?'],
  );
});

test('validate: a month we hold no data for, or a missing month, is dropped', () => {
  assert.deepEqual(
    validateFollowUps(
      [choice('spending_in_month', '2026-12'), choice('top_categories_in_month'), choice('largest_purchase_in_month', '2025-10')],
      data,
    ),
    [],
  );
});

test('validate: upcoming_bills is dropped when no bill is due before payday', () => {
  assert.deepEqual(validateFollowUps([choice('upcoming_bills')], data), ['What bills are due before payday?']);
  // By the 24th every bill of this pay period has already gone out, so the
  // question would be answered "none".
  assert.deepEqual(validateFollowUps([choice('upcoming_bills')], { ...data, today: '2026-12-24' }), []);
});

test('validate: nothing the user already asked, no repeats, and at most three', () => {
  assert.deepEqual(
    validateFollowUps([choice('balance'), choice('saved_in_month', '2026-10')], {
      ...data,
      // Case, spacing and punctuation do not make it a different question.
      asked: ['what is my  balance'],
    }),
    ['How much did I save in October 2026?'],
  );

  const many = validateFollowUps(
    [
      choice('balance'),
      choice('balance'),
      choice('top_categories_in_month', '2026-10'),
      choice('top_merchants_in_month', '2026-10'),
      choice('largest_purchase_in_month', '2026-10'),
    ],
    data,
  );
  assert.equal(many.length, MAX_FOLLOW_UPS);
  assert.deepEqual(many, [
    'What is my balance?',
    'What did I spend the most on in October 2026?',
    'Which merchant did I spend the most at in October 2026?',
  ]);
});

test('validate: nothing this turn has just looked up, however the question was worded', () => {
  // Seen on the emulator: the question had a sentence in front of it, so it
  // was not an exact match for the chip.
  assert.deepEqual(
    validateFollowUps([choice('upcoming_bills'), choice('balance')], {
      ...data,
      asked: ['Today is 15 December. What bills are due before payday?'],
    }),
    ['What is my balance?'],
  );
  // And whatever the wording, a tool this turn already called is not offered again.
  assert.deepEqual(
    validateFollowUps([choice('upcoming_bills'), choice('balance'), choice('saved_in_month', '2026-11')], {
      ...data,
      asked: ['how am i doing'],
      toolCalls: [
        { toolName: 'get_balance', input: {} },
        { toolName: 'get_upcoming_bills', input: {} },
      ],
    }),
    ['How much did I save in November 2026?'],
  );
});

test('instructions: the model is told which months exist', () => {
  assert.match(buildFollowUpInstructions(['2026-10', '2026-11']), /2026-10 \(October 2026\), 2026-11 \(November 2026\)/);
});

const turn = {
  ...data,
  question: 'How much did I spend on food in October?',
  toolCalls: [{ toolName: 'query_transactions', input: { category: 'food_dining' } }],
  asked: ['How much did I spend on food in October?'],
};

test('suggest: the model picks kinds, the server returns checked questions and the token count', async () => {
  const { model, requests } = scriptedModel([
    textReply(
      JSON.stringify({
        suggestions: [
          { kind: 'spending_in_month', month: '2026-11', category: 'food_dining' },
          { kind: 'spending_in_month', month: '2026-11', category: 'health' }, // nothing matches: dropped
        ],
      }),
    ),
  ]);

  const result = await suggestFollowUps({ ...turn, model });

  assert.deepEqual(result.questions, ['How much did I spend on Food & dining in November 2026?']);
  assert.equal(result.proposed, 2);
  assert.deepEqual(result.usage, { inputTokens: 10, cachedInputTokens: 4, outputTokens: 5 });
  // One request, with no tools: this call can only return the object.
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.tools, undefined);
});

test('suggest: a reply that does not fit the schema is an error, never a chip', async () => {
  // Free text, a kind that is not in the catalog, and a month outside the data.
  for (const reply of [
    'Ask me about your savings!',
    JSON.stringify({ suggestions: [{ kind: 'transfer_money', month: null, category: null }] }),
    JSON.stringify({ suggestions: [{ kind: 'saved_in_month', month: '2027-01', category: null }] }),
  ]) {
    const { model } = scriptedModel([textReply(reply)]);
    await assert.rejects(suggestFollowUps({ ...turn, model }));
  }
});
