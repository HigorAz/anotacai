import { dirname, join } from 'node:path';
import { z } from 'zod';
import { isDate } from '../core/calendar/zone.ts';
import { lineText, nameText, titleText } from '../core/claude/plainText.ts';
import { giveWay } from '../core/giveWay.ts';
import { sameId, storedId } from '../core/meetingFile/frontLimits.ts';
import { isIsoTime } from '../core/meetingFile/frontmatter.ts';
import type { ActionItem, Person } from '../shared/types.ts';
import { type Budget, inParallel, Library, LibraryError, type Listing, type Meeting } from './library.ts';
import {
  imageCaption,
  imagesLine,
  MAX_SENT_BASE64,
  MAX_SENT_IMAGE_BASE64,
  MAX_SENT_IMAGES,
  notesImages,
  pointsAtImages,
} from './pictures.ts';
import { saidWith } from './said.ts';
import { excerptAround, MAX_RESULT, oneLine, pieces, present, visible } from './text.ts';
import { fold } from './words.ts';

/** Notes one search returns, and the most of anything one result lists. */
export const DEFAULT_RESULTS = 20;
export const MAX_RESULTS = 50;
/** How long one call reads files, in milliseconds. A file that is being read is finished. */
export const TIME_LIMIT = 2000;
/** What is left of it for reading notes when listing them took most of it. */
const LEAST_TIME = 500;

const MAX_QUERY = 500;
const MAX_PERSON = 200;
const MAX_ID = 1000;
const MAX_HOURS = 14 * 24;
const DEFAULT_HOURS = 24;
const HOUR = 60 * 60 * 1000;

/** Characters of one entry of a list at most, and less when a full list would not fit in one result. */
const MAX_ENTRY = 1800;
/** Any id in the form ids are compared in, unless it was written by hand. */
const MAX_SHOWN_ID = 820;
/** A title in a list, so that the rest of a full list fits. */
const MAX_TITLE = 200;
const MAX_FILE_NAME = 300;
// A video's page and app (meeting files of a video's sound).
const MAX_LINK = 1500;
const MAX_APP = 100;
/** The text of an action item in a list. */
const MAX_ITEM = 400;
const MAX_EXCERPT = 300;
const MAX_LINES = 3;
/** Lines that are looked at before other work has its turn. */
const LINES_PER_TURN = 5000;
/** Characters of one result for text of files. The rest is for what Anotaçaí says about it. */
const MAX_BODY = MAX_RESULT - 3000;
const MAX_FIELDS = 15_000;
/** Characters for people, in one meeting and in a list. */
const PEOPLE_ROOM = 9000;
const FEW_PEOPLE_ROOM = 300;
/** Characters of one person. */
const MAX_PERSON_TEXT = 250;
const MAX_PEOPLE = 50;
const FEW_PEOPLE = 8;

/** What a result holds after its text: Anotaçaí's own lines and images, PNG as base64. */
export type Block = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/png' };
/** `more` only when images were asked for and the call worked: without, a result is its text alone. */
export type ToolResult = { text: string; isError: boolean; more?: Block[] };
/** What one tool answers: its text, or its text and what follows it. */
type Answer = string | { text: string; more: Block[] };
export type ToolsOptions = {
  /** The notes folder. Nothing else is read but the agenda file. */
  folder: string;
  now: () => Date;
  /** Milliseconds that only go forward. */
  clock?: () => number;
  /** A full path, not in the notes folder. Without it no upcoming meetings are known. */
  agendaPath?: string;
  /** Notes one search returns, at most MAX_RESULTS. */
  limit?: number;
  /** Bytes that the words of all notes may take. */
  maxMemory?: number;
  /** Makes the marks around text of files. */
  random?: () => string;
  /** Called after the notes were listed and before they are read. For tests. */
  onIndexed?: () => void;
  /** Called before a note is read. For tests. */
  onRead?: () => void;
  /** Called for an error nobody expected. It gets nothing of it. */
  onFault?: () => void;
};
export type ToolDefinition = { name: string; description: string; inputSchema: Record<string, unknown> };
export type Tools = {
  definitions: ToolDefinition[];
  /** Never throws. */
  call: (name: string, args: unknown) => Promise<ToolResult>;
};

/** One plain sentence for Claude. It holds nothing of a file and no path. */
class ToolError extends Error {}

const day = z
  .string()
  .max(40)
  .refine((text) => isDate(text) || isIsoTime(text));
const SCHEMAS = {
  search_meetings: z.strictObject({
    query: z.string().max(MAX_QUERY).optional(),
    from: day.optional().describe('A date, 2026-11-24, or a time, 2026-11-24T15:00:00-03:00. Included.'),
    to: day.optional().describe('Like from. A date includes the whole day.'),
    attendee: z.string().max(MAX_PERSON).optional().describe('A name, an address or the start of either.'),
  }),
  get_meeting: z.strictObject({
    id: z.string().min(1).max(MAX_ID),
    include_transcript: z.boolean().optional(),
    include_images: z
      .boolean()
      .optional()
      .describe('true sends the screenshots that My notes points at, as images, with part 1.'),
    part: z.int().min(1).optional().describe('A long meeting comes in parts. 1 if not given.'),
  }),
  list_upcoming: z.strictObject({ hours: z.number().positive().max(MAX_HOURS).optional() }),
  get_brief: z.strictObject({ id: z.string().min(1).max(MAX_ID) }),
  list_action_items: z.strictObject({ open_only: z.boolean().optional() }),
};
type Name = keyof typeof SCHEMAS;
type Args<N extends Name> = z.infer<(typeof SCHEMAS)[N]>;

const NEEDED: Record<string, string> = {
  query: `must be text of at most ${MAX_QUERY} characters`,
  from: 'must be a date like 2026-11-24 or a time like 2026-11-24T15:00:00-03:00',
  to: 'must be a date like 2026-11-24 or a time like 2026-11-24T15:00:00-03:00',
  attendee: `must be text of at most ${MAX_PERSON} characters`,
  id: `must be text of 1 to ${MAX_ID} characters`,
  include_transcript: 'must be true or false',
  include_images: 'must be true or false',
  part: 'must be a whole number from 1',
  hours: `must be a number above 0 and at most ${MAX_HOURS}`,
  open_only: 'must be true or false',
};

const DESCRIPTIONS: Record<Name, string> = {
  search_meetings:
    'Search the meeting notes, or list them newest first when there is no query. Plain words are looked for in titles, ' +
    'summaries, notes and transcripts, also in their Portuguese and English plural and verb forms; a title counts ' +
    'most. What was said is shown with its time. Put the whole query in double quotes, like "blue harbour", to look ' +
    `for exactly this phrase. Returns at most ${DEFAULT_RESULTS} notes with their ids.`,
  get_meeting:
    'Read one meeting by the id that search_meetings returns: its summary, action items and notes, and with ' +
    'include_transcript also its transcript. A long one comes in parts: part 2 is the next one. With include_images ' +
    `true, part 1 also has the pictures pasted into its notes, at most ${MAX_SENT_IMAGES}, ` +
    `${MAX_SENT_IMAGE_BASE64 / 1_000_000} MB each and ${MAX_SENT_BASE64 / 1024 / 1024} MB in all as base64. ` +
    'They are sent only when asked for, and may show what was on the ' +
    "owner's screen: ask for them only when the question needs them.",
  list_upcoming: `List meetings that are going on or start within the next hours (${DEFAULT_HOURS} if not given), from the agenda Anotaçaí last saved.`,
  get_brief: 'Read the brief Anotaçaí wrote for an upcoming meeting, by the id that list_upcoming returns.',
  list_action_items: `List the action items of all meetings, newest meeting first: those that are open, or all of them with open_only false. Returns at most ${MAX_RESULTS}.`,
};

function parse<N extends Name>(name: N, args: unknown): Args<N> {
  if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
    throw new ToolError('The arguments must be an object.');
  }
  const result = SCHEMAS[name].safeParse(args ?? {});
  if (result.success) return result.data as Args<N>;
  const key = String(result.error.issues[0]?.path[0] ?? '');
  const need = NEEDED[key]; // a key that is not known has no path
  if (need !== undefined) throw new ToolError(`"${key}" ${need}.`);
  throw new ToolError(`The tool takes only ${Object.keys(SCHEMAS[name].shape).join(', ')}.`);
}

/** The text between one pair of double quotes that is all of the query. Undefined for any other query. */
export function quoted(query: string): string | undefined {
  const pair = /^"([^"\u201C\u201D]*)"$|^\u201C([^"\u201C\u201D]*)\u201D$/.exec(query.trim());
  return pair ? (pair[1] ?? pair[2]) : undefined;
}

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

/** An id as it is shown, which may differ from what it is. */
const shownId = (id: string): string => oneLine(storedId(id), MAX_SHOWN_ID);

function personText(person: Person): string {
  const parts = [nameText(person.name ?? ''), nameText(person.email ?? '')].filter((part) => part !== '');
  return oneLine(parts.join(', '), MAX_PERSON_TEXT);
}
/** As many people as fit, and how many more there are. */
function peopleText(people: Person[], max: number, room: number): string {
  const texts = people.map(personText).filter((text) => text !== '');
  let shown = '';
  let count = 0;
  for (const text of texts.slice(0, max)) {
    const next = count === 0 ? text : `${shown}; ${text}`;
    if (next.length > room) break;
    shown = next;
    count++;
  }
  const more = texts.length - count;
  if (more === 0) return shown;
  return count === 0 ? `${more}` : `${shown}; and ${more} more`;
}
/** One of at most `count` entries. */
const entry = (count: number, lines: (string | undefined)[]): string => {
  const max = Math.min(MAX_ENTRY, Math.floor(MAX_BODY / count) - 2);
  return visible(lines.filter((line) => line !== undefined).join('\n'), max).text;
};
const listTitle = (title: string): string | undefined => field('title', oneLine(titleText(title), MAX_TITLE));
const field = (name: string, text: string | undefined): string | undefined =>
  text === undefined || text === '' ? undefined : `${name}: ${text}`;

/** Whether a word of a name or an address starts with what is asked for. */
function hasPerson(meeting: Meeting, asked: string): boolean {
  return [meeting.organizer, ...meeting.attendees].some((person) => {
    const text = fold(`${person?.name ?? ''} ${person?.email ?? ''}`);
    for (let at = text.indexOf(asked); at !== -1; at = text.indexOf(asked, at + 1)) {
      if (at === 0 || !/[\p{L}\p{N}]/u.test(text.charAt(at - 1))) return true;
    }
    return false;
  });
}

/** A date is compared with the date the meeting had where it was. */
function inRange({ start }: Meeting, from: string | undefined, to: string | undefined): boolean {
  if (
    from !== undefined &&
    (isDate(from) ? start.slice(0, 10) < from : Date.parse(start) < Date.parse(from))
  ) {
    return false;
  }
  return to === undefined || (isDate(to) ? start.slice(0, 10) <= to : Date.parse(start) <= Date.parse(to));
}

const SPEECH = /^\[\d{2,}:\d\d:\d\d\] .*?: /;

export function createTools(options: ToolsOptions): Tools {
  const { now, random } = options;
  const clock = options.clock ?? (() => performance.now());
  // The agenda file is in the app's data folder, beside its recording sessions: held ones are left out.
  const sessions =
    options.agendaPath === undefined ? undefined : join(dirname(options.agendaPath), 'sessions');
  const library = new Library(options.folder, options.maxMemory, options.onRead, sessions);
  const limit = Math.min(Math.max(1, options.limit ?? DEFAULT_RESULTS), MAX_RESULTS);

  /** The time of one call. What comes after `restart` has some of it in any case. */
  function timer(): { budget: Budget; restart: () => void } {
    let end = clock() + TIME_LIMIT;
    return {
      budget: () => clock() < end,
      restart: () => {
        end = Math.max(end, clock() + LEAST_TIME);
      },
    };
  }

  async function list(): Promise<Listing> {
    const listing = await library.list();
    options.onIndexed?.();
    return listing;
  }
  const listingNotes = ({ unusable, more }: Listing): string[] => [
    ...(unusable > 0 ? [`${plural(unusable, 'file')} in the folder could not be used.`] : []),
    ...(more ? ['The folder has more files than are read; the oldest were left out.'] : []),
  ];

  /** Why notes were not searched. `hint` is what helps when it took too long. */
  function missingNotes(late: number, unread: number, hint: string): string[] {
    const notes: string[] = [];
    if (late > 0) notes.push(`Not searched: ${plural(late, 'note')}, because it took too long. ${hint}`);
    if (unread > 0) notes.push(`Not searched: ${plural(unread, 'note')}, because it could not be read.`);
    return notes;
  }

  function head(meeting: Meeting): (string | undefined)[] {
    return [
      field('id', shownId(meeting.id)),
      listTitle(meeting.title),
      field('start', meeting.start),
      field('end', meeting.end),
    ];
  }
  const fileField = (path: string): string | undefined =>
    field('file', oneLine(library.relative(path), MAX_FILE_NAME));

  /** `lines` are the first of `count`. */
  type Found = { meeting: Meeting; fields: string[]; lines: string[]; count: number };

  /** The notes with a phrase, those with it in the title first, and how many could not be searched. */
  async function findPhrase(
    phrase: string,
    meetings: Meeting[],
    budget: Budget,
  ): Promise<{ found: Found[]; late: number; unread: number }> {
    const wanted = fold(phrase);
    const results: (Found | undefined)[] = meetings.map(() => undefined);
    let late = 0;
    let unread = 0;
    /** Lines with it, the first few and their count. False when there was no time for all of them. */
    const collect = async (into: Found, text: string, said: (line: string) => string): Promise<boolean> => {
      let seen = 0;
      for (const line of text.split('\n')) {
        const spoken = said(line);
        const folded = fold(spoken);
        const at = folded.indexOf(wanted);
        if (at !== -1) {
          // The words around what was found, after the time and who speaks: a transcript line is a paragraph.
          if (into.lines.length < MAX_LINES)
            into.lines.push(
              excerptAround(line, line.length - spoken.length, at / Math.max(1, folded.length), MAX_EXCERPT),
            );
          into.count++;
        }
        if (++seen % LINES_PER_TURN === 0) {
          await giveWay();
          if (!budget()) return false;
        }
      }
      return true;
    };
    await inParallel([...meetings.entries()], async ([i, meeting]) => {
      const found: Found = { meeting, fields: [], lines: [], count: 0 };
      if (fold(meeting.title).includes(wanted)) found.fields.push('title');
      const inTime = budget();
      const text = inTime ? await library.read(meeting, true) : undefined;
      if (!inTime) late++;
      else if (!text) unread++;
      if (text) {
        let inAll = true;
        for (const [name, section] of [
          ['summary', text.summary],
          ['notes', text.notes],
          ['transcript', text.transcript ?? ''],
        ] as const) {
          await giveWay();
          if (!fold(section).includes(wanted)) continue;
          const before = found.count;
          const isSaid = name === 'transcript';
          inAll = (await collect(found, section, isSaid ? (l) => l.replace(SPEECH, '') : (l) => l)) && inAll;
          // In a summary or in notes it may go on to the next line, in a transcript it is in what one line says.
          if (!isSaid || found.count > before) found.fields.push(name);
        }
        if (!inAll) late++;
      }
      if (found.fields.length > 0) results[i] = found;
    });
    const found = results.filter((r) => r !== undefined);
    const titled = (r: Found): boolean => r.fields[0] === 'title';
    return {
      found: [...found.filter(titled), ...found.filter((r) => !titled(r))],
      late,
      unread,
    };
  }

  async function searchMeetings({
    query = '',
    from,
    to,
    attendee = '',
  }: Args<'search_meetings'>): Promise<string> {
    if (from !== undefined && to !== undefined && isDate(from) && isDate(to) && from > to) {
      throw new ToolError('"from" is after "to".');
    }
    const phrase = quoted(query);
    const asked = query.trim() !== '';
    if (asked && !library.hasWords(phrase ?? query)) {
      throw new ToolError('The query has no words to search for.');
    }
    const { budget, restart } = timer();
    const listing = await list();
    const { meetings } = listing;
    restart();
    const person = fold(attendee);
    const inScope = meetings.filter((m) => inRange(m, from, to) && (person === '' || hasPerson(m, person)));

    const notes: string[] = [];
    let found: Found[];
    if (!asked) found = inScope.map((meeting) => ({ meeting, fields: [], lines: [], count: 0 }));
    else if (phrase !== undefined) {
      const result = await findPhrase(phrase, inScope, budget);
      found = result.found;
      notes.push(...missingNotes(result.late, result.unread, 'Use from and to to search fewer.'));
    } else {
      const missing = await library.refresh(meetings, budget);
      const inAny = ({ path }: Meeting): boolean =>
        missing.late.has(path) || missing.full.has(path) || missing.unread.has(path);
      const others = inScope.filter(inAny);
      const count = (set: Set<string>): number => others.filter(({ path }) => set.has(path)).length;
      const byPath = new Map(inScope.map((meeting, at) => [meeting.path, { meeting, at }]));
      const take = (any: boolean): Found[] =>
        library
          .find(query, any, others)
          .flatMap((hit) => {
            const here = byPath.get(hit.path);
            return here ? [{ ...hit, ...here, lines: [], count: 0 }] : [];
          })
          .sort((a, b) => b.inTitle - a.inTitle || b.score - a.score || a.at - b.at);
      found = take(false);
      if (found.length === 0) {
        found = take(true);
        if (found.length > 0) {
          notes.push(
            others.length > 0
              ? 'None of the notes that were searched has all of these words, so these are those with some of them.'
              : 'No note has all of these words, so these are the notes with some of them.',
          );
        }
      }
      if (others.length > 0)
        notes.push('Of the notes that were not searched only the titles were looked at.');
      notes.push(
        ...missingNotes(count(missing.late), count(missing.unread), 'Ask again to search the rest.'),
      );
      const full = count(missing.full);
      if (full > 0) {
        notes.push(
          `Not searched: ${plural(full, 'older note')}, because there is too much text. A quoted query searches them.`,
        );
      }
      // Newest first: the first is the newest of them. They are the oldest notes but for a moment.
      const unsaid = inScope.filter(({ path }) => missing.unsaid.has(path));
      if (unsaid.length > 0) {
        const until = unsaid[0]?.start.slice(0, 10) ?? '';
        notes.push(
          `Not searched: the transcripts of ${plural(unsaid.length, 'note')}, of meetings on ${until} and before, because there is too much text. A quoted query searches them.`,
        );
      }
    }

    const shown = found.slice(0, limit);
    const entries: string[] = [];
    let textLeft = 0;
    let inPart = 0;
    for (const { meeting, fields, lines, count } of shown) {
      const inTime = lines.length > 0 || budget();
      if (!inTime) textLeft++;
      const said = fields.includes('transcript'); // found in what was said: where it was said is shown
      const text = lines.length === 0 && inTime ? await library.read(meeting, said) : undefined;
      if (inTime && lines.length === 0 && !text) continue; // gone, another meeting by now, or cannot be read
      const heard =
        said && text
          ? await saidWith(text.transcript ?? '', query, MAX_LINES, MAX_EXCERPT, budget)
          : undefined;
      if (heard !== undefined && !heard.whole) inPart++;
      const shownLines = heard !== undefined && heard.lines.length > 0 ? heard.lines : lines;
      const excerpts = shownLines.length > 0 ? shownLines : [text?.summary || text?.notes || ''];
      const more = heard !== undefined ? heard.count - heard.lines.length : count - lines.length;
      const what = heard !== undefined ? 'more part' : 'more line';
      entries.push(
        entry(limit, [
          ...head(meeting),
          fileField(meeting.path),
          field('people', peopleText(meeting.attendees, FEW_PEOPLE, FEW_PEOPLE_ROOM)),
          field('found in', fields.join(', ')),
          ...excerpts.map((line) => field('text', oneLine(line, MAX_EXCERPT))),
          more > 0 ? `and ${plural(more, what).replace(/\B(?=(?:\d{3})+ )/g, ',')} with it` : undefined,
        ]),
      );
    }
    if (textLeft > 0)
      notes.push(`The text of ${plural(textLeft, 'note')} is left out, because it took too long.`);
    if (inPart > 0) {
      notes.push(
        `The transcript of ${plural(inPart, 'note')} was looked at only in part for what is shown, because it took too long.`,
      );
    }
    if (found.length > shown.length) {
      notes.unshift(
        `${found.length - shown.length} more were left out. Use a longer query, from, to or attendee to see them.`,
      );
    }
    return present(
      {
        lead: entries.length === 0 ? 'No notes found.' : `${plural(entries.length, 'note')}.`,
        body: entries.join('\n\n'),
        notes: [...notes, ...listingNotes(listing)],
      },
      random,
    );
  }

  /** The meeting with this id, or with an id that is shown like it when there is only one. */
  function byId(meetings: Meeting[], id: string): Meeting {
    const key = storedId(id);
    const alike = meetings.filter((m) => shownId(m.id) === id);
    const found = meetings.find((m) => sameId(m.id, key)) ?? (alike.length === 1 ? alike[0] : undefined);
    if (!found) {
      throw new ToolError('No meeting has this id; use search_meetings to find the ids there are.');
    }
    return found;
  }

  async function getMeeting({
    id,
    include_transcript = false,
    include_images = false,
    part = 1,
  }: Args<'get_meeting'>): Promise<Answer> {
    const { meetings } = await list();
    const meeting = byId(meetings, id);
    const text = await library.read(meeting, include_transcript);
    if (!text) throw new ToolError('The note of this meeting cannot be read now.');
    const { front } = text;
    const fields = [
      ...head(front),
      // The times of the transcript count from it; a note of an older version has none and clock times there.
      field('recording start', front.recording_start),
      field('source', front.source),
      field('platform', front.platform),
      field('link', front.link && oneLine(front.link, MAX_LINK)),
      field('app', front.app && oneLine(front.app, MAX_APP)),
      field('event id', front.calendar_event_id && shownId(front.calendar_event_id)),
      fileField(meeting.path),
      field('organizer', front.organizer && personText(front.organizer)),
      field('people', peopleText(front.attendees, MAX_PEOPLE, PEOPLE_ROOM)),
    ];
    const sections: string[] = [];
    for (const [name, content] of [
      ['Summary', text.summary],
      ['Action items', text.actionItems.map(itemLine).join('\n')],
      ['My notes', text.notes],
      ['Transcript', text.transcript ?? ''],
    ] as const) {
      await giveWay();
      const shown = visible(content, Number.POSITIVE_INFINITY).text;
      if (shown !== '') sections.push(`## ${name}\n${shown}`);
    }
    const whole = [
      visible(fields.filter((line) => line !== undefined).join('\n'), MAX_FIELDS).text,
      ...sections,
    ];
    // Each part says which meeting it is of.
    const again = entry(1, [...head(front)]);
    const parts = pieces(whole.filter((t) => t !== '').join('\n\n'), MAX_BODY - again.length - 2);
    const of = parts.length;
    const body = parts[part - 1];
    if (body === undefined) throw new ToolError(`This meeting has only ${plural(of, 'part')}.`);

    const notes: string[] = [];
    if (part < of) {
      notes.push(`Ask with part ${part + 1} and the same include_transcript for the next one.`);
    }
    if (text.moreItems) notes.push(`${plural(text.moreItems, 'more action item')} are left out.`);
    if (!include_transcript) notes.push('The transcript is left out; include_transcript adds it.');
    for (const { section: name } of text.problems) notes.push(`The ${name} section could not be read.`);
    const shown = present(
      {
        lead: of === 1 ? 'One meeting.' : `One meeting, part ${part} of ${of}.`,
        body: part === 1 ? body : `${again}\n\n${body}`,
        notes,
      },
      random,
    );
    if (!include_images) return shown;
    // The images are of the whole meeting: they come with its first part only, so that the next parts do not
    // send them again. The id is the meeting's own, as its file has it, never what was asked for.
    if (part > 1) {
      return pointsAtImages(text.notes, meeting.id)
        ? { text: shown, more: [{ type: 'text', text: 'The images come with part 1.' }] }
        : shown;
    }
    const images = await notesImages(library.folder, meeting.id, text.notes);
    return {
      text: shown,
      more: [
        { type: 'text', text: imagesLine(images) },
        ...images.sent.flatMap((image, i): Block[] => [
          { type: 'text', text: imageCaption(image, i + 1, images.sent.length) },
          { type: 'image', data: image.base64, mimeType: 'image/png' },
        ]),
      ],
    };
  }

  async function listUpcoming({ hours = DEFAULT_HOURS }: Args<'list_upcoming'>): Promise<string> {
    const { agendaPath } = options;
    const agenda = agendaPath === undefined ? undefined : await library.agenda(agendaPath);
    if (!agenda) {
      return 'No upcoming meetings are known. Anotaçaí has not written its agenda file yet; it does so while it is open.';
    }
    const at = now().getTime();
    const until = at + hours * HOUR;
    const events = agenda.events
      .filter((ev) => Date.parse(ev.end) > at && Date.parse(ev.start) <= until)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    const briefs = await library.briefs(timer().budget);
    const notes = [`The agenda is of ${agenda.writtenAt}.`];
    if (at - Date.parse(agenda.writtenAt) > HOUR)
      notes.push('It may be out of date; Anotaçaí saves it while it is open.');
    if (until > Date.parse(agenda.until)) notes.push(`It goes only to ${agenda.until}.`);
    if (events.length > MAX_RESULTS)
      notes.unshift(`${events.length - MAX_RESULTS} more were left out; ask for fewer hours.`);
    const entries = events
      .slice(0, MAX_RESULTS)
      .map((ev) =>
        entry(MAX_RESULTS, [
          field('id', shownId(ev.id)),
          listTitle(ev.title),
          field('start', ev.isAllDay ? `${ev.start.slice(0, 10)}, all day` : ev.start),
          ev.isAllDay ? undefined : field('end', ev.end),
          field('brief', briefs.paths.has(storedId(ev.id)) ? 'yes' : undefined),
          field('organizer', ev.organizer && personText(ev.organizer)),
          field('location', nameText(ev.location ?? '')),
          field('platform', ev.platform),
        ]),
      );
    const lead =
      entries.length === 0 ? 'No meeting starts in this time.' : `${plural(events.length, 'meeting')}.`;
    return present({ lead, body: entries.join('\n\n'), notes }, random);
  }

  async function getBrief({ id }: Args<'get_brief'>): Promise<string> {
    const { paths, left } = await library.briefs(timer().budget);
    const alike = [...paths.keys()].filter((key) => shownId(key) === id);
    const key = storedId(id);
    const known = paths.has(key) || alike.length !== 1 ? key : (alike[0] ?? key);
    const path = paths.get(known);
    const brief = path === undefined ? undefined : await library.brief(path, known);
    if (path === undefined || brief === undefined) {
      throw new ToolError(
        left > 0
          ? 'The briefs were not all read, because it took too long; ask again.'
          : 'There is no brief with this id; list_upcoming tells which meetings have one.',
      );
    }
    const first = fileField(path) ?? '';
    const { text, cut } = visible(brief, MAX_BODY - first.length);
    return present(
      {
        lead: 'One brief.',
        body: `${first}\n\n${text}`,
        notes: cut ? ['The brief is cut, because this result is full. The whole text is in the file.'] : [],
      },
      random,
    );
  }

  async function listActionItems({ open_only = true }: Args<'list_action_items'>): Promise<string> {
    const { budget, restart } = timer();
    const listing = await list();
    const { meetings } = listing;
    restart();
    const { late, unread } = await library.refresh(meetings, budget);
    const states = meetings.flatMap((meeting) => {
      const state = library.actionItems(meeting);
      return state ? [{ meeting, ...state }] : [];
    });
    const unreadable = unread.size + states.filter(({ items }) => items === undefined).length;
    const older = states.filter(({ itemsLeft }) => itemsLeft).length;
    const cut = states.filter(({ moreItems, itemsLeft }) => moreItems > 0 && !itemsLeft);
    const items = states.flatMap(({ meeting, items: own }) =>
      (own ?? []).filter((item) => !open_only || !item.done).map((item) => ({ meeting, item })),
    );
    const what = open_only ? 'open action item' : 'action item';
    const entries = items
      .slice(0, MAX_RESULTS)
      .map(({ meeting, item }) =>
        entry(MAX_RESULTS, [
          `[${item.done ? 'x' : ' '}] ${oneLine(lineText(line(item.text)), MAX_ITEM)}`,
          field('owner', oneLine(nameText(item.owner ?? ''), MAX_TITLE)),
          field('id', shownId(meeting.id)),
          listTitle(meeting.title),
          field('start', meeting.start),
        ]),
      );
    const notes: string[] = [];
    if (items.length > entries.length) {
      notes.push(
        `${items.length - entries.length} more are left out; get_meeting shows those of one meeting.`,
      );
    }
    if (cut.length > 0) {
      const more = cut.reduce((sum, { moreItems }) => sum + moreItems, 0);
      notes.push(`${more} more in ${plural(cut.length, 'note')} were left out, because there are too many.`);
    }
    if (older > 0) {
      notes.push(
        `The action items of ${plural(older, 'older note')} were left out, because there are too many.`,
      );
    }
    if (late.size > 0) {
      notes.push(
        `${plural(late.size, 'note was', 'notes were')} not read, because it took too long. Ask again for the rest.`,
      );
    }
    if (unreadable > 0) notes.push(`The action items of ${plural(unreadable, 'note')} could not be read.`);
    return present(
      {
        lead: entries.length === 0 ? `No ${what}s.` : `${plural(items.length, what)}.`,
        body: entries.join('\n\n'),
        notes: [...notes, ...listingNotes(listing)],
      },
      random,
    );
  }

  const run: { [N in Name]: (args: Args<N>) => Promise<Answer> } = {
    search_meetings: searchMeetings,
    get_meeting: getMeeting,
    list_upcoming: listUpcoming,
    get_brief: getBrief,
    list_action_items: listActionItems,
  };
  const answer = async <N extends Name>(name: N, args: unknown): Promise<Answer> =>
    run[name](parse(name, args));

  /** Calls wait for each other, so that what one needs for a moment is all that is needed. */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <R>(work: () => Promise<R>): Promise<R> => {
    const mine = last.then(work);
    last = mine.then(giveWay, giveWay);
    return mine;
  };

  const names = Object.keys(SCHEMAS) as Name[];
  return {
    definitions: names.map((name) => ({
      name,
      description: DESCRIPTIONS[name],
      inputSchema: z.toJSONSchema(SCHEMAS[name], { io: 'input' }),
    })),
    call: async (asked, args) => {
      const name = names.find((n) => n === asked);
      if (name === undefined) return { text: 'There is no such tool.', isError: true };
      try {
        const answered = await inTurn(() => answer(name, args));
        return typeof answered === 'string'
          ? { text: answered, isError: false }
          : { text: answered.text, isError: false, more: answered.more };
      } catch (error) {
        if (error instanceof ToolError || error instanceof LibraryError)
          return { text: error.message, isError: true };
        options.onFault?.();
        return { text: 'The notes could not be read.', isError: true };
      }
    },
  };
}

const line = (text: string): string => oneLine(text, Number.POSITIVE_INFINITY);
const itemLine = (item: ActionItem): string =>
  `- [${item.done ? 'x' : ' '}] ${line(item.text)}${item.owner === undefined ? '' : ` (${line(item.owner)})`}`;
