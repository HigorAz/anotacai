import type { CalendarEvent, Person } from '../../shared/types.ts';
import { isOwnDomain } from '../settings/ownDomains.ts';
import { isOnlyAt, readPerson, ruleDomain, type Wanted } from './address.ts';

// Whether a meeting is among the owner's own people (internal) or has someone from outside (external), by the
// mail domains of its invite and the owner's own domains (settings/ownDomains.ts). Pure, for the language of a
// recording (recording/language.ts) and for a rule about attendees outside those domains.
//
// It fails closed on internal, which is the one answer that would let something through:
// - external: someone on the invite (an attendee or the organizer, in any copy of a merged meeting) has an
//   address that is only an address (address.ts `only`) and is in none of the own domains or under them;
// - internal: every copy says its list is whole (attendeesKnown), there is at least one person, and every one
//   of them has such an address in an own domain or under one;
// - unknown: anything else. No own domains, no meeting, a list that is not known to be whole, a person whose
//   address cannot be read for sure, or nobody at all.

export type Reach = 'internal' | 'external' | 'unknown';

type Copy = { attendees?: unknown; attendeesKnown?: unknown; organizer?: unknown };

function copiesOf(event: CalendarEvent): Copy[] {
  const others: unknown = event.copies;
  return [event, ...(Array.isArray(others) ? (others as Copy[]) : [])];
}

function peopleOf(copy: Copy): (Person | undefined)[] {
  const list = Array.isArray(copy.attendees) ? (copy.attendees as unknown[]) : [];
  const all = copy.organizer === undefined ? list : [...list, copy.organizer];
  return all.map((p) => (typeof p === 'object' && p !== null ? (p as Person) : undefined));
}

/** The own domains as rules compare them; a value that is not a domain is left out. */
function wanted(ownDomains: readonly unknown[]): Wanted[] {
  return ownDomains.flatMap((d) => {
    const w = typeof d === 'string' && isOwnDomain(d) ? ruleDomain(d) : undefined;
    return w ? [w] : [];
  });
}

export function meetingReach(event: CalendarEvent | undefined, ownDomains: readonly unknown[]): Reach {
  const own = wanted(Array.isArray(ownDomains) ? ownDomains : []);
  if (!event || own.length === 0) return 'unknown';
  let whole = true;
  let inside = true;
  let anyone = false;
  for (const copy of copiesOf(event)) {
    if (copy.attendeesKnown !== true || !Array.isArray(copy.attendees)) whole = false;
    for (const person of peopleOf(copy)) {
      anyone = true;
      const read = readPerson(typeof person?.email === 'string' ? person.email : undefined);
      if (read.only === undefined) {
        inside = false;
        continue;
      }
      if (!own.some((domain) => isOnlyAt(read, domain))) return 'external';
    }
  }
  return whole && anyone && inside ? 'internal' : 'unknown';
}
