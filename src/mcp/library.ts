import { lstat, readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import MiniSearch from 'minisearch';
import { type AgendaFile, parseAgenda } from '../core/claude/agendaFile.ts';
import { readBriefId } from '../core/claude/brief.ts';
import { giveWay } from '../core/giveWay.ts';
import { sameId, storedId } from '../core/meetingFile/frontLimits.ts';
import { bodyOffset } from '../core/meetingFile/frontmatter.ts';
import { buildIndex, type MeetingText, readMeeting, readTextFile } from '../core/meetingFile/index.ts';
import { transcriptChunks } from '../core/meetingFile/transcriptChunks.ts';
import type { ActionItem, MeetingIndex } from '../shared/types.ts';
import { MAX_SAID } from './said.ts';
import { askedOf, matches, termsOf, wordsOf } from './words.ts';

// The notes folder as the tools see it. Nothing is written, and no link is followed below the folder.

export type Meeting = MeetingIndex['meetings'][number];
/** `unusable` counts files; `more` tells that there are more files than are read. */
export type Listing = { meetings: Meeting[]; unusable: number; more: boolean };
/** What is wrong, in one sentence that names no path and no text of a file. */
export class LibraryError extends Error {}

/** Whether there is time left. Asked before each file is read. */
export type Budget = () => boolean;

/**
 * Paths of notes by why they are not in the search: no time, no room, or they cannot be read. `unsaid` are notes in
 * the search whose transcript is not, for want of room.
 */
export type Missing = { late: Set<string>; full: Set<string>; unread: Set<string>; unsaid: Set<string> };

const PARALLEL = 8;
/** Larger files are read one at a time, and what they hold is looked at on its own. */
const LARGE = 256 * 1024;
const MAX_BRIEFS = 5000;
/** A file with more lines would take too long to look at. */
const MAX_LINES = 300_000;
/** Action items that are kept of one note, and of all. */
export const MAX_ITEMS = 2000;
const MAX_ALL_ITEMS = 50_000;

/** Characters of one section, and of a title, that plain words are looked for in. */
const MAX_SECTION = 50_000;
const MAX_TITLE = 500;
/** Bytes that the words of all notes may take, and what one word of a note and one that no other has take (measured). */
const MAX_MEMORY = 150_000_000;
const WORD_BYTES = 50;
const NEW_WORD_BYTES = 650;
/** A note that is forgotten leaves words behind. When this part of the room may be lost to them, all is read again. */
const LOST = 0.1;
/**
 * The part of the room that transcripts do not take when all is read (the first time, or again): it is for the
 * meetings that come after, so that their transcripts are searched without reading all again for each of them.
 */
const RESERVE = 0.1;

type Known = {
  stamp: string;
  /** Bytes of its words. Undefined when there was no room for them. */
  size: number | undefined;
  /** There was room for the other words, but not for those of its transcript. */
  unsaid: boolean;
  /** Bytes its transcript takes, or would take when it is unsaid. 0 without one. */
  said: number;
  /** Bytes it would need to be kept whole: its transcript when it is unsaid, all of it when it got no room. */
  need: number;
  /** Undefined when they cannot be read. */
  items: ActionItem[] | undefined;
  moreItems: number;
  /** There was no room for its action items. */
  itemsLeft: boolean;
};
/** `inTitle` counts words of the query. */
export type Hit = { path: string; inTitle: number; score: number; fields: string[] };

const newSearch = (): MiniSearch =>
  new MiniSearch({
    idField: 'path',
    fields: ['title', 'summary', 'notes', 'transcript'],
    // Each field is its words, one on a line.
    tokenize: (text) => (text === '' ? [] : text.split('\n')),
    processTerm: (term) => term,
    logger: () => {},
  });

/** Which words were seen, by a number of 24 bits that stands for each. Two that share one are rare. */
class Words {
  readonly #bits = new Uint32Array(2 ** 19);

  /** The number that stands for a word. */
  static key(word: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 0x01000193);
    return (hash ^ (hash >>> 15)) & 0xffffff;
  }

  has(key: number): boolean {
    return ((this.#bits[key >>> 5] ?? 0) & (1 << (key & 31))) !== 0;
  }

  add(key: number): void {
    this.#bits[key >>> 5] = (this.#bits[key >>> 5] ?? 0) | (1 << (key & 31));
  }
}

export class Library {
  readonly folder: string;
  #search = newSearch();
  #words = new Words();
  readonly #known = new Map<string, Known>();
  /** Stamps of notes that could not be read. They are looked at again when they change. */
  readonly #unread = new Map<string, string>();
  readonly #maxMemory: number;
  readonly #onRead: () => void;
  /** Bytes of the words of all notes, and of those of them that were forgotten. */
  #size = 0;
  #lost = 0;
  /** Bytes of the transcripts that are kept. */
  #saidTotal = 0;
  /** All is being read, the first time or again: transcripts leave RESERVE of the room. */
  #rebuilding = true;
  /** Bytes of the other words of the notes read since then, and how many: room is kept for those still to come. */
  #baseSum = 0;
  #baseCount = 0;
  /**
   * What the other words (title, summary, notes) of each note took when it was last read, kept when all is read
   * again: room for those of the older notes is left by the transcripts of the newer ones.
   */
  readonly #baseCosts = new Map<string, number>();
  #items = 0;
  #large: Promise<unknown> = Promise.resolve();
  readonly #briefs = new Map<string, { stamp: string; key: string | undefined }>();

  /** The recording sessions of the app, whose held ones are left out (heldIn). */
  readonly #sessions: string | undefined;

  constructor(folder: string, maxMemory = MAX_MEMORY, onRead: () => void = () => {}, sessions?: string) {
    this.folder = resolve(folder);
    this.#maxMemory = maxMemory;
    this.#onRead = onRead;
    this.#sessions = sessions;
  }

  /** Bytes that the words of the notes in the search take, by the measure the room is kept by. */
  get used(): number {
    return this.#size + this.#lost;
  }

  /** With `/` on every system. */
  relative(path: string): string {
    return relative(this.folder, path).split(sep).join('/');
  }

  async list(): Promise<Listing> {
    const index = await buildIndex(this.folder);
    const { skipped } = index;
    // A sessions folder that cannot be looked at (none, or a server started without the right to read it) holds
    // nothing back: a held meeting's file has no transcript in any case.
    const sessions = this.#sessions;
    const there =
      sessions !== undefined &&
      (await lstat(sessions).then(
        (i) => i.isDirectory(),
        () => false,
      ));
    const held = there ? await Promise.all(index.meetings.map((m) => heldIn(sessions, m.id))) : [];
    const meetings = index.meetings.filter((_, i) => held[i] !== true);
    const unusable = skipped.filter(({ path }) => path !== this.folder).length;
    const ofFolder = unusable < skipped.length;
    // With notes it can only mean that there are too many of them.
    if (ofFolder && meetings.length + unusable === 0) {
      throw new LibraryError('The notes folder is missing or cannot be read.');
    }
    return { meetings, unusable, more: ofFolder };
  }

  /** Undefined when the file is gone, cannot be read or is of another meeting by now. */
  async read(meeting: Meeting, transcript = false): Promise<MeetingText | undefined> {
    const info = await lstat(meeting.path).catch(() => undefined);
    if (info === undefined) return undefined;
    const read = async (): Promise<MeetingText | undefined> => {
      this.#onRead();
      const options = { transcript, inside: this.folder, maxItems: MAX_ITEMS, maxLines: MAX_LINES };
      const result = await readMeeting(meeting.path, options);
      return result.ok && sameId(result.meeting.front.id, meeting.id) ? result.meeting : undefined;
    };
    if (info.size < LARGE) return read();
    const mine = this.#large.then(read);
    this.#large = mine.then(giveWay, giveWay); // whatever else there is to do goes first
    return mine;
  }

  /** Reads what changed, the first ones first, and tells what is missing. */
  async refresh(meetings: Meeting[], budget: Budget, again = false): Promise<Missing> {
    const now = new Set(meetings.map(({ path }) => path));
    for (const path of this.#known.keys()) if (!now.has(path)) this.#forget(path);
    for (const path of this.#unread.keys()) if (!now.has(path)) this.#unread.delete(path);
    for (const path of this.#baseCosts.keys()) if (!now.has(path)) this.#baseCosts.delete(path);
    const stamps = await Promise.all(meetings.map(({ path }) => stampOf(path)));
    if (this.#shouldStartOver(meetings, stamps)) this.#startOver();
    const isFull = (known: Known | undefined): boolean => known !== undefined && known.size === undefined;
    const missing: Missing = { late: new Set(), full: new Set(), unread: new Set(), unsaid: new Set() };
    const changed: { meeting: Meeting; stamp: string; at: number }[] = [];
    // For each note, what the other words of the older ones took when they were last read, and how many are not known.
    const olderKnown = new Array<number>(meetings.length + 1).fill(0);
    const olderUnknown = new Array<number>(meetings.length + 1).fill(0);
    for (let i = meetings.length - 1; i >= 0; i--) {
      const cost = this.#baseCosts.get(meetings[i + 1]?.path ?? '');
      const older = i + 1 < meetings.length;
      olderKnown[i] = (olderKnown[i + 1] ?? 0) + (older && cost !== undefined ? cost : 0);
      olderUnknown[i] = (olderUnknown[i + 1] ?? 0) + (older && cost === undefined ? 1 : 0);
    }
    for (const [i, meeting] of meetings.entries()) {
      const stamp = stamps[i];
      const known = this.#known.get(meeting.path);
      if (stamp === undefined || this.#unread.get(meeting.path) === stamp) missing.unread.add(meeting.path);
      else if (known?.stamp !== stamp) changed.push({ meeting, stamp, at: i });
      else if (known.itemsLeft && this.#items + MAX_ITEMS <= MAX_ALL_ITEMS)
        changed.push({ meeting, stamp, at: i });
    }
    // Read together and kept in order, so that the first ones have the room there is.
    for (let i = 0; i < changed.length; i += PARALLEL) {
      const group = changed.slice(i, i + PARALLEL).map(({ meeting, stamp, at }) => {
        const inTime = budget();
        if (!inTime) missing.late.add(meeting.path);
        return { meeting, stamp, at, inTime, text: inTime ? this.read(meeting, true) : undefined };
      });
      for (const { meeting, stamp, at, inTime, text } of group) {
        const read = await text;
        this.#forget(meeting.path);
        if (read) {
          await giveWay(); // what is kept of one note is some milliseconds of work: other work goes between
          this.#keep(meeting, stamp, read, meetings, {
            known: olderKnown[at] ?? 0,
            unknown: olderUnknown[at] ?? 0,
          });
        } else if (inTime) {
          this.#unread.set(meeting.path, stamp);
          missing.unread.add(meeting.path);
        }
      }
    }
    for (const path of now) {
      const known = this.#known.get(path);
      if (isFull(known)) missing.full.add(path);
      else if (known?.unsaid) missing.unsaid.add(path);
    }
    if (missing.late.size === 0) this.#rebuilding = false;
    // A note that was just read may be the one: then once more, at once, so that it is searched now.
    if (!again && this.#misplaced(meetings.map(({ path }) => this.#known.get(path)))) {
      this.#startOver();
      return this.refresh(meetings, budget, true);
    }
    return missing;
  }

  /** When too much is taken by what is gone, or when a new note would get no room although older ones have it. */
  #shouldStartOver(meetings: Meeting[], stamps: (string | undefined)[]): boolean {
    const states = meetings.map(({ path }) => this.#known.get(path));
    const full = states.some((known) => known !== undefined && known.size === undefined);
    if (full && this.#lost >= this.#maxMemory * LOST) return true;
    // A newer note without its transcript, where the transcripts of older ones would make room for it.
    if (this.#misplaced(states)) return true;
    // For the other words only: transcripts can always give way to them.
    if (!full && this.#size - this.#saidTotal < this.#maxMemory * (1 - LOST)) return false;
    const oldest = states.findLastIndex((known) => known?.size !== undefined);
    const seen = ({ path }: Meeting): string | undefined =>
      this.#known.get(path)?.stamp ?? this.#unread.get(path);
    return meetings.some(
      (meeting, i) => i < oldest && stamps[i] !== undefined && seen(meeting) !== stamps[i],
    );
  }

  #startOver(): void {
    this.#search = newSearch();
    this.#words = new Words();
    this.#known.clear();
    this.#size = 0;
    this.#lost = 0;
    this.#saidTotal = 0;
    this.#rebuilding = true;
    this.#baseSum = 0;
    this.#baseCount = 0;
    this.#items = 0;
  }

  /**
   * Whether a note is without its transcript while older notes keep transcripts that take as much room as it needs.
   * All that is read again then gives the newest notes their transcripts first. Since that leaves RESERVE free for
   * the meetings that come after, it happens again only when they have used it, not for each one.
   */
  #misplaced(states: (Known | undefined)[]): boolean {
    // The other words of any note come before any transcript: a note with no room at all while transcripts are kept.
    if (this.#saidTotal > 0 && states.some((known) => known !== undefined && known.size === undefined))
      return true;
    let older = 0;
    for (let i = states.length - 1; i >= 0; i--) {
      const known = states[i];
      if (known === undefined) continue;
      if (known.need > 0 && known.need <= older) return true;
      if (known.size !== undefined && !known.unsaid) older += known.said;
    }
    return false;
  }

  /** `older`: what the other words of the older notes took when they were last read, and how many are not known. */
  #keep(
    meeting: Meeting,
    stamp: string,
    text: MeetingText,
    meetings: Meeting[],
    older: { known: number; unknown: number },
  ): void {
    const fields = {
      title: termsOf(wordsOf(text.front.title.slice(0, MAX_TITLE))),
      summary: termsOf(wordsOf(text.summary.slice(0, MAX_SECTION))),
      notes: termsOf(wordsOf(text.notes.slice(0, MAX_SECTION))),
    };
    const said = termsOf(saidWords(text.transcript ?? ''));
    const known = { stamp, moreItems: text.moreItems ?? 0 };
    const items = text.problems.some(({ section }) => section === 'Action items')
      ? undefined
      : structuredClone(text.actionItems); // a part of a text keeps all of it in memory, a copy does not
    const newer = this.#newer(meeting, meetings);
    // With its transcript when there is room for it, else without it, else not at all.
    const own = this.#cost(Object.values(fields));
    this.#baseCosts.set(meeting.path, own.size);
    const base = newer === 'full' ? undefined : own;
    const whole =
      said.length > 0 && base !== undefined ? this.#cost([...Object.values(fields), said]) : undefined;
    const saidBytes = whole === undefined || base === undefined ? 0 : whole.size - base.size;
    // While all is read, transcripts leave RESERVE, and room for the other words of the older notes still to come.
    if (base !== undefined && this.#rebuilding) {
      this.#baseSum += base.size;
      this.#baseCount++;
    }
    const average = this.#baseCount === 0 ? own.size : this.#baseSum / this.#baseCount;
    const others = older.known + older.unknown * average;
    const forSaid = this.#rebuilding ? this.#maxMemory * (1 - RESERVE) - others : this.#maxMemory;
    const taken = this.#size + this.#lost;
    let kept: number | undefined;
    let unsaid = false;
    if (whole !== undefined && newer !== 'unsaid' && taken + whole.size <= forSaid) {
      this.#search.add({ path: meeting.path, ...lines({ ...fields, transcript: said }) });
      this.#take(whole);
      this.#saidTotal += saidBytes;
      kept = whole.size;
    } else if (base !== undefined && taken + base.size <= this.#maxMemory) {
      this.#search.add({ path: meeting.path, ...lines(fields) });
      this.#take(base);
      kept = base.size;
      unsaid = said.length > 0;
    }
    const itemsLeft = items !== undefined && !this.#makeItemRoom(items.length, meeting, meetings);
    if (items !== undefined && !itemsLeft) this.#items += items.length;
    this.#known.set(meeting.path, {
      ...known,
      size: kept,
      unsaid,
      said: saidBytes,
      need: kept === undefined ? (whole?.size ?? base?.size ?? 0) : unsaid ? saidBytes : 0,
      items: itemsLeft ? [] : items,
      itemsLeft,
    });
  }

  #take({ size, fresh }: { size: number; fresh: Set<number> }): void {
    for (const key of fresh) this.#words.add(key);
    this.#size += size;
  }

  /** Bytes the words of these fields would take, and the words among them that no note has yet. */
  #cost(fields: string[][]): { size: number; fresh: Set<number> } {
    let size = 0;
    const fresh = new Set<number>();
    for (const words of fields) {
      size += words.length * WORD_BYTES;
      for (const word of words) {
        const key = Words.key(word);
        if (!this.#words.has(key)) fresh.add(key);
      }
    }
    return { size: size + fresh.size * NEW_WORD_BYTES, fresh };
  }

  /** Older notes get no room after one that did not fit, and no room for a transcript after one whose did not. */
  #newer(meeting: Meeting, meetings: Meeting[]): 'full' | 'unsaid' | undefined {
    let found: 'unsaid' | undefined;
    for (const { path } of meetings) {
      if (path === meeting.path) return found;
      const known = this.#known.get(path);
      if (known !== undefined && known.size === undefined) return 'full';
      if (known?.unsaid) found = 'unsaid';
    }
    return found;
  }

  /** Takes the action items of older notes away when that is what it needs. */
  #makeItemRoom(count: number, meeting: Meeting, meetings: Meeting[]): boolean {
    for (let i = meetings.length - 1; this.#items + count > MAX_ALL_ITEMS; i--) {
      const older = meetings[i];
      if (older === undefined || older.path === meeting.path) return false;
      const known = this.#known.get(older.path);
      if (!known?.items?.length) continue;
      this.#items -= known.items.length;
      known.items = [];
      known.itemsLeft = true;
    }
    return true;
  }

  /** What is known of a note is of before. */
  #forget(path: string): void {
    const known = this.#known.get(path);
    if (!known) return;
    this.#known.delete(path);
    this.#items -= known.items?.length ?? 0;
    if (known.size === undefined) return;
    if (!known.unsaid) this.#saidTotal -= known.said;
    this.#size -= known.size;
    this.#lost += known.size; // its words stay where they are until all is read again
    this.#search.discard(path);
  }

  /** What is known of the action items of a note. Undefined when nothing is. Call refresh first. */
  actionItems(meeting: Meeting): Pick<Known, 'items' | 'moreItems' | 'itemsLeft'> | undefined {
    return this.#known.get(meeting.path);
  }

  /** Whether a query has anything to look for. */
  hasWords(query: string): boolean {
    return wordsOf(query).length > 0;
  }

  /**
   * With `any`, notes with some of the words count. In no order. Of the notes that are not in the search, `others`,
   * the titles are looked at. Call refresh first.
   */
  find(query: string, any: boolean, others: Meeting[]): Hit[] {
    const asked = askedOf(query);
    // Each word as it is, and its beginning, or its stem (see core/search/stem.ts).
    const found = this.#search.search(
      {
        combineWith: any ? 'OR' : 'AND',
        queries: asked.map(({ word, stem, start, wide }) => ({
          combineWith: 'OR',
          queries: [
            { queries: [word], prefix: start },
            ...(stem === word ? [] : [{ queries: [stem], prefix: wide }]),
          ],
        })),
      },
      { boost: { title: 4, summary: 2, transcript: 0.5 } },
    );
    const hits = found.map(({ id, match, score }): Hit => {
      const terms = Object.entries(match);
      const inTitle = asked.filter((one) =>
        terms.some(([term, fields]) => fields.includes('title') && matches(one, term)),
      ).length;
      return { path: id as string, inTitle, score, fields: [...new Set(terms.flatMap(([, f]) => f))] };
    });
    for (const { path, title } of others) {
      const own = wordsOf(title.slice(0, MAX_TITLE));
      const inTitle = asked.filter((one) => own.some((w) => matches(one, w))).length;
      if (any ? inTitle > 0 : inTitle === asked.length)
        hits.push({ path, inTitle, score: 0, fields: ['title'] });
    }
    return hits;
  }

  /** The text of a brief that `briefs` found, by the key of its event. Undefined when it is gone or of another event by now. */
  async brief(path: string, key: string): Promise<string | undefined> {
    const file = await readTextFile(path, { inside: this.folder });
    const id = file.ok ? readBriefId(file.text) : undefined;
    if (!file.ok || !sameId(id, key)) return undefined;
    return file.text.slice(bodyOffset(file.text));
  }

  /** The paths of the briefs by the keys of their events, and how many there was no time for. */
  async briefs(budget: Budget): Promise<{ paths: Map<string, string>; left: number }> {
    const folder = join(this.folder, 'briefs');
    const info = await lstat(folder).catch(() => undefined);
    const entries = info?.isDirectory() ? await readdir(folder, { withFileTypes: true }).catch(() => []) : [];
    const paths = entries
      .filter((e) => e.isFile() && !e.name.startsWith('.') && /\.md$/i.test(e.name))
      .map((e) => join(folder, e.name))
      .sort()
      .reverse() // names start with the date
      .slice(0, MAX_BRIEFS);
    const there = new Set(paths);
    for (const path of this.#briefs.keys()) if (!there.has(path)) this.#briefs.delete(path);
    let left = 0;
    await inParallel(paths, async (path) => {
      const stamp = await stampOf(path);
      if (stamp === undefined || this.#briefs.get(path)?.stamp === stamp) return;
      this.#briefs.delete(path);
      if (!budget()) {
        left++;
        return;
      }
      const file = await readTextFile(path, { inside: this.folder });
      const id = file.ok ? readBriefId(file.text) : undefined;
      this.#briefs.set(path, { stamp, key: id === undefined ? undefined : storedId(id) });
    });
    const found = new Map<string, string>();
    for (const path of paths) {
      const key = this.#briefs.get(path)?.key;
      if (key !== undefined && !found.has(key)) found.set(key, path);
    }
    return { paths: found, left };
  }

  /** Undefined when there is none. */
  async agenda(path: string): Promise<AgendaFile | undefined> {
    const file = await readTextFile(path);
    if (!file.ok && file.gone) return undefined;
    const agenda = file.ok && (await isPrivate(path)) ? parseAgenda(file.text) : undefined;
    if (!agenda) {
      throw new LibraryError('The agenda file cannot be used. Anotaçaí writes it again while it is open.');
    }
    return agenda;
  }
}

/** Each field as its words, one on a line. */
const lines = (fields: Record<string, string[]>): Record<string, string> =>
  Object.fromEntries(Object.entries(fields).map(([name, words]) => [name, words.join('\n')]));

/** The words of what is said in a transcript, without times and speakers, as far as MAX_SAID. */
function saidWords(transcript: string): string[] {
  return transcriptChunks(transcript, MAX_SAID).flatMap(({ said }) => wordsOf(said));
}

/** Whether nobody else can use a file that could be read. Windows has no such mode: the data folder is private. */
async function isPrivate(path: string): Promise<boolean> {
  if (process.platform === 'win32') return true;
  const info = await lstat(path).catch(() => undefined);
  return info !== undefined && (info.mode & 0o077) === 0;
}

/** Changes when the file does. Undefined when there is none. */
async function stampOf(path: string): Promise<string | undefined> {
  try {
    const { ino, size, mtimeNs, ctimeNs } = await lstat(path, { bigint: true });
    return `${ino} ${size} ${mtimeNs} ${ctimeNs}`;
  } catch {
    return undefined;
  }
}

/** In order, a few at a time. */
/**
 * Whether the recording of a meeting is held by a never-record rule (core/recording/sessionDir.ts HELD): its file
 * is left out until the owner keeps it. Only an id that can be a session folder is looked up; anything but a clear
 * no is a yes, as in the app.
 */
export async function heldIn(sessions: string, id: string): Promise<boolean> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(id)) return false;
  try {
    await lstat(join(sessions, id, 'held'));
    return true;
  } catch (e) {
    return (e as { code?: unknown }).code !== 'ENOENT';
  }
}

export async function inParallel<T>(list: T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < list.length) await work(list[next++] as T);
  };
  await Promise.all(Array.from({ length: PARALLEL }, run));
}
