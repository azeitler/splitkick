import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import {
  ScheduleDialog,
  type ScheduleFormValues,
} from '@/components/chat/ScheduleDialog'
import { useMcpServerResolution } from '@/components/chat/hooks/useMcpServerResolution'
import { DesktopBackendModelPicker } from '@/components/chat/toolbar/DesktopBackendModelPicker'
import { ExecutionModeDropdown } from '@/components/chat/toolbar/ExecutionModeDropdown'
import {
  ANTIGRAVITY_EFFORT_LEVEL_OPTIONS,
  CODEX_EFFORT_LEVEL_OPTIONS,
  EFFORT_LEVEL_OPTIONS,
  GROK_EFFORT_LEVEL_OPTIONS,
  KIMI_EFFORT_LEVEL_OPTIONS,
  PI_EFFORT_LEVEL_OPTIONS,
  THINKING_LEVEL_OPTIONS,
  withAdaptiveEffortOption,
} from '@/components/chat/toolbar/toolbar-options'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { useInstalledBackends } from '@/hooks/useInstalledBackends'
import { resolveDefaultModelForBackend } from '@/lib/session-defaults'
import { useAllSessions } from '@/services/chat'
import { parseMcpKey, useMcpServers } from '@/services/mcp'
import {
  getCatalogModelReasoning,
  useModelCatalog,
  type ModelCatalog,
} from '@/services/model-catalog'
import { usePreferences } from '@/services/preferences'
import { useProjects } from '@/services/projects'
import type { UpdateScheduleArgs } from '@/services/schedules'
import {
  getSupportedExecutionModes,
  normalizeExecutionModeForBackend,
  type EffortLevel,
  type ExecutionMode,
  type Schedule,
  type ScheduleSettings,
  type ThinkingLevel,
} from '@/types/chat'
import type { CliBackend } from '@/types/preferences'

interface ReasoningControl {
  key: 'effortLevel' | 'thinkingLevel'
  levels: { value: string; label: string }[]
  default?: string
}

const EFFORT_FALLBACK: Partial<Record<CliBackend, ReasoningControl['levels']>> =
  {
    codex: CODEX_EFFORT_LEVEL_OPTIONS,
    opencode: EFFORT_LEVEL_OPTIONS,
    pi: PI_EFFORT_LEVEL_OPTIONS,
    grok: GROK_EFFORT_LEVEL_OPTIONS,
    kimi: KIMI_EFFORT_LEVEL_OPTIONS,
    antigravity: ANTIGRAVITY_EFFORT_LEVEL_OPTIONS,
  }

/** The effort (or thinking) levels of a model; null when it has none. */
function reasoningControl(
  catalog: ModelCatalog | undefined,
  backend: CliBackend,
  model: string,
  customProvider: boolean
): ReasoningControl | null {
  if (backend === 'cursor' || backend === 'commandcode') return null
  // A custom Claude provider maps the model names to its own models.
  const known =
    backend === 'claude' && customProvider
      ? undefined
      : getCatalogModelReasoning(catalog, backend, model)
  if (known === null) return null
  if (known) {
    return {
      key: known.type === 'effort' ? 'effortLevel' : 'thinkingLevel',
      levels: withAdaptiveEffortOption(known.levels, model),
      default: known.default,
    }
  }
  const levels = EFFORT_FALLBACK[backend]
  return levels
    ? { key: 'effortLevel', levels: withAdaptiveEffortOption(levels, model) }
    : { key: 'thinkingLevel', levels: THINKING_LEVEL_OPTIONS }
}

function isCustomProvider(provider: string | null | undefined): boolean {
  return (
    !!provider && provider !== '__anthropic__' && provider !== '__default__'
  )
}

/**
 * Edit in the Scheduled view: the prompt, time and target of the schedule
 * (`ScheduleDialog`) and its run settings, with the composer's pickers (#121).
 * A setting the schedule does not store shows what the run would use now: the
 * session's, or the default. Only what the user changes is saved, so the rest
 * keeps following the session.
 */
export function EditScheduleDialog({
  schedule,
  onOpenChange,
  onSave,
}: {
  schedule: Schedule
  onOpenChange: (open: boolean) => void
  onSave: (args: UpdateScheduleArgs) => Promise<void>
}) {
  const [changes, setChanges] = useState<ScheduleSettings>({})
  const update = (patch: ScheduleSettings) =>
    setChanges(current => ({ ...current, ...patch }))
  const stored = (schedule.template ?? {}) as ScheduleSettings
  const settings: ScheduleSettings = { ...stored, ...changes }

  const { data: preferences } = usePreferences()
  const { data: projects } = useProjects()
  const { data: sessions } = useAllSessions()
  const { data: catalog } = useModelCatalog()
  const { installedBackends } = useInstalledBackends()
  const place = sessions?.entries.find(
    e => e.worktree_id === schedule.worktree_id
  )
  const project = projects?.find(p => p.id === place?.project_id) ?? null
  // A run in a new session does not take the settings of this one.
  const session =
    schedule.target === 'new_session'
      ? undefined
      : place?.sessions.find(s => s.id === schedule.session_id)

  const defaultProvider = (backend: CliBackend) =>
    backend === 'codex'
      ? (preferences?.default_codex_provider ?? null)
      : backend === 'claude'
        ? (project?.default_provider ?? preferences?.default_provider ?? null)
        : null
  const backend = (settings.backend ??
    session?.backend ??
    project?.default_backend ??
    preferences?.default_backend ??
    'claude') as CliBackend
  const model =
    settings.model ??
    session?.selected_model ??
    resolveDefaultModelForBackend(backend, preferences)
  const provider =
    settings.provider !== undefined
      ? settings.provider
      : (session?.selected_provider ?? defaultProvider(backend))
  const mode =
    settings.executionMode ??
    session?.selected_execution_mode ??
    preferences?.default_execution_mode ??
    'plan'

  const reasoning = reasoningControl(
    catalog,
    backend,
    model,
    isCustomProvider(provider)
  )
  const storedLevel =
    reasoning?.key === 'effortLevel'
      ? (settings.effortLevel ??
        session?.selected_effort_level ??
        preferences?.default_effort_level)
      : (settings.thinkingLevel ??
        session?.selected_thinking_level ??
        preferences?.thinking_level)
  const level = supportedLevel(reasoning, storedLevel)

  const providers =
    backend === 'claude'
      ? (preferences?.custom_cli_profiles ?? [])
      : backend === 'codex'
        ? (preferences?.custom_codex_providers ?? [])
        : []

  const changeModel = (nextBackend: CliBackend, nextModel: string) => {
    const switched = nextBackend !== backend
    const nextProvider = switched ? defaultProvider(nextBackend) : provider
    const next = reasoningControl(
      catalog,
      nextBackend,
      nextModel,
      isCustomProvider(nextProvider)
    )
    // The level must fit the new model; without one the model decides.
    const nextLevel = supportedLevel(next, level) ?? null
    update({
      backend: nextBackend,
      model: nextModel,
      effortLevel:
        next?.key === 'effortLevel' ? (nextLevel as EffortLevel | null) : null,
      thinkingLevel:
        next?.key === 'thinkingLevel'
          ? (nextLevel as ThinkingLevel | null)
          : null,
      ...(switched && {
        provider: nextProvider,
        executionMode: normalizeExecutionModeForBackend(nextBackend, mode),
        // Servers belong to a backend: take the usual ones of the new one.
        enabledMcpServers: null,
      }),
    })
  }

  // MCP servers, by name. The stored ones stay in the list when they are gone.
  const worktreePath = place?.worktree_path
  const { availableMcpServers, enabledMcpServers } = useMcpServerResolution({
    activeWorktreePath: worktreePath,
    deferredSessionId: session?.id,
    project,
    preferences,
    selectedBackend: backend,
  })
  const { isSuccess: serversLoaded } = useMcpServers(worktreePath, backend)
  const usualServers = availableMcpServers
    .filter(server =>
      enabledMcpServers.some(key => {
        const parsed = parseMcpKey(key)
        return (
          parsed.name === server.name &&
          (!parsed.backend || parsed.backend === backend)
        )
      })
    )
    .map(server => server.name)
  const servers = settings.enabledMcpServers ?? usualServers
  const missingServers = serversLoaded
    ? servers.filter(name => !availableMcpServers.some(s => s.name === name))
    : []
  const toggleServer = (name: string) =>
    update({
      // The names mean servers of this backend.
      backend,
      enabledMcpServers: servers.includes(name)
        ? servers.filter(n => n !== name)
        : [...servers, name],
    })

  const handleSubmit = (values: ScheduleFormValues) =>
    onSave({
      scheduleId: schedule.id,
      ...values,
      settings: Object.keys(changes).length > 0 ? changes : undefined,
    })

  return (
    <ScheduleDialog
      open
      onOpenChange={onOpenChange}
      kind={schedule.recurrence ? 'repeat' : 'once'}
      initial={{
        prompt: schedule.prompt,
        name: schedule.name,
        target: schedule.target ?? 'session',
        fireAtUnix: schedule.fire_at_unix,
        recurrence: schedule.recurrence,
        keepRunSessions: schedule.keep_run_sessions,
      }}
      title="Edit schedule"
      submitLabel="Save"
      // Only a change to Yolo: the stored mode was confirmed before.
      yolo={changes.executionMode === 'yolo' && stored.executionMode !== 'yolo'}
      onSubmit={handleSubmit}
    >
      <div className="flex flex-col gap-1.5">
        <Label>Model</Label>
        <DesktopBackendModelPicker
          triggerClassName="flex h-9 w-full max-w-none justify-between text-sm text-foreground"
          selectedBackend={backend}
          selectedModel={model}
          selectedProvider={provider}
          installedBackends={installedBackends}
          customCliProfiles={preferences?.custom_cli_profiles ?? []}
          onModelChange={next => changeModel(backend, next)}
          onBackendModelChange={changeModel}
        />
      </div>

      {providers.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="schedule-provider">Provider</Label>
          <NativeSelect
            id="schedule-provider"
            className="w-full"
            value={isCustomProvider(provider) ? (provider ?? '') : ''}
            onChange={e => update({ provider: e.target.value || null })}
          >
            <NativeSelectOption value="">
              {backend === 'codex' ? 'Default (OpenAI)' : 'Anthropic'}
            </NativeSelectOption>
            {providers.map(p => (
              <NativeSelectOption key={p.name} value={p.name}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label>Mode</Label>
          <ExecutionModeDropdown
            className="h-9 border border-border/70 text-sm text-foreground"
            shortcutHint={false}
            executionMode={mode}
            availableModes={getSupportedExecutionModes(backend)}
            onSetExecutionMode={(next: ExecutionMode) =>
              update({ executionMode: next })
            }
          />
        </div>
        {reasoning && (
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="schedule-effort">
              {reasoning.key === 'effortLevel' ? 'Effort' : 'Thinking'}
            </Label>
            <NativeSelect
              id="schedule-effort"
              className="w-full"
              value={level ?? ''}
              onChange={e => update({ [reasoning.key]: e.target.value })}
            >
              {level === undefined && (
                <NativeSelectOption value="">Default</NativeSelectOption>
              )}
              {reasoning.levels.map(option => (
                <NativeSelectOption key={option.value} value={option.value}>
                  {option.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        )}
      </div>
      {schedule.origin === 'agent' && schedule.target !== 'new_session' && (
        <p className="-mt-2 text-xs text-muted-foreground">
          An agent made this schedule: it never runs in a higher mode than its
          session has at that time.
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        <Label>MCP servers</Label>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              aria-label="MCP servers"
              className="w-full min-w-0 justify-between font-normal"
              disabled={availableMcpServers.length + servers.length === 0}
            >
              <span className="truncate">
                {servers.length > 0 ? servers.join(', ') : 'None'}
              </span>
              <ChevronDown className="opacity-50" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="max-h-72 min-w-56 overflow-y-auto"
          >
            {availableMcpServers.map(server => (
              <DropdownMenuCheckboxItem
                key={server.name}
                checked={!server.disabled && servers.includes(server.name)}
                // Antigravity always loads every server of its own config.
                disabled={server.disabled || backend === 'antigravity'}
                onSelect={e => e.preventDefault()}
                onCheckedChange={() => toggleServer(server.name)}
              >
                {server.name}
                <span className="ml-auto pl-4 text-xs text-muted-foreground">
                  {server.disabled ? 'disabled' : server.scope}
                </span>
              </DropdownMenuCheckboxItem>
            ))}
            {missingServers.map(name => (
              <DropdownMenuCheckboxItem
                key={name}
                checked
                onSelect={e => e.preventDefault()}
                onCheckedChange={() => toggleServer(name)}
              >
                {name}
                <span className="ml-auto pl-4 text-xs text-destructive">
                  not found
                </span>
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {missingServers.length > 0 && (
          <p className="text-xs text-destructive">
            Not found: {missingServers.join(', ')}. The runs go on without{' '}
            {missingServers.length === 1 ? 'it' : 'them'}.
          </p>
        )}
      </div>
    </ScheduleDialog>
  )
}

/** `level` when the model has it, else the model's default. */
function supportedLevel(
  reasoning: ReasoningControl | null,
  level: string | null | undefined
): string | undefined {
  if (!reasoning) return undefined
  return reasoning.levels.some(l => l.value === level)
    ? (level ?? undefined)
    : reasoning.default
}
