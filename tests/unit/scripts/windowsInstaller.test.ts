import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { distPlan } from '../../../scripts/dist.ts';

const builder = () => parse(readFileSync('electron-builder.yml', 'utf8'));
const NSH = 'scripts/installer.nsh';

test('the Windows build is an NSIS installer for this user only, unsigned', () => {
  const config = builder();
  expect(config.win.target).toBe('nsis');
  expect(config.nsis).toMatchObject({
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    include: NSH,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a macro of electron-builder, not of JavaScript
    artifactName: 'Anotacai-Setup-${version}.exe',
  });
  // Nothing that would sign it, here or for the installer.
  expect(JSON.stringify(config.win)).not.toMatch(/certificate|sign/i);
  expect(distPlan('win', { PATH: '/bin' }, 'win32').builder).toEqual(['--win', 'nsis', '--publish', 'never']);
});

test('the installer registers anotacai:// for this user as the app does itself, and the uninstaller removes it', () => {
  const nsh = readFileSync(NSH, 'utf8');
  const install = /!macro customInstall([\s\S]*?)!macroend/.exec(nsh)?.[1] ?? '';
  const uninstall = /!macro customUnInstall([\s\S]*?)!macroend/.exec(nsh)?.[1] ?? '';
  expect(install).toContain('WriteRegStr HKCU "Software\\Classes\\anotacai" "" "URL:anotacai"');
  expect(install).toContain('WriteRegStr HKCU "Software\\Classes\\anotacai" "URL Protocol" ""');
  // The same command line as app.setAsDefaultProtocolClient(SCHEME, process.execPath, ['--']) in urlScheme.ts:
  // after --, a link is never read as a switch of the app.
  expect(install).toContain(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a define of NSIS, not of JavaScript
    'WriteRegStr HKCU "Software\\Classes\\anotacai\\shell\\open\\command" "" \'"$INSTDIR\\${APP_EXECUTABLE_FILENAME}" "--" "%1"\'',
  );
  expect(readFileSync('src/main/urlScheme.ts', 'utf8')).toContain(
    "app.setAsDefaultProtocolClient(SCHEME, process.execPath, ['--'])",
  );
  expect(uninstall).toContain('DeleteRegKey HKCU "Software\\Classes\\anotacai"');
  // Only this user's keys: nothing needs an administrator.
  expect(nsh).not.toMatch(/HKLM|HKCR|SetShellVarContext all/);
  expect(builder().protocols).toEqual([{ name: 'Anotacai', schemes: ['anotacai'] }]);
});

test('CI builds no installer: an unsigned one is not handed out, it is built where it is used', () => {
  const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
  const steps = Object.values(ci.jobs).flatMap(
    (j) => (j as { steps: { run?: string; uses?: string }[] }).steps,
  );
  expect(steps.filter((s) => s.run?.includes('dist:'))).toEqual([]);
  expect(steps.filter((s) => s.uses?.startsWith('actions/upload-artifact'))).toEqual([]);
});
