# Several Claude accounts (#90, proof of concept; global switch #131)

## Claude CLI behaviour (verified 2026-11-06, Claude Code 2.1.277, macOS)

Sources: the Claude Code authentication docs
(https://code.claude.com/docs/en/authentication), the community notes in
https://gist.github.com/KMJ-007/0979814968722051620461ab2aa01bf2, and the CLI
binary itself (`~/.local/share/claude/versions/2.1.277`). The official docs do
not describe the Keychain name; the binary is the source for that.

- **Logins are isolated per config folder.** `CLAUDE_CONFIG_DIR=<dir> claude
auth status` in a new, empty folder reports `loggedIn: false`,
  `configDirectory: <dir>`, `projectsDirectory: <dir>/projects`, while the
  root install stays logged in. The design depends on this.
- **Keychain service name (macOS).** Function `SO()` in the CLI:
  - `CLAUDE_CONFIG_DIR` unset → `Claude Code-credentials` (the root install).
  - set → `Claude Code-credentials-` + the first 8 hex chars of
    `sha256(CLAUDE_CONFIG_DIR.normalize("NFC"))`. The input is the **raw env
    string** (`process.env.CLAUDE_CONFIG_DIR`); no `~` expansion, no path
    resolution, no trailing-slash trim.
  - So `CLAUDE_CONFIG_DIR=~/.claude` (expanded) is a **different login** from
    the root install, and `/x/acc` and `/x/acc/` are two different logins.
    Jean normalizes the folder once on save and passes that exact string
    everywhere; the root install never gets the variable.
  - The account in the item is the macOS user name. The suffix can be checked
    without reading the secret: `security find-generic-password -s
"Claude Code-credentials-<hash>"` (no `-w`).
- **Files.** With `CLAUDE_CONFIG_DIR` set, the global config with
  `oauthAccount` is `<dir>/.claude.json` (created on the first run) and the
  file credentials are `<dir>/.credentials.json` (Linux, Windows, macOS
  fallback). The root install uses `~/.claude.json` and
  `~/.claude/.credentials.json`.
- **Login for another folder.** `claude auth login` (subcommands `login`,
  `logout`, `status`) honours `CLAUDE_CONFIG_DIR` from the process env. Jean
  runs `env CLAUDE_CONFIG_DIR=<dir> <claude> auth login` in its login terminal.
- **Resume is per folder.** `CLAUDE_CONFIG_DIR=<empty dir> claude -p --resume
<id of a root-install session>` fails with `No conversation found with
session ID: <id>`. Transcripts live in `<dir>/projects/<cwd>/<id>.jsonl`.

- **End to end with a real second login** (2026-11-06, a different account
  from the root install): `claude auth login` with `CLAUDE_CONFIG_DIR` set
  created the Keychain item with exactly the computed suffix; Splitkick's usage
  code read that item and got the account's own limits and email
  (`reports_real_usage_of_an_extra_account`, ignored test); a `-p` run wrote its
  transcript only into `<dir>/projects`, and `--resume` worked there.
- **Resume across folders works once the file is copied** (2026-11-10,
  Claude Code 2.1.277, throwaway folders A and B, a local fake API via
  `ANTHROPIC_BASE_URL`, no real account). A turn under A wrote
  `A/projects/<slug>/<id>.jsonl`. `CLAUDE_CONFIG_DIR=B claude -p --resume <id>`
  failed with `No conversation found`. After `cp` of the file into
  `B/projects/<slug>/`, the same command continued: the request carried the
  first turn's text, and Claude appended to B's copy; A's stayed unchanged.
  Docs: `CLAUDE_CONFIG_DIR` moves settings, history and login
  (https://code.claude.com/docs/en/env-vars,
  https://code.claude.com/docs/en/authentication); transcripts are
  `projects/<cwd slug>/<id>.jsonl` with `<id>/subagents/` and
  `<id>/tool-results/` next to them
  (https://code.claude.com/docs/en/claude-directory,
  https://code.claude.com/docs/en/sessions).

## Design

- **Preferences** (snake_case, `#[serde(default)]`): `claude_root_label`,
  `claude_accounts: [{id, label, config_dir}]`, `claude_active_account`
  (`null` = root). `save_preferences` runs `claude_cli::normalize_accounts`:
  expands `~`, drops trailing slashes, drops relative, duplicate and
  `~/.claude` folders, creates missing folders, and resets an active id that
  is gone.
- **One module**: `jean-core/src/claude_cli/accounts.rs`. `ResolvedClaudeAccount`
  carries `config_dir: Option<String>` (`None` = root) and `apply_env()`, which
  sets `CLAUDE_CONFIG_DIR` only for a non-root account. Unknown ids resolve to
  the root install.
- **Process env everywhere.** `--settings` env does not switch the login, so
  every Claude process gets the variable in its process env:
  - chat: `build_claude_args` adds it to the detached spawn env (Unix `sh`
    prefix, WSL script, native Windows `cmd.env`), and `--add-dir` uses the
    account's `skills/` and `commands/`;
  - one-shots (naming, context summary, PR, commit, review, release notes,
    checkpoint restore), `claude auth status`, `claude mcp list`, plugin
    install: the **active** account;
  - login: the frontend's `claudeLoginCommand()` (`src/lib/claude-accounts.ts`).
- **One global switch (#131).** Every Claude run uses the active account
  (`accounts::active_account`): new, open and old sessions, resume, forks,
  moves, one-shots, the auth check and login. Make active (Settings, usage
  popover, menu bar) takes effect on the next send of every session; a running
  turn finishes on its account. (#90 bound a session to the account of its
  first run; that was wrong and is gone.)
  - `Session`/`SessionMetadata.claude_account_id` is a **record** of the
    account of the last run, written at each send. It never chooses. Crash
    recovery (`resume_session`) tails a still-running turn with it. The limit
    banner names it ("Account A: Session limit hit"). Fork and move copy it;
    transfer clears it (ids are machine-local).
  - **Transcript copy before resume.** `send_chat_message` calls
    `claude::sync_transcript_to_active_account` when the session has a
    `claude_session_id`: it finds the newest `<id>.jsonl` in every configured
    account folder (plus a profile's `CLAUDE_CONFIG_DIR`) and copies it, with
    its `<id>/` folder (subagents, tool results), into the active account's
    `projects/` when the copy there is missing or older. It overwrites the
    target's own copy in place (a second slug would make `--resume` report
    "not found"), writes through a temp file, and never moves or deletes a
    source. Folders whose `projects/` resolves to the target's (a symlink, as
    on some setups) are skipped. With no transcript anywhere, the existing
    lost-context handoff replays Jean's history.
  - Transcript lookups (`claude_transcript_exists`/`_count`, the blocking-tool
    flush wait) search only the active account's folder for a non-root
    account.
  - Prompt cache is per account: the first turn after a switch costs more.
- **Usage per account.** `get_claude_usage(accountId?)` (`None` = root),
  `get_claude_accounts_usage` (all, root first; used by MCP `get_usage` as
  `claude_accounts`). MCP `get_usage`'s top-level `claude` is the active
  account. The titlebar badge (`useUsageBadge`) and the model chip show the
  active account for Claude sessions. Keychain service, `.credentials.json`, `.claude.json`
  email and the 5-minute cache file (`claude-<hash>.json`) are per folder. The
  frontend has one TanStack query per account (`accountUsage(id)`) with the
  `usage-timing.ts` rules; the background refresh walks the accounts one by
  one through their caches, so there is no request storm.
- **Live usage of accounts that are not active (#134).** Their access token
  expires, because only the active account runs. Splitkick never refreshes a
  token (refresh tokens are single-use). On an on-demand read (`get_claude_usage`
  from the popover / Settings pane, or `refresh_claude_accounts_usage` from the
  menu bar's Refresh), `claude_cli/usage_renew.rs` lets the Claude CLI renew it:
  `claude -p ok --model haiku --safe-mode --tools "" --no-session-persistence …`
  under the account's `CLAUDE_CONFIG_DIR`, in an empty work folder, 90 s timeout.
  The read returns the stored figures with `renewing: true` (or the "Updating
  usage…" message when none are stored); the frontend polls every 3 s while
  that holds. Rules: not for the active account, not without a refresh token,
  not while `<config>/sessions/<pid>.json` names a live process, one attempt
  per token expiry, single-flight per account. The background refresh and the
  menu bar's 5-minute loop never renew. Measured 2026-11-11 (CLI 2.1.322):
  575 input + 6 output tokens (USD 0.00012); the new token lives 8 hours.
  `--bare` cannot be used: it never reads the Keychain.

## End of a login (#192)

A claude.ai login has a hard time limit; using Claude does not extend it
(https://code.claude.com/docs/en/authentication, "Check when a stored login
ends"). The length is not documented: never hard-code it.

**CLI behaviour** (verified 2026-12-20, Claude Code 2.1.352, macOS, throwaway
config folders with fake credentials behind a proxy that refuses and logs every
connection):

- `claude auth status --text` (2.1.318+) prints `Sign-in ends: between <A> and
<B> (<ISO of B>)`. A is three days before B, in UTC days. Once A is reached:
  `Sign-in ends: any day now, by <B> (…)`. After B: `Sign-in may have ended:
between …`. The docs say to sign in before **A**.
- `loginExpiresAt` of `--json` is **B, the later date**. It is the credentials'
  `refreshTokenExpiresAt`. That is why Jean reads the text form.
- **`auth status` can start a token refresh, in both forms.** With an expired
  access token, 15 of 15 runs of each form connected to `platform.claude.com`;
  with a valid one, none did. The CLI has a lock between processes for the
  refresh, and the known sign-outs by short commands were fixed in 2.1.301 and
  2.1.317. A race with a running `claude` is unlikely but not ruled out.
- A login past its end can still report `loggedIn: true` until a refresh is
  refused.

**Backend** (`jean-core/src/claude_cli/login_end.rs`):

- `get_claude_logins(force?)` gives one entry per account: `endsAt` (A), `endsBy`
  (B), `stage` and `due`. The state is in `<app data>/claude-logins.json` (dates
  and shown reminders, no token, no address).
- Reads are rare: every 6 hours, every hour near the end or when signed out, one
  account at a time. A login with a known end is not read while a `claude`
  process of the account runs. Always read: after a login (`force`), when the
  Accounts section opens with dates older than 5 minutes, and before a reminder.
  CLIs before 2.1.318 are not asked. There is no scheduler: the clients' hourly
  query and `get_usage` trigger the reads.
- Stages: 5 days and 1 day before A, and expired (B is past, or signed out after
  A). Each is shown once per login, only the closest one. Expired reminds only
  for the active account. A new login (B moves by a day or more) resets them.
- `claim_claude_login_reminder(accountId)` reads the login again and gives a due
  reminder to the first caller only, so it does not repeat on a restart or on a
  second client. Changes go to every client as `claude-login:updated`.
- `get_usage` lists `loginEndsAt` and `loginExpired` per account.

**Frontend**: `useClaudeLoginReminder` claims and shows the toast (plus a system
notification when the desktop app is in the background). A hidden browser tab
does not claim. The toast goes away when any client logs in. The login command
gets `--email` when the address is known; the login modal keeps it out of the
log.

The usage view (popover in the sidebar footer, Settings → Usage, phone Usage
tab) has one line per account (`ClaudeLoginEndLine`): green, amber from 5 days
on, red when expired. It closes the entry, with Re-login near the end and Log in
after it. The badge in the sidebar footer gets a dot for the active account
only. With one account, Claude stays in the list when its login has expired.

`check_claude_cli_auth` (Settings, onboarding) still uses the JSON form as
before.

## Limits of the proof of concept

- No per-session or per-project account choice.
- Login for a non-root account uses `env`, so it is not offered on native
  Windows; WSL mode supports the root install only.
- Jean's MCP server list (Settings, chat toggles) still reads the root
  install's `~/.claude.json`. Claude itself loads the account's own servers.
- Claude NFC-normalizes the folder before hashing; Jean hashes the bytes as
  they are. Same result for ASCII paths.
- "Resume in terminal" (`claude --resume <id>`) and the native CLI session list
  still use the root install.
- Removing an account keeps its folder and Keychain item. Its transcripts are
  no longer searched, so a session whose newest transcript lived only there
  gets Jean's history replayed (lost-context handoff).
