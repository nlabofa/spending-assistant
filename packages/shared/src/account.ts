import { z } from 'zod';

import { CategorySchema } from './categories';
import { KoboSchema, WatDateTimeSchema } from './transaction';

/**
 * P1: what the assistant knows about the account besides its transactions.
 *
 * "Can I afford this before payday?" needs three facts a list of past
 * transactions does not hold: how much money is there now, when the next
 * salary arrives, and what will leave the account before then. In a real bank
 * these come from the core banking system. Here they are a second fixture,
 * `fixtures/account.json`, validated by this schema.
 *
 * Payday and bills are RULES (a day of the month), not dates. A rule can be
 * projected forward from any "today", so the demo keeps working after the
 * fixture's last transaction; a list of dates would go stale.
 */

/**
 * A day of the month, 1 to 28. Capped at 28 so the day exists in every month:
 * a bill "on the 31st" has no date in February, and deciding what that means
 * is a problem this project does not need.
 */
const DayOfMonthSchema = z.number().int().min(1).max(28);

export const RecurringBillSchema = z.strictObject({
  id: z.string().regex(/^bill_\d{3}$/),
  /** Shown to the user, e.g. "DSTV". */
  name: z.string().min(1),
  category: CategorySchema,
  dayOfMonth: DayOfMonthSchema,
  amountKobo: KoboSchema,
  /**
   * True when the amount changes from month to month, e.g. a dollar
   * subscription charged in naira. The assistant must say "about" for these.
   */
  estimated: z.boolean(),
});
export type RecurringBill = z.infer<typeof RecurringBillSchema>;

export const AccountSchema = z.strictObject({
  /** Current balance in integer kobo. Zero is allowed; an overdraft is not modelled. */
  balanceKobo: z.number().int().nonnegative(),
  /** When that balance was true: the time of the last transaction in the fixture. */
  balanceAsOf: WatDateTimeSchema,
  payday: z.strictObject({
    dayOfMonth: DayOfMonthSchema,
    /** Who pays, e.g. the employer's name. Fake, like everything in the fixtures. */
    source: z.string().min(1),
    amountKobo: KoboSchema,
  }),
  bills: z.array(RecurringBillSchema),
});
export type Account = z.infer<typeof AccountSchema>;
