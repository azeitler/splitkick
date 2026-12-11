import type {
  ScheduleOutcome,
  ScheduleRecurrence,
  ScheduleRunEnd,
} from '@/types/chat'

/** One `{{name}}` slot of an automation's prompt (#175). */
export interface AutomationParam {
  name: string
  /** Shown in the run dialog; the name when empty */
  label: string
  default?: string
}

/** Where a run's session goes. */
export type AutomationWorktreeTarget =
  | { kind: 'base' }
  | { kind: 'worktree'; worktree_id: string }
  | { kind: 'new_worktree' }

export interface AutomationTarget {
  project_id: string
  worktree: AutomationWorktreeTarget
}

export type AutomationTrigger =
  | { kind: 'manual' }
  | ({ kind: 'cron' } & ScheduleRecurrence)

export type AutomationRunTrigger = 'manual' | 'cron' | 'mcp'

export interface AutomationRun {
  run_id: string
  started_at_unix: number
  trigger: AutomationRunTrigger
  params: Record<string, string>
  outcome: ScheduleOutcome | null
  session_id?: string
  worktree_id?: string
  error?: string
  end?: ScheduleRunEnd
  ended_at_unix?: number
}

/** Run settings overlaid on the new session (QueuedMessage field names). */
export interface AutomationTemplate {
  backend?: string
  model?: string
  provider?: string
  effortLevel?: string
  thinkingLevel?: string
  executionMode?: string
}

export interface Automation {
  id: string
  name: string
  description?: string
  prompt: string
  params: AutomationParam[]
  template?: AutomationTemplate
  target: AutomationTarget
  trigger: AutomationTrigger
  /** Only the repeat time reads it; Run now works while paused */
  enabled: boolean
  origin: 'user' | 'agent'
  next_fire_unix?: number
  created_at_unix: number
  updated_at_unix: number
  /** The last 50 runs, oldest first */
  history: AutomationRun[]
}

/** What the editor saves (create and edit). */
export interface AutomationInput {
  name: string
  description?: string
  prompt: string
  params: AutomationParam[]
  template?: AutomationTemplate
  target: AutomationTarget
  trigger: AutomationTrigger
  enabled: boolean
}

export interface StartedAutomationRun {
  run_id: string
  session_id: string
  worktree_id: string
  project_id: string
}

/** The slot names of a prompt, in order, once each. Mirrors the Rust
 *  `slot_names`: `{{name}}` or `{{ name }}`, other braces are text. */
export function promptSlotNames(prompt: string): string[] {
  const names: string[] = []
  for (const match of prompt.matchAll(
    /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g
  )) {
    const name = match[1]
    if (name && !names.includes(name)) names.push(name)
  }
  return names
}
