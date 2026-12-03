// Small feeds whose answer is large: what occurrences share is written once in a feed, and they are many.

const CRLF = '\r\n';
const vevent = (...l: string[]) => ['BEGIN:VEVENT', ...l, 'END:VEVENT'].join(CRLF);
const calendar = (...parts: string[]) => ['BEGIN:VCALENDAR', ...parts, 'END:VCALENDAR', ''].join(CRLF);
// Twelve times an hour, for 5,000 occurrences in the 17 days that are read.
const OFTEN = 'RRULE:FREQ=HOURLY;BYMINUTE=0,5,10,15,20,25,30,35,40,45,50,55';
const series = (...l: string[]) => vevent('UID:a@example.com', 'DTSTART:20260101T000000Z', OFTEN, ...l);
const words = (n: number) => 'palavra '.repeat(n / 8);

export const BIG: Record<string, () => string> = {
  'a 0.3 MB body on a series': () => calendar(series(`DESCRIPTION:${words(300_000)}`)),
  'titles, places and 500 guests on a series': () =>
    calendar(
      series(
        `SUMMARY:${words(300_000)}`,
        `LOCATION:${words(300_000)}`,
        ...Array.from({ length: 500 }, (_, i) => `ATTENDEE;CN=${words(1600)}${i}:mailto:g${i}@example.com`),
      ),
    ),
  '5,000 events of 4.5 KB': () =>
    calendar(
      ...Array.from({ length: 5000 }, (_, i) =>
        vevent(`UID:${i}@example.com`, 'DTSTART:20261124T100000Z', `DESCRIPTION:${i} ${words(4400)}`),
      ),
    ),
  '300 series with names and texts of 60 KB': () =>
    calendar(
      ...Array.from({ length: 300 }, (_, i) =>
        vevent(
          `UID:${'u'.repeat(1900)}${i}@example.com`,
          'DTSTART:20260101T000000Z',
          'RRULE:FREQ=HOURLY',
          `DESCRIPTION:${i} ${words(60_000)}`,
          `ORGANIZER;CN=${words(10_000)}:mailto:ana@example.com`,
        ),
      ),
    ),
};
