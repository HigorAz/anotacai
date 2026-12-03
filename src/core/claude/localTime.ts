import { isoInZone, localToIso, resolveZone } from '../calendar/zone.ts';

/** The IANA name of a zone. Throws RangeError for one nobody knows. */
export function knownZone(zone: string): string {
  const known = resolveZone(zone);
  if (known === undefined) throw new RangeError('The time zone is not known.');
  return known;
}

/** A time of a meeting as `2026-11-24T15:00:00-03:00` in a known zone. */
export const inZone = (iso: string, zone: string): string => isoInZone(Date.parse(iso), zone);

/** When an event starts, in a known zone. One that takes all day keeps its date, whatever the zone. */
export const eventStart = (ev: { start: string; isAllDay: boolean }, zone: string): string =>
  ev.isAllDay ? localToIso(ev.start.slice(0, 19), zone) : inZone(ev.start, zone);
