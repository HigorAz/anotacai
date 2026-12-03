import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { ownerNotesOf } from '../../../../src/core/meetingFile/index.ts';
import { createMeetingFiles, type MeetingFilesDeps } from '../../../../src/core/meetingFile/live.ts';
import {
  AUTOSAVE_MS,
  createNotesKeeper,
  MAX_NOTES,
  mergeNotes,
  type NotesView,
  readMyNotes,
  writeMyNotes,
} from '../../../../src/core/meetingFile/notes.ts';
import { readOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import { MeetingWriter } from '../../../../src/core/meetingFile/writer.ts';
import { createSessionDir, holdSession } from '../../../../src/core/recording/sessionDir.ts';
import type { MeetingFront } from '../../../../src/shared/types.ts';

const ID = '20261124-150000-a1b2c3';
const FRONT: MeetingFront = {
  id: ID,
  title: 'Client Cadence',
  start: '2026-11-24T15:00:00-03:00',
  source: 'adhoc',
  attendees: [],
  languages: [],
  speakers: [],
  summary: 'pending',
};

/** A file the owner edited on Windows: CRLF, headings of their own around and inside My notes. */
const EDITED = [
  '---',
  `id: ${ID}`,
  'title: Client Cadence',
  'start: 2026-11-24T15:00:00-03:00',
  'source: adhoc',
  'attendees: []',
  'languages: []',
  'speakers: []',
  'summary: pending',
  '---',
  '# Agenda of mine',
  'first point',
  '',
  '## Summary',
  '<!-- anotacai:summary -->',
  'We agreed.',
  '<!-- /anotacai:summary -->',
  '',
  '## Action items',
  '<!-- anotacai:action-items -->',
  '- [ ] Send the plan (Ana Souza)',
  '<!-- /anotacai:action-items -->',
  '',
  '## My notes',
  '',
  'old notes',
  '### a part of my notes',
  '',
  '## Decisions',
  'we keep this one',
  '',
  '## Transcript',
  '<!-- anotacai:transcript -->',
  '[15:00:12] Me: bom dia',
  '<!-- /anotacai:transcript -->',
  '',
].join('\r\n');

const FRESH = serializeMeeting(FRONT, {});

/** What is around the body of My notes: everything that is not its own. */
function around(text: string): { before: string; after: string } {
  const head = text.indexOf('## My notes\r\n') + '## My notes\r\n'.length;
  return { before: text.slice(0, head), after: text.slice(text.indexOf('## Decisions')) };
}

/** Writes that were asked for and are not done yet: time moves on only once they are. */
const inFlight = new Set<Promise<unknown>>();
function tracked<T>(work: Promise<T>): Promise<T> {
  inFlight.add(work);
  void work.finally(() => inFlight.delete(work));
  return work;
}
const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(): Promise<void> {
  await tick();
  while (inFlight.size > 0) {
    await Promise.allSettled([...inFlight]);
    await tick();
  }
}

/** A clock of its own: `after` runs only when the test moves time. */
function fakeTime() {
  let now = 0;
  const timers: { at: number; then: () => void; off: boolean }[] = [];
  return {
    after(ms: number, then: () => void) {
      const timer = { at: now + ms, then, off: false };
      timers.push(timer);
      return () => {
        timer.off = true;
      };
    },
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = timers.filter((t) => !t.off && t.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        next.off = true;
        now = next.at;
        next.then();
        await settle();
      }
      now = until;
    },
  };
}

function folderWith(text: string) {
  const folder = mkdtempSync(join(tmpdir(), 'anotacai-notes-'));
  const path = join(folder, '2026-11-24 1500 Client Cadence.md');
  writeFileSync(path, text);
  return { folder, path, read: () => readFileSync(path, 'utf8') };
}

function keeperOn(folder: string) {
  const time = fakeTime();
  const writer = new MeetingWriter(folder);
  const views: NotesView[] = [];
  const keeper = createNotesKeeper({
    edit: (change) => tracked(writer.edit(ID, change)),
    after: time.after,
    changed: (v) => views.push(v),
  });
  return { keeper, time, views };
}

test('notes autosave does not touch other sections', async () => {
  const file = folderWith(EDITED);
  const { keeper, time } = keeperOn(file.folder);
  keeper.watch(true);
  await time.advance(AUTOSAVE_MS); // the window opens on what the file has
  expect(keeper.view().text).toBe('old notes\n### a part of my notes');
  keeper.type(keeper.view().revision, 'old notes\n### a part of my notes\nnew line typed live');
  await time.advance(AUTOSAVE_MS);
  const text = file.read();
  expect(around(text)).toEqual(around(EDITED));
  expect(text).toContain(
    '## My notes\r\n\r\nold notes\r\n### a part of my notes\r\nnew line typed live\r\n\r\n## Decisions',
  );
  expect(text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  expect(readOwnedSection(text, 'Summary')).toBe('We agreed.');
  expect(readOwnedSection(text, 'Action items')).toBe('- [ ] Send the plan (Ana Souza)');
  expect(readOwnedSection(text, 'Transcript')).toBe('[15:00:12] Me: bom dia');
  expect(keeper.view().saved).toBe('saved');
});

test('after the session ends setMyNotes refuses', async () => {
  const file = folderWith(FRESH);
  const { keeper, time } = keeperOn(file.folder);
  expect(readMyNotes(keeper.setMyNotes(EDITED, 'while live'))).toBe('while live');
  keeper.type(0, 'typed before the end');
  await keeper.end(false);
  expect(() => keeper.setMyNotes(EDITED, 'after the end')).toThrow(
    expect.objectContaining({ code: 'session-over' }),
  );
  const ended = file.read();
  expect(readMyNotes(ended)).toBe('typed before the end'); // the last of it went in first
  keeper.type(keeper.view().revision, 'typed after the end');
  await keeper.save();
  await time.advance(AUTOSAVE_MS * 3);
  expect(file.read()).toBe(ended);
  expect(keeper.view()).toMatchObject({ phase: 'over', text: 'typed before the end' });
});

test('quit with unsaved notes saves them first', async () => {
  const file = folderWith(FRESH);
  const { keeper } = keeperOn(file.folder);
  keeper.type(0, 'typed one second before the quit');
  expect(keeper.pending()).toBe(true);
  await keeper.save(); // what the quit waits for, without waiting for the next tick
  expect(keeper.pending()).toBe(false);
  expect(readMyNotes(file.read())).toBe('typed one second before the quit');
});

test('autosave writes every 2 s, not before, and not when nothing changed', async () => {
  expect(AUTOSAVE_MS).toBe(2000);
  const file = folderWith(FRESH);
  const { keeper, time } = keeperOn(file.folder);
  keeper.type(0, 'first');
  await time.advance(AUTOSAVE_MS - 1);
  expect(readMyNotes(file.read())).toBe('');
  await time.advance(1);
  expect(readMyNotes(file.read())).toBe('first');
  const stamp = statSync(file.path, { bigint: true }).mtimeNs;
  await time.advance(AUTOSAVE_MS * 2);
  expect(statSync(file.path, { bigint: true }).mtimeNs).toBe(stamp);
});

test('an edit in the file while nothing was typed is shown in the window, and nothing is written', async () => {
  const file = folderWith(FRESH);
  const { keeper, time, views } = keeperOn(file.folder);
  keeper.type(0, 'from the window');
  await time.advance(AUTOSAVE_MS);
  keeper.watch(true);
  const edited = file.read().replace('from the window', 'from the window, fixed in the editor');
  writeFileSync(file.path, edited);
  await time.advance(AUTOSAVE_MS);
  expect(file.read()).toBe(edited);
  expect(keeper.view()).toMatchObject({
    text: 'from the window, fixed in the editor',
    notice: 'file-changed',
  });
  expect(views.at(-1)?.revision).toBeGreaterThan(0);
});

test('an edit in the file while the owner also typed keeps both: the file first, then the window', async () => {
  const file = folderWith(FRESH);
  const { keeper, time } = keeperOn(file.folder);
  keeper.type(0, 'base');
  await time.advance(AUTOSAVE_MS);
  writeFileSync(file.path, file.read().replace('\nbase\n', '\nbase, edited in the file\n'));
  keeper.type(keeper.view().revision, 'base, typed in the window');
  await time.advance(AUTOSAVE_MS);
  const both = 'base, edited in the file\n\nbase, typed in the window';
  expect(readMyNotes(file.read())).toBe(both);
  expect(keeper.view()).toMatchObject({ text: both, notice: 'both-kept', saved: 'saved' });
});

test('typing based on an older revision of the window is kept with what replaced it', async () => {
  const file = folderWith(EDITED);
  const { keeper, time } = keeperOn(file.folder);
  keeper.watch(true);
  await time.advance(AUTOSAVE_MS);
  const old = keeper.view().revision;
  writeFileSync(file.path, file.read().replace('old notes', 'changed in the file'));
  await time.advance(AUTOSAVE_MS);
  expect(keeper.view().revision).toBeGreaterThan(old);
  // A key pressed in the window before it heard of the change.
  keeper.type(old, 'old notes\n### a part of my notes\nmore');
  await time.advance(AUTOSAVE_MS);
  const notes = readMyNotes(file.read()) ?? '';
  expect(notes).toContain('changed in the file');
  expect(notes).toContain('more');
});

test('the merge rule: whose text changed since the last save decides', () => {
  expect(mergeNotes({ base: 'a', file: 'a', mine: 'b' })).toEqual({
    write: 'b',
    shown: 'b',
    notice: undefined,
  });
  expect(mergeNotes({ base: 'a', file: 'c', mine: 'a' })).toEqual({
    write: undefined,
    shown: 'c',
    notice: 'file-changed',
  });
  expect(mergeNotes({ base: 'a', file: 'c', mine: 'c' })).toEqual({
    write: undefined,
    shown: 'c',
    notice: undefined,
  });
  expect(mergeNotes({ base: 'a', file: 'c', mine: 'b' })).toEqual({
    write: 'c\n\nb',
    shown: 'c\n\nb',
    notice: 'both-kept',
  });
  expect(mergeNotes({ base: 'a', file: 'a', mine: 'a' })).toEqual({
    write: undefined,
    shown: 'a',
    notice: undefined,
  });
});

test('headings typed in the notes stay inside My notes and read back as typed', () => {
  const typed = '# big\n## second\n   ## indented\n\\## escaped already\n### third\n```\n## in code\n```';
  const text = writeMyNotes(serializeMeeting(FRONT, {}), typed);
  expect(text.match(/^ {0,3}#{1,2}(?=[ \t]|$).*$/gm)).toEqual([
    '## Summary',
    '## Action items',
    '## My notes',
    '## in code',
    '## Transcript',
  ]);
  expect(readMyNotes(text)).toBe(typed);
  expect(readMyNotes(writeMyNotes(text, typed))).toBe(typed);
});

test('markers and an open code block typed in the notes cannot reach the owned sections', () => {
  const typed = 'a\n<!-- /anotacai:transcript -->\n<!-- anotacai:summary -->\n```\nleft open';
  const text = writeMyNotes(serializeMeeting(FRONT, { Transcript: '[15:00:12] Me: bom dia' }), typed);
  expect(readOwnedSection(text, 'Transcript')).toBe('[15:00:12] Me: bom dia');
  expect(readOwnedSection(text, 'Summary')).toBe('');
  expect(readMyNotes(text)).toBe(`${typed}\n\`\`\``);
});

test('the notes read back as the index of the meetings reads them', () => {
  const typed = 'first line\n\n- a point\n### a part';
  const text = writeMyNotes(EDITED, typed);
  expect(ownerNotesOf(text)).toBe(`${typed}`);
  expect(readMyNotes(text)).toBe(typed);
});

test('empty notes leave the heading with one blank line, as a new file has it', () => {
  const fresh = serializeMeeting(FRONT, {});
  expect(writeMyNotes(writeMyNotes(fresh, 'x'), '')).toBe(fresh);
  expect(writeMyNotes(fresh, '')).toBe(fresh);
});

test('a file without the My notes heading gets one right before the Transcript heading', () => {
  const without = EDITED.replace('## My notes\r\n\r\nold notes\r\n### a part of my notes\r\n\r\n', '');
  expect(readMyNotes(without)).toBeUndefined();
  const text = writeMyNotes(without, 'kept');
  expect(text).toBe(without.replace('## Transcript\r\n', '## My notes\r\n\r\nkept\r\n\r\n## Transcript\r\n'));
  expect(readMyNotes(text)).toBe('kept');
});

test('setMyNotes refuses notes over the limit', async () => {
  const file = folderWith(EDITED);
  const { keeper } = keeperOn(file.folder);
  expect(MAX_NOTES).toBe(200_000);
  expect(() => keeper.setMyNotes(EDITED, 'x'.repeat(MAX_NOTES + 1))).toThrow(
    expect.objectContaining({ code: 'notes-too-long' }),
  );
  expect(readMyNotes(keeper.setMyNotes(EDITED, 'x'.repeat(MAX_NOTES)))).toHaveLength(MAX_NOTES);
});

test('a file that cannot be written leaves the notes unsaved and says why', async () => {
  const file = folderWith(EDITED.replace('<!-- /anotacai:transcript -->', ''));
  const { keeper, time } = keeperOn(file.folder);
  keeper.type(0, 'not lost');
  await time.advance(AUTOSAVE_MS);
  expect(keeper.view()).toMatchObject({ saved: 'failed', failure: 'marker-missing', text: 'not lost' });
  expect(keeper.pending()).toBe(true);
});

test('a held session: the notes typed stay in My notes while its transcript goes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-notes-held-'));
  const folder = join(root, 'meetings');
  const session = {
    sessionId: ID,
    startedAt: FRONT.start,
    title: 'Client Cadence',
    source: 'adhoc' as const,
    finished: false,
    transcribed: false,
  };
  const dir = createSessionDir(join(root, 'sessions'), { ...session, dir: '' });
  const time = fakeTime();
  let held = false;
  const deps: MeetingFilesDeps = {
    folder: () => ({ path: folder, isDefault: true }),
    journal: () => [{ channel: 'me', start: 1, end: 2, text: 'bom dia' }],
    session: () => undefined,
    event: () => undefined,
    vocabulary: () => [],
    summaries: () => 'ask',
    timeZone: () => 'America/Sao_Paulo',
    isHeld: () => held,
    keep() {},
    kept: () => undefined,
    dropKept() {},
    saveFront() {},
    savedFront: () => undefined,
    deliveryNote: () => undefined,
    noteDelivery() {},
    now: () => 0,
    warn() {},
    after: time.after,
  };
  const files = createMeetingFiles(deps);
  files.started({ ...session, dir });
  await time.advance(5000);
  await files.settled();
  const keeper = createNotesKeeper({
    edit: (change) => tracked(files.edit(ID, change)),
    after: time.after,
    changed() {},
  });
  keeper.type(0, 'my own note');
  await time.advance(AUTOSAVE_MS);
  holdSession(dir);
  held = true;
  files.ended(ID, true);
  await keeper.end(true);
  await files.settled();
  const [name] = readdirSync(folder);
  const text = readFileSync(join(folder, name ?? ''), 'utf8');
  expect(readOwnedSection(text, 'Transcript')).toBe('');
  expect(readMyNotes(text)).toBe('my own note');
  expect(keeper.view().phase).toBe('held');
});

/** A keeper on a file in memory whose writes can be held at a gate. */
function gatedKeeper(options: { firstRevision?: number } = {}) {
  let file = FRESH;
  let gate: Promise<void> | undefined;
  const copies: ({ base: string; text: string } | 'dropped')[] = [];
  const keeper = createNotesKeeper({
    async edit(change) {
      if (gate) await gate;
      file = change(file);
      return { ok: true, path: 'f.md', changed: true };
    },
    after: () => () => {},
    changed() {},
    keep: (copy) => copies.push({ ...copy }),
    dropKept: () => copies.push('dropped'),
    ...options,
  });
  let open = (): void => {};
  return {
    keeper,
    copies,
    notes: () => readMyNotes(file),
    edited: (notes: string) => {
      file = writeMyNotes(file, notes);
    },
    hold() {
      gate = new Promise<void>((r) => {
        open = r;
      });
    },
    release() {
      gate = undefined;
      open();
    },
  };
}

test('keystrokes based on an old revision give one copy of what they typed, however many come', async () => {
  const g = gatedKeeper();
  g.keeper.type(0, 'hello');
  await g.keeper.save();
  g.edited('hello\nfrom file');
  await g.keeper.save(); // the window is to show the file now
  const old = g.keeper.view().revision - 1;
  g.keeper.type(old, 'hello w');
  g.keeper.type(old, 'hello wo');
  g.keeper.type(old, 'hello wor');
  await g.keeper.save();
  expect(g.notes()).toBe('hello\nfrom file\n\nhello wor');
  expect(g.keeper.view().text).toBe('hello\nfrom file\n\nhello wor');
});

test('typing during the final save goes in too, and the end waits until nothing is unsaved', async () => {
  const g = gatedKeeper();
  g.keeper.type(0, 'a');
  g.hold();
  const ending = g.keeper.end(false);
  await Promise.resolve();
  g.keeper.type(g.keeper.view().revision, 'a and the last words');
  g.release();
  await ending;
  expect(g.notes()).toBe('a and the last words');
  expect(g.keeper.view()).toMatchObject({ phase: 'over', saved: 'saved' });
});

test('a crash right after a save keeps in app data what was typed during it', async () => {
  const g = gatedKeeper();
  g.keeper.type(0, 'first');
  g.hold();
  const saving = g.keeper.save();
  await Promise.resolve();
  g.keeper.type(g.keeper.view().revision, 'first and more');
  g.release();
  await saving;
  // The app dies here: the copy holds what the file does not.
  expect(g.notes()).toBe('first');
  expect(g.copies.at(-1)).toEqual({ base: 'first', text: 'first and more' });
});

test('after a save the copy says what the file was given before it goes', async () => {
  const g = gatedKeeper();
  g.keeper.type(0, 'A');
  await g.keeper.save();
  // Rewritten with the file's text first, so a crash before the removal leaves nothing to merge in again.
  expect(g.copies.slice(-2)).toEqual([{ base: 'A', text: 'A' }, 'dropped']);
});

test('text typed for another recording is refused', async () => {
  const g = gatedKeeper({ firstRevision: 7 });
  expect(g.keeper.view().revision).toBe(7);
  g.keeper.type(3, 'notes of the meeting before');
  await g.keeper.save();
  expect(g.notes()).toBe('');
  expect(g.keeper.view().text).toBe('');
});
