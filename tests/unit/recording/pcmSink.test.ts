import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, test } from 'vitest';
import {
  DiskFullError,
  type DiskIo,
  DiskWriteError,
  PcmSink,
  realDisk,
  SinkBusyError,
} from '../../../src/core/recording/pcmSink.ts';
import { planRecovery } from '../../../src/core/recording/recovery.ts';
import {
  createSessionDir,
  findUnfinishedSessions,
  markSession,
} from '../../../src/core/recording/sessionDir.ts';
import type { SessionMeta } from '../../../src/shared/types.ts';
import { meta, ramp, samplesIn, tempRoot } from './helpers.ts';

function newSession() {
  const root = tempRoot();
  const dir = createSessionDir(root, meta());
  const manifest = () => JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'));
  return { root, dir, me: join(dir, 'me.pcm'), others: join(dir, 'others.pcm'), manifest };
}

function recover(root: string) {
  const [found] = findUnfinishedSessions(root);
  return planRecovery(found as SessionMeta).usableSamples;
}

function failure(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

test('samples are little-endian, in order, and counted in the manifest after each chunk', () => {
  const s = newSession();
  const sink = new PcmSink(s.me);
  sink.append(Int16Array.of(1, -2, 0x1234));
  expect(s.manifest().samples).toEqual({ me: 3, others: 0 });
  sink.append(Int16Array.of(-32768, 32767));
  expect(s.manifest().samples).toEqual({ me: 5, others: 0 });
  expect(sink.samplesWritten()).toBe(5);
  sink.close();
  sink.close();
  expect([...readFileSync(s.me)]).toEqual([1, 0, 0xfe, 0xff, 0x34, 0x12, 0x00, 0x80, 0xff, 0x7f]);
  expect(s.manifest()).toMatchObject({ title: 'Planejamento de Integração', finished: false });
});

test('a view into a larger buffer writes only its own samples', () => {
  const s = newSession();
  const sink = new PcmSink(s.me);
  sink.append(ramp(100).subarray(10, 20));
  expect(samplesIn(s.me)).toEqual([...ramp(10, 10)]);
  sink.close();
});

test('an empty chunk changes nothing', () => {
  const s = newSession();
  const sink = new PcmSink(s.me);
  sink.append(new Int16Array(0));
  expect(sink.samplesWritten()).toBe(0);
  sink.close();
});

test('two sinks share one manifest without losing counts', () => {
  const s = newSession();
  const me = new PcmSink(s.me);
  const others = new PcmSink(s.others);
  me.append(ramp(10));
  others.append(ramp(20));
  me.append(ramp(10));
  expect(s.manifest().samples).toEqual({ me: 20, others: 20 });
  me.close();
  others.close();
});

test('opening an existing file continues after its last whole sample', () => {
  const s = newSession();
  const first = new PcmSink(s.me);
  first.append(ramp(10));
  first.close();
  truncateSync(s.me, 19); // half a sample lost
  const again = new PcmSink(s.me);
  expect(again.samplesWritten()).toBe(9);
  again.append(ramp(5, 9));
  again.close();
  expect(samplesIn(s.me)).toEqual([...ramp(14)]);
  expect(s.manifest().samples.me).toBe(14);
});

test('a file that is not a channel is refused, and leaves nothing behind', () => {
  const s = newSession();
  expect(() => new PcmSink(join(s.dir, 'other.pcm'))).toThrow(DiskWriteError);
  expect(() => new PcmSink(join(s.root, 'missing', 'me.pcm'))).toThrow(DiskWriteError);
  expect(readdirSync(s.dir)).toEqual(['session.json']);
});

test('append after close is a typed error', () => {
  const s = newSession();
  const sink = new PcmSink(s.me);
  sink.close();
  expect(() => sink.append(ramp(1))).toThrow(DiskWriteError);
});

// Each case builds on the real PcmSink and the real disk; only the failing call is replaced.
const fullDisk: [string, string, (fail: () => never) => Partial<DiskIo>][] = [
  ['the write', 'ENOSPC', (fail) => ({ write: fail })],
  ['the quota', 'EDQUOT', (fail) => ({ write: fail })],
  ['the flush', 'ENOSPC', (fail) => ({ fsync: fail })],
  [
    'the write, after part of the chunk',
    'ENOSPC',
    (fail) => {
      let calls = 0;
      return {
        write: (fd, bytes, offset, _length, position) => {
          if (calls++ > 0) fail();
          return realDisk.write(fd, bytes, offset, 7, position);
        },
      };
    },
  ],
];

test.each(fullDisk)(
  'append on a full disk raises DiskFullError and keeps earlier audio: %s',
  (_n, code, broken) => {
    const s = newSession();
    const io: DiskIo = { ...realDisk };
    const me = new PcmSink(s.me, io);
    const others = new PcmSink(s.others);
    me.append(ramp(1000));
    others.append(ramp(1000));
    const before = s.manifest();

    Object.assign(
      io,
      broken(() => {
        throw failure(code);
      }),
    );
    let error: unknown;
    try {
      me.append(ramp(1000, 1000));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DiskFullError);
    expect((error as DiskFullError).code).toBe(code);
    expect((error as DiskFullError).cause).toMatchObject({ code });
    expect(me.samplesWritten()).toBe(1000);
    expect(s.manifest()).toEqual(before);
    expect(samplesIn(s.me, 1000)).toEqual([...ramp(1000)]);
    expect(recover(s.root)).toEqual({ me: 1000, others: 1000 });

    // Space comes back: the same sink goes on, aligned, with no half chunk in between.
    Object.assign(io, realDisk);
    me.append(ramp(1500, 1000));
    me.close();
    others.close();
    expect(samplesIn(s.me)).toEqual([...ramp(2500)]);
    expect(s.manifest().samples).toEqual({ me: 2500, others: 1000 });
  },
);

test('a tail that could not be cut at once is cut later, before it can pass for audio', () => {
  const s = newSession();
  const io: DiskIo = { ...realDisk };
  const me = new PcmSink(s.me, io);
  me.append(ramp(1000));
  const broken = () => {
    throw failure('ENOSPC');
  };
  io.fsync = broken;
  io.truncate = broken;
  expect(() => me.append(ramp(1000, 1000))).toThrow(DiskFullError);
  expect(statSync(s.me).size).toBe(4000);
  Object.assign(io, realDisk);
  me.append(ramp(10, 1000));
  expect(samplesIn(s.me)).toEqual([...ramp(1010)]);

  io.fsync = broken;
  io.truncate = broken;
  expect(() => me.append(ramp(1000, 1010))).toThrow(DiskFullError);
  Object.assign(io, realDisk);
  me.close();
  expect(samplesIn(s.me)).toEqual([...ramp(1010)]);
});

test('a tail that cannot be cut until the retry is written is cut right after it', () => {
  const s = newSession();
  const io: DiskIo = { ...realDisk };
  const me = new PcmSink(s.me, io);
  io.fsync = () => {
    throw failure('EIO');
  };
  io.truncate = () => {
    throw failure('EIO');
  };
  expect(() => me.append(ramp(100))).toThrow(DiskWriteError);
  io.fsync = realDisk.fsync;
  let calls = 0;
  io.truncate = (fd, length) => {
    if (calls++ === 0) throw failure('EIO');
    realDisk.truncate(fd, length);
  };
  me.append(ramp(10));
  expect(samplesIn(s.me)).toEqual([...ramp(10)]);
  me.close();
});

test('a stale tail is cut before the retry is written', () => {
  const s = newSession();
  const io: DiskIo = { ...realDisk };
  const me = new PcmSink(s.me, io);
  const order: string[] = [];
  io.fsync = () => {
    throw failure('EIO');
  };
  io.truncate = () => {
    throw failure('EIO');
  };
  expect(() => me.append(ramp(100))).toThrow(DiskWriteError);
  Object.assign(io, realDisk);
  io.truncate = (fd, length) => {
    order.push(`cut ${length}`);
    realDisk.truncate(fd, length);
  };
  io.write = (...args) => {
    order.push('write');
    return realDisk.write(...args);
  };
  me.append(ramp(10));
  expect(order.slice(0, 2)).toEqual(['cut 0', 'write']);
  me.close();
});

test.each(['EIO', 'EBADF', 'ENODEV'])('%s is a DiskWriteError, not a full disk', (code) => {
  const s = newSession();
  const io: DiskIo = { ...realDisk };
  const sink = new PcmSink(s.me, io);
  io.write = () => {
    throw failure(code);
  };
  let error: unknown;
  try {
    sink.append(ramp(10));
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(DiskWriteError);
  expect(error).not.toBeInstanceOf(DiskFullError);
  expect((error as DiskWriteError).code).toBe(code);
  sink.close();
});

test('a write that makes no progress is an error, not an endless loop', () => {
  const s = newSession();
  const io: DiskIo = { ...realDisk };
  const sink = new PcmSink(s.me, io);
  io.write = () => 0;
  expect(() => sink.append(ramp(10))).toThrow(DiskWriteError);
  sink.close();
});

test('short writes are completed', () => {
  const s = newSession();
  const sink = new PcmSink(s.me, {
    ...realDisk,
    write: (fd, b, off, len, pos) => realDisk.write(fd, b, off, Math.min(len, 3), pos),
  });
  sink.append(ramp(50));
  sink.close();
  expect(samplesIn(s.me)).toEqual([...ramp(50)]);
});

// A write of the manifest, told from a write of samples by its first byte.
const isManifest = (bytes: Uint8Array) => bytes[0] === 0x7b;

const manifestSteps: [string, (fail: () => never) => Partial<DiskIo>][] = [
  ['open', (fail) => ({ open: fail })],
  ['rename', (fail) => ({ rename: fail })],
  [
    'write',
    (fail) => ({
      write: (fd, bytes, ...rest) => (isManifest(bytes) ? fail() : realDisk.write(fd, bytes, ...rest)),
    }),
  ],
];
const codes = ['EPERM', 'EACCES', 'EBUSY', 'ENOSPC', 'EDQUOT', 'EIO', 'EROFS'];
const manifestFailures = manifestSteps.flatMap(([step, breakIt]) =>
  codes.map((code) => [step, code, breakIt] as const),
);

test.each(manifestFailures)(
  'a manifest %s that fails with %s never stops the recording',
  (_s, code, breakIt) => {
    const s = newSession();
    const io: DiskIo = { ...realDisk, now: () => 0 };
    const me = new PcmSink(s.me, io);
    me.append(ramp(100));
    Object.assign(
      io,
      breakIt(() => {
        throw failure(code);
      }),
    );
    me.append(ramp(100, 100));
    me.append(ramp(100, 200));
    expect(me.samplesWritten()).toBe(300);
    expect(s.manifest().samples.me).toBe(100);
    expect(recover(s.root).me).toBe(300); // the file is what counts

    Object.assign(io, realDisk);
    me.append(ramp(100, 300));
    expect(s.manifest().samples.me).toBe(400);
    me.close();
    expect(samplesIn(s.me)).toEqual([...ramp(400)]);
  },
);

test('a count still missing at the end is written by close, and close survives when it cannot be', () => {
  for (const heals of [true, false]) {
    const s = newSession();
    const io: DiskIo = { ...realDisk, now: () => 0 };
    const me = new PcmSink(s.me, io);
    io.rename = () => {
      throw failure('EIO');
    };
    me.append(ramp(100));
    if (heals) io.rename = realDisk.rename;
    me.close();
    expect(s.manifest().samples.me).toBe(heals ? 100 : 0);
  }
});

test.each(['EPERM', 'EACCES', 'EBUSY'])('%s is retried: five tries in all, then the next chunk', (code) => {
  for (const step of ['rename', 'open'] as const) {
    for (const failures of [4, 5]) {
      const s = newSession();
      let calls = 0;
      const io: DiskIo = { ...realDisk, now: () => 0 };
      const me = new PcmSink(s.me, io);
      const real = realDisk[step] as (...args: unknown[]) => unknown;
      Object.assign(io, {
        [step]: (...args: unknown[]) => {
          if (calls++ < failures) throw failure(code);
          return real(...args);
        },
      });
      me.append(ramp(100));
      expect(calls).toBe(5);
      expect(s.manifest().samples.me).toBe(failures === 4 ? 100 : 0);
      me.close();
    }
  }
});

test.each(['ENOSPC', 'EIO', 'EROFS', 'ENOENT'])('%s is not retried within a chunk', (code) => {
  const s = newSession();
  let calls = 0;
  const me = new PcmSink(s.me, {
    ...realDisk,
    now: () => 0,
    rename: () => {
      calls++;
      throw failure(code);
    },
  });
  me.append(ramp(100));
  expect(calls).toBe(1);
  me.close();
});

test('retries stop when 100 ms are used up', () => {
  const s = newSession();
  let clock = 0;
  let calls = 0;
  const me = new PcmSink(s.me, {
    ...realDisk,
    now: () => clock,
    rename: () => {
      calls++;
      clock += 40; // a slow disk
      throw failure('EBUSY');
    },
  });
  me.append(ramp(100));
  expect(calls).toBe(3);
  me.close();
});

test.each([
  ['deleted', undefined],
  ['emptied', ''],
  ['damaged', '{"sessionId":'],
])('a manifest %s while recording is written again from memory', (_name, text) => {
  const s = newSession();
  const me = new PcmSink(s.me);
  me.append(ramp(100));
  const path = join(s.dir, 'session.json');
  if (text === undefined) rmSync(path);
  else writeFileSync(path, text);
  me.append(ramp(100, 100));
  me.close();
  expect(s.manifest()).toMatchObject({
    title: 'Planejamento de Integração',
    samples: { me: 200, others: 0 },
  });
  expect(samplesIn(s.me)).toEqual([...ramp(200)]);
});

test('a manifest that cannot be read at the start is read later, never guessed', () => {
  const s = newSession();
  const io: DiskIo = { ...realDisk, now: () => 0 };
  io.read = () => {
    throw failure('EBUSY');
  };
  const before = s.manifest();
  const me = new PcmSink(s.me, io);
  me.append(ramp(100));
  expect(s.manifest()).toEqual(before);
  io.read = realDisk.read;
  me.append(ramp(100, 100));
  me.close();
  expect(s.manifest()).toEqual({ ...before, samples: { me: 200, others: 0 } });
});

test('a folder without a manifest still records, and the session is found', () => {
  const root = tempRoot();
  const dir = join(root, 'bare');
  mkdirSync(dir);
  const me = new PcmSink(join(dir, 'me.pcm'));
  me.append(ramp(100));
  me.close();
  expect(samplesIn(join(dir, 'me.pcm'))).toEqual([...ramp(100)]);
  expect(findUnfinishedSessions(root)).toMatchObject([{ sessionId: 'bare', dir, manifestUnreadable: true }]);
  expect(recover(root)).toEqual({ me: 100, others: 0 });
});

test('a damaged manifest found at the start is kept aside, and the recording goes on', () => {
  const s = newSession();
  writeFileSync(join(s.dir, 'session.json'), '{"title":"half');
  const me = new PcmSink(s.me);
  me.append(ramp(100));
  me.close();
  expect(readFileSync(join(s.dir, 'session.json.bad'), 'utf8')).toBe('{"title":"half');
  expect(s.manifest()).toMatchObject({
    sessionId: '20261124-150000-a1',
    samples: { me: 100, others: 0 },
    finished: false,
    manifestUnreadable: true,
  });
});

test('a mark that could not be written goes out with the next chunk', () => {
  const s = newSession();
  const me = new PcmSink(s.me);
  me.append(ramp(100));
  const broken: DiskIo = {
    ...realDisk,
    rename: () => {
      throw failure('EIO');
    },
  };
  expect(() => markSession(s.dir, { finished: true }, broken)).toThrow(DiskWriteError);
  expect(s.manifest().finished).toBe(false);
  me.append(ramp(100, 100));
  expect(s.manifest()).toMatchObject({ finished: true, samples: { me: 200 } });
  me.close();
});

test('the stored count never goes down', () => {
  const s = newSession();
  const first = new PcmSink(s.me);
  first.append(ramp(1000));
  first.close();
  truncateSync(s.me, 200);
  const again = new PcmSink(s.me);
  again.append(ramp(10));
  again.close();
  expect(again.samplesWritten()).toBe(110);
  expect(s.manifest().samples.me).toBe(1000);
});

function busy(action: () => unknown): void {
  let error: unknown;
  try {
    action();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(SinkBusyError);
  expect((error as SinkBusyError).code).toBe('ERR_SINK_BUSY');
}

test('a second sink on an open file is refused, and the first one goes on', () => {
  const s = newSession();
  const me = new PcmSink(s.me);
  me.append(ramp(100));
  busy(() => new PcmSink(s.me));
  busy(() => new PcmSink(join(s.dir, '..', '20261124-150000-a1', 'me.pcm')));
  const others = new PcmSink(s.others); // the other channel is another file
  me.append(ramp(100, 100));
  me.close();
  others.close();
  expect(samplesIn(s.me)).toEqual([...ramp(200)]);
  new PcmSink(s.me).close(); // free again
  expect(readdirSync(s.dir).sort()).toEqual(['me.pcm', 'others.pcm', 'session.json']);
});

test('the same file under another name is the same file', () => {
  const s = newSession();
  const me = new PcmSink(s.me);
  const elsewhere = join(s.root, 'elsewhere');
  mkdirSync(elsewhere);
  linkSync(s.me, join(elsewhere, 'me.pcm'));
  busy(() => new PcmSink(join(elsewhere, 'me.pcm')));
  expect(readdirSync(elsewhere)).toEqual(['me.pcm']);
  me.close();
});

test.each([
  ['a process that is gone', '999999999 x'],
  ['nothing', ''],
  ['nonsense', 'not a process'],
  ['process zero', '0 x'],
  ['a negative number', '-1 x'],
])('a marker left by %s is taken over', (_name, text) => {
  const s = newSession();
  writeFileSync(join(s.dir, 'me.pcm.lock'), text);
  utimesSync(join(s.dir, 'me.pcm.lock'), 1_700_000_000, 1_700_000_000); // long ago
  const me = new PcmSink(s.me);
  me.append(ramp(10));
  busy(() => new PcmSink(s.me));
  me.close();
  expect(readdirSync(s.dir).sort()).toEqual(['me.pcm', 'session.json']);
});

test('a marker that could not be removed on close does not block this process later', () => {
  const s = newSession();
  const marker = join(s.dir, 'me.pcm.lock');
  const me = new PcmSink(s.me);
  const text = readFileSync(marker, 'utf8');
  me.close();
  writeFileSync(marker, text); // as if it had stayed
  new PcmSink(s.me).close();
  expect(existsSync(marker)).toBe(false);
});

test('a marker of a live process is respected', () => {
  const s = newSession();
  const marker = join(s.dir, 'me.pcm.lock');
  writeFileSync(marker, `${process.ppid} x`);
  busy(() => new PcmSink(s.me));
  expect(readFileSync(marker, 'utf8')).toBe(`${process.ppid} x`);
});

const CHUNK = 1600;
const sinkUrl = new URL('../../../src/core/recording/pcmSink.ts', import.meta.url);

// A real process that appends a chunk to each channel, reports it, and either goes on or waits.
function recorder(s: ReturnType<typeof newSession>, chunks: number) {
  const script = join(s.root, 'child.mjs');
  writeFileSync(
    script,
    `import { writeSync } from 'node:fs';
import { PcmSink } from ${JSON.stringify(sinkUrl.href)};
const me = new PcmSink(${JSON.stringify(s.me)});
const others = new PcmSink(${JSON.stringify(s.others)});
for (let i = 0; i < ${chunks}; i++) {
  const pcm = Int16Array.from({ length: ${CHUNK} }, (_, k) => ((i * ${CHUNK} + k) % 60000) - 30000);
  me.append(pcm);
  others.append(pcm);
  writeSync(1, '.');
}
setInterval(() => {}, 1000);
`,
  );
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, NODE_OPTIONS: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  onTestFinished(() => {
    child.kill('SIGKILL'); // also when an assertion fails
  });
  let reported = 0;
  return {
    reported: () => reported,
    kill: async () => {
      const closed = once(child, 'close');
      child.kill('SIGKILL');
      await closed;
    },
    // Waits until that many chunks are in, without killing.
    ready: (dots: number) =>
      new Promise<void>((resolve, reject) => {
        child.on('error', reject);
        child.stdout.on('data', (d: Buffer) => {
          reported += d.length;
          if (reported >= dots) resolve();
        });
      }),
    killAfter: (dots: number) =>
      new Promise<NodeJS.Signals | null>((resolve, reject) => {
        child.on('error', reject);
        child.on('exit', () => {
          if (reported < dots) reject(new Error(`the recorder stopped after ${reported} chunks`));
        });
        once(child, 'close').then(([, signal]) => resolve(signal as NodeJS.Signals | null), reject);
        child.stdout.on('data', (d: Buffer) => {
          const was = reported;
          reported += d.length;
          if (was < dots && reported >= dots) child.kill('SIGKILL');
        });
      }),
  };
}

test('samples survive a kill between appends up to the last whole chunk', async () => {
  const s = newSession();
  const signal = await recorder(s, 4).killAfter(4);
  expect(signal).toBe('SIGKILL');
  expect(recover(s.root)).toEqual({ me: 4 * CHUNK, others: 4 * CHUNK });
  expect(samplesIn(s.me)).toEqual([...ramp(4 * CHUNK)]);
  expect(samplesIn(s.others)).toEqual([...ramp(4 * CHUNK)]);
}, 300_000);

test('samples survive a kill at any moment, no fewer than reported', async () => {
  const s = newSession();
  const child = recorder(s, 100_000);
  await child.killAfter(5);
  const usable = recover(s.root);
  expect(usable.me).toBe(usable.others);
  expect(usable.me).toBeGreaterThanOrEqual(child.reported() * CHUNK);
  expect(samplesIn(s.me, usable.me)).toEqual([...ramp(usable.me)]);
  expect(samplesIn(s.others, usable.others)).toEqual([...ramp(usable.others)]);
}, 300_000);

test('a file open in another process is refused, and free once that process is killed', async () => {
  const s = newSession();
  const child = recorder(s, 1);
  await child.ready(1);
  busy(() => new PcmSink(s.me));
  expect(recover(s.root).me).toBe(CHUNK); // recovery needs no marker
  await child.kill();
  expect(existsSync(join(s.dir, 'me.pcm.lock'))).toBe(true);
  const me = new PcmSink(s.me);
  expect(me.samplesWritten()).toBe(CHUNK);
  me.append(ramp(CHUNK, CHUNK));
  me.close();
  expect(samplesIn(s.me)).toEqual([...ramp(2 * CHUNK)]);
  expect(existsSync(join(s.dir, 'me.pcm.lock'))).toBe(false);
}, 300_000);

const posix = test.skipIf(process.platform === 'win32');

posix('only the owner can read what is recorded', () => {
  const s = newSession();
  const me = new PcmSink(s.me);
  me.append(ramp(10));
  const mode = (path: string) => statSync(path).mode & 0o777;
  expect(mode(s.dir)).toBe(0o700);
  expect(mode(s.me)).toBe(0o600);
  expect(mode(join(s.dir, 'session.json'))).toBe(0o600);
  expect(mode(join(s.dir, 'me.pcm.lock'))).toBe(0o600);
  me.close();
});

test('the recorder under test is this source tree', () => {
  expect(statSync(fileURLToPath(sinkUrl)).isFile()).toBe(true);
});
