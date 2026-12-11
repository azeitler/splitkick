# Reports

A report is a result you want to keep: an audit, a weekly summary, a
dashboard, a set of screenshots. It lives outside the session that made it,
so it stays when you archive or delete the session or its worktree.

Each time a report gets new content, Splitkick saves a new version. Older
versions stay, and you can compare them.

## Reports and artifacts

- **Artifacts** are the working files of one session. They show in the
  session's Artifacts tab and go away with the session.
- **Reports** are kept. They show in the **Reports** tab.

To keep an artifact, hover over it in the Artifacts tab and click
**Promote to report**. Its newest version becomes version 1 of a new report.

## Ask an agent for a report

Tell the agent what to save, for example: "Save the audit as a report" or
"Update the weekly report with today's numbers". The agent uses the
Splitkick tools `create_report` and `update_report`.

A report can be Markdown, an HTML page, a PDF, an image, a folder of files,
or a link.

When the agent sends the same content again, no new version is made.

## Limits

A report version can hold up to 1,000 files, 20 MB per file and 100 MB
together. Links to other files (symlinks) are not copied. When a report is
too large, the agent stops and tells you. For one large file, you can allow
it, and the agent saves it anyway.

## The Reports tab

- Reports are grouped by project. A dot marks a report with a new version
  you have not opened yet; the tab shows how many.
- Open a report to see its newest version. Click an older version in the
  list to show it, or click **Compare** to see the changes.
- **Source sessions** opens the session that wrote the report. When that
  session was deleted, it says "Session deleted".
- **Reveal** shows the files in Finder, **Export** saves a copy where you
  choose. Both are in the desktop app only.
- You can also find a report with the command palette: type its title.
