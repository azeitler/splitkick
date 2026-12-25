# Changelog

All notable changes to Splitkick (formerly JeanZ, built on Jean) are recorded in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.8.1] - 2026-12-25

Built on Jean 0.1.73.

### Changed

- **Edit the run settings of a schedule.** Edit in the Scheduled view now also
  shows and changes the backend, model, provider, effort, mode and MCP servers.
  A change to Yolo asks for confirmation. (#121)

- **A schedule stays in view in the chat.** The banner of a scheduled prompt is
  now above the composer, so it no longer scrolls away in a long chat. (#124)

- **Schedule mark on session rows.** A session with an active schedule shows a
  small calendar mark next to its status, also while it runs or waits for you.
  The tooltip shows when the next prompt runs. (#124)

### Fixed

- **One run per session after a restart.** A message that waited in the queue,
  or came in right after a restart, could start a second agent for a session
  whose turn still ran, or could get lost. It now waits until that turn ends and
  then runs once, also on a server with no open client. The end of one run no
  longer marks another run of the session as cancelled, and a turn that survived
  the restart can be cancelled at once. (#197)

- **A restart no longer loses a message that was just sent.** A message sent a
  few seconds before an update restart or a quit could end as "Response lost".
  The app now waits up to 15 seconds until the agent of such a message runs.
  A message that comes during this wait is queued and sent after the restart.
  If the app ends before the agent started, the message is sent again once at
  the next start. (#183)

- **Session backup includes artifact versions.** The backup skipped the stored
  copies of artifact versions, so older versions could not be opened after a
  restore. It now copies them, each one once. The next backup adds the copies
  that are missing. (#177)

- **No tokens in the schedules file.** A schedule stored the configuration of
  its MCP servers, tokens included. It now stores only the server names and
  looks up the servers for each run, so a changed token also works. Existing
  schedules are converted at the first start. When a server no longer exists,
  the run goes on without it and its prompt says so. (#122)

- **An agent's schedule follows the mode of its session.** When you switch a
  session to a lower mode, the schedules that its agent made no longer run in
  the higher one. (#123)

- **Clearer schedule states.** The card of a wakeup that is paused, skipped,
  failed or moved to another time no longer spins for ever. "Every hour" asks
  for the minute only, Resume asks first when the time of a prompt has passed,
  and errors no longer show internal ids. (#123)

- **Find in chat keeps its matches.** After you left a session and came back, the
  compact chat view showed only the newest 10 prompts again. Find in chat then
  counted too few matches and could mark another one. The chat now shows the same
  prompts as before when you come back. (#200)

## [1.8.0] - 2026-12-23

Built on Jean 0.1.73.

### Added

- **Splitkick server for Linux.** The headless `splitkick-server` ships with
  every Splitkick release, in the app's version: tarballs for amd64 and arm64,
  each with a `.sha256` file, on the release `splitkick-v<version>`. Install it
  with `scripts/install-splitkick-server.sh` (system service or
  `--user-install`); without `--version` it takes the newest release. A missing
  or wrong checksum stops the install, and `--token-file` keeps the access token
  out of every process argument list. Connect to it from the app with Add
  server and its address and token. There is no Docker image, and the app does
  not install the server over SSH yet. (#105)

- **The server updates itself.** A server shows a newer Splitkick release in
  Web Access and installs it on Update & restart, after a SHA-256 check.

### Changed

- **macOS updates use Sparkle.** Splitkick on the Mac checks once a day and
  shows an update window with the release notes: Install Update, Remind Me Later
  or Skip This Version. It can also install updates by itself when you quit. The
  new version replaces the app only after the app has ended. "Update host" from
  Web Access still needs no click on the Mac and now shows the download progress.
  The update from 1.7.9 to this version still comes as the old toast. Windows
  updates do not change.

## [1.7.9] - 2026-12-22

Built on Jean 0.1.73.

### Changed

- **No update buttons in the window toolbar.** The update of this app and the
  update of a remote host no longer show a button in the toolbar. The update
  toast, the Updates button in the sidebar footer and the menu bar icon still
  offer them.

### Fixed

- **New sessions show in the phone History tab.** History listed only sessions
  that you had opened once, so a new session made on another device or by an
  agent was missing. It now lists every session by activity, like the desktop
  Recent tab. (#196)

- **Web Access shows the host update until the new version runs.** After
  "Update host" or "Update & restart", the page showed nothing more. It now
  shows each step like the desktop update: downloading, installing, ready to
  restart, restarting, and then "Host updated to …", or the error with a Retry
  button. After the host restarts, the page reconnects and reads the state
  again, also when it missed the updates while it was offline. A desktop host
  that already had the update downloaded now asks for the restart instead of
  restarting at once. (#195)

## [1.7.8] - 2026-12-21

Built on Jean 0.1.73.

### Added

- **See when a Claude login ends, and get a reminder before it.** Settings →
  Claude → Accounts and the usage view show the end of each login ("Ends in 12
  days") or "Expired", and the usage badge gets a dot near the end. Splitkick
  reminds you once 5 days before, once 1 day before and once when the active
  login has expired, with a Re-login button that fills in your address. This also
  works for remote servers and needs Claude CLI 2.1.318 or newer. (#192)

### Fixed

- **Queued messages leave the list after a reconnect.** When Web Access or a
  window of a remote server lost its connection (a phone screen lock, a laptop
  that sleeps) while a queued message started, the message stayed in the queued
  list after it ran. The app now reads the queue again when the connection is
  back. (#193)

## [1.7.7] - 2026-12-19

Built on Jean 0.1.73.

### Added

- **Update an outdated server from the server list.** A remote server with an
  update shows an Update button on its row, on its details page and in the
  Server connections dialog. The update runs on that server without opening
  its window, and the row shows the progress and the result. A desktop host
  asks for Restart when it has installed the update. A host that cannot update
  itself shows the reason instead. With two or more outdated servers, "Update
  all outdated" updates them together.

- **A session knows which session started it.** Tell a session "report this to
  the parent session", and it sends the message there.

### Changed

- **The phone project view shows one worktree with its sessions.** Worktrees
  shows the last used worktree with its sessions in the desktop's status
  groups, a dropdown to switch the worktree, and New session always in view.

### Fixed

- **Windows: no admin prompt for "only for me".** Installing and updating
  Splitkick for your own user no longer asks for admin rights, so an update
  needs no click on the computer. An install for all users still asks. (#152)

- **Windows: an update no longer stops with "Failed to kill Splitkick".** The
  installer now waits until the old version has ended, so you do not end up
  without a running app. (#180)

- **Queued messages start when the run ends.** A message queued for a busy
  session could stay in the queue when the run ended while a queue check
  was still busy. The check now runs once more.

- **Search results show the agent, star and pin icons.** Session results in
  the search had no marks. They now show the same icons as the sidebar.

- **The updater refuses an older version from a changed feed.** The app now
  compares the version in the signed package with the version that the update
  feed announces, and stops when they differ. (#181)

## [1.7.6] - 2026-12-17

Built on Jean 0.1.73.

### Fixed

- **Add to 1Password updates the existing item again.** In Settings → Web
  Access, Add to 1Password failed with "Item updatedAt must be >
  1970-01-01" when a Splitkick item for this server already existed. The
  item is now updated. (#190)

- **The Tailscale address is the 1Password item's main URL.** Add to
  1Password made the IP address the main URL and put it in the connect
  links. Now the best address for other devices comes first: the
  `tailscale serve` HTTPS URL, then the MagicDNS name, then the Tailscale
  IP, then the bound address. The MagicDNS name and the Tailscale IP are
  saved also without `tailscale serve`, when the server listens on them.
  Items saved with the old order are still found and updated. In
  Settings → Web Access, the 1Password section now comes after the
  Tailscale section and names the item's main address. (#190)

## [1.7.5] - 2026-12-16

Built on Jean 0.1.73.

### Added

- **Filter the Recent tab by state.** A switch on top of the sidebar Recent
  tab and the phone History tab shows All, Open (the default, without done
  sessions) or Needs me, each with a count; the choice is kept after a restart.

### Changed

- **Server connections: a row connects.** In the dialog of the sidebar
  footer's server button, a click on a server (or Enter) opens or shows its
  window. The row's button now opens the server's details in the Servers tab.

- **Window titles name the view.** Every view sets the window title (for
  example "Splitkick › Servers › Build server" or "Acme › my-feature ›
  session"), and the main window starts with "Local ›" while a server window
  is open.

### Fixed

- **Splitkick, not Jean, in visible text.** Errors and warnings about a
  remote server (wrong token, timeout, bad answer, version mismatch), the
  address placeholder of the add-server form and one MCP tool hint still
  said "Jean".

- **HTML previews in remote windows.** A fenced `html` block in a window of
  a remote server showed "Preview unavailable." The preview frame now comes
  from this app, as in a local window.

- **The cursor stays after a mention.** A key typed right after an inserted
  @ mention, # context or / skill no longer lands at the end of the text. (#184)

- **"Was updated" notice in Web Access.** After a server update, the notice
  could be lost when the connection came up before the page had loaded.

- **Session lists on Windows.** Listing sessions while one is saved no longer
  fails with "not found". (#153)

## [1.7.4] - 2026-12-16

Built on Jean 0.1.73.

### Changed

- **1Password: all accounts, no duplicates.** "From 1Password" lists
  Splitkick items from every account and vault, marks servers you already
  added, and notes a locked account instead of failing. "Add to 1Password"
  updates the existing item for this server wherever it is and says which
  account and vault it wrote to. (#190)

### Fixed

- **Session links on the phone open other projects.** On a phone, a tap on a
  link to a session in another project now opens that session. Before, the tap
  closed the open session and went back to the tab.

## [1.7.3] - 2026-12-15

Built on Jean 0.1.73.

### Added

- **Server look you can change.** The add and edit server form shows the group,
  color and icon from the connect link or the server. Edit them to set your
  own, which win in the sidebar and the server view, or reset to the server's
  values. (#187)

- **Filter for many servers.** The Servers tab and the server connections
  dialog get a filter by name, address or group when you have more than 8
  servers. The dialog keeps its title and Manage Servers in view. (#187)

- **1Password item has the connect link.** "Save to 1Password" now adds the
  full connect link (hidden, with token) and the same link without the token,
  both with group, color and icon. "From 1Password" fills group, color and
  icon too. (#189)

### Changed

- **Add server is a dialog again.** "Add server" and connect links open the
  add form in a modal. The main area and the sidebar stay as they are. (#187)

- **Server connections button is back.** The server button in the sidebar
  footer lists your servers as in the Servers tab. Manage Servers opens the
  tab. (#187)

- **History and Continue follow activity.** On the phone layout, the History
  tab and Home's Continue row sort the sessions you opened by their latest
  activity, so viewing a session no longer moves it to the top.

### Fixed

- **Claude re-login works in a remote window.** A click on the sign-in link in
  the login window opens the full URL in the browser on this computer, without
  a warning, and the code you paste goes to the server's CLI.

- **"Open System Settings" works again.** The Full Disk Access button in
  Settings opened nothing in the desktop app unless Web Access was running.

- **No run in a deleted worktree.** A message queued in a session no longer
  starts a run after an agent deletes the session's worktree, and the app log
  now records who deleted or archived a worktree.

- **No "Setup script failed" for a deleted worktree.** The toast does not show
  for a worktree that no longer exists, and "Debug in new Session" falls back
  to the project's base session when the worktree is gone.

## [1.7.2] - 2026-12-15

Built on Jean 0.1.73.

### Added

- **Sort the Projects sidebar.** A sort button in the Projects toolbar sorts
  the tree by manual order (the default), name or last activity, in both
  directions. The choice is kept. Phones get the same sort in Home → Projects.
  (#186)

- **Icon and color for folders.** "Icon and Color…" in the folder menu gives a
  folder an icon and a color, with the same picker as servers. A folder without
  them looks as before. (#186)

### Fixed

- **Session menu on phones.** The phone session header has a "…" button that
  opens the session menu (fork, move, rename, labels, pin, archive), with rows
  sized for touch.

- **A click on a server keeps the sidebar.** When a project or session was
  open, a click on a server in the Servers tab hid the sidebar and marked Home
  in the navigation.

- **Loading spinners turn again.** The spinner of "Loading session" and other
  loading labels stood still in three cases: after a click in a PDF or HTML
  report, while the desktop window had no focus, and with "Reduce motion" on.
  They now always turn, and slowly with "Reduce motion".

- **A chat says when messages may be missing.** In Web Access a chat could
  show an old state after the connection was gone or the phone slept. A line
  above the input now says that messages may be missing, that Splitkick
  checks for them, or that the check failed (with Retry). Messages that arrive
  get a "New messages" line and do not move your place in the chat. Sending
  stays possible. (#182)

- **The session list stays after a reconnect.** On a phone, the list of the
  worktree's sessions could become empty after the connection came back. (#182)

## [1.7.1] - 2026-12-12

Built on Jean 0.1.73.

### Added

- **Video reports.** A report can be a video (mp4, m4v, mov or webm) and plays
  in the Reports tab. (#176)

- **Group and sort the Reports tab.** A menu above the list groups reports by
  project or by the folder of their project, or shows one flat list, sorted by
  last update or by name. The choice is kept. (#176)

### Changed

- **Servers and Reports show a count in the navigation.** Servers counts all
  servers with Local. Reports counts all reports, and the count is blue while
  one is unread; before, only unread reports were counted.

- **The server list is compact and shows warnings.** Each server has two
  lines: the name and the address. A problem takes the place of the address:
  unreachable, access token rejected or missing, login proxy, HTTP blocked by
  macOS, or another app version. The tooltip has the version and the full
  text. "Open" marks a server that another window shows, and Connect
  and Show now look like buttons.

- **Report versions are in a popover.** The version button above the content
  opens the list, and the content uses the full width. The source sessions
  moved to the line below the title. (#176)

### Fixed

- **PDF reports show in the desktop app.** The app's content policy blocked
  the PDF frame. PDF reports now also show in Web Access. (#176)

- **An offline server stays in its group.** The list lost a server's group,
  color and icon while the server was offline or still being checked.

- **A wrong access token says so in Web Access.** With a wrong token in the
  link, the page could say that no token was provided: the app removed the
  token and then checked again without one. It now keeps the message "Invalid
  access token". (#179)

- **The Windows build passes its checks again.** Releases 1.6.6 and 1.7.0 had
  no Windows installer, because the Windows build stopped at code that only
  macOS uses and at tests that ran out of stack. The release checks on a Mac
  now also check the code for Windows. (#179)

## [1.7.0] - 2026-12-11

Built on Jean 0.1.73.

### Added

- **Automations.** Save a prompt with `{{param}}` slots, a session setup
  and a target (base checkout, a worktree, or a new worktree per run), then
  run it from the new Automations tab (Run now asks for the values), from an
  agent through MCP (`run_automation`, never in a higher mode than the
  agent), or on a repeat time. Each run is a new session; the automation
  lists its last 50 runs. (#175)

- **Reports.** Results you want to keep (an audit, a summary, a dashboard)
  now live outside sessions, in the new Reports tab, and stay when the
  session or worktree goes away. Every update with new content saves a new
  version; older versions stay readable and can be compared. Agents use the
  MCP tools `create_report`, `update_report`, `list_reports` and
  `read_report`; a session artifact has "Promote to report". Too large an
  input fails with a clear message instead of a silent cut. (#176)

- **Servers tab.** Server connections moved from the footer button to their
  own sidebar tab. Each server (Local and every remote) shows its versions,
  operating system, host, user, data folder, uptime, how it runs (desktop
  app, headless server, systemd service), Web Access and Tailscale serve,
  the AI CLIs with version, source and signed-in account, GitHub and Linear
  accounts, MCP servers, git, node, npm and the git identity. The server
  collects the details once and caches them; Refresh collects them again.
  No token or key is shown. Add, edit and delete a server in the tab. Each
  server has a Connect button (Show when its window is open) in the list
  and in the title bar. The list looks like the one in Splitkick Go: a tile
  with the server's color and icon and a status dot, the address, the app
  or server version, a warning when the access token is missing, and one
  section per server group.

- **Scheduled run sessions are grouped, and a schedule can keep only the
  last few.** Sessions that a schedule starts for each run are no longer
  listed with the regular sessions. They appear in a collapsed "Scheduled
  runs" group per worktree, sub-grouped by schedule, newest first, in the
  sidebar and in the phone list. A dot on the group header shows a run that
  waits for input, failed or is unread. Older run sessions are grouped too.
  The schedule editor has a new setting, "Keep run sessions" (All, Last 5, 10,
  20 or 50): after each run, the schedule archives its older run sessions.
  It never archives a run that is running, waits for input, is pinned or
  starred, or where someone replied. The MCP tool `create_schedule` takes
  `keepRunSessions`. (#174)

- **Background mode you can see and control.** A new setting, Settings →
  General → Background mode, says whether Splitkick keeps running or quits
  when you close the window. Until you choose, it keeps running while a
  schedule is enabled. A notification, the menu bar icon and a note when the
  window comes back show what ran meanwhile. ⌘Q with enabled schedules asks
  once. Opening Splitkick a second time brings the running copy to the
  front, so schedules no longer fire twice. (#173)

- **Give each instance a color, an icon and a group.** Settings → Web Access
  has a Color row (nine preset colors or None), an Icon picker (all Lucide
  icons, a search over names and tags, a Suggested row, or None) and a Group
  field (for example Home, Office, Servers) next to the Instance Name, also in
  the headless server's web UI. The connection link and its QR code carry them
  (`color=RRGGBB` without `#`, `icon=<lucide-name>`, `group=…`), and every
  authorized `GET /api/auth` answer has an `instance` object with name, color,
  group and icon. Splitkick Go uses them to tell several Splitkick instances
  apart and to sort them into groups. A space in a connection link is now
  written as `%20` instead of `+`, so iOS reads names with spaces correctly.
  (#167)

### Changed

- **The floating corner dock is gone.** Each of its items has another
  place: the sidebar footer has the usage popover, the toolbar search opens
  the command palette, and Archived is a nav item. On a phone, search and
  usage are tabs, and the session menu holds the GitHub, PR and alert
  links. The dock no longer covers the Home lists. ⌘U opens the footer's
  usage popover from every view, also in a chat. Without a sidebar
  footer (zen mode, phone), it opens Settings → Usage. (#162)

- **Sessions may change graphs by default; read-only is opt-in.** A session
  without its own graph permission and without a role now has `write`, not
  `read`, so it can update a roadmap when told to. A session started as
  read-only (`graphPermission: "read"` in MCP `create_session`, or set in the
  session graph panel) passes this on to every session it starts, unless a
  child is started with its own level. A session can start another one at
  any level, also above its own or the role's level. `manage` still needs
  its own level or a role. MCP callers without a session stay at `read`.
  The session graph panel shows "(default)" or the inherited read-only
  level. (#178)

- **Loading labels show a spinner and end without "…".** The session and
  project loading view and about 25 other loading labels (lists, history,
  branches, usage, search, save buttons) show a turning spinner next to the
  label. The label now reads "Loading session" instead of
  "Loading session…". Menu items that open a dialog keep their "…". With
  reduced motion the spinner stands still.

- **Save to 1Password works for an account without a default vault.** A
  guest account has no Private vault, so "Add to 1Password" failed. Before it
  creates a new item, Splitkick now asks `op vault list`. When the account can
  reach exactly one vault, the item goes into that vault (`--vault <id>`).
  With several vaults the default vault stays in use; when the create fails,
  the error names the vaults and says that a default vault may be missing.
  An existing item with the same title is still updated where it is. (#172)

### Fixed

- **get_usage and list_instances report an expired Claude login before a run
  fails.** When the Claude token expired and is not being renewed, or the
  usage API refused it (401/403), the usage fetch returned the old stored
  figures as if all was well. The stored snapshot now carries
  `authError` (`kind: "auth_failed"`), its `claude_accounts` entry shows the
  error, and for the active account `errors.claude` is set with
  `source: "usage"`, also before any run has failed. A failed run's record
  still wins. A clean usage fetch clears it. (#171)

- **Closing the last window warns only when a run would stop.** Closing the
  last window asked for confirmation for every running session, also for
  Claude runs that keep going after the app quits. It now uses the same rule
  as Cmd+Q, the app menu and the tray icon: it warns only when a run would
  stop with the app (OpenCode, Cursor, Codex on Windows). Detached runs are
  picked up on the next start.

- **The main window no longer reloads by itself when the Mac is overloaded.**
  The window watchdog ended and reloaded a window that did not answer two
  pings within 8 s each. On an overloaded Mac (for example a load average
  far above the CPU count) the whole app stalls, so a healthy window could
  not answer, and the reload lost its state and added load. Nearly all
  watchdog reloads in the logs came from such stalls. A missed answer now
  counts only when the wait for it ended on time and the load average is at
  most twice the CPU count; otherwise the log says why it was not counted. A
  window that really hangs is still recovered once the Mac runs normally.
  (#169)

- **Add remote warns when macOS will block a plain HTTP address.** The macOS
  app cannot open plain `http://` addresses with a full domain name, such as
  `http://box.tail1234.ts.net:3460`: App Transport Security blocks them, while
  IP addresses, short host names and `.local` names work. Add remote and the
  onboarding remote step now show a warning at the URL field for such an
  address and recommend HTTPS, for example `tailscale serve --bg 3460` on the
  host. Save stays possible. When such a connection fails, the error names
  this cause first instead of CORS or a login proxy. The SSH install text and
  the headless server guide recommend `tailscale serve` over plain HTTP. (#166)

- **Retry on the loading view shows that it works.** On a slow or lost
  connection, Retry on the session or project loading view sent a new
  request, but the view stayed the same: the same text and the same Retry
  button, and after an error the same error until the new answer came. The
  tap seemed to do nothing. Retry now starts over: the view says that it
  loads again and hides Retry until the new request ends or takes too long.
  Then it shows the loaded view or the error. The project view now also
  retries the project list when it waits for it.

- **`/api/auth` answers at once again.** It read the preferences file on every
  call to get the instance name, which took 2 to 15 seconds, so Splitkick Go
  showed a running server as not available. The instance name, color, group
  and icon now stay in memory and update when the preferences are saved.
  (#168)

## [1.6.6] - 2026-12-10

Built on Jean 0.1.73.

### Added

- **Prompts from another device show who sent them.** When a remote window or
  browser connects straight to this machine over Tailscale, each prompt it
  sends gets a small label with the Tailscale user and device (for a tagged
  device: the device and its tags). Splitkick asks the local Tailscale client
  (`tailscale whois`) about the connection's address, so a client cannot set
  the label itself. Prompts typed on the host, and prompts that come through
  `tailscale serve` or Cloudflare, have no label. The labels show only when
  the prompts of a session come from more than one sender. A prompt that waits
  in the queue keeps its sender until it is sent.

- **Agents can read and edit follow-ups, and you see each new one.** Two new
  MCP tools, `list_follow_ups` and `edit_follow_up`, let an agent read the
  follow-up list of a session and change the text of a note, mark it done or
  open, or remove it. When an agent or a graph request adds a follow-up, the
  follow-up popover of that session opens.

- **Add a remote connection from 1Password.** In Server connections → Add
  remote, the new "From 1Password" tab lists the 1Password items that "Add to
  1Password" saved on another machine. Pick one, and the form gets its name,
  URL and access token; when the item has several URLs, you choose one, the
  primary first. Nothing is saved until you click Save & Connect. The tab
  shows only in the desktop app with its local backend and when the 1Password
  CLI is installed, also in the onboarding.

### Changed

- **The chat's right-click menu shows the link first.** A right-click on a
  link in an answer shows the link at the top of the menu: a web address
  without `https://`, a file in the project relative to it, a folder with a
  trailing `/`. A long folder part is cut with "…" so the file name stays
  readable, and hovering the row shows the full link.

- **Retry a prompt that failed before any answer.** When a run fails (API
  error, failed login, crash) before the model answered, the error banner
  offers Retry and Edit message instead of Resume. Retry sends the same prompt
  again and removes the failed try from the chat, so the prompt shows once and
  no extra "continue" message is sent. When the failed prompt was the first one
  of the session, the retry starts a clean conversation.

### Fixed

- **App links in chat open on the phone.** A link such as
  `shareddocuments://…` (the iOS Files app), `sms:`, `facetime:` or `maps:`
  now goes to the operating system, in the iOS app, mobile Safari and the
  desktop app. Before, the link target was removed and a tap did nothing. A
  link with any other scheme now shows that Splitkick does not open it. (#164)

- **A folder whose name starts with # opens from an answer.** A path in code
  such as `#Outbox/` did nothing when clicked and showed
  `localhost://#Outbox/`: the app read the `#` as a jump mark on the page.
  A `#` in a path in code is now part of the name, so the folder opens.

- **Paths with dashes and spaces in their names become links.** In an
  answer, a path in code such as `Attachments/Appendix 1 - Signed form.pdf`,
  a folder such as `Inbox/2026-12-07 Acme - Offer/`, or a file name with
  spaces such as `Mail to Acme.md` stayed plain text. A dash between words
  was taken for a command flag, and a file name with spaces was not taken
  at all. Now they become links when the file exists, also when the answer
  names the file inside a folder it named before. A command flag (`-m`,
  `--force`) still keeps code plain.

- **The search respects the safe areas of a phone.** The search dialog now
  opens below the status bar or notch and ends above the home indicator. On
  a turned phone it stays between the side insets, and all of it is on
  screen. With the soft keyboard open, the list ends above the keyboard and
  scrolls to its last row.

- **The search finds message text on its first tab.** Text that only a message
  holds found nothing on the Quick tab: it said "No results found.", and the
  "Search messages" tab showed the count 0 until you opened it. A phone has
  no Tab key to switch tabs, so the search looked broken there. Quick now
  lists the message matches under "In messages", below the matches by name,
  and every tab shows its real count.

- **The offline note at the input says what happens.** It said that a message
  sent while offline will send when the connection is back. When the
  connection dropped again during the send, the message came back into the
  input instead, unsent. The note now says that the message is saved until the
  connection is back.

- **A run that fails to log in shows as failed over remote access and MCP.**
  When a Claude run ended at once because the login had expired,
  `get_session_status` said `completed` with no error, and
  `read_session_messages` returned only the prompt. Now such a run has the
  status `error` with `latestRun.error` (kind and text), `list_all_sessions`
  shows the error text, and `read_session_messages` returns the error as a
  message with the role `error` (the new role filter `error` returns only
  those). `get_usage` and `list_instances` report the last Claude login
  failure of an instance as `errors.claude`, and usage figures older than 15
  minutes are marked stale. A scheduled run that fails this way counts as a
  failed run and sends the notification. (#165)

## [1.6.5] - 2026-11-28

Built on Jean 0.1.73.

### Added

- **Web access shows how far its start has come.** While web access starts,
  a bar under the spinner shows how much of the app has downloaded, then the
  step ("Loading projects…", "Connecting…"). This works on the desktop layout
  and on the phone.

- **The app shows when it is offline.** In web access and in a window
  connected to a remote instance, the sidebar footer shows "Offline" while the
  backend cannot be reached. Without a sidebar (phone, hidden sidebar), the
  chat shows "Offline. Reconnecting…" above the input. A message sent then
  says that it is saved and will send when the connection is back. The desktop
  app shows "No internet. The models cannot be reached." while the computer
  has no network.

### Changed

- **Remote clients load projects and sessions with far less traffic.** In web
  access and in a window connected to a remote instance, each git status update
  and each project click made every client reload the worktrees and session
  lists of every project, about 600 KB with 80 projects. Now only the project
  that changed reloads, and a collapsed project in the sidebar loads only its
  worktree list. Opening a session no longer reloads the list of all sessions,
  and a finished turn or a reconnect loads only the newest messages instead of
  the whole history. On a slow link (400 kbit/s), opening a project went from
  19 s to under 2 s and opening a session from 51 s to 4 s. (#161)

- **Remote connections compress large answers.** Web access and remote
  windows now receive large answers (session lists, chat history) gzipped,
  several times smaller. The sidebar loads the worktrees of all
  collapsed projects in one request, the start of web access preloads only the
  chat on screen, and opening a session no longer loads its messages twice.
  On a slow link, opening a session went from 4 s to about 1.3 s.

- **The desktop app no longer stalls behind slow git fetches.** A git fetch to
  an unreachable remote could hold up the app's other requests until they
  timed out after 60 s. Commands now run side by side, and the fetches of one
  status check share one 30-second limit.

- **Web access starts with a third less to download.** The first visit after
  each release no longer downloads the terminal code (about 270 KB); it loads
  when you first open a terminal. On a slow link the app shows about 5 s
  sooner.

### Fixed

- **A submitted prompt is never lost.** Every prompt is now saved on this device
  before the input is cleared, and stays saved until the backend has it. Before,
  a prompt was lost when the connection dropped or timed out during the send,
  when the app was reloaded or quit before an answer, when a message sent
  during a run could not reach the queue, when an answer to a question failed,
  and when a failed send found new text in the input. Now the prompt comes back
  into the input, or, when the input holds new text, it shows above the input
  as "Unsent message" with "Send again", "Edit" and "Discard". A prompt that the
  backend already has is not brought back, so nothing is sent twice. A failed
  edit of a queued prompt is kept the same way.

- **A session that loads slowly says so.** On a slow or lost connection, a
  session opened in web access showed only a spinner that did not move. The
  spinner stood still because the web client paused all animations when the
  browser window lost focus, and a phone does that for the keyboard or an app
  switch; only the desktop app pauses them now. A session that loads now
  shows a skeleton of the session view instead of a spinner. It covers the
  whole screen, so a tap cannot reach the list behind it, has its own Back,
  and says "Loading session…". After a few seconds it says "This is taking longer than usual…"
  or "Connection lost. Reconnecting…" and offers Retry and Back. A load that
  fails shows the error and Retry. Retry now also works when the first answer
  never comes.

- **A late answer no longer opens a session you left.** When you left a
  session before it had loaded (Back, or another session), it stayed queued
  and opened later, the next time you opened its project.

## [1.6.4] - 2026-11-26

Built on Jean 0.1.73.

### Changed

- **Move Session selects the worktree when there is only one.** After you
  pick a project that has a single worktree the session can move to, that
  worktree is selected and Move is ready. The current worktree and archived
  worktrees do not count. With more than one, you still choose.

- **The search keeps your sidebar tab when it lists the session.** Opening a
  session from the search (Cmd+K) switched the sidebar to Projects every
  time. Now Recent, Starred, To-Do and Agents stay when they show that
  session; the Projects tree still follows in the background. A session the
  tab does not list, and a project, show Projects as before.

### Fixed

- **A finished session no longer stays "running" in one window.** When a
  window missed the end of a run, the session kept its running state, the
  timer kept counting and a new message went into the queue. Each window now
  asks the host which sessions run when it gets focus, after a reconnect and
  every 30 s while a session runs, and corrects its state. (#163)

## [1.6.3] - 2026-11-25

Built on Jean 0.1.73.

### Changed

- **"Inject Session" in the Magic menu is now "Link a Session…".** It
  opens the Sessions list of Load Context and adds a link to the session you
  pick to your next message; the agent reads that session through the
  Splitkick MCP tools when it needs it. A tooltip on the item says so. The
  shortcut stays `J`.

### Fixed

- **A queued message no longer comes back into the input after "Send now".**
  When "Send now" cancelled a run that had no output yet, the desktop app
  could send the queued message and then put the same text back into the
  input, and drop it from the chat, as if it was not sent. The late "undo"
  of the cancelled turn now leaves a newer running turn alone.

- **"Send now" on a queued message works again in every state.** The play
  button did nothing when this window had the wrong state for the session:
  it believed the session was idle while a run was active, or it had no
  worktree stored for the session. Now the button uses the worktree of the
  chat window, and it always asks the backend to cancel the run; the backend
  then sends the queued message. Each case that still stops the button
  writes a warning to the app log. The desktop queue path now has
  end-to-end tests.

- **Long Magic menu items stay left-aligned.** With a larger font or zoom,
  "Fork Session (same Worktree)" and "Fork Session (new Worktree)" wrap to
  two lines. The wrapped text was centred; now it starts at the left like
  the other items, and the icon and shortcut key keep their size.

## [1.6.2] - 2026-11-24

Built on Jean 0.1.73.

### Added

- **`@` mentions sessions, projects, worktrees, agents and connections.**
  The `@` picker in the chat input now has groups next to Files. Items of the
  current project and recent ones come first; a typed name moves the best
  matching group to the top. A mention inserts a markdown link
  (`splitkick://session/<id>`, and the new `splitkick://agent/<id>` and
  `splitkick://connection/<id>`) that the agent resolves with the Splitkick
  MCP tools, and that opens the object when you click it in chat.

- **Scheduled is a sidebar tab, and each schedule shows its runs.** The
  Scheduled tab lists every schedule with its next time and the state of its
  last run. Click one to see its settings and actions (pause, edit, run now,
  delete) and the runs it started: the last 10 (or all), each with its time,
  session, project and state (running, queued, waiting for input, completed,
  cancelled, failed, skipped). Click a run to open its session. Each schedule
  keeps its last 50 runs.

### Changed

- **Home groups projects by folder and uses up to three columns.** The
  projects on Home sit under the same folders, in the same order, as in the
  Projects tree; click a folder to collapse it. Home has one column in a narrow
  window, two (sessions, projects) in a medium one and three (To-Do and
  Starred, Recent sessions, projects) in a wide one, measured on the main area.
  Each column scrolls on its own and keeps its content clear of the scroll bar.
  The Home footer no longer counts folders as projects.

- **Archived is a sidebar tab.** Its panel lists "All projects" and every
  project that has archived worktrees or sessions, with their counts. Click a
  project to see its archived items in the main area and restore or delete
  them there; "Delete All" is in "All projects" only. A project's "Archived"
  row in the Projects tree opens the tab on that project. Phones keep the
  Archived dialog.

- **Agents start collapsed in the Agents tab.** Each agent row shows only
  itself and the count of the sessions below it; you open the agents you
  need, and Splitkick remembers which ones. The open/closed state of earlier
  versions is not carried over, so every agent starts closed once.

- **The Projects tree has no "Folders" and "Projects" rows.** Its root lists
  the folders, then the projects in no folder, in their saved order. New
  project and New folder are in the "+" menu above the tree, next to Expand
  all / Collapse all. Drag and drop works as before: reorder at the root, drop
  a project on a folder, drag it out above the folder row or to the root zone.

- **Projects has an open-folder icon in the vertical navigation.**

- **Web access uses the vertical navigation too.** In a desktop-size browser,
  Home, the tabs, Scheduled and Archived are in the navigation left of the
  panel, as in the app. The old sidebar with the Home row and the tab strip is
  gone. Phones keep their own tabs.

### Fixed

- **A Claude workflow runs until it finishes.** The Claude CLI stopped every
  background workflow 10 minutes after the turn that started it, so a long
  workflow never finished. Now the run stays active until the workflow is
  done and Claude has answered with its result; Cancel still stops it. The
  next message after a stopped workflow also no longer ends its run after
  two seconds while Claude keeps working.

- **A Claude question or plan ends the turn again, and the session waits.**
  Since 1.6.0 the run stayed alive while a question waited, and only the
  host's memory knew about it. A window that reloaded or reconnected, a
  remote window and web access could then show the session as running (the
  red "Yoloing" spinner in yolo mode), and a question could time out. Now
  the turn ends at the question, the waiting state is saved with the
  session, and the answer or approval starts the next turn as a new message
  that names the question. The turn ends without a kill: Claude records the
  question as closed, so it no longer reads "the session ended before this
  call's result was recorded" when it gets the answer (#159, #136).
  The note "The agent is paused" on a question or plan is gone: every
  waiting question is in that state now. A plan approval is a new turn again,
  with the build or yolo model settings.

- **A plan shows its Approve and YOLO buttons again.** A plan from 1.6.0 or
  1.6.1 whose wait timed out or paused showed no buttons, though the session
  still waited for approval; a plan approved inside its own turn showed them
  again after a restart. Only Claude's own approval now counts as approved.
  (#160)

- **Dragging the first project in a folder no longer moves it.** A drag that
  started on the first project of a folder and ended near its place moved the
  project to the end of the folder (or out of it). The folder now answers
  drops on its own row only, and a drop on the folder that already holds the
  project leaves it where it is.

- **The agent tree's toggle sits after the name.** As in the project tree,
  the chevron (on hover) or the count of hidden sessions follows the agent's
  name, a child session's name and "Previous Sessions", not the right edge of
  the row.

- **Agents and Graphs always show their count.** The navigation counts all
  agents and all graphs, like Starred. Before, Agents counted only the agents
  that were working and Graphs only open requests, so both were empty most of
  the time. The count turns blue when something needs you: an agent waits for
  an answer, or a graph has an open request. The tooltip says both, for
  example "3 agents, 1 running".

- **Collapsed navigation badges are centred and show 99+.** The count sits in
  the middle of its circle, and counts above 99 show "99+" instead of being cut
  off. Collapsing and expanding the navigation no longer animates, which made
  it lag.

## [1.6.1] - 2026-11-24

Built on Jean 0.1.73.

### Changed

- **Cancelling a run no longer asks first.** The stop button, the cancel
  shortcut and the canvas stop a running turn at once again; the output so far
  stays in the chat. The other destructive actions still ask.

- **Every level of the agent tree opens and closes.** In the Agents tab, the
  sessions an agent's current session started nest to any depth, and each
  row with children has its own toggle; a closed row shows how many
  sessions it hides. Splitkick remembers each row. Left/Right close and open
  a focused row in the desktop app, and a header button collapses or
  expands everything.

- **The development build no longer shows Jean's branding.** The dev build
  (`bun run tauri:dev`) shows the Splitkick icon with a DEV mark and the
  Splitkick version, publisher and copyright. The dev server serves the
  Splitkick page title, favicon and Home Screen manifest. The branding check
  also covers the user guide.

- **The agent row is the agent's current session.** A click on the row
  opens the session, and only the chevron opens and closes the tree. The row
  shows the session's status, and its context menu is the full session menu
  with the agent items (Rename Agent…, Agent Role, New Schedule…, Restart
  Agent, Remove Agent). Under it come the sessions it started, then a
  "Previous Sessions" group (closed by default) with the sessions earlier
  restarts left behind.

### Fixed

- **An unanswered question pauses the agent.** A Claude question or plan
  approval waits 10 minutes inside the run (was 25). Then Splitkick ends the
  run quietly, without a "timed out" answer that made the agent stop with a
  closing text. The card stays open with "The agent is paused — answering
  resumes it.", the session keeps waiting for you, and your answer resumes
  the session as a new message (`Answer to your question "…": …`; a plan
  approval in build or yolo mode). A run that ends while a question waits
  because the app quit or crashed uses the same path. (#155)

- **No running timer while a question waits.** While a question or plan
  approval waited inside a live run, the chat kept counting the run time and
  the compact view kept its spinner. Both now stop while the agent waits for
  you and go on after the answer.

- **The Agents count in the navigation matches the Agents tab.** It counted
  only runs this window had started. It now counts the agents whose current
  session runs, also a run resumed after a restart, and turns blue with
  "waiting for you" when one waits for input.

- **The reply after an answered question shows.** When a Claude turn asked
  a question, got the answer in the same turn and then ran more tools, its
  final reply was hidden: the chat dropped all text after a question, and
  the compact view folded the reply into a closed activity row. The reply
  now shows in full after the question, live and after a reload.
  (#154)

- **A turn with a sub-agent and a question keeps its order.** The chat
  drew the main-thread steps after a finished sub-agent inside the
  sub-agent's group, and moved a note into the question card although a step
  stood between them, where the answered card hid it. Each step and note
  now stays in turn order. (#157)

- **A message to a busy session is queued, not lost.** The Splitkick MCP
  tool `send_chat_message` answered "started" for a session with a run in
  progress, but the session refused the second send and the message was
  gone. Now the message goes into the session's queued prompts and runs when
  the current run ends, also when no window shows that session. The tool
  returns `{"status": "queued", "position": n}`.
  (#156)

## [1.6.0] - 2026-11-23

Built on Jean 0.1.73.

### Added

- **Vertical navigation.** The desktop app shows Home, the sidebar tabs
  (Projects, Recent, Starred, To-Do, then Agents and Graphs), Scheduled and
  Archived in a nav left of the sidebar, in place of the tab strip. Counts on
  Starred, To-Do, Agents, Graphs, Scheduled (active schedules) and Archived
  (archived items); a Collapse item shows icons only. Scheduled and Archived
  open their pages in the main area and are no longer rows in the Projects
  list. The sidebar toggle moves in front of back/forward; Home shows no
  sidebar panel and a footer with session stats. Web access and phones keep
  the tab strip.

- **Archived row per project.** In the sidebar tree, a project with archived
  worktrees or sessions shows an Archived row with a count as its last
  child. It opens the Archived page filtered to that project.

- **Agents open to show their sessions.** In the Agents tab, each agent row
  opens and closes. Under it: the current session with the sessions it
  started, then the sessions earlier restarts left behind (an archived one
  opens by restoring it). The session backup now also copies
  `agents.json` and `schedules.json`.

- **Instance Name in Settings → Web Access.** The name other Splitkick apps
  and devices see. Connection links and QR codes carry it, and another
  Splitkick takes it as the default name when it adds this server
  (`/api/auth` reports it). It is the same setting as the session backup
  device name; empty uses the computer name.

- **Add to 1Password.** When the 1Password CLI (`op`) is installed, Settings →
  Web Access saves the access URLs and the access token as a 1Password login
  item ("Splitkick – <Instance Name>"). A second click updates that item. The
  token goes to `op` on stdin, never on the command line. Desktop app only.

### Changed

- **Destructive actions ask first.** Every action and shortcut that deletes
  or loses work shows one shared confirmation: the title names the object,
  Return confirms, Esc cancels, and the key press that opened it cannot also
  confirm it. New: Delete Session, Merge PR, Remove Project, Remove Agent,
  cancel a run, delete schedule / checkpoint / git remote / remote
  connection / provider / saved context / artifact, reset a magic prompt,
  regenerate the Web Access token, orphaned-data cleanup, and uninstall from
  the Antigravity and Opinionated panes. "Archive Worktree" asks when the
  removal behavior is set to delete. Archive itself does not ask (it can be
  restored), and actions started by agents through MCP stay as they are.

- **⌘K puts an exactly named connection on top.** Type a server
  connection's full name in the command palette and it shows first, under "Go
  to Connection", so Enter switches to it. Partial names keep it in the
  Connections group. The arrow keys now wrap: Up on the first row goes to the
  last one, Down on the last row back to the top.

- **The file browser button moves to the left of the toolbar.** It sits after
  the git status of the worktree or session (or the project badges), behind a
  thin separator, instead of between the view's buttons on the right.

- **The side panel has a header and named tabs.** The header shows the
  active tab, the folder or session it shows, the tab's actions (Refresh on
  Files) and the close button. All tabs show their names: Files, Network,
  Graph, Artifacts. Network counts the linked sessions, Graph the graph nodes
  the session works on, Artifacts the session's artifacts. A narrow panel
  wraps the tabs onto two lines.

- **HTML previews in chat fit their content.** A ```html block no longer
  opens in a fixed 420 px box: the box takes the height the page needs, from
  120 px up to 70 % of the window, and scrolls inside above that. Dragging the
  resize handle still sets your own height; Reload measures again.

- **Server connections show whether a remote uses an access token.** A
  remote with a token has a lock icon; a remote without one has an open lock
  in amber, so an unprotected connection stands out. A tooltip on the lock
  explains it and how to turn on the token.

- **The follow-ups panel remembers its state per session.** Opening it in one
  session no longer opens it in every other session, and each session's open
  state is kept across restarts.

- **The session menu is grouped.** Right-click a session: Rename and Labels;
  then Star, Pin, Add to To-Do, Mark as Complete, Set Status and Mark as
  Paused; then Move Up/Down, Move to, Fork and
  Transfer; then Agent, Graph and Network; the native-CLI items; Copy Link and
  Copy Session ID; and Archive and Delete at the end. Both fork actions are in
  a **Fork** submenu (Same Worktree, New Worktree).

- **The Tailscale URL is labelled and listed last.** In Settings → Web Access,
  the URL served through `tailscale serve` now comes after the other access
  URLs, with a "Tailscale" label and a hint: HTTPS for devices in your tailnet,
  or open to the whole internet when Funnel is on. (#151)

### Fixed

- **Settings → Web Access finds a connected Tailscale.** On macOS the
  Tailscale app binary opened its GUI instead of the CLI when Splitkick was
  not started from a terminal, so the pane said "installed but not
  connected". Splitkick now forces CLI mode, calls the binary by its real
  name (`Tailscale`), reads JSON with a warning line around it, waits up to
  10 s, and reads large output without a stall. The pane names the state
  (stopped, needs login) or the CLI error, and the app log records the cause.

- **A queued message stays in the chat while its run works.** In a session
  with a cancelled turn among the loaded runs, a refresh that read the
  session before the backend wrote the new run removed the queued message
  from the chat until the run ended. A slow reload after the previous turn
  could do the same. The message stays now.

- **Claude questions and plan approvals stay in the same turn.** Splitkick
  stopped a Claude run the moment it asked a question or presented a plan, so
  the model got "the session ended before this call's result was recorded",
  wrote "No response requested.", and your answer arrived later as a new
  message. Now the run waits for you: the answer (also an "Other…" text and a
  note) and the plan approval go back as the tool result, and an approved plan
  goes on in build or yolo in the same turn. Approve and YOLO now show while
  the plan's run waits. A build/yolo override with another model still starts
  a new turn. Plan mode can also write its plan file again. A new message
  instead of an answer still skips the question. (#136)

- **A message that ends with a question ends with its time line.** The time
  and runtime line sat under the last text of a message, so tool calls or a
  question after that text (for example a skipped question) came after it,
  and the message looked cut off. The line now closes the message when
  anything follows the last text, also for a message with no text. (#136)

- **Edit connection on the "Couldn't connect" screen opens one settings
  pane.** A window for an unreachable remote mounted the Server connections
  dialog twice, so each open stacked a second pane on top. The auto-retry now
  also waits while a dialog is open, so it no longer reloads the window under
  an open form.

- **No more "Not in Tauri context" on remote instances.** While the
  connection to a remote instance or web access reconnected (for example after
  sleep, a network change or a suspended browser tab), every action failed at
  once with "Not in Tauri context". Actions now wait for the connection and
  run when it is back; with no backend at all, the error says "No backend
  connection".

- **A skipped question says "Skipped".** When you sent a new message instead
  of answering a question, the question card showed "Answered (details
  unavailable)". It now shows "Skipped", and its details say so. The check
  icon of a skipped question is gray; green stays for real answers.

- **"Check for Updates" answers in the app.** When a manual check finds no
  update, is busy or fails, the answer now shows in an in-app dialog in the
  app's own style, not in a native macOS dialog.

## [1.5.24] - 2026-11-22

Built on Jean 0.1.73.

### Added

- **Tailscale in Settings → Web Access.** The pane shows this machine's
  MagicDNS name and whether Splitkick is served through `tailscale serve`.
  A served HTTPS URL joins the Access URLs; Funnel shows a warning that the
  server is public. When Splitkick is not served, the pane shows the
  `tailscale serve --bg <port>` command to copy. (#151)

- **QR code of the connection link.** Settings → Web Access has a QR code
  button next to "Copy connection link". It opens a dialog with a QR code of
  the same `splitkick://connect?…` link, so the Splitkick iOS app can scan it
  to add the server. The code is made on this computer and shows only after
  the click, because it contains the access token. For plain HTTP to a host
  name, the dialog shows a hint to use the `tailscale serve` HTTPS URL
  (iOS blocks plain HTTP to host names). The served Tailscale URL has the
  button too. (#150)

### Changed

- **Neutral example in the MCP instructions.** The Splitkick MCP server's
  instructions and the `remote_tool` description now say "on my other Mac"
  and "Mac 2" as the example for another machine.

### Fixed

- **The update offer waits for the first start.** A background update check
  during the setup dialog or the feature tour showed its "is available" toast
  on top of them, and the toast covered the dialog's buttons. The offer now
  shows once the first start is over. (#148)

- **A node's title follows a rename.** When an agent renamed a graph node while
  its detail was open, the title field kept the old name. (#148)

- **Viewers clear the notch and the home indicator.** On a phone (web access
  and the iOS app) the file viewer, the image viewer, the full-screen diagram
  and chart, and the artifact compare dialog put their buttons and content
  inside the safe area: below the status bar and the Dynamic Island, above the
  home indicator, and clear of the side insets in landscape.

## [1.5.23] - 2026-11-21

Built on Jean 0.1.73.

### Added

- **Agents: one named session in a role.** An agent exists once, in the whole
  app or in one project, so you and other sessions can send it work by name
  ("Tell the Release manager to cut 1.5.23"). A new **Agents** tab in the
  sidebar, next to Starred, lists them. Create one there, or right-click a
  session and select **Make Agent…**. A global agent works in a folder that
  you select and shows in the Agents tab only. **Restart Agent** continues in
  a fresh session that gets the history of the old one. A schedule can target
  an agent and follows it through a restart: use **New Schedule…** on the
  agent, or Send later… / Repeat… in its session. New MCP tools: `list_agents` and
  `send_to_agent`; `create_schedule` takes `agent`.

- **Debug in new Session.** When a worktree setup script, a worktree creation
  or a run script fails, a **Debug in new Session** button starts a new session
  that gets the command, the working directory, the exit result and the last
  part of the output. The button is on the failed setup-script card, on the
  failure notifications, and in the terminal tab bar of a failed run script.
  When the worktree could not be created, the session opens in the project's
  base session. (#143)

### Changed

- **Agent profiles are now called Roles.** A role is a session preset
  (persona, model, permissions) that any number of sessions can use. Settings
  → Agents is Settings → Roles, and the menus say "role". Saved profiles and
  sessions keep working. The MCP `create_session` argument is `roleId`;
  `agentId` still works.

### Fixed

- **No more "ResizeObserver loop" error toasts.** The browser reports a
  postponed layout update as an error, and the app showed it as "Unexpected
  error". It is not an error, so it no longer shows or goes to the log.

- **Paths with spaces in inline code are links.** A path in backticks such as
  `Solar plan/Parts list.md` or `~/Library/Mobile Documents/notes` now
  becomes a link when it exists. A bare file name (`lib.rs`, `Cargo.toml`)
  does too. A command in backticks stays plain code, because it names no path
  on disk. (#145)

- **A repeating schedule no longer stacks copies of its prompt.** While a
  session waits (for example for an answer to a question), it does not run its
  queue. Before, each fire of a repeat added one more copy. Now a repeat adds no
  new copy while its earlier prompt is still queued: the fire shows as "skipped
  (the previous run is still queued)", and the next fire is planned as usual.
  "Run now" says the same. One-off schedules do not change. MCP
  `create_schedule` and the custom cron field also warn when a `*/N` step does
  not divide the hour or day: `*/45` runs at minutes 0 and 45, not every 45
  minutes. (#144)

- **An answered question no longer shows a second time.** While the next turn
  ran, the chat could draw the question you had just answered again, as an open
  form below the answered one. The live view now leaves out a question that a
  message above already shows. (#146)

## [1.5.22] - 2026-11-19

Built on Jean 0.1.73.

### Added

- **Paths in tool output are links.** In an expanded tool call (Bash, Grep and
  other raw output), a path that exists becomes a link: a folder opens in
  Finder, a file in the file viewer. A `grep -n` line such as
  `src/lib/a.ts:12:…` links `src/lib/a.ts:12` and opens the file (at the top;
  the viewer does not jump to the line yet). The right-click menu has
  "Open/Reveal in Finder" and "Copy path", as for paths in replies. The output
  text does not change, and a path that does not exist stays plain text. The
  check is one backend call per expanded output, with no search, and at most
  200 paths.

## [1.5.21] - 2026-11-17

Built on Jean 0.1.73.

### Added

- **Folder paths in a reply open in Finder.** A path in inline code
  (`` `~/Projects/app/docs` ``, `` `src/lib/` ``) becomes a link once the
  backend confirms that it exists; a token that only looks like a path stays
  plain code. A folder, from inline code or a Markdown link, shows a folder
  icon and opens in Finder (Explorer on Windows). Files still open in the
  file viewer. The right-click menu on a path has "Open in Finder" (folder) or
  "Reveal in Finder" (file) and "Copy path". Where Finder is on another
  machine (web access, phone, remote backend), a click on a folder copies its
  path. (#142)

## [1.5.20] - 2026-11-17

Built on Jean 0.1.73.

### Changed

- **A found update shows a toast, not a modal.** "Splitkick X is available"
  comes with an Update button, and the toolbar shows "Update available" until
  you install it. Check for Updates still opens the update prompt.

- **Questions take an own answer and a note.** A question from an agent now
  has an "Other…" row with its own text field, for when no option fits, and
  a separate Note field for extra context on any answer. Before, one text
  field was the custom answer and was cleared by a click on an option. The
  agent gets for example "Redis (note: keep the TTL at 5 minutes)".

## [1.5.19] - 2026-11-17

Built on Jean 0.1.73.

### Fixed

- **Windows gets the 1.5.18 changes.** The 1.5.18 Windows build stopped in
  its tests, so 1.5.18 shipped for macOS only. This release carries the same
  changes for Windows too.

## [1.5.18] - 2026-11-17

Built on Jean 0.1.73.

### Added

- **Star Splitkick on GitHub.** Help → "Star Splitkick on GitHub…" and a
  "Star on GitHub…" button in the About dialog open the repository in the
  browser. The sidebar's More menu item is now "Star on GitHub". (#130)

- **Image viewer: keyboard zoom and Open in browser pane.** In the image
  viewer, ⌘+ / ⌘− zoom the image and ⌘0 fits it again (Ctrl on Windows and
  Linux); the app zoom stays as it is while the viewer is open. A local image
  also gets "Open in browser pane", which shows the file in the browser pane
  (desktop app, local session only). A trackpad pinch now also zooms the
  image in the macOS desktop app, at the pinch point. (#48)

### Changed

- **HTML in the chat shows as a page at once.** A ` ```html ` or ` ```svg `
  block now renders as a sandboxed preview (scripts only, no network) as soon
  as it is complete; "Show source" in its header shows the code. Before, the
  code showed and the page needed a click on Preview.

- **Agents know the chat can draw diagrams, charts and HTML.** The chat
  rule now names the fenced blocks the chat renders: ` ```mermaid ` and
  ` ```vega-lite ` as diagrams and charts, ` ```html ` and ` ```svg ` with an
  inline preview. Before, an agent asked for an inline HTML page did not know
  it could show one.

### Fixed

- **Copy image works for local images on macOS.** The app's content policy
  showed `asset://` images but blocked reading them, so Copy image in the
  image context menu (and in the image viewer) failed for them.

- **HTML previews in the desktop app can no longer reach the app's IPC.**
  The preview frame ran on an app URI scheme, which Tauri treats as a local
  origin: only the secret invoke key stopped a preview script from calling
  app commands. The frame now runs on a loopback origin, and Tauri rejects
  every command from it. (#82)

- **The schedule list no longer sends MCP secrets to clients.** A schedule
  made in the composer stores the MCP config of that moment, with the env of
  each MCP server (tokens too). The schedule list, and the answer to create,
  edit, pause and resume, sent it to every client, also web access. Now
  clients get the schedule without the MCP config; the stored schedule still
  uses it when it runs. (#122)

- **Run now sends a one-off schedule once.** "Run now" a few seconds before
  a one-off was due could send its prompt twice: the scheduler also took it.
  Now Run now takes the one-off out of the list before it runs. Also, a
  repeating schedule that you delete while it runs no longer comes back
  paused when that run fails. (#123)

- **A new MCP schedule no longer deletes an earlier one.** The Splitkick MCP
  tool `create_schedule` replaced the session's earlier agent schedule
  without a word, so an agent that set up two schedules kept only the last.
  Callers without a session lost all but their newest. Now MCP schedules
  never replace another schedule; only a new `ScheduleWakeup` (`/loop`)
  replaces the session's previous wakeup. (#118)

- **Agent tool calls no longer move you to another session.** The Splitkick
  MCP tool `import_worktree` told the app to open the imported worktree, so
  the app left the session you worked in. Now it only adds the worktree to
  the sidebar. `create_worktree` now returns when the worktree is saved, so
  `create_session` accepts its id at once (before, the id was unknown for
  some seconds). (#137)

- **Turns that an agent starts get your MCP servers.** A message sent with
  the Splitkick MCP tool `send_chat_message` (and schedules, queued messages
  and auto-fix) started Claude with only Splitkick's own servers, so tools
  such as Playwright were missing for that turn. Splitkick now uses the same
  servers as a message you type: session choice, then project, then global
  default. (#103)

- **MCP servers of the active Claude account load.** Splitkick read the
  MCP servers only from `~/.claude.json`, also when another Claude account
  was active. Now it reads the `.claude.json` of the active account, as
  Claude does. Servers of type `http` and `sse` load like `stdio` servers.
  (#138)

## [1.5.17] - 2026-11-15

Built on Jean 0.1.73.

### Changed

- **A finished update download shows a toast again.** It has a Restart
  button and does not open a modal over your work. The toolbar's "Restart to
  update" button, the menu bar item and the system notification stay. Check
  for Updates still opens the restart prompt.

### Fixed

- **An open question is skipped as soon as the next turn starts.** When a
  turn started that this window did not send (MCP `send_chat_message` from
  another session, another client, the queue), the open AskUserQuestion card
  stayed live and clickable for the whole new turn. It changed to "Skipped"
  only when the next question came. Now it changes at once, and a message you
  type instead of an answer also skips it. MCP `send_chat_message` now returns
  `skippedPendingQuestion: true` when the session waited for a question.
  (#141)

## [1.5.16] - 2026-11-15

Built on Jean 0.1.73.

### Added

- **Connection links.** Settings → Web Access has "Copy connection link" next
  to the network URL. It copies `splitkick://connect?url=…&token=…`. Open the
  link on another computer, and Splitkick opens Server connections with "Add
  remote" filled in. Nothing is saved until you click Save & Connect.
  Splitkick now registers the `splitkick://` scheme with the OS. On Windows
  and Linux a second launch now hands over to the running app.

### Changed

- **Findings stay in the chat text.** Agents sometimes announced a result
  ("Erst der Befund:") and then printed it with `echo` in a shell command,
  where the chat shows it only collapsed, so the text looked cut off. Every
  chat send now carries a short rule: findings and results go into chat text,
  not into tool output.

- **Move to has a submenu.** The session menu's Move to lists the other
  worktrees of the session's project, so a move takes one click. "Other
  Project…" at the top opens the Move Session dialog as before. (#140)

- **Opus 5.5 is the default Claude model.** New installs start on Claude
  Opus 5.5 for chat and for the magic prompts that used Opus 4.8 (1M).
  Existing installs that still have the old Opus 4.8 (1M) default move to
  Opus 5.5 once. If you pick Opus 4.8 (1M) again later, it stays.

- **Artifacts also show in the chat reply.** The `add_artifact` MCP tool
  (description and result) now tells the model that the Artifacts tab does not
  replace its answer: it also embeds the image, quotes the key content or links
  the file in the reply.

- **Starred stays selected.** A click on a starred session opens it and keeps
  the Starred tab selected. The tree behind the Projects tab still expands to
  the session, so it shows there when you switch.

### Fixed

- **Remote windows with the browser open are found again.** Server
  connections did not mark such a window as open, and a click on its server
  failed with "a webview with label … already exists". The same window could
  also be missed by the Dock, the tray and the menu. A click now brings the
  window to the front.

- **Server connections in a remote window.** The dialog shows only the server
  of that window (version, Edit). It no longer opens other remote windows.
  "Manage all connections" brings the main window to the front with the full
  list open.

- **Pasted Web Access links fill in the token.** When you add a remote, a URL
  with `?token=` loses the token, and the token goes into the Access token
  field.

## [1.5.15] - 2026-11-13

Built on Jean 0.1.73.

### Added

- **Agent templates.** While no agent exists, Settings → Agents offers four
  templates to start from: Vision keeper (manage), Project manager (write),
  Worker (read) and Reviewer (read). A click saves the template as a new
  agent with its persona prompt, ready to edit. The New Session and Start
  session dialogs point to them.

- **MCP tools for sidebar folders.** `create_folder` (`name`, optional
  `parentId`), `move_project` (a project or folder into a folder, or back to
  the top level, at an optional `position`), `rename_folder` and
  `delete_folder` (empty folders only) let an agent sort projects into
  folders. They use the sidebar's own commands, so the sidebar updates at
  once, also in Web Access. Deleting a folder that is not empty now names
  what is inside.

- **Agents can label their session.** The new MCP tool `set_session_label`
  sets or clears the label of a session (the calling session when no
  `sessionId` is given). Without a colour, a label name that is already in use
  keeps its colour. The sidebar row, the session tab, the label filters and
  Home show the change at once, also in Web Access, and a label cleared from
  outside now disappears too. The MCP server instructions now name
  `rename_session` and `set_session_label`, so an agent asked to "rename your
  session and add a label" finds both.

### Changed

- **Sidebar tabs.** Starred, To-Do and Graphs are now tabs next to Projects
  and Recent, instead of sections pinned above the project tree. Home sits
  above the tab bar and shows on every tab. The tabs show counts (starred,
  To-Do, graph requests waiting for you) and an empty state; at the default
  width only the selected tab shows its label, the others are icons with a
  tooltip. The arrow keys, Home and End move between tabs. The selected tab is
  remembered. A click on a starred session switches to Projects and reveals it
  in the tree. The reveal now waits until the tree stops moving, so the row no
  longer ends up just outside the view.

- **GitHub CLI is optional.** Setup is complete as soon as one AI backend
  is ready. The GitHub CLI step has "Skip, I don't use GitHub", and the
  "Setup incomplete" banner and the startup wizard no longer ask for `gh`.
  Without `gh` (not installed or not logged in), GitHub features show
  "GitHub CLI is not set up" with a Set up action instead of a raw CLI error.
  Push to a linked PR falls back to a plain push, and background PR polling
  stays quiet.

- **Settings → Web Browser.** A new pane holds Browser for agents (was in MCP
  Servers) and Claude in Chrome (was in Claude). Claude in Chrome is off by
  default for new installs, with a hint to use Browser for agents.

- **No server choice in the first-start setup for now.** The onboarding no
  longer asks "Local or Remote" or mentions a Jean server; it goes straight
  to the local setup. Remote connections can still be added later in Server
  connections.

- **Remote install is off for now.** Server connections and the onboarding
  no longer offer "Install via SSH"; a remote is added with its Web Access
  URL. The install code stays and can be turned back on.

- **Find in chat is per session.** Each session keeps its own find bar:
  switching to another session hides it, and coming back shows the same
  search on the same match. Esc or × closes it for that session only.

### Fixed

- **Network tab shows only the sessions around this one.** It lists the
  session that started this one as a single row, then this session and the
  sessions it started. Sessions started by the same parent no longer show;
  open the parent to see them.

- **Session menu on the Home To-Do list.** A right-click on a row of the
  To-Do list on Home opens the same session menu as in the sidebar: rename,
  labels, star, pin, status, fork, move, archive and delete.

- **AskUserQuestion works on Windows again.** Every question failed at once
  with "Connection closed", and the answer never reached the agent. The
  dialog helper process crashed at its first call on Windows. A failed
  question now shows its error, not "Answer details unavailable after
  reload", and the form stays open: the answer goes to the agent as a new
  message. (#139)

- **First start is one linear flow.** Setup moves forward in one dialog and
  ends on its own Done step (it no longer closed itself after the last login
  and skipped Done). "Continue" then opens the feature tour. While setup or the
  tour runs, nothing else opens on top: the update prompt, the MCP intro and
  startup toasts with buttons (zoom tip, CLI and host updates) wait until the
  tour has ended, then come one at a time.

- **Feature tour fits any window.** The list scrolls inside the dialog, Skip,
  Back and Next stay visible (also at 600 px height and on a phone), and a
  step counter shows the progress. Back is new. Keyboard hints show only in
  the desktop app. The setup dialog and its login terminal also fit at small
  heights.

- **GitHub login in setup no longer loops.** When the login finished but the
  status check still failed, setup opened a new `gh auth login` again and
  again and hid the reason. Now it shows the error with Check Again and Log In
  Again. The error also names the cause: `gh` reports an unreachable GitHub as
  "token is invalid", so a saved login that GitHub did not confirm now says
  so (network, proxy or VPN, or a revoked token).

- **"Edit connection" works when a remote is unreachable.** The "Couldn't
  connect" screen replaces the app, including the sidebar where the Server
  connections dialog lives, so its "Edit connection" button did nothing. The
  screen now opens the connection's settings.

- **Notifications show again in the desktop app, and updates can be
  installed (#135).** Since 1.5.9 every toast of the desktop app sat below
  the bottom edge of the window: the app's security policy blocked the
  toast styles. Update downloads therefore ended with a Restart button that
  could not be seen. Toasts are visible again, and a finished download now
  opens the "Update Ready" prompt (Restart Now / Later), shows "Restart to
  update" in the toolbar and in the menu bar icon, and sends a system
  notification once per version. An update that was not installed is
  offered again at the next start. The updater cannot install on a normal
  quit: the package is kept only in the running app.
  To get this version from 1.5.9 to 1.5.14: after the download, restart
  with the Updates button in the sidebar footer (or Check for Updates… in
  1.5.13 and 1.5.14), or install the DMG.

- **A host update keeps its button in the toolbar.** Its notification
  says so, and the button stays there also with the sidebar hidden.

- **Find in chat stays on the match.** The chat no longer jumps back to the
  first match or to the bottom while a turn streams, new messages arrive or
  older messages load. Enter / Shift+Enter (and the arrow keys or buttons)
  move only to the next or previous match, and the match itself is centred,
  also inside long paragraphs and code blocks.

## [1.5.14] - 2026-11-11

Built on Jean 0.1.73.

### Added

- **Reorder starred sessions.** Drag a row in the sidebar's Starred section
  to a new place, or use Move Up / Move Down in its context menu
  (Alt+Arrow on a focused row in the desktop app). The order is saved and
  shared with Web Access.

### Changed

- **A star opens in the project tree too.** A click on a session in the
  Starred or To-Do section now also expands its project and workspace and
  scrolls the tree below to its row, once.

## [1.5.13] - 2026-11-11

Built on Jean 0.1.73.

### Fixed

- **Schedule times keep counting.** "in 2h" and "5m ago" in the Scheduled
  view and the chat banner changed only after a refresh. They now update every
  minute. (#123)

- **An HTML preview opens in view.** Preview on an HTML or SVG block in the
  last message opened below it, hidden under the input bar. The preview now
  scrolls into view above the input bar when it opens. (#81)

- **The schedules file is private.** `schedules.json` keeps the MCP config of
  each schedule, with the servers' tokens; it was readable by every user of
  the Mac. It is now written readable by the owner only, and an older file is
  tightened at start. Storing no tokens at all is still open. (#122)

- **No "--" for a missing 5-hour limit.** The floating dock and the burger
  menu showed "--|93%" for accounts without a 5-hour limit (verified Ultra).
  They now show "93%". (#126)

- **Check for Updates always shows its answer.** The answer was a toast,
  which did not appear on two machines, so the check looked dead. It is now a
  dialog: "You are running the latest version (…)", the error with its cause,
  or a note that an update is downloading. When an update is already
  downloaded, it opens the "Update Ready" prompt again with Restart Now,
  also after you closed it before. (#135)

## [1.5.12] - 2026-11-11

Built on Jean 0.1.73.

### Fixed

- **Labels can be renamed.** Manage labels → the pencil on a label now edits
  its name as well as its color; the new name reaches every session,
  worktree and pinned filter tab with that label. A name that another label
  has is refused. After Create in the worktree label dialog, the dialog goes
  back to the list instead of staying on the create view.

- **The usage badge counts only the limit of the session's model.** A full
  Fable limit showed 100% also in an Opus session, where it does not block
  anything. The badge now counts a model limit only when the open session (or
  the default, with no session) uses that model; the weekly limit for all
  models always counts. The popover still lists every limit. The menu bar
  figure uses the same rule with the default Claude model.

## [1.5.11] - 2026-11-11

Built on Jean 0.1.73.

### Added

- **Live usage for Claude accounts that are not active.** When such an
  account's token has expired, opening the usage popover or the Settings usage
  pane, or Refresh in the menu bar, asks the Claude CLI to renew it with one
  tiny request (Haiku, about 600 tokens), then shows the live figures. While
  that runs, the card shows the stored figures with "Updating…". Never for the
  active account, never while a `claude` process of that account runs, and at
  most once per token. (#134)

### Fixed

- **Check for Updates always answers.** It shows "Checking for updates…"
  at once, then the result; it gives up with an error after 30 seconds; and
  every step of a manual check is written to the app log: the menu click and
  the window it went to, the event, any early exit, and the result. (#135)

## [1.5.10] - 2026-11-11

Built on Jean 0.1.73.

### Added

- **MCP tool `rename_session`.** An agent can rename a session (its own or
  another one); a renamed session is never auto-named afterwards. (#132)

### Fixed

- **Claude accounts that are not active no longer show a red error.** Their
  token expires because only the active account runs, so the usage popover
  showed "Claude access token expired". It now shows the account's last
  usage with its age ("as of 9h ago"), or a grey "Not used recently" note
  when there is none. (#134)

- **A half-typed answer to a question is kept.** Text typed and options
  picked in a question form were lost when you switched to another session
  and back. The form now keeps them until you answer or skip (while the app
  runs).

- **An answered question closes on every device.** A question answered in
  web access (or on the desktop) stayed open and clickable on the other
  client while the next turn ran. Every client now takes the answer as soon
  as it arrives. (#133)

- **A session name given at create time is kept.** Auto-naming renamed
  sessions that were created with a name (MCP `create_session` with `name`, or
  the app) after their first turn, for example "Customer Coordinator" became
  "Customer coordinator charter setup". Now only a session with its placeholder
  name ("Session 3") is auto-named, and a rename while auto-naming runs is
  kept. (#132)

## [1.5.9] - 2026-11-10

Built on Jean 0.1.73.

### Added

- **The phone app starts fast and opens without the Mac.** Web Access
  on HTTPS (for example `tailscale serve`) now keeps the app on the device
  with a service worker. After iOS ended the Home Screen app in the
  background, the app frame shows at once, also on a slow link, and when the
  Mac cannot be reached you see Splitkick's loading screen, not a Safari
  error page. Sessions still need the server. After an update, the
  "Splitkick was updated" toast's Reload installs the new version. The API,
  the socket and previews are never cached. Settings → Web Access → This
  device shows whether the app cache is on and has Reset app cache. (#72)

- **An app skeleton while Splitkick starts.** Web Access shows the
  outline of the app (phone: title, session rows, tab bar; desktop browser:
  title bar, sidebar, content) with a spinning notch in the middle, in place
  of the "Loading Splitkick…" text. It paints at once, before the app code
  runs, and stays while the Mac cannot be reached. Views that load inside
  the app show the same notch. The desktop app starts as before. (#72)

- **Reload log for Web Access.** Settings → Web Access → This device
  counts how often the page started again after it ended in the background
  (on an iPhone: iOS ended the app), with the last starts and Copy log. A
  phone now lists Web Access in its Settings, with only this section; the
  server switches stay on the desktop. (#72)

### Changed

- **Each Web Access device keeps its own view.** A phone or browser
  reopens its own project, session and phone tab after a reload or after iOS
  ended the app, not the last view of the desktop. It also no longer moves
  the desktop's view: the open project, worktree, phone tab and zen mode in
  the shared UI state stay the desktop's. A phone never opens the
  full-screen chat route on start. (#72)

- **The Home Screen app is named Splitkick.** Remove the icon and add it
  again to see the new name.

## [1.5.8] - 2026-11-10

Built on Jean 0.1.73.

### Fixed

- **The menu bar figure shows the active Claude account.** It showed the
  highest figure of all accounts, so an account not in use could show 98%.
  The menu still lists every account. (#127)

- **The usage popover shows model limits such as Fable.** Each account card
  has a row per model limit (for example "Fable 100%"), with its reset time,
  in place of the old Sonnet row. The sidebar badge counts it too, so a full
  Fable limit shows as 100%. (#126)

- **Make active switches the Claude account for every session.** Old and
  open sessions use the active account on their next send, too; a session
  no longer stays on the account of its first run. Splitkick copies the
  Claude transcript into the active account's folder first, so the
  conversation continues. The model chip shows the account, the limit
  banner names it ("Account A: …"), the sidebar badge and MCP `get_usage` follow
  the active account. (#131)

## [1.5.7] - 2026-11-10

Built on Jean 0.1.73.

### Added

- **Menu bar icon with your Claude usage.** On Windows it is in the tray.
  It shows the usage of every Claude account (session, weekly and model
  limits, with the time to reset), lets you switch the account (Use
  account), refresh, open the window or quit. Turn it on or off in Settings
  → General → Show in menu bar. (#127)

- **Schedules run after you close the window.** While an enabled schedule
  exists, closing the last window keeps Splitkick running; the menu bar icon
  is the way back. Cmd+Q and Quit in the menu still quit. Settings → General
  → Open at login starts Splitkick when you log in, so a 07:00 schedule also
  runs after a restart. The schedule dialogs now say that runs need
  Splitkick to be running. (#119)

- **Mark sessions as To-Do.** Use the session menu, the To-Do button in
  the chat header, the phone menu, or Cmd/Ctrl+Shift+L in the desktop app. A
  To-Do section in the sidebar and on Home lists the marked sessions of every
  project, newest first, with the time of the mark. The check on a row clears
  the mark. The mark is on the session, so web access, remote instances and
  agents see it: `list_all_sessions` returns `todoAt`, and the new MCP tool
  `set_session_todo` sets or clears it. A move keeps the mark, a fork does not
  copy it, and an archived session leaves the list until you unarchive it.
  (#125)

### Changed

- **Starred and Graphs stay at the top of the sidebar.** Both sections are
  pinned above the list that scrolls, and scroll on their own when they use
  more than 40% of the height. Folders is now the first header that sticks.

- **The graph view formats text as the chat does.** Node descriptions, review
  requests and evidence show as Markdown: images, file links, movie links,
  code blocks and diagrams resolve, with relative paths from the graph's
  repository. Use "Edit description" to change a description. `file`
  attachments are links, and all attachment links follow the chat rules.

### Fixed

- **Memory problems can now be traced afterwards.** The memory log line adds
  the main process peak, the memory of CLI child processes, and chat messages
  held per page. A warning names the largest processes and is also kept in
  `memory-warnings.log`. Slow session loads and searches are logged. (#128)

- **Message search uses far less memory.** Search reads run logs line by line
  instead of holding each whole log twice (833 MB → 89 MB for one search over
  6.6 GB of sessions, 2.2 GB → 489 MB for ten at once). (#128)

## [1.5.6] - 2026-11-09

Built on Jean 0.1.73.

### Changed

- **A clearer usage popover.** Each Claude account is a card, the active one
  has a strong border and a solid Active tag, and the buttons have outlines.
  Each limit shows the time until it resets and the date, for example "Resets
  in 2h (Mon, Nov 9, 3:44 PM)". (#90)

- **The usage badge follows the open session.** It shows the backend and
  Claude account of the open session; with no open session, the default
  backend and the active account. It used the highest figure across all
  accounts and backends, so something not in use could turn it red. A backend
  icon shows the source, and "+1" or "+2" tells how many other signed-in
  backends the popover also shows. (#90)

### Fixed

- **A schedule into a deleted session pauses.** Archiving a session that
  never sent a message deletes it. A schedule into that session now pauses
  with "The session no longer exists" instead of vanishing (one-off) or
  failing at every run (repeat). (#115)

- **Paused schedules look paused.** The chat banner shows "paused" instead
  of the next run, and a session whose schedules are all paused is no longer
  marked Scheduled. The banner's last run has its full date, as in the
  Scheduled view. (#116)

- **A skipped one-off stays visible.** With Missed runs set to Skip, a
  missed _Send later_ stays in the Scheduled view, paused, with the last
  result "skipped". (#117)

## [1.5.5] - 2026-11-08

Built on Jean 0.1.73.

### Added

- **Send later and Repeat from the composer.** The arrow next to Send opens
  _Send later…_ (date and time, or In 1 hour / Tomorrow 09:00 / Monday 09:00)
  and _Repeat…_ (every hour, day, weekday or week at a time, or a cron
  pattern). The schedule keeps the toolbar settings of that moment: backend,
  model, provider, effort, mode and MCP servers. _Send later_ runs in this
  session, _Repeat_ in a new session in the worktree for each run; both can
  be changed. A schedule in Yolo mode asks for a confirm first, because it
  runs with nobody watching. A schedule whose session or worktree is gone
  pauses and keeps the reason. (#38)

- **Scheduled view.** The Scheduled row above Archived in the sidebar opens
  a list of every schedule in every project, yours and the agents': name,
  where it runs, the rule, the next run (in 2h, full date in brackets) and
  the last result (time ago, outcome and a link to the session it ran in).
  Pause, resume, edit, run now and delete each one there. (#38)

- **Settings explain how to set up more Claude accounts.** Settings → Claude
  → Accounts lists the steps: add a folder, log in on its row, make it
  active. It also says that a new folder starts without your MCP servers,
  plugins, skills and `CLAUDE.md`, and that a `claude` in a terminal still
  uses `~/.claude`. (#90)

- **Switch the Claude account from the usage popover.** With more than one
  Claude account, each account row in the usage popover (and in Settings →
  Usage) that is not active has a Make active button. New sessions use the
  active account; open sessions keep theirs. (#90)

- **Agents can schedule prompts.** New Splitkick MCP tools
  `create_schedule` (once at a time, or repeating by a cron pattern, into a
  session or a new session per run), `list_schedules` and `cancel_schedule`.
  An agent's schedule never runs in a higher mode than the agent's own
  session, and creating or cancelling is rate-limited. (#38)

- **Scheduled runs notify also with no window.** A scheduled run that
  finishes, fails or waits for input while Splitkick has no window shows a
  native notification; a click opens the session. With a window, also a
  hidden one, the usual session notification shows. A send that fails is
  shown as the last result in the Scheduled view. (#38)

### Fixed

- **A failed update check names the cause.** "Could not fetch a valid release
  JSON from the remote" now ends with what the release feed answered: the
  host and HTTP status (for example "github.com answered HTTP 504
  (text/html)"), a JSON parse error, a missing platform entry such as
  `darwin-x86_64`, or the network, TLS or proxy error. The Check for Updates
  toast and the host-requested update show it; the background check writes it
  only to the log. (#113)

- **A Claude login failure is an error, not a reply.** "Failed to
  authenticate …" and the other synthetic Claude API errors that end a run
  are no longer stored as the assistant's answer. The run ends in the error
  state with Claude's text, titled "Not logged in" for an
  `authentication_failed` (also when the text does not say so, e.g. "Invalid
  API key"), and Log in opens the login for the session's Claude account. A
  transient error the run recovers from (e.g. "Connection lost
  mid-response") still shows in the reply. Session naming and context
  summaries show the Claude error instead of the raw CLI output. (#112)

- **iOS web access: Send works with the keyboard open, the header is sharp,
  Queue is the main button.** A tap on Send, Queue or Cancel no longer takes
  focus from the prompt, so the keyboard stays open and the composer does not
  jump down under the finger, which made iOS drop the tap. A solid bar under
  the status bar stops iOS 26 from blurring the top of the session header.
  While a turn runs, Queue (or Steer) has the primary style and Cancel is
  secondary, on desktop too: it is what Enter does. (#114)

- **Scheduling into a session that never sent a message works.** Send later
  and Repeat failed with "Session not found" in a new session, and a Repeat
  into a new session per run could not queue its prompt. The schedule now
  finds the session in its worktree and creates its data on the first run.
  (#38)

## [1.5.4] - 2026-11-07

Built on Jean 0.1.73.

### Added

- **Start a session from an agent in the New Session dialog.** The dialog has
  an Agent choice under Splitkick Chat: "No agent" (default) or one of your
  agent profiles, with its graph permission, backend, model and the first
  line of its persona. Arrow keys move the choice on the desktop; "Edit
  Agents…" opens Settings → Agents. Right-click (long-press on touch) the "+"
  next to the session tabs, or use "New Session from Agent…" in the worktree
  menu or the canvas row menu, to open it with the first agent chosen. The
  session gets the agent's persona, permission, backend, model and default
  serves in one step, and shows the agent badge on its tab and canvas row.
  (#109)

- **Crash files and Help → Show Crash Reports.** A Rust panic now writes
  `crash-YYYYMMDD-HHMMSS-<pid>.log` (message, file:line, thread, version,
  process role, backtrace) to the log folder and to the app log, also from
  background modes such as the MCP stdio server. The last 20 are kept. Help →
  Show Crash Reports opens the newest one; Settings → General → Show Logs
  opens the folder on every platform. Release builds keep symbol names, so
  macOS crash reports are readable too. (#110)

### Fixed

- **Splitkick aborted when its web content process died.** A reply to a
  request that WebKit had already cancelled raised an Objective-C exception.
  wry catches that exception, but it cannot do so in a `panic = "abort"`
  build, so the app aborted (1.5.2 and 1.5.3, often after the liveness
  watchdog ended a hung content process). Release builds now unwind, so the
  exception is caught and a panic in a background task no longer ends the app.
  (#110)

- **Background MCP processes aborted after their Claude CLI went away.** The
  `--jean-mcp-stdio` child failed to write its reply, and then the failure
  message itself panicked on the closed stderr. These were the "Splitkick
  quit unexpectedly" reports from 1.4.1 to 1.5.1. (#110)

- **The app log no longer loses earlier runs.** The log was deleted each time
  it reached 40 KB. It now rotates at 5 MB and keeps 5 old files. (#110)

- **A pending question now holds the queue.** When a turn ended with
  AskUserQuestion, a queued message could still run, and the question was
  never answered. The app hears of the turn end before the backend records
  the open question; a session refresh in that gap cleared the waiting
  state, and the queue sent the next message. The backend now keeps queued
  messages while a question waits or a turn is not finalized yet. They run
  after you answer or dismiss the question, or when you choose "Send now". A
  queued message still skips a plan approval. (#111)

## [1.5.3] - 2026-11-06

Built on Jean 0.1.73.

### Added

- **Rename in the worktree right-click menu.** Rename was only on
  double-click and in the command palette. The menu item opens the same
  inline name field, also for the base worktree. (#106)

- **Artifacts: the files and links a session produced, in the left panel.**
  Agents register their outputs (a report, a screenshot, an HTML page, a
  preview URL) with the new `add_artifact` MCP tool. The left panel gets a
  fourth tab, Artifacts, with a count; the button with the same count next to
  the follow-ups button opens it. Click an item to open it: HTML and SVG in
  the sandboxed preview, other files in the file viewer, URLs in the in-app
  browser. The external button opens it outside Splitkick; remove one or clear
  all. Registering the same target again updates it. The list stays with the
  session through fork, move and transfer, and shows in Web Access and on the
  phone. (#107)

- **Artifact versions: history and diff.** When an agent registers an artifact
  again after changing it, Splitkick keeps a copy of the file as a new version
  (with an optional note on what changed). The Artifacts tab shows the version
  count; open the history to open any older version or compare two: a line
  diff for text, HTML, SVG and Markdown, two images side by side, the sizes for
  other files. Unchanged content adds no version. The copies stay with the
  session through fork, move and transfer. (#108)

## [1.5.2] - 2026-11-06

Built on Jean 0.1.73.

### Added

- **Browser for agents: Playwright, also in your own Chrome.**
  Settings → MCP Servers → Browser for agents chooses the browser your agents
  drive: Off, Agent Browser, Playwright (its own browser) or Playwright with
  your Chrome (the Playwright extension, with a clear warning that agents then
  act in your logged-in browser). Splitkick writes the server into every
  installed CLI (Claude, Codex, OpenCode, Cursor, Grok, Kimi, Antigravity) and
  does not add a second one next to a Playwright server you set up yourself;
  Take over replaces yours (a backup is kept). The extension's connection token
  lives in the macOS Keychain and reaches Playwright MCP only through its
  environment, never through a config file or a command line. Test connection
  checks the setup. Web Access shows the setting read-only. (#104)

- **Check for Updates… in the sidebar's more menu.** Windows and Linux
  have no menu bar, so the sidebar footer's more menu (…) now has the same
  update check as the macOS menu bar item, in the desktop app on every OS.
  It is hidden in Web Access and on a phone. (#100)

- **Each project shows its graphs in the sidebar.** Under the project,
  beside Pinned and Starred, a collapsible **Graphs** row lists the graphs
  stored in the project, then the graphs from another project or the
  instance that one of its sessions serves ("from …"). Rows show the open
  requests and unseen changes, open the graph on click and stay highlighted
  while it is open. The row is hidden when the project has no such graphs,
  and its open state is kept per project. The project view (also on a phone)
  lists the same graphs under Pinned. (#99)

- **The window comes back after macOS suspends Splitkick.** When WebKit's
  content process dies (memory pressure), Splitkick reloads the window itself
  instead of relying on Tauri's default, which could give up silently. After a
  wake, a resume from suspend, on window focus and once a minute, Splitkick
  checks that the window still answers; two missed answers in a row reload it
  (on macOS by ending the hung content process). A window that answers is never
  reloaded. You land on the same project, worktree and session, a toast says
  "Splitkick recovered from a display crash" with Copy details, and running
  sessions, terminals and run environments keep running. (#97)

- **Memory log and Help → Copy Memory Report.** Every 5 minutes (first
  one a minute after start) the log gets one line with the memory of the main
  process and of each WebKit content process, the child process count, and
  the sizes of in-memory structures that could leak (cached sessions, run-log
  tailers, CLI runs, terminals, event listeners, WebSocket clients and replay
  buffers, each page's query cache and DOM size). Above 4 GB the line is a
  warning. Help → Copy Memory Report copies the same numbers. (#97)

### Changed

- **Files, session network and graph share one side panel.** The file
  tree area left of the chat now has tabs: **Files**, **Network** and
  **Graph**. Network shows which session started which, for the session on
  screen, and updates live; click a row to open that session. Graph shows
  the session's graph card, or "Link to Graph…" for a session without a
  link. The Files button and Cmd+Shift+B open the Files tab; the Graph
  button, ⌘K "Toggle Graph Panel" and Cmd+Shift+G open the Graph tab; "Show
  Session Network", the "Started by" banner and the Network links in chat
  open the Network tab. The panel keeps its width and remembers the last
  tab. Tabs without a session stay visible but disabled, with the reason.
  The phone drawer has the same tabs, so the graph card now works on a
  phone. The session network dialog and the graph panel on the right are
  gone. (#98)

### Fixed

- **MCP tokens no longer show in `ps`.** Claude runs get their MCP
  config (with the Splitkick MCP token and the env of your MCP servers) as a
  private file that is deleted when the run ends, not as inline JSON on the
  command line. Detached runs pass env values through the environment instead
  of the launcher's shell command, and the Grok MCP servers file is owner-only.
  (#102)

- **A session's graph permission change now sticks.** Marking a session
  opened (which the UI does often), a cancel, run recovery on page load and a
  session resume each wrote back a copy of the session metadata read a moment
  before, so a permission change in that moment was lost. These writes now
  change the file under its lock and keep all other fields. (#101)

- **A page load no longer marks a starting run as crashed.** A reload or
  another Web Access client opened in the first moments of a run, before its
  CLI was registered, turned the run "crashed" although it went on running.
  (#97)

## [1.5.1] - 2026-11-06

Built on Jean 0.1.73.

### Added

- **Several Claude accounts, proof of concept.** Settings → Claude →
  Accounts lists the root install (`~/.claude`, which can now get a label such
  as "Personal") and more accounts, each with its own Claude config folder
  (e.g. `~/.claude-work`). One account is active: every new Claude run, magic
  prompt and auth check uses it, through `CLAUDE_CONFIG_DIR` in the process
  environment. Each account has its own Login button and status. A session
  remembers the account of its first run, and resume, forks and moves keep
  it, because the Claude transcript only exists in that folder; older
  sessions stay on the root install. Usage shows the limits of every account
  with its label and email, and the MCP `get_usage` tool returns them as
  `claude_accounts`. MCP servers, plugins and skills are separate per folder.
  No per-session or per-project choice yet. (#90)

- **Sessions read and change their graph links; managers link others.**
  "Link to Graph…" in the session context menu (sidebar, canvas tabs,
  Starred/Pinned rows; long press on mobile) and in the command palette opens
  a picker for every session: it shows the current links and adds or removes a
  node or a whole graph. The graph panel's "Serves" section uses the same
  editor, and "Toggle Graph Panel" on an unlinked session now offers "Link to
  Graph…". Over MCP, `get_current_context` also returns `serves` (with graph
  and node titles), `agentId` and the effective `graphPermission`;
  `set_serves` takes `add`/`remove` besides `serves` (removing a missing ref is
  a no-op) and returns the resulting list. With another session's `sessionId`
  it needs graph permission `manage` and a `reason`; the change goes into the
  graph's change log ("Changes since you last looked"), where it can be
  reverted. (#88)

- **Session network: see which session started which.** A dialog shows
  the tree around a session: its root and every session started from there,
  across worktrees and projects. Each row shows the name, project › worktree,
  backend and live status; archived sessions show greyed out. Click a row to
  open the session. Open it from "Network" in the "Started by" banner and the
  "Started session" inserts, or from "Show Session Network" in the session
  context menu. A small network icon marks linked sessions in the sidebar, the
  canvas tabs and the Starred/Pinned rows. Sessions on other devices are not
  shown; a root whose parent is not here says so. (#77)

- **Open the session graph panel from anywhere.** The "Graph" button now
  also shows in the full chat view, the command palette has "Toggle Graph
  Panel", and `Mod+Shift+G` toggles it (configurable in Settings →
  Keybindings). For a session that does not serve a graph node yet, the command
  explains how to link it instead of opening an empty panel. The panel stays
  desktop-only. (#84)

- **Project preset: Coding or Non-coding.** Project Settings → General
  has a new "Project Preset" select. Non-coding projects get the global
  system prompt without the GitHub issue search rule. Automatic is the
  default: git projects are Coding, plain projects are Non-coding. (#95)

- **Mention in chat for images.** Right-click an image in the chat thread and
  pick "Mention in chat" to attach it to the composer of the same session,
  like a pasted image.

- **Agents can use your other Splitkick instances.** Two new MCP tools:
  `list_instances` shows the connected instances (reachable, version) and
  `remote_tool` runs one MCP tool on one of them, for example "send a message
  to project X on my other Mac". Each instance answers a token-protected
  `POST /api/mcp/call`. One hop only; graph writes are refused across
  instances. Remote connections now live in the backend, their tokens in the
  macOS Keychain; the old browser-storage list moves there once at the first
  start. (#94)

- **Plain projects without git.** Adding a folder without git now
  offers "Add without git": a plain project with only its base session, for
  documents, notes and shared folders. Worktrees, git status, diffs, commits,
  pull requests and GitHub/Linear features are hidden for it; MCP git tools
  return a clear error and `list_projects` shows the kind. When the folder
  gets a `.git` later, Splitkick offers to switch it to a git project. (#93)

- **Failed sessions are marked.** When a run fails, the session gets a red
  alert icon in the sidebar and the chat shows what went wrong, with a way
  to go on: **Resume** and **Resume with message** after an API error
  (for example "API Error: 500") or a crash, **Retry** and **Edit message**
  when the message was not sent, and **Log in** when the login expired.
  Before, an API error looked like a normal finished run. The icon and the
  banner go away when the next run starts.

- **Windows installer: choose "only for me" or "all users".** The installer
  now asks where to install: `%LOCALAPPDATA%\Splitkick` (the default) or
  `C:\Program Files\Splitkick`. Updates keep the location of the existing
  install, also for installs made by 1.5.0. Users with admin rights now see a
  UAC prompt on every install and update, also for "only for me"; this is how
  the Tauri installer works in this mode.

### Changed

- **MCP `create_session` reuses the worktree's empty "Session 1".** A
  worktree created over MCP no longer ends up with an unused "Session 1" next
  to the agent's session. When the default session is the only non-archived
  session, was never sent or started, has nothing pending and was not claimed
  by an earlier `create_session`, the call takes it over (name, backend, model,
  agent, `serves`, started-by) and returns its id. Otherwise it adds a new
  session as before. Worktrees created in the UI keep their "Session 1". (#83)

- **Graph detail panels show a simple view first.** The node panel and
  the session graph panel open with only what you need: title, state, what
  the node waits for (with links), open requests, description and sessions;
  the session panel shows one card with the node and what comes next, or the
  graph's progress for a whole-graph session. Two foldouts follow:
  "Relationships" (relations of the node; before, after and siblings in the
  session panel) and "Show details" (id, properties, attachments, history,
  permission, links); both choices are remembered. States show as Idea, Planned, Done and Dropped; the
  file and the MCP tools keep proposed, committed, done and dropped. "Change
  link…" in the session panel opens "Link to Graph…". (#88)

- **Archived page: last archived first.** Sessions and worktrees show
  in one list, newest first, in sections Today, Yesterday, This week, This
  month and Older. Sort by name or project instead (remembered). Each row
  shows project › worktree, backend, message count, the last prompt, why it
  was archived (PR merged, folder missing, closed with base session) and the
  time as "2h ago (full date)". Filter by sessions/worktrees, project and
  backend; the search also finds message text. Select several rows to
  restore, copy links or delete them at once. "Restore & open" per row; on
  the desktop app the arrows, Space, Enter and Delete work too. (#96)

- **Custom magic prompts are marked.** Settings → Magic Prompts shows a
  "Custom" badge on each prompt that differs from its default. This also
  marks a saved copy of an older default, which no longer gets updates.

- **Safer "Initialize Git".** It writes a `.gitignore` (OS junk, temp
  files, an optional section for large binaries), shows how many files the
  first commit adds, can make an empty first commit instead, and warns when
  the folder is in iCloud Drive, Dropbox, OneDrive or Google Drive. (#93)

### Fixed

- **Issue search after changes reports only what it found.** The default
  global prompt no longer asks the agent to report empty searches or
  disabled issues, and no longer points to a `## Recap` when automatic
  recaps are off.

- **Closing the in-app browser pauses its video and audio.** The page stays
  loaded in the background, so before this a video kept playing unseen.

- **The open session is highlighted in Starred and Pinned too.** Its
  rows there now get the same selection style as its row in the project tree.
  (#92)

- **Actions that open on the host are disabled in remote windows and Web
  Access.** A phone or a remote window could click "Reveal in Finder",
  "Open in Terminal" and similar items, and a window opened on the host Mac,
  where nobody looked. These items now show disabled with "Host only" unless
  the user sits at the host (local app, or Web Access on `localhost`). Native
  remote windows keep "Open in editor" through the local Zed. This covers the
  worktree, project, canvas, file tree and message menus, the Open In modal
  and button, the file viewer, the diff view, the image viewer and Settings →
  Show Logs. File paths in the embedded terminal are no longer links in Web
  Access; Settings → Show Logs in a remote window opens this app's logs; in
  the Open In modal, Enter no longer runs an option that is not available.
  The full table is in `docs/developer/remote-capabilities.md`. (#89)

- **Project icons in `docs/public/`.** The project icon detection now also
  finds `favicon.svg`, `favicon.ico`, `favicon.png` and
  `apple-touch-icon.png` in `docs/public/`, where VitePress sites keep them.
  It checks the project root first, then `public/`, then `docs/public/`. (#91)

## [1.5.0] - 2026-11-04

Built on Jean 0.1.73.

### Added

- **Splitkick for Windows.** Every release now carries a Windows
  installer, `Splitkick-x64-setup.exe` (x64, Windows 10 or 11; also runs on
  Windows on ARM). It installs for the current user without admin rights and
  updates itself through the in-app update check, like the macOS app. The
  installer is not code-signed yet, so SmartScreen warns on the first start:
  choose "More info", then "Run anyway". One publish job now creates the
  release for both platforms and writes one update feed (`latest.json`) for
  both; a failed Windows build no longer holds back the macOS release. (#71)

- **Windows test builds in the local Parallels VM.**
  `scripts/windows-vm/run.sh` shares the checkout into the "Windows 11" VM,
  installs the build tools once (`setup`, winget), and runs the preflight
  checks (`gate`), an x64 or ARM64 NSIS build (`build`), a start-up check
  (`smoke`) and screenshots (`shot`) from the Mac. First result: the x64 build
  installs per user and starts on Windows 11. (#71)

- **Windows in the CI checks.** Every push now also runs the preflight
  checks and builds the Windows installer on `windows-latest`. (#71)

- **OpenCode on Windows ARM64.** Splitkick installs the
  `opencode-windows-arm64.zip` release on Windows on ARM instead of failing
  with "Unsupported platform". (#71)

### Fixed

- **The Windows build compiles again.** The Tauri 2.12 update moved
  WebView2 to `webview2-com` 0.39 while the app still asked for 0.38, so the
  WebView2 crash recovery did not compile. macOS-only helpers no longer fail
  `clippy -D warnings` on Windows, and `check:branding` accepts Windows path
  separators. (#71)

- **npm-based CLIs install on Windows again.** Command Code, Grok, PI,
  Kimi and agent-browser called plain `npm`, which Windows never finds
  (`npm.cmd`), so every install or update failed with "requires Node.js and
  npm" although Node was installed. Ports the upstream fixes that the 1.0.1
  revert removed: npm shims are resolved and launched safely (coollabsio/jean#678,
  coollabsio/jean#720), and PI installs through WSL correctly
  (coollabsio/jean#680). Command Code is no longer mistaken for the Windows
  command interpreter: its binary is called `cmd`, and the PATH lookup found
  `C:\Windows\System32\cmd.exe`, so Splitkick tried to update a Command Code
  that was not installed and showed the `cmd.exe` banner as its version. (#71)

- **Windows paths in graphs.** A graph created inside a project gets a
  path with Windows separators instead of a `\` and `/` mix, and "Nothing to
  commit" shows the repo path with `/`, as git does. (#71)

## [1.4.1] - 2026-11-03

Built on Jean 0.1.73.

### Added

- **Graph MCP tools for agents to follow up: `list_requests`, `list_changes`,
  `create_graph`.** `list_requests` (read) shows a graph's requests with the
  user's answer, filtered by status, node or only the session's own.
  `list_changes` (read) reads the change log, newest first, and shows which
  changes the user reverted; it never marks anything as seen. `create_graph`
  (manage) creates a graph file at an absolute path or inside a project's repo
  (default `.splitkick/graphs/<slug>.yml`) and logs the creation with its why.

## [1.4.0] - 2026-11-03

Built on Jean 0.1.73.

### Added

- **Graphs: a roadmap above your sessions.** A graph is a YAML file
  that you put inside a project's repo, in another repo, or in a folder outside
  any repo. The new **Graphs** section in the sidebar lists them. A graph has an
  outline grouped by `part-of`, a dependencies view, a node detail panel, and a
  review tab with the changes since you last looked (revert per change) and the
  requests agents send you (accept "done", send back, answer a decision).
  Sessions point up to the nodes they serve; active, blocked and progress are
  computed, never stored. "Commit graph" commits only the graph file. (#78, #79)

- **Agents.** Settings → Agents holds profiles: persona prompt, graph permission
  (read, write, manage) and a default model. Start a session from an agent; its
  persona and the nodes it serves go into the system prompt of every backend.
  A renamed session shows its agent as a badge.

- **Graph MCP tools.** `list_graphs`, `read_graph`, `create_node`, `update_node`,
  `set_node_state`, `send_request`, `set_serves`; `create_session` takes
  `serves` and `agentId`. Every change needs a why and is logged per machine.

- **Graph panel in a session that serves a node or a graph.** It shows its
  node, what comes before and after, siblings, permission and `serves`.

## [1.3.0] - 2026-11-03

Built on Jean 0.1.73.

### Added

- **Mermaid diagrams.** ` ```mermaid ` blocks in chat messages, plans and
  Markdown file previews show as diagrams, in the light or dark theme. While
  a message streams, the block shows its code until it is complete. Each
  diagram can show its source, open full screen with zoom and pan, and copy
  its source, SVG or PNG. Invalid code shows the source with the error.
  Mermaid loads only when a diagram is shown. (#74)

- **Data charts in chat.** A ` ```vega-lite ` code block (a Vega-Lite
  JSON spec with inline data) shows as a chart: bar, line, area, scatter and
  the other Vega-Lite marks. The chart follows the light or dark theme. Its
  toolbar shows the source, opens it full screen and copies the source, an
  SVG or a PNG. An invalid spec shows the source and the error. Charts never
  load data from the network, and the chart code loads only when a chart
  appears. (#75)

- **Preview HTML and SVG artifacts.** `.html` and `.svg` files that agents
  write open rendered in the file viewer (from tool calls, the file browser,
  file links and attached file pills), with **Source**, **Reload** and
  **Open in Browser**. Pasted `.svg`/`.html` attachments and ` ```html ` /
  ` ```svg ` blocks in chat get a **Preview** button. HTML runs in a sandboxed
  frame with no network, no app storage and no Tauri access; SVG shows as an
  image, so its scripts never run. Works in the app, Web Access and on
  mobile. (#76)

### Changed

- **The MCP socket is now `splitkick-mcp.sock`.** Dev builds use
  `splitkick-mcp-dev.sock`, so a dev build never takes over the installed app's
  socket. Release builds link the old name `jean-mcp.sock` to the new socket,
  so MCP entries installed in other tools keep working.

### Fixed

- **Splitkick MCP no longer drops out with "connection refused".** A second
  instance that used the same data folder deleted the running app's socket on
  start; it now leaves a socket alone while another instance answers on it.
  A socket restart inside the app no longer deletes the new socket either.

- **Dev and test builds no longer check for updates.** Only the released app
  (`app.splitkick.desktop`) looks for, downloads and installs updates. Before,
  a dev or test build offered the latest release and could install it over
  itself; a build from upstream's base config even asked upstream's feed.

- **A build with its own identifier gets its own data folder.** Only the
  development build had one; a test build such as `app.splitkick.desktop.rel76`
  opened the installed app's data folder, its sessions and its MCP socket. Now
  every `app.splitkick.desktop…` identifier uses the folder of the same name.

- **A chat no longer freezes on a text block while the window is hidden.**
  When the Splitkick window was behind another window (for example Chrome
  during Playwright runs), a text block was put after the tool calls that
  followed it, so the compact view showed that text as the latest step. Text
  now always stays before the tools that come after it. After the turn, the
  chat also loads the turn from disk again when older prompts were loaded by
  scrolling up; before, it kept its own copy, so missing tool calls and a
  pending question did not come back until a restart. (#73)

## [1.2.2] - 2026-10-29

Built on Jean 0.1.73.

### Added

- **Session backup and search across devices.** Settings → General →
  **Setup Backup** picks a synced folder (iCloud Drive, Syncthing, Nextcloud,
  Dropbox), names this device and runs the first backup with a progress bar;
  the app waits until it is done or stopped. After that, only new and changed
  files are backed up, in the background: every 10 minutes and after each
  run. The new **Other devices** tab in ⌘K searches the sessions of
  your other devices, at the same time as **Search messages**; each tab shows
  its number of results. Without a backup, the tab offers **Setup Backup**.
  The MCP `search_sessions` tool also finds them, with the device name. They
  open on their own device only. (#70)

## [1.2.1] - 2026-10-29

Built on Jean 0.1.73.

### Added

- **Copy image.** Right-click an image in a chat message, or use the button in
  the image viewer or the file viewer, to copy the image itself. When the copy
  fails, an error toast tells you why. (#68)

### Changed

- **Error toasts stay until you close them.** They have a close button, and a
  right-click (long-press on touch) opens "Copy error", which copies the title
  and the description as plain text. Other toasts keep their timing. (#69)

### Fixed

- **The image viewer shows "Open in browser" in a remote session.** "Reveal in
  Finder" pointed at a path on the other machine. Remote sessions and Web Access
  now open the image URL that machine serves; local sessions keep Reveal. (#68)

## [1.2.0] - 2026-10-29

Built on Jean 0.1.73.

### Added

- **A local end-to-end run with two instances.** `bun run test:e2e:local`
  starts two sealed Splitkick servers on this Mac (own home folder, data,
  ports) and checks session transfer, remote connections, session links,
  follow-ups, MCP sends and parent/child sessions in the real UI. (#65)

- **You can move a session to another project or worktree.** Use "Move to…" in
  the session menu (sidebar, tabs, canvas) or "Move Session to…" in ⌘K. The
  session keeps its history. Claude continues its conversation; other backends
  get the history replayed on the next message. A running session or one with
  queued messages cannot move. (#67)

### Changed

- **Session transfer works in Web Access.** The target must allow the page's
  address (`JEAN_ALLOWED_ORIGINS`); the error says so. (#65)

- **The follow-up list opens beside the chat when there is room.** Its button
  moved to the far right of the bar under the input (also in zen mode). In a
  wide window the list opens in the free space to the right of the chat; when
  the window, sidebar, file browser or browser pane leaves too little room, it
  opens above the input, as before. Phones keep the bottom sheet. (#66)

## [1.1.0] - 2026-10-29

Built on Jean 0.1.73.

### Added

- **You can set how many sessions the sidebar Recent tab shows.** Settings →
  General → Worktrees → Recent sessions (5–200, default 30).

- **You can open a worktree or project in your git client.** Tower, Fork,
  GitHub Desktop and Sourcetree are supported (macOS). Set it in Settings →
  General → Git Client; it shows in Open In (key C), the Open button and the
  worktree and project menus. Tower opens through its `gittower` CLI when it
  is installed. (#43)

- **Sublime Text is an editor choice.** Files open at the line, like in the
  other editors. (#43)

- **Settings show only the editors, terminals and git clients you have
  installed (macOS).** The app you chose stays in the list. (#43)

- **See and cancel scheduled prompts in the chat.** A banner above the
  messages shows each pending scheduled prompt of the session, when it runs
  (for example "in 2h", with date and time), and an X to cancel it. All
  schedules are now kept in one list, `schedules.json`, and a session can
  have more than one. Claude's own wakeup keeps its rule: one per session,
  the newest replaces the older. Wakeups saved by an earlier version move to
  the new list at the next start. (#38)

- **Repeating schedules.** A schedule can repeat: every hour, daily at a
  time, on weekdays, weekly, or by a cron pattern. The time is read in the
  schedule's own time zone, so "daily at 09:00" stays at 09:00 when the
  clocks change. The banner shows the rule, the next time and the last run.
  A new setting, Settings → General → Scheduled prompts → Missed runs,
  decides what happens to a schedule that came due while Splitkick or the
  computer was off: run it once at the next start (the default), or skip it.
  A repeating schedule never runs once per missed time. (#38)

- **Full Disk Access as an opt-in setting on macOS.** Settings → General has
  a "Full Disk Access (macOS)" section with the status for this session, an
  Open System Settings button and Relaunch now (macOS applies the grant only
  after a relaunch). It stops the repeated "would like to access data from
  other apps" prompts, because every tool an agent runs inherits the grant.
  Before the buttons it explains the risk: Splitkick and every program an
  agent starts could then read all of your files, including Mail, Messages
  and Safari history, and a prompt injection could read private data. Not
  granting it is the recommended default; Splitkick works fine without it.
  Onboarding does not ask for it. (#31)

- **Transfer a session to another machine.** Right-click a session, or use
  the command palette, and choose **Transfer to Remote Splitkick…**: pick a
  saved connection, a project and a worktree there, and the session is copied
  with its conversation, pasted files and saved contexts. The agent on the
  other machine gets the earlier conversation with your first message. The
  session here does not change. Push and pull the branch yourself; issue and
  PR context and checkpoints do not go along. Both instances need this
  version. (#35)

- **Chat links to sessions, worktrees and projects.** A link such as
  `[Fix redirects](splitkick://session/<id>)` in a chat shows the target's
  name and opens it on click: a session in the session modal, a worktree or a
  project on its canvas. A link to an archived or unknown target is marked
  "archived" or "not found". Agents get the link from `list_all_sessions`,
  `search_sessions` and `get_current_context`, and **Copy Link** in the
  session, worktree and project menus copies one. (#44)

- **Follow-up list: notes for later turns, next to the send button.** While
  the agent works, write down what to ask next. The list button sits in front
  of Send and shows how many notes are open; the list opens above the composer
  (a bottom sheet on phones). Tick notes off, edit, delete or drag them into a
  new order. "Use" puts a note into the message box; "Queue" moves it into the
  message queue while a turn runs. Notes are never sent on their own. Add them
  with Cmd/Ctrl+J, with "Add to follow-ups" in the right-click menu of a
  message (the selected text or the whole message), or let the agent add them
  through the `add_follow_up` MCP tool. Each session keeps its own list; it
  stays after a restart and shows in web access. (#46)

- **Sessions show which session started them.** When an agent starts a session
  through the Splitkick MCP, its chat shows "Started session ‘…’ View →" where
  it did so, and a later message into another session shows "Sent to session
  ‘…’". The started session shows "Started by ‘…’" at the top, and a fork shows
  "Forked from ‘…’". The names follow renames, and an archived or deleted
  session is marked as such. (#62)

### Changed

- **A starred session now also shows at the top of its project.** The
  project's top section, in the sidebar and on the project canvas, lists the
  project's pinned and starred sessions, most recent first. Its label follows
  the mix: "Pinned", "Starred" or "Pinned & Starred". A pin or star glyph
  shows on a row when not every row has it. You no longer have to pin a
  starred session to keep it at the top. (#41)

### Fixed

- **Claude remembers the question it asked.** When a Claude turn ended with a
  question or a plan, Splitkick stopped the CLI before Claude wrote that turn
  to its own transcript. After the answer, the model saw "No response
  requested." in place of its question, so a draft shown in an option preview
  was lost. Splitkick now waits until the turn is on disk before it stops the
  CLI. (#57)

- **Sessions no longer stay on "loading" in the iPhone Home Screen app.**
  When the phone came back from the background, the app's connection check
  could go into a dead connection and wait forever, so the app never
  reconnected and nothing loaded until it was closed. The check now gives up
  after 12 seconds and tries again. A request that timed out before it was sent
  is also no longer sent later. (#64)

- **The iPhone Home Screen app reaches the bottom of the screen.** On iOS 26
  a Home Screen app got a viewport shorter than the screen by the status bar,
  and the app kept its height to that short value, so a band stayed under it.
  The page is now as tall as the screen in that mode, and the app only follows
  the measured height while the keyboard is open. (#63)

- **A selected row keeps its spacing in the sticky sidebar.** When a selected
  project, worktree or session row stuck at the top, its highlight touched the
  row below it and the line under the stack. The stuck rows now keep the same
  small gap they have while they scroll. (#59)

- **The usage check runs every 5 minutes again, not every second.** When
  Claude's usage could not be refreshed (an expired login, rate limiting), the
  app kept asking again at once, every second, and with every window switch.
  It now waits the full 5 minutes. The same applies to Codex and Grok usage.
  (#58)

- **Auto-archive on a merged PR no longer stops a running session.** A worktree
  stayed linked to its first, merged PR after the agent switched to a new
  branch, and every PR status check archived it again and cancelled the run.
  Now the archive waits while a session runs or waits for input, and while the
  worktree has uncommitted changes. When the worktree has moved past the merged
  PR, the link follows the current branch instead of archiving. A merged PR
  archives a worktree only once, also after an unarchive and a restart. (#50)

- **The Projects tree follows navigation from the Recent tab.** A session you
  open from Recent is now expanded and scrolled into view in the Projects tree,
  so it shows as soon as you switch to Projects; Recent stays the active tab.
  A project or session picked in ⌘K while Recent shows now switches the
  sidebar to Projects and reveals it there. A project revealed above the view
  now lands below the stuck section headers, not under them. (#60)

- **A session started by chat keeps the mode it runs in.** A message sent
  through the Splitkick MCP tool with an execution mode (for example yolo) ran
  in that mode, but the toolbar still showed plan, and the next answer or
  approval from the app ran in plan. The mode now becomes the session's mode,
  and open windows switch the toolbar to it. The model given with such a
  message still applies to that one turn only. (#61)

- **A scheduled wakeup runs with no window open.** When Claude's
  `ScheduleWakeup` came due, the backend only told the window to send the
  prompt; with no window open, or on a headless host with no client, the
  prompt was lost. The backend now puts the prompt in the session's queue and
  sends it. It uses the session's saved model and mode, not Sonnet and yolo
  as before when the window had not loaded the session. (#38)

## [1.0.15] - 2026-10-27

Built on Jean 0.1.73.

### Changed

- **The sidebar keeps its headers in view while you scroll.** Starred,
  Folders and Projects now scroll in one list. A section header you scroll
  past stays at the top, stacked above the next one. Below the headers, the
  folder, project and worktree rows stay too, so you always see where the
  sessions on screen belong; the next row pushes the old one out. Click a
  stuck header to jump to the start of its section. A thin line marks the
  bottom of the stack. On a short window the headers get smaller. (#45)

## [1.0.14] - 2026-10-26

Built on Jean 0.1.73.

### Added

- **You can see which sessions hit the Claude session limit.** When Claude
  stops a run with “You've hit your session limit”, the session now shows an
  amber lightning icon in the sidebar. Its tooltip gives the reset time. In
  the chat, a banner shows the same message with two buttons: **Resume**
  sends “continue”, and **Resume with message** puts the cursor in the
  message box. The icon and the banner go away when the next run starts.
  This also works for a run that stopped while Splitkick was closed.

### Changed

- **The connection rows react to the mouse.** In the server connections
  dialog a row now lights up on hover, darkens while you click it, and shows
  a focus ring for the keyboard. The connection this window drives has a
  light background. Before, the rows gave no feedback at all. (#53)

- **Notifications name the session.** A banner now reads, for example,
  “Session “Fix the relaunch helper” finished”, with the project and worktree
  below, instead of a generic “Session finished”. Long names are shortened.
  The same goes for failed sessions and sessions that need your input. (#54)

- **A new sidebar layout.** The Projects | Recent switch is now at the top.
  The Projects tab shows Home and Starred (both stay in place), then Folders
  and Projects, then Archived. Folders and Projects work like Starred: click
  the header to fold the section, and the app remembers it. Each header has
  its own "+ New" button. The section icons line up with Home, and the rows
  of each section sit one step in, like starred sessions. The Folders header
  has its own icon, so it does not look like a folder. Folder rows now look
  like project rows: the same font, icon size, spacing and hover. An open
  folder draws the same thin guide line under its icon that a project draws
  for its workspaces. A folder inside a folder is now indented one step, not
  two. Archived opens the archived items in the main area,
  like Home. The "+ New" and "Archived" buttons at the bottom are gone. (#55)

### Fixed

- **A fork's GitHub lists show the fork, not the original.** In a project
  with an `upstream` remote, the issues, pull requests, CI runs and PR status
  came from the upstream repository, and a worktree for issue #N loaded the
  upstream issue #N. Splitkick now asks GitHub for the repository of the
  `origin` remote. A default repository chosen with `gh repo set-default` is
  still used as before. (#56)

## [1.0.13] - 2026-10-23

Built on Jean 0.1.73.

### Fixed

- **Splitkick starts again after "Restart" for an update.** The restart quit
  the app but sometimes did not open it again. The helper that reopens
  Splitkick now waits until macOS has fully let go of the old app, checks that
  the new one runs, and tries again if not. Each restart is written to
  `relaunch.log` in the log folder (Help → Show Log), so a failed one can be
  traced.

## [1.0.12] - 2026-10-23

Built on Jean 0.1.73.

### Fixed

- **Remote connections stay up.** A window connected to another Splitkick
  server dropped its connection again and again and showed "Couldn't
  connect". When the server was busy, it could drop a client that had
  answered its ping; it now reads the client's answer first. After a real
  drop, the window now reloads by itself as soon as the server answers
  again, and the error screen shows only when the server stays away for
  about 20 seconds. (#52)

## [1.0.11] - 2026-10-22

Built on Jean 0.1.73.

### Fixed

- **Restarting after an update works again.** Since 1.0.9 the restart failed
  with "Update failed: Unknown command: relaunch_app", so the update only took
  effect after you quit and reopened Splitkick by hand. Restart from a remote
  window restarts this Mac's app, too.

## [1.0.10] - 2026-10-22

Built on Jean 0.1.73.

### Fixed

- **Fast loading with many projects.** Each project row in the sidebar loads
  four GitHub badges, and with many projects Splitkick started hundreds of
  `gh` processes at once. They blocked the backend, so the Recent tab said
  "No sessions yet" and other views stayed on "Loading…" for a long time. Now
  at most four of these GitHub calls run at the same time, and the other
  commands do not wait for them. When the session list cannot load, the
  Recent tab says so and offers Retry. A view no longer waits forever for a
  lost answer, and a stalled background `git fetch` stops after 30 seconds.
  (#51)

## [1.0.9] - 2026-10-21

Built on Jean 0.1.73.

### Fixed

- **One Dock tile after a restart.** Since 15 October (Tauri 2.12) a restart
  after an update opened a second copy of Splitkick next to the one in the
  Dock, so the Dock showed Splitkick twice and the pinned tile stayed with
  the old copy. The restart now waits for the old copy to end and opens
  Splitkick once, like a click in the Dock. The same applies to the restart
  after an import from Jean.

## [1.0.8] - 2026-10-21

Built on Jean 0.1.73.

### Fixed

- **A clear error when macOS blocks the worktree folder.** Claude then failed
  with a wrong hint about "low max file descriptors". Splitkick now checks
  the folder before it sends and says what to do: restart Splitkick (needed
  after an update) or allow it in Privacy & Security. The prompt goes back
  into the input.

- **Updates no longer cut off iCloud folders.** Splitkick installed an
  update as soon as it was downloaded, while the old version kept running.
  macOS then denied the running app its folders in iCloud Drive until you
  restarted it. An update is now downloaded first and installed when you
  click Restart. If you quit instead, Splitkick offers it again on the next
  start.

## [1.0.7] - 2026-10-21

Built on Jean 0.1.73.

### Fixed

- **A prompt sent just after a reply is queued, not bounced.** For a few
  seconds after a reply, Splitkick still saves the turn's file changes (longer
  in iCloud folders). A prompt sent then went back into the input with no
  message. It now goes into the queue and runs as soon as Splitkick is free.

## [1.0.6] - 2026-10-18

Built on Jean 0.1.73.

### Fixed

- **A failed send shows its error and keeps it.** When the Claude CLI
  stopped at once (for example when macOS blocks the worktree folder), the
  error flashed and vanished, and the prompt went back to the input with no
  reason. The error now stays above the input until you dismiss it or send
  again, also after a restart.

- **A newer default Claude model sticks.** Settings only knew Claude models
  up to Opus 5, and on every start a model it did not list went back to
  Opus 4.8. Fable 5.1, Opus 5.5, Sonnet 5.5 and Haiku 5.5 are in the model
  lists now, and a saved Claude model id is kept even when it is newer than
  the list.

- **The phone no longer opens the file browser on its own.** The phone and
  the desktop host share one saved layout, so a file panel open on the host
  opened the file drawer on every phone load, and closing the drawer on the
  phone closed the host's panel too. The drawer now opens only when you open
  it on the phone, and the host's panel stays as you left it.

## [1.0.5] - 2026-10-18

Built on Jean 0.1.73.

### Added

- **Help → Show Log.** Opens Splitkick's log file in Console, so an error can
  be read and sent with a report without searching for the file.

### Fixed

- **No more Reload menu on a right-click.** Where Splitkick has no menu of
  its own, a right-click showed WebKit's default menu with Reload and Inspect
  Element, and Reload threw away the window's state. That menu is gone; text
  fields, the editor and selected text keep Cut, Copy and Paste. The browser
  pane keeps its browser menu.

## [1.0.4] - 2026-10-18

Built on Jean 0.1.73.

### Fixed

- **Selecting text in the file viewer's editor works on macOS 15.** The
  editor asked WebKit for the selection in a form that only newer WebKit
  builds know, so every selection threw "Type error" and broke the editor.
  Splitkick now translates the call for the older WebKit. (#42)

## [1.0.3] - 2026-10-16

Built on Jean 0.1.73.

### Added

- **Phone: a worktree lists its sessions.** A chevron on each worktree row in
  a project opens its sessions under the row; tap one to open it.

- **Phone: pin and star a session.** The gear menu in the composer has Pin
  to Project and Star for the open session. Before, both needed a long-press
  that the scrolling tab strip usually swallowed.

### Fixed

- **A session no longer stays in Waiting because of an old blocked tool.**
  When a hook blocked a tool call, the denial stayed on the session for good:
  in yolo mode there is no panel to approve or dismiss it, and it outranked
  Review, Paused and Idle from the status menu. A new message now clears the
  previous turn's denials. (#49)

- **Uncaught errors reach the app log.** They went to the console only,
  which a release build cannot open, so a crash such as the file viewer's
  edit-mode error left no trace to report. (#42)

- **Files open in view mode.** The file viewer opened every file in the
  editor, which threw an error as soon as you selected text. Click Edit to
  change a file. (#42)

- **Images in the file viewer zoom and pan.** They use the same viewer as
  images in a chat: pinch, scroll or double-click to zoom. This also works
  in a remote window. (#42)

- **Phone: the chat keeps its header when the keyboard opens.** Safari's
  page pan no longer pushes the session header off screen, and there is no
  empty band under the composer, with the keyboard open or after it closes.

- **Session rows on Home, Starred and History show status and labels.** The
  status dot had no size, so it never showed. Labels were missing in web
  access, because only the native app loaded them into the store.

- **Phone: projects sit under their folders, in sidebar order.** Home →
  Projects listed every loose project first and the folders below them,
  ignoring the order you set. Folders now come first, each with a clear
  heading, then the projects without a folder.

## [1.0.2] - 2026-10-16

Built on Jean 0.1.73.

### Changed

- **Filled buttons are white in the dark theme, not orange.** Orange read as
  an error on Send, Cancel, Update and count badges. Orange stays for focus,
  selection and running states; the title bar update badges turn neutral too.

- **Usage meters go green, amber, red.** Green below 50%, amber from 50%, red
  from 75% — in the title bar ring, the Usage settings and the mobile tab.

- **The sidebar pull badge (↓N) is white.** It was orange, the same as errors.

### Fixed

- **Sessions sit one step in from their status group in the sidebar.** The
  group labels (Waiting, Review, Idle, …) were indented as far as their
  sessions, so a group read as one more session row. (#39)

- **Paused, Review and Idle apply to a session stuck in Waiting again.** A
  leftover waiting flag with no question or plan behind it counted as an open
  question, and an open question outranks those statuses, so picking them did
  nothing. A real pending question or plan still keeps its priority. (#40)

- **The file viewer shows and logs its own errors.** When the editor fails to
  draw a file, the viewer shows the error with a Reload button and keeps your
  unsaved changes, instead of replacing the code with a raw error box. The
  error is also written to the app log, so a report can include it. (#42)

## [1.0.1] - 2026-10-16

Built on Jean 0.1.73.

### Added

- **A remote window shows the remote agent's HTML pages.** Click an HTML file
  in a chat, or let the agent open one, and it loads in the browser pane with
  its styles, scripts and images. The remote instance serves the files of its
  projects and worktrees for this. Cmd-click opens the page in your browser.
  Only static files; a dev server on the remote machine is still not
  reachable. (#37)

### Changed

- **Splitkick orange instead of Jean's yellow.** The dark theme's accent
  (Send, focus rings, selection) and the "running" indicators in both themes
  use Splitkick orange. Yellow stays for things that wait for you.

- **Rounded buttons in the chat input.** Send, Cancel and the controls next to
  them (model, effort, mode, attachments) have rounded corners.

### Fixed

- **The DMG download is notarized, not only the app inside it.** macOS
  rejected the downloaded 1.0.0 DMG as not notarized, although the app in it
  was.

- **A remote window shows which instance it drives again.** Since the Mac-style
  toolbar, the remote name sat only in the window title, and every view that
  fills the toolbar title hid it, so a remote window looked like the local one.
  The toolbar now shows a badge with the remote's name next to the title,
  whatever is on screen and also in zen mode. Hover it for the host.

- **A remote window's close, minimise and zoom buttons sit where the local
  window's do.** A remote window drew them at the macOS default, higher and
  further left than in the local window. It is now built from the same window
  settings as the local one, so both match. The same applies to the local
  window when Splitkick reopens it after you closed it.

## [1.0.0] - 2026-10-16

Built on Jean 0.1.73.

### Added

- **Splitkick 1.0.0, the first public release.** JeanZ is now Splitkick: a
  separate app with its own name, icon, bundle identifier and data folder, so
  it installs and runs next to Jean. Signed and notarized for Apple Silicon,
  with in-app updates from this repository.

- **Import from JeanZ or Jean.** On first start Splitkick imports a copy of
  your projects, sessions, chat history, settings, window layout, remote hosts
  and browser logins. JeanZ's copy wins where both exist; the source is only
  read.

### Changed

- **Own worktree folder, MCP server and port.** New worktrees go to
  `~/splitkick/<project>/`, the MCP server is named `splitkick`, and Web Access
  defaults to port 3460. A `jean.json` in a repository is still read when there
  is no `splitkick.json`.

## [1.0.0-rc.3] - 2026-10-16

Built on Jean 0.1.73.

### Fixed

- **Every version display shows the Splitkick version.** The connection
  windows, the sidebar and Web Access said 0.1.73, the version of the Jean
  base, instead of the Splitkick version.

## [1.0.0-rc.2] - 2026-10-15

Built on Jean 0.1.73.

### Fixed

- **The Splitkick download is notarized by Apple.** macOS opens it without
  a Gatekeeper warning. 1.0.0-rc.1 was signed but not notarized.

## [1.0.0-rc.1] - 2026-10-15

Built on Jean 0.1.73.

### Added

- **Import from JeanZ or Jean.** On first start Splitkick finds existing
  JeanZ or Jean data and offers to import a copy: projects, sessions, chat
  history, saved contexts, settings, window layout, remote hosts and browser
  logins. Where both exist, JeanZ's copy wins. The source is only read. Worktrees stay where they are. Jean's old defaults that clash are
  replaced in the copy (Web Access port 3456 → 3460, 7-day archive deletion →
  never, delete on close → archive).

### Changed

- **JeanZ is now Splitkick.** New name, icon, bundle identifier
  (`app.splitkick.desktop`) and data folder
  (`~/Library/Application Support/app.splitkick.desktop`), so Splitkick installs
  and runs next to Jean. New worktrees go to `~/splitkick/<project>/`, the MCP
  server is named `splitkick`, Web Access defaults to port 3460, and the
  project config file is `splitkick.json` (an existing `jean.json` is still
  read). Updates come from the Splitkick repository, signed with a new key.

## [0.1.73-z.26] - 2026-10-15

Built on Jean 0.1.73.

### Added

- **Mac-style window toolbar.** The sidebar now runs to the top of the
  window, and a toolbar above the content shows what you are looking at: the
  project or session name, its badges and its actions, plus a search field.
  Settings, connections, usage, updates and the unread bell moved to the
  bottom of the sidebar; GitHub, Sponsor and the version are in its ⋯ menu.

- **macOS grays in the dark theme.** The content area is now #1e1e1e and the
  sidebar a lighter #2b2b2d, as in macOS apps, instead of one near-black for
  everything. Yellow stays the accent. The light theme gets the same split: a
  light gray sidebar (#f5f5f7) next to white content.

- **Mac-style sidebar rows.** The selected project, worktree and session get a
  rounded highlight, and every level indents by the same width. With only one
  worktree in a project, the project and the session are highlighted, not the
  worktree.

- **Mac-style session tabs.** Session tabs are rounded, with the title on the
  left. Hover a tab and its status dot turns into the close button. Hold ⌘ to
  see the ⌘1–⌘9 shortcuts.

- **A full macOS menu bar.** New File, Go, Session and Help menus put most
  shortcuts in the menu bar, and Help has the macOS menu search. The menu shows
  your own keybindings: change a shortcut in Settings and the menu changes too.

- **Dock badge and dock menu.** The dock icon shows the number of unread
  sessions, the same number as the bell in the title bar. Right-click the dock
  icon to open one of the last sessions or to start a new worktree.

- **Notifications open their session.** Click a "Needs your input", "Session
  finished" or "Session failed" notification to go to that session. When a
  session needs your input while Jean is in the background, the dock icon
  bounces once.

### Changed

- **JeanZ continues as Splitkick.** This is the last JeanZ build. JeanZ shows
  a one-time notice and stops looking for updates; Splitkick is a separate app
  with its own data folder that imports JeanZ's projects and sessions on first
  start.

- **New installs keep chat history for ever.** On a new install, archived
  items are no longer deleted after 7 days (the default is now "Never"), and
  closing a session or worktree archives it instead of deleting it. An
  existing install keeps its own settings; to keep archives for ever, choose
  "Never" under "Auto-delete archives" in Settings → General.

- **A plan sent to a new session or worktree archives the original session.**
  It never deletes it, whatever the removal setting says.

- **Zen mode moves to Ctrl+Cmd+Z on macOS.** Cmd+Shift+Z is Redo again. If you
  set your own zen shortcut, it stays.

- **Cmd+M opens only the Magic Menu.** Window → Minimize no longer shows the
  same shortcut.

### Fixed

- **Changed default shortcuts now reach every client.** Keybindings saved on
  this device kept old defaults after an update; they are now updated like the
  server copy.

- **No more lost remote windows.** The Window menu lists every open window. A
  window that comes back hidden, 0x0 or off every screen now opens visible at
  its normal size, centred.

- **The chat input keeps a margin.** In a narrow window the chat input no
  longer touches the left and right edges.

- **The Recent tab in the sidebar is easier to see.** The Projects / Recent
  switch now has a visible track.

- **A failed update check tells you why.** "Check for Updates…" now shows the
  error in its toast, and every failed check, manual or automatic, is written
  to the app log.

- **Overlays on the phone stack in the right order.** A dialog opened from a
  sheet now shows above it: the layer you opened last is always on top.

- **The floating terminal and browser drawers no longer block the page.** The
  chat beside them stays tappable and scrollable.

- **The phone UI no longer freezes after a menu opens a sheet.** Picking
  Effort, Thinking, MCP or Scripts from the settings menu, or an action from the
  toolbar or dock menu, could leave every tap ignored.

- **Jean on the iPhone Home Screen feels like an app.** The status bar blends
  in, a tap shows no grey flash, there is no double-tap zoom delay, and a long
  press on a button no longer selects text or shows the iOS callout. Chat text
  stays selectable. Remove the Home Screen icon and add it again to pick up the
  new app settings.

- **A worktree whose folder went missing no longer loses its history.** It is
  archived instead of dropped, and it comes back by itself when the folder
  returns (for example a drive that was not mounted at start). Automatic
  archive cleanup never deletes such a worktree or its branch. Before, the
  next start deleted all of its sessions.

- **The startup cleanup moves orphaned session data to a trash folder.** It
  uses `trash/<date>/` in the data folder and does not delete the data. It
  skips sessions written in the last 10 minutes, and it skips the cleanup
  when a session index cannot be read.

- **Archiving a session never deletes it by mistake.** A session whose history
  failed to load, and every terminal session, is archived, not deleted.

- **Claude keeps the context of old sessions.** Claude Code deletes its
  transcripts after 30 days; a session whose transcript is gone now gets its
  earlier conversation replayed from Jean's own copy, instead of silently
  starting over.

## [0.1.73-z.25] - 2026-10-14

Built on Jean 0.1.73.

### Added

- **Projects / Recent tabs in the sidebar.** Below Home, switch the sidebar
  between the project tree and your latest sessions from all projects. Each
  Recent row shows the project and worktree, grouped by Today, Yesterday and
  Earlier. On the phone, a project has the same switch: Worktrees or Recent.

## [0.1.73-z.24] - 2026-10-14

Built on Jean 0.1.73.

### Added

- **Zoom in the image viewer.** Pinch, double-tap, or scroll to zoom into an
  image, and drag to pan when zoomed. On a phone the viewer fills the screen,
  centers the image, and keeps the close button clear of the notch.

### Fixed

- **Projects drag only from their row.** Dragging inside an open project (its
  worktrees, sessions, or empty space) no longer moves the whole project. The
  same applies to folders.

- **The app stays fast with many sessions.** Switching sessions or finishing a
  run now refreshes only the affected worktree, not every session list of
  every project. The cross-project session list no longer reads archived
  worktrees. Sidebar rows re-render only when one of their own sessions
  changes, not on every tool event of any session.

- **Session lists load faster.** Jean keeps each session's list entry in memory
  and parses its metadata file again only when the file changes. Before, every
  refresh parsed the full run history of every session.

- **Git status checks no longer rewrite the projects file.** A status sweep
  saves a worktree only when its counts changed, not once per worktree on every
  sweep.

## [0.1.73-z.23] - 2026-10-12

Built on Jean 0.1.73.

### Fixed

- **Claude never loses the conversation after a cancel.** The z.22 fix was not
  enough: a new conversation only got its id once Claude answered, so a turn
  cancelled before any output left the session with no id, and the next turn
  started from zero. Jean now picks the Claude session id itself and saves it
  before Claude starts. Every Claude turn either resumes that id or starts a
  conversation under it.

## [0.1.73-z.22] - 2026-10-09

Built on Jean 0.1.73.

### Fixed

- **Claude keeps the conversation after you cancel a turn.** When you
  cancelled a turn before Claude wrote anything, Jean read the empty answer as
  a dead conversation and dropped its resume id. The next turn then started
  from zero ("I don't have any context"). A cancel no longer drops it.

## [0.1.73-z.21] - 2026-10-09

Built on Jean 0.1.73.

### Fixed

- **The workspace dot in the sidebar tree no longer sticks on "Waiting".**
  The z.20 fix corrected the session rows, but the workspace row worked out
  its own dot from the raw waiting flags. It ignored a manual status such as
  "In review" and flags left over from finished runs, so the dot kept
  blinking. The dot now uses the same status as the session rows.

## [0.1.73-z.20] - 2026-10-07

Built on Jean 0.1.73.

### Added

- **The chat tells you where a plan went.** When you send a plan to a new
  session or a new worktree and "Close original session on clear context" is
  off, the original chat shows a notice under the plan. It links to the new
  session and offers to mark the original complete, archive it, or continue
  there.

### Fixed

- **Sessions no longer stick in "Waiting", and a manual status change sticks.**
  When you sent a new message after a plan or question, the session list kept
  the previous turn's waiting flag, so the session showed "Waiting" for the
  whole turn. A plain "Waiting" with nothing to answer also blocked a manual
  status such as "In review". The new turn now clears the flag everywhere, a
  manual status now wins over a plain "Waiting", and an answered OpenCode
  permission request no longer leaves the flag set on disk.

- **Remote hosts with many projects stay responsive.** When a client
  connected to a host with many projects, the host started hundreds of git
  status threads at once. Each result rewrote the project list under one lock,
  and the server stopped answering, including its heartbeats. Requests timed
  out and the connection dropped. The host now runs every remote command off
  the threads that answer the connection, checks git status with 8 workers in
  total, and skips the rewrite when the values did not change.

- **A slow or failed check no longer looks like a fresh install.** When a CLI
  check timed out, Jean showed the backend as "not installed" and opened
  onboarding, showed "Setup incomplete", or could pick a different default
  backend. A failed check now counts as unknown and keeps its last result.
  When the project list cannot load, Jean shows "Couldn't load projects" with
  a Retry button instead of the welcome screen or "No projects found".

- **Plans approved from the plan dialog now close the original session.** The
  plan dialog ignored "Close original session on clear context" when it sent a
  plan to a new session or worktree; the original stayed open.

- **A new worktree no longer disappears seconds after it was created.**
  Background writers, such as the status refresh that a new worktree starts,
  could save an older copy of the project list over the new entry. The git
  worktree stayed on disk, but Jean lost track of it. Writers that run next to
  worktree creation now read, change and save the list in one locked step.
  (#34)

- **A plan sent to a new worktree starts from the session's branch.** It used
  the project's default branch. When the local branch has commits that are not
  pushed yet, the new worktree now starts from the local branch, not from
  `origin`. (#34)

- **A missing base branch is an error.** Jean silently used `main`, `master` or
  the current branch when the requested base branch or the project's default
  branch did not exist. It now says which branch is missing. (#34)

- **Sending a plan to a new worktree no longer hangs silently.** When git was
  fast, Jean could miss the "worktree created" signal and wait two minutes
  before it showed an error. A name conflict now shows an error at once. (#34)

## [0.1.73-z.19] - 2026-10-05

Built on Jean 0.1.73.

### Changed

- **Recent activity is closed until you click it.** The feed on Home and on a
  project's home showed little more than "Session finished" rows. It is now a
  single line under _Recent sessions_; click it to open the feed. Home uses the
  freed column for the sessions and the projects.

### Fixed

- **Claude no longer logs out with "OAuth session expired and could not be
  refreshed".** To show usage, Jean refreshed the Claude login token itself.
  Each refresh made the token that running `claude` sessions held invalid, so
  their next refresh failed. Jean now only reads the token and leaves the
  refresh to Claude. When the token has expired, the usage display shows the
  last known values until Claude refreshes it.
  (#30)

- **A fork opens on the new session.** After _Fork session_ or _Fork from this
  message_, Jean sometimes selected an unrelated session — the first tab — in
  place of the fork. The fork is now selected, and stays selected.

- **An answer to a Claude question is no longer lost.** Sometimes the answer
  went to a turn that had already ended: no new run started, and the session
  stayed on "running". The answer now starts a new run each time.

- **The plan approval menu lists the same models as the model picker.**
  _Other model…_ under Yolo and Build fell back to a built-in list, so every
  backend showed stale models — the Claude, Codex, PI, Command Code, Grok, Kimi
  and Antigravity entries were the ones compiled in, not the ones you can pick
  in the chat toolbar. It now uses the toolbar's list.
  (#33)

## [0.1.73-z.18] - 2026-09-28

Built on Jean 0.1.73.

### Added

- **Images in an answer stay a sensible size, and open full size on click.**
  An embedded image used to render at full size, so a tall screenshot filled
  the whole thread. It now shows at most half the window high, and never more
  than 640 px. Click it to see the full image; for a local file the preview
  has a _Reveal in Finder_ button. Right-click an image in an answer, or an
  image you attached, to reveal it too — only where Jean can reach that
  machine's file manager.

## [0.1.73-z.17] - 2026-09-27

Built on Jean 0.1.73.

### Added

- **Reveal a file from a chat answer in Finder.** Right-click a file path in an
  answer and choose _Reveal in Finder_ — _Explorer_ on Windows, _Files_ on
  Linux — to show the file in its folder. It reveals the file the reference
  resolved to, so `~/Downloads/report.png` and a path inside a monorepo package
  both land on the right one. The item appears only for a local file, and only
  where Jean can reach that machine's file manager.

### Fixed

- **You can fork a session while its turn is still running.** The in-place fork
  refused with "Cannot fork a session while it is running". Now both fork
  shapes start from the last finished answer and leave the running turn in the
  original session. The worktree fork no longer copies the half-written turn as
  a crashed one, and a Claude fork taken mid-turn no longer branches from it.

- **Restarting Jean opens the session you left, not just the project.** The
  app came back on the project page with nothing open, although "Restore last
  session" was on. The project page loads its worktrees and their sessions in
  one go, so it could be ready before Jean had read your settings — and an
  unread setting counts as off, after which the decision was already made and
  never taken again. Jean now waits for the settings before it decides. Two
  further gaps went with it: a session you switched to in the last half second
  before quitting was never written down, and so was lost on the next start;
  and a session or workspace you had closed, archived or deleted stayed on
  record as the last one open, which restored nothing at all.

## [0.1.73-z.16] - 2026-09-23

Built on Jean 0.1.73.

### Added

- **A session with an unsent message now shows a pencil in front of its name.**
  A half-written prompt already survived a tab switch and a restart, but
  nothing said so: the tab and the sidebar row looked the same as an empty
  session, and you only found the draft by opening it again. The pencil appears
  on the session tab, on the sidebar row, and on a starred or pinned row, and it
  counts a pasted image or a pasted text file as a draft too — not only typed
  text. It goes as soon as the message is sent.

### Changed

- **Picking a project in CMD+K opens the session you last had open there.**
  Switching projects used to land on the project page with nothing open, and
  you then had to find the session you had left. Now the session you last
  opened in that project opens at once, just like a session result in the
  palette. When there is none, or it was archived or deleted since, you get
  the project page as before. (#22)

- **On a phone, Home puts where you left off first, then switches between
  sessions and projects.** Continue — the session you had open last — now
  comes first, above a Sessions | Projects switch. Sessions lists what finished
  since you last looked, then every other session by latest activity, with a
  filter. Projects lists your projects, grouped by folder. The switch keeps your
  choice while you move between tabs.

- **A phone has no title bar any more.** It only repeated the app's name, so
  the screen gets that space back. In a session, the header now names the
  project, the one thing the bar used to add. Zen mode keeps the bar, because
  it holds the only way out of zen.

- **The phone tab bar sits lower, following the rounded screen corners.** It
  is inside the home-indicator area, as iOS's own floating tab bar does.

### Fixed

- **A remote Jean no longer shows a permanent "Update available".** The badge
  meant the _host_ you are connected to needed updating, but it used the same
  wording and the same place as this app's own update, so it read as a phantom
  offer while the local app was current. It now says **Host update**, names the
  host version in the tooltip, and follows the install: _Updating host…_, then
  **Restart host** once the download is done — the host cannot ask anyone to
  restart it, because nobody is sitting there. Requesting an update no longer
  reports success before anything is installed, a host busy with sessions says
  so and keeps the offer, and the badge disappears by itself once the host runs
  the new version.

- **Letting go of the right button no longer runs a context-menu item.** Near
  the bottom of the window the menu moves up to fit on screen, which put an
  item right under the pointer. Releasing the button then ran that item and
  closed the menu, so you could archive or delete a session you only wanted to
  right-click. A menu now ignores the release that opened it, and waits for you
  to choose. Clicking an item, and holding the button down and letting go on an
  item, both still select it.

- **A long context menu now scrolls.** A menu taller than the space left below
  it was cut off, so the last items — Archive and Delete Session — could not be
  reached.

- **A file path with spaces or tildes in a chat answer is no longer broken.**
  An iCloud path such as `…/Mobile Documents/com~apple~CloudDocs/…` lost its
  tildes: Markdown read `~apple~` as struck-through text, so the folder name
  became `comappleCloudDocs` and the file could never be found. Only the
  `~~like this~~` form strikes through now. A path with spaces was also cut at
  its first space, and the fragment after the last space became the link. A
  path that stands alone on its line is now taken whole, spaces and all.

- **A file reference keeps the form you wrote.** The file viewer, the browser
  pane and its address bar showed the full path Jean had resolved, so
  `~/Downloads/report.png` came back as
  `/Users/you/Downloads/report.png`. The resolved path is used to find and
  open the file, and what you wrote is what you see.

- **A Markdown file in the browser pane is no longer covered by another tab.**
  With more than one tab open, the page of a tab you were not looking at could
  sit on top of a Markdown or text file, so the document was hidden behind a
  web page. Every tab loads its page when the pane opens, and a tab that was
  not active put its page over the pane instead of out of sight. It now goes
  out of sight at once, and stays there until you switch to it.

- **A phone no longer shows CLI update alerts, or starts CLI updates.** Over Web
  Access the phone ran the same CLI version check as the desktop: it showed
  update toasts, and with automatic updates on it started a second update on
  the host alongside the desktop's own. The phone now leaves this to the
  desktop.

## [0.1.73-z.15] - 2026-09-21

Built on Jean 0.1.73.

### Fixed

- **A `../` file path in a chat answer now finds the file.** A reference such
  as `../shared/api.md` written from `packages/web` means
  `packages/shared/api.md`, and nothing found it. Both readings are offered
  now — the sibling folder and the one above the worktree — and a `..` in the
  middle of a path is resolved before the search.

## [0.1.73-z.14] - 2026-09-21

Built on Jean 0.1.73.

### Changed

- **JeanZ is built on Jean 0.1.73 again.** The merge of upstream Jean 1.0.1
  in 1.0.1-z.12 is reverted. It caused errors that were hard to find: in the
  desktop app with remote servers, some sessions showed only your own
  messages, answers appeared above their questions, and the pinned sessions
  in the sidebar switched on and off while an agent ran. All JeanZ changes
  stay, including the account email on the usage screen from 1.0.1-z.13.
  - These upstream 1.0 features are gone again: the combined view of all
    servers in the main window, the Recent tab and the new sidebar layout,
    and the Steer action. A remote opens in its own window again, as before.
  - **Install this build by hand, one time.** A copy on 1.0.1-z.12 or
    1.0.1-z.13 does not offer it as an update, because 0.1.73 counts as an
    older version. Open the DMG from the release page and drag JeanZ to
    Applications. After that, updates arrive in the app again.

- **Clear context asks before it deletes.** Clearing a session removes its
  history and the backend's resume id, and it cannot be undone. JeanZ now
  shows a confirmation first.

### Fixed

- **A question from the agent keeps its options.** Jean stopped the Claude
  CLI when the last piece of a question or plan arrived. That could happen
  before the CLI wrote the finished tool call to its output. The question
  showed while it was live, but after a session switch or a restart only its
  first sentence was left. Jean now stops the CLI only after the finished
  tool call is saved. A question whose options are missing now says so and
  points you to the message box. (#32)

## [1.0.1-z.13] - 2026-09-21

Built on Jean 1.0.1.

### Added

- **The usage screen and popover show which account you use.** Each backend
  line starts with the signed-in email, for example `you@example.com · max`.
  Claude reads it from `~/.claude.json` and Codex from its login token. Grok
  shows it when its user endpoint sends one. The MCP `get_usage` tool also
  returns it as `accountEmail`.

## [1.0.1-z.12] - 2026-09-21

Built on Jean 1.0.1.

### Added

- **JeanZ is now built on Jean 1.0.1.** The upstream releases 1.0.0 and 1.0.1
  are merged in. The largest upstream additions:
  - The main window can show the projects of all your remote servers
    together, with a server filter in the sidebar and a toggle for each
    server in the connections dialog. A window that you opened for one remote
    still shows only that remote.
  - A Recent tab in the sidebar lists the worktrees you worked in last.
  - Jean MCP and the Agent Browser are now always available to the agents.
    Jean repairs their setup at start.
  - A separate Steer action sends a message into a running turn. A normal
    send waits in the queue.
  - New MCP tools let an agent change a session's model and settings.
  - Many fixes for Windows, Codex, Docker, and the CLI paths.

### Changed

- **The sidebar has the upstream layout.** It has two tabs, Projects and
  Recent, one search field for projects and worktrees, and a footer with
  Settings and the version. The Home row, Starred, the per-project session
  filter and the sort menu stay.
  - A project row no longer has its own Settings and New worktree buttons.
    Use the project's context menu or the project page.
  - The version moved from the title bar to the sidebar footer.
  - New folder is a button next to Add project. Archived opens from the
    command palette and the dock menu.

- **All icons come from one icon set.** Upstream replaced its icons, so some
  icons look a little different.

- **On a phone, Jean is navigated with tabs instead of a drawer.** A floating
  bar at the bottom has four tabs — Home, Starred, History and Usage — and a
  round search button beside it that opens the command palette. The drawer that
  held the whole desktop project tree, four levels deep, is gone, and so is the
  swipe that opened it.
  - **Home** lists what needs you (sessions that finished since you last
    looked), the session you had open last, and every project, grouped by
    folder. The gear top right opens Settings.
  - **Starred** lists your starred sessions. On a phone they were easy to miss
    in the drawer; now they have a tab.
  - **History** lists the sessions you opened, most recently opened first —
    ordered by when you looked, not by when an agent last wrote.
  - **Usage** shows your plan usage. Its icon is a ring that fills to your
    highest limit and turns amber, then red, as you approach it.

  A project opens as a sheet that slides up over the tabs, and a session slides
  in from the right. The back arrow, or a swipe from the left edge, takes you
  back one step. A session opened from Starred, History, search or the unread
  count goes straight back to where you opened it, not to a project you never
  looked at. The tab you were on comes back after a reload.

- **On a phone, the title bar shows only the title.** Its buttons all moved to
  where you use them: Settings behind the gear on Home, the usage badge onto the
  Usage tab, the unread count onto the Home tab, updates and the About links
  onto the Settings page, and the file browser into the session header. In zen
  mode the title bar keeps its exit button, because zen hides every other way
  out. Nothing changes on the desktop.

### Fixed

- **Web Access no longer offers an update JeanZ cannot install.** When upstream
  Jean published 1.0.0, a phone connected to JeanZ showed "Update Available —
  Version 1.0.0 is ready on the host Jean app". Tapping Update did nothing: the
  host checked upstream's release feed, while JeanZ installs only its own
  builds, signed with a different key. The check now reads the JeanZ feed, the
  same one the app's own updater uses.

  Two things had to change with it, or real JeanZ updates would never have
  reached the phone. The check now compares against the version the build was
  released as — `0.1.73-z.11`, not the plain `0.1.73` it used to report — and
  it orders JeanZ builds by their `-z` number, so `z.12` counts as newer than
  `z.11`. The alert stops once a JeanZ build with this fix is installed on the
  host.

## [0.1.73-z.11] - 2026-09-21

Built on Jean 0.1.73.

### Added

- **Markdown and text files open as a readable page in the browser pane.** A
  `.md` file opens as a formatted page — headings, tables, task lists and code
  blocks with a copy button — and a `.txt` or a `.log` as monospace text. Before,
  the pane showed a Markdown file as its own source, and an em dash in a UTF-8
  text file came out as `â€"`. Reload reads the file from disk again, which is how
  you see an edit an agent has just made. Back, Forward and Grab do nothing for a
  file Jean draws itself, and are greyed out.

### Fixed

- **A file named in chat opens the file that was meant.** Clicking a path in an
  answer, or an `@`-mention, joined it onto the worktree root and hoped. In a
  monorepo, or for a file an agent wrote inside a package, that names a file
  which is not there, and the viewer opened on "File not found". Which file a
  link pointed at could even change with the worktree selected when you clicked.

  Jean now works out where the file is before it draws the link. The paths this
  session's own tool calls touched come first — a Read or an Edit records
  exactly where the agent was — then the worktree and any linked project, and
  failing all of those Jean searches the worktree for a path that ends with the
  reference. A reference that matches several files (twelve packages, one
  `README.md` each) asks which one you mean instead of choosing for you. A
  reference that matches nothing is no longer a link: it keeps its place in
  the text with a question-mark icon, and pointing at it explains what Jean
  checked. A file the agent writes during the turn becomes a link by itself
  when the turn ends. A path that starts with `~/` opens in your home folder —
  on a remote connection, the home folder of the machine Jean runs on. A path
  that starts with `../` opens the folder above the worktree, or, when the
  agent was working in a subfolder, the file it really touched there.

- **The chat composer stays above the keyboard on a phone.** Tapping the input
  used to push the composer and its toolbar under the on-screen keyboard, so you
  typed into a box you could not see. iOS Safari does not shrink the page for the
  keyboard the way other browsers do, and Jean's layout fills the screen exactly,
  so there was nothing left to scroll. Jean now measures the visible area and
  lifts the composer above the keyboard, the same way the terminal's extra-keys
  bar already did, and keeps the last message in view. Opening the terminal
  drawer still works as before — only the surface at the bottom compensates, so
  nothing is padded twice.

- **The title bar clears the status bar and the notch.** Added to an iPhone home
  screen, or held in landscape, the bar was drawn underneath the status bar and
  the buttons at the edges were hard to hit. The bar now reserves the room the
  phone asks for, on all four sides. Nothing changes on a desktop.

- **Buttons on a phone are big enough to hit.** The title bar was the only way to
  reach the sidebar, the file browser and Settings, and its buttons were 24
  pixels — smaller than a fingertip. They are 44 pixels on a phone now, and the
  bar grew to match. The Send button and the dialog close buttons did too. To
  make room, the GitHub, Sponsor and version links are hidden on a phone; they
  are all still in Settings and on Home.

- **Actions you could only reach by hovering are visible on a phone.** A phone
  has no hover, so these buttons simply did not exist there: editing, removing or
  sending a queued prompt, restoring or deleting an archived item, and the row
  actions on labels, commits, saved contexts and Linear issues. They are always
  visible on a touch screen now, and unchanged on a desktop.

- **Tapping an icon no longer leaves a tooltip stuck on the screen.** A tooltip
  opens on focus as well as on hover, so a tap opened one with nothing to close
  it. Tooltips are off on touch screens.

- **Dialogs fit a phone screen.** The plan dialog was wider than the screen, and
  the Approve buttons could be cut off the bottom — awkward, since approving a
  plan from a phone is one of the main reasons to open Jean there. It is
  full-screen on a phone now. The GitHub dashboard was squeezed into a box
  narrower than the screen instead of filling it. The release notes, teardown
  output and update dialogs ran edge to edge with their corners off-screen. Four
  more dialogs were measured against the wrong idea of the screen height on iOS
  Safari and were clipped at the top and bottom.

- **The projects sidebar is no longer hidden behind the file browser.** With both
  open on a phone, the file browser was drawn on top and dimmed the sidebar, so
  the main navigation sat behind the panel it should sit in front of. (#28)

- **Small phone fixes.** Toasts were 271 pixels wide on a 375-pixel screen and
  now use the full width less a margin. Pulling down at the top of the page no
  longer triggers the browser's own refresh, which used to fight Jean's
  swipe-down gesture for the command palette. Between 640 and 767 pixels wide the
  composer mixed the desktop and phone layouts and showed a floating card with a
  gap under it.

- **Web Access stops reloading the page when you leave the tab.** On a phone this
  happened constantly: switch to another app, take a call, lock the screen, and
  coming back to Jean threw away your composer draft, your place in the
  conversation and any dialog you had open.

  A mobile browser suspends a background tab and closes its WebSocket. Jean
  treated any dropped connection as a reason to reload the page, because a fresh
  page was the simplest way to rebuild its in-memory state. That trade made sense
  on a desktop, where the socket almost never drops, and was painful everywhere
  else.

  Jean now reconnects instead. When the socket comes back it re-runs the same
  bootstrap request the page start uses, replays the events it missed while it
  was away, and refetches its data — everything a reload did, without discarding
  what you were typing. Long-running work was never at risk: sessions and
  terminals live in the backend and keep going regardless.

  If the desktop app was updated while you were away, Jean still asks you to
  reload, because the page's code is genuinely out of date. Native remote clients
  keep the recovery screen they had.

- **Renaming a session from its right-click menu stays open.** Choosing
  Rename sometimes flashed the name field and closed it again, or saved the
  name before you had typed anything. The menu handed focus back to the row as
  it closed, and a short timer only usually beat it. The field now opens only
  after the menu has fully closed, so nothing takes focus from it.

  Two related slips are fixed with it. Right-clicking another session while a
  rename is open no longer saves the half-typed name; it drops the edit. And a
  right-click inside the name field now shows the normal Cut / Copy / Paste
  menu instead of the session menu. This applies to the sidebar rows, the
  Starred and Pinned rows, and the session tabs. (#29)

- **The Claude usage indicator reads the login you are actually using.** On some
  Macs the indicator never showed a number. It alternated between "Claude usage
  API is rate-limiting requests" and "Claude session expired", while Claude
  itself kept working.

  The login keychain can hold more than one item named `Claude Code-credentials`,
  and Jean asked for one without naming an account, so macOS returned whichever
  came first. Worse, Jean had created the duplicate itself: after refreshing a
  token it wrote the result under the account `claude`, while Claude Code stores
  its own item under your macOS user name. From then on Jean read a copy that
  nobody refreshed, and once it expired Jean was stuck with it.

  Jean now looks at every candidate item and takes the one that expires last, so
  an old copy can no longer win. A refreshed token is written back to the item it
  came from, never to a new one — which also removes the risk of rotating Claude
  Code's refresh token away and logging the CLI out. When a token is already
  expired and the refresh is declined, Jean says so instead of sending the dead
  token and reporting the answer as rate-limiting.

  If a Mac already has the stray item, this removes it from the picture
  (#30). You can also delete it
  directly; Claude Code's own item is not affected:

  ```sh
  security delete-generic-password -s "Claude Code-credentials" -a claude
  ```

- **Claude asks you questions and presents plans again.** Since Claude Code
  2.1.187 a Claude session could not show the question picker or a plan to
  approve: it fell back to a plain-text numbered list, and plan mode ended
  without a plan. Claude Code now offers `AskUserQuestion`, `EnterPlanMode`
  and `ExitPlanMode` only to a host that names a tool to answer permission
  requests, and Jean named none. Jean now runs a small internal MCP server,
  `jean-dialog`, for every Claude turn and points Claude at it.

  The server is separate from the Jean MCP server in Settings, so switching
  that off does not take questions or plans with it. The model never sees
  `jean-dialog` in its tool list. If `jean-dialog` is the only server Jean adds
  to a turn, Jean no longer passes `--strict-mcp-config`, so MCP servers you
  set up outside Jean in `~/.claude.json` still load.

  Also fixed on the way: Jean stopped the Claude process on the first,
  still-empty chunk of a question or plan, so the picker or the plan would have
  come up blank. Jean now waits until the whole tool input has arrived. (#1)

- **A URL in backticks is a link now.** An agent that wrote a dev-server
  address as code — `` `http://localhost:5174/#/demo` `` — left you with text
  to copy by hand, while the same address in a sentence was a link. Inline
  code that holds exactly one web address is now a link and opens in the
  embedded browser, like a file path in backticks already did. Code with
  anything else in it, and an address of another kind (`postgres://`), stay
  code.

## [0.1.73-z.10] - 2026-09-14

Built on Jean 0.1.73.

### Added

- **The browser pane opens more than HTML now.** Double-click in the Files
  sidebar, or click a path in a chat answer, and an image, an SVG, a PDF, a
  movie or a text file opens in the pane beside the chat. Only HTML did before;
  everything else went to the file viewer. Source files, archives and anything
  else the web view cannot draw still open there, and "Open" in the right-click
  menu always uses the file viewer.

  Markdown and plain text are a partial case worth knowing about: the web view
  shows them as text, but a `file://` text file carries no character set, so the
  web view reads it as Latin-1 and an em dash in a UTF-8 file shows as `â€"`.
  The file viewer renders Markdown properly and is one right-click away.

### Fixed

- **A file the browser pane cannot find now says so.** The pane showed a
  spinner that never stopped. The web view fails a missing file in a callback
  Jean never received, so nothing ever ended the load. Jean now checks the file
  before the pane loads it and shows a message that names it. Any other load
  that starts and never finishes ends in an error after 20 seconds, instead of
  spinning for good.

- **A movie no longer spins for ever either.** The web view hands a movie to its
  own player and then reports the page load as failed, although the player is on
  screen and playing. The pane counts a movie as loaded as soon as it starts.

- **Chat: a path whose name holds `#`, `?` or letters outside ASCII now becomes
  a link.** `bericht-übersicht.html` was left as plain text, and `q#1?draft.html`
  was cut at the `#` and treated as a fragment. Jean now reads a `#` or a `?` as
  part of the name when the name up to that point is not a file Jean can open.
  A name with a space is still not linked on its own: nothing tells
  `open out/report.html` (a command) from `04 report.html` (a name). Write that
  one as a normal Markdown link.

- **The browser address bar accepts a path.** Pasting `/Users/me/page.html`
  built `https:///Users/me/page.html` and loaded nothing, because the bar read
  anything with a dot in it as a web address.

- **Every Jean window now carries its own name.** With one window per remote
  the macOS Window menu, Mission Control and the app switcher listed them all as
  "Jean", because nothing ever set the window's own title. Each window is now
  named after the breadcrumb in its title bar — the instance, project and
  worktree it shows — and a connection window carries its remote's name from the
  moment it appears.

- **A cancelled prompt now comes back into the chat input.** If you stopped a
  turn after it started but before the first word of the answer, Jean threw the
  turn away and left the input empty, so the text was gone from both places and
  you had to type it again. The backend now reports when it discards a turn, and
  the input gets the prompt and its attachments back. A turn that already
  produced an answer still keeps that answer in the history and leaves the input
  empty. Text you typed after cancelling is never overwritten.

## [0.1.73-z.9] - 2026-09-14

Built on Jean 0.1.73. Fixes for what 0.1.73-z.8 shipped 30 minutes earlier.

### Fixed

- **A remote window whose connection you delete now closes itself.** The check
  that should have caught it could never run, so the window stayed open, fell
  back to the local backend, and drove this machine while looking like the
  remote one.

- **A cancelled first turn of a fork no longer writes into the original
  session.** A fork borrows the original's Claude conversation for its first
  turn and branches it. Cancelling that turn before any reply lost the branch
  flag while the borrowed id stayed, so the next message continued the
  original conversation and mixed the two.

- **A vibrancy change now reaches the next window.** Windows opened after the
  toggle kept the material read at startup.

## [0.1.73-z.8] - 2026-09-14

Built on Jean 0.1.73.

### Added

- **A remote instance now opens in its own window.** Connecting to a remote Jean
  replaced the local instance inside the single window, and every switch paid for
  a version probe, a full reload and a discarded cache. The main window now stays
  local, each remote gets a window of its own, and switching is a window focus.
  Opening a remote that is already on screen focuses its window. Each window
  remembers its own size and position, and the macOS menu acts on the focused
  window only. Web Access is unchanged — a browser has one page to work with.
  (#26)

- **Chat: the right-click menu of a link offers "Open in Default Browser".**
  It shows for a web link, and for a local HTML file when the file is on this
  machine. Clicking the link itself still uses the embedded browser.

- **Chat: fork a session in place, or from any message.** Jean could already fork
  a session into a new git worktree, but the action was buried in the Magic menu
  and it was the only shape on offer.
  ([#105](https://github.com/coollabsio/jean/issues/105))
  - **Fork Session (same Worktree)** makes a sibling session tab on the same
    files, for a second line of questions about the same code.
  - **Fork from here**, in the right-click menu of any message, keeps the
    conversation up to that point and drops the rest. Right-click an agent answer
    and the fork ends with it; right-click your own message and the fork stops
    just before it, so you can ask something different there.
  - Both fork actions are now in the session right-click menu, next to the
    renamed **Fork Session (new Worktree)**.

- **Jean MCP: two questions about your sessions, one call each.** An agent
  could not answer "which sessions can I archive?" or "do we have a session
  about X?" without walking `list_projects` → `list_worktrees` →
  `list_sessions` → `read_session_messages`. Ten projects with five worktrees
  is more than 60 calls before a single message is read, and the listing left
  out the manual status, labels, pins, stars and the linked issue or PR — the
  very signals the answer depends on.
  (#24)
  - **`list_all_sessions`** returns every session of every project as one flat
    page: effective status, days idle, the status you set by hand, the session
    label and the worktree labels, pinned and starred, the linked issue and the
    pull request with its cached state. Filter by project, by days idle or by
    status; sort `stale` to put the best archive candidates first; page with
    `limit` and `offset`. Absent values are left out rather than sent as
    `null`.
  - **`search_sessions`** searches message text **and** session names across
    every project, so a session found by its title alone still appears. Narrow
    it to one project, and include archived sessions when you want them.
  - **Two opt-in extras, priced honestly.** `includeRecap` returns the last
    `## Recap` block each session wrote — a summary by the agent that did the
    work, at no inference cost. `includeOpenWork` returns uncommitted file and
    unpushed commit counts per worktree. Both run only over the page that is
    returned, and neither ever reaches the network.
  - **`read_session_messages` can be cheap now.** `role: "user"` returns only
    your prompts and opens no run log at all; `excludeTools` drops tool
    payloads and reports a count instead; `maxCharsPerMessage` cuts each
    message. Messages come back in the order they were written, and `limit`
    now means messages rather than turns.
  - **Guidance for every backend, not only Claude.** The server sends MCP
    `instructions` when a client connects, and serves two prompts,
    `review_sessions_for_archiving` and `find_session`. Both say to show you
    the proposal and wait, and to archive nothing on their own. Nothing is
    written into your `~/.claude`.

- **Project page: a Home-style overview beside the worktrees.** The project
  page now answers, for one project, the questions the Home view answers for
  everything: what you did last, what you can act on, and what is waiting.
  (#23)
  - Three equal columns on a wide window: **Recent sessions** with **Recent
    activity** under it, then **Worktrees**, then **Open issues**. It is the
    same container-query grid as Home, so the two pages read the same way. The
    columns split at a wider point than Home's, because a worktree row carries
    the branch, git badges, diff stats and PR state.
  - **Recent sessions** lists every session of the project, across all its
    worktrees, newest first. It has the filter field and the label chips from
    Home. The field appears from two sessions on, where Home waits for six,
    because the list is already narrowed to one project. A project with no
    sessions keeps the heading and says so.
  - **Recent activity** shows only that project's events. Jean now filters the
    activity log in the backend, before the row limit, so a busy project can no
    longer push a quiet one out of its own feed.
  - **Open issues** lists the open GitHub issues, newest first, with their
    labels and a **new** mark for the last 24 hours. Click a row for the
    preview. Long lists stop at 20 rows and offer the full list. The section
    stays away for a project with no GitHub remote, and for one where the
    GitHub CLI is not signed in.
  - A button in the project header hides the overview, and the choice survives
    a restart. A search hides it too, and brings it back when the search is
    cleared.

- **The title bar names the remote instance.** A Jean connected to a remote
  instance showed the same `project › worktree` title as a local one, so the
  only sign of the remote was a small dot on the server icon in the title bar.
  The title now starts with the connection name, as in
  `Build server › jean › my-feature`. With no worktree selected it shows the
  connection name alone. The name also reaches the browser tab title, and it
  stays in zen mode and on a phone, where a wrong-machine mistake costs the
  most. A local Jean keeps the title it had. A browser tab on Web Access
  carries no connection name, so it keeps its title too.

### Changed

- **Escape no longer closes a session.** Escape is the reflex for dismissing a
  popover, a menu or an autocomplete, and every miss threw the open session
  back to the project page, mid-sentence. Close a session with **Cmd/Ctrl+W**
  (rebindable in Settings → Keyboard), the close button on the tab, or the
  close control in the session header. Escape still cancels a session rename,
  and still closes the dialogs, menus and terminal inside a session.

### Fixed

- **Embedded browser: links that open a new tab work again.** In a page shown
  in the browser pane, a link with "open in new tab" behaviour, and any page
  that calls `window.open`, did nothing at all. Such a link now opens as a new
  tab beside the current one. A link the pane cannot show (for example
  `mailto:`) goes to the system default application.

- **Chat: a forked session no longer starts with an empty head.** The fork showed
  the full conversation but the agent had none of it, because Jean cleared the
  backend resume id and only replayed history when the backend changed. A Claude
  fork now branches the transcript natively with `--fork-session`; every other
  backend gets the copied history injected on the first turn.

- **Chat: an Antigravity fork no longer continues the original conversation.**
  `antigravity_session_id` was the one resume id the fork did not clear, so the
  fork resumed the source instead of starting its own branch.

- **Chat: a fork no longer carries the original's stale run state.** Copied runs
  kept a checkpoint id pointing at the source worktree, a stale process id, and
  could stay marked as running — which made the fork refuse its first message.
  Attached contexts and linked issues or pull requests now follow the fork
  instead of being left behind.

- **A failed pin or star now says so.** Pinning or starring a session changed
  the screen and nothing else: the write to disk happened 500 ms later, and a
  failure only reached the log. The pin looked correct until the next start,
  when it was gone. This could happen on a disk error, and over Web Access when
  the connection dropped mid-write.
  (#25)
  - A pin, unpin, star or unstar now waits for its own write. If the write
    fails, the value goes back to what is on disk and an error toast names the
    action, with the reason under it.
  - A dropped Web Access connection reverts without a toast, because the client
    reloads from disk anyway.
  - Every other piece of UI state — sidebar width, expanded rows, drafts —
    still saves quietly in the background, as before.

- **JeanZ shows its own icon and its own name in the browser tab.** The flavor
  overlay renames the window and swaps the Dock icon, but it cannot reach the
  frontend: Vite builds `index.html` and copies `public/` before Tauri runs. A
  JeanZ app therefore served Jean's purple favicon and the title "Jean" over Web
  Access. The macOS webview has no tab strip, so this only ever showed in a
  browser or on a phone home screen.
  - The favicon, the apple-touch-icon, the browser tab title and the home-screen
    name now follow the flavor.
  - **The icons ship under a content-hashed filename, and stable Jean gets this
    too.** Every static asset except `index.html` is served with a one-year
    `immutable` cache, so new bytes at `/favicon.png` would never have reached a
    browser that already loaded it. `index.html` is served `no-store`, so the new
    name arrives on the next load. Any future icon change now reaches open tabs
    by itself.
  - The About dialog, the title bar and the "was updated" notice read the product
    name instead of spelling out "Jean".
  - The version row in Settings → General still says "Jean". It shows the version
    from `package.json`, which never carries the `-z.<n>` suffix, so naming it
    JeanZ would put the fork name beside the upstream version.

## [0.1.73-z.7] - 2026-09-11

Built on Jean 0.1.73.

### Changed

- **Home: recent sessions list every session and have a filter.** The list
  showed 8 sessions and a "Show more" button that went up to 25. It now shows
  all sessions from the start, newest first. In the three-column layout the
  column scrolls on its own.
  - A **Filter sessions...** field sits in the section header, like the one
    for projects. It matches the session name, the project, the worktree and
    the label, and ignores upper and lower case. Type a project name to see
    only the sessions of that project.
  - The field shows once there are 6 sessions, the same point as the projects
    filter. The label chips moved to their own line below the header.
  - When nothing matches, the list says so.
  - In both sections, a filter field that holds text now stays visible, so a
    filter can always be cleared.

### Fixed

- **Chat: relative image and file paths work in a session opened from the
  project page.** An image such as `![plan](docs/plan.png)` showed as broken,
  and a link to `docs/notes.md` did not open. The project page clears the
  active worktree, so Jean had no folder to put before the relative path. The
  session window now gives its own worktree folder to the images and links in
  it. (#19)

## [0.1.73-z.6] - 2026-09-10

Built on Jean 0.1.73.

### Added

- **Chat: links and HTML files in responses open in the embedded browser.**
  Click a web link or the path of an HTML file in an agent's reply, and Jean
  shows the page in the browser pane of the session.
  (#21)
  - Web links (`https://...`, `http://localhost:5173`) open in the embedded
    browser. A small ↗ button after the link, or Cmd-click (Ctrl-click on
    Windows and Linux), opens the system browser.
  - Paths of HTML files are now links: in plain text (`out/report.html`,
    `/tmp/report.html`), in backticks, and as `file://` URLs. The page loads
    with its styles, scripts and images. Cmd-click opens it in the default app.
  - Other file links still open in the file viewer.
  - Agents can open a page themselves with the new Jean MCP tool
    `open_in_browser`. It takes a URL or a file path. When the session's
    worktree is not on screen, the tab waits in its browser pane. A Jean
    connected to a remote backend skips a `localhost` URL, which points at the
    backend's machine.
  - In web access, there is no embedded browser: web links open a new tab and
    HTML files open in the file viewer, as before.

- **Global search: a matching project jumps to the top of Quick.** When you
  type the start of a project name in CMD+K, that project now shows first, in
  its own **Go to Project** group, above sessions and commands. Type a few
  letters and press Enter to switch project.
  - A project shows there when its name equals what you typed, or starts with
    it. Upper and lower case do not matter.
  - An exact match comes first. So `jean` opens the project **Jean**, even when
    a project called **jeanz** was opened more recently.
  - The other matches follow, most recently opened first. Among them, the
    project you are in comes last.
  - A match inside a name does not count: `app` does not pin **My App**. That
    project still shows in the normal Projects group.
  - A pinned project is not listed a second time further down.
  - This applies to Quick only. The Sessions, Projects and Search messages tabs
    are unchanged.

- **Chat: image embeds in responses show as images.** When an agent writes
  `![alt](path)`, Jean now shows the image in more cases.
  (#19)
  - A path with spaces (for example `~/Library/Application Support/...`) shows
    as an image, not as literal text.
  - A relative path opens from the current worktree, the same way links do.
    Encoded paths (`%20`), `file://` URLs, Windows drive paths and inline
    `data:image/...` images also work.
  - A file outside the folders Jean can serve directly (for example `/tmp`)
    is read through the file viewer's loader.
  - If the image cannot load, a small placeholder shows the alt text. Click it
    to open the file in the viewer.
  - Image syntax inside code blocks stays as text. Unsafe sources, such as
    `javascript:`, are still blocked.
  - Web access loads project and worktree images too.

- **Files sidebar: HTML files open in the embedded browser.** Double-click an
  HTML file, or select it and press Enter, to show the page in Jean's browser.
  The context menu of an HTML file now starts with **Browse now**.
  - `.html`, `.htm`, `.xhtml`, `.xht` and `.shtml` files count as HTML. Upper
    and lower case do not matter.
  - The page loads from disk, so its own stylesheets, scripts and images load
    too.
  - A single click on an HTML file now only selects it. To read the source,
    use **Open** in the context menu.
  - If a browser tab already shows the file, Jean reloads that tab instead of
    opening a second one. This shows your latest edits.
  - The browser opens where the browser shortcut opens it: in the session
    window when one is open, otherwise at the right side of the main window.
    With no workspace or session open, a message tells you to open one.
  - This works in the desktop app on this computer only. In web access, and
    when connected to a remote Jean, HTML files still open in the file viewer.

### Fixed

- **Starred: a star always shows.** A star on a session that Jean had not
  listed yet — a new session, one an agent created over Jean MCP, or one from
  another Jean app on the same data — was saved but never shown in the Starred
  section or on Home. Starring a session now refreshes the list.

- **New sessions reach every list at once.** Home, the Starred section, the
  command palette and the unread bell now learn about a new session as soon as
  it is created, also when an agent creates it over Jean MCP, and when a base
  session is reopened with its earlier sessions.

- **Session tabs work with a screen reader.** The tab bar's + button is named
  "New session", and the current session tab is marked as current.

## [0.1.73-z.5] - 2026-09-10

Built on Jean 0.1.73.

### Added

- **Back, Go to and Forward in the title bar.** Three buttons follow the
  connections and usage buttons, after a small gap. Back and Forward work like
  the buttons of a browser.
  - Back and Forward step through the places you visited: Home, a project
    page and a session. A new navigation after Back drops the forward steps.
  - Go to opens the command palette, so you can jump to a session or project.
  - `Cmd+[` goes back and `Cmd+]` goes forward. You can change both in
    Settings → Keybindings. The tooltips and the Keybindings pane show them as
    ⌘ [ and ⌘ ].
  - A place that can no longer be opened — its workspace was closed or its
    session archived — is replaced by the place Back actually took you. The
    next Back goes past it, and Forward still works.
  - The history is kept in memory. It starts again at launch, after Jean
    restores your last view. The buttons are hidden on mobile.

### Changed

- **Home lays its sections out in columns.** Projects, recent sessions and
  activity were stacked, so the activity feed sat below the fold.
  - The columns follow the width of the Home view, not of the window, because
    the sidebar takes a changing share of it. Wide: three columns, each of
    which scrolls on its own. Medium: sessions beside activity, with projects
    below. Narrow: one column.
  - Rows in the session and activity lists take two lines, so a narrow column
    does not cut a session name down to a few characters.
  - The Home row stays at the top of the sidebar when you scroll, and lines up
    with the section headers and the project folders below it.
  - The file browser is hidden on Home, where it had nothing to show. Its
    title bar button and its shortcut do nothing there. Your setting is kept,
    so the panel comes back with the next project.

- **Title bar: the Usage button shows how close you are to a plan limit.** It
  was a plain chart icon. It is now a badge with a ring and a percentage: the
  highest session or weekly figure of all signed-in backends (Claude, Codex,
  Grok). The button also moved after the connections button.
  - The tooltip names the limit, for example "Claude · Weekly 64%".
  - The ring is blue below 70%, amber from 70% and red from 90%, the same as
    the bars in the Usage pane.
  - Sub-limits, such as Claude Sonnet and Codex Reviews, do not count. The
    dock badge ignores them too.
  - With no signed-in backend, or before the figures load, the badge shows the
    chart icon.
  - A click still opens the Usage pane in a popover.

- **Sidebar: a pinned session carries a pin on its row.** It sits beside the
  star of a starred session, under the workspace and in the Starred section.
  Rows in the Pinned section carry no pin, since every row there is one.

- **Sidebar: a session's label comes last on its row.** It sits after the
  activity timestamp.

### Fixed

- **Home: a failed activity load says so.** The feed showed "Nothing yet"
  when the load failed, and it never tried again. It now shows "Could not load
  activity" with a Retry button. A refresh that fails after the feed has
  loaded keeps the events on screen.

- **Sidebar: a project row click always shows the project page.** For some
  projects the click opened a session instead.
  - With **Restore last session on project switch** on — the default — the
    project page reopened the last session of the project the moment it
    appeared. A click on the project row is a request for the page itself, so
    it now skips that restore once. Other project switches still restore.
  - A click on the row of the project you are already in left its open
    session on top. The click now closes that session.

- **Sidebar: a workspace row click shows the session it opens.** The click
  selected a session but left a collapsed row collapsed, so the selected
  session was not visible in the tree. The row now expands. A workspace with
  no sessions stays collapsed, since there is nothing to show.

- **Sidebar: pinned sessions are indented like a workspace's sessions.** They
  sat flush under the Pinned row, with no guide line. They now have the same
  offset and guide line as the sessions under a workspace, also on a narrow
  sidebar. (#17)

- **Sidebar: a Starred or Pinned row opens its session in place.** The click
  also expanded the session's workspace and scrolled the tree to the original
  row, away from the row you clicked. The tree now stays where it is. The
  command palette, the unread bell and Home still reveal the session in the
  tree. (#18)

## [0.1.73-z.4] - 2026-09-10

Built on Jean 0.1.73. JeanZ versions carry a `-z.<n>` suffix; the counter is
this fork's own and never restarts.

### Added

- **Star sessions to keep them in reach from anywhere.** Pinning keeps a
  session under one project's row. A star is the global counterpart: starred
  sessions sit at the top of the sidebar, right under Home, whatever project is
  selected.
  - Star and Unstar sit in the session menu next to Pin to Project. A pin is
    local and a star is global; a session can carry both, and they are
    independent.
  - The sidebar's **Starred** section shows each session with its project and
    workspace, since the list crosses projects. It collapses like a workspace
    row, shows a count while collapsed, remembers that across restarts, and
    disappears while nothing is starred.
  - The Home view gets a **Starred** section above Recent sessions, with the
    same rows.
  - Both lists keep star order, newest star last, so a starred session stays
    where you left it — Recent sessions already orders by activity.
  - Starred rows carry the full session menu, like pinned rows: rename,
    status, labels, pin, archive, delete. A starred session also shows a small
    star on its row in the tree and in the Pinned block.
  - A star follows its session when the session moves to another workspace.
    An archived starred session drops out of the lists but keeps its star, so
    restoring it brings the row straight back.
  - Stars are saved with the rest of the sidebar state on this machine, like
    pins.

- **Sidebar: sort the sessions of a project.** Sessions under a workspace
  always came back in one fixed order, so a long list could only be scanned.
  A sort button now sits on the project row, next to "Filter sessions".
  - **Default** keeps today's order exactly. **Last activity** starts newest
    first; **Title** starts A → Z, ignores case and compares numbers as numbers,
    so "session 2" comes before "session 10".
  - Picking the active mode again flips its direction. The direction is also
    offered on its own, in words that fit the mode — "Newest first" / "Oldest
    first", "A → Z" / "Z → A".
  - The button stays dimmed on the default order and turns full strength with
    a mode-specific icon otherwise, so a non-default order is never invisible.
    Its tooltip names the active order.
  - The sort works inside each status group of each workspace. The groups, the
    order of the workspaces and the Pinned block are all left as they were.
  - Each project remembers its own sort across restarts.

- **A Home view collects recent sessions and an activity log.** Jean opened on
  the last thing you had selected, so picking work back up after a break meant
  walking the sidebar project by project to find what had moved.
  - **Recent sessions** lists the sessions you touched last, newest first,
    across every project, with the status dot and the labels each row carries
    in the sidebar. Click one to open it.
  - **Recent activity** is a history feed rather than a to-do list: runs that
    finished, were cancelled or crashed, commits, pull requests opened, merged
    and closed, and finished AI code reviews. A row that has a URL, such as a
    pull request, opens it; the rest jump to the session.
  - The log holds the newest 500 records and is trimmed in place, so it never
    grows without a bound.

- **An agent can mark its own session complete.** The MCP tool
  `set_session_status` takes `completed`, so an agent that has finished its work
  takes the session off Jean's attention list itself, instead of leaving it for
  you to clear by hand. Omit `sessionId` and it targets the calling session.
  Live states — running, waiting for input, plan approval, crashed — still win
  while the session is active; the manual status shows once it goes idle.

- **JeanZ inherits stable Jean's look and client settings on its first start.**
  Jean's own data — projects, sessions, worktrees, preferences, CLI logins —
  is shared by path and was never at risk. Two stores sit outside that
  directory and follow the bundle identifier instead, so a JeanZ build with its
  own identifier would have started with both of them empty.
  - The WebView store carries the theme, the zoom level, the client
    preferences, the cached model catalog and the remote-connection list. The
    whole store is copied, so cookies and IndexedDB come along too. The
    per-origin directories inside it are named from the page origin and a salt
    that travels with the tree, so the copy lands where the new WebView looks.
  - The Tauri plugin state beside the data directory is copied as well: the
    window geometry and the persisted file scope.
  - It happens once. A later start never overwrites what JeanZ has since
    written, and a copy that fails part way leaves nothing behind, so the next
    start tries again instead of treating a half-copy as finished.
  - Every step is best effort. A failure leaves JeanZ with the empty state it
    would have had anyway and never stops it from starting.

- **Pinned sessions get the same context menu as every other session row.** A
  right-click on a pinned row offered one item, "Unpin from Project", while the
  identical session under its workspace offered the full menu. Renaming or
  archiving a pinned session meant finding it again somewhere else.
  - The pinned row now carries the shared session menu: open, rename, status,
    labels, pin/unpin, archive and delete.
  - Rename works inline on the row, exactly as it does in the tree.
  - Delete follows the removal preference, so it archives unless you have set
    it to delete for real.
  - Pinned rows come from several workspaces at once, so rename and removal
    now take their target per call. Rows that all share one workspace keep the
    simpler bound handlers.
  - Pinned rows still stay out of the canvas keyboard navigation, which counts
    workspace sections.

- **Remote connections: a login proxy is named instead of retried forever.** A
  remote Jean server behind an SSO proxy such as Cloudflare Access, Authelia,
  Authentik, Google IAP or oauth2-proxy left the desktop app reconnecting every
  ten seconds with no explanation.
  - The desktop app genuinely cannot sign in to one. Its page origin is
    `tauri://localhost`, so every call to the remote host is cross-origin and
    carries no cookies, and a WebView cannot put headers or cookies on a
    WebSocket handshake at all. A browser can, because there the page and the
    socket share the proxy's origin.
  - Jean now recognises the proxy: a real Jean server always answers
    `/api/auth` with JSON, for 200 and for 401 alike, so an HTML body or a
    redirect to another origin means something else replied.
  - The message says what to do — reach the server over a private network such
    as Cloudflare One/WARP or Tailscale, or open the URL in a browser, where
    the login works.
  - The ten-second auto-retry stops for this failure, since no retry can fix
    it. The manual Retry button stays.
  - Adding or editing such a connection is blocked while you are still in the
    dialog, next to an invalid token. Every other probe failure stays
    non-blocking, so a server that is merely offline can still be saved.
  - Browser web access is exempt: there the proxy's own session cookie works.

- **Global search: Sessions and Projects each get their own tab.** CMD+K had
  Quick and Search messages only, so sessions, projects, connections and every
  static command shared one list. Quick caps the sessions at eight and the rest
  is mixed in with commands, so the row you wanted was often truncated away or
  buried.
  - The **Sessions** tab lists every session across every project, newest
    activity first, with no cap and no commands mixed in. Unlike Quick it also
    lists the session you already have open.
  - The **Projects** tab lists every project, most recently opened first.
  - Both use the same rows Quick uses — backend icon, status, "time ago" for
    sessions; avatar and label for projects — and both filter the loaded data
    as you type. Only "Search messages" still asks the backend.
  - Tab cycles all four tabs and Shift+Tab cycles back; it used to flip
    between two. Clicking a tab still works, which is the route on mobile, and
    the tab strip wraps rather than squeezing in a narrow window.
  - The placeholder and the empty state name the tab you are in.
  - Opening a session from either tab goes through the same navigation as
    everywhere else, so the sidebar follows the jump.

### Changed

- **A session that finishes a run is Review, not Completed.** Sessions skipped
  the review state and landed in Completed on their own, so "Completed" said
  nothing about whether anyone had looked at the work.
  - A run that ends cleanly now reports as **Review ready**. `completed` is a
    manual status only: you pin it from the Set Status menu, or an agent pins it
    for its own session through the MCP `set_session_status` tool.
  - The unread bell and the command palette follow the same rule. They read
    "Review ready" for a finished run and keep the light-blue "Completed" for a
    pinned one.
  - A pinned Completed no longer counts toward a worktree's review tally on the
    project canvas, and no longer pulls the worktree summary back to review. You
    marked it done, so it is done.
  - `cancelled`, `crashed` and the live states are untouched.

- **The base session carries a "Base Session" badge everywhere.** A base
  session is named after the default branch, so the sidebar listed it as an
  ordinary workspace called `main`, while the project canvas dropped the name
  and printed `Base Session` in its place. The same session went by two names,
  and neither surface told you what the other one meant.
  - Both now show the branch name followed by the same small **Base Session**
    pill. The sidebar drops the pill below 200px of width, where the row has no
    room, the way it already drops the last-active time and the labels.
  - Screen readers keep the wording: the canvas row and its drag handle read
    "Open main (Base Session)" and "Reorder main (Base Session)".

- **Session context menu: "Set Status" is now "Status".** The verb added
  nothing next to the neighbouring rows.

- **Sidebar: a row fades after two days, not seven.** A finished session six
  days old still rendered at full weight, long past the point where it is
  worth scanning. The threshold is now 48 hours, which lines up with the age
  label: everything reading "2d ago" or older is faded, everything reading
  "1d ago" or newer is not.

- **The sidebar now follows a command-palette jump.** Opening a session with
  CMD+K moved the main area but left the tree behind: the previous selection
  stayed highlighted, the target's project and workspace could still be
  collapsed, and a row further down the list was never scrolled to. You saw a
  session with no idea where it lived.
  - Every programmatic jump — the palette, the unread bell, the Home view —
    now selects the target workspace, opens the folders above the project, the
    project itself and the workspace, and scrolls the session row into view.
  - The scroll uses `block: 'nearest'`, so a row already on screen does not
    move, and it follows the system "reduce motion" setting.
  - One reveal per jump. Scrolling away afterwards is never undone.
  - Picking a project in the palette opens the folders above it and scrolls to
    its row. The project's own subtree is left as you had it.
  - The mobile drawer gets the same behavior, since it renders the same tree.

- **Sidebar: the "Pinned" block is now a tree row like any other.** Its parent
  was a small uppercase caption, so it broke the alignment of the workspace
  rows directly below it, and its sessions were indented differently from
  ordinary session rows.
  - The parent takes the workspace row's geometry — the same height, padding,
    indent (including the narrow-sidebar indent) and full-width hover.
  - It expands and collapses with the same chevron as a workspace row, and
    that expansion is remembered across restarts, per project.
  - While collapsed it carries the same count badge a collapsed workspace row
    carries.
  - The pinned sessions now match session rows exactly, and the bespoke
    separator line under the block is gone — spacing comes from being a row.
  - The row is a button, so Enter and Space open and close it. It still stays
    out of the canvas keyboard index, which counts workspace sections.
  - The canvas variant of the block is untouched.

### Fixed

- **A renamed or restored session updates everywhere at once.** Renaming a
  session refreshed only its own workspace list, so the Home view's Recent
  sessions, the command palette and now the Starred section kept the old name
  for up to five minutes. Restoring an archived session had the same gap.
  Both now refresh the list those views share.

- **The development build no longer writes to the installed app's data.** The
  data directory stopped following the bundle identifier so that JeanZ and
  stable Jean could share one set of projects, sessions and CLI logins. That
  swept in `bun run tauri dev`, which had always had its own profile: a debug
  run read and wrote the real data and raced the installed app over the same
  unlocked JSON files.
  - The development identifier is now the one build held apart. Release flavors
    such as JeanZ still share stable Jean's directory, which is the point.
  - `JEAN_DATA_DIR` still overrides both, for an isolated profile.
  - First-start seeding is held apart the same way. The development build had
    counted as a flavor, so its first launch copied stable Jean's WebView
    store — which holds the remote-connection list, access tokens included —
    into its own.

- **The activity feed keeps one row per session instead of one per turn.** A
  run is one chat turn, not one session, so a long session appended "Session
  finished" on every turn and pushed the commits, pull requests and reviews the
  feed exists to show out of the 500-record log within an afternoon.
  - A session now holds a single row, carrying its latest outcome. A session
    that finished and was then cancelled reads as cancelled, not both.
  - Records that share one second are no longer returned oldest-first. A commit
    and the pull request opened from it are written in the same second, and the
    feed had shown them in reverse.

- **A server behind TLS is no longer mistaken for an SSO login proxy.** The
  check treated any redirect that left the origin as a login proxy, and a
  redirect from `http://host:8080` to `https://host:8080` leaves the origin.
  A healthy server entered over `http://` was therefore reported as sitting
  behind a proxy, and — because that verdict blocks saving — could not be added
  at all.
  - The host is compared now, not the whole origin. A real login proxy answers
    from another host, such as `team.cloudflareaccess.com`. A scheme or port
    change on the same host is an ordinary redirect.

- **Sidebar: a project row no longer collapses on a click.** Clicking a
  workspace row left its open/closed state alone — only the chevron changed it
  — but clicking a project row expanded or collapsed the project. The two row
  types look the same and sit in the same tree, so the same click gave two
  different results, and a project collapsed by accident whenever you only
  meant to click the row.
  - A click on a project row now opens the project canvas, whether the project
    has workspaces or not. It was the behavior of an empty project already, and
    a project that has workspaces had no row to click its way in.
  - The chevron is the only control for expand and collapse, for projects and
    for workspaces alike. Double-click to rename and the context menu are
    unchanged.

- **Context menus: submenu rows now match the rows above and below them.** The
  "Status" and "Labels" rows in the session context menu are submenu triggers,
  not plain menu items, and the shared `ContextMenuSubTrigger` was missing the
  icon and spacing rules that `ContextMenuItem` carries. Their icons stayed at
  full foreground colour while every sibling icon was faded, and their text sat
  8px to the left of the text on every other row.
  - The sub-trigger now uses the same `gap-2`, faded-icon and icon-size rules
    as a menu item, so the labels line up and the icons share one tone.
  - The chevron on the right is now faded as well, to match the leading icons.
  - The "Run" submenu on a worktree with several run scripts is corrected by
    the same change.

- **macOS stops re-asking JeanZ for access to other apps' data.** JeanZ shipped
  the stable `com.jean.desktop` bundle identifier, but it is signed by a
  different Developer ID team than Jean. macOS records a privacy grant against
  the bundle identifier _and_ the code signature it saw, so each app failed the
  requirement the other had stored: the dialog "JeanZ.app would like to access
  data from other apps" came back on every launch, and allowing it invalidated
  stable Jean's grant in turn.
  - JeanZ now ships `com.jean.desktop.jeanz`. Each app gets its own privacy
    record, so one grant sticks.
  - The data stays shared. The desktop app no longer takes its data directory
    from the bundle identifier — it calls `jean_core::resolve_data_dir()`,
    which returns the platform data directory plus a constant. Projects,
    sessions, worktrees, preferences and CLI logins are untouched, and no
    install has to migrate.
  - `JEAN_DATA_DIR` now also overrides that directory for the desktop app, not
    only for the headless host, which is how an isolated profile is made.
  - Project avatars and pasted images keep loading: the asset protocol scope
    follows the identifier, so the shared directory is granted by its real path
    at startup.
  - Nothing is lost in the move. On its first start JeanZ copies stable Jean's
    WebView store and plugin state across, so it opens looking exactly like the
    app it was built from — same theme, same zoom, same client preferences,
    same remote connections, same window geometry. Only the log directory is
    left behind, which nobody misses.
  - A locally built JeanZ is ad-hoc signed, so its code hash changes on every
    build and no grant can stick for it. Only a Developer ID build has a stable
    identity.

- **Sidebar: the scrollbar no longer covers the session timestamp.** A session
  row carried left padding only, so its "time ago" text ended flush with the
  sidebar edge and the scrollbar thumb was drawn on top of it once the list
  grew long enough to scroll.
  - The session row now keeps the same `pr-2` as the workspace row above it,
    so both end at the same place.
  - The tree's scroll container reserves a lane for the scrollbar
    (`scrollbar-gutter: stable`), so nothing is drawn over the row and the
    tree no longer shifts sideways the moment the list starts to overflow.

- **Project canvas: labels you created but assigned to nobody now survive a
  restart.** The canvas keeps a per-project label registry so a label stays in
  the picker after you take it off the last worktree. The frontend wrote that
  registry into `project_canvas_settings.<project>.labels`, but the Rust
  `ProjectCanvasSettings` struct had no such field, and serde drops unknown
  fields — so every save discarded it.
  - A label you created and then unassigned disappeared from the picker on the
    next start, and a colour change was lost with it. The registry rebuilt
    itself from the labels still on worktrees, which made the loss look like
    the label had never been created.
  - Rust now carries `labels` next to `pinned_labels`, with the same
    `#[serde(default)]` and empty-list skip, so old state files still load and
    a project without labels writes no extra key.
  - Pinned labels were never affected; they always had a Rust field.

## [0.1.73-z.3] - 2026-09-09

Built on Jean 0.1.73.

### Added

- **Title bar: a Usage button that shows plan limits in place.** Plan limits for
  Claude, Codex and Grok were only visible in Settings → Usage, which covers the
  whole app for a glance at a percentage. A chart button now sits in the left
  title bar, after Settings, and opens the same pane in a popover under it.
  - The popover shows every installed and signed-in backend, with the same
    progress bars, plan names, reset times and Refresh button as the Settings
    pane.
  - A "Settings" button in its header opens Settings on the Usage pane, for the
    times you want the full-height view.
  - The usage figures load only while the popover is open, and they are shared
    with the dock's usage badge, so opening it asks the backends for nothing
    they were not already asked.
  - The dock usage dropdown is unchanged. It follows the active session, while
    the title bar button is always in reach.

- **Files sidebar: a context menu on file and folder rows.** A row could only
  be left-clicked into Jean's internal viewer. A right-click now gives Open,
  Open in your editor, Open in Default App, Reveal in Finder, Open in Terminal
  (folders only), Add to Chat, Copy Path and Copy Relative Path.
  - "Reveal in Finder" selects the target inside its parent folder. Windows
    shows it in Explorer. Linux opens the parent folder, because it has no
    portable flag to select a file.
  - "Open in Default App" hands the file to the application the operating
    system has registered for it, so images and PDFs no longer open in a code
    editor.
  - "Add to Chat" puts the row into the composer as an `@mention` and attaches
    the file, the same as the `@` popover does.
  - Items that need a host shell are hidden in web access. Open, Add to Chat
    and the two copy items stay available.

### Fixed

- **JeanZ keeps its own UI state, so stable Jean can no longer erase it.** JeanZ
  shares one app-data directory with stable Jean on purpose, so both builds
  read and write the same files. They do not share a `UIState` schema: a build
  that does not know a field drops that field when it saves, which silently
  deleted the newer build's state. Workspace expansion, added in JeanZ first,
  disappeared on every restart for anyone who also ran stable Jean.
  - JeanZ now uses `ui-state_jeanz.json`; stable Jean keeps `ui-state.json`.
  - On its first start JeanZ reads the shared file once, so the window layout,
    drafts and expansion carry over. Every later save goes to the JeanZ file.
  - The flavor is recognised from the build config and from the `.app` bundle
    name, so both signals must miss before a JeanZ build is read as stable Jean.
  - Projects, sessions, preferences and CLI logins are still shared, which is
    the point of the shared directory.

- **Sidebar: "Completed" and "Cancelled" session statuses now change the row.**
  Setting a session to Completed had no visible effect, and Cancelled did not
  move the row out of the Review section. Three causes were corrected:
  - Completed shared the green indicator with "Review ready". It now has its own
    light-blue dot, in the sidebar as well as in the unread bell and the command
    palette.
  - Completed, Cancelled, Review and Crashed all shared one "Review" section.
    Completed and Cancelled each get their own sidebar section now. Crashed stays
    under Review, because it still needs attention.
  - A pinned Completed or Cancelled status was discarded while a session waited
    for a plan approval or an answer, so the pin did nothing. A pinned terminal
    status now wins over a waiting status. It still does not hide a run that is
    in flight, scheduled, or crashed.

[unreleased]: https://github.com/azeitler/splitkick/compare/splitkick-v1.8.1...HEAD
[1.8.1]: https://github.com/azeitler/splitkick/compare/splitkick-v1.8.0...splitkick-v1.8.1
[1.8.0]: https://github.com/azeitler/splitkick/compare/splitkick-v1.7.9...splitkick-v1.8.0
[1.7.9]: https://github.com/azeitler/splitkick/compare/splitkick-v1.7.8...splitkick-v1.7.9
[1.7.8]: https://github.com/azeitler/splitkick/compare/splitkick-v1.7.7...splitkick-v1.7.8
[1.7.7]: https://github.com/azeitler/splitkick/compare/splitkick-v1.7.6...splitkick-v1.7.7
[1.7.6]: https://github.com/azeitler/splitkick/compare/splitkick-v1.7.5...splitkick-v1.7.6
[1.7.5]: https://github.com/azeitler/splitkick/compare/splitkick-v1.7.4...splitkick-v1.7.5
[1.7.4]: https://github.com/azeitler/splitkick/compare/splitkick-v1.7.3...splitkick-v1.7.4
[1.7.3]: https://github.com/azeitler/splitkick/compare/splitkick-v1.7.2...splitkick-v1.7.3
[1.7.2]: https://github.com/azeitler/splitkick/compare/splitkick-v1.7.1...splitkick-v1.7.2
[1.7.1]: https://github.com/azeitler/splitkick/compare/splitkick-v1.7.0...splitkick-v1.7.1
[1.7.0]: https://github.com/azeitler/splitkick/compare/splitkick-v1.6.6...splitkick-v1.7.0
[1.6.6]: https://github.com/azeitler/splitkick/compare/splitkick-v1.6.5...splitkick-v1.6.6
[1.6.5]: https://github.com/azeitler/splitkick/compare/splitkick-v1.6.4...splitkick-v1.6.5
[1.6.4]: https://github.com/azeitler/splitkick/compare/splitkick-v1.6.3...splitkick-v1.6.4
[1.6.3]: https://github.com/azeitler/splitkick/compare/splitkick-v1.6.2...splitkick-v1.6.3
[1.6.2]: https://github.com/azeitler/splitkick/compare/splitkick-v1.6.1...splitkick-v1.6.2
[1.6.1]: https://github.com/azeitler/splitkick/compare/splitkick-v1.6.0...splitkick-v1.6.1
[1.6.0]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.24...splitkick-v1.6.0
[1.5.24]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.23...splitkick-v1.5.24
[1.5.23]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.22...splitkick-v1.5.23
[1.5.22]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.21...splitkick-v1.5.22
[1.5.21]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.20...splitkick-v1.5.21
[1.5.20]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.19...splitkick-v1.5.20
[1.5.19]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.18...splitkick-v1.5.19
[1.5.18]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.17...splitkick-v1.5.18
[1.5.17]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.16...splitkick-v1.5.17
[1.5.16]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.15...splitkick-v1.5.16
[1.5.15]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.14...splitkick-v1.5.15
[1.5.14]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.13...splitkick-v1.5.14
[1.5.13]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.12...splitkick-v1.5.13
[1.5.12]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.11...splitkick-v1.5.12
[1.5.11]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.10...splitkick-v1.5.11
[1.5.10]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.9...splitkick-v1.5.10
[1.5.9]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.8...splitkick-v1.5.9
[1.5.8]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.7...splitkick-v1.5.8
[1.5.7]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.6...splitkick-v1.5.7
[1.5.6]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.5...splitkick-v1.5.6
[1.5.5]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.4...splitkick-v1.5.5
[1.5.4]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.3...splitkick-v1.5.4
[1.5.3]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.2...splitkick-v1.5.3
[1.5.2]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.1...splitkick-v1.5.2
[1.5.1]: https://github.com/azeitler/splitkick/compare/splitkick-v1.5.0...splitkick-v1.5.1
[1.5.0]: https://github.com/azeitler/splitkick/compare/splitkick-v1.4.1...splitkick-v1.5.0
[1.4.1]: https://github.com/azeitler/splitkick/compare/splitkick-v1.4.0...splitkick-v1.4.1
[1.4.0]: https://github.com/azeitler/splitkick/compare/splitkick-v1.3.0...splitkick-v1.4.0
[1.3.0]: https://github.com/azeitler/splitkick/compare/splitkick-v1.2.2...splitkick-v1.3.0
[1.2.2]: https://github.com/azeitler/splitkick/compare/splitkick-v1.2.1...splitkick-v1.2.2
[1.2.1]: https://github.com/azeitler/splitkick/compare/splitkick-v1.2.0...splitkick-v1.2.1
[1.2.0]: https://github.com/azeitler/splitkick/compare/splitkick-v1.1.0...splitkick-v1.2.0
[1.1.0]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.15...splitkick-v1.1.0
[1.0.15]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.14...splitkick-v1.0.15
[1.0.14]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.13...splitkick-v1.0.14
[1.0.13]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.12...splitkick-v1.0.13
[1.0.12]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.11...splitkick-v1.0.12
[1.0.11]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.10...splitkick-v1.0.11
[1.0.10]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.9...splitkick-v1.0.10
[1.0.9]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.8...splitkick-v1.0.9
[1.0.8]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.7...splitkick-v1.0.8
[1.0.7]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.6...splitkick-v1.0.7
[1.0.6]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.5...splitkick-v1.0.6
[1.0.5]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.4...splitkick-v1.0.5
[1.0.4]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.3...splitkick-v1.0.4
[1.0.3]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.2...splitkick-v1.0.3
[1.0.2]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.1...splitkick-v1.0.2
[1.0.1]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.0...splitkick-v1.0.1
[1.0.0]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.0-rc.3...splitkick-v1.0.0
[1.0.0-rc.3]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.0-rc.2...splitkick-v1.0.0-rc.3
[1.0.0-rc.2]: https://github.com/azeitler/splitkick/compare/splitkick-v1.0.0-rc.1...splitkick-v1.0.0-rc.2
[1.0.0-rc.1]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.26...splitkick-v1.0.0-rc.1
[0.1.73-z.26]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.25...v0.1.73-z.26
[0.1.73-z.25]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.24...v0.1.73-z.25
[0.1.73-z.24]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.23...v0.1.73-z.24
[0.1.73-z.23]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.22...v0.1.73-z.23
[0.1.73-z.22]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.21...v0.1.73-z.22
[0.1.73-z.21]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.20...v0.1.73-z.21
[0.1.73-z.20]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.19...v0.1.73-z.20
[0.1.73-z.19]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.18...v0.1.73-z.19
[0.1.73-z.18]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.17...v0.1.73-z.18
[0.1.73-z.17]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.16...v0.1.73-z.17
[0.1.73-z.16]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.15...v0.1.73-z.16
[0.1.73-z.15]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.14...v0.1.73-z.15
[0.1.73-z.14]: https://github.com/azeitler/splitkick/compare/v1.0.1-z.13...v0.1.73-z.14
[1.0.1-z.13]: https://github.com/azeitler/splitkick/compare/v1.0.1-z.12...v1.0.1-z.13
[1.0.1-z.12]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.11...v1.0.1-z.12
[0.1.73-z.11]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.10...v0.1.73-z.11
[0.1.73-z.10]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.9...v0.1.73-z.10
[0.1.73-z.9]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.8...v0.1.73-z.9
[0.1.73-z.8]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.7...v0.1.73-z.8
[0.1.73-z.7]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.6...v0.1.73-z.7
[0.1.73-z.6]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.5...v0.1.73-z.6
[0.1.73-z.5]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.4...v0.1.73-z.5
[0.1.73-z.4]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.3...v0.1.73-z.4
[0.1.73-z.3]: https://github.com/azeitler/splitkick/compare/v0.1.73-z.2...v0.1.73-z.3
