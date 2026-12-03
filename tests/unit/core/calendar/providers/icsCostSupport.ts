import { IcsProvider } from '../../../../../src/core/calendar/providers/ics.ts';
import { paced } from '../../../../../src/core/pace.ts';
import { PACE } from '../../../pace.ts';
import { day, NOW } from './feeds.ts';

export const TODAY = day('2026-11-24');
// Slower by this computer's pace, as the app's own clock for a feed is (calendarService.ts): the limits of these
// tests are on the same clock as the limits they test.
export const processor = paced(() => {
  const used = process.cpuUsage(); // not the clock, so a busy machine does not count
  return (used.user + used.system) / 1000;
}, PACE);

/** Reads a hostile feed, and says what it cost and its longest piece, in milliseconds of processor time. */
export async function cost(text: string, days: number) {
  const ics = new IcsProvider({
    urls: ['https://cal1.example.com/a.ics'],
    fetch: (async () => new Response(text)) as typeof fetch,
    now: () => new Date(NOW),
    cpu: processor,
    timeZone: 'America/Sao_Paulo',
  });
  let last = processor();
  let piece = 0;
  let on = true;
  const beat = () => {
    const at = processor();
    piece = Math.max(piece, at - last);
    last = at;
    if (on) setImmediate(beat);
  };
  beat();
  const before = processor();
  const events = await ics.listEvents(...day('2026-11-24', days));
  on = false;
  piece = Math.max(piece, processor() - last);
  return { events, piece, total: processor() - before, detail: (await ics.status()).detail };
}

// What must come out: the number of events, or what the status says. Not for feeds that a slow machine may give up.
export const OUTCOME: Record<string, number | RegExp> = {
  '160 KB of BEGIN:A and END:B': /nested too deep/,
  '10 MB of BEGIN:A and END:B': /nested too deep/,
  'a VTIMEZONE with 9 MB of RDATE': 1,
  '2.5 MB of events that never end': 1,
  '10 MB of case variants of one TZID': 0,
  'an hourly series with 580 KB of ATTENDEE': 720,
  'an hourly series with 1.7 MB of ATTENDEE': 720,
  '10 MB of overrides of one UID': /too many events|took too long/,
  // On a slow machine the time ends it before the count does. Either way the feed is refused.
  '10 MB of overrides of one UID, padded': /too many events|took too long/,
  'a 100 KB DESCRIPTION on a half-hourly rule': 1440,
  '1,000 EXDATE lines each with its own custom zone': 2,
};
