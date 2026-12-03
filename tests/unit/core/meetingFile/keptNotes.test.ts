import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  createMeetingFiles,
  deliverKept,
  keptSessions,
  type MeetingFilesDeps,
} from '../../../../src/core/meetingFile/live.ts';
import {
  createNotesKeeper,
  dropNotesIn,
  keepNotesIn,
  keptNotesIn,
  NOTES_FILE,
  readMyNotes,
} from '../../../../src/core/meetingFile/notes.ts';
import { readOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import { createSessionDir, holdSession, isHeld } from '../../../../src/core/recording/sessionDir.ts';
import { liveModel } from '../../../../src/renderer/live/model.ts';
import type { Phrase } from '../../../../src/shared/types.ts';

// Typed notes live in app data (the session folder) from the moment they are typed until My notes holds them on
// disk. What a run could not write goes in at the next launch, with the kept meetings (deliverKept).

const ID = '20261124-150000-a1b2c3';
const STARTED = '2026-11-24T15:00:00-03:00';
const PHRASES: Phrase[] = [{ channel: 'me', start: 1, end: 2, text: 'bom dia' }];

const tick = () => new Promise((r) => setTimeout(r, 0));

/** One run of the app: the meeting files and the notes of one recording, on a real disk. */
function world() {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-kept-notes-'));
  const folder = join(root, 'meetings');
  const sessions = join(root, 'sessions');
  const meta = {
    sessionId: ID,
    dir: '',
    startedAt: STARTED,
    title: 'Client Cadence',
    source: 'adhoc' as const,
    finished: false,
    transcribed: false,
  };
  const dir = createSessionDir(sessions, meta);
  const finishedWith: (string | undefined)[] = [];
  const run = (over: Partial<MeetingFilesDeps> = {}) => {
    const deps: MeetingFilesDeps = {
      folder: () => ({ path: folder, isDefault: true }),
      journal: () => PHRASES,
      session: (d) => (d === dir ? { ...meta, dir } : undefined),
      event: () => undefined,
      vocabulary: () => [],
      summaries: () => 'ask',
      timeZone: () => 'America/Sao_Paulo',
      isHeld,
      keep() {},
      kept: () => undefined,
      dropKept() {},
      saveFront() {},
      savedFront: () => undefined,
      deliveryNote: () => undefined,
      noteDelivery() {},
      now: () => 0,
      warn() {},
      finished() {
        finishedWith.push(readMyNotes(readFileSync(file(), 'utf8')));
      },
      after: () => () => {},
      keptNotes: keptNotesIn,
      dropNotes: dropNotesIn,
      ...over,
    };
    const files = createMeetingFiles(deps);
    const keeper = createNotesKeeper({
      edit: (change) => files.edit(ID, change),
      after: () => () => {},
      changed() {},
      keep: (copy) => keepNotesIn(dir, { sessionId: ID, ...copy }),
      dropKept: () => dropNotesIn(dir),
    });
    return { files, keeper, deps };
  };
  const file = () => join(folder, readdirSync(folder).find((n) => n.endsWith('.md')) ?? '');
  const notes = () => readMyNotes(readFileSync(file(), 'utf8'));
  return { root, folder, sessions, dir, meta, run, file, notes, finishedWith };
}

test('typed notes are in app data before the file write, owner-only, and go once My notes holds them', async () => {
  const w = world();
  const { files, keeper } = w.run();
  files.started({ ...w.meta, dir: w.dir });
  await files.settled();
  keeper.type(0, 'typed in the window');
  // At once, before any write.
  expect(keptNotesIn(w.dir)).toEqual({ sessionId: ID, base: '', text: 'typed in the window' });
  expect(w.notes()).toBe('');
  if (process.platform !== 'win32') expect(statSync(join(w.dir, NOTES_FILE)).mode & 0o777).toBe(0o600);
  await keeper.save();
  expect(w.notes()).toBe('typed in the window');
  expect(existsSync(join(w.dir, NOTES_FILE))).toBe(false);
});

test('quit with the file unwritable, relaunch with it writable: My notes has them', async () => {
  const w = world();
  const first = w.run();
  first.files.started({ ...w.meta, dir: w.dir });
  await first.files.settled();
  chmodSync(w.file(), 0o444);
  first.keeper.type(0, 'typed before the quit');
  await first.keeper.save(); // what the quit waits for
  expect(first.keeper.view().saved).toBe('failed');
  await first.keeper.end(false);
  expect(keptNotesIn(w.dir)?.text).toBe('typed before the quit');
  expect(keptSessions(w.sessions)).toEqual([w.dir]);

  chmodSync(w.file(), 0o644);
  const next = w.run(); // the next launch
  expect(await deliverKept(w.sessions, next.files)).toEqual({ waiting: [] });
  expect(w.notes()).toBe('typed before the quit');
  expect(existsSync(join(w.dir, NOTES_FILE))).toBe(false);
  expect(keptSessions(w.sessions)).toEqual([]);
});

test('kept notes go in once, also when their copy could not be removed', async () => {
  const w = world();
  const first = w.run();
  first.files.started({ ...w.meta, dir: w.dir });
  await first.files.settled();
  keepNotesIn(w.dir, { sessionId: ID, base: '', text: 'only once' });
  const stuck = w.run({
    dropNotes() {
      throw new Error('EBUSY');
    },
  });
  await deliverKept(w.sessions, stuck.files);
  expect(w.notes()).toBe('only once');
  const again = w.run();
  await deliverKept(w.sessions, again.files);
  expect(w.notes()).toBe('only once');
  expect(existsSync(join(w.dir, NOTES_FILE))).toBe(false);
});

test('kept notes join what the owner wrote in the file meanwhile, by the same rule', async () => {
  const w = world();
  const first = w.run();
  first.files.started({ ...w.meta, dir: w.dir });
  await first.files.settled();
  first.keeper.type(0, 'from the window');
  await first.keeper.save();
  keepNotesIn(w.dir, { sessionId: ID, base: 'from the window', text: 'from the window, more' });
  const text = readFileSync(w.file(), 'utf8').replace('from the window', 'edited in the file');
  writeFileSync(w.file(), text);
  // Its copy cannot be removed once; the next launch sees the notes are in already.
  const stuck = w.run({
    dropNotes() {
      throw new Error('EBUSY');
    },
  });
  await deliverKept(w.sessions, stuck.files);
  await deliverKept(w.sessions, w.run().files);
  expect(w.notes()).toBe('edited in the file\n\nfrom the window, more');
});

test("a held session's kept notes go into My notes; its transcript does not", async () => {
  const w = world();
  const first = w.run();
  first.files.started({ ...w.meta, dir: w.dir });
  await first.files.settled();
  holdSession(w.dir);
  first.files.ended(ID, true);
  await first.files.settled();
  keepNotesIn(w.dir, { sessionId: ID, base: '', text: 'notes of a held call' });
  const next = w.run();
  const { waiting } = await deliverKept(w.sessions, next.files);
  expect(waiting).toEqual([]);
  const text = readFileSync(w.file(), 'utf8');
  expect(readMyNotes(text)).toBe('notes of a held call');
  expect(readOwnedSection(text, 'Transcript')).toBe('');
});

test('a folder that is still missing keeps the notes for the next launch', async () => {
  const w = world();
  keepNotesIn(w.dir, { sessionId: ID, base: '', text: 'waiting' });
  const next = w.run();
  expect(await deliverKept(w.sessions, next.files)).toEqual({ waiting: [w.dir] });
  expect(keptNotesIn(w.dir)?.text).toBe('waiting');
});

test("the notes are in the file before the meeting's end is finished", async () => {
  const w = world();
  let keeper: ReturnType<typeof createNotesKeeper> | undefined;
  const run = w.run({ notesFirst: () => keeper?.save() ?? Promise.resolve() });
  keeper = run.keeper;
  run.files.started({ ...w.meta, dir: w.dir });
  await run.files.settled();
  keeper.type(0, 'the last seconds of the call');
  // No autosave tick came: only the end can take them in.
  expect(await run.files.finish(ID, w.dir, PHRASES)).toBe(true);
  await tick();
  expect(w.finishedWith).toEqual(['the last seconds of the call']);
});

test.each([
  ['unwritable', (w: ReturnType<typeof world>) => chmodSync(w.file(), 0o444)],
  ['gone with its folder', (w: ReturnType<typeof world>) => rmSync(w.folder, { recursive: true })],
])('after the end with the file %s the notes wait in Anotaçaí, and the window says so', async (_, spoil) => {
  const w = world();
  const { files, keeper } = w.run();
  files.started({ ...w.meta, dir: w.dir });
  await files.settled();
  spoil(w);
  keeper.type(0, 'not in the file yet');
  await keeper.end(false);
  const view = keeper.view();
  expect(view).toMatchObject({ phase: 'over', saved: 'failed' });
  expect(keptNotesIn(w.dir)?.text).toBe('not in the file yet');
  expect(liveModel(view, []).status).toBe(
    'The recording is over. Some of your notes are not in the meeting file yet: Anotaçaí keeps them and puts them there when it can.',
  );
});

test('when neither the file nor app data can take them, the window says the notes are only in it', async () => {
  const w = world();
  const { files } = w.run();
  files.started({ ...w.meta, dir: w.dir });
  await files.settled();
  chmodSync(w.file(), 0o444);
  const keeper = createNotesKeeper({
    edit: (change) => files.edit(ID, change),
    after: () => () => {},
    changed() {},
    keep() {
      throw new Error('ENOSPC');
    },
    dropKept() {},
  });
  keeper.type(0, 'only typed here');
  await keeper.end(false);
  const view = keeper.view();
  expect(view).toMatchObject({ phase: 'over', saved: 'failed', copyFailed: true });
  expect(liveModel(view, []).status).toBe(
    'The recording is over. Some of your notes could not go into the meeting file, and Anotaçaí could not keep a copy: they are only in this window. Copy them somewhere before you close it.',
  );
  expect(liveModel({ ...view, phase: 'held' }, []).status).toBe(
    'A never-record rule holds this recording, so its transcript is not kept. Some of your notes could not go into My notes, and Anotaçaí could not keep a copy: they are only in this window. Copy them somewhere before you close it.',
  );
});

test('a crash after the file write, then an edit by the owner: the copy is not merged in again', async () => {
  const w = world();
  const first = w.run();
  first.files.started({ ...w.meta, dir: w.dir });
  await first.files.settled();
  const stuck = createNotesKeeper({
    edit: (change) => first.files.edit(ID, change),
    after: () => () => {},
    changed() {},
    keep: (copy) => keepNotesIn(w.dir, { sessionId: ID, ...copy }),
    dropKept() {
      throw new Error('the app died here');
    },
  });
  stuck.type(0, 'A');
  await stuck.save();
  const text = readFileSync(w.file(), 'utf8').replace('\nA\n', '\nA edited\n');
  writeFileSync(w.file(), text);
  await deliverKept(w.sessions, w.run().files);
  expect(w.notes()).toBe('A edited');
});
