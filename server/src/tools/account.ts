/**
 * get_balance, get_upcoming_bills and check_affordability, as plain code. No AI
 * in this file.
 *
 * Same split as tools/spending.ts: these are ordinary, testable functions.
 * ai/tools.ts describes them to the model as tools, and the model's only job is
 * to decide when to ask for them. The first two take no arguments from the
 * model: the account comes from our data and "today" from the server's clock,
 * so there is nothing in them a model (or a planted instruction) can steer.
 * check_affordability takes exactly one: the price.
 */
import { formatNaira, type Account, type Category } from '@spending-assistant/shared';
import { z } from 'zod';

/** A calendar date as "YYYY-MM-DD", e.g. "2026-12-01". Nigerian local date. */
type IsoDate = string;

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * The first date on or after `from` that falls on `dayOfMonth`.
 *
 * Done with integers on the year, month and day, not with Date objects, for
 * the same reason as in getSpending(): a Date carries a time zone and can land
 * on the wrong calendar day. dayOfMonth is at most 28 (the schema enforces
 * it), so the day always exists and no month-length table is needed.
 */
function nextOccurrence(from: IsoDate, dayOfMonth: number): IsoDate {
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const day = Number(from.slice(8, 10));

  // Already past it this month: the next one is next month.
  if (day > dayOfMonth) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return `${year}-${pad(month)}-${pad(dayOfMonth)}`;
}

/** The day after `date`. */
function nextDay(date: IsoDate): IsoDate {
  // Date.UTC here is only a day counter: both ends are UTC midnight, so no
  // time zone or daylight-saving shift can creep in.
  const next = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)) + 1));
  return next.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to`. 0 when they are the same day. */
function daysBetween(from: IsoDate, to: IsoDate): number {
  const utc = (date: IsoDate) =>
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

/**
 * The next payday strictly AFTER today.
 *
 * If today is payday, "before payday" means before next month's: this month's
 * salary is treated as already in the balance.
 */
export function nextPayday(account: Account, today: IsoDate): IsoDate {
  return nextOccurrence(nextDay(today), account.payday.dayOfMonth);
}

export type GetBalanceResult = {
  /** Exact balance in kobo: what code should use. */
  balanceKobo: number;
  /** The same balance as text, e.g. "₦811,516.00": what the model should quote. */
  balanceFormatted: string;
  /**
   * The date the balance was true. Returned so the answer can say "as of
   * 26 November": a balance without a date invites the user to assume it is
   * live, and in this project it is a fixture.
   */
  asOf: IsoDate;
};

export function getBalance(account: Account): GetBalanceResult {
  return {
    balanceKobo: account.balanceKobo,
    balanceFormatted: formatNaira(account.balanceKobo),
    // The fixture time carries the +01:00 offset, so its first ten characters
    // are the local date.
    asOf: account.balanceAsOf.slice(0, 10),
  };
}

export type GetUpcomingBillsResult = {
  /** The first day counted: today. */
  from: IsoDate;
  /** The next payday. Bills due ON this day are not counted: the salary has arrived by then. */
  nextPayday: IsoDate;
  /**
   * The window in words, for the app to show under the answer:
   * "1 December 2026 to payday on 1 January 2027". It starts at the SERVER's
   * today, so a user who typed a different date can see which one was used
   * (finding F20). The model is not sent this field: see billsForModel.
   */
  period: string;
  daysUntilPayday: number;
  /** Exact total in kobo: what code should use. */
  totalKobo: number;
  /** The same total as text: what the model should quote. */
  totalFormatted: string;
  billCount: number;
  /** True if any bill in the total is an estimate, so the answer should say "about". */
  includesEstimates: boolean;
  /** The bills behind the total, soonest first, so an answer can be traced and checked. */
  bills: {
    name: string;
    category: Category;
    dueDate: IsoDate;
    /** Whole days from `today` to the due date. 0 means it is due today. */
    daysUntilDue: number;
    /**
     * When the bill is due, as a phrase to copy: "in 14 days, on 15 December 2026".
     *
     * Found on a real run: the user wrote "Today is 15 December" and asked
     * what was due. The tool used the server's date, but the model, holding
     * only "2026-12-15" for Netflix, wrote "due today". With the distance from
     * the real today stated in the result, there is nothing left to work out,
     * and nothing for a date in the user's message to attach itself to.
     */
    dueInWords: string;
    amountKobo: number;
    amountFormatted: string;
    estimated: boolean;
  }[];
};

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "2026-12-15" as "15 December 2026". */
const inWords = (date: IsoDate) =>
  `${Number(date.slice(8, 10))} ${MONTH_NAMES[Number(date.slice(5, 7)) - 1] ?? ''} ${date.slice(0, 4)}`;

/** "in 14 days, on 15 December 2026"; "today, 1 December 2026"; "tomorrow, 2 December 2026". */
function dueInWords(dueDate: IsoDate, daysUntilDue: number): string {
  const date = inWords(dueDate);
  if (daysUntilDue === 0) return `today, ${date}`;
  if (daysUntilDue === 1) return `tomorrow, ${date}`;
  return `in ${daysUntilDue} days, on ${date}`;
}

/**
 * The recurring bills due from today up to (not including) the next payday.
 *
 * `today` is a parameter, not `new Date()` inside the function, so tests can
 * pick any date and get the same result every run.
 *
 * A bill due today is counted. We cannot know from a rule whether today's
 * charge has already gone out, and for "can I afford this?" the safe mistake
 * is to count a bill twice, not to miss one.
 *
 * Payday is at most one month away, so each bill appears at most once.
 */
export function getUpcomingBills(account: Account, today: IsoDate): GetUpcomingBillsResult {
  const payday = nextPayday(account, today);

  const bills = account.bills
    .map((bill) => ({ bill, dueDate: nextOccurrence(today, bill.dayOfMonth) }))
    // ISO dates sort and compare correctly as plain strings.
    .filter(({ dueDate }) => dueDate < payday)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.bill.id.localeCompare(b.bill.id))
    .map(({ bill, dueDate }) => ({
      name: bill.name,
      category: bill.category,
      dueDate,
      daysUntilDue: daysBetween(today, dueDate),
      dueInWords: dueInWords(dueDate, daysBetween(today, dueDate)),
      amountKobo: bill.amountKobo,
      amountFormatted: formatNaira(bill.amountKobo),
      estimated: bill.estimated,
    }));

  // Integer kobo, as everywhere: no floating-point drift.
  const totalKobo = bills.reduce((sum, bill) => sum + bill.amountKobo, 0);

  return {
    from: today,
    nextPayday: payday,
    period: `${inWords(today)} to payday on ${inWords(payday)}`,
    daysUntilPayday: daysBetween(today, payday),
    totalKobo,
    totalFormatted: formatNaira(totalKobo),
    billCount: bills.length,
    includesEstimates: bills.some((bill) => bill.estimated),
    bills,
  };
}

/**
 * The one argument of check_affordability: the price.
 *
 * This is the model's whole contribution to the calculation: reading "₦85k",
 * "85,000 naira" or "eighty-five thousand" out of a sentence and writing
 * 85000. That is reading messy text, which models are good at. Everything
 * after it is subtraction, which they are not, so it happens in code.
 *
 * Naira, not kobo, because that is the unit in the user's sentence: asking the
 * model to multiply by 100 would be asking it to do arithmetic.
 */
export const CheckAffordabilityInputSchema = z.strictObject({
  amountNaira: z
    .number()
    .positive()
    // A ceiling so a mistyped or invented number cannot overflow integer kobo.
    .max(1_000_000_000)
    .describe('The price of the purchase in naira, as a plain number. "₦85k" is 85000. No currency sign or commas.'),
});
export type CheckAffordabilityInput = z.infer<typeof CheckAffordabilityInputSchema>;

export type CheckAffordabilityResult = {
  /** The price as our code understood it. Shown back so a misread "85k" is visible. */
  amountKobo: number;
  amountFormatted: string;

  balanceKobo: number;
  balanceFormatted: string;
  balanceAsOf: IsoDate;

  nextPayday: IsoDate;
  daysUntilPayday: number;

  /** Recurring bills due before payday, from getUpcomingBills(). */
  billsBeforePaydayKobo: number;
  billsBeforePaydayFormatted: string;
  billCount: number;
  includesEstimates: boolean;
  bills: GetUpcomingBillsResult['bills'];

  /** balance − bills: what is free before the purchase. */
  availableKobo: number;
  availableFormatted: string;

  /** balance − bills − price. Negative when the purchase does not fit. */
  leftAfterPurchaseKobo: number;
  leftAfterPurchaseFormatted: string;

  /**
   * The verdict, decided here and not by the model: true when the price fits
   * in what is left after the known bills. A boolean cannot be mis-subtracted.
   */
  canAfford: boolean;
  /** How much is missing when canAfford is false; 0 otherwise. */
  shortfallKobo: number;
  shortfallFormatted: string;
};

/**
 * "Can I afford this before payday?", as arithmetic.
 *
 *   available          = balance − bills due before the next payday
 *   left after buying  = available − price
 *   can afford         = left after buying is not negative
 *
 * It reuses getBalance() and getUpcomingBills() so the three tools can never
 * disagree about the balance or which bills count.
 *
 * What it does NOT count: day-to-day spending between now and payday (food,
 * transport). Only declared recurring bills are known in advance. The prompt
 * tells the model to say so, because "you can afford it" without that caveat
 * would overstate what was checked.
 */
export function checkAffordability(
  account: Account,
  today: IsoDate,
  input: CheckAffordabilityInput,
): CheckAffordabilityResult {
  const balance = getBalance(account);
  const upcoming = getUpcomingBills(account, today);

  // The only place naira becomes kobo. Math.round because 19.99 * 100 is
  // 1998.9999999999998 in floating point; after this line everything is integers.
  const amountKobo = Math.round(input.amountNaira * 100);

  const availableKobo = balance.balanceKobo - upcoming.totalKobo;
  const leftAfterPurchaseKobo = availableKobo - amountKobo;
  const shortfallKobo = leftAfterPurchaseKobo < 0 ? -leftAfterPurchaseKobo : 0;

  return {
    amountKobo,
    amountFormatted: formatNaira(amountKobo),

    balanceKobo: balance.balanceKobo,
    balanceFormatted: balance.balanceFormatted,
    balanceAsOf: balance.asOf,

    nextPayday: upcoming.nextPayday,
    daysUntilPayday: upcoming.daysUntilPayday,

    billsBeforePaydayKobo: upcoming.totalKobo,
    billsBeforePaydayFormatted: upcoming.totalFormatted,
    billCount: upcoming.billCount,
    includesEstimates: upcoming.includesEstimates,
    bills: upcoming.bills,

    availableKobo,
    availableFormatted: formatNaira(availableKobo),

    leftAfterPurchaseKobo,
    leftAfterPurchaseFormatted: formatNaira(leftAfterPurchaseKobo),

    canAfford: leftAfterPurchaseKobo >= 0,
    shortfallKobo,
    shortfallFormatted: formatNaira(shortfallKobo),
  };
}
