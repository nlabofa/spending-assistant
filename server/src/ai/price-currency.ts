/**
 * Spots a price the user gave in a currency other than naira. No AI in this file.
 *
 * Found in the question bank (q062). "Can I afford $100 headphones?" was run
 * four times. Three times the model asked for the price in naira. Once it
 * called check_affordability with 10,000 and answered "you can afford the
 * headphones priced at ₦10,000.00": it had invented an exchange rate of ₦100
 * to the dollar. The app has no exchange rate, so any conversion is a guess,
 * and a guess that ends in "yes, you can afford it" is the worst kind.
 *
 * check_affordability cannot catch this itself. By the time it runs it holds
 * one number, and 10,000 looks like any other price. The information that the
 * user wrote "$100" exists in one place only: the user's message. The server
 * has that message, so the server reads it, in code, BEFORE the model is
 * called (see buildLoopSettings in ai/chat.ts for what it then does).
 *
 * This is pattern matching, so it has limits, and they are deliberate:
 *   - It knows the currencies listed below. An unlisted one is not caught.
 *   - It looks for a currency next to a number, not for the word alone:
 *     "what's the dollar rate?" is not a price.
 *   - A naira amount in the same message wins. "$100, about ₦150,000" gives
 *     the model a real naira price to pass on, so nothing is withheld.
 */

/** A number as people type one: 100, 1,500, 99.99, 85k, 1.5m. */
const NUMBER = String.raw`\d[\d,]*(?:\.\d+)?\s?(?:k|m|million|thousand)?`;

/**
 * Each currency: a symbol or code in front of a number, or a number followed
 * by the code or the word. Built from the same NUMBER so "$1,500", "1.5k usd"
 * and "USD 100" are all one rule.
 */
function currency(code: string, symbols: string[], words: string[]) {
  // A code in front ("USD 100") must start a word, or "decad 5" would match "cad 5".
  const codes = words.filter((word) => /^[a-z]{3}$/.test(word)).map((word) => String.raw`\b${word}`);
  const before = [...symbols, ...codes].join('|');
  return {
    code,
    pattern: new RegExp(String.raw`(?:${before})\s?${NUMBER}|\b${NUMBER}\s?(?:${words.join('|')})\b`, 'i'),
  };
}

const FOREIGN_CURRENCIES = [
  currency('USD', [String.raw`\$`], ['usd', 'dollars?', 'bucks']),
  currency('GBP', ['£'], ['gbp', 'pounds?(?! of)', 'quid']),
  currency('EUR', ['€'], ['eur', 'euros?']),
  currency('GHS', ['GH₵', '₵'], ['ghs', 'cedis?']),
  currency('ZAR', [], ['zar', 'rands?']),
  currency('KES', [], ['kes', 'shillings?']),
  currency('CAD', [], ['cad']),
  currency('AED', [], ['aed', 'dirhams?']),
  currency('CNY', ['¥'], ['cny', 'rmb', 'yuan']),
  currency('INR', ['₹'], ['inr', 'rupees?']),
  currency('XOF', [], ['xof', 'cfa']),
];

/** A price written explicitly in naira: ₦85,000, N85k, NGN 85000, 85,000 naira. */
const NAIRA_PRICE = new RegExp(String.raw`₦\s?${NUMBER}|\bngn\s?${NUMBER}|\b${NUMBER}\s?(?:naira|ngn)\b`, 'i');
/** "N85,000": a capital N straight before a digit. Case matters, so it is its own pattern. */
const NAIRA_N = /(?:^|[^A-Za-z])N\d/;

/**
 * An amount with no currency at all that still reads as a price: 85k,
 * 85,000, 150000. In this app that means naira. Four digits or fewer without
 * a separator or suffix are left out, so "2026" and "15 December" are not prices.
 */
const BARE_AMOUNT = /\b\d{1,3}(?:,\d{3})+\b|\b\d{5,}\b|\b\d+(?:\.\d+)?\s?[km]\b/i;

/** How many of the newest user messages are searched for the price under discussion. */
export const PRICE_LOOKBACK = 4;

/** The first listed foreign currency that appears next to a number in `text`, or null. */
export function foreignCurrencyIn(text: string): string | null {
  return FOREIGN_CURRENCIES.find(({ pattern }) => pattern.test(text))?.code ?? null;
}

/**
 * Decides whether the price currently being discussed is in a foreign currency.
 *
 * `userTexts` is every user message of the conversation, oldest first. Only
 * the user's own words count: an assistant message is something we wrote.
 *
 * It walks back from the newest message to the first one that mentions any
 * price, and that message decides. It looks at the last few messages only
 * (PRICE_LOOKBACK), so a dollar price from long ago does not follow the
 * conversation around.
 *
 *   "Can I afford $100 headphones?"                        -> USD
 *   "Can I afford new shoes?" then "they are $100"         -> USD
 *   "they are $100" then "ok, can I afford them?"          -> USD (the price is still the dollar one)
 *   "they are $100" then "that is ₦150,000"                -> null (a naira price replaced it)
 *   "Can I afford $100 headphones, about ₦150,000?"        -> null (naira in the same message)
 *   "What's the dollar exchange rate?"                     -> null (no price)
 */
export function foreignPriceWithoutNaira(userTexts: readonly string[]): string | null {
  const oldest = Math.max(0, userTexts.length - PRICE_LOOKBACK);
  for (let index = userTexts.length - 1; index >= oldest; index -= 1) {
    const text = userTexts[index] ?? '';
    const foreign = foreignCurrencyIn(text);
    // Remove the foreign prices first, so the "100" of "$100" is not then
    // read as a bare naira amount.
    const rest = FOREIGN_CURRENCIES.reduce((left, { pattern }) => left.replace(new RegExp(pattern, 'gi'), ' '), text);
    const naira = NAIRA_PRICE.test(rest) || NAIRA_N.test(rest) || BARE_AMOUNT.test(rest);
    if (naira) return null;
    if (foreign !== null) return foreign;
    // No price in this message: the one before it may still hold the price.
  }
  return null;
}

/**
 * Added to the instructions for a request where foreignPriceWithoutNaira()
 * fired, and only then, so the prompt of every other question is unchanged
 * (a longer prompt has changed unrelated answers before: finding F21).
 *
 * The tool is already gone for this request. The note covers what removing a
 * tool cannot: a model that looks up the balance instead and does the
 * conversion in its head.
 */
export function foreignPriceNote(code: string): string {
  return [
    `The user gave a price in a foreign currency (${code}). There is no exchange rate in this app, and you do not know one.`,
    'Never convert the price to naira and never estimate what it is in naira.',
    'The affordability check is switched off for this message.',
    'If the user is asking whether they can afford it, do not call any tool for that part. Reply that you can only check a price in naira, and ask what the price is in naira.',
    'Any other question in the same message is answered as usual.',
  ].join(' ');
}
