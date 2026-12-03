import {
  ASK_SETTLE_MS,
  type Ask,
  type AskAction,
  type AskView,
  askBounds,
  askOffers,
  askSameSubject,
  askView,
} from '../core/display/ask.ts';
import type { Rect } from '../core/display/placement.ts';
import { isLanguage, type Language } from '../core/recording/language.ts';

// The ask window in the app (core/display/ask.ts): one question at a time. A new question takes the place of the
// one that is shown. It is shown without taking the focus, over every space and over a full-screen app, on the
// screen the pointer is on; an answer closes it and goes to who asked.

/** What it needs of its BrowserWindow. */
export type AskWindow = {
  setBounds(bounds: Rect): void;
  showInactive(): void;
  setAlwaysOnTop(flag: boolean, level?: 'floating'): void;
  setVisibleOnAllWorkspaces(
    flag: boolean,
    options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean },
  ): void;
};

export type AskAnswers = {
  /** Record the call, as the meeting it was offered for, in the main language that was shown or chosen. */
  record(eventId: string | undefined, language: Language): void;
  /** Not this call. */
  skip(): void;
  /** Never record this meeting: a rule is made, and the call is not recorded. */
  never(eventId: string): void;
  /** Record or the switch was pressed, and there is nothing to ask or do any more: say so somewhere. */
  nothing(): void;
  /** Keep recording, to the question of that kind: the call seems to be over, or nobody has spoken. */
  keep(kind: 'call-ended' | 'silence'): void;
  /** Stop the recording now, to the question of that kind. */
  stop(kind: 'call-ended' | 'silence'): void;
};

export function createAskDesk<W extends AskWindow>(deps: {
  windows: { open(kind: 'ask'): W; get(kind: 'ask'): W | undefined; close(kind: 'ask'): void };
  /** The work area of the screen the pointer is on. */
  work(): Rect;
  push(view: AskView | null): void;
  /**
   * The question as it would be asked now, or undefined when there is nothing to ask any more. A window can be
   * left open for long: the meeting it named may be over and another one on.
   */
  fresh(ask: Ask): Ask | undefined;
  answers: AskAnswers;
  /** Milliseconds of a clock that does not jump. */
  now(): number;
  platform: string;
}) {
  // `at`: since when the page has had the question to draw. Unknown until a page that was just made asks for it.
  let asked: { ask: Ask; view: AskView; at: number | undefined } | undefined;
  let count = 0;
  // The page of the window that is open has loaded and listens: what is pushed to it is drawn at once.
  let loaded = false;

  /** `only`: just a question of that kind; one of another kind stays. */
  function close(only?: Ask['kind']): void {
    if (only !== undefined && asked?.ask.kind !== only) return;
    if (!asked && !deps.windows.get('ask')) return;
    asked = undefined;
    loaded = false;
    deps.windows.close('ask');
  }

  function show(ask: Ask): void {
    const view = askView(ask, ++count);
    // A window that is made now shows nothing until its page has loaded: the question counts as shown from
    // when the page asks for it (seen), not from now. One that is open and listening draws it at once.
    if (!deps.windows.get('ask')) loaded = false;
    asked = { ask, view, at: loaded ? deps.now() : undefined };
    const window = deps.windows.open('ask');
    window.setBounds(askBounds(deps.work(), view));
    if (deps.platform === 'darwin') {
      window.setAlwaysOnTop(true, 'floating');
      // Not a dock app because of it: Anotaçaí stays a menu bar app.
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    }
    window.showInactive();
    deps.push(view);
  }

  return {
    view: (): AskView | null => asked?.view ?? null,
    /** The page asks what to show, once it has loaded: the question it gets counts as shown from now. */
    seen(): AskView | null {
      loaded = true;
      if (asked && asked.at === undefined) asked.at = deps.now();
      return asked?.view ?? null;
    },
    shown: (): boolean => asked !== undefined,
    /** The kind of the question that is shown, if one is. */
    kind: (): Ask['kind'] | undefined => asked?.ask.kind,
    show,
    /**
     * A button of the page. Only for the question that is shown, and only a button it has. `language`: the one the
     * page shows under Record, which the owner may have changed; checked again, and the one asked with otherwise.
     */
    press(id: number, action: AskAction, language?: Language): void {
      const now = asked;
      if (!now || !askOffers(now.view, id, action)) return;
      // Too soon after it was drawn to be an answer to it (ASK_SETTLE_MS), or not drawn yet: the question stays.
      if (now.at === undefined || !(deps.now() - now.at >= ASK_SETTLE_MS)) return;
      // The end of a call and a silence are asked and taken away by who watches them: an answer is taken as
      // it is.
      if (now.ask.kind !== 'record') {
        close();
        if (action === 'keep') deps.answers.keep(now.ask.kind);
        else if (action === 'stop') deps.answers.stop(now.ask.kind);
        return;
      }
      // Not this one is about the call, whatever the question named. Anything else is done only for what the
      // question is about now: when that changed, it is asked again as it is, and nothing is done.
      if (action !== 'skip') {
        const fresh = deps.fresh(now.ask);
        if (!fresh) {
          close();
          deps.answers.nothing();
          return;
        }
        if (!askSameSubject(fresh, now.ask)) {
          show(fresh);
          return;
        }
      }
      close();
      const eventId = now.ask.event?.id;
      if (action === 'record')
        deps.answers.record(eventId, isLanguage(language) ? language : now.ask.language);
      else if (action === 'skip') deps.answers.skip();
      else if (action === 'never' && eventId !== undefined) deps.answers.never(eventId);
    },
    /** What it asked about is over, or was answered elsewhere: it goes without an answer. */
    close,
  };
}
