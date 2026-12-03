import type { SettingsService, SettingsView } from './service.ts';

// Rules and vocabulary as the settings pages change them: one item at a time, never the whole list. The list is
// made here from the settings as they are, so a change never grows with the list, and a list longer than the page
// may make, written by hand, can still be shortened. Every change then goes through SettingsService.set, with all
// its checks.

/**
 * `rules`, `vocabulary`: the most a page may add up to (the file may hold more: the schema allows 2,000 terms).
 * `listBytes`: the largest list, as JSON, an addition or a replacement may leave, so that the settings file stays
 * small enough to read at every look (a removal, or a change that shrinks it, is always taken).
 * `ruleBytes`, `vocabBytes`: the largest item the channel takes, as JSON. The largest valid rule (rules/limits.ts)
 * is about 38,700 characters with every character escaped, and the largest valid entry (a term of 200, 50
 * mishearings of 200) is 61,380; both fit.
 */
export const LIST_LIMITS = {
  rules: 200,
  vocabulary: 1000,
  ruleBytes: 48 * 1024,
  vocabBytes: 64 * 1024,
  listBytes: 256 * 1024,
} as const;

/** The keys a window may change only through settings:list. */
export function listKeysIn(patch: unknown): ListKey[] {
  if (typeof patch !== 'object' || patch === null) return [];
  return (['rules', 'vocabulary'] as const).filter((k) => Object.hasOwn(patch, k));
}

const sizeOf = (value: unknown) => JSON.stringify(value).length;

/** settings:set as a window has it: `refused` (the window's other checks) and the list keys save nothing. */
export function setFromWindow(service: SettingsService, patch: unknown, refused: string[]): SettingsView {
  const problems = [...refused, ...listKeysIn(patch)];
  return problems.length > 0 ? { ...service.get(), problems } : service.set(patch);
}

export type ListKey = 'rules' | 'vocabulary';
/** Add (no index), replace the item at `index`, or remove the one at `remove`, in the list of that revision. */
export type ListChange = { key: ListKey; revision: string } & (
  | { index?: number; item: unknown; remove?: undefined }
  | { remove: number; index?: undefined; item?: undefined }
);

export function changeList(service: SettingsService, change: ListChange): SettingsView {
  const now = service.get();
  const refuse = (problem: string) => ({ ...now, problems: [problem] });
  if (change.revision !== now.revision) return refuse('changed');
  const { key, revision } = change;
  const list = now.settings[key] as unknown[];
  if (change.remove !== undefined) {
    if (change.remove >= list.length) return refuse('changed');
    return service.set({ [key]: list.filter((_, i) => i !== change.remove), revision });
  }
  const { index, item } = change;
  if (index !== undefined && index >= list.length) return refuse('changed');
  if (index === undefined && list.length >= LIST_LIMITS[key]) return refuse(`${key}-full`);
  const next = index === undefined ? [...list, item] : list.map((old, i) => (i === index ? item : old));
  const size = sizeOf(next);
  if (size > LIST_LIMITS.listBytes && size > sizeOf(list)) return refuse(`${key}-too-large`);
  return service.set({ [key]: next, revision });
}
