import { expect, test } from 'vitest';
import type { SecretRead, SecretWrite } from '../../../src/core/secrets.ts';
import { saveGoogleClient } from '../../../src/main/googleClient.ts';
import { GOOGLE_CLIENT_SECRET } from '../../../src/main/services/calendarService.ts';

const ID = '123456789012-abcdefgh12345678.apps.googleusercontent.com';

function world(over: { write?: SecretWrite; problems?: string[] } = {}) {
  const held = new Map<string, string>();
  const did: string[] = [];
  const saved: unknown[] = [];
  const deps = {
    signOut: async () => void did.push('sign-out'),
    secrets: {
      async read(name: string): Promise<SecretRead> {
        const text = held.get(name);
        return text === undefined ? { state: 'absent' } : { state: 'found', text };
      },
      async write(name: string, text: string): Promise<SecretWrite> {
        did.push('write');
        if ((over.write ?? 'saved') === 'saved') held.set(name, text);
        return over.write ?? 'saved';
      },
      async remove(name: string): Promise<boolean> {
        did.push('remove');
        return held.delete(name) || true;
      },
    },
    save(google: object) {
      did.push('save');
      saved.push(google);
      return over.problems ?? [];
    },
  };
  return { deps, held, did, saved };
}

test('a client of the owner: the id to the settings, the secret encrypted, and the sign-in before it ended', async () => {
  const w = world();
  expect(
    await saveGoogleClient({ clientId: ` ${ID} `, clientSecret: ' its-secret ' }, w.deps),
  ).toBeUndefined();
  expect(w.did).toEqual(['sign-out', 'write', 'save']);
  expect(w.held.get(GOOGLE_CLIENT_SECRET)).toBe('its-secret');
  // Not connected: the owner signs in with it by their own click.
  expect(w.saved).toEqual([{ clientId: ID }]);
});

test('an id without a secret keeps the secret that is there', async () => {
  const w = world();
  w.held.set(GOOGLE_CLIENT_SECRET, 'before');
  await saveGoogleClient({ clientId: ID, clientSecret: '' }, w.deps);
  expect(w.did).toEqual(['sign-out', 'save']);
  expect(w.held.get(GOOGLE_CLIENT_SECRET)).toBe('before');
});

test('an empty id takes the client away, with its secret', async () => {
  const w = world();
  w.held.set(GOOGLE_CLIENT_SECRET, 'before');
  expect(await saveGoogleClient({ clientId: '', clientSecret: 'ignored' }, w.deps)).toBeUndefined();
  expect(w.did).toEqual(['sign-out', 'remove', 'save']);
  expect(w.held.size).toBe(0);
  expect(w.saved).toEqual([{}]);
});

test('what cannot be a client id changes nothing, and is not said back', async () => {
  const w = world();
  const problem = await saveGoogleClient({ clientId: 'segredo-zulu', clientSecret: 'x' }, w.deps);
  expect(problem).toMatch(/apps\.googleusercontent\.com/);
  expect(problem).not.toContain('segredo-zulu');
  expect(w.did).toEqual([]);
});

test('a secret that cannot be kept encrypted is not kept at all, and the client is not saved', async () => {
  const w = world({ write: 'unavailable' });
  const problem = await saveGoogleClient({ clientId: ID, clientSecret: 'its-secret' }, w.deps);
  expect(problem).toMatch(/encrypted/);
  expect(w.did).toEqual(['sign-out', 'write']);
  expect(w.saved).toEqual([]);
});

test('settings that could not be saved are said', async () => {
  const w = world({ problems: ['file'] });
  expect(await saveGoogleClient({ clientId: ID, clientSecret: '' }, w.deps)).toMatch(/settings/);
});
