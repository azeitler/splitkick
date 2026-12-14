import { useEffect } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { Loader2, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useConnection } from '@/lib/connection-state'
import { hostHasNewerRun } from '@/lib/missed-messages'
import { chatQueryKeys } from '@/services/chat'
import type { Session } from '@/types/chat'
import { ComposerNotice } from './ComposerNotice'
import { retryQuery } from './loading-state'

/** Time for the reconnect to start its own refresh. */
const RESTART_DELAY_MS = 500

interface MissingMessagesNoticeProps {
  session: Session
  /** Start of the session's last run in the session list of the host. */
  hostRunStartedAt: number | undefined
  error: unknown
}

/**
 * Above the composer while the connected client catches up with the host
 * (#182). The offline state is in `UnsentPrompts`, with the offline sign.
 */
export function MissingMessagesNotice({
  session,
  hostRunStartedAt,
  error,
}: MissingMessagesNoticeProps) {
  const queryClient = useQueryClient()
  const { openedAt } = useConnection()
  const sessionId = session.id
  const queryKey = chatQueryKeys.session(sessionId)
  const fetching = useIsFetching({ queryKey, exact: true }) > 0
  // An error from before the reconnect says nothing about this connection.
  const failed =
    !fetching &&
    error != null &&
    (queryClient.getQueryState(queryKey)?.errorUpdatedAt ?? 0) >= openedAt
  const certain = hostHasNewerRun(session, hostRunStartedAt)

  // A send cancels the refresh in flight (`useSendMessage`). Start it again,
  // or the missed messages would come only at the end of the new run.
  useEffect(() => {
    if (fetching || failed) return
    const timer = setTimeout(() => {
      void queryClient.refetchQueries({
        queryKey: chatQueryKeys.session(sessionId),
        exact: true,
      })
    }, RESTART_DELAY_MS)
    return () => clearTimeout(timer)
  }, [fetching, failed, queryClient, sessionId])

  return (
    <div className="mb-2 px-2 md:px-0">
      <ComposerNotice
        data-testid="missing-messages"
        data-phase={failed ? 'failed' : 'checking'}
      >
        {failed ? (
          <TriangleAlert className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
        ) : (
          <Loader2
            className="size-3.5 shrink-0 animate-spin text-amber-600 dark:text-amber-400"
            aria-hidden
          />
        )}
        <span>
          {certain
            ? `Newer messages are missing. ${failed ? 'They could not be loaded.' : 'Loading them'}`
            : failed
              ? 'Could not check for newer messages.'
              : 'Checking for newer messages'}
        </span>
        {failed && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="-my-0.5 ml-auto h-7"
            onClick={() => void retryQuery(queryClient, queryKey)}
          >
            Retry
          </Button>
        )}
      </ComposerNotice>
    </div>
  )
}
