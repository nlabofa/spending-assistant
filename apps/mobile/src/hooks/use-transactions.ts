import { useCallback, useEffect, useState } from 'react';

import type { Transaction } from '@spending-assistant/shared';

import { bundledTransactions } from '@/data/bundled-transactions';
import { fetchTransactions } from '@/lib/api';

export type TransactionSource = 'server' | 'bundled';

/**
 * Starts with the bundled fixture, then swaps in GET /transactions if the
 * server answers. Either way the user sees a list.
 */
export function useTransactions() {
  const [transactions, setTransactions] = useState<Transaction[]>(bundledTransactions);
  const [source, setSource] = useState<TransactionSource>('bundled');
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchTransactions().then(
      (fromServer) => {
        if (cancelled) return;
        setTransactions(fromServer);
        setSource('server');
      },
      () => {
        // Server unreachable or response invalid: keep the bundled copy.
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      setTransactions(await fetchTransactions());
      setSource('server');
    } catch {
      setTransactions(bundledTransactions);
      setSource('bundled');
    } finally {
      setRefreshing(false);
    }
  }, []);

  return { transactions, source, refreshing, refresh };
}
