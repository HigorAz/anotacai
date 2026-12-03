// What went wrong with a summary, as one plain sentence for the owner. The sentence depends only on the code and on when to
// try again, and
// there is no cause and no stack, so an error cannot carry meeting text, the key, a path or what Claude answered.
const SENTENCES = {
  'not-allowed': 'No summary was made because this meeting may not be sent to Claude.',
  'permission-expired': 'The summary was not started in time. Ask for it again.',
  'run-too-long':
    'The summary took more than an hour and was stopped. What was done so far was paid for, and nothing was written.',
  aborted: 'The summary was stopped.',
  'nothing-to-summarize': 'There is no transcript and there are no notes to summarize.',
  'too-long': 'The meeting is too long to summarize.',
  'parts-too-long':
    'The parts of this long meeting came back too long to combine. They were paid for, and nothing was written.',
  'bad-input': 'The summary could not be prepared.',
  'bad-output': 'Claude answered in a form Anotaçaí does not accept, so nothing was written.',
  'cut-off': 'The summary was cut off before it was finished, so nothing was written.',
  refused: 'Claude declined to summarize this meeting.',
  timeout: 'Claude took too long to answer.',
  network: 'Claude could not be reached. Check the internet connection.',
  'no-key': 'There is no usable Claude API key in the settings.',
  'bad-key': 'Claude did not accept the API key.',
  billing: 'The Claude account has a billing problem.',
  'bad-model': 'The chosen Claude model is not available.',
  'request-too-large': 'The meeting is too large to send to Claude.',
  'rate-limit': 'Claude is getting too many requests.',
  'service-error': 'The Claude service has a problem.',
  'request-refused': 'Claude did not accept the request.',
  'cli-missing': 'Claude Code was not found where the settings say it is.',
  'cli-not-runnable': 'The Claude Code file in the settings cannot be run.',
  'cli-script':
    'On Windows the settings must point to claude.exe. A script that starts Claude Code is not used.',
  'cli-too-old': 'This version of Claude Code is missing an option Anotaçaí needs. Update Claude Code.',
  'cli-failed': 'Claude Code could not make the summary. Open it once to check that it is signed in.',
  'cli-output-too-large': 'Claude Code wrote far more than a summary, so it was stopped.',
  unexpected: 'The summary failed for an unknown reason.',
} as const;

export type SummaryErrorCode = keyof typeof SENTENCES;

/** When it makes sense to try again, for the two errors that pass by themselves. */
function whenToTry(code: SummaryErrorCode, retryAfterSec: number | undefined): string {
  if (code !== 'rate-limit' && code !== 'service-error') return '';
  if (retryAfterSec === undefined || !(retryAfterSec > 0 && retryAfterSec < 7 * 86_400))
    return ' Try again later.';
  const minutes = Math.ceil(retryAfterSec / 60);
  if (minutes === 1) return ' Try again in a minute.';
  return minutes < 120
    ? ` Try again in ${minutes} minutes.`
    : ` Try again in ${Math.ceil(minutes / 60)} hours.`;
}

export class SummaryError extends Error {
  readonly code: SummaryErrorCode;
  constructor(code: SummaryErrorCode, retryAfterSec?: number) {
    super(SENTENCES[code] + whenToTry(code, retryAfterSec));
    this.name = 'SummaryError';
    this.code = code;
    this.stack = `SummaryError: ${this.message}`; // the usual stack holds paths
  }
}
