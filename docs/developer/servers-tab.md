# Servers tab

The sidebar's **Servers** tab lists the server connections and shows, for
each one, what it runs on and which services and accounts it uses.

| Mode        | List                                     |
| ----------- | ---------------------------------------- |
| Desktop app | Local + every saved remote connection    |
| Web Access  | One entry: "This server"                 |
| Phone       | No tab; Mobile Settings keeps the dialog |

## Files

| Part                                 | File                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| Backend command                      | `jean-core/src/instance_info.rs` (`get_instance_info`)                               |
| Dispatch                             | `jean-core/src/http_server/dispatch.rs` (core command, so no `lib.rs` entry)         |
| Data + hooks                         | `src/lib/instance-info.ts`                                                           |
| Open the view                        | `src/lib/servers-view.ts` (`openServerView`)                                         |
| Sidebar list                         | `src/components/projects/SidebarServersSection.tsx`                                  |
| Main-area detail                     | `src/components/servers/ServerDetailView.tsx`                                        |
| Server tile (color, icon, status)    | `src/components/servers/ServerTile.tsx` (icon by name: lazy `server-icon-glyph.tsx`) |
| Add / edit / 1Password / SSH install | `src/components/remote/RemoteConnectionsDialog.tsx`                                  |

## How the info is fetched

- **Local** in the desktop app: `invokeLocalCore` (`src/lib/transport.ts`)
  calls this Mac's backend, also in a window that shows a remote.
- **Remote**: `remoteInvoke` posts `get_instance_info` to the remote's
  `POST /api/invoke` with its token. A server without the command answers
  `Unknown command`; the view then asks to update it.
- **Web Access**: the normal `invoke`.
- Reachability and versions come from `/api/auth` (`fetchRemoteServerInfo`),
  a cheap probe that the list also uses.

## Cache

Collecting runs every CLI's `--version` and auth check, `gh api user` and one
Linear `viewer` query, each with a timeout. The result is cached in memory on
the server. Only the first call and `refresh: true` (the Refresh button)
collect again. Uptime base and Web Access state are filled on every call. The
client query has `staleTime: Infinity`.

## No secrets

The response never holds a token, API key or MCP `config`/env value: MCP
servers are reduced to name, backend, scope and disabled; Web Access status
leaves out its token. A Rust test checks the serialized field names. Keep it
this way when you add a field.

## List design

The rows match the connection list of Splitkick Go (iOS). Color, icon and
group come from `/api/auth` `instance` (#167, parsed by
`parseInstanceStyle` in `src/lib/remote-version.ts`); a host without them
gets a neutral tile with the first letter. Rows without a group come first
(Local is always first), then one section per group. The last reported color,
icon and group of each remote are kept in `localStorage`
(`rememberedInstanceStyle`), so an offline server stays in its group. The icon is looked up
by name in a lazy chunk, so the full Lucide set stays out of the main bundle.

A row has two lines: the name, and the address (Local: the app version). When
the server has a warning, the worst one takes the second line, with "+N" for
more; the tooltip has the address, the version and the full text of every
warning. `serverWarnings` (`src/lib/instance-info.ts`) is the one source for
the list and for the notices in the detail view: unreachable (also token
rejected, login proxy, HTTP blocked by macOS), no access token, and another
app version. It uses only the `/api/auth` probe, never the full details.

The nav shows the number of servers, Local included.

## Create, read, update, delete

The tab replaces the connection dialog on the desktop:

- **Add server** (last row of the list) opens the add form in a modal:
  `openAddServer()` sends `open-remote-connections` (`{ add }` or
  `{ prefill }`) to the `RemoteConnectionsDialog` that `MainWindow` mounts
  once (#187). The main area and the sidebar stay as they are. A
  `splitkick://connect` link fills the form in; nothing is saved until the
  user saves. Opened this way, Cancel closes the dialog.
- The form shows the server's group, color and icon, locked; Edit saves
  them on the connection as `styleOverride`, which wins everywhere
  (`effectiveInstanceStyle`). Reset goes back to the server's values.
- **Edit** in the detail view swaps the details for the same form.
- **Delete** asks first, then closes the connection's window and selects Local.
- The sidebar footer's server button (`RemoteConnectionsTrigger`, desktop
  app) opens the same dialog with the Servers tab's rows (`ServerList` with
  `onDetails`): a row (or Enter on it) connects, i.e. opens or focuses that
  server's window; the row's button ("Server details") opens the server in
  the tab; "Manage Servers" opens the tab. In a connection window it lists
  only that server; the row closes the dialog (this window shows it), the
  button edits it and "Manage Servers" goes to the main window.
- With more than `SERVER_FILTER_MIN` (8) servers, the tab and the dialog
  show a filter field (`ServerFilterInput`: name, address or group). In the
  dialog the title, the filter and "Manage Servers" stay put; only the list
  scrolls. Escape clears the filter before it closes the dialog.
- `ConnectionEditor` is the one form; the dialog still uses it where the tab
  does not exist (Mobile Settings, the connection recovery screen).

## Connect / Show

Each sidebar row (a bordered icon button) and the title bar (`ToolbarContent actions`) show:

- nothing when this window shows the server;
- **Show** when another window shows it (Local is the main window);
- **Connect** when no window shows it: it opens the connection window.

The row also says it next to the name: "This window" or "Open".

The shell sends no event when a window closes, so the list of open windows
(`list_connection_windows`) is read again on focus and every 3 s.

## Entry points

- The Servers nav tab, and the command "Open Servers".
- The `connections:open` menu event (also "Manage all connections" in a
  connection window) opens the tab on this window's connection.
- A `splitkick://connect` link opens the add dialog, prefilled.
