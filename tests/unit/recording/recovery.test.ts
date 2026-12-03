import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { PcmSink } from '../../../src/core/recording/pcmSink.ts';
import { planRecovery } from '../../../src/core/recording/recovery.ts';
import { createSessionDir, findUnfinishedSessions } from '../../../src/core/recording/sessionDir.ts';
import type { SessionMeta } from '../../../src/shared/types.ts';
import { meta, ramp, setManifestSamples, tempRoot } from './helpers.ts';

function session(me: number, others: number) {
  const root = tempRoot();
  const dir = createSessionDir(root, meta());
  for (const [name, n] of [
    ['me.pcm', me],
    ['others.pcm', others],
  ] as const) {
    const sink = new PcmSink(join(dir, name));
    sink.append(ramp(n));
    sink.close();
  }
  const full = () => planRecovery(findUnfinishedSessions(root)[0] as SessionMeta);
  return { dir, full, plan: () => full().usableSamples };
}

test('recovery trims both channels to the same length', () => {
  expect(session(1000, 600).plan()).toEqual({ me: 600, others: 600 });
  expect(session(600, 1000).plan()).toEqual({ me: 600, others: 600 });
  expect(session(1000, 1000).plan()).toEqual({ me: 1000, others: 1000 });
});

test.each([
  ['at the limit', 80_000, { me: 100_000, others: 100_000 }],
  ['one sample under', 79_999, { me: 100_000, others: 100_000 }],
  ['one sample over', 80_001, { me: 180_001, others: 100_000 }],
] as const)('a difference %s of 5 seconds', (_name, extra, plan) => {
  expect(session(100_000 + extra, 100_000).plan()).toEqual(plan);
  expect(session(100_000, 100_000 + extra).plan()).toEqual({ me: plan.others, others: plan.me });
});

test('a channel lost early never costs the other one', () => {
  expect(session(500_000, 90_000).plan()).toEqual({ me: 500_000, others: 90_000 });
  expect(session(500_000, 0).plan()).toEqual({ me: 500_000, others: 0 });
  const s = session(500_000, 400_000);
  rmSync(join(s.dir, 'me.pcm'));
  expect(s.plan()).toEqual({ me: 0, others: 400_000 });
});

test('the file counts, not the manifest', () => {
  const ahead = session(1000, 1000);
  appendFileSync(join(ahead.dir, 'me.pcm'), Buffer.from(ramp(500).buffer));
  appendFileSync(join(ahead.dir, 'others.pcm'), Buffer.from(ramp(501).buffer));
  expect(ahead.plan()).toEqual({ me: 1500, others: 1500 });
  expect(ahead.full().recordedSamples).toEqual({ me: 1000, others: 1000 });

  const behind = session(1000, 1000);
  setManifestSamples(behind.dir, { me: 0, others: 0 });
  expect(behind.plan()).toEqual({ me: 1000, others: 1000 });

  const promised = session(1000, 1000);
  setManifestSamples(promised.dir, { me: 9000, others: 9000 });
  expect(promised.plan()).toEqual({ me: 1000, others: 1000 });
  expect(promised.full().recordedSamples).toEqual({ me: 9000, others: 9000 });
});

test('half a sample at the end is dropped', () => {
  const s = session(1000, 1000);
  truncateSync(join(s.dir, 'others.pcm'), 1501);
  expect(s.plan()).toEqual({ me: 750, others: 750 });
});

test('a channel with no usable samples never trims the other, at any length', () => {
  for (const n of [1, 1000, 79_999, 80_000, 80_001]) {
    expect(session(n, 0).plan()).toEqual({ me: n, others: 0 });
    expect(session(0, n).plan()).toEqual({ me: 0, others: n });
  }
  const gone = session(1000, 1000);
  rmSync(join(gone.dir, 'others.pcm'));
  expect(gone.plan()).toEqual({ me: 1000, others: 0 });
  const half = session(1000, 1000);
  truncateSync(join(half.dir, 'me.pcm'), 1); // not one whole sample
  expect(half.plan()).toEqual({ me: 0, others: 1000 });
  expect(session(1000, 1).plan()).toEqual({ me: 1, others: 1 });
});

test.each([
  ['missing', undefined],
  ['empty', ''],
  ['half written', '{"sessionId":'],
  ['null', 'null'],
  ['a list', '[]'],
  [
    'with no counts',
    '{"sessionId":"x","startedAt":"","title":"","source":"adhoc","finished":false,"transcribed":false}',
  ],
  ['with bad counts', '{"samples":{"me":-1,"others":"many"}}'],
  ['binary', '\u0000\u0001\ufffd'],
])('a manifest that is %s does not cost any audio', (_name, text) => {
  const s = session(1000, 900);
  const path = join(s.dir, 'session.json');
  if (text === undefined) rmSync(path);
  else writeFileSync(path, text);
  expect(s.full()).toEqual({ usableSamples: { me: 900, others: 900 } });
});

test('something that cannot be read where the manifest should be costs no audio either', () => {
  const s = session(1000, 900);
  const path = join(s.dir, 'session.json');
  rmSync(path);
  mkdirSync(path);
  expect(s.full()).toEqual({ usableSamples: { me: 900, others: 900 } });
});

test('planning changes nothing on disk', () => {
  const s = session(1000, 600);
  appendFileSync(join(s.dir, 'me.pcm'), Buffer.alloc(3));
  const snapshot = () => readdirSync(s.dir).map((n) => [n, readFileSync(join(s.dir, n)).toString('base64')]);
  const before = snapshot();
  s.plan();
  expect(snapshot()).toEqual(before);
});
