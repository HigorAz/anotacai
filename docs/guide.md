# Using Anotaçaí

Everything the app does, in the order you meet it. To install a download, see [install.md](install.md), and
[getting-started.md](getting-started.md) for the short way in. To build and install it, see [building.md](building.md);
for how it is made, [architecture.md](architecture.md); for what is kept where and what leaves the computer,
[SECURITY.md](../SECURITY.md).

## First run

A setup window opens the first time (and from the menu, Set up Anotaçaí..., until it is done):

- **Meeting notes:** where meeting files go. The default is `~/notes/meetings/`.
- **Calendar:** Allow calendar access on a Mac, or Connect Google Calendar or Connect Microsoft (see
  Calendars).
- **Microphone:** Allow microphone.
- **Speech model:** Download. The model is about 487 MB to download and 671 MB on disk, checked against its
  checksum, and it can be paused. You can record before it is in: those meetings are transcribed once it is.
  In use it takes over a gigabyte of memory, so it is loaded when a recording, an import or a split of voices
  needs it and let go five minutes after the last one is done. The first lines of a recording that starts after
  that come once the model has loaded; what is said meanwhile is on disk and is transcribed. A recording that
  starts within the five minutes finds it loaded. Dictation has a process of its own (see Dictation).

## Permissions

macOS asks with these texts, once. With a stable certificate ([building.md](building.md)) they hold for every
later install: that was measured for the microphone and system audio. A download is signed with one
certificate for every version for the same reason, so that an update keeps them ([install.md](install.md),
Updating); for downloads that is first seen at the second release.

| Permission | When | Text |
|---|---|---|
| Calendars | Allow calendar access | Anotaçaí reads your calendar to show your next meeting. |
| Microphone | Allow microphone, or the first recording | Anotaçaí records your microphone while you are recording a meeting. Audio stays on this computer. |
| System audio | The first recording | Anotaçaí records the other side of the call while you are recording a meeting. Audio stays on this computer. |
| Accessibility | Settings, Dictation, Allow... | macOS asks with its own text and sends you to Privacy and Security, Accessibility. Anotaçaí uses it to paste the text you dictate, to name a recording of a video after the window in front, and to read who the window of a Teams call shows as speaking (Settings, Speakers). |

Anotaçaí never asks for Screen Recording. If a permission was refused, turn it on in System Settings, Privacy
and Security.

## Calendars

Settings, Calendars shows each route and its state. Any of them can be on.

- **The Mac's calendar (EventKit).** The default on macOS. It reads every account you added under System
  Settings, Internet Accounts, including a work Exchange account.
- **Google Calendar and Microsoft 365, by signing in.** Read only: `calendar.events.readonly` at Google (with
  `openid`, which tells one signed-in account from another, and `email`, which gives the address the account
  is shown by), `Calendars.Read` at Microsoft. Press Connect Google Calendar or Connect Microsoft, in
  Settings, Calendars or in the setup window; the sign-in opens in your browser and the meetings appear. The
  sign-in is between this computer and Google or Microsoft: Anotaçaí has no server, and nothing of it passes
  through one. The token is kept encrypted by the system keychain. Google reads your primary calendar; other
  calendars of the account are not read yet.

  **Several accounts.** Up to five Google accounts and five Microsoft accounts can be connected at the same
  time (a work and a personal one, say). Add another account, in Settings, Calendars, signs in to one more;
  the ones that are connected are not asked anything. Each account has a row with its address (Rename gives
  it a name of yours), how it is doing, Sign in again when it needs one, and Disconnect, which signs out of
  that account alone, deletes its saved sign-in and, at Google, asks Google to end it: the other accounts
  stay as they are. Signing in a second time with an account that is connected renews its sign-in and adds
  nothing; if you pick another account in the browser when one was asked to sign in again, that other account
  is added (or renewed) and the first still asks. A meeting that two of your accounts are invited to shows
  once. In a rule by calendar, and for a hidden calendar, each account has a calendar id of its own, shown in
  its row: the first account of a service keeps `google` or `graph`, the others are `google-` or `graph-` and
  a few letters. The tray menu has a line for each account that needs a sign-in again; disconnecting is on
  the Settings page only. An account connected before there could be several keeps working with no new
  sign-in; a Google account from then shows as "Google account" until you sign in to it again or rename it,
  since its address was not asked for then.

  There are two ways to sign in, and every build offers the second:

  - **With one click, through the registration of the build.** The consent screen names Anotaçaí. A build
    made from the sources carries the project's registration at Microsoft and none at Google. Google has not
    verified the project's
    registration, so where a build carries it Google shows a warning screen first (Advanced, then Go to
    Anotaçaí), and lets at most 100 people in all sign in through it. Go past that warning only in a build
    you made yourself or trust.
  - **Through a registration of your own.** You register the app yourself, once, and paste what you get
    under Use your own registration. The consent screen then shows the name you gave it, the limits are
    yours alone, and nothing of the sign-in depends on this project. A build made from the sources has no
    registration at Google, so this is its way to Google. A registration is used for every account of its
    service: changing or removing yours at Google disconnects every Google account, and at Microsoft every
    Microsoft account has to sign in again. Two work accounts whose organizations each insist on an app of
    their own are not covered: only one registration of your own per service is kept.

    At Google:

    1. In Google Cloud Console, signed in with your Google account, make a new project.
    2. APIs and Services, Library: find the Google Calendar API and turn it on.
    3. Google Auth Platform, Get started: any app name, your own address as the support address, audience
       External.
    4. Audience, Test users: add your own Google address. In Testing Google ends a sign-in after seven days;
       Publish app, on the same page, stops that.
    5. Data Access, Add or remove scopes: openid, userinfo.email and calendar.events.readonly.
    6. Clients, Create client, application type Desktop app. Copy its client id and its client secret into the
       fields here and press Save.

    At Microsoft:

    1. In the Microsoft Entra admin center: App registrations, New registration. Supported account types:
       accounts in your organization, or in any organization and personal Microsoft accounts.
    2. Authentication, Add a platform, Mobile and desktop applications, with http://localhost as the redirect
       address.
    3. API permissions: Microsoft Graph, delegated, Calendars.Read. Some organizations need an administrator to
       consent.
    4. Copy the Application (client) id into App id and the Directory (tenant) id into Tenant here (an empty
       Tenant means any work account), and press Save.

  **Work and school accounts at Microsoft.** Many organizations do not let their people approve an app
  that reads calendars: the browser then says that an administrator has to approve. Settings, Calendars,
  Copy a link for your administrator puts the address on the clipboard at which they approve Anotaçaí once,
  for everyone in the organization. An administrator who would rather not approve an app of someone else
  can register one inside the organization (the steps above) and hand out its App id and Tenant: for an
  organization that is the safer of the two, since nothing then depends on this project's registration. Microsoft
  shows the project's registration as unverified: only a registered business can be verified there.
  Personal accounts (outlook.com and the like) need none of this.

  The sign-in talks to Google and Microsoft directly; it does not use a system proxy.
- **Calendar links (ICS).** Paste a calendar's secret address (`https://...`) under Add a calendar link. The
  address is kept encrypted and is never shown again; only the name you give it is. Links are read every two
  minutes. A link may carry no attendees or responses: then rules by attendee fail closed (a never-record
  rule by attendee is taken to match) and speaker names from the invite are missing.

The list refreshes every two minutes, when the computer wakes and with Refresh now. Without network it keeps
the last list and marks it as old.

## Using it

- **Menu bar:** the next meeting and its countdown, `● REC` and the time while recording. Click for the
  popover (today, tomorrow folded, Join and Rec per meeting, Start recording now, Settings). While a recording
  runs the popover says so in a bar at the top, with Pause and Stop, and offers no second one. Right-click for
  the menu: Import audio or video..., Transcribe again, Launch at login, Quit, and Live transcript and notes while
  recording. That window has the buttons of the recording in the bar at its top: since when it records, Copy
  notice, Pause or Resume and Stop, and Start recording when none runs, with the hotkey shown on Pause, Resume
  and Start. Paused, the bar says so and is no longer red; the notes are saved all the while.
- **Reminder:** a card in the corner a minute before (Settings, Reminders), with Join, Join and record,
  Dismiss, and Brief when one was written. Meetings at the same time share one card.
- **Hotkeys** (Settings, Hotkeys): join next `Control+Alt+J`, start or stop recording `Control+Alt+R` (it
  starts when nothing records and stops a recording or a paused one), pause `Control+Alt+P`, and a video's
  sound `Control+Alt+V` (it starts one, and stops the one it started; another recording is left alone), and
  dictation `Control+Alt+D` (held by Anotaçaí's helper on macOS and by its key script on Windows, which say
  when the key comes up). To change one,
  click it and press the new keys; Backspace turns it off and Escape keeps it as it was.
- **A video's sound:** `Control+Alt+V`, or Record a video's sound in the menu, records the Mac's sound alone,
  never the microphone, so the room is not in it; every sound the Mac plays is (a notification too). With
  Accessibility allowed (Settings, Dictation), the recording is named after the window in front, and a
  browser's page goes in the file as `link`, without its query or fragment (only YouTube's video id stays),
  with the app as `app`; otherwise it is called Video. When it
  stops, the name window asks as for any recording made by hand. The transcript has Others lines only.
- **When the sound from the computer stops:** while recording, Anotaçaí checks every second that the system
  audio's stream is still there. If it has ended (or gives no sound frames at all for 5 seconds, not while
  paused or asleep), it is opened again at once, and a notification says so, once a recording, without the
  meeting title: a few seconds of the other side may be missing. If it stops again in the same recording, it
  is tried again as any stream that ends is (three tries in a row); if those fail, the tray and the live window
  say "The sound from the computer stopped", with one notification, and the other side is not recorded until a
  new recording (a wake from sleep also opens it again). A computer that plays nothing gives silence, not a
  stopped stream, and is left alone: a muted call is not a fault. At the end of each recording the log gets one
  line of counts (seconds per level band, per side), to set the silence level from real use later; it holds no
  sound and no words.
- **Dictation** (macOS and Windows): hold `Control+Alt+D`, talk, and let go; or tap it, talk, and tap it again. What you
  said is typed where the cursor is, in any app, and the clipboard gets back what it held. Escape drops it, and
  it stops by itself after two minutes. A short sound says when the microphone hears (Settings, Dictation). The
  menu bar says Dictating while it listens. It is off while a recording runs, and a recording that starts or is
  resumed drops it; while a recording is paused it works, since the recording hears nothing then. The audio and the text stay in memory and are never written or logged; the speech model runs in a process
  of its own, which ends after five minutes without a dictation. It needs Accessibility: Settings, Dictation has
  Allow... and Test paste, which types `Anotaçaí can type here.` into the field you click within 3 seconds. Into
  a password field, or without Accessibility, nothing is typed and the text is left on the clipboard.

  **On Windows** there is nothing to allow. The key is held, and the text typed, by a small PowerShell script
  that comes with the app ([resources/win/anotacai-keys.ps1](../resources/win/anotacai-keys.ps1)) and is run by
  Windows' own PowerShell: the app ships no program of its own for it. The script runs while the dictation
  hotkey is set (about 75 MB of memory, measured), reads no key but the hotkey's own after it was pressed and
  the modifiers before a paste, and writes and logs nothing. The text goes to the clipboard, marked to stay
  out of the clipboard history and the cloud clipboard, Ctrl+V is sent, and what the clipboard held comes back
  when it was text, formatted text, files or a picture (other kinds are not put back). What differs from the
  Mac:
  - A window that runs as administrator takes no keys from another app: nothing is typed there, the text is
    left on the clipboard, and a notice says so.
  - A password field is typed into like any other field: Windows has nothing that tells them apart for every
    app.
  - Where PowerShell is restricted (some organizations do that), the key cannot be held with its release:
    a tap starts and a tap stops, the text is left on the clipboard for you to paste, and Settings, Dictation
    says so.
  - The strip asks Windows to leave it out of captures (Windows 10 of 2020 and later; before that a capture
    shows a black box in its place).
- **Naming:** when a recording made by hand stops, a small window asks for its name; the file keeps the date and time and takes the name (`2026-11-24 1545 Quick sync with Ana.md`). Escape keeps "Ad hoc meeting". The popover lists the recent ones with Rename. Meeting recordings are named after the meeting.
- **Recording** never starts without your click, unless an auto-record rule matches: then, when a call is
  live during that meeting (the microphone watch sees it for 5 seconds), it records by itself and a
  notification says "Recording started by a rule", with Stop. Never when a never-record rule matches too,
  never twice for one meeting, never after you stopped it. Where the microphone watch is off (Windows can say
  so in Settings, Reminders) nothing starts by itself. The red mark is shown the whole time.
- **The ask window:** when another app has had the microphone for 5 seconds, in a meeting or outside one, a
  small window at the top of the screen asks "Record this call?", with Record, Not this one and, for a meeting
  of your calendar, Never record this meeting. It stays on top, over every space and over a full-screen app,
  until you answer; it goes by itself when a recording starts, or once every other app has let go of the
  microphone for a minute (a mute or a change of headset is not the end of the call). One click on a button
  answers, and the call keeps the focus until you click. A click in the first 0.7 seconds after the buttons
  show is not taken, so one that was meant for the app under it does not record. Nothing records without a
  click that was meant. When the meeting it named has ended by the time you press Record, it asks again about
  what is on now instead of recording under the old name; when what is on now is never recorded, it goes and
  the popover opens. A notification asks the same; where notifications are held back (Focus) the window still
  shows. It is on your screen: people you share the whole screen with see it, and unlike the reminder card it
  also shows over an app that is in full screen.
- **When the call ends:** a recording during which another app had the microphone is stopped when its call is
  over. Once that app has let go of the microphone and nobody has made a sound for 15 seconds, on either
  side, the ask window says "The call seems to be over" and counts 30 seconds down: Keep recording keeps it
  (until an app takes the microphone again), Stop now stops it, and with no answer it stops by itself and a
  notification says so. What keeps it from stopping a meeting that goes on: while either side is heard nothing
  is asked, and a sound during the countdown takes the window away; the other side must have been heard
  before in this recording, so a recording whose system sound is refused or lost, or a meeting in a room, is
  not judged by a silence that says nothing; a pause, a sleep or a microphone watch that cannot tell asks
  nothing, and after a resume or a wake the 15 seconds start again. The limit: in a call where everyone,
  you included, is silent for 15 seconds while the call's app has let go of the microphone (some apps do
  when you mute), the window comes, and 30 seconds later the recording stops unless you press Keep
  recording. Settings, Recording has the switch.
- **The language of a recording:** each recording has a main language, Português, English or Automático,
  shown where it starts: under the buttons of the ask window ("Language"), beside each Rec and Start recording
  now in the popover, and beside Join and record on the reminder card (there as PT, EN, Auto). You can change
  it before you press; nothing starts until you do. It starts as English when someone on the invite is outside
  your mail domains (Settings, Recording), as Português when everyone is inside, and otherwise (a recording
  made by hand, a video, a meeting whose attendees the calendar does not give, or no domains set) as the
  language you used last; the very first one is Automático. The live window shows it at the top and lets you
  change it while it records: a change applies from then on. It is kept with the recording and in the meeting
  file as `main_language`. With Português or English set, a fragment of one or two words made only of fillers
  of the other language ("Yeah.", "Mm-hmm.", "So." in a Portuguese meeting; "É.", "Né?", "Tá." in an
  English one) is left out of the transcript, and so is a line of a single letter or only punctuation. Real
  short answers stay ("Sim.", "Não.", "É." in Portuguese; "Yes.", "No.", "Right." in English), and so do
  "Ok" and "Okay", anything of three words or more and anything with a digit. With Automático nothing is left
  out. Each line is judged by the language in force at its time. Only the file and the live window leave them
  out: the recording itself keeps every phrase.
- **Copy a recording notice:** while a recording runs or is paused, the popover's red bar has Copy notice
  and the menu has Copy a recording notice. It puts a short text on the clipboard for you to paste where you
  like, in the recording's main language: `Estou gravando esta reunião para as minhas anotações.` or `I am
  recording this meeting for my own notes.` (Automático offers both). Anotaçaí never types, pastes or sends
  it anywhere; the entry says Copied for a moment.
- **Never record this meeting:** each row of the popover and each reminder has it, and for a series also
  Never record this series. It adds a never-record rule for that meeting or series, which you can remove in
  Settings, Rules. Rec on any row is refused while a never-record meeting is on.
- **Held recordings:** a recording that a never-record rule came to cover (a rule added during it, or the
  switch above) is stopped and held: nothing is made of it and nothing deleted until you choose. The menu
  has a line for each, and Settings, Recording lists them with their titles: Keep transcribes it and writes
  its meeting file; Delete removes its audio and transcript, and the meeting file keeps your notes.
- **Delete this recording** (macOS only for now; not offered on Windows yet): a recording
  that is over can be deleted as a whole, from three places: the bar of the live window once it is over, the name
  question of a manual recording (Delete in place of a name), and beside each recent recording in the menu bar
  window. Nothing is asked after every stop, and nothing is offered while any recording runs or is paused, or for
  a held recording. Anotaçaí asks first, on the window you pressed it in, naming the recording; Cancel is the
  default. What can be undone: the meeting file (your notes and the transcript, and a summary) and the folder
  `images/<meeting id>/` with everything in it go to the Trash, where Put Back brings them back. What cannot: the
  audio, and Anotaçaí's own records of what was said and of the voices in app data, are removed for good, so a
  file put back has no audio left to transcribe again or to tell voices apart in. If the meeting file cannot go to
  the Trash (a disk without one, a folder that refuses), nothing is moved or removed and you are told why. If the
  file went and its pictures cannot, the rest is kept and you are told; delete it again, or Anotaçaí finishes the
  delete at its next start (then pictures that still cannot move stay in `images/<meeting id>/`, and you are told
  where). Cancel on that second question keeps the recording for good: nothing more is removed at any later start,
  and its meeting file stays in the Trash for you to put back. The next start finishes a delete only when Anotaçaí
  noted that the meeting file went to the Trash and the file is not in the meetings folder; in every other case
  (the file is back, it was never noted as moved, the folder setting changed, the folder cannot be read, the note
  cannot be read) it keeps the recording and tells you. A file you had moved away or deleted already is no failure: the rest goes, and you are told the file
  was not found. One whose transcript is still being written is deleted as soon as it is written, and the window
  says it waits; if Anotaçaí quits before then, the recording is kept. A voice you had named in that meeting stays in voice
  memory, which keeps one print per name with no link to its meetings (Settings, Speakers deletes them all).
  This is not the Delete of a held recording above, which keeps the meeting file and your notes.
- **Live window** (Anotaçaí Live): the transcript as people speak, and a notes pane saved into My notes. It
  can open by itself when a recording starts (Settings, Meeting files). It opens on the screen where you
  clicked to start the recording (the ask window, the menu bar window, the reminder card, the notification or
  the menu), even if the pointer is elsewhere by then; a recording started by a hotkey or a rule, or a window
  opened later from the menu bar window, opens on the screen the pointer is on. The first time it is 800 wide
  and nearly as tall as that screen (125 less), in the middle; after you move or resize it, it opens where and
  as you left it when that is the same screen, and at the size you left it, in the middle, on another one. It
  can be zoomed, and made no smaller than 560 by 400. Each line you start in its notes gets the time since the
  recording started in front, as `[00:12:07] `, the same count as the transcript lines (pauses included): the
  time the line was started, not of later edits. A paste of several lines gets one; Enter alone gets none until
  you type on the new line. It is plain text in My notes, which you may change or delete, and the summary is
  told what it is. Switch: Settings, Recording, Put the time in front of each line of my notes (on). After a
  pause the time on notes and on transcript lines goes on (real time since the start), while the time shown in
  the menu bar leaves pauses out.
- **Images in the notes:** Cmd+V with an image on the clipboard (a screenshot) and no text puts the image in the
  live notes as its own line, `[00:13:10] ![screenshot](images/<meeting id>/001310-1.png)`, standard Markdown that
  a viewer such as Obsidian shows; the time is always there, whatever the switch above says. The image is saved
  as a PNG in `images/<meeting id>/` inside the meetings folder (named by the meeting's id, so a new title of a
  manual recording changes nothing); Anotaçaí never deletes or moves it by itself, as it never deletes your
  notes: only Delete this recording moves it, with the meeting file, to the Trash.
  Small pictures of the images with their times show under the notes; a click opens one. A copy with text too
  (cells of a spreadsheet, a part of a document) pastes the text, as before. Pasting works while the notes can
  be typed: recording, paused, or held by a never-record rule; not after the recording is over. At most 15 MB
  (as PNG) and 50 million pixels an image, and 200 images a meeting. When an image cannot be saved (the meetings
  folder is missing or cannot be written, a limit is reached) nothing goes into the notes and the window says
  why; the image is not kept anywhere else.
- **Import:** drop one audio or video file on the popover, or use Import audio or video... for several.
  Accepted: wav, mp3, m4a, aac, ogg, opus, flac and webm, up to 2 GB, and the videos mp4, mov and m4v, up to
  20 GB on macOS (500 MB on Windows), all up to six hours. Only the sound of a video is kept. On macOS a video is
  first made a sound file by the system's `afconvert`, a little at a time, in Anotaçaí's own folder; that copy
  is removed once it is read.
- **Recovery:** after a crash or a force quit, the unfinished recording is found at the next start and
  finished into its file.

## Meeting files

One Markdown file per meeting in the notes folder, named like `2026-11-24 1500 Team Sync.md`. The day and hour in
the name, and `start` and `end` in the file, are those of this computer, whatever zone the invite was made in.
You can rename it and edit it: Anotaçaí finds it by its `id` and rewrites only what it owns.

```markdown
---
id: ...
title: Team Sync
start: 2026-11-24T15:00:00-03:00
end: 2026-11-24T15:31:10-03:00
recording_start: 2026-11-24T15:00:05-03:00
source: calendar
attendees: [{name: Ana Souza, email: ana@example.com}]
languages: [pt, en]
main_language: pt
speakers: [Me, Others]
summary: pending
---
## Summary
<!-- anotacai:summary -->
<!-- /anotacai:summary -->
## Action items
<!-- anotacai:action-items -->
<!-- /anotacai:action-items -->
## My notes
## Transcript
<!-- anotacai:transcript -->
[00:00:12] Me: ...
[00:00:19] Others: ...
<!-- /anotacai:transcript -->
```

`summary` is `pending` while the meeting waits to be asked or sent, `done` once Claude wrote the two sections,
`off` when it was not sent (the switch was off when it ended, or a rule never summarizes it) and `declined` when
you said Not this one. A version before 2026-12-01 does not know `declined` and skips a file that holds it.
`languages` is guessed from the text afterwards; `main_language` is the one you chose for the recording (`pt`,
`en` or `auto`), absent in files of older versions. Anotaçaí owns its frontmatter keys and what is between its markers. My notes and any heading you add are
yours. The time in front of a line counts from the start of the recording: `[00:00:00]` is its first second, and past a
day the hours go on (`[25:00:05]`). It is real time, so it goes on through a pause: after a 5 minute pause the
next line is 5 minutes later. `start` is the meeting's start (the event's, for a calendar meeting) and
`recording_start` is when the recording itself began: the clock time of day of a line is `recording_start` plus its
time. A file written before this version has no `recording_start` and keeps the clock times it has until its
transcript is written again (Transcribe again, or a name given to a voice), which also adds the key. The notes
server's `get_meeting` shows it as `recording start`.
Each line of the Transcript is a paragraph: what one person said with no pause longer than about two
seconds, at the time it began; a new speaker, the other side or a longer pause starts the
next line. The time of a line counts real time since the recording began, a pause included: after a pause of five
minutes the next line is five minutes later, as the times in front of your notes are, and a pause longer than
about two seconds starts a new line. Someone who goes on speaking gets a new line at the end of a sentence once the line has run half a
minute (a full stop followed by a word in small letters, as after "etc.", ends none), and after a minute at
the latest. That needs a time for each word, which the Parakeet model gives: with
the Whisper model, and in a recording made before this version, such a line ends only where a phrase does, so
it can run longer. The voices on the other side are told apart while the recording runs: once a voice was
heard for about five seconds its lines are `Speaker 1`, the next one's `Speaker 2` and so on, in the live window
and in the file, and what was `Others` before changes with them. That first telling works on pieces of about
three seconds, so where two people change, a word or two can be on the wrong side for now. About a minute
after the meeting ends the voices are told apart once more with all of the audio, and the file is written
again from that: a line then changes at the word where the voice changes, and a number can change too (it goes
by who spoke first; while it records, by who was heard for five seconds first). In that second telling a voice
that spoke under ten seconds in the whole meeting gets no number of its own: what it said goes with the voice
before it. For a meeting from the calendar the voices are held against the invite: when the voices that each
have 1% of the other side's speech or more are over the people invited by more than two, the second telling
is not used and the file stays as it was while it recorded. Settings, Speakers gives the
voices names after the meeting. A word or two said by someone else while a person goes on speaking stays in
that person's line, and a phrase too short to tell whose it is stays `Others` unless the same voice speaks
before and after it. This needs the speaker models (Settings, Speakers offers them when they are missing). The live window shows the same lines, and its pane follows the newest one while you are at its end. Scroll up to read and it stays where you are, with a Newest button under the lines; the button, or scrolling back to the end, follows again. A line `Me (possible echo)` is your microphone hearing the other side through the speakers; it is
kept, never dropped. If the folder is inside a sync folder such as iCloud Drive, Settings, Meeting files says
so.

In a meeting of two, the other side is one person. When a recording belongs to a calendar event that lists you
and exactly one other person, every line of the other side carries that person's name, while it records and in
the file, however many voices the telling apart made of them (one person on a bad line is often heard as
several). It needs no speaker models. The name is taken from the invite when the recording starts and kept in
app data with the recording; the meeting file gets no new key. It is used only where the event itself shows
who the other one is: the list of guests is whole, and either you organize the meeting or your own entry is in
the list. Calendar on macOS and a Google account say both; an Outlook account signed in directly says it only
for meetings you organize, and a calendar link never does, so from those a guest gets no name. Settings,
Speakers lists each voice of such a meeting with that name and "From the invite: the only other person"
beside it: Save confirms it for that voice, and another name typed there renames that voice alone, for when a
second person was in the room. Voice memory is not asked who such a voice sounds like, and learns from it only
what you save. A recording without an event, or of an event with more people, is as before. A guest that is a
group address (a distribution list) is nobody in particular: Calendar on macOS says that it is one, such an
invite gives no name, and the number of its guests is then no measure of how many voices the recording may
have. A Google or Outlook account does not say it, and from those a list as the only guest still reads as one
person. A name that only looks like a label Anotaçaí writes itself (Me, Others, Speaker 1), in letters of
another script or with l, I and 1 or O and 0 swapped, is not taken from an invite, and Settings, Speakers
refuses it when it is typed.

Names from the window of a call (macOS, Microsoft Teams; Settings, Speakers, on unless you turn it off). While
a recording runs and Teams is in a call, Anotaçaí looks at the call's window every three seconds. With People
open it reads the names of the participants and which of them Teams marks as speaking; with live captions on
it reads the name of whoever spoke the newest caption, when that is a name it knows from the People panel or
from the invite. A voice that spoke while one person was marked, at five looks or more and clearly more often
than when the voice was silent, is shown with that person's name, while it records and in the file, and
Settings, Speakers says "From the call window: who Teams showed as speaking" beside it: Save confirms it, and
another name typed there renames that voice. Your own names stand, a meeting of two takes its name from the
invite, and voice memory learns only what you save. What is read and what is not: names, and when each
person was marked, are kept with the recording in app data (`call-window.jsonl`, deleted with the recording
and when a held one is discarded); the words of a caption never leave the helper that reads the window, and
nothing else of the window is kept. It works only while People is open or captions are on in that call, and
with those closed the window holds nothing about the other people. So Anotaçaí opens People itself, for two
minutes (Settings, Speakers, "Open People in the call for two minutes by itself", on unless you turn it off):
once in a call, half a minute after a recording first sees the call, when People is closed and captions are
off, it presses the People button of the call bar, without the pointer or the keyboard and without bringing
Teams to the front; two minutes after the panel opened it presses the same button again, which closes it. It
is the only thing it ever presses in Teams. Who speaks for a quarter of a minute or more in those two minutes
can get a name; the people who only speak later keep Speaker and a number. Teams sometimes closes the panel
right after it opened (seen once, a press four seconds after joining): a panel that goes within ten seconds is
opened again half a minute later, three presses at most. If you close the panel yourself, or open Chat in its
place, it stays closed for the rest of that call, through however many recordings (a call is over a minute
after the other apps let go of the microphone); a panel you had open yourself, or captions that were on, are
left to you in the same way and never closed for you, and so is a panel in whose search field you are typing
when the two minutes end. A recording that stops inside the two minutes closes the panel first. What it did is
written to `diagnostics.log` in app data (`teams: people opened`, `people closed again`, `people gone after
612 s`), with no name. With the switch off it reads only what you opened. It needs
Accessibility (the same permission as dictation; macOS asks once if
it is not allowed yet), and it switches on the screen reader mode of Teams, which stays on until Teams is
quit. When Teams changes its window so that it cannot be read, no name is given until Anotaçaí is updated.
Zoom, Google Meet and Windows are not read.

- **Briefs:** ten minutes before a meeting (Settings, Notes) a brief goes to `briefs/` in the notes folder:
  attendees, the invite, links to past notes with the same series or people, and their open action items.
- **Daily digest:** the day's meetings, one-line summaries and action items, between
  `<!-- anotacai:start -->` and `<!-- anotacai:end -->` in `~/notes/daily/YYYY-MM-DD.md`, written at the first
  look of the day and again at 18:00. Nothing else in the daily note is touched.

Recording audio is kept in app data (`~/Library/Application Support/Anotacai/`) for seven days, then deleted.
The file `diagnostics.log` there is Anotaçaí's own log of a few things that have to be readable afterwards:
where the live window was dragged to, step by step, and what the voices of a recording were counted as. It
holds times, numbers and codes, never a title, a name, a note or a word of a meeting, and is cut back to its
newest lines when it passes 256 KB. Nothing sends it anywhere.

- **Rules** (Settings, Rules): never record, record by itself, full-screen alert, summarize without asking,
  never summarize, by title pattern, attendee email or domain, calendar, meeting size, starred, has a
  meeting link, or someone outside your mail domains. That last one needs Your mail domains (Settings,
  Recording) and an attendee list the calendar gives whole: when it cannot tell, never record stops
  automatic recording (the meeting is still offered, and you decide), never summarize blocks, and the other effects do nothing, as rules by attendee do. Enter only
  domains your organisation owns: a domain that strangers share too (a public mail service, or the end of many
  companies' domains such as `co.uk`) would count them as inside and make this rule wrong. The common ones are
  refused, but the list cannot be complete. Starred is what the calendar marks as high importance (Outlook through Microsoft 365 or an
  ICS link); the Mac's calendar does not say, so a meeting read only from it is never starred. Order does not
  matter: never record wins over record by itself, never summarize over summarize without asking, and a
  meeting that is never recorded is never summarized. Rules by calendar also hold for the meeting files: an
  ad hoc or imported meeting is in no calendar. Before you save, the page shows which of today's meetings the
  rule matches; a rule that cannot be used says why and is not saved.
- **Recording** (Settings, Recording): keep audio 7 days, forever, or delete it after the transcript; the
  address Gong's recorder is invited with; your mail domains (`example.com, example.org`: lower case, no
  wildcard, a domain under one of them counts as inside; the end of many companies' domains such as `com.br`
  and public mail services such as Gmail are refused), which set the language a recording starts with;
  the held recordings; and a Download button for Whisper
  large-v3-turbo (564 MB), which Transcribe again then uses instead of Parakeet.
- **Vocabulary** (Settings, Vocabulary): names and terms with what the transcription mishears them as. A
  mishearing is a correction rule after the transcription: each time it is heard it is written as its term, in
  the live window, the meeting file and dictation. A term alone changes nothing in the transcript; it goes to
  Claude with a summary, so the summary spells it right. They are not given to the speech model as hints:
  neither model takes them. Several terms can be added at once, one a line or one per comma (pasted from a
  list too); the page says which were not added and why (too long, typed twice, already in the list, the list
  full at 1,000 terms). One term added alone takes its mishearings as before.
- **Correct a word in the live window:** while a recording runs or is paused, select a wrong word (or a few
  words) inside one line of the transcript and press Correct this word. A small panel shows what was heard;
  type the term or pick one of yours, and Save (Escape or Cancel closes it). What was heard becomes one more
  mishearing of that term in the vocabulary, for this meeting and for later ones: every line of the window
  changes at once and the meeting file at its next write (within 5 seconds). It is listed in Settings,
  Vocabulary, where it can be removed. It is not offered once the recording is stopping or over, nor while a
  never-record rule holds it; it is refused, with the reason, when it would change nothing, when the text is
  already a mishearing of another term (remove it there first) or is another term, when the term is itself
  another term's mishearing, for one letter alone (two or more are taken), when the text runs across two
  phrases, when the vocabulary on disk cannot be read, and at the limits of the list.
- **When nobody speaks:** while recording, once nobody has spoken for a minute (Settings, Recording has the
  time), the ask window, the tray and the live window ask whether to stop, with Stop recording and Keep
  recording. Nothing stops by itself. It is judged by the speech detector the transcription already runs,
  not by how loud the room is, at any time and for any recording, also one made by hand. After Keep recording
  it asks again only once someone has spoken, and then after a silence twice as long, and once more twice as
  long (1, 2 and 4 minutes). It needs the speech model, and a transcription that keeps up with the recording.
- While recording in a call, the tray and the live window also say "No sound from the computer yet" when
  your side is heard and the computer plays nothing for 20 seconds, with where to check. Only while another
  app has the microphone, where Anotaçaí can tell: a recording with nothing playing is not told of it. Each
  notice also comes as one notification, without the meeting title.

## Summaries and Claude

Settings, Claude:

- **Summaries by Claude:** one switch, off by default. Off, nothing is sent to Claude and nothing is asked,
  whatever the rules say; a recent meeting is summarized only when you click its Summarize in the popover.
  On, each meeting is asked (a Yes or Not this one in the popover when the transcript is final), a rule that
  summarizes without asking runs at once, and a rule that never summarizes still blocks. Not this one is final,
  with the switch on or off: the file says `summary: declined`, and that meeting is not asked or offered again
  when Anotaçaí is opened the next time (to have it summarized after all, write `summary: pending` in its file
  yourself). Settings from before
  keep Off as off and Ask for each meeting as on; a settings file that never held the choice is off now, as on
  a new install (one written whole by Start fresh holds Ask for each meeting, and stays on). Always (the old third choice) becomes on, so those meetings are asked again: to skip the question,
  add a rule that summarizes without asking.
- **How Claude is reached:** Claude Code on this computer (no key; company policies for Claude Code still
  apply), or the Claude API with a key, kept encrypted and never shown again.
- Claude writes the Summary and Action items in the meeting's language. If you edited either section by
  hand, Anotaçaí stops instead of replacing it.

**Connect Claude to your meetings.** The same page shows the exact text to paste into Claude Code (a terminal
command, or a project `.mcp.json`) or Claude Desktop (`claude_desktop_config.json`). Anotaçaí never edits
those settings itself. The server reads the notes folder only, works while Anotaçaí is closed, and needs Node
22 or newer. It leaves out the meetings whose recording is held. Its tools: `search_meetings`,
`get_meeting`, `list_upcoming`, `get_brief`, `list_action_items`. A search finds words in titles,
summaries, your notes and what was said in the transcript, also in other Portuguese and English forms (decisão
finds decisões, planning finds planned); a hit in a transcript shows at most three short lines with the time
and the speaker of where it was said. Speaker names and times are not searched as words. The search keeps
about 150 MB of words in memory: past that (about a thousand meetings of an hour, measured on made-up ones), the
transcripts of the meetings that do not fit are not searched by words, and the answer says how many; a quoted
phrase still finds them. `get_meeting` with `include_images` true also sends the screenshots pasted into the
meeting's notes, as pictures Claude can look at: only those a line of My notes still points at, read only from
`images/<meeting id>/` of the notes folder, at most 6 in one answer, 5,000,000 characters each and 8 MB in all,
counted as the base64 text that is sent (about 3.75 MB of PNG for one), and none with a side above 8000 pixels; any left out are named, with why. These are the
limits of Claude's vision documentation (platform.claude.com, build-with-claude/vision, read 2026-11-28): 5 MB per
image is the strictest of its platforms (Amazon Bedrock), taken in its smaller reading (5,000,000, not 5 times
1024 times 1024); the Claude API itself takes 10 MB, one constant in
`src/mcp/pictures.ts` to change. They are sent only when Claude asks for them, and they show what was on your screen. Test the
server checks it. After pasting, restart Claude Code, or quit Claude Desktop and open it again.

## Raycast and anotacai:// links

`anotacai://join-next`, `anotacai://record-start`, `anotacai://record-stop`, `anotacai://record-pause` and
`anotacai://open-today`. Any program can open such a link, so `record-start` only opens Anotaçaí with its Rec
for you to click, and a meeting under a never-record rule is refused. Ready-made Raycast quicklinks are in
[raycast/](../raycast/README.md).

## Voice memory

Off by default. The switch is on Settings, Speakers, where you also name the voices of a meeting from its
invite list. When it is on, a voice you named is remembered in app data only, to label that person next
time, with a button to delete them all. A voice it knows well has its name without asking: while a meeting is
recorded, once that voice was heard for about ten seconds. When the voices are told apart again after the
meeting, the name stays in the file if that telling knows the voice as well (heard for ten seconds, and as much
alike); if it does not, the voice is Speaker and a number again and the name is at most suggested. The Speakers
page says "Recognised by voice" beside such a name; Save confirms it, and another name typed there replaces it.
A voice it knows less well is only suggested ("Sounds like"), for you to save. Voice memory learns from the
names you save and from nothing else: a name it gave by itself teaches it nothing, also when you rename another
voice that happens to carry the same name. A name it keeps that reads like one of Anotaçaí's own labels (Speaker
2, Others) is never given by itself. Names it already gave stay in the meeting files and beside the transcripts
in app data when you switch it off or delete its voice prints: change them on the Speakers page. Voice prints are data about other people, so it stays opt in. The
file is encrypted by the system, as the API key is; a file written in clear by an earlier version is encrypted
at the next start. Where the system has no encryption, nothing new is remembered.

## Privacy

- Audio, transcripts, notes, briefs, the digest and voice prints are kept on this computer.
- To tell the voices of a recording apart while it runs, a voice print of each few seconds of the other side is
  made and held in memory until the transcript of the recording is finished (or it fails, or is held or
  deleted). It is never written to disk: beside the transcript in app
  data only when each voice spoke is kept (`live-voices.jsonl`), and with voice memory on the name it gave a
  voice; no print and no word. Voice memory, which does
  keep prints, is a switch of its own and off by default.
- Text goes out to Claude in two cases only. A summary sends the transcript and notes of a meeting you
  allowed. A brief's short synthesis, only when a rule allows it, sends the meeting's title, time and
  attendee names and the summaries of past meetings that are done and not held; never the invite text.
- Once you connect Claude to the Anotaçaí server, Claude reads your transcripts and notes through it, on this
  computer, when you ask it to, and what it reads becomes part of that Claude conversation.
- No telemetry.
- Your calendar is read from Google or Microsoft by this computer, with read-only access, and stays on it.
- Calendar links, the Google and Microsoft sign-ins, the secret of a Google client of your own and the API
  key are encrypted with the system keychain. The addresses of the accounts you signed in to are in the
  settings file on this computer, in plain text, as the names of your calendar links are; they are sent
  nowhere but back to Google or Microsoft, to say which account a sign-in again is for.

## Windows

Windows is experimental: there is an installer ([install.md](install.md)), it also builds from the sources
([building.md](building.md)), and it has been used far less than the Mac app. Dictation works there too (see Dictation, On Windows). Its defaults: notes in
`%USERPROFILE%\Anotacai\meetings\` and `%USERPROFILE%\Anotacai\daily\`, the tray instead of the menu bar, and
the calendar by signing in to Google or Microsoft (see Calendars). Delete this recording is not offered there
yet, and names from the window of a Teams call are read on macOS only.

## Coming from Resenha

Until 2026-11-26 the app was called Resenha. The install and the first start bring an install of it over:

- `npm run install:mac` asks before it quits a running Resenha (never while it records, and it never kills it),
  installs Anotaçaí as `/Applications/Anotacai.app`, then offers to move `/Applications/Resenha.app` to the Trash.
  An identity file in `~/.config/resenha/` moves to `~/.config/anotacai/`.
- At its first start Anotaçaí moves `~/Library/Application Support/Resenha` to `Anotacai`, whole: settings,
  recordings and models. It refuses to start while Resenha still runs on that folder, and when the move fails;
  nothing is changed then. An `Anotacai` folder that is already there with no settings, recordings or models in
  it (a start that ended early leaves one) is kept inside the moved folder as `set-aside-at-move`.
- Right after, it rewrites the `<!-- resenha:... -->` marker lines in the Markdown files directly in the
  meetings and daily notes folders to `<!-- anotacai:... -->`. Each file is copied to
  `Application Support/Anotacai/migration-backup/` first. A file that cannot be rewritten stays as it was,
  you are told, and it is tried again at the next start.
- Anotaçaí is a new app to macOS: it asks for the calendar, the microphone, system audio and Accessibility again,
  and Start at login registers again. Remove the Resenha entry in System Settings, General, Login Items if it
  stays. Connect Claude again from Settings, Claude: the server is now called `anotacai`. Import the Raycast
  quicklinks again: the links are now `anotacai://`.

