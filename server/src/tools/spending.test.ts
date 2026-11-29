/**
 * Tests for the deterministic half of the tool. Run with `pnpm test`.
 *
 * These use Node's built-in test runner (no extra dependency). They need no
 * API key: the point of keeping the maths in code is that it can be tested
 * like any other function. The model's side is tested by evals in M5.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadTransactions } from '../data/transactions';
import { GetSpendingInputSchema, getSpending } from './spending';

const transactions = loadTransactions();

test('food in October is ₦18,500 across three transactions', () => {
  // The headline demo question. Worked out by hand from the fixture:
  // 6,800 (txn_004) + 4,500 (txn_009) + 7,200 (txn_016).
  const result = getSpending(transactions, {
    category: 'food_dining',
    from: '2026-10-01',
    to: '2026-10-31',
  });

  assert.equal(result.totalKobo, 1_850_000);
  assert.equal(result.totalFormatted, '₦18,500.00');
  assert.equal(result.transactionCount, 3);
  assert.deepEqual(
    result.transactions.map((transaction) => transaction.id),
    ['txn_004', 'txn_009', 'txn_016'],
  );
});

test('both ends of the date range are inclusive', () => {
  // txn_004 is on 4 Oct at 13:22 WAT.
  const onTheDay = getSpending(transactions, {
    category: 'food_dining',
    from: '2026-10-04',
    to: '2026-10-04',
  });
  assert.deepEqual(
    onTheDay.transactions.map((transaction) => transaction.id),
    ['txn_004'],
  );
});

test('dates are compared in Nigerian local time, not UTC', () => {
  // txn_011 (Netflix) is at 00:01 WAT on 15 Oct, which is 23:01 UTC on 14 Oct.
  const on15th = getSpending(transactions, {
    category: 'subscriptions',
    from: '2026-10-15',
    to: '2026-10-15',
  });
  assert.deepEqual(
    on15th.transactions.map((transaction) => transaction.id),
    ['txn_011'],
  );
});

test('credits are never counted as spending', () => {
  // Both salary credits are labelled income. Spending on "income" is zero.
  const result = getSpending(transactions, {
    category: 'income',
    from: '2026-10-01',
    to: '2026-11-30',
  });
  assert.equal(result.totalKobo, 0);
  assert.equal(result.transactionCount, 0);
});

test('a range with no data returns zero, not an error', () => {
  const result = getSpending(transactions, {
    category: 'food_dining',
    from: '2025-01-01',
    to: '2025-01-31',
  });
  assert.equal(result.totalKobo, 0);
  assert.equal(result.totalFormatted, '₦0.00');
});

test('the input schema rejects arguments a model might get wrong', () => {
  const valid = { category: 'food_dining', from: '2026-10-01', to: '2026-10-31' };
  assert.equal(GetSpendingInputSchema.safeParse(valid).success, true);

  // Not one of our categories.
  assert.equal(GetSpendingInputSchema.safeParse({ ...valid, category: 'food' }).success, false);
  // A date in words, and a date that does not exist.
  assert.equal(GetSpendingInputSchema.safeParse({ ...valid, from: 'October' }).success, false);
  assert.equal(GetSpendingInputSchema.safeParse({ ...valid, to: '2026-10-32' }).success, false);
  // Range the wrong way round.
  assert.equal(
    GetSpendingInputSchema.safeParse({ ...valid, from: '2026-10-31', to: '2026-10-01' }).success,
    false,
  );
  // An argument we never defined.
  assert.equal(GetSpendingInputSchema.safeParse({ ...valid, merchant: 'KFC' }).success, false);
});
