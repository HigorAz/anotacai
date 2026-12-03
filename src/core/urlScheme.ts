import { BRAND_SLUG } from '../shared/brand.ts';
import type { Agenda, CalendarEvent, RuleDecision } from '../shared/types.ts';
import { pickJoinTarget } from './calendar/join.ts';

/** `record-pause` pauses and never resumes: a URL may only make a recording less. */
export type UrlAction = 'join-next' | 'record-start' | 'record-stop' | 'record-pause' | 'open-today';

/** `confirm` needs a click inside Anotaçaí before the action runs. */
export type UrlVerdict = 'allow' | 'confirm' | 'refuse';

const ACTIONS: readonly UrlAction[] = [
  'join-next',
  'record-start',
  'record-stop',
  'record-pause',
  'open-today',
];

/**
 * Reads `anotacai://<action>` and nothing else, apart from one slash that some systems put behind it. Anyone
 * can send one, so only the scheme may vary in case.
 */
const PREFIX = `${BRAND_SLUG}://`;

export function parseAnotacaiUrl(url: string): { action: UrlAction } | undefined {
  if (typeof url !== 'string') return undefined;
  const scheme = url.slice(0, PREFIX.length).toLowerCase(); // compared whole: no letter outside ASCII lowers to exactly one of ours
  if (scheme !== PREFIX) return undefined;
  const rest = url.slice(PREFIX.length);
  const action = ACTIONS.find((a) => rest === a || rest === `${a}/`);
  return action && { action };
}

/**
 * What may happen to an action from a URL. A recording never starts by itself: it needs a click, and a
 * never-record rule, or a decision that is missing, refuses it. `adhoc` is a recording of no meeting. Joining
 * needs a meeting that `pickJoinTarget` finds, so one whose link `joinUrlFor` opens.
 */
export function urlActionAllowed(
  action: UrlAction,
  opts: { recordDecision: RuleDecision['record'] | 'adhoc'; agenda: Agenda; now: Date },
): UrlVerdict {
  if (!ACTIONS.includes(action)) return 'refuse';
  if (action === 'record-start')
    return ['ask', 'auto', 'adhoc'].includes(opts.recordDecision) ? 'confirm' : 'refuse';
  if (action === 'join-next') return pickJoinTarget(opts.agenda, opts.now) ? 'allow' : 'refuse';
  return 'allow';
}

export const NOTICE_NEVER =
  'A never-record rule covers the meeting that is on now, so Anotaçaí will not record it from a link.';
export const NOTICE_NO_JOIN = 'There is no meeting to join now.';

/**
 * What the app does for an action. Nothing here records: record-start shows Anotaçaí with its Rec for the owner to
 * click. `join` names the meeting whose link the window actions open, the one `pickJoinTarget` picks now.
 */
export type UrlEffect =
  | { type: 'join'; eventId: string }
  | { type: 'show-popover' }
  | { type: 'stop' }
  | { type: 'pause' }
  | { type: 'notice'; text: string }
  | { type: 'none' };

export function urlEffect(
  action: UrlAction,
  ctx: { agenda: Agenda; now: Date; decide: (event: CalendarEvent) => RuleDecision['record'] },
): UrlEffect {
  if (!ACTIONS.includes(action)) return { type: 'none' };
  if (action === 'join-next') {
    // Checked and opened by the same target, of the same moment.
    const target = pickJoinTarget(ctx.agenda, ctx.now);
    return target ? { type: 'join', eventId: target.id } : { type: 'notice', text: NOTICE_NO_JOIN };
  }
  if (action === 'record-start') {
    // Every meeting that is on counts, as for an ad hoc start: one never-record meeting refuses (fail closed).
    const decisions = ctx.agenda.current.map((e) => {
      try {
        return ctx.decide(e);
      } catch {
        return 'never' as const;
      }
    });
    const recordDecision = decisions.includes('never') ? 'never' : (decisions[0] ?? 'adhoc');
    const verdict = urlActionAllowed(action, { recordDecision, agenda: ctx.agenda, now: ctx.now });
    return verdict === 'confirm' ? { type: 'show-popover' } : { type: 'notice', text: NOTICE_NEVER };
  }
  if (action === 'record-stop') return { type: 'stop' };
  if (action === 'record-pause') return { type: 'pause' };
  return { type: 'show-popover' };
}

/** Runs of one action at most this often, and of all of them at most FLOOD_RUNS in FLOOD_MS. */
export const SAME_ACTION_MS = 1000;
export const FLOOD_RUNS = 5;
export const FLOOD_MS = 10_000;

export type UrlInbox = {
  /** A URL as the system gave it. `at`: a monotonic clock in milliseconds. */
  receive(url: unknown, at: number): void;
  /** The app can act now: what came before runs, one of each action, in order. */
  ready(at: number): void;
  /** How many wait for ready. */
  pending(): number;
};

/**
 * Where every URL goes. Any program can open one, so they are throttled, and a log line names the action only,
 * never the text that came.
 */
export function createUrlInbox(deps: {
  run: (action: UrlAction) => void;
  log: (line: string) => void;
}): UrlInbox {
  let isReady = false;
  const waiting: UrlAction[] = [];
  const runs: number[] = [];
  const lastOf = new Map<UrlAction, number>();
  let droppedAt: number | undefined;
  /** Refusals are logged as drops are: one line in FLOOD_MS. */
  let refusedAt: number | undefined;

  function run(action: UrlAction, at: number): void {
    while (runs.length > 0 && at - (runs[0] ?? 0) >= FLOOD_MS) runs.shift();
    const last = lastOf.get(action);
    if (runs.length >= FLOOD_RUNS || (last !== undefined && at - last < SAME_ACTION_MS)) {
      if (droppedAt === undefined || at - droppedAt >= FLOOD_MS) {
        droppedAt = at;
        deps.log('url: too many, dropped');
      }
      return;
    }
    runs.push(at);
    lastOf.set(action, at);
    deps.log(`url: ${action}`);
    try {
      deps.run(action);
    } catch {
      deps.log(`url: ${action} failed`);
    }
  }

  return {
    receive(url, at) {
      const parsed = typeof url === 'string' ? parseAnotacaiUrl(url) : undefined;
      if (!parsed) {
        if (refusedAt === undefined || at - refusedAt >= FLOOD_MS) {
          refusedAt = at;
          deps.log('url: refused');
        }
        return;
      }
      if (isReady) run(parsed.action, at);
      else if (!waiting.includes(parsed.action)) waiting.push(parsed.action);
    },
    ready(at) {
      if (isReady) return;
      isReady = true;
      for (const action of waiting.splice(0)) run(action, at);
    },
    pending: () => waiting.length,
  };
}
