import type { MeetingIndex } from '../../shared/types.ts';
import { buildIndex } from './index.ts';

/** How long an index is used before the folder is looked at again, for edits the app was not told of. */
export const INDEX_MAX_AGE_MS = 5 * 60_000;

export type IndexKeeperDeps = {
  build?: (dir: string) => Promise<MeetingIndex>;
  /** Milliseconds of the clock. */
  now: () => number;
};

export type IndexKeeper = {
  /**
   * The index of a folder. The one held is given while it is younger than INDEX_MAX_AGE_MS and nothing was told
   * to have changed; else it is built again, which reads only the files whose times changed (buildIndex).
   */
  get(folder: string): Promise<MeetingIndex>;
  /** A meeting file was written: the next `get` builds again. */
  changed(): void;
};

/** One index for the app, built when it is asked for and not on every tick. */
export function createIndexKeeper(deps: IndexKeeperDeps): IndexKeeper {
  const build = deps.build ?? buildIndex;
  let generation = 0;
  let held: { folder: string; at: number; generation: number; index: MeetingIndex } | undefined;
  let pending: { folder: string; generation: number; work: Promise<MeetingIndex> } | undefined;

  const fresh = (folder: string, now: number): boolean =>
    held !== undefined &&
    held.folder === folder &&
    held.generation === generation &&
    now >= held.at &&
    now - held.at < INDEX_MAX_AGE_MS;

  return {
    get(folder) {
      const now = deps.now();
      if (held && fresh(folder, now)) return Promise.resolve(held.index);
      if (pending?.folder === folder && pending.generation === generation) return pending.work;
      const started = { folder, generation, at: now };
      const work = build(folder).then(
        (index) => {
          held = { ...started, index };
          if (pending?.work === work) pending = undefined;
          return index;
        },
        (error: unknown) => {
          if (pending?.work === work) pending = undefined;
          throw error;
        },
      );
      pending = { folder, generation, work };
      return work;
    },
    changed() {
      generation++;
    },
  };
}
