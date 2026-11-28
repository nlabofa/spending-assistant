import {
  CategoriseRequestSchema,
  type CategoriseResponse,
  type CategoriseResult,
} from '@spending-assistant/shared';
import type { LanguageModel } from 'ai';
import { Router } from 'express';

import {
  CATEGORISE_CONCURRENCY,
  CategoriseError,
  categoriseTransaction,
  mapWithConcurrency,
} from '../ai/categorise';

/**
 * POST /categorise
 *
 * Body: one transaction or an array (see CategoriseRequestSchema).
 * 200: { results: [{ id, category, merchant, confidence }] }
 * 400: the request body is wrong (the caller's fault)
 * 502: the model call failed or returned invalid output (the upstream's fault)
 * 503: no OPENAI_API_KEY on this server (AI is switched off)
 *
 * `getModel` is passed in so tests can mount this router with a mock model.
 */
export function createCategoriseRouter(getModel: () => LanguageModel | null): Router {
  const router = Router();

  router.post('/categorise', async (req, res) => {
    // 1. Validate the input before spending any tokens on it.
    const parsed = CategoriseRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_request',
        message: 'Body must be one transaction or an array of transactions',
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

    const inputs = Array.isArray(parsed.data) ? parsed.data : [parsed.data];

    try {
      // 2. One model call per transaction: each call has a small, focused prompt
      // and can be scored on its own, which is what the evals in M5 need.
      const results = await mapWithConcurrency(
        inputs,
        CATEGORISE_CONCURRENCY,
        async (input): Promise<CategoriseResult> => {
          const { categorisation } = await categoriseTransaction(model, input);
          return { id: input.id, ...categorisation };
        },
      );

      const body: CategoriseResponse = { results };
      res.json(body);
    } catch (error) {
      // 3. A bad model reply is an expected event, not a crash: answer with a
      // clear error and the id of the transaction that failed.
      if (error instanceof CategoriseError) {
        console.error(`categorise failed for ${error.transactionId}: ${error.code}`);
        res.status(502).json({
          error: error.code,
          message: error.message,
          transactionId: error.transactionId,
        });
        return;
      }
      throw error; // unknown bug: let Express's error handler return a 500
    }
  });

  return router;
}
