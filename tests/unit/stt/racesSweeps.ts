import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { TOKENS } from './archives.ts';
import { hooks } from './racesHooks.ts';
import { BODY, cleanUp, ignore, setup, type World } from './world.ts';

export const windows = process.platform === 'win32';

/** A folder of someone else, with names the code under test also uses. */
export function outside(w: World) {
  const dir = join(w.dir, '..', 'outside');
  mkdirSync(join(dir, 'deep'), { recursive: true });
  for (const name of ['precious.txt', 'tokens.txt', 'vad.onnx', 'deep/more.txt']) {
    writeFileSync(join(dir, name), `precious ${name}`);
  }
  return dir;
}
export function expectUntouched(dir: string, when: string) {
  expect(readdirSync(dir).sort(), when).toEqual(['deep', 'precious.txt', 'tokens.txt', 'vad.onnx']);
  for (const name of ['precious.txt', 'tokens.txt', 'vad.onnx', 'deep/more.txt']) {
    expect(readFileSync(join(dir, name), 'utf8'), when).toBe(`precious ${name}`);
  }
}
/** What is at the name is taken away and a link put there. */
export function putLink(path: string, target: string) {
  if (existsSync(path))
    renameSync(path, join(path, '..', '..', `stolen-${statSync(path).ino}-${Math.random()}`));
  symlinkSync(target, path, 'junction');
}

type Row = readonly [name: string, kind: 'full' | 'empty'];

/** A link put at the name, at every moment of a repair of the model. */
export function repairSweeps(rows: Row[]) {
  describe.each(rows)('a link put at %s, to a folder that is %s', (name, kind) => {
    const id = name.includes('vad') ? 'vad' : 'segmentation';

    // The same repair again and again, with the link appearing after the first disk call, the second, and so on.
    test('at any moment of a repair never costs a file behind it', async () => {
      let at = 0;
      let placed = 0;
      for (let last = false; !last; at++) {
        const w = await setup();
        mkdirSync(join(w.dir, id), { recursive: true });
        writeFileSync(join(w.dir, id, id === 'vad' ? 'vad.onnx' : 'tokens.txt'), 'damaged');
        writeFileSync(join(w.dir, id, 'extra.txt'), 'x');
        mkdirSync(join(w.dir, `.${id}.new`)); // left by a crash
        writeFileSync(join(w.dir, `.${id}.new`, id === 'vad' ? 'vad.onnx' : 'tokens.txt'), 'half');
        const target = kind === 'full' ? outside(w) : join(w.dir, '..', 'empty');
        mkdirSync(target, { recursive: true });
        let calls = 0;
        hooks.after = () => {
          if (calls++ !== at) return;
          try {
            putLink(join(w.dir, name), target);
            placed++;
          } catch (error) {
            // Windows refuses while a file in there is open: then this moment cannot be used by anyone.
            const { code } = error as NodeJS.ErrnoException;
            if (!windows || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error;
          }
        };
        const answer = await w.store.ensureModel(id, w.dir, ignore).catch((e: Error) => e);
        hooks.after = undefined;
        last = calls <= at;
        const when = `after call ${at}`;
        if (kind === 'full') expectUntouched(target, when);
        else expect(readdirSync(target), when).toEqual([]);
        if (answer instanceof Error) expect(answer.name, `${when}: ${answer.message}`).toBe('ModelError');
        // What happens after the very last look is after the answer.
        else if (calls > at + 1) {
          expect(lstatSync(answer).isDirectory(), when).toBe(true);
          const file = readFileSync(join(answer, id === 'vad' ? 'vad.onnx' : 'tokens.txt'));
          expect(file.equals(id === 'vad' ? BODY : Buffer.from(TOKENS)), when).toBe(true);
        }
        await cleanUp();
      }
      expect(placed).toBeGreaterThan(20);
    }, 120_000);
  });
}
