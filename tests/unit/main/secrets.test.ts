import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { createSecrets } from '../../../src/main/secrets.ts';

const electron = vi.hoisted(() => ({
  dir: '',
  available: true,
  backend: 'gnome_libsecret',
  stale: false,
  encrypted: [] as string[],
  setUsePlainTextEncryption: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: (name: string) => join(electron.dir, name) },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => electron.available,
    getSelectedStorageBackend: () => electron.backend,
    encryptStringAsync: async (text: string) => {
      electron.encrypted.push(text);
      return Buffer.from(text.split('').reverse().join(''));
    },
    decryptStringAsync: async (data: Buffer) => ({
      result: data.toString().split('').reverse().join(''),
      shouldReEncrypt: electron.stale,
    }),
    setUsePlainTextEncryption: electron.setUsePlainTextEncryption,
  },
}));

beforeEach(() => {
  Object.assign(electron, {
    dir: mkdtempSync(join(tmpdir(), 'anotacai-safe-')),
    available: true,
    backend: 'gnome_libsecret',
    stale: false,
    encrypted: [],
  });
});

test.each(['darwin', 'win32', 'linux'])('keeps secrets in the app data folder: %s', async (platform) => {
  const secrets = createSecrets(platform);
  expect(await secrets.write('a', 'secret')).toBe('saved');
  expect(await secrets.read('a')).toEqual({ state: 'found', text: 'secret' });
  expect(readdirSync(join(electron.dir, 'userData', 'secrets'))).toEqual(['a.bin']);
});

test.each([
  ['darwin', false, 'gnome_libsecret'],
  ['win32', false, 'gnome_libsecret'],
  ['linux', true, 'basic_text'],
  ['linux', true, 'unknown'],
])('writes nothing without encryption: %s %s %s', async (platform, available, backend) => {
  Object.assign(electron, { available, backend });
  expect(await createSecrets(platform).write('a', 'secret')).toBe('unavailable');
  expect(readdirSync(electron.dir)).toEqual([]);
  expect(electron.setUsePlainTextEncryption).not.toHaveBeenCalled();
});

test('a value under an old key is encrypted again', async () => {
  const secrets = createSecrets('darwin');
  await secrets.write('a', 'secret');
  expect(await secrets.read('a')).toEqual({ state: 'found', text: 'secret' });
  expect(electron.encrypted).toEqual(['secret']);
  electron.stale = true;
  expect(await secrets.read('a')).toEqual({ state: 'found', text: 'secret' });
  await vi.waitFor(() => expect(electron.encrypted).toEqual(['secret', 'secret']));
});
