export type MeetingFileErrorCode =
  | 'no-frontmatter' // the file does not start with a `---` block
  | 'broken-frontmatter' // the block is not closed, not valid YAML, or not a list of keys
  | 'frontmatter-too-long' // more than 64 KB, which is not parsed
  | 'invalid-field' // a key Anotaçaí needs is missing or has a value it cannot use
  | 'invalid-started-at' // the recording start is not a date and time with an offset
  | 'update-refused' // the change would alter or lose something else in the frontmatter, comments included
  | 'transcript-edited' // the Transcript section holds a line Anotaçaí did not write
  | 'transcript-format' // the new Transcript text has a line that is not a transcript line
  | 'open-code-block' // a code block that is never closed hides markers
  | 'marker-hidden' // what looks like the digest markers is changed, or in a code block
  | 'marker-missing'
  | 'marker-duplicated'
  | 'marker-nested'
  | 'marker-out-of-order'
  | 'session-over' // My notes is written from the live window only while its recording runs
  | 'notes-too-long'; // more than MAX_NOTES characters of notes

/** Thrown before anything is changed: the text it was about is untouched. */
export class MeetingFileError extends Error {
  readonly code: MeetingFileErrorCode;
  constructor(code: MeetingFileErrorCode, message: string) {
    super(message);
    this.name = 'MeetingFileError';
    this.code = code;
  }
}
