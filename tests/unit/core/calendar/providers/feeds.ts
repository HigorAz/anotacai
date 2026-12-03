import { IcsProvider } from '../../../../../src/core/calendar/providers/ics.ts';

// Feeds as Google and Outlook write them, with example names only.

export const NOW = '2026-11-24T12:00:00Z';
export const SECRET = 'secret-9f8e7d';

export type Reply = string | Response | ((signal: AbortSignal) => Promise<Response> | Response);

/** A provider whose feeds answer with the given texts, one host per feed. */
export function provider(replies: Reply[], options: { now?: () => Date; timeZone?: string } = {}) {
  const urls = replies.map((_, i) => `https://cal${i + 1}.example.com/${SECRET}/basic.ics`);
  const requests: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push(url);
    const reply = replies[urls.indexOf(url)];
    if (reply === undefined) throw new TypeError(`no feed at ${url}`);
    if (typeof reply === 'string') return new Response(reply);
    return reply instanceof Response ? reply : reply(init?.signal as AbortSignal);
  }) as typeof globalThis.fetch;
  return {
    requests,
    ics: new IcsProvider({
      urls,
      fetch,
      now: options.now ?? (() => new Date(NOW)),
      timeZone: options.timeZone ?? 'America/Sao_Paulo',
    }),
  };
}

export const crlf = (lines: string[]) => `${lines.join('\r\n')}\r\n`;

export function feed(...parts: string[][]): string {
  return crlf([
    'BEGIN:VCALENDAR',
    'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...parts.flat(),
    'END:VCALENDAR',
  ]);
}

/** A VEVENT; a line given here comes after the usual ones. */
export const event = (...lines: string[]) => [
  'BEGIN:VEVENT',
  'DTSTAMP:20261101T120000Z',
  ...(lines.some((l) => l.startsWith('UID')) ? [] : ['UID:weekly@example.com']),
  ...(lines.some((l) => l.startsWith('SUMMARY')) ? [] : ['SUMMARY:Weekly']),
  ...lines,
  'END:VEVENT',
];

export const day = (date: string, days = 1): [Date, Date] => [
  new Date(`${date}T00:00:00Z`),
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000),
];

export async function list(text: string, from: string, days: number, timeZone?: string) {
  const { ics } = provider([text], timeZone === undefined ? {} : { timeZone });
  return ics.listEvents(...day(from, days));
}

export const starts = (events: { start: string }[]) => events.map((e) => e.start);
export const ids = (events: { id: string }[]) => events.map((e) => e.id);
