import { randomUUID } from 'node:crypto';

import { ChatRequestSchema, type ChatResponse, type Transaction } from '@spending-assistant/shared';
import type { LanguageModel } from 'ai';
import { Router } from 'express';

import { answerQuestion, ChatError, formatChatStep } from '../ai/chat';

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
 * `getModel` and `transactions` are passed in so tests can mount this router
 * with a mock model and their own rows.
 */
export function createChatRouter(
  getModel: () => LanguageModel | null,
  transactions: readonly Transaction[],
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

  return router;
}
