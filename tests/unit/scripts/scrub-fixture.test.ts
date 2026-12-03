import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { scrubIcs, scrubJson } from '../../../scripts/scrub-fixture.ts';

const graph = {
  value: [
    {
      id: 'AAMkAGI2TG93AAA=',
      iCalUId: '040000008200E00074C5B7101A82E008',
      subject: 'Contract renewal with Big Customer',
      bodyPreview: 'Hi Ana, dial +55 11 99999-0000',
      body: { contentType: 'html', content: '<p>Secret plan for Ana Souza</p>' },
      start: { dateTime: '2026-11-24T15:00:00.0000000', timeZone: 'E. South America Standard Time' },
      end: { dateTime: '2026-11-24T15:30:00.0000000', timeZone: 'E. South America Standard Time' },
      isAllDay: false,
      isCancelled: false,
      isOnlineMeeting: true,
      reminderMinutesBeforeStart: 15,
      type: 'occurrence',
      responseStatus: { response: 'accepted', time: '2026-11-20T10:00:00.1234567Z' },
      location: { displayName: 'Room 4, HQ', coordinates: { latitude: -23.56141, longitude: -46.65588 } },
      recurrence: {
        pattern: { type: 'weekly', interval: 1, daysOfWeek: ['tuesday'], firstDayOfWeek: 'sunday' },
        range: { type: 'noEnd', startDate: '2026-11-24', numberOfOccurrences: 0 },
      },
      organizer: { emailAddress: { name: 'Ana Souza', address: 'ana@bigcustomer.com' } },
      attendees: [
        { type: 'required', emailAddress: { name: 'Ana Souza', address: 'ana@bigcustomer.com' } },
        { type: 'optional', emailAddress: { name: 'Bob Lee', address: 'bob@vendor.io' } },
      ],
      onlineMeeting: {
        joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_Zm9v%40thread.v2/0',
        conferenceId: 987654321,
      },
      unexpectedNewField: 'free text nobody planned for',
    },
  ],
};

const scrubbed = {
  value: [
    {
      id: 'id-1',
      iCalUId: 'id-2',
      subject: 'Text 1',
      bodyPreview: 'Text 2',
      body: { contentType: 'html', content: 'Text 3' },
      start: { dateTime: '2026-11-24T15:00:00.0000000', timeZone: 'E. South America Standard Time' },
      end: { dateTime: '2026-11-24T15:30:00.0000000', timeZone: 'E. South America Standard Time' },
      isAllDay: false,
      isCancelled: false,
      isOnlineMeeting: true,
      reminderMinutesBeforeStart: 15,
      type: 'occurrence',
      responseStatus: { response: 'accepted', time: '2026-11-20T10:00:00.0000000Z' },
      location: { displayName: 'Text 4', coordinates: { latitude: 0, longitude: 0 } },
      recurrence: {
        pattern: { type: 'weekly', interval: 1, daysOfWeek: ['tuesday'], firstDayOfWeek: 'sunday' },
        range: { type: 'noEnd', startDate: '2026-11-24', numberOfOccurrences: 0 },
      },
      organizer: { emailAddress: { name: 'Person 1', address: 'person1@example.com' } },
      attendees: [
        { type: 'required', emailAddress: { name: 'Person 1', address: 'person1@example.com' } },
        { type: 'optional', emailAddress: { name: 'Person 2', address: 'person2@example.com' } },
      ],
      onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/SCRUBBED1', conferenceId: 0 },
      'key-1': 'Text 5',
    },
  ],
};

test('scrub keeps structure, numbers, booleans, times and enums, and replaces everything else', () => {
  expect(scrubJson(graph)).toEqual(scrubbed);
});

test('scrub is idempotent and leaves a scrubbed capture alone', () => {
  expect(scrubJson(scrubbed)).toEqual(scrubbed);
});

test('no string value or key survives in a place that is not a known literal', () => {
  const canary = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canary);
    if (v !== null && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, canary(x)]));
    return typeof v === 'string' ? 'RealCompany' : v;
  };
  expect(JSON.stringify(scrubJson(canary(graph)))).not.toContain('RealCompany');
});

// Finding 2, one row per leaked input.
test.each<[string, unknown, string[]]>([
  ['coordinates', { coordinates: { latitude: -23.56141, longitude: -46.65588 } }, ['23.56', '46.65']],
  ['a numeric conference id', { conferenceId: 987654321 }, ['987654321']],
  ['a name as a key', { 'Ana Souza': { response: 'none' } }, ['Ana', 'Souza']],
  ['an address as a key', { 'ana@realcompany.com': 'accepted' }, ['ana', 'realcompany']],
  ['a company as a type', { type: 'RealCompany' }, ['RealCompany']],
  ['a name as a status', { status: 'Souza' }, ['Souza']],
  ['a sentence as a zone', { timeZone: 'Ana Souza home office Campinas' }, ['Ana', 'Campinas']],
  ['digits after a date', { subject: '2026-11-24T5511999990000' }, ['5511999990000']],
  ['digits after a date in a date field', { dateTime: '2026-11-24T5511999990000' }, ['5511999990000']],
  ['a real host on a scrubbed link', { subject: 'Text 1 https://realcompany.com/a/SCRUBBED1' }, ['realco']],
  ['a phone number shaped like our output', { subject: 'Text 5511999990000' }, ['5511999990000']],
  ['a directory address', { address: '/O=EXCHANGELABS/CN=ANA', name: 'Ana Souza' }, ['EXCHANGE', 'Ana']],
  ['a large number under an allowed key', { interval: 5511999990000 }, ['5511999990000']],
  ['a fraction under an allowed key', { interval: 23.56141 }, ['23.56']],
  ['a key named like an object method', { constructor: 'Souza', __proto__x: 'Souza' }, ['Souza']],
])('scrub removes %s', (_name, input, leaks) => {
  const once = scrubJson(input);
  for (const leak of leaks) expect(JSON.stringify(once)).not.toContain(leak);
  expect(scrubJson(once)).toEqual(once);
});

test('a raw address that looks like our output does not merge two people', () => {
  const out = scrubJson([{ address: 'ana@realcompany.com' }, { address: 'person1@example.com' }]);
  expect(out).toEqual([{ address: 'person1@example.com' }, { address: 'person2@example.com' }]);
});

test('a join link that holds an at sign stays a link', () => {
  expect(
    scrubJson({ joinUrl: 'https://teams.microsoft.com/l/meetup-join/19:meeting_Zm9v@thread.v2/0' }),
  ).toEqual({ joinUrl: 'https://teams.microsoft.com/l/meetup-join/SCRUBBED1' });
});

test('unknown zones keep their identity, known ones keep their name', () => {
  const zones = ['Ana Home', 'America/Sao_Paulo', 'UTC', 'Bob Home', 'Ana Home', 'Tokyo Standard Time'];
  expect(scrubJson(zones.map((timeZone) => ({ timeZone })))).toEqual(
    ['Zone 1', 'America/Sao_Paulo', 'UTC', 'Zone 2', 'Zone 1', 'Tokyo Standard Time'].map((timeZone) => ({
      timeZone,
    })),
  );
});

const ics = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:040000008200E00074C5@bigcustomer.com',
  'DTSTART;TZID=E. South America Standard Time:20261124T150000',
  'RRULE:FREQ=WEEKLY;BYDAY=TU',
  'SUMMARY:Contract renewal with a very long title that will be folded by the',
  '  server across lines for Ana Souza',
  'ORGANIZER;CN=Ana Souza:mailto:ana@bigcustomer.com',
  'ATTENDEE;PARTSTAT=DECLINED;CN="Lee, Bob":mailto:bob@vendor.io',
  'X-CUSTOM-FIELD:secret notes',
  'STATUS:CONFIRMED',
  'SEQUENCE:2',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

const scrubbedIcs = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:uid-1@example.com',
  'DTSTART;TZID=E. South America Standard Time:20261124T150000',
  'RRULE:FREQ=WEEKLY;BYDAY=TU',
  'SUMMARY:Text 1',
  'ORGANIZER;CN=Person 1:mailto:person1@example.com',
  'ATTENDEE;PARTSTAT=DECLINED;CN=Person 2:mailto:person2@example.com',
  'STATUS:CONFIRMED',
  'SEQUENCE:2',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

test('ICS scrub removes personal content and keeps rules, times and statuses', () => {
  expect(scrubIcs(ics)).toBe(scrubbedIcs);
  expect(scrubIcs(scrubbedIcs)).toBe(scrubbedIcs);
});

test.each([
  ['LF', '\n'],
  ['lone CR', '\r'],
])('ICS scrub reads %s line endings', (_name, eol) => {
  expect(scrubIcs(ics.replaceAll('\r\n', eol))).toBe(scrubbedIcs);
});

// Finding 1, the leaked inputs verbatim, then the same hole through every other kept property.
const DESCRIPTION =
  'BEGIN:VEVENT\r\nDESCRIPTION:Notes\nStatus: waiting on Ana Souza from RealCompany\nPriority: call +55 11 99999-0000\nDuration: 1h with Bob\r\nEND:VEVENT\r\n';
test.each([
  ['a zone parameter', 'DTSTART;TZID=Ana Souza Home:20261124T150000'],
  ['an unknown parameter', 'DTSTART;TZID=Ana Souza Home;X-NOTE="RealCompany HQ":20261124T150000'],
  ['raw newlines in a description', DESCRIPTION],
  [
    'a lone-CR file',
    'BEGIN:VCALENDAR\rBEGIN:VEVENT\rSUMMARY:Merger with RealCompany\rORGANIZER;CN=Ana Souza:mailto:ana@realcompany.com\rEND:VEVENT\r',
  ],
  ['a zone definition', 'X-WR-TIMEZONE:RealCompany HQ\r\nTZID:Ana Home'],
  ['a component name', 'BEGIN:X-Ana Souza'],
  ['a method', 'METHOD:PUBLISH ana@realcompany.com'],
  ['a date', 'RDATE;X=Ana:1\r\nDTSTART:5511999990000'],
  ['a rule', 'RRULE:FREQ=WEEKLY;X-NOTE=RealCompany'],
  ['a role', 'ATTENDEE;ROLE=ANA-SOUZA:mailto:b@c.com'],
  ['an open quote', 'ATTENDEE;CN="Ana:MAILTO:ana@realcompany.com'],
  ['a quoted colon', 'ATTENDEE;PARTSTAT=ACCEPTED;CN="Ana:Souza":mailto:ana@realcompany.com'],
  ['a sequence', 'SEQUENCE:5511999990000'],
  ['a word as a sequence', 'SEQUENCE:Ana'],
])('ICS scrub removes %s', (_name, input) => {
  const once = scrubIcs(input);
  for (const leak of [/ana/i, /souza/i, /realcompany/i, /99999/, /\bbob\b/i, /waiting/i]) {
    expect(once).not.toMatch(leak);
  }
  expect(scrubIcs(once)).toBe(once);
});

test('an unknown ICS zone gets the same name in its definition and where it is used', () => {
  expect(scrubIcs('TZID:Ana\\, Home\r\nDTSTART;TZID="Ana, Home":20261124T150000\r\n')).toBe(
    'TZID:Zone 1\r\nDTSTART;TZID=Zone 1:20261124T150000\r\n',
  );
});

function cli(name: string, body: string | Buffer) {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-scrub-'));
  const input = join(dir, name);
  const output = join(dir, 'out');
  writeFileSync(input, body);
  const run = spawnSync(process.execPath, [join('scripts', 'scrub-fixture.ts'), input, output], {
    encoding: 'utf8',
  });
  return { ...run, read: () => readFileSync(output, 'utf8') };
}

test('the command writes canonical JSON and handles an upper-case ICS name', () => {
  expect(cli('a.json', JSON.stringify(graph)).read()).toBe(`${JSON.stringify(scrubbed, null, 2)}\n`);
  expect(cli('A.ICS', ics).read()).toBe(scrubbedIcs);
});

test('the command refuses a file it cannot read, without repeating it', () => {
  const run = cli('a.json', Buffer.from('{"a":"RealCompany"}', 'utf16le'));
  expect(run.status).toBe(1);
  expect(cli('b.json', 'RealCompany').stderr).not.toContain('RealCompany');
});

// A rule that loses its line turns a series into one event, which no test of the provider would notice.
test.each([
  ['a trailing semicolon', 'FREQ=WEEKLY;BYDAY=TU;', 'FREQ=WEEKLY;BYDAY=TU'],
  ['an unknown part', 'FREQ=WEEKLY;X-NOTE=RealCompany;BYDAY=TU', 'FREQ=WEEKLY;BYDAY=TU'],
  ['a bad value', 'FREQ=WEEKLY;BYDAY=Souza;INTERVAL=2', 'FREQ=WEEKLY;INTERVAL=2'],
  ['a count of 1000', 'FREQ=DAILY;COUNT=1000', 'FREQ=DAILY;COUNT=1000'],
  ['a count of 99999', 'FREQ=DAILY;COUNT=99999', 'FREQ=DAILY;COUNT=9999'],
  ['a phone number as a count', 'FREQ=DAILY;COUNT=5511999990000', 'FREQ=DAILY;COUNT=9999'],
  ['a large interval', 'FREQ=DAILY;INTERVAL=5511999990000', 'FREQ=DAILY;INTERVAL=9999'],
  ['lower case', 'freq=daily;count=2', 'FREQ=DAILY;COUNT=2'],
])('ICS scrub keeps a series with %s', (_name, raw, kept) => {
  expect(scrubIcs(`RRULE:${raw}\r\n`)).toBe(`RRULE:${kept}\r\n`);
  expect(scrubIcs(`RRULE:${kept}\r\n`)).toBe(`RRULE:${kept}\r\n`);
});

test.each(['FREQ=FORTNIGHTLY;COUNT=3', 'X-NOTE=RealCompany', '', ';'])(
  'ICS scrub refuses a rule without a known frequency: %j',
  (rule) => {
    expect(() => scrubIcs(`RRULE:${rule}\r\n`)).toThrow(/^a rule has no known frequency$/);
    const run = cli('a.ics', `RRULE:${rule}\r\n`);
    expect(run.status).toBe(1);
    expect(run.stderr).not.toMatch(/fortnightly|realcompany/i);
  },
);

test('ICS scrub keeps a sequence, and the order of revisions, up to 9999', () => {
  for (const [raw, kept] of [
    ['1000', '1000'],
    ['9999', '9999'],
    ['10000', '9999'],
    ['5511999990000', '9999'],
  ])
    expect(scrubIcs(`SEQUENCE:${raw}\r\n`)).toBe(`SEQUENCE:${kept}\r\n`);
});

test.each([
  'Asia/Kolkata',
  'Asia/Calcutta',
  'America/Buenos_Aires',
  'Europe/Kyiv',
  'Etc/GMT+3',
  'US/Eastern',
])('the zone %s keeps its name', (timeZone) => {
  expect(scrubJson({ timeZone })).toEqual({ timeZone });
  expect(scrubIcs(`TZID:${timeZone}\r\n`)).toBe(`TZID:${timeZone}\r\n`);
});

test.each([
  'Ana/Souza',
  'America/RealCompany',
  '+05:30',
  'asia/kolkata',
  'aSIA/kOLKATA',
  'Asia/KolKata/x',
  '/Asia/Kolkata',
])('the zone %s does not', (timeZone) => {
  expect(scrubJson({ timeZone })).toEqual({ timeZone: 'Zone 1' });
});

test.each([
  ['https://zoom.us/s/987654321?pwd=abc', 'https://zoom.us/j/SCRUBBED1'],
  ['https://realcompany.zoom.us/wc/join/987654321?pwd=abc', 'https://zoom.us/j/SCRUBBED1'],
  ['https://realcompany.webex.com/realcompany/j.php?MTID=m123', 'https://example.webex.com/meet/SCRUBBED1'],
  ['https://realcompany.webex.com/j.php?MTID=m123', 'https://example.webex.com/meet/SCRUBBED1'],
  ['https://realcompany.webex.com/realcompany/e.php?MTID=m123', 'Text 1'],
  ['https://evilzoom.us/j/987654321', 'Text 1'],
  ['https://evil-zoom.us/j/987654321', 'Text 1'],
  ['https://zoom.us.realcompany.com/j/987654321', 'Text 1'],
  ['https://evilwebex.com/meet/ana', 'Text 1'],
  ['https://.zoom.us/j/1', 'Text 1'],
  ['https://a.b.zoom.us/j/1', 'https://zoom.us/j/SCRUBBED1'],
])('the platform of %s is kept only when it is one', (joinUrl, kept) => {
  expect(scrubJson({ joinUrl })).toEqual({ joinUrl: kept });
  expect(scrubIcs(`URL:${joinUrl}\r\n`)).toBe(`URL:${kept}\r\n`);
});

test('cancelled and changed occurrences keep their link to the event', () => {
  expect(
    scrubJson({
      occurrenceId: 'OID.AAMk.2026-11-24',
      cancelledOccurrences: ['OID.AAMk.2026-12-01', 'OID.AAMk.2026-11-24'],
      exceptionOccurrences: ['OID.AAMk.2026-12-01', { occurrenceId: 'OID.AAMk.2026-11-24' }],
    }),
  ).toEqual({
    occurrenceId: 'id-1',
    cancelledOccurrences: ['id-2', 'id-1'],
    exceptionOccurrences: ['id-2', { occurrenceId: 'id-1' }],
  });
});
