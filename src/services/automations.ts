import { useQuery } from '@tanstack/react-query'
import { invoke } from '@/lib/transport'
import { hasBackend } from '@/lib/environment'
import type {
  Automation,
  AutomationInput,
  StartedAutomationRun,
} from '@/types/automations'

export const automationsQueryKeys = {
  all: ['automations'] as const,
}

/** Every automation, by name. Refetched on the backend's `automations`
 *  cache invalidation (save, delete, run, run end). */
export function useAutomations(enabled = true) {
  return useQuery({
    queryKey: automationsQueryKeys.all,
    queryFn: () => invoke<Automation[]>('list_automations'),
    enabled: enabled && hasBackend(),
  })
}

export function createAutomation(input: AutomationInput): Promise<Automation> {
  return invoke<Automation>('create_automation', { input })
}

export function updateAutomation(
  automationId: string,
  input: AutomationInput
): Promise<Automation> {
  return invoke<Automation>('update_automation', { automationId, input })
}

export function setAutomationEnabled(
  automationId: string,
  enabled: boolean
): Promise<Automation> {
  return invoke<Automation>('set_automation_enabled', {
    automationId,
    enabled,
  })
}

/** Start one run in a new session ("Run now"). */
export function runAutomation(
  automationId: string,
  params: Record<string, string>
): Promise<StartedAutomationRun> {
  return invoke<StartedAutomationRun>('run_automation', {
    automationId,
    params,
  })
}

export function deleteAutomation(automationId: string): Promise<boolean> {
  return invoke<boolean>('delete_automation', { automationId })
}
