import type { RecordingStatus, RuleDecision } from '../../shared/types.ts';

// When to offer to record a call. Pure: the shell feeds in what happens and keeps the state that comes back.
// Times are milliseconds of a clock that counts sleep and does not jump.
//
// The shell sends 'mic' when the microphone goes live or idle (repeats do no harm), 'dismissed' when the owner
// closes a card, the reminder's too, which says nothing about a call that is not live yet, and 'look' at lookAt
// and whenever something in the context changes: own capture, recording, decision or event. A step with an offer
// shows the card; the call then counts as offered.
//
// A call is offered once the microphone has been live for 5 s. It is not offered again, whether the card was
// dismissed, left alone or followed by a recording, until the microphone was idle for 60 s. Anotaçaí's own
// capture hides what the microphone does for others, so what is live when it ends is taken as the same call,
// and the 60 s start there at the earliest. Nothing is offered while a recording runs or is paused, or for a
// meeting under a never-record rule. A meeting with an auto-record rule is offered like any other and says so.
//
// A call that was live under a never-record rule stays the call it is, whatever event matches later: it is not
// offered until the microphone was idle for 60 s, and until then isForbidden says that nothing the owner accepts
// is to be recorded as another meeting.

export type PromptEvent =
  | { type: 'mic'; live: boolean; at: number }
  | { type: 'dismissed'; at: number }
  | { type: 'look'; at: number };
export type PromptContext = {
  ownCapture: boolean; // Anotaçaí's capture may be running
  recording: RecordingStatus['state'];
  decision: RuleDecision; // for the event that matches now, or for an ad hoc call
  event?: { id: string; title: string };
};
export type PromptState = {
  live: boolean;
  since?: number; // when it became so, as far as that can be known
  handled?: boolean; // offered, dismissed, recorded or forbidden
  forbidden?: boolean; // was live under a never-record rule
  busy?: boolean; // own capture or a recording at the last step
};
export type Offer = {
  event?: { id: string; title: string };
  record: 'ask' | 'auto';
  gongOnCall: boolean;
  uncheckedRules: string[];
};
export type PromptStep = { state: PromptState; offer?: Offer; lookAt?: number };

export const NO_CALL: PromptState = { live: false };

const LIVE_MS = 5000;
/** A microphone idle this long ends the call: what comes after it is another call, offered again. */
export const IDLE_MS = 60_000;

export function prompt(before: PromptState, e: PromptEvent, ctx: PromptContext): PromptStep {
  const { at } = e;
  if (!Number.isFinite(at)) return { state: before };
  const state = follow(before, e, ctx);
  const { record, gongOnCall, uncheckedRules } = ctx.decision;
  if (!state.live || state.handled || record === 'never') return { state };
  const from = (state.since ?? at) + LIVE_MS;
  if (at < from) return { state, lookAt: from };
  const { event } = ctx;
  return {
    state: { ...state, handled: true },
    offer: { ...(event && { event }), record, gongOnCall, uncheckedRules },
  };
}

export function isForbidden(state: PromptState, at: number): boolean {
  return state.forbidden === true && (state.live || !(at - (state.since ?? at) >= IDLE_MS));
}

function follow(before: PromptState, e: PromptEvent, ctx: PromptContext): PromptState {
  const { at } = e;
  const busy = ctx.ownCapture || ctx.recording === 'recording' || ctx.recording === 'paused';
  const overFor = before.live || before.busy ? 0 : at - (before.since ?? at);
  const same = overFor < IDLE_MS; // still the call before
  const live = e.type === 'mic' ? e.live : before.live;
  const forbidden = (before.forbidden && same) || (live && !busy && ctx.decision.record === 'never');
  const dismissed = e.type === 'dismissed' && live;
  const handled = (before.handled && same) || busy || dismissed || forbidden;
  const changed = live !== before.live || (before.busy && !live) || before.since === undefined;
  const since = changed ? at : before.since;
  if (!handled && !live) return NO_CALL; // nothing to remember
  return { live, since, handled, forbidden, busy };
}
