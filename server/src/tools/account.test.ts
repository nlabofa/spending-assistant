/**
 * Tests for the balance and upcoming-bills functions. Run with `pnpm test`.
 *
 * No model and no API key: like spending.test.ts, these check the half of a
 * tool call that we own. Every test passes its own "today", which is why the
 * functions take the date as a parameter.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Account } from '@spending-assistant/shared';

import { loadAccount } from '../data/account';
import { getBalance, getUpcomingBills, nextPayday } from './account';

const account = loadAccount();

test('the balance is quoted with the date it was true', () => {
  const result = getBalance(account);

  assert.equal(result.balanceKobo, 81_151_600);
  assert.equal(result.balanceFormatted, '₦811,516.00');
  assert.equal(result.asOf, '2026-11-26');
});

test('the next payday is the 1st of next month', () => {
  assert.equal(nextPayday(account, '2026-11-26'), '2026-12-01');
  assert.equal(nextPayday(account, '2026-12-10'), '2027-01-01'); // crosses the year end
});

test('on payday itself, "before payday" means next month', () => {
  // Today's salary is treated as already in the balance.
  assert.equal(nextPayday(account, '2026-12-01'), '2027-01-01');
});

test('early in the month every bill is still to come, soonest first', () => {
  // Worked out by hand from fixtures/account.json:
  // DSTV 24,500 + Netflix 16,683 + Spotify 10,003 + MTN data 5,000.
  const result = getUpcomingBills(account, '2026-12-02');

  assert.equal(result.nextPayday, '2027-01-01');
  assert.equal(result.daysUntilPayday, 30);
  assert.deepEqual(
    result.bills.map((bill) => [bill.name, bill.dueDate]),
    [
      ['DSTV', '2026-12-12'],
      ['Netflix', '2026-12-15'],
      ['Spotify', '2026-12-16'],
      ['MTN data', '2026-12-18'],
    ],
  );
  assert.equal(result.totalKobo, 5_618_600);
  assert.equal(result.totalFormatted, '₦56,186.00');
  assert.equal(result.billCount, 4);
  assert.equal(result.includesEstimates, true);
});

test('bills already past this month are left out', () => {
  // On the 16th, DSTV (12th) and Netflix (15th) have gone; Spotify is due today.
  const result = getUpcomingBills(account, '2026-12-16');

  assert.deepEqual(
    result.bills.map((bill) => bill.name),
    ['Spotify', 'MTN data'],
  );
  assert.equal(result.totalKobo, 1_500_300);
});

test('a bill due today is counted', () => {
  const result = getUpcomingBills(account, '2026-12-18');

  assert.deepEqual(
    result.bills.map((bill) => [bill.name, bill.dueDate]),
    [['MTN data', '2026-12-18']],
  );
  assert.equal(result.includesEstimates, false);
});

test('late in the month nothing is due before payday', () => {
  // The fixture's own last day. Next month's bills fall after the salary.
  const result = getUpcomingBills(account, '2026-11-26');

  assert.equal(result.nextPayday, '2026-12-01');
  assert.equal(result.daysUntilPayday, 5);
  assert.equal(result.billCount, 0);
  assert.equal(result.totalFormatted, '₦0.00');
  assert.equal(result.includesEstimates, false);
});

test('a bill due on payday is not counted, and one before a mid-month payday is', () => {
  // A different account: paid on the 25th, with bills either side of it.
  const midMonth: Account = {
    ...account,
    payday: { ...account.payday, dayOfMonth: 25 },
    bills: [
      { id: 'bill_001', name: 'Rent', category: 'rent_housing', dayOfMonth: 25, amountKobo: 10_000_000, estimated: false },
      { id: 'bill_002', name: 'Gym', category: 'health', dayOfMonth: 5, amountKobo: 1_500_000, estimated: false },
    ],
  };

  // From 28 Nov the next payday is 25 Dec. The gym (5 Dec) falls before it;
  // rent falls on it, when the salary has arrived.
  const result = getUpcomingBills(midMonth, '2026-11-28');

  assert.equal(result.nextPayday, '2026-12-25');
  assert.deepEqual(
    result.bills.map((bill) => [bill.name, bill.dueDate]),
    [['Gym', '2026-12-05']],
  );
});
