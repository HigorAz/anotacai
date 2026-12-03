import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createBriefRunner } from '../../../src/core/claude/briefRunner.ts';
import { renderTranscript, serializeMeeting } from '../../../src/core/meetingFile/format.ts';
import { buildIndex } from '../../../src/core/meetingFile/index.ts';
import { readOwnedSection } from '../../../src/core/meetingFile/sections.ts';
import { MeetingWriter } from '../../../src/core/meetingFile/writer.ts';
import { matchRules } from '../../../src/core/rules/rules.ts';
import { SecretStore } from '../../../src/core/secrets.ts';
import { createSettingsService } from '../../../src/core/settings/service.ts';
import { API_KEY_SECRET, startSummaries } from '../../../src/main/services/summaryService.ts';
import type { CalendarEvent, MeetingFront, Rule, RuleDecision } from '../../../src/shared/types.ts';

const KEY = 'sk-ant-test-0123456789abcdef';
const STARTED = '2026-11-24T10:00:00-03:00';
const ANSWER = { summary: 'We picked Friday.', actionItems: '- [ ] Send the plan (Ana Souza)' };
const FRONT: MeetingFront = {
  id: 'rec-1',
  title: 'Weekly Plan',
  start: STARTED,
  source: 'adhoc',
  attendees: [],
  languages: ['en'],
  speakers: ['Me', 'Others'],
  summary: 'pending',
};

let root: string;
let meetings: string;
let server: Server | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-summaries-'));
  meetings = join(root, 'meetings');
  mkdirSync(meetings);
});
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function meetingFile(front: MeetingFront = FRONT): Promise<string> {
  const made = await new MeetingWriter(meetings).create(front, {
    'My notes': 'launch date?',
    Transcript: renderTranscript(STARTED, [{ channel: 'others', start: 1, end: 2, text: 'Friday then' }]),
  });
  if (!made.ok) throw new Error(made.code);
  return made.path;
}

function world(
  test: Parameters<typeof startSummaries>[0]['test'] = {},
  more: Partial<Parameters<typeof startSummaries>[0]> = {},
) {
  const dir = join(root, 'data');
  mkdirSync(dir, { recursive: true });
  const settings = createSettingsService({
    dir,
    loginItem: undefined,
    onChange: () => {},
    onError: () => {},
    now: () => new Date(),
  });
  // Summaries on: these tests are of the asks and the runs; the one of the switch off sets it.
  settings.set({ meetingsFolder: meetings, summaries: 'ask' });
  // Encryption that is easy to undo, so that the test can look for the key in the files.
  const secrets = new SecretStore({
    dir: join(dir, 'secrets'),
    cipher: {
      available: async () => true,
      encrypt: async (text) => Buffer.from(text).map((b) => b ^ 0x5a),
      decrypt: async (data) => ({ text: Buffer.from(data.map((b) => b ^ 0x5a)).toString(), stale: false }),
    },
  });
  const logs: string[] = [];
  const told: string[] = [];
  const s = startSummaries({
    settings,
    secrets,
    events: () => [],
    meetingsFolder: () => meetings,
    sessionsRoot: join(dir, 'sessions'),
    cutFile: join(dir, 'summary-cut.json'),
    platform: process.platform,
    env: { HOME: root },
    tell: (what) => told.push(what.text),
    changed: () => {},
    log: (line) => logs.push(line),
    index: (folder) => buildIndex(folder),
    test: { findCli: async () => undefined, ...test },
    ...more,
  });
  return { s, settings, secrets, logs, told, dir };
}

/** The Messages API as it streams, on 127.0.0.1: what it was sent, and the answer. */
async function fakeApi(hang = false): Promise<{ base: string; seen: { auth: string; body: string }[] }> {
  const seen: { auth: string; body: string }[] = [];
  const sse = (events: object[]) =>
    events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const text = JSON.stringify(ANSWER);
  server = createServer((req: IncomingMessage, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      seen.push({ auth: String(req.headers.authorization), body });
      if (hang) return; // never answers; the quit cuts it off
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        sse([
          {
            type: 'message_start',
            message: {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              model: 'claude-opus-5-5',
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
          { type: 'content_block_stop', index: 0 },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 9 },
          },
          { type: 'message_stop' },
        ]),
      );
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (typeof address !== 'object' || address === null) throw new Error('no port');
  return { base: `http://127.0.0.1:${address.port}`, seen };
}

/** Sends what the SDK asks for to the local server instead. */
const toLocal =
  (base: string): typeof fetch =>
  (_url, init) =>
    fetch(`${base}/v1/messages`, init);

const HELP = ['-p, --print', '--tools', '--no-session-persistence', '--output-format', '--strict-mcp-config']
  .concat(['--restricted', '--safe-mode', '--system-prompt', '--json-schema', '--model'])
  .map((f) => `  ${f} <value>`)
  .join('\n');

/** A Claude Code that answers ANSWER, as a script. */
function fakeCli(): string {
  const cli = join(root, 'bin', 'claude');
  mkdirSync(join(root, 'bin'), { recursive: true });
  const result = JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    structured_output: ANSWER,
  });
  writeFileSync(
    cli,
    `#!/bin/sh\nif [ "$1" = "--help" ]; then printf '%s\\n' '${HELP}'; exit 0; fi\ncat > /dev/null\nprintf '%s' '${result}'\n`,
  );
  chmodSync(cli, 0o755);
  return cli;
}

/** Every file under a folder, as text. */
function allFiles(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'))
    .join('\n');
}

describe('the summary service', () => {
  test('the API backend: Yes writes the two sections from a fake API on 127.0.0.1, with the key from the store', async () => {
    const api = await fakeApi();
    const w = world({ apiFetch: toLocal(api.base) });
    w.settings.set({ summaryBackend: 'api' });
    const answers: unknown[] = [await w.s.handlers.setKey(KEY)];
    const path = await meetingFile();
    w.s.finished({ start: STARTED, id: 'rec-1', dir: join(root, 'no-session') });
    await w.s.settled();
    expect(api.seen).toEqual([]);
    answers.push(w.s.items());
    expect(w.s.answer('rec-1', true)).toBe(true);
    await w.s.settled();
    expect(api.seen).toHaveLength(1);
    expect(api.seen[0]?.auth).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(api.seen[0]?.body ?? '{}').model).toBe('claude-opus-5-5');
    expect(readOwnedSection(readFileSync(path, 'utf8'), 'Summary')).toBe(ANSWER.summary);
    expect(readOwnedSection(readFileSync(path, 'utf8'), 'Action items')).toBe(ANSWER.actionItems);

    // A key never appears in IPC answers, logs, notices, the settings file or the meeting file.
    answers.push(await w.s.handlers.view(), await w.s.handlers.removeKey(), await w.s.handlers.view());
    const shown = JSON.stringify([answers, w.logs, w.told, w.settings.get()]);
    expect(shown).not.toContain(KEY);
    expect(shown).not.toContain('0123456789abcdef');
    expect(allFiles(root)).not.toContain(KEY);
    expect(answers[0]).toEqual({ keySet: true, cliFound: false });
    expect(answers.at(-1)).toEqual({ keySet: false, cliFound: false });
  });

  test('no key: one plain sentence, and the file stays pending', async () => {
    const w = world();
    w.settings.set({ summaryBackend: 'api' });
    const path = await meetingFile();
    const before = readFileSync(path, 'utf8');
    w.s.finished({ start: STARTED, id: 'rec-1', dir: join(root, 'no-session') });
    await w.s.settled();
    w.s.answer('rec-1', true);
    await w.s.settled();
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(w.told.at(-1)).toBe('There is no usable Claude API key in the settings.');
  });

  test('a key that is not one is refused and not stored', async () => {
    const w = world();
    for (const bad of ['two words', 'line\nbreak', ' ', 'é'.repeat(10)]) {
      expect(await w.s.handlers.setKey(bad)).toEqual({
        keySet: false,
        cliFound: false,
        problem: 'That is not an API key: it has spaces or characters a key does not have.',
      });
    }
    expect((await w.secrets.read(API_KEY_SECRET)).state).toBe('absent');
    // Spaces around a pasted key are not part of it.
    expect((await w.s.handlers.setKey(`  ${KEY}\n`)).keySet).toBe(true);
    expect(await w.secrets.read(API_KEY_SECRET)).toEqual({ state: 'found', text: KEY });
  });

  test('a session that is held is never sent', async () => {
    const api = await fakeApi();
    const w = world({ apiFetch: toLocal(api.base) });
    w.settings.set({ summaryBackend: 'api' });
    await w.s.handlers.setKey(KEY);
    await meetingFile();
    const dir = join(root, 'held-session');
    mkdirSync(dir);
    writeFileSync(join(dir, 'held'), '');
    w.s.finished({ start: STARTED, id: 'rec-1', dir });
    await w.s.settled();
    expect(w.s.answer('rec-1', true)).toBe(false);
    await w.s.settled();
    expect(api.seen).toEqual([]);
  });

  test.skipIf(process.platform === 'win32')(
    'the CLI backend: a fake Claude Code, found once and stored, writes the two sections',
    async () => {
      const cli = join(root, 'bin', 'claude');
      mkdirSync(join(root, 'bin'));
      const help = [
        '-p, --print',
        '--tools',
        '--no-session-persistence',
        '--output-format',
        '--strict-mcp-config',
      ]
        .concat(['--restricted', '--safe-mode', '--system-prompt', '--json-schema', '--model'])
        .map((f) => `  ${f} <value>`)
        .join('\n');
      const result = JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        structured_output: ANSWER,
      });
      writeFileSync(
        cli,
        `#!/bin/sh\nif [ "$1" = "--help" ]; then printf '%s\\n' '${help}'; exit 0; fi\ncat > /dev/null\nprintf '%s' '${result}'\n`,
      );
      chmodSync(cli, 0o755);
      let looked = 0;
      const w = world({
        findCli: async () => {
          looked++;
          return cli;
        },
      });
      // The settings page looks first: found, and stored from then on.
      expect(await w.s.handlers.view()).toEqual({ keySet: false, cliFound: true, cliPath: cli });
      const path = await meetingFile();
      w.s.finished({ start: STARTED, id: 'rec-1', dir: join(root, 'no-session') });
      await w.s.settled();
      w.s.answer('rec-1', true);
      await w.s.settled();
      expect(readOwnedSection(readFileSync(path, 'utf8'), 'Summary')).toBe(ANSWER.summary);
      expect(w.settings.current().claudePath).toBe(cli);
      expect(await w.s.handlers.view()).toEqual({ keySet: false, cliFound: true, cliPath: cli });
      // Stored: it is not looked for again.
      await w.s.handlers.view();
      expect(looked).toBe(1);
    },
  );

  test('the brief synthesis is made only for a meeting the rules allow, through the same backend', async () => {
    const api = await fakeApi();
    const w = world({ apiFetch: toLocal(api.base) });
    w.settings.set({ summaryBackend: 'api' });
    await w.s.handlers.setKey(KEY);
    const ev = {
      id: 'ev-1',
      providerId: 'eventkit' as const,
      calendarId: 'c',
      title: 'Weekly Plan',
      start: STARTED,
      end: STARTED,
      isAllDay: false,
      status: 'confirmed' as const,
      myResponse: 'accepted' as const,
      attendees: [],
      attendeesKnown: true,
    };
    const ask: RuleDecision = {
      record: 'ask',
      alert: 'card',
      summary: 'ask',
      gongOnCall: false,
      uncheckedRules: [],
    };
    expect(await w.s.synthesize(ev, ask, [])).toBeUndefined();
    expect(api.seen).toEqual([]);
    expect(await w.s.synthesize(ev, { ...ask, summary: 'allow' }, [])).toBeUndefined(); // nothing to draw on
    const note = { title: 'Last', start: STARTED, summary: 'Sent.', openItems: [], languages: [] };
    expect(await w.s.synthesize(ev, { ...ask, summary: 'allow' }, [note])).toBe(ANSWER.summary);
    expect(api.seen).toHaveLength(1);
  });

  test('at the start, the asks of the folder come back: pending, in the last 14 days, not held', async () => {
    const w = world();
    const now = Date.parse('2026-11-25T12:00:00Z');
    await meetingFile();
    await meetingFile({ ...FRONT, id: 'old-1', title: 'Old', start: '2026-11-01T10:00:00-03:00' });
    await meetingFile({ ...FRONT, id: 'done-1', title: 'Done', summary: 'done' });
    await meetingFile({ ...FRONT, id: 'held-1', title: 'Held' });
    mkdirSync(join(w.dir, 'sessions', 'held-1'), { recursive: true });
    writeFileSync(join(w.dir, 'sessions', 'held-1', 'held'), '');
    await w.s.restore(now);
    await w.s.settled();
    expect(w.s.items()).toEqual([{ id: 'rec-1', title: 'Weekly Plan', state: 'ask' }]);
    expect(w.told).toEqual(['A meeting can be summarized by Claude. Open Anotaçaí to choose.']);
  });

  test('with summaries off, the recent meetings that are off are offered at the start, and nothing else', async () => {
    const w = world();
    w.settings.set({ summaries: 'off' });
    await meetingFile({ ...FRONT, summary: 'off' });
    await w.s.restore(Date.parse('2026-11-25T12:00:00Z'));
    await w.s.settled();
    expect(w.s.items()).toEqual([{ id: 'rec-1', title: 'Weekly Plan', state: 'offer' }]);
    expect(w.told).toEqual([]);
  });

  test('with summaries off, a Not this one to an offer does not come back at the next start; the others do', async () => {
    const w = world();
    w.settings.set({ summaries: 'off' });
    const now = Date.parse('2026-11-25T12:00:00Z');
    const declined = await meetingFile({ ...FRONT, summary: 'off' });
    await meetingFile({ ...FRONT, id: 'rec-2', title: 'Other', summary: 'off' });
    await w.s.restore(now);
    await w.s.settled();
    expect(
      w.s
        .items()
        .map((i) => `${i.id} ${i.state}`)
        .sort(),
    ).toEqual(['rec-1 offer', 'rec-2 offer']);
    expect(w.s.answer('rec-1', false)).toBe(true);
    await w.s.settled();
    expect(readFileSync(declined, 'utf8')).toMatch(/^summary: declined$/m);

    // The next start reads the folder again: the one that was not answered is the proof that it looked.
    await w.s.restore(now);
    await w.s.settled();
    expect(w.s.items()).toEqual([{ id: 'rec-2', title: 'Other', state: 'offer' }]);
    expect(w.told).toEqual([]);
  });

  test.skipIf(process.platform === 'win32')(
    'a stored Claude Code that is gone is looked for once more; one that is found is stored and used',
    async () => {
      const cli = fakeCli();
      let looked = 0;
      const w = world({
        findCli: async () => {
          looked++;
          return looked === 1 ? cli : undefined;
        },
      });
      w.settings.set({ claudePath: join(root, 'gone', 'claude') });
      const path = await meetingFile();
      w.s.finished({ start: STARTED, id: 'rec-1', dir: join(root, 'no-session') });
      await w.s.settled();
      w.s.answer('rec-1', true);
      await w.s.settled();
      expect(looked).toBe(1);
      expect(w.settings.current().claudePath).toBe(cli);
      expect(readOwnedSection(readFileSync(path, 'utf8'), 'Summary')).toBe(ANSWER.summary);

      // Gone again, and not found again: one plain sentence.
      rmSync(cli);
      const next = await meetingFile({ ...FRONT, id: 'rec-2' });
      w.s.finished({ start: STARTED, id: 'rec-2', dir: join(root, 'no-session') });
      await w.s.settled();
      w.s.answer('rec-2', true);
      await w.s.settled();
      expect(looked).toBe(2);
      expect(w.told.at(-1)).toBe('Claude Code was not found where the settings say it is.');
      expect(readFileSync(next, 'utf8')).toMatch(/^summary: pending$/m);
    },
  );

  test.skipIf(process.platform === 'win32')(
    'Choose... stores a Claude Code the check accepts, and nothing else',
    async () => {
      const cli = fakeCli();
      const text = join(root, 'notes.txt');
      writeFileSync(text, 'x');
      let chosen: string | undefined = text;
      const w = world({}, { choose: async () => chosen });
      expect((await w.s.handlers.chooseCli()).problem).toBe(
        'The Claude Code file in the settings cannot be run.',
      );
      expect(w.settings.current().claudePath).toBeUndefined();
      chosen = undefined; // cancelled
      expect((await w.s.handlers.chooseCli()).problem).toBeUndefined();
      expect(w.settings.current().claudePath).toBeUndefined();
      chosen = cli;
      expect(await w.s.handlers.chooseCli()).toEqual({ keySet: false, cliFound: true, cliPath: cli });
      expect(w.settings.current().claudePath).toBe(cli);
    },
  );

  test('in the app, past notes of block-summary or held meetings never reach the brief synthesis', async () => {
    const api = await fakeApi();
    const w = world({ apiFetch: toLocal(api.base) });
    const rules: Rule[] = [
      { id: 'a', effect: 'allow-summary', match: { titlePattern: 'Client' } },
      { id: 'b', effect: 'block-summary', match: { titlePattern: 'Blocked' } },
    ];
    w.settings.set({ summaryBackend: 'api', rules, revision: w.settings.get().revision });
    expect(w.settings.current().rules).toEqual(rules);
    await w.s.handlers.setKey(KEY);
    const past = (id: string, title: string, text: string) =>
      writeFileSync(
        join(meetings, `${id}.md`),
        serializeMeeting(
          { ...FRONT, id, title, start: '2026-11-17T10:00:00-03:00', series_id: 's1', summary: 'done' },
          { Summary: text },
        ),
      );
    past('kept-1', 'Client Kept', 'KEPT TEXT');
    past('blocked-1', 'Client Blocked', 'BLOCKED TEXT');
    past('held-1', 'Client Held', 'HELD TEXT');
    mkdirSync(join(w.dir, 'sessions', 'held-1'), { recursive: true });
    writeFileSync(join(w.dir, 'sessions', 'held-1', 'held'), '');
    const ev: CalendarEvent = {
      id: 'ev-1',
      providerId: 'eventkit',
      calendarId: 'c',
      seriesId: 's1',
      title: 'Client Cadence',
      start: '2026-11-24T15:00:00-03:00',
      end: '2026-11-24T15:30:00-03:00',
      isAllDay: false,
      status: 'confirmed',
      myResponse: 'accepted',
      attendees: [],
      attendeesKnown: true,
    };
    const run = createBriefRunner({
      settings: () => ({ on: true, leadMin: 10, meetingsFolder: meetings }),
      zone: () => 'America/Sao_Paulo',
      owner: () => new Set(),
      decide: (e) => matchRules(e, rules),
      index: (folder) => buildIndex(folder),
      log: () => {},
      changed: () => {},
      synthesize: w.s.synthesize,
      heldNote: w.s.heldNote,
    });
    await run.tick([ev], new Date(Date.parse(ev.start) - 10 * 60_000));
    await run.settled();
    expect(api.seen).toHaveLength(1);
    const sent = api.seen[0]?.body ?? '';
    expect(sent).toContain('KEPT TEXT');
    expect(sent).not.toContain('BLOCKED TEXT');
    expect(sent).not.toContain('HELD TEXT');
  });

  test('a run that a quit cut off is kept in app data and goes on by itself at the next start', async () => {
    const stuck = await fakeApi(true);
    const w = world({ apiFetch: toLocal(stuck.base) });
    w.settings.set({ summaryBackend: 'api' });
    await w.s.handlers.setKey(KEY);
    const path = await meetingFile();
    w.s.finished({ start: STARTED, id: 'rec-1', dir: join(root, 'no-session') });
    await w.s.settled();
    w.s.answer('rec-1', true);
    await expect.poll(() => stuck.seen.length).toBe(1);
    w.s.stop(); // the quit
    await w.s.settled();
    expect(JSON.parse(readFileSync(join(w.dir, 'summary-cut.json'), 'utf8'))).toEqual(['rec-1']);
    await new Promise<void>((resolve) => server?.close(() => resolve()));

    const api = await fakeApi();
    const next = world({ apiFetch: toLocal(api.base) });
    await next.s.restore(Date.parse('2026-11-25T12:00:00Z'));
    await next.s.settled();
    expect(api.seen).toHaveLength(1);
    expect(readFileSync(path, 'utf8')).toMatch(/^summary: done$/m);
    expect(JSON.parse(readFileSync(join(w.dir, 'summary-cut.json'), 'utf8'))).toEqual([]);
  });
});
