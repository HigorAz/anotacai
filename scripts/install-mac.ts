// `npm run install:mac`: builds Anotaçaí, signs it with the owner's stable identity and puts it in /Applications.
//
// The build itself is the usual ad hoc one (`npm run dist:mac`, which never reads the keychain). Only this script
// signs with the identity, so a permission the owner granted (calendar, microphone, system audio) holds for the
// next build too: macOS checks the designated requirement, which is the identifier plus the certificate, not the
// hash of one build (measured for the microphone and system audio). The installed app runs with the hardened runtime and the
// entitlements in install-entitlements.plist; ad hoc builds have neither.
//
// The identity is named, never stored: ANOTACAI_SIGN_IDENTITY, else the first line of
// ~/.config/anotacai/signing-identity. Without one, or when the keychain does not have it, nothing is built.
// A running Anotaçaí is asked to quit only after a yes in this terminal, never while it records, and never killed.
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  type Dirent,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.ts';

export const APP_ID = 'app.anotacai.desktop';
export const ENTITLEMENTS = fileURLToPath(new URL('./install-entitlements.plist', import.meta.url));
const ENV = 'ANOTACAI_SIGN_IDENTITY';
const QUIT_WAIT_S = 30;
/** The app under its name until 2026-11-26. It is quit and offered for removal; its data is moved by the app. */
export const EARLIER = { id: 'app.resenha.desktop', name: 'Resenha', app: 'Resenha.app', config: 'resenha' };

export type RunResult = { status: number | null; stdout: string; stderr: string };
export type InstallDeps = {
  platform: string;
  arch: string;
  env: NodeJS.ProcessEnv;
  home: string;
  /** The checkout to build. */
  cwd: string;
  /** Where the app goes: /Applications. */
  applications: string;
  /** The app's data folder, where a recording keeps its audio and lock markers. */
  appData: string;
  /** Whether a process with this id exists. Only asked, never signalled. */
  alive: (pid: number) => boolean;
  run: (cmd: string, args: string[]) => RunResult;
  /** A yes or no from the owner in the terminal; no when there is no terminal. */
  ask: (question: string) => Promise<boolean>;
  say: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
  rename?: (from: string, to: string) => void;
};

/** A refusal the owner reads as one plain sentence. scripts/release-mac.ts stops the same way. */
export class Stop extends Error {}

/** The part of the Mac a signature needs: the commands, answered by fakes in the tests. */
export type Runs = Pick<InstallDeps, 'run'>;

const firstLine = (text: string) => text.trim().split(/\r?\n/)[0] ?? '';
const reason = (error: unknown) => firstLine(error instanceof Error ? error.message : String(error));

const identityFile = (home: string) => join(home, '.config', 'anotacai', 'signing-identity');
const earlierIdentityFile = (home: string) => join(home, '.config', EARLIER.config, 'signing-identity');

/** The identity file set up under the earlier name moves to its new place, once. Left where it is if that fails. */
function adoptEarlierIdentity(home: string): void {
  const file = identityFile(home);
  const earlier = earlierIdentityFile(home);
  if (existsSync(file) || !existsSync(earlier)) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    renameSync(earlier, file);
  } catch {
    // identityName then says where the name is expected.
  }
}

/** The name of the identity, as the owner set it, or a Stop that says where to set it. */
export function identityName(env: NodeJS.ProcessEnv, home: string): string {
  adoptEarlierIdentity(home);
  const file = identityFile(home);
  let name = env[ENV];
  if (name === undefined && existsSync(file)) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      throw new Stop(`${file} could not be read (${reason(error)}).`);
    }
    name = text.split(/\r?\n/).find((line) => line.trim() !== '');
  }
  if (name === undefined)
    throw new Stop(
      `No signing identity is set. Put its name in ${ENV} or on the first line of ${file}. ` +
        'It is the name of the certificate in the login keychain, never the key.',
    );
  return checkedName(name);
}

/** A certificate name as codesign and a requirement can take it: never empty, never the dash of ad hoc. */
export function checkedName(given: string): string {
  const name = given.trim();
  if (name === '' || name === '-')
    throw new Stop('The signing identity must be a certificate name. The install never signs ad hoc.');
  if (/["\\\p{Cc}]/u.test(name) || name.length > 128)
    throw new Stop('The signing identity name has a quote, a backslash or a control character in it.');
  return name;
}

/** The distinct hashes of identities with exactly this name in `security find-identity` output. */
export function identityHashes(listing: string, name: string): string[] {
  const hashes = new Set<string>();
  for (const line of listing.split(/\r?\n/)) {
    const m = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.*)"/.exec(line);
    if (m?.[1] && m[2] === name) hashes.add(m[1]);
  }
  return [...hashes];
}

/** The hash of the one identity with this name in the keychains that are searched, or a Stop. */
export function identityHash(deps: Runs, name: string): string {
  const hashes = identityHashes(deps.run('security', ['find-identity', '-p', 'codesigning']).stdout, name);
  if (hashes.length === 0)
    throw new Stop(`"${name}" is not in the keychain as a code signing identity. Nothing was built.`);
  if (hashes.length > 1)
    throw new Stop(`There are ${hashes.length} identities named "${name}" in the keychain. Keep one.`);
  return hashes[0] as string;
}

const MACHO_MAGIC = [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca];

function isMachO(path: string): boolean {
  const head = Buffer.alloc(4);
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    return readSync(fd, head, 0, 4, 0) === 4 && MACHO_MAGIC.includes(head.readUInt32BE(0));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * What to sign, in order: every Mach-O file and every nested app or framework, deepest first, so each bundle is
 * sealed after what is in it, then the app. Links are not followed: what they point at is signed in its place.
 */
export function signingOrder(app: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }) as Dirent[]) {
      const path = join(dir, entry.name);
      // An entry of readdir is the link itself, neither a file nor a folder, so links are never followed.
      if (entry.isDirectory()) {
        walk(path);
        if (/\.(?:app|framework)$/.test(entry.name)) found.push(path);
      } else if (entry.isFile() && isMachO(path)) found.push(path);
    }
  };
  walk(app);
  const depth = (path: string) => path.split(/[\\/]/).length;
  // Stable: within one depth, the order of the walk, which puts a bundle after what is in it.
  return [...found.sort((a, b) => depth(b) - depth(a)), app];
}

/**
 * Whether code at `path` runs as a program of its own and so needs the entitlements: an app bundle, or a
 * Mach-O file that is no library and not in a framework (the helper, the main executables).
 */
export function runsOnItsOwn(path: string): boolean {
  if (/\.app$/.test(path)) return true;
  if (/\.framework(?:$|[\\/])/.test(path)) return false;
  return !/\.(?:dylib|node|so)$/.test(path);
}

const out = (r: RunResult) => `${r.stdout}\n${r.stderr}`;

/** The designated requirement codesign shows for `path`, or undefined. */
function designated(deps: Runs, path: string): string | undefined {
  const shown = deps.run('codesign', ['--display', '--requirements', '-', path]);
  if (shown.status !== 0) return undefined;
  return /^designated => (.+)$/m.exec(out(shown))?.[1]?.trim();
}

const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether `app` is signed by this identity all the way down, with the requirement macOS keeps permissions by:
 * the identifier plus this certificate. A Stop says what is wrong.
 */
export function verifySigned(deps: Runs, app: string, name: string, hash: string): void {
  const deep = deps.run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  if (deep.status !== 0) throw new Stop(`The signed app does not verify: ${firstLine(deep.stderr)}`);
  const helper = join(app, 'Contents', 'Resources', 'helper', 'anotacai-helper');
  for (const path of [app, helper]) {
    const shown = deps.run('codesign', ['--display', '--verbose=2', path]);
    const authority = new RegExp(`^Authority=${literally(name)}$`, 'm');
    if (shown.status !== 0 || !authority.test(shown.stderr) || /^Signature=adhoc$/m.test(shown.stderr))
      throw new Stop(`${path} is not signed by "${name}".`);
  }
  const requirement = designated(deps, app);
  const expected = `identifier "${APP_ID}" and certificate leaf = H"${hash.toLowerCase()}"`;
  if (requirement !== expected)
    throw new Stop(
      `The designated requirement is not the identifier and this certificate: ${requirement ?? 'none'}. ` +
        'macOS would not keep permissions across builds.',
    );
}

/**
 * Signs every binary and bundle of `app` with the identity of this hash, inside out, hardened and with the
 * entitlements where code runs, then checks the result. The install and the download are signed here, the same
 * way, so what was measured for one holds for the other.
 */
export function signApp(deps: Runs, app: string, name: string, hash: string): void {
  for (const path of signingOrder(app)) {
    const signed = deps.run('codesign', [
      '--sign',
      hash,
      '--force',
      '--timestamp=none',
      '--options',
      'runtime',
      '--preserve-metadata=identifier',
      ...(runsOnItsOwn(path) ? ['--entitlements', ENTITLEMENTS] : []),
      path,
    ]);
    if (signed.status !== 0) throw new Stop(`Signing ${path} failed: ${firstLine(signed.stderr)}`);
  }
  verifySigned(deps, app, name, hash);
}

/** The folder electron-builder writes the app to on this Mac. */
export function builtApp(cwd: string, arch: string): string {
  const folder = arch === 'arm64' ? 'mac-arm64' : arch === 'x64' ? 'mac' : `mac-${arch}`;
  return join(cwd, 'dist', folder, 'Anotacai.app');
}

/** The commit the built app shows, from the AnotacaiCommit key scripts/dist.ts puts in its Info.plist. */
export function commitOf(deps: Runs, app: string, nothing = 'nothing was installed'): string {
  const plist = join(app, 'Contents', 'Info.plist');
  const read = deps.run('plutil', ['-extract', 'AnotacaiCommit', 'raw', '-o', '-', plist]);
  const text = read.stdout.trim();
  if (read.status !== 0 || !/^(?:[0-9a-f]{40}(?:-dirty)?|uncommitted)$/.test(text))
    throw new Stop(`The commit could not be read back from ${plist}; ${nothing}.`);
  return text;
}

const running = (id: string) => [
  '-e',
  `set appId to "${id}"`,
  '-e',
  'try',
  '-e',
  'return (application id appId is running) as text',
  '-e',
  'on error',
  // The system does not know the app at all, so it is not running.
  '-e',
  'return "false"',
  '-e',
  'end try',
];

function isRunning(deps: InstallDeps, id = APP_ID): boolean {
  const r = deps.run('osascript', running(id));
  const answer = r.stdout.trim();
  if (r.status !== 0 || (answer !== 'true' && answer !== 'false'))
    throw new Stop(
      `Could not tell whether ${id === APP_ID ? 'Anotaçaí' : EARLIER.name} is running. Quit it, then run this again.`,
    );
  return answer === 'true';
}

/**
 * Whether a recording is going on, so that a quit would stop it. A session is created with `finished: false`
 * in its manifest before its files are opened, and marked finished only after they are closed
 * (core/recording/sessionDir.ts createSessionDir, core/recording/service.ts finish); while they are open each
 * channel file has its lock marker, `<pid> <text>` (core/recording/lock.ts). So a session that is not held and
 * either has a marker of a live process or is not finished counts. One that cannot be read counts too: fail
 * closed. Finishing (transcription and the meeting file) is not counted: the app's quit waits for the files
 * and catches a transcription up at the next start.
 */
export function recording(appData: string, alive: (pid: number) => boolean): boolean {
  const sessions = join(appData, 'sessions');
  if (!existsSync(sessions)) return false;
  for (const session of readdirSync(sessions, { withFileTypes: true })) {
    if (!session.isDirectory()) continue;
    const dir = join(sessions, session.name);
    const names = readdirSync(dir);
    if (names.includes('held')) continue;
    for (const name of names.filter((n) => /^(?:me|others)\.pcm\.lock$/.test(n))) {
      let pid: number;
      try {
        const m = /^(\d+) \S+$/.exec(readFileSync(join(dir, name), 'utf8'));
        if (!m?.[1]) return true;
        pid = Number(m[1]);
      } catch {
        return true;
      }
      if (alive(pid)) return true;
    }
    if (!names.includes('session.json')) {
      // Audio without a manifest is a session too; a folder with neither is none (scanSessions).
      if (names.some((n) => n === 'me.pcm' || n === 'others.pcm')) return true;
      continue;
    }
    try {
      if (JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8')).finished !== true) return true;
    } catch {
      return true;
    }
  }
  return false;
}

const RECORDING = 'Anotaçaí is recording. Stop it first, then run the install again.';
// Without a running Anotaçaí the same session is a crash leftover; recovery runs only when the app starts.
const CUT_SHORT =
  'A recording was cut short. Open Anotaçaí once so it recovers it, then run the install again.';

async function quitRunning(deps: InstallDeps): Promise<void> {
  if (!isRunning(deps)) {
    if (recording(deps.appData, deps.alive)) throw new Stop(CUT_SHORT);
    return;
  }
  if (recording(deps.appData, deps.alive)) throw new Stop(RECORDING);
  if (!(await deps.ask('Anotaçaí is running. Quit it now to install the new build? [y/N] ')))
    throw new Stop('Anotaçaí was left running; nothing was installed.');
  // A recording may have started while the question waited.
  if (recording(deps.appData, deps.alive)) throw new Stop(RECORDING);
  deps.run('osascript', ['-e', `set appId to "${APP_ID}"`, '-e', 'tell application id appId to quit']);
  for (let waited = 0; waited < QUIT_WAIT_S; waited++) {
    if (!isRunning(deps)) return;
    await deps.sleep(1000);
  }
  throw new Stop(
    'Anotaçaí is still running. Quit it from its menu (right-click the menu bar icon, Quit), then run ' +
      'npm run install:mac again. Nothing was installed.',
  );
}

const EARLIER_RECORDING =
  'Resenha, the earlier name of this app, is recording. Stop it first, then run the install again.';

/**
 * The app under its earlier name must not run beside the new one: both would answer the same hotkeys and write
 * the same notes, and the new one cannot take over its data while it runs. Asked to quit the same way, never
 * while it records, never killed. A recording it left cut short is recovered by the new app, which moves the
 * data folder at its first start.
 */
async function quitEarlier(deps: InstallDeps): Promise<void> {
  if (!isRunning(deps, EARLIER.id)) return;
  const data = join(dirname(deps.appData), EARLIER.name);
  if (recording(data, deps.alive)) throw new Stop(EARLIER_RECORDING);
  if (
    !(await deps.ask(
      'Resenha, the earlier name of this app, is running. Quit it now to install Anotaçaí? [y/N] ',
    ))
  )
    throw new Stop('Resenha was left running; nothing was installed.');
  if (recording(data, deps.alive)) throw new Stop(EARLIER_RECORDING);
  deps.run('osascript', ['-e', `set appId to "${EARLIER.id}"`, '-e', 'tell application id appId to quit']);
  for (let waited = 0; waited < QUIT_WAIT_S; waited++) {
    if (!isRunning(deps, EARLIER.id)) return;
    await deps.sleep(1000);
  }
  throw new Stop(
    'Resenha is still running. Quit it from its menu (right-click the menu bar icon, Quit), then run ' +
      'npm run install:mac again. Nothing was installed.',
  );
}

/** After the install: the earlier app goes to the Trash on a yes, and stays on anything else. */
async function offerEarlierRemoval(deps: InstallDeps): Promise<void> {
  const earlier = join(deps.applications, EARLIER.app);
  if (!existsSync(earlier)) return;
  if (
    !(await deps.ask(
      `${earlier}, the app under its earlier name, is still there. Move it to the Trash? [y/N] `,
    ))
  ) {
    deps.say(`${earlier} was left. Do not open it again: Anotaçaí has its settings and recordings now.`);
    return;
  }
  const trash = join(deps.home, '.Trash');
  let to = join(trash, EARLIER.app);
  for (let n = 2; existsSync(to); n++) to = join(trash, `Resenha ${n}.app`);
  try {
    (deps.rename ?? renameSync)(earlier, to);
    deps.say(`Moved ${earlier} to the Trash.`);
  } catch (error) {
    deps.say(`${earlier} could not be moved to the Trash (${reason(error)}). Move it there yourself.`);
  }
}

const paths = (applications: string) => ({
  target: join(applications, 'Anotacai.app'),
  // Ends in .app, so codesign checks it as the bundle it is.
  staged: join(applications, '.Anotacai-installing.app'),
  previous: join(applications, '.Anotacai.app.previous'),
});

/** After a stop between the two renames there is no app, only the old one put aside: it goes back. */
function restorePrevious(deps: InstallDeps): void {
  const { target, previous } = paths(deps.applications);
  if (existsSync(target) || !existsSync(previous)) return;
  try {
    (deps.rename ?? renameSync)(previous, target);
  } catch (error) {
    throw new Stop(`${previous} could not be put back as ${target} (${reason(error)}).`);
  }
  deps.say(`Put back ${target} from an install that stopped halfway.`);
}

/** Copies next to the installed app, checks the copy, then swaps it in. The old app stays until the swap. */
function copyInto(deps: InstallDeps, app: string): string {
  const rename = deps.rename ?? renameSync;
  const { target, staged, previous } = paths(deps.applications);
  const unchanged = existsSync(target) ? `${target} was not changed.` : 'Nothing was installed.';
  rmSync(staged, { recursive: true, force: true });
  const copy = deps.run('ditto', [app, staged]);
  if (copy.status !== 0) {
    rmSync(staged, { recursive: true, force: true });
    const why = firstLine(copy.stderr);
    throw new Stop(`Copying to ${deps.applications} failed${why ? ` (${why})` : ''}. ${unchanged}`);
  }
  const check = deps.run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', staged]);
  if (check.status !== 0) {
    rmSync(staged, { recursive: true, force: true });
    throw new Stop(`The copy in ${deps.applications} does not verify. ${unchanged}`);
  }
  const had = existsSync(target);
  // Only a leftover beside an app that is there: restorePrevious brought back one that was alone.
  if (had) rmSync(previous, { recursive: true, force: true });
  try {
    if (had) rename(target, previous);
  } catch (error) {
    rmSync(staged, { recursive: true, force: true });
    throw new Stop(`${target} could not be moved aside (${reason(error)}). ${unchanged}`);
  }
  try {
    rename(staged, target);
  } catch (error) {
    rmSync(staged, { recursive: true, force: true });
    if (had) {
      try {
        rename(previous, target);
      } catch {
        throw new Stop(`The new build could not be put in place, and the old one is at ${previous}.`);
      }
    }
    throw new Stop(`The new build could not be put in place (${reason(error)}). ${unchanged}`);
  }
  rmSync(previous, { recursive: true, force: true });
  return target;
}

async function steps(deps: InstallDeps): Promise<void> {
  if (deps.platform !== 'darwin') throw new Stop('install:mac runs on macOS only.');
  restorePrevious(deps);
  const name = identityName(deps.env, deps.home);
  const hash = identityHash(deps, name);

  deps.say('Building (npm run dist:mac)...');
  const build = deps.run('npm', ['run', 'dist:mac']);
  if (build.status !== 0) throw new Stop('The build failed; nothing was signed or installed.');
  const app = builtApp(deps.cwd, deps.arch);
  if (!existsSync(app)) throw new Stop(`The build did not write ${app}.`);
  const commit = commitOf(deps, app);
  if (!/^[0-9a-f]{40}$/.test(commit))
    deps.say(`The build has changes that are not committed: Settings will show ${commit}.`);

  deps.say(`Signing with "${name}"...`);
  signApp(deps, app, name, hash);

  const { target } = paths(deps.applications);
  if (existsSync(target)) {
    const before = designated(deps, target);
    const same =
      before !== undefined &&
      deps.run('codesign', ['--verify', '--strict', '-R', `=${before}`, app]).status === 0;
    if (
      !same &&
      !(await deps.ask(
        'The installed Anotaçaí is signed another way, so macOS will ask for the calendar, the microphone and ' +
          'system audio again, once. Install anyway? [y/N] ',
      ))
    )
      throw new Stop(`${target} was not changed.`);
  }

  await quitEarlier(deps);
  await quitRunning(deps);
  const installed = copyInto(deps, app);
  deps.say(
    `Installed ${installed}. Settings, About shows Build ${commit}; the menu shows ${commit.slice(0, 7)}.`,
  );
  await offerEarlierRemoval(deps);
}

/** 0 when installed, 1 when it stopped; what happened is said in one plain sentence, never a stack trace. */
export async function install(deps: InstallDeps): Promise<number> {
  try {
    await steps(deps);
    return 0;
  } catch (error) {
    deps.say(error instanceof Stop ? error.message : `The install stopped: ${reason(error)}.`);
    return 1;
  }
}

async function askInTerminal(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(?:es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

/** Signal 0 only asks whether the process exists; EPERM means it does, as another user's. */
function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

if (isMain(import.meta.url)) {
  const home = homedir();
  const code = await install({
    platform: process.platform,
    arch: process.arch,
    env: process.env,
    home,
    cwd: process.cwd(),
    applications: '/Applications',
    appData: join(home, 'Library', 'Application Support', 'Anotacai'),
    alive: exists,
    run(cmd, args) {
      // The build shows its progress; the rest is read.
      const inherit = cmd === 'npm';
      const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: inherit ? 'inherit' : 'pipe' });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? r.error?.message ?? '' };
    },
    ask: askInTerminal,
    say: (line) => console.log(line),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  });
  process.exit(code);
}
