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

import { QueryEvidenceSchema } from '@spending-assistant/shared';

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
  order: null,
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

// --- order and net: added after the question bank run of 1 December 2026 ---

test('"what is my smallest category?" is the same ranking, smallest first', () => {
  // On a real run, with no order setting, the model asked for the top 1 and
  // called it the smallest (question q018 in evals/questions.json).
  const result = queryTransactions(transactions, { ...everything, groupBy: 'category', order: 'asc', limit: 2 });

  assert.equal(result.applied.order, 'asc');
  assert.deepEqual(
    result.groups.map((group) => [group.rank, group.label, group.totalFormatted]),
    [
      [1, 'Fees & charges', '₦150.00'],
      [2, 'Health', '₦8,750.00'],
    ],
  );
});

test('order defaults to biggest first, and also orders the rows of a "max" query', () => {
  assert.equal(queryTransactions(transactions, { ...everything, groupBy: 'category' }).applied.order, 'desc');

  // "My smallest transaction": measure max, smallest first.
  const smallest = queryTransactions(transactions, { ...everything, measure: 'max', order: 'asc', limit: 1 });
  assert.deepEqual(
    smallest.transactions.map((row) => [row.id, row.amountFormatted]),
    [['txn_002', '₦50.00']],
  );
});

test('"how much did I save in October?" is money in minus money out, subtracted in code', () => {
  // On a real run the model looked up income only and reported the salary as
  // savings (q031). direction is set to credit here on purpose: net ignores it.
  const result = queryTransactions(transactions, {
    ...everything,
    direction: 'credit',
    from: '2026-10-01',
    to: '2026-10-31',
    measure: 'net',
  });

  assert.equal(result.applied.direction, 'both');
  assert.deepEqual(result.overall.net, {
    moneyInKobo: 65_000_000,
    moneyInFormatted: '₦650,000.00',
    moneyOutKobo: 35_433_800,
    moneyOutFormatted: '₦354,338.00',
    netKobo: 29_566_200,
    netFormatted: '₦295,662.00',
    netIs: 'more_in_than_out',
  });
  // A mixed list of debits and credits would read as a list of purchases.
  assert.deepEqual(result.transactions, []);
  assert.equal(result.transactionsTruncated, false);
});

test('net can be ranked: "which month did I save the most?"', () => {
  const result = queryTransactions(transactions, { ...everything, groupBy: 'month', measure: 'net' });

  assert.deepEqual(
    result.groups.map((group) => [group.rank, group.label, group.net?.netFormatted]),
    [
      [1, 'November 2026', '₦453,514.00'],
      [2, 'October 2026', '₦295,662.00'],
    ],
  );
});

test('when more went out than came in, net says so in a word, not a minus sign', () => {
  // Groceries has spending and no income, so this is the "overspent" shape.
  const net = queryTransactions(transactions, { ...everything, category: 'groceries', measure: 'net' }).overall.net;

  assert.equal(net?.netKobo, -9_355_000);
  assert.equal(net?.netFormatted, '₦93,550.00');
  assert.equal(net?.netIs, 'more_out_than_in');
});

test('net is null for every other measure', () => {
  assert.equal(queryTransactions(transactions, everything).overall.net, null);
});

test('the schema requires order to be stated, and rejects unknown values', () => {
  const parse = (input: unknown) => QueryTransactionsInputSchema.safeParse(input).success;
  const withoutOrder = Object.fromEntries(Object.entries(everything).filter(([key]) => key !== 'order'));

  assert.equal(parse(everything), true);
  assert.equal(parse({ ...everything, order: 'asc', measure: 'net' }), true);
  assert.equal(parse(withoutOrder), false); // strict mode: null must be explicit
  assert.equal(parse({ ...everything, order: 'smallest' }), false);
  assert.equal(parse({ ...everything, measure: 'average' }), false);
});

test('the period that was applied comes back in words, ready to copy into the answer', () => {
  const period = (from: string | null, to: string | null) =>
    queryTransactions(transactions, { ...everything, from, to }).applied.period;

  // "The last two weeks" on 1 December: the model must say these dates (q041).
  assert.equal(period('2026-11-18', '2026-12-01'), '18 November 2026 to 1 December 2026');
  assert.equal(period('2026-11-30', '2026-11-30'), '30 November 2026'); // one day
  assert.equal(period('2026-11-01', null), 'from 1 November 2026');
  assert.equal(period(null, '2026-10-31'), 'up to 31 October 2026');
  // No dates: say so, and say what "all" covers.
  assert.equal(period(null, null), 'all the data held, 1 October 2026 to 26 November 2026');
});

// --- P1 batch 5: the contract with the app ---

test('a real result parses with the schema the app uses to draw rows under an answer', () => {
  // The app reads the period, the count and the rows from the tool result. If
  // a field it needs is renamed here, this fails before the phone shows nothing.
  const evidence = QueryEvidenceSchema.parse(
    queryTransactions(transactions, { ...everything, category: 'food_dining', from: '2026-10-01', to: '2026-10-31' }),
  );
  assert.equal(evidence.applied.period, '1 October 2026 to 31 October 2026');
  assert.equal(evidence.applied.direction, 'debit');
  assert.equal(evidence.applied.categoryLabel, 'Food & dining');
  assert.equal(evidence.applied.merchant, null);
  assert.equal(evidence.overall.transactionCount, 3);
  assert.equal(evidence.transactions.length, 3);
  assert.equal(evidence.transactionsTruncated, false);
  // Each row carries the amount as text, formatted on the server.
  assert.match(evidence.transactions[0]?.amountFormatted ?? '', /^₦[\d,]+\.\d{2}$/);

  // A grouped result has a period and a count, and no rows to draw.
  const grouped = QueryEvidenceSchema.parse(queryTransactions(transactions, { ...everything, groupBy: 'category' }));
  assert.deepEqual(grouped.transactions, []);
});
