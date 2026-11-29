/**
 * Tool definitions: how the model is told about functions it may ask us to run.
 *
 * A "tool" is three things:
 *   - description  → text the model reads to decide WHEN to use it (prompt text)
 *   - inputSchema  → the arguments it may send (sent as JSON Schema, validated with Zod)
 *   - execute      → our code, which the server runs. The model never runs anything:
 *                    it only replies "please call get_spending with these arguments".
 *
 * Nothing here calls the model. This file only describes the tool; the loop that
 * sends it to the model and feeds results back is ai/chat.ts.
 */
import type { Transaction } from '@spending-assistant/shared';
import { tool } from 'ai';

import { GetSpendingInputSchema, getSpending } from '../tools/spending';

/**
 * Builds the tool set over a given list of transactions.
 *
 * A factory (not a module-level constant) so the data is passed in: the server
 * passes the fixtures today, tests pass their own rows, and M5b can pass stored
 * transactions. The tool's `execute` closes over that list.
 */
export function createSpendingTools(transactions: readonly Transaction[]) {
  return {
    // The object key is the tool's name as the model sees it. snake_case is the
    // convention models are most used to in function names.
    get_spending: tool({
      // Written for the model, not for us. It says what the tool returns, what
      // it does NOT cover (credits), and that amounts must come from it. Vague
      // descriptions are a common cause of a model skipping a tool or
      // misusing one.
      description: [
        "Returns the user's total spending (debits only) in one category between two dates, both inclusive.",
        'Use it for any question about how much was spent. Never estimate or add up amounts yourself.',
        'The result has the exact total (totalFormatted, in naira), the number of transactions, and the transactions behind the total.',
        'A total of ₦0.00 with transactionCount 0 means there is no matching spending in that range.',
      ].join(' '),

      inputSchema: GetSpendingInputSchema,

      // Ask the provider to constrain the arguments to the schema while
      // generating, the same mechanism as structured output in M2. The Zod
      // parse still runs afterwards and is what we rely on.
      strict: true,

      // Runs on the server after the SDK has validated the arguments against
      // inputSchema, so `input` is already typed and safe to use. Whatever this
      // returns is serialised to JSON and sent back to the model as the
      // "tool result" for its next step.
      execute: async (input) => getSpending(transactions, input),
    }),
  };
}

/** The tool set's type, for code that needs to name it (the loop in ai/chat.ts). */
export type SpendingTools = ReturnType<typeof createSpendingTools>;
