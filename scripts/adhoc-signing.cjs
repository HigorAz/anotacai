// electron-builder looks for an identity called "-" in the keychain before it signs ad hoc, and can take a
// certificate with a dash in its name. This answers that lookup with "none" so the keychain is never read.
// electron-builder takes one beforePack hook, so the check for the helper runs from here too.
const macCodeSign = require('app-builder-lib/out/codeSign/macCodeSign.js');
const requireHelper = require('./helper-present.cjs');

module.exports = async (context) => {
  requireHelper(context);
  const { packager } = context;
  if (packager.platformSpecificBuildOptions.identity !== '-') return;
  // CSC_LINK is imported into a new keychain, and a keychain from CSC_KEYCHAIN is searched without looking at
  // the cached answer below.
  for (const name of ['CSC_LINK', 'CSC_KEYCHAIN']) {
    if (process.env[name] !== undefined) throw new Error(`adhoc-signing: unset ${name} for an ad hoc build`);
  }
  // The lookup caches its answer here. If an upgrade renames it, stop rather than read the keychain.
  if (macCodeSign.findIdentityRawResult === undefined)
    throw new Error('adhoc-signing: electron-builder changed');
  macCodeSign.findIdentityRawResult = Promise.resolve([]);
};
