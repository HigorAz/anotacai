import { type ChildProcess, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { claimPath } from '../../../src/core/recording/lock.ts';
import {
  DiskFullError,
  type DiskIo,
  DiskWriteError,
  PcmSink,
  realDisk,
  SinkBusyError,
} from '../../../src/core/recording/pcmSink.ts';
import { sized } from '../seeds.ts';
import { ramp, tempRoot } from './helpers.ts';

const GONE = 999_999_999; // no such process
const stale = () => `${GONE} ${randomUUID()}`;

function folder() {
  const dir = tempRoot();
  return { dir, me: join(dir, 'me.pcm'), marker: join(dir, 'me.pcm.lock') };
}

function failure(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

function opening(path: string, io?: DiskIo): unknown {
  try {
    new PcmSink(path, io).close();
    return undefined;
  } catch (e) {
    return e;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

test('the marker is complete from the moment it exists, and only the owner can read it', () => {
  const f = folder();
  const seen: string[] = [];
  const me = new PcmSink(f.me, {
    ...realDisk,
    link: (from, to) => {
      seen.push(readFileSync(from, 'utf8'));
      realDisk.link(from, to);
    },
  });
  const text = readFileSync(f.marker, 'utf8');
  expect(seen).toEqual([text]);
  expect(text).toMatch(new RegExp(`^${process.pid} [0-9a-f-]{36}$`));
  if (process.platform !== 'win32') expect(statSync(f.marker).mode & 0o777).toBe(0o600);
  expect(readdirSync(f.dir).sort()).toEqual(['me.pcm', 'me.pcm.lock']); // the private file is gone
  me.close();
});

test('a process that cannot be signalled is alive', () => {
  const f = folder();
  writeFileSync(f.marker, '4242 x');
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw failure('EPERM');
  });
  expect(opening(f.me)).toBeInstanceOf(SinkBusyError);
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw failure('ESRCH');
  });
  expect(opening(f.me)).toBeUndefined();
});

test('the length is read after the file is locked', () => {
  const f = folder();
  writeFileSync(f.me, Buffer.from(ramp(10).buffer));
  const me = new PcmSink(f.me, {
    ...realDisk,
    link: (from, to) => {
      appendFileSync(f.me, Buffer.from(ramp(5, 10).buffer)); // the writer before finishes
      realDisk.link(from, to);
    },
  });
  expect(me.samplesWritten()).toBe(15);
  me.close();
});

test('a marker that changed hands before the claim is left alone', () => {
  const f = folder();
  const old = stale();
  const live = `${process.ppid} ${randomUUID()}`;
  writeFileSync(f.marker, old);
  const error = opening(f.me, {
    ...realDisk,
    link: (from, to) => {
      // Between our read and our claim, another process took the marker over and finished.
      if (to === claimPath(f.marker, old)) writeFileSync(f.marker, live);
      realDisk.link(from, to);
    },
  });
  expect(error).toBeInstanceOf(SinkBusyError);
  expect(readFileSync(f.marker, 'utf8')).toBe(live);
  expect(readdirSync(f.dir).sort()).toEqual(['me.pcm', 'me.pcm.lock']);
});

test('while another live process takes the marker over, everyone else is busy and nothing moves', () => {
  const f = folder();
  const old = stale();
  writeFileSync(f.marker, old);
  const claim = claimPath(f.marker, old);
  const live = `${process.ppid} ${randomUUID()}`;
  writeFileSync(claim, live);
  expect(opening(f.me)).toBeInstanceOf(SinkBusyError);
  expect(readFileSync(f.marker, 'utf8')).toBe(old);
  expect(readFileSync(claim, 'utf8')).toBe(live);
});

test.each([1, 2, 5])('a takeover whose process died is finished, %i deep', (depth) => {
  const f = folder();
  let victim = stale();
  writeFileSync(f.marker, victim);
  for (let i = 0; i < depth; i++) {
    const next = stale();
    writeFileSync(claimPath(f.marker, victim), next);
    victim = next;
  }
  expect(opening(f.me)).toBeUndefined();
  expect(readdirSync(f.dir)).toEqual(['me.pcm']);
});

test('losing the marker after the takeover is busy', () => {
  const f = folder();
  writeFileSync(f.marker, stale());
  const live = `${process.ppid} ${randomUUID()}`;
  const error = opening(f.me, {
    ...realDisk,
    unlink: (path) => {
      realDisk.unlink(path);
      if (path === f.marker) writeFileSync(f.marker, live); // someone was faster
    },
  });
  expect(error).toBeInstanceOf(SinkBusyError);
  expect(readFileSync(f.marker, 'utf8')).toBe(live);
});

const BUSY = ['EPERM', 'EACCES', 'EBUSY'];
const steps = (['link', 'read', 'unlink'] as const).flatMap((step) =>
  BUSY.map((code) => [step, code] as const),
);

test.each(steps)('a %s that fails with %s is tried five times, then it is busy', (step, code) => {
  for (const failures of [4, 5]) {
    const f = folder();
    if (step !== 'link') writeFileSync(f.marker, stale());
    let calls = 0;
    const real = realDisk[step] as (...args: unknown[]) => unknown;
    const onMarker = (args: unknown[]) => args.includes(f.marker);
    const io = {
      ...realDisk,
      now: () => 0,
      [step]: (...args: unknown[]) => {
        if (onMarker(args) && calls++ < failures) throw failure(code);
        return real(...args);
      },
    } as DiskIo;
    const error = opening(f.me, io);
    if (failures === 4) expect(error).toBeUndefined();
    else {
      expect(error).toBeInstanceOf(SinkBusyError);
      expect(calls).toBe(5);
    }
  }
});

test('retries on a busy marker stop when 100 ms are used up', () => {
  const f = folder();
  writeFileSync(f.marker, stale());
  let clock = 0;
  let calls = 0;
  const error = opening(f.me, {
    ...realDisk,
    now: () => clock,
    read: () => {
      calls++;
      clock += 40;
      throw failure('EBUSY');
    },
  });
  expect(error).toBeInstanceOf(SinkBusyError);
  expect(calls).toBe(3);
});

test('a full disk and other trouble with the private file are told apart from busy', () => {
  const trouble = (code: string) => {
    const f = folder();
    const io: DiskIo = {
      ...realDisk,
      fsync: () => {
        throw failure(code);
      },
    };
    const error = opening(f.me, io);
    expect(readdirSync(f.dir)).toEqual(['me.pcm']);
    return error;
  };
  expect(trouble('ENOSPC')).toBeInstanceOf(DiskFullError);
  expect(trouble('EIO')).toBeInstanceOf(DiskWriteError);
  expect(trouble('EIO')).not.toBeInstanceOf(SinkBusyError);
});

// A file system without hard links.
const noLinks = (code: string): DiskIo => ({
  ...realDisk,
  now: () => 0,
  link: () => {
    throw failure(code);
  },
});

test.each(['ENOTSUP', 'ENOSYS', 'EPERM', 'EINVAL', 'UNKNOWN'])(
  'without hard links (%s) the marker is created exclusively',
  (code) => {
    const f = folder();
    const me = new PcmSink(f.me, noLinks(code));
    expect(readFileSync(f.marker, 'utf8')).toMatch(new RegExp(`^${process.pid} `));
    expect(readdirSync(f.dir).sort()).toEqual(['me.pcm', 'me.pcm.lock']);
    me.close();
    expect(readdirSync(f.dir)).toEqual(['me.pcm']);

    writeFileSync(f.marker, `${process.ppid} x`);
    expect(opening(f.me, noLinks(code))).toBeInstanceOf(SinkBusyError);
    writeFileSync(f.marker, stale());
    expect(opening(f.me, noLinks(code))).toBeUndefined();
    expect(readdirSync(f.dir)).toEqual(['me.pcm']);
  },
);

test.each(['', 'nonsense'])('a marker that says %j is busy while it is younger than 2 seconds', (text) => {
  for (const base of [realDisk, noLinks('ENOTSUP')])
    for (const [age, free] of [
      [0, false],
      [1.9, false],
      [2.1, true],
      [3600, true],
      [-1.9, false],
      [-3600, true], // a date that far ahead is not a fresh file either
    ] as const) {
      const f = folder();
      writeFileSync(f.marker, text);
      const read: DiskIo['read'] = (path) => {
        // The age is counted from the private file, so it is set from there and no load can change it.
        const own = readdirSync(f.dir).find((n) => /\.lock\.[0-9a-f]+-/.test(n)) as string;
        const at = statSync(join(f.dir, own)).mtimeMs / 1000 - age;
        if (path === f.marker && existsSync(path)) utimesSync(path, at, at);
        return base.read(path);
      };
      const error = opening(f.me, { ...base, read });
      if (free) expect(error, `${age}`).toBeUndefined();
      else {
        expect(error, `${age}`).toBeInstanceOf(SinkBusyError);
        expect(readFileSync(f.marker, 'utf8')).toBe(text);
      }
    }
});

test('closing removes only its own marker', () => {
  const f = folder();
  const me = new PcmSink(f.me);
  const other = `${process.ppid} ${randomUUID()}`;
  writeFileSync(f.marker, other);
  me.close();
  expect(readFileSync(f.marker, 'utf8')).toBe(other);
});

test('a full disk while linking is a full disk', () => {
  const f = folder();
  const error = opening(f.me, {
    ...realDisk,
    link: () => {
      throw failure('ENOSPC');
    },
  });
  expect(error).toBeInstanceOf(DiskFullError);
  expect(readdirSync(f.dir)).toEqual(['me.pcm']);
});

test.each(['write', 'fsync'] as const)(
  'without hard links, a marker whose %s fails is not left behind',
  (step) => {
    const f = folder();
    const io = noLinks('ENOTSUP');
    let calls = 0;
    const real = realDisk[step] as (...args: unknown[]) => unknown;
    const error = opening(f.me, {
      ...io,
      [step]: (...args: unknown[]) => {
        if (++calls === 2) throw failure('ENOSPC'); // the first is the private file's
        return real(...args);
      },
    } as DiskIo);
    expect(error).toBeInstanceOf(DiskFullError);
    expect(calls).toBe(2);
    expect(readdirSync(f.dir)).toEqual(['me.pcm']);
  },
);

test('an opening that failed half way does not block the next one', () => {
  // The marker was linked although the file system said it was not.
  const linked = folder();
  let calls = 0;
  const lying: DiskIo = {
    ...realDisk,
    link: (from, to) => {
      realDisk.link(from, to);
      if (calls++ === 0) throw failure('EIO');
    },
  };
  expect(opening(linked.me, lying)).toBeInstanceOf(SinkBusyError);
  expect(existsSync(linked.marker)).toBe(true);
  expect(opening(linked.me)).toBeUndefined();
  expect(readdirSync(linked.dir)).toEqual(['me.pcm']);

  // Neither the dead marker nor the claim on it could be removed.
  const stuck = folder();
  const old = stale();
  writeFileSync(stuck.marker, old);
  const stiff: DiskIo = {
    ...realDisk,
    now: () => 0,
    unlink: (path) => {
      if (path === stuck.marker || path === claimPath(stuck.marker, old)) throw failure('EBUSY');
      realDisk.unlink(path);
    },
  };
  expect(opening(stuck.me, stiff)).toBeInstanceOf(SinkBusyError);
  expect(existsSync(claimPath(stuck.marker, old))).toBe(true);
  expect(opening(stuck.me)).toBeUndefined();
  expect(readdirSync(stuck.dir)).toEqual(['me.pcm']);
});

// Real processes. Each opens a sink when told to and holds it until told otherwise.
const sinkUrl = new URL('../../../src/core/recording/pcmSink.ts', import.meta.url);
const WORKER = `import { appendFileSync, readFileSync } from 'node:fs';
import { PcmSink, SinkBusyError } from ${JSON.stringify(sinkUrl.href)};
let sink;
const until = (at) => { while (Date.now() < at) {} };
const open = (path) => {
  try { return new PcmSink(path); } catch (e) { return e instanceof SinkBusyError ? 'busy' : e.name + ' ' + e.code; }
};
process.on('message', (m) => {
  if (m.open) {
    until(m.at);
    const r = open(m.open);
    sink = typeof r === 'string' ? undefined : r;
    process.send(sink ? 'held' : r);
  } else if (m.close) {
    sink?.close();
    sink = undefined;
    process.send('closed');
  } else if (m.loop) {
    const end = m.at + m.ms;
    const nap = new Int32Array(new SharedArrayBuffer(4));
    // Goes on past its time until the other one has been in too, however slow the machine is.
    const alone = () => new Set(readFileSync(m.log, 'utf8').match(/in \\d+/g)).size < 2;
    const pcm = new Int16Array(100);
    let wins = 0;
    const trouble = [];
    until(m.at);
    while (Date.now() < end || (Date.now() < end + 120000 && alone())) {
      const r = open(m.loop);
      if (typeof r === 'string') { if (r !== 'busy') trouble.push(r); continue; }
      appendFileSync(m.log, 'in ' + process.pid + '\\n');
      r.append(pcm);
      appendFileSync(m.log, 'out ' + process.pid + '\\n');
      r.close();
      wins++;
      if (wins % 4 === 0) Atomics.wait(nap, 0, 0, 2); // leaves the other a chance
    }
    process.send({ wins, trouble });
  }
});
process.send('ready');
`;

async function workers(count: number) {
  const script = join(tempRoot(), 'worker.mjs');
  writeFileSync(script, WORKER);
  const all: ChildProcess[] = [];
  onTestFinished(() => {
    for (const w of all) w.kill('SIGKILL');
  });
  for (let i = 0; i < count; i++)
    all.push(fork(script, [], { execArgv: [], env: { ...process.env, NODE_OPTIONS: '' } }));
  const next = (w: ChildProcess) =>
    new Promise<unknown>((resolve, reject) => {
      // One listener of each at a time: an answer takes the one for the end away.
      const ended = () => reject(new Error('a worker ended'));
      w.once('message', (answer) => {
        w.off('exit', ended);
        resolve(answer);
      });
      w.once('exit', ended);
    });
  await Promise.all(all.map(next));
  const ask = (w: ChildProcess, message: object) => {
    const answer = next(w);
    w.send(message);
    return answer;
  };
  return { all, ask };
}

test('of six processes that find a stale marker, one gets the file and five are told it is busy', async () => {
  const { all, ask } = await workers(6);
  const root = tempRoot();
  for (let round = 0; round < Number(process.env.ANOTACAI_LOCK_ROUNDS ?? sized(50, 12)); round++) {
    const dir = join(root, `r${round}`);
    mkdirSync(dir);
    const path = join(dir, 'me.pcm');
    const marker = `${path}.lock`;
    let victim = stale();
    writeFileSync(marker, victim);
    for (let i = 0; i < round % 3; i++) {
      const next = stale(); // a takeover whose process died, then one of that
      writeFileSync(claimPath(marker, victim), next);
      victim = next;
    }
    const at = Date.now() + 8;
    const answers = await Promise.all(all.map((w) => ask(w, { open: path, at })));
    expect([...answers].sort(), `round ${round}`).toEqual(['busy', 'busy', 'busy', 'busy', 'busy', 'held']);
    await Promise.all(all.map((w) => ask(w, { close: true })));
    expect(readdirSync(dir), `round ${round}`).toEqual(['me.pcm']);
  }
}, 300_000);

test('two processes that open and close one file never hold it together', async () => {
  const { all, ask } = await workers(2);
  const f = folder();
  const log = join(f.dir, 'log');
  writeFileSync(log, '');
  const at = Date.now() + 50;
  const answers = (await Promise.all(
    all.map((w) =>
      ask(w, { loop: f.me, log, at, ms: Number(process.env.ANOTACAI_LOCK_MS ?? sized(1500, 600)) }),
    ),
  )) as { wins: number; trouble: string[] }[];
  expect(answers.flatMap((a) => a.trouble)).toEqual([]);
  const wins = answers.map((a) => a.wins);
  const total = wins.reduce((a, b) => a + b, 0);
  expect(Math.max(...wins)).toBeLessThan(total); // both got in
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  expect(lines).toHaveLength(2 * total);
  for (let i = 0; i < lines.length; i += 2) {
    expect(lines[i]).toMatch(/^in /);
    expect(lines[i + 1]).toBe(lines[i]?.replace('in', 'out'));
  }
  expect(statSync(f.me).size).toBe(total * 200);
  expect(existsSync(f.marker)).toBe(false);
}, 300_000);
