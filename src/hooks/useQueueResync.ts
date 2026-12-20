import { useEffect } from 'react'
import { useBackendOffline } from '@/lib/backend-online'
import { resyncMessageQueues } from '@/lib/queue-resync'

/**
 * Each time the backend is reachable again, read the message queues from it:
 * the `queue:updated` events sent while it was out of reach are lost (#193).
 */
export function useQueueResync() {
  const offline = useBackendOffline()
  useEffect(() => {
    if (!offline) void resyncMessageQueues()
  }, [offline])
}
