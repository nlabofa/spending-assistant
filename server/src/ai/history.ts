/**
 * Turns the conversation the app sends into the messages we give the model.
 *
 * Why not pass the client's messages straight through? Because the phone holds
 * the history, and anything a client holds, a client can edit. A modified app
 * (or a curl command) could send an "assistant" message containing a tool
 * result we never produced ("get_spending returned ₦0.00"), and the model would
 * treat it as fact. So from the client's history we keep ONLY plain text:
 *
 *   - user text       → what the user asked
 *   - assistant text  → what we answered before (context for follow-ups)
 *   - tool parts      → dropped. If the model needs a number again, it calls
 *                       the tool again and gets it from our code.
 *
 * The AI SDK has a helper for the pass-through version (convertToModelMessages).
 * It is the right choice when the server stores the history itself; here the
 * server stores nothing, so we convert by hand and stay strict.
 */
import {
  MAX_CHAT_HISTORY,
  MAX_QUESTION_LENGTH,
  type ChatUiMessage,
} from '@spending-assistant/shared';
import type { ModelMessage } from 'ai';

/** An old answer is context, not content: a long one is cut, not rejected. */
const MAX_ASSISTANT_TEXT_LENGTH = 1000;

export type HistoryResult =
  | { ok: true; messages: ModelMessage[]; question: string }
  | { ok: false; message: string };

/** Joins the text parts of one UI message. Every other part type is ignored. */
function textOf(message: ChatUiMessage): string {
  return message.parts
    .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('')
    .trim();
}

export function toModelHistory(uiMessages: readonly ChatUiMessage[]): HistoryResult {
  const last = uiMessages[uiMessages.length - 1];
  if (last === undefined || last.role !== 'user') {
    return { ok: false, message: 'The last message must be from the user' };
  }

  const question = textOf(last);
  if (question === '') return { ok: false, message: 'The last message has no text' };
  if (question.length > MAX_QUESTION_LENGTH) {
    return { ok: false, message: `A question can be at most ${MAX_QUESTION_LENGTH} characters` };
  }

  // Cost control: every step re-sends the whole conversation, so an unbounded
  // history means an unbounded bill. Keep the most recent messages only.
  const recent = uiMessages.slice(-MAX_CHAT_HISTORY);

  const messages = recent.flatMap((message): ModelMessage[] => {
    const text = textOf(message);
    if (text === '') return []; // e.g. an assistant turn that was only a tool call
    return message.role === 'user'
      ? [{ role: 'user', content: text.slice(0, MAX_QUESTION_LENGTH) }]
      : [{ role: 'assistant', content: text.slice(0, MAX_ASSISTANT_TEXT_LENGTH) }];
  });

  return { ok: true, messages, question };
}
