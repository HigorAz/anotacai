import { expect, test } from 'vitest';
import { htmlToText, withoutComments } from '../../../../src/core/calendar/html.ts';
import { detectJoinLink } from '../../../../src/core/calendar/links.ts';
import { bodies, HOSTILE } from './linksHostile.ts';

const TEAMS =
  'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%22Tid%22%3a%221%22%7d';
const ZOOM = 'https://example.zoom.us/j/123456789?pwd=abc.1';
const MEET = 'https://meet.google.com/abc-defg-hij';
const WEBEX = 'https://example.webex.com/example/j.php?MTID=m0123abc';
const safe = (url: string) =>
  `https://eur01.safelinks.protection.outlook.com/?url=${encodeURIComponent(url)}&data=05%7C02&sdata=x&reserved=0`;
const html = (url: string) => url.replaceAll('&', '&amp;');

test('prefers the online meeting field over body text', () => {
  expect(detectJoinLink({ joinUrl: TEAMS, location: MEET, bodyText: ZOOM })).toEqual({
    url: TEAMS,
    platform: 'teams',
  });
  expect(detectJoinLink({ location: MEET, bodyText: ZOOM })).toEqual({ url: MEET, platform: 'meet' });
  expect(detectJoinLink({ bodyText: ZOOM })).toEqual({ url: ZOOM, platform: 'zoom' });
});

test.each([
  ['teams', TEAMS],
  ['teams', 'https://teams.microsoft.com/meet/2345678901234?p=AbCd'],
  ['teams', 'https://teams.live.com/meet/9345678901234?p=AbCd'],
  ['zoom', ZOOM],
  ['teams', 'https://teams.cloud.microsoft/meet/2345678901234?p=AbCd'],
  ['teams', 'https://teams.cloud.microsoft/l/meetup-join/19%3ameeting_abc%40thread.v2/0'],
  ['zoom', 'https://zoom.us/my/ana.souza'],
  ['zoom', 'https://acme.zoom.us/s/123'],
  ['zoom', 'https://acme.zoom.us/wc/join/123'],
  ['webex', 'https://acme.webex.com/m/0a1b2c3d'],
  ['webex', 'https://acme.webex.com/wbxmjs/joinservice/sites/acme/meeting/download/1'],
  ['webex', 'https://acme.webex.com/webappng/sites/acme/meeting/info/1'],
  ['zoom', 'https://us02web.zoom.us/w/123?tk=a'],
  ['meet', MEET],
  ['webex', WEBEX],
  ['webex', 'https://example.webex.com/meet/ana.souza'],
] as const)('finds Teams, Zoom, Meet and Webex links in location and HTML body: %s %s', (platform, url) => {
  const found = { url, platform };
  expect(detectJoinLink({ location: `Room 4; ${url}` })).toEqual(found);
  expect(detectJoinLink({ location: `${url};https://example.com/map` })).toEqual(found);
  const body = `<html><style>a{}</style><p>Hi,<br><a href="${html(url)}">Join</a></p></html>`;
  expect(detectJoinLink({ bodyText: body })).toEqual(found);
  expect(detectJoinLink({ bodyText: `Join (${url}).` })).toEqual(found);
  expect(detectJoinLink({ bodyText: htmlToText(body) })).toEqual(found);
});

test('unwraps a Defender Safe Links URL to the real meeting link', () => {
  const found = { url: ZOOM, platform: 'zoom' };
  expect(detectJoinLink({ bodyText: `<a href="${html(safe(ZOOM))}">Join</a>` })).toEqual(found);
  expect(detectJoinLink({ joinUrl: safe(safe(ZOOM)) })).toEqual(found);
  expect(detectJoinLink({ joinUrl: safe(encodeURIComponent(ZOOM)) })).toEqual(found);
  const government = `https://usg01.safelinks.protection.office365.us/?url=${encodeURIComponent(ZOOM)}`;
  expect(detectJoinLink({ bodyText: government })).toEqual(found);
  expect(detectJoinLink({ bodyText: safe('https://evil.example.com/j/1') })).toBeUndefined();
  expect(detectJoinLink({ joinUrl: safe('javascript:alert(1)') })).toBeUndefined();
  expect(detectJoinLink({ joinUrl: safe('') })).toBeUndefined();
});

test('gives up on Safe Links nested too deep', () => {
  let url = ZOOM;
  for (let i = 0; i < 12; i++) url = safe(url);
  expect(detectJoinLink({ joinUrl: url })).toBeUndefined();
});

test.each([
  'https://example.com/agenda',
  'https://evilzoom.us/j/1',
  'https://zoom.us.evil.example.com/j/1',
  'https://zoom.us@evil.example.com/j/1',
  'https://user:pw@zoom.us/j/1',
  'https://ana@zoom.us/j/1',
  'https://zoom.us:8443/j/1',
  'https://evil.example.com\\@zoom.us/j/1',
  'https://evil.example.com/?next=https://zoom.us/j/1',
  'https://zoom.us/download',
  'https://zoom.us/u/abc',
  'https://zoom.us/j/',
  'https://teams.microsoft.com/l/channel/19',
  'https://teams.microsoft.com/meetings',
  'https://notteams.microsoft.com/l/meetup-join/1',
  'https://meet.google.com/',
  'https://webex.com/downloads',
  'https://help.webex.com/article/1',
  'http://zoom.us/j/1',
  'http://acme.zoom.us/j/123',
  'https://acme.zoom.us/j/123abc',
  'https://acme.zoom.us/j/abc',
  'https://acme.zoom.us./j/1',
  'https://z\u043E\u043Em.us/j/1',
  'https://\uFF5Aoom.us/j/1',
  'https://xn--zoom-1.zoom.us/j/1',
  'https://zoom.us%2eevil.example/j/1',
  'https://zoom.us/j/..%2f..%2foauth',
  `https://safelinks.protection.outlook.com.evil.example/?url=${encodeURIComponent(ZOOM)}`,
  `https://xsafelinks.protection.outlook.com/?url=${encodeURIComponent(ZOOM)}`,
  `https://127.0.0.1/?url=${encodeURIComponent(ZOOM)}`,
  'javascript:alert(1)',
  'file:///etc/passwd',
  'zoommtg://zoom.us/join?confno=1',
  'msteams:/l/meetup-join/1',
])('ignores unrelated links: %s', (url) => {
  expect(detectJoinLink({ location: url, bodyText: `<a href="${html(url)}">x</a> ${url}` })).toBeUndefined();
});

test.each([
  'javascript:alert(1)',
  'http://zoom.us/j/1',
  'zoommtg://zoom.us/join',
  'file:///x',
  'not a url',
  '',
])('an unusable online meeting field falls back: %s', (joinUrl) => {
  expect(detectJoinLink({ joinUrl, bodyText: ZOOM })).toEqual({ url: ZOOM, platform: 'zoom' });
  expect(detectJoinLink({ joinUrl })).toBeUndefined();
});

test('an unknown https address counts only in the online meeting field', () => {
  const url = 'https://meet.example.com/room';
  expect(detectJoinLink({ joinUrl: url })).toEqual({ url, platform: 'other' });
  expect(detectJoinLink({ location: url, bodyText: url })).toBeUndefined();
});

const LINK = 'https://acme.zoom.us/j/123';
test.each([
  ['https://acme.zoom.us/j/123?pwd=abc;Room 5', `${LINK}?pwd=abc`],
  ['https://acme.zoom.us/j/123?pwd=abc,Room 5', `${LINK}?pwd=abc`],
  ['https://acme.zoom.us/j/123?pwd=abc(Room 5)', `${LINK}?pwd=abc`],
  ['https://acme.zoom.us/j/123/?pwd=abc', `${LINK}?pwd=abc`],
  [`${LINK}\u200B`, LINK],
  [`${LINK}?pwd=abc\u200B`, `${LINK}?pwd=abc`],
  [`\u201C${LINK}\u201D`, LINK],
  [`\u2018${LINK}\u2019`, LINK],
  [`\u00AB${LINK}\u00BB`, LINK],
  [`${LINK}\u2026`, LINK],
  [`\uFF08${LINK}\uFF09`, LINK],
  [`\u300C${LINK}\u300D`, LINK],
  [`${LINK}?pwd=a\u202Egnp`, `${LINK}?pwd=a`],
  [`${LINK}\u0007x`, LINK],
  [`${LINK}\\nPassword: 1`, LINK],
  ['[https://acme.zoom.us/j/1](https://acme.zoom.us/j/1)', 'https://acme.zoom.us/j/1'],
  ['https://acme.zoom.us/j/123(pwd 5)', LINK],
  ['https://acme.zoom.us/my/ana(pwd 5)', 'https://acme.zoom.us/my/ana'],
  ['HTTPS://ACME.ZOOM.US:443/j/123', LINK],
])('a Zoom address in the location ends where it should: %j', (location, url) => {
  expect(detectJoinLink({ location })).toEqual({ url, platform: 'zoom' });
});

test.each([
  ['acme.zoom.us/j/123?pwd=a', 'https://acme.zoom.us/j/123?pwd=a'],
  ['Room 5;acme.zoom.us/j/123', LINK],
  ['(acme.zoom.us/j/123)', LINK],
])('a known host without a scheme counts in the location only: %j', (text, url) => {
  expect(detectJoinLink({ location: text })).toEqual({ url, platform: 'zoom' });
  expect(detectJoinLink({ bodyText: text })).toBeUndefined();
  expect(detectJoinLink({ joinUrl: text })).toBeUndefined();
});

test.each([
  'evil.example/acme.zoom.us/j/1',
  'https://evil.example/?a;acme.zoom.us/j/1',
  'ana@zoom.us/j/1',
  'evilzoom.us/j/1',
  'acme.zoom.us.evil.example/j/1',
  'javascript:acme.zoom.us/j/1',
  'meet.example.com/abc',
])('a host without a scheme must be a known one, on its own: %j', (location) => {
  expect(detectJoinLink({ location })).toBeUndefined();
});

test.each([
  `<!-- a --!><a href="${LINK}">x</a>`,
  `text <!-- no end ${LINK}`,
  `<!-- no end <!-- ${LINK}`,
  `<a title="<!--" href="${LINK}">x</a>`,
  `<a title="<!--" href="${LINK}">x</a><!-- y -->`,
  `<a title="a > b <!--" href="${LINK}">x</a><!-- y -->`,
  `<a title='<!--' href='${LINK}'>x</a><!-- y -->`,
  `<a title='a > b <!--' href='${LINK}'>x</a><!-- y -->`,
  `<!---> ${LINK} <!-- y -->`,
])('a comment hides no more than itself: %s', (bodyText) => {
  expect(detectJoinLink({ bodyText })).toEqual({ url: LINK, platform: 'zoom' });
  expect(detectJoinLink({ bodyText: htmlToText(bodyText) })).toEqual({ url: LINK, platform: 'zoom' });
});

test('what a closed comment holds stays hidden', () => {
  expect(detectJoinLink({ bodyText: `<a x=" <b> <c> <!-- ${LINK} --> " y=' <d>` })).toBeUndefined();
  // quotes that do not add up: from there on a tag ends at the first `>`
  expect(detectJoinLink({ bodyText: `<a " <b> <c> <!-- ${LINK} --> " ' <d>` })).toBeUndefined();
  for (const end of ['-->', '--!>'])
    expect(detectJoinLink({ bodyText: `<p title="x">a</p><!-- ${LINK} ${end} b` })).toBeUndefined();
});

const THREAD = 'https://teams.microsoft.com/l/meetup-join/19:meeting_ZT@thread.v2/0';
const RAW_CONTEXT = '{"Tid":"1-2","Oid":"a-b"}';
const FULL = `${THREAD}?context=%7B%22Tid%22:%221-2%22,%22Oid%22:%22a-b%22%7D`;
const onceEncoded = `https://nam01.safelinks.protection.outlook.com/?url=${encodeURIComponent(`${THREAD}?context=${RAW_CONTEXT}`)}&data=05%7C02`;
test('a Safe Link around a Teams link encoded once keeps the whole context', () => {
  const found = { url: FULL, platform: 'teams' };
  expect(detectJoinLink({ joinUrl: onceEncoded })).toEqual(found);
  expect(detectJoinLink({ location: onceEncoded })).toEqual(found);
  expect(detectJoinLink({ bodyText: `<a href="${html(onceEncoded)}">x</a>` })).toEqual(found);
});

test.each([
  [`${THREAD}?context=${RAW_CONTEXT}`, FULL],
  [`${THREAD}?context=${RAW_CONTEXT}&x=1`, `${FULL}&x=1`],
  [`${THREAD}?context=%7b%22Tid%22%3a%221%22}`, `${THREAD}?context=%7b%22Tid%22%3a%221%22%7D`],
  [`{${THREAD}?context=%7b%22Tid%22%3a%221%22%7d}`, `${THREAD}?context=%7b%22Tid%22%3a%221%22%7d`],
  [`${THREAD}?context={"a":{"b":"c"}}`, `${THREAD}?context=%7B%22a%22:%7B%22b%22:%22c%22%7D%7D`],
])('a raw Teams context is kept whole: %s', (text, url) => {
  for (const e of [
    { joinUrl: text },
    { location: text },
    { bodyText: text },
    { bodyText: `see ${text} now` },
  ])
    expect(detectJoinLink(e)).toEqual({ url, platform: 'teams' });
  if (text.startsWith('https://')) expect(detectJoinLink({ location: text.slice(8) })?.url).toBe(url);
});

test('a context that never closes is left alone and properly encoded links stay exact', () => {
  expect(detectJoinLink({ bodyText: `<a href="${THREAD}?context=%7b" title="}">x</a>` })?.url).toBe(
    `${THREAD}?context=%7b`,
  );
  for (const url of [TEAMS, FULL]) {
    expect(detectJoinLink({ joinUrl: url })?.url).toBe(url);
    expect(detectJoinLink({ location: safe(url) })?.url).toBe(url);
    expect(detectJoinLink({ bodyText: safe(safe(url)) })?.url).toBe(url);
  }
});

test.each([
  ['?uname=Ana%20(x)&pwd=q', '?uname=Ana%20(x)&pwd=q'],
  ['?uname=Ana,B&tk=zz', '?uname=Ana,B&tk=zz'],
  ['?uname=A,B&x=C,D&pwd=q', '?uname=A,B&x=C,D&pwd=q'],
  ['?uname=Ana\u2014B&pwd=q', '?uname=Ana%E2%80%94B&pwd=q'],
  ['?uname=Ana\u3002B&pwd=q\u2014join', '?uname=Ana%E3%80%82B&pwd=q'],
  ['?pwd=q\u2014join', '?pwd=q'],
  ['?pwd=q\u2014https://x.example/?a=1&b=2', '?pwd=q'],
  ['?uname=Ana;B&pwd=q;Room 5', '?uname=Ana;B&pwd=q'],
  ['?uname=Ana,B&pwd=q(Room 5)', '?uname=Ana,B&pwd=q'],
  ['?pwd=abc;Room 5', '?pwd=abc'],
  ['?pwd=abc,Room&Desk', '?pwd=abc'],
  ['?pwd=abc(Room &x=1', '?pwd=abc'],
])('a Zoom passcode is never lost: %s', (query, kept) => {
  expect(detectJoinLink({ location: `${LINK}${query}` })?.url).toBe(`${LINK}${kept}`);
  expect(detectJoinLink({ location: `https://acme.zoom.us/my/ana${query}` })?.url).toBe(
    `https://acme.zoom.us/my/ana${kept}`,
  );
});

test.each(['\u2014', '\u2013', '\u3002', '\u3001', '\uff0c', '\uff1b'])(
  'a link followed by %j is found',
  (mark) => {
    for (const text of [`${LINK}${mark}`, `${LINK}${mark}join`]) {
      expect(detectJoinLink({ location: text })).toEqual({ url: LINK, platform: 'zoom' });
      expect(detectJoinLink({ bodyText: text })).toEqual({ url: LINK, platform: 'zoom' });
    }
  },
);

test('a dash before the query still ends the address', () => {
  expect(detectJoinLink({ location: `${LINK}\u2014x?pwd=a&b=c` })?.url).toBe(LINK);
  expect(detectJoinLink({ bodyText: safe(`${LINK}?uname=Ana\u2014B&pwd=q`) })?.url).toBe(
    `${LINK}?uname=Ana%E2%80%94B&pwd=q`,
  );
  expect(detectJoinLink({ location: `acme.zoom.us/j/123?uname=Ana\u2014B&pwd=q` })?.url).toBe(
    `${LINK}?uname=Ana%E2%80%94B&pwd=q`,
  );
  expect(detectJoinLink({ joinUrl: 'https://meet.example.com/x\u2014y' })).toBeUndefined();
});

test('a dash ends an address in a Safe Link and after a host without a scheme, but not a Teams context', () => {
  expect(detectJoinLink({ bodyText: safe(`${MEET}\u2014join`) })?.url).toBe(MEET);
  expect(detectJoinLink({ location: 'meet.google.com/abc-defg-hij\u2014join' })?.url).toBe(MEET);
  const context = '%7B%22Tid%22:%221%22,%22s%22:%22a%E2%80%94b%22%7D';
  expect(detectJoinLink({ joinUrl: `${THREAD}?context={"Tid":"1","s":"a\u2014b"}` })?.url).toBe(
    `${THREAD}?context=${context}`,
  );
});

test('an apostrophe in an attribute without quotes hides no text', () => {
  expect(htmlToText("<p title=don't>Join it's here</p><b>x</b>")).toBe("Join it's here\nx");
  expect(htmlToText("<font face=O'Neil>a</font> it's <b title = 'x > y'>b</b>")).toBe("a it's b");
  expect(htmlToText('<a href="https://example.com/"x">label</a> "b"')).toBe(
    'label <https://example.com/> "b"',
  );
});

test('a Safe Link target must start with the address and ends where an address ends', () => {
  expect(detectJoinLink({ joinUrl: safe(`javascript:alert(1)//${LINK}`) })).toBeUndefined();
  expect(detectJoinLink({ bodyText: safe(`see ${LINK}`) })).toBeUndefined();
  expect(detectJoinLink({ bodyText: safe('https://acme.zoom.us/my/ana\u202egnp') })?.url).toBe(
    'https://acme.zoom.us/my/ana',
  );
  expect(detectJoinLink({ bodyText: safe(`${MEET} today`) })?.url).toBe(MEET);
});

test('a closing brace is not part of an address', () => {
  expect(detectJoinLink({ bodyText: '{https://acme.zoom.us/my/ana}' })?.url).toBe(
    'https://acme.zoom.us/my/ana',
  );
});

const MEET_LINK = { url: MEET, platform: 'meet' };
test('any address ends inside a Markdown link and before a backslash', () => {
  expect(detectJoinLink({ location: `[${MEET}](${MEET})` })).toEqual(MEET_LINK);
  expect(detectJoinLink({ location: `${MEET}\\nPassword` })).toEqual(MEET_LINK);
  expect(detectJoinLink({ location: `${MEET}\u2026` })).toEqual(MEET_LINK);
});

const OTHER = 'https://acme.zoom.us/j/9?pwd=ok';
const WRAPPED = 'https://nam01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fevil.example%2Fx';
test.each(['https://127.0.0.1/x', WRAPPED, 'https://z\u043E\u043Em.us/j/1', 'https://meet.example.com/room'])(
  'a known platform in the location wins over an unknown one in the field: %j',
  (joinUrl) => {
    expect(detectJoinLink({ joinUrl, location: OTHER })).toEqual({ url: OTHER, platform: 'zoom' });
    expect(detectJoinLink({ joinUrl, bodyText: OTHER })).toEqual({ url: OTHER, platform: 'zoom' });
  },
);

test('an unknown host in the field keeps its Safe Links wrapper', () => {
  expect(detectJoinLink({ joinUrl: WRAPPED })).toEqual({ url: WRAPPED, platform: 'other' });
});

test.each([
  'https://localhost/x',
  'https://localhost:443/x',
  'https://app.localhost/x',
  'https://intranet/x',
  'https://printer.local/x',
  'https://PRINTER.LOCAL/x',
  'https://nam01.safelinks.protection.outlook.com/?url=https%3A%2F%2Flocalhost%2Fx',
  'https://127.0.0.1/x',
  'https://127.1/x',
  'https://0x7f000001/x',
  'https://2130706433/x',
  'https://[::1]/x',
  'https://z\u043E\u043Em.us/j/1',
  'https://xn--zm-emcd.us/j/1',
  'https://a.xn--zm-emcd.us/j/1',
  'https://ana@meet.example.com/x',
  'https://meet.example.com:8443/x',
  'https://meet_x.example.com/x',
  'https://evil.example\\@zoom.us',
  'ht\ntps://meet.example.com/x',
  'https://nam01.safelinks.protection.outlook.com/?url=https%3A%2F%2F127.0.0.1%2Fx',
  'https://nam01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fana%40meet.example.com',
])('an address in the field that cannot be trusted is refused: %j', (joinUrl) => {
  expect(detectJoinLink({ joinUrl })).toBeUndefined();
});

test('a link in an HTML comment does not count', () => {
  const body = `<!-- <a href="https://old.zoom.us/j/111">x</a> --><a href="${LINK}">Join</a>`;
  expect(detectJoinLink({ bodyText: body })).toEqual({ url: LINK, platform: 'zoom' });
  expect(detectJoinLink({ bodyText: `<!--> ${LINK} <!-- x -->` })).toEqual({ url: LINK, platform: 'zoom' });
});

test('decodes HTML entities in the address', () => {
  expect(detectJoinLink({ bodyText: 'https&#58;//example&#x2e;zoom.us/j/1?a=1&amp;b=2' })?.url).toBe(
    'https://example.zoom.us/j/1?a=1&b=2',
  );
  expect(detectJoinLink({ bodyText: '&#9999999;&#x110000; &bogus;' })).toBeUndefined();
});

test('reads HTML as text and keeps link targets', () => {
  expect(
    htmlToText(
      '<!-- <p>no</p> --><head><title>t</title></head><p>Ana &amp; team</p><a href="https://example.com/?a=1&amp;b=2">notes</a>',
    ),
  ).toBe('Ana & team\nnotes <https://example.com/?a=1&b=2>');
  expect(htmlToText('1 &lt; 2 and 3 < 4')).toBe('1 < 2 and 3 < 4');
});

test('a letter whose lower case is longer does not shift the hidden parts', () => {
  expect(htmlToText('\u0130\u0130\u0130\u0130\u0130\u0130<style>x</style>abcdefgh')).toBe(
    '\u0130\u0130\u0130\u0130\u0130\u0130abcdefgh',
  );
  expect(htmlToText('a<STYLE>x</Style>b')).toBe('ab');
});

// Counted by hand and stopped at the limit: a recording spy would run out of memory on quadratic work.
function countScanned(work: () => void, limit: number): number {
  const real = String.prototype.indexOf;
  let scanned = 0;
  String.prototype.indexOf = function (this: string, what: string, from = 0) {
    const found = real.call(this, what, from);
    scanned += (found < 0 ? this.length : found) - from;
    if (scanned > limit) throw new Error(`more than ${limit} characters scanned`);
    return found;
  };
  try {
    work();
  } finally {
    String.prototype.indexOf = real;
  }
  return scanned;
}

// The lower bound: a count that missed the work would pass every test below.
test('the count sees the characters that are looked at', () => {
  const body = 'a'.repeat(100_000);
  expect(countScanned(() => htmlToText(body), 4 * body.length)).toBeGreaterThanOrEqual(body.length);
  expect(countScanned(() => withoutComments(body), 4 * body.length)).toBeGreaterThanOrEqual(body.length);
  const tags = '<a title="x">'.repeat(10_000);
  expect(countScanned(() => htmlToText(tags), 4 * tags.length)).toBeGreaterThanOrEqual(tags.length);
  expect(countScanned(() => withoutComments(tags), 4 * tags.length)).toBeGreaterThanOrEqual(tags.length);
  expect(() => countScanned(() => withoutComments(tags), 100)).toThrow('more than 100');
});

test.each(HOSTILE)('htmlToText looks at each character a bounded number of times: %j', (part) => {
  for (const body of bodies(part, 100_000))
    expect(countScanned(() => htmlToText(body), 4 * body.length)).toBeLessThanOrEqual(4 * body.length);
});

test.each(HOSTILE)('HTML is looked at a bounded number of times: %j', (part) => {
  for (const body of bodies(part, 100_000)) {
    expect(countScanned(() => withoutComments(body), 4 * body.length)).toBeLessThanOrEqual(4 * body.length);
  }
});

const LONG = [
  'https://',
  'https://zoom.us/j/1?',
  'https://a.webex.com/j.php?',
  'zoom.us/my/a?',
  'https://eur01.safelinks.protection.outlook.com/?url=',
];
test.each(LONG)('one address of 5 MB is no address and no error: %j', (start) => {
  const long = start + 'a'.repeat(5 << 20);
  for (const text of [
    long,
    `https://${long}`,
    `${start}${'&a=b'.repeat(5 << 18)}`,
    start + '\u2013'.repeat(5 << 20),
  ])
    for (const field of ['joinUrl', 'location', 'bodyText'] as const) {
      const found = detectJoinLink({ [field]: text });
      expect(found?.url.length ?? 0).toBeLessThan(100);
      expect(
        detectJoinLink({ [field]: `${text} https://meet.google.com/abc-defg-hij` })?.platform,
      ).toBeDefined();
    }
});

test('an address of 8,000 characters is one, a longer one is not cut to fit', () => {
  const address = (length: number) => `https://zoom.us/my/a?b=${'c'.repeat(length - 23)}`;
  expect(detectJoinLink({ bodyText: address(8000) })?.url).toBe(address(8000));
  expect(detectJoinLink({ bodyText: address(9000) })).toBeUndefined();
  expect(detectJoinLink({ joinUrl: address(9000) })).toBeUndefined();
  expect(detectJoinLink({ joinUrl: `https://example.com/${'c'.repeat(9000)}` })).toBeUndefined();
  const wrapped = (inner: string) =>
    `https://eur01.safelinks.protection.outlook.com/?url=${encodeURIComponent(inner)}`;
  expect(detectJoinLink({ bodyText: wrapped(address(7000)) })?.url).toBe(address(7000));
  // Encoding the context makes it longer than the wrapper allows.
  const context = `https://teams.microsoft.com/l/meetup-join/1/0?context={${'""'.repeat(950)}}`;
  const padded = `${context}&a=${'b'.repeat(4000)}`;
  expect(detectJoinLink({ bodyText: wrapped(padded) })?.url ?? '').not.toMatch(/b{1,3999}$/);
});

test.each([
  ['<a title= "a > b" href="https://zoom.us/j/1">x</a>', 'x <https://zoom.us/j/1>'],
  ['<a title=\t\n"a > b" href="https://zoom.us/j/1">x</a>', 'x <https://zoom.us/j/1>'],
  [`<a title=${' '.repeat(20)}"a > b" href="https://zoom.us/j/1">x</a>`, 'x <https://zoom.us/j/1>'],
])('white space between an equals sign and its quote still opens a value: %j', (html, text) => {
  expect(htmlToText(html)).toBe(text);
});

test.each(['a', 'A', '9', '_', '.', '~', '%', '-'])(
  'a parameter name with %j in it carries a dash in the value before it',
  (c) => {
    const url = `https://zoom.us/my/ana?title=a\u2013b&x${c}y=1`;
    expect(detectJoinLink({ bodyText: `Join ${url}` })?.url).toBe(url.replace('\u2013', '%E2%80%93'));
  },
);

test.each(['+', '!', '/', '='])('a parameter name with %j in it is no name', (c) => {
  // `&x!y=` is text that a person wrote, so the address ends at the dash.
  const text = `https://zoom.us/my/ana?title=a\u2013b&${c}y=1`;
  expect(detectJoinLink({ bodyText: text })?.url).toBe('https://zoom.us/my/ana?title=a');
});
