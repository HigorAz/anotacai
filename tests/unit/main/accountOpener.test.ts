import { expect, test } from 'vitest';
import type { Identity } from '../../../src/core/calendar/accountSource.ts';
import type { SignIn, SignInResult } from '../../../src/core/calendar/signIn.ts';
import type { SecretRead, SecretStore } from '../../../src/core/secrets.ts';
import { accountOpener } from '../../../src/main/services/accountOpener.ts';

// Each account reads with the sign-in under its own secret; a sign-in in the browser stays in memory until
// the calendar service says whose account it is.

type Secrets = Pick<SecretStore, 'read' | 'write' | 'remove'>;

const identity = (text: string): Identity | undefined => {
  const [key, name] = text.split('|');
  return key ? { key, ...(name && { name }) } : undefined;
};

function setUp(over: { result?: SignInResult; brings?: string } = {}) {
  const held = new Map<string, string>();
  const state = { writes: true, locked: false };
  const secrets: Secrets = {
    async read(name): Promise<SecretRead> {
      if (state.locked) return { state: 'unavailable' };
      const text = held.get(name);
      return text === undefined ? { state: 'absent' } : { state: 'found', text };
    },
    async write(name, text) {
      if (!state.writes) return 'unavailable';
      held.set(name, text);
      return 'saved';
    },
    async remove(name) {
      held.delete(name);
      return true;
    },
  };
  const made: { name: string; hint: string | undefined; memory: boolean; closed: boolean; out: boolean }[] =
    [];
  const opener = accountOpener<{ client: string }>({
    service: 'google',
    secrets,
    auth(_config, store, name, hint) {
      const one = { name, hint, memory: store !== secrets, closed: false, out: false };
      made.push(one);
      const auth = {
        // What the browser brought goes where a sign-in keeps it: the store it was given.
        async signIn(): Promise<SignInResult> {
          const result = over.result ?? { state: 'signed-in', remembered: true };
          if (result.state === 'signed-in') await store.write(name, over.brings ?? 'key-ana|ana@example.com');
          return result;
        },
        async signOut() {
          one.out = true;
          await store.remove(name);
          return { deleted: true as const };
        },
        close() {
          one.closed = true;
        },
        getToken: async () => 'token',
      };
      return auth as unknown as SignIn;
    },
    source: () => ({ provider: {} as never, timeoutMs: 1, close() {} }),
    identity,
  });
  return { opener, held, state, made };
}

test('an account reads with the secret of its own: the first one keeps the name from before', async () => {
  const { opener, made, held } = setUp();
  held.set('google-tokens', 'key-ana|ana@example.com');
  held.set('google-tokens-w1', 'key-bia');
  const main = opener.session({ client: 'c' }, { id: 'main', calendarId: 'google' });
  const work = opener.session({ client: 'c' }, { id: 'w1', calendarId: 'google-w1' });
  expect(made.map((m) => [m.name, m.memory])).toEqual([
    ['google-tokens', false],
    ['google-tokens-w1', false],
  ]);
  expect(await main.identity()).toEqual({ key: 'key-ana', name: 'ana@example.com' });
  expect(await work.identity()).toEqual({ key: 'key-bia' });
  expect(await opener.session({ client: 'c' }, { id: 'none', calendarId: 'google-none' }).identity()).toBe(
    'none',
  );
});

test('a saved sign-in that cannot be read now is not taken for none', async () => {
  const { opener, state, held } = setUp();
  held.set('google-tokens', 'key-ana');
  state.locked = true;
  expect(
    await opener.session({ client: 'c' }, { id: 'main', calendarId: 'google' }).identity(),
  ).toBeUndefined();
});

test('a sign-in in the browser touches no secret until it is given an account', async () => {
  const { opener, held, made } = setUp();
  const connecting = opener.connect({ client: 'c' }, 'ana@example.com');
  const { result, found } = await connecting.signIn();
  expect(result.state).toBe('signed-in');
  expect(made).toMatchObject([{ hint: 'ana@example.com', memory: true }]);
  expect(held.size).toBe(0);
  expect(found).toMatchObject({ key: 'key-ana', name: 'ana@example.com' });
  expect(await found?.save('w1')).toBe(true);
  expect([...held]).toEqual([['google-tokens-w1', 'key-ana|ana@example.com']]);
  connecting.close();
  expect(made[0]).toMatchObject({ closed: true, out: false });
});

test('a sign-in that is not wanted after all is signed out where it is, and nothing was saved', async () => {
  const { opener, held, made } = setUp();
  const { found } = await opener.connect({ client: 'c' }).signIn();
  await found?.drop();
  expect(made[0]?.out).toBe(true);
  expect(held.size).toBe(0);
});

test('a sign-in that cannot be kept encrypted says so', async () => {
  const { opener, state, held } = setUp();
  state.writes = false;
  const { found } = await opener.connect({ client: 'c' }).signIn();
  expect(await found?.save('w1')).toBe(false);
  expect(held.size).toBe(0);
});

test.each<[string, { result?: SignInResult; brings?: string }]>([
  ['was cancelled', { result: { state: 'cancelled', text: 'the sign-in was cancelled' } }],
  ['names no account', { brings: '' }],
])('a sign-in that %s gives no account', async (_, over) => {
  const { opener } = setUp(over);
  const { result, found } = await opener.connect({ client: 'c' }).signIn();
  expect(found).toBeUndefined();
  expect(result.state).not.toBe('signed-in');
});
