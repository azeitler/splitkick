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

A report can be Markdown, an HTML page, a PDF, an image, a video (mp4, m4v,
mov or webm), a folder of files, or a link.

When the agent sends the same content again, no new version is made.

## Limits

A report version can hold up to 1,000 files, 20 MB per file and 100 MB
together. Links to other files (symlinks) are not copied. When a report is
too large, the agent stops and tells you. For one large file, you can allow
it, and the agent saves it anyway.

## The Reports tab

- The menu at the top sets how the list looks. **Group by** None, Folder (the
  sidebar folder of the report's project) or Project. **Sort by** Last updated
  or Name; the sort also orders the groups. Splitkick keeps your choice.
- A dot marks a report with a new version
  you have not opened yet. The tab shows the number of reports, in blue while
  one is unread.
- Open a report to see its newest version. Click the version button (for
  example **v3**) to show an older version, or click **Compare** to see the
  changes.
- The line below the title names the session that wrote the report. Click it
  to open the session. When it was deleted, it says "deleted session".
- **Reveal** shows the files in Finder, **Export** saves a copy where you
  choose. Both are in the desktop app only.
- You can also find a report with the command palette: type its title.
