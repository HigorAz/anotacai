import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { FRONT_FILE, type SavedFront } from './live.ts';

// What a crash leaves in the meetings folder while a meeting file is first made (safeFolder.ts): the empty file
// that held its name, and the hidden copy that was to take its place. At launch, before anything is written there,
// both go, so the real file takes that name at the catch-up. Only an empty file whose name a session of Anotaçaí
// recorded right before making it (SavedFront.reserved, of a file never made) is removed, and only copies named as
// Anotaçaí names them. Nothing else in the folder is touched.

const COPY = /^\.anotacai-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

/** The names sessions under these folders reserved and never filled. */
export function reservedNames(sessionDirs: readonly string[]): string[] {
  return sessionDirs.flatMap((dir) => {
    try {
      const saved = JSON.parse(readFileSync(join(dir, FRONT_FILE), 'utf8')) as Partial<SavedFront>;
      const name = saved.reserved;
      const plain =
        typeof name === 'string' && name !== '' && basename(name) === name && !name.startsWith('.');
      return saved.made !== true && plain ? [name] : [];
    } catch {
      return [];
    }
  });
}

/** Removes them from the folder. Returns how many files went. */
export function removeCreateLeftovers(folder: string, reserved: readonly string[]): number {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return 0;
  }
  let removed = 0;
  const remove = (name: string) => {
    try {
      rmSync(join(folder, name));
      removed++;
    } catch {
      // tried again at the next launch
    }
  };
  for (const name of names) if (COPY.test(name)) remove(name);
  for (const name of new Set(reserved)) {
    if (!names.includes(name)) continue;
    const found = statSync(join(folder, name), { throwIfNoEntry: false });
    if (found?.isFile() && found.size === 0) remove(name);
  }
  return removed;
}
