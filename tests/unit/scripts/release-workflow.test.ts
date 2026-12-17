import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { DMG_NAME } from '../../../scripts/release-mac.ts';

// The workflow that makes the files people download. It is the only place in the repository that sees a secret
// (the certificate kept for downloads) and the only one with a token that can write, so what it may do is held
// here, line by line. tests/unit/scripts/ci-forks.test.ts holds ci.yml, and that there are these two and no more.
//
// Much is held by saying exactly what is there (the keys of a job, the text of a script) and not by a list of
// what is forbidden: a list of forbidden things is passed by whatever it did not think of. To change the
// workflow, change it here too, on purpose.
type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  shell?: string;
  'working-directory'?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
};
type Job = {
  name: string;
  'runs-on': string;
  if: string;
  needs?: string | string[];
  environment?: unknown;
  permissions?: unknown;
  'timeout-minutes': number;
  steps: Step[];
};
const FILE = '.github/workflows/release.yml';
const text = readFileSync(FILE, 'utf8');
const release = parse(text) as {
  on: Record<string, unknown>;
  permissions: unknown;
  jobs: Record<string, Job>;
};
const jobs = Object.entries(release.jobs);
const job = (name: string) => release.jobs[name] as Job;
const WIN_NAME = 'Anotacai-Setup-win-x64.exe';
const expression = (inner: string) => `$\{{ ${inner} }}`;
const PUBLIC = expression('!github.event.repository.private');
const runs = (name: string) => job(name).steps.flatMap((s) => (s.run === undefined ? [] : [s.run.trim()]));
const actions = (name: string) =>
  job(name).steps.flatMap((s) => (s.uses === undefined ? [] : [s.uses.replace(/@.*/, '')]));

test('it runs for a version tag, or by hand, and for nothing a fork can start', () => {
  expect(Object.keys(release.on).sort()).toEqual(['push', 'workflow_dispatch']);
  // Tags only: a push to a branch never makes a release.
  expect(release.on.push).toEqual({ tags: ['v*'] });
  // No inputs: a run by hand cannot be told what to build or how.
  expect(release.on.workflow_dispatch ?? {}).toEqual({});
});

test('the workflow sets nothing for every job at once but a token that can only read', () => {
  // No `env` and no `defaults` up here: either would reach the job that holds the certificate.
  expect(Object.keys(parse(text)).sort()).toEqual(['concurrency', 'jobs', 'name', 'on', 'permissions']);
  expect(release.permissions).toEqual({ contents: 'read' });
});

test('a job has the keys named here and no other: no env of its own, no way to go on after a failure', () => {
  const usual = ['if', 'name', 'needs', 'runs-on', 'steps', 'timeout-minutes'];
  const keys: Record<string, string[]> = {
    ref: usual.filter((k) => k !== 'needs'),
    'build-mac': usual,
    'sign-mac': [...usual, 'environment'].sort(),
    'build-win': usual,
    publish: [...usual, 'permissions'].sort(),
  };
  expect(jobs.map(([name]) => name).sort()).toEqual(Object.keys(keys).sort());
  for (const [name, body] of jobs) expect(Object.keys(body).sort(), name).toEqual(keys[name]);
  const stepKeys = new Set(['name', 'uses', 'with', 'run', 'env', 'if', 'shell', 'working-directory']);
  for (const [name, body] of jobs)
    for (const step of body.steps)
      for (const key of Object.keys(step)) expect(stepKeys.has(key), `${name}: ${key}`).toBe(true);
});

test('every job runs on a machine of GitHub, named plainly', () => {
  expect(Object.fromEntries(jobs.map(([name, body]) => [name, body['runs-on']]))).toEqual({
    ref: 'ubuntu-latest',
    'build-mac': 'macos-latest',
    'sign-mac': 'macos-latest',
    'build-win': 'windows-latest',
    publish: 'ubuntu-latest',
  });
});

test('nothing is built before the tag was checked, and nothing runs after a job before it failed', () => {
  expect(Object.fromEntries(jobs.map(([name, body]) => [name, [body.needs ?? []].flat().sort()]))).toEqual({
    ref: [],
    'build-mac': ['ref'],
    'sign-mac': ['build-mac', 'ref'],
    'build-win': ['ref'],
    publish: ['build-win', 'ref', 'sign-mac'],
  });
  expect(runs('ref')).toEqual(['node scripts/release-check.ts ref']);
  // No always(), no failure(): a job whose `if` names neither runs only when all it needs went well. And a
  // private copy of the repository builds nothing.
  for (const [name, body] of jobs) if (name !== 'publish') expect(body.if, name).toBe(PUBLIC);
});

test('the token can write in one job only, which runs for a pushed tag and never for a rehearsal', () => {
  for (const [name, body] of jobs) {
    if (name === 'publish')
      expect(body.permissions).toEqual({ contents: 'write', 'id-token': 'write', attestations: 'write' });
    else expect(body.permissions, name).toBeUndefined();
  }
  expect(job('publish').if).toBe(
    expression("!github.event.repository.private && github.event_name == 'push' && github.ref_type == 'tag'"),
  );
});

test('the certificate is seen by one job, behind the environment that asks the owner first', () => {
  for (const [name, body] of jobs) {
    if (name === 'sign-mac') expect(body.environment).toBe('release');
    else expect(body.environment, name).toBeUndefined();
  }
  // Every `env` there is, by job and step: two secrets in one step, the name of the identity in the next, the
  // token in the step that creates the draft, and nothing anywhere else.
  const envs = jobs.flatMap(([name, body]) =>
    body.steps.flatMap((s) => (s.env === undefined ? [] : [[name, s.run?.trim().split('\n')[0], s.env]])),
  );
  expect(envs).toEqual([
    [
      'sign-mac',
      'scripts/release-keychain.sh add',
      {
        RELEASE_CERT_P12: expression('secrets.RELEASE_CERT_P12'),
        RELEASE_CERT_PASSWORD: expression('secrets.RELEASE_CERT_PASSWORD'),
      },
    ],
    ['sign-mac', 'node scripts/release-mac.ts', { ANOTACAI_RELEASE_IDENTITY: 'Anotacai Release Signing' }],
    ['publish', 'set -euo pipefail', { GH_TOKEN: expression('github.token') }],
  ]);
  // Each named once in the whole file, and no way to read them all.
  expect(text.match(/secrets\.\w+/g)?.sort()).toEqual([
    'secrets.RELEASE_CERT_P12',
    'secrets.RELEASE_CERT_PASSWORD',
  ]);
  expect(text.match(/github\.token/g)).toHaveLength(1);
  expect(text).not.toMatch(/toJSON\(\s*secrets|secrets\s*\[|secrets:\s*inherit|secrets\.GITHUB_TOKEN/i);
});

test('the job that holds the certificate installs nothing and builds nothing: it signs what the job before built', () => {
  expect(actions('sign-mac')).toEqual([
    'actions/checkout',
    'actions/setup-node',
    'actions/download-artifact',
    'actions/upload-artifact',
  ]);
  // In this order: the app is unpacked, the certificate comes, the script signs, the certificate goes.
  expect(runs('sign-mac')).toEqual([
    [
      'set -euo pipefail',
      'mkdir -p dist/mac-arm64',
      'tar -C dist/mac-arm64 -xf dist/Anotacai.app.tar',
      'rm dist/Anotacai.app.tar',
    ].join('\n'),
    'scripts/release-keychain.sh add',
    'node scripts/release-mac.ts',
    'scripts/release-keychain.sh remove',
  ]);
  // The keychain goes however the signing ended, and that is the only `if` on any step.
  const conditional = jobs.flatMap(([name, body]) =>
    body.steps.flatMap((s) => (s.if === undefined ? [] : [[name, s.run?.trim(), s.if]])),
  );
  expect(conditional).toEqual([['sign-mac', 'scripts/release-keychain.sh remove', expression('always()')]]);
  // It takes the app from the build of this run, by name, and gives back the image alone.
  const steps = job('sign-mac').steps;
  expect(steps.find((s) => s.uses?.startsWith('actions/download-artifact@'))?.with).toEqual({
    name: 'mac-app',
    path: 'dist',
  });
});

test('a step runs in the shell and the folder of the runner, but for the two named here', () => {
  // A shell can be any command, and a folder can be the app that was downloaded: either would put other
  // code where the certificate or the token is.
  const set = (key: 'shell' | 'working-directory') =>
    jobs.flatMap(([name, body]) => body.steps.flatMap((s) => (s[key] === undefined ? [] : [[name, s[key]]])));
  expect(set('shell')).toEqual([['build-win', 'bash']]);
  expect(set('working-directory')).toEqual([['publish', 'release']]);
});

test('a job hands on one file, by name, and a run without it fails', () => {
  const handed = jobs.flatMap(([name, body]) =>
    body.steps.flatMap((s) => (s.uses?.startsWith('actions/upload-artifact@') ? [[name, s.with]] : [])),
  );
  // Seven days each: the job that signs waits for the owner, who may come the next day.
  const one = (name: string, path: string) => ({
    name,
    path,
    'if-no-files-found': 'error',
    'retention-days': 7,
  });
  expect(handed).toEqual([
    ['build-mac', one('mac-app', 'dist/Anotacai.app.tar')],
    ['sign-mac', one('mac', `dist/${DMG_NAME}`)],
    ['build-win', one('win', `dist/${WIN_NAME}`)],
  ]);
});

test('the builds run the usual commands, with no certificate and no cache shared with other runs', () => {
  expect(runs('build-mac')).toEqual([
    'npm ci',
    'npm run dist:mac',
    'tar -C dist/mac-arm64 -cf dist/Anotacai.app.tar Anotacai.app',
  ]);
  // One installer, or the job fails: a list of tests joined by && would not stop the script. The whole
  // script is here, so nothing else can put a file under the name people download.
  expect(runs('build-win')).toEqual([
    'npm ci',
    'npm run dist:win',
    [
      'set -euo pipefail',
      'built=(dist/Anotacai-Setup-[0-9]*.exe)',
      `if [ "\${#built[@]}" -ne 1 ] || [ ! -f "\${built[0]}" ]; then`,
      `  echo "expected one installer in dist, found: \${built[*]}" >&2`,
      '  exit 1',
      'fi',
      `cp "\${built[0]}" dist/${WIN_NAME}`,
    ].join('\n'),
  ]);
  // No cache, asked for or switched on by setup-node itself from what package.json says.
  for (const [name, body] of jobs) {
    const nodes = body.steps.filter((s) => s.uses?.startsWith('actions/setup-node@'));
    expect(nodes, name).toHaveLength(1);
    expect(nodes[0]?.with, name).toEqual({ 'node-version': 26, 'package-manager-cache': false });
  }
});

test('the draft holds the two files and their checksums, and nothing else the run made', () => {
  expect(actions('publish')).toEqual([
    'actions/checkout',
    'actions/setup-node',
    'actions/download-artifact',
    'actions/download-artifact',
    'actions/attest-build-provenance',
  ]);
  // By name: the unsigned app of the build job is never taken.
  const taken = job('publish')
    .steps.filter((s) => s.uses?.startsWith('actions/download-artifact@'))
    .map((s) => s.with);
  expect(taken).toEqual([
    { name: 'mac', path: 'release' },
    { name: 'win', path: 'release' },
  ]);
  const attest = job('publish').steps.find((s) => s.uses?.startsWith('actions/attest-build-provenance@'));
  expect(attest?.with).toEqual({ 'subject-path': `release/${DMG_NAME}\nrelease/${WIN_NAME}\n` });
  // The two scripts of the job, whole: a second `gh` line, or one without --draft, is a change to this test.
  expect(runs('publish')).toEqual([
    `sha256sum ${DMG_NAME} ${WIN_NAME} > SHA256SUMS.txt`,
    [
      'set -euo pipefail',
      'node scripts/release-check.ts notes > "$RUNNER_TEMP/notes.md"',
      `gh release create "$GITHUB_REF_NAME" --draft --verify-tag --title "Anotaçaí \${GITHUB_REF_NAME#v}" --notes-file "$RUNNER_TEMP/notes.md" release/${DMG_NAME} release/${WIN_NAME} release/SHA256SUMS.txt`,
    ].join('\n'),
  ]);
});

test('an action is one of five of GitHub’s own, named by its commit', () => {
  const allowed = new Set([
    'actions/checkout',
    'actions/setup-node',
    'actions/upload-artifact',
    'actions/download-artifact',
    'actions/attest-build-provenance',
  ]);
  const used = jobs.flatMap(([, body]) => body.steps.flatMap((s) => (s.uses ? [s.uses] : [])));
  expect(used.length).toBeGreaterThan(0);
  for (const action of used) {
    expect(action).toMatch(/^actions\/[\w.-]+@[0-9a-f]{40}$/);
    expect(allowed.has(action.replace(/@.*/, '')), action).toBe(true);
  }
});

test('every job checks out the commit of the run, once, and leaves no token behind for the steps after it', () => {
  for (const [name, body] of jobs) {
    const checkouts = body.steps.filter((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkouts, name).toHaveLength(1);
    // No `ref` and no `repository`: what is checked is what is built and what is signed.
    expect(checkouts[0]?.with, name).toEqual(
      name === 'ref' ? { 'fetch-depth': 0, 'persist-credentials': false } : { 'persist-credentials': false },
    );
    expect(body.steps[0], name).toBe(checkouts[0]);
  }
});

test('no script has a value of the run written into it: values come through the environment', () => {
  for (const [name, body] of jobs)
    for (const step of body.steps) expect(step.run ?? '', `${name}: ${step.name ?? ''}`).not.toContain('${{');
});

test('a second run for the same tag waits; it never cancels a release half made', () => {
  const { concurrency } = parse(text) as { concurrency?: { 'cancel-in-progress'?: boolean } };
  expect(concurrency?.['cancel-in-progress']).toBe(false);
});

test('the certificate the owner makes once has the name the workflow signs with, and is never made twice', () => {
  const script = readFileSync('scripts/release-cert.sh', 'utf8');
  expect(script).toContain('name="Anotacai Release Signing"');
  // A second certificate would make macOS ask everyone for their permissions again.
  expect(script).toMatch(/if \[ -e "\$dir" \]; then[\s\S]*?exit 1/);
  // The system's own openssl, whose .p12 the keychain reads; and nothing is sent anywhere from here.
  expect(script).not.toMatch(/(?<!\/usr\/bin\/)openssl /);
  expect(script).not.toMatch(/curl|https?:/);
});

test('the keychain script calls the system’s own tools by their full path, and never shows what it runs', () => {
  const script = readFileSync('scripts/release-keychain.sh', 'utf8');
  const code = script
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  // A folder put in front of PATH by an earlier step would otherwise stand in for them.
  expect(code).not.toMatch(/(?<![\w/])(?:security|base64|openssl) /);
  expect(code).toContain('/usr/bin/security import');
  // The key can sign while the run lasts and cannot be copied out of the keychain.
  expect(code).toMatch(/\/usr\/bin\/security import [^\n]* -x /);
  expect(code).not.toMatch(/set -[a-z]*x|\becho [^\n]*\$(?:RELEASE_CERT|password)/);
  // And it sends nothing anywhere.
  expect(code).not.toMatch(/curl|wget|\bnc\b|https?:|\/dev\/tcp/);
});
