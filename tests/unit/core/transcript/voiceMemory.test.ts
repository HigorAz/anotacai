import { expect, test } from 'vitest';
import {
  createVoiceMemory,
  LOOK_MS,
  parseVoices,
  RECOGNISE,
  RETRY_MAX_MS,
  RETRY_MS,
  type VoiceStore,
} from '../../../../src/core/transcript/voiceMemory.ts';
import { fakeCipher } from './voiceCipher.ts';

function memoryStore(): VoiceStore & { data: Uint8Array | undefined; writes: number; reads: number } {
  const store = {
    data: undefined as Uint8Array | undefined,
    writes: 0,
    reads: 0,
    read: () => {
      store.reads++;
      return store.data;
    },
    write(data: Uint8Array) {
      store.data = data;
      store.writes++;
    },
    remove() {
      store.data = undefined;
    },
  };
  return store;
}
const unit = (...v: number[]) => v;
const clear = (voices: object[]) => Buffer.from(JSON.stringify({ version: 1, voices }));
const LIA = { name: 'Lia Moraes', print: [1, 0], heard: 1 };

async function memoryOf(store: VoiceStore, on: () => boolean, cipher = fakeCipher(), logs: string[] = []) {
  const memory = createVoiceMemory({ store, cipher, on, log: (code) => logs.push(code) });
  memory.look(); // as the Speakers page asks when it opens, which reads the file
  await memory.settled();
  return memory;
}
/** What the file holds, decrypted as the app would. */
async function inFile(data: Uint8Array | undefined, cipher = fakeCipher()) {
  if (data === undefined) return undefined;
  return parseVoices((await cipher.decrypt(Buffer.from(data))).text);
}

test('off: nothing is written or suggested', async () => {
  const store = memoryStore();
  store.data = clear([LIA]);
  const cipher = fakeCipher();
  const memory = await memoryOf(store, () => false, cipher);
  await memory.remember('Teo Arantes', [0, 1]);
  expect(memory.suggest([{ speaker: 'S1', print: [1, 0] }])).toEqual({});
  expect(await inFile(store.data, cipher)).toEqual([LIA]); // only the move to encryption
  expect(store.writes).toBe(1);
});

test('off: the prints still on disk are counted, so the owner can delete them', async () => {
  const store = memoryStore();
  store.data = clear([LIA]);
  const memory = await memoryOf(store, () => false);
  expect(memory.count()).toBe(0);
  expect(memory.kept()).toBe(1);
  memory.deleteAll();
  expect(memory.kept()).toBe(0);
  expect(store.data).toBeUndefined();
});

test('the file holds nothing readable: names and prints are encrypted, and come back the same', async () => {
  const store = memoryStore();
  const cipher = fakeCipher();
  const memory = await memoryOf(store, () => true, cipher);
  await memory.remember('Lia Moraes', unit(0.6, 0.8));
  const bytes = Buffer.from(store.data ?? []).toString('latin1');
  expect(bytes.startsWith('v10')).toBe(true);
  for (const part of ['Lia', 'Moraes', 'voices', 'print', '0.6']) expect(bytes).not.toContain(part);
  const later = await memoryOf(store, () => true, cipher);
  expect(later.count()).toBe(1);
  expect(later.suggest([{ speaker: 'S1', print: [0.6, 0.8] }])).toEqual({ S1: 'Lia Moraes' });
  expect(await inFile(store.data, cipher)).toEqual([{ name: 'Lia Moraes', print: [0.6, 0.8], heard: 1 }]);
});

test('an old clear file is read once and written again encrypted, with the same voices', async () => {
  const store = memoryStore();
  store.data = clear([LIA]);
  const cipher = fakeCipher();
  const logs: string[] = [];
  const memory = await memoryOf(store, () => true, cipher, logs);
  expect(store.writes).toBe(1);
  expect(Buffer.from(store.data ?? []).toString('latin1')).not.toContain('Lia');
  expect(await inFile(store.data, cipher)).toEqual([LIA]);
  expect(memory.suggest([{ speaker: 'S1', print: [1, 0] }])).toEqual({ S1: 'Lia Moraes' });
  expect(logs).toEqual(['voices: encrypted']);
  // The next start reads the encrypted file and writes nothing.
  await memoryOf(store, () => true, cipher);
  expect(store.writes).toBe(1);
  expect(cipher.counts.decrypted).toBe(2); // the check above, then the start
});

test('a file the cipher cannot decrypt is kept as it is: nothing suggested, learned or written over', async () => {
  const store = memoryStore();
  const other = fakeCipher({ key: 0x11 });
  store.data = await other.encrypt(clear([LIA]).toString());
  const before = Buffer.from(store.data);
  const logs: string[] = [];
  const memory = await memoryOf(store, () => true, fakeCipher(), logs);
  expect(memory.kept()).toBe(0);
  expect(memory.suggest([{ speaker: 'S1', print: [1, 0] }])).toEqual({});
  await memory.remember('Teo Arantes', [0, 1]);
  expect(store.writes).toBe(0);
  expect(Buffer.from(store.data)).toEqual(before);
  expect(await inFile(store.data, other)).toEqual([LIA]); // still there for the key that wrote it
  expect(logs).toEqual(['voices: not read (not decrypted)', 'voices: not read (not decrypted)']);
  // Delete-all still removes it.
  memory.deleteAll();
  expect(store.data).toBeUndefined();
  await memory.remember('Teo Arantes', [0, 1]);
  expect(memory.kept()).toBe(1);
});

test('a damaged file is kept too, also one in clear', async () => {
  for (const data of [Buffer.from('{not json'), await fakeCipher().encrypt('{"version":2}')]) {
    const store = memoryStore();
    store.data = data;
    const memory = await memoryOf(store, () => true);
    await memory.remember('Teo Arantes', [0, 1]);
    expect(store.writes).toBe(0);
    expect(store.data).toEqual(data);
  }
});

test('a file kept while there was no encryption is read once there is', async () => {
  const store = memoryStore();
  const cipher = fakeCipher();
  store.data = await cipher.encrypt(clear([LIA]).toString());
  let usable = false;
  const memory = await memoryOf(store, () => true, fakeCipher({ available: () => usable }));
  expect(memory.kept()).toBe(0);
  usable = true;
  await memory.remember('Teo Arantes', [0, 1]);
  expect((await inFile(store.data, cipher))?.map((v) => v.name)).toEqual(['Lia Moraes', 'Teo Arantes']);
});

test('without encryption nothing is written, and an old clear file is still read as it is', async () => {
  const store = memoryStore();
  store.data = clear([LIA]);
  const logs: string[] = [];
  const cipher = fakeCipher({ available: () => false });
  const memory = await memoryOf(store, () => true, cipher, logs);
  expect(memory.suggest([{ speaker: 'S1', print: [1, 0] }])).toEqual({ S1: 'Lia Moraes' });
  await memory.remember('Teo Arantes', [0, 1]);
  expect(store.writes).toBe(0);
  expect(store.data).toEqual(clear([LIA]));
  expect(cipher.counts.encrypted).toBe(0);
  expect(logs).toEqual(['voices: not written (no encryption)', 'voices: not written (no encryption)']);
  const empty = memoryStore();
  await (await memoryOf(empty, () => true, cipher)).remember('Teo Arantes', [0, 1]);
  expect(empty.data).toBeUndefined();
});

test('a value the cipher says is stale is written again', async () => {
  const store = memoryStore();
  store.data = await fakeCipher().encrypt(clear([LIA]).toString());
  await memoryOf(store, () => true, fakeCipher({ stale: true }));
  expect(store.writes).toBe(1);
});

test('a delete-all wins over a voice asked for before it and over a read still going on', async () => {
  const store = memoryStore();
  store.data = clear([LIA]);
  const memory = createVoiceMemory({ store, cipher: fakeCipher(), on: () => true });
  memory.deleteAll(); // before the file was read
  void memory.remember('Teo Arantes', [0, 1]);
  memory.deleteAll(); // before that voice was written
  await memory.settled();
  expect(store.data).toBeUndefined();
  expect(memory.kept()).toBe(0);
});

test('each name is suggested for one label at most, the closest one', async () => {
  const memory = await memoryOf(memoryStore(), () => true);
  await memory.remember('Lia Moraes', unit(1, 0, 0));
  await memory.remember('Teo Arantes', unit(0, 1, 0));
  expect(
    memory.suggest([
      { speaker: 'S1', print: unit(0.9, 0.1, 0) },
      { speaker: 'S2', print: unit(1, 0, 0) },
      { speaker: 'S3', print: unit(0, 0, 1) },
    ]),
  ).toEqual({ S2: 'Lia Moraes' });
});

test('naming the same voice again moves its print towards the new one', async () => {
  const store = memoryStore();
  const memory = await memoryOf(store, () => true);
  await memory.remember('Lia Moraes', unit(1, 0));
  await memory.remember('Lia Moraes', unit(0, 1));
  expect(memory.count()).toBe(1);
  const [voice] = (await inFile(store.data)) ?? [];
  expect(voice?.heard).toBe(2);
  expect(voice?.print[0]).toBeCloseTo(Math.SQRT1_2);
  expect(voice?.print[1]).toBeCloseTo(Math.SQRT1_2);
});

test('prints that are no prints are never kept or compared', async () => {
  const store = memoryStore();
  const memory = await memoryOf(store, () => true);
  await memory.remember('Lia Moraes', []);
  await memory.remember('Lia Moraes', [Number.NaN, 1]);
  await memory.remember('Lia Moraes', [0, 0]);
  await memory.remember('', [1, 0]);
  expect(store.writes).toBe(0);
  await memory.remember('Lia Moraes', [1, 0]);
  expect(memory.suggest([{ speaker: 'S1', print: [1, 0, 0] }])).toEqual({});
});

test('deleteAll removes the file whatever the switch says', async () => {
  const store = memoryStore();
  let on = true;
  const memory = await memoryOf(store, () => on);
  await memory.remember('Lia Moraes', [1, 0]);
  on = false;
  memory.deleteAll();
  expect(store.data).toBeUndefined();
  on = true;
  expect(memory.count()).toBe(0);
});

test('a first encryption that fails leaves the clear file as it is, and its voices in use', async () => {
  const store = memoryStore();
  store.data = clear([LIA]);
  const logs: string[] = [];
  const cipher = fakeCipher();
  let refused = 1; // the keychain prompt is refused at the start, allowed at the next naming
  const encrypt = cipher.encrypt;
  cipher.encrypt = async (text) => {
    if (refused-- > 0) throw new Error('keychain refused');
    return encrypt(text);
  };
  const memory = await memoryOf(store, () => true, cipher, logs);
  expect(logs).toEqual(['voices: not encrypted (failed)']);
  expect(store.data).toEqual(clear([LIA]));
  expect(memory.unreadable()).toBe(false);
  expect(memory.suggest([{ speaker: 'S1', print: [1, 0] }])).toEqual({ S1: 'Lia Moraes' });
  await memory.remember('Teo Arantes', [0, 1]);
  expect((await inFile(store.data, cipher))?.map((v) => v.name)).toEqual(['Lia Moraes', 'Teo Arantes']);
  expect(memory.count()).toBe(2);
});

test('while encrypting keeps failing, the clear file stays and is still used', async () => {
  const store = memoryStore();
  store.data = clear([LIA]);
  const cipher = fakeCipher();
  cipher.encrypt = async () => {
    throw new Error('keychain error');
  };
  const memory = await memoryOf(store, () => true, cipher);
  await memory.remember('Teo Arantes', [0, 1]);
  expect(store.data).toEqual(clear([LIA]));
  expect(store.writes).toBe(0);
  expect(memory.suggest([{ speaker: 'S1', print: [1, 0] }])).toEqual({ S1: 'Lia Moraes' });
});

test('nothing is read or decrypted for someone who never uses voice memory', async () => {
  const store = memoryStore();
  store.data = await fakeCipher().encrypt(clear([LIA]).toString());
  const cipher = fakeCipher();
  const memory = createVoiceMemory({ store, cipher, on: () => false });
  memory.suggest([{ speaker: 'S1', print: [1, 0] }]);
  expect(memory.count()).toBe(0);
  await memory.remember('Teo Arantes', [0, 1]);
  await memory.settled();
  expect(store.reads).toBe(0);
  expect(cipher.counts.decrypted).toBe(0);
  // The count the page would show, built for every push to the windows, reads nothing either.
  expect(memory.kept()).toBe(0);
  await memory.settled();
  expect(store.reads).toBe(0);
  // The Speakers page opens: then it is read, also with the switch off.
  memory.look();
  await memory.settled();
  expect(memory.kept()).toBe(1);
  expect(store.reads).toBe(1);
});

test('a file that could not be read is read again by a suggestion after a wait that doubles, and at once by the page', async () => {
  const store = memoryStore();
  const cipher = fakeCipher();
  store.data = await cipher.encrypt(clear([LIA]).toString());
  let usable = false;
  let time = 0;
  const changed: number[] = [];
  const memory = createVoiceMemory({
    store,
    cipher: fakeCipher({ available: () => usable }),
    on: () => true,
    clock: () => time,
    changed: () => changed.push(time),
  });
  const ask = async () => {
    memory.suggest([{ speaker: 'S1', print: [1, 0] }]);
    await memory.settled();
    return store.reads;
  };
  expect(await ask()).toBe(1); // the first suggestion reads it
  expect(memory.unreadable()).toBe(true);
  // Each wait is twice the one before, up to RETRY_MAX_MS: 30 s, 60 s, 120 s, 240 s, 480 s, 600 s, 600 s.
  const waits = [
    RETRY_MS,
    2 * RETRY_MS,
    4 * RETRY_MS,
    8 * RETRY_MS,
    16 * RETRY_MS,
    RETRY_MAX_MS,
    RETRY_MAX_MS,
  ];
  let reads = 1;
  for (const wait of waits) {
    time += wait - 1;
    expect(await ask(), `before ${wait}`).toBe(reads);
    memory.kept(); // the count of the page as it is pushed: never a read
    memory.count();
    expect(await ask()).toBe(reads);
    time += 1;
    expect(await ask(), `at ${wait}`).toBe(++reads);
  }
  // A page that asks again and again gets one read for it, not one each time.
  time += LOOK_MS;
  for (let i = 0; i < 50; i++) memory.look();
  await memory.settled();
  expect(store.reads).toBe(++reads);
  for (let i = 0; i < 50; i++) memory.look();
  await memory.settled();
  expect(store.reads).toBe(reads);
  // The page being opened tries at once, whatever the wait.
  usable = true; // the keychain is unlocked now
  time += LOOK_MS;
  memory.look();
  await memory.settled();
  expect(store.reads).toBe(reads + 1);
  expect(memory.unreadable()).toBe(false);
  expect(memory.suggest([{ speaker: 'S1', print: [1, 0] }])).toEqual({ S1: 'Lia Moraes' });
  expect(changed).toHaveLength(reads + 1); // the page hears of each read
});

test('a voice that cannot be stored is said so until one is, and is not taken for stored', async () => {
  const store = memoryStore();
  const cipher = fakeCipher();
  let failing: 'throw' | 'unavailable' | 'none' = 'throw';
  const encrypt = cipher.encrypt;
  cipher.encrypt = async (text) => {
    if (failing === 'throw') throw new Error('keychain refused');
    return encrypt(text);
  };
  const available = cipher.available;
  cipher.available = async () => failing !== 'unavailable' && (await available());
  const logs: string[] = [];
  let changed = 0;
  const memory = createVoiceMemory({
    store,
    cipher,
    on: () => true,
    log: (code) => logs.push(code),
    changed: () => changed++,
  });
  expect(memory.cannotStore()).toBe(false);
  await memory.remember('Lia Moraes', [1, 0]);
  expect(memory.cannotStore()).toBe(true);
  expect(memory.count()).toBe(0);
  expect(store.writes).toBe(0);
  expect(logs).toEqual(['voices: not written (failed)']);
  failing = 'unavailable';
  await memory.remember('Lia Moraes', [1, 0]);
  expect(memory.cannotStore()).toBe(true);
  failing = 'none';
  await memory.remember('Lia Moraes', [1, 0]);
  expect(memory.cannotStore()).toBe(false);
  expect(memory.count()).toBe(1);
  expect(changed).toBeGreaterThanOrEqual(3); // the page hears of each naming
});

test('a name is given by voice only to a voice much alike: the bar for that is higher than for a suggestion', async () => {
  expect(RECOGNISE).toBe(0.7);
  const store = memoryStore();
  store.data = clear([LIA]);
  const memory = await memoryOf(store, () => true);
  const alike = (cos: number) => [cos, Math.sqrt(1 - cos * cos)];
  // 0.65 alike: enough to suggest, not enough to write a name nobody confirmed.
  expect(memory.suggest([{ speaker: 'S1', print: alike(0.65) }])).toEqual({ S1: 'Lia Moraes' });
  expect(memory.suggest([{ speaker: 'S1', print: alike(0.65) }], RECOGNISE)).toEqual({});
  expect(memory.suggest([{ speaker: 'S1', print: alike(0.75) }], RECOGNISE)).toEqual({ S1: 'Lia Moraes' });
  // Each name once, to the voice that is most like it.
  expect(
    memory.suggest(
      [
        { speaker: 'S1', print: alike(0.8) },
        { speaker: 'S2', print: alike(0.95) },
      ],
      RECOGNISE,
    ),
  ).toEqual({ S2: 'Lia Moraes' });
});
