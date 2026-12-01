/**
 * Suggested follow-up questions (P1 batch 5): the chips under an answer.
 *
 * After an answer the app offers up to three next questions. This file decides
 * which ones. It makes a SECOND model call, separate from the answer.
 *
 * The design choice that matters: the model does not write the questions. It
 * picks from a fixed catalog (FOLLOW_UP_KINDS) and fills in a month and a
 * category, each from a closed list. Server code then writes the text.
 *
 *   model:   { kind: "spending_in_month", month: "2026-11", category: "food_dining" }
 *   server:  "How much did I spend on Food & dining in November 2026?"
 *
 * Why not let the model write a free sentence, which would read more naturally?
 *
 *   1. Every chip can be CHECKED. Each kind maps to a tool call, so the server
 *      runs that call (plain code, no model) and drops a suggestion whose answer
 *      would be "nothing matched". Free text cannot be checked that way.
 *   2. No model wording reaches a button. The second call reads the user's
 *      question, which can say anything. Whatever it says, the only thing the
 *      call can produce is a choice from enums. The worst outcome is an
 *      irrelevant chip.
 *   3. Each template is a question shape that is already in the question bank.
 *
 * The price: the chips are plainer than a model could write, and a follow-up
 * outside the catalog ("can I afford it now?") is never offered.
 *
 * The same ordering as finding F21: do it in code where possible; leave the
 * model only the part that needs judgement (which follow-ups are relevant).
 */
import {
  CATEGORIES,
  CATEGORY_LABELS,
  CategorySchema,
  MAX_FOLLOW_UPS,
  type Account,
  type Category,
  type ChatUsage,
  type Transaction,
} from '@spending-assistant/shared';
import { generateText, Output, type LanguageModel } from 'ai';
import { z } from 'zod';

import { getUpcomingBills } from '../tools/account';
import { queryTransactions, type QueryTransactionsInput } from '../tools/query';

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

/** How long the stream waits for suggestions before finishing without them. */
export const FOLLOW_UP_TIMEOUT_MS = 4000;

/** The catalog. Adding a kind means adding its text and its check in `build` below. */
export const FOLLOW_UP_KINDS = [
  'spending_in_month',
  'top_categories_in_month',
  'top_merchants_in_month',
  'largest_purchase_in_month',
  'saved_in_month',
  'upcoming_bills',
  'balance',
] as const;
export type FollowUpKind = (typeof FOLLOW_UP_KINDS)[number];

/** What the model returns for one suggestion. Strict mode needs every field present, hence nullable. */
export type FollowUpChoice = { kind: FollowUpKind; month: string | null; category: Category | null };

/** What the second call is told about the turn it follows. */
export type FollowUpContext = {
  model: LanguageModel;
  transactions: readonly Transaction[];
  account: Account;
  /** Today in Lagos, YYYY-MM-DD, from the server clock (as for the tools). */
  today: string;
  /**
   * The user's question. The ANSWER is deliberately not here: the call runs
   * while the answer is still streaming (see withFollowUps in routes/chat.ts),
   * and the question plus the lookups already say what the turn was about.
   */
  question: string;
  /** The tool calls of this turn: name and arguments only, not the results (cost). */
  toolCalls: { toolName: string; input: unknown }[];
  /** Everything the user has asked in this conversation, so nothing is suggested twice. */
  asked: string[];
};

export type FollowUpResult = {
  questions: string[];
  /** How many the model proposed before the server's checks. */
  proposed: number;
  usage: ChatUsage;
};

export type FollowUpSuggester = (context: FollowUpContext) => Promise<FollowUpResult>;

/** The months the data covers, oldest first, as "YYYY-MM". */
export function monthsWithData(transactions: readonly Transaction[]): string[] {
  return [...new Set(transactions.map((transaction) => transaction.date.slice(0, 7)))].sort();
}

const monthLabel = (month: string) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month} ${month.slice(0, 4)}`;

/** The last day of a "YYYY-MM" month. Day 0 of the next month is the last day of this one. */
function lastDayOf(month: string): string {
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return `${month}-${String(days).padStart(2, '0')}`;
}

/** A query over one month with everything else at its default. */
function monthQuery(month: string, overrides: Partial<QueryTransactionsInput>): QueryTransactionsInput {
  return {
    direction: null,
    from: `${month}-01`,
    to: lastDayOf(month),
    category: null,
    merchant: null,
    minAmountNaira: null,
    groupBy: null,
    measure: 'sum',
    order: null,
    limit: 1,
    ...overrides,
  };
}

/**
 * One choice as a question, or null when it should not be offered.
 *
 * Two things happen here, both in code:
 *   - the TEXT is written from a template;
 *   - the CHECK runs the lookup the question would lead to, and returns null
 *     if it would find nothing (no Health spending in November, no bills due).
 */
function build(
  choice: FollowUpChoice,
  data: Pick<FollowUpContext, 'transactions' | 'account' | 'today' | 'toolCalls'>,
): string | null {
  const { transactions, account, today } = data;
  // A chip for what this turn has just looked up is a wasted chip. Found on
  // the emulator: "Today is 15 December. What bills are due before payday?"
  // was answered, and the first chip under it was "What bills are due before
  // payday?". The text differed, so the "already asked" check did not catch it.
  const justCalled = (toolName: string) => data.toolCalls.some((call) => call.toolName === toolName);

  if (choice.kind === 'balance') return justCalled('get_balance') ? null : 'What is my balance?';
  if (choice.kind === 'upcoming_bills') {
    if (justCalled('get_upcoming_bills')) return null;
    return getUpcomingBills(account, today).billCount > 0 ? 'What bills are due before payday?' : null;
  }

  // Every other kind is about one month, and the month must be one we hold data for.
  const month = choice.month;
  if (month === null || !monthsWithData(transactions).includes(month)) return null;
  const when = monthLabel(month);
  const matched = (overrides: Partial<QueryTransactionsInput>) =>
    queryTransactions(transactions, monthQuery(month, overrides));

  switch (choice.kind) {
    case 'spending_in_month': {
      if (matched({ category: choice.category }).overall.transactionCount === 0) return null;
      return choice.category === null
        ? `How much did I spend in ${when}?`
        : `How much did I spend on ${CATEGORY_LABELS[choice.category]} in ${when}?`;
    }
    case 'top_categories_in_month':
      return matched({ groupBy: 'category' }).groupCount > 0 ? `What did I spend the most on in ${when}?` : null;
    case 'top_merchants_in_month':
      return matched({ groupBy: 'merchant' }).groupCount > 0
        ? `Which merchant did I spend the most at in ${when}?`
        : null;
    case 'largest_purchase_in_month':
      return matched({ measure: 'max' }).overall.transactionCount > 0
        ? `What was my largest purchase in ${when}?`
        : null;
    case 'saved_in_month':
      return matched({ measure: 'net' }).overall.transactionCount > 0 ? `How much did I save in ${when}?` : null;
  }
}

/** Two questions are "the same" if they differ only in case, spacing or punctuation. */
const normalised = (question: string) => question.toLowerCase().replace(/[^a-z0-9₦]+/g, ' ').trim();

/**
 * The server's checks on what the model proposed. Pure: no model, no network.
 *
 * Kept: a choice that builds into a question (see `build`), that the user has
 * not already asked in this conversation (as a whole message or as part of
 * one), and that is not a repeat of an earlier chip. At most MAX_FOLLOW_UPS,
 * in the model's order.
 */
export function validateFollowUps(
  choices: readonly FollowUpChoice[],
  data: Pick<FollowUpContext, 'transactions' | 'account' | 'today' | 'asked' | 'toolCalls'>,
): string[] {
  const asked = data.asked.map(normalised);
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const choice of choices) {
    const question = build(choice, data);
    if (question === null) continue;
    const key = normalised(question);
    if (seen.has(key) || asked.some((earlier) => earlier.includes(key))) continue;
    seen.add(key);
    kept.push(question);
    if (kept.length === MAX_FOLLOW_UPS) break;
  }
  return kept;
}

/** The instructions for the second call. Short on purpose: they are paid for on every answer. */
export function buildFollowUpInstructions(months: readonly string[]): string {
  return [
    'You choose follow-up questions for a spending assistant. You do not write them: you pick kinds from a fixed list and the app writes the text.',
    'You are given the user\'s question and the lookups that were made to answer it. Choose up to 3 follow-ups a person would naturally ask next.',
    'Prefer what is closest to the conversation: the same category in the other month, a breakdown of the period just discussed, or the next thing to know after a bills or affordability answer.',
    'Never choose something the question already asked. If nothing fits, return an empty list.',
    '',
    'Kinds:',
    '- spending_in_month: total spending in one month. Needs month. category is optional (null = all spending).',
    '- top_categories_in_month: what the most was spent on in one month. Needs month.',
    '- top_merchants_in_month: the merchant most was spent at in one month. Needs month.',
    '- largest_purchase_in_month: the largest single purchase in one month. Needs month.',
    '- saved_in_month: money in minus money out for one month. Needs month.',
    '- upcoming_bills: the bills due before payday. month and category null.',
    '- balance: the current balance. month and category null.',
    '',
    `Months with data: ${months.map((month) => `${month} (${monthLabel(month)})`).join(', ')}.`,
    `Categories: ${CATEGORIES.join(', ')}.`,
  ].join('\n');
}

/**
 * The second model call, then the checks.
 *
 * It never throws to the caller for a model problem it can describe as "no
 * suggestions": an invalid reply simply yields none. A provider failure does
 * throw; the route catches it, logs it and sends no chips. Chips are an extra,
 * so no failure here may cost the user their answer.
 */
export const suggestFollowUps: FollowUpSuggester = async (context) => {
  const months = monthsWithData(context.transactions);
  if (months.length === 0) return { questions: [], proposed: 0, usage: { inputTokens: null, outputTokens: null } };

  // The schema is built per request because the allowed months come from the
  // data. An enum, not a free string: the model cannot name a month we do not hold.
  const schema = z.strictObject({
    suggestions: z.array(
      z.strictObject({
        kind: z.enum(FOLLOW_UP_KINDS),
        month: z.enum(months as [string, ...string[]]).nullable(),
        category: CategorySchema.nullable(),
      }),
    ),
  });

  const result = await generateText({
    model: context.model,
    instructions: buildFollowUpInstructions(months),
    // The tool RESULTS are left out: choosing a next question needs to know
    // what was looked up, not the figures, and results are the largest part
    // of a turn's tokens.
    prompt: JSON.stringify({
      question: context.question,
      lookups: context.toolCalls.map((call) => ({ tool: call.toolName, arguments: call.input })),
    }),
    // Structured output, as in M2: the reply is constrained to the schema and
    // then parsed with it.
    output: Output.object({ schema, name: 'follow_ups' }),
    temperature: 0,
    // Three suggestions are about 60 tokens. A cap bounds a runaway reply.
    maxOutputTokens: 150,
    // The request stays open until this returns. Do not hold it for long,
    // and do not retry.
    abortSignal: AbortSignal.timeout(FOLLOW_UP_TIMEOUT_MS),
    maxRetries: 0,
  });

  const choices = result.output.suggestions;
  return {
    questions: validateFollowUps(choices, context),
    proposed: choices.length,
    usage: { inputTokens: result.usage.inputTokens ?? null, outputTokens: result.usage.outputTokens ?? null },
  };
};
