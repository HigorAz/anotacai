// The test button of the Claude page: the server is started once, as Claude would start it, and asked for its
// tools. It reads the notes folder only and reaches no network; this only reads what it answers.

export type ProbeResult = { ok: boolean; message: string };
export type ProbeStep = { send?: string; done?: ProbeResult };
export type Probe = {
  /** The first message to write to the server. */
  start(): string;
  /** What the server wrote, in any pieces. */
  feed(chunk: string): ProbeStep;
};

export const PROBE_TIMEOUT_MS = 10_000;
const MAX_ANSWER = 1_000_000;
const NAME = 'anotacai';
const NEEDED_TOOL = 'search_meetings';

const message = (o: unknown): string => `${JSON.stringify(o)}\n`;
const fail = (text: string): ProbeStep => ({ done: { ok: false, message: text } });
const OTHER = 'Something else answered, not the Anotaçaí server.';

type Answer = { id?: unknown; result?: Record<string, unknown>; error?: unknown };

export function createProbe(): Probe {
  let buffer = '';
  let read = 0;
  let over = false;

  function answer(a: Answer): ProbeStep {
    if (a.id === 1) {
      if (a.error !== undefined || !a.result) return fail('The server answered with an error.');
      const info = a.result.serverInfo as { name?: unknown } | undefined;
      if (info?.name !== NAME) return fail(OTHER);
      return {
        send:
          message({ jsonrpc: '2.0', method: 'notifications/initialized' }) +
          message({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      };
    }
    if (a.id === 2) {
      if (a.error !== undefined || !a.result) return fail('The server answered with an error.');
      const tools = Array.isArray(a.result.tools) ? (a.result.tools as { name?: unknown }[]) : [];
      if (!tools.some((t) => t?.name === NEEDED_TOOL)) return fail(OTHER);
      return { done: { ok: true, message: `The server answered with its ${tools.length} tools.` } };
    }
    return {};
  }

  function decide(step: ProbeStep): ProbeStep {
    if (step.done) over = true;
    return step;
  }

  return {
    start: () =>
      message({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'anotacai-settings', version: '1' },
        },
      }),
    feed(chunk) {
      if (over) return {};
      read += chunk.length;
      if (read > MAX_ANSWER) return decide(fail('The server answered too much.'));
      buffer += chunk;
      let send = '';
      for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
        const text = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (text === '') continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          return decide(fail('The server answered something that is not the protocol.'));
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
          return decide(fail('The server answered something that is not the protocol.'));
        const step = answer(parsed as Answer);
        if (step.done) return decide(step);
        if (step.send) send += step.send;
      }
      return send === '' ? {} : { send };
    },
  };
}

export function probeEnded(code: number | null): ProbeResult {
  if (code === 2) return { ok: false, message: 'The server refused its arguments (exit code 2).' };
  const why = code === null ? '' : ` (exit code ${code})`;
  return { ok: false, message: `The server stopped before it answered${why}.` };
}

export const probeTimedOut = (): ProbeResult => ({
  ok: false,
  message: `The server did not answer within ${PROBE_TIMEOUT_MS / 1000} seconds.`,
});

export const probeFailedToStart = (): ProbeResult => ({ ok: false, message: 'Node could not be started.' });

/** Nothing of the app's own environment: no NODE_OPTIONS, no keys. Windows needs SystemRoot to start Node. */
export function probeEnv(platform: string, env: Record<string, string | undefined>): Record<string, string> {
  return platform === 'win32' && env.SystemRoot ? { SystemRoot: env.SystemRoot } : {};
}
