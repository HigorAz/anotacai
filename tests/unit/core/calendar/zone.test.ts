import { expect, test } from 'vitest';
import { WINDOWS_ZONES } from '../../../../src/core/calendar/windowsZones.ts';
import { isoInZone, localToIso, resolveZone } from '../../../../src/core/calendar/zone.ts';

test('every Windows zone resolves to one this runtime knows', () => {
  expect(WINDOWS_ZONES.size).toBe(139);
  for (const name of WINDOWS_ZONES.keys()) expect(resolveZone(name), name).toBe(WINDOWS_ZONES.get(name));
});

test('accepts IANA names and rejects the rest', () => {
  expect(resolveZone('America/Sao_Paulo')).toBe('America/Sao_Paulo');
  expect(resolveZone('e. south america standard time')).toBe('America/Sao_Paulo');
  for (const name of ['Ana Standard Time', '', 'constructor', 'tzone://Microsoft/Custom'])
    expect(resolveZone(name)).toBeUndefined();
  expect(resolveZone('tzone://Microsoft/Utc')).toBe('Etc/UTC');
  expect(resolveZone('Kamchatka Standard Time')).toBe('Asia/Kamchatka');
  expect(resolveZone('Mid-Atlantic Standard Time')).toBe('Etc/GMT+2');
});

test.each([
  ['2026-11-24T15:00:00', 'America/Sao_Paulo', '2026-11-24T15:00:00-03:00'],
  ['2026-11-24T15:00:00', 'Asia/Kolkata', '2026-11-24T15:00:00+05:30'],
  ['2026-11-24T15:00:00', 'America/St_Johns', '2026-11-24T15:00:00-03:30'],
  ['2026-11-24T15:00:00', 'Etc/UTC', '2026-11-24T15:00:00+00:00'],
  ['2026-03-07T09:00:00', 'America/New_York', '2026-03-07T09:00:00-05:00'],
  ['2026-03-08T01:59:00', 'America/New_York', '2026-03-08T01:59:00-05:00'],
  ['2026-03-08T03:00:00', 'America/New_York', '2026-03-08T03:00:00-04:00'],
  ['2026-03-08T02:30:00', 'America/New_York', '2026-03-08T03:30:00-04:00'], // does not exist
  ['2026-11-01T01:30:00', 'America/New_York', '2026-11-01T01:30:00-04:00'], // happens twice
  ['2026-11-01T02:00:00', 'America/New_York', '2026-11-01T02:00:00-05:00'],
  ['2026-03-29T02:30:00', 'Europe/Berlin', '2026-03-29T03:30:00+02:00'],
  ['2026-10-04T02:15:00', 'Australia/Lord_Howe', '2026-10-04T02:45:00+11:00'],
  ['2026-11-24T00:00:00', 'Pacific/Kiritimati', '2026-11-24T00:00:00+14:00'],
])('%s in %s is %s', (local, zone, iso) => {
  expect(localToIso(local, zone)).toBe(iso);
});

test('writes an instant in a zone', () => {
  expect(isoInZone(Date.parse('2026-11-24T18:00:00Z'), 'America/Sao_Paulo')).toBe(
    '2026-11-24T15:00:00-03:00',
  );
});

test('only a name in ASCII letters is the name in other capitals', () => {
  expect(resolveZone('asia/kolkata')).toBe('asia/kolkata');
  expect(resolveZone('ASIA/KOLKATA')).toBe('ASIA/KOLKATA');
  expect(resolveZone('Asia/\u212Aolkata')).toBeUndefined(); // the sign for Kelvin, whose small letter is k
});
