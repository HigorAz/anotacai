import { Scrubber } from './scrubber.ts';

const DAY = String.raw`\d{4}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])`;
const STAMP = String.raw`${DAY}(?:T(?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d|60)Z?)?`;
const SPAN = String.raw`[+-]?P(?:\d{1,3}W|(?:\d{1,3}D)?(?:T(?:\d{1,3}H)?(?:\d{1,3}M)?(?:\d{1,3}S)?)?)`;
const OFFSET = String.raw`[+-](?:0\d|1[0-4])[0-5]\d(?:[0-5]\d)?`;
const NUMBERS = String.raw`[+-]?\d{1,3}(?:,[+-]?\d{1,3})*`;
const WEEKDAY = String.raw`(?:[+-]?\d{1,2})?(?:SU|MO|TU|WE|TH|FR|SA)`;
const RULE_PART = new RegExp(
  `^(?:${[
    'FREQ=(?:SECONDLY|MINUTELY|HOURLY|DAILY|WEEKLY|MONTHLY|YEARLY)',
    `UNTIL=${STAMP}`,
    String.raw`(?:COUNT|INTERVAL)=\d{1,4}`,
    `BY(?:SECOND|MINUTE|HOUR|MONTHDAY|YEARDAY|WEEKNO|MONTH|SETPOS)=${NUMBERS}`,
    `BYDAY=${WEEKDAY}(?:,${WEEKDAY})*`,
    'WKST=(?:SU|MO|TU|WE|TH|FR|SA)',
  ].join('|')})$`,
);
// A longer number may be anything, but a line without one would change what a feed means.
const MAX_NUMBER = 9999;
const capped = (digits: string) => (digits.length > 4 ? String(MAX_NUMBER) : digits);
const DATES = `${STAMP}(?:/(?:${STAMP}|${SPAN}))?`;

const COMPONENT = 'VCALENDAR|VEVENT|VTIMEZONE|STANDARD|DAYLIGHT|VALARM';
// What a kept property may hold, in upper case. A value that does not fit drops its line.
const VALUES = new Map<string, RegExp>(
  Object.entries({
    BEGIN: COMPONENT,
    END: COMPONENT,
    VERSION: String.raw`[12]\.0`,
    METHOD: 'PUBLISH|REQUEST|REPLY|ADD|CANCEL|REFRESH|COUNTER|DECLINECOUNTER',
    CALSCALE: 'GREGORIAN',
    DTSTART: STAMP,
    DTEND: STAMP,
    DTSTAMP: STAMP,
    CREATED: STAMP,
    'LAST-MODIFIED': STAMP,
    'RECURRENCE-ID': STAMP,
    EXDATE: `${STAMP}(?:,${STAMP})*`,
    RDATE: `${DATES}(?:,${DATES})*`,
    DURATION: SPAN,
    STATUS: 'TENTATIVE|CONFIRMED|CANCELLED',
    TRANSP: 'OPAQUE|TRANSPARENT',
    CLASS: 'PUBLIC|PRIVATE|CONFIDENTIAL',
    PRIORITY: String.raw`\d`,
    TZOFFSETFROM: OFFSET,
    TZOFFSETTO: OFFSET,
    'X-MICROSOFT-CDO-ALLDAYEVENT': 'TRUE|FALSE',
    'X-MICROSOFT-CDO-BUSYSTATUS': 'FREE|TENTATIVE|BUSY|OOF|WORKINGELSEWHERE',
  }).map(([k, v]) => [k, new RegExp(`^(?:${v})$`)]),
);
const ZONE_VALUES = new Set(['TZID', 'X-WR-TIMEZONE']);
const PERSON_VALUES = new Set(['ORGANIZER', 'ATTENDEE']);
const TEXT_VALUES = new Set([
  'SUMMARY',
  'DESCRIPTION',
  'LOCATION',
  'URL',
  'X-GOOGLE-CONFERENCE',
  'X-MICROSOFT-SKYPETEAMSMEETINGURL',
]);
// Properties that say when, the only ones that may carry a zone.
const WHEN = new Set(['DTSTART', 'DTEND', 'RECURRENCE-ID', 'EXDATE', 'RDATE']);
const WHEN_PARAM = /^(?:VALUE=(?:DATE|DATE-TIME|PERIOD)|RANGE=THISANDFUTURE)$/;
const PERSON_PARAM = new RegExp(
  `^(?:${[
    'PARTSTAT=(?:NEEDS-ACTION|ACCEPTED|DECLINED|TENTATIVE|DELEGATED)',
    'ROLE=(?:CHAIR|REQ-PARTICIPANT|OPT-PARTICIPANT|NON-PARTICIPANT)',
    'CUTYPE=(?:INDIVIDUAL|GROUP|RESOURCE|ROOM|UNKNOWN)',
    'RSVP=(?:TRUE|FALSE)',
  ].join('|')})$`,
);

// Splits on a separator that sits outside double quotes.
function splitOutsideQuotes(s: string, sep: string): string[] {
  const parts = [''];
  let quoted = false;
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    if (ch === sep && !quoted) parts.push('');
    else parts[parts.length - 1] += ch;
  }
  return parts;
}

function whenParams(s: Scrubber, params: string[]): string[] {
  return params.flatMap((p) => {
    const zone = /^TZID="?([^"]+)"?$/i.exec(p)?.[1];
    if (zone !== undefined) return [`TZID=${s.zone(zone)}`];
    return WHEN_PARAM.test(p.toUpperCase()) ? [p.toUpperCase()] : [];
  });
}

// The parts of a rule that are known. Without one it is not a series any more, so that is an error.
function scrubRule(rule: string): string {
  const given = rule.toUpperCase().split(';');
  const kept = given
    .map((part) => part.replace(/^((?:COUNT|INTERVAL)=)(\d+)$/, (_, name, digits) => name + capped(digits)))
    .filter((part) => RULE_PART.test(part));
  const lost = (part: string) => part.startsWith('FREQ=') && !kept.includes(part);
  if (kept.length === 0 || given.some(lost)) throw new Error('a rule has no known frequency');
  return kept.join(';');
}

// Writes the line again from the parts that are known to be safe, or returns nothing.
function scrubLine(s: Scrubber, line: string): string | undefined {
  const [head = '', ...rest] = splitOutsideQuotes(line, ':');
  const value = rest.join(':');
  const [rawName = '', ...params] = splitOutsideQuotes(head, ';');
  const name = rawName.toUpperCase();

  const pattern = VALUES.get(name);
  if (pattern) {
    const upper = value.toUpperCase();
    if (!pattern.test(upper)) return undefined;
    return `${[name, ...(WHEN.has(name) ? whenParams(s, params) : [])].join(';')}:${upper}`;
  }
  if (name === 'RRULE') return `RRULE:${scrubRule(value)}`;
  if (name === 'SEQUENCE') return /^\d+$/.test(value) ? `SEQUENCE:${capped(value)}` : undefined;
  if (ZONE_VALUES.has(name)) return `${name}:${s.zone(value.replace(/\\([\\,;])/g, '$1'))}`;
  if (name === 'UID') return `UID:${s.uid(value)}`;
  if (PERSON_VALUES.has(name)) {
    const address = value.replace(/^mailto:/i, '');
    if (address === '') return undefined;
    const p = s.person(address);
    const kept = params.map((x) => x.toUpperCase()).filter((x) => PERSON_PARAM.test(x));
    return `${[name, ...kept, `CN=${p.name}`].join(';')}:mailto:${p.address}`;
  }
  if (TEXT_VALUES.has(name)) return `${name}:${s.text(value)}`;
  return undefined;
}

export function scrubIcs(text: string): string {
  const s = new Scrubber();
  return text
    .replace(/(?:\r\n|\n|\r)[ \t]/g, '')
    .split(/\r\n|\n|\r/)
    .flatMap((line) => scrubLine(s, line) ?? [])
    .map((line) => `${line}\r\n`)
    .join('');
}
