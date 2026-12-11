# Background mode

Splitkick can keep running when you close its window. Schedules then still
run, and Web Access and the MCP tools stay available. The window comes back
when you need it.

## The setting

Settings → General → Scheduled prompts → **Background mode**:

- **Keep running after the window closes.** Schedules run, and Web Access
  and the MCP tools stay available.
- **Quit when the window closes.** Schedules do not run until you open
  Splitkick again.

Until you choose, Splitkick keeps running while a schedule is enabled, and
quits when none is.

On Windows this needs **Show in menu bar**: the tray icon is the way back. On
Linux the setting is not available, and closing the window quits.

## How you can see it

- **A notification** the first time Splitkick goes to the background, for
  example: "Splitkick runs in the background · 2 schedules active · remote
  access on. Quit from the menu bar." Turn on **Background notification** to get
  it every time.
- **The menu bar icon** shows the state at the top of its menu:
  "Running in background · next: Morning report, in 2h 5m (11 Dec 14:00)" and
  "Remote access: on".
- **The Dock** (macOS) keeps the running dot. Click the icon, or open
  Splitkick from Finder, to get the window back.
- **When the window comes back**, a note lists the scheduled runs that
  finished while it was closed. Click a run to open its session.

## Quitting

- **⌘Q** with enabled schedules asks first: "Schedules will not run until you
  open Splitkick again." Choose **Quit** or **Keep running in background**.
  Tick **Don't ask again** to keep your answer; change it later in
  Settings → General → **Quit shortcut (⌘Q)**.
- **Quit Splitkick** in the menu bar icon always quits. It warns first when
  schedules are enabled or sessions are still running.
- **Restart to update** and a logout or shutdown never ask.

## Runs that continue after Quit

Agent runs that Splitkick started on their own process (for example Claude
runs) keep going after you quit. The macOS Dock then shows Splitkick as
"Running in Background". At the next start, a note says how many runs
continued while Splitkick was closed, and links to them.

Do not choose **Stop Running in Background** in the Dock menu if a run must
finish: it stops those runs.

## Only one Splitkick at a time

Opening Splitkick again (also with `open -n`) brings the running copy to the
front instead of starting a second one. Two copies on the same data would run
every schedule twice.
