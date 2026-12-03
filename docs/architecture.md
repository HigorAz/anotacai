# How Anotaçaí is made

A map for someone who wants to read or change the code. What the app does for its user is in
[guide.md](guide.md); what is kept where and what leaves the computer is in [SECURITY.md](../SECURITY.md).

## The parts

Anotaçaí is an Electron app written in TypeScript, with React in its windows, one small Swift program on
macOS and one PowerShell script on Windows.

```mermaid
flowchart LR
  subgraph app [Electron app]
    main[Main process<br/>src/main]
    windows[Windows<br/>src/renderer, sandboxed]
    capture[Hidden capture window<br/>microphone and system audio]
    stt[Speech process<br/>src/stt, sherpa-onnx]
  end
  helper[Swift helper<br/>helper/, macOS only]
  mcp[Notes server for Claude<br/>src/mcp, started by Claude]
  files[(Markdown files<br/>notes folder)]
  data[(App data<br/>audio, models, settings)]

  windows <-- checked messages --> main
  capture -- audio --> main
  main -- audio file --> stt
  stt -- words with times --> main
  main <-- one command per run, or a watch --> helper
  main --> files
  main --> data
  mcp -- reads only --> files
```

| Part | Where | What it is for |
|---|---|---|
| Main process | `src/main/` | Starts everything and owns every file and every network call. `app.ts` wires the services together. |
| Logic without Electron | `src/core/` | Calendars, rules, recording, transcripts, speakers, meeting files, settings. Most of the code and most of the tests are here, and none of it needs a window to run. |
| Windows | `src/renderer/` | Ten small React windows (the menu bar popover, the reminder card, the ask window, settings, the live transcript and others) and two hidden pages without React, for capturing audio and for reading imported files. |
| Preload | `src/preload/` | The one bridge a window has: `invoke` and `on`, limited to the channels of that kind of window. |
| Speech | `src/stt/` | A process of its own that loads the speech model, transcribes, and downloads and checks the models. |
| Helper | `helper/` | Swift, macOS only. Started for one command at a time: some answer and end (the Mac's calendar through EventKit, a paste, the window in front), others keep running and report (which app has the microphone, the dictation hotkey, the window of a Teams call). |
| Key script | `resources/win/anotacai-keys.ps1` | Windows only. Holds the dictation hotkey and pastes. |
| Notes server | `src/mcp/` | A read-only Model Context Protocol server over the notes folder, which Claude Code or Claude Desktop starts with Node. It talks over standard input and output and opens no port. |
| Shared types | `src/shared/` | The message channels and types both sides use. |

## From a call to a file

1. **Calendar.** The main process reads the next meetings from the Mac's calendar (through the helper), from
   Google or Microsoft (signed in on this computer) or from a calendar link, every two minutes.
2. **Starting.** You press Record, or a rule you wrote matches while a call is live. The helper tells when
   another app holds the microphone, which is how the app knows a call is on.
3. **Capture.** A hidden window opens the microphone and the computer's sound as two streams. They are written
   as two files in the recording's folder in app data: your side and the other side.
4. **Transcription.** The speech process reads them with the Parakeet model through sherpa-onnx and gives back
   words with their times. While the recording runs, the live window shows them as they come.
5. **Speakers.** The other side is split by voice (pyannote segmentation and CAM++ voice prints). Names come
   from the invite, from the window of a Teams call, from what you type, or from voice memory when it is on.
6. **The file.** One Markdown file for each meeting is written to the notes folder: front matter, your notes,
   the transcript. The app finds its files by an `id` in the front matter and rewrites only the parts it owns.
7. **Summary, if allowed.** The transcript and notes go to Claude, through Claude Code on the computer or the
   API, and the answer is written into the file.

## Where things live on disk

| What | Where (macOS) |
|---|---|
| Meeting files and briefs | The notes folder you chose, `~/notes/meetings/` by default |
| Recordings, transcripts in progress, settings, logs | `~/Library/Application Support/Anotacai/` |
| Speech models | `models/` in app data, downloaded at the first run |
| Keys, sign-ins, calendar links | `secrets/` in app data, encrypted with the system keychain |
| Voice prints, only with voice memory on | `voices/` in app data, encrypted |

## What the app talks to

The addresses the app's own code reaches, and why:

| Where | Why | When |
|---|---|---|
| GitHub (releases of sherpa-onnx, and the file hosts GitHub sends the download on to) | The speech models, checked against SHA-256 digests in `src/core/models/catalog.ts` | First run |
| Google and Microsoft sign-in and calendar addresses | Your calendar, read only | When you connected that account |
| A calendar link you pasted | Your calendar | Every two minutes; https only, and a redirect to a private address is refused |
| Claude (the API, or Claude Code on the computer, a program of its own with its own connections) | A summary or a brief | Only when you allowed it |

There is no server of the project, no telemetry, no crash reporting and no automatic update.

## How the app is kept safe

- **Windows are sandboxed.** Every window has context isolation, the sandbox and no Node
  (`src/core/windows.ts`). A page can load only the app's own files (a strict content security policy on each
  page; the live page also allows pictures it made itself, and the hidden capture page allows less still),
  cannot navigate, and cannot open a window (`src/main/windows.ts`).
- **Messages are checked.** Every message from a window is checked against a schema and against the kind of
  window that sent it (`src/core/ipcArgs.ts`, `src/main/ipc.ts`).
- **Programs are started without a shell**, with their arguments as a list, and text to paste goes to them on
  standard input.
- **A meeting's link is opened only when it is https** (or the `msteams:` form), through one function. The
  only other pages the app opens are the sign-in pages of Google and Microsoft, whose addresses it builds
  itself.
- **`anotacai://` links** take a fixed set of actions, and the one that starts a recording only shows the
  button for you to press.
- **The packaged app** cannot be run as plain Node and loads its code only from its own archive (Electron
  fuses in `electron-builder.yml`).

## Tests

- `tests/unit/`: the logic in `src/core/` and the scripts, run with Vitest (`npm test`).
- `tests/e2e/`: Playwright drives a test build of the real app with made-up meetings and a stand-in for the
  microphone (`npm run dist:e2e`, then `npm run e2e`).
- The helper has a self-test of its own.
- All test people are made up. `npm run pii` refuses a fixture that looks like a real export.

## Building and shipping

[building.md](building.md) has the commands. The build is electron-vite for the code and electron-builder for
the package; `scripts/` holds the build, install and check scripts.
