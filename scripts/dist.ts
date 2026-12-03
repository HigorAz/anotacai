import { spawnSync } from 'node:child_process';
import { buildCommit } from './build-commit.ts';
import { isMain } from './is-main.ts';

const SWITCH = 'ANOTACAI_BUILD_E2E';

export type DistPlan = { env: NodeJS.ProcessEnv; builder: string[] };

/**
 * What each kind of build is made of. A clean build never sees the switch, even when the shell has it set. The
 * macOS app carries `commit` in its Info.plist as AnotacaiCommit, which scripts/install-mac.ts reads back.
 */
export function distPlan(target: string, env: NodeJS.ProcessEnv, platform: string, commit = ''): DistPlan {
  // Windows reads variable names without case.
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => k.toUpperCase() !== SWITCH));
  const publish = ['--publish', 'never'];
  if (target === 'mac')
    return {
      env: clean,
      builder: ['--mac', 'dir', ...publish, `--config.mac.extendInfo.AnotacaiCommit=${commit}`],
    };
  if (target === 'win') return { env: clean, builder: ['--win', 'nsis', ...publish] };
  if (target === 'e2e')
    return {
      env: { ...clean, [SWITCH]: '1' },
      builder: [
        platform === 'win32' ? '--win' : '--mac',
        'dir',
        '--config',
        'scripts/e2e-builder.cjs',
        ...publish,
      ],
    };
  throw new Error('usage: dist.ts mac|win|e2e');
}

if (isMain(import.meta.url)) {
  // The same function the build of the app's code uses for the commit Settings shows.
  const { env, builder } = distPlan(process.argv[2] ?? '', process.env, process.platform, buildCommit());
  const steps = [
    ['node_modules/electron-vite/bin/electron-vite.js', 'build'],
    ['node_modules/electron-builder/cli.js', ...builder],
  ];
  for (const step of steps) {
    const { status } = spawnSync(process.execPath, step, { env, stdio: 'inherit' });
    if (status !== 0) process.exit(status ?? 1);
  }
}
