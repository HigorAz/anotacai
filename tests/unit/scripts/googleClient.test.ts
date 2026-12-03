import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { googleClientFile, googleClientOf } from '../../../scripts/lib/googleClient.ts';

const ID = '123456789012-abcdefgh12345678.apps.googleusercontent.com';
const SECRET = 'made-up-secret-for-a-test-0000';

function home(lines?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-google-client-'));
  if (lines !== undefined) {
    mkdirSync(join(dir, '.config', 'anotacai'), { recursive: true });
    writeFileSync(googleClientFile(dir), lines);
  }
  return dir;
}

test('without the variables and without the file the build has no client of Google', () => {
  expect(googleClientOf({}, home())).toEqual({ clientId: '', clientSecret: '' });
});

test('the file outside the repository gives the id on its first line and the secret on its second', () => {
  expect(googleClientOf({}, home(`${ID}\n${SECRET}\n`))).toEqual({ clientId: ID, clientSecret: SECRET });
  // As Notepad saves it, and with an empty line between.
  expect(googleClientOf({}, home(`﻿${ID}\r\n\r\n  ${SECRET}  \r\n`))).toEqual({
    clientId: ID,
    clientSecret: SECRET,
  });
});

test('the variables win over the file', () => {
  const env = { ANOTACAI_GOOGLE_CLIENT_ID: ID, ANOTACAI_GOOGLE_CLIENT_SECRET: SECRET };
  expect(googleClientOf(env, home('0-x.apps.googleusercontent.com\nother'))).toEqual({
    clientId: ID,
    clientSecret: SECRET,
  });
});

test('a client without a secret is one', () => {
  expect(googleClientOf({ ANOTACAI_GOOGLE_CLIENT_ID: ID }, home())).toEqual({
    clientId: ID,
    clientSecret: '',
  });
  expect(googleClientOf({}, home(`${ID}\n`))).toEqual({ clientId: ID, clientSecret: '' });
});

test.each([
  ['an id that is none', 'my client\nzulu-zulu-zulu'],
  ['a secret with a space in it', `${ID}\nnot a secret`],
  ['a third line', `${ID}\n${SECRET}\nmore`],
  ['a secret alone', `\n${SECRET}`],
])('%s stops the build, and the message names the places and never the value', (_name, lines) => {
  const dir = home(lines);
  const error = (() => {
    try {
      googleClientOf({}, dir);
    } catch (e) {
      return e as Error;
    }
  })();
  expect(error?.message).toContain('ANOTACAI_GOOGLE_CLIENT_ID');
  expect(error?.message).toContain(googleClientFile(dir));
  for (const part of lines.split('\n').filter((l) => l.trim() !== ''))
    expect(error?.message).not.toContain(part);
});

test('a secret given without an id stops the build too', () => {
  expect(() => googleClientOf({ ANOTACAI_GOOGLE_CLIENT_SECRET: SECRET }, home())).toThrow(
    /ANOTACAI_GOOGLE_CLIENT_ID/,
  );
});
