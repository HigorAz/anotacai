import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { serializeMeeting } from '../../../src/core/meetingFile/format.ts';
import { saveImage } from '../../../src/core/meetingFile/imageFiles.ts';
import { imageLine } from '../../../src/core/meetingFile/images.ts';
import { png } from '../core/meetingFile/png.ts';
import { FRONT } from '../core/meetingFile/samples.ts';
import { PACE } from '../pace.ts';
import { clientOver, HELLO } from './client.ts';
import { type Folder, notesFolder } from './folder.ts';

const onCi = process.env.CI !== undefined;
const SOURCE = resolve('src/mcp/server.ts');
let at: Folder;
let bundle: string;

/** One file with everything in it: what is shipped beside the app. */
async function bundled(outDir: string): Promise<string> {
  await build({
    configFile: false,
    logLevel: 'silent',
    publicDir: false,
    ssr: { noExternal: true },
    build: {
      ssr: SOURCE,
      outDir,
      target: 'node22',
      minify: false,
      rollupOptions: { output: { entryFileNames: 'anotacai-mcp.mjs', codeSplitting: false } },
    },
  });
  return realpathSync(join(outDir, 'anotacai-mcp.mjs'));
}

beforeAll(async () => {
  at = notesFolder();
  // An image pasted into the notes, saved by the app's own writer.
  const saved = await saveImage(at.folder, 'a', 61, png(3, 2));
  if (!saved.ok) throw new Error(saved.code);
  at.meeting(
    'a',
    { title: 'Harbour' },
    {
      Summary: 'the summary',
      'Action items': '- [ ] item',
      'My notes': imageLine('a', saved.name, 61),
      Transcript: '[15:00:01] Me: spoken words',
    },
    'ação é/a b.md',
  );
  at.put('briefs/b.md', '---\nbrief_for: "ev"\n---\nthe brief');
  at.putAgenda(
    '{"version":1,"writtenAt":"2026-11-24T17:00:00Z","until":"2026-12-24T17:00:00Z","events":[{"id":"ev","title":"Upcoming one","start":"2000-01-01T10:00:00Z","end":"2099-01-01T10:00:00Z","isAllDay":false}]}',
  );
  bundle = await bundled(join(at.root, 'out'));
}, 60_000);
afterAll(() => at.remove());

const running = new Set<ChildProcessWithoutNullStreams>();
afterEach(() => {
  for (const child of running) child.kill('SIGKILL');
  running.clear();
});

/** A server as Claude starts it, with the same few variables. */
function start(args: string[], cwd = at.root) {
  const env = Object.fromEntries(
    ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP'].flatMap((k) =>
      process.env[k] ? [[k, process.env[k]]] : [],
    ),
  );
  const child = spawn(process.execPath, args, { cwd, env, stdio: 'pipe' });
  running.add(child);
  const out = { stdout: '', stderr: '' };
  const lines: unknown[] = [];
  const { receive, fail, client } = clientOver((message) =>
    child.stdin.write(`${JSON.stringify(message)}\n`),
  );
  let rest = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    out.stdout += text;
    const parts = (rest + text).split('\n');
    rest = parts.pop() ?? '';
    for (const line of parts) {
      try {
        const message = JSON.parse(line);
        lines.push(message);
        receive(message);
      } catch {
        fail('standard output carries something else than the protocol');
      }
    }
  });
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    out.stderr += text;
  });
  child.stdin.on('error', () => {});
  const ended = once(child, 'close').then(([code]) => code as number | null);
  return { child, client, out, lines, ended };
}
type Server = ReturnType<typeof start>;

async function stop(server: Server): Promise<number | null> {
  server.child.stdin.end();
  const code = await server.ended;
  running.delete(server.child);
  for (const line of server.out.stdout.split('\n').slice(0, -1)) expect(JSON.parse(line).jsonrpc).toBe('2.0');
  expect(server.out.stdout === '' || server.out.stdout.endsWith('\n')).toBe(true);
  for (const line of server.out.stderr.split('\n').slice(0, -1))
    expect(line).toMatch(/^anotacai-mcp: [a-z-]{3,20}$/);
  return code;
}

async function useAll({ client }: Server): Promise<void> {
  expect((await client.request('initialize', HELLO)).result?.serverInfo).toMatchObject({ name: 'anotacai' });
  expect((await client.request('tools/list')).result?.tools).toHaveLength(5);
  const texts = [
    await client.call('search_meetings', { query: 'harbour' }),
    await client.call('search_meetings', { query: '"spoken words"' }),
    await client.call('get_meeting', { id: 'a', include_transcript: true }),
    await client.call('list_upcoming', { hours: 336 }),
    await client.call('get_brief', { id: 'ev' }),
    await client.call('list_action_items', {}),
  ];
  expect(texts.map((t) => t.isError)).toEqual([false, false, false, false, false, false]);
  expect(texts[0]?.text).toContain('file: ação é/a b.md');
  expect(texts[2]?.text).toContain('spoken words');
  expect(texts[3]?.text).toContain('Upcoming one');
  expect(texts[4]?.text).toContain('the brief');
  // The pictures of the notes, as image content, read under Node's permission model too.
  const { result } = await client.request('tools/call', {
    name: 'get_meeting',
    arguments: { id: 'a', include_images: true },
  });
  const content = result?.content as { type: string; data?: string; mimeType?: string }[];
  expect(content.map((c) => c.type)).toEqual(['text', 'text', 'text', 'image']);
  expect(content[3]).toEqual({ type: 'image', data: png(3, 2).toString('base64'), mimeType: 'image/png' });
}

test('started from its source it answers, and ends when its input does', async () => {
  const server = start([SOURCE, at.folder, '--agenda', at.agendaPath]);
  await useAll(server);
  expect(await stop(server)).toBe(0);
  expect(server.out.stderr).toBe('');
});

test('started as one bundled file, away from any packages, it answers', async () => {
  expect(readdirSync(join(at.root, 'out'))).toEqual(['anotacai-mcp.mjs']);
  const server = start([bundle, at.folder, '--agenda', at.agendaPath], join(at.root, 'out'));
  await useAll(server);
  expect(await stop(server)).toBe(0);
  expect(server.out.stderr).toBe('');
});

// Node's permission model reads Windows paths its own way (two of six calls were refused on CI there, the same calls
// pass without it in the tests above), and Anotaçaí's configuration does not use it: this holds on macOS and Linux.
test.skipIf(process.platform === 'win32')(
  'it needs no right to write, to start programs or to use the network',
  async () => {
    // Node refuses all of them, and reading anything else.
    const server = start([
      '--permission',
      `--allow-fs-read=${bundle}`,
      `--allow-fs-read=${at.folder}`,
      `--allow-fs-read=${at.agendaPath}`,
      bundle,
      at.folder,
      '--agenda',
      at.agendaPath,
    ]);
    await useAll(server);
    expect(await stop(server)).toBe(0);
    expect(server.out.stderr).toBe('');
  },
);

test('a client of the newest protocol is answered too', async () => {
  const server = start([bundle, at.folder, '--agenda', at.agendaPath]);
  const _meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  const found = await server.client.request('server/discover', { _meta });
  expect(found.error).toBeUndefined();
  const called = await server.client.request('tools/call', {
    name: 'get_meeting',
    arguments: { id: 'a' },
    _meta,
  });
  expect(JSON.stringify(called.result)).toContain('the summary');
  const pictures = await server.client.request('tools/call', {
    name: 'get_meeting',
    arguments: { id: 'a', include_images: true },
    _meta,
  });
  expect(pictures.result?.content).toContainEqual({
    type: 'image',
    data: png(3, 2).toString('base64'),
    mimeType: 'image/png',
  });
  expect(await stop(server)).toBe(0);
});

test('stdout carries the protocol only, whatever packages print and whatever goes wrong', async () => {
  const noise = join(at.root, 'noise.mjs');
  writeFileSync(
    noise,
    `let n = 0;
const timer = setInterval(() => {
  n++;
  console.log('SECRET', n); console.info('SECRET'); console.debug('SECRET'); console.table([['SECRET']]); console.dir({ s: 'SECRET' });
  console.warn('SECRET'); console.error('SECRET'); console.trace('SECRET'); console.group('SECRET'); console.groupEnd();
  process.stdout.write('SECRET\\n'); process.stdout.write(Buffer.from('SECRET')); process.stdout.write('SECRET', 'utf8', () => {});
  process.stdout.end; process.stderr.write('SECRET\\n');
  process.emitWarning('SECRET', 'SECRET'); process.emitWarning('SECRET', 'DeprecationWarning');
  Promise.reject(new Error('SECRET'));
  setTimeout(() => { throw new Error('SECRET'); }, 1);
  if (n > 20) clearInterval(timer);
}, 10);
timer.unref();
`,
  );
  const server = start(['--import', pathToFileURL(noise).href, bundle, at.folder, '--agenda', at.agendaPath]);
  await server.client.request('initialize', HELLO);
  for (let i = 0; i < 40; i++) {
    expect((await server.client.call('get_meeting', { id: 'a' })).isError).toBe(false);
    await new Promise((r) => setTimeout(r, 8));
  }
  await stop(server);
  expect(server.out.stdout).not.toContain('SECRET');
  expect(server.out.stderr).not.toContain('SECRET');
  for (const code of ['stdout', 'stderr', 'warning', 'uncaught'])
    expect(server.out.stderr).toContain(`anotacai-mcp: ${code}\n`);
  expect(server.out.stderr.split('\n').length).toBeLessThan(120);
});

test.each([
  ['a warning', "process.emitWarning('SECRET')", 'warning'],
  ['a rejection', "Promise.reject(new Error('SECRET'))", 'uncaught'],
  ['an error', "throw new Error('SECRET')", 'uncaught'],
  ['a print', "console.log('SECRET')", 'stdout'],
])('%s is one code, and the server goes on', async (_what, code, expected) => {
  const noise = join(at.root, `${expected}.mjs`);
  writeFileSync(noise, `setTimeout(() => { ${code}; }, 300).unref();\n`);
  const server = start(['--import', pathToFileURL(noise).href, bundle, at.folder, '--agenda', at.agendaPath]);
  await server.client.request('initialize', HELLO);
  while (server.out.stderr === '') await new Promise((r) => setTimeout(r, 20));
  expect((await server.client.call('get_meeting', { id: 'a' })).isError).toBe(false);
  expect(await stop(server)).toBe(0);
  expect(server.out.stderr).toBe(`anotacai-mcp: ${expected}\n`);
});

test('input that is not the protocol is no crash', async () => {
  const server = start([bundle, at.folder, '--agenda', at.agendaPath]);
  for (const line of [
    '',
    'hello',
    '{',
    '[]',
    'null',
    '{"jsonrpc":"2.0"}',
    '{"jsonrpc":"2.0","method":5,"id":1}',
    '\u0000',
    '{"__proto__":{"x":1}}',
  ]) {
    server.child.stdin.write(`${line}\r\n`);
  }
  await useAll(server);
  expect(await stop(server)).toBe(0);
});

test('many calls at once are all answered', async () => {
  const server = start([bundle, at.folder, '--agenda', at.agendaPath]);
  await server.client.request('initialize', HELLO);
  const all = await Promise.all(
    Array.from({ length: 200 }, (_, i) =>
      server.client.call(
        i % 2 ? 'search_meetings' : 'get_meeting',
        i % 2 ? { query: 'harbour' } : { id: 'a' },
      ),
    ),
  );
  expect(all.every((r) => !r.isError)).toBe(true);
  expect(await stop(server)).toBe(0);
});

test('a message that is far too long ends it without a word of it', async () => {
  const server = start([bundle, at.folder, '--agenda', at.agendaPath]);
  await server.client.request('initialize', HELLO);
  server.child.stdin.write(`{"SECRET":"${'x'.repeat(11_000_000)}"}\n`);
  expect(await server.ended).toBe(0);
  running.delete(server.child);
  expect(server.out.stderr).toMatch(/^(?:anotacai-mcp: [a-z-]+\n)+$/);
  expect(server.out.stderr).not.toContain('SECRET');
});

test('it ends within a second when its client goes, whatever is running', async () => {
  const item = '- [ ] a\n'.repeat(140_000);
  for (let i = 0; i < 4; i++)
    at.meeting(`heavy${i}`, {}, { 'Action items': item, 'My notes': 'x y\n'.repeat(140_000) });
  for (const name of ['list_action_items', 'search_meetings', 'get_meeting']) {
    const server = start([bundle, at.folder]);
    await server.client.request('initialize', HELLO);
    const asked = {
      name,
      arguments:
        name === 'get_meeting' ? { id: 'heavy1' } : name === 'search_meetings' ? { query: '"zz"' } : {},
    };
    for (let i = 0; i < 20; i++) server.client.request('tools/call', asked).catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    const gone = performance.now();
    server.child.stdin.end();
    expect(await server.ended).toBe(0);
    running.delete(server.child);
    expect(performance.now() - gone).toBeLessThan(onCi ? 5000 : 1000 * PACE);
  }
  for (let i = 0; i < 4; i++) rmSync(join(at.folder, `heavy${i}.md`));
});

test('it ends within a second when its client goes while a line of 5 MB is read', async () => {
  for (const unit of ['-\t', '\t']) {
    const line = unit.repeat(4_900_000 / unit.length);
    const text = serializeMeeting({ ...FRONT, id: 'line' }, {});
    at.put('line.md', text.replace('## My notes\n', `## My notes\n${line}\n`));
    for (const wait of [20, 60, 200]) {
      const server = start([bundle, at.folder]);
      await server.client.request('initialize', HELLO);
      const asked = { name: 'search_meetings', arguments: { query: '"zz"' } };
      server.client.request('tools/call', asked).catch(() => {});
      await new Promise((r) => setTimeout(r, wait));
      const gone = performance.now();
      server.child.stdin.end();
      expect(await server.ended).toBe(0);
      running.delete(server.child);
      expect(performance.now() - gone).toBeLessThan(onCi ? 5000 : 1000 * PACE);
    }
  }
  rmSync(join(at.folder, 'line.md'));
});

test.skipIf(process.platform === 'win32')(
  'it ends when its parent does, also when somebody else holds its input',
  async () => {
    const launcher = join(at.root, 'launcher.mjs');
    // A parent that starts the server with a pipe that outlives it, and is gone.
    writeFileSync(
      launcher,
      `import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ${JSON.stringify([bundle, at.folder])}, { stdio: ['inherit', 'ignore', 'ignore'], detached: true });
child.unref();
console.log(child.pid);
setTimeout(() => process.exit(0), 1500);`,
    );
    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parent = spawn(process.execPath, [launcher], { stdio: [holder.stdout, 'pipe', 'inherit'] });
    const pid = Number(String((await once(parent.stdout, 'data'))[0]).trim());
    const alive = (): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      await new Promise((r) => setTimeout(r, 900));
      expect(alive()).toBe(true);
      await once(parent, 'exit');
      const gone = performance.now();
      while (alive() && performance.now() - gone < 5000) await new Promise((r) => setTimeout(r, 50));
      expect(alive()).toBe(false);
    } finally {
      holder.kill('SIGKILL');
      if (alive()) process.kill(pid, 'SIGKILL');
    }
  },
);

test('a client that goes away while it is answered to leaves no server behind', async () => {
  const server = start([bundle, at.folder, '--agenda', at.agendaPath]);
  await server.client.request('initialize', HELLO);
  server.child.stdout.destroy();
  for (let i = 0; i < 50; i++)
    server.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1000 + i, method: 'tools/list' })}\n`);
  server.child.stdin.end();
  await server.ended;
  running.delete(server.child);
  expect(server.out.stderr).toMatch(/^(?:anotacai-mcp: [a-z-]+\n)*$/);
});

test.each([
  ['no folder', [], 'arguments'],
  ['two folders', ['/a', '/b'], 'arguments'],
  ['a relative folder', ['meetings'], 'folder'],
  ['an empty one', [''], 'folder'],
  ['a control character', [`${resolve('/a')}\nb`], 'folder'],
  ['an option', ['--help'], 'folder'],
  ['an agenda without a path', [resolve('/a'), '--agenda'], 'arguments'],
  ['another option', [resolve('/a'), '--other', resolve('/b')], 'arguments'],
  ['two agendas', [resolve('/a'), '--agenda', resolve('/b'), resolve('/c')], 'arguments'],
  ['the agenda first', ['--agenda', resolve('/b'), resolve('/a')], 'arguments'],
  ['a relative agenda', [resolve('/a'), '--agenda', 'agenda.json'], 'agenda'],
  ['an empty agenda', [resolve('/a'), '--agenda', ''], 'agenda'],
  ['a control character in the agenda', [resolve('/a'), '--agenda', `${resolve('/b')}\n`], 'agenda'],
])('it does not start with %s, and says so in one code', async (_what, args, code) => {
  const server = start([bundle, ...args]);
  expect(await server.ended).toBe(2);
  running.delete(server.child);
  expect(server.out).toEqual({ stdout: '', stderr: `anotacai-mcp: bad-${code}\n` });
});

test('it starts without an agenda', async () => {
  const server = start([bundle, at.folder]);
  await server.client.request('initialize', HELLO);
  expect((await server.client.call('list_upcoming')).text).toContain('No upcoming meetings are known');
  expect(await stop(server)).toBe(0);
});

test('it starts while the folder is missing', async () => {
  const server = start([bundle, join(at.root, 'later')]);
  await server.client.request('initialize', HELLO);
  expect(await server.client.call('search_meetings')).toEqual({
    text: 'The notes folder is missing or cannot be read.',
    isError: true,
  });
  expect(await stop(server)).toBe(0);
});
