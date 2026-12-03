import { useEffect, useRef, useState } from 'react';
import type { ModelStep } from '../../core/firstRun/modelSetup.ts';
import type { RulePreview } from '../../core/rules/edit.ts';
import { RULE_LIMITS } from '../../core/rules/limits.ts';
import type { ListChange } from '../../core/settings/lists.ts';
import type { Settings } from '../../core/settings/schema.ts';
import type { HeldView, MicrophoneList, SettingsPatch, SettingsResult } from '../../shared/ipc.ts';
import type { VocabEntry } from '../../shared/types.ts';
import { Choice } from '../shared/Choice.tsx';
import {
  addedLines,
  askPreview,
  EMPTY_RULE_FORM,
  formOfRule,
  gongPatch,
  listRemove,
  microphoneChoices,
  microphoneHint,
  microphonePatch,
  microphonesKnown,
  type NotTaken,
  newRuleId,
  outsideNote,
  ownDomainsPatch,
  previewLines,
  problemLines,
  RULE_EFFECTS,
  type RuleForm,
  retentionChoices,
  retentionPatch,
  ruleOfForm,
  ruleSave,
  ruleSummary,
  silenceChoices,
  silencePatch,
  termsToAdd,
  turboLines,
  twinLines,
  vocabEntryOf,
  vocabSave,
} from './recordingModel.ts';

export type RecordingPageActions = {
  set: (patch: SettingsPatch) => void;
  /** One rule or term added, replaced or removed. What main answers is shown by the settings window. */
  list: (change: ListChange) => Promise<SettingsResult>;
  /**
   * Several terms added, one after another through `list`, each with its limits. The window then says what went in
   * and what did not (`vocabNote`), also once the page is made again with what was saved.
   */
  addTerms?: (entries: VocabEntry[], notTaken: NotTaken[]) => Promise<void>;
  /** Main checks a rule as typed against today's meetings. Nothing is saved or sent anywhere. */
  preview: (rule: Record<string, unknown>) => Promise<RulePreview>;
  /** The owner's Keep or Delete of a held recording. */
  decideHeld?: (sessionId: string, choice: 'keep' | 'delete') => void;
  /** The second speech model: download (or resume, or try again), or pause. */
  turbo?: (what: 'download' | 'pause') => void;
  /** Asks the system for the microphones again. */
  lookMicrophones?: () => void;
};

type PageProps = { settings: Settings; problems: string[]; actions: RecordingPageActions };

/** Recordings a never-record rule held: nothing is made of them, nor deleted, until the owner chooses. */
function HeldList({ held, decide }: { held: HeldView[]; decide: RecordingPageActions['decideHeld'] }) {
  if (held.length === 0) return null;
  return (
    <div className="card">
      <h3>Held recordings</h3>
      <p>
        A never-record rule came to cover these recordings, so they were stopped and kept as they are. Keep
        transcribes one and writes its meeting file. Delete removes its audio and transcript; the meeting file
        keeps your notes.
      </p>
      <ul className="held">
        {held.map((h) => (
          <li key={h.sessionId}>
            <span>
              {h.title} ({h.startedAt.slice(0, 10)} {h.startedAt.slice(11, 16)})
            </span>{' '}
            <button type="button" onClick={() => decide?.(h.sessionId, 'keep')}>
              Keep
            </button>
            <button type="button" onClick={() => decide?.(h.sessionId, 'delete')}>
              Delete
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Problems({ problems }: { problems: string[] }) {
  const lines = problemLines(problems);
  return lines.length === 0 ? null : (
    <p className="problem" role="alert">
      {lines.join(' ')}
    </p>
  );
}

const FIELDS: {
  key: Exclude<keyof RuleForm, 'effect' | 'eventId' | 'seriesId' | 'starred' | 'hasLink' | 'outsideAttendee'>;
  label: string;
  type?: 'number';
}[] = [
  { key: 'titlePattern', label: 'Title pattern' },
  { key: 'attendeeEmail', label: 'Attendee email' },
  { key: 'attendeeDomain', label: 'Attendee domain' },
  { key: 'calendarId', label: 'Calendar id' },
  { key: 'minAttendees', label: 'At least this many attendees', type: 'number' },
  { key: 'maxAttendees', label: 'At most this many attendees', type: 'number' },
];

const idOf = (rule: unknown): string | undefined => {
  const id = typeof rule === 'object' && rule !== null ? (rule as { id?: unknown }).id : undefined;
  return typeof id === 'string' && id.trim() !== '' ? id : undefined;
};

export function RulesPage({ settings, revision, problems, actions }: PageProps & { revision: string }) {
  const { rules } = settings;
  // The index of the rule edited, or undefined for a new one.
  const [editing, setEditing] = useState<number>();
  const [form, setForm] = useState<RuleForm>(EMPTY_RULE_FORM);
  const [preview, setPreview] = useState<{ of: string; answer: RulePreview }>();
  const id = (editing === undefined ? undefined : idOf(rules[editing])) ?? newRuleId(rules);
  const draft = ruleOfForm(id, form);
  const typed = Object.keys(draft.match).length > 0 || editing !== undefined;
  const asked = JSON.stringify(draft);
  const latest = useRef(asked);
  latest.current = asked;
  useEffect(() => {
    if (!typed) return;
    // Main may refuse it before the matcher sees it: it is larger than the channel takes.
    void askPreview(actions.preview, JSON.parse(asked)).then((answer) => {
      if (latest.current === asked) setPreview({ of: asked, answer });
    });
  }, [asked, typed, actions]);
  const shown = typed && preview?.of === asked ? preview.answer : undefined;
  const edit = (index: number | undefined) => {
    setEditing(index);
    setForm(index === undefined ? EMPTY_RULE_FORM : formOfRule(rules[index]));
    setPreview(undefined);
  };
  return (
    <section>
      <h2>Rules</h2>
      <div className="card">
        <p>
          A rule applies to every meeting it matches, in any order: never record wins over record by itself,
          and never summarize wins over summarize without asking. A title pattern matches anywhere in the
          title: * is any text and ? is one character, and case and accents do not count. Starred is what the
          calendar marks as high importance (Outlook through Microsoft 365 or an ICS link; the Mac's calendar
          does not say).
        </p>
        <Problems problems={problems} />
        <fieldset className="rule-form">
          <legend>{editing === undefined ? 'Add a rule' : 'Edit the rule'}</legend>
          <label>
            Effect
            <Choice
              name="effect"
              value={form.effect}
              options={RULE_EFFECTS.map((e) => ({ value: e.effect, label: e.label }))}
              onChange={(v) => setForm({ ...form, effect: v as RuleForm['effect'] })}
            />
          </label>
          {FIELDS.map((f) => (
            <label key={f.key}>
              {f.label}
              <input
                name={f.key}
                {...(f.type
                  ? { type: f.type, min: 0, step: 1 }
                  : { maxLength: RULE_LIMITS[f.key as keyof typeof RULE_LIMITS] })}
                value={form[f.key]}
                onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
              />
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              name="starred"
              checked={form.starred}
              onChange={(e) => setForm({ ...form, starred: e.target.checked })}
            />{' '}
            Starred (high importance in Outlook)
          </label>
          <label>
            <input
              type="checkbox"
              name="hasLink"
              checked={form.hasLink}
              onChange={(e) => setForm({ ...form, hasLink: e.target.checked })}
            />{' '}
            Has a meeting link
          </label>
          <label>
            <input
              type="checkbox"
              name="outsideAttendee"
              checked={form.outsideAttendee}
              onChange={(e) => setForm({ ...form, outsideAttendee: e.target.checked })}
            />{' '}
            Someone is outside my mail domains
          </label>
          {outsideNote(settings.ownDomains) !== undefined && (
            <p className="note" data-note="outsideAttendee">
              {outsideNote(settings.ownDomains)}
            </p>
          )}
          {shown?.problem !== undefined && (
            <p className="problem" role="alert">
              {shown.problem}
            </p>
          )}
          {previewLines(shown).map((line) => (
            <p key={line} className="preview">
              {line}
            </p>
          ))}
          <div className="form-buttons">
            <button
              type="button"
              disabled={shown === undefined || shown.problem !== undefined}
              onClick={() => void actions.list(ruleSave(editing, draft, revision))}
            >
              Save the rule
            </button>
            {(editing !== undefined || typed) && (
              <button type="button" onClick={() => edit(undefined)}>
                Cancel
              </button>
            )}
          </div>
        </fieldset>
        {twinLines(rules).map((line) => (
          <p key={line} className="problem">
            {line}
          </p>
        ))}
      </div>
      {/* The list is always there (tests and screen readers find it); its card and heading only with rules. */}
      {rules.length > 0 ? (
        <div className="card">
          <h3>Your rules</h3>
          <ul className="rules">
            {rules.map((rule, i) => (
              // A rule written by hand may have no id, or the id of another.
              // biome-ignore lint/suspicious/noArrayIndexKey: the place is what a rule is here
              <li key={i}>
                <span>
                  {ruleSummary(rule) ?? 'This rule cannot be read. It is kept until you remove it.'}
                </span>{' '}
                <button type="button" onClick={() => edit(i)}>
                  Edit
                </button>
                <button type="button" onClick={() => void actions.list(listRemove('rules', i, revision))}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <ul className="rules" />
      )}
    </section>
  );
}

/** Whisper turbo, for Transcribe again. */
function Turbo({ step, act }: { step: ModelStep; act: RecordingPageActions['turbo'] }) {
  const { text, button } = turboLines(step);
  return (
    <div className="card">
      <h3>Transcribe again</h3>
      <p>{text}</p>
      {button && (
        <button type="button" onClick={() => act?.(step.state === 'downloading' ? 'pause' : 'download')}>
          {button}
        </button>
      )}
    </div>
  );
}

export function RecordingPage({
  settings,
  problems,
  actions,
  held = [],
  turbo,
  microphones,
}: PageProps & { held?: HeldView[]; turbo?: ModelStep; microphones?: MicrophoneList | undefined }) {
  const kept = String(settings.audioRetention);
  const hint = microphoneHint(microphones);
  const [domainsProblem, setDomainsProblem] = useState<string>();
  return (
    <section>
      <h2>Recording</h2>
      <div className="card">
        <Problems problems={problems} />
        <label>
          Microphone
          <Choice
            name="microphone"
            value={settings.microphone}
            options={microphoneChoices(settings.microphone, microphonesKnown(microphones))}
            onChange={(v) => actions.set(microphonePatch(v))}
          />
        </label>
        <p>
          Recordings and dictation use it. When it is not connected, the system's microphone is used and
          Anotaçaí says so.{' '}
          <button type="button" className="link" onClick={() => actions.lookMicrophones?.()}>
            Look again
          </button>
        </p>
        {hint && (
          <p className="problem" role="status">
            {hint}
          </p>
        )}
        <label>
          Keep the audio of a meeting
          <Choice
            name="audioRetention"
            value={kept}
            options={retentionChoices(settings.audioRetention)}
            onChange={(v) => actions.set(retentionPatch(v))}
          />
        </label>
        <p>The transcript stays in the meeting file whatever you choose. Audio never leaves this computer.</p>
        <label>
          Ask whether to stop when nobody has spoken for
          <Choice
            name="silenceStopSec"
            value={String(settings.silenceStopSec)}
            options={silenceChoices(settings.silenceStopSec)}
            onChange={(v) => actions.set(silencePatch(v))}
          />
        </label>
        <p>
          A small window asks, and nothing stops by itself. After Keep recording it asks again only once
          someone has spoken, and then after a silence twice as long.
        </p>
        <label className="switch">
          <input
            type="checkbox"
            name="stopWhenCallEnds"
            checked={settings.stopWhenCallEnds}
            onChange={(e) => actions.set({ stopWhenCallEnds: e.target.checked })}
          />
          Stop a recording when its call ends
        </label>
        <p>
          When the app of the call has let go of the microphone and nobody has made a sound for 15 seconds, on
          either side, a small window says so and the recording stops 30 seconds later, unless you press Keep
          recording. Only for a recording during which another app had the microphone and the other side was
          heard.
        </p>
        <label className="switch">
          <input
            type="checkbox"
            name="noteStamps"
            checked={settings.noteStamps}
            onChange={(e) => actions.set({ noteStamps: e.target.checked })}
          />
          Put the time in front of each line of my notes
        </label>
        <p>
          In the live window, each line you start gets the time since the recording started, as the transcript
          lines have it, such as [00:12:07]. It is the time the line was started, not of later edits. It is
          plain text, which you may change or delete.
        </p>
        <label>
          Gong address
          <input
            name="gongAddress"
            type="email"
            placeholder="The address Gong's recorder is invited with"
            defaultValue={settings.gongAddress ?? ''}
            onBlur={(e) => {
              if (e.target.value.trim() !== (settings.gongAddress ?? ''))
                actions.set(gongPatch(e.target.value));
            }}
          />
        </label>
        <p>When it is among the invitees, the reminder says that Gong is on the call. Empty is none.</p>
        <label>
          Your mail domains
          <input
            name="ownDomains"
            placeholder="example.com, example.org"
            defaultValue={settings.ownDomains.join(', ')}
            onBlur={(e) => {
              const read = ownDomainsPatch(e.target.value, settings.ownDomains);
              setDomainsProblem('problem' in read ? read.problem : undefined);
              if ('patch' in read) actions.set(read.patch);
            }}
          />
        </label>
        {domainsProblem && (
          <p className="problem" role="status">
            {domainsProblem}
          </p>
        )}
        <p>
          A meeting with someone outside these domains starts recording in English, one with only your own
          people in Português, and one without an attendee list in the language you used last. Empty: always
          the last one.
        </p>
      </div>
      {turbo && <Turbo step={turbo} act={actions.turbo} />}
      <HeldList held={held} decide={actions.decideHeld} />
    </section>
  );
}

/** Without addTerms: every term, one after another through list, each with the revision the last one left. */
async function addEach(
  actions: RecordingPageActions,
  entries: VocabEntry[],
  revision: string,
): Promise<void> {
  let at = revision;
  for (const entry of entries) {
    const r = await actions.list(vocabSave(undefined, entry, at));
    if (r.problems.length > 0) return;
    at = r.revision;
  }
}

export function VocabularyPage({
  settings,
  revision,
  problems,
  actions,
  vocabNote = [],
}: PageProps & { revision: string; vocabNote?: string[] }) {
  const list = settings.vocabulary;
  const [editing, setEditing] = useState<number>();
  const [term, setTerm] = useState('');
  const [heard, setHeard] = useState('');
  const [problem, setProblem] = useState<string>();
  const edit = (index: number | undefined) => {
    const entry = index === undefined ? undefined : list[index];
    setEditing(index);
    setTerm(entry?.term ?? '');
    setHeard(entry?.mishearings.join(', ') ?? '');
    setProblem(undefined);
  };
  return (
    <section>
      <h2>Vocabulary</h2>
      <div className="card">
        <p>
          Names and terms, with what the transcription has been heard to make of them. A term alone changes
          nothing in the transcript: it goes to Claude with a summary, so the summary spells it right. A
          mishearing is what corrects the transcript: each time it is heard, it is written as its term, in the
          live window, the meeting file and dictation.
        </p>
        <p>
          While a recording runs, a word can also be corrected in the live window: select it in the transcript
          and choose Correct this word.
        </p>
        <Problems problems={problems} />
        {vocabNote.length > 0 && (
          <div className="added" role="status">
            {vocabNote.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}
        <ul className="vocabulary">
          {list.map((entry, i) => (
            // Two entries may have one term until the owner fixes them.
            // biome-ignore lint/suspicious/noArrayIndexKey: the place is what an entry is here
            <li key={i}>
              <strong>{entry.term}</strong>
              {entry.mishearings.length > 0 && <span> heard as {entry.mishearings.join(', ')}</span>}{' '}
              <button type="button" onClick={() => edit(i)}>
                Edit
              </button>
              <button type="button" onClick={() => void actions.list(listRemove('vocabulary', i, revision))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
        <fieldset className="stacked">
          <legend>{editing === undefined ? 'Add a term' : 'Edit the term'}</legend>
          {editing === undefined ? (
            <label>
              Terms (one a line, or one per comma)
              <textarea name="term" rows={3} value={term} onChange={(e) => setTerm(e.target.value)} />
            </label>
          ) : (
            <label>
              Term
              <input name="term" maxLength={200} value={term} onChange={(e) => setTerm(e.target.value)} />
            </label>
          )}
          <label>
            Heard as (one per comma)
            <input name="mishearings" value={heard} onChange={(e) => setHeard(e.target.value)} />
          </label>
          {problem && (
            <p className="problem" role="alert">
              {problem}
            </p>
          )}
          <div className="form-buttons">
            <button
              type="button"
              onClick={() => {
                if (editing !== undefined) {
                  const result = vocabEntryOf(term, heard);
                  if ('problem' in result) setProblem(result.problem);
                  else void actions.list(vocabSave(editing, result.entry, revision));
                  return;
                }
                const typed = termsToAdd(term, heard, list);
                if ('problem' in typed) setProblem(typed.problem);
                else if (typed.entries.length === 0) setProblem(addedLines(0, typed.notTaken).join(' '));
                else if (actions.addTerms) void actions.addTerms(typed.entries, typed.notTaken);
                else void addEach(actions, typed.entries, revision);
              }}
            >
              {editing === undefined ? 'Add' : 'Save the term'}
            </button>
            {editing !== undefined && (
              <button type="button" onClick={() => edit(undefined)}>
                Cancel
              </button>
            )}
          </div>
        </fieldset>
      </div>
    </section>
  );
}
