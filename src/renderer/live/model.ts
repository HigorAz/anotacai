import type { LiveControls } from '../../core/display/liveControls.ts';
import type { LiveLine, LiveView } from '../../core/liveLines.ts';
import {
  type ImageRefusal,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_PIXELS,
  MAX_IMAGES,
} from '../../core/meetingFile/images.ts';
import type { WriteFailure } from '../../core/meetingFile/writer.ts';
import type { Language } from '../../core/recording/language.ts';
import { LIST_LIMITS } from '../../core/settings/lists.ts';
import type { CorrectionRefusal } from '../../core/transcript/correction.ts';
import { sameWords, VOCAB_LIMITS } from '../../core/transcript/vocabulary.ts';

export type LiveModel = {
  status: string;
  /** The notes cannot be typed into: no recording runs, or it is over. */
  readOnly: boolean;
  /** A recording runs and is kept: the bar at the top says so in red. Not while a never-record rule holds it. */
  recording: boolean;
  lines: LiveLine[];
  /** What the transcript pane says when it has no line. */
  empty: string;
  saved?: string;
  notice?: string;
  /** While it records: the main language, shown and changeable (core/recording/language.ts). */
  language?: Language;
  /** While the notes can be typed and the switch is on: the start each new line's time counts from. */
  stampFrom?: string;
  /** A word of the transcript may be corrected now (LiveView.correct). */
  correct: boolean;
  /** The bar offers Delete this recording: it is over or stopping, and no delete of it was asked. */
  deletable?: true;
  /** What became of a delete that was asked: waiting for the transcript, being deleted, or why it was not. */
  deleteNotice?: string;
  /** It was deleted: the panes are gone with it. */
  deleted?: true;
};

const STATUS = {
  none: 'No recording is running.',
  live: 'Recording. Your notes are saved into My notes in the meeting file.',
  over: 'The recording is over. Your notes are in the meeting file, under My notes.',
  held: 'A never-record rule holds this recording, so its transcript is not kept. Your notes stay in My notes.',
} as const;

/** While the recording the window shows is paused or being finished (LiveControls.state), in place of Recording. */
const NOT_RECORDING = {
  paused: 'Paused. Your notes are still saved into My notes in the meeting file.',
  stopping: 'Finishing the recording. Your notes are saved into My notes in the meeting file.',
} as const;

/** Over, with notes that only Anotaçaí's copy in app data holds (the file could not take them). */
const WAITING = {
  over: 'The recording is over. Some of your notes are not in the meeting file yet: Anotaçaí keeps them and puts them there when it can.',
  held: 'A never-record rule holds this recording, so its transcript is not kept. Some of your notes are not in My notes yet: Anotaçaí keeps them and puts them there when it can.',
} as const;

/** Over, with notes that neither the file nor Anotaçaí's copy took: they are in the window only. */
const ONLY_HERE = {
  over: 'The recording is over. Some of your notes could not go into the meeting file, and Anotaçaí could not keep a copy: they are only in this window. Copy them somewhere before you close it.',
  held: 'A never-record rule holds this recording, so its transcript is not kept. Some of your notes could not go into My notes, and Anotaçaí could not keep a copy: they are only in this window. Copy them somewhere before you close it.',
} as const;

const EMPTY = {
  none: 'The transcript shows here while a recording runs.',
  live: 'Phrases show here as they are transcribed.',
  over: 'No phrase was transcribed.',
  held: 'No transcript is kept for this recording.',
} as const;

const NOTICES = {
  'file-changed': 'My notes was changed in the file. This window shows it now.',
  'both-kept':
    "My notes was changed in the file while you typed here. Both are kept: the file's text first, then yours.",
} as const;

const WHY: Partial<Record<WriteFailure, string>> = {
  'not-found': 'the meeting file is not there',
  'folder-missing': 'the meetings folder is missing',
  'folder-not-writable': 'the meetings folder cannot be written',
  'file-read-only': 'the meeting file is read-only',
  'duplicate-id': 'two files have the id of this meeting',
  'notes-too-long': 'My notes is longer than 200,000 characters',
  'open-code-block': 'a code block in the file is never closed',
  'marker-missing': 'the file was changed so that its sections cannot be told apart',
  'marker-duplicated': 'the file was changed so that its sections cannot be told apart',
  'marker-nested': 'the file was changed so that its sections cannot be told apart',
  'marker-out-of-order': 'the file was changed so that its sections cannot be told apart',
};

const IMAGE_REFUSED: Record<ImageRefusal, string> = {
  'no-recording': 'no recording is running to add it to',
  'not-an-image': 'the clipboard holds no image that can be read',
  'has-text': 'the clipboard holds text too, so no image was taken',
  busy: 'another image is still being saved',
  'too-many-pixels': `it has more than ${MAX_IMAGE_PIXELS / 1_000_000} million pixels`,
  'too-many-bytes': `it is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB`,
  'too-many': `this meeting has ${MAX_IMAGES} images, the most it can have`,
  'folder-missing': 'the meetings folder is missing',
  'folder-not-writable': 'the meetings folder cannot be written',
  'linked-folder': 'the images folder in the meetings folder is a link or not a folder',
  io: 'it could not be saved in the meetings folder',
};

/** Why an image pasted into the notes was not added, in one line. Nothing was put into the notes. */
export const imageRefusalText = (code: ImageRefusal): string =>
  `The image was not added: ${IMAGE_REFUSED[code]}. Nothing was put into your notes.`;

/**
 * What the window says of the last image pasted: why it was not added, or that it was saved and its line could
 * not go in (the notes stopped taking text as it was saved), with where it is.
 */
export type ImageNotice = { refused: ImageRefusal } | { notPutIn: string };

export const imageNoticeText = (notice: ImageNotice): string =>
  'refused' in notice
    ? imageRefusalText(notice.refused)
    : `The image was saved in the meetings folder as ${notice.notPutIn}, but its line could not go into your notes: they no longer take text.`;

/** How long a notice of an image stays when the owner does not type. */
export const IMAGE_NOTICE_MS = 10_000;

/**
 * What the live window shows. The text of the notes is the window's own (main.tsx). `state`: of the recording
 * that runs, as the buttons are told it (core/display/liveControls.ts): a recording the window shows as running
 * says Paused or Finishing by it, and is red only while it records.
 */
export function liveModel(view: LiveView, lines: LiveLine[], state?: LiveControls['state']): LiveModel {
  const { phase } = view;
  const base: Pick<LiveModel, 'status' | 'readOnly' | 'empty' | 'recording'> = {
    status: STATUS[phase],
    readOnly: phase !== 'live',
    recording: phase === 'live',
    empty: EMPTY[phase],
  };
  if (view.phase === 'none') return { ...base, lines: [], correct: false };
  if (view.deletion?.state === 'deleted')
    return {
      ...base,
      status: view.deletion.text,
      readOnly: true,
      recording: false,
      lines: [],
      empty: '',
      correct: false,
      deleted: true,
    };
  if (view.phase !== 'live' && view.saved !== 'saved')
    base.status = (view.copyFailed ? ONLY_HERE : WAITING)[view.phase];
  const held = view.phase === 'held' || view.held === true;
  if (view.phase === 'live' && held) {
    base.status = STATUS.held;
    base.empty = EMPTY.held;
    base.recording = false;
  }
  // Paused or being finished: the bar says so, quiet. Not for a held one, whose bar says why nothing is kept.
  // Told that none runs while the window still shows one that does: it has just ended and its end is being
  // written (the window is told of the end of the recording before its own notes are in the file).
  if (view.phase === 'live' && !held && state !== undefined && state !== 'recording') {
    base.status = NOT_RECORDING[state === 'paused' ? 'paused' : 'stopping'];
    base.recording = false;
  }
  // A delete of it was confirmed: the notes go with the file, and take no more text.
  const going = view.deletion !== undefined && view.deletion.state !== 'failed';
  if (going) base.readOnly = true;
  const why = view.failure === undefined ? undefined : WHY[view.failure];
  const saved =
    view.saved === 'saved'
      ? 'Saved'
      : view.saved === 'unsaved'
        ? 'Saving...'
        : `Not saved yet: ${why ?? 'the meeting file could not be written'}. Your notes stay here and are tried again.`;
  return {
    ...base,
    correct: view.phase === 'live' && view.correct === true && !held,
    lines: held ? [] : lines,
    ...(view.phase === 'live' && !going && { saved }),
    ...(view.phase === 'live' && view.language !== undefined && { language: view.language }),
    ...(view.phase === 'live' && view.stampFrom !== undefined && { stampFrom: view.stampFrom }),
    ...(view.notice !== undefined && { notice: NOTICES[view.notice] }),
    ...(view.deletable === true && { deletable: true as const }),
    ...(view.deletion !== undefined && { deleteNotice: view.deletion.text }),
  };
}

/**
 * What the panel of a correction says it does, with the words themselves, before it is saved. A term typed in
 * another letter case is named as the list writes it (correction.ts resolves it the same way).
 */
export const correctHint = (heard: string, term: string, terms: readonly string[] = []): string => {
  const typed = term.trim();
  const t = terms.find((x) => x === typed) ?? terms.find((x) => sameWords(x, typed)) ?? typed;
  return `Every "${heard}" heard, in this meeting and in later ones, will be written ${t === '' ? 'as the term you type' : `"${t}"`}. You can remove it in Settings, Vocabulary.`;
};

const VOCABULARY = 'Settings, Vocabulary';

const CORRECTION_REFUSED: Record<CorrectionRefusal, (term: string) => string> = {
  empty: () => 'Select a word of a line first.',
  'too-short': () => 'One letter alone is not corrected: it would change it everywhere. Select at least two.',
  'too-long': () => `Select at most ${VOCAB_LIMITS.text} characters.`,
  'not-text': () => 'This cannot be corrected: it has a line break or a control character in it.',
  'no-term': () => 'Write the term.',
  'term-too-long': () => `The term is over ${VOCAB_LIMITS.text} characters.`,
  nothing: () => 'The term is what was heard: nothing would change.',
  'other-term': (term) =>
    `This is already heard as ${term}. To change that, remove it from ${term} in ${VOCABULARY} first.`,
  'a-term': (term) => `This is the term ${term} of the vocabulary. To change it, use ${VOCABULARY}.`,
  'a-mishearing': (term) =>
    `That term is a mishearing of ${term} in the vocabulary, so it would be written as ${term}. Change ${term} in ${VOCABULARY} first.`,
  listed: () => 'This is already written as that term.',
  'mishearings-full': () =>
    `That term has ${VOCAB_LIMITS.mishearings} mishearings, the most it can have. Remove one in ${VOCABULARY} first.`,
  'vocabulary-full': () =>
    `The vocabulary has ${LIST_LIMITS.vocabulary} terms, the most it can have. Remove one in ${VOCABULARY} first.`,
  'vocabulary-too-large': () => `The vocabulary is full. Remove some entries in ${VOCABULARY} first.`,
  'not-found': () =>
    'No phrase of this meeting has this text as it was heard, in one piece. Select fewer words, or a word that was not corrected already.',
  unreadable: () => 'The transcript of this meeting could not be read. Nothing was saved.',
  'settings-unreadable': () =>
    `The vocabulary in ${VOCABULARY} cannot be read as it is on disk, so nothing was changed. Open ${VOCABULARY} to see why.`,
  over: () =>
    'The recording is stopping or over, so its transcript is no longer written again. Nothing was saved.',
  changed: () => 'The vocabulary changed meanwhile. Try again.',
  'not-saved': () => 'The vocabulary could not be saved.',
};

/** Why a correction was not saved, in a sentence. */
export const correctionRefusalText = (code: CorrectionRefusal, term = ''): string =>
  CORRECTION_REFUSED[code](term);
