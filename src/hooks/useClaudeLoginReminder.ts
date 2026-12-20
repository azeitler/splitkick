import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { invoke, listen } from '@/lib/transport'
import { isNativeApp } from '@/lib/environment'
import { logger } from '@/lib/logger'
import { openBackendLoginModal } from '@/lib/cli-auth'
import { claudeLoginReminderText } from '@/lib/claude-logins'
import { notifyIfBackground } from '@/lib/session-notifications'
import { getActiveRemoteConnection } from '@/lib/remote-connections'
import { claudeCliQueryKeys, useClaudeLogins } from '@/services/claude-cli'
import { preferencesQueryKeys } from '@/services/preferences'
import type { ClaudeLogin, ClaudeLoginStage } from '@/types/claude-cli'
import type { AppPreferences } from '@/types/preferences'

const toastId = (accountId: string) => `claude-login-${accountId}`

/**
 * Reminds before a Claude login ends (#192). The backend decides what is due
 * and gives each reminder to one client only (`claim_claude_login_reminder`),
 * so it does not repeat on a restart or on a second client. The toast stays
 * until the user closes it or logs in, on whatever client that happens.
 */
export function useClaudeLoginReminder() {
  const queryClient = useQueryClient()
  const { data: logins } = useClaudeLogins()
  /** Stage of the reminder on screen, per account. */
  const shown = useRef(new Map<string, ClaudeLoginStage>())

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    void listen<ClaudeLogin[]>('claude-login:updated', event => {
      queryClient.setQueryData(claudeCliQueryKeys.logins(), event.payload)
    }).then(fn => {
      if (cancelled) fn()
      else unlisten = fn
    })
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [queryClient])

  useEffect(() => {
    if (!logins) return

    for (const [accountId, stage] of shown.current) {
      const login = logins.find(l => l.accountId === accountId)
      if (login?.stage === stage) continue
      toast.dismiss(toastId(accountId))
      shown.current.delete(accountId)
    }

    const remind = async (accountId: string) => {
      const login = await invoke<ClaudeLogin | null>(
        'claim_claude_login_reminder',
        { accountId }
      )
      if (!login?.due) return
      const { title, description } = claudeLoginReminderText(
        login,
        getActiveRemoteConnection()?.name ?? null
      )
      shown.current.set(accountId, login.due)
      const show = login.due === 'expired' ? toast.error : toast.warning
      show(title, {
        id: toastId(accountId),
        description,
        duration: Infinity,
        action: {
          label: login.due === 'expired' ? 'Log in' : 'Re-login',
          onClick: () => void openBackendLoginModal('claude', accountId),
        },
      })
      const prefs = queryClient.getQueryData<AppPreferences>(
        preferencesQueryKeys.preferences()
      )
      if (prefs?.desktop_notifications_enabled !== false) {
        notifyIfBackground(title, description)
      }
    }

    const due = logins.filter(login => login.due)
    if (due.length === 0) return
    const claim = () => {
      // A hidden browser tab must not take a reminder nobody sees. The desktop
      // app also sends a system notification.
      if (!isNativeApp() && document.visibilityState !== 'visible') return
      document.removeEventListener('visibilitychange', claim)
      for (const login of due) {
        remind(login.accountId).catch(error =>
          logger.warn('Claude login reminder failed', { error: String(error) })
        )
      }
    }
    document.addEventListener('visibilitychange', claim)
    claim()
    return () => document.removeEventListener('visibilitychange', claim)
  }, [logins, queryClient])
}
