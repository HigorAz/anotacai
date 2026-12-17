import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { DMG_NAME } from '../../../scripts/release-mac.ts';

// The workflow that makes the files people download. It is the only place in the repository that sees a secret
// (the certificate kept for downloads) and the only one with a token that can write, so what it may do is held
// here, line by line. tests/unit/scripts/ci-forks.test.ts holds ci.yml, and that there are these two and no more.
type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: object;
};
type Job = {
  'runs-on': string;
  if?: string;
  needs?: string | string[];
  environment?: unknown;
  permissions?: unknown;
  container?: unknown;
  services?: unknown;
  strategy?: unknown;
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
const WIN_NAME = 'Anotacai-Setup-win-x64.exe';

test('it runs for a version tag, or by hand, and for nothing a fork can start', () => {
  expect(Object.keys(release.on).sort()).toEqual(['push', 'workflow_dispatch']);
  // Tags only: a push to a branch never makes a release.
  expect(release.on.push).toEqual({ tags: ['v*'] });
  // No inputs: a run by hand cannot be told what to build or how.
  expect(release.on.workflow_dispatch ?? {}).toEqual({});
});

test('the token can only read, except in the one job that creates the draft release', () => {
  expect(release.permissions).toEqual({ contents: 'read' });
  for (const [name, job] of jobs) {
    if (name === 'publish')
      expect(job.permissions).toEqual({ contents: 'write', 'id-token': 'write', attestations: 'write' });
    else expect(job.permissions, name).toBeUndefined();
  }
});

test('every job runs on a machine of GitHub, named plainly, and in no image of someone else', () => {
  expect(jobs.map(([name]) => name).sort()).toEqual(['build-mac', 'build-win', 'publish', 'ref']);
  const machine: Record<string, string> = {
    ref: 'ubuntu-latest',
    'build-mac': 'macos-latest',
    'build-win': 'windows-latest',
    publish: 'ubuntu-latest',
  };
  for (const [name, job] of jobs) {
    expect(job['runs-on'], name).toBe(machine[name]);
    expect(job.strategy, name).toBeUndefined();
    expect(job.container, name).toBeUndefined();
    expect(job.services, name).toBeUndefined();
  }
});

test('nothing is built before the tag was checked, and a private copy of the repository builds nothing', () => {
  for (const [name, job] of jobs) {
    expect(job.if, name).toContain('!github.event.repository.private');
    if (name !== 'ref') expect([job.needs].flat(), name).toContain('ref');
  }
  const check = release.jobs.ref?.steps.map((s) => s.run ?? '').join('\n');
  expect(check).toContain('node scripts/release-check.ts ref');
});

test('the certificate is seen by the macOS build only, behind the environment that asks the owner first', () => {
  for (const [name, job] of jobs) {
    const body = JSON.stringify(job);
    if (name === 'build-mac') {
      expect(job.environment).toBe('release');
      expect(body).toContain('secrets.RELEASE_CERT_P12');
    } else {
      expect(job.environment, name).toBeUndefined();
      expect(body, name).not.toMatch(/secrets\./);
    }
  }
  // Two secrets, each named once, and no way to read them all.
  expect(text.match(/secrets\.\w+/g)?.sort()).toEqual([
    'secrets.RELEASE_CERT_P12',
    'secrets.RELEASE_CERT_PASSWORD',
  ]);
  expect(text).not.toMatch(/toJSON\(\s*secrets|secrets\s*\[|secrets:\s*inherit/i);
});

test('the token is given to one step only: the one that creates the draft', () => {
  const holders = jobs.flatMap(([name, job]) =>
    job.steps.filter((s) => JSON.stringify(s).includes('github.token')).map((s) => `${name}: ${s.run ?? ''}`),
  );
  expect(holders).toHaveLength(1);
  expect(holders[0]).toMatch(/^publish: [\s\S]*gh release create/);
  expect(text).not.toMatch(/secrets\.GITHUB_TOKEN/);
});

test('the release is created as a draft, for a tag only, after both files were built', () => {
  const publish = release.jobs.publish as Job;
  expect(publish.if).toContain("github.ref_type == 'tag'");
  expect([publish.needs].flat().sort()).toEqual(['build-mac', 'build-win', 'ref']);
  const create = publish.steps.find((s) => s.run?.includes('gh release create'))?.run ?? '';
  expect(create).toMatch(/gh release create [^\n]*--draft/);
  expect(create).toContain('--verify-tag');
  // Nothing in the workflow publishes, edits or deletes a release, or pushes anything.
  expect(text).not.toMatch(/gh release (?:edit|delete|upload)|--draft=false|git push|gh api/);
});

test('the files have the names the pages link to, and their checksums beside them', () => {
  expect(text).toContain(`dist/${DMG_NAME}`);
  expect(text).toContain(`dist/${WIN_NAME}`);
  const create = release.jobs.publish?.steps.find((s) => s.run?.includes('gh release create'))?.run ?? '';
  for (const file of [DMG_NAME, WIN_NAME, 'SHA256SUMS.txt']) expect(create).toContain(`release/${file}`);
  const attest = release.jobs.publish?.steps.find((s) =>
    s.uses?.startsWith('actions/attest-build-provenance@'),
  );
  expect(String(attest?.with?.['subject-path'])).toContain(`release/${DMG_NAME}`);
  expect(String(attest?.with?.['subject-path'])).toContain(`release/${WIN_NAME}`);
});

test('the macOS file is made by the release script, with the identity named and never ad hoc', () => {
  const steps = (release.jobs['build-mac'] as Job).steps;
  const build = steps.find((s) => s.run?.includes('npm run release:mac'));
  expect(build?.env).toEqual({ ANOTACAI_RELEASE_IDENTITY: 'Anotacai Release Signing' });
  expect(steps.map((s) => s.run ?? '').join('\n')).not.toMatch(/dist:mac|codesign|--sign/);
});

test('an action is one of GitHub’s own, named by its commit', () => {
  const used = jobs.flatMap(([, job]) => job.steps.flatMap((s) => (s.uses ? [s.uses] : [])));
  expect(used.length).toBeGreaterThan(0);
  for (const action of used) expect(action).toMatch(/^actions\/[\w.-]+@[0-9a-f]{40}$/);
});

test('no checkout leaves its token behind for the steps after it', () => {
  for (const [name, job] of jobs) {
    const checkouts = job.steps.filter((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkouts, name).toHaveLength(1);
    expect(checkouts[0]?.with?.['persist-credentials'], name).toBe(false);
  }
});

test('no script has a value of the run written into it: values come through the environment', () => {
  for (const [name, job] of jobs)
    for (const step of job.steps) expect(step.run ?? '', `${name}: ${step.name ?? ''}`).not.toContain('${{');
});

test('a second run for the same tag waits; it never cancels a release half made', () => {
  const { concurrency } = parse(text) as { concurrency?: { 'cancel-in-progress'?: boolean } };
  expect(concurrency?.['cancel-in-progress']).toBe(false);
});

test('the certificate the owner makes once has the name the workflow signs with, and is never made twice', () => {
  const script = readFileSync('scripts/release-cert.sh', 'utf8');
  const build = (release.jobs['build-mac'] as Job).steps.find((s) => s.run?.includes('npm run release:mac'));
  const name = ((build?.env ?? {}) as Record<string, string>).ANOTACAI_RELEASE_IDENTITY;
  expect(name).toBeDefined();
  expect(script).toContain(`name="${name}"`);
  // A second certificate would make macOS ask everyone for their permissions again.
  expect(script).toMatch(/if \[ -e "\$dir" \]; then[\s\S]*?exit 1/);
  // The system's own openssl, whose .p12 the keychain reads; and nothing is sent anywhere from here.
  expect(script).not.toMatch(/(?<!\/usr\/bin\/)openssl /);
  expect(script).not.toMatch(/\bgh \w+ set\b[^\n]*\|\s*sh|curl|https?:/);
});
