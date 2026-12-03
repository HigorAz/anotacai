// Fails when a fixture is anything but exactly what the scrubber writes. Patterns for addresses, hosts and
// meeting links are a second layer, in case the scrubber itself has a hole.
// Hits report where, never what, so CI logs do not repeat the leak.
import { type Dirent, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { isMain } from './is-main.ts';
import { scrubText } from './scrub-fixture.ts';

type Kind = 'email' | 'domain' | 'join-link' | 'not-scrubbed' | 'encoding' | 'file-name' | 'file-type';
export type PiiHit = { file: string; line: number; kind: Kind };

// A file name may say who is in the file, so it is made of these words and short numbers between them. A whole
// name may be one letter or one or two digits. Letters or numbers in a row could spell something.
const NAME_WORDS = `
  all attendees body calendar cancelled count custom daily day declined dst empty error event eventkit events
  exception excluded floating google graph html ics list location link linked links master meet monthly moved not
  occurrence off on organizer outlook override page recurring response rule scrubbed seriesmaster series single
  status teams text time timed unknown until view webex weekly windows with yearly zone zones zoom`;
const NAME_WORD = `(?:${NAME_WORDS.trim().split(/\s+/).join('|')})`;
const NUMBER = String.raw`\d{1,3}`;
// No number next to another one, and never only numbers.
const SEGMENT = `(?:${NUMBER}-)?${NAME_WORD}(?:-(?:${NUMBER}-)?${NAME_WORD})*(?:-${NUMBER})?`;
const NAME = new RegExp(String.raw`^(?:${SEGMENT}/)*(?:${SEGMENT}|[a-z]|\d{1,2})\.(?:json|ics)$`);
const KEEP_NAME = new RegExp(String.raw`^(?:${SEGMENT}/)*\.gitkeep$`);

const EMAIL = /[\p{L}\p{N}._%+'-]+@((?:[\p{L}\p{N}-]+\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+))/giu;
const HOST = /\b(?:[a-z][a-z0-9+.-]*:\/\/(?:[^\s/?#"'<>\\@]*@)?|(?=www\.))([^\s/?#"'<>\\:]+)/giu;
const SCRUBBED_LINK =
  /https:\/\/(?:teams\.microsoft\.com\/l\/meetup-join|zoom\.us\/j|meet\.google\.com|example\.webex\.com\/meet)\/SCRUBBED\d+(?=$|[\s"])/g;
const MEETING_HOST = /(?:teams\.(?:microsoft|live)\.com|zoom\.us|meet\.google\.com|webex\.com)/gi;

const ALLOWED_EMAIL_DOMAIN = /^(?:.+\.)?(?:example\.(?:com|org|net)|[^.]+\.(?:test|example|invalid))$/i;
const ALLOWED_HOST = /^(?:.+\.)?example\.(?:com|org|net)$/i;

// Undoes JSON escapes, HTML entities and percent encoding, which Safe Links apply more than once.
function decode(line: string): string {
  const char = (code: number) => (code > 31 && code < 0x110000 ? String.fromCodePoint(code) : ' ');
  let out = line
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => char(Number.parseInt(h, 16)))
    .replace(/\\\//g, '/')
    .replace(/&amp;/gi, '&')
    .replace(/&commat;/gi, '@')
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => char(Number.parseInt(h, 16)))
    .replace(/&#(\d{1,7});/g, (_, d) => char(Number(d)));
  for (let i = 0; i < 3; i++) out = out.replace(/%25/g, '%');
  return out.replace(/%([2-7][0-9a-f])/gi, (_, h) => char(Number.parseInt(h, 16))).normalize('NFKC');
}

function scanPatterns(text: string, isJson: boolean): Omit<PiiHit, 'file'>[] {
  const hits: Omit<PiiHit, 'file'>[] = [];
  // ICS folds long lines; a folded address must not slip through.
  const unfolded = isJson ? text : text.replace(/(?:\r\n|\n|\r)[ \t]/g, '');
  for (const [i, raw] of unfolded.split(/\r\n|\n|\r/).entries()) {
    const line = decode(raw).replace(SCRUBBED_LINK, '');
    for (const m of line.matchAll(EMAIL)) {
      if (!ALLOWED_EMAIL_DOMAIN.test(m[1] ?? '')) hits.push({ line: i + 1, kind: 'email' });
    }
    for (const m of line.matchAll(HOST)) {
      if (!ALLOWED_HOST.test(m[1] ?? '')) hits.push({ line: i + 1, kind: 'domain' });
    }
    for (const _ of line.matchAll(MEETING_HOST)) hits.push({ line: i + 1, kind: 'join-link' });
  }
  return hits;
}

// The first line that differs from what the scrubber would write, or undefined when nothing does.
function firstUnscrubbedLine(name: string, text: string): number | undefined {
  let scrubbed: string;
  try {
    scrubbed = scrubText(name, text);
  } catch {
    return 1;
  }
  if (scrubbed === text) return undefined;
  const want = scrubbed.split('\n');
  const got = text.split('\n');
  return got.findIndex((l, i) => l !== want[i]) + 1 || got.length;
}

function checkFile(entry: Dirent, path: string, name: string): Omit<PiiHit, 'file'>[] {
  const hits: Omit<PiiHit, 'file'>[] = [];
  if (!entry.isFile()) return [{ line: 1, kind: 'file-type' }]; // a link: not followed
  const typed = /\.(?:json|ics)$/.test(name);
  if (!typed) hits.push({ line: 1, kind: 'file-type' });
  else if (!NAME.test(name)) hits.push({ line: 1, kind: 'file-name' });

  const bytes = readFileSync(path);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return [...hits, { line: 1, kind: 'encoding' }];
  }
  if (text.startsWith('﻿')) hits.push({ line: 1, kind: 'encoding' });
  const line = typed ? firstUnscrubbedLine(name, text) : undefined;
  if (line !== undefined) hits.push({ line, kind: 'not-scrubbed' });
  return [...hits, ...scanPatterns(text, /\.json$/i.test(name))];
}

function checkFixtures(dir: string): { checked: number; hits: PiiHit[] } {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return { entry, path, name: relative(dir, path).split(sep).join('/') };
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  let checked = 0;
  const hits = files.flatMap(({ entry, path, name }, i): PiiHit[] => {
    if (entry.name === '.gitkeep' && entry.isFile() && statSync(path).size === 0) {
      if (KEEP_NAME.test(name)) return [];
      return [{ file: `file ${i + 1} of ${files.length} (name hidden)`, line: 1, kind: 'file-name' }];
    }
    checked++;
    // A name that breaks the rule may itself be the leak, so only its place in the sorted list is shown.
    const file = NAME.test(name) ? name : `file ${i + 1} of ${files.length} (name hidden)`;
    return checkFile(entry, path, name).map((h) => ({ file, ...h }));
  });
  return { checked, hits };
}

export function findPii(dir: string): PiiHit[] {
  return checkFixtures(dir).hits;
}

function main(): number {
  const { checked, hits } = checkFixtures(process.argv[2] ?? 'tests/fixtures');
  for (const h of hits) console.error(`${h.file}:${h.line}: ${h.kind}`);
  const count = `${checked} fixture${checked === 1 ? '' : 's'} checked`;
  console.log(`pii-guard: ${count}, ${hits.length === 0 ? 'clean' : `${hits.length} hit(s)`}`);
  return hits.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = main();
