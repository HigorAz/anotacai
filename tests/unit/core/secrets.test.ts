import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { encryptionUsable, type SecretOptions, SecretStore } from '../../../src/core/secrets.ts';

const flip = (data: Uint8Array) => Buffer.from(data.map((b) => b ^ 0x5a));

function setup(over: Partial<SecretOptions> = {}, cipher: Partial<SecretOptions['cipher']> = {}) {
  const dir = join(mkdtempSync(join(tmpdir(), 'anotacai-secrets-')), 'secrets');
  const options: SecretOptions = {
    dir,
    cipher: {
      available: async () => true,
      encrypt: async (text) => flip(Buffer.from(text)),
      decrypt: async (data) => ({ text: flip(data).toString('utf8'), stale: false }),
      ...cipher,
    },
    ...over,
  };
  return { dir, options, store: new SecretStore(options) };
}

const fail = () => {
  throw new Error('private words');
};
const errno = (code: string) => Object.assign(new Error('private words'), { code });

test('gives back what was written, and only encrypted bytes are on disk', async () => {
  const { dir, options, store } = setup();
  expect(await store.write('graph-tokens', 'first')).toBe('saved');
  expect(await store.write('graph-tokens', 'segredo \u{1F511}')).toBe('saved');
  expect(await new SecretStore(options).read('graph-tokens')).toEqual({
    state: 'found',
    text: 'segredo \u{1F511}',
  });
  expect(readdirSync(dir)).toEqual(['graph-tokens.bin']);
  expect(readFileSync(join(dir, 'graph-tokens.bin')).includes('segredo')).toBe(false);
});

test.skipIf(process.platform === 'win32')('only the owner can read the folder and the file', async () => {
  const { dir, store } = setup();
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  writeFileSync(join(dir, 'graph-tokens.bin'), 'old', { mode: 0o644 });
  await store.write('graph-tokens', 'x');
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(statSync(join(dir, 'graph-tokens.bin')).mode & 0o777).toBe(0o600);
});

test('the file is never open to others, not even while it is written', async () => {
  const seen: unknown[] = [];
  const { store } = setup({
    disk: {
      platform: 'linux',
      writeFile: async (path, data, options) => {
        seen.push(options);
        await writeFile(path, data, options);
      },
      rename,
      sleep: async () => {},
    },
  });
  await store.write('a', 'x');
  expect(seen).toEqual([{ mode: 0o600, flag: 'wx', flush: true }]);
});

test.each<[string, Partial<SecretOptions['cipher']>]>([
  ['says no', { available: async () => false }],
  ['fails', { available: fail }],
  ['rejects', { available: async () => fail() }],
])('without encryption nothing is written and the caller is told: %s', async (_, cipher) => {
  const { dir, store } = setup({}, cipher);
  expect(await store.write('a', 'x')).toBe('unavailable');
  expect(() => readdirSync(dir)).toThrow(/ENOENT/);
});

test('a failing encryption writes nothing', async () => {
  const { dir, store } = setup({}, { encrypt: async () => fail() });
  expect(await store.write('a', 'x')).toBe('failed');
  expect(() => readdirSync(dir)).toThrow(/ENOENT/);
});

test('reading tells apart absent, unavailable and unreadable', async () => {
  const { dir, options, store } = setup();
  expect(await store.read('a')).toEqual({ state: 'absent' });
  await store.write('a', 'x');
  const other = (cipher: Partial<SecretOptions['cipher']>) =>
    new SecretStore({ ...options, cipher: { ...options.cipher, ...cipher } });
  expect(await other({ available: async () => false }).read('a')).toEqual({ state: 'unavailable' });
  expect(await other({ available: async () => false }).read('b')).toEqual({ state: 'absent' });
  mkdirSync(join(dir, 'c.bin'));
  expect(await store.read('c')).toEqual({ state: 'unreadable' });
});

test.each([
  'safeStorage.decryptStringAsync is temporarily unavailable. Please try again.',
  'Error while decrypting the ciphertext provided to safeStorage.decryptStringAsync.',
  'segredo-zulu',
])('a value that cannot be decrypted now is kept and can be read later: %s', async (message) => {
  const { dir, options, store } = setup();
  await store.write('a', 'x');
  const before = readFileSync(join(dir, 'a.bin'));
  let locked = true;
  const moody = new SecretStore({
    ...options,
    cipher: {
      ...options.cipher,
      decrypt: async (data) => {
        if (locked) throw new Error(message);
        return options.cipher.decrypt(data);
      },
    },
  });
  expect(await moody.read('a')).toEqual({ state: 'unavailable' });
  expect(readFileSync(join(dir, 'a.bin')).equals(before)).toBe(true);
  locked = false;
  expect(await moody.read('a')).toEqual({ state: 'found', text: 'x' });
});

test('a failing encryption keeps the value that is there', async () => {
  const { dir, options, store } = setup();
  await store.write('a', 'old');
  const broken = new SecretStore({ ...options, cipher: { ...options.cipher, encrypt: async () => fail() } });
  expect(await broken.write('a', 'new')).toBe('failed');
  expect(await store.read('a')).toEqual({ state: 'found', text: 'old' });
  expect(readdirSync(dir)).toEqual(['a.bin']);
});

test('a value under an old key is written again', async () => {
  const { dir, options, store } = setup();
  await store.write('a', 'x');
  const before = readFileSync(join(dir, 'a.bin'));
  const rotated = new SecretStore({
    ...options,
    cipher: {
      ...options.cipher,
      decrypt: async () => ({ text: 'x', stale: true }),
      encrypt: async () => Buffer.from('new key'),
    },
  });
  expect(await rotated.read('a')).toEqual({ state: 'found', text: 'x' });
  await vi.waitFor(() => expect(readFileSync(join(dir, 'a.bin')).equals(before)).toBe(false));
});

test('a failed write leaves the old value and no other file', async () => {
  const { dir, options, store } = setup();
  await store.write('a', 'old');
  const disk = { platform: 'linux', writeFile, rename: fail, sleep: async () => {} };
  expect(await new SecretStore({ ...options, disk }).write('a', 'new')).toBe('failed');
  expect(await store.read('a')).toEqual({ state: 'found', text: 'old' });
  expect(readdirSync(dir)).toEqual(['a.bin']);
});

test.each([
  ['win32', 'EBUSY', 3, 'saved', 4],
  ['win32', 'EPERM', 3, 'saved', 4],
  ['win32', 'EACCES', 99, 'failed', 6],
  ['win32', 'ENOSPC', 1, 'failed', 1],
  ['linux', 'EBUSY', 1, 'failed', 1],
])('a busy file is tried again on Windows: %s %s %i', async (platform, code, failures, result, tries) => {
  let tried = 0;
  const { store } = setup({
    disk: {
      platform,
      writeFile,
      sleep: async () => {},
      rename: async (a, b) => {
        if (tried++ < failures) throw errno(code);
        await rename(a, b);
      },
    },
  });
  expect(await store.write('a', 'x')).toBe(result);
  expect(tried).toBe(tries);
});

test('removes a value, and one that is not there', async () => {
  const { store } = setup();
  await store.write('a', 'x');
  expect(await store.remove('a')).toBe(true);
  expect(await store.read('a')).toEqual({ state: 'absent' });
  expect(await store.remove('a')).toBe(true);
  expect(await setup().store.remove('a')).toBe(true); // not even a folder
});

test('a change is asked about and told in its turn', async () => {
  const { dir, store } = setup();
  const told: string[] = [];
  const turn = (name: string, ready: boolean) => ({
    ready: () => {
      told.push(`${name}?`);
      return ready;
    },
    done: () => {
      told.push(name);
    },
  });
  expect(await store.write('a', 'x', turn('write', true))).toBe('saved');
  expect(await store.write('a', 'y', turn('no write', false))).toBe('dropped');
  expect(await store.remove('a', turn('no removal', false))).toBe(false);
  expect(await store.read('a')).toEqual({ state: 'found', text: 'x' });
  expect(await store.remove('a', turn('removal', true))).toBe(true);
  expect([...new Set(told)]).toEqual(['write?', 'write', 'no write?', 'no removal?', 'removal?', 'removal']);
  expect(readdirSync(dir)).toEqual([]);
});

test('a write that is no longer wanted when its file is ready leaves nothing', async () => {
  const { dir, store } = setup();
  let asked = 0;
  expect(await store.write('a', 'x', { ready: () => ++asked < 2 })).toBe('dropped');
  expect(readdirSync(dir)).toEqual([]);
});

test('a write can be undone in its turn, before anything else sees it', async () => {
  const { store } = setup();
  const seen: boolean[] = [];
  const write = store.write('a', 'x', {
    done: async (undo) => {
      seen.push(await undo());
    },
  });
  await vi.waitFor(async () => expect(await store.read('a')).toEqual({ state: 'absent' }));
  expect(await write).toBe('saved');
  expect(seen).toEqual([true]);
  expect(await store.read('a')).toEqual({ state: 'absent' });
});

test('a value that cannot be removed is told', async () => {
  const { dir, store } = setup();
  mkdirSync(join(dir, 'a.bin', 'x'), { recursive: true });
  expect(await store.remove('a')).toBe(false);
});

test.each([
  ['win32', 'EBUSY', 3, true, 4],
  ['win32', 'EPERM', 3, true, 4],
  ['win32', 'EACCES', 99, false, 6],
  ['win32', 'EIO', 1, false, 1],
  ['linux', 'EBUSY', 1, false, 1],
])(
  'a busy file is removed at another try on Windows: %s %s %i',
  async (platform, code, failures, gone, tries) => {
    let tried = 0;
    const { store } = setup({
      disk: {
        platform,
        sleep: async () => {},
        remove: async (path) => {
          if (tried++ < failures) throw errno(code);
          await rm(path, { force: true });
        },
      },
    });
    await store.write('a', 'x');
    tried = 0;
    expect(await store.remove('a')).toBe(gone);
    expect(tried).toBe(tries);
    expect((await store.read('a')).state).toBe(gone ? 'absent' : 'found');
  },
);

const UUID = '0b5f7c1e-0000-4000-8000-00000000000a';

test.each(['remove', 'write'] as const)(
  'files left by a write that was cut off go at the next %s',
  async (next) => {
    const { dir, store } = setup();
    await store.write('a', 'x');
    const others = [
      `.ab-${UUID}.tmp`,
      '.a-notes.tmp',
      `.b-${UUID}.tmp`,
      `a-${UUID}.tmp`,
      `.a-${UUID}.tmp.old`,
    ];
    for (const name of [...others, `.a-${UUID}.tmp`]) writeFileSync(join(dir, name), 'left');
    if (next === 'write') expect(await store.write('a', 'y')).toBe('saved');
    else expect(await store.remove('a')).toBe(true);
    expect(readdirSync(dir).sort()).toEqual([...others, ...(next === 'write' ? ['a.bin'] : [])].sort());
  },
);

test('a left file that cannot be removed is told', async () => {
  const { dir, store } = setup();
  mkdirSync(join(dir, `.a-${UUID}.tmp`, 'x'), { recursive: true });
  expect(await store.remove('a')).toBe(false);
  expect(await store.write('a', 'x')).toBe('saved'); // a leftover is no reason not to save
});

test('a write that fails leaves a file the next removal finds', async () => {
  const { dir, options, store } = setup();
  const cut = new SecretStore({ ...options, disk: { rename: fail, remove: async () => fail() } });
  expect(await cut.write('a', 'x')).toBe('failed');
  expect(readdirSync(dir)).toHaveLength(1);
  expect(await store.remove('a')).toBe(true);
  expect(readdirSync(dir)).toEqual([]);
});

test.each(['encrypt', 'available'] as const)(
  'nothing waits for a Keychain that does not answer: %s',
  async (what) => {
    let held = true;
    const never = new Promise<never>(() => {});
    const { store } = setup(
      {},
      {
        available: () => (held && what === 'available' ? never : Promise.resolve(true)),
        encrypt: (text) => (held && what === 'encrypt' ? never : Promise.resolve(flip(Buffer.from(text)))),
      },
    );
    store.write('a', 'hangs');
    held = false;
    expect(await store.write('a', 'next')).toBe('saved');
    expect(await store.read('a')).toEqual({ state: 'found', text: 'next' });
    expect(await store.remove('a')).toBe(true);
  },
);

test('nothing waits for a decryption that does not answer', async () => {
  const { store } = setup({}, { decrypt: () => new Promise(() => {}) });
  await store.write('a', 'x');
  store.read('a');
  expect(await store.write('a', 'y')).toBe('saved');
  expect(await store.remove('a')).toBe(true);
});

test.each(['write', 'remove'] as const)(
  'a write that comes back after a newer %s is dropped',
  async (newer) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { store } = setup(
      {},
      {
        encrypt: async (text) => {
          if (text === 'slow') await held;
          return flip(Buffer.from(text));
        },
      },
    );
    const slow = store.write('a', 'slow');
    if (newer === 'write') await store.write('a', 'quick');
    else await store.remove('a');
    release();
    expect(await slow).toBe('dropped');
    expect(await store.read('a')).toEqual(
      newer === 'write' ? { state: 'found', text: 'quick' } : { state: 'absent' },
    );
  },
);

test('a write of another value does not drop it', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { store } = setup(
    {},
    {
      encrypt: async (text) => {
        if (text === 'slow') await held;
        return flip(Buffer.from(text));
      },
    },
  );
  const slow = store.write('a', 'slow');
  await store.write('b', 'quick');
  release();
  expect(await slow).toBe('saved');
});

test('a value is not written again under the new key when it has changed since it was read', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { store } = setup(
    {},
    {
      decrypt: async (data) => {
        await held;
        return { text: flip(data).toString('utf8'), stale: true };
      },
    },
  );
  await store.write('a', 'old');
  const read = store.read('a');
  await new Promise((resolve) => setImmediate(resolve));
  await store.remove('a');
  release();
  expect(await read).toEqual({ state: 'found', text: 'old' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await store.read('a')).toEqual({ state: 'absent' });
});

test('nor when a write asked for before the read changes it after the read', async () => {
  const held: (() => void)[] = [];
  const { store } = setup(
    {},
    {
      encrypt: async (text) => {
        if (text === 'new') await new Promise<void>((resolve) => held.push(resolve));
        return flip(Buffer.from(text));
      },
      decrypt: async (data) => ({ text: flip(data).toString('utf8'), stale: true }),
    },
  );
  await store.write('a', 'old');
  const write = store.write('a', 'new');
  const decrypted = store.read('a', () => {
    for (const go of held) go(); // the write goes on as soon as the old value was read
  });
  expect(await decrypted).toEqual({ state: 'found', text: 'old' });
  expect(await write).toBe('saved');
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await store.read('a')).toEqual({ state: 'found', text: 'new' });
});

test('a value written again under the new key does not drop a write asked for before', async () => {
  const held: (() => void)[] = [];
  const { store } = setup(
    {},
    {
      encrypt: async (text) => {
        if (text === 'new') await new Promise<void>((resolve) => held.push(resolve));
        return flip(Buffer.from(text));
      },
      decrypt: async (data) => ({ text: flip(data).toString('utf8'), stale: true }),
    },
  );
  await store.write('a', 'old');
  const write = store.write('a', 'new');
  await store.read('a');
  await new Promise((resolve) => setTimeout(resolve, 20)); // written again by now
  for (const go of held) go();
  expect(await write).toBe('saved');
  expect(await store.read('a')).toEqual({ state: 'found', text: 'new' });
});

test('a value written before by the same app is written again too', async () => {
  let n = 0;
  const { dir, store } = setup(
    {},
    {
      encrypt: async () => Buffer.from(`key ${++n}`),
      decrypt: async () => ({ text: 'x', stale: true }),
    },
  );
  await store.write('a', 'x');
  await store.read('a');
  await vi.waitFor(() => expect(readFileSync(join(dir, 'a.bin'), 'utf8')).toBe('key 2'));
});

test('a removal that fails is not told as done', async () => {
  const { store } = setup({ disk: { remove: async () => fail() } });
  const done = vi.fn();
  expect(await store.remove('a', { done })).toBe(false);
  expect(done).not.toHaveBeenCalled();
});

test('a write with a say of its own outlives a removal asked for after it', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { store } = setup(
    {},
    {
      encrypt: async (text) => {
        await held;
        return flip(Buffer.from(text));
      },
    },
  );
  const write = store.write('a', 'x', { ready: () => true });
  await store.remove('a');
  release();
  expect(await write).toBe('saved');
});

test('one file operation at a time', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const log: string[] = [];
  const { store } = setup({
    disk: {
      rename: async (a, b) => {
        log.push('rename');
        await held;
        await rename(a, b);
        log.push('renamed');
      },
      remove: async (path) => {
        log.push('remove');
        await rm(path, { force: true });
      },
    },
  });
  const write = store.write('a', 'x');
  await vi.waitFor(() => expect(log).toEqual(['rename']));
  const removal = store.remove('a');
  const read = store.read('a');
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(log).toEqual(['rename']);
  release();
  expect(await Promise.all([write, removal, read])).toEqual(['saved', true, { state: 'absent' }]);
  expect(log).toEqual(['rename', 'renamed', 'remove']);
});

test.each(['', '..', '../a', 'a/b', 'a\\b', 'A', 'a.b', 'a:b', 'a\0', '-a', 'a'.repeat(65)])(
  'a name that could leave the folder is refused: %j',
  async (name) => {
    const { store } = setup();
    await expect(store.write(name, 'x')).rejects.toThrow(RangeError);
    await expect(store.read(name)).rejects.toThrow(RangeError);
    await expect(store.remove(name)).rejects.toThrow(RangeError);
  },
);

test.each([
  ['darwin', true, undefined, true],
  ['darwin', false, undefined, false],
  ['win32', true, undefined, true],
  ['win32', false, undefined, false],
  ['linux', true, 'gnome_libsecret', true],
  ['linux', true, 'kwallet6', true],
  ['linux', false, 'gnome_libsecret', false],
  ['linux', true, 'basic_text', false],
  ['linux', true, 'unknown', false],
  ['linux', true, undefined, false],
])('encryption on %s, available %s, backend %s: %s', (platform, available, backend, usable) => {
  expect(encryptionUsable(platform, available, backend)).toBe(usable);
});
