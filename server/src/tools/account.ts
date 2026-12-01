/**
 * get_balance and get_upcoming_bills, as plain code. No AI in this file.
 *
 * Same split as tools/spending.ts: these are ordinary, testable functions. In
 * batch 2 they are described to the model as tools, and the model's only job
 * is to decide when to ask for them. Neither takes arguments from the model:
 * the account comes from our data and "today" from the server's clock, so
 * there is nothing here a model (or a planted instruction) can steer.
 */
import { formatNaira, type Account, type Category } from '@spending-assistant/shared';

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
    amountKobo: number;
    amountFormatted: string;
    estimated: boolean;
  }[];
};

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
      amountKobo: bill.amountKobo,
      amountFormatted: formatNaira(bill.amountKobo),
      estimated: bill.estimated,
    }));

  // Integer kobo, as everywhere: no floating-point drift.
  const totalKobo = bills.reduce((sum, bill) => sum + bill.amountKobo, 0);

  return {
    from: today,
    nextPayday: payday,
    daysUntilPayday: daysBetween(today, payday),
    totalKobo,
    totalFormatted: formatNaira(totalKobo),
    billCount: bills.length,
    includesEstimates: bills.some((bill) => bill.estimated),
    bills,
  };
}
