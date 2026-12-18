# Getting started

Your first ten minutes with Anotaçaí, from the setup window to a meeting file you can read. It assumes the
app is installed ([install.md](install.md)). Everything here is said in full in [the manual](guide.md); this
page is the short way in. Em português: [pt-BR/primeiros-passos.md](pt-BR/primeiros-passos.md).

## What Anotaçaí is, in one minute

It is a small app that lives in the menu bar (the tray on Windows). It knows your next meeting, and when you
say so it records the call: your microphone and the sound of the computer, with no bot joining. It writes
down what was said, on your computer, and leaves you one plain text file for each meeting, with your notes,
the transcript and, if you want, a summary.

Three things it does not do: it sends no audio anywhere, it records nothing you did not allow, and it has no
account and no server.

## 1. Finish the setup window

It opens at the first start and asks four things:

1. **Where your notes go.** Any folder. If you use a notes app that reads Markdown (Obsidian, for one),
   point it inside that app's folder.
2. **Your calendar.** On a Mac, Allow calendar access is the quickest: it reads the calendars the Mac
   already has. Or sign in to Microsoft, or paste a calendar link. You can skip this and record by hand.
3. **The microphone.** Allow it.
4. **The speech model.** Press Download (about 490 MB). You can go on while it comes in.

## 2. Look at the menu bar

Click the icon. The window that opens shows today's meetings, each with **Join** and **Rec**, and at the
bottom **Start recording now** and **Settings**. The menu bar itself shows your next meeting and a countdown.
A right-click on the icon gives the menu: Import audio or video..., Launch at login, Quit.

## 3. Record something

The quickest test needs no meeting: click **Start recording now**, say a few sentences, and stop it from the
red bar at the top of the same window. A small window asks for a name.

In real use you rarely press that button:

- **A minute before a meeting** a card appears in the corner with **Join** and **Join and record**.
- **When a call starts**, in any app, a small window at the top of the screen asks **Record this call?**
  Nothing is recorded until you click Record.
- **When the call ends**, Anotaçaí notices the silence, counts 30 seconds down and stops by itself.

The first recording makes macOS ask for system audio: that is the other side of the call. Allow it.

While it records, the menu bar shows a red `● REC`. That mark is always there when a recording runs.

**Tell the people you record.** Laws and workplace rules differ, and this is yours to get right. The red bar
has **Copy notice**, which puts a short sentence on the clipboard for you to paste into the call's chat.

## 4. Watch it live, and take notes

While a recording runs, right-click the icon and choose **Live transcript and notes**. One side fills in
with what is said; the other is yours to type in. Each line you start gets the time in front, so your
notes line up with the transcript. A screenshot on the clipboard pastes in as a picture.

## 5. Read the meeting file

When the recording stops, the transcript is finished and written to your notes folder, in a file named like
`2026-11-24 1500 Team Sync.md`:

```markdown
## Summary
## Action items
## My notes
## Transcript
[00:00:12] Me: ...
[00:00:19] Others: ...
```

It is an ordinary text file. Rename it, edit it, move it into any notes app. `Me` is your microphone and
`Others` is the sound of the computer; where it can, Anotaçaí tells the other voices apart and names them
from the invite.

## 6. Try dictation

Hold `Control+Alt+D`, talk, let go: what you said is typed where the cursor is, in any app. On a Mac this
needs one more permission, Accessibility, which Settings, Dictation walks you through.

## 7. Summaries, if you want them

Summaries are off until you turn them on, because they send text out: the transcript and your notes of a
meeting go to Claude, and only for the meetings you allow. That, a brief before a meeting that a rule of
yours allows, and the Claude connection below are the only ways your text leaves the computer, and all three
are off until you turn them on.

Settings, Claude: choose how Claude is reached (Claude Code on this computer, or a Claude API key) and turn on
Summaries by Claude. After each meeting the menu bar window then asks Yes or Not this one.

The same page can connect Claude to your meeting files, so that you can ask Claude Code or Claude Desktop
things like "what did we decide about the launch date?" and have it search your notes on this computer.

## A few settings worth a look

| Where | What |
|---|---|
| Settings, Rules | Always record, or never record, a meeting, a series or a person |
| Settings, Hotkeys | Join next `Control+Alt+J`, record `Control+Alt+R`, pause `Control+Alt+P`, dictate `Control+Alt+D` |
| Settings, Recording | How long audio is kept (seven days by default), and the language of your meetings |
| Settings, Speakers | Name the voices of a meeting, and voice memory (off by default) |
| Settings, Calendars | More accounts, calendar links, and Google through a registration of your own |

## Where to go next

- [The manual](guide.md): everything the app does, in the order you meet it.
- [SECURITY.md](../SECURITY.md): what is kept where, and the little that leaves the computer.
- [install.md](install.md): updating and removing the app.
- The [issues page](https://github.com/HigorAz/anotacai/issues), for questions and problems.
