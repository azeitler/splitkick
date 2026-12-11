import { describeRecurrence } from '@/lib/schedule-format'
import { formatMessageTimestamp, formatTimeUntil } from '@/lib/relative-time'
import type { Automation } from '@/types/automations'

/** "Daily at 09:00", or "Only on demand". */
export function automationTriggerText(automation: Automation): string {
  const trigger = automation.trigger
  if (trigger.kind !== 'cron') return 'Only on demand'
  return describeRecurrence({ cron: trigger.cron, tz: trigger.tz })
}

/** "in 2h (…)", "Paused", or null for an automation with no repeat time. */
export function automationNextText(
  automation: Automation,
  now = Date.now()
): string | null {
  if (automation.trigger.kind !== 'cron') return null
  if (!automation.enabled || !automation.next_fire_unix) return 'Paused'
  return `${formatTimeUntil(automation.next_fire_unix, now)} (${formatMessageTimestamp(automation.next_fire_unix, now)})`
}

/** "claude · opus · build", or null when the run uses the defaults. */
export function automationSettingsText(automation: Automation): string | null {
  const template = automation.template ?? {}
  const parts = [
    template.backend,
    template.model,
    template.executionMode,
    template.effortLevel,
  ].filter((value): value is string => !!value)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** "Base checkout", "A new worktree for each run", or the worktree's name. */
export function automationWorktreeText(
  automation: Automation,
  worktreeName?: string
): string {
  switch (automation.target.worktree.kind) {
    case 'base':
      return 'Base checkout'
    case 'new_worktree':
      return 'A new worktree for each run'
    case 'worktree':
      return worktreeName ?? 'Unknown worktree'
  }
}
