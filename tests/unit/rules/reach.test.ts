import { describe, expect, test } from 'vitest';
import {
  normalizeEventKitEvent,
  normalizeGraphEvent,
  normalizeIcsEvent,
} from '../../../src/core/calendar/event.ts';
import { mergeEvents } from '../../../src/core/calendar/merge.ts';
import { languageFor } from '../../../src/core/recording/languageRule.ts';
import { meetingReach } from '../../../src/core/rules/reach.ts';
import type { CalendarEvent } from '../../../src/shared/types.ts';

// Whether a meeting is internal or has someone from outside, from events as the calendar providers make them
// (calendar/event.ts), and the language a recording of it starts with (recording/languageRule.ts).

const OWN = ['example.com'];

/** A meeting as Microsoft Graph sends it, with the attendees and organizer given. */
function graph(
  attendees: { name?: string; address?: string; type?: string }[],
  more: Record<string, unknown> = {},
): CalendarEvent {
  return normalizeGraphEvent({
    id: 'AAMk-reach',
    iCalUId: 'U-reach',
    type: 'singleInstance',
    subject: 'Planning',
    start: { dateTime: '2026-11-27T15:00:00.0000000', timeZone: 'UTC' },
    end: { dateTime: '2026-11-27T16:00:00.0000000', timeZone: 'UTC' },
    isAllDay: false,
    organizer: { emailAddress: { name: 'Ana Souza', address: 'ana@example.com' } },
    attendees: attendees.map(({ type, ...emailAddress }) => ({
      type: type ?? 'required',
      emailAddress,
    })),
    ...more,
  });
}

/** As the helper reads it from the calendar of the Mac. */
function eventKit(attendees: unknown[], more: Record<string, unknown> = {}): CalendarEvent {
  return normalizeEventKitEvent({
    externalId: 'X-reach',
    eventId: 'E-reach',
    calendarId: 'mac',
    title: 'Planning',
    start: '2026-11-27T15:00:00Z',
    end: '2026-11-27T16:00:00Z',
    isAllDay: false,
    organizer: { name: 'Ana Souza', email: 'mailto:ana@example.com' },
    attendees,
    ...more,
  });
}

describe('external: someone on the invite is outside the own domains', () => {
  test('an attendee of another company', () => {
    const e = graph([
      { name: 'Bruno Lima', address: 'bruno@example.com' },
      { name: 'Carla Dias', address: 'carla@example.org' },
    ]);
    expect(e.attendeesKnown).toBe(true);
    expect(meetingReach(e, OWN)).toBe('external');
    expect(languageFor(e, OWN, 'pt')).toBe('en');
  });

  test('also when the list is not known to be whole: whoever is named is on the invite', () => {
    const e = graph([{ name: 'Carla Dias', address: 'carla@example.org' }], { hideAttendees: true });
    expect(e.attendeesKnown).toBe(false);
    expect(meetingReach(e, OWN)).toBe('external');
  });

  test('an organizer from outside, read from the calendar of the Mac', () => {
    const e = eventKit([{ name: 'Bruno Lima', email: 'mailto:bruno@example.com' }], {
      organizer: { name: 'Carla Dias', email: 'mailto:carla@example.org' },
    });
    expect(meetingReach(e, OWN)).toBe('external');
  });

  test('a domain that only ends like an own one is not it', () => {
    const e = graph([{ name: 'Davi Reis', address: 'davi@notexample.com' }]);
    expect(meetingReach(e, OWN)).toBe('external');
  });
});

describe('internal: everyone is inside', () => {
  test('attendees and organizer at the own domain, and under it, in any letter case', () => {
    const e = graph([
      { name: 'Bruno Lima', address: 'Bruno@Example.com' },
      { name: 'Elisa Rocha', address: 'elisa@mail.example.com' },
    ]);
    expect(meetingReach(e, OWN)).toBe('internal');
    expect(languageFor(e, OWN, 'en')).toBe('pt');
  });

  test('with two own domains', () => {
    const e = eventKit([{ name: 'Bruno Lima', email: 'mailto:bruno@example.net' }]);
    expect(meetingReach(e, ['example.com', 'example.net'])).toBe('internal');
    expect(meetingReach(e, OWN)).toBe('external');
  });

  test('a room booked through Outlook is no attendee (calendar/event.ts leaves resources out)', () => {
    const e = graph([
      { name: 'Bruno Lima', address: 'bruno@example.com' },
      { name: 'Sala 3', address: 'sala3@rooms.example.org', type: 'resource' },
    ]);
    expect(meetingReach(e, OWN)).toBe('internal');
  });
});

describe('unknown, never internal, when it cannot be told', () => {
  test('no own domains set: whoever is invited', () => {
    const e = graph([{ name: 'Bruno Lima', address: 'bruno@example.com' }]);
    expect(meetingReach(e, [])).toBe('unknown');
    expect(languageFor(e, [], 'en')).toBe('en');
    // Values that are not domains count as none.
    expect(meetingReach(e, ['*.example.com', 'EXAMPLE.COM', 42])).toBe('unknown');
  });

  test('the attendees are not known: a feed without attendee lines, a list Outlook hides', () => {
    const ics = normalizeIcsEvent(
      { uid: 'I-reach', start: '2026-11-27T15:00:00Z', end: '2026-11-27T16:00:00Z', title: 'Planning' },
      'feed',
    );
    expect(ics.attendeesKnown).toBe(false);
    expect(meetingReach(ics, OWN)).toBe('unknown');
    const hidden = graph([{ name: 'Bruno Lima', address: 'bruno@example.com' }], { hideAttendees: true });
    expect(hidden.attendeesKnown).toBe(false);
    expect(meetingReach(hidden, OWN)).toBe('unknown');
    expect(languageFor(hidden, OWN, 'auto')).toBe('auto');
  });

  test('someone without an address that can be read for sure', () => {
    const named = eventKit([{ name: 'Bruno Lima' }]);
    expect(named.attendeesKnown).toBe(true);
    expect(meetingReach(named, OWN)).toBe('unknown');
    const odd = graph([{ name: 'Bruno Lima', address: 'bruno@example.com, carla@example.com' }]);
    expect(meetingReach(odd, OWN)).toBe('unknown');
  });

  test('a copy of a merged meeting that does not know its attendees', () => {
    const known = graph([{ name: 'Bruno Lima', address: 'bruno@example.com' }]);
    const feed = normalizeIcsEvent(
      { uid: 'U-reach', start: '2026-11-27T15:00:00Z', end: '2026-11-27T16:00:00Z', title: 'Planning' },
      'feed',
    );
    const [merged] = mergeEvents([[known], [feed]]);
    expect(merged?.copies?.length).toBeGreaterThan(0);
    expect(meetingReach(merged, OWN)).toBe('unknown');
  });

  test('no meeting at all: a recording made by hand, or a video', () => {
    expect(meetingReach(undefined, OWN)).toBe('unknown');
    expect(languageFor(undefined, OWN, 'pt')).toBe('pt');
    expect(languageFor(undefined, OWN, undefined)).toBe('auto');
    expect(languageFor(undefined, OWN, 'fr')).toBe('auto');
  });
});

describe('own domains that people of many companies share are left out, and it fails closed', () => {
  test.each([
    ['com.br', 'bruno@example.com.br', 'ana@other.com.br'],
    ['co.uk', 'bruno@example.co.uk', 'ana@other.co.uk'],
    ['gmail.com', 'bruno@gmail.com', 'ana@gmail.com'],
    ['uol.com.br', 'bruno@uol.com.br', 'ana@uol.com.br'],
  ])('with only %s set, nobody is inside', (shared, attendee, organizer) => {
    const e = graph([{ name: 'Bruno Lima', address: attendee }], {
      organizer: { emailAddress: { name: 'Ana Souza', address: organizer } },
    });
    expect(e.attendeesKnown).toBe(true);
    expect(meetingReach(e, [shared])).toBe('unknown');
    expect(languageFor(e, [shared], 'auto')).toBe('auto');
  });
  test('beside a real own domain, such an entry does not make anyone inside', () => {
    const e = graph([{ name: 'Carla Dias', address: 'carla@example.com.br' }]);
    expect(meetingReach(e, ['example.com', 'com.br'])).toBe('external');
    const own = graph([{ name: 'Bruno Lima', address: 'bruno@example.com.br' }], {
      organizer: { emailAddress: { name: 'Ana Souza', address: 'ana@example.com.br' } },
    });
    expect(meetingReach(own, ['example.com.br'])).toBe('internal');
  });
});

describe('addresses that only look like an own one', () => {
  test('a look-alike letter, a domain that ends in another one, a hyphen before it: outside', () => {
    for (const address of ['davi@ex\u0430mple.com', 'davi@example.com.evil.org', 'davi@evil-example.com'])
      expect(meetingReach(graph([{ name: 'Davi Reis', address }]), OWN), address).toBe('external');
  });
  test('a dot at the end of the address cannot be read for sure: unknown', () => {
    expect(meetingReach(graph([{ name: 'Bruno Lima', address: 'bruno@example.com.' }]), OWN)).toBe('unknown');
  });
});
