// A drop of audio or video files on the popover. The page itself has no paths to files (it is sandboxed), so its preload
// takes the drop: one file goes to the main process by its path, which imports it there; several are not taken,
// and the page shows ONE_FILE. Both use this, so they agree.

export const ONE_FILE = 'Drop one file at a time. Import audio or video... in the menu takes several.';

/** What the page shows for a drop of this many files. */
export function dropNote(files: number): string | undefined {
  return files > 1 ? ONE_FILE : undefined;
}

/** Sends the path of a single dropped file on; returns the note of a drop that is not taken. */
export function takeDrop<F>(
  files: readonly F[],
  pathOf: (file: F) => string,
  send: (path: string) => void,
): string | undefined {
  const note = dropNote(files.length);
  if (note !== undefined || files.length === 0) return note;
  const path = pathOf(files[0] as F);
  if (path !== '') send(path);
  return undefined;
}
