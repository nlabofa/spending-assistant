/**
 * Tests for the last-step check and the server-written summary. No model:
 * the lookups are real results from our own tool functions over the fixtures.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadAccount } from '../data/account';
import { loadTransactions } from '../data/transactions';
import { checkAffordability, getBalance, getUpcomingBills } from '../tools/account';
import { queryTransactions, type QueryTransactionsInput } from '../tools/query';
import {
  lastStepAnswer,
  quotableValues,
  reportsLookup,
  summariseLookups,
  withoutTrailingPromise,
  type Lookup,
} from './last-step';

const transactions = loadTransactions();
const account = loadAccount();
const today = '2026-12-01';

const october = (overrides: Partial<QueryTransactionsInput>): QueryTransactionsInput => ({
  direction: null,
  from: '2026-10-01',
  to: '2026-10-31',
  category: null,
  merchant: null,
  minAmountNaira: null,
  groupBy: null,
  measure: 'sum',
  order: null,
  limit: null,
  ...overrides,
});
const query = (overrides: Partial<QueryTransactionsInput>): Lookup => ({
  toolName: 'query_transactions',
  output: queryTransactions(transactions, october(overrides)),
});

// The four lookups that ran for q077 before the step limit.
const balance: Lookup = { toolName: 'get_balance', output: getBalance(account) };
const bills: Lookup = { toolName: 'get_upcoming_bills', output: getUpcomingBills(account, today) };
const food = query({ category: 'food_dining' });
const transport = query({ category: 'transport' });
const q077 = [balance, bills, food, transport];

// The text the model wrote on the last step in 5 of 15 real runs.
const NON_ANSWER = 'Now I will check your groceries spending in October.';

// Seen once in 20 real runs after the first version of the check: two lookups
// reported, then the plan carried on in words, with food and transport left out.
const PARTIAL =
  'Your balance is ₦811,516.00 as of 26 November 2026. You have upcoming bills totaling approximately ₦56,186.00. ' +
  "Now, I'll check your food spending in October.";

test('quotableValues is the amounts of a result, or its period when nothing matched', () => {
  const values = quotableValues(bills.output);
  assert.ok(values.includes('₦56,186.00')); // totalFormatted
  assert.ok(values.includes('₦24,500.00')); // one bill's amountFormatted
  // Names, ids, raw dates and (when there are amounts) the period are not used.
  assert.ok(!values.includes('DSTV'));
  assert.ok(!values.includes('2026-12-01'));
  assert.ok(!values.includes('1 December 2026 to payday on 1 January 2027'));

  // Nothing matched: every amount is zero, which identifies nothing, so the period stands in.
  assert.deepEqual(quotableValues(query({ merchant: 'No Such Shop' }).output), ['1 October 2026 to 31 October 2026']);
});

test('a lookup is reported when the text quotes one of its values exactly', () => {
  assert.equal(reportsLookup(NON_ANSWER, food), false);
  assert.equal(reportsLookup('Food came to ₦18,500.00.', food), true);
  // The right amount for a different lookup does not count.
  assert.equal(reportsLookup('Food came to ₦18,500.00.', transport), false);
  // A lookup that matched nothing is reported by its period.
  const none = query({ merchant: 'No Such Shop' });
  assert.equal(reportsLookup('Nothing matched from 1 October 2026 to 31 October 2026.', none), true);
  assert.equal(reportsLookup('Nothing matched.', none), false);
  // Nothing quotable at all: cannot be checked, so it does not count against the text.
  assert.equal(reportsLookup('anything', { toolName: 'x', output: {} }), true);
});

test('an answer that reports some lookups and then carries on with the plan is replaced too', () => {
  const { text, replaced } = lastStepAnswer(PARTIAL, q077);

  assert.equal(replaced, true);
  // The two figures the model left out are in what the user gets.
  assert.ok(text.includes('₦18,500.00') && text.includes('₦28,400.00'));
  assert.ok(!text.includes("I'll check"));
});

test('a non-answer on the last step is replaced by one sentence per lookup', () => {
  const { text, replaced } = lastStepAnswer(NON_ANSWER, q077);

  assert.equal(replaced, true);
  assert.equal(
    text,
    'Here is what I looked up. ' +
      'Your balance is ₦811,516.00 as of 26 November 2026. ' +
      'Your bills due from 1 December 2026 to payday on 1 January 2027 total approximately ₦56,186.00 across 4 bills. ' +
      'Food & dining, 1 October 2026 to 31 October 2026: ₦18,500.00 across 3 transactions. ' +
      'Transport, 1 October 2026 to 31 October 2026: ₦28,400.00 across 2 transactions.',
  );
  // The model's sentence is gone, not kept in front of the summary.
  assert.ok(!text.includes('Now I will check'));
});

test('an answer that reports every lookup is kept exactly as the model wrote it', () => {
  const answer =
    'I have your balance as ₦811,516.00 as of 26 November 2026. Your upcoming bills total approximately ₦56,186.00. ' +
    'Food spending in October was ₦18,500.00, transport spending was ₦28,400.00.';
  assert.deepEqual(lastStepAnswer(answer, q077), { text: answer, replaced: false, trimmed: false });
});

// Seen in 2 of 28 real runs: every figure given, and then one more promise.
const COMPLETE = 'Your balance is ₦811,516.00. Bills total approximately ₦56,186.00. Food was ₦18,500.00, and transport was ₦28,400.00.';

test('a closing promise is cut off an answer that is otherwise complete', () => {
  const { text, replaced, trimmed } = lastStepAnswer(`${COMPLETE} Now I will check your groceries spending in October.`, q077);

  assert.equal(text, COMPLETE); // the model's answer, minus its last sentence
  assert.equal(replaced, false);
  assert.equal(trimmed, true);
});

test('withoutTrailingPromise cuts promises at the end only, and never an admission or a figure', () => {
  const cut = (text: string) => withoutTrailingPromise(text, q077);

  assert.equal(cut(`${COMPLETE} Next, I'll look up groceries. Let me check health too.`), COMPLETE);
  // What the last step is asked to say: which part could not be checked.
  const admission = `${COMPLETE} I could not check groceries or health.`;
  assert.equal(cut(admission), admission);
  assert.equal(cut(`${COMPLETE} I won't be able to check groceries.`), `${COMPLETE} I won't be able to check groceries.`);
  // A sentence with a figure in it is never cut, whatever its wording.
  assert.equal(cut('I will start with your balance, which is ₦811,516.00.'), 'I will start with your balance, which is ₦811,516.00.');
  // A promise in the middle is left alone: only the end is looked at.
  assert.equal(cut(`Let me list them. ${COMPLETE}`), `Let me list them. ${COMPLETE}`);
  // Nothing but a promise leaves nothing, which lastStepAnswer replaces with the summary.
  assert.equal(cut(NON_ANSWER), '');
});

test('with no successful lookup there is nothing to check against, so the text is kept', () => {
  // The promise is still cut, so the route's ordinary fallback sentence is what the user gets.
  assert.deepEqual(lastStepAnswer(NON_ANSWER, []), { text: '', replaced: false, trimmed: true });
  assert.deepEqual(lastStepAnswer('I found nothing.', []), { text: 'I found nothing.', replaced: false, trimmed: false });
  // A tool this file does not know, or an output in the wrong shape, is left out.
  assert.equal(summariseLookups([{ toolName: 'unknown_tool', output: { totalFormatted: '₦1.00' } }]), null);
  assert.equal(summariseLookups([{ toolName: 'query_transactions', output: null }]), null);
});

test('the summary covers each kind of lookup', () => {
  const one = (lookup: Lookup) => summariseLookups([lookup]) ?? '';

  // A ranking: the top groups by name, and how many there are in all.
  assert.match(one(query({ groupBy: 'category' })), /All spending, 1 October 2026 to 31 October 2026, by category, biggest first: .+ with ₦[\d,.]+ across \d+ transactions?; .+\(3 of \d+ shown\)\./);
  // A count has no amount in it.
  assert.match(one(query({ category: 'food_dining', measure: 'count' })), /Food & dining, .+: 3 transactions\.$/);
  // The largest purchase.
  assert.match(one(query({ measure: 'max', limit: 1 })), /: the largest was ₦[\d,.]+( at .+)?\.$/);
  // Money in minus money out, with the direction in the tool's words.
  assert.match(one(query({ measure: 'net' })), /Money in and out, .+: ₦[\d,.]+ came in and ₦[\d,.]+ went out, so more (came in than went out|went out than came in) by ₦[\d,.]+\.$/);
  // Nothing matched, and a period the data does not cover, are different sentences.
  assert.match(one(query({ merchant: 'No Such Shop' })), /nothing matched\.$/);
  assert.match(one(query({ from: '2025-01-01', to: '2025-01-31' })), /I have no transactions for that period\.$/);
  // An affordability check carries the verdict from canAfford and the fixed sentence.
  const affordable: Lookup = { toolName: 'check_affordability', output: checkAffordability(account, today, { amountNaira: 85_000 }) };
  assert.match(one(affordable), /For a price of ₦85,000\.00, .+ it fits, with ₦[\d,.]+ left .+ This counts your known recurring bills, not day-to-day spending before payday\.$/);
});

test('the same lookup made twice is reported once', () => {
  const summary = summariseLookups([food, food, balance]) ?? '';
  assert.equal(summary.split('Food & dining').length - 1, 1);
});
