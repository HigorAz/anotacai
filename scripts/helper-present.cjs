// electron-builder only warns when an extra resource is missing, and an app without the helper has no calendar.
const { statSync } = require('node:fs');
const { join } = require('node:path');

module.exports = ({ electronPlatformName, packager }) => {
  if (electronPlatformName !== 'darwin') return;
  const helper = join(packager.projectDir, 'helper', 'bin', 'anotacai-helper');
  if (!statSync(helper, { throwIfNoEntry: false })?.isFile())
    throw new Error('helper-present: run "npm run build:helper" before packing for macOS');
};
