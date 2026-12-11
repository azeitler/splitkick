import { useMemo, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { confirmAction } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { cronStepHint, describeRecurrence } from '@/lib/schedule-format'
import { useProjects, useWorktrees } from '@/services/projects'
import {
  promptSlotNames,
  type Automation,
  type AutomationInput,
  type AutomationParam,
  type AutomationWorktreeTarget,
} from '@/types/automations'
import { isBaseSession, isFolder, isVisibleProject } from '@/types/projects'
import {
  backendOptions,
  effortLevelOptions,
  modelChoicesFor,
} from '@/types/preferences'

const MODE_OPTIONS = [
  { value: 'plan', label: 'Plan' },
  { value: 'build', label: 'Build' },
  { value: 'yolo', label: 'Yolo' },
]

type WorktreeKind = AutomationWorktreeTarget['kind']

/** The form state, flat. */
interface Draft {
  name: string
  description: string
  prompt: string
  params: AutomationParam[]
  projectId: string
  worktreeKind: WorktreeKind
  worktreeId: string
  backend: string
  model: string
  effortLevel: string
  executionMode: string
  repeat: boolean
  cron: string
  tz: string
  enabled: boolean
}

function toDraft(automation: Automation | undefined, tz: string): Draft {
  const trigger = automation?.trigger
  const worktree = automation?.target.worktree
  const template = automation?.template ?? {}
  return {
    name: automation?.name ?? '',
    description: automation?.description ?? '',
    prompt: automation?.prompt ?? '',
    params: automation?.params ?? [],
    projectId: automation?.target.project_id ?? '',
    worktreeKind: worktree?.kind ?? 'base',
    worktreeId: worktree?.kind === 'worktree' ? worktree.worktree_id : '',
    backend: template.backend ?? '',
    model: template.model ?? '',
    effortLevel: template.effortLevel ?? '',
    executionMode: template.executionMode ?? 'plan',
    repeat: trigger?.kind === 'cron',
    cron: trigger?.kind === 'cron' ? trigger.cron : '0 9 * * 1-5',
    tz: trigger?.kind === 'cron' ? trigger.tz : tz,
    enabled: automation?.enabled ?? true,
  }
}

/** The input the backend saves. Empty settings mean "use the default". */
export function draftToInput(draft: Draft): AutomationInput {
  const worktree: AutomationWorktreeTarget =
    draft.worktreeKind === 'worktree'
      ? { kind: 'worktree', worktree_id: draft.worktreeId }
      : { kind: draft.worktreeKind }
  const template = Object.fromEntries(
    Object.entries({
      backend: draft.backend,
      model: draft.model,
      effortLevel: draft.effortLevel,
      executionMode: draft.executionMode,
    }).filter(([, value]) => value)
  )
  return {
    name: draft.name.trim(),
    description: draft.description.trim() || undefined,
    prompt: draft.prompt,
    params: draft.params.map(param => ({
      name: param.name.trim(),
      label: param.label.trim(),
      ...(param.default !== undefined && param.default !== ''
        ? { default: param.default }
        : {}),
    })),
    template,
    target: { project_id: draft.projectId, worktree },
    trigger: draft.repeat
      ? { kind: 'cron', cron: draft.cron.trim(), tz: draft.tz.trim() }
      : { kind: 'manual' },
    enabled: draft.enabled,
  }
}

/**
 * Create or edit an automation (#175), in the main area. The backend checks
 * the rules on save (unique name, every {{slot}} is a param, a repeat needs
 * a default for every param) and its message shows below the form.
 */
export function AutomationEditor({
  automation,
  onSave,
  onCancel,
}: {
  automation?: Automation
  onSave: (input: AutomationInput) => Promise<void>
  onCancel: () => void
}) {
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const [draft, setDraft] = useState(() => toDraft(automation, localTz))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const update = (changes: Partial<Draft>) =>
    setDraft(current => ({ ...current, ...changes }))

  const { data: projects } = useProjects()
  const realProjects = useMemo(
    () => (projects ?? []).filter(p => !isFolder(p) && isVisibleProject(p)),
    [projects]
  )
  const projectId = draft.projectId || realProjects[0]?.id || ''
  const { data: worktrees } = useWorktrees(projectId || null)
  const otherWorktrees = useMemo(
    () => (worktrees ?? []).filter(w => !isBaseSession(w)),
    [worktrees]
  )
  const models = modelChoicesFor(draft.backend)
  const undeclared = promptSlotNames(draft.prompt).filter(
    slot => !draft.params.some(param => param.name === slot)
  )
  const stepHint = draft.repeat ? cronStepHint(draft.cron) : null

  const setParam = (index: number, changes: Partial<AutomationParam>) =>
    update({
      params: draft.params.map((param, i) =>
        i === index ? { ...param, ...changes } : param
      ),
    })

  const save = async () => {
    const input = draftToInput({ ...draft, projectId })
    if (
      input.template?.executionMode === 'yolo' &&
      !(await confirmAction({
        title: 'Run in Yolo mode?',
        description:
          'Each run can edit files, commit and run commands without asking for approval, also when nobody watches.',
        confirmLabel: 'Save in Yolo mode',
        destructive: false,
      }))
    ) {
      return
    }
    setSaving(true)
    setError(null)
    try {
      await onSave(input)
    } catch (err) {
      setError(String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-5"
      data-testid="automation-editor"
      onSubmit={event => {
        event.preventDefault()
        void save()
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="automation-name">Name</Label>
          <Input
            id="automation-name"
            value={draft.name}
            autoFocus={!automation}
            placeholder="Weekly release notes"
            onChange={e => update({ name: e.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="automation-description">Description</Label>
          <Input
            id="automation-description"
            value={draft.description}
            placeholder="Optional"
            onChange={e => update({ description: e.target.value })}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="automation-prompt">Prompt</Label>
        <Textarea
          id="automation-prompt"
          className="min-h-32 font-mono text-sm"
          value={draft.prompt}
          placeholder="Write release notes for the changes since {{since}}."
          onChange={e => update({ prompt: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">
          Write {'{{name}}'} where a run puts a value. Each name must be a param
          below.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Label>Params</Label>
        {draft.params.length === 0 && undeclared.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No params: every run sends the same prompt.
          </p>
        )}
        {draft.params.map((param, index) => (
          <div
            key={index}
            className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-2"
            data-testid="automation-param-row"
          >
            <Input
              aria-label="Param name"
              placeholder="name"
              className="font-mono"
              value={param.name}
              onChange={e => setParam(index, { name: e.target.value })}
            />
            <Input
              aria-label="Param label"
              placeholder="Label"
              value={param.label}
              onChange={e => setParam(index, { label: e.target.value })}
            />
            <Input
              aria-label="Param default"
              placeholder="No default"
              value={param.default ?? ''}
              onChange={e =>
                setParam(index, {
                  default: e.target.value === '' ? undefined : e.target.value,
                })
              }
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove param ${param.name}`}
              onClick={() =>
                update({ params: draft.params.filter((_, i) => i !== index) })
              }
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-1.5">
          {undeclared.map(slot => (
            <Button
              key={slot}
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                update({
                  params: [...draft.params, { name: slot, label: '' }],
                })
              }
            >
              <Plus />
              Add {`{{${slot}}}`}
            </Button>
          ))}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              update({ params: [...draft.params, { name: '', label: '' }] })
            }
          >
            <Plus />
            Add param
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="automation-project">Project</Label>
          <NativeSelect
            id="automation-project"
            className="w-full"
            value={projectId}
            onChange={e =>
              update({ projectId: e.target.value, worktreeId: '' })
            }
          >
            {realProjects.map(project => (
              <NativeSelectOption key={project.id} value={project.id}>
                {project.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="automation-worktree">Runs in</Label>
          <NativeSelect
            id="automation-worktree"
            className="w-full"
            value={
              draft.worktreeKind === 'worktree'
                ? `worktree:${draft.worktreeId}`
                : draft.worktreeKind
            }
            onChange={e => {
              const value = e.target.value
              if (value.startsWith('worktree:')) {
                update({
                  worktreeKind: 'worktree',
                  worktreeId: value.slice('worktree:'.length),
                })
              } else {
                update({ worktreeKind: value as WorktreeKind, worktreeId: '' })
              }
            }}
          >
            <NativeSelectOption value="base">Base checkout</NativeSelectOption>
            <NativeSelectOption value="new_worktree">
              A new worktree for each run
            </NativeSelectOption>
            {otherWorktrees.map(worktree => (
              <NativeSelectOption
                key={worktree.id}
                value={`worktree:${worktree.id}`}
              >
                Worktree {worktree.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="automation-backend">Backend</Label>
          <NativeSelect
            id="automation-backend"
            className="w-full"
            value={draft.backend}
            onChange={e => update({ backend: e.target.value, model: '' })}
          >
            <NativeSelectOption value="">Default</NativeSelectOption>
            {backendOptions.map(option => (
              <NativeSelectOption key={option.value} value={option.value}>
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="automation-model">Model</Label>
          {models ? (
            <NativeSelect
              id="automation-model"
              className="w-full"
              value={draft.model}
              onChange={e => update({ model: e.target.value })}
            >
              <NativeSelectOption value="">Default</NativeSelectOption>
              {models.map(option => (
                <NativeSelectOption key={option.value} value={option.value}>
                  {option.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            <Input
              id="automation-model"
              placeholder="Default"
              value={draft.model}
              onChange={e => update({ model: e.target.value })}
            />
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="automation-effort">Effort</Label>
          <NativeSelect
            id="automation-effort"
            className="w-full"
            value={draft.effortLevel}
            onChange={e => update({ effortLevel: e.target.value })}
          >
            <NativeSelectOption value="">Default</NativeSelectOption>
            {effortLevelOptions.map(option => (
              <NativeSelectOption key={option.value} value={option.value}>
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="automation-mode">Mode</Label>
          <NativeSelect
            id="automation-mode"
            className="w-full"
            value={draft.executionMode}
            onChange={e => update({ executionMode: e.target.value })}
          >
            {MODE_OPTIONS.map(option => (
              <NativeSelectOption key={option.value} value={option.value}>
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <Switch
            id="automation-repeat"
            checked={draft.repeat}
            onCheckedChange={repeat => update({ repeat })}
          />
          <Label htmlFor="automation-repeat">Repeat</Label>
        </div>
        {draft.repeat && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="automation-cron">Cron pattern</Label>
              <Input
                id="automation-cron"
                className="font-mono"
                value={draft.cron}
                onChange={e => update({ cron: e.target.value })}
              />
              <p className="text-xs text-muted-foreground">
                {describeRecurrence({ cron: draft.cron, tz: draft.tz })}
              </p>
              {stepHint && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  {stepHint}
                </p>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="automation-tz">Time zone</Label>
              <Input
                id="automation-tz"
                value={draft.tz}
                onChange={e => update({ tz: e.target.value })}
              />
            </div>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Runs only while Splitkick runs. A repeat needs a default for every
          param.
        </p>
      </div>

      {error && (
        <p
          className="text-sm text-destructive"
          data-testid="automation-editor-error"
        >
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={saving || !projectId}
          data-testid="automation-save"
        >
          {automation ? 'Save' : 'Create automation'}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
