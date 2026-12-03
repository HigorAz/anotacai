import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, test } from '@playwright/test';
import { findUnfinishedSessions } from '../../src/core/recording/sessionDir.ts';
import { forceQuit } from './forceQuit.ts';
import { pauseThenResume, stopAsTask } from './pauseResume.ts';
import { orUnpacked } from './unpacked.ts';

// The test build (`npm run dist:e2e`): the capture page plays 440 Hz as the microphone and 1000 Hz as the system
// audio through its streams and worklet, and Chromium's fake devices stand in for any real one (getUserMedia
// gives the page the fake microphone). No real microphone, no call, no loopback.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const FRAMEWORK: Record<string, string> = {
  darwin:
    'mac-arm64/Anotacai.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
  win32: 'win-unpacked/Anotacai.exe',
};

type Status = { state: string; recordedMs: number; indicator: boolean };
type Hook = {
  anotacaiRecording?: {
    control: {
      available(): boolean;
      start(eventId?: string): Promise<{ ok: boolean; code?: string }>;
      toggleVideo(): Promise<{ ok: boolean; code?: string }>;
    };
    dictation: { down(): void; up(): void; cancel(): void; phase(): string };
    service: {
      status(): Status;
      pause(): boolean;
      resume(): { ok: boolean };
      stop(): boolean;
      openSessions(): string[];
    };
    test: {
      root: string;
      page: string;
      captureWindows(): Electron.BrowserWindow[];
      pasted(): string[];
      suspend(): void;
      wake(): void;
    };
  };
};

async function launch(
  more: Record<string, string> = {},
  calendar: { events: unknown[]; settings: Record<string, unknown> } = { events: [], settings: {} },
): Promise<{ app: ElectronApplication; dir: string }> {
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-rec-'));
  const events = join(dir, 'events.json');
  writeFileSync(events, JSON.stringify(calendar.events));
  if (Object.keys(calendar.settings).length > 0)
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(calendar.settings));
  const env = { ...process.env, ANOTACAI_E2E_DIR: dir, ANOTACAI_E2E_EVENTS: events, ...more };
  return {
    app: await _electron.launch({ ...orUnpacked(executablePath), env: env as Record<string, string> }),
    dir,
  };
}

const status = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status() as Status);

// A click of the owner reaches the service as a task of the event loop. app.evaluate comes through the inspector,
// which may run it in the middle of the app's own JavaScript: a pause made so ran between the two appends of one
// block, and wrote that block twice into others.pcm (measured 2026-11-27). These run as a task, as a click does,
// and give the recorded time as it was just before, in the same task: read in a round trip of its own, it was up
// to 0.7 s older than the stop on a loaded Mac. Calls made so in a loop of pauses and resumes also made Node's timer
// loop throw `timer._onTimeout is not a function`, and the error box Electron then shows held the app (measured
// 2026-11-29). Inferred: a resume ran inside that loop, between its check of a timer and the call of it, and
// cleared the timer.
type Act = 'pause' | 'resume' | 'stop';
type Service = NonNullable<Hook['anotacaiRecording']>['service'];
const act = <K extends Act>(app: ElectronApplication, name: K) =>
  app.evaluate(
    (_electron, n) =>
      new Promise<unknown>((resolve) => {
        setImmediate(() => {
          const service = (globalThis as Hook).anotacaiRecording?.service;
          const recordedMs = service?.status().recordedMs;
          resolve({ recordedMs, result: service?.[n]() });
        });
      }),
    name,
  ) as Promise<{ recordedMs: number; result: ReturnType<Service[K]> }>;

async function record(app: ElectronApplication) {
  await expect
    .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
    .toBe(true);
  const started = await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start());
  expect(started).toEqual({ ok: true });
  await expect.poll(async () => (await status(app)).state).toBe('recording');
}

const sessionDir = (dir: string) => {
  const root = join(dir, 'sessions');
  const [one, ...more] = readdirSync(root);
  expect(more).toEqual([]);
  return join(root, one ?? '');
};
const samples = (dir: string, c: 'me' | 'others') => {
  const bytes = readFileSync(join(dir, `${c}.pcm`));
  return Int16Array.from({ length: bytes.length / 2 }, (_, i) => bytes.readInt16LE(i * 2));
};
// Times the signal goes from below zero to zero or above, per second, in the middle of the file.
function crossingsPerSec(middle: Int16Array): number {
  let n = 0;
  for (let i = 1; i < middle.length; i++)
    if ((middle[i - 1] as number) < 0 && (middle[i] as number) >= 0) n++;
  return n / (middle.length / 16_000);
}

test('the capture window is hidden, sandboxed, local, has a strict CSP and gets audio only', async () => {
  const { app, dir } = await launch();
  try {
    await record(app);
    // The service shows the recording from the click on; the window has its page once the capture is up.
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.captureWindows().length))
      .toBe(1);
    const other = join(dir, 'other.html');
    writeFileSync(other, '<!doctype html><title>other</title>');
    const seen = await app.evaluate(async ({ BrowserWindow, session }, otherPage) => {
      const [w, ...more] = (globalThis as Hook).anotacaiRecording?.test.captureWindows() ?? [];
      if (!w) throw new Error('no capture window');
      // Not in the types of this Electron, but there.
      const contents = w.webContents as unknown as { getLastWebPreferences(): Record<string, unknown> };
      const prefs = contents.getLastWebPreferences();
      const page = (code: string) => w.webContents.executeJavaScript(code);
      const video = await page(
        'navigator.mediaDevices.getUserMedia({ video: true }).then(() => "allowed", (e) => e.name)',
      );
      // The fake device of the test build, never a real one.
      const mine = await page(
        'Promise.race([navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => { const l = s.getAudioTracks()[0].label; s.getTracks().forEach((t) => t.stop()); return l; }, (e) => e.name), new Promise((r) => setTimeout(() => r("no answer"), 3000))])',
      );
      // Another page in the same session asks for the microphone.
      const stranger = new BrowserWindow({
        show: false,
        webPreferences: { session: session.fromPartition('capture') },
      });
      await stranger.loadFile(otherPage);
      const theirs = await stranger.webContents.executeJavaScript(
        'navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "allowed", (e) => e.name)',
      );
      stranger.destroy();
      return {
        windows: 1 + more.length,
        visible: w.isVisible(),
        url: w.webContents.getURL(),
        sandbox: prefs.sandbox,
        contextIsolation: prefs.contextIsolation,
        nodeIntegration: prefs.nodeIntegration,
        sameSession: w.webContents.session === session.fromPartition('capture'),
        notDefault: w.webContents.session !== session.defaultSession,
        csp: await page('document.querySelector("meta[http-equiv=Content-Security-Policy]").content'),
        node: await page('typeof require + typeof process'),
        bridge: await page('Object.keys(window.capture).sort().join(",")'),
        video,
        mine,
        theirs,
        network: await page('fetch("https://example.com/").then(() => "reached", () => "refused")'),
      };
    }, other);
    expect(seen).toEqual({
      windows: 1,
      visible: false,
      url: expect.stringMatching(/^file:\/\/.*\/renderer\/capture\/index\.html\?audio=tone$/),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      sameSession: true,
      notDefault: true,
      csp: expect.stringContaining("default-src 'none'; script-src 'self'"),
      node: 'undefinedundefined',
      bridge: 'on,send',
      video: 'NotAllowedError',
      mine: expect.stringMatching(/^Fake/),
      theirs: 'NotAllowedError',
      network: 'refused',
    });
  } finally {
    await app.close();
  }
});

// The tones of the test build never ask for the system audio, so this runs the page's own systemAudio() (capture.ts,
// exposed in the test build) through Electron's real permission step and display handling. Only the loopback in the
// answer is stood in for, by the page's own tab audio: the same kind of answer, and nothing of this Mac is captured.
// Two faults left the Others channel silent on 2026-11-26: the permission refused, then a request for video that the
// audio-only answer could not satisfy. Either one fails this.
test('the capture page gets the system audio it asks for, audio alone, and no other page gets any', async () => {
  const { app, dir } = await launch();
  try {
    await record(app);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.captureWindows().length))
      .toBe(1);
    const other = join(dir, 'other.html');
    writeFileSync(other, '<!doctype html><title>other</title>');
    const seen = await app.evaluate(async ({ BrowserWindow, session }, otherPage) => {
      const [w] = (globalThis as Hook).anotacaiRecording?.test.captureWindows() ?? [];
      if (!w) throw new Error('no capture window');
      const partition = session.fromPartition('capture');
      const handed: { audio: boolean; video: boolean; url: string }[] = [];
      partition.setDisplayMediaRequestHandler((request, callback) => {
        handed.push({
          audio: request.audioRequested,
          video: request.videoRequested,
          url: request.frame?.url ?? '',
        });
        if (request.frame) callback({ audio: request.frame });
        else callback({});
      });
      const tracks = (call: string) =>
        `${call}.then((s) => { const n = s.getAudioTracks().length + '+' + s.getVideoTracks().length; s.getTracks().forEach((t) => t.stop()); return n; }, (e) => e.name)`;
      const mine = await w.webContents.executeJavaScript(tracks('window.anotacaiSystemAudio()'));
      const withVideo = await w.webContents.executeJavaScript(
        tracks('navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })'),
      );
      const stranger = new BrowserWindow({ show: false, webPreferences: { session: partition } });
      await stranger.loadFile(otherPage);
      const theirs = await stranger.webContents.executeJavaScript(
        tracks('navigator.mediaDevices.getDisplayMedia({ audio: true, video: false })'),
      );
      stranger.destroy();
      return { mine, withVideo, theirs, handed };
    }, other);
    expect(seen).toEqual({
      // One audio track and no video: what the recording reads as the Others channel.
      mine: '1+0',
      // Video is refused at the permission step, before any handler: the screen is never captured.
      withVideo: 'NotAllowedError',
      theirs: 'NotAllowedError',
      handed: [{ audio: true, video: false, url: expect.stringMatching(/\/renderer\/capture\/index\.html/) }],
    });
  } finally {
    await app.close();
  }
});

test('record, pause, resume and stop give two PCM files of the same right length, finished', async () => {
  const { app, dir } = await launch();
  try {
    await record(app);
    await new Promise((r) => setTimeout(r, 1500));
    expect((await act(app, 'pause')).result).toBe(true);
    await new Promise((r) => setTimeout(r, 800));
    expect((await act(app, 'resume')).result).toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 1500));
    const { recordedMs, result: stopped } = await act(app, 'stop');
    expect(stopped).toBe(true);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length))
      .toBe(0);
    expect(
      await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.captureWindows().length),
    ).toBe(0);
    const session = sessionDir(dir);
    const me = samples(session, 'me');
    const others = samples(session, 'others');
    expect(others.length).toBe(me.length);
    // As long as the clock says, pause left out, within a few appends.
    expect(Math.abs(me.length - (recordedMs / 1000) * 16_000)).toBeLessThan(16_000 * 0.6);
    expect(me.length).toBeGreaterThan(16_000 * 2.5);
    expect(me.length).toBeLessThan(16_000 * 4.5);
    // The last second is the tone of each channel, nothing else.
    const last = (pcm: Int16Array) => pcm.subarray(pcm.length - 16_000 * 1.4, pcm.length - 16_000 * 0.2);
    expect(crossingsPerSec(last(me))).toBeCloseTo(440, -1);
    expect(crossingsPerSec(last(others))).toBeCloseTo(1000, -1);
    // With ANOTACAI_E2E_MODELS naming installed models the transcription reads both files to the end (a tone
    // gives no phrase, so the journal may stay empty); without, the session waits for a later catch up.
    const models = Boolean(process.env.ANOTACAI_E2E_MODELS);
    if (models) {
      await expect
        .poll(() => JSON.parse(readFileSync(join(session, 'session.json'), 'utf8')).transcribed, {
          timeout: 8000,
        })
        .toBe(true);
    }
    const manifest = JSON.parse(readFileSync(join(session, 'session.json'), 'utf8'));
    expect(manifest).toMatchObject({ finished: true, transcribed: models, source: 'adhoc' });
    const journal = join(session, 'transcript.jsonl');
    if (existsSync(journal))
      for (const line of readFileSync(journal, 'utf8').split('\n').filter(Boolean))
        expect(JSON.parse(line)).toMatchObject({ channel: expect.stringMatching(/^(me|others)$/) });
    // The pause is a gap of both channels.
    const gaps = readFileSync(join(session, 'gaps.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(gaps.some((g) => g.channel === 'both' && g.reason === 'pause')).toBe(true);
  } finally {
    await app.close();
  }
});

test('pauses and resumes back to back keep the clock and the files going', async () => {
  // The fake recognizer gives the app more of its own work to do while the pauses come.
  const { app, dir } = await launch({ ANOTACAI_E2E_FAKE_STT: '1' });
  const recorded = async () => (await status(app)).recordedMs;
  try {
    await record(app);
    // A resume `gap` ms after its pause, each a task of its own as a double press of the hotkey is: before, in
    // and after the pause's tail. No wait for the pause to take.
    for (const [i, gap] of [0, 1, 2, 4, 8, 16, 32, 64].flatMap((g) => [g, g]).entries()) {
      const from = await recorded();
      await expect.poll(recorded, { timeout: 5000 }).toBeGreaterThan(from + 300);
      const twice = await pauseThenResume(app, gap);
      expect(twice, `cycle ${i}, ${gap} ms`).toEqual({ paused: true, resumed: { ok: true } });
    }
    const from = await recorded();
    await expect.poll(recorded, { timeout: 5000 }).toBeGreaterThan(from + 300);
    const { recordedMs, result: stopped } = await act(app, 'stop');
    expect(stopped).toBe(true);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length))
      .toBe(0);
    const session = sessionDir(dir);
    const me = samples(session, 'me');
    expect(samples(session, 'others').length).toBe(me.length);
    expect(Math.abs(me.length - (recordedMs / 1000) * 16_000)).toBeLessThan(16_000 * 0.6);
  } finally {
    await app.close();
  }
});

test('a recording of the test tones ends in a meeting file in the notes folder of the test', async () => {
  // The fake recognizer of the test build names each tone; the default meetings folder of the test build is in
  // its own folder, never the owner's.
  const { app, dir } = await launch({ ANOTACAI_E2E_FAKE_STT: '1' });
  try {
    await record(app);
    // The default meetings folder: ~/notes/meetings, and %USERPROFILE%\Anotacai\meetings on Windows.
    const folder = join(
      dir,
      'home',
      ...(process.platform === 'win32' ? ['Anotacai'] : ['notes']),
      'meetings',
    );
    // Made at the start, rendered while it records.
    await expect
      .poll(() => (existsSync(folder) ? readdirSync(folder) : []), { timeout: 8000 })
      .toHaveLength(1);
    await new Promise((r) => setTimeout(r, 3000));
    expect(await stopAsTask(app)).toBe(true);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length), {
        timeout: 8000,
      })
      .toBe(0);
    const [name, ...more] = readdirSync(folder);
    expect(more).toEqual([]);
    expect(name).toMatch(/^\d{4}-\d{2}-\d{2} \d{4} .+\.md$/);
    const file = join(folder, name ?? '');
    await expect.poll(() => readFileSync(file, 'utf8'), { timeout: 8000 }).toMatch(/^languages: \[.+\]$/m);
    const text = readFileSync(file, 'utf8');
    expect(text.match(/^## .*$/gm)).toEqual([
      '## Summary',
      '## Action items',
      '## My notes',
      '## Transcript',
    ]);
    const transcript = text.slice(text.indexOf('<!-- anotacai:transcript -->'));
    // Times count from the start of the recording: the tones begin in its first seconds.
    expect(transcript.split('\n')[1]).toMatch(/^\[00:00:\d{2}\] /);
    expect(transcript).toMatch(/^\[00:00:\d{2}\] Me: bom dia, vamos começar a reunião agora( |$)/m);
    expect(transcript).toMatch(
      /^\[00:00:\d{2}\] (Others|Speaker 1): good morning, we can start the meeting now( |$)/m,
    );
    expect(text).toMatch(/^source: adhoc$/m);
    // Where the times count from: the start of the recording, in the file.
    expect(text).toMatch(
      /^recording_start: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/m,
    );
    // Both sides, in the order they first spoke: the two test tones start together, so either may be first
    // (it was Others once in the gate, on a loaded Mac).
    expect(text).toMatch(/^speakers: \[(Me, (Others|Speaker 1)|(Others|Speaker 1), Me)\]$/m);
    const manifest = JSON.parse(readFileSync(join(sessionDir(dir), 'session.json'), 'utf8'));
    expect(manifest).toMatchObject({ finished: true, transcribed: true });
    expect(text).toContain(`id: ${manifest.sessionId}`);
  } finally {
    await app.close();
  }
});

test('a meeting of two: the other side is the one person on the invite, in the file and kept with the session', async () => {
  // An event that is on, as EventKit gives one the owner (Bia) was invited to by Ana alone.
  const now = Date.now();
  const event = {
    id: 'two',
    providerId: 'eventkit',
    calendarId: 'c',
    title: 'Ana and Bia',
    start: new Date(now - 5 * 60_000).toISOString(),
    end: new Date(now + 25 * 60_000).toISOString(),
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    organizer: { name: 'Ana Souza', email: 'ana@example.com' },
    attendees: [
      { name: 'Ana Souza', email: 'ana@example.com' },
      { name: 'Bia Lima', email: 'bia@example.com' },
    ],
    attendeesKnown: true,
  };
  const settings = { summaries: 'off', briefs: false, digest: false, rules: [], ownDomains: ['example.com'] };
  const { app, dir } = await launch({ ANOTACAI_E2E_FAKE_STT: '1' }, { events: [event], settings });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    // The event is known to the app a moment after it starts.
    await expect
      .poll(
        () => app.evaluate((_e, id) => (globalThis as Hook).anotacaiRecording?.control.start(id), event.id),
        { timeout: 10_000 },
      )
      .toEqual({ ok: true });
    await expect.poll(async () => (await status(app)).state).toBe('recording');
    const folder = join(
      dir,
      'home',
      ...(process.platform === 'win32' ? ['Anotacai'] : ['notes']),
      'meetings',
    );
    await expect
      .poll(() => (existsSync(folder) ? readdirSync(folder) : []), { timeout: 8000 })
      .toHaveLength(1);
    const file = join(folder, readdirSync(folder)[0] ?? '');
    const transcriptOf = (text: string) => text.slice(text.indexOf('<!-- anotacai:transcript -->'));
    const others = /^\[00:00:\d{2}\] Ana Souza: good morning, we can start the meeting now( |$)/m;
    // The test tones do not stop, so a pause ends their first phrase (as the live tests do).
    const recorded = async () => (await status(app)).recordedMs;
    await expect.poll(recorded, { timeout: 10_000 }).toBeGreaterThan(700);
    expect(await pauseThenResume(app)).toEqual({ paused: true, resumed: { ok: true } });
    // While it is recorded: the name from the first words, and no voice of the other side by a number.
    await expect.poll(() => transcriptOf(readFileSync(file, 'utf8')), { timeout: 20_000 }).toMatch(others);
    expect(transcriptOf(readFileSync(file, 'utf8'))).not.toMatch(
      /^\[\d{2}:\d{2}:\d{2}\] (Others|Speaker \d+):/m,
    );
    await new Promise((r) => setTimeout(r, 2000));
    expect(await stopAsTask(app)).toBe(true);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length), {
        timeout: 8000,
      })
      .toBe(0);
    await expect.poll(() => readFileSync(file, 'utf8'), { timeout: 8000 }).toMatch(/^languages: \[.+\]$/m);
    const text = readFileSync(file, 'utf8');
    expect(text).toMatch(/^source: calendar$/m);
    expect(transcriptOf(text)).toMatch(others);
    expect(transcriptOf(text)).toMatch(/^\[00:00:\d{2}\] Me: bom dia, vamos começar a reunião agora( |$)/m);
    expect(transcriptOf(text)).not.toMatch(/^\[\d{2}:\d{2}:\d{2}\] (Others|Speaker \d+):/m);
    expect(text).toMatch(/^speakers: \[(Me, Ana Souza|Ana Souza, Me)\]$/m);
    // The name is kept with the session, and is no key of the file.
    const saved = JSON.parse(readFileSync(join(sessionDir(dir), 'front.json'), 'utf8'));
    expect(saved.other).toBe('Ana Souza');
    expect(text).not.toMatch(/^other:/m);
  } finally {
    await app.close();
  }
});

test('the speech process ends when nothing needs it, and a recording starts it again and is transcribed', async () => {
  // Seconds instead of minutes (ANOTACAI_E2E_STT_IDLE_MS). The speech process is the utility process named so at
  // its fork (services/sttService.ts); no dictation runs here, which forks one of the same name.
  const { app, dir } = await launch({ ANOTACAI_E2E_FAKE_STT: '1', ANOTACAI_E2E_STT_IDLE_MS: '3000' });
  const speech = () =>
    app.evaluate(
      ({ app: electron }) =>
        electron.getAppMetrics().filter((m) => m.type === 'Utility' && m.name === 'Anotacai transcription')
          .length,
    );
  try {
    // Loaded at start, to know the model works, and freed 3 s after: by now it may be either, so only the end of
    // that is waited for. That the start pays a load once it is freed is the unit tests' (stt/serviceIdle.test.ts).
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    await expect.poll(speech, { timeout: 15_000 }).toBe(0);
    await record(app);
    await expect.poll(speech, { timeout: 8000 }).toBe(1);
    await new Promise((r) => setTimeout(r, 3000));
    expect(await stopAsTask(app)).toBe(true);
    const folder = join(
      dir,
      'home',
      ...(process.platform === 'win32' ? ['Anotacai'] : ['notes']),
      'meetings',
    );
    const file = () => {
      const [name] = existsSync(folder) ? readdirSync(folder) : [];
      return name === undefined ? '' : readFileSync(join(folder, name), 'utf8');
    };
    // What was said while the model loaded is in the transcript.
    await expect.poll(file, { timeout: 10_000 }).toMatch(/^languages: \[.+\]$/m);
    const transcript = file().slice(file().indexOf('<!-- anotacai:transcript -->'));
    expect(transcript).toMatch(/^\[\d{2}:\d{2}:\d{2}\] Me: bom dia, vamos começar a reunião agora$/m);
    expect(transcript).toMatch(
      /^\[\d{2}:\d{2}:\d{2}\] (Others|Speaker 1): good morning, we can start the meeting now$/m,
    );
    // And it is freed again once the meeting is done.
    await expect.poll(speech, { timeout: 15_000 }).toBe(0);
  } finally {
    await app.close();
  }
});

test("a video's sound records the system audio alone: one stream, Others lines only, Me silent", async () => {
  const { app, dir } = await launch({ ANOTACAI_E2E_FAKE_STT: '1' });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.toggleVideo())).toEqual({
      ok: true,
    });
    await expect.poll(async () => (await status(app)).state).toBe('recording');
    // The microphone is never opened: one track, the system audio's.
    await expect.poll(() => openTracks(app), { timeout: 8000 }).toBe(1);
    await new Promise((r) => setTimeout(r, 3000));
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.toggleVideo())).toEqual({
      ok: true,
    });
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length), {
        timeout: 8000,
      })
      .toBe(0);
    const session = sessionDir(dir);
    // Me is silence as long as Others; Others is the 1000 Hz tone.
    const me = samples(session, 'me');
    const others = samples(session, 'others');
    expect(me.length).toBe(others.length);
    expect(me.every((x) => x === 0)).toBe(true);
    expect(
      Math.round(crossingsPerSec(others.subarray(others.length / 4, (others.length * 3) / 4)) / 50) * 50,
    ).toBe(1000);
    const folder = join(
      dir,
      'home',
      ...(process.platform === 'win32' ? ['Anotacai'] : ['notes']),
      'meetings',
    );
    const [name] = readdirSync(folder);
    const file = join(folder, name ?? '');
    await expect.poll(() => readFileSync(file, 'utf8'), { timeout: 8000 }).toMatch(/^languages: \[.+\]$/m);
    const text = readFileSync(file, 'utf8');
    // One side alone speaks here, so its phrases are one paragraph: the line begins with the phrase, and what
    // the side said after it follows on the same line.
    const transcript = text.slice(text.indexOf('<!-- anotacai:transcript -->'));
    expect(transcript).toMatch(
      // Others, or Speaker 1 if a loaded machine let the three seconds become five (the voice has a label then).
      /^\[\d{2}:\d{2}:\d{2}\] (Others|Speaker 1): good morning, we can start the meeting now( |$)/m,
    );
    expect(transcript).not.toMatch(/\] Me: /);
    expect(text).toMatch(/^title: Video$/m);
    expect(text).toMatch(/^source: adhoc$/m);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state)).toBe(
      'idle',
    );
  } finally {
    await app.close();
  }
});

// The capture page plays tones in the test build, so its own way of opening the microphone is asked for
// directly: the same code, through Electron's real permission step, on Chromium's made-up devices.
test('the capture page opens the microphone chosen by its name, and the system one when that name is not there', async () => {
  const { app } = await launch();
  try {
    await record(app);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.captureWindows().length))
      .toBe(1);
    const open = (name: string) =>
      app.evaluate((_electron, wanted) => {
        const [w] = (globalThis as Hook).anotacaiRecording?.test.captureWindows() ?? [];
        if (!w) throw new Error('no capture window');
        return w.webContents.executeJavaScript(
          `window.anotacaiMicrophone(${JSON.stringify(wanted)})`,
        ) as Promise<{ chosen: boolean | null; label: string; live: number; after: string[] }>;
      }, name);
    const second = await open('Fake Audio Input 2');
    // after: its tracks once the page closed them again. Nothing of the look stays open.
    expect(second).toEqual({ chosen: true, label: 'Fake Audio Input 2', live: 1, after: ['ended'] });
    const first = await open('Fake Audio Input 1');
    expect(first).toEqual({ chosen: true, label: 'Fake Audio Input 1', live: 1, after: ['ended'] });
    const gone = await open('Yeti Nano');
    expect(gone.chosen).toBe(false);
    expect(gone.live).toBe(1);
    expect(gone.after).toEqual(['ended']);
    expect(gone.label).not.toBe('');
    const none = await open('');
    expect(none.chosen).toBeNull();
    expect(none.label).toBe(gone.label);
    // The recording's own two streams are as they were.
    await expect.poll(() => openTracks(app)).toBe(2);
  } finally {
    await app.close();
  }
});

/** The strip of a dictation, as the main process has its window: there or not, shown or not. */
const stripWindow = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().endsWith('/dictation/index.html'),
    );
    if (!w) return undefined;
    const prefs = (
      w.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences | null }
    ).getLastWebPreferences();
    return {
      visible: w.isVisible(),
      focused: w.isFocused(),
      focusable: w.isFocusable(),
      onTop: w.isAlwaysOnTop(),
      size: w.getContentSize(),
      sandbox: prefs?.sandbox,
      contextIsolation: prefs?.contextIsolation,
      nodeIntegration: prefs?.nodeIntegration,
    };
  });

async function stripPage(app: ElectronApplication) {
  let found: ReturnType<ElectronApplication['windows']>[number] | undefined;
  await expect
    .poll(() => {
      found = app.windows().find((p) => !p.isClosed() && p.url().endsWith('/dictation/index.html'));
      return found !== undefined;
    })
    .toBe(true);
  return found as NonNullable<typeof found>;
}

test('a held dictation opens the microphone alone in a window of its own, and pastes what was said', async () => {
  const { app } = await launch({ ANOTACAI_E2E_FAKE_STT: '1' });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation.down());
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation.phase())).toBe(
      'listening',
    );
    // One capture window, with one track: the microphone's.
    await expect.poll(() => openTracks(app), { timeout: 8000 }).toBe(1);
    // The strip shows from the press: on top, in the page's own sandbox, and never with the focus, which
    // stays where the text will be typed.
    const strip = await stripPage(app);
    await expect.poll(async () => (await stripWindow(app))?.visible).toBe(true);
    expect(await stripWindow(app)).toEqual({
      visible: true,
      focused: false,
      focusable: false,
      onTop: true,
      size: [560, 72],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    });
    expect(
      await strip.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'),
    ).toContain("default-src 'self'; script-src 'self'; style-src 'self'");
    // The words come while the key is still held: what the open phrase says so far, marked as not yet sure.
    await expect(strip.locator('.strip .open')).toHaveText('bom dia, vamos começar a reunião agora', {
      timeout: 8000,
    });
    await expect(strip.locator('.strip.typing')).toHaveCount(0);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.pasted())).toEqual([]);
    await new Promise((r) => setTimeout(r, 1000));
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation.up());
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.pasted()), {
        timeout: 15_000,
      })
      .toEqual(['bom dia, vamos começar a reunião agora']);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation.phase())).toBe('idle');
    // Typed: the strip's window is gone, and the words with it.
    await expect.poll(() => stripWindow(app)).toBeUndefined();
    await expect.poll(() => strip.isClosed()).toBe(true);
    // Its window is gone, and no recording was made.
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.captureWindows().length))
      .toBe(0);
    expect(
      await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length),
    ).toBe(0);
  } finally {
    await app.close();
  }
});

test('a dictation dropped with Escape pastes nothing', async () => {
  const { app } = await launch({ ANOTACAI_E2E_FAKE_STT: '1' });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation.down());
    await expect.poll(() => openTracks(app), { timeout: 8000 }).toBe(1);
    const strip = await stripPage(app);
    await expect(strip.locator('.strip .open')).toHaveText(/bom dia/, { timeout: 8000 });
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation.cancel());
    // The strip's window goes at once, and the words with it.
    await expect.poll(() => stripWindow(app)).toBeUndefined();
    await expect.poll(() => strip.isClosed()).toBe(true);
    await new Promise((r) => setTimeout(r, 3000));
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.pasted())).toEqual([]);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation.phase())).toBe('idle');
  } finally {
    await app.close();
  }
});

test('with the words turned off in the settings a dictation shows no strip and types as before', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-rec-'));
  const events = join(dir, 'events.json');
  writeFileSync(events, '[]');
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ dictationLive: false }));
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: events,
    ANOTACAI_E2E_FAKE_STT: '1',
  };
  const app = await _electron.launch({
    ...orUnpacked(join(process.cwd(), BUILT[process.platform] ?? 'unsupported')),
    env: env as Record<string, string>,
  });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation.down());
    await expect.poll(() => openTracks(app), { timeout: 8000 }).toBe(1);
    await new Promise((r) => setTimeout(r, 2500));
    expect(await stripWindow(app)).toBeUndefined();
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation.up());
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.pasted()), {
        timeout: 15_000,
      })
      .toEqual(['bom dia, vamos começar a reunião agora']);
    expect(await stripWindow(app)).toBeUndefined();
  } finally {
    await app.close();
  }
});

test('a recording cut off by a crash leaves a session that recovery finds', async () => {
  const { app, dir } = await launch();
  const pid = app.process().pid;
  try {
    await record(app);
    // Until half a second of sound is in both files, however long the capture takes to begin on a loaded machine: two
    // seconds of waiting found them still empty once in the gate (2026-11-30).
    await expect
      .poll(
        () => {
          try {
            const session = sessionDir(dir);
            return Math.min(
              statSync(join(session, 'me.pcm')).size,
              statSync(join(session, 'others.pcm')).size,
            );
          } catch {
            return 0;
          }
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(16_000);
  } finally {
    if (pid !== undefined) forceQuit(pid);
  }
  await expect
    .poll(() => {
      try {
        process.kill(pid ?? 0, 0);
        return 'running';
      } catch {
        return 'gone';
      }
    })
    .toBe('gone');
  const found = findUnfinishedSessions(join(dir, 'sessions'));
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ finished: false, source: 'adhoc' });
  const session = sessionDir(dir);
  expect(statSync(join(session, 'me.pcm')).size).toBeGreaterThan(16_000);
  expect(statSync(join(session, 'others.pcm')).size).toBeGreaterThan(16_000);
});

const openTracks = (app: ElectronApplication) =>
  app.evaluate(() => {
    const [w] = (globalThis as Hook).anotacaiRecording?.test.captureWindows() ?? [];
    return w ? (w.webContents.executeJavaScript('window.anotacaiOpenTracks()') as Promise<number>) : -1;
  });

test('a sleep closes both streams and nothing crosses it; a real wake opens them again', async () => {
  const { app, dir } = await launch();
  try {
    await record(app);
    await expect.poll(() => openTracks(app)).toBe(2);
    await new Promise((r) => setTimeout(r, 1000));
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.suspend());
    await expect.poll(() => openTracks(app)).toBe(0);
    // Count what still comes from the window for a second.
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as { chunks?: number };
      g.chunks = 0;
      ipcMain.on('capture:message', (_e, m: { type: string }) => {
        if (m.type === 'pcm') g.chunks = (g.chunks ?? 0) + 1;
      });
    });
    await new Promise((r) => setTimeout(r, 1000));
    expect(await app.evaluate(() => (globalThis as { chunks?: number }).chunks)).toBe(0);
    expect(
      await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.captureWindows().length),
    ).toBe(1);
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.wake());
    await expect.poll(() => openTracks(app)).toBe(2);
    await new Promise((r) => setTimeout(r, 1000));
    expect(await app.evaluate(() => (globalThis as { chunks?: number }).chunks)).toBeGreaterThan(5);
    await stopAsTask(app);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length))
      .toBe(0);
    const session = sessionDir(dir);
    const gaps = readFileSync(join(session, 'gaps.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(gaps.some((g) => g.channel === 'both' && g.reason === 'sleep')).toBe(true);
    expect(crossingsPerSec(samples(session, 'others').subarray(-16_000 * 0.8, -16_000 * 0.1))).toBeCloseTo(
      1000,
      -1,
    );
  } finally {
    await app.close();
  }
});

test('a capture page that hangs at a sleep is destroyed', async () => {
  const { app } = await launch();
  try {
    await record(app);
    await expect.poll(() => openTracks(app)).toBe(2);
    await app.evaluate(() => {
      const [w] = (globalThis as Hook).anotacaiRecording?.test.captureWindows() ?? [];
      void w?.webContents.executeJavaScript('setTimeout(() => { for (;;) {} }, 0); 1');
    });
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.suspend());
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.captureWindows().length), {
        timeout: 6000,
      })
      .toBe(0);
  } finally {
    await app.close();
  }
});

// The fuse wire of an Electron binary: a sentinel, a version, a length, then one byte per fuse.
function fuses(file: string): string {
  const bytes = readFileSync(file);
  const at = bytes.indexOf('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
  expect(at).toBeGreaterThan(0);
  const start = at + 32;
  const length = bytes[start + 1] ?? 0;
  return bytes.subarray(start + 2, start + 2 + length).toString('latin1');
}
// RunAsNode, cookie encryption, NODE_OPTIONS, inspect arguments, asar integrity, only from asar.
const SHIPPED = '010011';
const TEST_BUILD = '010111';

test('the fuses of the test build are those that ship but for the inspect arguments', () => {
  const wire = fuses(join('dist-e2e', FRAMEWORK[process.platform] ?? 'unsupported'));
  expect(wire.slice(0, 6)).toBe(TEST_BUILD);
});

test('the fuses of the app that ships, when it was built here', () => {
  const file = join('dist', FRAMEWORK[process.platform] ?? 'unsupported');
  test.skip(!existsSync(file), 'build with npm run dist:mac or dist:win first');
  expect(fuses(file).slice(0, 6)).toBe(SHIPPED);
});
