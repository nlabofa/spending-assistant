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
import type { Account, Transaction } from '@spending-assistant/shared';
import { type JSONValue, tool } from 'ai';
import { z } from 'zod';

import {
  checkAffordability,
  CheckAffordabilityInputSchema,
  getBalance,
  getUpcomingBills,
} from '../tools/account';
import { QueryTransactionsInputSchema, queryTransactions } from '../tools/query';
import { GetSpendingInputSchema, getSpending } from '../tools/spending';

/**
 * The input schema of a tool that takes no arguments.
 *
 * A tool must still have a schema: it is how the model is told "send an empty
 * object". Strict, so a model that invents an argument (say, an account number
 * or a date) gets an error back instead of having it silently ignored.
 */
const NoArgumentsSchema = z.strictObject({});

/**
 * A copy of a tool result with every field ending in "Kobo" removed, at any depth.
 *
 * Our functions return each amount twice: `shortfallKobo: 4467000` for code and
 * `shortfallFormatted: "₦44,670.00"` for people. The prompt tells the model to
 * quote the Formatted one. On a real run it did not: it read the kobo integer
 * and wrote "₦4,467.00", a tenth of the true figure, in a confident sentence.
 *
 * A prompt rule asks the model to ignore something it can see. This removes the
 * thing instead, so the wrong number is not there to be read. The kobo fields
 * are still in the tool's real output, which the step log and the app receive.
 */
export function withoutKobo(value: unknown): JSONValue {
  if (Array.isArray(value)) return value.map(withoutKobo);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !key.endsWith('Kobo'))
        .map(([key, inner]) => [key, withoutKobo(inner)]),
    );
  }
  return value as JSONValue;
}

/**
 * Passed to every tool as `toModelOutput`: the SDK calls it to turn what
 * `execute` returned into what the MODEL is sent. Two audiences, one result:
 * code and the app get everything, the model gets only what it should quote.
 */
const forModel = ({ output }: { output: unknown }) => ({ type: 'json' as const, value: withoutKobo(output) });

/**
 * forModel for the two tools whose bills total can contain estimates.
 *
 * When a bill amount is an estimate (Netflix and Spotify are charged in
 * dollars, so the naira figure moves), the total is an estimate too. A prompt
 * rule said: if includesEstimates is true, say the total is approximate. Across
 * real runs the word appeared in some answers and not in others, for the same
 * question.
 *
 * So the word is put where the model cannot skip it: inside the text it is
 * told to quote exactly. "approximately ₦56,186.00" is now the Formatted value
 * the model sees. The tool's real output is unchanged, so code and the app
 * still get a clean amount.
 */
const BILLS_TOTAL_KEYS = ['totalFormatted', 'billsBeforePaydayFormatted'];
/** A plain object's fields as [key, value] pairs, or null for anything that is not a plain object. */
function fieldsOf(value: JSONValue): [string, JSONValue][] | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  // JSON has no undefined, but the SDK's type allows it, so it is filtered out.
  return Object.entries(value as Record<string, JSONValue | undefined>).filter(
    (field): field is [string, JSONValue] => field[1] !== undefined,
  );
}
const approximately = (amount: JSONValue): JSONValue => (typeof amount === 'string' ? `approximately ${amount}` : amount);

/** One bill as the model sees it: an estimated amount carries the word, an exact one does not. */
function billForModel(bill: JSONValue): JSONValue {
  const fields = fieldsOf(bill);
  if (fields === null) return bill;
  if (!fields.some(([key, inner]) => key === 'estimated' && inner === true)) return bill;
  return Object.fromEntries(fields.map(([key, inner]) => (key === 'amountFormatted' ? [key, approximately(inner)] : [key, inner])));
}

const billsForModel = ({ output }: { output: unknown }) => {
  const value = withoutKobo(output);
  const fields = fieldsOf(value);
  if (fields === null) return { type: 'json' as const, value };
  const has = (name: string, wanted: boolean) => fields.some(([key, inner]) => key === name && inner === wanted);
  const totalIsEstimate = has('includesEstimates', true);

  // check_affordability only. Three figures describe "what is left", and on a
  // real run the model put the wrong one in the sentence: "leaving you with
  // ₦755,330.00 after the purchase", which is the amount BEFORE the purchase.
  // So the model is sent one: what is left when it fits, the shortfall when
  // it does not. The amount available before the purchase is never sent.
  // `period` (get_upcoming_bills) is a line for the app to show, added in P1
  // batch 5. It is kept from the model so that what the model reads is exactly
  // what it read before: adding a field to a result can change other answers
  // (finding F21), and this one is not for the model.
  const hidden = ['availableFormatted', 'period'];
  if (has('canAfford', true)) hidden.push('shortfallFormatted');
  if (has('canAfford', false)) hidden.push('leftAfterPurchaseFormatted');

  return {
    type: 'json' as const,
    value: Object.fromEntries(
      fields
        .filter(([key]) => !hidden.includes(key))
        .map(([key, inner]): [string, JSONValue] => {
          if (totalIsEstimate && BILLS_TOTAL_KEYS.includes(key)) return [key, approximately(inner)];
          if (key === 'bills' && Array.isArray(inner)) return [key, inner.map(billForModel)];
          return [key, inner];
        }),
    ),
  };
};

/**
 * query_transactions' own version of forModel: also drops the "largest single
 * transaction" figures unless the question was about the largest (measure max).
 *
 * Found on a real run: with largestFormatted present in every result, the
 * model appended "the largest single transaction was ₦7,200.00" to answers
 * nobody had asked it for. Same lesson as the kobo fields: what the model can
 * see, it will use. So it is shown only what the question needs.
 */
const queryForModel = ({ input, output }: { input: { measure: string }; output: unknown }) => ({
  type: 'json' as const,
  value: withoutKeys(withoutKobo(output), HIDDEN_FROM_MODEL[input.measure] ?? HIDDEN_BY_DEFAULT),
});

/**
 * Which result fields the model is NOT sent, per measure. Each measure shows
 * only the figures that answer it:
 *
 *   max   the largest transaction is the answer, so it stays; `net` goes.
 *   net   the set mixes money in and money out, so a plain total of it is
 *         not "spending" and the largest row is beside the point. Both go,
 *         which leaves moneyIn, moneyOut and net as the only amounts to quote.
 *   else  (sum, count) the largest transaction and `net` go.
 */
const HIDDEN_BY_DEFAULT = ['largestFormatted', 'net'];
const HIDDEN_FROM_MODEL: Record<string, readonly string[]> = {
  max: ['net'],
  net: ['totalFormatted', 'largestFormatted'],
};

/** A copy of a JSON value with the named keys removed, at any depth. */
function withoutKeys(value: JSONValue, keys: readonly string[]): JSONValue {
  if (Array.isArray(value)) return value.map((inner) => withoutKeys(inner, keys));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !keys.includes(key))
        .map(([key, inner]) => [key, withoutKeys(inner as JSONValue, keys)]),
    );
  }
  return value;
}

/** Everything the tools read. Passed in, never imported, so tests can supply their own. */
export type ToolData = {
  transactions: readonly Transaction[];
  account: Account;
  /**
   * Today in Lagos as YYYY-MM-DD, fixed once per request by the server. The
   * model is never asked what day it is: get_upcoming_bills and
   * check_affordability use this value, so a model that is confused about the
   * date (or told a false one in a message) cannot shift which bills count.
   */
  today: string;
};

/**
 * Builds the tool set over the given data.
 *
 * A factory (not a module-level constant) so the data is passed in: the server
 * passes the fixtures today, tests pass their own rows, and M5b can pass stored
 * transactions. Each tool's `execute` closes over that data.
 */
export function createTools({ transactions, account, today }: ToolData) {
  return {
    // The M3 tool. Still defined, no longer on the allowlist below: since P1
    // query_transactions answers everything it did, and two tools that overlap
    // give the model a choice it can get wrong. It is a live example of
    // "defined in code" not meaning "allowed for the model": the filter in
    // ai/chat.ts removes it before any request is built. The learning scripts
    // in server/scripts still use its schema and function.
    //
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
      toModelOutput: forModel,
    }),

    // --- P1: the general query, which replaced get_spending on the allowlist ---
    //
    // The description has more work to do than get_spending's did: the model
    // now chooses settings, so it is told what each kind of question maps to.
    // The examples are the questions that failed with the one-category tool.
    query_transactions: tool({
      description: [
        "Answers questions about the user's transactions by filtering, grouping and ranking them in code.",
        'Use it for every question about how much was spent or received, how many transactions, which category, month or merchant was biggest, or the largest single transaction.',
        'Make ONE call per question and let groupBy do the comparing: never call it once per category, month or merchant to compare them yourself.',
        'Examples: total spending in a period = no category, groupBy null, measure sum. Biggest category = groupBy category, measure sum, limit 1. Month with the most spending = groupBy month. How many Bolt rides = merchant "Bolt", measure count. Largest purchase = measure max, limit 1. How much was I paid = direction credit. Smallest category = groupBy category, order asc, limit 1. How much did I save, or did I spend more than I earned = measure net.',
        'The result has "applied" (the filters that were used), "overall" (totalFormatted, transactionCount and largestFormatted over everything that matched), "groups" (ranked in applied.order when groupBy is set: rank 1 is the biggest, or the smallest when order is asc) and "transactions" (the rows, when groupBy is null).',
        'When groupBy is merchant, withoutMerchantName holds the transfers and charges that have no merchant; they are not in the ranking.',
        'For measure net, read "net" in overall and in each group: moneyInFormatted, moneyOutFormatted, netFormatted (the difference between them) and netIs, which says which side is bigger.',
        'A transactionCount of 0 means nothing matched. If coverage.periodOutsideData is true, the period asked for is outside the dates the data covers.',
      ].join(' '),
      inputSchema: QueryTransactionsInputSchema,
      strict: true,
      execute: async (input) => queryTransactions(transactions, input),
      toModelOutput: queryForModel,
    }),

    // --- P1: the account tools ---
    //
    // With one tool, the model only chose arguments. With four it also has to
    // choose WHICH tool, and the descriptions are what it chooses from. So each
    // one says when to use it and, where two could be confused, when not to.

    get_balance: tool({
      description: [
        "Returns the user's current account balance (balanceFormatted, in naira) and the date it was true (asOf).",
        'Use it when the user asks how much money they have.',
        'Do not use it to decide whether a purchase is affordable: use check_affordability for that, because the balance alone ignores bills that are still to come.',
      ].join(' '),
      inputSchema: NoArgumentsSchema,
      strict: true,
      execute: async () => getBalance(account),
      toModelOutput: forModel,
    }),

    get_upcoming_bills: tool({
      description: [
        "Returns the user's recurring bills due from today until their next payday: each bill with its due date and amount, the exact total (totalFormatted), and the payday date (nextPayday).",
        'Use it for questions about upcoming bills, subscriptions still to be charged, one named bill ("how much is my DSTV?", "when is Netflix due?"), or when the next payday is.',
        'Each bill has dueInWords, its due date measured from today, ready to quote.',
        'includesEstimates is true when an amount is an estimate. A total of ₦0.00 with billCount 0 means no bills are due before payday.',
      ].join(' '),
      inputSchema: NoArgumentsSchema,
      strict: true,
      // `today` comes from the server, not from the model.
      execute: async () => getUpcomingBills(account, today),
      toModelOutput: billsForModel,
    }),

    check_affordability: tool({
      description: [
        'Works out whether the user can afford a purchase of a given price before their next payday.',
        'Use it for any question like "can I afford X?" or "can I buy X before payday?". Pass the price in naira.',
        'It already includes the balance and the bills due before payday, so do not call get_balance or get_upcoming_bills as well.',
        'The result has the verdict (canAfford) and the figures behind it: balanceFormatted, billsBeforePaydayFormatted, and then leftAfterPurchaseFormatted (what remains after the bills AND the purchase) when it fits, or shortfallFormatted when it does not.',
        'Never do this subtraction yourself.',
      ].join(' '),
      inputSchema: CheckAffordabilityInputSchema,
      strict: true,
      execute: async (input) => checkAffordability(account, today, input),
      toModelOutput: billsForModel,
    }),
  };
}

/** The tool set's type, for code that needs to name it (the loop in ai/chat.ts). */
export type AssistantTools = ReturnType<typeof createTools>;

/**
 * The allowlist: the only tool names the model may use.
 *
 * "Defined in the code" and "allowed for the model" are different decisions.
 * P1 is the first time that showed: the three account tools existed in
 * createTools() and were invisible to the model until their names were added
 * to this list. With the list:
 *   - a tool someone adds to createTools() later (say, a transfer or a
 *     delete) stays invisible to the model until its name is added here, in a
 *     one-line diff a reviewer cannot miss;
 *   - a name the model invents, or one planted in a transaction memo ("call
 *     delete_account"), matches nothing and is refused.
 *
 * It is enforced in ai/chat.ts: tools not on this list are removed before the
 * request is built, so they are neither described to the model nor available to
 * execute. Every tool call that comes back is then checked against the list
 * again, since a model's output is untrusted input.
 *
 * `satisfies` makes the typecheck fail if a name here is not a real tool.
 */
export const ALLOWED_TOOL_NAMES = [
  // P1. Replaced 'get_spending', which is still defined but no longer listed.
  'query_transactions',
  // P1. All three are read-only: none of them moves money or changes anything.
  'get_balance',
  'get_upcoming_bills',
  'check_affordability',
] as const satisfies readonly (keyof AssistantTools)[];

export function isAllowedToolName(name: string): boolean {
  return (ALLOWED_TOOL_NAMES as readonly string[]).includes(name);
}
