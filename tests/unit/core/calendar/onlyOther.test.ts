import { expect, test } from 'vitest';
import {
  normalizeEventKitEvent,
  normalizeGoogleEvent,
  normalizeGraphEvent,
  normalizeIcsEvent,
  type RawEventKitEvent,
  type RawGoogleEvent,
  type RawGraphEvent,
  type RawIcsEvent,
} from '../../../../src/core/calendar/event.ts';
import { mergeEvents } from '../../../../src/core/calendar/merge.ts';
import { onlyOther } from '../../../../src/core/calendar/onlyOther.ts';

// Every event here is what a provider's own reader makes of a raw answer: the owner's answer and the list of
// guests are the reader's, not written by hand to fit the rule. The owner is Bia Lima.

const ANA = { name: 'Ana Souza', email: 'ana@example.com' };
const BIA = { name: 'Bia Lima', email: 'bia@example.com' };
const RUI = { name: 'Rui Lima', email: 'rui@example.com' };
const UID = 'one-to-one@example.com';

const eventKit = (over: Partial<RawEventKitEvent> = {}): RawEventKitEvent => ({
  externalId: UID,
  isRecurring: false,
  occurrenceStart: '2026-12-02T15:00:00-03:00',
  title: 'Ana / Bia',
  start: '2026-12-02T15:00:00-03:00',
  end: '2026-12-02T15:30:00-03:00',
  isAllDay: false,
  status: 'confirmed',
  myStatus: 'accepted',
  iAmOrganizer: false,
  organizer: ANA,
  attendees: [ANA, BIA],
  calendarId: 'cal-1',
  calendarName: 'Work',
  ...over,
});
const google = (over: Partial<RawGoogleEvent> = {}): RawGoogleEvent => ({
  id: 'abc123',
  iCalUID: UID,
  status: 'confirmed',
  summary: 'Ana / Bia',
  start: { dateTime: '2026-12-02T15:00:00-03:00', timeZone: 'America/Sao_Paulo' },
  end: { dateTime: '2026-12-02T15:30:00-03:00', timeZone: 'America/Sao_Paulo' },
  organizer: { email: ANA.email, displayName: ANA.name },
  attendees: [
    { email: ANA.email, displayName: ANA.name, organizer: true, responseStatus: 'accepted' },
    { email: BIA.email, displayName: BIA.name, self: true, responseStatus: 'needsAction' },
  ],
  eventType: 'default',
  ...over,
});
const graph = (over: Partial<RawGraphEvent> = {}): RawGraphEvent => ({
  id: 'AAMk1',
  iCalUId: UID,
  type: 'singleInstance',
  subject: 'Ana / Bia',
  start: { dateTime: '2026-12-02T15:00:00.0000000', timeZone: 'E. South America Standard Time' },
  end: { dateTime: '2026-12-02T15:30:00.0000000', timeZone: 'E. South America Standard Time' },
  isAllDay: false,
  isCancelled: false,
  isOrganizer: false,
  responseStatus: { response: 'accepted' },
  organizer: { emailAddress: { name: ANA.name, address: ANA.email } },
  attendees: [{ type: 'required', emailAddress: { name: BIA.name, address: BIA.email } }],
  ...over,
});
const ics = (over: Partial<RawIcsEvent> = {}): RawIcsEvent => ({
  uid: UID,
  title: 'Ana / Bia',
  start: '2026-12-02T15:00:00-03:00',
  end: '2026-12-02T15:30:00-03:00',
  partstat: 'ACCEPTED',
  organizer: ANA,
  attendees: [ANA, BIA],
  ...over,
});

test('a guest of a meeting of two has the organizer as the other one', () => {
  expect(onlyOther(normalizeEventKitEvent(eventKit()))).toBe('Ana Souza');
  expect(onlyOther(normalizeGoogleEvent(google()))).toBe('Ana Souza');
});

test('also when the organizer is not among the guests listed, or the owner has not answered', () => {
  expect(onlyOther(normalizeEventKitEvent(eventKit({ attendees: [BIA], myStatus: 'pending' })))).toBe(
    'Ana Souza',
  );
});

test('the owner who organizes a meeting of two has the one guest as the other one', () => {
  const mine = { iAmOrganizer: true, organizer: BIA, myStatus: null };
  expect(onlyOther(normalizeEventKitEvent(eventKit({ ...mine, attendees: [BIA, ANA] })))).toBe('Ana Souza');
  expect(onlyOther(normalizeEventKitEvent(eventKit({ ...mine, attendees: [ANA] })))).toBe('Ana Souza');
  expect(
    onlyOther(
      normalizeGraphEvent(
        graph({
          isOrganizer: true,
          responseStatus: { response: 'organizer' },
          organizer: { emailAddress: { name: BIA.name, address: BIA.email } },
          attendees: [{ type: 'required', emailAddress: { name: ANA.name, address: ANA.email } }],
        }),
      ),
    ),
  ).toBe('Ana Souza');
  expect(
    onlyOther(
      normalizeGoogleEvent(
        google({
          organizer: { email: BIA.email, displayName: BIA.name, self: true },
          attendees: [
            {
              email: BIA.email,
              displayName: BIA.name,
              self: true,
              organizer: true,
              responseStatus: 'accepted',
            },
            { email: ANA.email, displayName: ANA.name, responseStatus: 'needsAction' },
          ],
        }),
      ),
    ),
  ).toBe('Ana Souza');
});

test('a room on the invite is nobody', () => {
  expect(
    onlyOther(
      normalizeGoogleEvent(
        google({
          attendees: [
            ...(google().attendees ?? []),
            { email: 'room-4@resource.calendar.google.com', displayName: 'Room 4', resource: true },
          ],
        }),
      ),
    ),
  ).toBe('Ana Souza');
});

test('three people are not one other', () => {
  expect(onlyOther(normalizeEventKitEvent(eventKit({ attendees: [ANA, BIA, RUI] })))).toBeUndefined();
  expect(
    onlyOther(
      normalizeEventKitEvent(
        eventKit({ iAmOrganizer: true, organizer: BIA, myStatus: null, attendees: [BIA, ANA, RUI] }),
      ),
    ),
  ).toBeUndefined();
});

test('nobody else on it, or no organizer, is no other', () => {
  expect(
    onlyOther(
      normalizeEventKitEvent(
        eventKit({ iAmOrganizer: true, organizer: BIA, myStatus: null, attendees: [BIA] }),
      ),
    ),
  ).toBeUndefined();
  expect(
    onlyOther(normalizeEventKitEvent(eventKit({ organizer: null, attendees: [ANA, BIA] }))),
  ).toBeUndefined();
});

test('a list that is not whole gives no name', () => {
  expect(onlyOther(normalizeEventKitEvent(eventKit({ attendees: null })))).toBeUndefined();
  // One entry that cannot be read: there may be a third.
  expect(onlyOther(normalizeEventKitEvent(eventKit({ attendees: [ANA, BIA, {}] })))).toBeUndefined();
});

test('an owner who is not found among the guests gives no name: the two listed may both be others', () => {
  // EventKit has no entry of the owner, so no answer; Google the same.
  expect(
    onlyOther(normalizeEventKitEvent(eventKit({ myStatus: null, attendees: [ANA, RUI] }))),
  ).toBeUndefined();
  expect(
    onlyOther(
      normalizeGoogleEvent(
        google({
          attendees: [
            { email: ANA.email, displayName: ANA.name, organizer: true, responseStatus: 'accepted' },
            { email: RUI.email, displayName: RUI.name, responseStatus: 'accepted' },
          ],
        }),
      ),
    ),
  ).toBeUndefined();
});

test('a guest by Graph has no name to give: its answer is there also for an invite through a group', () => {
  const event = normalizeGraphEvent(graph());
  expect(event).toMatchObject({ myResponse: 'accepted', attendeesKnown: true, organizer: ANA });
  expect(onlyOther(event)).toBeUndefined();
});

test('a feed has no name to give: it does not say whether its organizer is the owner', () => {
  const event = normalizeIcsEvent(ics(), 'feed');
  expect(event).toMatchObject({ myResponse: 'accepted', attendeesKnown: true, organizer: ANA });
  expect(onlyOther(event)).toBeUndefined();
  // The owner's own meeting reads the same in a feed, and there the organizer is the owner.
  expect(onlyOther(normalizeIcsEvent(ics({ organizer: BIA }), 'feed'))).toBeUndefined();
});

test('a guest of an event put together from two calendars gives no name: the answer may be the other copy’s', () => {
  // EventKit does not find the owner in its list; the Graph copy has an answer, which the merged event takes.
  const kit = normalizeEventKitEvent(eventKit({ myStatus: null, attendees: [ANA, RUI] }));
  const [merged] = mergeEvents([[kit], [normalizeGraphEvent(graph())]]);
  expect(merged).toMatchObject({ providerId: 'eventkit', myResponse: 'accepted' });
  expect(merged?.copies).toHaveLength(1);
  expect(onlyOther(merged)).toBeUndefined();
});

test('an organizer by another copy is still the owner', () => {
  const kit = normalizeEventKitEvent(eventKit({ myStatus: null, organizer: BIA, attendees: [BIA, ANA] }));
  expect(kit.myResponse).toBe('unknown');
  const other = normalizeGraphEvent(
    graph({
      isOrganizer: true,
      organizer: { emailAddress: { name: BIA.name, address: BIA.email } },
      attendees: [{ type: 'required', emailAddress: { name: ANA.name, address: ANA.email } }],
    }),
  );
  const [merged] = mergeEvents([[kit], [other]]);
  expect(merged).toMatchObject({ providerId: 'eventkit', myResponse: 'organizer' });
  expect(onlyOther(merged)).toBe('Ana Souza');
});

test('people are told apart by address, and by name where one has none', () => {
  // The organizer is listed again with the address in other letters: still one person.
  expect(
    onlyOther(
      normalizeEventKitEvent(eventKit({ attendees: [{ name: 'Ana S.', email: 'ANA@example.com' }, BIA] })),
    ),
  ).toBe('Ana Souza');
  // Without an address the name is what there is.
  expect(
    onlyOther(
      normalizeEventKitEvent(
        eventKit({ organizer: { name: 'Ana Souza' }, attendees: [{ name: 'ana souza' }, BIA] }),
      ),
    ),
  ).toBe('Ana Souza');
  // One by name only and one by address only cannot be compared: three, so none.
  expect(
    onlyOther(
      normalizeEventKitEvent(
        eventKit({ organizer: { name: 'Ana Souza' }, attendees: [{ email: ANA.email }, BIA] }),
      ),
    ),
  ).toBeUndefined();
});

test('an address is not a name, and a name is given on one line', () => {
  expect(
    onlyOther(normalizeEventKitEvent(eventKit({ organizer: { email: ANA.email }, attendees: [BIA] }))),
  ).toBeUndefined();
  expect(
    onlyOther(
      normalizeEventKitEvent(
        eventKit({ organizer: { name: ANA.email, email: ANA.email }, attendees: [BIA] }),
      ),
    ),
  ).toBeUndefined();
  expect(
    onlyOther(
      normalizeEventKitEvent(
        eventKit({ organizer: { name: ' Ana \n Souza ', email: ANA.email }, attendees: [BIA] }),
      ),
    ),
  ).toBe('Ana Souza');
});

test('a guest that is a group address is nobody in particular: no name', () => {
  const TEAM = { name: 'Team', email: 'team@example.com' };
  // The owner organizes it and invited one list: the helper says that a guest is a group.
  const mine = { iAmOrganizer: true, organizer: BIA, myStatus: null };
  const listed = normalizeEventKitEvent(eventKit({ ...mine, attendees: [BIA, TEAM], groupGuest: true }));
  expect(listed).toMatchObject({ groupGuest: true, attendeesKnown: true, attendees: [BIA, TEAM] });
  expect(onlyOther(listed)).toBeUndefined();
  // The same event without the word of the helper reads as a meeting of two, as it did.
  const plain = normalizeEventKitEvent(eventKit({ ...mine, attendees: [BIA, TEAM] }));
  expect(plain).not.toHaveProperty('groupGuest');
  expect(onlyOther(plain)).toBe('Team');
  // As a guest of an organizer who also invited a list.
  expect(onlyOther(normalizeEventKitEvent(eventKit({ attendees: [BIA], groupGuest: true })))).toBeUndefined();
  // Only true is the word: anything else is no group.
  for (const groupGuest of [false, 'true', 1, null] as unknown as boolean[])
    expect(onlyOther(normalizeEventKitEvent(eventKit({ groupGuest })))).toBe('Ana Souza');
});

test('a group in any copy of an event holds for the event that is put together', () => {
  // The copy that is kept does not say it (a Graph copy is preferred or not: either way the group is known).
  const mine = { iAmOrganizer: true, organizer: BIA, myStatus: null };
  const kit = normalizeEventKitEvent(eventKit({ ...mine, attendees: [BIA, ANA], groupGuest: true }));
  const other = normalizeGraphEvent(
    graph({
      isOrganizer: true,
      responseStatus: { response: 'organizer' },
      organizer: { emailAddress: { name: BIA.name, address: BIA.email } },
      attendees: [{ type: 'required', emailAddress: { name: ANA.name, address: ANA.email } }],
    }),
  );
  expect(onlyOther(other)).toBe('Ana Souza');
  for (const order of [
    [[kit], [other]],
    [[other], [kit]],
  ]) {
    const [merged] = mergeEvents(order);
    expect(merged?.copies).toHaveLength(1);
    expect(merged).toMatchObject({ groupGuest: true, myResponse: 'organizer' });
    expect(onlyOther(merged)).toBeUndefined();
  }
  // Also when the copy that says so is not the one that is kept: the other has the link of the call.
  const linked = normalizeGraphEvent(
    graph({
      isOrganizer: true,
      responseStatus: { response: 'organizer' },
      organizer: { emailAddress: { name: BIA.name, address: BIA.email } },
      attendees: [{ type: 'required', emailAddress: { name: ANA.name, address: ANA.email } }],
      onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0' },
    }),
  );
  const [second] = mergeEvents([[kit], [linked]]);
  expect(second).toMatchObject({ providerId: 'graph', groupGuest: true });
  expect(onlyOther(second)).toBeUndefined();
  // Without a group nothing is added to an event that is put together.
  const [none] = mergeEvents([
    [normalizeEventKitEvent(eventKit({ ...mine, attendees: [BIA, ANA] }))],
    [other],
  ]);
  expect(none).not.toHaveProperty('groupGuest');
  expect(onlyOther(none)).toBe('Ana Souza');
});

test('no event, no name', () => {
  expect(onlyOther(undefined)).toBeUndefined();
});
