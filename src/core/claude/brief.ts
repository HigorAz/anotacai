import { lstat, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type { ActionItem, CalendarEvent, MeetingIndex, Person } from '../../shared/types.ts';
import { resolveZone } from '../calendar/zone.ts';
import { meetingFilename } from '../meetingFile/filename.ts';
import { sameId, storedId } from '../meetingFile/frontLimits.ts';
import { findFront, readYaml } from '../meetingFile/frontmatter.ts';
import { type ReadMeetingResult, readMeeting } from '../meetingFile/index.ts';
import { codeOf, isDenied, SafeFolder, WriteError } from '../meetingFile/safeFolder.ts';
import type { WriteResult, WriterIo } from '../meetingFile/writer.ts';
import { eventStart, inZone, knownZone } from './localTime.ts';
import { fileLink, lineText, MAX_NAME_INPUT, nameText, quoteText, titleText } from './plainText.ts';

const MAX_NOTES = 5;
const MAX_ITEMS = 20;
const MAX_PEOPLE = 50;
const EXACT_PEOPLE = 2000;
const MAX_INVITE = 4000;
const MAX_LOCATION = 10_000;

const briefsFolder = (meetingsFolder: string): string => join(meetingsFolder, 'briefs');

export type Related = { meeting: MeetingIndex['meetings'][number]; why: 'series' | 'people' };
export type BriefOptions = {
  /** The addresses of the owner, who is in every meeting and so links none. */
  owner: ReadonlySet<string>;
  /** The zone of the owner. Every date and time is in it. */
  zone: string;
  /** The meetings folder. */
  folder: string;
  /** By path, for the notes that could be read: see loadActionItems. */
  actionItems: Map<string, ActionItem[]>;
  /** Claude's paragraph, already made safe for a file (checkSummary). */
  synthesis?: string;
};

/** Longer than any address or room. Longer ones are not compared, only shown. */
const MAX_COMPARED = 1000;

/** An address or a room as it is compared. Empty for one that is not. */
const plain = (text: string): string =>
  (text.length > MAX_COMPARED ? '' : text)
    .trim()
    .toLowerCase()
    .replace(/^mailto:\s*/, '');
const address = (person: Person | undefined): string => plain(person?.email ?? '');

const ownerAddresses = (owner: ReadonlySet<string>): Set<string> =>
  new Set([...owner].map(plain).filter((a) => a !== ''));

/** Whether a person is the place of the event: all of its location, or a part of it. */
function roomTest(location: string): (person: Person) => boolean {
  const same = (text: string): string => plain(text).replace(/\s+/g, ' ');
  const all = location.slice(0, MAX_LOCATION);
  const places = new Set([all, ...all.split(';'), ...all.split(/[,;]/)].map(same));
  places.delete('');
  return ({ name, email }) => places.has(same(name ?? '')) || places.has(same(email ?? ''));
}

/** The addresses that link an event to notes. None when it is not known which are the owner's. */
function linkingAddresses(ev: CalendarEvent, owner: Set<string>): Set<string> {
  if (!ev.attendeesKnown || owner.size === 0) return new Set();
  const isRoom = roomTest(ev.location ?? '');
  const people = [ev.organizer, ...ev.attendees.filter((p) => !isRoom(p))];
  return new Set(people.map(address).filter((a) => a !== '' && !owner.has(a)));
}

/**
 * The past notes a brief links to: those of the same series, then those with people in common, newest first. When
 * the calendar does not say who is invited, or the owner's addresses are not known, only the series counts. Throws
 * RangeError for a zone nobody knows.
 */
export function relatedMeetings(
  ev: CalendarEvent,
  index: MeetingIndex,
  now: Date,
  { owner, zone }: Pick<BriefOptions, 'owner' | 'zone'>,
): Related[] {
  const until = Math.min(now.getTime(), Date.parse(eventStart(ev, knownZone(zone))));
  const invited = linkingAddresses(ev, ownerAddresses(owner));
  const id = storedId(ev.id);
  const seriesId = ev.seriesId && storedId(ev.seriesId);
  const series: Related[] = [];
  const people: Related[] = [];
  const past = index.meetings
    .filter((m) => Date.parse(m.start) < until && !sameId(m.id, id) && !sameId(m.calendar_event_id, id))
    .sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
  for (const meeting of past) {
    if (seriesId && sameId(meeting.series_id, seriesId)) series.push({ meeting, why: 'series' });
    else if ([meeting.organizer, ...meeting.attendees].some((p) => invited.has(address(p)))) {
      people.push({ meeting, why: 'people' });
    }
  }
  return [...series, ...people].slice(0, MAX_NOTES);
}

/** The action items of the notes that can be read, by path. */
export async function loadActionItems(
  related: Related[],
  read: (path: string) => Promise<ReadMeetingResult> = readMeeting,
): Promise<Map<string, ActionItem[]>> {
  const found = new Map<string, ActionItem[]>();
  for (const { meeting } of related) {
    const result = await read(meeting.path);
    if (result.ok && !result.meeting.problems.some((p) => p.section === 'Action items')) {
      found.set(meeting.path, result.meeting.actionItems);
    }
  }
  return found;
}

const day = (iso: string): string => iso.slice(0, 10);

/** When the event is, in a known zone. */
function when(ev: CalendarEvent, zone: string): string {
  const start = eventStart(ev, zone);
  if (ev.isAllDay) return `${day(start)}, all day`;
  const end = inZone(ev.end, zone);
  const time = (iso: string): string => iso.slice(11, 16);
  const until = day(start) === day(end) ? time(end) : `${day(end)} ${time(end)}`;
  return `${day(start)} ${time(start)} to ${until}`;
}

/** A list, and how many more there are. */
const list = (lines: string[], more = 0): string =>
  [...lines, ...(more > 0 ? [`And ${more} more.`] : [])].map((line) => `- ${line}`).join('\n');

/**
 * Names the first people and counts the others, each once: people with one address are one, and so are people
 * without an address whose names show the same. After EXACT_PEOPLE the rest is told apart by the plain text.
 */
function peopleOf(ev: CalendarEvent): string {
  const seen = new Set<string>(); // addresses, and what is shown of people without one
  const roughly = new Set<string>(); // the start of what the calendar gave
  const lines: string[] = [];
  let more = 0;
  for (const [i, person] of [ev.organizer, ...ev.attendees].entries()) {
    const mail = address(person);
    if (mail !== '' && seen.has(mail)) continue;
    const name = (person?.name ?? '').slice(0, MAX_NAME_INPUT).trim();
    const email = (person?.email ?? '').slice(0, MAX_NAME_INPUT).trim();
    const rough = `${name}${email}`.slice(0, 200);
    if (i > EXACT_PEOPLE && roughly.has(rough)) continue;
    roughly.add(rough);
    if (i > EXACT_PEOPLE) {
      if (rough === '') continue;
      seen.add(mail);
      more++;
      continue;
    }
    const full = lines.length === MAX_PEOPLE;
    const shownMail = nameText(email);
    if (full && mail !== '' && shownMail !== '') {
      seen.add(mail);
      more++;
      continue;
    }
    const text = [nameText(name), shownMail].filter((part) => part !== '').join(', ');
    if (text === '' || seen.has(mail || text)) continue;
    seen.add(mail || text);
    if (full) more++;
    else lines.push(i === 0 ? `${text} (organizer)` : text);
  }
  return list(lines, more);
}

const FRONT_KEY = 'brief_for'; // not `id`: meeting files are found by that key, also in this folder

/**
 * A brief as Markdown: who is invited, the invite, the last notes and their open action items. All text in it is
 * from others, so it is written as plain text.
 */
export function buildBrief(ev: CalendarEvent, index: MeetingIndex, now: Date, options: BriefOptions): string {
  const front = stringify(
    { [FRONT_KEY]: storedId(ev.id) },
    { defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN', lineWidth: 0 },
  );
  const zone = knownZone(options.zone);
  const parts = [`# ${titleText(ev.title)}`, when(ev, zone)];
  const section = (name: string, text: string): void => {
    if (text !== '') parts.push(`## ${name}`, text);
  };
  section('From Claude', options.synthesis?.trim() ?? '');

  if (ev.attendeesKnown) section('People', peopleOf(ev));
  else parts.push('People are left out: this calendar does not say who is invited.');

  if (ev.attendeesKnown && ownerAddresses(options.owner).size === 0) {
    parts.push('Notes are not linked by people: your own address is not known.');
  }

  const invite = quoteText(ev.bodyText ?? '', MAX_INVITE);
  const mine = ev.myResponse === 'organizer' || ownerAddresses(options.owner).has(address(ev.organizer));
  section('Invite', mine || invite === '' ? invite : `Written by the organizer, not by you.\n\n${invite}`);

  const related = relatedMeetings(ev, index, now, options);
  const link = ({ meeting }: Related): string =>
    fileLink(meeting.title, briefsFolder(options.folder), meeting.path);
  const notes = related.map(
    (r) =>
      `${day(inZone(r.meeting.start, zone))} ${link(r)}, ${r.why === 'series' ? 'same series' : 'people in common'}`,
  );
  section('Past notes', list(notes));

  const open = related.flatMap((r) =>
    (options.actionItems.get(r.meeting.path) ?? []).filter((item) => !item.done).map((item) => ({ item, r })),
  );
  const items = open.slice(0, MAX_ITEMS).map(({ item, r }) => {
    const owner = nameText(item.owner ?? '');
    return `${lineText(item.text) || '(No text)'}${owner && ` (${owner})`}, from ${link(r)}`;
  });
  section('Open action items', list(items, open.length - items.length));
  const unread = related.filter((r) => !options.actionItems.has(r.meeting.path)).length;
  if (unread > 0) {
    parts.push(`The action items of ${unread} ${unread === 1 ? 'note' : 'notes'} could not be read.`);
  }
  return `---\n${front}---\n${parts.join('\n\n')}\n`;
}

/** A brief that is already there. `eventId` is undefined when the file does not say. Empty files do not count. */
export type ExistingBrief = { name: string; eventId: string | undefined };
/** `name` is the file to write, or the one that is there. */
export type BriefPlan = { write: boolean; name: string };

/** The file name starts with the local time. A zone nobody knows does not stop a brief. */
function fileName(ev: CalendarEvent, zone: string, taken: Set<string>): string {
  const known = resolveZone(zone);
  return meetingFilename({ title: ev.title, start: known ? eventStart(ev, known) : ev.start }, taken);
}

/** Whether to write the brief of an event. One that is there stays as it is, also when the owner changed it. */
export function briefPlan(ev: CalendarEvent, existing: ExistingBrief[], zone: string): BriefPlan {
  const mine = existing.find((brief) => sameId(brief.eventId, storedId(ev.id)));
  if (mine) return { write: false, name: mine.name };
  const name = fileName(ev, zone, new Set());
  // The owner may have removed what tells which event it is of.
  const bare = existing.find(
    (brief) => brief.eventId === undefined && fileName(ev, zone, new Set([brief.name])) !== name,
  );
  if (bare) return { write: false, name: bare.name };
  return { write: true, name: fileName(ev, zone, new Set(existing.map((brief) => brief.name))) };
}

/** Which event a brief is of. */
export function readBriefId(text: string): string | undefined {
  let yaml: string;
  try {
    const { yamlStart, yamlEnd } = findFront(text); // a long one is not parsed below, only searched
    yaml = text.slice(yamlStart, yamlEnd);
  } catch {
    return undefined;
  }
  try {
    const value = readYaml(yaml)[FRONT_KEY];
    return typeof value === 'string' ? value : undefined;
  } catch {
    // The owner broke another line. The one Anotaçaí wrote may still be there.
    const line = new RegExp(`^${FRONT_KEY}: ("(?:[^"\\\\\\r\\n]|\\\\.)*")[ \\t]*\\r?$`, 'm').exec(yaml);
    try {
      const value = readYaml(`${FRONT_KEY}: ${line?.[1] ?? ''}`)[FRONT_KEY];
      return typeof value === 'string' ? value : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Writes briefs to the `briefs` folder in the meetings folder, each one once. Calls are applied one at a time. */
export class BriefWriter {
  readonly folder: string;
  readonly #meetings: SafeFolder;
  readonly #files: SafeFolder;

  constructor(meetingsFolder: string, io: Partial<WriterIo> = {}) {
    this.folder = briefsFolder(meetingsFolder);
    this.#meetings = new SafeFolder(meetingsFolder, 'meetings folder', io);
    this.#files = new SafeFolder(this.folder, 'briefs folder', io);
  }

  /** `changed` is false when the event has a brief already, which is left as it is. */
  write(ev: CalendarEvent, text: string, zone: string): Promise<WriteResult> {
    return this.#files.run(
      async () => {
        await this.#makeFolder();
        const existing = await this.#existing();
        const plan = briefPlan(ev, existing, zone);
        if (!plan.write) return { ok: true, path: join(this.folder, plan.name), changed: false };
        const path = await this.#files.createFile(
          (taken) => fileName(ev, zone, taken),
          Buffer.from(text),
          0o600,
        );
        return { ok: true, path, changed: true };
      },
      () => undefined,
    );
  }

  /**
   * Puts `after` in place of a brief this writer wrote as `before`. Left as it is, with `changed` false, when the
   * file holds anything else: the owner changed it, or it is gone.
   */
  replace(path: string, before: string, after: string): Promise<WriteResult> {
    return this.#files.run(
      async () => {
        const changed = await this.#files.replace(path, Buffer.from(before), Buffer.from(after));
        return { ok: true, path, changed };
      },
      () => path,
    );
  }

  async #makeFolder(): Promise<void> {
    await this.#meetings.checkFolder(); // a missing meetings folder is not made
    await mkdir(this.folder, { mode: 0o700 }).catch((error: unknown) => {
      if (isDenied(error)) throw this.#meetings.notWritable();
      if (codeOf(error) !== 'EEXIST') throw error;
    });
    if ((await lstat(this.folder).catch(() => undefined))?.isSymbolicLink()) {
      throw new WriteError(
        'linked-folder',
        'The briefs folder is a link, and is not written to.',
        this.folder,
      );
    }
    await this.#files.checkFolder();
  }

  async #existing(): Promise<ExistingBrief[]> {
    const names = await readdir(this.folder).catch((error: unknown) => {
      throw isDenied(error) ? this.#files.notWritable() : error;
    });
    const found: ExistingBrief[] = [];
    for (const name of names) {
      if (name.startsWith('.') || !/\.md$/i.test(name)) continue;
      const path = join(this.folder, name);
      if (!(await lstat(path).catch(() => undefined))?.isFile()) continue;
      const bytes = await this.#files.readIfThere(path).catch((error: unknown) => {
        throw new WriteError('io', `A brief cannot be read (${codeOf(error) || 'unknown error'}).`, path);
      });
      if (bytes?.length) found.push({ name, eventId: readBriefId(bytes.toString('utf8')) });
    }
    return found;
  }
}
