/** fetch helpers shared by the HTTP-based providers. */
import { AiError, type AiErrorKind } from '../types';

/** Waits before each new try, when the provider does not say how long to wait. Free tiers are often busy for a minute. */
const RETRY_DELAYS_MS = [1_000, 3_000, 9_000, 20_000, 30_000];
/**
 * A longer wait than this is reported to the user instead of leaving them in
 * front of a spinner. Limits per minute ask for up to a minute.
 */
const MAX_RETRY_WAIT_MS = 65_000;

/** An exhausted balance or daily quota, which does not come back within a minute. */
const USED_UP = /insufficient_quota|per.?day/i;

/** How long to wait before trying a failed request again, or null when trying again cannot help. */
function retryDelay(status: number, headers: Headers, body: string, attempt: number): number | null {
  if (status !== 408 && status !== 429 && status < 500) return null;
  if (USED_UP.test(body)) return null;
  const header = headers.get('retry-after');
  let asked = header ? Number(header) * 1_000 : NaN;
  if (header && Number.isNaN(asked)) asked = Date.parse(header) - Date.now();
  // Gemini names the wait in the body: "retryDelay": "34s".
  if (Number.isNaN(asked)) asked = Number(/"retryDelay"\s*:\s*"([\d.]+)s"/.exec(body)?.[1] ?? NaN) * 1_000;
  // Rounded down, a wait can be named too short or even as "0s", and the tries would be used up at once.
  if (!Number.isNaN(asked)) return asked <= MAX_RETRY_WAIT_MS ? Math.max(RETRY_DELAYS_MS[attempt], asked) : null;
  // Reports run in parallel; the jitter keeps them from all coming back at once.
  return RETRY_DELAYS_MS[attempt] * (1 + Math.random() * 0.25);
}

function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = (): void => {
      clearTimeout(timer);
      reject(new AiError('aborted', 'Cancelled.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
  });
}

/** `retry` repeats the request after a rate limit or a temporary server error. */
export async function request(url: string, init: RequestInit, options: { retry?: boolean } = {}): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const result = await send(url, init);
    if (result.response) return result.response;
    const { error, headers, body } = result;
    const delay =
      options.retry && attempt < RETRY_DELAYS_MS.length && error.kind !== 'tooLong'
        ? retryDelay(error.status ?? 0, headers, body, attempt)
        : null;
    if (delay === null) throw error;
    await wait(delay, init.signal);
  }
}

type Sent = { response: Response } | { response?: undefined; error: AiError; headers: Headers; body: string };

async function send(url: string, init: RequestInit): Promise<Sent> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw new AiError('aborted', 'Cancelled.');
    // Browsers report unreachable hosts and CORS rejections the same way.
    throw new AiError('network', error instanceof Error ? error.message : String(error));
  }
  if (response.ok) return { response };

  let detail = '';
  let body = '';
  try {
    body = await response.text();
    try {
      type Reply = { error?: { message?: string } | string; message?: string };
      const reply = JSON.parse(body) as Reply | Reply[];
      // Google wraps the error in a list.
      const parsed = Array.isArray(reply) ? (reply[0] ?? {}) : reply;
      detail = typeof parsed.error === 'string' ? parsed.error : (parsed.error?.message ?? parsed.message ?? body);
    } catch {
      detail = body;
    }
  } catch {
    // no body
  }
  detail = detail.slice(0, 400) || response.statusText;
  const status = response.status;
  return { error: new AiError(errorKind(status, detail, body), detail, status), headers: response.headers, body };
}

function errorKind(status: number, detail: string, body: string): AiErrorKind {
  if (status === 401 || status === 403) return 'auth';
  // Google answers a wrong key with 400.
  if (status === 400 && /api key|authorization header/i.test(detail)) return 'auth';
  if (status === 404) return 'modelNotFound';
  if (status === 402 || (status === 429 && USED_UP.test(body))) return 'noCredit';
  if (status === 429) return 'rateLimit';
  if (status === 413 || /context length|context window|too long|maximum context|too many tokens/i.test(detail)) return 'tooLong';
  if (status === 503 || status === 529) return 'overloaded';
  if (status >= 500) return 'server';
  return 'badRequest';
}

/** Yields the lines of a streamed response body. */
export async function* lines(response: Response, signal?: AbortSignal): AsyncGenerator<string> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line) yield line;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield buffer.trim();
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      throw new AiError('aborted', 'Cancelled.');
    }
    throw new AiError('network', error instanceof Error ? error.message : String(error));
  } finally {
    // When the caller stops early, the server must stop generating too.
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}
