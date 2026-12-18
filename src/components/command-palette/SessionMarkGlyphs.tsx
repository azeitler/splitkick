import { AgentBadge } from '@/components/agents/AgentBadge'
import { PinGlyph } from '@/components/chat/PinGlyph'
import { StarGlyph } from '@/components/chat/StarGlyph'
import { useProjectsStore } from '@/store/projects-store'

/** The agent, star and pin marks of a session, as the sidebar rows show them. */
export function SessionMarkGlyphs({
  sessionId,
  sessionName,
  projectId,
}: {
  sessionId: string
  sessionName: string
  projectId: string
}) {
  const starred = useProjectsStore(state =>
    state.starredSessions.some(star => star.sessionId === sessionId)
  )
  const pinned = useProjectsStore(state =>
    (state.projectCanvasSettings[projectId]?.pinnedSessions ?? []).some(
      pin => pin.sessionId === sessionId
    )
  )

  return (
    // The palette dialog sizes every svg of a row to 20px; marks are smaller.
    <span className="flex shrink-0 items-center gap-1 empty:hidden [&_svg]:size-3!">
      <AgentBadge sessionId={sessionId} sessionName={sessionName} />
      {starred && <StarGlyph />}
      {pinned && <PinGlyph />}
    </span>
  )
}
