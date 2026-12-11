# Automations

An automation is a prompt that you save and run again and again. Each run
starts a new session, so you can read it, continue it and find it later.

Use an automation for work you repeat: release notes for a tag, a triage of
an issue, a check of the build every morning.

Where to find it:

- The **Automations** tab in the sidebar.

## Make an automation

1. Open the **Automations** tab and click **New automation**.
2. Give it a **Name** and write the **Prompt**. Write `{{name}}` where a run
   puts a value, for example `Write release notes since {{tag}}.`
3. For each `{{name}}`, add a **param**. Click **Add {{tag}}** below the
   prompt. A param can have a **Label** (shown when you run it) and a
   **Default**.
4. Choose the **Project** and where it **Runs in**: the base checkout, one
   worktree, or a new worktree for each run.
5. Choose the **Backend**, **Model**, **Effort** and **Mode**. Yolo asks
   first: a Yolo run can change files and run commands without approval.
6. Optional: turn on **Repeat** and give a cron pattern and a time zone. A
   repeating automation needs a default for every param.

## Run it

- Open the automation and click **Run now**. If it has params, a dialog asks
  for the values. The toast has **Open** to go to the new session.
- An agent can run it with the Splitkick MCP tool `run_automation`. An agent
  never runs it in a higher mode than its own session.
- A repeating automation runs at its time while Splitkick runs. A run missed
  while Splitkick was closed runs once at the next start, or is skipped (the
  same setting as for scheduled prompts). A repeat does not start while its
  last run is still going.

## Runs

The automation shows its last 50 runs: the session, what started it, the
values, the state and when. Click a run to open its session. **Pause** stops
the repeat; **Run now** still works.
