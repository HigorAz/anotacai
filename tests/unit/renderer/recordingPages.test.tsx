import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { previewRule } from '../../../src/core/rules/edit.ts';
import { defaultSettings, type Settings, SettingsSchema } from '../../../src/core/settings/schema.ts';
import { PAGES } from '../../../src/renderer/settings/model.ts';
import { RecordingPage, RulesPage, VocabularyPage } from '../../../src/renderer/settings/RecordingPages.tsx';
import {
  addedLines,
  askPreview,
  EMPTY_RULE_FORM,
  formOfRule,
  gongPatch,
  listRemove,
  microphoneChoices,
  microphoneHint,
  microphoneLook,
  microphonePatch,
  microphonesKnown,
  newRuleId,
  orRefused,
  outsideNote,
  PREVIEW_REFUSED,
  previewLines,
  problemLines,
  RULE_EFFECTS,
  retentionChoices,
  retentionPatch,
  ruleOfForm,
  ruleSave,
  ruleSummary,
  silenceChoices,
  silencePatch,
  termsToAdd,
  twinLines,
  vocabEntryOf,
  vocabSave,
} from '../../../src/renderer/settings/recordingModel.ts';
import type { CalendarEvent, Rule } from '../../../src/shared/types.ts';

const never: Rule = { id: 'rule-1', effect: 'never-record', match: { titlePattern: 'board' } };

describe('the pages', () => {
  test('Rules, Recording and Vocabulary are pages of the settings', () => {
    const ids = PAGES.map((p) => p.id);
    expect(PAGES.filter((p) => ['rules', 'recording', 'vocabulary'].includes(p.id))).toEqual([
      { id: 'rules', label: 'Rules' },
      { id: 'recording', label: 'Recording' },
      { id: 'vocabulary', label: 'Vocabulary' },
    ]);
    expect(ids.indexOf('rules')).toBeLessThan(ids.indexOf('about'));
  });
});

describe('rules', () => {
  test('every effect of a rule can be chosen', () => {
    expect(RULE_EFFECTS.map((e) => e.effect)).toEqual([
      'never-record',
      'auto-record',
      'full-screen-alert',
      'allow-summary',
      'block-summary',
    ]);
  });

  test('a form gives the rule with only the fields that were filled, and back', () => {
    const form = {
      ...EMPTY_RULE_FORM,
      effect: 'block-summary' as const,
      titlePattern: ' 1:1 * ',
      attendeeDomain: ' example.com ',
      minAttendees: '2',
      maxAttendees: '',
    };
    const rule = ruleOfForm('rule-3', form);
    expect(rule).toEqual({
      id: 'rule-3',
      effect: 'block-summary',
      match: { titlePattern: '1:1 *', attendeeDomain: 'example.com', minAttendees: 2 },
    });
    expect(formOfRule(rule)).toEqual({ ...form, titlePattern: '1:1 *', attendeeDomain: 'example.com' });
    expect(formOfRule('not a rule')).toEqual(EMPTY_RULE_FORM);
  });

  test('a rule of the never-record switch says which meeting or series, and keeps it when edited', () => {
    const one = { id: 'rule-2', effect: 'never-record', match: { eventId: 'uid-1:2026-11-24T18:00:00Z' } };
    const series = { id: 'rule-3', effect: 'never-record', match: { seriesId: 'uid-1' } };
    expect(ruleSummary(one)).toBe('Never record: one meeting (set from its row or reminder)');
    expect(ruleSummary(series)).toBe(
      'Never record: every meeting of one series (set from its row or reminder)',
    );
    expect(ruleOfForm('rule-2', formOfRule(one))).toEqual(one);
    expect(ruleOfForm('rule-3', { ...formOfRule(series), effect: 'block-summary' })).toEqual({
      ...series,
      effect: 'block-summary',
    });
  });

  test('starred and has a link are boxes of the form, in the rule only when ticked', () => {
    const form = { ...EMPTY_RULE_FORM, effect: 'full-screen-alert' as const, starred: true, hasLink: true };
    const rule = ruleOfForm('rule-4', form);
    expect(rule).toEqual({
      id: 'rule-4',
      effect: 'full-screen-alert',
      match: { starred: true, hasLink: true },
    });
    expect(formOfRule(rule)).toEqual(form);
    expect(ruleOfForm('r', { ...EMPTY_RULE_FORM, titlePattern: 'x' }).match).toEqual({ titlePattern: 'x' });
    expect(ruleSummary(rule)).toBe('Full-screen alert: starred (high importance), with a meeting link');
  });

  test('someone outside my mail domains is a box of the form, in the rule only when ticked', () => {
    const form = { ...EMPTY_RULE_FORM, effect: 'block-summary' as const, outsideAttendee: true };
    const rule = ruleOfForm('rule-5', form);
    expect(rule).toEqual({ id: 'rule-5', effect: 'block-summary', match: { outsideAttendee: true } });
    expect(formOfRule(rule)).toEqual(form);
    expect(
      formOfRule({ id: 'r', effect: 'block-summary', match: { outsideAttendee: 'yes' } }).outsideAttendee,
    ).toBe(false);
    expect(ruleSummary(rule)).toBe('Never summarize: with someone outside your mail domains');
  });

  test('without own domains the field says it cannot be checked; with them it says nothing', () => {
    expect(outsideNote([])).toMatch(
      /^Your mail domains are not set \(Recording page\), so this cannot be checked/,
    );
    expect(outsideNote(['example.com'])).toBeUndefined();
  });

  test('a size that is not a whole number goes to the matcher as it is, which refuses it', () => {
    const rule = ruleOfForm('r', { ...EMPTY_RULE_FORM, titlePattern: 'x', minAttendees: 'two' });
    expect(previewRule(rule, []).problem).toBe('The meeting size is not a whole number.');
    const half = ruleOfForm('r', { ...EMPTY_RULE_FORM, titlePattern: 'x', maxAttendees: '2.5' });
    expect(previewRule(half, []).problem).toBe('The meeting size is not a whole number.');
  });

  test('a new rule gets an id no other rule has', () => {
    expect(newRuleId([])).toBe('rule-1');
    expect(newRuleId([never, { id: 'rule-2' }, 'junk'])).toBe('rule-3');
    // After a rule was removed, past the highest: never the id of one that went.
    expect(newRuleId([{ id: 'rule-5' }])).toBe('rule-6');
  });

  test('a save sends the one rule and where it goes, never the list', () => {
    expect(ruleSave(undefined, never, 'rev1')).toEqual({ key: 'rules', revision: 'rev1', item: never });
    expect(ruleSave(2, never, 'rev2')).toEqual({ key: 'rules', revision: 'rev2', index: 2, item: never });
    expect(listRemove('rules', 1, 'rev3')).toEqual({ key: 'rules', revision: 'rev3', remove: 1 });
  });

  test('two rules with one id are named, with how to fix it', () => {
    const twin = { id: 'rule-1', effect: 'block-summary', match: { titlePattern: 'salary' } };
    expect(
      twinLines([never, twin, { id: 'rule-2', effect: 'auto-record', match: { calendarId: 'c' } }]),
    ).toEqual([
      'Two rules have the id "rule-1": Never record: title matches "board", and Never summarize: title matches "salary". Remove one of them, or change its id in settings.json.',
    ]);
    expect(twinLines([never, 'junk', { id: 'unreadable-settings' }])).toEqual([]);
  });

  test('what a rule says, in words, or that it cannot be read', () => {
    expect(ruleSummary(never)).toBe('Never record: title matches "board"');
    expect(
      ruleSummary({
        id: 'x',
        effect: 'auto-record',
        match: { attendeeEmail: 'ana@example.com', calendarId: 'work', minAttendees: 2, maxAttendees: 5 },
      }),
    ).toBe(
      'Record by itself: with ana@example.com, calendar work, at least 2 attendees, at most 5 attendees',
    );
    expect(ruleSummary({ id: 'x', effect: 'shred', match: {} })).toBeUndefined();
    expect(ruleSummary({ id: 'unreadable-settings' })).toBeUndefined();
  });

  test('the preview in words', () => {
    expect(previewLines(undefined)).toEqual([]);
    expect(previewLines({ problem: 'The title pattern is empty.', matches: [], unsure: [] })).toEqual([]);
    expect(previewLines({ matches: [], unsure: [] })).toEqual(["It matches none of today's meetings."]);
    expect(
      previewLines({
        matches: [
          { id: 'a', title: 'Board Review', start: '' },
          { id: 'b', title: 'Board Lunch', start: '' },
        ],
        unsure: [{ id: 'c', title: 'Board Dinner', start: '' }],
      }),
    ).toEqual([
      'Today it matches: Board Review, Board Lunch.',
      'It cannot tell, as the calendar did not say who is invited or gave only part of the title: Board Dinner.',
    ]);
  });
});

describe('recording', () => {
  test('audio is kept 7 days, for ever, or until the transcript', () => {
    expect(retentionChoices(7)).toEqual([
      { value: '7', label: '7 days' },
      { value: 'forever', label: 'Forever' },
      { value: 'delete-after-transcript', label: 'Delete after the transcript' },
    ]);
    expect(retentionChoices(30).map((c) => c.label)).toContain('30 days');
    expect(retentionPatch('7')).toEqual({ audioRetention: 7 });
    expect(retentionPatch('30')).toEqual({ audioRetention: 30 });
    expect(retentionPatch('forever')).toEqual({ audioRetention: 'forever' });
    expect(retentionPatch('delete-after-transcript')).toEqual({ audioRetention: 'delete-after-transcript' });
  });

  test('the Gong address is saved trimmed, and empty is none', () => {
    expect(gongPatch(' recorder@example.com ')).toEqual({ gongAddress: 'recorder@example.com' });
    expect(gongPatch('  ')).toEqual({ gongAddress: '' });
  });
});

describe('vocabulary', () => {
  test('a term and its mishearings, one per comma', () => {
    expect(vocabEntryOf(' Anotaçaí ', 'anotasai,  anotassai ,')).toEqual({
      entry: { term: 'Anotaçaí', mishearings: ['anotasai', 'anotassai'] },
    });
    expect(vocabEntryOf('  ', 'x')).toEqual({ problem: 'Write the term.' });
    expect(vocabEntryOf('x'.repeat(201), '')).toEqual({ problem: 'The term is over 200 characters.' });
    expect(vocabEntryOf('Ana', 'y'.repeat(201))).toEqual({ problem: 'A mishearing is over 200 characters.' });
    expect(vocabEntryOf('Ana', Array(51).fill('a').join(','))).toEqual({
      problem: 'A term has at most 50 mishearings.',
    });
  });

  test('a save sends the one entry and where it goes', () => {
    const a = { term: 'Ana Souza', mishearings: ['anna sousa'] };
    expect(vocabSave(undefined, a, 'r')).toEqual({ key: 'vocabulary', revision: 'r', item: a });
    expect(vocabSave(1, a, 'r')).toEqual({ key: 'vocabulary', revision: 'r', index: 1, item: a });
    expect(listRemove('vocabulary', 0, 'r')).toEqual({ key: 'vocabulary', revision: 'r', remove: 0 });
  });

  const term = (t: string, ...mishearings: string[]) => ({ term: t, mishearings });

  test('several terms at once, one a line or one per comma, each as a term alone', () => {
    expect(termsToAdd('Kubernetes\nAna Souza, Anotaçaí\n\n  ,', '', [])).toEqual({
      entries: [term('Kubernetes'), term('Ana Souza'), term('Anotaçaí')],
      notTaken: [],
    });
    // Pasted from a list with Windows line ends.
    expect(termsToAdd('Kubernetes\r\nGrafana\r\n', '', [])).toMatchObject({
      entries: [term('Kubernetes'), term('Grafana')],
    });
  });

  test('one term takes its mishearings, as before; several terms take none', () => {
    expect(termsToAdd(' Anotaçaí ', 'anotasai, anotassai', [])).toEqual({
      entries: [term('Anotaçaí', 'anotasai', 'anotassai')],
      notTaken: [],
    });
    expect(termsToAdd('Kubernetes, Grafana', 'cuber netes', [])).toEqual({
      problem: 'Mishearings go with one term: type one term to give it its mishearings.',
    });
    expect(termsToAdd(' ,\n ', '', [])).toEqual({ problem: 'Write the term.' });
    expect(termsToAdd('Ana', 'y'.repeat(201), [])).toEqual({
      problem: 'A mishearing is over 200 characters.',
    });
  });

  test('each term is checked against the limits, and what is not taken is said, the others are added', () => {
    const list = [term('Grafana', 'grafana')];
    const long = 'L'.repeat(201);
    expect(termsToAdd(`Kubernetes\n${long}\nKUBERNETES\ngrafana\nTab\there`, '', list)).toEqual({
      entries: [term('Kubernetes')],
      notTaken: [
        { term: long, why: 'too-long' },
        { term: 'KUBERNETES', why: 'twice' },
        { term: 'grafana', why: 'listed' },
        { term: 'Tab\there', why: 'not-text' },
      ],
    });
    const nearlyFull = Array.from({ length: 998 }, (_, i) => term(`T${i}`));
    expect(termsToAdd('A, B, C, D', '', nearlyFull)).toEqual({
      entries: [term('A'), term('B')],
      notTaken: [
        { term: 'C', why: 'too-many' },
        { term: 'D', why: 'too-many' },
      ],
    });
  });

  test('what the page says after an add: how many went in, and each kind of term that did not', () => {
    expect(addedLines(3, [])).toEqual(['Added 3 terms.']);
    expect(addedLines(1, [])).toEqual(['Added 1 term.']);
    expect(
      addedLines(1, [
        { term: 'L'.repeat(201), why: 'too-long' },
        { term: 'KUBERNETES', why: 'twice' },
        { term: 'grafana', why: 'listed' },
        { term: 'C', why: 'too-many' },
        { term: 'D', why: 'too-many' },
        { term: 'Tab\there', why: 'not-text' },
      ]),
    ).toEqual([
      'Added 1 term.',
      `Not added, over 200 characters: ${'L'.repeat(40)}...`,
      'Not added, typed twice: KUBERNETES.',
      'Not added, already in the list (Edit changes a term): grafana.',
      'Not added, the list has 1000 terms, the most it can have: C, D.',
      'Not added, a tab or another control character in it: Tab here.',
    ]);
    expect(addedLines(0, [{ term: 'grafana', why: 'listed' }])).toEqual([
      'Not added, already in the list (Edit changes a term): grafana.',
    ]);
    expect(addedLines(1, [], 2)).toEqual(['Added 1 term.', '2 more were not added.']);
  });

  test('the page says what a term alone does, and what a mishearing does', () => {
    const html = renderToStaticMarkup(
      <VocabularyPage settings={defaultSettings()} revision="r" problems={[]} actions={actions()} />,
    );
    expect(html).toContain(
      'A term alone changes nothing in the transcript: it goes to Claude with a summary, so the summary spells it right.',
    );
    expect(html).toContain(
      'A mishearing is what corrects the transcript: each time it is heard, it is written as its term, in the live window, the meeting file and dictation.',
    );
    expect(html).toContain('Terms (one a line, or one per comma)');
  });
});

test('a refusal of the main process is told in words', () => {
  expect(problemLines(['rules'])).toEqual([
    'The rules were not saved: a rule cannot be used, or another rule has its id.',
  ]);
  expect(problemLines(['changed', 'maxTitle'])).toEqual(['The settings changed meanwhile. Try again.']);
  expect(problemLines(['gongAddress'])).toEqual(['The Gong address must be one email address.']);
  expect(problemLines(['rules-full'])).toEqual([
    'There are 200 rules already. Remove one before adding another.',
  ]);
  expect(problemLines(['vocabulary-full'])).toEqual([
    'There are 1000 terms already. Remove one before adding another.',
  ]);
  expect(problemLines(['vocabulary-too-large'])).toEqual([
    'The vocabulary is full: remove some entries first.',
  ]);
  expect(problemLines(['rules-too-large'])).toEqual(['The rules are full: remove some rules first.']);
  // A change the main process would not even take (larger than its channel takes).
  expect(problemLines(['refused'])).toEqual([
    'The change was not saved: it is larger than the settings take.',
  ]);
  expect(PREVIEW_REFUSED.problem).toBe('This rule is too long to check. Make a field shorter.');
});

test('a preview or a change that main does not take is told, never lost', async () => {
  const no = () => Promise.reject(new Error('refused'));
  expect(await askPreview(no, { id: 'x' })).toEqual(PREVIEW_REFUSED);
  const shown = { matches: [], unsure: [] };
  expect(await askPreview(async () => shown, { id: 'x' })).toBe(shown);
  expect(await orRefused(no(), () => 'refused')).toBe('refused');
  expect(await orRefused(Promise.resolve('saved'), () => 'refused')).toBe('saved');
});

function actions() {
  return {
    set: vi.fn(),
    list: vi.fn(async () => ({ settings: defaultSettings(), problems: [], revision: 'r' })),
    preview: vi.fn(async () => ({ matches: [], unsure: [] })),
  };
}

describe('rendered', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('the rules page lists each rule and offers to add one', () => {
    const settings: Settings = { ...defaultSettings(), rules: [never, { id: 'broken' }] };
    const html = renderToStaticMarkup(
      <RulesPage settings={settings} revision="r" problems={[]} actions={actions()} />,
    );
    expect(html).toContain('Never record: title matches &quot;board&quot;');
    expect(html).toContain('This rule cannot be read. It is kept until you remove it.');
    expect(html).toContain('Add a rule');
    // The page takes no more than the matcher.
    expect(html).toContain('maxLength="500" name="titlePattern"');
    expect(html).toContain('maxLength="1024" name="calendarId"');
    expect(html).toContain('name="starred"');
    expect(html).toContain('name="hasLink"');
    expect(html).toContain('Starred (high importance in Outlook)');
    expect(html).toContain('Has a meeting link');
    expect(html).toContain('name="outsideAttendee"');
    expect(html).toContain('Someone is outside my mail domains');
    // The default settings have no own domains: the page says the field cannot be checked.
    expect(html).toContain('data-note="outsideAttendee"');
    const withDomains = renderToStaticMarkup(
      <RulesPage
        settings={{ ...settings, ownDomains: ['example.com'] }}
        revision="r"
        problems={[]}
        actions={actions()}
      />,
    );
    expect(withDomains).not.toContain('data-note="outsideAttendee"');
    // The effect is a Choice: closed, it shows the form's effect; its list is RULE_EFFECTS (tested above).
    const effect = /<button[^>]*name="effect"[^>]*>([^<]*)<\/button>/.exec(html)?.[1];
    expect(RULE_EFFECTS.map((e) => e.label)).toContain(effect);
  });

  test('the rules page is a form from top to bottom, with the list of rules under it', () => {
    const settings: Settings = { ...defaultSettings(), rules: [never] };
    const html = renderToStaticMarkup(
      <RulesPage settings={settings} revision="r" problems={[]} actions={actions()} />,
    );
    expect(html).toContain('<fieldset class="rule-form">');
    const form = html.indexOf('</fieldset>');
    const list = html.indexOf('<ul class="rules">');
    expect(form).toBeGreaterThan(0);
    expect(list).toBeGreaterThan(form);
    expect(html.indexOf('Your rules')).toBeGreaterThan(form);
    // No list and no heading for it while there is no rule.
    const none = renderToStaticMarkup(
      <RulesPage settings={defaultSettings()} revision="r" problems={[]} actions={actions()} />,
    );
    expect(none).not.toContain('Your rules');
  });

  test('the rules page shows why a save was refused', () => {
    const html = renderToStaticMarkup(
      <RulesPage settings={defaultSettings()} revision="r" problems={['rules']} actions={actions()} />,
    );
    expect(html).toContain('The rules were not saved');
  });

  test('showing the pages sends nothing anywhere', () => {
    const fetch = vi.fn();
    const bridge = { invoke: vi.fn(), on: vi.fn() };
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('anotacai', bridge);
    const a = actions();
    const settings: Settings = { ...defaultSettings(), rules: [never], gongAddress: 'recorder@example.com' };
    renderToStaticMarkup(<RulesPage settings={settings} revision="r" problems={[]} actions={a} />);
    renderToStaticMarkup(<RecordingPage settings={settings} problems={[]} actions={a} />);
    renderToStaticMarkup(<VocabularyPage settings={settings} revision="r" problems={[]} actions={a} />);
    expect(fetch).not.toHaveBeenCalled();
    expect(bridge.invoke).not.toHaveBeenCalled();
    expect(a.set).not.toHaveBeenCalled();
    expect(a.list).not.toHaveBeenCalled();
  });

  test('the recording page has the retention and the Gong address', () => {
    const settings: Settings = { ...defaultSettings(), gongAddress: 'recorder@example.com' };
    const html = renderToStaticMarkup(
      <RecordingPage settings={settings} problems={[]} actions={actions()} />,
    );
    // Closed, the retention shows what is kept; its list is retentionChoices (tested above).
    expect(html).toMatch(/<button[^>]*name="audioRetention"[^>]*>7 days<\/button>/);
    expect(html).toContain('value="recorder@example.com"');
  });

  test('the time before a stop is suggested: a few lengths, the one set by hand among them, saved as seconds', () => {
    expect(silenceChoices(60)).toEqual([
      { value: '30', label: '30 seconds' },
      { value: '60', label: '1 minute' },
      { value: '120', label: '2 minutes' },
      { value: '300', label: '5 minutes' },
    ]);
    // One written into the file by hand stays a choice, in its place.
    expect(silenceChoices(90).map((c) => c.label)).toEqual([
      '30 seconds',
      '1 minute',
      '90 seconds',
      '2 minutes',
      '5 minutes',
    ]);
    expect(silencePatch('120')).toEqual({ silenceStopSec: 120 });
    // What the choices offer is what the settings take.
    for (const { value } of silenceChoices(60))
      expect(SettingsSchema.safeParse({ ...defaultSettings(), ...silencePatch(value) }).success).toBe(true);
    const html = renderToStaticMarkup(
      <RecordingPage settings={defaultSettings()} problems={[]} actions={actions()} />,
    );
    expect(html).toMatch(/<button[^>]*name="silenceStopSec"[^>]*>1 minute<\/button>/);
    expect(html).toContain('nothing stops by itself');
  });

  test('the recording page has the switch that stops a recording when its call ends, on unless turned off', () => {
    const page = (settings: Settings) =>
      renderToStaticMarkup(<RecordingPage settings={settings} problems={[]} actions={actions()} />);
    const box = (html: string) => /<input[^>]*name="stopWhenCallEnds"[^>]*>/.exec(html)?.[0] ?? '';
    expect(box(page(defaultSettings()))).toContain('checked=""');
    expect(box(page({ ...defaultSettings(), stopWhenCallEnds: false }))).not.toContain('checked');
    expect(page(defaultSettings())).toContain('Stop a recording when its call ends');
    // It says what it waits for and how long there is to say no.
    expect(page(defaultSettings())).toMatch(/15\s+seconds.*30 seconds/s);
  });

  test('the recording page has the switch for the time on note lines, on unless turned off', () => {
    const page = (settings: Settings) =>
      renderToStaticMarkup(<RecordingPage settings={settings} problems={[]} actions={actions()} />);
    const box = (html: string) => /<input[^>]*name="noteStamps"[^>]*>/.exec(html)?.[0] ?? '';
    expect(box(page(defaultSettings()))).toContain('checked=""');
    expect(box(page({ ...defaultSettings(), noteStamps: false }))).not.toContain('checked');
    expect(page(defaultSettings())).toContain('Put the time in front of each line of my notes');
    expect(page(defaultSettings())).toContain('It is the time the line was started, not of later edits.');
  });

  test('the recording page lists each held recording with Keep and Delete, and nothing when none is held', () => {
    const held = [
      { sessionId: '20261124-150000-a1b2c3', startedAt: '2026-11-24T15:00:00-03:00', title: 'Conselho' },
    ];
    const html = renderToStaticMarkup(
      <RecordingPage settings={defaultSettings()} problems={[]} actions={actions()} held={held} />,
    );
    expect(html).toContain('Held recordings');
    expect(html).toContain('Conselho');
    expect(html).toContain('2026-11-24 15:00');
    expect(html).toContain('>Keep<');
    expect(html).toContain('>Delete<');
    const none = renderToStaticMarkup(
      <RecordingPage settings={defaultSettings()} problems={[]} actions={actions()} held={[]} />,
    );
    expect(none).not.toContain('Held recordings');
  });

  test('the recording page offers the second model for Transcribe again, and says when it is there', () => {
    const page = (state: 'missing' | 'ready') =>
      renderToStaticMarkup(
        <RecordingPage
          settings={defaultSettings()}
          problems={[]}
          actions={actions()}
          turbo={{ state, phase: 'download', done: 0, total: 1 }}
        />,
      );
    expect(page('missing')).toContain('>Download Whisper turbo<');
    expect(page('ready')).toContain('Transcribe again uses Whisper large-v3-turbo.');
    expect(page('ready')).not.toContain('<button type="button">Download');
  });

  test('the vocabulary page lists terms with their mishearings', () => {
    const settings: Settings = {
      ...defaultSettings(),
      vocabulary: [{ term: 'Ana Souza', mishearings: ['anna sousa', 'ana sosa'] }],
    };
    const html = renderToStaticMarkup(
      <VocabularyPage settings={settings} revision="r" problems={[]} actions={actions()} />,
    );
    expect(html).toContain('Ana Souza');
    expect(html).toContain('anna sousa, ana sosa');
  });
});

// The preview the main process gives: today's meetings of the agenda, never sent anywhere.
test('the preview of the main process uses only what it is given', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const ev = (id: string, title: string): CalendarEvent => ({
    id,
    providerId: 'ics',
    calendarId: 'c',
    title,
    start: '2026-11-24T10:00:00Z',
    end: '2026-11-24T10:30:00Z',
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [],
    attendeesKnown: true,
  });
  expect(previewRule(never, [ev('a', 'Board Review'), ev('b', 'Planning')]).matches.map((m) => m.id)).toEqual(
    ['a'],
  );
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe('the microphone', () => {
  const NAMES = ['MacBook Pro Microphone (Built-in)', 'Jabra Evolve2 65 (0b0e:24c8)'];

  test("the system's first, then each one that is connected, by its name", () => {
    expect(microphoneChoices('', NAMES)).toEqual([
      { value: '', label: "The system's microphone" },
      { value: NAMES[0], label: NAMES[0] },
      { value: NAMES[1], label: NAMES[1] },
    ]);
  });

  test('the chosen one that is not connected stays in the list, and says so', () => {
    expect(microphoneChoices('Yeti Nano', NAMES).at(-1)).toEqual({
      value: 'Yeti Nano',
      label: 'Yeti Nano (not connected)',
    });
    expect(microphoneChoices(NAMES[1] ?? '', NAMES)).toHaveLength(3);
    // Before the names are there, the chosen one is not called missing.
    expect(microphoneChoices('Yeti Nano', undefined)).toEqual([
      { value: '', label: "The system's microphone" },
      { value: 'Yeti Nano', label: 'Yeti Nano' },
    ]);
  });

  test('picking one saves its name; picking the system saves no name', () => {
    expect(microphonePatch(NAMES[1] ?? '')).toEqual({ microphone: NAMES[1] });
    expect(microphonePatch('')).toEqual({ microphone: '' });
  });

  test('the Recording page offers the choice with what is chosen, and to look again', () => {
    const settings: Settings = { ...defaultSettings(), microphone: NAMES[1] ?? '' };
    const html = renderToStaticMarkup(
      <RecordingPage
        settings={settings}
        problems={[]}
        actions={actions()}
        microphones={{ names: NAMES, asked: false }}
      />,
    );
    expect(html).toContain('Microphone');
    expect(html).toContain(NAMES[1]);
    expect(html).toContain('Look again');
    expect(html).toContain('Recordings and dictation use it.');
    expect(html).not.toContain('role="status"');
  });

  test('no names: the page says how to get them before it says that there is no microphone', () => {
    expect(microphoneHint(undefined)).toBeUndefined();
    expect(microphoneHint({ names: NAMES, asked: false })).toBeUndefined();
    // Opening the page never turns the microphone on: the names may be hidden until the owner asks.
    expect(microphoneHint({ names: [], asked: false })).toBe(
      'The names of the microphones are not shown yet. Look again asks the system for them, which turns the microphone on for a moment.',
    );
    expect(microphoneHint({ names: [], asked: true })).toBe(
      "No microphone was found. If one is connected, allow the microphone for Anotaçaí in the system's settings, then look again.",
    );
    const html = renderToStaticMarkup(
      <RecordingPage
        settings={defaultSettings()}
        problems={[]}
        actions={actions()}
        microphones={{ names: [], asked: true }}
      />,
    );
    expect(html).toContain('The system&#x27;s microphone');
    expect(html).toContain('No microphone was found');
  });

  test('names that are not shown are not known: the chosen one is not called missing', () => {
    expect(microphonesKnown(undefined)).toBeUndefined();
    expect(microphonesKnown({ names: [], asked: false })).toBeUndefined();
    expect(microphonesKnown({ names: [], asked: true })).toEqual([]);
    expect(microphonesKnown({ names: NAMES, asked: false })).toEqual(NAMES);
    const html = renderToStaticMarkup(
      <RecordingPage
        settings={{ ...defaultSettings(), microphone: 'Yeti Nano' }}
        problems={[]}
        actions={actions()}
        microphones={{ names: [], asked: false }}
      />,
    );
    expect(html).toContain('Yeti Nano');
    expect(html).not.toContain('(not connected)');
    expect(html).toContain('The names of the microphones are not shown yet.');
  });

  test('a look that shows no names does not take away the names an asked look gave', () => {
    const asked = { names: NAMES, asked: true };
    expect(microphoneLook(asked, { names: [], asked: false })).toBe(asked);
    expect(microphoneLook(undefined, { names: [], asked: false })).toEqual({ names: [], asked: false });
    expect(microphoneLook(asked, { names: [], asked: true })).toEqual({ names: [], asked: true });
    expect(microphoneLook(asked, { names: [NAMES[0] ?? ''], asked: false })).toEqual({
      names: [NAMES[0]],
      asked: false,
    });
  });

  test('a setting is a name of at most 200 characters, and none by default', () => {
    expect(defaultSettings().microphone).toBe('');
    expect(SettingsSchema.safeParse({ microphone: 'M'.repeat(200) }).success).toBe(true);
    expect(SettingsSchema.safeParse({ microphone: 'M'.repeat(201) }).success).toBe(false);
    expect(SettingsSchema.safeParse({ microphone: 7 }).success).toBe(false);
  });
});
