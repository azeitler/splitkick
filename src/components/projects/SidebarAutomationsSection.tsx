import { useCallback, useMemo, type ReactNode } from 'react'
import { Plus, Repeat, Zap } from 'lucide-react'
import { useIsMobile } from '@/hooks/use-mobile'
import { useNow } from '@/hooks/useNow'
import {
  NEW_AUTOMATION_ID,
  openAutomationView,
  openNewAutomation,
} from '@/lib/automations-view'
import { cn } from '@/lib/utils'
import { useAllSessions } from '@/services/chat'
import { useAutomations } from '@/services/automations'
import { useUIStore } from '@/store/ui-store'
import type { Automation } from '@/types/automations'
import {
  RunStateDot,
  runStateConfig,
  sessionPlaces,
  type ScheduleRunState,
} from '@/components/schedules/ScheduleRuns'
import { automationRunRows } from '@/components/automations/AutomationRuns'
import {
  automationNextText,
  automationTriggerText,
} from '@/components/automations/automation-format'
import { SidebarTabEmpty } from './SidebarTabEmpty'
import {
  SIDEBAR_PROJECT_ROW_PADDING,
  SIDEBAR_ROW_SELECTED,
  SIDEBAR_ROW_SHAPE,
} from './sidebar-row-styles'

/** "in 2h · Daily at 09:00", "Paused · …", or "Only on demand". */
export function automationSubtitle(
  automation: Automation,
  now: number
): string {
  const next = automationNextText(automation, now)
  const rule = automationTriggerText(automation)
  return next ? `${next.split(' (')[0]} · ${rule}` : rule
}

/**
 * The sidebar's Automations tab (#175): "New automation", then every
 * automation by name. A row shows its last run's state; a click opens it in
 * the main area.
 */
export function SidebarAutomationsSection() {
  const activeAutomationId = useUIStore(state => state.activeAutomationId)
  const isMobile = useIsMobile()
  const now = useNow()
  const { data: automations = [] } = useAutomations()
  const { data: sessions } = useAllSessions()
  const places = useMemo(() => sessionPlaces(sessions), [sessions])

  const handleOpen = useCallback(
    (automationId: string) => {
      openAutomationView(automationId)
      if (isMobile) useUIStore.getState().setLeftSidebarVisible(false)
    },
    [isMobile]
  )

  const newRow = (
    <SidebarRow
      testId="sidebar-automation-new"
      icon={<Plus className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />}
      title="New automation"
      selected={activeAutomationId === NEW_AUTOMATION_ID}
      onClick={() => {
        openNewAutomation()
        if (isMobile) useUIStore.getState().setLeftSidebarVisible(false)
      }}
    />
  )

  if (automations.length === 0) {
    return (
      <div className="py-1">
        {newRow}
        <SidebarTabEmpty
          icon={<Zap />}
          title="No automations yet"
          hint="An automation is a saved prompt with params. Each run starts a new session."
          testId="sidebar-automations-empty"
        />
      </div>
    )
  }

  return (
    <div className="py-1" data-testid="sidebar-automations-section">
      {newRow}
      {automations.map(automation => (
        <SidebarRow
          key={automation.id}
          testId={`sidebar-automation-row-${automation.id}`}
          icon={
            automation.trigger.kind === 'cron' ? (
              <Repeat className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Zap className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            )
          }
          title={automation.name}
          subtitle={automationSubtitle(automation, now)}
          muted={automation.trigger.kind === 'cron' && !automation.enabled}
          lastState={automationRunRows(automation, places)[0]?.state}
          selected={automation.id === activeAutomationId}
          onClick={() => handleOpen(automation.id)}
        />
      ))}
    </div>
  )
}

function SidebarRow({
  testId,
  icon,
  title,
  subtitle,
  muted = false,
  lastState,
  selected,
  onClick,
}: {
  testId: string
  icon: ReactNode
  title: string
  subtitle?: string
  muted?: boolean
  lastState?: ScheduleRunState
  selected: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected ? 'page' : undefined}
      data-testid={testId}
      className={cn(
        'group relative flex w-full cursor-pointer items-start gap-1.5 py-1.5 text-left transition-colors duration-150',
        SIDEBAR_ROW_SHAPE,
        SIDEBAR_PROJECT_ROW_PADDING,
        selected
          ? SIDEBAR_ROW_SELECTED
          : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
      )}
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            'truncate text-sm',
            muted
              ? 'text-muted-foreground'
              : selected
                ? 'text-foreground'
                : 'text-foreground/90'
          )}
        >
          {title}
        </span>
        {subtitle && (
          <span className="truncate text-[11px] text-muted-foreground">
            {subtitle}
          </span>
        )}
      </span>
      {lastState && (
        <span
          className="mr-1 mt-1.5 flex shrink-0"
          title={`Last run: ${runStateConfig[lastState].label}`}
          data-testid="sidebar-automation-last-state"
          data-state={lastState}
        >
          <RunStateDot state={lastState} />
        </span>
      )}
    </button>
  )
}
