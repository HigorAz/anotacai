import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  askOnWindow,
  createRecordingDelete,
  DELETE_BUSY,
  DELETE_DIALOG,
  DELETE_REFUSED,
  DELETE_RUNNING,
  DELETE_WAITING,
  DELETE_WAITING_NOTICE,
  type DeleteFacts,
  type DeletePlace,
  deletedText,
  deleteQuestion,
  isRecordingId,
  launchAfterDeletes,
  type TrashResult,
} from '../../../../src/core/recording/deleteRecording.ts';
import { realDisk } from '../../../../src/core/recording/disk.ts';
import { readManifest } from '../../../../src/core/recording/manifest.ts';
import {
  createSessionDir,
  DELETED,
  DELETING,
  deletedOrUnsure,
  eraseSession,
  finishErasing,
  holdSession,
  isDeleted,
  isHeld,
  markSession,
  readIntent,
  scanSessions,
  writeIntent,
} from '../../../../src/core/recording/sessionDir.ts';
import { Journal } from '../../../../src/core/stt/journal.ts';
import { meta } from '../../recording/helpers.ts';

// "Delete this recording" (N7): nothing goes unless the owner confirms, what can be undone goes first, and the
// session's folder then holds nothing that was said. A recording that runs is never deleted; one whose transcript
// is still being written waits for it.

const ID = '20261128-101500-a1b2c3';
const OTHER = '20261128-111500-d4e5f6';

const tempRoot = (): string => mkdtempSync(join(tmpdir(), 'anotacai-delete-'));

/** A finished recording as the recording service and the transcription leave it, with every kind of file. */
function recorded(root: string, sessionId = ID): string {
  const dir = createSessionDir(root, meta({ sessionId, title: 'Revisão do contrato' }));
  writeFileSync(join(dir, 'me.pcm'), Buffer.alloc(3200, 1));
  writeFileSync(join(dir, 'others.pcm'), Buffer.alloc(3200, 2));
  new Journal(dir).append({ channel: 'me', start: 1, end: 2, text: 'bom dia a todos' });
  writeFileSync(join(dir, 'speakers.json'), '{"turns":[],"names":{}}');
  // When each voice spoke while it was recorded (core/transcript/liveVoices.ts): what was said, as the voices are.
  writeFileSync(join(dir, 'live-voices.jsonl'), '{"start":0,"end":1,"voice":1}\n');
  // Who the window of the call showed as speaking, and when (core/transcript/callWindow.ts): what was said too.
  writeFileSync(join(dir, 'call-window.jsonl'), '{"at":1,"caption":"Ana Souza"}\n');
  writeFileSync(join(dir, 'speakers.wav'), Buffer.alloc(44));
  writeFileSync(join(dir, 'front.json'), '{"front":{"id":"x"},"made":true}');
  writeFileSync(join(dir, 'gaps.jsonl'), '');
  writeFileSync(join(dir, 'live-notes.json'), '{"sessionId":"x","base":"","text":"minhas notas"}');
  writeFileSync(join(dir, 'meeting.md'), '---\nid: x\n---\n');
  mkdirSync(join(dir, 'redo'));
  writeFileSync(join(dir, 'redo', 'transcript.jsonl'), '');
  markSession(dir, { finished: true, transcribed: true });
  return dir;
}

/** Every byte left in a folder, as text, to look for what was said. */
function everything(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), 'latin1'))
    .join('\n');
}

test('the id of the app own form is taken, anything else is not', () => {
  expect(isRecordingId(ID)).toBe(true);
  for (const bad of ['', '../x', `${ID}/..`, '20261128-101500-A1B2C3', '2026-11-28', `${ID}x`, 42, undefined])
    expect(isRecordingId(bad)).toBe(false);
});

test('erased, the session folder holds its marker and nothing that was said', () => {
  const root = tempRoot();
  const dir = recorded(root);
  expect(everything(dir)).toContain('bom dia a todos');
  eraseSession(dir);
  expect(readdirSync(dir)).toEqual([DELETED]);
  expect(everything(dir)).not.toContain('bom dia');
  expect(everything(dir)).not.toContain('Revisão');
  expect(isDeleted(dir)).toBe(true);
});

test('a mark that comes after the erase (a catch-up, a name) makes no manifest in the folder again', () => {
  const root = tempRoot();
  const dir = recorded(root);
  eraseSession(dir);
  markSession(dir, { transcribed: true });
  markSession(dir, { title: 'Outro nome' });
  expect(readdirSync(dir)).toEqual([DELETED]);
  expect(scanSessions(root).sessions).toEqual([]);
});

// Windows lets only an administrator (or Developer Mode) make a link to a file; a junction to a folder needs neither.
const onWindows = process.platform === 'win32';

test('a link in the session folder is removed as a name: what it points at stays', () => {
  const root = tempRoot();
  const dir = recorded(root);
  const outside = mkdtempSync(join(tmpdir(), 'anotacai-outside-'));
  writeFileSync(join(outside, 'keep.txt'), 'not the app own');
  symlinkSync(outside, join(dir, 'linked'), 'junction'); // an ordinary link on macOS
  if (!onWindows) symlinkSync(join(outside, 'keep.txt'), join(dir, 'me.pcm.wav'));
  eraseSession(dir);
  expect(readdirSync(dir)).toEqual([DELETED]);
  expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('not the app own');
});

test('a session folder that is a link is not erased', () => {
  const root = tempRoot();
  const real = recorded(tempRoot(), OTHER);
  symlinkSync(real, join(root, ID), 'junction');
  expect(() => eraseSession(join(root, ID))).toThrow();
  expect(readdirSync(real)).toContain('me.pcm');
});

test('a deleted folder is no session for any list, catch-up or recovery, and a cut erase ends at launch', () => {
  const root = tempRoot();
  const dir = recorded(root);
  const kept = recorded(root, OTHER);
  writeFileSync(join(dir, DELETED), ''); // a crash right after the marker
  expect(scanSessions(root).sessions.map((s) => s.dir)).toEqual([kept]);
  expect(finishErasing(root)).toBe(1);
  expect(readdirSync(dir)).toEqual([DELETED]);
  expect(readdirSync(kept)).toContain('me.pcm');
  expect(finishErasing(root)).toBe(0);
});

test('only a marker that is really there counts for writers and scans; a delete refuses on doubt', () => {
  const root = tempRoot();
  const dir = recorded(root);
  expect(isDeleted(dir)).toBe(false);
  expect(deletedOrUnsure(dir)).toBe(false);
  // The folder's place taken by a file: the marker cannot be looked at (ENOTDIR), which is not "deleted".
  const odd = join(root, 'odd');
  writeFileSync(odd, '');
  expect(isDeleted(odd)).toBe(false);
  // Windows answers "nothing there" (ENOENT) for a name under a file, which is a clear no: no doubt to refuse on.
  expect(deletedOrUnsure(odd)).toBe(!onWindows);
});

type Setup = {
  status?: { state: string; sessionId?: string };
  finishing?: boolean;
  offered?: boolean;
  answer?: boolean | (() => Promise<boolean>);
  platform?: string;
  file?: TrashResult | (() => Promise<TrashResult>);
  pictures?: 'moved' | 'none' | 'linked' | 'throws';
  there?: 'there' | 'absent' | 'unknown' | (() => Promise<'there' | 'absent' | 'unknown'>);
  eraseFails?: 'before-marker' | 'after-marker';
  removeFails?: boolean;
  folder?: string;
};

const FOLDER = '/notes/meetings';

function service(root: string, over: Setup, log: { calls: string[]; told: string[]; asked: DeleteFacts[] }) {
  const state = {
    status: over.status ?? { state: 'idle' },
    finishing: over.finishing ?? false,
    offered: over.offered ?? true,
    folder: over.folder ?? FOLDER,
    pictures: over.pictures ?? 'moved',
    file: over.file,
  };
  const deletion = createRecordingDelete({
    ...(over.removeFails && {
      intent: {
        read: readIntent,
        write: (d: string, i: Parameters<typeof writeIntent>[1]) => writeIntent(d, i),
        remove: () => {
          throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        },
      },
    }),
    root,
    platform: over.platform ?? 'darwin',
    known(at, id) {
      const m = readManifest(at, realDisk);
      return m?.sessionId === id ? { title: m.title, startedAt: m.startedAt } : undefined;
    },
    isHeld,
    status: () => state.status,
    finishing: () => state.finishing,
    offered: (place: DeletePlace, id) => state.offered && place !== undefined && id === ID,
    folder: () => state.folder,
    async confirm(facts, place) {
      log.asked.push(facts);
      log.calls.push(`ask ${place}`);
      const a = over.answer ?? true;
      return typeof a === 'function' ? a() : a;
    },
    async trashFile(id) {
      log.calls.push(`trash file ${id}`);
      const f = state.file ?? { ok: true, found: true };
      return typeof f === 'function' ? f() : f;
    },
    async fileThere() {
      log.calls.push('look for the file');
      const t = over.there ?? 'absent';
      return typeof t === 'function' ? t() : t;
    },
    async trashImages(id) {
      log.calls.push(`trash pictures ${id}`);
      if (state.pictures === 'throws') throw new Error('EIO');
      return state.pictures;
    },
    erase(at) {
      log.calls.push('erase');
      if (over.eraseFails === 'before-marker') throw new Error('EACCES');
      eraseSession(at);
      if (over.eraseFails === 'after-marker') {
        writeFileSync(join(at, 'me.pcm'), 'left');
        throw new Error('EBUSY');
      }
    },
    forget: (id) => void log.calls.push(`forget ${id}`),
    notify: (text) => void log.told.push(text),
    changed: () => {},
    log: () => {},
  });
  return { deletion, state };
}

function setUp(over: Setup = {}) {
  const root = tempRoot();
  const dir = recorded(root);
  const log = { calls: [] as string[], told: [] as string[], asked: [] as DeleteFacts[] };
  const made = service(root, over, log);
  return {
    root,
    dir,
    ...log,
    ...made,
    restart: (more: Setup = {}) => service(root, { ...over, ...more }, log),
  };
}

const MOVES = [`trash file ${ID}`, `trash pictures ${ID}`, 'erase', `forget ${ID}`];

test('confirmed, the file and its pictures go to the Trash first, then what was said, and the owner is told', async () => {
  const w = setUp();
  const answer = await w.deletion.request('live', ID);
  expect(answer.outcome).toBe('deleted');
  expect(w.asked).toEqual([{ id: ID, title: 'Revisão do contrato', startedAt: '2026-11-24T15:00:00-03:00' }]);
  expect(w.calls).toEqual(['ask live', ...MOVES]);
  expect(readdirSync(w.dir)).toEqual([DELETED]);
  expect(everything(w.dir)).not.toContain('bom dia');
  expect(w.told).toEqual([answer.text]);
  expect(answer.text).toBe(deletedText('trashed', 'moved', ID));
  expect(w.deletion.view(ID)?.state).toBe('deleted');
});

test('the texts say what goes for good and what goes to the Trash, without mixing them', () => {
  const q = deleteQuestion({ id: ID, title: 'Revisão', startedAt: '2026-11-24T15:00:00-03:00' });
  expect(q.detail).toContain(
    "The audio, and Anotaçaí's own records of what was said and of the voices, are removed for good.",
  );
  expect(q.detail).toContain(
    `The meeting file, with your notes and the transcript, and the folder images/${ID} with everything in it go to the Trash`,
  );
  const done = deletedText('trashed', 'moved', ID);
  expect(done).toContain('removed for good');
  expect(done).not.toMatch(/transcript[^.]*removed for good/);
  expect(deletedText('absent', 'none', ID)).toContain(
    'was not found in the meetings folder, so it is not in the Trash',
  );
  expect(deletedText('trashed', 'linked', ID)).toContain(
    `Its pictures were not moved: images/${ID} in the meetings folder is a link`,
  );
  expect(deletedText('trashed', 'stayed', ID)).toContain(`stay in images/${ID} in the meetings folder`);
  expect(DELETE_WAITING).toContain('If Anotaçaí quits before then, the recording is kept.');
});

test('the confirmation has Cancel first: the default and the cancel answer', () => {
  expect(DELETE_DIALOG).toEqual({ buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0 });
});

test('a second delete of the same recording is refused without asking', async () => {
  const w = setUp();
  expect((await w.deletion.request('live', ID)).outcome).toBe('deleted');
  const calls = w.calls.length;
  expect(await w.deletion.request('recent', ID)).toEqual({ outcome: 'refused', text: DELETE_REFUSED });
  expect(w.calls).toHaveLength(calls);
});

test('the marker alone refuses: a folder with the marker and its manifest still there is never asked about', async () => {
  const w = setUp();
  writeFileSync(join(w.dir, DELETED), '');
  expect(readdirSync(w.dir)).toContain('session.json');
  expect((await w.deletion.request('live', ID)).outcome).toBe('refused');
  expect(w.asked).toEqual([]);
  expect(w.deletion.mayOffer(ID)).toBe(false);
});

test('Cancel changes nothing', async () => {
  const w = setUp({ answer: false });
  const before = everything(w.dir);
  expect(await w.deletion.request('name', ID)).toEqual({ outcome: 'cancelled' });
  expect(w.calls).toEqual(['ask name']);
  expect(everything(w.dir)).toBe(before);
  expect(w.told).toEqual([]);
});

test('an id not of the app form, one held, one no place offers (an older one): refused, nothing asked', async () => {
  for (const bad of ['../sessions', `${ID}/../x`, 'free'])
    expect((await setUp().deletion.request('live', bad)).outcome).toBe('refused');
  const notOffered = setUp({ offered: false });
  expect((await notOffered.deletion.request('recent', ID)).outcome).toBe('refused');
  const held = setUp();
  holdSession(held.dir);
  expect((await held.deletion.request('live', ID)).outcome).toBe('refused');
  expect(held.deletion.mayOffer(ID)).toBe(false);
  for (const w of [notOffered, held]) {
    expect(w.calls).toEqual([]);
    expect(readdirSync(w.dir)).toContain('me.pcm');
  }
});

test('while any recording runs or is paused nothing is offered or asked, also for another recording', async () => {
  for (const state of ['recording', 'paused']) {
    const w = setUp({ status: { state, sessionId: OTHER } });
    expect(w.deletion.mayOffer(ID)).toBe(false);
    expect(await w.deletion.request('recent', ID)).toEqual({ outcome: 'refused', text: DELETE_RUNNING });
    expect(w.calls).toEqual([]);
  }
  const stopping = setUp({ status: { state: 'stopping', sessionId: ID }, finishing: true });
  expect(stopping.deletion.mayOffer(ID)).toBe(true);
});

test('not on Windows or any system but macOS for now: nothing is offered and a request is refused', async () => {
  for (const platform of ['win32', 'linux']) {
    const w = setUp({ platform });
    expect(w.deletion.mayOffer(ID)).toBe(false);
    expect((await w.deletion.request('live', ID)).outcome).toBe('refused');
    expect(w.calls).toEqual([]);
  }
});

test('one that started running while the confirmation was open is refused after the answer', async () => {
  const w = setUp();
  const asked = w.deletion.request('live', ID);
  w.state.status = { state: 'recording', sessionId: ID };
  expect(await asked).toEqual({ outcome: 'refused', text: DELETE_RUNNING });
  expect(w.calls).toEqual(['ask live']);
});

test('one confirmation at a time for the whole app, and a second request for a recording whose move to the Trash is under way is refused', async () => {
  let answer: (yes: boolean) => void = () => {};
  const w = setUp({ answer: () => new Promise((done) => (answer = done)) });
  const first = w.deletion.request('live', ID);
  expect(await w.deletion.request('recent', OTHER)).toEqual({ outcome: 'refused', text: DELETE_BUSY });
  expect(await w.deletion.request('recent', ID)).toEqual({ outcome: 'refused', text: DELETE_BUSY });
  let move: (r: TrashResult) => void = () => {};
  w.state.file = () => new Promise((done) => (move = done));
  answer(true);
  await expect.poll(() => w.calls.includes(`trash file ${ID}`)).toBe(true);
  expect((await w.deletion.request('recent', ID)).outcome).toBe('refused');
  move({ ok: true, found: true });
  expect((await first).outcome).toBe('deleted');
  expect(w.asked).toHaveLength(1);
});

test('the Trash failing on the file leaves everything in place, and says why in one line', async () => {
  const w = setUp({ file: { ok: false, why: 'trash-refused' } });
  const before = everything(w.dir);
  const answer = await w.deletion.request('live', ID);
  expect(answer.outcome).toBe('failed');
  expect(w.calls).toEqual(['ask live', `trash file ${ID}`]);
  expect(everything(w.dir)).toBe(before);
  expect(existsSync(join(w.dir, DELETING))).toBe(false);
  expect(isDeleted(w.dir)).toBe(false);
  expect(answer.text).toMatch(
    /not deleted: .* the system did not take it into the Trash\. Nothing was moved or removed\.$/,
  );
  expect(w.told).toEqual([answer.text]);
  expect(scanSessions(w.root).sessions.map((s) => s.sessionId)).toEqual([ID]);
});

test('a meeting file that is not there is no failure: the rest goes, and the line says it was not found', async () => {
  const w = setUp({ file: { ok: true, found: false }, pictures: 'none' });
  const answer = await w.deletion.request('recent', ID);
  expect(answer.outcome).toBe('deleted');
  expect(answer.text).toBe(deletedText('absent', 'none', ID));
  expect(readdirSync(w.dir)).toEqual([DELETED]);
});

test('a link in place of the pictures folder: not moved, the rest goes, and the line says so', async () => {
  const w = setUp({ pictures: 'linked' });
  const answer = await w.deletion.request('live', ID);
  expect(answer.text).toBe(deletedText('trashed', 'linked', ID));
  expect(readdirSync(w.dir)).toEqual([DELETED]);
});

test('the intent is on disk before the first move, and taken away when that move fails', async () => {
  let seen: unknown = 'not looked';
  const w = setUp();
  w.state.file = async () => {
    seen = readIntent(w.dir);
    return { ok: false, why: 'trash-refused' };
  };
  expect((await w.deletion.request('live', ID)).outcome).toBe('failed');
  expect(seen).toEqual({ meetings: FOLDER, file: 'pending' });
  expect(readIntent(w.dir)).toBeUndefined();
});

describe('a delete cut off after the meeting file went to the Trash', () => {
  test('the pictures fail at the first try: nothing irreversible, the intent stays, a retry in this run finishes and says where the pictures are', async () => {
    const w = setUp({ pictures: 'throws' });
    const first = await w.deletion.request('live', ID);
    expect(first.outcome).toBe('failed');
    expect(first.text).toContain('Its meeting file is in the Trash; the audio and the rest are kept.');
    expect(readdirSync(w.dir)).toContain('me.pcm');
    expect(readIntent(w.dir)).toEqual({ meetings: FOLDER, file: 'trashed' });
    // No scan takes it meanwhile.
    expect(scanSessions(w.root).sessions).toEqual([]);
    expect(w.deletion.mayOffer(ID)).toBe(true);
    w.state.file = { ok: true, found: false }; // it is in the Trash already
    const again = await w.deletion.request('live', ID);
    expect(again.outcome).toBe('deleted');
    // The file went at the first try: the line says so, not that it was not found.
    expect(again.text).toBe(deletedText('trashed', 'stayed', ID));
    expect(readdirSync(w.dir)).toEqual([DELETED]);
  });

  test('the pictures fail, then the app restarts: the launch finishes it', async () => {
    const w = setUp({ pictures: 'throws' });
    expect((await w.deletion.request('live', ID)).outcome).toBe('failed');
    const later = w.restart({ pictures: 'moved', there: 'absent' });
    await later.deletion.finishPending();
    expect(readdirSync(w.dir)).toEqual([DELETED]);
    expect(w.told.at(-1)).toBe(deletedText('trashed', 'moved', ID));
  });

  test('the marker cannot be written: the intent stays, and the launch finishes it, saying the file is in the Trash', async () => {
    const w = setUp({ eraseFails: 'before-marker' });
    const first = await w.deletion.request('live', ID);
    expect(first.outcome).toBe('failed');
    expect(first.text).toContain('Its meeting file, with your notes and the transcript, is in the Trash');
    expect(readIntent(w.dir)?.file).toBe('trashed');
    const later = w.restart({ eraseFails: undefined, there: 'absent' });
    await later.deletion.finishPending();
    expect(readdirSync(w.dir)).toEqual([DELETED]);
    expect(w.told.at(-1)).toBe(deletedText('trashed', 'moved', ID));
  });

  test('killed between the moves (the intent says the file went): the launch finishes it', async () => {
    const w = setUp();
    writeIntent(w.dir, { meetings: FOLDER, file: 'trashed' });
    const later = w.restart({ there: 'absent' });
    await later.deletion.finishPending();
    expect(w.calls).toEqual(['look for the file', ...MOVES]);
    expect(readdirSync(w.dir)).toEqual([DELETED]);
    expect(w.told).toEqual([deletedText('trashed', 'moved', ID)]);
  });

  test('killed before the file moved, and the file is there at launch: the intent goes, everything is kept', async () => {
    const w = setUp();
    const before = everything(w.dir);
    writeIntent(w.dir, { meetings: FOLDER, file: 'pending' });
    const later = w.restart({ there: 'there' });
    await later.deletion.finishPending();
    expect(w.calls).toEqual(['look for the file']);
    expect(existsSync(join(w.dir, DELETING))).toBe(false);
    expect(everything(w.dir)).toBe(before);
    expect(w.told).toEqual([
      'A delete was cut off before its meeting file went to the Trash: the recording is kept, and nothing was removed.',
    ]);
    expect(scanSessions(w.root).sessions.map((s) => s.sessionId)).toEqual([ID]);
  });

  test('the meetings folder cannot tell at launch: the recording is kept, the intent goes, one notice for all', async () => {
    const root = tempRoot();
    const dirs = [recorded(root, ID), recorded(root, OTHER)];
    for (const d of dirs) writeIntent(d, { meetings: FOLDER, file: 'trashed' });
    const log = { calls: [] as string[], told: [] as string[], asked: [] as DeleteFacts[] };
    await service(root, { there: 'unknown' }, log).deletion.finishPending();
    for (const d of dirs) {
      expect(readdirSync(d)).toContain('me.pcm');
      expect(existsSync(join(d, DELETING))).toBe(false);
    }
    expect(log.calls).not.toContain('erase');
    expect(log.told).toHaveLength(1);
    expect(log.told[0]).toContain('could not be finished at this start');
    // A session again for retention and every list.
    expect(scanSessions(root).sessions).toHaveLength(2);
  });

  test('another meetings folder at launch: kept, and told the file is in the Trash', async () => {
    const w = setUp();
    writeIntent(w.dir, { meetings: FOLDER, file: 'trashed' });
    await w.restart({ folder: '/elsewhere' }).deletion.finishPending();
    expect(readdirSync(w.dir)).toContain('me.pcm');
    expect(existsSync(join(w.dir, DELETING))).toBe(false);
    expect(w.calls).toEqual([]);
    expect(w.told.at(-1)).toContain(
      'the meetings folder setting changed: the recording is kept, and its meeting file is in the Trash.',
    );
  });

  test('the launch erases only after a move the app noted: pending or absent, and the file not found, keep everything', async () => {
    for (const file of ['pending', 'absent'] as const) {
      const w = setUp();
      writeIntent(w.dir, { meetings: FOLDER, file });
      await w.restart({ there: 'absent' }).deletion.finishPending();
      expect(w.calls).toEqual(['look for the file']);
      expect(readdirSync(w.dir)).toContain('me.pcm');
      expect(existsSync(join(w.dir, DELETING))).toBe(false);
      expect(w.told).toEqual([
        'A delete was cut off: the recording was not deleted. Its meeting file was not found in the meetings folder and may be in the Trash; its audio and the rest are kept.',
      ]);
    }
  });

  test('an intent that cannot be read is unknown: kept and told, whatever the folder says', async () => {
    for (const text of ['{not json', '{"meetings":"/notes/meetings","file":"done"}', '']) {
      const w = setUp();
      writeFileSync(join(w.dir, DELETING), text);
      await w.restart({ there: 'absent' }).deletion.finishPending();
      expect(w.calls).not.toContain('erase');
      expect(readdirSync(w.dir)).toContain('me.pcm');
      expect(w.told).toHaveLength(1);
    }
  });

  test('a Cancel on a retry keeps the recording: the intent goes, and no later start erases anything', async () => {
    const w = setUp({ pictures: 'throws' });
    expect((await w.deletion.request('live', ID)).outcome).toBe('failed');
    expect(readIntent(w.dir)?.file).toBe('trashed');
    const answered = w.restart({ answer: false, pictures: 'moved' });
    expect(await answered.deletion.request('live', ID)).toEqual({ outcome: 'cancelled' });
    expect(existsSync(join(w.dir, DELETING))).toBe(false);
    expect(w.told.at(-1)).toBe(
      'The recording is kept with its audio and the rest. Its meeting file is in the Trash, where you can put it back.',
    );
    const calls = w.calls.length;
    await w.restart({ there: 'absent' }).deletion.finishPending();
    expect(w.calls.slice(calls)).toEqual([]);
    expect(readdirSync(w.dir)).toContain('me.pcm');
  });

  test('an intent that cannot be taken away after a failed first move is a pending one: it never erases anything', async () => {
    const w = setUp({ removeFails: true, file: { ok: false, why: 'trash-refused' } });
    const answer = await w.deletion.request('live', ID);
    expect(answer.outcome).toBe('failed');
    expect(answer.text).toContain('Nothing was moved or removed.');
    expect(readIntent(w.dir)?.file).toBe('pending');
    await w.restart({ there: 'absent', removeFails: false }).deletion.finishPending();
    expect(w.calls).not.toContain('erase');
    expect(readdirSync(w.dir)).toContain('me.pcm');
  });
});

test('the launch finishes the deletes before recovery and the catch-up, once, whatever the finish did', async () => {
  const order: string[] = [];
  await launchAfterDeletes(
    1,
    async () => void order.push('finish'),
    () => void order.push('steps'),
    () => {},
  );
  await launchAfterDeletes(
    1,
    async () => {
      order.push('finish');
      throw new Error('x');
    },
    () => void order.push('steps'),
    () => {},
  );
  await launchAfterDeletes(
    0,
    async () => void order.push('finish'),
    () => void order.push('steps'),
    () => {},
  );
  expect(order).toEqual(['finish', 'steps', 'finish', 'steps', 'steps']);
});

test('a delete during the finish waits for it, and is done when it ends', async () => {
  const w = setUp({ finishing: true });
  expect(await w.deletion.request('name', ID)).toEqual({ outcome: 'waiting', text: DELETE_WAITING });
  expect(w.told).toEqual([DELETE_WAITING_NOTICE]); // the name question closes: told once
  expect(w.deletion.view(ID)?.state).toBe('waiting');
  expect(w.calls).toEqual(['ask name']);
  await w.deletion.look(); // still writing
  expect(readdirSync(w.dir)).toContain('me.pcm');
  expect((await w.deletion.request('recent', ID)).outcome).toBe('refused');
  w.state.finishing = false;
  await w.deletion.look();
  expect(w.calls).toEqual(['ask name', ...MOVES]);
  expect(readdirSync(w.dir)).toEqual([DELETED]);
  expect(w.deletion.view(ID)?.state).toBe('deleted');
});

test('a waiting delete is looked at again in full: held meanwhile, or the folder setting changed, it is not done', async () => {
  const held = setUp({ finishing: true });
  expect((await held.deletion.request('live', ID)).outcome).toBe('waiting');
  holdSession(held.dir);
  held.state.finishing = false;
  await held.deletion.look();
  expect(held.calls).toEqual(['ask live']);
  expect(held.deletion.view(ID)?.state).toBe('failed');
  expect(readdirSync(held.dir)).toContain('me.pcm');

  const moved = setUp({ finishing: true });
  expect((await moved.deletion.request('live', ID)).outcome).toBe('waiting');
  moved.state.folder = '/another/folder';
  moved.state.finishing = false;
  await moved.deletion.look();
  expect(moved.calls).toEqual(['ask live']);
  expect(moved.told.at(-1)).toContain('the meetings folder setting changed while it waited');

  // A recording that runs again (another one) does not stop a delete that was confirmed and waited.
  const other = setUp({ finishing: true });
  expect((await other.deletion.request('live', ID)).outcome).toBe('waiting');
  other.state.status = { state: 'recording', sessionId: OTHER };
  other.state.finishing = false;
  await other.deletion.look();
  expect(other.calls).toEqual(['ask live', ...MOVES]);
});

test('the held delete is unchanged: what was said goes, the notes and the meeting kept in app data stay', async () => {
  const { discardHeldSession } = await import('../../../../src/core/recording/sessionDir.ts');
  const root = tempRoot();
  const dir = recorded(root);
  holdSession(dir);
  discardHeldSession(dir);
  expect(readdirSync(dir).toSorted()).toEqual(
    ['front.json', 'gaps.jsonl', 'live-notes.json', 'meeting.md', 'session.json'].toSorted(),
  );
  expect(existsSync(join(dir, DELETED))).toBe(false);
});

describe('the confirmation as a sheet of its window', () => {
  const parent = () => {
    const on = new Map<string, () => void>();
    return {
      once: (event: 'hide' | 'closed', listener: () => void) => void on.set(event, listener),
      removeListener: (event: 'hide' | 'closed') => void on.delete(event),
      emit: (event: 'hide' | 'closed') => on.get(event)?.(),
      listening: () => on.size,
    };
  };

  test('only Delete deletes; Cancel, a close of the sheet or anything else does not', async () => {
    const w = parent();
    expect(await askOnWindow(w, async () => 1)).toBe(true);
    expect(await askOnWindow(w, async () => 0)).toBe(false);
    expect(await askOnWindow(w, async () => 7)).toBe(false);
    expect(await askOnWindow(w, async () => Promise.reject(new Error('x')))).toBe(false);
    expect(w.listening()).toBe(0);
  });

  test('its window hides or closes while it is open: answered as Cancel at once, even if the sheet never answers', async () => {
    for (const event of ['hide', 'closed'] as const) {
      const w = parent();
      let signal: AbortSignal | undefined;
      const asked = askOnWindow(w, (s) => {
        signal = s;
        return new Promise<number>(() => {});
      });
      w.emit(event);
      expect(await asked).toBe(false);
      expect(signal?.aborted).toBe(true);
      expect(w.listening()).toBe(0);
    }
  });

  test('a sheet closed by the signal and answering Delete late still counts as Cancel', async () => {
    const w = parent();
    let answer: (n: number) => void = () => {};
    const asked = askOnWindow(w, () => new Promise<number>((done) => (answer = done)));
    w.emit('hide');
    answer(1);
    expect(await asked).toBe(false);
  });

  test('through the service: the mark is cleared and the next question can be asked', async () => {
    const w = setUp({ answer: () => askOnWindow(parent(), async () => 0) });
    expect((await w.deletion.request('live', ID)).outcome).toBe('cancelled');
    const hidden = parent();
    const again = setUp({
      answer: () => {
        const asked = askOnWindow(hidden, () => new Promise<number>(() => {}));
        hidden.emit('hide');
        return asked;
      },
    });
    expect((await again.deletion.request('live', ID)).outcome).toBe('cancelled');
    expect((await again.deletion.request('live', ID)).outcome).toBe('cancelled');
  });
});

test('the pictures line says what holds the folder name: a link, or a file', () => {
  expect(deletedText('trashed', 'not-a-folder', ID)).toContain(
    `images/${ID} in the meetings folder is a file, not a folder`,
  );
  expect(deletedText('trashed', 'linked', ID)).toContain('is a link, which Anotaçaí does not follow');
});

describe('a request while the launch is finishing that recording', () => {
  test('is refused without touching its intent, and no "kept" line is sent', async () => {
    const w = setUp();
    writeIntent(w.dir, { meetings: FOLDER, file: 'trashed' });
    let look: (t: 'absent') => void = () => {};
    const launch = w.restart({ there: () => new Promise((done) => (look = done)) });
    const finishing = launch.deletion.finishPending();
    await expect.poll(() => w.calls.includes('look for the file')).toBe(true);
    expect((await launch.deletion.request('live', ID)).outcome).toBe('refused');
    expect(readIntent(w.dir)?.file).toBe('trashed');
    expect(w.told).toEqual([]);
    look('absent');
    await finishing;
    expect(readdirSync(w.dir)).toEqual([DELETED]);
    expect(w.told).toEqual([deletedText('trashed', 'moved', ID)]);
  });

  test('a Cancel answered while the launch has started on it leaves its intent to the launch', async () => {
    const w = setUp();
    writeIntent(w.dir, { meetings: FOLDER, file: 'trashed' });
    let answer: (yes: boolean) => void = () => {};
    let look: (t: 'absent') => void = () => {};
    const both = w.restart({
      answer: () => new Promise((done) => (answer = done)),
      there: () => new Promise((done) => (look = done)),
    });
    const asked = both.deletion.request('live', ID);
    await expect.poll(() => w.calls.includes('ask live')).toBe(true);
    const finishing = both.deletion.finishPending();
    await expect.poll(() => w.calls.includes('look for the file')).toBe(true);
    answer(false);
    expect(await asked).toEqual({ outcome: 'cancelled' });
    expect(readIntent(w.dir)?.file).toBe('trashed');
    expect(w.told).toEqual([]);
    look('absent');
    await finishing;
    expect(readdirSync(w.dir)).toEqual([DELETED]);
  });
});
