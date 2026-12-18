import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { APP_ID, ENTITLEMENTS, type RunResult } from '../../../scripts/install-mac.ts';
import { DMG_NAME, IDENTITY_ENV, type ReleaseDeps, release } from '../../../scripts/release-mac.ts';

// The download for macOS is made against a fake Mac, as the install is: security, git, codesign, plutil, ditto
// and hdiutil are answered here. Nothing real is signed, and no disk image is made or opened. The app is there
// before the script runs, as `npm run dist:mac` leaves it: the script itself never builds.

const NAME = 'Anotacai Test Release';
const HASH = '0123456789ABCDEF0123456789ABCDEF01234567';
const DESIGNATED = `identifier "${APP_ID}" and certificate leaf = H"${HASH.toLowerCase()}"`;
const COMMIT = '89abcdef0123456789abcdef0123456789abcdef';
const MACHO = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]);

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
}, 60_000);

const ok = (stdout = '', stderr = ''): RunResult => ({ status: 0, stdout, stderr });
const failed = (stderr: string): RunResult => ({ status: 1, stdout: '', stderr });

const BUNDLE: [string, Buffer | string][] = [
  ['Contents/MacOS/Anotacai', MACHO],
  ['Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework', MACHO],
  ['Contents/Resources/helper/anotacai-helper', MACHO],
  ['Contents/Resources/mcp/anotacai-mcp.mjs', 'export {};'],
];

type World = {
  deps: ReleaseDeps;
  calls: string[][];
  said: string[];
  built: string;
  dmg: string;
  /** Where the fake hdiutil found the folder it was given, with what was in it. */
  image: { volume?: string; holds: string[]; link?: string; format?: string };
  state: {
    identities: string;
    /** Whether `npm run dist:mac` ran before: the app is in dist. */
    built: boolean;
    /** The commit the app carries, and the commit of the checkout. */
    commit: string;
    head: string;
    /** How many times letting the image go fails before it works. */
    detachFails: number;
    verify: boolean;
    /** Whether the app verifies where the image is opened. */
    verifyInImage: boolean;
    create: boolean;
    attach: boolean;
  };
};

function makeWorld(over: Partial<Pick<ReleaseDeps, 'env' | 'platform' | 'arch'>> = {}): World {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-release-'));
  made.push(root);
  const cwd = join(root, 'repo');
  mkdirSync(cwd, { recursive: true });
  const built = join(cwd, 'dist', 'mac-arm64', 'Anotacai.app');
  const dmg = join(cwd, 'dist', DMG_NAME);
  const calls: string[][] = [];
  const said: string[] = [];
  const image: World['image'] = { holds: [] };
  const state: World['state'] = {
    identities: `  1) ${HASH} "${NAME}" (CSSMERR_TP_NOT_TRUSTED)\n     1 identities found\n`,
    built: true,
    commit: COMMIT,
    head: COMMIT,
    detachFails: 0,
    verify: true,
    verifyInImage: true,
    create: true,
    attach: true,
  };
  let mounted: string | undefined;
  let laidOut = false;

  function build() {
    rmSync(built, { recursive: true, force: true });
    for (const [path, body] of BUNDLE) {
      const file = join(built, ...path.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, body);
    }
    writeFileSync(
      join(built, 'Contents', 'Info.plist'),
      `<plist><dict><key>AnotacaiCommit</key><string>${state.commit}</string></dict></plist>`,
    );
  }

  function codesign(args: string[]): RunResult {
    const path = args.at(-1) ?? '';
    const inImage = mounted !== undefined && path.startsWith(mounted);
    if (args.includes('--sign')) return ok();
    if (args.includes('--verify')) {
      const good = inImage ? state.verifyInImage : state.verify;
      return good ? ok('', `${path}: valid on disk\n`) : failed(`${path}: invalid signature`);
    }
    if (args.includes('--requirements')) return ok(`designated => ${DESIGNATED}\n`, `Executable=${path}\n`);
    if (args.includes('--display'))
      return ok('', `Executable=${path}\nAuthority=${NAME}\nSignature size=1234\n`);
    return failed('fake codesign: unexpected call');
  }

  function hdiutil(args: string[]): RunResult {
    const [verb] = args;
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    if (verb === 'create') {
      if (!state.create) return failed('hdiutil: create failed - No space left on device');
      const from = value('-srcfolder') ?? '';
      image.volume = value('-volname');
      image.format = value('-format');
      image.holds = existsSync(from) ? readdirSync(from).sort() : [];
      const link = join(from, 'Applications');
      image.link = lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()
        ? readlinkSync(link)
        : undefined;
      // The image is one file; here it is a folder kept beside it, which attach copies out again.
      cpSync(from, `${args.at(-1)}.contents`, { recursive: true, verbatimSymlinks: true });
      writeFileSync(args.at(-1) ?? '', 'a disk image');
      return ok();
    }
    if (verb === 'attach') {
      if (!state.attach) return failed('hdiutil: attach failed - image not recognized');
      const at = value('-mountpoint') ?? '';
      cpSync(`${args.at(-1)}.contents`, at, { recursive: true, verbatimSymlinks: true });
      mounted = at;
      return ok();
    }
    if (verb === 'detach') {
      if (state.detachFails > 0) {
        state.detachFails -= 1;
        // As on a Mac: what is still open there cannot be removed.
        if (mounted !== undefined) chmodSync(mounted, 0o555);
        return failed('hdiutil: couldn\'t unmount "disk4" - Resource busy');
      }
      if (mounted !== undefined) chmodSync(mounted, 0o755);
      mounted = undefined;
      return ok();
    }
    return failed('fake hdiutil: unexpected call');
  }

  const deps: ReleaseDeps = {
    platform: 'darwin',
    arch: 'arm64',
    env: { [IDENTITY_ENV]: NAME },
    cwd,
    say: (line) => said.push(line),
    run(cmd, args) {
      // What the build left, as the test set it up before the script's first command.
      if (!laidOut && state.built) build();
      laidOut = true;
      calls.push([cmd, ...args]);
      if (cmd === 'security') return ok(state.identities);
      if (cmd === 'git')
        return args.join(' ') === 'rev-parse HEAD' ? ok(`${state.head}\n`) : failed('fake git');
      if (cmd === 'codesign') return codesign(args);
      if (cmd === 'plutil') {
        const file = args.at(-1) ?? '';
        const m = /<key>AnotacaiCommit<\/key><string>([^<]*)<\/string>/.exec(readFileSync(file, 'utf8'));
        return m ? ok(`${m[1]}\n`) : failed('Could not extract value');
      }
      if (cmd === 'ditto') {
        const [from, to] = args;
        if (from === undefined || to === undefined) return failed('ditto: usage');
        cpSync(from, to, { recursive: true, verbatimSymlinks: true });
        return ok();
      }
      if (cmd === 'hdiutil') return hdiutil(args);
      return failed(`fake: ${cmd} is not on this Mac`);
    },
    ...over,
  };
  return { deps, calls, said, built, dmg, image, state };
}

const ran = (world: World, cmd: string) => world.calls.filter(([c]) => c === cmd);
const signedPaths = (world: World) =>
  ran(world, 'codesign')
    .filter((c) => c.includes('--sign'))
    .map((c) =>
      relative(world.built, c.at(-1) ?? '')
        .split(sep)
        .join('/'),
    );
const output = (world: World) => world.said.join('\n');
const madeImage = (world: World) => ran(world, 'hdiutil').some((c) => c[1] === 'create');

// ---- Where and with what ----

test.each([
  ['Windows', { platform: 'win32' }],
  ['an Intel Mac', { arch: 'x64' }],
])('on %s nothing is built: the download is made on a Mac with Apple silicon', (_, over) => {
  const world = makeWorld(over);
  expect(release(world.deps)).toBe(1);
  expect(output(world)).toMatch(/Apple silicon/);
  expect(world.calls).toEqual([]);
});

test('without a release identity it refuses before building, and never takes the identity of the install', () => {
  const world = makeWorld({ env: { ANOTACAI_SIGN_IDENTITY: NAME } });
  expect(release(world.deps)).toBe(1);
  expect(output(world)).toContain(IDENTITY_ENV);
  expect(world.calls).toEqual([]);
});

test.each([['-'], ['  '], ['a "quoted" name']])(
  'a release identity of %j is refused: never ad hoc',
  (name) => {
    const world = makeWorld({ env: { [IDENTITY_ENV]: name } });
    expect(release(world.deps)).toBe(1);
    expect(ran(world, 'npm')).toEqual([]);
    expect(signedPaths(world)).toEqual([]);
  },
);

test('a release identity that is not in the keychain is refused before the build', () => {
  const world = makeWorld();
  world.state.identities = '     0 identities found\n';
  expect(release(world.deps)).toBe(1);
  expect(output(world)).toContain(`"${NAME}" is not in the keychain`);
  expect(ran(world, 'npm')).toEqual([]);
});

// ---- The build ----

test('it never builds: the app comes from the build before it, and nothing of npm runs beside the certificate', () => {
  const world = makeWorld();
  expect(release(world.deps)).toBe(0);
  expect(ran(world, 'npm')).toEqual([]);
  expect(ran(world, 'node')).toEqual([]);
});

test('without a built app nothing is signed, and it says how to build one', () => {
  const world = makeWorld();
  world.state.built = false;
  expect(release(world.deps)).toBe(1);
  expect(output(world)).toContain('npm run dist:mac');
  expect(signedPaths(world)).toEqual([]);
  expect(madeImage(world)).toBe(false);
});

test('an app built from another commit than the checkout is not given out', () => {
  const world = makeWorld();
  world.state.head = 'f'.repeat(40);
  expect(release(world.deps)).toBe(1);
  expect(output(world)).toContain(COMMIT);
  expect(output(world)).toContain('f'.repeat(40));
  expect(signedPaths(world)).toEqual([]);
  expect(madeImage(world)).toBe(false);
});

test.each([`${COMMIT}-dirty`, 'uncommitted'])(
  'a build of %s is not given out: only a commit is',
  (commit) => {
    const world = makeWorld();
    world.state.commit = commit;
    expect(release(world.deps)).toBe(1);
    expect(output(world)).toMatch(/not committed/);
    expect(signedPaths(world)).toEqual([]);
    expect(madeImage(world)).toBe(false);
  },
);

// ---- The signature ----

test('the app is signed as the install signs it: by the hash, hardened, entitled where code runs, the app last', () => {
  const world = makeWorld();
  expect(release(world.deps)).toBe(0);
  const order = signedPaths(world);
  expect(order.at(-1)).toBe('');
  expect([...order].sort()).toEqual(
    [
      '',
      'Contents/Frameworks/Electron Framework.framework',
      'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
      'Contents/MacOS/Anotacai',
      'Contents/Resources/helper/anotacai-helper',
    ].sort(),
  );
  const app = ran(world, 'codesign').find((c) => c.includes('--sign') && c.at(-1) === world.built);
  expect(app).toEqual([
    'codesign',
    '--sign',
    HASH,
    '--force',
    '--timestamp=none',
    '--options',
    'runtime',
    '--preserve-metadata=identifier',
    '--entitlements',
    ENTITLEMENTS,
    world.built,
  ]);
});

test('a signature that does not verify makes no image', () => {
  const world = makeWorld();
  world.state.verify = false;
  expect(release(world.deps)).toBe(1);
  expect(output(world)).toContain('does not verify');
  expect(madeImage(world)).toBe(false);
  expect(existsSync(world.dmg)).toBe(false);
});

// ---- The image ----

test('the image holds the app and a link to Applications, compressed, under the name of the download', () => {
  const world = makeWorld();
  expect(release(world.deps)).toBe(0);
  expect(DMG_NAME).toBe('Anotacai-mac-arm64.dmg');
  expect(existsSync(world.dmg)).toBe(true);
  expect(world.image.holds).toEqual(['Anotacai.app', 'Applications']);
  // Windows, where the checks run too, reads a link back with its drive in front.
  expect(world.image.link).toBeDefined();
  if (process.platform !== 'win32') expect(world.image.link).toBe('/Applications');
  expect(world.image.volume).toBe('Anotaçaí');
  expect(world.image.format).toBe('UDZO');
  expect(output(world)).toContain(world.dmg);
  expect(output(world)).toContain(COMMIT);
});

test('an image from an earlier run is made again, never given out as it was', () => {
  const world = makeWorld();
  mkdirSync(dirname(world.dmg), { recursive: true });
  writeFileSync(world.dmg, 'an old image');
  world.state.verify = false;
  expect(release(world.deps)).toBe(1);
  expect(existsSync(world.dmg)).toBe(false);
});

test('the app is checked again inside the image, deep and strict, and the image is let go', () => {
  const world = makeWorld();
  expect(release(world.deps)).toBe(0);
  const attach = ran(world, 'hdiutil').find((c) => c[1] === 'attach') ?? [];
  expect(attach).toEqual(expect.arrayContaining(['-readonly', '-nobrowse', world.dmg]));
  const at = attach[attach.indexOf('-mountpoint') + 1] ?? '';
  expect(ran(world, 'codesign')).toContainEqual([
    'codesign',
    '--verify',
    '--deep',
    '--strict',
    '--verbose=2',
    join(at, 'Anotacai.app'),
  ]);
  expect(ran(world, 'hdiutil').at(-1)?.slice(0, 2)).toEqual(['hdiutil', 'detach']);
});

test('an app that does not verify inside the image leaves no image behind, and the image is still let go', () => {
  const world = makeWorld();
  world.state.verifyInImage = false;
  expect(release(world.deps)).toBe(1);
  expect(existsSync(world.dmg)).toBe(false);
  expect(ran(world, 'hdiutil').at(-1)?.slice(0, 2)).toEqual(['hdiutil', 'detach']);
});

test('an image that is busy is let go by force at the second try, and the release goes on', () => {
  const world = makeWorld();
  world.state.detachFails = 1;
  expect(release(world.deps)).toBe(0);
  const detaches = ran(world, 'hdiutil').filter((c) => c[1] === 'detach');
  expect(detaches).toHaveLength(2);
  expect(detaches[0]).not.toContain('-force');
  expect(detaches[1]).toContain('-force');
  expect(existsSync(world.dmg)).toBe(true);
});

test('an image that cannot be let go at all is not given out', () => {
  const world = makeWorld();
  world.state.detachFails = 2;
  const mount = join(dirname(world.dmg), 'dmg-mount');
  try {
    expect(release(world.deps)).toBe(1);
    // The sentence about the image, not the file error of the folder that could not be cleared after it.
    expect(output(world)).toMatch(/could not be let go/);
    expect(output(world)).not.toMatch(/EACCES|EPERM|ENOTEMPTY|EBUSY/);
    expect(existsSync(world.dmg)).toBe(false);
  } finally {
    if (existsSync(mount)) chmodSync(mount, 0o755);
  }
});

// Not on Windows, nor as root: a folder that cannot be written to can still be removed there, so nothing is
// left open.
test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'an image left open by an earlier run stops the next one with what to do about it',
  () => {
    const world = makeWorld();
    const mount = join(dirname(world.dmg), 'dmg-mount');
    mkdirSync(join(mount, 'Anotacai.app'), { recursive: true });
    chmodSync(mount, 0o555);
    try {
      expect(release(world.deps)).toBe(1);
      expect(output(world)).toContain(`hdiutil detach -force ${mount}`);
      expect(ran(world, 'codesign')).toEqual([]);
    } finally {
      chmodSync(mount, 0o755);
    }
  },
);

test.each([
  ['cannot be made', 'create'],
  ['cannot be opened', 'attach'],
] as const)('an image that %s is one sentence, and no image is left', (_, step) => {
  const world = makeWorld();
  world.state[step] = false;
  expect(release(world.deps)).toBe(1);
  expect(existsSync(world.dmg)).toBe(false);
  for (const line of world.said) expect(line).not.toMatch(/\n\s+at |Error:/);
});

test('nothing but the image is left in dist beside the build', () => {
  const world = makeWorld();
  expect(release(world.deps)).toBe(0);
  const left = readdirSync(join(world.deps.cwd, 'dist')).sort();
  expect(left.filter((name) => !name.endsWith('.contents'))).toEqual([DMG_NAME, 'mac-arm64'].sort());
});

// ---- Wiring ----

test('npm run release:mac builds the usual way, then runs this script on what was built', () => {
  const scripts: Record<string, string> = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
  expect(scripts['release:mac']).toBe('npm run dist:mac && node scripts/release-mac.ts');
});

test('the script reads nothing of what npm installed: the job that holds the certificate installs nothing', () => {
  // Followed through every file it imports, to the end.
  const seen = new Set<string>();
  const follow = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(/^import [^;]*? from '([^']+)';/gms)) {
      const from = m[1] ?? '';
      if (from.startsWith('node:')) continue;
      expect(from.startsWith('.'), `${file} imports ${from}`).toBe(true);
      follow(join(dirname(file), from));
    }
  };
  follow('scripts/release-mac.ts');
  expect([...seen].map((file) => file.split(sep).join('/')).sort()).toEqual([
    'scripts/install-mac.ts',
    'scripts/is-main.ts',
    'scripts/release-mac.ts',
    'src/shared/brand.ts',
  ]);
});
