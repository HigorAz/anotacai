# Anotaçaí

Meeting notes from your menu bar, made on your own computer. Anotaçaí shows your next meeting, reminds you a
minute before, joins it with one click, records the meetings you choose with no bot in the call, and
transcribes them on the computer. Each meeting ends as a plain Markdown file that you, and Claude if you
want, can read.

**Status: version 0.1, early.** It is used every day by the person who wrote it, on macOS. Windows builds and
runs but has seen far less use. There is no download yet: you build it from the sources, which takes a few
minutes.

The name is a Brazilian pun: "anota essa aí" ("note that one down") and açaí, which also gives the app its
colours and its icon. And yes, it is a joke on Granola.

![The menu bar window: today's meetings, each with Join and Rec](docs/images/popover.png)

| A minute before a meeting | When a call starts |
|---|---|
| ![The reminder card, with Join and Join and record](docs/images/card.png) | ![The window that asks whether to record this call](docs/images/ask.png) |

![The live window: the transcript as people speak, beside your own notes](docs/images/live.png)

The pictures are from the test build, with made-up meetings.

## What it does

- **Next meeting in the menu bar**, with a countdown, a reminder card a minute before and Join. It reads the
  Mac's calendar, Google Calendar, Microsoft 365 or a calendar link, read only.
- **Recording with no bot.** Your microphone and the computer's sound are recorded here; nothing joins the
  call. It asks before it records, and a rule can say always or never for a meeting, a series or a person.
- **Transcription on the computer**, in Portuguese and English, with the open Parakeet speech model. No audio
  is sent anywhere.
- **Who said what.** Voices are told apart, and named from the invite, from the window of a Teams call, or
  from a voice memory that is off until you turn it on.
- **A live window** with the transcript as people speak and a pane for your own notes, each line with its time.
- **One Markdown file for each meeting**: your notes, the transcript, and a summary if you asked for one. Rename
  it, edit it, keep it in any notes app.
- **Dictation** into any app with a hotkey, with the same speech model.
- **Claude, if you want it.** Summaries and action items are off by default. A small read-only server lets
  Claude Code or Claude Desktop search your meeting files on this computer.

## Privacy in short

- Audio never leaves the computer. Neither do voice prints. There is no telemetry and no account.
- Text is sent out, to Claude, in two cases only: the transcript and notes of a meeting you allowed to be
  summarized, and, for a brief that a rule allows, the meeting's title, time and attendee names with the
  summaries of past meetings.
- Your calendar is read by this computer, straight from its service. The project has no server.
- Keys and sign-ins are encrypted with the system keychain.

The full account, with where every file is kept, is in [SECURITY.md](SECURITY.md).

**Recording other people is your responsibility.** Laws and workplace rules differ: tell the people you
record. The app helps with a notice you can paste into the call's chat (Copy a recording notice) and shows a
red mark the whole time it records.

## Try it

You need Node 24 or newer and, on macOS (14.2 or newer), the Xcode command line tools.

```sh
git clone https://github.com/HigorAz/anotacai.git
cd anotacai
npm ci
npm run dist:mac
open dist/mac-arm64/Anotacai.app
```

That is a build for a quick look: macOS asks for the microphone, system audio and the calendar again after
each such build. To install it properly, with permissions that stay, and for Windows, see
[docs/building.md](docs/building.md).

At the first start a setup window asks where your notes go, for the calendar and the microphone, and
downloads the speech model (about 490 MB, 670 MB on disk) and three small ones (a speech detector and two
that tell voices apart, about 40 MB), each checked against its checksum.

## Good to know

- Summaries need Claude: either Claude Code on the computer or an API key. There is no local summary model.
- The speech model takes over a gigabyte of memory while it works.
- The interface is in English. Transcripts are in the language spoken.
- Signing in to Google needs a registration of your own for now ([docs/guide.md](docs/guide.md), Calendars);
  the Mac's calendar, Microsoft 365 and calendar links need none.
- Names from a call's window are read for Microsoft Teams on macOS only.

## Documentation

- [docs/guide.md](docs/guide.md): everything the app does, in the order you meet it.
- [docs/building.md](docs/building.md): build, sign and install, on macOS and Windows.
- [docs/architecture.md](docs/architecture.md): how it is made, and where data goes.
- [SECURITY.md](SECURITY.md): what is kept where, what leaves the computer, and how to report a problem.
- [CHANGELOG.md](CHANGELOG.md) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Contributing

Issues and small pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md). Please never put real meeting
content in an issue. A security problem goes through [SECURITY.md](SECURITY.md), not an issue.

## Licence

[MIT](LICENSE). The speech models the app downloads have licences of their own, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
