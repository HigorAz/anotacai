import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_NOTES } from '../liveLines.ts';
import { errorCode, realDisk, replaceFile } from '../recording/disk.ts';
import { MeetingFileError } from './errors.ts';
import { fenceReader } from './fences.ts';
import { bodyOffset } from './frontmatter.ts';
import type { WriteFailure, WriteResult } from './safeFolder.ts';
import { ownedSections, safeText, unescapeMarkers } from './sections.ts';

// The owner's typed notes from the live window, in the My notes section of the meeting's file.
//
// My notes is the text under the first `My notes` heading of level 1 or 2, up to the next such heading or owned
// section, outside code blocks: what index.ts reads (ownerNotesOf). Only that text is replaced, through
// MeetingWriter.edit, which re-reads the file before every attempt. A line typed in the notes that would end the
// section (a heading of level 1 or 2) gets a backslash in front, so it reads as the same text in Markdown and
// stays inside My notes; reading takes the backslash off again. Markers and open code blocks are made safe as in
// the owned sections (safeText).
//
// The file and the window may both change. The rule, at every save: what was in My notes at the last save is the
// base. Only the window changed: its text is written. Only the file changed: the window shows the file and nothing
// is written. Both changed: both are kept, the file's text first, a blank line, then the window's; that is written
// and shown, with a notice. Nothing either side wrote is ever dropped.
//
// What is typed is kept in app data first (NOTES_FILE in the session's folder, owner-only), at once, and the copy
// goes only once My notes holds it on disk. A copy that is left (the file could not be written, the app quit) goes
// into the file at the next launch with the kept meetings (live.ts deliverKept), by the same rule, and never twice.
//
// Saves run every AUTOSAVE_MS while the window is open or something is unsaved, and at once on save() (the
// window closes, the app quits) and end(). After end() nothing is written from here: setMyNotes refuses.

export const AUTOSAVE_MS = 2000;
export { MAX_NOTES } from '../liveLines.ts';

/** How many saves the end makes while typing goes on during them. */
const END_SAVES = 5;
/** The window may send text based on one of the last few texts it was given. */
const KEPT_REVISIONS = 16;

const HEADING = 'my notes';

/** Undefined for a line that is not a heading of level 1 or 2 (as index.ts reads them). */
function topHeading(line: string): string | undefined {
  const mark = /^ {0,3}#{1,2}(?=[ \t]|$)/.exec(line.trimEnd());
  return mark ? line.slice(mark[0].length).trim() : undefined;
}

/** Each line of `text` outside code blocks, changed by `change`. */
function outsideCode(text: string, change: (line: string) => string): string {
  const reader = fenceReader();
  return text
    .split('\n')
    .map((line) => (reader.outside(line) ? change(line) : line))
    .join('\n');
}

const escapeHeadings = (text: string): string =>
  outsideCode(text, (line) => line.replace(/^( {0,3})(\\*#{1,2})(?=[ \t]|$)/, '$1\\$2'));
const unescapeHeadings = (text: string): string =>
  outsideCode(text, (line) => line.replace(/^( {0,3})\\(\\*#{1,2})(?=[ \t]|$)/, '$1$2'));

/** The notes as they go into the file, with plain line endings. */
const toFile = (notes: string): string => escapeHeadings(safeText(notes));
const fromFile = (body: string): string => {
  const plain = body.replace(/\r\n?/g, '\n');
  let start = 0;
  let end = plain.length;
  while (start < end && plain[start] === '\n') start++;
  while (end > start && plain[end - 1] === '\n') end--;
  return unescapeMarkers(unescapeHeadings(plain.slice(start, end)));
};

/** The notes as they would read back from the file. */
export const canonicalNotes = (notes: string): string => fromFile(toFile(notes));

type Found = { headFrom: number; headTo: number; bodyTo: number };

/** Where the first My notes section is. Throws MeetingFileError as ownedSpans does. */
function findNotes(text: string): Found | undefined {
  const spans = ownedSections(text).spans();
  const reader = fenceReader();
  let found: Omit<Found, 'bodyTo'> | undefined;
  for (let from = bodyOffset(text); from < text.length; ) {
    const next = text.indexOf('\n', from);
    const to = next === -1 ? text.length : next + 1;
    const line = text.slice(from, to);
    const heading = reader.outside(line) ? topHeading(line) : undefined;
    const owned = spans.some((span) => from >= span.from && from < span.to);
    if (found) {
      if (owned || heading !== undefined) return { ...found, bodyTo: from };
    } else if (!owned && heading?.toLowerCase() === HEADING) found = { headFrom: from, headTo: to };
    from = to;
  }
  return found && { ...found, bodyTo: text.length };
}

/** What My notes holds, as the window shows it; undefined when the file has no My notes heading. */
export function readMyNotes(text: string): string | undefined {
  const found = findNotes(text);
  return found && fromFile(text.slice(found.headTo, found.bodyTo));
}

const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

/**
 * The file with `notes` as its My notes, and nothing else changed. A file without the heading gets one right
 * before the heading of the Transcript section (or the section itself, or at the end of the file). Throws
 * MeetingFileError as ownedSpans does.
 */
export function writeMyNotes(text: string, notes: string): string {
  const found = findNotes(text);
  const eol = eolOf(found ? text.slice(found.headFrom, found.headTo) + text : text);
  const body = toFile(notes);
  const block = body === '' ? eol : `${eol}${body.replace(/\n/g, eol)}${eol}${eol}`;
  if (found) {
    const head = text.slice(found.headFrom, found.headTo);
    const line = head.endsWith('\n') ? head : `${head}${eol}`;
    return text.slice(0, found.headFrom) + line + block + text.slice(found.bodyTo);
  }
  const section = `## My notes${eol}${block}`;
  const transcript = ownedSections(text)
    .spans()
    .find((span) => text.startsWith('<!-- anotacai:transcript -->', span.from));
  if (!transcript) return `${text}${text === '' || text.endsWith('\n') ? '' : eol}${section}`;
  const lineStart = text.lastIndexOf('\n', transcript.from - 2) + 1;
  const above = text.slice(lineStart, transcript.from);
  const at = lineStart < transcript.from && topHeading(above) !== undefined ? lineStart : transcript.from;
  return text.slice(0, at) + section + text.slice(at);
}

export type Notice = 'file-changed' | 'both-kept';
export type Merge = { write: string | undefined; shown: string; notice: Notice | undefined };

/** The rule above. All three are canonical (canonicalNotes). */
export function mergeNotes({ base, file, mine }: { base: string; file: string; mine: string }): Merge {
  if (file === base || file === mine) {
    return { write: mine === file ? undefined : mine, shown: mine, notice: undefined };
  }
  if (mine === base) return { write: undefined, shown: file, notice: 'file-changed' };
  const both = canonicalNotes(`${file}\n\n${mine}`);
  return { write: both, shown: both, notice: 'both-kept' };
}

export type NotesView = {
  /** What the window shows, and the revision of that text: a text the window sends names the one it was based on. */
  text: string;
  revision: number;
  /** over: the recording ended and the notes are in the file; held: it ended held. Both read only. */
  phase: 'live' | 'over' | 'held';
  saved: 'saved' | 'unsaved' | 'failed';
  failure?: WriteFailure;
  notice?: Notice;
  /** The last copy into app data failed: what is unsaved is only in the window. */
  copyFailed?: true;
};

/** The notes kept in app data until My notes holds them: `base` is My notes at the last save. */
export type KeptNotes = { sessionId: string; base: string; text: string };
export const NOTES_FILE = 'live-notes.json';

export function keepNotesIn(dir: string, kept: KeptNotes): void {
  replaceFile(realDisk, join(dir, NOTES_FILE), JSON.stringify(kept));
}

/** Undefined when there is none, or what is there is not kept notes. Throws when it cannot be read. */
export function keptNotesIn(dir: string): KeptNotes | undefined {
  let text: string;
  try {
    text = readFileSync(join(dir, NOTES_FILE), 'utf8');
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return undefined;
    throw e;
  }
  try {
    const { sessionId, base, text: notes } = JSON.parse(text) as Record<string, unknown>;
    return typeof sessionId === 'string' && typeof base === 'string' && typeof notes === 'string'
      ? { sessionId, base, text: notes }
      : undefined;
  } catch {
    return undefined;
  }
}

export function dropNotesIn(dir: string): void {
  rmSync(join(dir, NOTES_FILE), { force: true });
}

/**
 * The file with kept notes in My notes, by the rule above. Notes that are there already (also as the end of
 * both kept) are not written again.
 */
export function mergeKeptNotes(text: string, kept: Pick<KeptNotes, 'base' | 'text'>): string {
  const file = readMyNotes(text) ?? '';
  const mine = canonicalNotes(kept.text);
  if (file === mine || (mine !== '' && file.endsWith(`\n\n${mine}`))) return text;
  const merge = mergeNotes({ base: canonicalNotes(kept.base), file, mine });
  return merge.write === undefined ? text : writeMyNotes(text, merge.write);
}

export type NotesKeeperDeps = {
  /** The session's file changed by `change`, re-read before each attempt (MeetingFiles.edit). */
  edit(change: (text: string) => string): Promise<WriteResult>;
  after(ms: number, then: () => void): () => void;
  /** The view changed: the window is told. */
  changed(view: NotesView): void;
  /** The notes into app data, before they go to the file. May throw. */
  keep?(copy: Pick<KeptNotes, 'base' | 'text'>): void;
  /** My notes holds them: the copy goes. May throw. */
  dropKept?(): void;
  /**
   * The revision of its first text. The live window keeps one count over all recordings, so a text typed for
   * an earlier one is known and refused.
   */
  firstRevision?: number;
};

export type NotesKeeper = {
  view(): NotesView;
  /** What the window has now, based on the text of `revision`. */
  type(revision: number, text: string): void;
  /** The file with these notes in My notes, only while the session is live. Throws MeetingFileError. */
  setMyNotes(text: string, notes: string): string;
  /** While the window is open, the file is looked at every AUTOSAVE_MS even when nothing was typed. */
  watch(on: boolean): void;
  /** Something typed is not in the file yet. */
  pending(): boolean;
  /** Saves now, and looks at the file. */
  save(): Promise<void>;
  /** The last save, then nothing more. held: the recording is held, the notes stay. */
  end(held: boolean): Promise<void>;
};

/** The notes of one recording, from its start to its end. */
export function createNotesKeeper(deps: NotesKeeperDeps): NotesKeeper {
  let phase: NotesView['phase'] = 'live';
  let mine = ''; // what the window has
  const first = deps.firstRevision ?? 0;
  let revision = first;
  const texts = new Map<number, string>([[first, '']]); // what the window was given at each revision
  const accepted = new Map<number, string>(); // the last text it sent for each revision
  // Texts sent for an old revision: what the first of them was based on, merged with, and gave.
  const stale = new Map<number, { base: string; other: string; typed: string; result: string }>();
  let ending = false;
  let base = ''; // My notes at the last save, canonical: what the window was shown at first
  let loaded = false; // the file was read once: before, its notes are what the window opens on, without a notice
  let saved: NotesView['saved'] = 'saved';
  let failure: WriteFailure | undefined;
  let notice: Notice | undefined;
  let watching = false;
  let chain: Promise<void> = Promise.resolve();
  let cancel = (): void => {};

  const view = (): NotesView => ({
    text: mine,
    revision,
    phase,
    saved,
    ...(failure !== undefined && { failure }),
    ...(notice !== undefined && { notice }),
    ...(copyFailed && { copyFailed: true as const }),
  });
  const tell = (): void => deps.changed(view());
  const dirty = (): boolean => canonicalNotes(mine) !== base;
  let copied = false;
  let copyFailed = false;

  function keepCopy(): void {
    try {
      deps.keep?.({ base, text: mine });
      copied = true;
      copyFailed = false;
    } catch {
      copyFailed = true; // the file is still tried
    }
  }

  function dropCopy(): void {
    if (!copied) return;
    try {
      deps.dropKept?.();
      copied = false;
    } catch {
      // delivered once at the next launch, which sees that My notes has them
    }
  }

  function replace(text: string): void {
    mine = text;
    revision++;
    keepCopy();
    texts.set(revision, text);
    for (const map of [texts, accepted, stale]) map.delete(revision - KEPT_REVISIONS);
  }

  function setMyNotes(text: string, notes: string): string {
    if (phase !== 'live') {
      throw new MeetingFileError('session-over', 'The recording is over: its notes are in the file.');
    }
    if (notes.length > MAX_NOTES) {
      throw new MeetingFileError('notes-too-long', `Notes may have up to ${MAX_NOTES} characters.`);
    }
    return writeMyNotes(text, notes);
  }

  async function run(): Promise<void> {
    if (phase !== 'live') return;
    const sent = mine;
    const wanted = canonicalNotes(sent);
    let merge: Merge | undefined;
    const result = await deps.edit((text) => {
      const file = readMyNotes(text) ?? '';
      if (file.length > MAX_NOTES) {
        throw new MeetingFileError('notes-too-long', `My notes has more than ${MAX_NOTES} characters.`);
      }
      merge = mergeNotes({ base, file, mine: wanted });
      return merge.write === undefined ? text : setMyNotes(text, merge.write);
    });
    if (!result.ok || merge === undefined) {
      saved = 'failed';
      failure = result.ok ? 'io' : result.code;
      tell();
      return;
    }
    failure = undefined;
    base = merge.shown;
    if (merge.shown !== wanted) {
      // Typed meanwhile: kept with what the window is to show now.
      replace(
        mine === sent
          ? merge.shown
          : mergeNotes({ base: wanted, file: merge.shown, mine: canonicalNotes(mine) }).shown,
      );
    }
    if (loaded && merge.notice !== undefined) notice = merge.notice;
    loaded = true;
    saved = dirty() ? 'unsaved' : 'saved';
    if (saved === 'unsaved')
      keepCopy(); // the base changed
    else if (copied) {
      // First what the file was given, so a crash before the removal leaves nothing to merge in again.
      keepCopy();
      dropCopy();
    }
    tell();
  }

  function sync(): Promise<void> {
    const done = chain.then(run).catch(() => {});
    chain = done;
    return done;
  }

  function tick(): void {
    cancel = deps.after(AUTOSAVE_MS, () => {
      void (async () => {
        if (phase !== 'live') return;
        if (watching || dirty() || saved === 'failed') await sync();
        if (phase === 'live') tick();
      })();
    });
  }
  tick();

  return {
    view,
    type(at, text) {
      if (phase !== 'live' || at > revision || at < first) return;
      const before = view();
      if (at === revision) {
        mine = text;
        accepted.set(at, text);
        notice = undefined;
        keepCopy();
      } else {
        // Based on a text the window no longer has: kept with the one it has, by the same rule. The next text
        // for the same old revision takes the place of the one before it, if nothing else changed meanwhile.
        const now = canonicalNotes(mine);
        const typed = canonicalNotes(text);
        const last = stale.get(at);
        let entry: { base: string; other: string; typed: string; result: string };
        if (last && last.result === now) entry = { ...last, typed };
        else {
          const seen = last ? last.typed : canonicalNotes(accepted.get(at) ?? texts.get(at) ?? '');
          entry = { base: seen, other: now, typed, result: now };
        }
        const merge = mergeNotes({ base: entry.base, file: entry.other, mine: typed });
        stale.set(at, { ...entry, result: merge.shown });
        if (merge.shown !== now) replace(merge.shown);
        if (merge.notice === 'both-kept') notice = merge.notice;
      }
      if (saved !== 'failed') saved = dirty() ? 'unsaved' : 'saved';
      const after = view();
      if (
        after.saved !== before.saved ||
        after.revision !== before.revision ||
        after.notice !== before.notice
      )
        tell();
    },
    setMyNotes,
    watch(on) {
      watching = on;
    },
    pending: () => phase === 'live' && (dirty() || saved === 'failed'),
    save: sync,
    async end(held) {
      if (phase !== 'live' || ending) return;
      ending = true;
      // Typing goes on being taken until the last save leaves nothing unsaved, or fails.
      for (let i = 0; i < END_SAVES; i++) {
        await sync();
        if (saved !== 'unsaved') break;
      }
      phase = held ? 'held' : 'over';
      cancel();
      tell();
    },
  };
}
