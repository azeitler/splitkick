# Reports

Reports (#176) are global, versioned outputs that live outside sessions: an
audit, a weekly summary, a dashboard. They outlive the session and the
worktree that made them.

Session artifacts (#107, #108) are a different thing: the working files of
one session, stored with the session and deleted with it. "Promote to report"
on an artifact copies its newest version into a new report.

## Storage

```
<app data>/reports/<id>/report.json
<app data>/reports/<id>/versions/<n>/<files>
```

- Code: `jean-core/src/reports/` — `mod.rs` (types), `store.rs` (disk,
  versioning, guards; every function takes the reports root, so tests run on
  a temp dir), `commands.rs` (app commands, `cache:invalidate` with key
  `reports` through `emit_all`).
- `report.json` holds the `Report` (snake_case, pattern A). The UI gets a
  `ReportView`: the report plus `dir`, `versions_dir`, and (from `get_report`
  only) `sources` with `alive: false` for a deleted session.
- Files are copied. A version's file names are relative and `/`-separated.
  Inline markdown is stored as `report.md`.
- One lock serializes all writes of `report.json`. Files are copied before
  the lock into `versions/.staging-<uuid>/`, then renamed to `versions/<n>`
  under it. A failed write removes its staging folder.

## Versioning and dedupe

- Every update with new content adds version `n + 1`. Older versions are
  never changed.
- Same content = the sorted `(name, sha256)` list and the `url` equal the
  newest version. Then no version is added, the call returns
  `unchanged: true`, and title, note and tags still update.
- `unread` is set when an agent writes a version (MCP) and cleared when the
  user opens the report. A promoted artifact starts read.

## Kinds

`markdown`, `html`, `pdf`, `image`, `video` (mp4, m4v, mov, webm), `folder`,
`url`. Without `kind`, the
store infers it: content → markdown, url → url, a folder or several files →
folder, one file → its extension. A single-file kind holds exactly one file
per version; a `url` report has no files. A version must fit the report's
kind.

## Guards

Limits fail the call with a message that names the way out, so the model
re-plans or asks the user. Nothing is skipped or truncated in silence.

| Limit             | Value                        | `force: true`                    |
| ----------------- | ---------------------------- | -------------------------------- |
| Bytes per file    | 20 MB                        | lifted, single-file version only |
| Bytes per version | 100 MB                       | lifted, single-file version only |
| Files per version | 1,000                        | never lifted                     |
| Symlinks          | refused, also inside folders | never lifted                     |

Relative paths resolve in the calling session's worktree
(`chat::artifacts::resolve_target`); without a session they must be
absolute. Report ids are checked (`store::check_id`), so no id leaves the
reports root.

## MCP tools

`create_report`, `update_report` (rate limited), `list_reports`,
`read_report` in `jean_mcp_core.rs` (`tool_registry_reports`,
`report_tool`). They call `crate::reports` directly. The calling session
gives the worktree for relative paths and the default project; it is
recorded as the version's `session_id`.

## Commands (WebSocket dispatch only; they live in jean-core)

`list_reports`, `get_report`, `mark_report_read`, `update_report_meta`,
`delete_report`, `export_report_version`, `promote_artifact_to_report`.

## Lifecycle

- Archiving or deleting a session keeps its reports. The source link shows
  "deleted session" (checked lazily with `chat::storage::load_metadata`; no
  hook in the many delete paths).
- Fork, move and transfer change nothing: a report stays on the instance
  that made it.
- Session backup copies `reports/` (`session_backup::scan_reports`), without
  staging folders and temp files. Artifact snapshots are in the backup too
  (#177, `session-backup.md`).

## UI

- Reports tab in the vertical nav (`'reports'` in `SIDEBAR_TABS`), count =
  all reports, in blue while one is unread. Panel: `SidebarReportsSection`.
- Grouping and sort of the panel: `ReportsViewMenu` (none, folder or project;
  last updated or name), computed by `groupReports` (`report-groups.ts`). The
  folder is the sidebar folder of the report's project, from
  `groupProjectsByFolder`, so a nested folder shows its path. The sort orders
  the groups too; "No project" / "No folder" is always last. Persisted as
  `reports_group` and `reports_sort` in the UI state.
- `ReportDetailView` (main area, `activeReportId` in the UI store, opened with
  `openReportView`): content of the picked version (`ReportContent`), the
  version popover, Compare, source sessions (info line), Reveal and Export (local backend
  only), Delete.
- Compare reuses `ArtifactDiffModal`: `reportFileAsArtifact` shapes one file
  of the report as an artifact whose copies are `<n>/<file>` under
  `versions_dir`.
- HTML renders in the sandboxed frame (`SandboxedHtmlFrame`, see
  `artifact-preview.md`). `/api/files` does not serve HTML as `text/html`;
  keep it that way, or report HTML would run with the app's origin in Web
  Access.
- PDF and video load through a `blob:` URL (`useFileBlobUrl`), also in Web
  Access. The app's CSP allows `blob:` in `frame-src` and `media-src`, and not
  `asset:`: Markdown renders raw HTML, so an allowed `asset:` frame could load
  any file of the app data. In a folder report they open in the default app.
- Command palette: a "Reports" group while typing, and "Open Reports".
