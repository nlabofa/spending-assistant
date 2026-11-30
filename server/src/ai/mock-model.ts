/**
 * A scripted mock model for tests. Not a test file itself.
 *
 * It returns replies we write by hand, in order, so tests need no API key and
 * are deterministic. MockLanguageModelV4 comes from the AI SDK ('ai/test') and
 * stands in for a real provider at the lowest level: the same generateText
 * code path runs, only the network call is replaced.
 */
import assert from 'node:assert/strict';

import type { LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** A model reply that asks for a tool call. `input` is JSON text, as on the wire. */
export const toolCallReply = (toolName: string, input: unknown) => ({
  content: [
    { type: 'tool-call' as const, toolCallId: 'call_1', toolName, input: JSON.stringify(input) },
  ],
  finishReason: { unified: 'tool-calls' as const, raw: undefined },
  usage,
  warnings: [],
});

/** A model reply that is a plain text answer. */
export const textReply = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: undefined },
  usage,
  warnings: [],
});

/**
 * A mock model that returns `replies` in order (repeating the last one), and
 * records every request so tests can inspect what was sent.
 */
export function scriptedModel(replies: (ReturnType<typeof toolCallReply> | ReturnType<typeof textReply>)[]) {
  const requests: { tools?: { name: string }[]; prompt: { role: string }[] }[] = [];
  let index = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      requests.push(options as (typeof requests)[number]);
      const reply = replies[Math.min(index, replies.length - 1)];
      index += 1;
      assert.ok(reply);
      return reply;
    },
  });
  return { model: model as LanguageModel, requests };
}
