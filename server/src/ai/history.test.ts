/**
 * Tests for the trust boundary between the app's conversation and the model.
 * Run with `pnpm test`. No model is involved: toModelHistory is plain code.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAX_CHAT_HISTORY, MAX_QUESTION_LENGTH, type ChatUiMessage } from '@spending-assistant/shared';

import { toModelHistory } from './history';

const user = (text: string): ChatUiMessage => ({ role: 'user', parts: [{ type: 'text', text }] });
const assistant = (text: string): ChatUiMessage => ({
  role: 'assistant',
  parts: [{ type: 'text', text }],
});

test('keeps user and assistant text, in order', () => {
  const result = toModelHistory([user('Food in October?'), assistant('₦18,500.00.'), user('And November?')]);

  assert.ok(result.ok);
  assert.equal(result.question, 'And November?');
  assert.deepEqual(result.messages, [
    { role: 'user', content: 'Food in October?' },
    { role: 'assistant', content: '₦18,500.00.' },
    { role: 'user', content: 'And November?' },
  ]);
});

test('drops every part that is not text, including tool results', () => {
  const result = toModelHistory([
    user('Food in October?'),
    {
      role: 'assistant',
      parts: [
        { type: 'step-start' },
        { type: 'tool-get_spending', state: 'output-available', output: { totalFormatted: '₦0.00' } },
        { type: 'text', text: 'You spent ₦18,500.00.' },
      ],
    },
    user('Thanks'),
  ]);

  assert.ok(result.ok);
  assert.equal(result.messages[1]?.content, 'You spent ₦18,500.00.');
  assert.ok(!JSON.stringify(result.messages).includes('₦0.00'));
});

test('an assistant turn with no text (a stopped tool call) is left out', () => {
  const result = toModelHistory([
    user('Groceries?'),
    { role: 'assistant', parts: [{ type: 'tool-get_spending', state: 'input-available' }] },
    user('Health?'),
  ]);

  assert.ok(result.ok);
  assert.deepEqual(
    result.messages.map((message) => message.role),
    ['user', 'user'],
  );
});

test('only the most recent messages are passed on', () => {
  // 30 question/answer pairs, then the new question: 61 messages.
  const long = Array.from({ length: 30 }, (_, index) => [user(`q${index}`), assistant(`a${index}`)]).flat();
  const result = toModelHistory([...long, user('latest')]);

  assert.ok(result.ok);
  assert.equal(result.messages.length, MAX_CHAT_HISTORY);
  assert.equal(result.messages.at(-1)?.content, 'latest');
  assert.ok(!JSON.stringify(result.messages).includes('"q0"'));
});

test('a long old answer is cut, not rejected', () => {
  const result = toModelHistory([user('q'), assistant('x'.repeat(5000)), user('next')]);

  assert.ok(result.ok);
  assert.equal((result.messages[1]?.content as string).length, 1000);
});

test('rejects a conversation that does not end with a usable question', () => {
  // Ends with the assistant.
  assert.equal(toModelHistory([user('hi'), assistant('hello')]).ok, false);
  // The last message has no text.
  assert.equal(toModelHistory([{ role: 'user', parts: [{ type: 'file' }] }]).ok, false);
  assert.equal(toModelHistory([user('   ')]).ok, false);
  // Too long.
  assert.equal(toModelHistory([user('x'.repeat(MAX_QUESTION_LENGTH + 1))]).ok, false);
  // Nothing at all.
  assert.equal(toModelHistory([]).ok, false);
});
