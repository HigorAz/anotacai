# Releasing

How the files people download are made, for whoever maintains the repository. To build the app yourself, see
[building.md](building.md).

## What a release is

A release is a version tag on `main` and three files on the repository's Releases page:

| File | What it is |
|---|---|
| `Anotacai-mac-arm64.dmg` | The disk image for macOS 14.2 or newer, on Apple silicon |
| `Anotacai-Setup-win-x64.exe` | The installer for Windows 11, 64 bit. Experimental |
| `SHA256SUMS.txt` | The checksums of both |

The names never change, so a page can link to `releases/latest/download/<file>` and always give the newest.
What a person does with the files is in [install.md](install.md).

Both files are built by [.github/workflows/release.yml](../.github/workflows/release.yml) on GitHub's own
machines, from the tagged commit and nothing else. Nobody's computer is part of it. GitHub keeps a signed
record (a build provenance attestation) that says which workflow run and which commit made each file.

## What the files are signed with

Neither file carries a certificate that Apple or Microsoft knows. That costs money every year and ties the app
to one person's legal name, and the project does without it. So:

- **macOS** warns at the first open, and the person allows the app once in System Settings (Privacy and
  Security, Open Anyway).
- **Windows** shows SmartScreen once (More info, Run anyway).

The macOS app is still signed, with a self-signed certificate that is used for downloads only, named
`Anotacai Release Signing`. macOS does not trust it, and that is not what it is for. macOS remembers the
permissions a person grants (microphone, system audio, calendar) by the app's identifier plus its certificate.
With one certificate for every version, an update keeps them. Signed ad hoc, every update would ask again.

The signing itself is the one `npm run install:mac` does (`signApp` in
[scripts/install-mac.ts](../scripts/install-mac.ts)): every binary, inside out, with the hardened runtime and
the entitlements in [scripts/install-entitlements.plist](../scripts/install-entitlements.plist).
[scripts/release-mac.ts](../scripts/release-mac.ts) then makes the disk image and checks the app again inside
it.

The workflow keeps the certificate away from everything that was downloaded to build the app. One job
(`build-mac`) installs the dependencies and builds the app, signed ad hoc, and has no secret. A second job
(`sign-mac`) has the certificate and installs nothing from npm: it takes the app the first job built, checks
that it carries the commit of the run, and signs it with a script that reads Node's own modules and three
files of this repository. The key goes into a keychain made for that run, from which it cannot be copied out.

## Setting it up, once

1. **The environment.** In the repository's settings, Environments, make one named `release`. Add yourself as
   a required reviewer, and under deployment branches and tags allow the branch `main` and the tags `v*`
   only. The job that signs waits there for your approval, and only that job can read the secrets. Make the
   environment before the first run: a workflow that names an environment which is not there gets one made
   for it, with no rules at all.
2. **The certificate.** On a Mac, in a checkout:

   ```sh
   scripts/release-cert.sh
   ```

   It writes the key, the certificate and a password to `~/.config/anotacai/release-cert/`, readable by you
   only, and sends nothing anywhere. It refuses to run a second time. The key in that folder is not locked
   by a password: whoever can read the folder can sign as the project.
3. **The two secrets.** It then prints these two commands. Neither shows a value:

   ```sh
   gh secret set RELEASE_CERT_P12 --env release < ~/.config/anotacai/release-cert/cert.p12.base64
   gh secret set RELEASE_CERT_PASSWORD --env release < ~/.config/anotacai/release-cert/password.txt
   ```

4. **A copy.** Keep a copy of `~/.config/anotacai/release-cert/` somewhere safe, off this computer. GitHub
   never gives a secret back.

The certificate is good for ten years. If the key is lost or was seen by someone else, delete the folder and
the two secrets and start again at step 2: the next version is then signed by a new certificate, and macOS
asks everyone for their permissions once more. Say so in the changelog of that version.

## Cutting a release

1. **A rehearsal, when the build changed.** On the Actions page, run `release` by hand on `main`, and approve
   it. It builds both files and keeps them with the run for a week. A run by hand never creates a release, and
   so it does not try the last job (the checksums, GitHub's record and the draft): that one runs for a pushed
   tag only.
2. **The version.** In one pull request: the new version in `package.json` (and `package-lock.json`, with
   `npm version <version> --no-git-tag-version`), and its part in [CHANGELOG.md](../CHANGELOG.md) under a
   heading `## <version> (<date>)`. The workflow refuses a version the changelog says nothing about.
3. **The tag.** After the merge, on `main`:

   ```sh
   git switch main && git pull --ff-only
   git tag v<version>
   git push origin v<version>
   ```

   The workflow refuses a tag that is not exactly `v` plus the version in `package.json`, or whose commit is
   not on `main`.
4. **The approval.** The job that signs waits for you on the run's page. Before you approve, read which
   commit the run is for: it is the commit the certificate will sign. Then approve it.
5. **The draft.** The run ends with a draft release that only you can see, with the three files and this
   version's part of the changelog. Before you publish it, download the files and check them (below). Then
   open the disk image on a Mac the way a stranger would.
6. **Publish.** Press Publish on the draft. From then on the `latest/download` links give this version.

## Checking a download

The same steps are in [install.md](install.md) for anyone who downloads. In the folder the files were
downloaded to:

```sh
shasum -a 256 -c SHA256SUMS.txt
gh attestation verify Anotacai-mac-arm64.dmg --repo <owner>/<repository> \
  --signer-workflow <owner>/<repository>/.github/workflows/release.yml
gh attestation verify Anotacai-Setup-win-x64.exe --repo <owner>/<repository> \
  --signer-workflow <owner>/<repository>/.github/workflows/release.yml
```

The first says the files are the ones the release lists, and no more than that. The other two ask GitHub
whether each file was built by this repository's release workflow, and from which commit and tag; without
`--signer-workflow` the answer would be yes for a file made by any workflow of the repository. For the app
inside the disk image, once it is open:

```sh
codesign --verify --deep --strict /Volumes/Anotaçaí/Anotacai.app
codesign --display --requirements - /Volumes/Anotaçaí/Anotacai.app
```

The requirement shown is `identifier "app.anotacai.desktop" and certificate leaf = H"..."`, with the same
hash for every version.

## When a release went wrong

A release that went wrong: delete the draft and the tag, fix it in a pull request, and tag again. A release
that was already published can be deleted too, but files people downloaded stay with them. Prefer a new
version.

## What holds this in place

- [tests/unit/scripts/release-workflow.test.ts](../tests/unit/scripts/release-workflow.test.ts): the workflow
  runs for a version tag or by hand and never for a pull request; only GitHub's machines and five of
  GitHub's own actions, named by commit; the certificate is seen by one job, which installs and builds
  nothing; the token can write in one job only, for a pushed tag, and that job creates a draft and nothing
  else. It holds the jobs by what they are, key by key and script by script, so changing the workflow means
  changing that test on purpose.
- [tests/unit/scripts/release-mac.test.ts](../tests/unit/scripts/release-mac.test.ts): no image without the
  release certificate, never ad hoc, never from uncommitted changes or from another commit than the
  checkout, and the app is checked inside the image.
- [tests/unit/scripts/release-check.test.ts](../tests/unit/scripts/release-check.test.ts): the tag is the
  version, on `main`, and the changelog has its part.
- [SECURITY.md](../SECURITY.md), Building and CI: what the repository's settings must add.

What no test holds: who may push a tag. Today that is the owner alone. If someone else ever gets write
access, add a ruleset for the tags `v*` first, since a tag on a commit that is not on `main` runs that
commit's own copy of the workflow.
