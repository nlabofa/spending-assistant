import { randomUUID } from 'node:crypto';

import {
  ChatRequestSchema,
  ChatStreamRequestSchema,
  STREAM_ERROR_MESSAGE,
  type Account,
  type ChatResponse,
  type Transaction,
} from '@spending-assistant/shared';
import {
  type LanguageModel,
  pipeUIMessageStreamToResponse,
  toUIMessageStream,
  type UIMessageChunk,
} from 'ai';
import { Router } from 'express';

import {
  answerQuestion,
  ChatError,
  formatChatStep,
  NO_ANSWER_FALLBACK,
  streamAnswer,
} from '../ai/chat';
import { toModelHistory } from '../ai/history';

/**
 * Guarantees a streamed reply contains some text.
 *
 * A run can end with nothing written: the step limit was reached, or a reply
 * was cut off at the output cap. POST /chat handles that by swapping in a
 * fallback answer before it responds. A stream cannot swap anything, because
 * earlier chunks are already on the phone, so this sits in the pipe instead: it
 * passes every chunk through untouched, remembers whether any text went by,
 * and, if none did, adds the fallback sentence just before the final "finish"
 * chunk. The app needs no special case: it receives ordinary text chunks.
 *
 * A TransformStream is the web-standard way to do this: `transform` runs once
 * per chunk and decides what to pass on.
 */
function withFallbackText(stream: ReadableStream<UIMessageChunk>): ReadableStream<UIMessageChunk> {
  let sawText = false;
  let sawError = false;

  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(chunk, controller) {
        if (chunk.type === 'text-delta' && chunk.delta.trim() !== '') sawText = true;
        // A failed run already tells the app what happened through its error chunk.
        if (chunk.type === 'error') sawError = true;

        if (chunk.type === 'finish' && !sawText && !sawError) {
          controller.enqueue({ type: 'text-start', id: 'fallback' });
          controller.enqueue({ type: 'text-delta', id: 'fallback', delta: NO_ANSWER_FALLBACK });
          controller.enqueue({ type: 'text-end', id: 'fallback' });
        }
        controller.enqueue(chunk);
      },
    }),
  );
}

/**
 * POST /chat
 *
 * Body: { question: string }
 * 200: { answer, hitStepLimit, steps, usage }   (see ChatResponseSchema)
 * 400: the request body is wrong (the caller's fault)
 * 500: a tool outside the allowlist ran (our bug; no answer is returned)
 * 502: the model provider call failed (the upstream's fault)
 * 503: no OPENAI_API_KEY on this server (AI is switched off)
 *
 * Not streaming: the whole answer is returned in one JSON body. Streaming is M4.
 *
 * `getModel`, `transactions` and `account` are passed in so tests can mount this router
 * with a mock model and their own rows.
 */
export function createChatRouter(
  getModel: () => LanguageModel | null,
  transactions: readonly Transaction[],
  account: Account,
): Router {
  const router = Router();

  router.post('/chat', async (req, res) => {
    // 1. Validate before spending tokens. The length cap in the schema is also
    // a cost control: the question is sent to the model on every step.
    const parsed = ChatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_request',
        message: 'Body must be { "question": string }',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
      return;
    }

    const model = getModel();
    if (model === null) {
      res.status(503).json({
        error: 'ai_disabled',
        message: 'OPENAI_API_KEY is not set on the server',
      });
      return;
    }

    // A short id on every log line, so the lines of two requests that overlap
    // in time can be told apart.
    const requestId = randomUUID().slice(0, 8);
    const log = (line: string) => console.log(`[chat ${requestId}] ${line}`);
    const startedAt = Date.now();

    // Fine for fixtures. With real users, the question and tool results are
    // personal financial data: log ids and counts instead, or send the detail
    // to a tracing tool with access control (Langfuse, the optional extra after M3).
    log(`question: ${JSON.stringify(parsed.data.question)}`);

    try {
      // 2. Run the loop. Each step is logged as it finishes, not at the end.
      const outcome = await answerQuestion({
        model,
        transactions,
        account,
        question: parsed.data.question,
        onStep: (step) => formatChatStep(step).forEach(log),
      });

      log(
        `done: ${outcome.stepCount} step(s), ${outcome.toolCalls.length} tool call(s), ` +
          `${outcome.usage.inputTokens ?? '?'} in / ${outcome.usage.outputTokens ?? '?'} out tokens, ` +
          `${Date.now() - startedAt} ms${outcome.hitStepLimit ? ', HIT STEP LIMIT' : ''}`,
      );

      const body: ChatResponse = {
        answer: outcome.answer,
        hitStepLimit: outcome.hitStepLimit,
        steps: outcome.steps,
        usage: outcome.usage,
      };
      res.json(body);
    } catch (error) {
      if (error instanceof ChatError) {
        log(`failed: ${error.code} after ${Date.now() - startedAt} ms`);
        // tool_not_allowed means our own allowlist filter was bypassed: that is
        // a server bug (500), not an upstream failure (502).
        res.status(error.code === 'tool_not_allowed' ? 500 : 502).json({
          error: error.code,
          message: error.message,
        });
        return;
      }
      throw error; // unknown bug: let Express's error handler return a 500
    }
  });

  /**
   * POST /chat/stream (M4)
   *
   * Body: { messages: UIMessage[] }, the whole conversation, as useChat sends it.
   * 200: a stream of Server-Sent Events (content-type text/event-stream). Each
   *      event is one line, `data: {json}`, and the JSON is a typed chunk:
   *
   *        {"type":"start"}                                   a new assistant message
   *        {"type":"tool-input-available","toolName":...}     the model asked for a tool
   *        {"type":"tool-output-available","output":...}      our code ran it
   *        {"type":"text-delta","delta":"You spent"}          a piece of the answer
   *        {"type":"finish"}                                  the message is complete
   *
   *      then `data: [DONE]`. useChat reads these and builds the message for us.
   * 400 / 503: as for POST /chat, as ordinary JSON, because nothing has been
   *      streamed yet.
   *
   * After the first chunk is sent the status code is already 200 and cannot
   * change, so a failure mid-answer travels inside the stream as an
   * {"type":"error"} chunk instead.
   */
  router.post('/chat/stream', (req, res) => {
    // 1. Validate the shape, then reduce the client's history to plain text.
    const parsed = ChatStreamRequestSchema.safeParse(req.body);
    const history = parsed.success ? toModelHistory(parsed.data.messages) : null;
    if (!parsed.success || history === null || !history.ok) {
      res.status(400).json({
        error: 'invalid_request',
        message:
          history !== null && !history.ok
            ? history.message
            : 'Body must be { "messages": [{ role, parts }] } with roles "user" or "assistant"',
      });
      return;
    }

    const model = getModel();
    if (model === null) {
      res.status(503).json({
        error: 'ai_disabled',
        message: 'OPENAI_API_KEY is not set on the server',
      });
      return;
    }

    const requestId = randomUUID().slice(0, 8);
    const log = (line: string) => console.log(`[chat ${requestId}] ${line}`);
    const startedAt = Date.now();
    log(`stream question: ${JSON.stringify(history.question)} (${history.messages.length} message(s) of history)`);

    // 2. Start the loop. This returns at once; the model call happens as the
    // response is read. Same controls and same step log as POST /chat.
    const result = streamAnswer({
      model,
      transactions,
      account,
      messages: history.messages,
      onStep: (step) => formatChatStep(step).forEach(log),
      onEnd: (summary) => {
        if (summary.disallowedTool !== null) {
          console.error(`[chat ${requestId}] ALERT: tool "${summary.disallowedTool}" ran but is not on the allowlist`);
        }
        log(
          `done: ${summary.stepCount} step(s), ${summary.toolCallCount} tool call(s), ` +
            `${summary.usage.inputTokens ?? '?'} in / ${summary.usage.outputTokens ?? '?'} out tokens, ` +
            `${Date.now() - startedAt} ms${summary.hitStepLimit ? ', HIT STEP LIMIT' : ''}` +
            `${summary.cutOff ? ', CUT OFF AT OUTPUT CAP' : ''}`,
        );
      },
      onError: (error) => log(`failed: ${error.code} after ${Date.now() - startedAt} ms`),
    });

    // 3. Translate and send. Two layers, both from the AI SDK:
    //    toUIMessageStream            model events → the typed chunks above
    //    pipeUIMessageStreamToResponse  chunks → `data: ...` lines on an Express response
    void pipeUIMessageStreamToResponse({
      response: res,
      stream: withFallbackText(
        toUIMessageStream({
          stream: result.stream,
          // What the phone is told when the stream fails. Never the raw error:
          // provider errors can echo the request, including the system prompt.
          onError: () => STREAM_ERROR_MESSAGE,
        }),
      ),
    });
  });

  return router;
}
