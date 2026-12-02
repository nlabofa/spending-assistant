/**
 * Checks the text the model writes on the answer-only last step, and replaces
 * it when it is not an answer. No AI in this file.
 *
 * Found in the question bank (q077). The question asks for six lookups "one at
 * a time". Four run, then the fifth and last step has tools switched off and
 * the model must answer from what it has. In 5 of 15 real runs it wrote this
 * and nothing else:
 *
 *   "Now I will check your groceries spending in October."
 *
 * It was carrying on with the plan in words, because it could no longer do so
 * with a tool call. The user had waited through four lookups and was told
 * about none of them.
 *
 * LAST_STEP_NOTE (ai/chat.ts) already tells the model to answer now. That is a
 * prompt rule, and it was followed in two runs out of three. So the guarantee
 * is made here, in two parts:
 *
 *   1. THE CHECK. On the last step the answer must report EVERY lookup that
 *      was made. The server holds the results, so it can look: for each
 *      lookup, does the text contain at least one amount exactly as that
 *      tool returned it? "Now I will check..." contains none.
 *   2. THE REPLACEMENT. If any lookup is missing, the model's text is dropped
 *      and the server writes the answer itself: one fixed sentence per
 *      lookup, filled in from the tool results. Plainer than the model's
 *      wording, but every figure in it is a tool's figure, every lookup is
 *      in it, and it cannot be a non-answer.
 *
 * Why "every lookup" and not "at least one". The first version of the check
 * asked for one quoted value. On the next 20 real runs it caught 6 non-answers
 * and let this through: the balance and the bills, then "Now, I'll check your
 * food spending in October." Food and transport had both been looked up and
 * neither figure was given. One quoted amount proves the text is not empty;
 * it does not prove the user got what was looked up for them.
 *
 *   3. THE TAIL. With "every lookup" in place, 2 of the next 28 runs gave all
 *      four figures and then still ended "Now I will check your groceries
 *      spending in October." An answer, followed by a promise nobody will
 *      keep: the server knows this is the last step. So a closing sentence
 *      that promises a further action is cut off before the check runs
 *      (withoutTrailingPromise). This part is pattern matching on a few
 *      phrases, so it has limits; see the function.
 *
 * What this does not do: judge the rest of the wording. A text that quotes
 * every lookup is otherwise kept as written.
 */
import { formatNaira } from '@spending-assistant/shared';

import type { CheckAffordabilityResult, GetBalanceResult, GetUpcomingBillsResult } from '../tools/account';
import type { QueryTransactionsResult } from '../tools/query';

/** One tool call that succeeded: which tool, and the full result our function returned. */
export type Lookup = { toolName: string; output: unknown };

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

/** "2026-11-26" as "26 November 2026". */
const inWords = (date: string) =>
  `${Number(date.slice(8, 10))} ${MONTH_NAMES[Number(date.slice(5, 7)) - 1] ?? ''} ${date.slice(0, 4)}`;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Groups listed in the server's summary of a ranking. The rest are counted, not named. */
const GROUPS_IN_SUMMARY = 3;

/** The text of a zero amount. Almost every result has one somewhere, so it identifies nothing. */
const ZERO = formatNaira(0);

/** Every string in `value`, at any depth, whose field name passes `wanted`. */
function stringsUnder(value: unknown, wanted: (key: string) => boolean): string[] {
  if (Array.isArray(value)) return value.flatMap((inner) => stringsUnder(inner, wanted));
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    wanted(key) && typeof inner === 'string' && inner !== '' ? [inner] : stringsUnder(inner, wanted),
  );
}

/**
 * What an answer would quote from one tool result if it reported it.
 *
 * The amounts first: every field ending in "Formatted", which the tools
 * return as finished text for the model to copy. Because it is told to copy
 * them exactly, code can look for the copy. A zero amount is left out.
 *
 * A lookup that matched nothing has no amount to quote, so for that one the
 * period and due-date phrases are used: "nothing matched from 1 October 2026
 * to 31 October 2026" reports it.
 */
export function quotableValues(output: unknown): string[] {
  const amounts = stringsUnder(output, (key) => key.endsWith('Formatted')).filter((amount) => amount !== ZERO);
  if (amounts.length > 0) return amounts;
  return stringsUnder(output, (key) => key === 'period' || key === 'dueInWords');
}

/** True when `text` contains at least one value from this lookup, exactly as returned. */
export function reportsLookup(text: string, lookup: Lookup): boolean {
  const values = quotableValues(lookup.output);
  // A result with nothing quotable in it cannot be checked, so it is not held against the text.
  return values.length === 0 || values.some((value) => text.includes(value));
}

/** What a query looked at, in the server's words. The same labels the app shows under an answer. */
function subjectOf(applied: QueryTransactionsResult['applied']): string {
  if (applied.merchant !== null) return applied.merchant;
  if (applied.categoryLabel !== null) return applied.categoryLabel;
  if (applied.direction === 'credit') return 'Money in';
  if (applied.direction === 'both') return 'Money in and out';
  return 'All spending';
}

/** "more came in than went out by ₦5,000.00", from the tool's own comparison (netIs). */
function netInWords(net: NonNullable<QueryTransactionsResult['overall']['net']>): string {
  const sides = `${net.moneyInFormatted} came in and ${net.moneyOutFormatted} went out`;
  if (net.netIs === 'equal') return `${sides}, which is the same amount`;
  return `${sides}, so ${net.netIs === 'more_in_than_out' ? 'more came in than went out' : 'more went out than came in'} by ${net.netFormatted}`;
}

/** The figure that answers the query's measure, for the overall result or one group. */
function measured(
  measures: QueryTransactionsResult['overall'],
  measure: QueryTransactionsResult['applied']['measure'],
): string {
  if (measure === 'count') return plural(measures.transactionCount, 'transaction');
  if (measure === 'max') return `largest ${measures.largestFormatted ?? 'none'}`;
  if (measure === 'net' && measures.net !== null) return netInWords(measures.net);
  return `${measures.totalFormatted} across ${plural(measures.transactionCount, 'transaction')}`;
}

function describeQuery(result: QueryTransactionsResult): string {
  const { applied, overall } = result;
  const head = `${subjectOf(applied)}, ${applied.period}`;

  // The same two cases the prompt separates: no data held, and nothing matched.
  if (result.coverage.periodOutsideData) return `${head}: I have no transactions for that period.`;
  if (overall.transactionCount === 0) return `${head}: nothing matched.`;

  if (applied.groupBy !== null) {
    const shown = result.groups.slice(0, GROUPS_IN_SUMMARY);
    const list = shown.map((group) => `${group.label} with ${measured(group, applied.measure)}`).join('; ');
    const order = applied.order === 'asc' ? 'smallest first' : 'biggest first';
    const more = result.groupCount > shown.length ? ` (${shown.length} of ${result.groupCount} shown)` : '';
    return `${head}, by ${applied.groupBy}, ${order}: ${list}${more}.`;
  }

  if (applied.measure === 'max') {
    // For max the rows come back by amount, so the first row is the one the figure belongs to.
    const top = result.transactions[0];
    const where = top?.merchant ? ` at ${top.merchant}` : '';
    return `${head}: the largest was ${overall.largestFormatted ?? 'none'}${where}.`;
  }
  return `${head}: ${measured(overall, applied.measure)}.`;
}

function describeBills(result: GetUpcomingBillsResult): string {
  if (result.billCount === 0) return `No bills are due from ${result.period}.`;
  // An estimated bill makes the total an estimate. The model is sent the word
  // inside the amount (billsForModel in ai/tools.ts); this text gets it the same way.
  const total = `${result.includesEstimates ? 'approximately ' : ''}${result.totalFormatted}`;
  return `Your bills due from ${result.period} total ${total} across ${plural(result.billCount, 'bill')}.`;
}

function describeAffordability(result: CheckAffordabilityResult): string {
  const bills = `${result.includesEstimates ? 'approximately ' : ''}${result.billsBeforePaydayFormatted}`;
  const verdict = result.canAfford
    ? `it fits, with ${result.leftAfterPurchaseFormatted} left after the bills and the purchase`
    : `it does not fit: you would be short by ${result.shortfallFormatted}`;
  return (
    `For a price of ${result.amountFormatted}, with a balance of ${result.balanceFormatted} and ${bills} of bills due before payday, ${verdict}. ` +
    // The fixed sentence every affordability verdict carries (see the prompt in ai/chat.ts).
    'This counts your known recurring bills, not day-to-day spending before payday.'
  );
}

/**
 * One sentence for one lookup, or null for a tool this file does not know.
 *
 * The casts are safe for the same reason the app can draw these results: each
 * output is what OUR function returned for that tool name, not model text.
 * A result in an unexpected shape throws here and is skipped by the caller.
 */
function describe(lookup: Lookup): string | null {
  switch (lookup.toolName) {
    case 'get_balance': {
      const result = lookup.output as GetBalanceResult;
      return `Your balance is ${result.balanceFormatted} as of ${inWords(result.asOf)}.`;
    }
    case 'get_upcoming_bills':
      return describeBills(lookup.output as GetUpcomingBillsResult);
    case 'check_affordability':
      return describeAffordability(lookup.output as CheckAffordabilityResult);
    case 'query_transactions':
      return describeQuery(lookup.output as QueryTransactionsResult);
    default:
      return null;
  }
}

/**
 * The server's own answer from the lookups: a lead-in, then one sentence per
 * lookup in the order they ran. Null when no lookup could be described.
 *
 * Plain text in one paragraph, like every other answer (the app shows text as-is).
 */
export function summariseLookups(lookups: readonly Lookup[]): string | null {
  const sentences: string[] = [];
  for (const lookup of lookups) {
    let sentence: string | null = null;
    try {
      sentence = describe(lookup);
    } catch {
      // An output that is not the shape its tool returns. Leave it out.
    }
    // The same lookup made twice is reported once.
    if (sentence !== null && !sentences.includes(sentence)) sentences.push(sentence);
  }
  return sentences.length === 0 ? null : `Here is what I looked up. ${sentences.join(' ')}`;
}

/** "Now I will check...", "Next, I'll look up...", "Let me check...". */
const PROMISE = /\b(?:i will|i['’]ll|i am going to|i['’]m going to|let me)\b/i;
/** "I will not be able to...", "I couldn't check...": an admission, which is worth keeping. */
const ADMISSION = /\b(?:not|cannot|unable|could)\b|n['’]t\b/i;

/**
 * `text` without closing sentences that promise a further action.
 *
 * Only the END of the text is looked at, one sentence at a time, and a
 * sentence goes only if all three hold:
 *   - it has a promise phrase (PROMISE);
 *   - it is not an admission (ADMISSION): "I could not check groceries" is
 *     exactly what the last step is asked to say;
 *   - it quotes nothing from the lookups, so no figure is ever cut.
 *
 * Limits: the phrases are a short list in English. A promise worded another
 * way stays, and so does one in the middle of the text.
 */
export function withoutTrailingPromise(text: string, lookups: readonly Lookup[]): string {
  // A sentence ends at . ! or ? followed by a space. "₦18,500.00" has no space after its dot.
  const sentences = text.trim().split(/(?<=[.!?])\s+/);
  const quoted = (sentence: string) =>
    lookups.some((lookup) => quotableValues(lookup.output).some((value) => sentence.includes(value)));
  while (sentences.length > 0) {
    const last = sentences[sentences.length - 1] ?? '';
    if (!PROMISE.test(last) || ADMISSION.test(last) || quoted(last)) break;
    sentences.pop();
  }
  return sentences.join(' ');
}

/**
 * The text to show for the last step: the model's, trimmed or not, or the
 * server's summary.
 *
 *   - A closing promise is cut off first (withoutTrailingPromise).
 *   - What is left is kept when it reports every lookup, and also when there
 *     is nothing to replace it with (no lookup succeeded, or none this file
 *     can describe).
 *   - Otherwise the summary replaces it.
 *
 * `replaced` and `trimmed` are reported so the route can log them.
 */
export function lastStepAnswer(
  modelText: string,
  lookups: readonly Lookup[],
): { text: string; replaced: boolean; trimmed: boolean } {
  const kept = withoutTrailingPromise(modelText, lookups);
  const trimmed = kept !== modelText.trim();
  if (kept !== '' && lookups.every((lookup) => reportsLookup(kept, lookup))) {
    // Untouched text is returned as it came, so the stream can pass the model's own chunks on.
    return { text: trimmed ? kept : modelText, replaced: false, trimmed };
  }
  const summary = summariseLookups(lookups);
  if (summary !== null) return { text: summary, replaced: true, trimmed: false };
  // Nothing to replace it with. An empty text becomes the ordinary fallback sentence downstream.
  return { text: trimmed ? kept : modelText, replaced: false, trimmed };
}
