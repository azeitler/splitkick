import { FileChartColumn } from 'lucide-react'
import { useUIStore } from '@/store/ui-store'
import type { AppCommand } from './types'

/** Reports (#176). Single reports are a group of the palette itself. */
export const reportCommands: AppCommand[] = [
  {
    id: 'reports.open-tab',
    label: 'Open Reports',
    description: 'Show the Reports tab: saved, versioned results',
    icon: FileChartColumn,
    group: 'window',
    keywords: ['report', 'reports', 'results', 'outputs', 'versions'],
    execute: () => {
      const ui = useUIStore.getState()
      ui.setSidebarTab('reports')
      if (!ui.leftSidebarVisible) ui.setLeftSidebarVisible(true)
    },
  },
]
