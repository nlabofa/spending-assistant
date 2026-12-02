/**
 * A scripted mock model for tests. Not a test file itself.
 *
 * It returns replies we write by hand, in order, so tests need no API key and
 * are deterministic. MockLanguageModelV4 comes from the AI SDK ('ai/test') and
 * stands in for a real provider at the lowest level: the same generateText
 * code path runs, only the network call is replaced.
 */
import assert from 'node:assert/strict';

import { type LanguageModel, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

const usage = {
  // 4 of the 10 input tokens come from the provider's prompt cache, so tests can see that count carried through.
  inputTokens: { total: 10, noCache: 6, cacheRead: 4, cacheWrite: undefined },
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

/**
 * A reply cut off at the output cap, part-way through a tool call's arguments.
 * This is what a real model produced for "Most expensive spend cat?": it tried
 * one call per category and ran out of tokens.
 */
/** A sentence, then a tool call, in one reply: the "Let me check..." shape seen on real runs. */
export const textThenToolCallReply = (text: string, toolName: string, input: unknown) => ({
  content: [
    { type: 'text' as const, text },
    { type: 'tool-call' as const, toolCallId: 'call_1', toolName, input: JSON.stringify(input) },
  ],
  finishReason: { unified: 'tool-calls' as const, raw: undefined },
  usage,
  warnings: [],
});

export const cutOffReply = () => ({
  content: [
    { type: 'tool-call' as const, toolCallId: 'call_1', toolName: 'query_transactions', input: '{"category":' },
  ],
  finishReason: { unified: 'length' as const, raw: undefined },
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

type Reply =
  | ReturnType<typeof toolCallReply>
  | ReturnType<typeof textReply>
  | ReturnType<typeof textThenToolCallReply>
  | ReturnType<typeof cutOffReply>;

// The chunk type a provider streams, read off the mock's own doStream so we do
// not need a direct dependency on the provider-types package.
type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamChunk = StreamResult['stream'] extends ReadableStream<infer Chunk> ? Chunk : never;

/**
 * The same reply, as the chunks a provider would stream. Text is split into
 * words so tests see several text-delta chunks, as with a real model.
 */
function toStreamChunks(reply: Reply): StreamChunk[] {
  const chunks: StreamChunk[] = [];
  for (const part of reply.content) {
    if (part.type === 'tool-call') {
      chunks.push(part);
      continue;
    }
    chunks.push({ type: 'text-start', id: 'text-1' });
    for (const delta of part.text.match(/\S+\s*/g) ?? []) {
      chunks.push({ type: 'text-delta', id: 'text-1', delta });
    }
    chunks.push({ type: 'text-end', id: 'text-1' });
  }
  chunks.push({ type: 'finish', finishReason: reply.finishReason, usage: reply.usage });
  return chunks;
}

/**
 * A mock model that returns `replies` in order (repeating the last one), and
 * records every request so tests can inspect what was sent. It answers both
 * generateText (doGenerate) and streamText (doStream) from the same script.
 */
export function scriptedModel(replies: Reply[], modelId?: string) {
  const requests: {
    tools?: { name: string }[];
    toolChoice?: { type: string };
    providerOptions?: Record<string, Record<string, unknown>>;
    prompt: { role: string; content?: unknown }[];
  }[] = [];
  let index = 0;
  const next = (options: unknown) => {
    requests.push(options as (typeof requests)[number]);
    const reply = replies[Math.min(index, replies.length - 1)];
    index += 1;
    assert.ok(reply);
    return reply;
  };
  const model = new MockLanguageModelV4({
    // Only the cost tests pass one: a price is looked up by model id.
    ...(modelId === undefined ? {} : { modelId }),
    doGenerate: async (options) => next(options),
    doStream: async (options) => ({
      stream: simulateReadableStream({ chunks: toStreamChunks(next(options)) }),
    }),
  });
  return { model: model as LanguageModel, requests };
}
