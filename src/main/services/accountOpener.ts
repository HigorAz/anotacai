import type { AccountOpener, Identity, Source } from '../../core/calendar/accountSource.ts';
import { type AccountId, accountSecret } from '../../core/calendar/accounts.ts';
import type { SignIn } from '../../core/calendar/signIn.ts';
import type { SecretRead, SecretStore, Turn } from '../../core/secrets.ts';

// The accounts of one service, as the calendar service asks for them: each account reads with the sign-in
// saved under a secret of its own, and a sign-in in the browser waits in memory until it is known whose it is.

type Secrets = Pick<SecretStore, 'read' | 'write' | 'remove'>;

/** One sign-in kept in memory: where the browser's answer waits until it is known whose account it is. */
function memorySecrets(): Secrets & { text(): string | undefined } {
  let held: string | undefined;
  return {
    text: () => held,
    async read(_name, seen): Promise<SecretRead> {
      seen?.(held !== undefined);
      return held === undefined ? { state: 'absent' } : { state: 'found', text: held };
    },
    async write(_name, text, turn?: Turn) {
      if (turn?.ready && !turn.ready()) return 'dropped';
      const before = held;
      held = text;
      await turn?.done?.(async () => {
        held = before;
        return true;
      });
      return 'saved';
    },
    async remove(_name, turn?: Turn) {
      if (turn?.ready && !turn.ready()) return false;
      held = undefined;
      await turn?.done?.(async () => true);
      return true;
    },
  };
}

/**
 * The accounts of one service: a session for each, on the secret of its own, and the sign-in in the browser,
 * which is kept in memory until the calendar service has given it an account.
 */
export function accountOpener<C>(parts: {
  service: AccountId;
  secrets: Secrets;
  auth(config: C, secrets: Secrets, name: string, hint?: string): SignIn;
  source(auth: SignIn): Source;
  identity(text: string): Identity | undefined;
}): AccountOpener<C> {
  const { service, secrets } = parts;
  return {
    session(config, { id }) {
      const name = accountSecret(service, id);
      const auth = parts.auth(config, secrets, name);
      return {
        open: () => parts.source(auth),
        signOut: () => auth.signOut(),
        close: () => auth.close(),
        async identity() {
          const found = await secrets.read(name).catch(() => undefined);
          if (found?.state === 'absent') return 'none';
          return found?.state === 'found' ? parts.identity(found.text) : undefined;
        },
      };
    },
    connect(config, hint) {
      const memory = memorySecrets();
      const auth = parts.auth(config, memory, 'pending', hint);
      return {
        close: () => auth.close(),
        async signIn() {
          const result = await auth.signIn();
          if (result.state !== 'signed-in') return { result };
          const text = memory.text();
          const who = text === undefined ? undefined : parts.identity(text);
          if (text === undefined || !who) return { result: { state: 'unknown', text: 'the sign-in failed' } };
          return {
            result,
            found: {
              ...who,
              save: async (id) =>
                (await secrets.write(accountSecret(service, id), text).catch(() => 'failed')) === 'saved',
              // Signed out where it is: at Google that ends the sign-in there too.
              drop: async () => void (await auth.signOut().catch(() => undefined)),
            },
          };
        },
      };
    },
  };
}
