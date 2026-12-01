import { readFileSync } from 'node:fs';

import { AccountSchema, TransactionListSchema } from '@spending-assistant/shared';

import { ACCOUNT_FIXTURE_PATH } from '../src/data/account';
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

  // P1: the account fixture. Beyond its shape, check that it agrees with the
  // transactions, because two files describing one account can drift apart.
  const account = AccountSchema.safeParse(JSON.parse(readFileSync(ACCOUNT_FIXTURE_PATH, 'utf8')));
  if (!account.success) {
    for (const issue of account.error.issues) {
      problems.push(`account.json ${issue.path.join('.')}: ${issue.message}`);
    }
  } else {
    const last = transactions[transactions.length - 1];
    if (last !== undefined && account.data.balanceAsOf !== last.date) {
      problems.push(`account.json balanceAsOf should be the last transaction's date (${last.date})`);
    }

    // Replay the transactions from the last row that states a balance. The
    // result must be the balance in account.json.
    const anchor = transactions.findLastIndex((txn) => txn.balanceAfterKobo !== undefined);
    if (anchor === -1) {
      problems.push('no transaction has balanceAfterKobo, so the account balance cannot be checked');
    } else {
      let balance = transactions[anchor]?.balanceAfterKobo ?? 0;
      for (const txn of transactions.slice(anchor + 1)) {
        balance += txn.direction === 'credit' ? txn.amountKobo : -txn.amountKobo;
      }
      if (balance !== account.data.balanceKobo) {
        problems.push(`account.json balanceKobo is ${account.data.balanceKobo}, but the transactions give ${balance}`);
      }
    }

    const billIds = new Set<string>();
    for (const bill of account.data.bills) {
      if (billIds.has(bill.id)) problems.push(`account.json duplicate bill id ${bill.id}`);
      billIds.add(bill.id);
    }
  }

  if (problems.length === 0) {
    console.log(`fixtures OK: ${transactions.length} transactions (${october} in October), account balance agrees`);
  }
}

if (problems.length > 0) {
  console.error('fixtures INVALID:');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
