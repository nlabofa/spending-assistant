import { Platform } from 'react-native';

import { TransactionListSchema, type Transaction } from '@spending-assistant/shared';

// 10.0.2.2 is how the Android emulator reaches the computer it runs on.
const DEFAULT_BASE_URL = Platform.OS === 'android' ? 'http://10.0.2.2:3000' : 'http://localhost:3000';

/** Not a secret: EXPO_PUBLIC_* values are bundled into the app. */
export const API_BASE_URL = (process.env.EXPO_PUBLIC_API_BASE_URL ?? DEFAULT_BASE_URL).replace(
  /\/+$/,
  '',
);

const TIMEOUT_MS = 4000;

async function getJson(path: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE_URL}${path}`, { signal: controller.signal });
    if (!response.ok) throw new Error(`${path} returned ${response.status}`);
    return (await response.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

/** True when GET /health answers with status "ok". Never throws. */
export async function checkHealth(): Promise<boolean> {
  try {
    const body = await getJson('/health');
    return typeof body === 'object' && body !== null && 'status' in body && body.status === 'ok';
  } catch {
    return false;
  }
}

/** GET /transactions, validated with the shared schema. Throws if unreachable or invalid. */
export async function fetchTransactions(): Promise<Transaction[]> {
  return TransactionListSchema.parse(await getJson('/transactions'));
}
