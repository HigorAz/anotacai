import { editProblems } from '../rules/edit.ts';
import { CLOSED_LINES, closedReason, type Refusal } from './closed.ts';
import type { Settings } from './schema.ts';
import {
  type Change,
  changeSettings,
  type Disk,
  patchSettings,
  type ReadSettings,
  readSnapshot,
  type SaveOptions,
  SettingsError,
  type Snapshot,
  startFresh,
} from './store.ts';

export type LoginItem = { get(): boolean; set(on: boolean): void };

/** `revision` is of the file these settings came from. */
export type SettingsView = ReadSettings & { revision: string };

/**
 * The settings of the running app.
 *
 * `get` reads the file again, and names in `problems` what on disk could not be used.
 *
 * `set` takes the keys to change, and the `revision` of the last `get` when it replaces a list: `rules`,
 * `filters.calendarIds`, `calendars.feeds` or `calendars.hiddenIds`. Its `problems` say why nothing was saved: a bad key, or a Refusal. `changed` is that the file
 * is not the one the list was made from; the answer holds the fresh settings. One of them, `launchAtLogin` on its
 * own, says that all was saved but the system did not follow.
 *
 * `startFresh` writes the defaults when settings are closed, and answers like `set`.
 *
 * `current` is what was read last, for what runs often. While that could not be used it is read again each time.
 *
 * `notice` is the line for the menu about what was read last, when it holds recording back.
 */
export type SettingsService = {
  get(): SettingsView;
  set(patch: unknown): SettingsView;
  startFresh(): SettingsView;
  current(): Settings;
  notice(): string | undefined;
};

export function createSettingsService(deps: {
  dir: string;
  /** The system's own switch, which is what counts. Left out in a development or test build. */
  loginItem: LoginItem | undefined;
  onChange: (settings: Settings) => void;
  onError: (what: string, error: unknown) => void;
  now: () => Date;
  /** For tests. */
  disk?: Disk;
}): SettingsService {
  const { dir, loginItem } = deps;
  let lastGood: Buffer | undefined;
  let state = readSnapshot(dir);
  keep(state);

  function keep(next: Snapshot): void {
    if (next.state === 'ok') lastGood = next.bytes;
    state = next;
  }

  function read(): Snapshot {
    keep(readSnapshot(dir, state.seen));
    return state;
  }

  const usable = () => state.state === 'ok' || state.state === 'first start';

  function view(problems: string[]): SettingsView {
    const settings = loginItem ? { ...state.settings, launchAtLogin: loginItem.get() } : state.settings;
    return { settings, problems, revision: state.revision };
  }

  function setLogin(on: boolean): string[] {
    if (!loginItem || loginItem.get() === on) return [];
    try {
      loginItem.set(on);
      if (loginItem.get() !== on) throw new Error('the system kept it as it was');
      return [];
    } catch (e) {
      deps.onError('login item not changed', e);
      return ['launchAtLogin'];
    }
  }

  function tell(settings: Settings): void {
    try {
      deps.onChange(settings);
    } catch (e) {
      deps.onError('change not told', e);
    }
  }

  /** The reason why not, if any. */
  function save(write: (opts: SaveOptions) => Snapshot): Refusal | undefined {
    try {
      keep(write({ disk: deps.disk, seen: state.seen, lastGood, now: deps.now }));
      return undefined;
    } catch (e) {
      const reason = e instanceof SettingsError ? e.reason : 'write';
      // It may have been edited, or put aside, since it was read.
      read();
      if (reason !== 'changed') deps.onError('settings not saved', e);
      return reason === 'backup' || reason === 'write' ? 'disk' : reason;
    }
  }

  return {
    current() {
      return (usable() ? state : read()).settings;
    },
    notice() {
      const reason = closedReason(state);
      return reason && CLOSED_LINES[reason];
    },
    get() {
      return view(read().problems);
    },
    set(patch) {
      read();
      const { change, revision } = split(patch);
      const { problems: shape } = patchSettings(state.settings, change);
      // What the store refuses anyway is refused with its own reason.
      const stale = Array.isArray((change as Change).rules) && revision !== state.revision;
      const closed = state.state === 'missing' || state.state === 'unreadable';
      const problems = shape.length > 0 || stale || closed ? shape : editProblems(state.settings, change);
      if (problems.length > 0) return view(problems);
      const wanted = change as Change;
      const refused = save((opts) => changeSettings(dir, wanted, { ...opts, revision }));
      if (refused) return view([refused]);
      const failed = wanted.launchAtLogin === undefined ? [] : setLogin(wanted.launchAtLogin);
      const result = view(failed);
      tell(result.settings);
      return result;
    },
    startFresh() {
      read();
      const refused = save((opts) => startFresh(dir, opts));
      const result = view(refused ? [refused] : []);
      if (!refused) tell(result.settings);
      return result;
    },
  };
}

/** A patch without a usable revision fits no file. */
function split(patch: unknown): { change: unknown; revision: string } {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch))
    return { change: patch, revision: '' };
  const { revision, ...change } = patch as Record<string, unknown>;
  return { change, revision: typeof revision === 'string' ? revision : '' };
}
