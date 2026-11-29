/**
 * get_spending, as plain code. No AI in this file.
 *
 * This is the half of a "tool call" that we own: a normal, testable function.
 * The model's only job (M3) is to choose the arguments. The numbers always come
 * from here, because language models are unreliable at arithmetic and will
 * happily invent a plausible total.
 */
import { CategorySchema, formatNaira, type Transaction } from '@spending-assistant/shared';
import { z } from 'zod';

/** A calendar date like "2026-10-01". Also rejects impossible dates such as 2026-02-30. */
const IsoDateSchema = z.iso.date();

/**
 * The arguments of get_spending.
 *
 * Like CategorisationSchema in M2, this schema does two jobs: it is sent to the
 * model as JSON Schema (so the model knows what arguments exist), and the
 * model's chosen arguments are validated against it before our code runs.
 * The `.describe()` texts are read by the model.
 */
export const GetSpendingInputSchema = z
  .strictObject({
    category: CategorySchema.describe('The spending category to total'),
    from: IsoDateSchema.describe('First day to include, as YYYY-MM-DD (Nigerian local date)'),
    to: IsoDateSchema.describe(
      'Last day to include, as YYYY-MM-DD (inclusive). For a whole month use its last day, e.g. 2026-10-31',
    ),
  })
  // A rule JSON Schema cannot express. It still runs on our side, so a model
  // that sends from > to gets an error back instead of a silent zero.
  .refine((input) => input.from <= input.to, {
    message: '`from` must be on or before `to`',
    path: ['from'],
  });
export type GetSpendingInput = z.infer<typeof GetSpendingInputSchema>;

export type GetSpendingResult = {
  category: GetSpendingInput['category'];
  from: string;
  to: string;
  /** Exact total in kobo: what code should use. */
  totalKobo: number;
  /** The same total as text, e.g. "₦18,500.00": what the model should quote. */
  totalFormatted: string;
  transactionCount: number;
  /** The rows behind the total, so an answer can be traced and checked. */
  transactions: {
    id: string;
    date: string;
    merchant: string | null;
    amountKobo: number;
    amountFormatted: string;
  }[];
};

/**
 * Totals the debits in one category between two dates (both inclusive).
 *
 * Pure function: transactions in, result out. It takes the list as a parameter
 * (instead of importing the fixture) so tests can pass their own rows, and so
 * M5b can pass stored transactions without changing this code.
 */
export function getSpending(
  transactions: readonly Transaction[],
  input: GetSpendingInput,
): GetSpendingResult {
  const matches = transactions.filter((transaction) => {
    // "Spending" means money out. A refund or salary credit is never spending,
    // whatever its category.
    if (transaction.direction !== 'debit') return false;

    // Until M5b this is the hand-assigned fixture label, not a model prediction.
    if (transaction.category !== input.category) return false;

    // Every fixture date carries the +01:00 (WAT) offset, so its first ten
    // characters are already the local calendar date. Comparing those strings
    // avoids Date objects and the time-zone bugs they bring: a purchase at
    // 00:01 WAT on 15 Oct is still 14 Oct in UTC.
    const localDate = transaction.date.slice(0, 10);
    return localDate >= input.from && localDate <= input.to;
  });

  // Integer kobo, so there is no floating-point drift (0.1 + 0.2 !== 0.3).
  const totalKobo = matches.reduce((sum, transaction) => sum + transaction.amountKobo, 0);

  return {
    category: input.category,
    from: input.from,
    to: input.to,
    totalKobo,
    totalFormatted: formatNaira(totalKobo),
    transactionCount: matches.length,
    transactions: matches.map((transaction) => ({
      id: transaction.id,
      date: transaction.date,
      merchant: transaction.merchant,
      amountKobo: transaction.amountKobo,
      amountFormatted: formatNaira(transaction.amountKobo),
    })),
  };
}
