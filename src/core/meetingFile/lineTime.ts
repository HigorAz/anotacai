// The time in front of a transcript line (format.ts renderTranscript) and of a note line (noteStamps.ts): one
// form for both, so a note reads at the same count as what was said at that moment. Its own module, with nothing
// else in it, since the live window loads it too.

const two = (n: number): string => String(n).padStart(2, '0');

/** Whole seconds since the start of the recording as `00:12:07`. Past a day the hours go on (`25:00:05`). */
export const lineTime = (seconds: number): string =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(two).join(':');
