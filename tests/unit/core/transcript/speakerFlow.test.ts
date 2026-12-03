import { describe, expect, test } from 'vitest';
import { normalizeEventKitEvent } from '../../../../src/core/calendar/event.ts';
import { onlyOther } from '../../../../src/core/calendar/onlyOther.ts';
import {
  parseMeeting,
  renderTranscript,
  serializeMeeting,
  updateFront,
} from '../../../../src/core/meetingFile/format.ts';
import { findShortFront, readFront } from '../../../../src/core/meetingFile/frontmatter.ts';
import { readOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import type { PiecePrint } from '../../../../src/core/stt/protocol.ts';
import type { WindowRead } from '../../../../src/core/transcript/callWindow.ts';
import type { LiveTurn } from '../../../../src/core/transcript/liveVoices.ts';
import {
  asOnePerson,
  asSeenInWindow,
  createSpeakerFlow,
  NAME_PROBLEMS,
  relabelText,
  type SpeakerFlowDeps,
  tooManyVoices,
  unheardAs,
} from '../../../../src/core/transcript/speakerFlow.ts';
import type { SpeakerFile } from '../../../../src/core/transcript/speakers.ts';
import { createVoiceMemory } from '../../../../src/core/transcript/voiceMemory.ts';
import type { MeetingFront, Phrase } from '../../../../src/shared/types.ts';
import { fakeCipher } from './voiceCipher.ts';

const START = '2026-11-24T15:00:00-03:00';
const phrases: Phrase[] = [
  { channel: 'me', start: 1, end: 2, text: 'bom dia' },
  { channel: 'others', start: 3, end: 5, text: 'hello there' },
  { channel: 'others', start: 8, end: 9, text: 'and me too' },
];
const turns = [
  { start: 2.5, end: 6, speaker: 'S1' },
  { start: 7, end: 10, speaker: 'S2' },
];
const front: MeetingFront = {
  id: 's1',
  title: 'Weekly',
  start: START,
  source: 'calendar',
  attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }, { email: 'bruno@example.com' }],
  organizer: { name: 'Carla Dias' },
  languages: ['en'],
  speakers: ['Me', 'Others'],
  summary: 'off',
};
const fileOf = (shown: Phrase[]) =>
  serializeMeeting(front, { Transcript: renderTranscript(START, shown), 'My notes': 'mine' });
/** The line the real writer gives phrase `i` of the fixture when its voice is `who`. */
const lineOf = (i: number, who: string): string => {
  const phrase = phrases[i] as Phrase;
  return renderTranscript(START, [who === 'Me' || who === 'Others' ? phrase : { ...phrase, speaker: who }]);
};

type World = SpeakerFlowDeps & {
  file: string;
  saved: Map<string, SpeakerFile>;
  asked: { sessionId: string; wavPath: string; seconds: number }[];
  wavs: Set<string>;
  held: Set<string>;
  marked: Set<string>;
  logs: string[];
  /** The voice memory file, encrypted with `cipher`. */
  voiceData: Uint8Array | undefined;
  cipher: ReturnType<typeof fakeCipher>;
  memoryOn: boolean;
  editFails: boolean;
  seconds: number;
  holdAtWrite: boolean;
  /** The live voices kept for each session folder, as the side file holds them. */
  live: Map<string, LiveTurn[]>;
  /** The names voice memory gave them, by voice, kept in the same file. */
  liveNamed: Map<string, Map<number, string>>;
  namesFail: boolean;
  liveFails: boolean;
  models: boolean;
  phrases: Phrase[];
  /** The session is still being transcribed (a catch-up, say). */
  busy: boolean;
};

function world(): World {
  const cipher = fakeCipher();
  const w: World = {
    file: fileOf(phrases),
    saved: new Map(),
    asked: [],
    wavs: new Set(),
    held: new Set(),
    marked: new Set(),
    logs: [],
    voiceData: undefined,
    cipher,
    memoryOn: false,
    editFails: false,
    seconds: 10,
    holdAtWrite: false,
    live: new Map(),
    liveNamed: new Map(),
    namesFail: false,
    liveNames: (dir) => w.liveNamed.get(dir) ?? new Map(),
    keepLiveName(dir, voice, name) {
      if (w.namesFail) throw Object.assign(new Error('x'), { code: 'ENOSPC' });
      const names = w.liveNamed.get(dir) ?? new Map<number, string>();
      if (!names.has(voice)) names.set(voice, name);
      w.liveNamed.set(dir, names);
    },
    liveFails: false,
    models: true,
    phrases,
    busy: false,
    transcribing: () => w.busy,
    liveTurns: (dir) => w.live.get(dir),
    keepLiveTurns(dir, turns) {
      if (w.liveFails) throw Object.assign(new Error('x'), { code: 'ENOSPC' });
      w.live.set(dir, [...(w.live.get(dir) ?? []), ...structuredClone(turns)]);
    },
    isHeld: (dir) => w.held.has(dir),
    ready: () => w.models,
    othersSeconds: () => w.seconds,
    async makeWav(dir) {
      w.wavs.add(dir);
      return `${dir}/speakers.wav`;
    },
    dropWav: (dir) => void w.wavs.delete(dir),
    diarize: (session, wavPath, seconds) => w.asked.push({ sessionId: session.sessionId, wavPath, seconds }),
    load: (dir) => w.saved.get(dir),
    mark(dir, on) {
      if (on) w.marked.add(dir);
      else w.marked.delete(dir);
    },
    markedSessions: () => [...w.marked].map((dir) => ({ sessionId: dir.split('/').at(-1) ?? '', dir })),
    save: (dir, file) => void w.saved.set(dir, structuredClone(file)),
    journal: () => w.phrases,
    meeting: () => ({ startedAt: START, front }),
    async edit(_session, change) {
      if (w.editFails) return false;
      // A hold may come between the check before the write and the write itself.
      if (w.holdAtWrite) w.held.add(session.dir);
      w.file = change(w.file);
      return true;
    },
    vocabulary: () => [],
    memory: createVoiceMemory({
      on: () => w.memoryOn,
      cipher,
      store: {
        read: () => w.voiceData,
        write: (t) => {
          w.voiceData = t;
        },
        remove: () => {
          w.voiceData = undefined;
        },
      },
    }),
    remembering: () => w.memoryOn,
    log: (code) => w.logs.push(code),
  };
  return w;
}
const session = { sessionId: 's1', dir: '/sessions/s1' };
const transcriptOf = (w: World) => readOwnedSection(w.file, 'Transcript').split('\n');
const speakersOf = (w: World) => {
  const { yamlStart, yamlEnd } = findShortFront(w.file);
  return readFront(w.file.slice(yamlStart, yamlEnd)).speakers;
};

test('a finished transcript is diarized, and the file shows the voices', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  expect(w.asked).toEqual([{ sessionId: 's1', wavPath: '/sessions/s1/speakers.wav', seconds: 10 }]);
  expect(flow.running()).toEqual(['s1']);
  await flow.diarized('s1', turns);
  expect(transcriptOf(w)).toEqual([lineOf(0, 'Me'), lineOf(1, 'Speaker 1'), lineOf(2, 'Speaker 2')]);
  expect(speakersOf(w)).toEqual(['Me', 'Speaker 1', 'Speaker 2']);
  expect(w.saved.get(session.dir)).toEqual({ turns, names: {} });
  expect(w.wavs.size).toBe(0);
  expect(flow.running()).toEqual([]);
});

test('held sessions are never diarized', async () => {
  const w = world();
  w.held.add(session.dir);
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  expect(w.asked).toEqual([]);
  expect(w.wavs.size).toBe(0);
  // A hold that came while it was diarized: nothing of the turns is kept or shown.
  w.held.clear();
  await flow.transcribed(session);
  w.held.add(session.dir);
  const before = w.file;
  await flow.diarized('s1', turns);
  expect(w.file).toBe(before);
  expect(w.saved.size).toBe(0);
  expect(w.wavs.size).toBe(0);
});

test('a diarize that fails or hangs leaves the file as it was', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  const before = w.file;
  await flow.transcribed(session);
  // A hang ends as a failure of the service once its restarts are spent (core/stt/service.ts).
  flow.failed('s1');
  expect(w.file).toBe(before);
  expect(w.wavs.size).toBe(0);
  expect(w.saved.size).toBe(0);
  expect(flow.running()).toEqual([]);
  // What a process says late of it changes nothing either.
  await flow.diarized('s1', turns);
  expect(w.file).toBe(before);
});

test('without the speaker models, or once diarized, nothing is asked', async () => {
  const w = world();
  w.ready = () => false;
  await createSpeakerFlow(w).transcribed(session);
  expect(w.asked).toEqual([]);
  const v = world();
  v.saved.set(session.dir, { turns, names: {} });
  await createSpeakerFlow(v).transcribed(session);
  expect(v.asked).toEqual([]);
});

test('a WAV that cannot be made is a log line with a code, and no diarization', async () => {
  const w = world();
  w.makeWav = () => Promise.reject(Object.assign(new Error('/secret/path Ana'), { code: 'ENOSPC' }));
  await createSpeakerFlow(w).transcribed(session);
  expect(w.asked).toEqual([]);
  expect(w.logs).toEqual(['speakers: no audio ENOSPC']);
});

test('later renders keep the voices and the names', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns);
  expect(await flow.name(session, 'S1', 'Ana Souza')).toEqual({ ok: true });
  expect(flow.label(session.dir, phrases).map((p) => p.speaker)).toEqual([
    undefined,
    'Ana Souza',
    'Speaker 2',
  ]);
});

test('naming a label renames it in the file and keeps the name', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns);
  expect(await flow.name(session, 'S2', 'Ana Souza')).toEqual({ ok: true });
  expect(transcriptOf(w)).toContain(lineOf(2, 'Ana Souza'));
  expect(speakersOf(w)).toEqual(['Me', 'Speaker 1', 'Ana Souza']);
  expect(w.saved.get(session.dir)?.names).toEqual({ S2: 'Ana Souza' });
  // Two labels the owner says are one person are renamed together after that.
  expect(await flow.name(session, 'S1', 'Ana Souza')).toEqual({ ok: true });
  expect(await flow.name(session, 'S1', 'Bruno Lima')).toEqual({ ok: true });
  expect(w.saved.get(session.dir)?.names).toEqual({ S1: 'Bruno Lima', S2: 'Bruno Lima' });
  expect(speakersOf(w)).toEqual(['Me', 'Bruno Lima']);
  expect(await flow.name(session, 'S9', 'Ana Souza')).toMatchObject({ ok: false });
  expect(await flow.name(session, 'S1', '   ')).toMatchObject({ ok: false });
});

test('the view offers the invite list and the labels', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns);
  await flow.name(session, 'S1', 'Ana Souza');
  expect(flow.view(session)).toEqual({
    sessionId: 's1',
    title: 'Weekly',
    start: START,
    invitees: ['Ana Souza', 'bruno@example.com', 'Carla Dias'],
    // What the page writes beside each box is what a file written by this version shows for a voice without a name.
    labels: [
      { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza' },
      { label: 'S2', shown: 'Speaker 2' },
    ],
  });
});

test('with voice memory on, the very voice the owner named has its name in a later meeting, marked as given by voice', async () => {
  const w = world();
  w.memoryOn = true;
  const flow = createSpeakerFlow(w);
  const ana = [0.9, 0.1, 0.2];
  await flow.transcribed(session);
  await flow.diarized('s1', turns, [
    { speaker: 'S1', print: ana },
    { speaker: 'S2', print: [0, 1, 0] },
  ]);
  await flow.name(session, 'S1', 'Ana Souza');
  const next = { sessionId: 's2', dir: '/sessions/s2' };
  await flow.transcribed(next);
  // Twelve seconds of it: long enough for a name by voice (LIVE_NAME_SEC).
  await flow.diarized('s2', [{ start: 0, end: 12, speaker: 'S1' }], [{ speaker: 'S1', print: ana }]);
  // The very same voice: it is known, so the name is written and marked as given by voice.
  expect(flow.view(next)?.labels).toEqual([
    { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza', byVoice: true },
  ]);
});

test('a voice that is only somewhat like a named one is suggested, as before, and no name is written', async () => {
  const w = world();
  w.memoryOn = true;
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns, [{ speaker: 'S1', print: [1, 0] }]);
  await flow.name(session, 'S1', 'Ana Souza');
  const next = { sessionId: 's2', dir: '/sessions/s2' };
  await flow.transcribed(next);
  // 0.65 alike: over the bar of a suggestion (0.6), under the bar of a name by voice (0.7).
  const somewhat = [0.65, Math.sqrt(1 - 0.65 * 0.65)];
  await flow.diarized('s2', [{ start: 0, end: 9, speaker: 'S1' }], [{ speaker: 'S1', print: somewhat }]);
  expect(flow.view(next)?.labels).toEqual([{ label: 'S1', shown: 'Speaker 1', suggestion: 'Ana Souza' }]);
  expect(w.saved.get(next.dir)).toEqual({ turns: [{ start: 0, end: 9, speaker: 'S1' }], names: {} });
});

test('with voice memory off, nothing of a voice is written', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns, [{ speaker: 'S1', print: [1, 0] }]);
  await flow.name(session, 'S1', 'Ana Souza');
  expect(w.voiceData).toBeUndefined();
  expect(JSON.stringify([...w.saved.values()])).not.toContain('print');
});

test('relabelText changes the Transcript and the speakers key only', async () => {
  const text = fileOf(phrases).replace('mine', '[15:00:03] Others: my own copy');
  const out = relabelText(
    text,
    START,
    phrases.map((p, i) => (i === 1 ? { ...p, speaker: 'S1' } : p)),
    [],
  );
  expect(out).toContain('[15:00:03] Others: my own copy');
  expect(out).toContain(lineOf(1, 'S1'));
  expect(out).toContain('speakers: [Me, S1, Others]');
});

test('a diarization cut by a crash or a quit runs again at the next launch, once', async () => {
  const w = world();
  await createSpeakerFlow(w).transcribed(session);
  expect(w.marked).toEqual(new Set([session.dir]));
  // The app ends before the turns come. At the next launch:
  w.asked.length = 0;
  const next = createSpeakerFlow(w);
  await next.resume();
  await next.resume();
  expect(w.asked.map((a) => a.sessionId)).toEqual(['s1']);
  expect(next.running()).toEqual(['s1']);
  await next.diarized('s1', turns);
  expect(w.marked.size).toBe(0);
  expect(transcriptOf(w)).toContain(lineOf(1, 'Speaker 1'));
  // Done: no launch after that asks again.
  w.asked.length = 0;
  await createSpeakerFlow(w).resume();
  expect(w.asked).toEqual([]);
});

test('a session held since is not diarized again at launch, and one that failed is not retried', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  w.held.add(session.dir);
  w.asked.length = 0;
  const launch = createSpeakerFlow(w);
  await launch.resume();
  expect(w.asked).toEqual([]);
  // Once per launch: kept again by the owner, it waits for the next one.
  w.held.clear();
  await launch.resume();
  expect(w.asked).toEqual([]);
  const again = createSpeakerFlow(w);
  await again.resume();
  again.failed('s1');
  expect(w.marked.size).toBe(0);
  w.asked.length = 0;
  await createSpeakerFlow(w).resume();
  expect(w.asked).toEqual([]);
});

const REFUSED =
  'A voice cannot be named Me or Others, or Speaker or S and a number: those are the labels Anotaçaí writes.';

test.each([
  ['Me'],
  ['me'],
  [' Me (possible echo) '],
  ['Others'],
  ['S2'],
  ['s12'],
  ['Speaker 2'],
  ['speaker  12'],
  ['Speaker 1 (other)'],
  // A character nobody sees, an accent stuck on, or a digit of another script: it would read as a label.
  ['Speaker\u200b 4'],
  ['Spe\u200baker 4'],
  ['Speaker 4\u0301'],
  ['Speaker \u0661'],
  ['S\u200b1'],
  ['Others\u200b'],
  // Letters that show as nothing: the Hangul fillers and the blank of Braille.
  ['Speaker\u3164 4'],
  // In the place of the space, where it shows as one.
  ['Speaker\u31644'],
  ['Speaker\u28004'],
  ['Speaker\uffa04'],
  ['S\u115f1'],
  ['Me\u3164(possible echo)'],
  // A sign of music that shows as nothing.
  ['S\u{1D159}1'],
  ['Others\u{1D159}'],
  ['Speaker \u115f4'],
  ['Speaker 4\u2800'],
  ['Others\uffa0'],
  // Letters of another script that look like the label's (Unicode's list): Cyrillic, Greek, Cherokee.
  ['\u041c\u0435'],
  ['\u039c\u0395'],
  ['\u13b7\u13ac'],
  ['\u041eth\u0435r\u0455'],
  ['\u0405\u0440\u0435\u0430k\u0435r 1'],
  ['M\u0435 (\u0440\u043e\u0455\u0455ibl\u0435 \u0435\u0441h\u043e)'],
  ['\u0405\u0661'],
  // A digit by a letter, and a letter by a digit, where many fonts show no difference.
  ['0thers'],
  ['Speaker l'],
  ['Speaker I'],
  ['Speaker O'],
  ['Me (possibIe echo)'],
  // A zero of another script for the o (Kannada, Devanagari), and a mark that looks like one (Telugu).
  ['\u0ce6thers'],
  ['Me (p\u0966ssible ech\u0966)'],
  ['\u0c02thers'],
  ['Speaker \u0ce6'],
])('the name %j is refused with a sentence, and nothing changes', async (name) => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns);
  const before = w.file;
  expect(await flow.name(session, 'S1', name)).toEqual({ ok: false, problem: REFUSED });
  expect(w.file).toBe(before);
  expect(w.saved.get(session.dir)?.names).toEqual({});
});

test.each([
  // Real names next to the labels: S and letters is no kept label, and a name in another script stays one.
  ['So'],
  ['Sol'],
  ['Sl'],
  ['Mel'],
  ['Otto'],
  ['Li'],
  ['Io'],
  ['\u0410\u043d\u043d\u0430'],
  ['\u041c\u0430\u0440\u0438\u044f'],
  ['\u041c\u0435\u043b'],
  ['\u039c\u03b1\u03c1\u03af\u03b1'],
  ['\u054d\u0578\u0576\u0561'],
  // A name with the mark that looks like an o, and one with accents.
  ['\u0c30\u0c3e\u0c02'],
  ['Jos\u00e9 Otto'],
])("the name %j is a name: letters that look like a label's do not make it one", async (name) => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns);
  expect(await flow.name(session, 'S1', name)).toEqual({ ok: true });
  expect(w.saved.get(session.dir)?.names).toEqual({ S1: name });
});

test('a name is kept as the file writes it, and the file is rendered from the journal, not edited', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns);
  expect(await flow.name(session, 'S1', '  Ana   Souza ')).toEqual({ ok: true });
  expect(w.saved.get(session.dir)?.names).toEqual({ S1: 'Ana Souza' });
  expect(transcriptOf(w)).toContain(lineOf(1, 'Ana Souza'));
  // A colon would end the label in the line: it is written as the Transcript writes it.
  expect(await flow.name(session, 'S2', 'Bruno: Lima')).toEqual({ ok: true });
  expect(w.saved.get(session.dir)?.names).toEqual({ S1: 'Ana Souza', S2: 'Bruno Lima' });
  expect(transcriptOf(w)).toEqual([lineOf(0, 'Me'), lineOf(1, 'Ana Souza'), lineOf(2, 'Bruno Lima')]);
  expect(speakersOf(w)).toEqual(['Me', 'Ana Souza', 'Bruno Lima']);
  expect(w.file).toBe(
    relabelText(
      fileOf(phrases),
      START,
      phrases.map((p, i) =>
        i === 1 ? { ...p, speaker: 'Ana Souza' } : i === 2 ? { ...p, speaker: 'Bruno Lima' } : p,
      ),
      [],
    ),
  );
});

test('labels the owner gave one name are renamed together, from the journal', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns);
  await flow.name(session, 'S1', 'Ana Souza');
  // S2 is named what S1 is called now: the owner says they are one person.
  await flow.name(session, 'S2', 'Ana Souza');
  await flow.name(session, 'S2', 'Bruno Lima');
  expect(w.saved.get(session.dir)?.names).toEqual({ S1: 'Bruno Lima', S2: 'Bruno Lima' });
  expect(transcriptOf(w).filter((l) => l.includes('Bruno Lima'))).toHaveLength(2);
});

test('voice memory learns a name only once the file holds it', async () => {
  const w = world();
  w.memoryOn = true;
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns, [{ speaker: 'S1', print: [1, 0] }]);
  w.editFails = true;
  expect(await flow.name(session, 'S1', 'Ana Souza')).toMatchObject({ ok: false });
  expect(w.voiceData).toBeUndefined();
  w.editFails = false;
  expect(await flow.name(session, 'S1', 'Ana Souza')).toEqual({ ok: true });
  expect((await w.cipher.decrypt(Buffer.from(w.voiceData ?? []))).text).toContain('Ana Souza');
});

test('delete-all also forgets the prints of this run', async () => {
  const w = world();
  w.memoryOn = true;
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns, [{ speaker: 'S1', print: [1, 0] }]);
  flow.forgetVoices();
  await flow.name(session, 'S1', 'Ana Souza');
  expect(w.voiceData).toBeUndefined();
});

test('with voice memory off, no prints are asked for or kept', async () => {
  const w = world();
  const asked: boolean[] = [];
  w.diarize = (_s, _p, _sec, prints) => asked.push(prints);
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns, [{ speaker: 'S1', print: [1, 0] }]);
  // Switched on after: this meeting has no print to learn from.
  w.memoryOn = true;
  await flow.name(session, 'S1', 'Ana Souza');
  expect(w.voiceData).toBeUndefined();
  await flow.transcribed({ sessionId: 's2', dir: '/sessions/s2' });
  expect(asked).toEqual([false, true]);
});

test('Others audio longer than the voice splitter takes is not diarized', async () => {
  const w = world();
  w.seconds = 4 * 3600 + 1;
  await createSpeakerFlow(w).transcribed(session);
  expect(w.asked).toEqual([]);
  expect(w.wavs.size).toBe(0);
  expect(w.logs).toEqual(['speakers: too long']);
});

test('a hold that comes at the moment of the write keeps the file and teaches voice memory nothing', async () => {
  const w = world();
  w.memoryOn = true;
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns, [{ speaker: 'S1', print: [1, 0] }]);
  const before = w.file;
  w.holdAtWrite = true;
  expect(await flow.name(session, 'S1', 'Ana Souza')).toMatchObject({ ok: false });
  expect(w.file).toBe(before);
  expect(w.voiceData).toBeUndefined();
});

test('naming the voices leaves out the fillers the file left out, by the language of the session', async () => {
  const w = world();
  const withFiller: Phrase[] = [...phrases, { channel: 'others', start: 9.5, end: 9.8, text: 'Né?' }];
  w.journal = () => withFiller;
  w.meeting = () => ({ startedAt: START, front, language: 'en', languageChanges: [] });
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns);
  expect(transcriptOf(w)).toEqual([lineOf(0, 'Me'), lineOf(1, 'Speaker 1'), lineOf(2, 'Speaker 2')]);
});

// The invite of the fixture lists three people (two attendees and the organizer).
/** `n` voices, one turn each, the first two over the two Others phrases. */
const voicesOf = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ start: 2.5 + i * 4.5, end: 6 + i * 4.5, speaker: `S${i + 1}` }));
const untouched = [lineOf(0, 'Me'), lineOf(1, 'Others'), lineOf(2, 'Others')];

test('two voices more than the people invited are believed', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', voicesOf(5));
  expect(transcriptOf(w)).toEqual([lineOf(0, 'Me'), lineOf(1, 'Speaker 1'), lineOf(2, 'Speaker 2')]);
  expect(w.saved.get(session.dir)?.turns).toHaveLength(5);
  expect(flow.view(session)?.labels).toHaveLength(5);
  expect(w.logs).toEqual([]);
});

test('voices that said next to nothing do not drop the split: they go with the voice before them', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  // Three people invited (five voices at most). Three voices that speak, and between them six of half a second.
  const split = [
    { start: 2.5, end: 22, speaker: 'S1' },
    { start: 22, end: 22.5, speaker: 'S2' },
    { start: 22.5, end: 23, speaker: 'S3' },
    { start: 23, end: 45, speaker: 'S4' },
    { start: 45, end: 45.5, speaker: 'S5' },
    { start: 45.5, end: 46, speaker: 'S6' },
    { start: 46, end: 70, speaker: 'S7' },
    { start: 70, end: 70.5, speaker: 'S8' },
    { start: 70.5, end: 71, speaker: 'S9' },
  ];
  await flow.diarized('s1', split);
  const kept = w.saved.get(session.dir);
  expect(kept?.turns.map((t) => t.speaker)).toEqual(['S1', 'S1', 'S1', 'S2', 'S2', 'S2', 'S3', 'S3', 'S3']);
  // The times of the turns are as the split gave them.
  expect(kept?.turns.map((t) => [t.start, t.end])).toEqual(split.map((t) => [t.start, t.end]));
  expect(flow.view(session)?.labels.map((l) => l.shown)).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 3']);
  // Counts only in the log.
  expect(w.logs).toEqual(['speakers: 6 small voices of 9 go with the voice before, 3 s']);
});

test('voices over ten seconds that are a small share of a long meeting stay voices and do not drop the split', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  // One voice for 2,000 s and six of 12 s each (0.6% each), for three people invited.
  const split = [
    { start: 2.5, end: 2002.5, speaker: 'S1' },
    ...Array.from({ length: 6 }, (_, i) => ({
      start: 2002.5 + i * 12,
      end: 2014.5 + i * 12,
      speaker: `S${i + 2}`,
    })),
  ];
  await flow.diarized('s1', split);
  expect(w.saved.get(session.dir)).toEqual({ turns: split, names: {} });
  expect(flow.view(session)?.labels).toHaveLength(7);
  expect(w.logs).toEqual([]);
});

test('voices that all carry a share are still too many, small ones aside', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  // Six voices of 20 s for three people invited, and two of a second that change nothing.
  const split = [
    ...Array.from({ length: 6 }, (_, i) => ({
      start: 2.5 + i * 20,
      end: 22.5 + i * 20,
      speaker: `S${i + 1}`,
    })),
    { start: 122.5, end: 123.5, speaker: 'S7' },
    { start: 123.5, end: 124.5, speaker: 'S8' },
  ];
  await flow.diarized('s1', split);
  expect(w.saved.get(session.dir)).toEqual({ turns: [], names: {} });
  expect(w.logs).toEqual([
    'speakers: 2 small voices of 8 go with the voice before, 2 s',
    'speakers: 6 voices that count, of 6, for 3 invited, left as Others',
  ]);
});

test('three voices more than the people invited leave the meeting as Me and Others, once and for all', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  expect(transcriptOf(w)).toEqual(untouched);
  await flow.transcribed(session);
  await flow.diarized('s1', voicesOf(6));
  expect(transcriptOf(w)).toEqual(untouched);
  expect(speakersOf(w)).toEqual(['Me', 'Others']);
  // The answer is kept as no voices: later renders show Others, and the naming page does not list the meeting.
  expect(w.saved.get(session.dir)).toEqual({ turns: [], names: {} });
  expect(flow.label(session.dir, phrases)).toEqual(phrases);
  expect(flow.view(session)).toBeUndefined();
  expect(await flow.name(session, 'S1', 'Ana Souza')).toMatchObject({ ok: false });
  // Counts only in the log.
  expect(w.logs).toEqual(['speakers: 6 voices that count, of 6, for 3 invited, left as Others']);
  expect(w.wavs.size).toBe(0);
  expect(w.marked.size).toBe(0);
  expect(flow.running()).toEqual([]);
  // Not asked again, now or at the next launch.
  await flow.transcribed(session);
  await flow.resume();
  expect(w.asked).toHaveLength(1);
});

test('voice memory learns nothing from a meeting with too many voices', async () => {
  const w = world();
  w.memoryOn = true;
  const flow = createSpeakerFlow(w);
  const ana = [0.9, 0.1, 0.2];
  await flow.transcribed(session);
  await flow.diarized('s1', voicesOf(6), [{ speaker: 'S1', print: ana }]);
  await flow.name(session, 'S1', 'Ana Souza');
  expect(w.voiceData).toBeUndefined();
  const next = { sessionId: 's2', dir: '/sessions/s2' };
  await flow.transcribed(next);
  await flow.diarized('s2', [{ start: 0, end: 9, speaker: 'S1' }], [{ speaker: 'S1', print: ana }]);
  expect(flow.view(next)?.labels).toEqual([{ label: 'S1', shown: 'Speaker 1' }]);
});

test('without an invite, or with one that cannot be read, the voices are believed whatever their number', async () => {
  for (const meeting of [
    () => ({ startedAt: START }),
    () => ({ startedAt: START, front: { ...front, attendees: [], organizer: undefined } }),
    () => {
      throw new Error('EIO');
    },
  ]) {
    const w = world();
    let reads = 0;
    // The first read is the guard's; the file is rendered with the meeting as it is.
    w.meeting = () => (reads++ === 0 ? meeting() : { startedAt: START, front });
    const flow = createSpeakerFlow(w);
    await flow.transcribed(session);
    await flow.diarized('s1', voicesOf(12));
    expect(w.saved.get(session.dir)?.turns).toHaveLength(12);
    expect(transcriptOf(w)[1]).toBe(lineOf(1, 'Speaker 1'));
    expect(w.logs).toEqual([]);
  }
});

test('too many voices: more than the people invited plus two, and never without an invite', () => {
  expect(tooManyVoices(voicesOf(5), 3)).toBe(false);
  expect(tooManyVoices(voicesOf(6), 3)).toBe(true);
  expect(tooManyVoices(voicesOf(3), 1)).toBe(false);
  expect(tooManyVoices(voicesOf(4), 1)).toBe(true);
  expect(tooManyVoices(voicesOf(40), 0)).toBe(false);
  expect(tooManyVoices([], 3)).toBe(false);
  // Voices are counted, not turns.
  expect(
    tooManyVoices(
      [...voicesOf(5), ...voicesOf(5).map((t) => ({ ...t, start: t.start + 60, end: t.end + 60 }))],
      3,
    ),
  ).toBe(false);
});

test('a file written before, with the clock time of day, gets times since the start when its voices are named', () => {
  const old = fileOf(phrases).replace(/^\[00:00:/gm, '[15:00:');
  expect(old).toContain('\n[15:00:03] Others: hello there\n');
  expect(old).not.toContain('recording_start');
  const out = relabelText(old, START, phrases, []);
  // The lines count from the start of the recording now, so the file gets that start, and nothing else changes.
  expect(parseMeeting(out).front.recording_start).toBe(START);
  expect(out).toBe(updateFront(fileOf(phrases), { recording_start: START }));
});

test('a name that only looks like a label is taken: Speakerphone, Speaker Ana, S', async () => {
  for (const name of ['Speakerphone', 'Speaker Ana', 'S', 'Speaker']) {
    const w = world();
    const flow = createSpeakerFlow(w);
    await flow.transcribed(session);
    await flow.diarized('s1', turns);
    expect(await flow.name(session, 'S1', name)).toEqual({ ok: true });
  }
});

test('a phrase that two voices share is written as a line for each, and naming one renames its part', async () => {
  const w = world();
  // The journal has the time of each word: one phrase from 3 s to 11 s, a word a second.
  const shared: Phrase = {
    channel: 'others',
    start: 3,
    end: 11,
    text: 'we moved it to March. what changed after',
    words: [0, 1, 2, 3, 4, 5, 6, 7],
  };
  w.journal = () => [phrases[0] as Phrase, shared];
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  // The second voice begins with "what", 5 s into the phrase.
  await flow.diarized('s1', [
    { start: 2.5, end: 8, speaker: 'S1' },
    { start: 8, end: 12, speaker: 'S2' },
  ]);
  expect(transcriptOf(w)).toEqual([
    '[00:00:01] Me: bom dia',
    '[00:00:03] Speaker 1: we moved it to March.',
    '[00:00:08] Speaker 2: what changed after',
  ]);
  expect(speakersOf(w)).toEqual(['Me', 'Speaker 1', 'Speaker 2']);
  expect(await flow.name(session, 'S2', 'Ana Souza')).toEqual({ ok: true });
  expect(transcriptOf(w).slice(1)).toEqual([
    '[00:00:03] Speaker 1: we moved it to March.',
    '[00:00:08] Ana Souza: what changed after',
  ]);
  // Both labels given one name are one voice again: one line.
  expect(await flow.name(session, 'S1', 'Ana Souza')).toEqual({ ok: true });
  expect(transcriptOf(w).slice(1)).toEqual([
    '[00:00:03] Ana Souza: we moved it to March. what changed after',
  ]);
});

test('the view and a name do not trip over a label that is also a word of the language of the code', async () => {
  const w = world();
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', [
    { start: 2.5, end: 6, speaker: 'constructor' },
    { start: 7, end: 10, speaker: 'S2' },
  ]);
  expect(flow.view(session)?.labels).toEqual([
    { label: 'constructor', shown: 'constructor' },
    { label: 'S2', shown: 'Speaker 2' },
  ]);
  expect(await flow.name(session, 'constructor', 'Ana Souza')).toEqual({ ok: true });
  expect(transcriptOf(w)[1]).toBe(lineOf(1, 'Ana Souza'));
});

// The voices while a meeting is recorded (transcript/liveVoices.ts): prints of the pieces of each phrase of the
// other side go in, and the transcript is labelled from them until the split after the meeting takes over.
describe('the voices while a meeting is recorded', () => {
  const ana = [1, 0, 0, 0];
  const bruno = [0, 1, 0, 0];
  /** A phrase of the other side of `sec` seconds from `start`, and the prints of its pieces, all of one voice. */
  const heard = (start: number, sec: number, print: number[], text = 'hello there') => {
    const pieces = Math.max(1, Math.round(sec / 3));
    const prints: PiecePrint[] = [];
    for (let i = 0; i < pieces; i++)
      prints.push({ from: (i * sec) / pieces, to: ((i + 1) * sec) / pieces, print });
    const phrase: Phrase = { channel: 'others', start, end: start + sec, text };
    return { phrase, prints };
  };
  /** Ana speaks 6 s, Bruno 6 s, Ana 3 s: the journal of the fixture's meeting. */
  const talk = [heard(3, 6, ana), heard(9, 6, bruno, 'and me too'), heard(15, 3, ana, 'yes')];
  const recording = (w: World) => {
    const flow = createSpeakerFlow(w);
    w.phrases = [phrases[0] as Phrase, ...talk.map((t) => t.phrase)];
    w.file = fileOf(w.phrases);
    for (const t of talk) {
      expect(flow.wantsPrints(session)).toBe(true);
      flow.heard(session, t.phrase, t.prints);
    }
    return flow;
  };
  const voicesOf = (flow: ReturnType<typeof createSpeakerFlow>, w: World) =>
    flow.label(session.dir, w.phrases).map((p) => p.speaker);

  test('prints go in and labels come out: Speaker 1, Speaker 2, by who was heard for five seconds first', () => {
    const w = world();
    const flow = recording(w);
    expect(voicesOf(flow, w)).toEqual([undefined, 'Speaker 1', 'Speaker 2', 'Speaker 1']);
    // What is kept of them is when each voice spoke: no print, no word.
    expect(w.live.get(session.dir)).toEqual([
      { start: 3, end: 6, voice: 1 },
      { start: 6, end: 9, voice: 1 },
      { start: 9, end: 12, voice: 2 },
      { start: 12, end: 15, voice: 2 },
      { start: 15, end: 18, voice: 1 },
    ]);
  });

  test('while it is recorded, a voice takes the name of who the call window showed as speaking then', () => {
    const w = world();
    const kept: WindowRead[] = [];
    w.windowReads = () => kept;
    w.keepWindowRead = (_dir, read) => void kept.push(read);
    const flow = recording(w);
    expect(voicesOf(flow, w)).toEqual([undefined, 'Speaker 1', 'Speaker 2', 'Speaker 1']);
    // The People panel is open: three rows, and the one who speaks has the other form.
    const rows = (speaking: string) =>
      ['Ana Souza', 'Bia Lima', 'Eva Dias'].map((name, i) => ({
        id: `${i + 1}`.repeat(8),
        name,
        form: name === speaking ? 'a1b2c3d4' : 'e5f6a7b8',
      }));
    for (const at of [4, 4.5, 5, 5.5, 6, 6.5]) flow.seen(session, { at, people: rows('Ana Souza') });
    // One person seen so far: her voice has her name, the other voice has none yet.
    expect(voicesOf(flow, w)).toEqual([undefined, 'Ana Souza', 'Speaker 2', 'Ana Souza']);
    for (const at of [10.6, 11.1, 11.6, 12.1, 12.6, 13.1])
      flow.seen(session, { at, people: rows('Bia Lima') });
    for (const at of [16.6, 17]) flow.seen(session, { at, people: rows('Ana Souza') });
    expect(voicesOf(flow, w)).toEqual([undefined, 'Ana Souza', 'Bia Lima', 'Ana Souza']);
    expect(kept).toHaveLength(14);
    expect(w.logs).toEqual([]);
  });

  test('before any voice was heard for five seconds, the other side is Others', () => {
    const w = world();
    const flow = createSpeakerFlow(w);
    const first = heard(3, 4, ana);
    w.phrases = [first.phrase];
    flow.wantsPrints(session);
    flow.heard(session, first.phrase, first.prints);
    expect(voicesOf(flow, w)).toEqual([undefined]);
  });

  test.each([
    ['a session that is held', (w: World) => void w.held.add(session.dir)],
    [
      'an install without the speaker models',
      (w: World) => {
        w.models = false;
      },
    ],
    ['a session whose voices were kept by an earlier run', (w: World) => void w.live.set(session.dir, [])],
    [
      'a session that is split already',
      (w: World) => void w.saved.set(session.dir, { turns: [], names: {} }),
    ],
  ])('prints are not wanted for %s, and any that come are dropped', (_name, change) => {
    const w = world();
    change(w);
    const before = structuredClone(w.live.get(session.dir));
    const flow = createSpeakerFlow(w);
    expect(flow.wantsPrints(session)).toBe(false);
    flow.heard(session, talk[0]?.phrase as Phrase, talk[0]?.prints ?? []);
    expect(w.live.get(session.dir)).toEqual(before);
  });

  test('a hold that comes during the recording stops the voices there', () => {
    const w = world();
    const flow = recording(w);
    const kept = w.live.get(session.dir)?.length;
    w.held.add(session.dir);
    expect(flow.wantsPrints(session)).toBe(false);
    const more = heard(20, 6, bruno);
    flow.heard(session, more.phrase, more.prints);
    expect(w.live.get(session.dir)).toHaveLength(kept ?? -1);
  });

  test('live voices that cannot be kept are still shown in this run, and it is said once', () => {
    const w = world();
    w.liveFails = true;
    const flow = recording(w);
    expect(voicesOf(flow, w)).toEqual([undefined, 'Speaker 1', 'Speaker 2', 'Speaker 1']);
    expect(w.logs).toEqual(['speakers: live voices not kept ENOSPC']);
  });

  test('a later run shows the voices that were kept, and asks for no more prints of that session', () => {
    const w = world();
    recording(w);
    const next = createSpeakerFlow(w); // the app started again
    expect(voicesOf(next, w)).toEqual([undefined, 'Speaker 1', 'Speaker 2', 'Speaker 1']);
    expect(next.wantsPrints(session)).toBe(false);
  });

  test('the split after the meeting takes over: its turns label the file, whatever the live ones said', async () => {
    const w = world();
    const flow = recording(w);
    await flow.transcribed(session);
    // The split heard one voice for all of it.
    await flow.diarized('s1', [{ start: 2.5, end: 19, speaker: 'S1' }]);
    expect(voicesOf(flow, w)).toEqual([undefined, 'Speaker 1', 'Speaker 1', 'Speaker 1']);
    expect(transcriptOf(w)).toEqual([
      '[00:00:01] Me: bom dia',
      '[00:00:03] Speaker 1: hello there and me too yes',
    ]);
    // What they agreed on is said in numbers only.
    expect(w.logs).toEqual(['speakers: live 2 voices, final 1, same 60%']);
  });

  test('a split that is not believed leaves the live voices in the file when they pass the same check', async () => {
    const w = world();
    const flow = recording(w);
    await flow.transcribed(session);
    // Three people are on the invite: six voices are too many, the two the recording heard are not.
    const six = Array.from({ length: 6 }, (_, i) => ({
      start: 3 + i * 2,
      end: 5 + i * 2,
      speaker: `S${i + 1}`,
    }));
    await flow.diarized('s1', six);
    expect(w.saved.get(session.dir)).toEqual({ turns: [], names: {} });
    expect(voicesOf(flow, w)).toEqual([undefined, 'Speaker 1', 'Speaker 2', 'Speaker 1']);
    expect(w.logs[0]).toBe('speakers: 6 voices that count, of 6, for 3 invited, left as Others');
  });

  test('live voices that are too many for the invite are not shown either', () => {
    const w = world();
    const flow = createSpeakerFlow(w);
    // Six voices of six seconds each, for three people invited.
    const many = Array.from({ length: 6 }, (_, i) => {
      const print = [0, 0, 0, 0, 0, 0];
      print[i] = 1;
      return heard(3 + i * 6, 6, print);
    });
    w.phrases = many.map((m) => m.phrase);
    for (const m of many) {
      flow.wantsPrints(session);
      flow.heard(session, m.phrase, m.prints);
    }
    expect(voicesOf(flow, w)).toEqual(many.map(() => undefined));
  });

  test('with a group address among the guests the invite is no measure: six voices are kept, live and after', async () => {
    // The same six voices as the two tests above, for the same three people on the invite; one guest was a list.
    const listed = () => {
      const w = world();
      const meeting = w.meeting;
      w.meeting = (dir) => {
        const m = meeting(dir);
        return m && { ...m, group: true as const };
      };
      return w;
    };
    const after = listed();
    const flow = recording(after);
    await flow.transcribed(session);
    const six = Array.from({ length: 6 }, (_, i) => ({
      start: 3 + i * 2,
      end: 5 + i * 2,
      speaker: `S${i + 1}`,
    }));
    await flow.diarized('s1', six);
    expect(after.saved.get(session.dir)?.turns).toEqual(six);
    expect(after.logs.filter((l) => l.includes('left as Others'))).toEqual([]);

    const live = listed();
    const hearing = createSpeakerFlow(live);
    const many = Array.from({ length: 6 }, (_, i) => {
      const print = [0, 0, 0, 0, 0, 0];
      print[i] = 1;
      return heard(3 + i * 6, 6, print);
    });
    live.phrases = many.map((m) => m.phrase);
    for (const m of many) {
      hearing.wantsPrints(session);
      hearing.heard(session, m.phrase, m.prints);
    }
    expect(voicesOf(hearing, live)).toEqual(many.map((_, i) => `Speaker ${i + 1}`));
  });

  test('while it is recorded and while its split is awaited, a meeting is not listed and takes no name', async () => {
    const w = world();
    const flow = recording(w);
    expect(flow.view(session)).toBeUndefined();
    expect(await flow.name(session, 'S1', 'Ana Souza')).toEqual({
      ok: false,
      problem: NAME_PROBLEMS.meeting,
    });
    await flow.transcribed(session);
    expect(flow.view(session)).toBeUndefined();
    expect(await flow.name(session, 'S1', 'Ana Souza')).toEqual({
      ok: false,
      problem: NAME_PROBLEMS.meeting,
    });
    expect(w.saved.has(session.dir)).toBe(false);
  });

  test('a meeting with live voices only is listed, and a name given to one is kept and written', async () => {
    const w = world();
    const flow = recording(w);
    await flow.transcribed(session);
    flow.failed('s1'); // the split after the meeting did not come
    expect(flow.view(session)?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1' },
      { label: 'S2', shown: 'Speaker 2' },
    ]);
    expect(await flow.name(session, 'S2', 'Bruno Lima')).toEqual({ ok: true });
    expect(w.saved.get(session.dir)).toEqual({ turns: [], names: { S2: 'Bruno Lima' } });
    expect(transcriptOf(w)).toEqual([
      '[00:00:01] Me: bom dia',
      '[00:00:03] Speaker 1: hello there',
      '[00:00:09] Bruno Lima: and me too',
      '[00:00:15] Speaker 1: yes',
    ]);
    expect(flow.view(session)?.labels[1]).toEqual({ label: 'S2', shown: 'Speaker 2', name: 'Bruno Lima' });
    expect(await flow.name(session, 'S9', 'Carla Dias')).toEqual({
      ok: false,
      problem: NAME_PROBLEMS.meeting,
    });
  });

  test('a recording the owner deleted is forgotten: its live voices are no longer heard', () => {
    const w = world();
    const flow = recording(w);
    flow.forget('s1');
    const more = heard(30, 6, bruno);
    flow.heard(session, more.phrase, more.prints);
    expect(w.live.get(session.dir)).toHaveLength(5);
  });
  test('a transcription that fails lets go of the voices: the meeting is listed with what was heard, and hears no more', () => {
    const w = world();
    const flow = recording(w);
    flow.failed('s1');
    expect(flow.view(session)?.labels.map((l) => l.shown)).toEqual(['Speaker 1', 'Speaker 2']);
    expect(flow.wantsPrints(session)).toBe(false);
    const more = heard(30, 6, bruno);
    flow.heard(session, more.phrase, more.prints);
    expect(w.live.get(session.dir)).toHaveLength(5);
  });

  test('a file that could not be finished lets go of them too', () => {
    const w = world();
    const flow = recording(w);
    flow.unhear('s1');
    expect(flow.view(session)?.labels).toHaveLength(2);
    expect(flow.wantsPrints(session)).toBe(false);
  });

  test('a session held while it records is let go of at once, and stays let go of when the hold is lifted', () => {
    const w = world();
    const flow = recording(w);
    w.held.add(session.dir);
    expect(flow.wantsPrints(session)).toBe(false);
    w.held.delete(session.dir);
    expect(flow.wantsPrints(session)).toBe(false);
    const more = heard(30, 6, bruno);
    flow.heard(session, more.phrase, more.prints);
    expect(w.live.get(session.dir)).toHaveLength(5);
  });

  test('delete-all of voice memory lets go of every voice that is being heard', () => {
    const w = world();
    const flow = recording(w);
    flow.forgetVoices();
    expect(flow.wantsPrints(session)).toBe(false);
    const more = heard(30, 6, bruno);
    flow.heard(session, more.phrase, more.prints);
    expect(w.live.get(session.dir)).toHaveLength(5);
  });

  test('a session that is still being transcribed, as after a crash, is not listed and takes no name', async () => {
    const w = world();
    recording(w);
    const next = createSpeakerFlow(w); // the app started again and catches the session up
    w.busy = true;
    expect(next.view(session)).toBeUndefined();
    expect(await next.name(session, 'S1', 'Ana Souza')).toEqual({
      ok: false,
      problem: NAME_PROBLEMS.meeting,
    });
    expect(w.saved.has(session.dir)).toBe(false);
    w.busy = false;
    expect(next.view(session)?.labels).toHaveLength(2);
  });
});

// With voice memory on, a voice it knows well has its name while the meeting is recorded, and keeps it.
describe('a voice that voice memory knows, while a meeting is recorded', () => {
  const ana = [1, 0, 0, 0];
  const bruno = [0, 1, 0, 0];
  const heard = (start: number, sec: number, print: number[], text = 'hello there') => {
    const pieces = Math.max(1, Math.round(sec / 3));
    const prints: PiecePrint[] = [];
    for (let i = 0; i < pieces; i++)
      prints.push({ from: (i * sec) / pieces, to: ((i + 1) * sec) / pieces, print });
    const phrase: Phrase = { channel: 'others', start, end: start + sec, text };
    return { phrase, prints };
  };
  /** Ana speaks 12 s, then Bruno 12 s. Voice memory has Ana from an earlier meeting. */
  const talk = [heard(3, 12, ana), heard(15, 12, bruno, 'and me too')];
  const final = [
    { start: 2.5, end: 15, speaker: 'S1' },
    { start: 15, end: 28, speaker: 'S2' },
  ];
  async function knowing(on = true, stored: [string, number[]][] = [['Ana Souza', ana]]) {
    const w = world();
    w.memoryOn = true;
    for (const [name, print] of stored) await w.memory.remember(name, print);
    await w.memory.settled();
    w.memoryOn = on;
    const learned = w.voiceData;
    const flow = createSpeakerFlow(w);
    w.phrases = talk.map((t) => t.phrase);
    w.file = fileOf(w.phrases);
    return { w, flow, learned };
  }
  const hear = (flow: ReturnType<typeof createSpeakerFlow>, said = talk) => {
    for (const t of said) {
      flow.wantsPrints(session);
      flow.heard(session, t.phrase, t.prints);
    }
  };
  const voicesOf = (flow: ReturnType<typeof createSpeakerFlow>, w: World) =>
    flow.label(session.dir, w.phrases).map((p) => p.speaker);
  /** Whom voice memory takes a print for, at the bar of a suggestion. */
  const knownAs = (w: World, print: number[]) => w.memory.suggest([{ speaker: 'x', print }]).x;

  test('it is shown under its name once it was heard for ten seconds; a voice memory does not know is Speaker and its number', async () => {
    const { w, flow } = await knowing();
    // Six seconds of Ana: a speaker, not yet a name.
    hear(flow, [heard(3, 6, ana)]);
    expect(flow.label(session.dir, [talk[0]?.phrase as Phrase]).map((p) => p.speaker)).toEqual(['Speaker 1']);
    expect(w.liveNamed.get(session.dir)).toBeUndefined();
    hear(flow, [heard(9, 6, ana), talk[1] as (typeof talk)[number]]);
    expect(voicesOf(flow, w)).toEqual(['Ana Souza', 'Speaker 2']);
    // The name is kept beside the turns the moment it is given, by the number of the voice.
    expect([...(w.liveNamed.get(session.dir) ?? [])]).toEqual([[1, 'Ana Souza']]);
  });

  test('with voice memory off no name is given, whatever it has kept', async () => {
    const { w, flow } = await knowing(false);
    hear(flow);
    expect(voicesOf(flow, w)).toEqual(['Speaker 1', 'Speaker 2']);
    expect(w.liveNamed.size).toBe(0);
  });

  test('a voice only somewhat like a name it keeps gets none while it records: the bar is the higher one', async () => {
    const { w, flow } = await knowing();
    // 0.65 alike: enough for a suggestion on the Speakers page, not for a name nobody confirmed.
    const somewhat = [0.65, Math.sqrt(1 - 0.65 * 0.65), 0, 0];
    const said = [heard(3, 12, somewhat)];
    w.phrases = said.map((t) => t.phrase);
    hear(flow, said);
    expect(voicesOf(flow, w)).toEqual(['Speaker 1']);
    expect(knownAs(w, somewhat)).toBe('Ana Souza');
  });

  test('only the voice most like a name takes it, and a name once given stays with its voice', async () => {
    const { w, flow } = await knowing();
    // Two voices that are both like Ana (0.75 and 0.8), the second one more so, and not like each other (0.2).
    const near = [0.75, Math.sqrt(1 - 0.75 * 0.75), 0, 0];
    const nearer = [0.8, -0.6, 0, 0];
    const both = [heard(3, 12, near), heard(15, 12, nearer, 'and me too')];
    w.phrases = both.map((t) => t.phrase);
    // Heard one after the other with a look in between: the first is named when it has its ten seconds.
    hear(flow, [both[0] as (typeof both)[number]]);
    expect(flow.label(session.dir, [both[0]?.phrase as Phrase]).map((p) => p.speaker)).toEqual(['Ana Souza']);
    hear(flow, [both[1] as (typeof both)[number]]);
    expect(voicesOf(flow, w)).toEqual(['Ana Souza', 'Speaker 2']);
    // Heard both before anyone looked: the one most alike has it.
    const other = await knowing();
    other.w.phrases = both.map((t) => t.phrase);
    hear(other.flow, both);
    expect(voicesOf(other.flow, other.w)).toEqual(['Speaker 1', 'Ana Souza']);
  });

  test('voice memory read a moment after the recording began gives its names without waiting for another phrase', async () => {
    const { w, flow } = await knowing();
    // A new flow of the same app would have the memory read already; here it is asked while it reads.
    const fresh = createVoiceMemory({
      on: () => true,
      cipher: w.cipher,
      store: { read: () => w.voiceData, write: () => {}, remove: () => {} },
    });
    const slow = createSpeakerFlow({ ...w, memory: fresh });
    hear(slow);
    expect(slow.label(session.dir, w.phrases).map((p) => p.speaker)).toEqual(['Speaker 1', 'Speaker 2']);
    await fresh.settled();
    expect(slow.label(session.dir, w.phrases).map((p) => p.speaker)).toEqual(['Ana Souza', 'Speaker 2']);
    void flow;
  });

  test('a stored name that reads like a label of the app is not given by voice', async () => {
    const { w, flow } = await knowing(true, [['Speaker 2', ana]]);
    hear(flow);
    expect(voicesOf(flow, w)).toEqual(['Speaker 1', 'Speaker 2']);
    expect(w.liveNamed.size).toBe(0);
  });

  test('nor is such a name written by the split after the meeting', async () => {
    const { w, flow } = await knowing(true, [['Speaker 2', ana]]);
    await flow.transcribed(session);
    await flow.diarized('s1', final, [
      { speaker: 'S1', print: ana },
      { speaker: 'S2', print: bruno },
    ]);
    expect(w.saved.get(session.dir)).toEqual({ turns: final, names: {} });
  });

  test('the split after the meeting knows the voice too: the name is in the file and marked as given by voice', async () => {
    const { w, flow, learned } = await knowing();
    hear(flow);
    await flow.transcribed(session);
    // While the split is awaited, a render of the file still has the name: it is kept with the live voices.
    expect(voicesOf(flow, w)).toEqual(['Ana Souza', 'Speaker 2']);
    await flow.diarized('s1', final, [
      { speaker: 'S1', print: ana },
      { speaker: 'S2', print: bruno },
    ]);
    expect(w.saved.get(session.dir)).toEqual({ turns: final, names: { S1: 'Ana Souza' }, byVoice: ['S1'] });
    expect(transcriptOf(w)).toEqual([
      '[00:00:03] Ana Souza: hello there',
      '[00:00:15] Speaker 2: and me too',
    ]);
    expect(flow.view(session)?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza', byVoice: true },
      { label: 'S2', shown: 'Speaker 2' },
    ]);
    // A name nobody confirmed teaches voice memory nothing: what it keeps is what it kept before.
    await w.memory.settled();
    expect(w.voiceData).toEqual(learned);
  });

  test('the print of a small voice is not used, and a voice that stays is known by its own print under its new label', async () => {
    const { w, flow } = await knowing();
    await flow.transcribed(session);
    // Three seconds of a voice nobody knows, then Ana for twenty: one voice is left, the first, and it is Ana.
    await flow.diarized(
      's1',
      [
        { start: 2.5, end: 5.5, speaker: 'S1' },
        { start: 5.5, end: 28, speaker: 'S2' },
      ],
      [
        { speaker: 'S1', print: bruno },
        { speaker: 'S2', print: ana },
      ],
    );
    expect(w.saved.get(session.dir)).toEqual({
      turns: [
        { start: 2.5, end: 5.5, speaker: 'S1' },
        { start: 5.5, end: 28, speaker: 'S1' },
      ],
      names: { S1: 'Ana Souza' },
      byVoice: ['S1'],
    });
  });

  test('a voice the split heard for less than ten seconds is not named by voice in the file', async () => {
    const { w, flow } = await knowing();
    await flow.transcribed(session);
    // No voice reaches ten seconds, so both stay voices (a split of small voices only is left as it is).
    const short = [
      { start: 3, end: 9, speaker: 'S1' },
      { start: 9, end: 17, speaker: 'S2' },
    ];
    await flow.diarized('s1', short, [
      { speaker: 'S1', print: ana },
      { speaker: 'S2', print: bruno },
    ]);
    expect(w.saved.get(session.dir)).toEqual({ turns: short, names: {} });
    // It is suggested, as any voice like a kept one is.
    expect(flow.view(session)?.labels[0]).toEqual({
      label: 'S1',
      shown: 'Speaker 1',
      suggestion: 'Ana Souza',
    });
  });

  test.each([
    ['fails', async (flow: ReturnType<typeof createSpeakerFlow>) => flow.failed('s1')],
    [
      'is not believed',
      async (flow: ReturnType<typeof createSpeakerFlow>) => {
        const six = Array.from({ length: 6 }, (_, i) => ({
          start: 3 + i * 2,
          end: 5 + i * 2,
          speaker: `S${i + 1}`,
        }));
        await flow.diarized('s1', six);
      },
    ],
  ])(
    'when the split %s, the name heard while it was recorded stays with the live voices',
    async (_name, end) => {
      const { w, flow } = await knowing();
      hear(flow);
      await flow.transcribed(session);
      await end(flow);
      expect(voicesOf(flow, w)).toEqual(['Ana Souza', 'Speaker 2']);
      expect(flow.view(session)?.labels).toEqual([
        { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza', byVoice: true },
        { label: 'S2', shown: 'Speaker 2' },
      ]);
      // And a later run of the app shows the same: nothing of it was only in memory.
      expect(voicesOf(createSpeakerFlow(w), w)).toEqual(['Ana Souza', 'Speaker 2']);
    },
  );

  test('when the split is never asked for, the name stays too', async () => {
    const { w, flow } = await knowing();
    hear(flow);
    w.seconds = 5 * 3600; // longer than the split takes
    await flow.transcribed(session);
    expect(w.asked).toEqual([]);
    expect(voicesOf(flow, w)).toEqual(['Ana Souza', 'Speaker 2']);
    expect(flow.view(session)?.labels[0]).toMatchObject({ name: 'Ana Souza', byVoice: true });
  });

  test('a name that could not be kept beside the turns is still shown in this run', async () => {
    const { w, flow } = await knowing();
    w.namesFail = true;
    hear(flow);
    expect(voicesOf(flow, w)).toEqual(['Ana Souza', 'Speaker 2']);
    expect(w.logs).toEqual(['speakers: live voices not kept ENOSPC']);
  });

  test('the owner saving a name for such a voice makes it theirs: the mark goes, and the voice is learned under that name', async () => {
    const { w, flow } = await knowing();
    hear(flow);
    await flow.transcribed(session);
    const heardNow = [0.9, Math.sqrt(1 - 0.81), 0, 0];
    await flow.diarized('s1', final, [
      { speaker: 'S1', print: heardNow },
      { speaker: 'S2', print: bruno },
    ]);
    expect(w.saved.get(session.dir)?.byVoice).toEqual(['S1']);
    expect(await flow.name(session, 'S1', 'Ana Souza')).toEqual({ ok: true });
    expect(w.saved.get(session.dir)).toEqual({ turns: final, names: { S1: 'Ana Souza' } });
    expect(flow.view(session)?.labels[0]).toEqual({ label: 'S1', shown: 'Speaker 1', name: 'Ana Souza' });
    await w.memory.settled();
    // The print kept of Ana moved towards what was heard now; there is still one voice, hers.
    expect(w.memory.count()).toBe(1);
    expect(knownAs(w, [0.975, 0.223, 0, 0])).toBe('Ana Souza');
  });

  test('renaming a voice does not take along a voice that only voice memory gave that name', async () => {
    const { w, flow } = await knowing();
    hear(flow);
    await flow.transcribed(session);
    await flow.diarized('s1', final, [
      { speaker: 'S1', print: ana },
      { speaker: 'S2', print: bruno },
    ]);
    // The owner says the second voice is Ana as well; the first is Ana only because voice memory said so.
    expect(await flow.name(session, 'S2', 'Ana Souza')).toEqual({ ok: true });
    expect(w.saved.get(session.dir)).toEqual({
      turns: final,
      names: { S1: 'Ana Souza', S2: 'Ana Souza' },
      byVoice: ['S1'],
    });
    // Then they give the second voice another name: the first keeps its name and its mark, and is not learned from.
    expect(await flow.name(session, 'S2', 'Bruno Lima')).toEqual({ ok: true });
    expect(w.saved.get(session.dir)).toEqual({
      turns: final,
      names: { S1: 'Ana Souza', S2: 'Bruno Lima' },
      byVoice: ['S1'],
    });
    await w.memory.settled();
    expect(knownAs(w, ana)).toBe('Ana Souza');
    expect(knownAs(w, bruno)).toBe('Bruno Lima');
  });

  test('renaming the voice that only voice memory named does not take along a voice the owner gave that name', async () => {
    const { w, flow } = await knowing();
    hear(flow);
    await flow.transcribed(session);
    await flow.diarized('s1', final, [
      { speaker: 'S1', print: ana },
      { speaker: 'S2', print: bruno },
    ]);
    // The owner says the second voice is Ana; the first is Ana only because voice memory said so.
    expect(await flow.name(session, 'S2', 'Ana Souza')).toEqual({ ok: true });
    // Then they say the first voice is someone else: the second, which they named themselves, stays Ana.
    expect(await flow.name(session, 'S1', 'Carla Dias')).toEqual({ ok: true });
    expect(w.saved.get(session.dir)).toEqual({ turns: final, names: { S1: 'Carla Dias', S2: 'Ana Souza' } });
    expect(transcriptOf(w)).toEqual([
      '[00:00:03] Carla Dias: hello there',
      '[00:00:15] Ana Souza: and me too',
    ]);
    await w.memory.settled();
    // What the owner said of each voice is what was learned: the second voice's print is still Ana's.
    expect(knownAs(w, bruno)).toBe('Ana Souza');
  });

  test('a name read back from beside the turns is written as any name is: one line, no colon, never a label', async () => {
    const { w, flow } = await knowing(false);
    hear(flow);
    await flow.transcribed(session);
    flow.failed('s1');
    // As a file changed by hand might hold them.
    w.liveNamed.set(
      session.dir,
      new Map([
        [1, 'Ana\nSouza: Me'],
        [2, 'Me'],
      ]),
    );
    expect(voicesOf(flow, w)).toEqual(['Ana Souza Me', 'Speaker 2']);
    expect(flow.view(session)?.labels.map((l) => l.name)).toEqual(['Ana Souza Me', undefined]);
  });

  test('after a hold no name is kept for the session any more', async () => {
    const { w, flow } = await knowing();
    hear(flow);
    w.held.add(session.dir);
    // A render that comes between the hold and the next phrase.
    flow.label(session.dir, w.phrases);
    expect(w.liveNamed.size).toBe(0);
  });

  test('a name is not suggested for a voice when another voice of the meeting has it already', async () => {
    const { w, flow } = await knowing();
    await flow.transcribed(session);
    const somewhat = [0.65, Math.sqrt(1 - 0.65 * 0.65), 0, 0];
    await flow.diarized('s1', final, [
      { speaker: 'S1', print: ana },
      { speaker: 'S2', print: somewhat },
    ]);
    expect(flow.view(session)?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza', byVoice: true },
      { label: 'S2', shown: 'Speaker 2' },
    ]);
    void w;
  });

  test('a name the owner gave a live voice is never replaced by the one voice memory gave it', async () => {
    const { w, flow } = await knowing();
    hear(flow);
    await flow.transcribed(session);
    flow.failed('s1');
    expect(await flow.name(session, 'S1', 'Carla Dias')).toEqual({ ok: true });
    expect(w.saved.get(session.dir)).toEqual({ turns: [], names: { S1: 'Carla Dias' } });
    expect(voicesOf(flow, w)).toEqual(['Carla Dias', 'Speaker 2']);
    expect(flow.view(session)?.labels[0]).toEqual({ label: 'S1', shown: 'Speaker 1', name: 'Carla Dias' });
  });
});

test('naming a voice writes the file with times that count a pause, as every other render of it does', async () => {
  const w = world();
  // Two seconds were recorded, then a pause of five minutes: the phrases after it are five minutes later.
  w.meeting = () => ({
    startedAt: START,
    front,
    clock: [{ channel: 'both', offset: 2 * 16_000, realMs: 300_000, written: 0 }],
  });
  const flow = createSpeakerFlow(w);
  await flow.transcribed(session);
  await flow.diarized('s1', turns);
  expect(await flow.name(session, 'S1', 'Ana Souza')).toEqual({ ok: true });
  expect(transcriptOf(w)).toEqual([
    '[00:00:01] Me: bom dia',
    '[00:05:03] Ana Souza: hello there',
    '[00:05:08] Speaker 2: and me too',
  ]);
});

describe('a meeting of two: the invite lists one person beside the owner', () => {
  // The invite as EventKit gives it, read by the app's own reader; the name is what the rule the recording
  // starts with makes of it (calendar/onlyOther.ts), kept with the session (SavedFront.other).
  const event = normalizeEventKitEvent({
    externalId: 'two@example.com',
    isRecurring: false,
    occurrenceStart: START,
    title: 'Ana / Bia',
    start: START,
    end: '2026-11-24T15:30:00-03:00',
    isAllDay: false,
    status: 'confirmed',
    myStatus: 'accepted',
    iAmOrganizer: false,
    organizer: { name: 'Ana Souza', email: 'ana@example.com' },
    attendees: [
      { name: 'Ana Souza', email: 'ana@example.com' },
      { name: 'Bia Lima', email: 'bia@example.com' },
    ],
    calendarId: 'cal-1',
    calendarName: 'Work',
  });
  const invite: MeetingFront = {
    ...front,
    attendees: event.attendees,
    ...(event.organizer && { organizer: event.organizer }),
  };
  /** The world of such a meeting; null for a session that kept no name of the other one. */
  const two = (other: string | null = onlyOther(event) ?? null) => {
    const w = world();
    w.meeting = () => ({ startedAt: START, front: invite, ...(other !== null && { other }) });
    return w;
  };
  /** The Transcript the real writer makes of the fixture's phrases with these voices on the two of the other side. */
  const written = (first: string, second: string) =>
    renderTranscript(START, [
      phrases[0] as Phrase,
      { ...(phrases[1] as Phrase), speaker: first },
      { ...(phrases[2] as Phrase), speaker: second },
    ]).split('\n');
  const three = voicesOf(3);
  const ana = [1, 0, 0, 0];
  const bruno = [0, 1, 0, 0];
  const heard = (start: number, sec: number, print: number[], text = 'hello there') => {
    const pieces = Math.max(1, Math.round(sec / 3));
    const prints: PiecePrint[] = [];
    for (let i = 0; i < pieces; i++)
      prints.push({ from: (i * sec) / pieces, to: ((i + 1) * sec) / pieces, print });
    const phrase: Phrase = { channel: 'others', start, end: start + sec, text };
    return { phrase, prints };
  };
  const hear = (flow: ReturnType<typeof createSpeakerFlow>, w: World, said: ReturnType<typeof heard>[]) => {
    w.phrases = said.map((t) => t.phrase);
    w.file = fileOf(w.phrases);
    for (const t of said) {
      expect(flow.wantsPrints(session)).toBe(true);
      flow.heard(session, t.phrase, t.prints);
    }
  };
  const shown = (flow: ReturnType<typeof createSpeakerFlow>, w: World) =>
    flow.label(session.dir, w.phrases).map((p) => p.speaker);

  test('the rule gives the fixture its name', () => {
    expect(onlyOther(event)).toBe('Ana Souza');
  });

  test('the voices the split made of the other side are all that person, in the file and on the page', async () => {
    const w = two();
    const flow = createSpeakerFlow(w);
    await flow.transcribed(session);
    await flow.diarized('s1', three);
    expect(transcriptOf(w)).toEqual(written('Ana Souza', 'Ana Souza'));
    expect(transcriptOf(w).join('\n')).not.toMatch(/Speaker \d|Others/);
    expect(speakersOf(w)).toEqual(['Me', 'Ana Souza']);
    // The folder keeps the voices as they were told apart, and nothing of the name: it is worked out when shown.
    expect(w.saved.get(session.dir)).toEqual({ turns: three, names: {} });
    expect(flow.view(session)?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza', byInvite: true },
      { label: 'S2', shown: 'Speaker 2', name: 'Ana Souza', byInvite: true },
      { label: 'S3', shown: 'Speaker 3', name: 'Ana Souza', byInvite: true },
    ]);
    // A later render of the file says the same.
    expect(flow.label(session.dir, phrases).map((p) => p.speaker)).toEqual([
      undefined,
      'Ana Souza',
      'Ana Souza',
    ]);
    expect(w.logs).toEqual([]);
  });

  test('sixty-five voices for one person are kept and shown as that person, where an invite of more leaves Others', async () => {
    const many = voicesOf(65);
    const w = two();
    const flow = createSpeakerFlow(w);
    await flow.transcribed(session);
    await flow.diarized('s1', many);
    expect(w.saved.get(session.dir)).toEqual({ turns: many, names: {} });
    expect(transcriptOf(w)).toEqual(written('Ana Souza', 'Ana Souza'));
    expect(speakersOf(w)).toEqual(['Me', 'Ana Souza']);
    expect(flow.view(session)?.labels).toHaveLength(65);
    expect(w.logs).toEqual([]);
    // The same voices for the invite of three of the other tests are not believed.
    const more = world();
    const other = createSpeakerFlow(more);
    await other.transcribed(session);
    await other.diarized('s1', many);
    expect(transcriptOf(more)).toEqual(untouched);
    expect(more.logs).toEqual(['speakers: 65 voices that count, of 65, for 3 invited, left as Others']);
  });

  test('while it is recorded the other side has the name from the first word, however many voices are heard', async () => {
    const w = two();
    const flow = createSpeakerFlow(w);
    // Four seconds: no voice is shown yet, and the phrase is that person's all the same.
    const first = heard(3, 4, [0, 0, 0, 0, 0, 0, 1]);
    hear(flow, w, [first]);
    expect(shown(flow, w)).toEqual(['Ana Souza']);
    // Six more voices of six seconds each: too many for an invite of two, and all the one person.
    const many = Array.from({ length: 6 }, (_, i) => {
      const print = [0, 0, 0, 0, 0, 0, 0];
      print[i] = 1;
      return heard(10 + i * 6, 6, print);
    });
    for (const m of many) flow.heard(session, m.phrase, m.prints);
    w.phrases = [first.phrase, ...many.map((m) => m.phrase)];
    expect(shown(flow, w)).toEqual(w.phrases.map(() => 'Ana Souza'));
    // The voices are still kept apart beside the journal, as for any meeting.
    expect(new Set(w.live.get(session.dir)?.map((t) => t.voice)).size).toBe(7);
    // With no split to take over, the meeting is listed with the voices heard for five seconds or more (six of
    // the seven), each to confirm or to rename.
    await flow.transcribed(session);
    flow.failed('s1');
    const labels = flow.view(session)?.labels ?? [];
    expect(labels).toHaveLength(6);
    expect(labels.every((l) => l.name === 'Ana Souza' && l.byInvite === true)).toBe(true);
  });

  test('without the speaker models there are no voices, and the other side is that person still', () => {
    const w = two();
    w.models = false;
    const flow = createSpeakerFlow(w);
    expect(flow.wantsPrints(session)).toBe(false);
    expect(flow.label(session.dir, phrases).map((p) => p.speaker)).toEqual([
      undefined,
      'Ana Souza',
      'Ana Souza',
    ]);
    // What the owner says is never touched.
    expect(flow.label(session.dir, phrases)[0]).toEqual(phrases[0]);
  });

  test('voice memory is not asked who a voice sounds like, and learns nothing by itself', async () => {
    const w = two();
    w.memoryOn = true;
    await w.memory.remember('Carla Dias', ana);
    await w.memory.settled();
    const learned = w.voiceData;
    const flow = createSpeakerFlow(w);
    // Twelve seconds of the voice voice memory knows as somebody else.
    hear(flow, w, [heard(3, 12, ana), heard(15, 12, bruno, 'and me too')]);
    expect(shown(flow, w)).toEqual(['Ana Souza', 'Ana Souza']);
    expect(w.liveNamed.get(session.dir)).toBeUndefined();
    await flow.transcribed(session);
    const final = [
      { start: 2.5, end: 15, speaker: 'S1' },
      { start: 15, end: 28, speaker: 'S2' },
    ];
    await flow.diarized('s1', final, [
      { speaker: 'S1', print: ana },
      { speaker: 'S2', print: bruno },
    ]);
    expect(w.saved.get(session.dir)).toEqual({ turns: final, names: {} });
    expect(transcriptOf(w).join('\n')).not.toMatch(/Carla Dias|Speaker \d|Others/);
    await w.memory.settled();
    expect(w.voiceData).toEqual(learned);
  });

  test('a voice the owner names is named alone: the others stay the invited person', async () => {
    const w = two();
    w.memoryOn = true;
    const flow = createSpeakerFlow(w);
    await flow.transcribed(session);
    await flow.diarized('s1', three, [
      { speaker: 'S1', print: ana },
      { speaker: 'S2', print: bruno },
    ]);
    expect(await flow.name(session, 'S2', 'Bruno Lima')).toEqual({ ok: true });
    expect(w.saved.get(session.dir)).toEqual({ turns: three, names: { S2: 'Bruno Lima' } });
    expect(transcriptOf(w)).toEqual(written('Ana Souza', 'Bruno Lima'));
    expect(speakersOf(w)).toEqual(['Me', 'Ana Souza', 'Bruno Lima']);
    expect(flow.view(session)?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza', byInvite: true },
      { label: 'S2', shown: 'Speaker 2', name: 'Bruno Lima' },
      { label: 'S3', shown: 'Speaker 3', name: 'Ana Souza', byInvite: true },
    ]);
    // Voice memory learned the voice the owner named, and not the one only the invite names.
    await w.memory.settled();
    expect(w.memory.suggest([{ speaker: 'x', print: bruno }]).x).toBe('Bruno Lima');
    expect(w.memory.suggest([{ speaker: 'x', print: ana }]).x).toBeUndefined();
  });

  test('saving the name of the invite for a voice makes it the owner’s: the mark goes and the voice is learned', async () => {
    const w = two();
    w.memoryOn = true;
    const flow = createSpeakerFlow(w);
    await flow.transcribed(session);
    await flow.diarized('s1', three, [{ speaker: 'S1', print: ana }]);
    expect(await flow.name(session, 'S1', 'Ana Souza')).toEqual({ ok: true });
    expect(w.saved.get(session.dir)).toEqual({ turns: three, names: { S1: 'Ana Souza' } });
    expect(flow.view(session)?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza' },
      { label: 'S2', shown: 'Speaker 2', name: 'Ana Souza', byInvite: true },
      { label: 'S3', shown: 'Speaker 3', name: 'Ana Souza', byInvite: true },
    ]);
    await w.memory.settled();
    expect(w.memory.suggest([{ speaker: 'x', print: ana }]).x).toBe('Ana Souza');
    // Renamed later, it goes alone again: the owner never said the other voices are this one.
    expect(await flow.name(session, 'S1', 'Rui Lima')).toEqual({ ok: true });
    expect(w.saved.get(session.dir)?.names).toEqual({ S1: 'Rui Lima' });
    expect(transcriptOf(w)).toEqual(written('Rui Lima', 'Ana Souza'));
  });

  test('a name of the invite that reads like a label of the app, or is longer than a name can be, is not given', async () => {
    // Two hundred letters are still a name, as for one the owner types.
    const longest = createSpeakerFlow(two('a'.repeat(200)));
    expect(longest.label(session.dir, phrases)[1]?.speaker).toBe('a'.repeat(200));
    // Also in letters of another script that look like the label's, which whoever sends the invite may choose.
    for (const other of [
      'Speaker 1',
      'Me',
      'Others',
      '  ',
      'a'.repeat(201),
      '\u041c\u0435',
      '\u039c\u0395',
      'Speaker l',
      '0thers',
      '\u0ce6thers',
      '\u0c02thers',
    ]) {
      const w = two(other);
      const flow = createSpeakerFlow(w);
      await flow.transcribed(session);
      await flow.diarized('s1', turns);
      expect(transcriptOf(w)).toEqual(written('Speaker 1', 'Speaker 2'));
      // Nor is it written where no voice was told: that stays Others.
      const unvoiced: Phrase = { channel: 'others', start: 40, end: 41, text: 'later' };
      expect(flow.label(session.dir, [unvoiced])).toEqual([unvoiced]);
    }
  });

  test('a session that kept no such name is as any other meeting: the same invite, the voices told apart', async () => {
    // A recording of a build before this, or an event the rule gave no name for.
    const w = two(null);
    const flow = createSpeakerFlow(w);
    await flow.transcribed(session);
    await flow.diarized('s1', turns);
    expect(transcriptOf(w)).toEqual(written('Speaker 1', 'Speaker 2'));
    expect(flow.view(session)?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1' },
      { label: 'S2', shown: 'Speaker 2' },
    ]);
    // And five voices for its two people are too many, as before.
    const many = two(null);
    const other = createSpeakerFlow(many);
    await other.transcribed(session);
    await other.diarized('s1', voicesOf(5));
    expect(transcriptOf(many)).toEqual(untouched);
  });

  test('a meeting whose name cannot be read is as any other', async () => {
    const w = two();
    const meeting = w.meeting;
    let fails = false;
    w.meeting = (dir) => {
      if (fails) throw new Error('unreadable');
      return meeting(dir);
    };
    const flow = createSpeakerFlow(w);
    await flow.transcribed(session);
    await flow.diarized('s1', turns);
    fails = true;
    expect(flow.label(session.dir, phrases).map((p) => p.speaker)).toEqual([
      undefined,
      'Speaker 1',
      'Speaker 2',
    ]);
  });
});

describe('asOnePerson and unheardAs', () => {
  const file: SpeakerFile = { turns, names: {} };

  test('every label without a name of the owner takes the name, and is marked', () => {
    expect(asOnePerson(file, 'Ana Souza')).toEqual({
      turns,
      names: { S1: 'Ana Souza', S2: 'Ana Souza' },
      byInvite: ['S1', 'S2'],
    });
  });

  test('a name the owner gave stands; one voice memory gave gives way, and its mark with it', () => {
    expect(asOnePerson({ turns, names: { S1: 'Rui Lima' } }, 'Ana Souza')).toEqual({
      turns,
      names: { S1: 'Rui Lima', S2: 'Ana Souza' },
      byInvite: ['S2'],
    });
    expect(asOnePerson({ turns, names: { S1: 'Carla Dias' }, byVoice: ['S1'] }, 'Ana Souza')).toEqual({
      turns,
      names: { S1: 'Ana Souza', S2: 'Ana Souza' },
      byInvite: ['S1', 'S2'],
    });
  });

  test('a file whose labels the owner named all is given back as it is, and so is one without voices', () => {
    const named: SpeakerFile = { turns, names: { S1: 'Rui Lima', S2: 'Bruno Lima' } };
    expect(asOnePerson(named, 'Ana Souza')).toBe(named);
    const none: SpeakerFile = { turns: [], names: {} };
    expect(asOnePerson(none, 'Ana Souza')).toBe(none);
  });

  test('a name saved before that reads like a label is as no name', () => {
    expect(asOnePerson({ turns, names: { S1: 'Speaker 1' } }, 'Ana Souza').names).toEqual({
      S1: 'Ana Souza',
      S2: 'Ana Souza',
    });
  });

  const unvoiced: Phrase[] = [
    { channel: 'me', start: 1, end: 2, text: 'bom dia' },
    { channel: 'others', start: 3, end: 5, text: 'hello there' },
    { channel: 'others', start: 8, end: 9, text: 'and me too', speaker: 'Rui Lima' },
  ];
  const speakers = (out: Phrase[]) => out.map((p) => p.speaker);

  test('what the other side said with no voice told is that person’s; a phrase with a voice and the owner’s are left', () => {
    expect(speakers(unheardAs(unvoiced, undefined, 'Ana Souza'))).toEqual([
      undefined,
      'Ana Souza',
      'Rui Lima',
    ]);
    expect(speakers(unheardAs(unvoiced, asOnePerson(file, 'Ana Souza'), 'Ana Souza'))).toEqual([
      undefined,
      'Ana Souza',
      'Rui Lima',
    ]);
    expect(unheardAs(unvoiced, undefined, 'Ana Souza')[0]).toBe(unvoiced[0]);
  });

  test('when the owner gave every voice one other name, that is who the other side is', () => {
    const all: SpeakerFile = { turns, names: { S1: 'Rui Lima', S2: 'Rui Lima' } };
    expect(speakers(unheardAs(unvoiced, all, 'Ana Souza'))).toEqual([undefined, 'Rui Lima', 'Rui Lima']);
    // A voice nobody named is no word of the owner about the other side, alone or beside a named one.
    expect(speakers(unheardAs(unvoiced, { turns: turns.slice(0, 1), names: {} }, 'Ana Souza'))).toEqual([
      undefined,
      'Ana Souza',
      'Rui Lima',
    ]);
    expect(speakers(unheardAs(unvoiced, { turns, names: { S1: 'Rui Lima' } }, 'Ana Souza'))).toEqual([
      undefined,
      'Ana Souza',
      'Rui Lima',
    ]);
    // Two names among the voices: the invite's stands for what no voice was told for.
    const split = asOnePerson({ turns, names: { S1: 'Rui Lima' } }, 'Ana Souza');
    expect(speakers(unheardAs(unvoiced, split, 'Ana Souza'))).toEqual([undefined, 'Ana Souza', 'Rui Lima']);
  });
});

describe('names from the window of the call', () => {
  const ON = 'a1b2c3d4';
  const OFF = 'e5f6a7b8';
  const rows = (speaking: string) =>
    ['Ana Souza', 'Bia Lima', 'Eva Dias'].map((name, i) => ({
      id: `${i + 1}`.repeat(8),
      name,
      form: name === speaking ? ON : OFF,
    }));
  /** The People panel was open through the fixture's two voices: one person marked in each. */
  const looked = (first = 'Ana Souza', second = 'Bia Lima'): WindowRead[] => [
    ...[3, 3.5, 4, 4.5, 5, 5.5].map((at) => ({ at, people: rows(first) })),
    ...[7.7, 8.2, 8.7, 9.2, 9.7, 10.2].map((at) => ({ at, people: rows(second) })),
  ];
  const seen = (reads: WindowRead[] = looked()) => {
    const w = world();
    w.windowReads = () => reads;
    return w;
  };
  const split = async (w: World) => {
    const flow = createSpeakerFlow(w);
    await flow.transcribed(session);
    await flow.diarized('s1', turns);
    return flow;
  };

  test('the voices of the split take the names of who was marked while they spoke: in the file, and on the page as not confirmed', async () => {
    const w = seen();
    const flow = await split(w);
    expect(transcriptOf(w)).toEqual([lineOf(0, 'Me'), lineOf(1, 'Ana Souza'), lineOf(2, 'Bia Lima')]);
    expect(speakersOf(w)).toEqual(['Me', 'Ana Souza', 'Bia Lima']);
    expect(flow.view(session)?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza', byWindow: true },
      { label: 'S2', shown: 'Speaker 2', name: 'Bia Lima', byWindow: true },
    ]);
    // Worked out each time: the folder keeps the voices and no name the owner did not give.
    expect(w.saved.get(session.dir)).toEqual({ turns, names: {} });
    expect(w.logs).toEqual([]);
  });

  test('the owner names one such voice: that voice alone, and it is then the owner’s; Save of the name confirms it', async () => {
    // The split cut one person in two, and a second person spoke after: the first two voices are both her.
    const three = [...turns, { start: 12, end: 16, speaker: 'S3' }];
    const w = seen([
      ...looked('Ana Souza', 'Ana Souza'),
      ...[12.5, 13, 13.5, 14, 14.5, 15].map((at) => ({ at, people: rows('Bia Lima') })),
    ]);
    const flow = createSpeakerFlow(w);
    await flow.transcribed(session);
    await flow.diarized('s1', three);
    expect(transcriptOf(w)).toEqual([lineOf(0, 'Me'), lineOf(1, 'Ana Souza'), lineOf(2, 'Ana Souza')]);
    expect(await flow.name(session, 'S2', 'Rui Lima')).toEqual({ ok: true });
    expect(transcriptOf(w)).toEqual([lineOf(0, 'Me'), lineOf(1, 'Ana Souza'), lineOf(2, 'Rui Lima')]);
    expect(flow.view(session)?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza', byWindow: true },
      { label: 'S2', shown: 'Speaker 2', name: 'Rui Lima' },
      { label: 'S3', shown: 'Speaker 3', name: 'Bia Lima', byWindow: true },
    ]);
    expect(await flow.name(session, 'S1', 'Ana Souza')).toEqual({ ok: true });
    expect(flow.view(session)?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza' },
      { label: 'S2', shown: 'Speaker 2', name: 'Rui Lima' },
      { label: 'S3', shown: 'Speaker 3', name: 'Bia Lima', byWindow: true },
    ]);
    // What is kept has the owner's two names and no key of the window.
    expect(w.saved.get(session.dir)).toEqual({ turns: three, names: { S1: 'Ana Souza', S2: 'Rui Lima' } });
  });

  test('a name the owner gave before stands, and a meeting of two takes its name from the invite', async () => {
    const w = seen();
    const flow = await split(w);
    expect(await flow.name(session, 'S1', 'Carla Dias')).toEqual({ ok: true });
    expect(transcriptOf(w)).toEqual([lineOf(0, 'Me'), lineOf(1, 'Carla Dias'), lineOf(2, 'Bia Lima')]);

    const two = seen();
    two.meeting = () => ({ startedAt: START, front, other: 'Carla Dias' });
    const other = await split(two);
    expect(transcriptOf(two)).toEqual([lineOf(0, 'Me'), lineOf(1, 'Carla Dias'), lineOf(2, 'Carla Dias')]);
    expect(other.view(session)?.labels.map((l) => [l.byInvite, l.byWindow])).toEqual([
      [true, undefined],
      [true, undefined],
    ]);
  });

  test('without reads, with reads that cannot be read, or with too few of them, the voices are as they were told apart', async () => {
    const plain = [lineOf(0, 'Me'), lineOf(1, 'Speaker 1'), lineOf(2, 'Speaker 2')];
    const none = seen([]);
    await split(none);
    expect(transcriptOf(none)).toEqual(plain);
    const broken = world();
    broken.windowReads = () => {
      throw new Error('unreadable');
    };
    await split(broken);
    expect(transcriptOf(broken)).toEqual(plain);
    const few = seen(looked().filter((r) => r.at < 5 || r.at > 9.5));
    await split(few);
    expect(transcriptOf(few)).toEqual(plain);
  });

  test('a name that reads like a label of the app, or is longer than a name can be, is not given', () => {
    const file = { turns, names: {} };
    for (const name of ['Me', 'Speaker 2', 'Others', '\u041c\u0435', '  ', 'a'.repeat(201)])
      expect(asSeenInWindow(file, { S1: name })).toBe(file);
    expect(asSeenInWindow(file, { S1: 'a'.repeat(200) }).names).toEqual({ S1: 'a'.repeat(200) });
    // Written as any name is: on one line, without a colon.
    expect(asSeenInWindow(file, { S1: ' Ana:\n Souza ' }).names).toEqual({ S1: 'Ana Souza' });
  });

  test('a name by voice gives way, the owner’s does not, and a label the meeting has not is nobody', () => {
    const file = { turns, names: { S1: 'Voz Um', S2: 'Carla Dias' }, byVoice: ['S1'] };
    expect(asSeenInWindow(file, { S1: 'Ana Souza', S2: 'Bia Lima', S9: 'Rui Lima' })).toEqual({
      turns,
      names: { S1: 'Ana Souza', S2: 'Carla Dias' },
      byWindow: ['S1'],
    });
    // A voice the window says nothing of keeps the name voice memory gave it, and its mark.
    const both = { turns, names: { S1: 'Voz Um', S2: 'Voz Dois' }, byVoice: ['S1', 'S2'] };
    expect(asSeenInWindow(both, { S1: 'Ana Souza' })).toEqual({
      turns,
      names: { S1: 'Ana Souza', S2: 'Voz Dois' },
      byVoice: ['S2'],
      byWindow: ['S1'],
    });
    expect(asSeenInWindow(both, {})).toBe(both);
  });

  test('a look at the window is kept with the session; not for one that is held, and a disk that fails is said once', () => {
    const w = world();
    const kept: [string, WindowRead][] = [];
    let fails = false;
    w.keepWindowRead = (dir, read) => {
      if (fails) throw Object.assign(new Error('x'), { code: 'ENOSPC' });
      kept.push([dir, read]);
    };
    const flow = createSpeakerFlow(w);
    const read = { at: 4, people: rows('Ana Souza') };
    flow.seen(session, read);
    expect(kept).toEqual([[session.dir, read]]);
    fails = true;
    flow.seen(session, read);
    flow.seen(session, read);
    expect(w.logs).toEqual(['speakers: call window not kept ENOSPC']);
    fails = false;
    w.held.add(session.dir);
    flow.seen(session, read);
    expect(kept).toHaveLength(1);
    // A flow that was given no place to keep them keeps none.
    const without = world();
    expect(() => createSpeakerFlow(without).seen(session, read)).not.toThrow();
  });
});
