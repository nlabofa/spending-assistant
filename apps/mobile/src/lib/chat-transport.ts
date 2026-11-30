import { DefaultChatTransport } from 'ai';
import { fetch as expoFetch } from 'expo/fetch';

import { API_BASE_URL } from './api';

/**
 * How useChat reaches the server.
 *
 * A "transport" is the part of useChat that makes the HTTP request and reads
 * the reply. DefaultChatTransport POSTs { messages } to `api` and parses the
 * Server-Sent Events that come back (the `data: {...}` lines from M4 batch 1).
 *
 * Why `expo/fetch` and not the global fetch: React Native's built-in fetch
 * waits for the whole response body before giving it to JavaScript, so the
 * answer would appear all at once. `expo/fetch` exposes the body as a stream
 * (`response.body.getReader()`), which is what lets text show up as it is
 * generated. This is the one line that makes streaming work on a phone.
 *
 * Nothing secret is here. The app only knows the server's URL; the OpenAI key
 * stays in the server's .env.
 */
export const chatTransport = new DefaultChatTransport({
  api: `${API_BASE_URL}/chat/stream`,
  // The cast: expo/fetch has the same call shape as fetch, but TypeScript sees
  // its Response type as a different one.
  fetch: expoFetch as unknown as typeof globalThis.fetch,
});
