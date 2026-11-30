import { STREAM_ERROR_MESSAGE } from '@spending-assistant/shared';

/**
 * Turns whatever useChat reports as `error` into one sentence for the user.
 *
 * A chat request can fail at three different points, and each looks different
 * by the time it reaches the app:
 *
 *   1. No connection      fetch itself throws ("Network request failed"). The
 *                         server is not running, or the URL is wrong.
 *   2. Refused up front   the server answers 400 or 503 with a JSON body such
 *                         as { "error": "ai_disabled" }. useChat puts that body
 *                         text in error.message.
 *   3. Failed mid-answer  the stream had started (status 200), so the server
 *                         can only send an "error" chunk, with one fixed sentence.
 */
export function describeChatError(error: Error): string {
  if (error.message === STREAM_ERROR_MESSAGE) return STREAM_ERROR_MESSAGE; // case 3

  try {
    const body: unknown = JSON.parse(error.message); // case 2
    if (typeof body === 'object' && body !== null && 'error' in body) {
      if (body.error === 'ai_disabled') {
        return 'The assistant is switched off on the server (no API key is set).';
      }
      if (body.error === 'invalid_request' && 'message' in body && typeof body.message === 'string') {
        return body.message;
      }
    }
  } catch {
    // Not JSON: fall through to case 1.
  }

  return 'Could not reach the server. Check that it is running, then try again.'; // case 1
}
