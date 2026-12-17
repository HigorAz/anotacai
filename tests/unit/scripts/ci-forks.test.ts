import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

// A self-hosted runner runs whatever a job gives it, on the computer it lives on. A pull request from a fork
// brings its own copy of the workflow, which no line of ours can stop, so the repository has no such runner and
// the workflow never asks for one: every job runs on a machine of GitHub's, made for that run and thrown away.
// SECURITY.md says what the repository's settings must add (approval before any outside contributor's run).
// What no test can hold: a fork's own copy of this file and of the workflow can say anything, so a green run on a
// pull request that touches .github/ or this file proves nothing by itself.
type Step = { uses?: string; run?: string };
type Job = {
  'runs-on': string | string[];
  if?: string;
  strategy?: { matrix?: Record<string, unknown> };
  permissions?: unknown;
  container?: unknown;
  services?: unknown;
  steps: Step[];
};
const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
  on: object;
  permissions: unknown;
  jobs: Record<string, Job>;
};

// An expression of the workflow, as the file writes it: a dollar sign and two pairs of braces.
const expression = (inner: string) => `$\{{ ${inner} }}`;

const HOSTED = new Set(['ubuntu-latest', 'macos-latest', 'windows-latest']);

/** The machines a job can land on: its `runs-on` as written, or every value of the matrix entry it names. */
function machines(job: Job): string[] {
  return [job['runs-on']].flat().flatMap((label) => {
    const m = /^\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}$/.exec(label);
    if (!m) return [label];
    const matrix = job.strategy?.matrix ?? {};
    const values = matrix[m[1] as string];
    // A matrix entry that is not a plain list (an expression) could name anything, and so could an `include`,
    // which adds combinations beside the lists; `exclude` is refused with it, to keep the matrix plain.
    if ('include' in matrix || 'exclude' in matrix) return ['(a matrix with include or exclude)'];
    return Array.isArray(values) && values.length > 0 ? values.map(String) : ['(not a plain list)'];
  });
}

test('every job runs on a machine of GitHub, never on a self-hosted runner', () => {
  expect(Object.keys(ci.jobs).length).toBeGreaterThan(0);
  for (const [name, job] of Object.entries(ci.jobs))
    for (const machine of machines(job)) expect(HOSTED.has(machine), `${name}: ${machine}`).toBe(true);
});

test('a runner named through a matrix is read too', () => {
  const job = (os: unknown): Job => ({
    'runs-on': expression('matrix.os'),
    strategy: { matrix: { os } },
    steps: [],
  });
  expect(machines(job(['ubuntu-latest', 'self-hosted']))).toEqual(['ubuntu-latest', 'self-hosted']);
  expect(machines(job(expression('fromJSON(inputs.os)')))).toEqual(['(not a plain list)']);
  expect(machines({ 'runs-on': ['self-hosted', 'Windows'], steps: [] })).toEqual(['self-hosted', 'Windows']);
  const included: Job = {
    'runs-on': expression('matrix.os'),
    strategy: { matrix: { os: ['ubuntu-latest'], include: [{ os: 'self-hosted' }] } },
    steps: [],
  };
  expect(machines(included)).toEqual(['(a matrix with include or exclude)']);
});

test('there are two workflows and no more: this one, and the one that makes the downloads', () => {
  // release.yml never runs for a pull request, and tests/unit/scripts/release-workflow.test.ts holds what it
  // may do. A third file would be held by nothing.
  expect(readdirSync('.github/workflows').sort()).toEqual(['ci.yml', 'release.yml']);
});

test('no job widens the token, and no job runs its steps in an image of someone else', () => {
  for (const [name, job] of Object.entries(ci.jobs)) {
    expect(job.permissions, `${name}: permissions`).toBeUndefined();
    expect(job.container, `${name}: container`).toBeUndefined();
    expect(job.services, `${name}: services`).toBeUndefined();
  }
});

test('no trigger runs the base workflow with its rights for a fork', () => {
  expect(Object.keys(ci.on).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch']);
  expect(ci.permissions).toEqual({ contents: 'read' });
});

test('every job is skipped while the repository is private', () => {
  for (const [name, job] of Object.entries(ci.jobs))
    expect(job.if, name).toBe(expression('!github.event.repository.private'));
});

test('an action is named by its commit, never by a tag that can be moved', () => {
  const used = Object.values(ci.jobs).flatMap((job) => job.steps.flatMap((s) => (s.uses ? [s.uses] : [])));
  expect(used.length).toBeGreaterThan(0);
  for (const action of used) expect(action).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
});

test('the checkout never leaves its token behind for the steps after it', () => {
  for (const job of Object.values(ci.jobs)) {
    const checkouts = (job.steps as (Step & { with?: Record<string, unknown> })[]).filter((s) =>
      s.uses?.startsWith('actions/checkout@'),
    );
    expect(checkouts).toHaveLength(1);
    expect(checkouts[0]?.with?.['persist-credentials']).toBe(false);
  }
});
