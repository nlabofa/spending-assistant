/**
 * query_transactions, as plain code. No AI in this file.
 *
 * P1's general tool. get_spending answered one question shape: "the total for
 * ONE category between two dates". Anything else ("biggest category", "top
 * merchant", "how many Bolt rides", "how much was I paid") needed a loop, a
 * sort or a comparison, and the model tried to do those itself by calling the
 * tool many times (findings F5 and F7).
 *
 * This tool is built around DIMENSIONS, not questions. Every one of those
 * questions is the same four operations with different settings:
 *
 *   1. filter   which transactions?    direction, dates, category, merchant, minimum amount
 *   2. group    split them by what?    category, month, merchant, or not at all
 *   3. measure  compute what?          sum, count, the largest single one, or net (in minus out)
 *   4. rank     in what order?         top N groups, biggest first or smallest first
 *
 * The model picks the settings. The filtering, grouping, adding and sorting all
 * happen here, where they can be tested and cannot skip a row.
 *
 * Reasoning in full: docs/tool-design.md, Q1 to Q3.
 */
import {
  CATEGORY_LABELS,
  CategorySchema,
  DirectionSchema,
  formatNaira,
  type Category,
  type Transaction,
} from '@spending-assistant/shared';
import { z } from 'zod';

const IsoDateSchema = z.iso.date();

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

/** How many groups or rows a result carries when the model does not say. */
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 20;

/**
 * The arguments of query_transactions.
 *
 * Every filter is `.nullable()`, not `.optional()`. With strict mode on, the
 * provider requires every field to be present in the arguments, so "no filter"
 * has to be an explicit `null`. That is a good property here: the model must
 * state "no category filter" instead of forgetting one, and the log shows it.
 *
 * Every value is still an enum, a validated date or a bounded number. The tool
 * is general, but there is no free-form query language for a model (or text
 * planted in a memo) to abuse.
 */
export const QueryTransactionsInputSchema = z
  .strictObject({
    direction: DirectionSchema.nullable().describe(
      'debit = money spent (the default when null). credit = money received, such as salary. Use credit only when the user asks about money coming in.',
    ),
    from: IsoDateSchema.nullable().describe('First day to include, as YYYY-MM-DD. null = from the start of the data.'),
    to: IsoDateSchema.nullable().describe(
      'Last day to include, as YYYY-MM-DD (inclusive). null = to the end of the data.',
    ),
    category: CategorySchema.nullable().describe('Only this category. null = all categories.'),
    merchant: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .nullable()
      .describe('Only this merchant, e.g. "Bolt" or "Chicken Republic". Matched ignoring case. null = all merchants.'),
    minAmountNaira: z
      .number()
      .positive()
      .max(1_000_000_000)
      .nullable()
      .describe('Only transactions of at least this many naira, as a plain number. null = any amount.'),
    groupBy: z
      .enum(['category', 'month', 'merchant'])
      .nullable()
      .describe(
        'Split the matching transactions into groups and rank them. Use it for "which category/month/merchant..." questions. null = one overall result.',
      ),
    measure: z
      .enum(['sum', 'count', 'max', 'net'])
      .describe(
        'What to compute and rank by. sum = total amount ("how much", "biggest"). count = number of transactions ("how many", "most often"). max = the largest single transaction. net = money in minus money out ("how much did I save", "what was left over", "did I spend more than I earned"); net counts both directions, so `direction` is ignored.',
      ),
    // Added after a real run. Asked for the SMALLEST category, the model asked
    // for the top 1 (the only order there was) and called the biggest category
    // the smallest. A ranking with one direction answers half the ranking
    // questions and invites a wrong answer to the other half.
    order: z
      .enum(['desc', 'asc'])
      .nullable()
      .describe(
        'Ranking order. desc = biggest first (the default when null). asc = smallest first: use it for "smallest", "least", "lowest", "cheapest".',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_LIMIT)
      .nullable()
      .describe(
        `How many groups (or transactions) to return, from the top of the ranking. null = ${DEFAULT_LIMIT}. Use 1 for "the biggest", or with order asc for "the smallest".`,
      ),
  })
  .refine((input) => input.from === null || input.to === null || input.from <= input.to, {
    message: '`from` must be on or before `to`',
    path: ['from'],
  });
export type QueryTransactionsInput = z.infer<typeof QueryTransactionsInputSchema>;

/** One transaction, cut down to what an answer needs. */
type Row = {
  id: string;
  date: string;
  merchant: string | null;
  category: Category | null;
  amountKobo: number;
  amountFormatted: string;
};

/**
 * Money in minus money out over one set of transactions (measure "net").
 *
 * Added after a real run. Asked "how much did I save in October?", the model
 * looked up income only and answered "you saved ₦650,000.00": the salary. The
 * honest answer needs income, spending and a subtraction, and the design rule
 * says a subtraction belongs in code. So does the comparison: `netIs` says
 * which side is bigger, so the model never has to compare two amounts.
 */
type Net = {
  moneyInKobo: number;
  moneyInFormatted: string;
  moneyOutKobo: number;
  moneyOutFormatted: string;
  /** In minus out. Negative when more went out than came in. */
  netKobo: number;
  /** The size of the difference, without a sign: `netIs` carries the direction in words. */
  netFormatted: string;
  netIs: 'more_in_than_out' | 'more_out_than_in' | 'equal';
};

/** The measures over one set of transactions. Every group and the overall result has them. */
type Measures = {
  transactionCount: number;
  /**
   * The sum of the amounts. For measure "net" the set holds debits AND
   * credits, so this is not "spending"; read `net` instead. (The model is not
   * sent this field for a net query: see queryForModel in ai/tools.ts.)
   */
  totalKobo: number;
  totalFormatted: string;
  /** The largest single transaction's amount; null when there are none. */
  largestKobo: number | null;
  largestFormatted: string | null;
  /** Only for measure "net"; null otherwise. */
  net: Net | null;
};

export type QueryTransactionsResult = {
  /**
   * What was actually applied, with the defaults filled in. Echoed back so an
   * answer can be checked against it: if the model asked for the wrong month
   * or counted credits, it shows here and in the app's status line.
   */
  applied: {
    /** "both" only for measure net, which counts money in and money out. */
    direction: 'debit' | 'credit' | 'both';
    from: string | null;
    to: string | null;
    category: Category | null;
    categoryLabel: string | null;
    merchant: string | null;
    minAmountFormatted: string | null;
    groupBy: 'category' | 'month' | 'merchant' | null;
    measure: 'sum' | 'count' | 'max' | 'net';
    order: 'desc' | 'asc';
    /**
     * The period in words, ready to be copied into the answer:
     * "18 November 2026 to 1 December 2026", or for no dates
     * "all the data held, 1 October 2026 to 26 November 2026".
     *
     * A prompt rule already asked the model to state the dates it used. On a
     * real run, asked about "the last two weeks", it called the right dates
     * and then answered "in the last two weeks, you spent...". Asking it to
     * turn 2026-11-18 into words and remember to include them is two chances
     * to skip. A finished phrase to copy is one.
     */
    period: string;
  };
  /**
   * The dates the data actually covers, and whether the requested period falls
   * entirely outside them. Found on a real run: asked "how much have I spent
   * this month?" in December, with data ending in November, the tool returned
   * ₦0.00 and the model said "you have not spent anything". Zero rows because
   * nothing was spent and zero rows because we hold no data look identical
   * unless the tool says which it is.
   */
  coverage: { dataFrom: string | null; dataTo: string | null; periodOutsideData: boolean };
  /** Over every matching transaction, whatever the grouping. */
  overall: Measures;
  /**
   * When groupBy is set: the groups, ranked by the measure in `applied.order`
   * (biggest first unless asc was asked for), cut to `limit`. Rank 1 is the
   * top of that order, so with asc it is the SMALLEST. Empty when groupBy is null.
   */
  groups: ({ rank: number; key: string; label: string } & Measures)[];
  /** How many groups exist in total, so "top 3 of 9" can be said honestly. */
  groupCount: number;
  /**
   * Only for groupBy "merchant": the transactions that have no merchant name
   * (transfers to people, bank charges). They are kept OUT of the ranking,
   * because "your top merchant is: no merchant name" is not an answer, but
   * reported here so the groups plus this still add up to `overall`.
   */
  withoutMerchantName: Measures | null;
  /**
   * When groupBy is null: the matching transactions (by amount for `max`, in
   * `applied.order`; otherwise oldest first), cut to `limit`. Empty when
   * grouping, and for `net` (a mixed list of debits and credits would be read
   * as a list of purchases). Kept small because every byte here is sent back to the
   * model as input tokens.
   */
  transactions: Row[];
  /** True when there were more matching transactions than `transactions` shows. */
  transactionsTruncated: boolean;
};

function netOf(rows: readonly Transaction[]): Net {
  const sumOf = (direction: Transaction['direction']) =>
    rows.filter((row) => row.direction === direction).reduce((sum, row) => sum + row.amountKobo, 0);
  const moneyInKobo = sumOf('credit');
  const moneyOutKobo = sumOf('debit');
  const netKobo = moneyInKobo - moneyOutKobo;
  return {
    moneyInKobo,
    moneyInFormatted: formatNaira(moneyInKobo),
    moneyOutKobo,
    moneyOutFormatted: formatNaira(moneyOutKobo),
    netKobo,
    // No minus sign for the model to drop or misread: the direction is a word.
    netFormatted: formatNaira(Math.abs(netKobo)),
    netIs: netKobo > 0 ? 'more_in_than_out' : netKobo < 0 ? 'more_out_than_in' : 'equal',
  };
}

function measuresOf(rows: readonly Transaction[], withNet: boolean): Measures {
  // Integer kobo, as everywhere: no floating-point drift.
  const totalKobo = rows.reduce((sum, row) => sum + row.amountKobo, 0);
  const largestKobo = rows.length === 0 ? null : Math.max(...rows.map((row) => row.amountKobo));
  return {
    transactionCount: rows.length,
    totalKobo,
    totalFormatted: formatNaira(totalKobo),
    largestKobo,
    largestFormatted: largestKobo === null ? null : formatNaira(largestKobo),
    net: withNet ? netOf(rows) : null,
  };
}

/** The number a group is ranked by. */
function rankValue(measures: Measures, measure: QueryTransactionsInput['measure']): number {
  if (measure === 'count') return measures.transactionCount;
  if (measure === 'max') return measures.largestKobo ?? 0;
  if (measure === 'net') return measures.net?.netKobo ?? 0;
  return measures.totalKobo;
}

/** The group a transaction falls into, as a stable key and a label for people. */
function groupOf(
  transaction: Transaction,
  groupBy: NonNullable<QueryTransactionsInput['groupBy']>,
): { key: string; label: string } {
  if (groupBy === 'month') {
    // "2026-10" from the local date. The label is built here so the model
    // does not have to turn a number into a month name.
    const key = transaction.date.slice(0, 7);
    return { key, label: `${MONTH_NAMES[Number(key.slice(5, 7)) - 1] ?? key} ${key.slice(0, 4)}` };
  }
  if (groupBy === 'category') {
    const category = transaction.category;
    return category === null
      ? { key: 'uncategorised', label: 'Uncategorised' }
      : { key: category, label: CATEGORY_LABELS[category] };
  }
  // Merchant. The caller has already set aside rows without a merchant name.
  const merchant = transaction.merchant ?? '';
  return { key: merchant.toLowerCase(), label: merchant };
}

/** "2026-11-18" as "18 November 2026". */
function humanDate(date: string): string {
  return `${Number(date.slice(8, 10))} ${MONTH_NAMES[Number(date.slice(5, 7)) - 1] ?? ''} ${date.slice(0, 4)}`;
}

/** The period that was applied, as a phrase for the answer. See `applied.period`. */
function periodInWords(from: string | null, to: string | null, dataFrom: string | null, dataTo: string | null): string {
  if (from !== null && to !== null) return from === to ? humanDate(from) : `${humanDate(from)} to ${humanDate(to)}`;
  if (from !== null) return `from ${humanDate(from)}`;
  if (to !== null) return `up to ${humanDate(to)}`;
  return dataFrom !== null && dataTo !== null
    ? `all the data held, ${humanDate(dataFrom)} to ${humanDate(dataTo)}`
    : 'all the data held';
}

function toRow(transaction: Transaction): Row {
  return {
    id: transaction.id,
    date: transaction.date,
    merchant: transaction.merchant,
    category: transaction.category,
    amountKobo: transaction.amountKobo,
    amountFormatted: formatNaira(transaction.amountKobo),
  };
}

/**
 * Filters, groups, measures and ranks transactions.
 *
 * Pure function: transactions in, result out, like getSpending(). It never
 * throws on "nothing matched": that is a valid answer (zero), not an error.
 */
export function queryTransactions(
  transactions: readonly Transaction[],
  input: QueryTransactionsInput,
): QueryTransactionsResult {
  // The default that keeps "spending" honest: unless the model asks for
  // credits on purpose, a salary or a refund is never counted.
  // Net is the one measure that needs both directions, so it ignores the filter.
  const isNet = input.measure === 'net';
  const direction = isNet ? 'both' : (input.direction ?? 'debit');
  // +1 sorts biggest first, -1 smallest first.
  const order = input.order ?? 'desc';
  const sign = order === 'asc' ? -1 : 1;
  const minAmountKobo = input.minAmountNaira === null ? null : Math.round(input.minAmountNaira * 100);
  const merchantNeedle = input.merchant === null ? null : input.merchant.toLowerCase();

  // 1. Filter.
  const matches = transactions.filter((transaction) => {
    if (direction !== 'both' && transaction.direction !== direction) return false;
    if (input.category !== null && transaction.category !== input.category) return false;
    if (minAmountKobo !== null && transaction.amountKobo < minAmountKobo) return false;

    if (merchantNeedle !== null) {
      // The clean merchant name when there is one; otherwise the raw bank
      // narration, so "Bolt" still finds a row nobody has labelled yet.
      const haystack = (transaction.merchant ?? transaction.narration).toLowerCase();
      if (!haystack.includes(merchantNeedle)) return false;
    }

    // Local calendar dates compared as strings, as in getSpending().
    const localDate = transaction.date.slice(0, 10);
    if (input.from !== null && localDate < input.from) return false;
    if (input.to !== null && localDate > input.to) return false;
    return true;
  });

  const limit = input.limit ?? DEFAULT_LIMIT;

  // What the data covers, for the "no data" versus "no spending" distinction.
  const allDates = transactions.map((transaction) => transaction.date.slice(0, 10)).sort();
  const dataFrom = allDates[0] ?? null;
  const dataTo = allDates[allDates.length - 1] ?? null;
  const periodOutsideData =
    dataFrom === null ||
    dataTo === null ||
    (input.from !== null && input.from > dataTo) ||
    (input.to !== null && input.to < dataFrom);

  const period = periodInWords(input.from, input.to, dataFrom, dataTo);

  // 2. Group, 3. measure, 4. rank.
  let groups: QueryTransactionsResult['groups'] = [];
  let groupCount = 0;
  let withoutMerchantName: Measures | null = null;
  if (input.groupBy !== null) {
    const groupBy = input.groupBy;

    // Rows with no merchant name cannot be ranked as a merchant. Set them
    // aside and report them separately (see the result type).
    const unnamed = groupBy === 'merchant' ? matches.filter((transaction) => transaction.merchant === null) : [];
    if (unnamed.length > 0) withoutMerchantName = measuresOf(unnamed, isNet);
    const rankable = groupBy === 'merchant' ? matches.filter((transaction) => transaction.merchant !== null) : matches;

    const buckets = new Map<string, { label: string; rows: Transaction[] }>();
    for (const transaction of rankable) {
      const { key, label } = groupOf(transaction, groupBy);
      const bucket = buckets.get(key) ?? { label, rows: [] };
      bucket.rows.push(transaction);
      buckets.set(key, bucket);
    }

    groupCount = buckets.size;
    groups = [...buckets.entries()]
      .map(([key, bucket]) => ({ key, label: bucket.label, ...measuresOf(bucket.rows, isNet) }))
      // Biggest first, or smallest first for order asc. Ties break on the key
      // so the order is the same every run: a ranking that reshuffles between
      // identical requests cannot be tested.
      .sort(
        (a, b) => sign * (rankValue(b, input.measure) - rankValue(a, input.measure)) || a.key.localeCompare(b.key),
      )
      .slice(0, limit)
      .map((group, index) => ({ rank: index + 1, ...group }));
  }

  // The rows behind an ungrouped answer.
  const ordered =
    input.measure === 'max'
      ? [...matches].sort((a, b) => sign * (b.amountKobo - a.amountKobo) || a.id.localeCompare(b.id))
      : matches; // the fixture is already in date order
  const showRows = input.groupBy === null && !isNet;
  const rows = showRows ? ordered.slice(0, limit).map(toRow) : [];

  return {
    // First on purpose: the server log shows only the start of a long result,
    // and the total is the part worth seeing there.
    overall: measuresOf(matches, isNet),
    applied: {
      direction,
      from: input.from,
      to: input.to,
      category: input.category,
      categoryLabel: input.category === null ? null : CATEGORY_LABELS[input.category],
      merchant: input.merchant,
      minAmountFormatted: minAmountKobo === null ? null : formatNaira(minAmountKobo),
      groupBy: input.groupBy,
      measure: input.measure,
      order,
      period,
    },
    coverage: { dataFrom, dataTo, periodOutsideData },
    groups,
    groupCount,
    withoutMerchantName,
    transactions: rows,
    transactionsTruncated: showRows && matches.length > rows.length,
  };
}
