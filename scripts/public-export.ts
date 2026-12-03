// `node scripts/public-export.ts <empty folder outside the checkout>`: writes the tree a fresh, shared
// repository starts from, then checks it. Decision of 2026-11-27: the repository is shared as a NEW one made from
// this tree with one first commit, never by making this one public: its history carries what the tree does not.
//
// Written: the files git tracks at HEAD (not the working copy, so nothing uncommitted goes along), without
// what LEFT_OUT_PREFIXES names (the plans, the log of decisions, the manual checks) and without anything
// .gitignore ignores. Checked: gitleaks on the folder (with gitleaks'
// default rules: the repository tracks no .gitleaks.toml, as for scripts/ci-local.sh), the fixture guard of
// `npm run pii`, and the rules of scripts/lib/exportChecks.ts over the text and the names of the files. The
// owner's handle comes from the origin remote, or from `--handle <name>` (and the shared repository's name, in
// whose own address alone the handle may stand, from the remote or `--repo <name>`); when neither gives one the run stops
// rather than skip that rule. A hit says file, line and rule, never what matched. Any hit fails the run; the folder is left for a look, and is not fit
// to share until a run passes. Places where the owner's handle must stand are listed for the owner to decide.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isMain } from './is-main.ts';
import {
  gitleaksHits,
  type Hit,
  handleFromRemote,
  isBinary,
  isInside,
  parseCatFileBatch,
  piiHits,
  repoFromRemote,
  safePath,
  scanNames,
  scanText,
  selectPaths,
} from './lib/exportChecks.ts';
import { findPii } from './pii-guard.ts';

export type ExportResult = {
  written: number;
  /** The handle the copy was checked for: said in the summary, so a wrong one (an upstream's) is seen. */
  handle: string;
  /** The repository whose own address was let through, said in the summary too; undefined when none was. */
  repoName: string | undefined;
  leftOut: string[];
  ignored: string[];
  hits: Hit[];
  notices: Hit[];
};

export type ExportOptions = {
  /** The owner's handle; read from the origin remote when not given. */
  handle?: string;
  /**
   * The name the shared repository has at GitHub, whose own address may name the handle; read from the origin
   * remote when not given. Give it when the shared repository is not called as this one is.
   */
  repoName?: string;
  /** The gitleaks command; `gitleaks` on the PATH by default. */
  gitleaks?: string;
  /** Put before gitleaks' own arguments: a test's stand-in is a script started with node. */
  gitleaksArgs?: string[];
};

class Refused extends Error {}

// What a hook or a shell may have set would point git at another repository than the one named. Read at each
// call, not once when this file is loaded: what is set later counts too.
function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY'])
    delete env[name];
  return env;
}

function git(repo: string, args: string[], input?: string): Buffer {
  const r = spawnSync('git', ['-C', repo, ...args], { input, maxBuffer: 1 << 30, env: gitEnv() });
  if (r.status !== 0)
    throw new Refused(`git ${args[0]} failed: ${r.stderr.toString().trim().split('\n')[0]}`);
  return r.stdout;
}

/** The nearest folder of `path` that exists, resolved, with the rest put back on. */
function resolvedTarget(path: string): string {
  let existing = resolve(path);
  const rest: string[] = [];
  while (!existsSync(existing)) {
    rest.unshift(existing.slice(dirname(existing).length + 1));
    const up = dirname(existing);
    if (up === existing) break;
    existing = up;
  }
  return join(realpathSync.native(existing), ...rest);
}

/**
 * The folders the target must stay out of: this checkout, the folder that holds the common .git (the main
 * checkout, when this one is a worktree) and every worktree of the repository.
 */
function repositoryFolders(repo: string): string[] {
  const top = realpathSync.native(git(repo, ['rev-parse', '--show-toplevel']).toString().trim());
  const common = realpathSync.native(
    resolve(top, git(repo, ['rev-parse', '--git-common-dir']).toString().trim()),
  );
  const worktrees = git(repo, ['worktree', 'list', '--porcelain', '-z'])
    .toString('utf8')
    .split('\0')
    .filter((field) => field.startsWith('worktree '))
    .map((field) => field.slice('worktree '.length))
    .filter((path) => existsSync(path))
    .map((path) => realpathSync.native(path));
  return [...new Set([top, common, dirname(common), ...worktrees])];
}

function checkTarget(repo: string, target: string): string {
  const where = resolvedTarget(target);
  for (const folder of repositoryFolders(repo))
    if (isInside(where, folder) || isInside(folder, where))
      throw new Refused(
        'The target is inside the repository or one of its worktrees (or holds one). Give a folder outside them.',
      );
  if (existsSync(where) && readdirSync(where).length > 0)
    throw new Refused('The target is not empty. Give a new or empty folder.');
  return where;
}

type Entry = { mode: string; type: string; sha: string; path: string };

function treeAtHead(repo: string): Entry[] {
  const out = git(repo, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD']).toString('utf8');
  return out
    .split('\0')
    .filter((line) => line !== '')
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode = '', type = '', sha = ''] = line.slice(0, tab).split(' ');
      return { mode, type, sha, path: line.slice(tab + 1) };
    });
}

/** Tracked paths .gitignore ignores. Only the repository's own .gitignore files count, not this computer's. */
function ignoredTracked(repo: string): Set<string> {
  const out = git(repo, ['ls-files', '-z', '--cached', '--ignored', '--exclude-per-directory=.gitignore']);
  return new Set(out.toString('utf8').split('\0').filter(Boolean));
}

/** Every blob in one `git cat-file --batch`, by sha. */
function blobs(repo: string, shas: string[]): Map<string, Buffer> {
  try {
    return parseCatFileBatch(git(repo, ['cat-file', '--batch'], `${shas.join('\n')}\n`));
  } catch (error) {
    throw new Refused(error instanceof Error ? error.message : String(error));
  }
}

function runGitleaks(command: string, before: string[], dir: string): Hit[] {
  const scratch = mkdtempSync(join(tmpdir(), 'anotacai-export-leaks-'));
  try {
    const report = join(scratch, 'report.json');
    const r = spawnSync(
      command,
      [
        ...before,
        'dir',
        dir,
        '--no-banner',
        '--redact',
        '--exit-code',
        '0',
        '--report-format',
        'json',
        '--report-path',
        report,
      ],
      { encoding: 'utf8', env: gitEnv() },
    );
    if (r.error || r.status !== 0)
      throw new Refused('gitleaks could not run (is it installed?): the copy is not checked, so it fails.');
    return gitleaksHits(readFileSync(report, 'utf8'), dir);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Writes the copy into `target` and checks it. Throws, with nothing written, when the target is refused. */
export function exportTree(repo: string, target: string, options: ExportOptions = {}): ExportResult {
  const dir = checkTarget(repo, target);
  let handle = options.handle;
  let repoName = options.repoName;
  if (handle === undefined || repoName === undefined) {
    const remote = spawnSync('git', ['-C', repo, 'remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      env: gitEnv(),
    });
    if (remote.status === 0) {
      handle ??= handleFromRemote(remote.stdout);
      repoName ??= repoFromRemote(remote.stdout);
    }
  }
  if (handle === undefined || handle.trim() === '')
    throw new Refused(
      "The owner's handle could not be read from the origin remote. Give it with --handle <name>: without it " +
        'the copy is not checked for it.',
    );
  const entries = treeAtHead(repo);
  const odd = entries.find((e) => e.type !== 'blob' || e.mode === '120000');
  if (odd) throw new Refused(`${odd.path} is a link or a submodule; the copy takes plain files only.`);
  const unsafe = entries.find((e) => !safePath(e.path));
  if (unsafe)
    throw new Refused(
      'A tracked path would land outside the target or in a .git folder; nothing was written.',
    );
  const byPath = new Map(entries.map((e) => [e.path, e]));
  const { kept, leftOut, ignored } = selectPaths(
    entries.map((e) => e.path),
    ignoredTracked(repo),
  );
  const content = blobs(
    repo,
    kept.map((p) => byPath.get(p)?.sha ?? ''),
  );
  mkdirSync(dir, { recursive: true });
  for (const path of kept) {
    const entry = byPath.get(path) as Entry;
    const file = resolve(dir, path);
    if (!isInside(file, dir) || file === dir) throw new Refused('A path would land outside the target.');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content.get(entry.sha) ?? Buffer.alloc(0));
    if (entry.mode === '100755') chmodSync(file, 0o755);
  }

  const paths = new Set(kept);
  const hits: Hit[] = [...scanNames(kept, { handle, repo: repoName, paths })];
  const notices: Hit[] = [];
  for (const path of kept) {
    const bytes = content.get((byPath.get(path) as Entry).sha) ?? Buffer.alloc(0);
    if (isBinary(bytes)) continue;
    const found = scanText(path, bytes.toString('utf8'), { handle, repo: repoName, paths });
    hits.push(...found.hits);
    notices.push(...found.notices);
  }
  const fixtures = join(dir, 'tests', 'fixtures');
  if (existsSync(fixtures)) hits.push(...piiHits(findPii(fixtures)));
  hits.push(...runGitleaks(options.gitleaks ?? 'gitleaks', options.gitleaksArgs ?? [], dir));
  const order = (a: Hit, b: Hit) =>
    a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule);
  return {
    written: kept.length,
    handle,
    repoName,
    leftOut,
    ignored,
    hits: hits.sort(order),
    notices: notices.sort(order),
  };
}

function main(): number {
  const args = process.argv.slice(2);
  let handle: string | undefined;
  let repoName: string | undefined;
  const at = args.indexOf('--handle');
  if (at >= 0) [, handle] = args.splice(at, 2);
  const atRepo = args.indexOf('--repo');
  if (atRepo >= 0) [, repoName] = args.splice(atRepo, 2);
  const [target, ...rest] = args;
  if (target === undefined || rest.length > 0 || (at >= 0 && !handle) || (atRepo >= 0 && !repoName)) {
    console.error(
      'usage: node scripts/public-export.ts [--handle <name>] [--repo <name>] <empty folder outside the checkout>',
    );
    return 2;
  }
  let result: ExportResult;
  try {
    result = exportTree(process.cwd(), target, { handle, repoName });
  } catch (error) {
    console.error(`public-export: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  console.log(
    `public-export: ${result.written} files written; left out ${result.leftOut.length} of the private docs ` +
      `and ${result.ignored.length} ignored`,
  );
  console.log(`public-export: checked for the handle ${result.handle} (give another with --handle <name>)`);
  console.log(
    result.repoName === undefined
      ? 'public-export: no repository name is known, so the handle may stand in no address (give one with --repo <name>)'
      : `public-export: the handle may stand only in the address github.com/${result.handle}/${result.repoName} ` +
          '(give another name with --repo <name>)',
  );
  for (const path of result.ignored) console.log(`  ignored, not written: ${path}`);
  for (const n of result.notices) console.log(`  for the owner to decide: ${n.file}:${n.line}: ${n.rule}`);
  for (const h of result.hits) console.error(`${h.file}:${h.line}: ${h.rule}`);
  if (result.hits.length > 0) {
    console.error(`public-export: ${result.hits.length} hit(s); the folder is not fit to share`);
    return 1;
  }
  console.log('public-export: clean');
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main();
