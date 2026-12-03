import { expect, test } from 'vitest';
import { ASK_SETTLE_MS, type Ask, type AskView, askBounds, askView } from '../../../src/core/display/ask.ts';
import { type AskWindow, createAskDesk } from '../../../src/main/ask.ts';

const WORK = { x: 0, y: 25, width: 1440, height: 875 };
const CALL: Ask = { kind: 'record', gongOnCall: false, language: 'pt' };
const MEETING: Ask = {
  kind: 'record',
  event: { id: 'e1', title: 'Design review' },
  gongOnCall: false,
  language: 'pt',
};

function setUp(platform = 'darwin') {
  const state = {
    opened: 0,
    closed: 0,
    pushed: [] as (AskView | null)[],
    answers: [] as unknown[][],
    // The main language each Record came with.
    languages: [] as unknown[],
    calls: [] as unknown[][],
    // What the question would be now: as it was asked, unless a test says the meeting changed.
    fresh: undefined as ((ask: Ask) => Ask | undefined) | undefined,
    // A clock the test moves. A question is shown, then time passes before its press, unless a test says not.
    now: 1000,
    settle: true,
    // The page of a window that was just made loads and asks what to show, unless a test says it has not yet.
    loads: true,
  };
  let window: (AskWindow & { bounds?: unknown; shown: number }) | undefined;
  const desk = createAskDesk({
    windows: {
      open() {
        if (!window) {
          state.opened++;
          const w = {
            shown: 0,
            bounds: undefined as unknown,
            setBounds(b: unknown) {
              w.bounds = b;
            },
            showInactive() {
              w.shown++;
              state.calls.push(['showInactive']);
            },
            setAlwaysOnTop(...args: unknown[]) {
              state.calls.push(['setAlwaysOnTop', ...args]);
            },
            setVisibleOnAllWorkspaces(...args: unknown[]) {
              state.calls.push(['setVisibleOnAllWorkspaces', ...args]);
            },
          };
          window = w;
        }
        return window;
      },
      get: () => window,
      close() {
        if (window) state.closed++;
        window = undefined;
      },
    },
    work: () => WORK,
    push: (view) => state.pushed.push(view),
    fresh: (ask) => (state.fresh ? state.fresh(ask) : ask),
    answers: {
      record: (id, language) => {
        state.answers.push(['record', id]);
        state.languages.push(language);
      },
      skip: () => state.answers.push(['skip']),
      never: (id) => state.answers.push(['never', id]),
      nothing: () => state.answers.push(['nothing']),
      keep: (kind) => state.answers.push(['keep', kind]),
      stop: (kind) => state.answers.push(['stop', kind]),
    },
    now: () => state.now,
    platform,
  });
  // As the owner does: reads the question, then presses.
  const press: typeof desk.press = (id, action, language) => {
    if (state.settle) state.now += ASK_SETTLE_MS;
    desk.press(id, action, language);
  };
  const show: typeof desk.show = (ask) => {
    desk.show(ask);
    if (state.loads) desk.seen();
  };
  return { desk: { ...desk, show, press }, state, window: () => window };
}

test('a question opens the window where it belongs, without the focus, and tells the page', () => {
  const { desk, state, window } = setUp();
  expect(desk.view()).toBeNull();
  desk.show(MEETING);
  const view = desk.view();
  expect(view).toEqual(askView(MEETING, 1));
  expect(state.pushed).toEqual([view]);
  expect(window()?.bounds).toEqual(askBounds(WORK, askView(MEETING, 1)));
  expect(window()?.shown).toBe(1);
  expect(desk.shown()).toBe(true);
});

test('on macOS it stays over every space and over a full-screen app, and is shown after that is set', () => {
  const { desk, state } = setUp('darwin');
  desk.show(CALL);
  expect(state.calls).toEqual([
    ['setAlwaysOnTop', true, 'floating'],
    ['setVisibleOnAllWorkspaces', true, { visibleOnFullScreen: true, skipTransformProcessType: true }],
    ['showInactive'],
  ]);
  const windows = setUp('win32');
  windows.desk.show(CALL);
  expect(windows.state.calls).toEqual([['showInactive']]);
});

test('Record closes it and records the call as the meeting it was offered for', () => {
  const { desk, state } = setUp();
  desk.show(MEETING);
  desk.press(1, 'record');
  expect(state.answers).toEqual([['record', 'e1']]);
  expect(state.closed).toBe(1);
  expect(desk.view()).toBeNull();
});

test('Record of a call with no meeting', () => {
  const { desk, state } = setUp();
  desk.show(CALL);
  desk.press(1, 'record');
  expect(state.answers).toEqual([['record', undefined]]);
});

test('Not this one, and Never record this meeting', () => {
  const { desk, state } = setUp();
  desk.show(MEETING);
  desk.press(1, 'skip');
  desk.show(MEETING);
  desk.press(2, 'never');
  expect(state.answers).toEqual([['skip'], ['never', 'e1']]);
  expect(state.closed).toBe(2);
});

test('nothing is done by an answer to an older question, by one it does not offer, or by a second press', () => {
  const { desk, state } = setUp();
  desk.show(MEETING);
  desk.show(CALL); // takes its place: question 2, with no meeting
  desk.press(1, 'record');
  desk.press(2, 'never');
  expect(state.answers).toEqual([]);
  expect(desk.shown()).toBe(true);
  desk.press(2, 'record');
  desk.press(2, 'record');
  expect(state.answers).toEqual([['record', undefined]]);
});

test('a question that takes the place of another uses the same window', () => {
  const { desk, state } = setUp();
  desk.show(MEETING);
  desk.show(CALL);
  expect(state.opened).toBe(1);
  expect(state.pushed.map((v) => v?.id)).toEqual([1, 2]);
});

test('close takes it away without an answer, and a press after that does nothing', () => {
  const { desk, state } = setUp();
  desk.show(MEETING);
  desk.close();
  desk.close();
  expect(state.closed).toBe(1);
  desk.press(1, 'record');
  expect(state.answers).toEqual([]);
  expect(desk.view()).toBeNull();
});

// A window left open: the meeting it named ended and another one is on. Before, Record would have recorded the
// call as the meeting that was over, with its title and its invitees in the note.
const NEXT: Ask = {
  kind: 'record',
  event: { id: 'e2', title: 'Budget check' },
  gongOnCall: false,
  language: 'pt',
};

test('Record for a meeting that is no longer the one that is on asks again, about what is on, and records nothing', () => {
  const { desk, state } = setUp();
  desk.show(MEETING);
  state.fresh = () => NEXT;
  desk.press(1, 'record');
  expect(state.answers).toEqual([]);
  expect(desk.view()).toEqual(askView(NEXT, 2));
  expect(state.pushed.map((v) => v?.title)).toEqual(['Design review', 'Budget check']);
  expect(state.closed).toBe(0);
  // The answer to the question as it is now counts.
  desk.press(2, 'record');
  expect(state.answers).toEqual([['record', 'e2']]);
});

test('the same for a call that was asked with no meeting, when one came on, and for one whose meeting ended', () => {
  const started = setUp();
  started.desk.show(CALL);
  started.state.fresh = () => MEETING;
  started.desk.press(1, 'record');
  expect(started.state.answers).toEqual([]);
  expect(started.desk.view()?.title).toBe('Design review');

  const ended = setUp();
  ended.desk.show(MEETING);
  ended.state.fresh = () => CALL;
  ended.desk.press(1, 'never');
  expect(ended.state.answers).toEqual([]);
  expect(ended.desk.view()).toEqual(askView(CALL, 2));
});

test('nothing to ask any more (the meeting that is on is never recorded): the window goes, and nothing is done', () => {
  const { desk, state } = setUp();
  desk.show(MEETING);
  state.fresh = () => undefined;
  desk.press(1, 'record');
  // Nothing recorded and no rule made; who shows what there is was told.
  expect(state.answers).toEqual([['nothing']]);
  expect(desk.view()).toBeNull();
  expect(state.closed).toBe(1);
});

test('Not this one is about the call: it is taken whatever the question named', () => {
  const { desk, state } = setUp();
  desk.show(MEETING);
  state.fresh = () => NEXT;
  desk.press(1, 'skip');
  expect(state.answers).toEqual([['skip']]);
  expect(desk.view()).toBeNull();
});

test('a change of Gong on the same meeting is the same question: Record records', () => {
  const { desk, state } = setUp();
  desk.show(MEETING);
  state.fresh = (ask) => ({ ...ask, gongOnCall: true });
  desk.press(1, 'record');
  expect(state.answers).toEqual([['record', 'e1']]);
});

// The window comes by itself over the app the owner is in, and one click answers. A click that was already on
// its way to what is under it must not be taken for Record.
test('a press in the first moment after the question came is not an answer; the question stays', () => {
  const { desk, state } = setUp();
  state.settle = false;
  desk.show(MEETING);
  state.now += ASK_SETTLE_MS - 1;
  desk.press(1, 'record');
  desk.press(1, 'never');
  desk.press(1, 'skip');
  expect(state.answers).toEqual([]);
  expect(desk.view()).toEqual(askView(MEETING, 1));
  state.now += 1;
  desk.press(1, 'record');
  expect(state.answers).toEqual([['record', 'e1']]);
});

test('the same after it was asked again: the second click of a double click does not record', () => {
  const { desk, state } = setUp();
  desk.show(MEETING);
  state.fresh = () => NEXT;
  desk.press(1, 'record'); // asked again, as question 2
  state.settle = false;
  state.now += 50;
  desk.press(2, 'record');
  expect(state.answers).toEqual([]);
  expect(desk.view()).toEqual(askView(NEXT, 2));
  state.now += ASK_SETTLE_MS;
  desk.press(2, 'record');
  expect(state.answers).toEqual([['record', 'e2']]);
});

test('a clock that cannot be read answers nothing', () => {
  const { desk, state } = setUp();
  state.settle = false;
  desk.show(CALL);
  state.now = Number.NaN;
  desk.press(1, 'record');
  expect(state.answers).toEqual([]);
});

// A window that was just made is on the screen before its page has drawn anything. The moment to read the
// question starts when the page has it, not when the window opened: a slow load must not use it up.
test('a question counts as shown from when its page asked for it, however long the window was open before', () => {
  const { desk, state } = setUp();
  state.settle = false;
  state.loads = false;
  desk.show(MEETING);
  state.now += 10_000; // the page is still loading
  desk.press(1, 'record');
  expect(state.answers).toEqual([]);
  expect(desk.seen()).toEqual(askView(MEETING, 1)); // loaded: it asks what to show
  state.now += ASK_SETTLE_MS - 1;
  desk.press(1, 'record');
  expect(state.answers).toEqual([]);
  state.now += 1;
  desk.press(1, 'record');
  expect(state.answers).toEqual([['record', 'e1']]);
});

test('a page that asks again does not start the moment again', () => {
  const { desk, state } = setUp();
  state.settle = false;
  desk.show(CALL);
  state.now += ASK_SETTLE_MS;
  desk.seen();
  desk.press(1, 'record');
  expect(state.answers).toEqual([['record', undefined]]);
});

test('after a window went, the next one is new: its question waits for its page again', () => {
  const { desk, state } = setUp();
  desk.show(CALL);
  desk.press(1, 'skip');
  state.settle = false;
  state.loads = false;
  desk.show(MEETING);
  state.now += 10_000;
  desk.press(2, 'record');
  expect(state.answers).toEqual([['skip']]);
  desk.seen();
  state.now += ASK_SETTLE_MS;
  desk.press(2, 'record');
  expect(state.answers).toEqual([['skip'], ['record', 'e1']]);
});

test('seen with no question answers null', () => {
  const { desk } = setUp();
  expect(desk.seen()).toBeNull();
});

// The end of a call that is recorded (core/recording/callEnd.ts).
const ENDED: Ask = { kind: 'call-ended', stopInSec: 30 };

test('the call seems to be over: Keep recording and Stop now are taken as they are', () => {
  const kept = setUp();
  kept.desk.show(ENDED);
  expect(kept.desk.view()).toEqual(askView(ENDED, 1));
  kept.desk.press(1, 'keep');
  expect(kept.state.answers).toEqual([['keep', 'call-ended']]);
  expect(kept.desk.view()).toBeNull();

  const stopped = setUp();
  stopped.desk.show(ENDED);
  stopped.desk.press(1, 'stop');
  expect(stopped.state.answers).toEqual([['stop', 'call-ended']]);
});

test('that question is not asked afresh: what is on in the calendar has nothing to do with it', () => {
  const { desk, state } = setUp();
  desk.show(ENDED);
  state.fresh = () => undefined;
  desk.press(1, 'keep');
  expect(state.answers).toEqual([['keep', 'call-ended']]);
});

test('it has no Record: a press of a button it does not have does nothing', () => {
  const { desk, state } = setUp();
  desk.show(ENDED);
  desk.press(1, 'record');
  desk.press(1, 'never');
  desk.press(1, 'skip');
  expect(state.answers).toEqual([]);
  expect(desk.shown()).toBe(true);
});

test('a press in its first moment is not an answer either: Stop now must be meant', () => {
  const { desk, state } = setUp();
  state.settle = false;
  desk.show(ENDED);
  state.now += ASK_SETTLE_MS - 1;
  desk.press(1, 'stop');
  expect(state.answers).toEqual([]);
});

test('close of one kind leaves a question of the other kind', () => {
  const { desk } = setUp();
  desk.show(ENDED);
  desk.close('record');
  expect(desk.view()).toEqual(askView(ENDED, 1));
  desk.close('call-ended');
  expect(desk.view()).toBeNull();
  desk.show(MEETING);
  desk.close('call-ended');
  expect(desk.view()).toEqual(askView(MEETING, 2));
  desk.close();
  expect(desk.view()).toBeNull();
});

test('which kind of question is shown, for who must know whether its own is still there', () => {
  const { desk } = setUp();
  expect(desk.kind()).toBeUndefined();
  desk.show(ENDED);
  expect(desk.kind()).toBe('call-ended');
  desk.show(MEETING); // another question takes its place
  expect(desk.kind()).toBe('record');
  desk.close();
  expect(desk.kind()).toBeUndefined();
});

test('Record comes with the main language the page shows: the default it was asked with, or the one chosen there', () => {
  const asked = setUp();
  asked.desk.show({ ...MEETING, language: 'en' });
  asked.desk.press(1, 'record');
  expect(asked.state.answers).toEqual([['record', 'e1']]);
  expect(asked.state.languages).toEqual(['en']);
  const chosen = setUp();
  chosen.desk.show({ ...MEETING, language: 'en' });
  chosen.desk.press(1, 'record', 'pt');
  expect(chosen.state.languages).toEqual(['pt']);
});

test("a language that is not one of the three is not taken: the question's own goes with Record", () => {
  const { desk, state } = setUp();
  desk.show({ ...CALL, language: 'auto' });
  desk.press(1, 'record', 'fr' as never);
  expect(state.answers).toEqual([['record', undefined]]);
  expect(state.languages).toEqual(['auto']);
});

test("a question asked again about another meeting starts from that meeting's language, not the one chosen before", () => {
  const { desk, state } = setUp();
  desk.show({ ...MEETING, language: 'pt' });
  state.fresh = () => ({ ...NEXT, language: 'en' });
  desk.press(1, 'record', 'auto');
  expect(state.answers).toEqual([]);
  expect(desk.view()?.language).toBe('en');
  state.fresh = undefined;
  desk.press(2, 'record');
  expect(state.answers).toEqual([['record', 'e2']]);
  expect(state.languages).toEqual(['en']);
});

// Nobody has spoken for a while (the stop suggestion): an answer says which question it answers, so that the
// end of a call and a silence are never taken for one another.
const SILENT: Ask = { kind: 'silence', forSec: 60 };

test('nobody has spoken: Keep recording and Stop recording say that they answer the silence', () => {
  const kept = setUp();
  kept.desk.show(SILENT);
  kept.desk.press(1, 'keep');
  expect(kept.state.answers).toEqual([['keep', 'silence']]);
  expect(kept.desk.view()).toBeNull();
  const stopped = setUp();
  stopped.desk.show(SILENT);
  stopped.desk.press(1, 'stop');
  expect(stopped.state.answers).toEqual([['stop', 'silence']]);
});

test('each of the three kinds is closed by its own name only', () => {
  const { desk } = setUp();
  desk.show(SILENT);
  desk.close('record');
  desk.close('call-ended');
  expect(desk.kind()).toBe('silence');
  desk.close('silence');
  expect(desk.kind()).toBeUndefined();
});
