import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The client of Google that a build carries, for the sign-in with one click. It is never in the repository:
// whoever builds gives it in two variables, or in a file in their home folder, as the signing identity is
// given (scripts/install-mac.ts). Without it the build has no such client, and the app offers the sign-in
// through a client of the owner's own only.
//
// Google calls the "secret" of a desktop client not confidential, and it can be read out of any build. It is
// kept out of the repository all the same: Google's terms say not to publish it there, and a copy of the
// repository must not sign people in under the name of this project.

export const ID_VARIABLE = 'ANOTACAI_GOOGLE_CLIENT_ID';
export const SECRET_VARIABLE = 'ANOTACAI_GOOGLE_CLIENT_SECRET';

export type GoogleClient = { clientId: string; clientSecret: string };

/** Two lines: the client id, then the client secret. */
export function googleClientFile(home: string): string {
  return join(home, '.config', 'anotacai', 'google-client');
}

const ID = /^[0-9]{6,20}-[a-z0-9]{8,64}\.apps\.googleusercontent\.com$/;
const SECRET = /^[\x21-\x7e]{8,200}$/;

type Env = Record<string, string | undefined>;

/** What the variables or the file give. Throws when what is there cannot be a client, never saying what it was. */
export function googleClientOf(env: Env, home: string): GoogleClient {
  const file = googleClientFile(home);
  let clientId = env[ID_VARIABLE]?.trim() ?? '';
  let clientSecret = env[SECRET_VARIABLE]?.trim() ?? '';
  let extra = false;
  if (clientId === '' && clientSecret === '' && existsSync(file)) {
    const lines = readFileSync(file, 'utf8')
      .replace(/^﻿/, '')
      .split(/\r?\n/)
      .map((line) => line.trim());
    // The id is the first line; the secret the first one after it that is not empty.
    const [first = '', ...rest] = lines;
    const more = rest.filter((line) => line !== '');
    clientId = first;
    clientSecret = more[0] ?? '';
    extra = more.length > 1;
  }
  if (clientId === '' && clientSecret === '') return { clientId: '', clientSecret: '' };
  if (!ID.test(clientId) || (clientSecret !== '' && !SECRET.test(clientSecret)) || extra)
    throw new Error(
      `The client of Google for this build cannot be used. Give the client id in ${ID_VARIABLE} and its secret ` +
        `in ${SECRET_VARIABLE}, or write them as two lines (the id, then the secret) in ${file}. ` +
        'Leave both out for a build without the sign-in to Google with one click.',
    );
  return { clientId, clientSecret };
}
