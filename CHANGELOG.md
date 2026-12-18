# Changelog

What changed for someone who uses the app. Newest first.

## Unreleased

## 0.2.0 (2026-12-18)

The first version with a download. macOS 14.2 or newer on Apple silicon; the Windows installer is
experimental.

- A download for macOS (a disk image) and an installer for Windows 11, built from the tagged source on
  GitHub's machines. Both warn at the first open, because neither carries a certificate bought from Apple or
  Microsoft.
- Guides for installing and for the first ten minutes, in English and in Portuguese.
- On a Mac, every download is signed with the same certificate, so that the permissions you grant can stay
  from one version to the next.
- Dictation works while a recording is paused. Resuming the recording drops a dictation that is still listening.

## 0.1.0 (2026-12-03)

The first public version. macOS 14.2 or newer; Windows builds from source and is experimental.

- The next meeting in the menu bar, with a countdown, a reminder a minute before and one click to join.
- Recording of the meetings you choose, with no bot in the call: your microphone and the computer's audio.
- Transcription on the computer, in Portuguese and English, into one Markdown file for each meeting.
- Speakers told apart, and named from the calendar invite, the Teams call window or voice memory.
- A live transcript window while a meeting records.
- Dictation into any app with a hotkey.
- Optional summaries and briefs through Claude, off by default.
- A read-only server that lets Claude Code or Claude Desktop search your meeting files.
