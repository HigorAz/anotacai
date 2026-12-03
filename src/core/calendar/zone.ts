import { WINDOWS_ZONES } from './windowsZones.ts';

const byLowerName = new Map([...WINDOWS_ZONES].map(([name, zone]) => [name.toLowerCase(), zone]));
byLowerName.set('tzone://microsoft/utc', 'Etc/UTC');
// Obsolete Windows names that CLDR no longer lists but old events still carry.
byLowerName.set('kamchatka standard time', 'Asia/Kamchatka');
byLowerName.set('mid-atlantic standard time', 'Etc/GMT+2');

// Names come from strangers, and a formatter is large: one per name in any capitals, and not many.
const MAX_FORMATTERS = 200;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  const key = zone.replace(/[A-Z]+/g, (s) => s.toLowerCase()); // only ASCII: no other letter makes a zone name
  let found = formatters.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
    const [oldest] = formatters.keys();
    if (formatters.size >= MAX_FORMATTERS && oldest !== undefined) formatters.delete(oldest);
    formatters.set(key, found);
  }
  return found;
}

/** For tests: how many formatters are held. */
export const heldFormatters = () => formatters.size;

/** The IANA zone for a Windows or IANA name, or undefined when the name is unknown. */
export function resolveZone(name: string): string | undefined {
  const zone = byLowerName.get(name.toLowerCase()) ?? name;
  try {
    formatter(zone);
    return zone;
  } catch {
    return undefined;
  }
}

/** Minutes east of UTC in an IANA zone at an instant. */
function offsetAt(ms: number, zone: string): number {
  const name = formatter(zone)
    .formatToParts(ms)
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /([+-])(\d{2}):(\d{2})/.exec(name ?? '');
  if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

function isoWithOffset(ms: number, offset: number): string {
  const local = new Date(ms + offset * 60_000).toISOString().slice(0, 19);
  const abs = Math.abs(offset);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${local}${offset < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** An instant as ISO 8601 with the same offset as another time. */
export function isoLike(ms: number, sample: string): string {
  const m = /([+-])(\d{2}):(\d{2})$/.exec(sample);
  const minutes = m ? Number(m[2]) * 60 + Number(m[3]) : 0;
  return isoWithOffset(ms, m?.[1] === '-' ? -minutes : minutes);
}

/** An instant as ISO 8601 with the offset an IANA zone has at that instant. */
export function isoInZone(ms: number, zone: string): string {
  return isoWithOffset(ms, offsetAt(ms, zone));
}

/**
 * A wall-clock time (`2026-11-24T15:00:00`) in an IANA zone as ISO 8601 with offset.
 * A time that happens twice means the first one. A time skipped by a clock change moves
 * forward by the size of the jump, as RFC 5545 asks.
 */
export function localToIso(local: string, zone: string): string {
  const asUtc = Date.parse(`${local}Z`);
  const before = offsetAt(asUtc - 86_400_000, zone);
  const after = offsetAt(asUtc + 86_400_000, zone);
  const first = [before, after]
    .map((offset) => asUtc - offset * 60_000)
    .filter((ms) => ms + offsetAt(ms, zone) * 60_000 === asUtc)
    .sort((a, b) => a - b)[0];
  return isoInZone(first ?? asUtc - before * 60_000, zone);
}

/** `2026-11-30` plus one day is `2026-12-01`. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** A real date in the years 1900 to 9998, so that a day or an offset more still has a four digit year. */
export function isDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text < '1900' || text >= '9999') return false;
  const ms = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(text); // rejects 31 February
}

const ISO =
  /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?(?:Z|([+-]\d{2}):?(\d{2}))$/;

/** The same time as `YYYY-MM-DDTHH:MM:SS+HH:MM`, keeping its offset, or undefined if it is not valid. */
export function canonicalIso(text: string): string | undefined {
  const m = ISO.exec(text);
  if (!m?.[1] || !isDate(m[1])) return undefined;
  const iso = `${m[1]}T${m[2]}:${m[3] ?? '00'}${m[4] ? `${m[4]}:${m[5]}` : '+00:00'}`;
  return Number.isNaN(Date.parse(iso)) ? undefined : iso;
}
