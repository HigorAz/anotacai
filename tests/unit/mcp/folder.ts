import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { serializeMeeting } from '../../../src/core/meetingFile/format.ts';
import type { MeetingFront, OwnedSection } from '../../../src/shared/types.ts';
import { FRONT } from '../core/meetingFile/samples.ts';

export type Sections = Partial<Record<OwnedSection | 'My notes', string>>;
export type Folder = {
  root: string;
  folder: string;
  /** In the data folder of the app, beside the notes folder and not in it. */
  agendaPath: string;
  putAgenda: (text: string) => void;
  put: (name: string, text: string | Buffer) => string;
  meeting: (id: string, over?: Partial<MeetingFront>, sections?: Sections, name?: string) => string;
  remove: () => void;
};

/** A notes folder of its own. */
export function notesFolder(): Folder {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anotacai-mcp-')));
  const folder = join(root, 'meetings');
  const agendaPath = join(root, 'data', 'agenda.json');
  mkdirSync(folder);
  mkdirSync(dirname(agendaPath));
  const put: Folder['put'] = (name, text) => {
    const path = join(folder, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  return {
    root,
    folder,
    agendaPath,
    putAgenda: (text) => {
      writeFileSync(agendaPath, text, { mode: 0o600 });
      chmodSync(agendaPath, 0o600);
    },
    put,
    meeting: (id, over = {}, sections = {}, name = `${id}.md`) =>
      put(name, serializeMeeting({ ...FRONT, id, title: `Meeting ${id}`, ...over }, sections)),
    remove: () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}
