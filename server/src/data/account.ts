import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AccountSchema, type Account } from '@spending-assistant/shared';

export const ACCOUNT_FIXTURE_PATH = fileURLToPath(
  new URL('../../../fixtures/account.json', import.meta.url),
);

/** Reads the account fixture and validates it against the shared Zod schema. Throws if it is invalid. */
export function loadAccount(): Account {
  const raw: unknown = JSON.parse(readFileSync(ACCOUNT_FIXTURE_PATH, 'utf8'));
  return AccountSchema.parse(raw);
}
