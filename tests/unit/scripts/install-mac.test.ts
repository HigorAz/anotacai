import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { buildCommit } from '../../../scripts/build-commit.ts';
import {
  APP_ID,
  EARLIER,
  ENTITLEMENTS,
  type InstallDeps,
  install,
  type RunResult,
  recording,
} from '../../../scripts/install-mac.ts';
import { PcmSink } from '../../../src/core/recording/pcmSink.ts';
import { createSessionDir, holdSession, markSession } from '../../../src/core/recording/sessionDir.ts';

// Every step of the install runs against a fake Mac: codesign, security, osascript, npm and ditto are answered
// here, and /Applications is a folder of its own. Nothing real is signed, quit or copied.

const NAME = 'Anotacai Test Signing';
const HASH = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
const LEAF = `H"${HASH.toLowerCase()}"`;
const DESIGNATED = `identifier "${APP_ID}" and certificate leaf = ${LEAF}`;
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const MACHO = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]);
const FAT = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]);

const made: string[] = [];
// Many small folders: on a loaded Mac removing them took longer than the default 10 s for a hook.
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
}, 60_000);

/** The Info.plist electron-builder writes, with the commit dist.ts gives it (or none). */
const PLISTS = {
  clean: `<plist><dict><key>CFBundleIdentifier</key><string>app.anotacai.desktop</string><key>AnotacaiCommit</key><string>${COMMIT}</string></dict></plist>`,
  dirty: `<plist><dict><key>AnotacaiCommit</key><string>${COMMIT}-dirty</string></dict></plist>`,
  none: '<plist><dict><key>CFBundleIdentifier</key><string>app.anotacai.desktop</string></dict></plist>',
};

const ok = (stdout = '', stderr = ''): RunResult => ({ status: 0, stdout, stderr });
const failed = (stderr: string): RunResult => ({ status: 1, stdout: '', stderr });

/** The files of a built app, as electron-builder lays them out, with the kind of each. */
const BUNDLE: [string, Buffer | string][] = [
  ['Contents/MacOS/Anotacai', MACHO],
  ['Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework', MACHO],
  ['Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib', MACHO],
  ['Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist', '<plist/>'],
  ['Contents/Frameworks/Anotacai Helper.app/Contents/MacOS/Anotacai Helper', MACHO],
  ['Contents/Resources/helper/anotacai-helper', MACHO],
  ['Contents/Resources/app.asar.unpacked/node_modules/speech/build/speech.node', FAT],
  ['Contents/Resources/mcp/anotacai-mcp.mjs', 'export {};'],
];
const MACHOS = BUNDLE.filter(([, body]) => typeof body !== 'string').map(([path]) => path);
const NESTED = [
  'Contents/Frameworks/Electron Framework.framework',
  'Contents/Frameworks/Anotacai Helper.app',
];

type World = {
  deps: InstallDeps;
  calls: string[][];
  said: string[];
  asked: string[];
  apps: string;
  built: string;
  /** What the fake system answers; change before calling install. */
  state: {
    identities: string;
    build: number;
    verify: boolean;
    designated: string;
    authority: string;
    helperAuthority?: string;
    plist: keyof typeof PLISTS;
    alive: Set<number>;
    installed?: string;
    satisfies: boolean;
    running: string[];
    quitWorks: boolean;
    copy: boolean;
    answers: boolean[];
  };
};

function makeWorld(over: Partial<Pick<InstallDeps, 'env' | 'platform' | 'arch'>> = {}): World {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-install-'));
  made.push(root);
  const cwd = join(root, 'repo');
  const home = join(root, 'home');
  const apps = join(root, 'Applications');
  for (const dir of [cwd, home, apps]) mkdirSync(dir, { recursive: true });
  const built = join(cwd, 'dist', 'mac-arm64', 'Anotacai.app');
  const calls: string[][] = [];
  const said: string[] = [];
  const asked: string[] = [];
  const state: World['state'] = {
    identities: `  1) ${HASH} "${NAME}" (CSSMERR_TP_NOT_TRUSTED)\n     1 identities found\n`,
    build: 0,
    verify: true,
    designated: DESIGNATED,
    authority: NAME,
    plist: 'clean',
    alive: new Set(),
    satisfies: true,
    running: [],
    quitWorks: true,
    copy: true,
    answers: [],
  };
  const installed = join(apps, 'Anotacai.app');

  function build() {
    rmSync(built, { recursive: true, force: true });
    for (const [path, body] of BUNDLE) {
      const file = join(built, ...path.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, body);
    }
    writeFileSync(join(built, 'Contents', 'Info.plist'), PLISTS[state.plist]);
    if (process.platform !== 'win32') {
      const fw = join(built, 'Contents', 'Frameworks', 'Electron Framework.framework');
      symlinkSync('A', join(fw, 'Versions', 'Current'));
      symlinkSync(join('Versions', 'Current', 'Electron Framework'), join(fw, 'Electron Framework'));
    }
  }

  function codesign(args: string[]): RunResult {
    const path = args.at(-1) ?? '';
    if (args.includes('--sign')) return ok();
    if (args.includes('--verify')) {
      if (args.includes('-R'))
        return state.satisfies ? ok() : failed(`${path}: failed to satisfy requirement`);
      return state.verify ? ok('', `${path}: valid on disk\n`) : failed(`${path}: invalid signature`);
    }
    if (args.includes('--requirements')) {
      const designated = path === installed ? state.installed : state.designated;
      return ok(`designated => ${designated}\n`, `Executable=${path}\n`);
    }
    if (args.includes('--display')) {
      const helper = path.endsWith('anotacai-helper');
      const id = helper ? 'anotacai-helper' : APP_ID;
      const authority = (helper && state.helperAuthority) || state.authority;
      return ok('', `Executable=${path}\nIdentifier=${id}\nAuthority=${authority}\nSignature size=1234\n`);
    }
    return failed('fake codesign: unexpected call');
  }

  // Answers `plutil -extract <key> raw -o - <file>` from the file, as plutil does.
  function plutil(args: string[]): RunResult {
    const [extract, key, raw, o, dash, file] = args;
    if (extract !== '-extract' || raw !== 'raw' || o !== '-o' || dash !== '-' || file === undefined)
      return failed('fake plutil: unexpected call');
    if (!existsSync(file)) return failed(`${file}: file does not exist`);
    const m = new RegExp(`<key>${key}</key><string>([^<]*)</string>`).exec(readFileSync(file, 'utf8'));
    return m ? ok(`${m[1]}\n`) : failed(`Could not extract value, error: No value at that key path`);
  }

  function osascript(args: string[]): RunResult {
    const script = args.join('\n');
    // Each app is asked about and quit by its own id.
    const who = script.includes(`"${EARLIER.id}"`) ? EARLIER.name : 'Anotaçaí';
    if (script.includes('is running')) return ok(`${state.running.includes(who) ? 'true' : 'false'}\n`);
    if (script.includes('to quit')) {
      if (state.quitWorks) state.running = state.running.filter((name) => name !== who);
      return ok();
    }
    return failed('fake osascript: unexpected script');
  }

  const deps: InstallDeps = {
    platform: 'darwin',
    arch: 'arm64',
    env: {},
    home,
    cwd,
    applications: apps,
    appData: join(home, 'Library', 'Application Support', 'Anotacai'),
    alive: (pid) => state.alive.has(pid),
    say: (line) => said.push(line),
    ask: async (question) => {
      asked.push(question);
      return state.answers.shift() ?? false;
    },
    sleep: async () => {},
    run(cmd, args) {
      calls.push([cmd, ...args]);
      if (cmd === 'security') return ok(state.identities);
      if (cmd === 'npm') {
        if (state.build !== 0) return { status: state.build, stdout: '', stderr: '' };
        build();
        return ok();
      }
      if (cmd === 'codesign') return codesign(args);
      if (cmd === 'plutil') return plutil(args);
      if (cmd === 'osascript') return osascript(args);
      if (cmd === 'ditto') {
        const [from, to] = args;
        if (from === undefined || to === undefined) return failed('ditto: usage');
        if (!state.copy) {
          // As the real one does when the disk fills: part of the copy is there.
          mkdirSync(join(to, 'Contents'), { recursive: true });
          writeFileSync(join(to, 'Contents', 'Info.plist'), '<plist/>');
          return failed('ditto: No space left on device');
        }
        cpSync(from, to, { recursive: true, verbatimSymlinks: true });
        return ok();
      }
      return failed(`fake: ${cmd} is not on this Mac`);
    },
    ...over,
  };
  return { deps, calls, said, asked, apps, built, state };
}

/** A world whose identity is set, the usual way: in the file under ~/.config/anotacai. */
function configured(over: Parameters<typeof makeWorld>[0] = {}): World {
  const world = makeWorld(over);
  const dir = join(world.deps.home, '.config', 'anotacai');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'signing-identity'), `${NAME}\n`);
  return world;
}

const ran = (world: World, cmd: string) => world.calls.filter(([c]) => c === cmd);
const signed = (world: World) =>
  ran(world, 'codesign')
    .filter((c) => c.includes('--sign'))
    .map((c) => c.at(-1) ?? '');
const output = (world: World) => world.said.join('\n');
const installedApp = (world: World) => join(world.apps, 'Anotacai.app');
const copied = (world: World) => ran(world, 'ditto').length > 0;

function placeInstalled(world: World, marker = 'old build'): void {
  mkdirSync(join(installedApp(world), 'Contents'), { recursive: true });
  writeFileSync(join(installedApp(world), 'Contents', 'marker'), marker);
}
const installedMarker = (world: World) =>
  readFileSync(join(installedApp(world), 'Contents', 'marker'), 'utf8');

/** A lock marker as a recording writes it next to its audio: the process id, a space, a unique text. */
function lockMarker(world: World, text: string, name = 'me.pcm.lock'): void {
  const dir = join(world.deps.appData, 'sessions', '2026-11-26-1000-abcd');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
}
const plain = (world: World) => {
  // One sentence each, never a stack trace.
  for (const line of world.said) expect(line).not.toMatch(/\n\s+at |Error:/);
};

// ---- The identity ----

test('without an identity it refuses in a plain sentence, before building or signing anything', async () => {
  const world = makeWorld();
  expect(await install(world.deps)).toBe(1);
  expect(output(world)).toContain('No signing identity is set');
  expect(output(world)).toContain('ANOTACAI_SIGN_IDENTITY');
  expect(output(world)).toContain(join('.config', 'anotacai', 'signing-identity'));
  expect(world.calls).toEqual([]);
});

test('an identity that is not in the keychain is refused, never replaced by ad hoc signing', async () => {
  const world = configured();
  world.state.identities = '     0 identities found\n';
  expect(await install(world.deps)).toBe(1);
  expect(output(world)).toContain(`"${NAME}" is not in the keychain`);
  expect(world.calls).toEqual([['security', 'find-identity', '-p', 'codesigning']]);
});

test('an identity named only as part of a longer name does not count', async () => {
  const world = configured();
  world.state.identities = `  1) ABCDEF0123456789ABCDEF0123456789ABCDEF01 "${NAME} Old" (CSSMERR_TP_NOT_TRUSTED)\n`;
  expect(await install(world.deps)).toBe(1);
  expect(ran(world, 'npm')).toEqual([]);
});

test('two identities with the same name are refused: codesign could not choose', async () => {
  const world = configured();
  world.state.identities =
    `  1) ABCDEF0123456789ABCDEF0123456789ABCDEF01 "${NAME}"\n` +
    `  2) 1111110123456789ABCDEF0123456789ABCDEF01 "${NAME}"\n`;
  expect(await install(world.deps)).toBe(1);
  expect(output(world)).toContain('2 identities');
  expect(ran(world, 'npm')).toEqual([]);
});

test('the same identity listed twice (matching and valid) is one identity', async () => {
  const world = configured();
  const line = `ABCDEF0123456789ABCDEF0123456789ABCDEF01 "${NAME}"`;
  world.state.identities = `Policy: Code Signing\n  Matching identities\n  1) ${line}\n  Valid identities only\n  1) ${line}\n`;
  expect(await install(world.deps)).toBe(0);
});

test.each([
  ['-', 'ad hoc'],
  ['', 'empty'],
  ['Anotacai "Signing"', 'quote'],
])('the identity "%s" is refused (%s)', async (name) => {
  const world = makeWorld({ env: { ANOTACAI_SIGN_IDENTITY: name } });
  expect(await install(world.deps)).toBe(1);
  expect(world.calls).toEqual([]);
});

test('the environment variable wins over the file', async () => {
  const world = configured({ env: { ANOTACAI_SIGN_IDENTITY: 'Other Signing' } });
  world.state.identities = `  1) ${HASH} "Other Signing"\n`;
  world.state.authority = 'Other Signing';
  expect(await install(world.deps)).toBe(0);
  expect(output(world)).toContain('Signing with "Other Signing"');
});

test('only on macOS', async () => {
  const world = configured({ platform: 'win32' });
  expect(await install(world.deps)).toBe(1);
  expect(world.calls).toEqual([]);
});

// ---- Build and signature ----

test('it builds the app the usual way, ad hoc, and stops when the build fails', async () => {
  const world = configured();
  // An app from an earlier build is still there: it must not be signed in place of the new one.
  mkdirSync(join(world.built, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(world.built, 'Contents', 'MacOS', 'Anotacai'), MACHO);
  world.state.build = 2;
  expect(await install(world.deps)).toBe(1);
  expect(output(world)).toContain('The build failed');
  expect(ran(world, 'npm')).toEqual([['npm', 'run', 'dist:mac']]);
  expect(signed(world)).toEqual([]);
  expect(copied(world)).toBe(false);
});

test('every binary and nested bundle is signed with the identity, inside out, the app last', async () => {
  const world = configured();
  expect(await install(world.deps)).toBe(0);
  const order = signed(world).map((path) => relative(world.built, path).split(sep).join('/'));
  // Each once, nothing else: no plist, archive or script, and no link.
  expect([...order].sort()).toEqual([...MACHOS, ...NESTED, ''].sort());
  expect(order.at(-1)).toBe('');
  for (const bundle of NESTED) {
    const at = order.indexOf(bundle);
    for (const [i, path] of order.entries()) if (path.startsWith(`${bundle}/`)) expect(i).toBeLessThan(at);
  }
  // By the hash of the one identity with that name, hardened, and with the entitlements where code runs.
  const base = [
    'codesign',
    '--sign',
    HASH,
    '--force',
    '--timestamp=none',
    '--options',
    'runtime',
    '--preserve-metadata=identifier',
  ];
  const entitled = new Set([
    '',
    'Contents/MacOS/Anotacai',
    'Contents/Frameworks/Anotacai Helper.app',
    'Contents/Frameworks/Anotacai Helper.app/Contents/MacOS/Anotacai Helper',
    'Contents/Resources/helper/anotacai-helper',
  ]);
  for (const call of ran(world, 'codesign').filter((c) => c.includes('--sign'))) {
    const path = relative(world.built, call.at(-1) ?? '')
      .split(sep)
      .join('/');
    const extra = entitled.has(path) ? ['--entitlements', ENTITLEMENTS] : [];
    expect(call.slice(0, -1), path).toEqual([...base, ...extra]);
  }
});

test('the entitlements are exactly the five the rulings name, and never dyld variables', () => {
  const plist = readFileSync(ENTITLEMENTS, 'utf8');
  const keys = [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]);
  expect(keys.sort()).toEqual(
    [
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation',
      'com.apple.security.device.audio-input',
      'com.apple.security.personal-information.calendars',
    ].sort(),
  );
  expect(plist.match(/<key>/g)).toHaveLength(5);
  expect(plist).not.toContain('allow-dyld-environment-variables');
});

test('ad hoc builds keep no hardened runtime, as before', () => {
  expect(readFileSync('electron-builder.yml', 'utf8')).toMatch(/^ {2}hardenedRuntime: false$/m);
});

test('a signature that does not verify stops the install: nothing is quit or copied', async () => {
  const world = configured();
  world.state.verify = false;
  world.state.running = ['Anotaçaí'];
  expect(await install(world.deps)).toBe(1);
  expect(output(world)).toContain('does not verify');
  expect(ran(world, 'osascript')).toEqual([]);
  expect(copied(world)).toBe(false);
});

test('the signature is checked deep and strict', async () => {
  const world = configured();
  expect(await install(world.deps)).toBe(0);
  expect(ran(world, 'codesign')).toContainEqual([
    'codesign',
    '--verify',
    '--deep',
    '--strict',
    '--verbose=2',
    world.built,
  ]);
});

test.each([
  ['an ad hoc requirement', 'cdhash H"0123456789abcdef0123456789abcdef01234567"'],
  ['another identifier', `identifier "app.other" and certificate leaf = ${LEAF}`],
  ['an Apple anchor', `identifier "${APP_ID}" and anchor apple generic`],
  ['another certificate', `identifier "${APP_ID}" and certificate leaf = H"${'f'.repeat(40)}"`],
])('a designated requirement with %s stops the install', async (_, designated) => {
  const world = configured();
  world.state.designated = designated;
  expect(await install(world.deps)).toBe(1);
  expect(output(world)).toContain('designated requirement');
  expect(copied(world)).toBe(false);
});

test('a build signed by another identity stops the install', async () => {
  const world = configured();
  world.state.authority = 'Someone Else';
  expect(await install(world.deps)).toBe(1);
  expect(copied(world)).toBe(false);
});

test('a helper signed by another identity stops the install', async () => {
  const world = configured();
  world.state.helperAuthority = 'Someone Else';
  expect(await install(world.deps)).toBe(1);
  expect(output(world)).toContain('anotacai-helper is not signed by');
  expect(copied(world)).toBe(false);
});

// ---- The installed app ----

test('a build that the installed app accepts as itself replaces it without a question', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = DESIGNATED;
  expect(await install(world.deps)).toBe(0);
  expect(world.asked).toEqual([]);
  expect(ran(world, 'codesign')).toContainEqual([
    'codesign',
    '--verify',
    '--strict',
    '-R',
    `=${DESIGNATED}`,
    world.built,
  ]);
});

test('a build the installed app does not accept is installed only after a yes, since permissions are asked again', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = 'cdhash H"ffffffffffffffffffffffffffffffffffffffff"';
  world.state.satisfies = false;
  expect(await install(world.deps)).toBe(1);
  expect(world.asked).toHaveLength(1);
  expect(world.asked[0]).toContain('ask for the calendar, the microphone and system audio again');
  expect(copied(world)).toBe(false);
  expect(installedMarker(world)).toBe('old build');

  world.state.answers = [true];
  world.asked.length = 0;
  expect(await install(world.deps)).toBe(0);
  expect(world.asked).toHaveLength(1);
});

// ---- A running Anotaçaí ----

test('a running Anotaçaí is quit only after a yes in the terminal; on a no nothing changes', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = DESIGNATED;
  world.state.running = ['Anotaçaí'];
  world.state.answers = [false];
  expect(await install(world.deps)).toBe(1);
  expect(world.asked).toEqual(['Anotaçaí is running. Quit it now to install the new build? [y/N] ']);
  expect(ran(world, 'osascript').some((c) => c.join(' ').includes('to quit'))).toBe(false);
  expect(copied(world)).toBe(false);
  expect(installedMarker(world)).toBe('old build');
});

test('on a yes Anotaçaí is asked to quit, the way its Quit does, and the install goes on once it has', async () => {
  const world = configured();
  world.state.running = ['Anotaçaí'];
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(0);
  const quit = ran(world, 'osascript').find((c) => c.join(' ').includes('to quit'));
  expect(quit).toEqual([
    'osascript',
    '-e',
    `set appId to "${APP_ID}"`,
    '-e',
    'tell application id appId to quit',
  ]);
  expect(existsSync(join(installedApp(world), 'Contents', 'MacOS', 'Anotacai'))).toBe(true);
});

test('a Anotaçaí that does not quit is never killed: the install stops and says how to quit it', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = DESIGNATED;
  world.state.running = ['Anotaçaí'];
  world.state.quitWorks = false;
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(1);
  expect(output(world)).toContain('still running');
  const commands = world.calls.map((c) => c[0]);
  for (const forbidden of ['kill', 'pkill', 'killall']) expect(commands).not.toContain(forbidden);
  // codesign --force re-signs a file; nothing else may force anything.
  const others = world.calls.filter(([cmd]) => cmd !== 'codesign');
  expect(others.some((c) => /kill|force|signal/i.test(c.join(' ')))).toBe(false);
  expect(copied(world)).toBe(false);
  expect(installedMarker(world)).toBe('old build');
});

test('without a terminal to answer in, a running Anotaçaí is left alone', async () => {
  const world = configured();
  world.state.running = ['Anotaçaí'];
  // No answer queued: ask answers no, as it does when stdin is not a terminal.
  expect(await install(world.deps)).toBe(1);
  expect(copied(world)).toBe(false);
});

test('a Anotaçaí that is recording is never offered a quit: the install refuses', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = DESIGNATED;
  world.state.running = ['Anotaçaí'];
  world.state.alive.add(4242);
  lockMarker(world, '4242 0b6f3c1e-7d2a-4a59-9a43-1f1c2b3d4e5f');
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(1);
  expect(world.said.at(-1)).toBe('Anotaçaí is recording. Stop it first, then run the install again.');
  expect(world.asked).toEqual([]);
  expect(ran(world, 'osascript').some((c) => c.join(' ').includes('to quit'))).toBe(false);
  expect(installedMarker(world)).toBe('old build');
});

/** A session folder with its manifest, as createSessionDir and markSession write it. */
function session(world: World, id: string, manifest: string | undefined, held = false): void {
  const dir = join(world.deps.appData, 'sessions', id);
  mkdirSync(dir, { recursive: true });
  if (manifest !== undefined) writeFileSync(join(dir, 'session.json'), manifest);
  if (held) writeFileSync(join(dir, 'held'), 'The owner decides whether to keep this recording.\n');
}

test('a session not finished yet counts as a recording, also before its files are locked', async () => {
  const world = configured();
  world.state.running = ['Anotaçaí'];
  session(world, 's1', JSON.stringify({ sessionId: 's1', finished: false, transcribed: false }));
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(1);
  expect(world.said.at(-1)).toBe('Anotaçaí is recording. Stop it first, then run the install again.');
  expect(world.asked).toEqual([]);
});

test('audio without a manifest counts as a recording', async () => {
  const world = configured();
  world.state.running = ['Anotaçaí'];
  session(world, 's1', undefined);
  writeFileSync(join(world.deps.appData, 'sessions', 's1', 'others.pcm'), Buffer.alloc(4));
  expect(await install(world.deps)).toBe(1);
  expect(world.said.at(-1)).toContain('Anotaçaí is recording');
});

test('a manifest that cannot be read counts as a recording', async () => {
  const world = configured();
  world.state.running = ['Anotaçaí'];
  session(world, 's1', '{"finished": tr');
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(1);
  expect(world.said.at(-1)).toContain('Anotaçaí is recording');
});

test('finished, being transcribed, held, or a folder with nothing in it is no recording: the quit waits for the files', async () => {
  const world = configured();
  world.state.running = ['Anotaçaí'];
  session(world, 's1', JSON.stringify({ finished: true, transcribed: false }));
  session(world, 's2', JSON.stringify({ finished: true, transcribed: true }));
  session(world, 's3', JSON.stringify({ finished: false, transcribed: false }), true);
  session(world, 's4', undefined);
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(0);
});

test('an unfinished session while Anotaçaí is not running is a crash leftover: open Anotaçaí first', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = DESIGNATED;
  session(
    world,
    '2026-11-26-1000-abcd',
    JSON.stringify({ finished: false, transcribed: false, title: 'Team Sync' }),
  );
  expect(await install(world.deps)).toBe(1);
  expect(world.said.at(-1)).toBe(
    'A recording was cut short. Open Anotaçaí once so it recovers it, then run the install again.',
  );
  expect(output(world)).not.toMatch(/abcd|Team Sync/);
  expect(world.asked).toEqual([]);
  expect(copied(world)).toBe(false);
  expect(installedMarker(world)).toBe('old build');
});

test('finished or held sessions while Anotaçaí is not running do not stop the install', async () => {
  const world = configured();
  session(world, 's1', JSON.stringify({ finished: true, transcribed: false }));
  session(world, 's2', JSON.stringify({ finished: false, transcribed: false }), true);
  expect(await install(world.deps)).toBe(0);
});

// The real writers of a recording, from the start to the end of the capture: the check sees it the whole time.
test('a session the recorder writes counts from its creation until it is marked finished', () => {
  const appData = mkdtempSync(join(tmpdir(), 'anotacai-session-'));
  made.push(appData);
  const root = join(appData, 'sessions');
  const alive = (pid: number) => pid === process.pid;
  expect(recording(appData, alive)).toBe(false);
  const meta = {
    sessionId: '2026-11-26-1000-abcd',
    dir: '',
    startedAt: '2026-11-26T10:00:00-03:00',
    title: 'Test',
    source: 'adhoc' as const,
    finished: false,
    transcribed: false,
  };
  const dir = createSessionDir(root, meta);
  expect(recording(appData, alive)).toBe(true); // created, its files not opened yet
  const sinks = [new PcmSink(join(dir, 'me.pcm')), new PcmSink(join(dir, 'others.pcm'))];
  sinks[0]?.append(new Int16Array([1, 2, 3]));
  expect(readdirSync(dir)).toContain('me.pcm.lock');
  expect(recording(appData, alive)).toBe(true); // capturing
  for (const sink of sinks) sink.close();
  expect(readdirSync(dir)).not.toContain('me.pcm.lock');
  expect(recording(appData, alive)).toBe(true); // closed, not marked yet
  markSession(dir, { finished: true });
  expect(recording(appData, alive)).toBe(false); // finishing: the app's quit waits for it

  const other = createSessionDir(root, { ...meta, sessionId: '2026-11-26-1100-efgh' });
  holdSession(other);
  expect(recording(appData, alive)).toBe(false); // held: nothing is made of it until the owner says so
});

test('a marker that cannot be read counts as a recording', async () => {
  const world = configured();
  world.state.running = ['Anotaçaí'];
  lockMarker(world, '');
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(1);
  expect(world.said.at(-1)).toContain('Anotaçaí is recording');
});

test('a marker left by a process that is gone, or a claim file, is no recording', async () => {
  const world = configured();
  world.state.running = ['Anotaçaí'];
  lockMarker(world, '4242 0b6f3c1e-7d2a-4a59-9a43-1f1c2b3d4e5f');
  lockMarker(world, 'not a marker', 'me.pcm.lock.0b6f3c1e-7d2a-4a59-9a43-1f1c2b3d4e5f');
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(0);
  expect(world.asked).toEqual(['Anotaçaí is running. Quit it now to install the new build? [y/N] ']);
});

// ---- The copy ----

test('a copy that fails leaves the installed app as it was, and no half copy behind', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = DESIGNATED;
  world.state.copy = false;
  expect(await install(world.deps)).toBe(1);
  expect(output(world)).toContain('was not changed');
  expect(installedMarker(world)).toBe('old build');
  expect(readdirNames(world.apps)).toEqual(['Anotacai.app']);
});

test('the copy is staged as a bundle next to the installed app', async () => {
  const world = configured();
  expect(await install(world.deps)).toBe(0);
  expect(ran(world, 'ditto')).toEqual([['ditto', world.built, join(world.apps, '.Anotacai-installing.app')]]);
});

test('when the last rename fails the old app is put back, and the failure is one sentence', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = DESIGNATED;
  world.deps.rename = (from, to) => {
    if (from.endsWith('.Anotacai-installing.app')) throw new Error('EACCES: permission denied');
    renameSync(from, to);
  };
  expect(await install(world.deps)).toBe(1);
  plain(world);
  expect(world.said.at(-1)).toContain('was not changed');
  expect(installedMarker(world)).toBe('old build');
  expect(readdirNames(world.apps)).toEqual(['Anotacai.app']);
});

test('when moving the old app aside fails, nothing is lost and the failure is one sentence', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = DESIGNATED;
  world.deps.rename = (from, to) => {
    if (to.endsWith('.Anotacai.app.previous')) throw new Error('EBUSY: resource busy');
    renameSync(from, to);
  };
  expect(await install(world.deps)).toBe(1);
  plain(world);
  expect(installedMarker(world)).toBe('old build');
  expect(readdirNames(world.apps)).toEqual(['Anotacai.app']);
});

test('after a crash between the renames the next run puts the old app back, and never deletes it', async () => {
  const world = makeWorld();
  mkdirSync(join(world.apps, '.Anotacai.app.previous', 'Contents'), { recursive: true });
  writeFileSync(join(world.apps, '.Anotacai.app.previous', 'Contents', 'marker'), 'old build');
  // It stops at the identity, yet the app is back first.
  expect(await install(world.deps)).toBe(1);
  expect(installedMarker(world)).toBe('old build');
  expect(readdirNames(world.apps)).toEqual(['Anotacai.app']);
  expect(output(world)).toContain('Put back');
});

test('an error nobody expected is one sentence too, and nothing is installed', async () => {
  const world = configured();
  world.deps.run = () => {
    throw new Error('spawn security ENOENT\n    at somewhere (file.js:1:1)');
  };
  expect(await install(world.deps)).toBe(1);
  plain(world);
  expect(world.said).toEqual(['The install stopped: spawn security ENOENT.']);
});

test('an identity file that cannot be read is one sentence', async () => {
  const world = makeWorld();
  mkdirSync(join(world.deps.home, '.config', 'anotacai', 'signing-identity'), { recursive: true });
  expect(await install(world.deps)).toBe(1);
  plain(world);
  expect(world.said).toHaveLength(1);
  expect(world.calls).toEqual([]);
});

test('a copy whose signature does not verify where it landed is not put in place', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = DESIGNATED;
  const run = world.deps.run;
  world.deps.run = (cmd, args) => {
    const staged = (args.at(-1) ?? '').startsWith(join(world.apps, '.'));
    if (cmd === 'codesign' && args.includes('--deep') && staged) return failed('invalid signature');
    return run(cmd, args);
  };
  expect(await install(world.deps)).toBe(1);
  expect(installedMarker(world)).toBe('old build');
  expect(readdirNames(world.apps)).toEqual(['Anotacai.app']);
});

test('a good install replaces the app in /Applications and prints the commit Settings shows', async () => {
  const world = configured();
  placeInstalled(world);
  world.state.installed = DESIGNATED;
  expect(await install(world.deps)).toBe(0);
  expect(existsSync(join(installedApp(world), 'Contents', 'marker'))).toBe(false);
  expect(existsSync(join(installedApp(world), 'Contents', 'MacOS', 'Anotacai'))).toBe(true);
  expect(readdirNames(world.apps)).toEqual(['Anotacai.app']);
  expect(world.said.at(-1)).toBe(
    `Installed ${installedApp(world)}. Settings, About shows Build ${COMMIT}; the menu shows ${COMMIT.slice(0, 7)}.`,
  );
});

test('the commit printed is the one read back from the built app', async () => {
  const world = configured();
  expect(await install(world.deps)).toBe(0);
  expect(ran(world, 'plutil')).toEqual([
    ['plutil', '-extract', 'AnotacaiCommit', 'raw', '-o', '-', join(world.built, 'Contents', 'Info.plist')],
  ]);
});

test('a dirty commit read back is said, and printed as it is', async () => {
  const world = configured();
  world.state.plist = 'dirty';
  expect(await install(world.deps)).toBe(0);
  expect(output(world)).toContain('not committed');
  expect(world.said.at(-1)).toContain(`Build ${COMMIT}-dirty;`);
});

test('an app whose commit cannot be read back is not installed', async () => {
  const world = configured();
  world.state.plist = 'none';
  expect(await install(world.deps)).toBe(1);
  plain(world);
  expect(world.said.at(-1)).toContain('commit');
  expect(copied(world)).toBe(false);
});

test('an Intel Mac builds into dist/mac', async () => {
  const world = configured({ arch: 'x64' });
  const run = world.deps.run;
  world.deps.run = (cmd, args) => {
    const result = run(cmd, args);
    if (cmd === 'npm' && result.status === 0)
      cpSync(world.built, join(world.deps.cwd, 'dist', 'mac', 'Anotacai.app'), {
        recursive: true,
        verbatimSymlinks: true,
      });
    return result;
  };
  expect(await install(world.deps)).toBe(0);
  expect(signed(world).at(-1)).toBe(join(world.deps.cwd, 'dist', 'mac', 'Anotacai.app'));
});

// ---- Wiring ----

test('npm run install:mac runs this script, and the other builds stay ad hoc', () => {
  const scripts: Record<string, string> = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
  expect(scripts['install:mac']).toBe('node scripts/install-mac.ts');
  for (const name of ['dist:mac', 'dist:e2e', 'build'])
    expect(scripts[name]).not.toMatch(/identity|install-mac|CSC_/i);
});

/** Hidden names count: a staged copy left behind is a defect. */
function readdirNames(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

// ---- The commit ----

test('the install reads the commit from the app, never works it out', () => {
  const script = readFileSync('scripts/install-mac.ts', 'utf8');
  expect(script).not.toContain('buildCommit');
  expect(script).not.toContain('@electron/asar');
  expect(readFileSync('scripts/dist.ts', 'utf8')).toContain('buildCommit()');
});

test('the commit is HEAD, marked dirty only by a change to what ships', () => {
  const repo = mkdtempSync(join(tmpdir(), 'anotacai-commit-'));
  made.push(repo);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
  expect(buildCommit(repo)).toBe('uncommitted');
  git('init', '--quiet');
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src', 'a.ts'), 'a');
  writeFileSync(join(repo, 'README.md'), 'a');
  git('add', 'src/a.ts', 'README.md');
  git('commit', '--quiet', '-m', 'one');
  const head = git('rev-parse', 'HEAD');
  expect(buildCommit(repo)).toBe(head);
  writeFileSync(join(repo, 'README.md'), 'b');
  expect(buildCommit(repo)).toBe(head);
  writeFileSync(join(repo, 'src', 'a.ts'), 'b');
  expect(buildCommit(repo)).toBe(`${head}-dirty`);
});

// ---- The app under its earlier name ----

const earlierApp = (world: World) => join(world.apps, 'Resenha.app');
function placeEarlier(world: World): void {
  mkdirSync(join(earlierApp(world), 'Contents'), { recursive: true });
  writeFileSync(join(earlierApp(world), 'Contents', 'marker'), 'the earlier app');
}
const quits = (world: World) =>
  ran(world, 'osascript')
    .filter((c) => c.join(' ').includes('to quit'))
    .map((c) => (c.join(' ').includes(EARLIER.id) ? 'Resenha' : 'Anotaçaí'));

test('an identity file set up under the earlier name is moved to its new place and used', async () => {
  const world = makeWorld();
  const earlier = join(world.deps.home, '.config', 'resenha');
  mkdirSync(earlier, { recursive: true });
  writeFileSync(join(earlier, 'signing-identity'), `${NAME}\n`);
  expect(await install(world.deps)).toBe(0);
  expect(readFileSync(join(world.deps.home, '.config', 'anotacai', 'signing-identity'), 'utf8')).toBe(
    `${NAME}\n`,
  );
  expect(existsSync(join(earlier, 'signing-identity'))).toBe(false);
});

test('an identity file under the new name wins, and the earlier one is left alone', async () => {
  const world = configured();
  const earlier = join(world.deps.home, '.config', 'resenha');
  mkdirSync(earlier, { recursive: true });
  writeFileSync(join(earlier, 'signing-identity'), 'Another Identity\n');
  expect(await install(world.deps)).toBe(0);
  expect(readFileSync(join(earlier, 'signing-identity'), 'utf8')).toBe('Another Identity\n');
});

test('the earlier app, running, is quit only after a yes; on a no nothing is installed', async () => {
  const world = configured();
  placeEarlier(world);
  world.state.running = ['Resenha'];
  expect(await install(world.deps)).toBe(1);
  expect(world.asked).toEqual([
    'Resenha, the earlier name of this app, is running. Quit it now to install Anotaçaí? [y/N] ',
  ]);
  expect(world.said.at(-1)).toBe('Resenha was left running; nothing was installed.');
  expect(quits(world)).toEqual([]);
  expect(copied(world)).toBe(false);
  expect(world.state.running).toEqual(['Resenha']);
});

test('on a yes the earlier app is asked to quit by its own id, the new one is installed, and the earlier one goes to the Trash on a second yes', async () => {
  const world = configured();
  placeEarlier(world);
  mkdirSync(join(world.deps.home, '.Trash'));
  world.state.running = ['Resenha'];
  world.state.answers = [true, true];
  expect(await install(world.deps)).toBe(0);
  expect(quits(world)).toEqual(['Resenha']);
  expect(world.asked).toEqual([
    'Resenha, the earlier name of this app, is running. Quit it now to install Anotaçaí? [y/N] ',
    `${earlierApp(world)}, the app under its earlier name, is still there. Move it to the Trash? [y/N] `,
  ]);
  expect(existsSync(join(installedApp(world), 'Contents', 'MacOS', 'Anotacai'))).toBe(true);
  expect(existsSync(earlierApp(world))).toBe(false);
  expect(readFileSync(join(world.deps.home, '.Trash', 'Resenha.app', 'Contents', 'marker'), 'utf8')).toBe(
    'the earlier app',
  );
  expect(world.said.at(-1)).toBe(`Moved ${earlierApp(world)} to the Trash.`);
  plain(world);
});

test('the earlier app is never killed: when it does not quit the install stops', async () => {
  const world = configured();
  placeEarlier(world);
  world.state.running = ['Resenha'];
  world.state.quitWorks = false;
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(1);
  expect(world.said.at(-1)).toContain('Resenha is still running. Quit it from its menu');
  const others = world.calls.filter(([cmd]) => cmd !== 'codesign');
  expect(others.some((c) => /kill|force|signal/i.test(c.join(' ')))).toBe(false);
  expect(copied(world)).toBe(false);
});

test('the earlier app, recording into its own data folder, is never offered a quit', async () => {
  const world = configured();
  placeEarlier(world);
  world.state.running = ['Resenha'];
  world.state.alive.add(4242);
  const dir = join(dirname(world.deps.appData), 'Resenha', 'sessions', '2026-11-26-1000-abcd');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'me.pcm.lock'), '4242 0b6f3c1e-7d2a-4a59-9a43-1f1c2b3d4e5f');
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(1);
  expect(world.said.at(-1)).toBe(
    'Resenha, the earlier name of this app, is recording. Stop it first, then run the install again.',
  );
  expect(world.asked).toEqual([]);
  expect(quits(world)).toEqual([]);
  expect(copied(world)).toBe(false);
});

test('a recording the earlier app left cut short does not stop the install: the new app recovers it', async () => {
  const world = configured();
  placeEarlier(world);
  const dir = join(dirname(world.deps.appData), 'Resenha', 'sessions', '2026-11-26-1000-abcd');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'me.pcm.lock'), '4242 0b6f3c1e-7d2a-4a59-9a43-1f1c2b3d4e5f');
  expect(await install(world.deps)).toBe(0);
  expect(copied(world)).toBe(true);
});

test('with a no, or no terminal, the earlier app stays in Applications and the owner is told not to open it', async () => {
  const world = configured();
  placeEarlier(world);
  expect(await install(world.deps)).toBe(0);
  expect(world.asked).toEqual([
    `${earlierApp(world)}, the app under its earlier name, is still there. Move it to the Trash? [y/N] `,
  ]);
  expect(readFileSync(join(earlierApp(world), 'Contents', 'marker'), 'utf8')).toBe('the earlier app');
  expect(world.said.at(-1)).toBe(
    `${earlierApp(world)} was left. Do not open it again: Anotaçaí has its settings and recordings now.`,
  );
});

test('an earlier app already in the Trash is not written over', async () => {
  const world = configured();
  placeEarlier(world);
  mkdirSync(join(world.deps.home, '.Trash', 'Resenha.app'), { recursive: true });
  world.state.answers = [true];
  expect(await install(world.deps)).toBe(0);
  expect(existsSync(join(world.deps.home, '.Trash', 'Resenha 2.app', 'Contents', 'marker'))).toBe(true);
  expect(existsSync(earlierApp(world))).toBe(false);
});

test('without the earlier app nothing about it is asked or said', async () => {
  const world = configured();
  expect(await install(world.deps)).toBe(0);
  expect(world.asked).toEqual([]);
  expect(world.said.join('\n')).not.toContain('Resenha');
});
