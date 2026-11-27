import { TransactionListSchema, type Transaction } from '@spending-assistant/shared';

import fixture from '../../../../fixtures/transactions.json';

/**
 * The repo-root fixture, bundled into the app so the list still shows when the
 * server is unreachable. Fake data only.
 */
export const bundledTransactions: Transaction[] = TransactionListSchema.parse(fixture);
