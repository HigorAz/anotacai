import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test, vi } from 'vitest';
import { AuthNetwork } from '../../../../src/core/calendar/authNetwork.ts';

const TOKEN_URL = 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token';
const BODY = 'refresh_token=segredo-zulu';
const MB = 1024 * 1024;
const PRIVATE = /segredo-zulu|microsoftonline|organizations|127\.0\.0\.1/;

const servers: Server[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const server of servers.splice(0)) server.close();
});

async function serve(status: number, headers: Record<string, string> = {}) {
  const got: string[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => {
      text += chunk;
    });
    request.on('end', () => {
      got.push(`${request.method} ${text}`);
      response.writeHead(status, headers);
      response.end('{"ok":true}');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { got, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
}

function setup(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const asked: { url: string; init: RequestInit }[] = [];
  const get = async (url: unknown, init: RequestInit = {}) => {
    asked.push({ url: String(url), init });
    return answer(String(url), init);
  };
  return { asked, network: new AuthNetwork(get as typeof fetch) };
}

const errorOf = async (work: Promise<unknown>): Promise<Error> => {
  const error = await work.then(() => undefined).catch((e) => e);
  expect(error).toBeInstanceOf(Error);
  expect(`${error.message} ${error.cause} ${JSON.stringify(error)}`).not.toMatch(PRIVATE);
  return error;
};

// The shape of the leak: the sign-in page answers 307, which repeats a POST with its body elsewhere.
test.each([307, 308, 302])('tokens are never sent on to where a redirect points: %i', async (status) => {
  const other = await serve(200);
  const first = await serve(status, { location: other.url });
  // Without `redirect: error` the body does arrive there.
  await fetch(first.url, { method: 'POST', body: BODY });
  expect(other.got).toHaveLength(1);
  other.got.length = 0;
  const network = new AuthNetwork(((_: string, init: RequestInit) => fetch(first.url, init)) as typeof fetch);
  await errorOf(network.sendPostRequestAsync(TOKEN_URL, { body: BODY }));
  expect(first.got).toEqual([`POST ${BODY}`, `POST ${BODY}`]);
  expect(other.got).toEqual([]);
});

test('a redirect hidden by the fetch is an error too', async () => {
  const { network } = setup(() => new Response('{}', { status: 307, headers: { location: '/' } }));
  await errorOf(network.sendPostRequestAsync(TOKEN_URL, { body: BODY }));
});

test.each([
  'http://login.microsoftonline.com/x',
  'https://login.microsoftonline.com:8443/x',
  'https://login.microsoftonline.com.example.com/x',
  'https://login.microsoftonline.com@example.com/x',
  'https://ana@login.microsoftonline.com/x',
  'https://login.windows.net/x',
  'https://sub.login.microsoftonline.com/x',
  'http://127.0.0.1:1/x',
  'file:///etc/hosts',
  '',
])('nothing is sent to %j', async (url) => {
  const { network, asked } = setup(() => Response.json({}));
  await errorOf(network.sendPostRequestAsync(url, { body: BODY }));
  await errorOf(network.sendGetRequestAsync(url));
  expect(asked).toEqual([]);
});

test('sends what MSAL gives, without cookies or cache', async () => {
  const { network, asked } = setup(() =>
    Response.json({ error: 'x' }, { status: 400, headers: { 'retry-after': '5' } }),
  );
  expect(
    await network.sendPostRequestAsync(TOKEN_URL, { body: BODY, headers: { 'x-client-sku': 'a' } }),
  ).toMatchObject({ status: 400, body: { error: 'x' }, headers: { 'retry-after': '5' } });
  await network.sendGetRequestAsync(TOKEN_URL);
  const shared = { redirect: 'error', credentials: 'omit', cache: 'no-store' };
  expect(asked[0]).toMatchObject({
    url: TOKEN_URL,
    init: { ...shared, method: 'POST', body: BODY, headers: { 'x-client-sku': 'a' } },
  });
  expect(asked[1]?.init).toMatchObject({ ...shared, method: 'GET' });
  expect(asked[1]?.init.body).toBeUndefined();
});

test.each([
  [MB, true],
  [MB + 1, false],
])('reads an answer up to 1 MB: %i bytes', async (size, fits) => {
  const { network } = setup(() => new Response(`{}${' '.repeat(size - 2)}`));
  const work = network.sendPostRequestAsync(TOKEN_URL);
  if (fits) expect((await work).body).toEqual({});
  else expect((await errorOf(work)).message).toBe('the sign-in answer is larger than 1 MB');
});

test('lets go of an answer that is too large', async () => {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      controller.enqueue(new Uint8Array(65_536).fill(32));
    },
    cancel() {
      cancelled = true;
    },
  });
  const { network } = setup(() => new Response(body));
  await errorOf(network.sendGetRequestAsync(TOKEN_URL));
  expect(cancelled).toBe(true);
  expect(pulled).toBeLessThan(40);
});

const never = () => new Promise<never>(() => {});

test.each<[string, () => Response | Promise<Response>]>([
  ['no answer', never],
  ['an answer that stops', () => new Response(new ReadableStream({ pull: never }))],
  [
    'an answer in drops',
    () =>
      new Response(
        new ReadableStream({
          async pull(controller) {
            await new Promise((resolve) => setTimeout(resolve, 4000));
            controller.enqueue(new Uint8Array([32]));
          },
        }),
      ),
  ],
])('%s is given up after 15 seconds in all', async (_, answer) => {
  vi.useFakeTimers();
  const { network, asked } = setup(answer);
  let ended = false;
  const work = errorOf(network.sendPostRequestAsync(TOKEN_URL)).then((e) => {
    ended = true;
    return e;
  });
  await vi.advanceTimersByTimeAsync(14_999);
  expect(ended).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect((await work).message).toBe('no sign-in answer in 15 seconds');
  expect(asked[0]?.init.signal?.aborted).toBe(true);
});

test('leaves no timer behind', async () => {
  vi.useFakeTimers();
  const { network } = setup(() => Response.json({}));
  await network.sendPostRequestAsync(TOKEN_URL);
  expect(vi.getTimerCount()).toBe(0);
});

test.each<[string, () => Response]>([
  ['not JSON', () => new Response('segredo-zulu')],
  ['nothing', () => new Response(null)],
  ['not an object', () => Response.json('segredo-zulu')],
  ['null', () => Response.json(null)],
  ['a list', () => Response.json([])],
  ['a list of an error', () => Response.json([{ error: 'x' }], { status: 400 })],
  ['an error without a name', () => Response.json({ a: 1 }, { status: 400 })],
  ['an error that is no text', () => Response.json({ error: { code: 'x' } }, { status: 503 })],
  ['too many requests', () => Response.json({ error: 'invalid_request' }, { status: 429 })],
  [
    'a failing fetch',
    () => {
      throw new TypeError(`fetch failed: ${TOKEN_URL} segredo-zulu`);
    },
  ],
])('says nothing private: %s', async (_, answer) => {
  const { network } = setup(answer);
  await errorOf(network.sendPostRequestAsync(TOKEN_URL));
});

test('with a check of its own it serves another sign-in, and refuses every other address', async () => {
  const asked: string[] = [];
  const get = async (url: unknown) => {
    asked.push(String(url));
    return new Response('{"access_token":"x"}', { status: 200 });
  };
  const only = (given: string) => (given === 'https://oauth2.googleapis.com/token' ? given : undefined);
  const network = new AuthNetwork(get as typeof fetch, only);
  const answer = await network.sendPostRequestAsync('https://oauth2.googleapis.com/token', { body: 'a=b' });
  expect(answer.body).toEqual({ access_token: 'x' });
  await expect(network.sendPostRequestAsync(TOKEN_URL, { body: BODY })).rejects.toThrow(
    'not an address of the sign-in',
  );
  expect(asked).toEqual(['https://oauth2.googleapis.com/token']);
});
