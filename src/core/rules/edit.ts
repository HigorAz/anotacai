import { isDeepStrictEqual } from 'node:util';
import type { CalendarEvent, Rule, RuleDecision } from '../../shared/types.ts';
import { isUnreadableRule } from '../settings/schema.ts';
import { ruleAddress } from './address.ts';
import { matchRules, ruleProblem } from './rules.ts';

// What the settings pages may save of rules and the Gong address, and the preview of a rule (design section 8).
// The schema already checks the shape of every key; this adds what only the rule matcher can judge.

/**
 * The keys of a patch that may not be saved: `rules` when a rule in it cannot be used, holds more than an id, an
 * effect and a match, or shares its id with another, unless it is a rule the settings hold already exactly as it
 * is (one written by hand, which the owner keeps until they remove it); `gongAddress` when it is neither empty nor one email address.
 */
export function editProblems(current: { rules: unknown[] }, patch: unknown): string[] {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return [];
  const { rules, gongAddress } = patch as Record<string, unknown>;
  const problems: string[] = [];
  if (Array.isArray(rules)) {
    // The rule of settings that could not be read only holds things back.
    const kept = (rule: unknown) =>
      isUnreadableRule(rule) || current.rules.some((old) => isDeepStrictEqual(old, rule));
    const idOf = (rule: unknown) => (ruleProblem(rule) ? undefined : (rule as Rule).id.trim());
    const ids = rules.map(idOf);
    // A new rule needs an id of its own; twins written by hand stay until the owner removes one.
    const twin = (rule: unknown, i: number) =>
      idOf(rule) !== undefined && ids.some((id, j) => j !== i && id === idOf(rule));
    const usable = (rule: unknown) =>
      ruleProblem(rule) === undefined && Object.keys(rule as object).every((k) => RULE_KEYS.includes(k));
    if (rules.some((rule, i) => !kept(rule) && (!usable(rule) || twin(rule, i)))) problems.push('rules');
  }
  if (typeof gongAddress === 'string' && gongAddress.trim() !== '' && ruleAddress(gongAddress) === undefined)
    problems.push('gongAddress');
  return problems;
}

const RULE_KEYS = ['id', 'effect', 'match'];

/** A meeting of the preview: what the settings window shows of it. */
export type PreviewMeeting = Pick<CalendarEvent, 'id' | 'title' | 'start'>;

/**
 * Which of the given meetings a rule matches, and which it cannot tell (attendees or a title it was not given
 * whole). `problem` says why a rule cannot be used; it then matches nothing. Nothing is sent anywhere.
 */
export type RulePreview = { problem?: string; matches: PreviewMeeting[]; unsure: PreviewMeeting[] };

const FIRES: Record<Rule['effect'], (d: RuleDecision) => boolean> = {
  'never-record': (d) => d.record === 'never',
  'auto-record': (d) => d.record === 'auto',
  'full-screen-alert': (d) => d.alert === 'full-screen',
  'allow-summary': (d) => d.summary === 'allow',
  'block-summary': (d) => d.summary === 'block',
};

export function previewRule(
  rule: unknown,
  events: CalendarEvent[],
  ownDomains: readonly unknown[] = [],
): RulePreview {
  const problem = ruleProblem(rule);
  if (problem !== undefined) return { problem, matches: [], unsure: [] };
  const usable = rule as Rule;
  const matches: PreviewMeeting[] = [];
  const unsure: PreviewMeeting[] = [];
  for (const ev of events) {
    const decision = matchRules(ev, [usable], undefined, ownDomains);
    const shown = { id: ev.id, title: ev.title, start: ev.start };
    if (decision.uncheckedRules.includes(usable.id)) unsure.push(shown);
    else if (FIRES[usable.effect](decision)) matches.push(shown);
  }
  return { matches, unsure };
}
