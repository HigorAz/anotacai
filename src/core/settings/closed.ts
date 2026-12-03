import { isUnreadableRule } from './schema.ts';
import type { Snapshot } from './store.ts';

export type ClosedReason = 'missing' | 'corrupt' | 'unreadable' | 'busy' | 'rules';

/** Why settings are closed, or why a rule nobody can read holds recording back. */
export function closedReason(now: Pick<Snapshot, 'state' | 'cause' | 'settings'>): ClosedReason | undefined {
  // How Windows says that another program holds a file.
  if (now.state === 'unreadable')
    return (now.cause as NodeJS.ErrnoException).code === 'EBUSY' ? 'busy' : 'unreadable';
  if (now.state === 'missing' || now.state === 'corrupt') return now.state;
  return now.settings.rules.some(isUnreadableRule) ? 'rules' : undefined;
}

/** The menu line. */
export const CLOSED_LINES: Record<ClosedReason, string> = {
  missing: 'The settings file is missing: recording rules stay strict',
  corrupt: 'The settings file is damaged: recording rules stay strict',
  unreadable: 'Settings cannot be read: recording rules stay strict',
  busy: 'Another program holds the settings file: recording rules stay strict',
  rules: 'Some rules could not be read: recording rules stay strict',
};

/** Why a save, or a fresh start, was refused. */
export type Refusal = 'missing' | 'unreadable' | 'changed' | 'disk';

const REFUSED: Record<Refusal, string> = {
  missing: 'The settings file is missing.',
  unreadable: 'The settings file cannot be read or moved out of the way.',
  changed: 'The settings file was changed in the meantime and was left as it is.',
  disk: 'The disk did not take the new settings or the backup of the old ones.',
};

export const START_FRESH = 'Start fresh...';

export type Question = { message: string; detail: string; yes: string; no: string };

/** Asks once, also when the menu is used again while the question is open. */
export function createStartFresh(deps: {
  dir: string;
  startFresh: () => { problems: string[] };
  ask: (question: Question) => Promise<boolean>;
  tell: (title: string, message: string) => void;
}): () => Promise<void> {
  let asking = false;
  return async () => {
    if (asking) return;
    asking = true;
    try {
      const yes = await deps.ask({
        message: 'Start with fresh settings?',
        detail:
          'All settings go back to their defaults, and there will be no recording rules until you add them again. ' +
          `What is there now is kept as a backup beside the settings file, in ${deps.dir}`,
        yes: 'Start fresh',
        no: 'Cancel',
      });
      const [problem] = yes ? deps.startFresh().problems : [];
      if (problem !== undefined) deps.tell('Settings were not changed', REFUSED[problem as Refusal]);
    } finally {
      asking = false;
    }
  };
}
