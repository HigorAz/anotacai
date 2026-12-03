import { expect, test } from 'vitest';
import type { WriteResult } from '../../../src/core/meetingFile/writer.ts';
import { createNamePrompt, type NameAsk } from '../../../src/main/namePrompt.ts';
import { ADHOC_TITLE } from '../../../src/main/services/recordingControl.ts';
import type { NameView } from '../../../src/shared/ipc.ts';

const ASK: NameAsk = {
  sessionId: '20261126-155632-adec4b',
  title: ADHOC_TITLE,
  start: '2026-11-26T15:56:32-03:00',
};

function setUp(answers: WriteResult[]) {
  const world = {
    open: 0,
    closed: 0,
    placed: 0,
    quiet: [] as boolean[],
    pushed: [] as NameView[],
    asked: [] as string[],
    renamed: [] as NameAsk[],
  };
  let shown = false;
  const window = { show: () => {}, focus: () => {} };
  const prompt = createNamePrompt({
    windows: {
      open() {
        world.open++;
        shown = true;
        return window;
      },
      get: () => (shown ? window : undefined),
      close() {
        world.closed++;
        shown = false;
      },
    },
    place: (_window, quiet) => {
      world.placed++;
      world.quiet.push(quiet);
    },
    push: (view) => void world.pushed.push(view),
    rename: async (id, typed) => {
      world.asked.push(`${id} ${typed}`);
      return answers.shift() ?? { ok: true, path: '', changed: true };
    },
    renamed: (asked) => void world.renamed.push(asked),
  });
  return { prompt, world, shown: () => shown };
}

test('asked at the stop: shown next to the pointer with the date and time it keeps, the field empty', () => {
  const { prompt, world, shown } = setUp([]);
  prompt.ask(ASK);
  expect(shown()).toBe(true);
  expect(world.placed).toBe(1);
  expect(world.pushed).toEqual([
    { id: ASK.sessionId, stamp: '2026-11-26 1556', title: '', placeholder: ADHOC_TITLE },
  ]);
});

test('Save gives the name and closes; the index and the popover hear of it', async () => {
  const { prompt, world, shown } = setUp([{ ok: true, path: '/m/x.md', changed: true }]);
  prompt.ask(ASK);
  expect(await prompt.save('Call with the bank')).toEqual({ ok: true });
  expect(world.asked).toEqual([`${ASK.sessionId} Call with the bank`]);
  expect(shown()).toBe(false);
  expect(world.renamed).toEqual([ASK]);
});

test('a refused name stays open and says why; Keep closes with the name it has', async () => {
  const { prompt, world, shown } = setUp([{ ok: false, code: 'locked', warning: 'x', path: '/m/secret.md' }]);
  prompt.ask(ASK);
  expect(await prompt.save('Call')).toEqual({ ok: false });
  expect(shown()).toBe(true);
  expect(world.pushed.at(-1)?.problem).toBe('Another program keeps the file open. Try again in a moment.');
  expect(world.renamed).toEqual([]);
  prompt.keep();
  expect(shown()).toBe(false);
  expect(await prompt.save('late')).toEqual({ ok: false });
  expect(world.asked).toEqual([`${ASK.sessionId} Call`]);
});

test('from the popover, a recording that has a name shows it to change', () => {
  const { prompt, world } = setUp([]);
  prompt.ask({ ...ASK, title: 'Call with the bank' });
  expect(world.pushed.at(-1)).toMatchObject({ title: 'Call with the bank' });
});

// A recording that stopped by itself (its call ended) is named without the focus: what the owner is typing
// elsewhere at that moment must not land in the name, and Enter must not rename the file.
test('asked after a stop the owner did not make, it is placed without the focus; after their own stop, with it', () => {
  const { prompt, world } = setUp([]);
  prompt.ask(ASK, true);
  prompt.ask(ASK);
  prompt.ask(ASK, false);
  expect(world.quiet).toEqual([true, false, false]);
});

test('Delete takes the place of a name: confirmed, the question goes and nothing is named; refused, it says why', async () => {
  const { prompt, world, shown } = setUp([]);
  prompt.ask(ASK);
  expect(prompt.view().id).toBe(ASK.sessionId);
  expect(prompt.asking()).toBe(ASK.sessionId);
  prompt.deleted(ASK.sessionId, 'This recording cannot be deleted now.');
  expect(shown()).toBe(true);
  expect(world.pushed.at(-1)?.problem).toBe('This recording cannot be deleted now.');
  prompt.deleted('20261126-155632-000000'); // another one: this question stays
  expect(shown()).toBe(true);
  prompt.deleted(ASK.sessionId);
  expect(shown()).toBe(false);
  expect(prompt.asking()).toBeUndefined();
  expect(world.asked).toEqual([]);
  expect(world.renamed).toEqual([]);
});
