import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { checkHealth } from '@/lib/api';

export type ServerHealth = 'checking' | 'connected' | 'unreachable';

/** Calls GET /health whenever the screen gains focus, and on demand via `recheck`. */
export function useServerHealth() {
  const [health, setHealth] = useState<ServerHealth>('checking');

  const recheck = useCallback(async () => {
    setHealth('checking');
    setHealth((await checkHealth()) ? 'connected' : 'unreachable');
  }, []);

  useFocusEffect(
    useCallback(() => {
      void recheck();
    }, [recheck]),
  );

  return { health, recheck };
}
