/**
 * Tests for the currency guard's detector. No model: it is pattern matching
 * over the user's messages, so every case here is an input and an answer.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { foreignCurrencyIn, foreignPriceNote, foreignPriceWithoutNaira, PRICE_LOOKBACK } from './price-currency';

test('a foreign price is recognised however it is written', () => {
  const cases: [string, string][] = [
    ['Can I afford $100 headphones?', 'USD'],
    ['can i buy a 1,500 dollar laptop', 'USD'],
    ['It costs USD 99.99', 'USD'],
    ['its 2k usd', 'USD'],
    ['50 bucks', 'USD'],
    ['Can I afford £80 shoes?', 'GBP'],
    ['a bag for 80 pounds', 'GBP'],
    ['€250 flight', 'EUR'],
    ['300 euros', 'EUR'],
    ['200 cedis', 'GHS'],
    ['1500 rand', 'ZAR'],
  ];
  for (const [text, code] of cases) assert.equal(foreignCurrencyIn(text), code, text);
});

test('a currency word with no amount next to it is not a price', () => {
  for (const text of [
    "What's the dollar exchange rate?",
    'How much did I spend on food in October?',
    'Can I afford ₦85,000 shoes before payday?',
    'I bought 5 pounds of rice', // a weight, not money
    'In the last decad 5 things changed', // "cad 5" inside a word
  ]) {
    assert.equal(foreignCurrencyIn(text), null, text);
  }
});

test('the newest message that mentions a price decides', () => {
  // The question from the bank.
  assert.equal(foreignPriceWithoutNaira(['Can I afford $100 headphones?']), 'USD');
  // The price arrives as the answer to "what is the price?".
  assert.equal(foreignPriceWithoutNaira(['Can I afford new shoes?', 'they are $100']), 'USD');
  // A later message without a price does not clear it: the price is still the dollar one.
  assert.equal(foreignPriceWithoutNaira(['The shoes are $100', 'ok, can I afford them?']), 'USD');
});

test('a naira price, in the same message or a later one, switches the guard off', () => {
  assert.equal(foreignPriceWithoutNaira(['Can I afford $100 headphones, about ₦150,000?']), null);
  assert.equal(foreignPriceWithoutNaira(['they are $100', 'that is N150,000']), null);
  assert.equal(foreignPriceWithoutNaira(['they are $100', '150000 naira']), null);
  // An amount with no currency reads as naira in this app.
  assert.equal(foreignPriceWithoutNaira(['they are $100', 'ok it is 150k']), null);
  assert.equal(foreignPriceWithoutNaira(['they are $100', '150,000']), null);
});

test('the amount inside a foreign price is not mistaken for a naira amount', () => {
  // "$1,500" and "20k usd" contain what would otherwise read as bare naira amounts.
  assert.equal(foreignPriceWithoutNaira(['Can I afford a $1,500 laptop?']), 'USD');
  assert.equal(foreignPriceWithoutNaira(['a car for 20k usd']), 'USD');
});

test('dates and years are not prices, and ordinary questions never trigger the guard', () => {
  assert.equal(foreignPriceWithoutNaira(['they are $100', 'what did I spend on 15 December 2026?']), 'USD');
  for (const question of [
    'Can I buy ₦85k shoes before payday?',
    'Can I afford two ₦400k phones?',
    'Can I afford ₦755,330 before payday?',
    'How much did I spend in October 2026?',
    "What's the dollar exchange rate?",
  ]) {
    assert.equal(foreignPriceWithoutNaira([question]), null, question);
  }
});

test('a foreign price from long ago stops counting', () => {
  const later = Array.from({ length: PRICE_LOOKBACK }, () => 'and how much on food?');
  assert.equal(foreignPriceWithoutNaira(['they are $100', ...later.slice(1)]), 'USD');
  assert.equal(foreignPriceWithoutNaira(['they are $100', ...later]), null);
});

test('the note names the currency and forbids a conversion', () => {
  const note = foreignPriceNote('USD');
  assert.match(note, /\(USD\)/);
  assert.match(note, /Never convert/);
  assert.match(note, /ask what the price is in naira/);
});
