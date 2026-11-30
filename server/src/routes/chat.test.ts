/**
 * Tests for POST /chat over real HTTP, with a scripted mock model.
 *
 * Each test starts the router on a free port (port 0 = "pick one for me") and
 * calls it with fetch, so the JSON parsing, validation and status codes are
 * exercised exactly as a client would see them.
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { ChatResponseSchema } from '@spending-assistant/shared';
import type { LanguageModel } from 'ai';
import express from 'express';

import { scriptedModel, textReply, toolCallReply } from '../ai/mock-model';
import { loadTransactions } from '../data/transactions';
import { createChatRouter } from './chat';

const transactions = loadTransactions();

/** Mounts the router, sends one POST /chat, and shuts the server down again. */
async function postChat(model: LanguageModel | null, body: unknown) {
  const app = express();
  app.use(express.json());
  app.use(createChatRouter(() => model, transactions));

  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as Record<string, unknown> };
  } finally {
    server.close();
  }
}

test('200: returns the answer and the steps behind it', async () => {
  const { model } = scriptedModel([
    toolCallReply('get_spending', { category: 'food_dining', from: '2026-10-01', to: '2026-10-31' }),
    textReply('You spent ₦18,500.00 on food in October.'),
  ]);

  const { status, json } = await postChat(model, { question: 'How much did I spend on food in October?' });

  assert.equal(status, 200);
  // The body matches the contract the app will rely on in M4.
  const body = ChatResponseSchema.parse(json);
  assert.equal(body.answer, 'You spent ₦18,500.00 on food in October.');
  assert.equal(body.hitStepLimit, false);
  assert.equal(body.steps.length, 2);
  assert.equal(body.steps[0]?.toolCalls[0]?.toolName, 'get_spending');
  assert.equal(
    (body.steps[0]?.toolCalls[0]?.output as { totalFormatted: string }).totalFormatted,
    '₦18,500.00',
  );
});

test('400: a missing, empty or over-long question never reaches the model', async () => {
  const { model, requests } = scriptedModel([textReply('should not be called')]);

  for (const body of [{}, { question: '   ' }, { question: 'x'.repeat(501) }, { question: 'hi', extra: 1 }]) {
    const { status, json } = await postChat(model, body);
    assert.equal(status, 400);
    assert.equal(json.error, 'invalid_request');
  }
  assert.equal(requests.length, 0);
});

test('503: no model configured', async () => {
  const { status, json } = await postChat(null, { question: 'food in Oct?' });
  assert.equal(status, 503);
  assert.equal(json.error, 'ai_disabled');
});
