# Installing Anotaçaí

Download it, open it, allow it once. This page has every step, what each warning means, and how to update or
remove the app. Em português: [pt-BR/instalar.md](pt-BR/instalar.md).

| Your computer | Download |
|---|---|
| A Mac with Apple silicon, macOS 14.2 or newer | [Anotacai-mac-arm64.dmg](https://github.com/HigorAz/anotacai/releases/latest/download/Anotacai-mac-arm64.dmg) |
| Windows 11, 64 bit (experimental) | [Anotacai-Setup-win-x64.exe](https://github.com/HigorAz/anotacai/releases/latest/download/Anotacai-Setup-win-x64.exe) |

Both are free and need no account. What changed in each version is on the
[releases page](https://github.com/HigorAz/anotacai/releases).

## What you need

- **A Mac:** Apple silicon (Apple menu, About This Mac: the line Chip says Apple M1 or later) and macOS 14.2
  or newer. There is no download for Intel Macs; the app was never built or used on one.
- **Or Windows 11**, 64 bit. Windows has seen far less use than the Mac app, so expect rough edges.
- **About 1.5 GB of free disk:** the app, and the speech models it downloads at the first start (about 530
  MB to download, 710 MB on disk).
- **Memory:** the speech model takes over a gigabyte while it works.
- **The internet, once,** for those models. After that everything runs on the computer.
- **For summaries only:** Claude Code on the computer, or a Claude API key. Everything else works without.

## On a Mac

1. **Download** [Anotacai-mac-arm64.dmg](https://github.com/HigorAz/anotacai/releases/latest/download/Anotacai-mac-arm64.dmg)
   and open it. A window shows Anotaçaí beside a link to Applications.
2. **Drag Anotaçaí onto Applications.** Then eject the Anotaçaí disk in the Finder's side bar.
3. **Open Anotaçaí** from the Applications folder, or with Spotlight.
4. **Allow it, once.** macOS stops the app the first time and says it could not check it for malicious
   software (the words differ from one version of macOS to the next). Close that message with Done; do not
   move the app to the Trash. Then:
   - open **System Settings, Privacy & Security**;
   - scroll down to Security, where a line says Anotaçaí was blocked;
   - press **Open Anyway**, and confirm with your password or Touch ID.

   The Open Anyway button is there for about an hour after you tried to open the app. If it is gone, open
   the app again and come back. On macOS 14 there is a shorter way: hold Control, click the app, choose
   Open, then Open.
5. **Follow the setup window** (next section). When it is done, Anotaçaí lives in the menu bar, at the top
   right of the screen. It has no window of its own and no icon in the Dock.

### Why macOS warns

A developer can pay Apple every year for a certificate, and Apple then checks each version before macOS opens
it without a word. This project does not have one. That is all the warning says: macOS does not know who
made the app. It does not say anything was found in it.

What you can rely on instead: the source is public, and the download is built from it by GitHub, in the open,
not on anybody's own computer. [Checking a download](#checking-a-download) below shows how to see that for
the file you have.

### The setup window, and what macOS asks

The setup window opens at the first start. Until it is done you can open it again: right-click the menu bar
icon, Set up Anotaçaí...

- **Meeting notes:** the folder your meeting files go to. The default is `~/notes/meetings/`.
- **Calendar:** Allow calendar access reads the calendars your Mac already has (System Settings, Internet
  Accounts), a work Exchange account included. Or connect Microsoft with one click, or paste a calendar
  link. Google needs one more step for now: see Calendars in [the manual](guide.md).
- **Microphone:** Allow microphone.
- **Speech model:** Download. It can be paused, and you can record before it is in.

macOS asks for each permission once, with these texts:

| Permission | When | What macOS shows |
|---|---|---|
| Calendars | Allow calendar access | Anotaçaí reads your calendar to show your next meeting. |
| Microphone | Allow microphone, or the first recording | Anotaçaí records your microphone while you are recording a meeting. Audio stays on this computer. |
| System audio | The first recording | Anotaçaí records the other side of the call while you are recording a meeting. Audio stays on this computer. |
| Accessibility | Only if you turn on dictation | macOS sends you to Privacy & Security, Accessibility |

Anotaçaí never asks for Screen Recording. A permission you refused can be turned on later in System Settings,
Privacy & Security.

To have it start with the Mac: right-click the menu bar icon, Launch at login.

Next: [getting-started.md](getting-started.md), your first ten minutes.

## On Windows

1. **Download** [Anotacai-Setup-win-x64.exe](https://github.com/HigorAz/anotacai/releases/latest/download/Anotacai-Setup-win-x64.exe)
   and run it. Your browser may ask whether to keep the file first: keep it.
2. **Allow it, once.** Windows shows "Windows protected your PC". Press **More info**, then **Run anyway**.
   The reason is the same as on a Mac: the installer carries no certificate bought for it.
3. The installer asks nothing. It installs for your user only and needs no administrator. When it is done,
   Anotaçaí starts; if it does not, open it from the Start menu.
4. **Follow the setup window.** Your notes go to `%USERPROFILE%\Anotacai\meetings\` unless you choose
   another folder, and the calendar is connected by signing in to Microsoft, or by a calendar link.
5. Anotaçaí lives in the tray, at the bottom right. Windows may hide it under the small arrow there: drag it
   out to keep it in sight.

What differs from the Mac is in [the manual](guide.md), under Windows.

## Checking a download

You do not have to. This is for when you want to know that the file you have is the one built here.

Every release has a file `SHA256SUMS.txt` with the checksum of both downloads. On a Mac, in the folder that
holds the download and that file:

```sh
shasum -a 256 --ignore-missing -c SHA256SUMS.txt
```

It answers `Anotacai-mac-arm64.dmg: OK`. Anything else, `FAILED` or `no file was verified`, is not a pass.

On Windows, compare the output of this with the line in `SHA256SUMS.txt` (capital or small letters make no
difference):

```powershell
Get-FileHash Anotacai-Setup-win-x64.exe -Algorithm SHA256
```

A checksum that matches says the file arrived whole and is the one the release lists. It does not say where
the file was built. For that, GitHub keeps a signed record. With GitHub's command line tool (`gh`, installed
and signed in):

```sh
gh attestation verify Anotacai-mac-arm64.dmg --repo <owner>/<repository> \
  --signer-workflow <owner>/<repository>/.github/workflows/release.yml
```

where `<owner>/<repository>` is the end of this repository's address. It answers with the commit and the tag
the file was built from, or fails for a file that the release workflow of this repository did not build.

## Updating

Anotaçaí does not update itself and does not look for new versions: it calls no server of the project's,
because there is none. To hear of one, watch the repository on GitHub (Watch, Custom, Releases).

- **Mac:** quit Anotaçaí (right-click the menu bar icon, Quit), download the new disk image, and drag
  Anotaçaí onto Applications again. Choose Replace. macOS asks you to allow the new copy once more (Open
  Anyway), as it does for every download. Your permissions for the microphone, system audio and the calendar
  should stay: every version is signed with the same certificate, which is what macOS goes by. If it asks
  again, allow it again.
- **Windows:** run the new installer. It replaces the old version.

Your settings, sign-ins, models and meeting files are not in the app, so an update leaves them alone.
Settings, About shows which build you have.

## Removing it

**Mac**

1. If it starts with the Mac, turn that off: right-click the menu bar icon, Launch at login.
2. To end the calendar sign-ins: Settings, Calendars, Disconnect for each account.
3. Quit Anotaçaí and move it from Applications to the Trash.

That removes the app and leaves what it wrote:

| What | Where | Remove it? |
|---|---|---|
| Your meeting files | The notes folder you chose, `~/notes/meetings/` by default, and `~/notes/daily/` | They are yours: plain Markdown, readable without the app |
| Recordings not yet deleted, the speech models, settings, saved sign-ins | `~/Library/Application Support/Anotacai/` | Delete the folder to remove all of it |

Three things outside those folders:

- The permissions you granted stay listed in System Settings until you remove them there, or in Terminal:
  `tccutil reset All app.anotacai.desktop`.
- If you connected Claude to your meeting files, that connection lives in Claude's own settings and now
  points at an app that is gone. Remove it there: `claude mcp remove anotacai` for Claude Code, or the
  `anotacai` entry in `~/Library/Application Support/Claude/claude_desktop_config.json` for Claude Desktop.
- The key that locked your saved sign-ins stays in the login keychain. Without the folder above it opens
  nothing.

**Windows**

Settings, Apps, Installed apps, Anotacai, Uninstall. What it wrote stays in `%APPDATA%\Anotacai\` (app data)
and in `%USERPROFILE%\Anotacai\` (your meeting files) until you delete those folders. A connection to
Claude is removed as on a Mac; Claude Desktop keeps its file in `%APPDATA%\Claude\`.

## When something goes wrong

- **There is no Open Anyway button.** It shows only after you tried to open the app, for about an hour. Open
  the app once more, then look again under Privacy & Security.
- **Open Anyway is greyed out, or there is no way past the warning.** A computer set up by an employer or a
  school can forbid apps like this one. That is a rule of theirs, not a fault: ask whoever looks after the
  computer.
- **"Anotaçaí is damaged and can't be opened."** The download did not arrive whole. Delete it, download it
  again, and check it as above.
- **Nothing happens when you open it.** Look in the menu bar: Anotaçaí has no window and no Dock icon. On a
  crowded menu bar the icon can be hidden behind the notch; quit another menu bar app to make room.
- **The other side of a call is not in the transcript.** macOS asks for system audio at the first recording.
  If that was refused, turn it on in System Settings, Privacy & Security.
- **Google Calendar is not offered with one click.** A download carries no Google registration for now. Use
  the Mac's own calendar (add the Google account under System Settings, Internet Accounts), or see Calendars
  in [the manual](guide.md) for a registration of your own.
- **An Intel Mac.** There is no download. [building.md](building.md) says how to build from the sources,
  untried on Intel.
- **Anything else:** the [issues page](https://github.com/HigorAz/anotacai/issues). Leave out recordings,
  transcripts and names of real people.
