import { signInUrl } from './graphAuth.ts';

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 1024 * 1024;

/** A failure in words of our own: those of fetch may hold the address, the body or the headers. */
class AuthNetworkError extends Error {}

type Options = { headers?: Record<string, string>; body?: string };
type Answer<T> = { headers: Record<string, string>; body: T; status: number };

async function readText(response: Response, stop: Promise<never>): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), stop]);
      if (done) return text + decoder.decode();
      size += value.length;
      if (size > MAX_BYTES) throw new AuthNetworkError('the sign-in answer is larger than 1 MB');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.cancel().catch(() => {}); // a no-op when the end was reached
  }
}

/**
 * The network of a sign-in: that of MSAL, whose own client follows redirects, which repeat a POST with its
 * tokens at another host, and has no limit of time or size; and that of the sign-in to Google. `allowed` gives
 * an address as it was checked, or undefined when it is not one of that sign-in: nothing else is asked.
 */
export class AuthNetwork {
  readonly #fetch: typeof fetch;
  readonly #allowed: (given: string) => string | undefined;

  constructor(get: typeof fetch, allowed: (given: string) => string | undefined = signInUrl) {
    this.#fetch = get;
    this.#allowed = allowed;
  }

  sendGetRequestAsync<T>(url: string, options?: Options): Promise<Answer<T>> {
    return this.#send('GET', url, options);
  }

  sendPostRequestAsync<T>(url: string, options?: Options): Promise<Answer<T>> {
    return this.#send('POST', url, options);
  }

  async #send<T>(method: 'GET' | 'POST', given: string, options: Options = {}): Promise<Answer<T>> {
    const url = this.#allowed(given);
    if (url === undefined) throw new AuthNetworkError('not an address of the sign-in');
    const controller = new AbortController();
    const { signal } = controller;
    const stop = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new AuthNetworkError('no sign-in answer in 15 seconds')));
    });
    stop.catch(() => {});
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const request = this.#fetch(url, {
        method,
        headers: options.headers ?? {},
        ...(options.body !== undefined && { body: options.body }),
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal,
      });
      const response = await Promise.race([request, stop]);
      if (response.status >= 300 && response.status < 400) {
        response.body?.cancel().catch(() => {});
        throw new AuthNetworkError('the sign-in answered with a redirect');
      }
      if (response.status === 429) {
        response.body?.cancel().catch(() => {});
        throw new AuthNetworkError('the sign-in has too much to do');
      }
      const body: unknown = JSON.parse(await readText(response, stop));
      if (typeof body !== 'object' || body === null || Array.isArray(body))
        throw new AuthNetworkError('the sign-in answer is not valid');
      // Only Microsoft says what is wrong; a proxy or a page for a network sign-in does not.
      if (!response.ok && typeof (body as { error?: unknown }).error !== 'string')
        throw new AuthNetworkError('the sign-in answer is not valid');
      return { headers: Object.fromEntries(response.headers), body: body as T, status: response.status };
    } catch (error) {
      throw error instanceof AuthNetworkError
        ? error
        : new AuthNetworkError('the sign-in could not be reached');
    } finally {
      clearTimeout(timer);
    }
  }
}
