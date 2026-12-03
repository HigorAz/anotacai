import { googleClientIdOk } from '../core/calendar/accounts.ts';
import type { SecretStore } from '../core/secrets.ts';
import { GOOGLE_CLIENT_SECRET } from './services/calendarService.ts';

// The client of Google that the owner registered themselves, as the settings page gives it. Its id is in the
// settings; its secret is kept encrypted, never in the settings, and never shown again.

export type SaveGoogleClient = {
  /** A sign-in belongs to the client it was made with, so it ends before the client changes. */
  signOut(): Promise<void>;
  secrets: Pick<SecretStore, 'write' | 'remove'>;
  /** Saves `calendars.google` whole. Gives the problems, none when it was saved. */
  save(google: { clientId?: string }): string[];
};

/** Undefined when it was saved, else what the owner is told. An empty id takes the client away. */
export async function saveGoogleClient(
  given: { clientId: string; clientSecret: string },
  deps: SaveGoogleClient,
): Promise<string | undefined> {
  const clientId = given.clientId.trim();
  const clientSecret = given.clientSecret.trim();
  if (clientId !== '' && !googleClientIdOk(clientId))
    return 'This is not a client id of Google: one ends in .apps.googleusercontent.com';
  await deps.signOut();
  if (clientId === '') await deps.secrets.remove(GOOGLE_CLIENT_SECRET);
  else if (clientSecret !== '') {
    const written = await deps.secrets
      .write(GOOGLE_CLIENT_SECRET, clientSecret)
      .catch(() => 'failed' as const);
    // There is no plain text fallback: a secret that cannot be encrypted is not kept.
    if (written !== 'saved')
      return 'The client secret could not be kept encrypted on this computer, so the client was not saved';
  }
  const problems = deps.save(clientId === '' ? {} : { clientId });
  return problems.length > 0 ? 'The settings could not be saved, so the client was not saved' : undefined;
}
