import type * as Fs from 'node:fs';
import { join } from 'node:path';
import { closedSettings, defaultSettings, type Settings } from '../../../../src/core/settings/schema.ts';
import type { createSettingsService, SettingsService } from '../../../../src/core/settings/service.ts';
import { pick, seeded } from '../calendar/random.ts';

// One order of events around the settings file: what the owner, other programs and the app do to it. The model works
// out what must hold from what is on disk and from what this run has seen, without the code under test.

export type Files = Pick<
  typeof Fs,
  | 'chmodSync'
  | 'existsSync'
  | 'mkdirSync'
  | 'readdirSync'
  | 'readFileSync'
  | 'renameSync'
  | 'rmSync'
  | 'writeFileSync'
>;
export type World = { files: Files; dir: string; now: () => Date; create: typeof createSettingsService };

const BIG = '12345678901234567890';
const EFFECTS = ['never-record', 'block-summary', 'auto-record'];
// What a file may hold: 'always' is from before the switch and reads as 'ask' (on).
const SUMMARIES = ['off', 'ask', 'always'];
/** How far each value is from off: on is on, however it was written. */
const SUMMARY_RANK = ['off', 'ask'];
const summaryValue = (value: unknown) => (value === 'always' ? 'ask' : value);
const RETENTION = ['forever', 30, 7, 'delete-after-transcript'];
/** A protecting rule, a rule, a word of the vocabulary or the value of an unknown key: each is written once. */
const tokens = (text: string) => text.match(/tok\d+/g) ?? [];
const realRules = (text: string) => /"rules":\s*\[[^\]]*tok/i.test(text);

type Doc = Record<string, unknown> & { rules?: { id: string; effect: string }[] };
type Flaws = { corrupt: boolean; number: boolean; bad: string[]; doc: Doc };

function flawsOf(text: string): Flaws {
  const number = text.includes(BIG);
  try {
    const doc = JSON.parse(text) as Doc;
    if ((text.match(/"rules":/g) ?? []).length > 1) return { corrupt: true, number, bad: [], doc: {} };
    const bad = [];
    if (doc.summaries !== undefined && !SUMMARIES.includes(doc.summaries as string)) bad.push('summaries');
    if ('Rules' in doc || (doc.rules !== undefined && !Array.isArray(doc.rules))) bad.push('rules');
    return { corrupt: false, number, bad, doc };
  } catch {
    return { corrupt: true, number, bad: [], doc: {} };
  }
}

type State = 'ok' | 'corrupt' | 'unreadable' | 'missing' | 'first start';

/** Runs one order and returns what went wrong, each kind once. */
export function runOrder(seed: number, world: World, steps: number): string[] {
  const { files, dir, now } = world;
  const random = seeded(seed);
  const path = join(dir, 'settings.json');
  const wrong = new Set<string>();
  let count = 0;
  const token = () => `tok${++count}`;

  // What is on disk, whatever may be read of it.
  let folderMode = 0o700;
  let fileMode = 0o600;
  function unlocked<T>(look: () => T): T {
    if (!files.existsSync(dir)) return look();
    files.chmodSync(dir, 0o700);
    try {
      return look();
    } finally {
      files.chmodSync(dir, folderMode);
    }
  }
  function textOf(file: string): string | undefined {
    return unlocked(() => {
      if (!files.existsSync(file)) return undefined;
      if (file === path) files.chmodSync(file, 0o600);
      const text = files.readFileSync(file).toString();
      if (file === path) files.chmodSync(file, fileMode);
      return text;
    });
  }
  const backups = () =>
    unlocked(() => (files.existsSync(dir) ? files.readdirSync(dir) : []))
      .filter((name) => name.startsWith('settings.backup-'))
      .map((name) => join(dir, name));
  const backupTexts = () => backups().map((file) => unlocked(() => readAside(file)));
  function readAside(file: string): string {
    try {
      return files.readFileSync(file).toString();
    } catch {
      // Put aside as it was, so nobody may read it.
      files.chmodSync(file, 0o600);
      const text = files.readFileSync(file).toString();
      files.chmodSync(file, 0o000);
      return text;
    }
  }

  // What this run has seen, and the backups that must be there, newest last.
  let seenFile = false;
  let seenFolder = false;
  let state = 'first start' as State;
  let lastGood: string | undefined;
  let damage: string[] = [];
  let loosening: string[] = [];
  const push = (list: string[], text: string) => [...list.filter((t) => t !== text), text];

  /** A save that was refused has made its backups as far as it came, or has used them again. */
  function made(list: string[], copies: (string | undefined)[], problem: string | undefined): string[] {
    const texts = backupTexts();
    const all = copies.filter((text) => text !== undefined);
    const stop = all.findIndex((text) => problem !== undefined && !texts.includes(text));
    return (stop < 0 ? all : all.slice(0, stop)).reduce(push, list);
  }

  /** What a read of the app must find now. */
  function look(): string | undefined {
    const text = textOf(path);
    const there = files.existsSync(dir);
    if (there && (folderMode & 0o100) === 0) state = 'unreadable';
    else if (text !== undefined && fileMode === 0) state = 'unreadable';
    else if (text !== undefined) state = flawsOf(text).corrupt ? 'corrupt' : 'ok';
    else {
      const listedNone = there ? (folderMode & 0o400) !== 0 && backups().length === 0 : !seenFolder;
      state = !seenFile && listedNone ? 'first start' : 'missing';
    }
    if (state !== 'first start') seenFile = true;
    if (there) seenFolder = true;
    if (state === 'ok') lastGood = text;
    return text;
  }

  // How many of the next renames fail: one of them may be a backup and the next one the save.
  let failing = 0;
  let during: (() => void) | undefined;
  const start = (): SettingsService => {
    seenFile = false;
    seenFolder = false;
    lastGood = undefined;
    const service = world.create({
      dir,
      loginItem: undefined,
      onChange: () => {},
      onError: () => {},
      now,
      disk: {
        platform: 'darwin',
        sleep: () => {},
        writeFile(file, data) {
          files.writeFileSync(file, data, { mode: 0o600 });
          during?.();
          during = undefined;
        },
        rename(from, to) {
          if (failing-- > 0) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
          files.renameSync(from, to);
        },
      },
    });
    look();
    return service;
  };

  const rule = () => ({ id: token(), effect: pick(random, EFFECTS), match: { titlePattern: 'x' } });
  // Long orders have few rules, so that a backup with rules grows old, and the same text comes back.
  const long = steps > 100;
  const written: string[] = [];
  function newText(): string {
    const text = long && written.length > 0 && random() < 0.2 ? pick(random, written) : makeText();
    written.push(text);
    return text;
  }
  function makeText(): string {
    const rules = long && random() < 0.95 ? 0 : Math.floor(random() * 3);
    const doc: Doc = { rules: Array.from({ length: rules }, rule) };
    if (random() < 0.5) doc.vocabulary = [token()];
    if (random() < 0.5) doc.future = { value: token() };
    if (random() < 0.5) doc.summaries = pick(random, [...SUMMARIES, 'Off']);
    if (random() < 0.3) doc.voiceMemory = random() < 0.5;
    if (random() < 0.3) doc.audioRetention = pick(random, RETENTION);
    const text = JSON.stringify(doc);
    const kind = random();
    if (kind < (long ? 0.3 : 0.6)) return text;
    if (kind < 0.7) return `${text.slice(0, -1)},`;
    if (kind < 0.75) return `{"rules":[],${text.slice(1)}`;
    if (kind < 0.8) return '';
    if (kind < 0.85) return text.replace('"rules"', '"Rules"');
    if (kind < 0.9) return JSON.stringify({ ...doc, rules: rule() });
    return `{"big":${BIG},${text.slice(1)}`;
  }

  function checkRead(settings: Settings, notice: string | undefined, text = ''): void {
    const { bad, doc } = flawsOf(text);
    const expected = state === 'first start' ? defaultSettings() : closedSettings();
    if (state !== 'ok') {
      if (JSON.stringify(settings) !== JSON.stringify(expected))
        wrong.add(state === 'first start' ? 'a first start is not open' : `${state} is not closed`);
    } else {
      const shown = JSON.stringify(settings.rules);
      if (bad.includes('summaries') && settings.summaries !== 'off') wrong.add('a bad value is not closed');
      if (tokens(JSON.stringify(doc.rules ?? doc.Rules ?? [])).some((t) => !shown.includes(t)))
        wrong.add('a rule on disk is not obeyed');
    }
    const strict = state !== 'ok' && state !== 'first start';
    const kept = JSON.stringify(doc.rules ?? '').includes('unreadable-settings') || bad.includes('rules');
    if ((notice !== undefined) !== (strict || kept)) wrong.add('the menu line is wrong');
  }

  /** Runs what the app does, which answers what the owner dropped, and checks that nothing else is lost by it. */
  function act(run: () => string[] | undefined, saves = true): void {
    let before = textOf(path);
    const kept = backupTexts();
    if (saves && random() < 0.05) {
      const edit = newText();
      during = () => {
        if (!files.existsSync(dir) || fileMode === 0) return;
        files.writeFileSync(path, edit);
        before = edit;
      };
    }
    failing = saves && random() < 0.05 ? 1 : 0;
    const dropped = run() ?? [];
    failing = 0;
    during = undefined;
    if (textOf(path) !== undefined && fileMode === 0 && textOf(path) !== before) fileMode = 0o600;
    const texts = backupTexts();
    const left = new Set([textOf(path) ?? '', ...texts].flatMap(tokens));
    if (tokens(before ?? '').some((t) => !left.has(t) && !dropped.includes(t)))
      wrong.add('something is lost');
    if (!saves && JSON.stringify(texts) !== JSON.stringify(kept)) wrong.add('a read writes');
    const newest = damage.findLast(realRules);
    for (const text of [...damage.slice(-10), ...loosening.slice(-10), ...(newest ? [newest] : [])])
      if (!texts.includes(text)) wrong.add('a backup is gone');
  }
  const asides = new Set<string>();

  let service = start();

  function get(): void {
    act(() => {
      const view = service.get();
      checkRead(view.settings, service.notice?.(), look());
      return undefined;
    }, false);
  }

  function set(): void {
    const view = random() < 0.7 ? service.get() : undefined;
    const seen = view && `${look()}${state === 'unreadable'}`;
    const rules = view?.settings.rules ?? [];
    // Between the window's read and its save.
    if (random() < 0.1) owner();
    const patch = pick<Record<string, unknown>>(random, [
      { maxTitle: 5 + Math.floor(random() * 90) },
      { summaries: pick(random, SUMMARIES) },
      { voiceMemory: random() < 0.5 },
      { audioRetention: pick(random, RETENTION) },
      { rules: rules.filter(() => random() < 0.5) },
      { rules: [...rules, rule()] },
      { rules: [] },
    ]);
    const was = look();
    const at = state;
    const stale = patch.rules !== undefined && seen !== `${was}${state === 'unreadable'}`;
    const flaws = flawsOf(was ?? '');
    act(() => {
      const hooked = during;
      const result = service.set({ ...patch, revision: view?.revision });
      const [problem] = result.problems;
      const edited = hooked !== undefined && during === undefined && textOf(path) !== was;
      if (problem !== undefined) {
        if (textOf(path) !== was && !edited) wrong.add('a refused save writes');
        if (!['missing', 'unreadable', 'changed', 'disk'].includes(problem))
          wrong.add('a refusal without its reason');
        if ((at === 'missing' || at === 'unreadable') && problem !== at) wrong.add('the wrong reason');
      } else if (at === 'missing' || at === 'unreadable') wrong.add('saved over what is closed');
      const after = flawsOf(textOf(path) ?? '');
      if (problem === undefined) {
        if (stale) wrong.add('a stale list is saved');
        for (const [key, value] of Object.entries(patch))
          if (JSON.stringify(after.doc[key]) !== JSON.stringify(value)) wrong.add('a save does not save');
      }
      const ids = (doc: Doc) =>
        (Array.isArray(doc.rules) ? doc.rules : []) as { id: string; effect: string }[];
      const meant = { ...flaws.doc, ...patch } as Doc;
      const dropped = ids(flaws.doc).filter((r) => !ids(meant).some((o) => o.id === r.id));
      const damaged = flaws.corrupt || flaws.number || flaws.bad.some((key) => Object.hasOwn(patch, key));
      const looser =
        dropped.some((r) => r.effect !== undefined && r.effect !== 'auto-record') ||
        rank(meant) > rank(flaws.doc);
      const refused = problem !== undefined && (stale || at === 'missing' || at === 'unreadable');
      if (refused || was === undefined) {
        // No backup was made.
      } else if (damaged) damage = made(damage, [flaws.corrupt ? lastGood : undefined, was], problem);
      else if (looser) loosening = made(loosening, [was], problem);
      if (problem === undefined) {
        lastGood = textOf(path);
        seenFile = true;
        seenFolder = true;
        state = 'ok';
      } else look();
      // Start fresh removes none, so a save has to come first. A folder that cannot be listed is not cleaned up.
      const many = (kind: string) => backups().filter((n) => n.includes(kind) && !asides.has(n)).length;
      if (problem === undefined && was !== undefined && (folderMode & 0o400) !== 0) {
        if (damaged && many('-damage-') > 11) wrong.add('too many backups');
        if (!damaged && looser && many('-loosening-') > 10) wrong.add('too many backups');
      }
      if (problem !== undefined || patch.rules === undefined) return [];
      return dropped.filter((r) => r.effect === 'auto-record').map((r) => r.id);
    });
  }

  const ranks = (value: unknown, order: unknown[], otherwise: number) =>
    order.includes(value) ? order.indexOf(value) : otherwise;
  // Only one of the three changes in a save, so their sum says whether it got looser.
  const rank = (doc: Doc) =>
    ranks(summaryValue(doc.summaries), SUMMARY_RANK, 0) +
    (doc.voiceMemory === true ? 1 : 0) +
    ranks(doc.audioRetention, RETENTION, 2);

  function fresh(): void {
    const was = look();
    const at = state;
    const { bad, doc } = flawsOf(was ?? '');
    const kept = JSON.stringify(doc.rules ?? '').includes('unreadable-settings') || bad.includes('rules');
    const asked = at === 'missing' || at === 'unreadable' || at === 'corrupt' || (at === 'ok' && kept);
    const all = backups();
    act(() => {
      const broken = failing > 0 || during !== undefined;
      const [problem] = service.startFresh().problems;
      if (!asked && problem !== 'changed') wrong.add('start fresh without being closed');
      const writable = !files.existsSync(dir) || (folderMode & 0o300) === 0o300;
      if (asked && writable && !broken && problem !== undefined) wrong.add('no way out');
      if (all.some((name) => !backups().includes(name))) wrong.add('start fresh removed a backup');
      if (problem === undefined) {
        if (at === 'unreadable') {
          fileMode = 0o600;
          for (const name of backups()) if (!all.includes(name)) asides.add(name);
        }
        if (JSON.stringify(JSON.parse(textOf(path) ?? '')) !== JSON.stringify(defaultSettings()))
          wrong.add('start fresh does not write the defaults');
        if (was !== undefined && !backupTexts().includes(was)) wrong.add('start fresh keeps no copy');
        if (lastGood !== undefined && !backupTexts().includes(lastGood))
          wrong.add('start fresh keeps no copy');
      }
      if (asked) damage = made(damage, [lastGood, at === 'unreadable' ? undefined : was], problem);
      look();
      return [];
    });
  }

  function owner(): void {
    const write = (text: string) => {
      if (!files.existsSync(dir)) files.mkdirSync(dir);
      files.chmodSync(dir, 0o700);
      folderMode = 0o700;
      if (files.existsSync(path)) files.chmodSync(path, 0o600);
      files.writeFileSync(path, text);
      fileMode = 0o600;
    };
    const kind = random();
    if (kind < 0.4) write(newText());
    else if (kind < 0.5) {
      unlocked(() => files.rmSync(path, { force: true }));
      fileMode = 0o600;
    } else if (kind < 0.6 && textOf(path) !== undefined) {
      const mode = random() < 0.5 ? 0 : 0o600;
      unlocked(() => files.chmodSync(path, mode));
      fileMode = mode;
    } else if (kind < 0.8 && files.existsSync(dir)) {
      folderMode = pick(random, [0o700, 0o700, 0o300, 0o300, 0o500, 0o600]);
      files.chmodSync(dir, folderMode);
    } else if (kind < 0.85) {
      for (const name of backups()) unlocked(() => files.rmSync(name));
      damage = [];
      loosening = [];
    } else if (kind < 0.9 && files.existsSync(dir)) {
      files.chmodSync(dir, 0o700);
      files.rmSync(dir, { recursive: true });
      [folderMode, fileMode, damage, loosening] = [0o700, 0o600, [], []];
    } else if (!files.existsSync(dir)) files.mkdirSync(dir);
    else {
      const [name] = backups();
      if (name !== undefined && textOf(path) === undefined) write(unlocked(() => readAside(name)));
    }
  }

  for (let i = 0; i < steps; i++) {
    const kind = random();
    if (kind < 0.35) owner();
    else if (kind < 0.55) get();
    else if (kind < 0.85) set();
    else if (kind < 0.92) fresh();
    else if (kind < 0.96) {
      const usable = state === 'ok' || state === 'first start';
      act(() => {
        const settings = service.current();
        if (!usable) checkRead(settings, service.notice?.(), look());
        return undefined;
      }, false);
    } else service = start();
  }
  if (files.existsSync(dir)) files.chmodSync(dir, 0o700);
  return [...wrong];
}
