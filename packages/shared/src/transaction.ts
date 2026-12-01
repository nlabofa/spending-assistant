import { z } from 'zod';

import { CategorySchema } from './categories';

export const DirectionSchema = z.enum(['debit', 'credit']);
export type Direction = z.infer<typeof DirectionSchema>;

export const ChannelSchema = z.enum(['card', 'pos', 'transfer', 'ussd', 'web', 'direct_debit']);
export type Channel = z.infer<typeof ChannelSchema>;

/** ISO 8601 with the WAT offset, e.g. "2026-10-04T13:22:00+01:00". */
export const WatDateTimeSchema = z.iso
  .datetime({ offset: true })
  .refine((value) => value.endsWith('+01:00'), { message: 'date must use the WAT offset (+01:00)' });

/** Money is integer kobo (minor units), always positive. ₦1 = 100 kobo. */
export const KoboSchema = z.number().int().positive();

export const TransactionSchema = z.strictObject({
  id: z.string().regex(/^txn_\d{3}$/),
  date: WatDateTimeSchema,
  /** Raw bank-style text, messy on purpose. */
  narration: z.string().min(1),
  /** Clean merchant name if known (M2 can fill it). */
  merchant: z.string().min(1).nullable(),
  amountKobo: KoboSchema,
  currency: z.literal('NGN'),
  direction: DirectionSchema,
  channel: ChannelSchema,
  /** Hand-assigned ground-truth label. M2 predicts separately and never overwrites it. */
  category: CategorySchema.nullable(),
  balanceAfterKobo: z.number().int().optional(),
  memo: z.string().optional(),
  /** For dollar charges (P4). */
  originalAmount: z
    .strictObject({
      amount: z.number().positive(),
      currency: z.literal('USD'),
    })
    .optional(),
});
export type Transaction = z.infer<typeof TransactionSchema>;

export const TransactionListSchema = z.array(TransactionSchema);
