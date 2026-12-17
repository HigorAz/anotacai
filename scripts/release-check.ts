// What the release workflow asks before it builds, and what it writes on the draft release.
//
//   node scripts/release-check.ts ref     is this the tag of this version, on a commit of main, and does the
//                                         changelog say what is in it?
//   node scripts/release-check.ts notes   this version's part of CHANGELOG.md, and where the install guide is
//
// Both read the run from the variables GitHub sets (GITHUB_REF_TYPE, GITHUB_REF_NAME, GITHUB_SHA,
// GITHUB_SERVER_URL, GITHUB_REPOSITORY). docs/releasing.md says how a release is cut.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isMain } from './is-main.ts';

export type Ref = {
  /** `tag` for a pushed tag, `branch` for a run started by hand. */
  type: string;
  name: string;
  /** The version in package.json. */
  version: string;
  /** Whether the commit of the run is a commit of main. */
  onMain: boolean;
  /** CHANGELOG.md, as it is at that commit. */
  changelog: string;
};

/** Why this run must not build, in one sentence, or nothing when it may. */
export function refProblem(ref: Ref): string | undefined {
  if (ref.type === 'tag') {
    if (ref.name !== `v${ref.version}`)
      return `The tag is ${ref.name} and package.json says ${ref.version}: a release is tagged v${ref.version}.`;
    if (!ref.onMain) return `The commit of ${ref.name} is not on main: only what was merged is given out.`;
    // Asked here, before anything is built: the draft is written from this at the very end.
    try {
      notes(ref.changelog, ref.version, '');
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return undefined;
  }
  // Started by hand: a rehearsal, which builds the files and creates no release.
  if (ref.name !== 'main' || !ref.onMain) return `A rehearsal runs on main only, not on ${ref.name}.`;
  return undefined;
}

const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text of the draft release: this version's part of the changelog, then what the files are. */
export function notes(changelog: string, version: string, repository: string): string {
  const lines = changelog.split(/\r?\n/);
  const heading = new RegExp(`^## ${literally(version)}(?: \\(.*\\))?$`);
  const start = lines.findIndex((line) => heading.test(line));
  const rest = start < 0 ? [] : lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  const part = (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
  if (part === '') throw new Error(`CHANGELOG.md says nothing under "## ${version}".`);
  return [
    part,
    '',
    '## Installing',
    '',
    `The steps, with what each warning means, are in the [install guide](${repository}/blob/v${version}/docs/install.md).`,
    '',
    '- `Anotacai-mac-arm64.dmg`: macOS 14.2 or newer, on Apple silicon.',
    '- `Anotacai-Setup-win-x64.exe`: Windows 11, 64 bit. Experimental.',
    '- `SHA256SUMS.txt`: the checksums of both files.',
    '',
    'Neither file carries a certificate that Apple or Microsoft knows, so macOS and Windows warn before the ' +
      'first start. The install guide says how to check that a file is the one built here from this tag.',
    '',
  ].join('\n');
}

if (isMain(import.meta.url)) {
  const env = process.env;
  const version: string = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const command = process.argv[2];
  if (command === 'ref') {
    const sha = env.GITHUB_SHA ?? '';
    const onMain =
      /^[0-9a-f]{40}$/.test(sha) &&
      spawnSync('git', ['merge-base', '--is-ancestor', sha, 'origin/main']).status === 0;
    const problem = refProblem({
      type: env.GITHUB_REF_TYPE ?? '',
      name: env.GITHUB_REF_NAME ?? '',
      version,
      onMain,
      changelog: readFileSync('CHANGELOG.md', 'utf8'),
    });
    if (problem !== undefined) {
      console.error(problem);
      process.exit(1);
    }
    console.log(`${env.GITHUB_REF_TYPE} ${env.GITHUB_REF_NAME}: version ${version}, on main.`);
  } else if (command === 'notes') {
    try {
      const repository = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}`;
      process.stdout.write(notes(readFileSync('CHANGELOG.md', 'utf8'), version, repository));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  } else {
    console.error('usage: release-check.ts ref|notes');
    process.exit(2);
  }
}
