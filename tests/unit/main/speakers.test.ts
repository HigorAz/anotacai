import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { renderTranscript, serializeMeeting } from '../../../src/core/meetingFile/format.ts';
import { FRONT_FILE, KEPT_FILE } from '../../../src/core/meetingFile/live.ts';
import { readOwnedSection } from '../../../src/core/meetingFile/sections.ts';
import { MeetingWriter } from '../../../src/core/meetingFile/writer.ts';
import { realDisk } from '../../../src/core/recording/disk.ts';
import { writeManifest } from '../../../src/core/recording/manifest.ts';
import { defaultSettings } from '../../../src/core/settings/schema.ts';
import { Journal } from '../../../src/core/stt/journal.ts';
import { createVoiceMemory } from '../../../src/core/transcript/voiceMemory.ts';
import { launchSteps } from '../../../src/main/services/recordingService.ts';
import { sweepAudio } from '../../../src/main/services/recoveryService.ts';
import {
  CALL_WINDOW_FILE,
  createAppSpeakers,
  LIVE_VOICES_FILE,
  SPEAKERS_FILE,
  SPEAKERS_PENDING,
  SPEAKERS_WAV,
  speakerHandlers,
} from '../../../src/main/services/speakers.ts';
import type { MeetingFront, Phrase } from '../../../src/shared/types.ts';
import { fakeCipher } from '../core/transcript/voiceCipher.ts';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const START = '2026-11-24T15:00:00-03:00';
const ID = '20261124-150000-abcdef';
const phrases: Phrase[] = [
  { channel: 'me', start: 1, end: 2, text: 'bom dia' },
  { channel: 'others', start: 3, end: 5, text: 'hello there' },
];
/** The line the real writer gives the Others phrase when its voice is `who`. */
const othersLine = (who: string): string =>
  renderTranscript(START, [{ ...(phrases[1] as Phrase), speaker: who }]);
const front: MeetingFront = {
  id: ID,
  title: 'Weekly',
  start: START,
  source: 'adhoc',
  attendees: [{ name: 'Ana Souza' }],
  languages: ['en'],
  speakers: ['Me', 'Others'],
  summary: 'off',
};

async function place(options: { inFolder: boolean; saved?: Record<string, unknown> }) {
  const base = mkdtempSync(join(tmpdir(), 'anotacai-speakers-'));
  made.push(base);
  const root = join(base, 'sessions');
  const dir = join(root, ID);
  const meetings = join(base, 'meetings');
  mkdirSync(dir, { recursive: true });
  mkdirSync(meetings);
  const meta = { sessionId: ID, startedAt: START, title: 'Weekly', source: 'adhoc' as const };
  writeManifest(dir, { ...meta, finished: true, transcribed: true, samples: { me: 0, others: 0 } }, realDisk);
  writeFileSync(join(dir, 'others.pcm'), Buffer.alloc(3 * 16_000 * 2, 1));
  const journal = new Journal(dir);
  for (const p of phrases) journal.append(p);
  writeFileSync(join(dir, FRONT_FILE), JSON.stringify({ front, made: true, ...options.saved }));
  const sections = { Transcript: renderTranscript(START, phrases), 'My notes': 'mine' };
  if (options.inFolder) await new MeetingWriter(meetings).create(front, sections);
  else writeFileSync(join(dir, KEPT_FILE), serializeMeeting(front, sections));
  const asked: string[] = [];
  const logs: string[] = [];
  let voices: Uint8Array | undefined;
  let reads = 0;
  const folderWriter = new MeetingWriter(meetings);
  const make = () =>
    createAppSpeakers({
      root,
      settings: () => ({ ...defaultSettings(), meetingsFolder: meetings }),
      ready: () => true,
      diarize: (_s, wavPath) => asked.push(wavPath),
      isHeld: () => false,
      edit: (id, change) => folderWriter.edit(id, change),
      memory: createVoiceMemory({
        on: () => false,
        cipher: fakeCipher(),
        store: {
          read: () => {
            reads++;
            return voices;
          },
          write: (t) => {
            voices = t;
          },
          remove: () => {
            voices = undefined;
          },
        },
      }),
      log: (w) => logs.push(w),
    });
  const speakers = make();
  const meetingText = () =>
    options.inFolder
      ? readFileSync(join(meetings, readdirSync(meetings)[0] ?? ''), 'utf8')
      : readFileSync(join(dir, KEPT_FILE), 'utf8');
  return { speakers, dir, root, base, asked, logs, meetingText, again: make, reads: () => reads };
}

test('a recording is diarized from a WAV beside it, which goes once the turns are in', async () => {
  const w = await place({ inFolder: true });
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  expect(w.asked).toEqual([join(w.dir, SPEAKERS_WAV)]);
  expect(readFileSync(join(w.dir, SPEAKERS_WAV)).subarray(0, 4).toString()).toBe('RIFF');
  expect(w.speakers.running()).toEqual([ID]);
  await w.speakers.diarized(ID, [{ start: 2, end: 6, speaker: 'S1' }]);
  expect(existsSync(join(w.dir, SPEAKERS_WAV))).toBe(false);
  expect(JSON.parse(readFileSync(join(w.dir, SPEAKERS_FILE), 'utf8'))).toEqual({
    turns: [{ start: 2, end: 6, speaker: 'S1' }],
    names: {},
  });
  expect(w.meetingText()).toContain(othersLine('Speaker 1'));
  expect(w.meetingText()).toContain('speakers: [Me, Speaker 1]');
  expect(w.speakers.list()).toEqual([
    {
      sessionId: ID,
      title: 'Weekly',
      start: START,
      invitees: ['Ana Souza'],
      labels: [{ label: 'S1', shown: 'Speaker 1' }],
    },
  ]);
  expect(await w.speakers.name({ sessionId: ID, dir: w.dir }, 'S1', 'Ana Souza')).toEqual({ ok: true });
  expect(w.meetingText()).toContain(othersLine('Ana Souza'));
  expect(w.meetingText()).toContain('## My notes\n\nmine\n');
  expect(w.logs).toEqual([]);
});

test('a meeting of two: the name kept with the session is on every voice, and the folder keeps the voices only', async () => {
  const w = await place({ inFolder: true, saved: { other: 'Ana Souza' } });
  const turns = [
    { start: 2, end: 4, speaker: 'S1' },
    { start: 4, end: 6, speaker: 'S2' },
  ];
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  await w.speakers.diarized(ID, turns);
  expect(w.meetingText()).toContain(othersLine('Ana Souza'));
  expect(w.meetingText()).toContain('speakers: [Me, Ana Souza]');
  // What is in the folder is what any meeting has, so every version reads it.
  expect(JSON.parse(readFileSync(join(w.dir, SPEAKERS_FILE), 'utf8'))).toEqual({ turns, names: {} });
  const labels = [
    { label: 'S1', shown: 'Speaker 1', name: 'Ana Souza', byInvite: true },
    { label: 'S2', shown: 'Speaker 2', name: 'Ana Souza', byInvite: true },
  ];
  expect(w.speakers.list()[0]?.labels).toEqual(labels);
  // Read again by a later run, it is the same.
  expect(w.again().list()[0]?.labels).toEqual(labels);
  // A name saved for one voice is the only thing added to the file in the folder, which is still read.
  expect(await w.speakers.name({ sessionId: ID, dir: w.dir }, 'S2', 'Bruno Lima')).toEqual({ ok: true });
  expect(JSON.parse(readFileSync(join(w.dir, SPEAKERS_FILE), 'utf8'))).toEqual({
    turns,
    names: { S2: 'Bruno Lima' },
  });
  expect(w.again().list()[0]?.labels).toEqual([
    labels[0],
    { label: 'S2', shown: 'Speaker 2', name: 'Bruno Lima' },
  ]);
  expect(w.logs).toEqual([]);
});

test.each([
  ['not a name', { other: 7 }],
  ['blank', { other: '  ' }],
  ['absent, as a version before kept it', {}],
])('a session whose kept name of the other one is %s has its voices told apart', async (_what, saved) => {
  const w = await place({ inFolder: true, saved });
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  await w.speakers.diarized(ID, [{ start: 2, end: 6, speaker: 'S1' }]);
  expect(w.meetingText()).toContain(othersLine('Speaker 1'));
  expect(w.speakers.list()[0]?.labels).toEqual([{ label: 'S1', shown: 'Speaker 1' }]);
});

test('a name kept beside the frontmatter of another session is nobody’s', async () => {
  const w = await place({
    inFolder: true,
    saved: { front: { ...front, id: 'another' }, other: 'Ana Souza' },
  });
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  await w.speakers.diarized(ID, [{ start: 2, end: 6, speaker: 'S1' }]);
  expect(w.meetingText()).toContain(othersLine('Speaker 1'));
});

/** Four voices where the front lists one person: more than an invite of one allows. S1 speaks the phrase. */
const fourVoices = [
  { start: 2, end: 6, speaker: 'S1' },
  { start: 7, end: 9, speaker: 'S2' },
  { start: 10, end: 12, speaker: 'S3' },
  { start: 13, end: 15, speaker: 'S4' },
];

test('a session whose event had a group address among its guests keeps more voices than its front lists people', async () => {
  const w = await place({ inFolder: true, saved: { group: true } });
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  await w.speakers.diarized(ID, fourVoices);
  expect(w.meetingText()).toContain(othersLine('Speaker 1'));
  expect(w.speakers.list()[0]?.labels.map((l) => l.shown)).toEqual([
    'Speaker 1',
    'Speaker 2',
    'Speaker 3',
    'Speaker 4',
  ]);
  // The word is of the session's folder only: the speaker file has the voices and no more.
  expect(Object.keys(JSON.parse(readFileSync(join(w.dir, 'speakers.json'), 'utf8'))).sort()).toEqual([
    'names',
    'turns',
  ]);
});

test.each([
  ['absent', {}],
  ['not true', { group: 'true' }],
])('with that word %s, so many voices for one person invited are not believed', async (_what, saved) => {
  const w = await place({ inFolder: true, saved });
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  await w.speakers.diarized(ID, fourVoices);
  expect(w.meetingText()).toContain(othersLine('Others'));
  expect(w.meetingText()).not.toContain('Speaker 1');
});

describe('what the window of the call showed, kept with the session', () => {
  const ON = 'a1b2c3d4';
  const OFF = 'e5f6a7b8';
  const rows = (speaking: string) =>
    ['Ana Souza', 'Bia Lima', 'Eva Dias'].map((name, i) => ({
      id: `${i + 1}`.repeat(8),
      name,
      form: name === speaking ? ON : OFF,
    }));
  /** Two voices where the front lists one person; the People panel was open through both. */
  const two = [
    { start: 2, end: 6, speaker: 'S1' },
    { start: 7, end: 11, speaker: 'S2' },
  ];
  const looked = [
    ...[2.5, 3, 3.5, 4, 4.5, 5].map((at) => ({ at, people: rows('Bia Lima') })),
    ...[7.7, 8.2, 8.7, 9.2, 9.7, 10.2].map((at) => ({ at, people: rows('Eva Dias') })),
  ];
  const posix = process.platform === 'win32' ? test.skip : test;

  test('each look is a line of the session’s folder, for the owner alone, and the voices take the names from it', async () => {
    const w = await place({ inFolder: true });
    const session = { sessionId: ID, dir: w.dir };
    for (const read of looked) w.speakers.seen(session, read);
    const path = join(w.dir, CALL_WINDOW_FILE);
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(looked.length);
    expect(JSON.parse(lines[0] ?? '')).toEqual(looked[0]);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    await w.speakers.transcribed(session);
    await w.speakers.diarized(ID, two);
    // The phrase of the fixture is spoken by the first voice, which the panel marked Bia for.
    expect(w.meetingText()).toContain(othersLine('Bia Lima'));
    expect(w.speakers.list()[0]?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1', name: 'Bia Lima', byWindow: true },
      { label: 'S2', shown: 'Speaker 2', name: 'Eva Dias', byWindow: true },
    ]);
    // The speaker file has the voices and no name the owner did not give.
    expect(JSON.parse(readFileSync(join(w.dir, SPEAKERS_FILE), 'utf8'))).toEqual({ turns: two, names: {} });
    // A later run reads the same from the folder.
    expect(
      w
        .again()
        .list()[0]
        ?.labels.map((l) => l.name),
    ).toEqual(['Bia Lima', 'Eva Dias']);
    expect(w.logs).toEqual([]);
  });

  test('a file that is gone is no names from then on, and a line that is no look is left out', async () => {
    const w = await place({ inFolder: true });
    const session = { sessionId: ID, dir: w.dir };
    for (const read of looked) w.speakers.seen(session, read);
    writeFileSync(join(w.dir, CALL_WINDOW_FILE), '{"at":1,"text":"what was said"}\nnot a line\n', {
      flag: 'a',
    });
    await w.speakers.transcribed(session);
    await w.speakers.diarized(ID, two);
    expect(w.speakers.list()[0]?.labels.map((l) => l.name)).toEqual(['Bia Lima', 'Eva Dias']);
    rmSync(join(w.dir, CALL_WINDOW_FILE));
    expect(w.speakers.list()[0]?.labels).toEqual([
      { label: 'S1', shown: 'Speaker 1' },
      { label: 'S2', shown: 'Speaker 2' },
    ]);
  });

  test('what cannot be read back as a look is not written', async () => {
    const w = await place({ inFolder: true });
    const session = { sessionId: ID, dir: w.dir };
    w.speakers.seen(session, { at: 3, people: [{ id: 'not a key', name: 'Ana Souza', form: ON }] });
    w.speakers.seen(session, { at: 3 });
    w.speakers.seen(session, { at: Number.NaN, caption: 'Ana Souza' });
    expect(existsSync(join(w.dir, CALL_WINDOW_FILE))).toBe(false);
    w.speakers.seen(session, { at: 3, caption: 'Ana Souza' });
    expect(readFileSync(join(w.dir, CALL_WINDOW_FILE), 'utf8')).toBe('{"at":3,"caption":"Ana Souza"}\n');
  });

  test('a file as large as is read is not added to: what it has still names the voices, and it is said once', async () => {
    const w = await place({ inFolder: true });
    const session = { sessionId: ID, dir: w.dir };
    for (const read of looked) w.speakers.seen(session, read);
    const path = join(w.dir, CALL_WINDOW_FILE);
    // Hours of a panel in which nobody is marked: lines of a later time, up to less than one line short of
    // what is read.
    const line = `${JSON.stringify({ at: 5000, people: rows('nobody') })}\n`;
    const room = (4 << 20) - statSync(path).size;
    writeFileSync(path, line.repeat(Math.floor(room / line.length)), { flag: 'a' });
    const full = statSync(path).size;
    expect((4 << 20) - full).toBeLessThan(line.length);
    w.speakers.seen(session, { at: 6000, people: rows('Bia Lima') });
    w.speakers.seen(session, { at: 6003, people: rows('Bia Lima') });
    expect(statSync(path).size).toBe(full);
    expect(w.logs).toEqual(['speakers: call window not kept EFBIG']);
    await w.speakers.transcribed(session);
    await w.speakers.diarized(ID, two);
    expect(w.speakers.list()[0]?.labels.map((l) => l.name)).toEqual(['Bia Lima', 'Eva Dias']);
  });

  posix('a link in its place is not written through, and not read', async () => {
    const w = await place({ inFolder: true });
    const session = { sessionId: ID, dir: w.dir };
    const target = join(w.base, 'elsewhere.jsonl');
    writeFileSync(target, '');
    symlinkSync(target, join(w.dir, CALL_WINDOW_FILE));
    w.speakers.seen(session, looked[0] as (typeof looked)[number]);
    expect(readFileSync(target, 'utf8')).toBe('');
    expect(w.logs).toEqual(['speakers: call window not kept ELOOP']);
  });
});

test('a meeting kept in app data is renamed there', async () => {
  const w = await place({ inFolder: false });
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  await w.speakers.diarized(ID, [{ start: 2, end: 6, speaker: 'S1' }]);
  expect(await w.speakers.name({ sessionId: ID, dir: w.dir }, 'S1', 'Ana Souza')).toEqual({ ok: true });
  expect(w.meetingText()).toContain(othersLine('Ana Souza'));
});

test('a recording without a second of Others audio is not diarized', async () => {
  const w = await place({ inFolder: true });
  writeFileSync(join(w.dir, 'others.pcm'), Buffer.alloc(100));
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  expect(w.asked).toEqual([]);
  expect(w.logs).toEqual(['speakers: no audio too-short']);
  expect(existsSync(join(w.dir, SPEAKERS_WAV))).toBe(false);
});

test('the audio sweep never deletes the audio of a session being diarized or waiting to be', async () => {
  const w = await place({ inFolder: true });
  // Audio kept no longer than its transcript: the sweep would take it at once.
  const sweep = (open: string[]) =>
    sweepAudio({
      root: w.root,
      clockFile: join(w.base, 'clock.json'),
      now: new Date(),
      keepDays: 'delete-after-transcript',
      open,
    });
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  // Waiting behind other work of the speech process, then being diarized: the same for the sweep.
  expect(sweep(w.speakers.running())).toEqual([]);
  expect(existsSync(join(w.dir, 'others.pcm'))).toBe(true);
  expect(existsSync(join(w.dir, SPEAKERS_WAV))).toBe(true);
  // Cut by a quit: at the next launch it is resumed before any sweep, and kept again.
  const next = w.again();
  await next.resume();
  expect(next.running()).toEqual([ID]);
  expect(sweep(next.running())).toEqual([]);
  expect(existsSync(join(w.dir, 'others.pcm'))).toBe(true);
  await next.diarized(ID, [{ start: 2, end: 6, speaker: 'S1' }]);
  expect(existsSync(join(w.dir, SPEAKERS_PENDING))).toBe(false);
  expect(sweep(next.running())).toEqual([w.dir]);
  expect(existsSync(join(w.dir, 'others.pcm'))).toBe(false);
});

test('the Speakers page shows the download only while the models are missing, and a click starts it', async () => {
  const w = await place({ inFolder: true });
  const clicks: string[] = [];
  let state: 'missing' | 'ready' = 'missing';
  const handlers = speakerHandlers(w.speakers, defaultSettings, {
    step: () => ({ state, phase: 'download', done: 0, total: 10 }),
    start: () => clicks.push('start'),
    pause: () => clicks.push('pause'),
  });
  expect(handlers['speakers:get']().models).toEqual({
    state: 'missing',
    phase: 'download',
    done: 0,
    total: 10,
  });
  expect(clicks).toEqual([]);
  handlers['speakers:download']();
  handlers['speakers:pause']();
  expect(clicks).toEqual(['start', 'pause']);
  state = 'ready';
  expect(handlers['speakers:get']()).not.toHaveProperty('models');
});

test('the sweep of a session takes what a cut copy of its audio left too', async () => {
  const w = await place({ inFolder: true });
  writeFileSync(join(w.dir, `${SPEAKERS_WAV}.tmp`), 'cut');
  writeFileSync(join(w.dir, 'others.wav.tmp'), 'cut');
  const gone = sweepAudio({
    root: w.root,
    clockFile: join(w.base, 'clock.json'),
    now: new Date(),
    keepDays: 'delete-after-transcript',
    open: [],
  });
  expect(gone).toEqual([w.dir]);
  expect(readdirSync(w.dir).filter((n) => n.endsWith('.tmp') || n.endsWith('.pcm'))).toEqual([]);
});

test('at launch, the cut diarizations are resumed even when the catch-up throws, and before the sweep', () => {
  const done: string[] = [];
  launchSteps({
    recover: () => done.push('recover'),
    deliverKept: () => done.push('deliver'),
    catchUp: () => {
      throw new Error('EIO');
    },
    resume: () => done.push('resume'),
    sweep: () => done.push('sweep'),
    log: (what) => done.push(what),
  });
  expect(done).toEqual(['recover', 'deliver', 'catch up failed', 'resume', 'sweep']);
  const again: string[] = [];
  launchSteps({
    recover: () => {
      throw new Error('EIO');
    },
    deliverKept: () => again.push('deliver'),
    catchUp: () => ['a'],
    resume: () => again.push('resume'),
    sweep: () => again.push('sweep'),
    log: (what) => again.push(what),
  });
  expect(again).toEqual(['catch up failed', 'resume', 'sweep']);
});

test('the view built for every push reads no voice memory file; the page asking for it does', async () => {
  const w = await place({ inFolder: true });
  const handlers = speakerHandlers(w.speakers, defaultSettings, {
    step: () => ({ state: 'missing', phase: 'download', done: 1, total: 10 }),
    start: () => {},
    pause: () => {},
  });
  // As app.ts does at each step of a download, with the switch off and no Settings window open.
  for (let i = 0; i < 5; i++) handlers.view();
  await Promise.resolve();
  expect(w.reads()).toBe(0);
  handlers['speakers:get']();
  await vi.waitFor(() => expect(w.reads()).toBe(1));
});

test('a recording the owner deleted while it was diarized: the answer writes nothing, keeps nothing, leaves no audio', async () => {
  const { eraseSession } = await import('../../../src/core/recording/sessionDir.ts');
  const w = await place({ inFolder: true });
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  const before = w.meetingText();
  eraseSession(w.dir);
  await w.speakers.diarized(ID, [{ start: 2, end: 6, speaker: 'S1' }]);
  expect(readdirSync(w.dir)).toEqual(['deleted']);
  expect(w.meetingText()).toBe(before);
  // Not asked again for it, and never listed for naming.
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  expect(w.asked).toHaveLength(1);
  expect(w.speakers.list()).toEqual([]);
  expect(readdirSync(w.dir)).toEqual(['deleted']);
});

// The voices heard while a session is recorded (core/transcript/liveVoices.ts), kept beside its journal.
describe('the live voices of a session in its folder', () => {
  const session = (w: { dir: string }) => ({ sessionId: ID, dir: w.dir });
  const said: Phrase = { channel: 'others', start: 3, end: 9, text: 'hello there' };
  const prints = [
    { from: 0, to: 3, print: [1, 0, 0] },
    { from: 3, to: 6, print: [1, 0, 0] },
  ];
  const posix = process.platform === 'win32' ? test.skip : test;

  test("a turn a line, when the voice spoke and which: no print, and the file is the owner's alone", async () => {
    const w = await place({ inFolder: true });
    expect(w.speakers.wantsPrints(session(w))).toBe(true);
    w.speakers.heard(session(w), said, prints);
    const path = join(w.dir, LIVE_VOICES_FILE);
    expect(readFileSync(path, 'utf8')).toBe('{"start":3,"end":6,"voice":1}\n{"start":6,"end":9,"voice":1}\n');
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    // A later run reads them back, and the meeting is listed by them.
    expect(
      w
        .again()
        .label(w.dir, [said])
        .map((p) => p.speaker),
    ).toEqual(['Speaker 1']);
    expect(w.logs).toEqual([]);
  });

  posix("a file that others could read is made the owner's alone when it is added to", async () => {
    const w = await place({ inFolder: true });
    const path = join(w.dir, LIVE_VOICES_FILE);
    expect(w.speakers.wantsPrints(session(w))).toBe(true);
    writeFileSync(path, '', { mode: 0o644 });
    chmodSync(path, 0o644);
    w.speakers.heard(session(w), said, prints);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  posix('a link in its place is never written through, and nothing behind it is read', async () => {
    const w = await place({ inFolder: true });
    const target = join(w.base, 'elsewhere.txt');
    writeFileSync(target, 'not ours\n');
    expect(w.speakers.wantsPrints(session(w))).toBe(true);
    symlinkSync(target, join(w.dir, LIVE_VOICES_FILE));
    w.speakers.heard(session(w), said, prints);
    expect(readFileSync(target, 'utf8')).toBe('not ours\n');
    expect(w.logs).toEqual(['speakers: live voices not kept ELOOP']);
    // A later run takes the session for one that has voices kept (nothing is added), and reads none.
    const later = w.again();
    expect(later.wantsPrints(session(w))).toBe(false);
    expect(later.label(w.dir, [said]).map((p) => p.speaker)).toEqual([undefined]);
  });

  test('a file far larger than a recording makes is not read, and not added to', async () => {
    const w = await place({ inFolder: true });
    const line = '{"start":0,"end":6,"voice":1}\n';
    writeFileSync(join(w.dir, LIVE_VOICES_FILE), line.repeat(Math.ceil((4 << 20) / line.length) + 1));
    expect(w.speakers.label(w.dir, [said]).map((p) => p.speaker)).toEqual([undefined]);
    expect(w.speakers.wantsPrints(session(w))).toBe(false);
  });
});

test('the times of a file written again count the pauses of its recording, read from its folder', async () => {
  const w = await place({ inFolder: true });
  // The recording was paused for five minutes one second in (gaps.jsonl, as the recording service writes it).
  writeFileSync(
    join(w.dir, 'gaps.jsonl'),
    `${JSON.stringify({ gap: 1, channel: 'both', reason: 'pause', offset: 16_000, start: START, end: START, realMs: 300_000, written: 0 })}\n`,
  );
  await w.speakers.transcribed({ sessionId: ID, dir: w.dir });
  await w.speakers.diarized(ID, [{ start: 2, end: 6, speaker: 'S1' }]);
  const lines = readOwnedSection(w.meetingText(), 'Transcript').split('\n');
  // Every phrase of the fixture starts after the first second, so each line is five minutes later than it was.
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) expect(line).toMatch(/^\[00:05:\d{2}\] /);
});
