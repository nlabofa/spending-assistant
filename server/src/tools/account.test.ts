/**
 * Tests for the balance and upcoming-bills functions. Run with `pnpm test`.
 *
 * No model and no API key: like spending.test.ts, these check the half of a
 * tool call that we own. Every test passes its own "today", which is why the
 * functions take the date as a parameter.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BillsEvidenceSchema, type Account } from '@spending-assistant/shared';

import { loadAccount } from '../data/account';
import {
  checkAffordability,
  CheckAffordabilityInputSchema,
  getBalance,
  getUpcomingBills,
  nextPayday,
} from './account';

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

// --- check_affordability (P1 step 3) ---

test('₦85k shoes early in the month: affordable, with every figure shown', () => {
  // By hand: balance 811,516.00 − bills 56,186.00 = 755,330.00 available;
  // 755,330.00 − 85,000.00 = 670,330.00 left.
  const result = checkAffordability(account, '2026-12-02', { amountNaira: 85_000 });

  assert.equal(result.amountFormatted, '₦85,000.00');
  assert.equal(result.balanceFormatted, '₦811,516.00');
  assert.equal(result.billsBeforePaydayFormatted, '₦56,186.00');
  assert.equal(result.availableFormatted, '₦755,330.00');
  assert.equal(result.leftAfterPurchaseFormatted, '₦670,330.00');
  assert.equal(result.canAfford, true);
  assert.equal(result.shortfallKobo, 0);
  assert.equal(result.nextPayday, '2027-01-01');
  assert.equal(result.billCount, 4);
});

test('a price above what is left after bills: not affordable, with the shortfall', () => {
  // ₦800,000 is under the balance (811,516) but over what is available after
  // bills (755,330). This is the case the tool exists for: the balance alone
  // would say yes.
  const result = checkAffordability(account, '2026-12-02', { amountNaira: 800_000 });

  assert.equal(result.canAfford, false);
  assert.equal(result.leftAfterPurchaseFormatted, '-₦44,670.00');
  assert.equal(result.shortfallFormatted, '₦44,670.00');
});

test('a price equal to what is available is affordable, with nothing left', () => {
  const result = checkAffordability(account, '2026-12-02', { amountNaira: 755_330 });

  assert.equal(result.canAfford, true);
  assert.equal(result.leftAfterPurchaseKobo, 0);
});

test('the same price can be affordable late in the month and not early', () => {
  // Nothing about the purchase changed, only "today": by the 19th every bill
  // has gone out, so they no longer reduce what is available.
  const early = checkAffordability(account, '2026-12-02', { amountNaira: 800_000 });
  const late = checkAffordability(account, '2026-12-19', { amountNaira: 800_000 });

  assert.equal(early.canAfford, false);
  assert.equal(late.canAfford, true);
  assert.equal(late.billCount, 0);
});

test('kobo in the price are kept exactly', () => {
  // 19.99 * 100 is 1998.9999999999998 in floating point; cutting off the
  // decimals instead of rounding would lose a kobo.
  const result = checkAffordability(account, '2026-12-19', { amountNaira: 19.99 });

  assert.equal(result.amountKobo, 1_999);
  assert.equal(result.amountFormatted, '₦19.99');
});

test('the price schema rejects what a model might get wrong', () => {
  const parse = (value: unknown) => CheckAffordabilityInputSchema.safeParse(value).success;

  assert.equal(parse({ amountNaira: 85_000 }), true);
  assert.equal(parse({ amountNaira: 0 }), false); // not a purchase
  assert.equal(parse({ amountNaira: -500 }), false);
  assert.equal(parse({ amountNaira: '85k' }), false); // text, not a number
  assert.equal(parse({ amountNaira: 5_000_000_000 }), false); // over the ceiling
  assert.equal(parse({ amountNaira: 85_000, currency: 'USD' }), false); // unknown key
});

test('each bill says how far away it is from the real today, in words', () => {
  // 1 December: payday is 1 January, so all four bills are ahead.
  const result = getUpcomingBills(loadAccount(), '2026-12-01');
  assert.deepEqual(
    result.bills.map((bill) => [bill.name, bill.daysUntilDue, bill.dueInWords]),
    [
      ['DSTV', 11, 'in 11 days, on 12 December 2026'],
      ['Netflix', 14, 'in 14 days, on 15 December 2026'],
      ['Spotify', 15, 'in 15 days, on 16 December 2026'],
      ['MTN data', 17, 'in 17 days, on 18 December 2026'],
    ],
  );

  // On the due date itself and the day before, the phrase says so.
  const onTheDay = getUpcomingBills(loadAccount(), '2026-12-12').bills[0];
  assert.deepEqual([onTheDay?.name, onTheDay?.dueInWords], ['DSTV', 'today, 12 December 2026']);
  const dayBefore = getUpcomingBills(loadAccount(), '2026-12-11').bills[0];
  assert.deepEqual([dayBefore?.name, dayBefore?.dueInWords], ['DSTV', 'tomorrow, 12 December 2026']);
});

// --- P1 batch 5: the contract with the app ---

test('the bills result carries the window in words, starting at the server date', () => {
  // The app shows this line under a bills answer. It is parsed with the same
  // schema the app uses, so a renamed field fails here first.
  const evidence = BillsEvidenceSchema.parse(getUpcomingBills(loadAccount(), '2026-12-01'));
  assert.equal(evidence.period, '1 December 2026 to payday on 1 January 2027');
  assert.equal(evidence.billCount, 4);
});
