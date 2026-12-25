# Secrets never go into process arguments

Every local process of the user can read the command line of every other
process (`ps -axo args`; on Linux `/proc/<pid>/cmdline` is readable by all
users). Debug logs also print command lines. So a token, API key or
`Authorization` header must **never** be part of the argv of a process that
Splitkick starts (#102). This includes:

- inline JSON flags (`claude --mcp-config '{…}'`, `--settings '{…}'`),
- config overrides (`codex -c key=value`),
- `sh -c "<script>"` strings — the script _is_ an argument, so
  `sh -c "KEY=secret cli …"` leaks `secret`,
- `env KEY=secret cli …` and `--token secret`.

## Where secrets go instead

| Channel             | Use it for                                            | Helper                                                                                                                                   |
| ------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Child environment   | Env vars of the CLI itself (profile env, account dir) | `Command::env` / `.envs()`; for the detached `sh -c` spawn, set them on the `sh` command so the child inherits them (`chat/detached.rs`) |
| stdin               | Scripts that need values (WSL launcher)               | `build_wsl_claude_script` exports env in the stdin-fed launcher, not in the inner `sh -c`                                                |
| Private file (0600) | Config blobs that contain secrets (MCP configs)       | `chat/run_secrets.rs`                                                                                                                    |

## Schedules

`schedules.json` holds only the names of the MCP servers. The configs with
their `env` are looked up when the run is sent and go through the per-run file
below. See "MCP servers" in `scheduled-prompts.md` (#122).

## Per-run MCP config files

`crate::chat::run_secrets::write_run_mcp_config(app_data_dir, session_id, json)`
writes the run's MCP config to `<app data>/run-secrets/<session>-<uuid>.mcp.json`
(file 0600, dir 0700) and returns a `RunSecretFile` guard. Pass
`guard.path()` to the CLI and hold the guard until the run ends; dropping it
deletes the file. `cleanup_stale_run_secrets` runs at start-up and removes
files older than a minute (runs Splitkick did not see end). The CLI reads its
config when it starts, so a detached run that outlives Splitkick no longer needs
the file.

Any new MCP server entry that carries a token goes into the config JSON and
through this helper — unless the server can fetch the token itself: the
Playwright browser engine (#104) points the entry at Splitkick's launcher,
which reads the token from the Keychain and passes it to the server's
environment (`docs/developer/browser-for-agents.md`). Use
`write_private_file(path, bytes)` when a file needs a different owner or
lifetime (the Grok ACP host reads and deletes its own `--mcp-servers-file`).

Why a file and not `${VAR}` expansion: Claude Code documents env expansion for
`.mcp.json` ([MCP docs](https://code.claude.com/docs/en/mcp)), not for inline
`--mcp-config` strings, and every env value of every user server would need its
own placeholder. `--mcp-config` accepts file paths
([CLI reference](https://code.claude.com/docs/en/cli-reference), `claude --help`:
"Load MCP servers from JSON files or strings").

## Backend status (audited for #102)

| Backend                         | How MCP/secrets reach it                                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude (chat)                   | `--mcp-config <private file>`; profile via `--settings <path>`; inline `--settings` JSON holds only `effortLevel`, `alwaysThinkingEnabled`, `fastMode` |
| Claude (one-shot magic prompts) | No MCP config; profile env via `.env()`                                                                                                                |
| Codex                           | MCP servers from `~/.codex/config.toml`; `-c` overrides hold only provider id, name, base URL and the env-key _name_                                   |
| OpenCode                        | `serve --hostname --port`; MCP from the opencode config file                                                                                           |
| Cursor                          | MCP config only parsed for server names                                                                                                                |
| PI / PI RPC host                | Host argv holds paths and PI flags; provider keys by env-var _name_                                                                                    |
| Grok                            | ACP host gets `--mcp-servers-file <0600 file>`, sends `mcpServers` over stdin JSON-RPC, deletes the file                                               |
| Kimi, Antigravity, Command Code | No MCP secrets in argv                                                                                                                                 |

## Add to 1Password

`onepassword.rs` (Settings → Web Access → "Add to 1Password") runs `op item
list`, then `op item create … -` or `op item edit <id>`. The item JSON with
the access token is written to `op`'s stdin; argv holds only fixed flags and
the item id. Test: `argv_never_holds_the_token` and
`creates_item_with_token_on_stdin_only` (a fake `op` records argv and stdin).

The item also holds the `splitkick://connect` link for the primary URL
(#189): "connect link" (concealed, with the token; only when a token is
required) and "connect link (no token)" (text). Both are built in Rust
(`connection_link`) with the rules of `connectionLink()` in
`src/lib/remote-connections.ts`; `connection_link_matches_the_typescript_builder`
uses the TypeScript test cases. Like the token, they go only through stdin.

"From 1Password" (Servers tab → Add server) reads in the other
direction: `op item list --tags splitkick` (no `--reveal`, titles only), then
`op item get <id> --reveal` for the one item the user picks. The token comes
back on `op`'s stdout and goes only into the Add connection form, with the
group, color and icon read from the item's connect link (shown locked until
the server answers; an older item has none); the user
saves it with Save & Connect, like a typed token. The item id is checked to be
alphanumeric, so it can never be a flag, and parse errors never quote the
item. `OnePasswordConnection`'s `Debug` hides the token. Every `op` call has a
two-minute timeout (the Touch ID / unlock prompt). The UI offers this only
with a local backend: `op` runs on the backend's machine. Tests:
`list_args_never_reveal_secrets`, `lists_then_reads_the_picked_item_with_mocked_op`.

Both directions cover every account (#190): `op account list`, then one
`op item list --account <id>` per account (without `--vault` it covers every
vault the account can read). The account id is checked like the item id
(`is_valid_account_ref`), so it can never be a flag. A failing account becomes
a note; the list fails only when all accounts fail. The list carries each
item's URLs (no secrets), so the picker marks servers that are already
connections and a save updates the item whose URLs match this instance
(`op item edit --account … --vault …`, the title is the fallback match)
instead of adding a second one. The account and vault ids of the last save
are kept in `onepassword-last-save.json` (app data, ids only) to pick between
several matches. Tests: `lists_items_of_every_account_and_vault`,
`a_locked_account_becomes_a_note`,
`save_updates_the_matching_item_in_its_account_and_vault`,
`several_matches_update_the_one_saved_last`, `no_match_creates_in_the_last_account`.

## Remote server install over SSH (#105)

`remote_install.rs` runs the installer on another host, so `ps` there is the
risk, not on this machine. The script sent over SSH holds no secret. On the
remote host the token is generated into a `mktemp` file (mode 600), passed to
`install-splitkick-server.sh` as `--token-file <path>`, and deleted on exit; it
is never an argument of `sudo`, `bash` or the installer. `printf`/`echo`
are bash builtins and start no process. The token returns over the SSH channel
(stdout) and is masked in the install log shown in the UI. The installed unit
reads it from its env file (mode 600), not from `ExecStart`. Test:
`install_script_keeps_the_token_out_of_argv`.

When you add a spawn site, write a test that builds its arguments with a fake
token (`"SECRET-TOKEN-123"`) and asserts the token is in no argument — see
`mcp_secrets_never_appear_in_claude_args` (`chat/claude.rs`) and
`detached_claude_env_reaches_the_child_but_not_any_argv` (`chat/detached.rs`).

## Dev builds do not use the Keychain

A dev build (`debug_assertions`, e.g. `bun run tauri:dev`, `cargo test`) is
signed ad hoc, and every rebuild gets a new signature. macOS ties "Always
Allow" to the signature, so each rebuild asked for Keychain access again and
stopped unattended dev runs. `secret_store::keychain_allowed()` is therefore
`false` in dev builds:

- Splitkick's own secrets (remote connection tokens, the Playwright token)
  go to the `0600` file in the dev data folder.
- The Claude and Codex logins are not read from the Keychain; the usage
  figures fall back to the credential files, or show no data.

Set `SPLITKICK_DEV_KEYCHAIN=1` to use the Keychain in a dev run that must test
exactly this. Release builds always use the Keychain.
