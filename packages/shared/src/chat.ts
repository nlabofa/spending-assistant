import { z } from 'zod';

/**
 * The contract for POST /chat, shared by the server (which validates and
 * produces it) and the app (which will consume it in M4).
 *
 * The response carries the model's `steps` as well as the answer. That is the
 * "show your working" part: for any answer you can see which tool was called,
 * with which arguments, and what our code returned. It is what makes a wrong
 * answer debuggable, and it is the raw material for evals in M5.
 */

/** Long enough for a real question, short enough to cap what one request can cost. */
export const MAX_QUESTION_LENGTH = 500;

export const ChatRequestSchema = z.strictObject({
  question: z.string().trim().min(1).max(MAX_QUESTION_LENGTH),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

/** Token counts. null when the provider did not report them. */
export const ChatUsageSchema = z.object({
  inputTokens: z.number().int().nullable(),
  /**
   * How many of the input tokens the provider read from its prompt cache.
   * They are PART OF inputTokens, not extra, and are billed at a lower price
   * (see server/src/ai/cost.ts).
   */
  cachedInputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
});
export type ChatUsage = z.infer<typeof ChatUsageSchema>;

/** One tool call the model asked for, and what our code did with it. */
export const ChatToolCallSchema = z.object({
  /** Which step (model request) the call belongs to, starting at 1. */
  step: z.number().int().positive(),
  toolName: z.string(),
  /** The arguments the model chose. `unknown` because each tool has its own shape. */
  input: z.unknown(),
  /** What our function returned. null when the call failed (see `error`). */
  output: z.unknown(),
  /** Why the call did not run: bad arguments, unknown tool, or a thrown error. */
  error: z.string().nullable(),
});
export type ChatToolCall = z.infer<typeof ChatToolCallSchema>;

/** One request to the model and what came back. */
export const ChatStepSchema = z.object({
  step: z.number().int().positive(),
  /** "tool-calls" = the model wants a tool run; "stop" = it wrote its answer. */
  finishReason: z.string(),
  /** Text the model wrote in this step. Usually empty on a tool-call step. */
  text: z.string(),
  toolCalls: z.array(ChatToolCallSchema),
  /** Tokens for this step only. Input grows each step: the conversation is re-sent. */
  usage: ChatUsageSchema,
});
export type ChatStep = z.infer<typeof ChatStepSchema>;

export const ChatResponseSchema = z.object({
  answer: z.string(),
  /** True when the loop was cut off at the step limit before the model answered. */
  hitStepLimit: z.boolean(),
  steps: z.array(ChatStepSchema),
  /** Summed over all steps. */
  usage: ChatUsageSchema,
});
export type ChatResponse = z.infer<typeof ChatResponseSchema>;

/**
 * POST /chat/stream (M4): the streaming endpoint the app's useChat hook calls.
 *
 * useChat keeps the conversation on the phone and sends ALL of it with every
 * request, as "UI messages": each has a role and a list of `parts` (text parts,
 * tool parts, ...). The server is stateless, so this list is the conversation.
 *
 * That makes the list untrusted input, like any request body. The schema only
 * accepts the two roles a client may speak for (never "system"), and the server
 * reads only the text parts (see server/src/ai/history.ts).
 */

/**
 * The only text the app is given when a stream fails part-way. Shared so the
 * app can recognise it and so the server never sends a provider's raw error.
 */
export const STREAM_ERROR_MESSAGE = 'The assistant could not answer right now. Please try again.';

/** How many recent messages the server passes to the model. Older ones are dropped. */
export const MAX_CHAT_HISTORY = 20;

/** Upper bound on what a client may send at all, so a huge body is rejected early. */
export const MAX_CHAT_MESSAGES_IN_REQUEST = 200;

export const ChatUiMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  // Loose: parts have many shapes (text, tool calls, step markers) and the AI
  // SDK may add more. We only require that each one says what type it is.
  parts: z.array(z.looseObject({ type: z.string() })),
});
export type ChatUiMessage = z.infer<typeof ChatUiMessageSchema>;

export const ChatStreamRequestSchema = z.object({
  // Not strict: useChat also sends its own fields (id, trigger), which we ignore.
  messages: z.array(ChatUiMessageSchema).min(1).max(MAX_CHAT_MESSAGES_IN_REQUEST),
});
export type ChatStreamRequest = z.infer<typeof ChatStreamRequestSchema>;

/**
 * P1 batch 5: what the app draws UNDER an answer, read from the stream.
 *
 * Both shapes below reach the phone inside the reply stream, and the app
 * checks them with these schemas before drawing anything. The rule from M1
 * still holds: data that crossed the network is `unknown` until it is parsed.
 */

/** One transaction as query_transactions returns it (see toRow in server/src/tools/query.ts). */
export const ChatTransactionRowSchema = z.object({
  id: z.string(),
  /** Full ISO date and time with the Lagos offset, as in the fixtures. */
  date: z.string(),
  merchant: z.string().nullable(),
  category: z.string().nullable(),
  amountKobo: z.number().int(),
  /** Formatted on the server, so the row shows the same text the model was given. */
  amountFormatted: z.string(),
});
export type ChatTransactionRow = z.infer<typeof ChatTransactionRowSchema>;

/**
 * The parts of a query_transactions result that the app shows as evidence:
 * the period that was applied, how many transactions matched, and the rows.
 *
 * Not strict: the result has more fields (groups, coverage, kobo totals) and
 * this picks out only what is drawn. A server test parses a real result with
 * this schema, so the two sides cannot drift apart unnoticed.
 */
export const QueryEvidenceSchema = z.object({
  applied: z.object({
    direction: z.enum(['debit', 'credit', 'both']),
    /** What was looked up, in display words: "Transport", "Bolt". null = no such filter. */
    categoryLabel: z.string().nullable(),
    merchant: z.string().nullable(),
    /** The period in words, written by the server: "18 November 2026 to 1 December 2026". */
    period: z.string(),
  }),
  overall: z.object({ transactionCount: z.number().int() }),
  transactions: z.array(ChatTransactionRowSchema),
  transactionsTruncated: z.boolean(),
});
export type QueryEvidence = z.infer<typeof QueryEvidenceSchema>;

/** The same idea for get_upcoming_bills: the window that was counted, and how many bills. */
export const BillsEvidenceSchema = z.object({
  /** Written by the server: "1 December 2026 to payday on 1 January 2027". */
  period: z.string(),
  billCount: z.number().int(),
});
export type BillsEvidence = z.infer<typeof BillsEvidenceSchema>;

/** At most this many follow-up chips under one answer. */
export const MAX_FOLLOW_UPS = 3;

/**
 * The name of the stream chunk (and message part) that carries the follow-up
 * questions. The AI SDK reserves the "data-" prefix for an app's own parts:
 * a chunk {"type":"data-follow-ups","data":{...}} becomes a part of the same
 * type on the message, next to the text and tool parts.
 */
export const FOLLOW_UPS_PART_TYPE = 'data-follow-ups';

/**
 * Suggested next questions. Every string here was written by SERVER code from
 * a fixed list of templates; the model only chose which templates fit (see
 * server/src/ai/follow-ups.ts). The length cap is a second guard on the phone.
 */
export const FollowUpsDataSchema = z.object({
  questions: z.array(z.string().min(1).max(MAX_QUESTION_LENGTH)).max(MAX_FOLLOW_UPS),
});
export type FollowUpsData = z.infer<typeof FollowUpsDataSchema>;
