// The test build: the app that ships, from its own code folder into its own folder, under its own identity.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { parse } = require('yaml');

const shipped = parse(readFileSync(join(__dirname, '../electron-builder.yml'), 'utf8'));

module.exports = {
  ...shipped,
  // Playwright drives the app through the inspector. Every other fuse is the one that ships.
  electronFuses: { ...shipped.electronFuses, enableNodeCliInspectArguments: true },
  appId: 'app.anotacai.desktop.e2e',
  directories: { output: 'dist-e2e' },
  files: ['out-e2e/**', 'package.json'],
  extraMetadata: { main: 'out-e2e/main/index.js' },
};
