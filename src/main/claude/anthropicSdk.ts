import Anthropic from '@anthropic-ai/sdk';
import {
  API_BASE_URL,
  API_RETRIES,
  API_TIMEOUT_MS,
  API_TOTAL_MS,
  FALLBACK_BETA,
  type SendMessage,
} from '../../core/claude/backends/anthropicApi.ts';
import { SummaryError, type SummaryErrorCode } from '../../core/claude/summaryError.ts';

// The one place that uses the SDK. It reads many settings from the environment and from files of other tools
// (server, credentials, extra headers, logging, tracing). None of them may change where the text of a meeting
// goes or what is written about it, so everything it would look up is given here, and the request is made with
// a fixed set of headers to a fixed address.

const MESSAGES_URL = `${API_BASE_URL}/v1/messages`;

const headersFor = (apiKey: string): Record<string, string> => ({
  accept: 'application/json',
  'anthropic-beta': FALLBACK_BETA,
  'anthropic-version': '2026-10-21', // what this version of the SDK sends, as is the way the key is given
  authorization: `Bearer ${apiKey}`,
  'content-type': 'application/json',
  'user-agent': 'Anotacai',
});

const silent = { error() {}, warn() {}, info() {}, debug() {} };

/** Typed errors of the SDK, most specific first. */
function codeFor(error: unknown): SummaryErrorCode {
  if (error instanceof SummaryError) return error.code;
  if (error instanceof Anthropic.APIUserAbortError) return 'aborted';
  if (error instanceof Anthropic.BadRequestError) return 'request-refused';
  if (error instanceof Anthropic.AuthenticationError) return 'bad-key';
  if (error instanceof Anthropic.PermissionDeniedError) return 'bad-key';
  if (error instanceof Anthropic.NotFoundError) return 'bad-model';
  if (error instanceof Anthropic.RateLimitError) return 'rate-limit';
  if (error instanceof Anthropic.InternalServerError) return 'service-error';
  if (error instanceof Anthropic.APIConnectionTimeoutError) return 'timeout';
  if (error instanceof Anthropic.APIConnectionError) return 'network'; // before its parent APIError
  if (error instanceof Anthropic.APIError) {
    if (error.status === 413) return 'request-too-large';
    if (error.status === 402) return 'billing';
    if (error.type === 'rate_limit_error') return 'rate-limit'; // an error inside a stream has no status
    if (error.type === 'overloaded_error' || error.type === 'api_error') return 'service-error';
  }
  return 'unexpected';
}

/** How long the server asks to wait, in milliseconds, read as the SDK reads it. */
function waitOf(headers: Headers): number | undefined {
  let wait = Number.parseFloat(headers.get('retry-after-ms') ?? '');
  const after = headers.get('retry-after');
  if (after && !wait) {
    const seconds = Number.parseFloat(after);
    wait = Number.isNaN(seconds) ? Date.parse(after) - Date.now() : seconds * 1000;
  }
  return Number.isFinite(wait) && wait > 0 ? wait : undefined;
}

/** `fetch` and the times are for tests. */
export function anthropicSender(o: {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  totalMs?: number;
}): SendMessage {
  const { apiKey, fetch: send = globalThis.fetch, timeoutMs = API_TIMEOUT_MS } = o;
  const totalMs = o.totalMs ?? API_TOTAL_MS;
  return async (request, signal) => {
    if (typeof apiKey !== 'string' || !/^[\x21-\x7e]+$/.test(apiKey)) throw new SummaryError('no-key');
    let timedOut = false;
    let retryAfterMs: number | undefined;
    let isForeign = false;
    const stop = new AbortController();
    const total = AbortSignal.timeout(totalMs);
    const endsAt = performance.now() + totalMs;
    const guarded: typeof fetch = async (url, init) => {
      if (String(url) !== MESSAGES_URL || init?.method?.toUpperCase() !== 'POST') {
        isForeign = true;
        stop.abort(); // else the SDK would try again
        throw new SummaryError('unexpected');
      }
      // The SDK stops its own clock when the answer starts. This one runs until it ends.
      const limit = AbortSignal.timeout(timeoutMs);
      timedOut = false;
      limit.addEventListener('abort', () => {
        timedOut = true;
      });
      const answer = await send(url, {
        method: 'POST',
        body: init.body,
        headers: headersFor(apiKey),
        redirect: 'error',
        signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit,
      });
      if (answer.ok) {
        retryAfterMs = undefined;
        return answer;
      }
      // The wait is decided here and given to the SDK as one number, so that it never waits past the end.
      retryAfterMs = waitOf(answer.headers);
      const headers = new Headers(answer.headers);
      headers.delete('retry-after');
      headers.delete('retry-after-ms');
      if (retryAfterMs !== undefined) {
        if (retryAfterMs <= endsAt - performance.now()) headers.set('retry-after-ms', String(retryAfterMs));
        else headers.set('x-should-retry', 'false');
      }
      return new Response(answer.body, { status: answer.status, headers });
    };
    try {
      const client = new Anthropic({
        apiKey,
        authToken: null,
        baseURL: API_BASE_URL,
        webhookKey: null,
        defaultHeaders: {},
        fetch: guarded,
        fetchOptions: {},
        logLevel: 'off',
        logger: silent,
        maxRetries: API_RETRIES,
        middleware: [],
        openTelemetry: false,
        timeout: timeoutMs,
      });
      return await client.beta.messages
        .stream(request, { signal: AbortSignal.any([signal, total, stop.signal]) })
        .finalMessage();
    } catch (error) {
      if (signal.aborted) throw new SummaryError('aborted');
      if (isForeign) throw new SummaryError('unexpected');
      if (total.aborted || timedOut) throw new SummaryError('timeout');
      throw new SummaryError(codeFor(error), retryAfterMs === undefined ? undefined : retryAfterMs / 1000);
    }
  };
}
