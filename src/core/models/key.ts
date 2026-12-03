/**
 * One key per model in a folder on disk, whatever the folder is called. Where the system ignores case, so does
 * the key; the file number keeps two folders apart on a disk that does tell case.
 */
export function folderKey(
  root: string,
  id: string,
  { dev, ino }: { dev: bigint; ino: bigint },
  platform: string,
): string {
  const name = platform === 'darwin' || platform === 'win32' ? root.toLowerCase() : root;
  return `${dev} ${ino} ${id} ${name}`;
}
