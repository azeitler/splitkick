// Command system exports
export * from './registry'
export * from '../../hooks/use-command-context'
import { appearanceCommands } from './appearance-commands'
import { notificationCommands } from './notification-commands'
import { projectCommands } from './project-commands'
import { githubCommands } from './github-commands'
import { maintenanceCommands } from './maintenance-commands'
import { windowCommands } from './window-commands'
import { graphCommands } from './graph-commands'
import { reportCommands } from './report-commands'
import { registerCommands } from './registry'

/**
 * Initialize the command system by registering all commands.
 * This should be called once during app initialization.
 */
export function initializeCommandSystem(): void {
  registerCommands(appearanceCommands)
  registerCommands(notificationCommands)
  registerCommands(projectCommands)
  registerCommands(githubCommands)
  registerCommands(maintenanceCommands)
  registerCommands(windowCommands)
  registerCommands(graphCommands)
  registerCommands(reportCommands)
}

export {
  appearanceCommands,
  notificationCommands,
  projectCommands,
  githubCommands,
  maintenanceCommands,
  windowCommands,
  graphCommands,
  reportCommands,
}
