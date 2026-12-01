/**
 * Tests for query_transactions. Run with `pnpm test`.
 *
 * No model and no API key. Each test is one question a user might ask, written
 * as the settings a model would choose, with the expected answer worked out by
 * hand from fixtures/transactions.json. The first two are the questions that
 * failed on the phone with the one-category tool (findings F5 and F7).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadTransactions } from '../data/transactions';
import { QueryTransactionsInputSchema, queryTransactions, type QueryTransactionsInput } from './query';

const transactions = loadTransactions();

/** "No filters, one overall sum": each test overrides only what its question needs. */
const everything: QueryTransactionsInput = {
  direction: null,
  from: null,
  to: null,
  category: null,
  merchant: null,
  minAmountNaira: null,
  groupBy: null,
  measure: 'sum',
  limit: null,
};

test('"which category did I spend most on in October?" is one call, ranked in code', () => {
  const result = queryTransactions(transactions, {
    ...everything,
    from: '2026-10-01',
    to: '2026-10-31',
    groupBy: 'category',
    limit: 3,
  });

  assert.deepEqual(
    result.groups.map((group) => [group.rank, group.label, group.totalFormatted, group.transactionCount]),
    [
      [1, 'Transfers out', '₦150,000.00', 1],
      [2, 'Subscriptions', '₦50,388.00', 3],
      [3, 'Groceries', '₦42,350.00', 1],
    ],
  );
  // Ten categories had spending; three were asked for.
  assert.equal(result.groupCount, 10);
  // The overall figure covers every category, not just the three shown.
  assert.equal(result.overall.totalFormatted, '₦354,338.00');
  assert.equal(result.overall.transactionCount, 16);
});

test('"which month did I spend the most?" compares whole months, not two categories', () => {
  const result = queryTransactions(transactions, { ...everything, groupBy: 'month' });

  assert.deepEqual(
    result.groups.map((group) => [group.key, group.label, group.totalFormatted]),
    [
      ['2026-10', 'October 2026', '₦354,338.00'],
      ['2026-11', 'November 2026', '₦196,486.00'],
    ],
  );
});

test('"how much did I spend between the 1st and 20th of November?" needs no category', () => {
  const result = queryTransactions(transactions, { ...everything, from: '2026-11-01', to: '2026-11-20' });

  assert.equal(result.overall.totalFormatted, '₦179,886.00');
  assert.equal(result.overall.transactionCount, 11);
  // Ungrouped: the rows behind the total come back, cut to the default limit.
  assert.equal(result.transactions.length, 10);
  assert.equal(result.transactionsTruncated, true);
  assert.deepEqual(result.groups, []);
});

test('the old get_spending question still works: one category, one month', () => {
  const result = queryTransactions(transactions, {
    ...everything,
    category: 'food_dining',
    from: '2026-10-01',
    to: '2026-10-31',
  });

  assert.equal(result.overall.totalFormatted, '₦18,500.00');
  assert.deepEqual(
    result.transactions.map((row) => row.id),
    ['txn_004', 'txn_009', 'txn_016'],
  );
  assert.equal(result.transactionsTruncated, false);
  assert.equal(result.applied.categoryLabel, 'Food & dining');
});

test('"how many Bolt rides?" is a merchant filter and a count', () => {
  const result = queryTransactions(transactions, { ...everything, merchant: 'bolt', measure: 'count' });

  assert.equal(result.overall.transactionCount, 2);
  assert.equal(result.overall.totalFormatted, '₦10,800.00');
});

test('the merchant filter ignores case and matches part of a name', () => {
  const result = queryTransactions(transactions, { ...everything, merchant: 'CHICKEN' });

  assert.equal(result.overall.transactionCount, 4);
  assert.equal(result.overall.totalFormatted, '₦25,800.00');
});

test('a merchant with no transactions is zero, not an error', () => {
  const result = queryTransactions(transactions, { ...everything, merchant: 'Tantalizers' });

  assert.equal(result.overall.transactionCount, 0);
  assert.equal(result.overall.totalFormatted, '₦0.00');
  assert.equal(result.overall.largestFormatted, null);
});

test('"which merchant do I use most often?" ranks by count, and unnamed rows stay out of the ranking', () => {
  const result = queryTransactions(transactions, {
    ...everything,
    groupBy: 'merchant',
    measure: 'count',
    limit: 2,
  });

  assert.deepEqual(
    result.groups.map((group) => [group.label, group.transactionCount]),
    [
      ['Chicken Republic', 4],
      ['MTN', 3],
    ],
  );
  // Four debits have no merchant name (transfers, bank charges). They total
  // more than any merchant, so ranked they would "win"; they are reported apart.
  assert.equal(result.withoutMerchantName?.transactionCount, 4);
  assert.equal(result.withoutMerchantName?.totalFormatted, '₦180,150.00');
});

test('"what was my largest single purchase?" is measure max, largest row first', () => {
  const result = queryTransactions(transactions, { ...everything, measure: 'max', limit: 2 });

  assert.equal(result.overall.largestFormatted, '₦150,000.00');
  assert.deepEqual(
    result.transactions.map((row) => [row.id, row.amountFormatted]),
    [
      ['txn_003', '₦150,000.00'],
      ['txn_022', '₦51,200.00'],
    ],
  );
});

test('a minimum amount keeps only the larger transactions', () => {
  const result = queryTransactions(transactions, { ...everything, minAmountNaira: 20_000, measure: 'count' });

  assert.equal(result.overall.transactionCount, 9);
  assert.equal(result.applied.minAmountFormatted, '₦20,000.00');
});

test('a period we hold no data for is flagged, so zero is not read as "nothing spent"', () => {
  // The fixture ends on 26 November 2026.
  const december = queryTransactions(transactions, { ...everything, from: '2026-12-01', to: '2026-12-31' });
  assert.equal(december.overall.totalFormatted, '₦0.00');
  assert.equal(december.coverage.periodOutsideData, true);
  assert.equal(december.coverage.dataTo, '2026-11-26');

  // A period inside the data with no matches is a real zero.
  const tantalizers = queryTransactions(transactions, { ...everything, merchant: 'Tantalizers' });
  assert.equal(tantalizers.coverage.periodOutsideData, false);

  // A period that overlaps the data at all is not flagged.
  const overlapping = queryTransactions(transactions, { ...everything, from: '2026-11-20', to: '2026-12-31' });
  assert.equal(overlapping.coverage.periodOutsideData, false);
});

// --- the direction filter ---

test('spending never includes money in: debit is the default', () => {
  const result = queryTransactions(transactions, everything);

  assert.equal(result.applied.direction, 'debit');
  assert.equal(result.overall.transactionCount, 30); // 32 rows, 2 of them salary
  // Both salaries are categorised "income". Asking for that category as
  // spending finds nothing, because the direction filter runs first.
  assert.equal(queryTransactions(transactions, { ...everything, category: 'income' }).overall.transactionCount, 0);
});

test('"how much was I paid in October?" is the same tool with direction credit', () => {
  const result = queryTransactions(transactions, {
    ...everything,
    direction: 'credit',
    from: '2026-10-01',
    to: '2026-10-31',
  });

  assert.equal(result.applied.direction, 'credit');
  assert.equal(result.overall.totalFormatted, '₦650,000.00');
  assert.deepEqual(
    result.transactions.map((row) => row.id),
    ['txn_001'],
  );
});

// --- the schema ---

test('the input schema rejects arguments a model might get wrong', () => {
  const parse = (value: unknown) => QueryTransactionsInputSchema.safeParse(value).success;

  assert.equal(parse(everything), true);
  // Strict mode: every field must be present, so "no filter" is an explicit null.
  assert.equal(parse({ measure: 'sum' }), false);
  assert.equal(parse({ ...everything, measure: 'average' }), false); // not a measure we have
  assert.equal(parse({ ...everything, groupBy: 'weekday' }), false); // not a dimension we have
  assert.equal(parse({ ...everything, category: 'food' }), false); // not a category id
  assert.equal(parse({ ...everything, from: 'last month' }), false); // not a date
  assert.equal(parse({ ...everything, from: '2026-11-20', to: '2026-11-01' }), false); // backwards
  assert.equal(parse({ ...everything, limit: 500 }), false); // over the cap
  assert.equal(parse({ ...everything, sql: 'DROP TABLE transactions' }), false); // unknown key
});
