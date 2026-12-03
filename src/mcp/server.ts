import './quiet.ts'; // before anything that could print
import { isAbsolute, resolve } from 'node:path';
import { StdioServerTransport, serveStdio } from '@modelcontextprotocol/server/stdio';
import { makeServer } from './protocol.ts';
import { protocolOut, report } from './quiet.ts';
import { createTools } from './tools.ts';

// Started by Claude as `node anotacai-mcp.mjs <notes folder> --agenda <file>`, both full paths. It reads nothing else,
// and works while the app is closed.

/** Ends the process with its client, whatever is being read. */
class Wire extends StdioServerTransport {
  override async close(): Promise<void> {
    await super.close();
    process.exit();
  }
}

const isPath = (text: string): boolean => isAbsolute(text) && !/\p{Cc}/u.test(text);

/** What is wrong with the start arguments, as a code. */
function problem([folder, option, agenda, ...more]: string[]): string | undefined {
  const hasAgenda = option === '--agenda' && agenda !== undefined;
  if (folder === undefined || more.length > 0 || (option !== undefined && !hasAgenda)) return 'bad-arguments';
  if (!isPath(folder)) return 'bad-folder';
  return hasAgenda && !isPath(agenda) ? 'bad-agenda' : undefined;
}

const args = process.argv.slice(2);
const wrong = problem(args);
if (wrong !== undefined) {
  report(wrong);
  process.exitCode = 2;
} else {
  const [folder = '', , agendaPath] = args;
  const tools = createTools({
    folder: resolve(folder),
    ...(agendaPath === undefined ? {} : { agendaPath: resolve(agendaPath) }),
    now: () => new Date(),
    onFault: () => report('tool-fault'),
  });
  serveStdio(() => makeServer(tools), {
    transport: new Wire(process.stdin, protocolOut),
    onerror: () => report('protocol'),
  });
  // A client that is gone without closing its end. `ppid` changes on macOS and Linux; on Windows the pipe closes.
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent) process.exit(0);
  }, 300).unref();
}
