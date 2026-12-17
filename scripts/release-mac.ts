// `node scripts/release-mac.ts`: signs the Anotaçaí that `npm run dist:mac` built with the certificate kept for
// downloads and writes the disk image people download, dist/Anotacai-mac-arm64.dmg. `npm run release:mac` does
// both on one Mac; the release workflow builds in one job and runs this script in another, which holds the
// certificate and installs nothing from npm. docs/releasing.md says how a release is cut.
//
// This script never builds, and it reads nothing but Node's own modules and three files of this repository
// (tests/unit/scripts/release-mac.test.ts holds that), so no code of anyone else runs beside the certificate.
//
// The app is signed exactly as `npm run install:mac` signs it (signApp in scripts/install-mac.ts), with another
// certificate: a self-signed one that is used for downloads only. macOS does not trust it, so the first open
// still needs "Open Anyway", but the permissions a person grants hold from one version to the next, since macOS
// checks the identifier plus the certificate and not the build.
//
// The certificate is named, never stored: ANOTACAI_RELEASE_IDENTITY. The identity of the install is never taken
// in its place, nothing is signed ad hoc, and only an app built from the commit of this checkout, with nothing
// uncommitted in it, is given out.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND_NAME } from '../src/shared/brand.ts';
import {
  builtApp,
  checkedName,
  commitOf,
  type InstallDeps,
  identityHash,
  Stop,
  signApp,
  verifySigned,
} from './install-mac.ts';
import { isMain } from './is-main.ts';

export const IDENTITY_ENV = 'ANOTACAI_RELEASE_IDENTITY';
export const DMG_NAME = 'Anotacai-mac-arm64.dmg';

export type ReleaseDeps = Pick<InstallDeps, 'platform' | 'arch' | 'env' | 'cwd' | 'run' | 'say'>;

const firstLine = (text: string) => text.trim().split(/\r?\n/)[0] ?? '';

/** The app as it is inside the image, opened read only: a copy that lost its signature is not given out. */
function verifyInImage(deps: ReleaseDeps, dmg: string, at: string, name: string, hash: string): void {
  mkdirSync(at, { recursive: true });
  const attached = deps.run('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', at, dmg]);
  if (attached.status !== 0) throw new Stop(`The image could not be opened: ${firstLine(attached.stderr)}`);
  try {
    verifySigned(deps, join(at, 'Anotacai.app'), name, hash);
  } finally {
    // Busy for a moment after a read is common; the second try does not wait to be asked.
    if (
      deps.run('hdiutil', ['detach', at]).status !== 0 &&
      deps.run('hdiutil', ['detach', '-force', at]).status !== 0
    )
      // biome-ignore lint/correctness/noUnsafeFinally: an image that stays open is not given out, whatever came before.
      throw new Stop(`The image could not be let go again (hdiutil detach ${at}); it is not given out.`);
  }
}

function steps(deps: ReleaseDeps): void {
  if (deps.platform !== 'darwin' || deps.arch !== 'arm64')
    throw new Stop('The download for macOS is made on a Mac with Apple silicon.');
  const given = deps.env[IDENTITY_ENV];
  if (given === undefined)
    throw new Stop(
      `No release identity is set. Put the name of the certificate kept for downloads in ${IDENTITY_ENV}. ` +
        'It is never the identity of the install, and never the key.',
    );
  const name = checkedName(given);
  const hash = identityHash(deps, name);

  const dist = join(deps.cwd, 'dist');
  const dmg = join(dist, DMG_NAME);
  const stage = join(dist, 'dmg-stage');
  const mount = join(dist, 'dmg-mount');
  // The two folders of a run. One that will not go is an image still open there; `tidy` says which.
  const tidy = (): string | undefined => {
    let stuck: string | undefined;
    for (const dir of [stage, mount]) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        stuck = dir;
      }
    }
    return stuck;
  };
  // An image from an earlier run is never what this run gives out.
  rmSync(dmg, { force: true });
  const left = tidy();
  if (left !== undefined)
    throw new Stop(
      `${left} could not be cleared. If an image of an earlier run is still open there: hdiutil detach -force ${left}`,
    );

  const app = builtApp(deps.cwd, deps.arch);
  if (!existsSync(app)) throw new Stop(`${app} is not there. Build it first: npm run dist:mac.`);
  const commit = commitOf(deps, app, 'nothing was signed');
  if (!/^[0-9a-f]{40}$/.test(commit))
    throw new Stop(
      `The build has changes that are not committed (${commit}). A download is made from a commit.`,
    );
  // The app may come from another job, or from an earlier day: it must be the build of what is checked out.
  const head = deps.run('git', ['rev-parse', 'HEAD']).stdout.trim();
  if (head !== commit)
    throw new Stop(`The app was built from ${commit} and this checkout is at ${head || 'no commit'}.`);

  deps.say(`Signing with "${name}"...`);
  signApp(deps, app, name, hash);

  try {
    mkdirSync(stage, { recursive: true });
    const copy = deps.run('ditto', [app, join(stage, 'Anotacai.app')]);
    if (copy.status !== 0)
      throw new Stop(`The app could not be copied for the image: ${firstLine(copy.stderr)}`);
    // What people drag the app onto.
    symlinkSync('/Applications', join(stage, 'Applications'));
    const created = deps.run('hdiutil', [
      'create',
      '-volname',
      BRAND_NAME,
      '-srcfolder',
      stage,
      '-ov',
      '-format',
      'UDZO',
      dmg,
    ]);
    if (created.status !== 0) throw new Stop(`The image could not be made: ${firstLine(created.stderr)}`);
    verifyInImage(deps, dmg, mount, name, hash);
  } catch (error) {
    rmSync(dmg, { force: true });
    throw error;
  } finally {
    // What cannot be cleared now is said by the next run; the reason this one stopped is not written over.
    tidy();
  }
  deps.say(`Wrote ${dmg}, built from ${commit} and signed by "${name}".`);
}

/** 0 when the image is written, 1 when it stopped; what happened is one plain sentence, never a stack trace. */
export function release(deps: ReleaseDeps): number {
  try {
    steps(deps);
    return 0;
  } catch (error) {
    const reason = firstLine(error instanceof Error ? error.message : String(error));
    deps.say(error instanceof Stop ? error.message : `The release stopped: ${reason}.`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  process.exit(
    release({
      platform: process.platform,
      arch: process.arch,
      env: process.env,
      cwd: process.cwd(),
      run(cmd, args) {
        // The build shows its progress; the rest is read.
        const inherit = cmd === 'npm';
        const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: inherit ? 'inherit' : 'pipe' });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? r.error?.message ?? '' };
      },
      say: (line) => console.log(line),
    }),
  );
}
