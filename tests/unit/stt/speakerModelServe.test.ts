import { expect, test } from 'vitest';
import type { ModelEvent } from '../../../src/core/firstRun/protocol.ts';
import { parseModelRequest } from '../../../src/core/firstRun/protocol.ts';
import { serveModels } from '../../../src/stt/modelServe.ts';

// The model process also brings the speaker models alone, for an install whose setup finished before they were
// part of it: a start of the set `speakers`.

test('a start names the set it downloads, and only the two sets there are', () => {
  expect(parseModelRequest({ type: 'start', n: 1 })).toEqual({ type: 'start', n: 1 });
  expect(parseModelRequest({ type: 'start', n: 2, set: 'speakers' })).toEqual({
    type: 'start',
    n: 2,
    set: 'speakers',
  });
  expect(parseModelRequest({ type: 'start', n: 3, set: 'parakeet-v3' })).toBeUndefined();
  expect(parseModelRequest({ type: 'cancel', n: 3, set: 'speakers' })).toBeUndefined();
});

test('the speakers set runs its own download, the plain start the setup', async () => {
  const events: ModelEvent[] = [];
  let handle: (m: unknown) => void = () => {};
  const ran: string[] = [];
  serveModels(
    { send: (e) => events.push(e), listen: (h) => (handle = h) },
    async () => {
      ran.push('setup');
      return '/models/parakeet-v3';
    },
    async () => {
      ran.push('speakers');
      return '/models/embedding';
    },
  );
  handle({ type: 'start', n: 1, set: 'speakers' });
  handle({ type: 'start', n: 2 });
  await expect.poll(() => events.filter((e) => e.type === 'done').length).toBe(2);
  expect(ran.toSorted()).toEqual(['setup', 'speakers']);
  expect(events).toContainEqual({ type: 'done', n: 1, dir: '/models' });
});

test('without a speakers download, its start fails', async () => {
  const events: ModelEvent[] = [];
  let handle: (m: unknown) => void = () => {};
  serveModels({ send: (e) => events.push(e), listen: (h) => (handle = h) }, async () => '/models/x');
  handle({ type: 'start', n: 1, set: 'speakers' });
  await expect.poll(() => events).toEqual([{ type: 'failed', n: 1, code: 'worker' }]);
});
