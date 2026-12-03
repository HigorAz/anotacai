import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const afterPack = require('../../../scripts/usage-texts.cjs');
const { withoutUnusedUsageTexts, unknownUsageTexts, USED, UNUSED } = afterPack;
const { build, parse } = require('plist');

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// The usage texts as electron-builder left them in the app of `npm run dist:mac` on 2026-11-27 (Electron 45.4.1),
// read with plutil before this hook existed, and the app's own keys from electron-builder.yml.
const ELECTRON = {
  NSBluetoothAlwaysUsageDescription: 'This app needs access to Bluetooth',
  NSBluetoothPeripheralUsageDescription: 'This app needs access to Bluetooth',
  NSCameraUsageDescription: 'This app needs access to the camera',
};
const APP = {
  CFBundleDisplayName: 'Anotaçaí',
  CFBundleIdentifier: 'app.anotacai.desktop',
  LSUIElement: true,
  NSAudioCaptureUsageDescription:
    'Anotaçaí records the other side of the call while you are recording a meeting. Audio stays on this computer.',
  NSCalendarsFullAccessUsageDescription: 'Anotaçaí reads your calendar to show your next meeting.',
  NSMicrophoneUsageDescription:
    'Anotaçaí records your microphone while you are recording a meeting. Audio stays on this computer.',
  ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash: '00ff' } },
};

test('the camera and Bluetooth texts go, the microphone, audio and every other key stay as they were', () => {
  const plist = { ...APP, ...ELECTRON };
  const before = structuredClone(plist);
  expect(withoutUnusedUsageTexts(plist)).toEqual(APP);
  expect(plist).toEqual(before); // the given one is not changed
});

test('a plist without those texts comes back equal', () => {
  expect(withoutUnusedUsageTexts(APP)).toEqual(APP);
});

// A bundle laid out as electron-builder leaves it before signing: the app and its helpers in Frameworks.
function bundle(): string {
  const out = mkdtempSync(join(tmpdir(), 'anotacai-usage-'));
  made.push(out);
  const app = join(out, 'Anotacai.app');
  for (const at of [
    app,
    join(app, 'Contents/Frameworks/Anotacai Helper.app'),
    join(app, 'Contents/Frameworks/Anotacai Helper (Renderer).app'),
  ]) {
    mkdirSync(join(at, 'Contents'), { recursive: true });
    writeFileSync(join(at, 'Contents/Info.plist'), build({ CFBundleExecutable: 'x', ...ELECTRON }));
  }
  return out;
}
const read = (file: string) => parse(readFileSync(file, 'utf8'));

test('the hook takes the texts out of the app and of every helper on macOS', async () => {
  const out = bundle();
  await afterPack({
    electronPlatformName: 'darwin',
    appOutDir: out,
    packager: { appInfo: { productFilename: 'Anotacai' } },
  });
  for (const at of [
    '',
    'Contents/Frameworks/Anotacai Helper.app/',
    'Contents/Frameworks/Anotacai Helper (Renderer).app/',
  ])
    expect(read(join(out, 'Anotacai.app', at, 'Contents/Info.plist')), at).toEqual({
      CFBundleExecutable: 'x',
    });
});

test('the hook leaves a Windows build alone', async () => {
  const out = bundle();
  await afterPack({
    electronPlatformName: 'win32',
    appOutDir: out,
    packager: { appInfo: { productFilename: 'Anotacai' } },
  });
  expect(read(join(out, 'Anotacai.app/Contents/Info.plist'))).toEqual({
    CFBundleExecutable: 'x',
    ...ELECTRON,
  });
});

test('the texts the app keeps are the ones the build file asks for, and none of them is also taken out', () => {
  const asked = [...readFileSync('electron-builder.yml', 'utf8').matchAll(/^ +(\w+UsageDescription):/gm)].map(
    (m) => m[1],
  );
  expect(asked.length).toBeGreaterThan(0);
  expect([...USED].sort()).toEqual([...asked].sort());
  expect(USED.filter((key: string) => UNUSED.includes(key))).toEqual([]);
});

test('a usage text on neither list is named, and the known ones and the other keys are not', () => {
  expect(unknownUsageTexts({ ...APP, ...ELECTRON })).toEqual([]);
  expect(
    unknownUsageTexts({
      ...APP,
      ...ELECTRON,
      NSLocationUsageDescription: 'x',
      NSFocusStatusUsageDescription: 'y',
      NSLocationTemporaryUsageDescriptionDictionary: { why: 'z' },
    }),
  ).toEqual([
    'NSLocationUsageDescription',
    'NSFocusStatusUsageDescription',
    'NSLocationTemporaryUsageDescriptionDictionary',
  ]);
});

test('the hook stops the build on a usage text that a new Electron brought, naming it and its file, and writes nothing', async () => {
  const out = bundle();
  const helper = join(
    out,
    'Anotacai.app/Contents/Frameworks/Anotacai Helper (Renderer).app/Contents/Info.plist',
  );
  writeFileSync(helper, build({ CFBundleExecutable: 'x', ...ELECTRON, NSLocationUsageDescription: 'new' }));
  const app = join(out, 'Anotacai.app/Contents/Frameworks/Anotacai Helper.app/Contents/Info.plist');
  const before = readFileSync(helper, 'utf8');
  await expect(
    afterPack({
      electronPlatformName: 'darwin',
      appOutDir: out,
      packager: { appInfo: { productFilename: 'Anotacai' } },
    }),
  ).rejects.toThrow(
    // The file is named as this system writes paths; the hook itself only ever works on a Mac.
    `usage-texts: NSLocationUsageDescription in ${join(
      'Anotacai.app/Contents/Frameworks',
      'Anotacai Helper (Renderer).app/Contents/Info.plist',
    )} is on neither list`,
  );
  expect(readFileSync(helper, 'utf8')).toBe(before);
  expect(read(app)).toEqual({ CFBundleExecutable: 'x', ...ELECTRON });
  // The app itself comes first and is clean: it is not written either.
  expect(read(join(out, 'Anotacai.app/Contents/Info.plist'))).toEqual({
    CFBundleExecutable: 'x',
    ...ELECTRON,
  });
});

test('the build runs the hook after packing, which is before it signs', () => {
  expect(readFileSync('electron-builder.yml', 'utf8')).toMatch(/^afterPack: \.\/scripts\/usage-texts\.cjs$/m);
});
