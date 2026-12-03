import { expect, test } from 'vitest';
import {
  createProbe,
  PROBE_TIMEOUT_MS,
  probeEnded,
  probeEnv,
  probeFailedToStart,
  probeTimedOut,
} from '../../../../src/core/claude/connectProbe.ts';

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const lines = (text: string) =>
  text
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l));
const HELLO = {
  jsonrpc: '2.0',
  id: 1,
  result: { protocolVersion: '2025-11-25', serverInfo: { name: 'anotacai' } },
};
const TOOLS = {
  jsonrpc: '2.0',
  id: 2,
  result: {
    tools: ['search_meetings', 'get_meeting', 'list_upcoming', 'get_brief', 'list_action_items'].map(
      (name) => ({ name }),
    ),
  },
};

test('it says hello first, then lists the tools once the server answered, and passes on search_meetings', () => {
  const probe = createProbe();
  const [hello] = lines(probe.start());
  expect(hello).toMatchObject({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  expect(hello.params.clientInfo.name).toBe('anotacai-settings');
  const next = probe.feed(line(HELLO));
  expect(next.done).toBeUndefined();
  expect(lines(next.send ?? '')).toEqual([
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  ]);
  expect(probe.feed(line(TOOLS))).toEqual({
    done: { ok: true, message: 'The server answered with its 5 tools.' },
  });
});

test('answers cut anywhere are put back together', () => {
  const probe = createProbe();
  probe.start();
  const text = line(HELLO);
  expect(probe.feed(text.slice(0, 7))).toEqual({});
  expect(probe.feed(text.slice(7)).send).toBeDefined();
  const tools = line(TOOLS);
  expect(probe.feed(tools.slice(0, 30)).done).toBeUndefined();
  expect(probe.feed(tools.slice(30)).done?.ok).toBe(true);
});

test('another server, an error, a list without search_meetings or text that is not JSON all fail', () => {
  const cases: [string[], string][] = [
    [
      [line({ ...HELLO, result: { serverInfo: { name: 'other' } } })],
      'Something else answered, not the Anotaçaí server.',
    ],
    [
      [line({ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'x' } })],
      'The server answered with an error.',
    ],
    [
      [line(HELLO), line({ ...TOOLS, result: { tools: [{ name: 'x' }] } })],
      'Something else answered, not the Anotaçaí server.',
    ],
    [
      [line(HELLO), line({ jsonrpc: '2.0', id: 2, error: { code: -1, message: 'x' } })],
      'The server answered with an error.',
    ],
    [['not json\n'], 'The server answered something that is not the protocol.'],
  ];
  for (const [chunks, message] of cases) {
    const probe = createProbe();
    probe.start();
    let done: unknown;
    for (const c of chunks) done = probe.feed(c).done ?? done;
    expect(done).toEqual({ ok: false, message });
  }
});

test('notifications and answers to nothing asked are passed over', () => {
  const probe = createProbe();
  probe.start();
  expect(probe.feed(line({ jsonrpc: '2.0', method: 'notifications/message', params: {} }))).toEqual({});
  expect(probe.feed(line({ jsonrpc: '2.0', id: 9, result: {} }))).toEqual({});
  expect(probe.feed(line(HELLO)).send).toBeDefined();
});

test('a server that talks without end is stopped at 1 MB', () => {
  const probe = createProbe();
  probe.start();
  expect(probe.feed('x'.repeat(1_000_000)).done).toBeUndefined();
  expect(probe.feed('x').done).toEqual({ ok: false, message: 'The server answered too much.' });
});

test('after it is done, nothing more is sent or decided', () => {
  const probe = createProbe();
  probe.start();
  probe.feed('bad\n');
  expect(probe.feed(line(HELLO))).toEqual({});
});

test('how a run that ends early is told', () => {
  expect(PROBE_TIMEOUT_MS).toBe(10_000);
  expect(probeEnded(2)).toEqual({ ok: false, message: 'The server refused its arguments (exit code 2).' });
  expect(probeEnded(1)).toEqual({
    ok: false,
    message: 'The server stopped before it answered (exit code 1).',
  });
  expect(probeEnded(null)).toEqual({ ok: false, message: 'The server stopped before it answered.' });
  expect(probeTimedOut()).toEqual({ ok: false, message: 'The server did not answer within 10 seconds.' });
  expect(probeFailedToStart()).toEqual({ ok: false, message: 'Node could not be started.' });
});

test('the server runs with no environment of the app, only what Windows needs to start a program', () => {
  const env = { PATH: '/bin', HOME: '/Users/ana', NODE_OPTIONS: '--inspect', ANTHROPIC_API_KEY: 'k' };
  expect(probeEnv('darwin', env)).toEqual({});
  expect(probeEnv('darwin', { ...env, SystemRoot: '/x' })).toEqual({});
  expect(probeEnv('win32', { ...env, SystemRoot: 'C:\\Windows' })).toEqual({ SystemRoot: 'C:\\Windows' });
  expect(probeEnv('win32', env)).toEqual({});
});
