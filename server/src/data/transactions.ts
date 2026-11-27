import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { TransactionListSchema, type Transaction } from '@spending-assistant/shared';

export const FIXTURE_PATH = fileURLToPath(
  new URL('../../../fixtures/transactions.json', import.meta.url),
);

/** Reads the fixture and validates it against the shared Zod schema. Throws if it is invalid. */
export function loadTransactions(): Transaction[] {
  const raw: unknown = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
  return TransactionListSchema.parse(raw);
}
