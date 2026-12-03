import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { normalizeGraphEvent } from '../../../../src/core/calendar/event.ts';
import { meetingReach } from '../../../../src/core/rules/reach.ts';
import { isOwnDomain, MAX_OWN_DOMAINS, readOwnDomains } from '../../../../src/core/settings/ownDomains.ts';
import { defaultSettings } from '../../../../src/core/settings/schema.ts';
import { patchSettings, readSettings } from '../../../../src/core/settings/store.ts';
import { ownDomainsPatch, problemLines } from '../../../../src/renderer/settings/recordingModel.ts';

// The owner's own mail domains: what the setting keeps, what the page takes, and what the file may hold.

describe('a domain as the setting keeps it', () => {
  test.each(['example.com', 'mail.example.com', 'example-site.org', 'xn--exmple-cua.com', 'a1.example.co'])(
    '%s is one',
    (d) => expect(isOwnDomain(d)).toBe(true),
  );
  test.each([
    '',
    'example',
    'Example.com',
    '*.example.com',
    '@example.com',
    'ana@example.com',
    'example.com.',
    '-example.com',
    'example-.com',
    'exa mple.com',
    'example..com',
    '10.0.0.1',
    'exámple.com',
    `${'a'.repeat(64)}.com`,
    `${'a.'.repeat(127)}com`,
  ])('%j is not', (d) => expect(isOwnDomain(d)).toBe(false));
});

describe('what the page takes as typed', () => {
  test('commas, spaces and new lines between them; an @ before and a dot after; upper case lowered; once each', () => {
    expect(readOwnDomains(' Example.com, @example.org\nmail.example.com. example.com ')).toEqual({
      domains: ['example.com', 'example.org', 'mail.example.com'],
    });
    expect(readOwnDomains('')).toEqual({ domains: [] });
  });
  test('anything else is refused with the first word that is not a domain, and nothing is kept', () => {
    expect(readOwnDomains('example.com, *.example.org')).toEqual({
      problem: '"*.example.org" is not a mail domain such as example.com.',
    });
    expect(readOwnDomains('ana@example.com')).toHaveProperty('problem');
    const many = Array.from({ length: MAX_OWN_DOMAINS + 1 }, (_, i) => `d${i}.example.com`).join(',');
    expect(readOwnDomains(many)).toEqual({ problem: `At most ${MAX_OWN_DOMAINS} domains.` });
  });
  test('the page sends a patch only when the list changed', () => {
    expect(ownDomainsPatch('example.com', [])).toEqual({ patch: { ownDomains: ['example.com'] } });
    expect(ownDomainsPatch('EXAMPLE.com', ['example.com'])).toEqual({});
    expect(ownDomainsPatch('', ['example.com'])).toEqual({ patch: { ownDomains: [] } });
    expect(ownDomainsPatch('example', [])).toHaveProperty('problem');
  });
});

describe('the setting', () => {
  test('none by default', () => {
    expect(defaultSettings().ownDomains).toEqual([]);
  });
  test('a change is checked as the file is: lower case domains, each once, at most 20', () => {
    const now = defaultSettings();
    expect(patchSettings(now, { ownDomains: ['example.com', 'example.org'] })).toMatchObject({
      problems: [],
      settings: { ownDomains: ['example.com', 'example.org'] },
    });
    for (const bad of [
      ['Example.com'],
      ['*.example.com'],
      ['example.com', 'example.com'],
      'example.com',
      [1],
    ])
      expect(patchSettings(now, { ownDomains: bad }).problems).toEqual(['ownDomains']);
    expect(problemLines(['ownDomains'])).toEqual([
      'Your mail domains were not saved: write each as example.com, at most 20.',
    ]);
  });
  test('a file with a value that cannot be used gives none, and says so', () => {
    const d = mkdtempSync(join(tmpdir(), 'anotacai-own-'));
    writeFileSync(join(d, 'settings.json'), JSON.stringify({ ownDomains: ['example.com', '*'] }));
    const read = readSettings(d);
    expect(read.settings.ownDomains).toEqual([]);
    expect(read.problems).toContain('ownDomains');
  });
});

describe('a domain that people of many companies share is never an own domain', () => {
  const suffixes = ['com.br', 'org.br', 'net.br', 'gov.br', 'edu.br', 'co.uk', 'org.uk', 'ac.uk', 'com.au'];
  const more = ['co.nz', 'co.jp', 'com.mx', 'com.ar', 'com.pt', 'co.in', 'com.cn'];
  const providers = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com'];
  const others = [
    'icloud.com',
    'me.com',
    'proton.me',
    'protonmail.com',
    'uol.com.br',
    'bol.com.br',
    'terra.com.br',
  ];
  test.each([...suffixes, ...more, ...providers, ...others])('%s is refused by the setting', (d) => {
    expect(isOwnDomain(d)).toBe(false);
    expect(patchSettings(defaultSettings(), { ownDomains: [d] }).problems).toEqual(['ownDomains']);
    expect(readOwnDomains(`example.com, ${d}`)).toHaveProperty('problem');
  });
  test.each([
    'com.fr',
    'co.at',
    'co.th',
    'com.sa',
    'co.it',
    'com.co',
    'com.tr',
    'co.za',
    'com.sg',
    'com.hk',
    'co.kr',
    'com.tw',
    'yahoo.co.uk',
    'yahoo.co.jp',
    'yahoo.com.br',
    'outlook.pt',
    'outlook.com.br',
    'hotmail.co.uk',
    'live.co.uk',
    'qq.com',
    '163.com',
    'web.de',
    'gmx.de',
    'gmx.net',
    'mail.ru',
    'aol.com',
    'msn.com',
    'zoho.com',
    'fastmail.com',
    'hey.com',
    'pm.me',
    'ig.com.br',
    'globo.com',
    'r7.com',
    // By name under an ending no list has yet: the next one is caught.
    'yahoo.fr',
    'outlook.de',
    'hotmail.es',
    'live.nl',
    'yahoo.com.ec',
    'hotmail.com.mx',
    'live.co.za',
  ])('%s, shared by strangers, is refused', (d) => {
    expect(isOwnDomain(d)).toBe(false);
    expect(readOwnDomains(d)).toHaveProperty('problem');
  });
  test('a company whose name only starts like a provider is fine', () => {
    for (const d of [
      'yahoo-example.com',
      'example.outlook.example.com',
      'outlookexample.co.uk',
      'liveexample.com.br',
    ])
      expect(isOwnDomain(d), d).toBe(true);
  });
  test('one shared entry among good ones in the settings file makes the whole list none, so every meeting is unknown', () => {
    const d = mkdtempSync(join(tmpdir(), 'anotacai-own-'));
    writeFileSync(
      join(d, 'settings.json'),
      JSON.stringify({ ownDomains: ['example.com', 'yahoo.co.uk', 'example.org'] }),
    );
    const read = readSettings(d);
    expect(read.settings.ownDomains).toEqual([]);
    expect(read.problems).toContain('ownDomains');
    const ev = normalizeGraphEvent({
      id: 'AAMk-own',
      iCalUId: 'U-own',
      type: 'singleInstance',
      subject: 'Planning',
      start: { dateTime: '2026-11-27T15:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-11-27T16:00:00.0000000', timeZone: 'UTC' },
      isAllDay: false,
      organizer: { emailAddress: { name: 'Ana Souza', address: 'ana@example.com' } },
      attendees: [{ type: 'required', emailAddress: { name: 'Carla Dias', address: 'carla@yahoo.co.uk' } }],
    });
    expect(meetingReach(ev, read.settings.ownDomains)).toBe('unknown');
  });
  test('the page says why, in one sentence', () => {
    expect(readOwnDomains('com.br')).toEqual({
      problem:
        '"com.br" is the end of many companies\' domains, not one of them: write yours, such as example.com.br.',
    });
    expect(readOwnDomains('Gmail.com')).toEqual({
      problem:
        '"gmail.com" is a public mail service that people of any company use: write your company\'s domain.',
    });
  });
  test('a company domain under such a suffix is fine', () => {
    for (const d of ['example.com.br', 'mail.example.co.uk', 'example.co.jp'])
      expect(isOwnDomain(d), d).toBe(true);
    expect(readOwnDomains('example.com.br mail.example.co.uk')).toEqual({
      domains: ['example.com.br', 'mail.example.co.uk'],
    });
  });
});
