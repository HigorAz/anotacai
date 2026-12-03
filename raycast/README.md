# Raycast quicklinks for Anotaçaí

One file per action. In Raycast, open the Import Quicklinks command and pick a file, or several.

| File | Link | What it does |
|---|---|---|
| `join-next.json` | `anotacai://join-next` | Opens the link of the meeting that is on, or of the next one within 15 minutes. Nothing else is ever opened. |
| `record-start.json` | `anotacai://record-start` | Opens the Anotaçaí window with Rec. You click Rec to record. |
| `record-stop.json` | `anotacai://record-stop` | Stops the recording. |
| `record-pause.json` | `anotacai://record-pause` | Pauses the recording. It never resumes one: resume from the menu bar. |
| `open-today.json` | `anotacai://open-today` | Opens the Anotaçaí window with today's meetings. |

Any program or web page on this computer can open a `anotacai://` link,
so a link never starts a recording by itself: `record-start` always waits for your click in Anotaçaí, and a meeting under a never-record rule is
refused with a notice. Links are limited to one of each action a second and five in ten seconds.

Anotaçaí must have been started once for the system to know its links. On Windows it registers them itself
when it starts.
