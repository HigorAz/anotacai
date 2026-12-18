# Security

## Reporting a problem

Please report a security problem privately, not in a public issue: on this repository's GitHub page, open
the Security tab and choose "Report a vulnerability" (GitHub's private vulnerability reporting). Say what you
found, how to make it happen, and which commit or build you saw it in (Settings, About shows it). Leave out
recordings, transcripts and anything else about real people: describe them by kind.

If the Security tab has no such button, private reporting is not turned on for this copy of the repository:
open an issue that only asks for a private way to talk, with no detail of the problem.

## What the app keeps, and where

Everything stays on the computer it runs on.

| What | Where (macOS) |
|---|---|
| Recording audio. By default it is deleted once it is seven days old (counted from the recording); Settings can keep it for another number of days or for ever, or delete it as soon as the transcript is written. Audio without a transcript yet, or of a recording that is held, is never deleted by this | App data: `~/Library/Application Support/Anotacai/` |
| Settings, the speech models, voice prints (only when Voice memory is on) | App data, as above |
| Meeting files (transcript, notes, summary, action items), briefs | The notes folder chosen at the first run, `~/notes/meetings/` by default |
| The daily digest | `~/notes/daily/` |
| Calendar links, the Google and Microsoft sign-ins (one file for each account you signed in to), the secret of a Google client of your own, the Claude API key | Encrypted with the system keychain, in `secrets/` in app data |
| The addresses of the Google and Microsoft accounts you signed in to, and what each service calls the account (a number or an id that names nobody) | The settings file in app data, in plain text |

What you dictate ([docs/guide.md](docs/guide.md), Dictation) is held in memory only, audio and text, and never written or logged.

## What leaves the computer

- **Never:** audio, voice prints, and no telemetry of any kind.
- **To Claude, only in the two cases you allow** ([docs/guide.md](docs/guide.md), Summaries and Claude): the transcript and notes of a
  meeting you allowed to be summarized, and, for a brief that a rule allows, the meeting's title, time and
  attendee names with the summaries of past meetings that are done and not held.
- **To your calendar's service, to read it:** Google and Microsoft when you sign in there, the calendar links
  you pasted. The sign-in runs in your browser, between this computer and the service; the project has no
  server. A sign-in through the registration of the build shows the project's name on the consent screen;
  one through a registration of your own ([docs/guide.md](docs/guide.md), Calendars) depends on nothing of the project's.
- **To GitHub, once:** the download of the speech models, checked against their digests
  (`src/core/models/catalog.ts`).

The Anotaçaí server that Claude Code or Claude Desktop starts ([docs/guide.md](docs/guide.md), Connect Claude to your meetings) reads
the notes folder on this computer when Claude asks; what it reads becomes part of that Claude conversation.

## What the app runs on Windows

For dictation the app starts Windows' own PowerShell (found under the Windows folder, never through `PATH`)
with one script that comes with it, `win/anotacai-keys.ps1` in the app's resources: it holds the dictation
hotkey and sends Ctrl+V for a paste. The script is a file beside the app, as the app's own program is, so
whoever can change one can change the other. It is given no profile, a `PATH` of Windows' own folders only, and
the text to type on its input, never as an argument. It reads the state of the hotkey's own key after the
hotkey was pressed, and of Control, Alt, Shift and the Windows key before a paste; no other key, and it writes
and logs nothing. Other programs on the computer that watch for scripts which read keys may still ask about it.

## Building and CI

- A build signs ad hoc, or with your own certificate through `npm run install:mac`
  ([docs/building.md](docs/building.md)). No certificate, key or password is in the repository.
- Every job of `.github/workflows/ci.yml` runs on a machine of GitHub's that is made for the run and thrown
  away, with a token that can only read the repository. No job asks for a self-hosted runner, and the
  repository must never have one registered: a pull request from a fork brings its own copy of the workflow,
  and a runner of ours would run whatever that copy says. A public copy of the repository must also be set to
  ask for approval before a workflow runs for any outside contributor (Settings, Actions, General, "Require
  approval for all external contributors"): GitHub's own default asks only for a first contribution.
- The files people download are made by `.github/workflows/release.yml`, the only other workflow
  ([docs/releasing.md](docs/releasing.md)). It runs for a version tag or when the owner starts it by hand, and
  never for a pull request, so no fork can start it or change what it runs. Its jobs run on GitHub's machines
  too. One job reads two secrets: the self-signed certificate kept for downloads and its password. That job
  installs nothing from npm and builds nothing: it signs the app another job built, with a script that reads
  Node's own modules only, from a keychain the key cannot be copied out of. The secrets live in the
  environment `release`, which must ask the owner before each run and take the branch `main` and the tags
  `v*` only. One other job has a token that can write, for a pushed tag only, and uses it to create a draft
  release and a record of where the files were built; the owner publishes the draft by hand.
- That certificate proves nothing about who made a file: macOS does not trust it. It is there so that the
  permissions a person grants hold from one version to the next. What says where a download was built is
  GitHub's record for it (`gh attestation verify`, [docs/releasing.md](docs/releasing.md), Checking a
  download). The checksums beside the files say only that a file is the one the release lists.
- A download warns at the first open, on macOS and on Windows, because neither file carries a certificate
  that Apple or Microsoft knows. [docs/install.md](docs/install.md) says what each warning means and how to
  check a file. The app does not update itself and does not look for new versions.
- The actions the workflows use are GitHub's own, named by commit, and the secret scanner that is downloaded
  is checked against the digest its release publishes.
