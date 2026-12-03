import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import {
  fsMoveIo,
  isEarlierApp,
  MoveRefused,
  moveEarlierData,
  parseState,
  processExists,
  SET_ASIDE,
  STATE_FILE,
} from '../../../../src/core/migration/dataFolder.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** An app data folder with the earlier app's folder in it, as it leaves it: settings, a session, a model. */
function world(): { appData: string; earlier: string; next: string } {
  const appData = mkdtempSync(join(tmpdir(), 'anotacai-move-'));
  made.push(appData);
  const earlier = join(appData, 'Resenha');
  mkdirSync(join(earlier, 'sessions', 'one'), { recursive: true });
  mkdirSync(join(earlier, 'models'), { recursive: true });
  writeFileSync(join(earlier, 'settings.json'), '{"launchAtLogin":true}\n');
  writeFileSync(join(earlier, 'sessions', 'one', 'me.wav'), 'audio');
  writeFileSync(join(earlier, 'models', 'model.bin'), 'weights');
  return { appData, earlier, next: join(appData, 'Anotacai') };
}

const nobody = fsMoveIo(() => false);
const tree = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1))
    .sort();

test('with no earlier folder nothing happens, and no folder is made', () => {
  const { appData, earlier } = world();
  rmSync(earlier, { recursive: true });
  expect(moveEarlierData(appData, nobody)).toBe('nothing');
  expect(readdirSync(appData)).toEqual([]);
});

test('the earlier folder becomes the new one, whole, with the state file that says the notes are pending', () => {
  const { appData, earlier, next } = world();
  const before = tree(earlier);
  expect(moveEarlierData(appData, nobody)).toBe('moved');
  expect(existsSync(earlier)).toBe(false);
  expect(tree(next)).toEqual([...before, STATE_FILE].sort());
  expect(readFileSync(join(next, 'settings.json'), 'utf8')).toBe('{"launchAtLogin":true}\n');
  expect(parseState(readFileSync(join(next, STATE_FILE), 'utf8'))).toEqual({
    from: 'Resenha',
    notes: 'pending',
  });
  // A second start finds only the new folder.
  expect(moveEarlierData(appData, nobody)).toBe('nothing');
});

test.each([
  ['settings', (next: string) => writeFileSync(join(next, 'settings.json'), '{}\n')],
  ['recordings', (next: string) => mkdirSync(join(next, 'sessions'))],
  ['models', (next: string) => mkdirSync(join(next, 'models'))],
  ['the state of a move', (next: string) => writeFileSync(join(next, STATE_FILE), '{}')],
])('when the new folder holds %s neither folder is touched', (_, fill) => {
  const { appData, earlier, next } = world();
  mkdirSync(next);
  fill(next);
  const before = [tree(earlier), tree(next)];
  expect(moveEarlierData(appData, nobody)).toBe('both');
  expect([tree(earlier), tree(next)]).toEqual(before);
});

/** What a start that ended before the settings leaves: Chromium's own files and nothing of the app's. */
function strayNew(next: string): void {
  mkdirSync(join(next, 'GPUPersistentCache'), { recursive: true });
  writeFileSync(join(next, 'Local State'), '{}');
  writeFileSync(join(next, 'GPUPersistentCache', 'GPUCache'), 'cache');
}

test('a new folder with nothing of the app\u2019s in it is set aside inside the data folder, and the move goes on', () => {
  const { appData, earlier, next } = world();
  const before = tree(earlier);
  strayNew(next);
  expect(moveEarlierData(appData, nobody)).toBe('moved');
  expect(existsSync(earlier)).toBe(false);
  expect(readFileSync(join(next, 'settings.json'), 'utf8')).toBe('{"launchAtLogin":true}\n');
  expect(tree(next)).toEqual(
    [
      ...before,
      STATE_FILE,
      join(SET_ASIDE, 'Local State'),
      join(SET_ASIDE, 'GPUPersistentCache', 'GPUCache'),
    ].sort(),
  );
});

test.skipIf(process.platform === 'win32')('such a folder is left alone while a process runs on it', () => {
  const { appData, earlier, next } = world();
  strayNew(next);
  symlinkSync('this-mac.local-777', join(next, 'SingletonLock'));
  // It is this app that runs there: the test for the earlier app says no, and must not be the one asked.
  const io = { ...fsMoveIo(() => false), running: (pid: number) => pid === 777 };
  expect(moveEarlierData(appData, io)).toBe('both');
  expect(existsSync(join(earlier, 'settings.json'))).toBe(true);
  expect(existsSync(join(next, 'Local State'))).toBe(true);
});

test('when the move fails after the new folder was set aside, that folder is put back', () => {
  const { appData, earlier, next } = world();
  const before = [...tree(earlier), STATE_FILE].sort();
  strayNew(next);
  const real = fsMoveIo(() => false);
  const io = {
    ...real,
    rename(from: string, to: string) {
      if (from === earlier) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      real.rename(from, to);
    },
  };
  expect(() => moveEarlierData(appData, io)).toThrow(/could not be moved to their new folder \(EBUSY\)/);
  expect(tree(earlier)).toEqual(before);
  expect(tree(next)).toEqual([join('GPUPersistentCache', 'GPUCache'), 'Local State']);
});

test.skipIf(process.platform === 'win32')(
  'while the earlier app runs on its folder the start is refused and nothing moves',
  () => {
    const { appData, earlier, next } = world();
    symlinkSync('this-mac.local-4242', join(earlier, 'SingletonLock'));
    const asked: number[] = [];
    const io = fsMoveIo((pid) => {
      asked.push(pid);
      return true;
    });
    expect(() => moveEarlierData(appData, io)).toThrow(MoveRefused);
    expect(() => moveEarlierData(appData, io)).toThrow(
      /Resenha, the earlier name of this app, is still running/,
    );
    expect(() => moveEarlierData(appData, io)).toThrow(`delete ${join(earlier, 'SingletonLock')} and open`);
    expect(asked).toEqual([4242, 4242, 4242]);
    expect(existsSync(next)).toBe(false);
    // Nothing was written or removed: the earlier app is using the folder.
    expect(tree(earlier)).toEqual([
      'SingletonLock',
      'models/model.bin',
      'sessions/one/me.wav',
      'settings.json',
    ]);
  },
);

test.skipIf(process.platform === 'win32')(
  'a lock nobody holds does not stop the move, and no lock comes along',
  () => {
    const { appData, earlier, next } = world();
    symlinkSync('this-mac.local-4242', join(earlier, 'SingletonLock'));
    symlinkSync('1234567890', join(earlier, 'SingletonCookie'));
    writeFileSync(join(earlier, 'SingletonSocket'), '');
    expect(moveEarlierData(appData, nobody)).toBe('moved');
    expect(readdirSync(next).filter((name) => name.startsWith('Singleton'))).toEqual([]);
  },
);

test.skipIf(process.platform === 'win32')('a lock link that names no process does not stop the move', () => {
  const { appData, earlier } = world();
  symlinkSync('no pid here', join(earlier, 'SingletonLock'));
  const io = fsMoveIo(() => {
    throw new Error('never asked');
  });
  expect(moveEarlierData(appData, io)).toBe('moved');
});

test('a move that fails is refused with its code, and the earlier folder keeps everything it had', () => {
  const { appData, earlier, next } = world();
  // The state file is written before the move, so it is there after a move that failed: the next try finds it.
  const before = [...tree(earlier), STATE_FILE].sort();
  const io = {
    ...nobody,
    rename() {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    },
  };
  expect(() => moveEarlierData(appData, io)).toThrow(MoveRefused);
  expect(() => moveEarlierData(appData, io)).toThrow(
    /could not be moved to their new folder \(EACCES\)\. Nothing was changed/,
  );
  expect(tree(earlier)).toEqual(before);
  expect(existsSync(next)).toBe(false);
});

test('without the state file there is no move: the notes could never follow', () => {
  const { appData, earlier, next } = world();
  const before = tree(earlier);
  const io = {
    ...nobody,
    write() {
      throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
    },
  };
  expect(() => moveEarlierData(appData, io)).toThrow(/could not be moved to their new folder \(ENOSPC\)/);
  expect(tree(earlier)).toEqual(before);
  expect(existsSync(next)).toBe(false);
});

test('a start that ended after the state file was written and before the move is finished by the next one', () => {
  const { appData, earlier, next } = world();
  writeFileSync(join(earlier, STATE_FILE), '{"from":"Resenha","notes":"pending"}\n');
  expect(moveEarlierData(appData, nobody)).toBe('moved');
  expect(parseState(readFileSync(join(next, STATE_FILE), 'utf8'))).toEqual({
    from: 'Resenha',
    notes: 'pending',
  });
});

test('the state file and the lock removal come before the rename, never after it', () => {
  const { appData, earlier } = world();
  const real = fsMoveIo(() => false);
  const did: string[] = [];
  const io = {
    ...real,
    write: (path: string, text: string) => {
      did.push(`write ${path.slice(appData.length + 1)}`);
      real.write(path, text);
    },
    remove: (path: string) => {
      did.push(`remove ${path.slice(appData.length + 1)}`);
      real.remove(path);
    },
    rename: (from: string, to: string) => {
      did.push(`rename ${from.slice(appData.length + 1)}`);
      real.rename(from, to);
    },
  };
  expect(moveEarlierData(appData, io)).toBe('moved');
  expect(did).toEqual([
    // Whatever stood in the state file's place goes first, then the file is written.
    `remove ${join('Resenha', STATE_FILE)}`,
    `write ${join('Resenha', STATE_FILE)}`,
    `remove ${join('Resenha', 'SingletonLock')}`,
    `remove ${join('Resenha', 'SingletonCookie')}`,
    `remove ${join('Resenha', 'SingletonSocket')}`,
    'rename Resenha',
  ]);
  expect(existsSync(earlier)).toBe(false);
});

test.skipIf(process.platform === 'win32')(
  'the computer named in a lock decides nothing: a running app is asked about whatever name it has',
  () => {
    const { appData, earlier } = world();
    symlinkSync('a-name-from-another-network.local-4242', join(earlier, 'SingletonLock'));
    expect(() =>
      moveEarlierData(
        appData,
        fsMoveIo(() => true),
      ),
    ).toThrow(MoveRefused);
    expect(existsSync(join(earlier, 'settings.json'))).toBe(true);
  },
);

test.each([
  ['an empty one, left by a start that ended while writing it', ''],
  ['one that says done', '{"from":"Resenha","notes":"done"}\n'],
  ['one that is not ours', '{"x":1}'],
])('a state file in the earlier folder that does not say pending is written again: %s', (_, text) => {
  const { appData, earlier, next } = world();
  writeFileSync(join(earlier, STATE_FILE), text);
  expect(moveEarlierData(appData, nobody)).toBe('moved');
  expect(parseState(readFileSync(join(next, STATE_FILE), 'utf8'))).toEqual({
    from: 'Resenha',
    notes: 'pending',
  });
});

test('when too many folders were set aside already the move is refused, not tried forever', () => {
  const { appData, earlier, next } = world();
  mkdirSync(next);
  writeFileSync(join(next, 'Local State'), '{}');
  // Every name is taken, whatever is asked.
  const io = { ...nobody, exists: (path: string) => path.includes(SET_ASIDE) || nobody.exists(path) };
  expect(() => moveEarlierData(appData, io)).toThrow(MoveRefused);
  expect(existsSync(join(earlier, 'settings.json'))).toBe(true);
  expect(existsSync(join(next, 'Local State'))).toBe(true);
});

test.each([
  ['/Applications/Resenha.app/Contents/MacOS/Resenha', true],
  [
    '/Applications/Resenha.app/Contents/Frameworks/Resenha Helper (Renderer).app/Contents/MacOS/Resenha Helper (Renderer)\n',
    true,
  ],
  ['C:\\Users\\ana\\AppData\\Local\\Programs\\Resenha\\Resenha.exe', true],
  ['/Users/ana/resenha/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron', true],
  ['/Applications/Anotacai.app/Contents/MacOS/Anotacai', false],
  ['/usr/sbin/cfprefsd', false],
  ['/opt/resenha-tools/bin/node', false],
  [undefined, true],
])('a live process running %j is the earlier app: %j', (command, yes) => {
  expect(isEarlierApp(process.pid, () => command)).toBe(yes);
});

test('a process that is gone is not the earlier app, whatever it ran', () => {
  expect(isEarlierApp(2 ** 22 + 12345, () => '/Applications/Resenha.app/Contents/MacOS/Resenha')).toBe(false);
});

test.each([
  [undefined, undefined],
  ['', undefined],
  ['not json', undefined],
  ['null', undefined],
  ['{"from":"Other","notes":"pending"}', undefined],
  ['{"from":"Resenha","notes":"soon"}', undefined],
  ['{"from":"Resenha","notes":"pending"}', { from: 'Resenha', notes: 'pending' }],
  ['{"from":"Resenha","notes":"done","extra":1}\n', { from: 'Resenha', notes: 'done' }],
])('the state file %j reads as %j', (text, state) => {
  expect(parseState(text)).toEqual(state);
});

test('a process is asked about, never signalled', () => {
  expect(processExists(process.pid)).toBe(true);
  expect(processExists(2 ** 22 + 12345)).toBe(false);
});
