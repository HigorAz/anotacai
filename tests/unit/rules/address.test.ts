import { domainToASCII } from 'node:url';
import { describe, expect, test } from 'vitest';
import { matchRules, ruleProblem } from '../../../src/core/rules/rules.ts';
import type { CalendarEvent, Rule, RuleDecision } from '../../../src/shared/types.ts';
import { PACE } from '../pace.ts';

function event(...emails: (string | undefined)[]): CalendarEvent {
  return {
    id: 'uid-1:2026-11-24T18:00:00Z',
    providerId: 'graph',
    calendarId: 'work',
    title: 'Planning',
    start: '2026-11-24T15:00:00-03:00',
    end: '2026-11-24T16:00:00-03:00',
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: emails.map((email) => ({ email })),
    attendeesKnown: true,
  };
}

const seen = (written: string, effect: Rule['effect'], match: Rule['match']): RuleDecision =>
  matchRules(event(written), [{ id: 'r', effect, match }]);
const both = (address: string): Rule['match'][] => [
  { attendeeEmail: address },
  { attendeeDomain: address.slice(address.lastIndexOf('@') + 1) },
];
const ana = 'ana@example.com';

function expectProtected(written: string, address: string) {
  for (const match of both(address)) {
    expect(seen(written, 'never-record', match)).toMatchObject({ record: 'never', uncheckedRules: [] });
    expect(seen(written, 'block-summary', match)).toMatchObject({ summary: 'block', uncheckedRules: [] });
  }
}

function expectPermitted(written: string, address: string, permitted: boolean) {
  for (const match of both(address)) {
    expect(seen(written, 'auto-record', match).record).toBe(permitted ? 'auto' : 'ask');
    expect(seen(written, 'allow-summary', match).summary).toBe(permitted ? 'allow' : 'ask');
    expect(seen(written, 'full-screen-alert', match).alert).toBe(permitted ? 'full-screen' : 'card');
  }
}

// Asked, not recorded on its own, and reported.
function expectUnknown(written: string, match: Rule['match']) {
  const auto: Rule = { id: 'a', effect: 'auto-record', match: { calendarId: 'work' } };
  const never: Rule = { id: 'n', effect: 'never-record', match };
  expect(matchRules(event(written), [auto, never])).toMatchObject({ record: 'ask', uncheckedRules: ['n'] });
  const block: Rule = { id: 'b', effect: 'block-summary', match };
  expect(matchRules(event(written), [block])).toMatchObject({ summary: 'block', uncheckedRules: ['b'] });
}

function expectAbsent(written: string, match: Rule['match']) {
  expect(seen(written, 'never-record', match)).toMatchObject({ record: 'ask', uncheckedRules: [] });
  expect(seen(written, 'block-summary', match)).toMatchObject({ summary: 'ask', uncheckedRules: [] });
}

// Invisible, or letters, digits or dots in a compatibility form
const gluing = [
  '\u200b',
  '\u200d',
  '\u00ad',
  '\u2060',
  '\ufeff',
  '\u202e',
  '\u2122',
  '\u2026',
  '\u2460',
  '\u24b6',
  '\u2024',
];

const elsewhere: Rule['match'][] = both('nobody@example.org');

describe('rules that protect search', () => {
  const marks = [...'|\'*&{}!?#$%^~`"\\/=:;,<>()[]_@ \t\n', '\u201c', '\u2019', '\u3002', '\ud83c\udf89'];
  test.each(marks)('an address glued by %j is found, and permits nothing', (mark) => {
    for (const written of [`x${mark}${ana}${mark}y`, `x${mark}${ana}`, `${ana}${mark}y`]) {
      expectProtected(written, ana);
      expect(seen(written, 'auto-record', { attendeeEmail: ana }).record).toBe('ask');
      // With one of these it is one longer address at that domain.
      if (!"_%'".includes(mark)) expectPermitted(written, ana, false);
    }
    expectProtected(`${mark}${ana}${mark}`, ana);
  });

  test.each<[string, string[]]>([
    ['"ACME\\ana@example.com"', [ana]],
    ['"ACME\\ana@example.com', [ana]],
    ['"\\x@evil.com" <ana@example.com>', ['x@evil.com', ana]],
    ['bob@example.net "ana"@example.com', [ana, 'bob@example.net']],
    ['bob@example.net "an\\a"@example.com', [ana, 'bob@example.net']],
    ['bob@example.net ana@"example".com', [ana, 'bob@example.net']],
    ['"a"na@example.com <bob@example.net>', [ana, 'bob@example.net']],
    ['bob@example.net ana\uff20example.com', [ana, 'bob@example.net']],
    ['ana\ufe6bexample.com <bob@example.net>', [ana, 'bob@example.net']],
    ['\uff41\uff4e\uff41@example\uff0ecom bob', [ana]],
    ['=?utf-8?q?ana@example.com?=', [ana]],
    ['_ana@example.com_', [ana]],
    ['ana@example.com-', [ana]],
    ['ana@example.com.', [ana]],
    ['ana@example.com. Thanks', [ana]],
    ['ana@example.com- Thanks', [ana]],
    ['ana@example.com_\u00e9t\u00e9', [ana]],
    ['ana@example.com@evil.com', [ana]],
    ['ana@example.com <mailto:bob@example.net>', [ana, 'bob@example.net']],
    ['ana@example.com (old) ana@example.com.br', [ana, 'ana@example.com.br']],
    ['joana@example.com ana@example.com', [ana, 'joana@example.com']],
  ])('%j holds %j, and permits none of them', (written, addresses) => {
    for (const address of addresses) {
      expectProtected(written, address);
      expectPermitted(written, address, false);
    }
  });

  test.each([
    'an\u200ba@example.com',
    'ana\u200d@exam\u00adple.com',
    '\u202eana@example.com\u202c',
    '\u2066ana\u2069@example.com',
    'ana@example\u2060.com',
    '\ufeffANA@Example.COM',
  ])('invisible characters hide nothing: %j', (written) => {
    expectProtected(written, ana);
    expectPermitted(written, ana, true);
    expectProtected(ana, written); // in the rule too
  });

  test('letters in compatibility forms are letters, upper case ones too', () => {
    expectProtected('\u{1d400}\u{1d5ad}a@example.com', ana); // mathematical A and N
    expectProtected('bob@example.net "\u{1d400}na@example.com"', ana);
  });

  test.each(gluing)('%j does not glue an address to other text', (mark) => {
    for (const address of [ana, 'ana@ex\u00e2mple.com', 'jo\u00e3o@example.com'])
      for (const written of [`bob${mark}${address}`, `${address}${mark}x`, `bob${mark}${address}${mark}x`]) {
        for (const value of [written, written.normalize('NFD'), `"Bob" ${written} <bob@example.net>`]) {
          expectProtected(value, address);
          expect(seen(value, 'auto-record', { attendeeEmail: address }).record).toBe('ask');
          expect(matchRules(event(value), [], address).gongOnCall).toBe(true);
        }
      }
  });

  test('two different signs around an address do not glue it', () => {
    for (const address of [ana, 'ana@ex\u00e2mple.com']) {
      expectProtected(`bob\u200b${address}\u2122x`, address);
      expectProtected(`bob\u2460${address}\u200bx`, address);
      expectProtected(`bob@example.net x\u200b"ana"${address.slice(3)}\u2122x`, address);
    }
  });

  test('signs, invisible characters and upper case come together', () => {
    for (const written of [
      'x\u200bANA\uff20example.com',
      'an\u200bA\uff20example.com',
      '\u2460ANA@Example.com',
      'x\u200bANA@example.com\u2122x',
      '\u2460AN\u200bA@example.com\u2122x',
    ])
      expectProtected(written, ana);
  });

  test('an invisible character inside an address still hides nothing', () => {
    expectProtected('an\u200ba@example.com\u2122x', ana);
    expectAbsent('jo\u200b.ana@example.com', { attendeeEmail: ana }); // known limit: after . + or -
  });

  test('a fullwidth at sign is one', () => {
    expectProtected('ana\uff20example.com', ana);
    expectPermitted('ana\uff20example.com', ana, true);
    expectProtected('Ana <ana\uff20example.com> x', ana);
    expectPermitted('Ana <ana\uff20example.com> x', ana, false);
  });

  test.each([
    ['joana@example.com', ana],
    ['7ana@example.com', ana],
    ['x.ana@example.com', ana],
    ['x+ana@example.com', ana],
    ['x-ana@example.com', ana],
    ['\u00e9ana@example.com', ana],
    ['ana@example.company', ana],
    ['ana@example.com1', ana],
    ['ana@example.com\u00e9', ana],
    ['ana@example.com.br', ana],
    ['ana@example.com-x.net', ana],
    ['ana@sub.example.com', ana],
  ])('a longer address is another address: %s', (written, address) => {
    expectAbsent(written, { attendeeEmail: address });
    expectPermitted(written, 'ana@example.com.invalid', false);
    expect(seen(written, 'auto-record', { attendeeEmail: address }).record).toBe('ask');
  });

  test('letters outside the basic plane are letters', () => {
    expect(seen('\u{20bb7}ana@example.com', 'never-record', { attendeeEmail: ana }).record).toBe('ask');
    expect(seen('ana@example.com\u{20bb7}', 'never-record', { attendeeEmail: ana }).record).toBe('ask');
  });

  test.each([
    ['Ana <Acme> <ana@example.com>', 'acme.com'],
    ['Ana <ana@example.com> <Acme>', 'acme.com'],
    ['acme.com <ana@example.com>', 'acme.com'], // a name, not after an @
    ['www.acme.com <ana@example.com>', 'acme.com'], // the @ comes after it
    ['ana@notacme.com', 'acme.com'],
    ['ana@acme.com.br', 'acme.com'],
    ['ana@acme.community', 'acme.com'],
    ['ana@acme.com-x.net', 'acme.com'],
    ['ana@not-acme.com', 'acme.com'],
  ])('%s is not at %s', (written, attendeeDomain) => {
    expectAbsent(written, { attendeeDomain });
    expect(seen(written, 'auto-record', { attendeeDomain }).record).toBe('ask');
  });

  test.each([
    'ana@acme.com',
    'ana@mail.eu.acme.com',
    '@acme.com',
    '"ana souza"@acme.com',
    'ana@acme.com-',
    'bob@example.net, see www.acme.com',
    'ana@"acme.com"',
    'bob@example.net ana@\\acme.com',
  ])('%s is at acme.com', (written) => {
    expect(seen(written, 'never-record', { attendeeDomain: 'acme.com' }).record).toBe('never');
    expect(seen(written, 'block-summary', { attendeeDomain: 'acme.com' }).summary).toBe('block');
  });

  test.each(['ana@ex\u00e2mple.com', 'ana@xn--exmple-xta.com', 'ana@EXA\u0302MPLE.com'])(
    'an international domain is one domain in either spelling: %s',
    (written) => {
      for (const other of ['ana@ex\u00e2mple.com', 'ana@xn--exmple-xta.com']) {
        expectProtected(written, other);
        expectPermitted(written, other, true);
        expectProtected(`x|${written}_`, other);
        expectProtected(`${written}\u3002`, other);
      }
      expectProtected('ana@ex\u00e2mple.com_\u00e9', written);
      expectProtected('x\\ana@ex\u00e2mple.com', written); // the backslash is the boundary
      expectProtected('bob@example.net "ana"@ex\u00e2mple.com', written);
      expect(seen(written, 'never-record', { attendeeEmail: 'ana@example.com' }).record).toBe('ask');
    },
  );

  test('spellings may be mixed, and an ideographic full stop is a dot', () => {
    for (const written of ['a@\u00e2.xn--exmple-xta.com', 'a@\u00e2\u3002ex\u00e2mple.com'])
      for (const end of ['', '_\u00e9']) expectProtected(written + end, 'a@\u00e2.ex\u00e2mple.com');
  });

  test.each([
    'Recorder <recorder@gong.example.com>',
    'cn=recorder@gong.example.com',
    'x|recorder@gong.example.com|y',
    'bob@example.net "recorder"@gong.example.com',
  ])('Gong is found by the same search: %s', (written) => {
    const gong = (address: string) => matchRules(event(written), [], address).gongOnCall;
    expect(gong('recorder@gong.example.com')).toBe(true);
    expect(gong('SMTP:Recorder@Gong.example.com')).toBe(true);
    expect(gong('corder@gong.example.com')).toBe(false);
    expect(gong('recorder@gong.example.co')).toBe(false);
    expect(gong('gong.example.com')).toBe(false); // not an address
  });
});

describe('a domain in Unicode is found where its ASCII spelling would be lost', () => {
  const taro = 'taro@\u65e5\u672c.jp';
  const exa = 'ana@ex\u00e2mple.com';
  test.each<[string, string]>([
    [`${taro}\u3002\u3088\u308d\u3057\u304f`, taro],
    [`${taro}\uff61\u3088\u308d\u3057\u304f`, taro],
    ['taro@\u65e5\u672c\u3002jp\u3002\u3088\u308d\u3057\u304f', taro],
    [`${exa}\u3002\u3088\u308d\u3057\u304f`, exa],
    ['ana@ex\u00e2mple\u3002com\u3002\u3088\u308d\u3057\u304f', exa],
    ['ana@example\u3002com\u3002\u3088\u308d\u3057\u304f', ana],
    ['ana@mail\u3002example\u3002com\u3002\u3088', 'ana@mail.example.com'],
    [`${taro}\u0338`, taro],
    [`${exa}\u0338`, exa],
    [`${ana}\u0338`, ana],
    [`@\u0130${exa}`, exa],
    [`@\u0130${ana}`, ana],
    [`bob@example.net ${exa.normalize('NFD')}\u0338`, exa],
  ])('%j holds %j', (written, address) => {
    const at = address.indexOf('@') + 1;
    const domain = address.slice(at);
    const ascii = address.slice(0, at) + domainToASCII(domain);
    for (const spelling of [address, ascii, address.toUpperCase(), address.replace('.', '\u3002')]) {
      expectProtected(written, spelling);
      expect(matchRules(event(written), [], spelling).gongOnCall).toBe(true);
    }
    expect(seen(written, 'auto-record', { attendeeEmail: address }).record).toBe('ask');
    const below = written.replace(address, `x@mail.${domain}`);
    expect(seen(below, 'never-record', { attendeeDomain: domain }).record).toBe('never');
  });

  test.each([
    ['taro@\u65e5\u672c.jp.\u3088', taro],
    ['taro@\u65e5\u672c.jpx', taro],
    ['xtaro@\u65e5\u672c.jp', taro],
  ])('%j does not hold %j', (written, address) => {
    expectAbsent(written, { attendeeEmail: address });
  });

  test.each<[string, string]>([
    ['x@mail\u3002\u65e5\u672c\u3002jp\u3002\u3088\u308d\u3057\u304f', '\u65e5\u672c.jp'],
    ['ana@mail\u3002example\u3002com\u3002\u3088\u308d\u3057\u304f', 'example.com'],
    ['ana@mail.eu\u3002example\u3002com\u3002\u3088', 'example.com'],
    ['ana@mail\u3002example.com_\u3088', 'example.com'],
    ['ana@mail\uff61example\uff61com\uff61\u3088', 'example.com'],
    ['x@example\u3002com\u3002\u05d0b', 'example.com'], // holds no dot of its own
  ])('%j is under %j after an ideographic full stop', (written, attendeeDomain) => {
    expect(seen(written, 'never-record', { attendeeDomain }).record).toBe('never');
    expect(seen(written, 'block-summary', { attendeeDomain }).summary).toBe('block');
    expect(seen(written, 'auto-record', { attendeeDomain }).record).toBe('ask');
  });

  test('a Unicode domain starts after an @ or a dot', () => {
    expectAbsent('taro@x\u65e5\u672c.jp', { attendeeDomain: '\u65e5\u672c.jp' });
    expectUnknown('\u65e5\u672c.jp', { attendeeDomain: '\u65e5\u672c.jp' });
  });

  test('a Unicode domain is found where nothing can be spelled in ASCII', () => {
    expectProtected('taro@\u65e5\u672c.jp\u3002\u05d0b', taro);
  });

  test('a domain is spelled in ASCII every time it comes, and after a dash', () => {
    const mixed = 'a@\u00e2.xn--exmple-xta.com';
    expectProtected(`x${mixed}, ${mixed}`, 'a@\u00e2.ex\u00e2mple.com');
    expectPermitted('ana@my-ex\u00e2mple.com', 'ana@my-ex\u00e2mple.com', true);
  });
});

describe('percent escapes', () => {
  test.each<[string, string]>([
    ['mailto:%22Souza%22%20%3Cana@example.com%3E', ana],
    ['mailto:ana%2Bnews@example.com', 'ana+news@example.com'],
    ['mailto:ana%2bnews@example.com', 'ana+news@example.com'],
    ['mailto:%20ana@example.com', ana],
    ['mailto:jo%C3%A3o@example.com', 'jo\u00e3o@example.com'],
    ['mailto:joa%CC%83o@example.com', 'jo\u00e3o@example.com'],
    ['ana%40example.com', ana],
    ['bob@example.net ana%40example.com', ana],
    ['%61%6E%61%40example%2Ecom', ana],
    ['%2561na%2540example.com', ana], // twice
    ['bob@example.net %2520ana@example.com', ana],
    ['%FF%20ana@example.com', ana], // an invalid sequence stays
    ['%C3%20%41na@example.com', ana], // a lead byte alone does not take what follows
    ['%ED%A0%80%20ana@example.com', ana], // half a pair
    ['%C0%A0%20ana@example.com', ana], // too long a form
    ['%F4%90%80%80%20ana@example.com', ana], // beyond the last character
    ['%E3%81%82%20ana@example.com', ana],
    ['%E2%80%99ana@example.com', ana],
    ['%F0%9F%8E%89ana@example.com', ana],
    ['x%E2%80%8Bana@example.com', ana], // an invisible character
    ['an%E2%80%8Ba@example.com', ana],
    ['an%00a@example.com', ana],
    ['\uff0520ana@example.com', ana], // a fullwidth percent sign
    ['%\u200b20ana@example.com', ana],
    ['%22an%5Ca%22@example.com', ana],
    ['\u2122an%61@example.com', ana], // a sign before decoding
    ['x\u200ban%61@example.com', ana],
    ['a%2541@example.com', 'a%41@example.com'], // decoded once only
    ['%20taro@%E6%97%A5%E6%9C%AC.jp', 'taro@\u65e5\u672c.jp'],
  ])('%j holds %j, and permits nothing', (written, address) => {
    expectProtected(written, address);
    expectPermitted(written, address, false);
    expect(matchRules(event(written), [], address).gongOnCall).toBe(true);
  });

  test.each([
    'a%20b@example.com',
    'Ana%20Souza <ana@example.com>',
    'x%41@example.com',
    '"%41" <ana@example.com>',
    'mailto:%61na@example.com',
    '\uff0541 <ana@example.com>',
  ])('%j permits nothing', (written) => {
    for (const address of [
      ana,
      'a%20b@example.com',
      'x%41@example.com',
      'xa@example.com',
      '%61na@example.com',
    ])
      expectPermitted(written, address, false);
  });

  test.each(['50%ana@example.com', 'a%2@example.com', 'a%zz@example.com', '100% <a%2@example.com>'])(
    '%j has no escape, and permits',
    (written) => {
      const address = /[^ <>]+@[^>]+/.exec(written)?.[0] as string;
      expectPermitted(written, address, true);
      expectProtected(written, address);
    },
  );

  test('what is decoded can make a person unknown, and so can a third layer', () => {
    const match = { attendeeEmail: 'nobody@example.org' };
    for (const hidden of [
      '%22x%22%40example.net',
      'x%40%5B10.0.0.1%5D',
      'x%40acme',
      'x%2525252540example.net',
      'x%25254a\u0301', // normalizing would hide the last layer
      'x%2540acme',
    ])
      expectUnknown(`bob@example.com ${hidden}`, match);
    for (const known of ['a%20b', 'a%2520b', '%FF', 'x%40example.net'])
      expectAbsent(`bob@example.com ${known}`, match);
  });

  test('an escape that normalizing decoded text makes is not read, so the person is unknown', () => {
    const match = { attendeeEmail: ana };
    for (const written of [
      '%EF%BC%8520ana@example.com',
      'mailto:%25\u200320ana@example.com',
      'mailto:%25\u200b20ana@example.com',
      'bob@example.net %25EF%25BC%258520ana@example.com',
      '%25%EF%BC%92%EF%BC%90ana@example.com',
    ])
      expectUnknown(written, match);
  });

  test('the text before decoding counts too', () => {
    expectProtected('a%41@example.com', 'a%41@example.com');
    expectAbsent('joana%20@example.com', { attendeeEmail: ana });
  });
});

describe('control characters', () => {
  test.each(['\0', '\u0001', '\u001b', '\u007f', '\u0085', '\u009f'])('%j shows nothing', (mark) => {
    expectProtected(`an${mark}a@exam${mark}ple.com`, ana);
    expectPermitted(`an${mark}a@example.com`, ana, true);
    expectProtected(ana, `an${mark}a@example.com`);
    expectProtected(`bob${mark}${ana}`, ana);
    expectProtected(`${ana}${mark}x`, ana);
    expect(seen(`bob${mark}${ana}`, 'auto-record', { attendeeEmail: ana }).record).toBe('ask');
  });

  test.each(['\t', '\n', '\v', '\f', '\r'])('%j does too, but also ends a word', (mark) => {
    expectProtected(`an${mark}a@exam${mark}ple.com`, ana);
    expectProtected(`bob${mark}${ana}${mark}x`, ana);
    for (const written of [`an${mark}a@example.com`, `bob${mark}${ana}`, `bob@example.net${mark}${ana}`]) {
      expectPermitted(written, ana, false);
      expectPermitted(written, 'bobana@example.com', false);
    }
    expectProtected(`bob${mark}an\u200ba@example.com`, ana);
    expectProtected(`an${mark}a\uff20example.com`, ana);
    expectPermitted(`Ana${mark}Souza <${ana}>${mark}`, ana, true);
  });
});

describe('unknown people', () => {
  test.each([
    'ana@[10.0.0.1]',
    'ana(x)@example.net',
    'ana@(x)example.net',
    '"ana souza"@example.net',
    "'ana souza'@example.net",
    'ana@"example.net"',
    '<ana>@example.net',
    '{ana}@example.net',
    '\u201cana souza\u201d@example.net',
    'ana@\u00abexample.net\u00bb',
    'ana@acme',
    'ana@exa/mple.com',
    'ana@example(x).net',
    'ana@.example.net',
    'ana@example..net',
    'ana@example.net.\u05d0b',
    'ana@\u05d0b.com', // cannot be spelled in ASCII
    `ana@${'\u00e9'.repeat(64)}.com`,
    `ana@${'\u00e9.'.repeat(140)}com`,
  ])('%s is unknown, alone and beside an address', (written) => {
    for (const value of [written, `bob@example.com ${written}`, `${written} <bob@example.com>`]) {
      for (const match of elsewhere) expectUnknown(value, match);
      expectPermitted(value, 'nobody@example.org', false);
    }
    expectPermitted(`bob@example.com ${written}`, 'bob@example.com', false);
    expectPermitted(`${written} <bob@example.com>`, 'bob@example.com', false);
    // Someone who can be read is still found.
    expectProtected(`bob@example.com ${written}`, 'bob@example.com');
  });

  test.each(['Ana Souza', '', '  ', '@ana', 'Ana @ Acme', 'example.com', '@', '\u200b'])(
    'a value without an address is unknown: %j',
    (written) => {
      for (const match of elsewhere) expectUnknown(written, match);
    },
  );

  test.each([
    'Ana @ana <ana@example.com>',
    'Ana @ Acme <ana@example.com>',
    'x ana@example.com.',
    'smtp:mailto:ana@example.com',
    'Team: ana@example.com',
    'Ana <ana@example.com> <Acme>',
    'ana@example.com <mailto:ana@example.com>',
    'ana@example.com... thanks',
    '|ana@example.com|',
    'ana@example.com, bob@example.net',
  ])('a value with a plain address is known: %s', (written) => {
    for (const match of elsewhere) expectAbsent(written, match);
  });

  test('a domain in a value without an @ is not found, and the person is unknown', () => {
    expectUnknown('www.acme.com', { attendeeDomain: 'acme.com' });
  });

  test('the limit of 1000 counts before and after normalization', () => {
    const at = (written: string) => seen(written, 'never-record', { attendeeEmail: ana });
    expect(at(`${' '.repeat(985)}${ana}`).record).toBe('never');
    expect(at(`${' '.repeat(986)}${ana}`)).toMatchObject({ record: 'ask', uncheckedRules: ['r'] });
    expect(at(`${'\u200b'.repeat(986)}${ana}`)).toMatchObject({ record: 'ask', uncheckedRules: ['r'] });
    expect(at(`${'\ufdfa'.repeat(54)} ${ana}`).record).toBe('never'); // 18 characters each
    expect(at(`${'\ufdfa'.repeat(55)} ${ana}`)).toMatchObject({ record: 'ask', uncheckedRules: ['r'] });
  });
});

describe('rules that permit need a plain shape', () => {
  const ordinary: [string, string][] = [
    // Google and plain iCalendar
    ['ana@example.com', ana],
    ['Ana@Example.com', ana],
    [' ana@example.com\r\n', ana],
    ['mailto:ana@example.com', ana],
    ['MAILTO:Ana@Example.com', ana],
    ['ana.souza+news@mail.example.co', 'ana.souza+news@mail.example.co'],
    ['ana_souza-2@example.com', 'ana_souza-2@example.com'],
    ['50%ana@example.com', '50%ana@example.com'],
    ["o'brien@example.com", "o'brien@example.com"],
    ["Ana O'Brien <o'brien@example.com>", "o'brien@example.com"],
    ['jo\u00e3o@example.com', 'jo\u00e3o@example.com'],
    ['Jo\u00e3o <joa\u0303o@example.com>', 'jo\u00e3o@example.com'],
    ['ana@ex\u00e2mple.com', 'ana@xn--exmple-xta.com'],
    ['ana@my_host.example.com', 'ana@my_host.example.com'],
    ['1234567@example.com', '1234567@example.com'],
    // Rooms and resources
    ['c_188a7e@resource.calendar.example.com', 'c_188a7e@resource.calendar.example.com'],
    ['Sala 3 - Lisboa <sala3@example.com>', 'sala3@example.com'],
    ['Sala 3 (10 lugares) <sala3@example.com>', 'sala3@example.com'],
    ['Room 4/5: Video, TV <room45@example.com>', 'room45@example.com'],
    ['"Room 4, 2nd floor" <room4@example.com>', 'room4@example.com'],
    ['HQ-5-Boardroom [VC] <hq-5@example.com>', 'hq-5@example.com'],
    ['#2 Focus Room <focus2@rooms.example.com>', 'focus2@rooms.example.com'],
    // Outlook and Exchange
    ['SMTP:ana@example.com', ana],
    ['smtp:Ana@Example.com', ana],
    ['Ana Souza <ana@example.com>', ana],
    ['Ana<ana@example.com>', ana],
    ['Souza, Ana <ana@example.com>', ana],
    ['"Souza, Ana" <ana@example.com>', ana],
    ['"Ana Souza" <ana@example.com>', ana],
    ['" Ana Souza " <ana@example.com>', ana],
    ["'Ana Souza' <ana@example.com>", ana],
    ["'ana@example.com'", ana],
    ['ana@example.com <ana@example.com>', ana],
    ['"ana@example.com" <ana@example.com>', ana],
    ['"ANA@example.com" <Ana@Example.com>', ana],
    ['Ana Souza | Acme <ana@example.com>', ana],
    ['Ana <Acme> <ana@example.com>', ana],
    ['Ana Souza (Acme, Inc.) <ana@example.com>', ana],
    ['Ana Souza - Acme & Co. <ana@example.com>', ana],
    ['Dr. Ana Souza, PhD <ana@example.com>', ana],
    ['Ana Souza; Sales <ana@example.com>', ana],
    ['Ana Souza [EXT] <ana@example.com>', ana],
    ['EXT: Ana Souza <ana@example.com>', ana],
    // Guests
    ['Ana Souza <ana@example.com> (Guest)', ana],
    ['Ana Souza <ana@example.com>(Guest)', ana],
    ['"Souza, Ana" <ana@example.com> (External)', ana],
    ['Ana Souza <ana@example.com> (Convidada)', ana],
    ['ana@example.com <ana@example.com> (Guest)', ana],
    ['Ana (Guest) <ana@example.com>', ana],
    // Zoom and other names
    ['Ana Souza (she/her) <ana@example.com>', ana],
    ["Ana's iPhone <ana@example.com>", ana],
    ['\u5c71\u7530\u592a\u90ce <ana@example.com>', ana],
    ['\u0410\u043d\u043d\u0430 <ana@example.com>', ana],
    ['Ana \ud83c\udf89 <ana@example.com>', ana],
    ['Ana\u00a0Souza <ana@example.com>', ana],
    ['Ana \u201cAJ\u201d Souza <ana@example.com>', ana],
    ['Ana\u2019s team <ana@example.com>', ana],
    ['\u200bAna Souza <ana@example.com>\u200b', ana],
    ['Ana <ana-souza@sub.mail.example.com>', 'ana-souza@sub.mail.example.com'],
  ];

  test('there are at least 50 ordinary forms', () => {
    expect(new Set(ordinary.map(([written]) => written)).size).toBeGreaterThanOrEqual(50);
  });

  test.each(ordinary)('%j permits %s, and is known', (written, address) => {
    expectPermitted(written, address, true);
    expectProtected(written, address);
    for (const match of elsewhere) expectAbsent(written, match);
    expectPermitted(written, 'nobody@example.org', false);
    const organizer = { ...event(), organizer: { email: written } };
    const auto: Rule = { id: 'a', effect: 'auto-record', match: { attendeeEmail: address } };
    expect(matchRules(organizer, [auto]).record).toBe('auto');
  });

  // Readable, but not one of the shapes: the owner is asked.
  test.each([
    '<ana@example.com>',
    '"" <ana@example.com>',
    '"ana@example.com"',
    '""ana@example.com" <ana@example.com>',
    "'ana@example.com' <ana@example.com>",
    "'ana@example.com",
    "ana@example.com'",
    'Ana <mailto:ana@example.com>',
    'Ana <smtp:ana@example.com>',
    'ana@example.com <mailto:ana@example.com>',
    'smtp:mailto:ana@example.com',
    'sip:ana@example.com',
    'mailto:ana@example.com?subject=x',
    'mailto: ana@example.com',
    'Team: ana@example.com',
    'Ana Souza ana@example.com',
    'ana@example.com (Ana)',
    'ana@example.com Ana',
    'ana@example.com;',
    'ana@example.com.',
    'ana@example.com ana@example.com',
    'Ana < ana@example.com >',
    'Ana <ana@example.com>,',
    'Ana <ana@example.com> Acme',
    'Ana <ana@example.com> <Acme>',
    'Ana <ana@example.com> (external guest)',
    'Ana <ana@example.com> (guest) (guest)',
    'Ana <ana@example.com> ()',
    'Ana <ana@example.com> (42)',
    `Ana <ana@example.com> (${'x'.repeat(21)})`,
    'Ana <ana@example.com> [Guest]',
    'Ana [ana@example.com]',
    'Ana "AJ" Souza <ana@example.com>',
    '"Ana "AJ" Souza" <ana@example.com>',
    '"Ana" Souza <ana@example.com>',
    '"Ana <ana@example.com>',
    'Ana\\Acme <ana@example.com>',
    '"Ana \\"AJ\\" Souza" <ana@example.com>',
    'Ana (@ana) <ana@example.com>',
    'Ana @ Acme <ana@example.com>',
    'Ana @ana <ana@example.com>',
    'ana@example.com <bob@example.net>',
    'bob@example.net <ana@example.com>',
    'Ana <ana@example.com> <ana@example.com>',
    '<ana@example.com> <ana@example.com>',
    'r&ana@example.com',
    '50=ana@example.com',
  ])('%j permits nothing, and still protects', (written) => {
    expectPermitted(written, ana, false);
    expectProtected(written, ana);
  });

  test('a short word after the address has up to 20 letters', () => {
    expectPermitted(`Ana <ana@example.com> (${'x'.repeat(20)})`, ana, true);
  });

  test('a domain rule permits the domain and those under it, not a longer name', () => {
    const at = (written: string, attendeeDomain: string) =>
      seen(written, 'auto-record', { attendeeDomain }).record;
    expect(at('Ana <ana@eu.mail.acme.com>', 'acme.com')).toBe('auto');
    expect(at('ana@notacme.com', 'acme.com')).toBe('ask');
    expect(at('ana@acme.com.br', 'acme.com')).toBe('ask');
    expect(at('ana@eu.acme.com, x', 'acme.com')).toBe('ask');
  });
});

describe('addresses and domains in rules', () => {
  const problem = (match: Rule['match']) => ruleProblem({ id: 'r', effect: 'never-record', match });

  test.each([
    'ana@example.com',
    ' Ana@Example.com ',
    'SMTP:ana@example.com',
    '<ana@example.com>',
    '<mailto:ana@example.com>',
    'Ana <Acme> <ana@example.com>',
    '"Souza, Ana" <ana@example.com>',
    '"ana@example.com" <ana@example.com>',
  ])('%j is one address', (attendeeEmail) => {
    expect(problem({ attendeeEmail })).toBeUndefined();
    expect(seen(ana, 'never-record', { attendeeEmail }).record).toBe('never');
    expect(seen('joana@example.com', 'never-record', { attendeeEmail }).record).toBe('ask');
  });

  test.each([
    '"ana@example.com"',
    "'ana@example.com'",
    "'ana@example.com",
    '"<ana@example.com>"',
    '"Ana <ana@example.com>" Ana',
    '"ana"@example.com',
    'ana@[10.0.0.1]',
    'ana(x)@example.com',
    'ana@acme',
    'ana@example.com.',
    'ana@example.com bob@example.net',
    'bob@example.net <ana@example.com>',
    'Ana (@ana) <ana@example.com>',
    'Ana <ana@example.com> (Guest)',
    'ana@example.com>',
    'ana@example.com@example.net',
    'cn=ana@example.com',
    'r&d@example.com',
    'Ana',
    '',
    `${'\ufb03'.repeat(400)}@example.com`, // over 1000 characters when spelled out
  ])('%j is not one address, so the rule fails closed', (attendeeEmail) => {
    expect(problem({ attendeeEmail })).toBe('The attendee email is not an email address.');
    expect(seen(ana, 'never-record', { attendeeEmail })).toMatchObject({ uncheckedRules: ['r'] });
    expect(matchRules(event(attendeeEmail), [], attendeeEmail).gongOnCall).toBe(false);
  });

  test.each(['example.com', '@Example.com.', 'ex\u00e2mple.com', '\uff45xample.com', 'acme', 'my_host.com'])(
    '%j is one domain',
    (attendeeDomain) => expect(problem({ attendeeDomain })).toBeUndefined(),
  );

  test.each([
    '',
    '@',
    '.',
    '.com',
    'a..com',
    'a b.com',
    'a@b.com',
    'a.com/x',
    '*.com',
    'a.com,b.com',
    '\u05d0b.com',
  ])('%j is not one domain, so the rule fails closed', (attendeeDomain) => {
    expect(problem({ attendeeDomain })).toBe('The attendee domain is not a domain name.');
    expect(seen(ana, 'never-record', { attendeeDomain })).toMatchObject({ uncheckedRules: ['r'] });
  });

  test('a plain part of an address is literal text', () => {
    const at = (attendeeEmail: string) =>
      seen('anaXsouza@example.com', 'never-record', { attendeeEmail }).record;
    expect(at('ana.souza@example.com')).toBe('ask');
    expect(at('anaxsouza@example.com')).toBe('never');
  });
});

describe('any surroundings', () => {
  // mulberry32, so that every run sees the same values
  function random(seed: number) {
    let s = seed;
    const next = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return { pick: <T>(from: readonly T[]) => from[Math.floor(next() * from.length)] as T, next };
  }
  const noise = [
    ...'abzANZ019 .,;:+-_@@@"\'\\<>()[]{}|/=&%$#!?*^~`\t\n',
    ...[
      '\u00e9',
      '\u0301',
      '\u200b',
      '\u202e',
      '\u3002',
      '\uff20',
      '\u00e2',
      '\u05d0',
      '\ud83c\udf89',
      '\u{20bb7}',
    ],
    ...['%20', '%2540', '%C3', '\0', '@', 'smtp:', 'bob@example.net', '=?utf-8?q?', '\u2122', '\u0130'],
  ];
  const before = [...'|\'*&{}!?#$%^~`"\\/=:;,<>()[]_@ \t\n', '\u201c', '\u3002', ...gluing, ''];

  test('a delimited address is never missed by a rule that protects', () => {
    const { pick, next } = random(20261124);
    const addresses = [ana, 'ana.souza+x@mail.example.co', "o'brien@my-host.example.org"];
    for (let i = 0; i < 6000; i++) {
      const text = () => Array.from({ length: Math.floor(next() * 25) }, () => pick(noise)).join('');
      const address = pick(addresses);
      const [left, right] = [pick(before), pick(before)];
      const written = `${left && text()}${left}${address}${right}${right && text()}`;
      for (const match of both(address)) {
        const { record, summary } = matchRules(event(written), [
          { id: 'n', effect: 'never-record', match },
          { id: 'b', effect: 'block-summary', match },
        ]);
        if (record !== 'never' || summary !== 'block') expect.fail(`missed in ${JSON.stringify(written)}`);
      }
    }
  });

  test('a rule that permits never fires beside another address-like token', () => {
    const { pick, next } = random(4);
    const shapes = [
      'ana@example.com',
      'smtp:ana@example.com',
      "'ana@example.com'",
      'Ana <ana@example.com>',
      '"Souza, Ana" <ana@example.com> (Guest)',
      'ana@example.com <ana@example.com>',
    ];
    const others = [
      ...[
        'bob@example.net',
        'bob@acme',
        '@bob',
        'bob@',
        '"b c"@example.net',
        'b@[10.0.0.1]',
        'bob\uff20example.net',
      ],
      ...[
        'joana@example.com',
        'ana@example.com.br',
        'bob(x)@example.net',
        '<bob@example.net>',
        'b\\@example.net',
      ],
    ];
    for (const shape of shapes) expectPermitted(shape, ana, true);
    for (let i = 0; i < 6000; i++) {
      const shape = pick(shapes);
      const at = pick([0, shape.length, Math.floor(next() * (shape.length + 1))]);
      const other = `${pick(before)}${pick(others)}${pick(before)}`;
      const written = shape.slice(0, at) + other + shape.slice(at);
      for (const match of both(ana)) {
        const d = matchRules(event(written), [
          { id: 'a', effect: 'auto-record', match },
          { id: 's', effect: 'allow-summary', match },
          { id: 'f', effect: 'full-screen-alert', match },
        ]);
        if (d.record !== 'ask' || d.summary !== 'ask' || d.alert !== 'card')
          expect.fail(`fired for ${JSON.stringify(written)}`);
      }
    }
  });
});

describe('time', () => {
  // The least of three runs, which is under the limit when any of them is: it stops at the first one that is.
  function leastTime(work: () => void, limit: number): number {
    let least = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 3 && least >= limit; run++) {
      const start = process.cpuUsage(); // processor time, so a loaded machine does not count
      work();
      const { user, system } = process.cpuUsage(start);
      least = Math.min(least, (user + system) / 1000);
    }
    return least;
  }
  const thousand = (one: string) =>
    event(...Array.from({ length: 1000 }, () => one.slice(0, 981).padEnd(981, 'x ')));
  test.each([
    ['names', `${'Ana Souza '.repeat(96)}<bob@example.net>`],
    ['an address that is always glued', 'xana@example.com.'.repeat(58)],
    ['domains', '@example.comx'.repeat(76)],
    ['at signs', 'a@'.repeat(491)],
    ['escapes', '"\\@'.repeat(327)],
    ['open brackets and parentheses', `${'<('.repeat(480)}a@example.com`],
    ['spaces', `a@example.com>${' '.repeat(960)}x`],
    [
      'one international domain',
      `a@${Array.from({ length: 979 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join('')}`,
    ],
    ['many international domains', '\u00e9@\u00e9.com '.repeat(109)],
    ['domains under domains', `@${'example.com.'.repeat(82)}`],
    ['percent escapes', '%41%20%ff'.repeat(109)],
    ['invalid percent escapes', '%e0%80%80'.repeat(109)],
    ['ideographic full stops', 'a@\u65e5.jp\u3002'.repeat(140)],
    ['dots', `a@${'a.'.repeat(489)}`],
  ])('1,000 attendees of 981 characters by 50 rules: %s', (_name, one) => {
    const ev = thousand(one);
    const rules = Array.from({ length: 50 }, (_, i): Rule => {
      const effect = i % 5 === 4 ? 'auto-record' : 'never-record';
      const match = i % 2 ? { attendeeDomain: 'example.com' } : { attendeeEmail: ana };
      return { id: `r${i}`, effect, match };
    });
    expect(leastTime(() => matchRules(ev, rules, 'recorder@gong.example.com'), 500)).toBeLessThan(500 * PACE);
  });

  // Invisible characters, signs, quotes and international domains make the search look at up to 16 texts.
  test.each([
    ['glued', Array.from({ length: 50 }, (_, i) => `xrule${i}@example.com.`).join('')],
    ['at signs', 'a@'.repeat(480)],
    ['percent escapes', '%25%3C%40%C3%A9x'.repeat(60)],
    ['percent escapes and at signs', '%2540@%20a'.repeat(95)],
    ['names', `${'Ana Souza '.repeat(94)}<bob@example.net>`],
    ['domains', '@example.comx'.repeat(73)],
    [
      'international domains',
      Array.from({ length: 140 }, (_, i) => `\u00e9@${String.fromCodePoint(0x4e00 + i)}.ac `).join(''),
    ],
  ])('the same with every kind of sign: %s', (_name, one) => {
    const rules = Array.from({ length: 50 }, (_, i): Rule => {
      const match =
        i % 2 ? { attendeeDomain: `rule${i}.example.com` } : { attendeeEmail: `rule${i}@example.com` };
      return { id: `r${i}`, effect: 'never-record', match };
    });
    const ev = thousand(`"x"\u200b\u2122\u00e9@\u00e9.ac ${one}`);
    const d = matchRules(ev, rules);
    expect(d.record).toBe('ask');
    // About 310 ms at most on the machine this was written on, so a slower one has room.
    expect(leastTime(() => matchRules(ev, rules), 1500)).toBeLessThan(1500 * PACE);
  });
});
