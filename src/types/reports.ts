/** Reports (#176): global, versioned outputs outside sessions. Field names
 *  match the Rust structs in `jean-core/src/reports/mod.rs` (snake_case). */

export type ReportKind =
  | 'markdown'
  | 'html'
  | 'pdf'
  | 'image'
  | 'video'
  | 'folder'
  | 'url'

export interface ReportFile {
  /** Relative, `/`-separated */
  name: string
  size: number
  sha256: string
}

export interface ReportVersion {
  version: number
  files: ReportFile[]
  /** The link of a `url` report */
  url?: string
  /** What changed against the previous version */
  change?: string
  /** The session that wrote this version */
  session_id?: string
  /** Unix timestamp in milliseconds */
  created_at: number
}

/** A source session; `alive: false` = the session was deleted. */
export interface ReportSource {
  session_id: string
  name: string | null
  worktree_id: string | null
  project_id: string | null
  alive: boolean
}

export interface Report {
  id: string
  title: string
  kind: ReportKind
  project_id?: string
  source_sessions: string[]
  tags: string[]
  note?: string
  /** Unix timestamps in milliseconds */
  created_at: number
  updated_at: number
  unread: boolean
  /** Oldest first */
  versions: ReportVersion[]
  /** Absolute folder of the report */
  dir: string
  /** Absolute folder of its versions (`<dir>/versions`) */
  versions_dir: string
  /** Filled by `get_report` only */
  sources?: ReportSource[]
}
