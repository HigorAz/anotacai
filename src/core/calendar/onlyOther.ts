import type { CalendarEvent, Person } from '../../shared/types.ts';

// The one person a meeting is with, when its invite lists the owner and exactly one other: in such a meeting
// every voice of the other side is that person (transcript/speakerFlow.ts), however many the split made of it.
// A name only when the event itself proves who the other one is; in every doubt none, and the voices stay as
// they are told apart.
//
// Not proven by an invite: who really speaks. Two people in one room, or somebody the invite was passed on to,
// read as the one that is listed, until the owner names a voice. A guest that is a group address (a
// distribution list) is nobody in particular: EventKit says that it is one (groupGuest), and there is then no
// name. The other providers do not say it, and from those a list of one group still reads as one person.

type Invite = Pick<
  CalendarEvent,
  'providerId' | 'myResponse' | 'organizer' | 'attendees' | 'attendeesKnown' | 'copies' | 'groupGuest'
>;

/** The providers whose answer for the owner is read from the owner's own entry in the list of guests. */
const OWN_ENTRY: ReadonlySet<CalendarEvent['providerId']> = new Set(['eventkit', 'google']);

const clean = (text: string | undefined): string => text?.trim().toLowerCase() ?? '';

/** The same person: by address when both have one, else by name. Two that cannot be compared are two. */
function same(a: Person, b: Person): boolean {
  if (clean(a.email) !== '' && clean(b.email) !== '') return clean(a.email) === clean(b.email);
  return clean(a.name) !== '' && clean(a.name) === clean(b.name);
}

/** Its name, when it has one that is not an address: an address is nobody's name in a transcript. */
function named(person: Person): string | undefined {
  const name = person.name?.replace(/\s+/g, ' ').trim() ?? '';
  return name === '' || name.includes('@') ? undefined : name;
}

/**
 * The name of the only person the event lists beside the owner, or undefined.
 *
 * The owner organizes it: the organizer is the owner, whoever says so (a copy of another provider may), and the
 * other is the one guest who is not the organizer.
 *
 * The owner is a guest: the other is the organizer, as long as the event shows that the owner is one of the two
 * listed. That is so where the answer was read from the owner's own entry in the list (EventKit, Google) and no
 * other copy was put into the event, whose answer may be the one it has. Graph gives the owner's answer also to
 * an invite that reached them through a group, and a feed does not say whether its organizer is the owner: from
 * those, a guest has no name to give.
 */
export function onlyOther(event: Invite | undefined): string | undefined {
  if (event?.attendeesKnown !== true || event.groupGuest === true) return undefined;
  const { organizer } = event;
  const people: Person[] = [];
  for (const p of [...(organizer ? [organizer] : []), ...event.attendees])
    if (!people.some((q) => same(p, q))) people.push(p);
  if (people.length !== 2 || !organizer) return undefined;
  if (event.myResponse === 'organizer') {
    const other = people.find((p) => !same(p, organizer));
    return other && named(other);
  }
  if (event.myResponse === 'unknown') return undefined;
  if (!OWN_ENTRY.has(event.providerId) || event.copies !== undefined) return undefined;
  return named(organizer);
}
