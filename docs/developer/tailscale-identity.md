# Identify users through Tailscale (evaluation)

Status: evaluation, 2026-12-10 (live check on 2026-12-08). No code changes.

## Short answer

- Yes, partly. For a client that connects **directly** over the tailnet, the server can ask the local
  Tailscale client who owns the source IP (`whois`). The answer is reliable: the user login, the display
  name, and the device (node) name and OS.
- Through **`tailscale serve`**, the peer is `127.0.0.1`. Serve adds `Tailscale-User-*` headers. On
  this server they are only trustworthy when nothing else can reach the loopback port. Cloudflare Tunnel
  (`cloudflared`) also connects from loopback, so today the headers cannot be trusted.
- **Tagged nodes** and **Funnel** give no user. A tagged node gives a device name and tags.
- Recommendation: start with a **read-only "who is connected" list**, for direct tailnet clients only.
  Do not use the identity for access control yet. Keep the shared token.

## Implemented: "sent by" on prompts

The first attribution step is built (whois only, no headers):

- `axum::serve` runs with `into_make_service_with_connect_info::<SocketAddr>()`.
  `ws_handler` and `invoke_handler` take the peer address and run each command
  inside `http_server::sender::with_peer` (a `tokio::task_local!`).
- The `send_chat_message` arm in `dispatch.rs` calls `current_sent_by()`. It
  looks up only tailnet peers (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) with
  `tailscale whois --json` (`tailscale.rs`, `whois` / `parse_whois`), with a
  3 s timeout. A found sender is cached for 5 min, a miss for 30 s. Each
  WebSocket connect and each `/api/invoke` request starts the lookup ahead of
  the send (`connection_peer`), so a later send finds it cached.
- The result is saved as `RunEntry.sent_by` and comes back as
  `ChatMessage.sent_by` (`SentBy { login, display_name, device, tags }`).
  The UI shows it in the meta line of the user message (`SentByLabel.tsx`).
- The UI shows the label only when the loaded user messages have more than
  one source (`hasMultipleSenders`; no `sent_by` counts as "this machine").
  The three message lists compute it once and pass `showSentBy` to
  `MessageItem`.
- Queued prompts keep their sender. The `enqueue_message` arm stores the
  connection's sender in the queued message (`sentBy`); `chat::enqueue_message`
  first drops any `sentBy` / `sent_by` the client put in. An edit
  (`update_queued_message`) changes the text only. The backend drain (also
  "Send now") sends with the stored sender. When the desktop queue processor
  dequeues a message and sends it itself, `dequeue_message` keeps the stored
  sender by message id, together with the exact text the send must carry
  (`build_queued_message_with_refs`, the same text as the frontend's
  `buildMessageWithRefs`; shared fixture
  `jean-core/src/chat/testdata/queued_message_with_refs.json`). The send names
  the id (`queuedMessageId`); `sent_by_for_send` uses the stored sender only
  when the sent text equals the stored text, and removes the entry either
  way. Other text under that id gets the connection's sender, so a client
  cannot put another user's name on its own text.
- Fails closed: loopback, LAN, no CLI, an error or a timeout give no sender.
  Native IPC, MCP calls and schedules have no peer scope and give no sender.
  The value never comes from the request args.
- Not covered: prompts through `tailscale serve` or Cloudflare (loopback peer),
  queued prompts steered into a running turn (no new run), a queued prompt
  that the desktop processor puts back after a failed send, and other actions
  (archive, plan approval).
- Verified live: a headless server bound to the tailnet IP saved the sender
  for a prompt over the tailnet address and ignored a forged `sent_by` arg.
  The same send over `127.0.0.1` saved no sender.

## 1. What Tailscale tells a server about a peer

### `whois` (LocalAPI / CLI)

- `tailscale whois --json <ip[:port]>` and the LocalAPI route `/localapi/v0/whois?addr=…` map a
  tailnet address to `{Node, UserProfile, CapMap}`. In a successful answer, `Node` and `UserProfile`
  are never nil ([apitype.WhoIsResponse](https://pkg.go.dev/tailscale.com@v1.92.3/client/tailscale/apitype)).
- `UserProfile`: `ID`, `LoginName`, `DisplayName`, `ProfilePicURL`.
- `Node`: `StableID`, `Name` / `ComputedName` (the device name), `Hostinfo` (OS and hostname),
  `Tags`, `Addresses`, `User`.
- Live check (Tailscale 1.106.3, macOS): these fields are present, as stated above.

### `tailscale serve` headers

- Serve proxies to a local port and adds `Tailscale-User-Login`, `Tailscale-User-Name` and
  `Tailscale-User-Profile-Pic`. Non-ASCII values can be RFC 2047 encoded
  ([Tailscale Serve](https://tailscale.com/kb/1312/serve), [identity headers](https://tailscale.com/s/serve-headers)).
- Serve **removes** these headers when the client sends them itself, so a client cannot spoof them
  through serve ([Tailscale Serve](https://tailscale.com/kb/1312/serve)).
- Tailscale advises that the backend listen **only on localhost** when it trusts these headers
  ([Tailscale Serve](https://tailscale.com/kb/1312/serve)).
- With `--accept-app-caps`, serve also sends `Tailscale-App-Capabilities` (for users and tagged nodes)
  ([App capabilities](https://tailscale.com/blog/app-capabilities)).

### Tagged nodes

- A tagged node has no user identity. Serve sends no user headers for it
  ([Tailscale identity](https://tailscale.com/docs/concepts/tailscale-identity)).
- `whois` gives `UserProfile.LoginName = "tagged-devices"` and the tags in `Node.Tags` (live check).

### Shared nodes (users from other tailnets)

- Node sharing gives one user from another tailnet access to one machine. Tags are stripped and are not
  visible to the other tailnet ([Sharing](https://tailscale.com/kb/1084/sharing)).
- How `whois` shows a user from another tailnet was **not verified**. Expect a login from a different
  domain. Treat it as "a user from outside the tailnet".

### Funnel

- Funnel traffic is public. It has no identity headers
  ([Tailscale Serve](https://tailscale.com/kb/1312/serve)). Splitkick already warns when Funnel is on.

## 2. How trustworthy is it?

| Source                                 | Trustworthy when                                                                                                                               | Can be spoofed when                                                                                                                                                                                                               |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `whois` on the TCP peer IP             | The peer IP is in `100.64.0.0/10` or `fd7a:115c:a1e0::/48` **and** came in on the Tailscale interface. WireGuard binds the IP to the node key. | The server also listens on a LAN where the range is routed (rare). Behind a proxy, the peer IP is the proxy.                                                                                                                      |
| `Tailscale-User-*` headers             | The request reached the server **only** through serve: the server binds to loopback and no other local proxy or process talks to that port.    | (a) the server binds to `0.0.0.0` or a tailnet IP: a direct client sends the headers itself. (b) `cloudflared` or another reverse proxy forwards to the same port: a browser sends the headers through it. (c) Any local process. |
| `X-Forwarded-For` from serve + `whois` | Same conditions as the headers.                                                                                                                | Same as the headers.                                                                                                                                                                                                              |

- **Same user, several devices:** `whois` returns the node too. Key a client by `(UserProfile.ID,
Node.StableID)`. Show "user · device". One user can have several rows.
- **Several clients on one device:** several windows or tabs share one IP and one node. Only a
  connection id separates them.
- **Device not logged in as its owner:** the identity is the Tailscale login of the device, not the
  person at the keyboard. A shared or family device shows its owner.

## 3. What Splitkick sees today

- Server: axum 0.8, `axum::serve(listener, router)` with `tap_io` for `TCP_NODELAY`
  (`jean-core/src/http_server/server.rs`, `start_server`). The bind host is `127.0.0.1`, `0.0.0.0` or an
  interface IP (`parse_bind_ip`, `list_bind_host_options`). The tailnet ranges are already known
  (`is_tailscale_ipv4`, `is_tailscale_ipv6`).
- Auth: one shared token through `?token=` or `Authorization: Bearer` (`request_is_authorized`,
  constant-time compare in `auth.rs`). `ws_handler` checks it before the upgrade.
- **The peer address is not used anywhere.** There is no `ConnectInfo` and no
  `into_make_service_with_connect_info`. No handler reads `X-Forwarded-For`, `Tailscale-User-*`,
  `Cf-Access-Jwt-Assertion` or `CF-Connecting-IP`.
- No per-client tracking. The only number is the broadcast receiver count (`ws_clients` in the memory
  report). Chat messages have a role, not an author.
- Peer address by path:
  - Direct tailnet (bind `0.0.0.0` or the tailnet IP): the client's `100.x` / `fd7a:…` address.
  - Through `tailscale serve`: `127.0.0.1` (serve connects from the machine itself;
    `docs/userguide/web-access.md` recommends this for browsers, for HTTPS).
  - Through Cloudflare Tunnel: `127.0.0.1` (from `cloudflared`); the real client is in
    `CF-Connecting-IP`.
- Calling Tailscale: `jean-core/src/http_server/tailscale.rs` already runs `tailscale status --json`
  and `tailscale serve status --json` through the CLI, with a timeout, on a blocking thread, and finds
  the binary on macOS, Linux and Windows (`tailscale_binary`). `whois` fits the same pattern.
  - macOS GUI app: the CLI in the app bundle reaches the daemon. The LocalAPI itself uses a localhost
    TCP port and a token file (`sameuserproof`) for the sandboxed build
    ([safesocket](https://pkg.go.dev/tailscale.com@v1.106.3/safesocket)). The CLI handles this, so
    Splitkick should use the CLI, not the socket. Live check: `whois` works without sudo.
  - Linux `tailscaled`: Unix socket `/var/run/tailscale/tailscaled.sock`. `whois` is a read-only route.
    Read-only routes are allowed for local users; write routes need root or the operator
    ([ipnauth](https://beta.pkg.go.dev/tailscale.com@v1.76.6/ipn/ipnauth),
    [operator](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).
    Not verified live.
  - Windows: named pipe, through the CLI. Not verified live.
  - Splitkick is not sandboxed on macOS (`tauri.conf.json`: no entitlements), so it can run the CLI.

## 4. What it could be used for

| Use                                                                                  | Value                                                                                 | Effort                                                                                        | Risk                                                                                                                                        |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Who is connected** (list of clients: user, device, OS, path, since)                | High. Answers "which windows are open on my machine?" today it is only a count.       | Low–medium: ConnectInfo, a whois cache, a client registry, one command, one settings section. | Low. Read-only. Wrong data shows a wrong label, nothing more.                                                                               |
| **Attribute actions** (who sent a prompt, who archived)                              | Medium. Useful with several people; little value for one person with several devices. | Medium–high: an actor field on messages, runs and events; persistence; UI.                    | Medium. A spoofed identity writes a false record. Needs trusted sources only.                                                               |
| **Per-user preferences or views**                                                    | Low–medium. Today prefs are per client (localStorage) or global.                      | High: a second preferences layer and a merge model.                                           | Medium: confusing when the identity is missing (tagged, Funnel, Cloudflare).                                                                |
| **Access control** (tailnet user allow-list, instead of or in addition to the token) | High for teams. Revoke one person without changing the token for all.                 | Medium: check at `ws_handler` and every HTTP route, settings UI, the serve/Cloudflare rules.  | **High.** A wrong trust rule (headers from loopback) opens the instance. Must fail closed. Must stay **in addition to** the token at first. |

## 5. Alternatives

|                                                   | Identity                | Verified by                                                                                                                                                                                                                                         | Works for                                            | Spoofable                                     | Effort                                                 |
| ------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------ |
| Tailscale `whois` (direct)                        | User + device           | Tailscale (WireGuard key)                                                                                                                                                                                                                           | Native remotes and browsers on direct `http://100.x` | No (on the tailnet interface)                 | Low                                                    |
| Tailscale serve headers                           | User (no device)        | Serve, only if loopback is exclusive                                                                                                                                                                                                                | Browsers through serve (HTTPS)                       | Yes, through `cloudflared` or a local process | Low, but unsafe today                                  |
| Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`) | Email                   | RS256 signature, keys from `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, check `aud` ([Validate JWTs](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)) | Browsers through Cloudflare                          | No, when the signature and `aud` are checked  | Medium (JWKS fetch, key rotation, team + AUD settings) |
| Shared token (today)                              | None (one per instance) | Constant-time compare                                                                                                                                                                                                                               | All                                                  | Anyone with the token                         | None                                                   |
| Client-set device name                            | Free text               | Nobody                                                                                                                                                                                                                                              | All                                                  | Yes, trivially                                | Very low                                               |

Cloudflare is the only source that is safe through a loopback proxy, because it is signed. Tailscale
`whois` is the only source that also names the device.

## Recommendation

- **Do it, but only the read-only part first:** a "Connected clients" list in Settings → Web Access.
- Use **`whois` on the TCP peer IP**, only when the IP is in the tailnet ranges.
- Show loopback clients as "local / via proxy (unverified)". Do **not** read `Tailscale-User-*` headers
  yet: Cloudflare Tunnel and serve can share the loopback port, so they are spoofable.
- A device name that the client sends (it exists for backups, `device_name`) can be shown as a hint,
  marked as "self-reported".
- **Leave out for now:** access control, per-user preferences, action attribution in chat history.
  Revisit access control after the list has run for some time, and only as an addition to the token.

## Smallest useful first step (sketch)

Data flow:

```
TCP accept ──► axum ConnectInfo<SocketAddr> ──► ws_handler (token check first, unchanged)
                                                     │
                                                     ▼
                              ClientRegistry.register(conn_id, peer_ip, user_agent, device_hint)
                                                     │  (peer in 100.64/10 or fd7a:115c:a1e0::/48?)
                                                     ▼ yes                     ▼ no
                           whois cache (by IP, TTL ~5 min) ──► CLI      identity = Unverified
                           `tailscale whois --json <ip>`             (Loopback / Lan)
                                                     │
                                                     ▼
                         identity = Tailnet { login, display_name, node_name, os, tags }
                         (tagged-devices login → Tagged { node_name, tags })
on socket close ──► ClientRegistry.remove(conn_id)
list_connected_clients (dispatch.rs) ──► WebAccessPane "Connected clients"
```

Where in the code:

- `jean-core/src/http_server/server.rs`: serve with
  `router.into_make_service_with_connect_info::<SocketAddr>()` (works with the `tap_io` listener);
  add `ConnectInfo(addr)` to `ws_handler`; register after the token check; unregister when
  `handle_ws_connection` returns.
- `jean-core/src/http_server/tailscale.rs`: add `whois(ip) -> Result<TailscalePeer>` next to the status
  calls, with the same binary lookup, `TAILSCALE_BE_CLI=1`, timeout and blocking thread.
- New `jean-core/src/http_server/clients.rs`: the registry (a `Mutex<HashMap<conn_id, Client>>`) and the
  whois cache.
- `jean-core/src/http_server/dispatch.rs`: `list_connected_clients` arm (read-only, a jean-core command,
  so no `generate_handler!` change). Emit an event when the list changes (use `emit_all`, so web clients
  also get it).
- `src/components/preferences/panes/WebAccessPane.tsx`: a "Connected clients" section with
  "connected since" in time-ago format.

How it fails closed:

- Identity is never an input to authorization. The token check stays first and unchanged.
- Whois runs **after** the upgrade, in the background. A slow or failed whois never blocks or drops a
  connection; the row shows "Unknown (Tailscale not reachable)".
- An IP outside the tailnet ranges is never looked up. Headers are never read.
- A whois error, a timeout, a missing CLI, or `tagged-devices` all map to an explicit non-user state,
  never to a guessed user.
- Cache by IP with a short TTL, and drop it when `tailscale status` reports a change, because an IP
  can move to another node.

How it is tested:

- Rust unit tests: parse `whois --json` fixtures (user, tagged, error) with neutral data
  (`alice@example.com`, `laptop`, `tag:server`); range check for v4/v6 and loopback; registry
  add/remove; a whois failure gives `Unknown`.
- Inject the whois function (trait or closure) so tests need no Tailscale.
- An integration test with the headless server: two WebSocket clients from `127.0.0.1` show as two
  `Loopback` rows; closing one removes it.
- Component test for the settings section (empty, user, tagged, unknown).
- Manual: a second machine on the tailnet connects directly; the list shows its user and device.

## Main risks

- Header trust. Any future use of `Tailscale-User-*` must require loopback-only binding **and** no
  other local proxy on that port. Today, Cloudflare Tunnel breaks this rule.
- Privacy: the list shows logins and device names to everyone with the token. That is fine for one
  owner; with several people it shows who else is connected. Show it only on the host, or only to
  clients on the host, until there are roles.
- IP reuse: a tailnet IP can move to another node. Keep the cache short.
- Platform: whois through the CLI was verified only on macOS with the GUI app.

## Open questions

1. Is the target one owner with many devices, or a team with several people? Attribution and access
   control matter only for a team.
2. Should browsers through serve be identified at all? If yes: a dedicated loopback port only for
   serve, or app capabilities (`--accept-app-caps`), or Cloudflare Access JWT instead.
3. Should the list be visible to remote clients, or only in the host app?
4. How does `whois` show a user from a shared-in node? Test with a real share.
5. Linux and Windows: does `whois` work for a non-root user / a standard Windows user? Test.

## Sources

- Tailscale Serve and identity headers: https://tailscale.com/kb/1312/serve, https://tailscale.com/s/serve-headers
- Tailscale identity (tagged nodes): https://tailscale.com/docs/concepts/tailscale-identity
- App capabilities: https://tailscale.com/blog/app-capabilities
- WhoIs response type: https://pkg.go.dev/tailscale.com@v1.92.3/client/tailscale/apitype
- LocalAPI transport (macOS): https://pkg.go.dev/tailscale.com@v1.106.3/safesocket
- LocalAPI permissions (Linux): https://beta.pkg.go.dev/tailscale.com@v1.76.6/ipn/ipnauth,
  https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission
- Node sharing: https://tailscale.com/kb/1084/sharing
- Cloudflare Access JWT: https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
