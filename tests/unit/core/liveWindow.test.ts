import { describe, expect, test } from 'vitest';
import {
  applyLines,
  createLiveDesk,
  createLiveFeed,
  LINES_MS,
  type LinesPush,
  type LiveLine,
  type LiveView,
  linesOf,
  MAX_LINES_PER_PUSH,
  pushesBetween,
} from '../../../src/core/liveWindow.ts';
import { renderTranscript, serializeMeeting } from '../../../src/core/meetingFile/format.ts';
import { meetingPhrases } from '../../../src/core/meetingFile/live.ts';
import { readMyNotes } from '../../../src/core/meetingFile/notes.ts';
import type { Phrase, VocabEntry } from '../../../src/shared/types.ts';

const STARTED = '2026-11-24T15:00:00-03:00';
const said = 'we can start the meeting now with the plan';
const PHRASES: Phrase[] = [
  { channel: 'others', start: 10, end: 14, text: said, speaker: 'Ana Souza' },
  { channel: 'me', start: 1, end: 3, text: 'bom dia' },
  // The other side out of the speakers, into the microphone: the file marks it.
  { channel: 'me', start: 10.1, end: 14, text: said },
  { channel: 'others', start: 20, end: 21, text: 'ok' },
];

const line = (n: number): LiveLine => ({ time: '00:00:00', who: 'Me', me: true, echo: false, text: `n${n}` });

const settle = () => new Promise((r) => setTimeout(r, 20));

function fakeTime() {
  const timers: { then: () => void; off: boolean }[] = [];
  return {
    after(_ms: number, then: () => void) {
      const t = { then, off: false };
      timers.push(t);
      return () => {
        t.off = true;
      };
    },
    run() {
      for (const t of timers.splice(0)) if (!t.off) t.then();
    },
    waiting: () => timers.filter((t) => !t.off).length,
  };
}

test('the lines are those of the file: in order, Me and Others, echoes marked as the file marks them', () => {
  const lines = linesOf(STARTED, PHRASES, []);
  expect(lines).toEqual([
    { time: '00:00:01', who: 'Me', me: true, echo: false, text: 'bom dia' },
    { time: '00:00:10', who: 'Ana Souza', me: false, echo: false, text: said },
    { time: '00:00:10', who: 'Me (possible echo)', me: true, echo: true, text: said },
    { time: '00:00:20', who: 'Others', me: false, echo: false, text: 'ok' },
  ]);
  const file = renderTranscript(STARTED, meetingPhrases(PHRASES, [])).split('\n');
  expect(lines.map((l) => `[${l.time}] ${l.who}: ${l.text}`)).toEqual(file);
});

test('the time counts from the start of the recording, and past a day the hours go on', () => {
  const late = (start: number, text: string) => ({ channel: 'me' as const, start, end: start + 1, text });
  expect(linesOf(STARTED, [late(0, 'first'), late(100 * 3600 + 5, 'much later')], [])).toEqual([
    { time: '00:00:00', who: 'Me', me: true, echo: false, text: 'first' },
    { time: '100:00:05', who: 'Me', me: true, echo: false, text: 'much later' },
  ]);
});

test('the vocabulary of the file applies to the lines too', () => {
  const vocab = [{ term: 'Anotaçaí', mishearings: ['bom dia'] }];
  expect(linesOf(STARTED, PHRASES, vocab)[0]?.text).toBe('Anotaçaí');
});

test('a change is sent from its first changed line, at most MAX_LINES_PER_PUSH lines a message', () => {
  expect(MAX_LINES_PER_PUSH).toBe(200);
  const before = Array.from({ length: 100 }, (_, i) => line(i));
  const after = [...before.slice(0, 40), ...Array.from({ length: 450 }, (_, i) => line(1000 + i))];
  const pushes = pushesBetween(before, after);
  expect(pushes.map((p) => [p.from, p.lines.length, p.total])).toEqual([
    [40, 200, 490],
    [240, 200, 490],
    [440, 50, 490],
  ]);
  expect(pushes.reduce(applyLines, before)).toEqual(after);
  expect(pushesBetween(after, after)).toEqual([]);
  // Fewer lines than before: the end goes.
  expect(pushesBetween(after, before.slice(0, 10))).toEqual([{ from: 10, total: 10, lines: [] }]);
  expect(pushesBetween(after, before.slice(0, 10)).reduce(applyLines, after)).toEqual(before.slice(0, 10));
});

test('a phrase shows only once the journal has it, and a burst of phrases is read once', () => {
  const time = fakeTime();
  const journal: Phrase[] = [];
  let reads = 0;
  const pushed: LinesPush[] = [];
  const feed = createLiveFeed({
    startedAt: STARTED,
    journal() {
      reads++;
      return [...journal];
    },
    vocabulary: () => [],
    after: time.after,
    push: (p) => pushed.push(p),
  });
  expect(LINES_MS).toBeLessThanOrEqual(500);
  // The event of a phrase the journal does not have yet shows nothing.
  feed.phrase();
  time.run();
  expect(pushed).toEqual([]);
  journal.push(PHRASES[1] as Phrase, PHRASES[0] as Phrase);
  feed.phrase();
  feed.phrase();
  expect(time.waiting()).toBe(1);
  time.run();
  expect(reads).toBe(2);
  expect(pushed.reduce(applyLines, [] as LiveLine[]).map((l) => l.text)).toEqual(['bom dia', said]);
  // A window that opens gets all of them.
  pushed.length = 0;
  feed.all();
  expect(pushed).toEqual([{ from: 0, total: 2, lines: feed.lines() }]);
});

test('a held session empties the lines and hears no more phrases', () => {
  const time = fakeTime();
  const pushed: LinesPush[] = [];
  const feed = createLiveFeed({
    startedAt: STARTED,
    journal: () => PHRASES,
    vocabulary: () => [],
    after: time.after,
    push: (p) => pushed.push(p),
  });
  feed.phrase();
  time.run();
  expect(feed.lines()).toHaveLength(4);
  feed.phrase(); // read after the hold came
  feed.clear();
  expect(pushed.at(-1)).toEqual({ from: 0, total: 0, lines: [] });
  time.run();
  expect(pushed.at(-1)).toEqual({ from: 0, total: 0, lines: [] });
  feed.phrase();
  time.run();
  expect(feed.lines()).toEqual([]);
  feed.all();
  expect(pushed.at(-1)).toEqual({ from: 0, total: 0, lines: [] });
});

test('a journal that cannot be read keeps the lines shown', () => {
  const time = fakeTime();
  let fail = false;
  const feed = createLiveFeed({
    startedAt: STARTED,
    journal() {
      if (fail) throw new Error('EIO');
      return PHRASES;
    },
    vocabulary: () => [],
    after: time.after,
    push() {},
  });
  feed.phrase();
  time.run();
  fail = true;
  feed.phrase();
  time.run();
  expect(feed.lines()).toHaveLength(4);
});

describe('the desk of the live window', () => {
  function desk(
    over: {
      openOnStart?: boolean;
      stampNotes?: () => boolean;
      vocabulary?: () => VocabEntry[];
      journal?: () => Phrase[];
    } = {},
  ) {
    const time = fakeTime();
    const views: LiveView[] = [];
    const pushes: LinesPush[] = [];
    const edits: string[] = [];
    const fresh = serializeMeeting(
      {
        id: 's1',
        title: 'Client Cadence',
        start: STARTED,
        source: 'adhoc',
        attendees: [],
        languages: [],
        speakers: [],
        summary: 'pending',
      },
      {},
    );
    const files = new Map<string, string>();
    let opened = 0;
    let reads = 0;
    const heldDirs = new Set<string>();
    const d = createLiveDesk({
      isHeld: (dir) => heldDirs.has(dir),
      journal: () => {
        reads++;
        return over.journal?.() ?? PHRASES;
      },
      vocabulary: over.vocabulary ?? (() => []),
      after: time.after,
      async edit(id, change) {
        edits.push(id);
        try {
          const before = files.get(id) ?? fresh;
          const next = change(before);
          const changed = next !== before;
          files.set(id, next);
          return { ok: true, path: 'x.md', changed };
        } catch (e) {
          return { ok: false, code: (e as { code: 'io' }).code, warning: '' };
        }
      },
      openOnStart: () => over.openOnStart ?? false,
      ...(over.stampNotes && { stampNotes: over.stampNotes }),
      // As the app's: a window is made, and its page asks what to show only once it has loaded.
      open: () => {
        opened++;
        d.made();
      },
      tellView: (v) => views.push(v),
      tellLines: (p) => pushes.push(p),
    });
    return {
      d,
      time,
      views,
      pushes,
      edits,
      file: (id = 's1') => files.get(id) ?? fresh,
      opened: () => opened,
      reads: () => reads,
      heldDirs,
    };
  }
  const SESSION = { sessionId: 's1', dir: '/sessions/s1', startedAt: STARTED };

  test('with no recording there is nothing to show and nothing is written', async () => {
    const { d, edits } = desk();
    expect(d.opened()).toEqual({ phase: 'none' });
    expect(d.type(0, 'x')).toEqual({ phase: 'none' });
    expect(d.running()).toBe(false);
    await d.save();
    expect(edits).toEqual([]);
  });

  test('a recording that starts opens the window only when the setting says so', () => {
    const off = desk();
    off.d.started(SESSION);
    expect(off.opened()).toBe(0);
    const on = desk({ openOnStart: true });
    on.d.started(SESSION);
    expect(on.opened()).toBe(1);
    expect(on.d.running()).toBe(true);
  });

  test('a window closed before its page asked: the next recording still opens one', async () => {
    const { d, opened } = desk({ openOnStart: true });
    d.started(SESSION);
    expect(opened()).toBe(1);
    // The owner closes it at once; the ask of its page was on its way and comes after the close.
    await d.closed();
    d.opened();
    await d.ended('s1', false);
    d.started({ ...SESSION, sessionId: 's2' });
    expect(opened()).toBe(2);
  });

  test('a window that asked and is still open: a recording that starts uses it and does not open another', async () => {
    const { d, opened } = desk({ openOnStart: true });
    d.started(SESSION);
    d.opened();
    await d.ended('s1', false);
    d.started({ ...SESSION, sessionId: 's2' });
    expect(opened()).toBe(1);
  });

  test('the main language shows while it records, as the recording service says it, and a change is told', () => {
    const { d, views } = desk();
    d.started(SESSION);
    expect(d.view()).not.toHaveProperty('language');
    d.language('s1', 'pt');
    expect(d.view()).toMatchObject({ phase: 'live', language: 'pt' });
    expect(views.at(-1)).toMatchObject({ language: 'pt' });
    const told = views.length;
    d.language('s1', 'pt');
    expect(views.length).toBe(told);
    d.language('s1', 'en');
    expect(views.at(-1)).toMatchObject({ phase: 'live', language: 'en' });
    // Of another session, nothing; once it no longer runs, none.
    d.language('other', 'auto');
    expect(d.view()).toMatchObject({ language: 'en' });
    d.language('s1', undefined);
    expect(d.view()).not.toHaveProperty('language');
  });

  test('the language it starts with shows at once, before the service says anything', () => {
    const { d, views } = desk();
    d.started({ ...SESSION, language: 'en' });
    expect(views.at(-1)).toMatchObject({ phase: 'live', language: 'en' });
  });

  test('the language is not offered once the recording is over', async () => {
    const { d } = desk();
    d.started(SESSION);
    d.language('s1', 'en');
    await d.ended('s1', false);
    expect(d.view().phase).toBe('over');
    expect(d.view()).not.toHaveProperty('language');
  });

  test('the note stamps count from the start while the notes can be typed, held too, and the switch is told', async () => {
    let on = true;
    const { d, views } = desk({ stampNotes: () => on });
    expect(d.view()).not.toHaveProperty('stampFrom');
    d.started(SESSION);
    expect(views.at(-1)).toMatchObject({ phase: 'live', stampFrom: STARTED });
    expect(d.type(0, 'x')).toMatchObject({ stampFrom: STARTED });
    // A never-record rule holds it: the notes go on, and so does the count.
    d.held('s1');
    expect(views.at(-1)).toMatchObject({ phase: 'live', held: true, stampFrom: STARTED });
    // The switch turned off and on while it records: the window is told each time, and only then.
    const told = views.length;
    d.settingsChanged();
    expect(views).toHaveLength(told);
    on = false;
    d.settingsChanged();
    expect(views).toHaveLength(told + 1);
    expect(views.at(-1)).not.toHaveProperty('stampFrom');
    on = true;
    d.settingsChanged();
    expect(views.at(-1)).toMatchObject({ stampFrom: STARTED });
    // Over: nothing to count from.
    await d.ended('s1', true);
    expect(d.view().phase).toBe('held');
    expect(d.view()).not.toHaveProperty('stampFrom');
  });

  test('a held recording takes images as it takes notes; once it is over, its images are still shown and none is taken', async () => {
    const { d, views } = desk();
    expect(d.imageSession()).toBeUndefined();
    d.started(SESSION);
    expect(d.imageSession()).toEqual({ id: 's1', startedAt: STARTED, typing: true, shown: false });
    expect(views.at(-1)).toMatchObject({ phase: 'live', meetingId: 's1' });
    // A never-record rule holds it: the notes go on, and so do the images.
    d.held('s1');
    expect(d.imageSession()).toEqual({ id: 's1', startedAt: STARTED, typing: true, shown: false });
    expect(d.view()).toMatchObject({ phase: 'live', held: true, meetingId: 's1' });
    await d.ended('s1', true);
    expect(d.imageSession()).toEqual({ id: 's1', startedAt: STARTED, typing: false, shown: false });
    expect(d.view()).toMatchObject({ phase: 'held', meetingId: 's1' });
  });

  test('without the setting there are no note stamps', () => {
    const { d } = desk();
    d.started(SESSION);
    expect(d.view()).not.toHaveProperty('stampFrom');
  });

  test('phrases of the recording reach the window in order, those of another session do not', async () => {
    const { d, time, pushes } = desk();
    d.started(SESSION);
    d.opened();
    time.run();
    d.phrase('another');
    expect(time.waiting()).toBe(0);
    d.phrase('s1');
    time.run();
    expect(pushes.reduce(applyLines, [] as LiveLine[]).map((l) => l.time)).toEqual([
      '00:00:01',
      '00:00:10',
      '00:00:10',
      '00:00:20',
    ]);
    // A window that opens again is told all of them.
    await d.closed();
    pushes.length = 0;
    d.made();
    d.opened();
    time.run();
    await settle();
    expect(pushes.reduce(applyLines, [] as LiveLine[])).toHaveLength(4);
  });

  test('after the recording ends the window is read only and says the notes are in the file', async () => {
    const { d, file } = desk();
    d.started(SESSION);
    d.type(0, 'my note');
    await d.ended('s1', false);
    expect(d.view()).toMatchObject({ phase: 'over', text: 'my note', saved: 'saved' });
    expect(readMyNotes(file())).toBe('my note');
    d.type(d.view().phase === 'none' ? 0 : (d.view() as { revision: number }).revision, 'later');
    await d.save();
    expect(readMyNotes(file())).toBe('my note');
    expect(d.running()).toBe(false);
  });

  test('a word may be corrected while it records, not once it is stopping, over or held', async () => {
    const { d, views } = desk();
    expect(d.correctable()).toBe(false);
    d.started(SESSION);
    expect(d.view()).toMatchObject({ phase: 'live', correct: true });
    expect(d.correctable()).toBe(true);
    // The owner stopped it: the file's end is being written, so a correction would no longer reach it.
    d.stopping('s1');
    expect(d.view()).not.toHaveProperty('correct');
    expect(views.at(-1)).not.toHaveProperty('correct');
    expect(d.correctable()).toBe(false);
    await d.ended('s1', false);
    expect(d.correctable()).toBe(false);

    d.started({ ...SESSION, sessionId: 's2' });
    expect(d.correctable()).toBe(true);
    d.held('s2');
    expect(d.view()).toMatchObject({ phase: 'live', held: true });
    expect(d.view()).not.toHaveProperty('correct');
    expect(d.correctable()).toBe(false);
  });

  test('a change of the vocabulary renders the lines again at once, with no phrase', () => {
    let vocab: VocabEntry[] = [];
    const { d, time, pushes } = desk({ vocabulary: () => vocab });
    d.started(SESSION);
    d.opened();
    time.run();
    const shown = () => pushes.reduce(applyLines, [] as LiveLine[]).map((l) => l.text);
    expect(shown()).toContain(said);
    vocab = [{ term: 'Kickoff', mishearings: ['meeting'] }];
    d.settingsChanged();
    expect(shown().filter((t) => t.includes('Kickoff'))).toHaveLength(2);
    expect(shown().some((t) => t.includes('meeting'))).toBe(false);
    // Nothing else changed: nothing more is sent.
    const sent = pushes.length;
    d.settingsChanged();
    expect(pushes.length).toBe(sent);
  });

  test("whether a vocabulary would change a line of the window's recording", () => {
    let asked = 0;
    const { d } = desk({
      vocabulary: () => {
        asked++;
        return [];
      },
    });
    expect(d.reaches([], 'meeting')).toBeUndefined();
    d.started(SESSION);
    expect(d.reaches([{ term: 'Kickoff', mishearings: ['meeting'] }], 'meeting')).toBe(true);
    // Text in no phrase: answered from a quick look, nothing is rendered (the vocabulary is not even asked).
    asked = 0;
    expect(d.reaches([{ term: 'Kickoff', mishearings: ['nowhere'] }], 'nowhere')).toBe(false);
    expect(asked).toBe(0);
    // Across two phrases is not in one phrase: the vocabulary corrects each phrase.
    expect(d.reaches([{ term: 'Kickoff', mishearings: ['plan ok'] }], 'plan ok')).toBe(false);
    const broken = desk({
      journal: () => {
        throw new Error('unreadable');
      },
    });
    broken.d.started(SESSION);
    expect(broken.d.reaches([{ term: 'Kickoff', mishearings: ['meeting'] }], 'meeting')).toBeUndefined();
  });

  test('a held session: the transcript pane empties, the notes stay in My notes', async () => {
    const { d, time, pushes, file } = desk();
    d.started(SESSION);
    d.opened();
    d.phrase('s1');
    time.run();
    d.type(0, 'typed during the call');
    await d.ended('s1', true);
    expect(pushes.reduce(applyLines, [] as LiveLine[])).toEqual([]);
    expect(d.view()).toMatchObject({ phase: 'held', text: 'typed during the call' });
    expect(readMyNotes(file())).toBe('typed during the call');
  });

  test('closing the window saves at once; stopping saves before the file is finished', async () => {
    const { d, file } = desk();
    d.started(SESSION);
    d.type(0, 'before the close');
    await d.closed();
    expect(readMyNotes(file())).toBe('before the close');
    d.type((d.view() as { revision: number }).revision, 'before the stop');
    expect(d.pending()).toBe(true);
    d.stopping('s1');
    await settle();
    expect(readMyNotes(file())).toBe('before the stop');
    expect(d.pending()).toBe(false);
  });

  test('notes are kept in the session folder as typed, and the end of the meeting waits for them', async () => {
    const kept: unknown[] = [];
    const { d, file } = desk();
    const withCopy = createLiveDesk({
      journal: () => [],
      vocabulary: () => [],
      after: () => () => {},
      edit: async () => ({ ok: false, code: 'locked', warning: '' }),
      openOnStart: () => false,
      open() {},
      tellView() {},
      tellLines() {},
      keepNotes: (dir, notes) => kept.push([dir, notes]),
      dropNotes: (dir) => kept.push([dir, 'dropped']),
    });
    withCopy.started(SESSION);
    withCopy.type(0, 'typed');
    expect(kept).toEqual([['/sessions/s1', { sessionId: 's1', base: '', text: 'typed' }]]);
    await withCopy.flush('s1'); // the file is locked: the copy stays
    expect(kept.filter((k) => (k as unknown[])[1] === 'dropped')).toEqual([]);

    d.started(SESSION);
    d.type(0, 'the last words');
    await d.flush('s1');
    expect(readMyNotes(file())).toBe('the last words');
    await d.flush('another');
  });

  test('no transcript is read while no window is open; the window reads it when it opens', async () => {
    const { d, time, reads, pushes } = desk();
    d.started(SESSION);
    d.phrase('s1');
    d.phrase('s1');
    time.run();
    expect(reads()).toBe(0);
    d.opened();
    time.run();
    expect(reads()).toBe(1);
    expect(pushes.reduce(applyLines, [] as LiveLine[])).toHaveLength(4);
    await d.closed();
    d.phrase('s1');
    time.run();
    expect(reads()).toBe(1);
  });

  test("a held recording's lines leave as soon as the hold is known; the notes go on being saved", async () => {
    const { d, time, pushes, file } = desk();
    d.started(SESSION);
    d.opened();
    time.run();
    expect(pushes.reduce(applyLines, [] as LiveLine[])).toHaveLength(4);
    d.held('s1');
    d.held('another');
    expect(pushes.reduce(applyLines, [] as LiveLine[])).toEqual([]);
    expect(d.view()).toMatchObject({ phase: 'live', held: true });
    d.phrase('s1');
    time.run();
    expect(pushes.reduce(applyLines, [] as LiveLine[])).toEqual([]);
    d.type((d.view() as { revision: number }).revision, 'still mine');
    await d.save();
    expect(readMyNotes(file())).toBe('still mine');
  });

  test('a hold the owner lifts brings the lines back; one that stays, or a deleted recording, does not', async () => {
    const { d, time, pushes, heldDirs } = desk();
    d.started(SESSION);
    d.opened();
    time.run();
    heldDirs.add(SESSION.dir);
    d.holds([SESSION.sessionId]);
    await d.ended('s1', true);
    expect(d.view()).toMatchObject({ phase: 'held' });
    expect(pushes.reduce(applyLines, [] as LiveLine[])).toEqual([]);
    // Gone from the list while its folder is still held (deleted, or not decided on disk): it stays held.
    d.holds([]);
    expect(d.view()).toMatchObject({ phase: 'held' });
    expect(pushes.reduce(applyLines, [] as LiveLine[])).toEqual([]);
    // Kept: the hold is gone from the disk too.
    d.holds([SESSION.sessionId]);
    heldDirs.delete(SESSION.dir);
    d.holds([]);
    expect(d.view()).toMatchObject({ phase: 'over' });
    expect((d.view() as { held?: true }).held).toBeUndefined();
    expect(pushes.reduce(applyLines, [] as LiveLine[])).toHaveLength(4);
  });

  test('a recording that was never listed as held is not released by an empty list', async () => {
    const { d, time, pushes } = desk();
    d.started(SESSION);
    d.opened();
    time.run();
    await d.ended('s1', true);
    d.holds([]);
    expect(d.view()).toMatchObject({ phase: 'held' });
    expect(pushes.reduce(applyLines, [] as LiveLine[])).toEqual([]);
  });

  test('a window left open: the next recording opens empty, and text typed for the last one is refused', async () => {
    const { d, views, file } = desk();
    d.started(SESSION);
    d.type(0, 'notes of meeting one');
    await d.ended('s1', false);
    const old = (d.view() as { revision: number }).revision;
    d.started({ ...SESSION, sessionId: 's2' });
    const next = d.view() as { revision: number; text: string };
    expect(next.text).toBe('');
    expect(next.revision).toBeGreaterThan(old);
    expect(views.at(-1)).toMatchObject({ phase: 'live', text: '', revision: next.revision });
    d.type(old, 'notes of meeting one x');
    await d.save();
    expect(d.view()).toMatchObject({ text: '' });
    expect(readMyNotes(file('s2'))).toBe('');
    expect(readMyNotes(file('s1'))).toBe('notes of meeting one');
  });

  test('a new recording takes the window over', async () => {
    const { d, views } = desk();
    d.started(SESSION);
    d.type(0, 'first');
    await d.ended('s1', false);
    d.started({ ...SESSION, sessionId: 's2' });
    expect(d.view()).toMatchObject({ phase: 'live', text: '' });
    expect(views.at(-1)).toMatchObject({ phase: 'live', text: '' });
  });
});

describe('fillers of the other language', () => {
  const MIXED: Phrase[] = [
    { channel: 'me', start: 2, end: 4, text: 'bom dia, vamos começar' },
    { channel: 'others', start: 8, end: 8.3, text: 'Yeah.' },
    { channel: 'others', start: 40, end: 44, text: 'we can go on in English now' },
    { channel: 'others', start: 50, end: 50.3, text: 'Né?' },
    { channel: 'me', start: 55, end: 55.3, text: 'Yeah.' },
  ];
  const timeline = { language: 'pt', languageChanges: [{ atSec: 30, language: 'en' }] };

  test('the window leaves out what the file leaves out, by the language in force at each line', () => {
    const lines = linesOf(STARTED, MIXED, [], timeline);
    expect(lines.map((l) => `[${l.time}] ${l.who}: ${l.text}`)).toEqual(
      renderTranscript(STARTED, meetingPhrases(MIXED, [], timeline)).split('\n'),
    );
    expect(lines.map((l) => l.text)).toEqual([
      'bom dia, vamos começar',
      'we can go on in English now',
      'Yeah.',
    ]);
  });

  function deskWith(timelineOf?: (dir: string) => unknown) {
    const pushes: LinesPush[] = [];
    const d = createLiveDesk({
      journal: () => MIXED,
      vocabulary: () => [],
      ...(timelineOf && { timeline: timelineOf as never }),
      // Only the feed's own reads are run, at once: the notes keeper's timers are not needed here.
      after: (ms, then) => {
        if (ms === 0) then();
        return () => {};
      },
      edit: async () => ({ ok: true, path: 'x.md', changed: false }),
      openOnStart: () => false,
      open() {},
      tellView() {},
      tellLines: (p) => pushes.push(p),
    });
    return { d, texts: () => (pushes.at(-1)?.lines ?? []).map((l) => l.text) };
  }
  const SESSION = { sessionId: 's1', dir: '/sessions/s1', startedAt: STARTED, language: 'pt' as const };

  test('the desk reads the language and its changes of the session as they are now', () => {
    const dirs: string[] = [];
    const { d, texts } = deskWith((dir) => {
      dirs.push(dir);
      return timeline;
    });
    d.started(SESSION);
    d.opened();
    expect(texts()).toEqual(['bom dia, vamos começar', 'we can go on in English now', 'Yeah.']);
    expect(dirs.at(-1)).toBe('/sessions/s1');
  });

  test('without the session, or when it cannot be read, the language the recording started with', () => {
    const inPortuguese = ['bom dia, vamos começar', 'we can go on in English now', 'Né?'];
    for (const timelineOf of [
      undefined,
      () => undefined,
      () => {
        throw new Error('busy');
      },
    ]) {
      const { d, texts } = deskWith(timelineOf);
      d.started(SESSION);
      d.opened();
      expect(texts()).toEqual(inPortuguese);
    }
  });
});
