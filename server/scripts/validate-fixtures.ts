import { readFileSync } from 'node:fs';

import { TransactionListSchema } from '@spending-assistant/shared';

import { FIXTURE_PATH } from '../src/data/transactions';

const MIN = 28;
const MAX = 32;

const raw: unknown = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
const result = TransactionListSchema.safeParse(raw);

const problems: string[] = [];

if (!result.success) {
  for (const issue of result.error.issues) {
    problems.push(`${issue.path.join('.')}: ${issue.message}`);
  }
} else {
  const transactions = result.data;

  if (transactions.length < MIN || transactions.length > MAX) {
    problems.push(`expected ${MIN}-${MAX} transactions, found ${transactions.length}`);
  }

  const ids = new Set<string>();
  for (const txn of transactions) {
    if (ids.has(txn.id)) problems.push(`duplicate id ${txn.id}`);
    ids.add(txn.id);
  }

  const october = transactions.filter((txn) => txn.date.startsWith('2026-10')).length;
  if (october < 12) problems.push(`expected at least 12 October transactions, found ${october}`);

  if (problems.length === 0) {
    console.log(`fixtures OK: ${transactions.length} transactions (${october} in October)`);
  }
}

if (problems.length > 0) {
  console.error(`fixtures INVALID (${FIXTURE_PATH}):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
