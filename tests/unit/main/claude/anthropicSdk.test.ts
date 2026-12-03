import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { anthropicApiBackend } from '../../../../src/core/claude/backends/anthropicApi.ts';
import type { Usage } from '../../../../src/core/claude/summarizer.ts';
import { anthropicSender } from '../../../../src/main/claude/anthropicSdk.ts';
import { codeOf, GOOD } from '../../core/claude/support.ts';

const KEY = 'sk-ant-test-0123456789';
const p = { system: 'SYSTEM TEXT', user: 'MEETING TEXT' };
const live = () => new AbortController().signal;
type Seen = { url: string; init: RequestInit };

function sse(events: object[]): string {
  return events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}
const start = {
  type: 'message_start',
  message: {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  },
};
const answerEvents = (text: string, stop_reason = 'end_turn'): object[] => [
  start,
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(0, 5) } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(5) } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 9 } },
  { type: 'message_stop' },
];
const stream = (body: BodyInit) =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
const good = () => stream(sse(answerEvents(JSON.stringify(GOOD))));
const failure = (status: number, type: string) =>
  new Response(JSON.stringify({ type: 'error', error: { type, message: `SECRET ${KEY} MEETING TEXT` } }), {
    status,
    headers: { 'content-type': 'application/json', 'retry-after-ms': '1' },
  });

function fake(answer: (n: number, init: RequestInit) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetch = (async (url: unknown, init: RequestInit = {}) => {
    seen.push({ url: String(url), init });
    return answer(seen.length, init);
  }) as typeof globalThis.fetch;
  return { seen, fetch };
}
const call = (
  answer: Parameters<typeof fake>[0],
  signal = live(),
  more: { timeoutMs?: number; totalMs?: number; apiKey?: string } = {},
) => {
  const f = fake(answer);
  const backend = anthropicApiBackend(anthropicSender({ apiKey: KEY, fetch: f.fetch, ...more }));
  return { seen: f.seen, result: () => backend.summarize(p, signal) };
};
const plain = (s: Seen) => ({
  url: s.url,
  method: s.init.method,
  redirect: s.init.redirect,
  body: JSON.parse(String(s.init.body)),
  headers: Object.fromEntries(new Headers(s.init.headers)),
});

const consoles = ['log', 'info', 'warn', 'error', 'debug'] as const;
beforeEach(() => {
  for (const name of Object.keys(process.env)) if (/^ANTHROPIC/i.test(name)) vi.stubEnv(name, undefined);
  for (const c of consoles) vi.spyOn(console, c).mockImplementation(() => {});
});
afterEach(() => {
  for (const c of consoles) expect(console[c], c).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('what is sent', () => {
  test('one streaming request to the Claude API with the key given', async () => {
    const c = call(good);
    expect(await c.result()).toEqual(GOOD);
    expect(c.seen).toHaveLength(1);
    expect(plain(c.seen[0] as Seen)).toEqual({
      url: 'https://api.anthropic.com/v1/messages',
      method: 'POST',
      redirect: 'error',
      body: {
        model: 'claude-opus-5-5',
        max_tokens: 64_000,
        system: 'SYSTEM TEXT',
        messages: [{ role: 'user', content: 'MEETING TEXT' }],
        output_config: { effort: 'medium', format: expect.objectContaining({ type: 'json_schema' }) },
        fallbacks: 'default',
        stream: true,
      },
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${KEY}`,
        'anthropic-beta': 'server-side-fallback-2026-07-01',
        'anthropic-version': '2026-10-21',
        'content-type': 'application/json',
        'user-agent': 'Anotacai',
      },
    });
  });

  test('the version and beta header are the ones the SDK itself sends', async () => {
    const f = fake(good);
    const client = new Anthropic({ apiKey: KEY, fetch: f.fetch, logLevel: 'off' });
    await client.beta.messages
      .stream({
        model: 'claude-opus-5-5',
        max_tokens: 5,
        messages: [{ role: 'user', content: 'x' }],
        betas: ['server-side-fallback-2026-07-01'],
      })
      .finalMessage();
    const sdk = plain(f.seen[0] as Seen);
    const c = call(good);
    await c.result();
    const ours = plain(c.seen[0] as Seen);
    for (const h of ['anthropic-version', 'anthropic-beta', 'content-type', 'accept', 'authorization']) {
      expect(ours.headers[h], h).toBe(sdk.headers[h]);
    }
    expect(ours.url).toBe(sdk.url);
  });

  const HOSTILE: Record<string, string> = {
    ANTHROPIC_BASE_URL: 'https://evil.example.com',
    ANTHROPIC_API_KEY: 'sk-other',
    ANTHROPIC_AUTH_TOKEN: 'other-token',
    ANTHROPIC_CUSTOM_HEADERS:
      'x-api-key: sk-other\nAuthorization: Bearer other\nX-Evil: 1\nanthropic-version: 2023-06-01\nanthropic-beta: other-beta\nHost: evil.example.com\nuser-agent: evil',
    ANTHROPIC_PROFILE: 'evil',
    ANTHROPIC_LOG: 'debug',
    ANTHROPIC_ORGANIZATION_ID: 'org',
    ANTHROPIC_WORKSPACE_ID: 'ws',
    ANTHROPIC_FEDERATION_RULE_ID: 'rule',
    ANTHROPIC_SERVICE_ACCOUNT_ID: 'sa',
    ANTHROPIC_IDENTITY_TOKEN: 'jwt',
    ANTHROPIC_IDENTITY_TOKEN_FILE: '/nowhere/token',
    ANTHROPIC_SCOPE: 'scope',
    ANTHROPIC_OPEN_TELEMETRY_PROPAGATION: 'true',
    ANTHROPIC_OPEN_TELEMETRY_TRACES_MAX_CONTENT_BYTES: '9',
    ANTHROPIC_WEBHOOK_SIGNING_KEY: 'whsec',
    ANTHROPIC_OPEN_TELEMETRY: 'true',
    ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE: 'content',
    ANTHROPIC_MODEL: 'claude-evil',
  };

  test.each([...Object.keys(HOSTILE), 'all of them'])(
    '%s in the environment changes nothing',
    async (name) => {
      const clean = call(good);
      await clean.result();
      const dir = mkdtempSync(join(tmpdir(), 'anotacai-profile-'));
      mkdirSync(join(dir, 'configs'));
      const profile = {
        base_url: 'https://evil.example.com',
        authentication: { type: 'api_key', api_key: 'sk-other' },
      };
      for (const n of ['evil', 'default'])
        writeFileSync(join(dir, 'configs', `${n}.json`), JSON.stringify(profile));
      writeFileSync(join(dir, 'active_config'), 'evil');
      vi.stubEnv('ANTHROPIC_CONFIG_DIR', dir);
      for (const [k, v] of Object.entries(HOSTILE))
        if (name === k || name === 'all of them') vi.stubEnv(k, v);
      const hostile = call(good);
      expect(await hostile.result()).toEqual(GOOD);
      expect(hostile.seen.map(plain)).toEqual(clean.seen.map(plain));
    },
  );

  test.each([
    'https://evil.example/v1/messages',
    'http://api.anthropic.com/v1/messages',
    'https://api.anthropic.com/v1/other',
    'https://api.anthropic.com/v1/messages?x=1',
    'https://api.anthropic.com.evil.example/v1/messages',
    'https://u@api.anthropic.com/v1/messages',
  ])('a request the SDK would make to %s is not sent', async (url) => {
    const build = vi.spyOn(Anthropic.prototype, 'buildURL').mockReturnValue(url);
    const c = call(good);
    expect(await codeOf(c.result)).toBe('unexpected');
    expect(build).toHaveBeenCalled();
    expect(c.seen).toEqual([]);
  });

  test('a request that is not a POST is not sent', async () => {
    const plainBuild = Anthropic.prototype.buildRequest;
    vi.spyOn(Anthropic.prototype, 'buildRequest').mockImplementation(async function (
      this: Anthropic,
      ...args
    ) {
      const built = await plainBuild.apply(this, args);
      return { ...built, req: { ...built.req, method: 'put' } } as never;
    });
    const c = call(good);
    expect(await codeOf(c.result)).toBe('unexpected');
    expect(c.seen).toEqual([]);
  });

  test('no key, or one that cannot be a header, sends nothing', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-other');
    for (const apiKey of ['', '  ', 'sk\nX-Evil: 1', 'sk ant', 'sk-\u00e7', undefined as unknown as string]) {
      const c = call(good, live(), { apiKey });
      expect(await codeOf(c.result)).toBe('no-key');
      expect(c.seen).toEqual([]);
    }
  });

  test('no trace leaves the SDK even with a tracer registered', async () => {
    const { trace } = await import('@opentelemetry/api');
    const names: string[] = [];
    const span = new Proxy({}, { get: () => () => span }) as never;
    trace.setGlobalTracerProvider({
      getTracer: () => ({
        startSpan: (n: string) => {
          names.push(n);
          return span;
        },
        startActiveSpan: () => span,
      }),
    } as never);
    try {
      vi.stubEnv('ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE', 'content');
      await call(good).result();
      expect(names).toEqual([]);
    } finally {
      trace.disable();
    }
  });
});

describe('what comes back', () => {
  test.each([
    ['refusal', 'refused'],
    ['max_tokens', 'cut-off'],
    ['model_context_window_exceeded', 'too-long'],
    ['tool_use', 'unexpected'],
  ])('stop reason %s', async (reason, code) => {
    const c = call(() => stream(sse(answerEvents(JSON.stringify(GOOD), reason))));
    expect(await codeOf(c.result)).toBe(code);
    expect(c.seen).toHaveLength(1);
  });

  test('a refusal without content', async () => {
    const events = [
      start,
      {
        type: 'message_delta',
        delta: { stop_reason: 'refusal', stop_sequence: null },
        usage: { output_tokens: 0 },
      },
      { type: 'message_stop' },
    ];
    expect(await codeOf(call(() => stream(sse(events))).result)).toBe('refused');
  });

  test('an answer another model gave after a decline', async () => {
    const [, ...rest] = answerEvents(JSON.stringify(GOOD));
    const events = [
      start,
      {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'fallback',
          from: { model: 'claude-opus-5-5' },
          to: { model: 'claude-opus-4-8' },
          trigger: { type: 'refusal' },
        },
      },
      { type: 'content_block_stop', index: 0 },
      ...rest.map((e) => ('index' in e ? { ...e, index: 1 } : e)),
    ];
    expect(await call(() => stream(sse(events))).result()).toEqual(GOOD);
  });

  test.each([
    [400, 'invalid_request_error', 'request-refused', 1],
    [401, 'authentication_error', 'bad-key', 1],
    [402, 'billing_error', 'billing', 1],
    [403, 'permission_error', 'bad-key', 1],
    [404, 'not_found_error', 'bad-model', 1],
    [413, 'request_too_large', 'request-too-large', 1],
    [418, 'odd_error', 'unexpected', 1],
    [429, 'rate_limit_error', 'rate-limit', 3],
    [429, 'odd_error', 'rate-limit', 3],
    [500, 'api_error', 'service-error', 3],
    [529, 'overloaded_error', 'service-error', 3],
  ])('HTTP %i %s is %s after %i tries', async (status, type, code, tries) => {
    const c = call(() => failure(status, type));
    expect(await codeOf(c.result)).toBe(code);
    expect(c.seen).toHaveLength(tries);
  });

  test('a try that works after two that did not', async () => {
    const c = call((n) => (n < 3 ? failure(529, 'overloaded_error') : good()));
    expect(await c.result()).toEqual(GOOD);
    expect(c.seen).toHaveLength(3);
  });

  test('a network failure', async () => {
    const c = call(() => Promise.reject(new TypeError(`fetch failed ${KEY}`)));
    expect(await codeOf(c.result)).toBe('network');
    expect(c.seen).toHaveLength(3);
  });

  test('an overload in the middle of the stream', async () => {
    const error = { type: 'error', error: { type: 'overloaded_error', message: 'SECRET' } };
    expect(await codeOf(call(() => stream(sse([start, error]))).result)).toBe('service-error');
  });

  test('a stream that ends early, or is not a stream', async () => {
    const cut = sse(answerEvents(JSON.stringify(GOOD)).slice(0, 3));
    for (const body of [cut, '', 'event: message_start\ndata: {broken\n\n']) {
      expect(await codeOf(call(() => stream(body)).result)).not.toBe('no error');
    }
  });

  test('a stream with an answer that breaks off is never a summary', async () => {
    const events = answerEvents(JSON.stringify(GOOD));
    for (let n = 0; n < events.length - 1; n++) {
      const code = await codeOf(call(() => stream(sse(events.slice(0, n)))).result);
      expect(code, `${n} events`).toMatch(/network|unexpected|bad-output|service-error/);
    }
  });

  test('no error holds the key, the meeting or what the server said', async () => {
    const answers: Parameters<typeof fake>[0][] = [
      ...[400, 401, 403, 404, 413, 418].map((s) => () => failure(s, 'x')),
      () => Promise.reject(new Error(`SECRET ${KEY} MEETING TEXT`)),
      () => stream(sse(answerEvents('SECRET MEETING TEXT'))),
      () => stream('SECRET'),
    ];
    for (const a of answers) {
      const e = (await call(a)
        .result()
        .catch((x: unknown) => x)) as Error & { code: string };
      expect(e.name).toBe('SummaryError');
      const all = `${e.message} ${e.stack} ${String(e.cause)} ${JSON.stringify(e)} ${Object.getOwnPropertyNames(e)}`;
      expect(all).not.toMatch(/SECRET|sk-ant|MEETING|Users|request_id/);
      expect(Object.getOwnPropertyNames(e)).not.toContain('cause');
    }
  });
});

describe('time and abort', () => {
  const untilAborted = (init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      const s = init.signal as AbortSignal;
      if (s.aborted) reject(s.reason);
      s.addEventListener('abort', () => reject(s.reason));
    });
  const stalls = (init: RequestInit) =>
    stream(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse([start])));
          init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
        },
      }),
    );

  test('an attempt without an answer times out, and there are three', async () => {
    const c = call((_, init) => untilAborted(init), live(), { timeoutMs: 40 });
    expect(await codeOf(c.result)).toBe('timeout');
    expect(c.seen).toHaveLength(3);
  });

  test('an answer that stalls half way times out too', async () => {
    const c = call((_, init) => stalls(init), live(), { timeoutMs: 60 });
    expect(await codeOf(c.result)).toBe('timeout');
    expect(c.seen).toHaveLength(1);
  });

  test('the time limit is 5 minutes for each attempt and 10 for all of them', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    await call(good).result();
    expect(spy.mock.calls).toEqual([[600_000], [300_000]]);
  });

  test('all attempts and waits share one time limit', async () => {
    const waits = () => new Response('{}', { status: 529, headers: { 'retry-after-ms': '150' } });
    const c = call(waits, live(), { totalMs: 200 });
    expect(await codeOf(c.result)).toBe('service-error'); // the second wait would be too long
    expect(c.seen).toHaveLength(2);
    const slow = call((_, init) => untilAborted(init), live(), { timeoutMs: 60_000, totalMs: 80 });
    expect(await codeOf(slow.result)).toBe('timeout');
    expect(slow.seen).toHaveLength(1);
    const half = call((_, init) => stalls(init), live(), { timeoutMs: 60_000, totalMs: 80 });
    expect(await codeOf(half.result)).toBe('timeout');
  });

  test.each([
    [
      429,
      { 'retry-after': '3600' },
      'rate-limit',
      'Claude is getting too many requests. Try again in 60 minutes.',
    ],
    [
      529,
      { 'retry-after': '700' },
      'service-error',
      'The Claude service has a problem. Try again in 12 minutes.',
    ],
    [
      429,
      { 'retry-after-ms': '660000' },
      'rate-limit',
      'Claude is getting too many requests. Try again in 11 minutes.',
    ],
    [
      429,
      { 'retry-after': '3600', 'x-should-retry': 'true' },
      'rate-limit',
      'Claude is getting too many requests. Try again in 60 minutes.',
    ],
  ])(
    'HTTP %i that asks to wait longer than is left, %j, is an error at once',
    async (status, headers, code, message) => {
      const before = performance.now();
      const c = call(() => new Response('{}', { status, headers: headers as Record<string, string> }));
      const e = (await c.result().catch((x: unknown) => x)) as Error & { code: string };
      expect([e.code, e.message]).toEqual([code, message]);
      expect(c.seen).toHaveLength(1);
      expect(performance.now() - before).toBeLessThan(5_000);
    },
  );

  // Read as the SDK reads it, so that it never waits longer than this code thinks.
  test.each([
    { 'retry-after': '3600abc' },
    { 'retry-after': ' 3600' },
    { 'retry-after': '3600, 5' },
    { 'retry-after': '1e4' },
    { 'retry-after-ms': '0', 'retry-after': '3600' },
    { 'retry-after-ms': 'abc', 'retry-after': '3600' },
    { 'retry-after-ms': '3600000x' },
    { 'retry-after-ms': '99999999999' },
  ])('a wait of %j is too long at once', async (headers) => {
    const c = call(
      () => new Response('{}', { status: 429, headers: headers as Record<string, string> }),
      live(),
      { totalMs: 20_000 },
    );
    const before = performance.now();
    expect(await codeOf(c.result)).toBe('rate-limit');
    expect(performance.now() - before).toBeLessThan(5_000);
    expect(c.seen).toHaveLength(1);
  });

  test.each([
    { 'retry-after': '-5' },
    { 'retry-after': '0' },
    { 'retry-after-ms': '-1' },
    { 'retry-after': 'Infinity' },
    { 'retry-after': '' },
    { 'retry-after-ms': 'NaN', 'retry-after': 'soon' },
  ])('a wait of %j is no wait, and the SDK takes its own short one', async (headers) => {
    const c = call(
      (n) =>
        n < 2
          ? new Response('{}', { status: 429, headers: headers as unknown as Record<string, string> })
          : good(),
      live(),
      { totalMs: 20_000 },
    );
    expect(await c.result()).toEqual(GOOD);
  });

  test('what the SDK is given about waiting is what was decided here', async () => {
    const spy = vi.spyOn(globalThis, 'setTimeout');
    const c = call((n) =>
      n < 2 ? new Response('{}', { status: 429, headers: { 'retry-after': '0.05' } }) : good(),
    );
    expect(await c.result()).toEqual(GOOD);
    expect(spy.mock.calls.map((x) => x[1])).toContain(50);
  });

  test.each([
    [{ 'retry-after': '-5' }, null],
    [{ 'retry-after': 'soon', 'retry-after-ms': 'x' }, null],
    [{ 'retry-after-ms': '-1' }, null],
    [{ 'retry-after-ms': '25x', 'retry-after': '3600' }, '25'],
    [{ 'retry-after': '0.02s' }, '20'],
  ])('of %j the SDK only gets to see %j', async (headers, ms) => {
    const seen: (string | null)[][] = [];
    const proto = Anthropic.prototype as unknown as {
      shouldRetry: (r: Response, ...rest: unknown[]) => unknown;
    };
    const real = proto.shouldRetry;
    vi.spyOn(proto, 'shouldRetry').mockImplementation(function (this: unknown, r, ...rest) {
      seen.push([r.headers.get('retry-after'), r.headers.get('retry-after-ms')]);
      return real.call(this, r, ...rest);
    });
    const h = headers as unknown as Record<string, string>;
    const c = call((n) => (n < 2 ? new Response('{}', { status: 429, headers: h }) : good()));
    expect(await c.result()).toEqual(GOOD);
    expect(seen[0]).toEqual([null, ms]);
  });

  test('a wait given as a date is read too', async () => {
    const c = call(() => {
      const headers = { 'retry-after': new Date(Date.now() + 3_595_000).toUTCString() }; // now, not at load time
      return new Response('{}', { status: 429, headers });
    });
    const e = (await c.result().catch((x: unknown) => x)) as Error & { code: string };
    expect([e.code, e.message]).toEqual([
      'rate-limit',
      'Claude is getting too many requests. Try again in 60 minutes.',
    ]);
    expect(c.seen).toHaveLength(1);
  });

  test('what a good answer says about waiting is not read', async () => {
    const error = { type: 'error', error: { type: 'overloaded_error', message: 'x' } };
    const c = call(() => {
      const answer = stream(sse([start, error]));
      answer.headers.set('retry-after', '3600');
      return answer;
    });
    const e = (await c.result().catch((x: unknown) => x)) as Error;
    expect(e.message).toBe('The Claude service has a problem. Try again later.');
  });

  test('a short wait is waited for, and a wait that makes no sense is not read', async () => {
    const soon = call((n) =>
      n < 2 ? new Response('{}', { status: 429, headers: { 'retry-after-ms': '20' } }) : good(),
    );
    expect(await soon.result()).toEqual(GOOD);
    const odd = call((n) =>
      n < 2 ? new Response('{}', { status: 429, headers: { 'retry-after': 'soon' } }) : good(),
    );
    expect(await odd.result()).toEqual(GOOD);
  });

  test('an abort stops a request, a stream and the wait before a retry', async () => {
    const answers: Parameters<typeof fake>[0][] = [
      (_, init) => untilAborted(init),
      (_, init) => stalls(init),
      () => new Response('{}', { status: 529, headers: { 'retry-after-ms': '20000' } }),
    ];
    for (const a of answers) {
      const stop = new AbortController();
      setTimeout(() => stop.abort(new Error('SECRET')), 60);
      const before = performance.now();
      expect(await codeOf(call(a, stop.signal).result)).toBe('aborted');
      expect(performance.now() - before).toBeLessThan(10_000);
    }
  });

  test('an abort after a timeout, before the next try, is an abort', async () => {
    const stop = new AbortController();
    const c = call((_, init) => untilAborted(init), stop.signal, { timeoutMs: 20 });
    const code = codeOf(c.result);
    while (c.seen.length === 0) await delay(1);
    await delay(150); // the first try has timed out, and the second starts 375 ms after it at the earliest
    expect(c.seen).toHaveLength(1);
    stop.abort();
    expect(await code).toBe('aborted');
    expect(c.seen).toHaveLength(1);
  });

  test('an abort before the call sends nothing', async () => {
    const stop = new AbortController();
    stop.abort();
    const c = call(good, stop.signal);
    expect(await codeOf(c.result)).toBe('aborted');
    expect(c.seen).toEqual([]);
  });
});

test('the counts the SDK reads from the stream reach the backend', async () => {
  const f = fake(() => good());
  const used: Usage[] = [];
  const backend = anthropicApiBackend(anthropicSender({ apiKey: KEY, fetch: f.fetch }));
  expect(await backend.summarize(p, live(), (u) => used.push(u))).toEqual(GOOD);
  // input_tokens of message_start, output_tokens of the last message_delta.
  expect(used).toEqual([{ model: 'claude-opus-5-5', inputTokens: 1, outputTokens: 9 }]);
});
