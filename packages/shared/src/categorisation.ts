import { z } from 'zod';

import { CategorySchema } from './categories';
import { TransactionSchema } from './transaction';

/**
 * What the model must return for one transaction.
 *
 * This one schema does two jobs:
 *  1. It is converted to JSON Schema and sent to the model, so the model is
 *     constrained to this shape ("structured output").
 *  2. The model's reply is parsed against it again on our side. A model is an
 *     untrusted source, so we validate its output like any other external input.
 *
 * The `.describe()` texts travel with the JSON Schema. They are part of the
 * prompt: the model reads them to decide what to put in each field.
 */
export const CategorisationSchema = z.strictObject({
  category: CategorySchema.describe('The single best-fitting spending category'),
  merchant: z
    .string()
    .min(1)
    .nullable()
    .describe(
      'Clean merchant or biller name, e.g. "Chicken Republic". null for transfers to people, bank fees, or when no merchant is identifiable',
    ),
  // Self-reported by the model. It is a hint for "ask the user" flows, not a
  // calibrated probability; M5 evals will show how far it can be trusted.
  confidence: z.number().min(0).max(1).describe('How sure you are of the category, from 0 to 1'),
});
export type Categorisation = z.infer<typeof CategorisationSchema>;

/**
 * The only transaction fields the categoriser needs.
 *
 * TransactionSchema is strict (unknown keys are an error) and `.pick()` keeps
 * that. Re-wrapping the picked fields in `z.object()` makes this schema drop
 * unknown keys instead, so a caller can POST a whole Transaction. Dropped keys
 * include the hand-assigned `category` label: it can never reach the model,
 * which keeps the "agreement with labels" number honest.
 */
export const CategoriseInputSchema = z.object(
  TransactionSchema.pick({
    id: true,
    narration: true,
    amountKobo: true,
    direction: true,
    channel: true,
  }).shape,
);
export type CategoriseInput = z.infer<typeof CategoriseInputSchema>;

/** One model call per transaction, so cap the batch to cap cost and latency. */
export const MAX_CATEGORISE_BATCH = 50;

/** POST /categorise body: one transaction, or an array of them. */
export const CategoriseRequestSchema = z.union([
  CategoriseInputSchema,
  z.array(CategoriseInputSchema).min(1).max(MAX_CATEGORISE_BATCH),
]);

/** One result: the model's answer plus the id it belongs to. */
export const CategoriseResultSchema = CategorisationSchema.extend({
  id: TransactionSchema.shape.id,
});
export type CategoriseResult = z.infer<typeof CategoriseResultSchema>;

/** POST /categorise response. Always a list, even for a single input. */
export const CategoriseResponseSchema = z.strictObject({
  results: z.array(CategoriseResultSchema),
});
export type CategoriseResponse = z.infer<typeof CategoriseResponseSchema>;
