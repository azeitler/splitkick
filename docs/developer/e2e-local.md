# Local two-instance E2E run

`bun run test:e2e:local` checks the features that need a real backend or two
instances: session transfer, remote connections, session links, follow-ups,
artifacts, MCP sends and parent/child sessions (issue #65). It runs on one Mac and never
touches your real data.

The mocked suite (`bun run test:e2e`, see [testing.md](testing.md)) stays the
fast check for the UI alone.

## What it does

1. `bun run build` (the web UI), then `cargo build` of the desktop app (debug).
2. Starts the desktop binary twice in `--headless` mode: **A** (local) and
   **B** (remote). This is `jean_core::run_server()`, the same server the app
   uses for Web Access.
3. Seeds fixture data through `POST /api/invoke`: a throwaway git repo `alpha`
   on each instance, one worktree each, and a session `B-only marker` on B.
4. Runs the Playwright specs in `e2e/local/tests/` against the real web UI of
   each instance (`http://127.0.0.1:<port>/?token=<token>`).
5. Stops both instances, checks for leaks, removes the temp folders.

| Scenario                        | Spec                        | Checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A uses B as a remote connection | `remote-connection.spec.ts` | Command palette switches the window to B and back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Transfer A → B (#35)            | `transfer.spec.ts`          | Real menu + dialog; B has the history, the pasted text and image, the saved context; the follow-up on B gets all three                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Session link (#44)              | `sessions.spec.ts`          | Link shows the session name and path, unknown id shows "not found", click opens it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Follow-up list (#46)            | `sessions.spec.ts`          | MCP `add_follow_up` fills the badge and panel; add, mark done, reload                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Artifacts (#107)                | `sessions.spec.ts`          | MCP `add_artifact` for an HTML page, a file and a URL fills the badge and the Artifacts tab; HTML opens in the sandboxed preview, the file in the viewer, the URL in a new tab; remove, reload                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| MCP send keeps the mode (#61)   | `sessions.spec.ts`          | `send_chat_message` with `executionMode: "yolo"` runs in Yolo and keeps it after reload                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Parent/child inserts (#62)      | `sessions.spec.ts`          | "Sent to session …" and "Started session …" in the parent, "Started by …" in the child                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Remote MCP (#94)                | `remote-mcp.spec.ts`        | Connection list and file hold no token, no Keychain item; `list_instances` → `remote_tool` `create_session`/`send_chat_message`/`read_session_messages` on B, B's UI shows it; unknown instance, bad token, graph write and loop refused, route without token 401                                                                                                                                                                                                                                                                                                                                                                                  |
| Prompt outbox                   | `prompt-outbox.spec.ts`     | Real WebSocket cut by a route: a send whose answer is lost runs once and does not come back; a send while offline goes out on reconnect; a send lost on the way is back in the input after a reload                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Auto-archive (#50)              | `auto-archive.spec.ts`      | API level: a merged PR archives a clean worktree                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Copy image (#68)                | `images.spec.ts`            | Copy image puts a PNG on the clipboard; the viewer shows Open in browser + Copy image, no Reveal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Graph layer (#79)               | `graphs.spec.ts`            | New graph (folder + in-repo), outline/detail/dependencies write the YAML, outside edit shows, agent MCP writes → Review (revert, accept), read-only refused, session graph panel, Commit graph commits only the file                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Graph files (#79)               | `graphs-files.spec.ts`      | New graph in a project repo, another repo, a folder; dialog checks; open existing (no id, invalid, duplicate id, moved); remove; missing and broken file; outside edits; unknown fields kept; branch warning; Commit graph; header edits; sidebar; navigation; phone                                                                                                                                                                                                                                                                                                                                                                               |
| Graph nodes (#79)               | `graphs-nodes.spec.ts`      | Node add (3 levels), rename, description, delete + Revert; every state; properties; each relation kind incl. cross-graph and not found; every attachment kind, unknown kinds kept; each blocked/progress rule; active while a serving session runs; Dependencies steps, lanes, decisions, edge colours, cycle, empty; node history and seen; 60 nodes; keyboard                                                                                                                                                                                                                                                                                    |
| Graph agents (#79)              | `graphs-agents.spec.ts`     | Settings → Roles (every field, persistence, duplicate, delete with confirm); Start session from agent from all four entry points (permission cap, serves, project/worktree, draft not sent); persona and graph block in the prompt file; MCP permission matrix for no agent/read/write/manage incl. raising the level in the panel; `create_session` with `roleId`/`serves`; requests (accept, send back, decisions); review changes (seen, revert, refused revert); session graph panel; agent badges and chip; fork; `create_graph` in a project repo (refused for read), `list_requests` sees the answer, `list_changes` sees the user's revert |

## Sealing

Each instance gets its own root under `/tmp/sk-e2e-<name>-XXXX/` (short on
purpose: macOS limits socket paths to 104 bytes):

- `home/` is `HOME`. Every home path in jean-core goes through `dirs`, which
  reads `$HOME`, so worktrees (`~/splitkick`), skill sync, agent configs and
  CLI caches land here.
- `data/` is `SPLITKICK_DATA_DIR`. `preferences.json` is written before the
  start: token, `auto_update_ai_backends: false`, first-run dialogs off.
- `repos/` holds the fixture git repos.
- `SPLITKICK_IMPORT_SOURCE` points to a missing folder: no Jean import.
- `SPLITKICK_REMOTE_TOKEN_STORE=file`: remote connection tokens go to a file in
  `data/`, never to the login Keychain.
- Each instance allows only the other's origin (`JEAN_ALLOWED_ORIGINS`).

Teardown fails the run when it finds a trace of the run in the real home
folder: the temp roots in `~/.claude.json`, `~/.codex/config.toml`,
`~/.cursor/mcp.json`, opencode's config or a real Splitkick `projects.json`,
or the fixture worktrees in `~/splitkick/alpha`.

Not sealed: the web UI checks the public update feed (read only), and
`git`/`gh` come from the login shell `PATH`.

## The stub agent

No real agent runs. `e2e/local/stub-claude.mjs` is installed as the managed
Claude CLI (`<data>/claude-cli/claude`) and answers in Claude's stream-json:

```
STUB REPLY mode=<execution mode>. Seen markers: <E2E-* tokens>
```

The markers come from its stdin, its arguments and every file whose `/tmp` or
`/var` path appears in them. A reply that lists `E2E-SECRET-HISTORY`,
`E2E-SECRET-PASTE` and `E2E-SECRET-CONTEXT` proves that the history, the pasted
file and the saved context reached the agent.

Script lines in a user message:

- `STUB:say <text>` adds `<text>` to the reply (for markdown links).
- `STUB:mcp <tool> <json>` calls the Splitkick MCP socket as the sending
  session and puts a real `tool_use`/`tool_result` pair into the run log.
- `STUB:sleep <ms>` waits before going on, so the run stays running (a
  serving session's node shows _active_).

The stub writes no Claude transcript, so from the second turn on Splitkick
replays the session history in a hidden block in front of the message
(`HandoffKind::LostContext`). The stub runs `STUB:` lines only from the text
after that block: earlier turns' calls do not run again. Markers still come
from everything it sees.

The stub execs Node by absolute path: the server replaces `PATH` with the
login shell's, and the temp `HOME` has no shell profile.

## Commands and artefacts

```bash
bun run test:e2e:local        # build everything, then run
bun run test:e2e:local:only   # run without rebuilding
E2E_KEEP=1 bun run test:e2e:local:only   # keep the /tmp roots after the run
```

Every run writes `tmp/e2e-local/<YYYYMMDD-HHMMSS>/`: named screenshots
(`screens/`), Playwright results with traces of failed tests (`results/`), the
HTML report (`report/`), both server logs and copies of both data folders.

To work on one scenario against running instances, start them once (for
example with `E2E_KEEP=1` and a script that calls `global-setup.ts`), then:

```bash
E2E_REUSE=1 E2E_LOCAL_RUN_DIR=$PWD/tmp/e2e-local/<run> bun run test:e2e:local:only transfer
```

Specs use unique session names (`uniqueName()`), so they can run again
against the same instances.

## Limits

- Native windows (connection windows, the desktop menu bar) are not covered:
  Playwright cannot drive WKWebView. The transfer runs in Web Access, through
  the same dialog and `remoteInvoke` as the desktop app.
- Real agent CLIs are not covered.
- Local only; there is no CI job. The server suite below has one.

## Server suite

`e2e/server` tests the headless server binary `splitkick-server`, not the
desktop binary. It reuses this rig (`launcher.ts`, `helpers.ts`, the stub
agent, `tests/ui.ts`); `E2E_SERVER_BINARY` picks the binary.

| Layer    | Where                                 | What                                                                                                                                                                                                                                             |
| -------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contract | `src-server/tests/server_contract.rs` | Spawns the binary: `--version`, unsafe flag combinations, `/healthz`, `/readyz`, `/api/auth`, `/api/invoke`, WebSocket invoke and `cache:invalidate` events, token auth, CORS, a generated token that survives a restart. No stub, no web build. |
| UI       | `e2e/server/tests/*.spec.ts`          | The web UI served by the binary: boot and wrong token, a chat turn with the stub and a reload, a server restart, and the setup wizard on a fresh server.                                                                                         |

Global setup starts two instances: `ready` (stub CLI, project `acme` with a
worktree) and `fresh` (no AI CLI, PATH with system tools only, so a CLI
installed on this machine does not count).

The wizard spec loads the UI as a desktop connection window: a
`__TAURI_INTERNALS__` shim, `?connection=<id>` and the `remote-<id>` window
label. Every core command then goes over the real WebSocket of `fresh`; the
shim answers only the desktop shell (the saved connection list, null for the
rest). The wizard does not open by itself in plain Web Access.

There is no server-side Origin check: a foreign origin only gets no CORS
headers. The contract test checks that, not a 403.

```bash
bun run test:server              # contract tests (~5 s after the build)
bun run test:e2e:server          # build web UI + debug server, run the suite
bun run test:e2e:server:only     # the suite only (~30 s)
E2E_SERVER_BINARY=src-server/target/release/splitkick-server bun run test:e2e:server:only
```

Artefacts go to `tmp/e2e-server/<stamp>/`. `bun run release:check` runs both.
CI: `.github/workflows/server-e2e.yml` runs both on Linux (ubuntu-22.04,
amd64) against the release build, for changes to `jean-core`, `src-server`,
`src` and the rig. A Linux run in Docker on the Mac is not part of the loop;
CI covers Linux.
