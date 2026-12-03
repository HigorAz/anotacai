import type { Platform } from '../../shared/types.ts';
import { detectJoinLink } from './links.ts';

/**
 * Where a join link leads. Two links with the same kind can be compared by their key: the same key is the
 * same meeting, another key another one. Without a kind only the same address says they are one.
 */
export type MeetingLink = { platform: Platform; address: string; kind?: string; key?: string };

// Parameters that say where a link was clicked, not what it opens.
const TRACKING = /^(?:utm_.*|fbclid|gclid|msclkid|mc_cid|mc_eid)$/i;

/** Host in lower case, percent escapes in upper case, without tracking parameters. */
function plainAddress(url: URL): string {
  const kept = url.search
    .slice(1)
    .split('&')
    .filter((part) => part !== '' && !TRACKING.test(part.split('=', 1)[0] ?? ''));
  const plain = new URL(url);
  plain.search = kept.join('&');
  return plain.href.replace(/%[0-9a-f]{2}/gi, (code) => code.toUpperCase());
}

/** A part of a path in plain letters. A slash that is encoded stays so, since it does not part the path. */
function decoded(text: string | undefined): string | undefined {
  try {
    return text && decodeURIComponent(text.replace(/%2f/gi, '%252F'));
  } catch {
    return undefined;
  }
}

const meetId = (url: URL) => decoded(/^\/meet\/([^/]+)/i.exec(url.pathname)?.[1]);

type Kind = { platform: Platform; kind: string; read: (url: URL) => string | undefined };

// What names the meeting in each form of link: the Teams thread and message, the Zoom number, whatever the
// host and password, the Meet code, the Webex meeting or the room of a person, both on one site.
const KINDS: Kind[] = [
  {
    platform: 'teams',
    kind: 'teams thread',
    read: (url) => {
      const path = /^\/l\/meetup-join\/([^/]+\/[^/]+)/i.exec(url.pathname);
      return decoded(path?.[1]);
    },
  },
  {
    platform: 'teams',
    kind: 'teams id',
    read: (url) => (isTeamsLive(url) ? undefined : meetId(url)),
  },
  {
    platform: 'teams',
    kind: 'teams live id',
    read: meetId,
  },
  {
    platform: 'zoom',
    kind: 'zoom number',
    read: (url) => /^\/(?:j|w|s|wc|wc\/join)\/(\d+)(?=\/|$)/i.exec(url.pathname)?.[1],
  },
  {
    platform: 'meet',
    kind: 'meet code',
    read: (url) => /^\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/i.exec(url.pathname)?.[1]?.toLowerCase(),
  },
  {
    platform: 'webex',
    kind: 'webex meeting',
    read: (url) => {
      const id = [...url.searchParams].find(([name]) => name.toUpperCase() === 'MTID')?.[1];
      return id && `${url.hostname}/${id}`;
    },
  },
  {
    platform: 'webex',
    kind: 'webex room',
    read: (url) => {
      const name = /^\/(?:[^/]+\/)?(?:meet|join)\/([^/]+)/i.exec(url.pathname)?.[1];
      return name === undefined ? undefined : decoded(`${url.hostname}/${name}`)?.toLowerCase();
    },
  },
  { platform: 'other', kind: 'other', read: plainAddress },
];

const isTeamsLive = (url: URL) => /(?:^|\.)teams\.live\.com$/.test(url.hostname);

/** Undefined when there is no link that could be opened. Safe Links around a known platform are taken off. */
export function meetingLink(joinUrl: string | undefined): MeetingLink | undefined {
  const link = detectJoinLink({ joinUrl });
  if (!link) return undefined;
  const url = new URL(link.url);
  const found = { platform: link.platform, address: plainAddress(url) };
  for (const { platform, kind, read } of KINDS) {
    const key = platform === link.platform ? read(url) : undefined;
    if (key) return { ...found, kind, key };
  }
  return found;
}

export function isSameMeeting(a: MeetingLink | undefined, b: MeetingLink | undefined): boolean {
  if (!a || !b) return false;
  return a.address === b.address || (a.kind !== undefined && a.kind === b.kind && a.key === b.key);
}

/** Whether two links surely lead to different meetings. */
export function isOtherMeeting(a: MeetingLink, b: MeetingLink): boolean {
  return a.kind !== undefined && a.kind === b.kind && a.key !== b.key;
}
