import { BlockList, isIP } from 'node:net';
import { FeedError, MAX_PIECES } from './icsLimits.ts';
import { parametersOf } from './icsText.ts';

// The download of a feed, within the limits of an answer from a stranger.

const MAX_MB = 25;
const MAX_BYTES = MAX_MB * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const TIMED_OUT = 'no answer in 15 seconds';
const MAX_REDIRECTS = 5;

function secure(address: string, base?: string): URL | undefined {
  const url = URL.parse(address, base);
  return url?.protocol === 'https:' && url.username === '' && url.password === '' ? url : undefined;
}

function firstAddress(address: string): URL {
  const url = URL.parse(address);
  if (!url) throw new FeedError('the address is not valid');
  if (url.protocol !== 'https:') throw new FeedError('the address must start with https://');
  if (!secure(address)) throw new FeedError('the address must not hold a password');
  return url;
}

// Two lists: a rule for IPv4 addresses inside IPv6 would also match every IPv4 address.
const LOCAL_V4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4], // and broadcast
] as const)
  LOCAL_V4.addSubnet(net, bits, 'ipv4');
const LOCAL_V6 = new BlockList();
for (const [net, bits] of [
  ['::', 96], // unspecified, loopback and IPv4-compatible
  ['::ffff:0:0', 96], // IPv4-mapped
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48], // NAT64 of a local network
  ['2002::', 16], // 6to4
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8], // multicast
] as const)
  LOCAL_V6.addSubnet(net, bits, 'ipv6');

/** A host without the brackets of IPv6 and without dots at its end, which name the same host. */
const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');

/** Whether a host is this machine or on its own network, going by the address alone: names are not looked up. */
function isLocal(host: string): boolean {
  if (/(?:^|\.)(?:localhost|local)$/i.test(host)) return true;
  const family = isIP(host);
  if (family === 4) return LOCAL_V4.check(host, 'ipv4');
  return family === 6 && LOCAL_V6.check(host, 'ipv6');
}

async function readBody(response: Response, signal: AbortSignal): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const cancel = () => void reader.cancel().catch(() => {}); // ends a read that hangs
  signal.addEventListener('abort', cancel);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new FeedError(TIMED_OUT);
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) throw new FeedError(`larger than ${MAX_MB} MB`);
      chunks.push(value);
      if (chunks.length > MAX_PIECES) throw new FeedError('the answer is in too many pieces');
      // Pieces that are all there already would be read without a turn for anyone else.
      if (chunks.length % 2000 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel(); // a no-op when the end was reached
  }
  return Buffer.concat(chunks);
}

/** The encoding that a byte order mark names. */
function markOf(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return undefined;
}

/** The CHARSET parameter of a property near the start of a file. */
function ownCharset(bytes: Uint8Array): string | undefined {
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 100_000));
  for (const line of start.split(/\r\n|\n|\r/)) {
    const rest = /^[\w-]{1,100}(;.*)$/.exec(line)?.[1];
    for (const given of rest === undefined ? [] : parametersOf(rest).list) {
      const label = /^CHARSET="?([\w-]{1,40})"?$/i.exec(given)?.[1];
      if (label !== undefined) return label;
    }
  }
  return undefined;
}

function tryDecode(bytes: Uint8Array, label: string | undefined, fatal: boolean): string | undefined {
  if (label === undefined) return undefined;
  try {
    return new TextDecoder(label, { fatal }).decode(bytes);
  } catch {
    return undefined; // there is no such encoding, or the answer is not in it
  }
}

/** The text in the encoding that a property names, if it is in that: one event may name any. */
function decodeAsNamed(bytes: Uint8Array): string | undefined {
  const text = tryDecode(bytes, ownCharset(bytes), true);
  return text?.slice(0, 1000).match(/BEGIN:VCALENDAR/i) ? text : undefined;
}

/**
 * The text of an answer. A byte order mark says what it is; else what is valid UTF-8 is that, whatever
 * anyone declares; else the server says, then the file, and else it is Windows-1252.
 */
function decode(bytes: Uint8Array, contentType: string | null): string {
  const mark = markOf(bytes);
  if (mark !== undefined) return new TextDecoder(mark).decode(bytes);
  const given = /;\s*charset="?([\w-]{1,40})/i.exec(contentType ?? '')?.[1];
  return (
    tryDecode(bytes, 'utf-8', true) ??
    tryDecode(bytes, given, true) ??
    decodeAsNamed(bytes) ??
    new TextDecoder('windows-1252').decode(bytes)
  );
}

/** The text of a calendar without what stands around it, or a FeedError. */
function calendarText(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) <= 32) end--; // white space, and NUL
  const whole = text.slice(0, end);
  if (!/^\s*BEGIN:VCALENDAR\s/i.test(whole.slice(0, 1000)))
    throw new FeedError('the answer is not a calendar');
  if (!/[\r\n]END:VCALENDAR$/i.test(whole.slice(-20))) throw new FeedError('the calendar is cut short');
  return whole;
}

/** The calendar at an address. Fails with a FeedError. */
export async function download(address: string, get: typeof fetch, stop: AbortSignal): Promise<string> {
  const first = firstAddress(address);
  let url = first;
  const controller = new AbortController();
  const { signal } = controller;
  const stopped = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new FeedError(TIMED_OUT)));
  });
  stopped.catch(() => {});
  const abort = () => controller.abort();
  const timer = setTimeout(abort, TIMEOUT_MS);
  stop.addEventListener('abort', abort);
  try {
    for (let hops = 0; ; hops++) {
      const request = get(url, {
        redirect: 'manual',
        credentials: 'omit',
        headers: { accept: 'text/calendar' },
        signal,
      });
      const response = await Promise.race([request, stopped]);
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location !== null) {
        response.body?.cancel().catch(() => {});
        if (hops === MAX_REDIRECTS) throw new FeedError('too many redirects');
        const next = secure(location, url.href);
        if (!next) throw new FeedError('redirected to an address without https');
        if (isLocal(hostOf(next)) && hostOf(next) !== hostOf(first))
          throw new FeedError('redirected to a private address');
        url = next;
        continue;
      }
      if (!response.ok) {
        response.body?.cancel().catch(() => {});
        throw new FeedError(`HTTP ${response.status}`);
      }
      const bytes = await readBody(response, signal);
      return calendarText(decode(bytes, response.headers.get('content-type')));
    }
  } catch (error) {
    // Messages of fetch may hold the address.
    throw error instanceof FeedError ? error : new FeedError('could not be reached');
  } finally {
    clearTimeout(timer);
    stop.removeEventListener('abort', abort);
  }
}
