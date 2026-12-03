import { expect, test, vi } from 'vitest';
import { EventKitProvider } from '../../../../../src/core/calendar/providers/eventkit.ts';

const broken = vi.hoisted(() => ({ error: new TypeError('a mistake in the code') }));
vi.mock('../../../../../src/core/calendar/event.ts', async (original) => ({
  ...(await original<object>()),
  normalizeEventKitEvent: () => {
    throw broken.error;
  },
}));

test('a mistake in the code is not taken for a bad event', async () => {
  const provider = new EventKitProvider({ run: async () => '{"version":1,"events":[{}]}' });
  const listing = provider.listEvents(new Date('2026-11-24T03:00:00Z'), new Date('2026-11-25T03:00:00Z'));
  await expect(listing).rejects.toBe(broken.error);
});
