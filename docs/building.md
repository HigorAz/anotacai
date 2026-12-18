# Building, signing and installing

Most people do not need this page: there is a download, and [install.md](install.md) says how to install it.
This page is the whole way from a clone to an installed app, for building it yourself. What the app then does
is in [guide.md](guide.md).

## What you need

- Node 24 or newer (the checks run on the version in [.nvmrc](../.nvmrc)).
- **macOS:** macOS 14.2 or newer and the Xcode command line tools (`xcode-select --install`) for the small
  Swift helper. It is built and used on Apple silicon.
- **Windows:** it is built and tried on Windows 11, 64 bit.

## A quick look (macOS)

```sh
npm ci
npm run dist:mac
open dist/mac-arm64/Anotacai.app     # dist/mac/ on an Intel Mac
```

This is an ad hoc build: signed for this computer only, with no certificate. Permissions granted to an ad hoc
build do not survive the next build. macOS will ask for
the microphone, system audio and the calendar again after each such build. To keep them, install it with a
certificate of your own, below.

## Install on macOS

You need macOS 14.2 or newer, Node 24, the Xcode command line tools (for the Swift helper) and a
self-signed code signing certificate in your login keychain. The certificate is what lets macOS keep your
permissions from one build to the next: macOS checks the app's identifier and certificate, not the build.

1. Tell the install which certificate to use, by its name (never the key). Either put the name on the first
   line of `~/.config/anotacai/signing-identity`, or set `ANOTACAI_SIGN_IDENTITY` for one run.
2. In a clean checkout: `npm ci`, then `npm run install:mac`.

The install:

- refuses in a plain sentence when no name is set or the keychain does not have it. It never falls back to
  ad hoc signing;
- builds the app the usual way (`npm run dist:mac`), signs every binary in it with your certificate, with
  the hardened runtime and the entitlements in [scripts/install-entitlements.plist](../scripts/install-entitlements.plist)
  (code generation for Electron, libraries signed by others, the microphone and the calendar),
  and checks the signature and its designated requirement (identifier plus this certificate);
- asks before it replaces an installed Anotaçaí that is signed another way, since macOS will then ask for the
  calendar, the microphone and system audio once more;
- refuses while Anotaçaí is recording, asks before it quits a running Anotaçaí, and never kills it. The quit
  goes to Anotaçaí as an Apple Event, so macOS may ask once whether your terminal may control Anotaçaí;
- copies the app next to `/Applications/Anotacai.app`, checks the copy, then swaps it in. If anything fails,
  the installed app stays as it was;
- prints the commit, read back from the `AnotacaiCommit` key of the built app's Info.plist. Settings, About
  shows the same commit, and the menu shows its first seven characters.

`/Applications` must be writable for your user. If it is not, the copy fails and nothing changes.

## Build and sign it yourself

Nothing in the repository is tied to one person's signing identity. What you choose for your own build:

- **The certificate.** Make a self-signed code signing certificate in your login keychain (Keychain Access,
  Certificate Assistant, Create a Certificate, type Code Signing) and give its name to `npm run install:mac`
  as in Install on macOS above: `ANOTACAI_SIGN_IDENTITY` or `~/.config/anotacai/signing-identity`. The name is read,
  never stored in the repository, and the key never leaves the keychain.
- **Plain builds** (`npm run dist:mac`, `npm run dist:e2e`) sign ad hoc and never read the keychain
  ([scripts/adhoc-signing.cjs](../scripts/adhoc-signing.cjs)). A `CSC_LINK` or `CSC_KEYCHAIN` in the environment
  stops them, so electron-builder cannot pick a certificate by itself.
- **The sign-in registrations.** The client id of the project's registration at Microsoft is in
  [src/core/calendar/clients.ts](../src/core/calendar/clients.ts): Microsoft calls it a public value, and
  there is no secret with it. If you give out a build under another name, register your own app and put its
  id there, or leave it empty: the consent screen shows the name of the registration the id belongs to. The
  client of Google is never in the repository. A build takes it from `ANOTACAI_GOOGLE_CLIENT_ID` and
  `ANOTACAI_GOOGLE_CLIENT_SECRET`, or from two lines (the id, then the secret) in
  `~/.config/anotacai/google-client` (`%USERPROFILE%\.config\anotacai\google-client` on Windows); without
  them it is built with no client of Google and offers Google through a registration of the owner's own
  ([scripts/lib/googleClient.ts](../scripts/lib/googleClient.ts)). Google says the secret of a desktop client
  is not confidential, and it can be read out of any build that carries it; it stays out of the repository
  because Google's terms ask for that and because a copy of the project must not sign people in under this
  project's name.
- **The app's identifier** is `app.anotacai.desktop`, in `electron-builder.yml` (`appId`) and
  `scripts/install-mac.ts` (`APP_ID`). Change both together if your build must not share it: macOS ties the
  permissions you grant to the identifier and the certificate.

Security reports: [SECURITY.md](../SECURITY.md). Licences of what the app uses and downloads:
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) (`node scripts/third-party-notices.ts` makes it again).

## Windows

```sh
npm ci
npm run dist:win
```

The installer is `dist/Anotacai-Setup-<version>.exe`. It installs for your user only and asks for no
administrator. It is not signed, so Windows SmartScreen warns before it runs (More info, Run anyway). The
installer of a release is made by the same command, on GitHub's machines ([releasing.md](releasing.md)): run
only one you built yourself or one from the repository's own releases page.
`npm run dev` runs the app from the sources without installing anything.

## Development

- `npm run check`: lint, types, unit tests and the fixture guard.
- `node scripts/public-export.ts [--handle <name>] [--repo <name>] <empty folder outside the checkout>`: a checked copy of the tree
  with no history: what git tracks at HEAD, without the folders it leaves out and ignored files. It is
  checked by gitleaks, the fixture guard and a word list (home folders, names of management tools, mail
  addresses, the owner's handle outside the repository's own address, links to what is left out), and fails
  with file, line and rule for each hit, never the text.
- `npm run e2e` after `npm run dist:e2e`: the end-to-end tests on a test build of its own.
- [releasing.md](releasing.md): how the files people download are made (`npm run release:mac`, the release
  workflow, the certificate kept for downloads).
- [scripts/ci-local.sh](../scripts/ci-local.sh): the CI run on this Mac (install, check, secret scan, both
  builds, end-to-end), which sets the `local-ci (macOS)` status on the commit.
- The look is one dark palette, Tigela, as tokens at the top of
  [src/renderer/shared/style.css](../src/renderer/shared/style.css); `tests/unit/renderer/theme.test.ts` holds its
  rules (no colour outside the palette, the contrast of every text colour). The icon is drawn in
  [build/icon.svg](../build/icon.svg); `node scripts/make-icons.ts` makes `icon.icns` and `icon.ico` from it, and
  the results are committed.
- `npx playwright test tests/e2e/screens.spec.ts` after `npm run dist:e2e` saves a picture of every window to
  `test-results/screens`, with made-up meetings. The welcome window and the Claude page show paths of this
  computer: look at the pictures here, do not pass them on as they are.
- The name is in [src/shared/brand.ts](../src/shared/brand.ts): Anotaçaí for people, `anotacai` for machines, and
  `Anotacai` for the app's files and data folder (Electron does not start under an accented file name).
