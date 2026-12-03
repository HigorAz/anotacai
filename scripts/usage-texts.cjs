// Electron's own Info.plist asks for the camera and Bluetooth, and electron-builder copies it into the app and
// its helpers. Anotaçaí uses neither, so the texts go before macOS can ever show them. mac.extendInfo cannot do
// this: it only reaches the app's plist, and a null there is written as <null/>, not removed. electron-builder
// runs afterPack before it sets the fuses and signs, so the signature covers the edited files.
const { readdirSync, statSync } = require('node:fs');
const { join } = require('node:path');

const UNUSED = [
  'NSCameraUsageDescription',
  'NSBluetoothAlwaysUsageDescription',
  'NSBluetoothPeripheralUsageDescription',
];

// What the app asks for, in electron-builder.yml (mac.extendInfo). A usage text that is in neither list is one
// a new Electron brought: the build stops, so that a person decides whether it goes or stays.
const USED = [
  'NSMicrophoneUsageDescription',
  'NSAudioCaptureUsageDescription',
  'NSCalendarsFullAccessUsageDescription',
];

/** The usage texts of a plist that are in neither list (a few of Apple's names go on after the word, as a dictionary of them does). */
function unknownUsageTexts(plist) {
  return Object.keys(plist).filter(
    (key) => key.includes('UsageDescription') && !USED.includes(key) && !UNUSED.includes(key),
  );
}

/** The plist without the texts for what the app does not use; every other key as it was. */
function withoutUnusedUsageTexts(plist) {
  return Object.fromEntries(Object.entries(plist).filter(([key]) => !UNUSED.includes(key)));
}

/** The Info.plist of the app and of every app inside its Frameworks folder (the helpers). */
function infoPlists(app) {
  const frameworks = join(app, 'Contents', 'Frameworks');
  const helpers = statSync(frameworks, { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(frameworks).filter((name) => name.endsWith('.app'))
    : [];
  return [app, ...helpers.map((name) => join(frameworks, name))]
    .map((bundle) => join(bundle, 'Contents', 'Info.plist'))
    .filter((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
}

async function afterPack({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== 'darwin') return;
  // The plist reader and writer electron-builder itself used for these files a moment before.
  const { parsePlistFile, savePlistFile } = require('app-builder-lib/out/util/plist.js');
  const app = join(appOutDir, `${packager.appInfo.productFilename}.app`);
  // Every file is read and checked before one is written: a build that stops has changed nothing.
  const files = [];
  for (const file of infoPlists(app)) {
    const plist = await parsePlistFile(file);
    const unknown = unknownUsageTexts(plist);
    if (unknown.length > 0)
      throw new Error(
        `usage-texts: ${unknown.join(', ')} in ${file.slice(appOutDir.length + 1)} is on neither list of scripts/usage-texts.cjs`,
      );
    files.push({ file, plist });
  }
  for (const { file, plist } of files) {
    const kept = withoutUnusedUsageTexts(plist);
    if (Object.keys(kept).length !== Object.keys(plist).length) await savePlistFile(file, kept);
  }
}

module.exports = afterPack;
module.exports.withoutUnusedUsageTexts = withoutUnusedUsageTexts;
module.exports.infoPlists = infoPlists;
module.exports.unknownUsageTexts = unknownUsageTexts;
module.exports.UNUSED = UNUSED;
module.exports.USED = USED;
