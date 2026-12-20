/**
 * Types for Claude CLI management
 */

/**
 * Status of the Claude CLI installation
 */
export interface ClaudeCliStatus {
  /** Whether Claude CLI is installed */
  installed: boolean
  /** Installed version (if any) */
  version: string | null
  /** Path to the CLI binary (if installed) */
  path: string | null
  /** Whether the CLI supports the `auth` subcommand (older CLIs lack it) */
  supports_auth_command: boolean
}

/**
 * Result of checking Claude CLI authentication status
 */
export interface ClaudeAuthStatus {
  /** Whether the CLI is authenticated (can execute queries) */
  authenticated: boolean
  /** Error message if authentication check failed */
  error: string | null
}

/**
 * Information about a Claude CLI release from GitHub
 */
export interface ReleaseInfo {
  /** Version string (e.g., "1.0.0") */
  version: string
  /** Git tag name (e.g., "v1.0.0") */
  tagName: string
  /** Publication date in ISO format */
  publishedAt: string
  /** Whether this is a prerelease */
  prerelease: boolean
}

/**
 * Progress event during CLI installation
 */
export interface InstallProgress {
  /** Current stage of installation */
  stage: 'starting' | 'downloading' | 'installing' | 'verifying' | 'complete'
  /** Progress message */
  message: string
  /** Percentage complete (0-100) */
  percent: number
}

export interface ClaudeUsageWindowSnapshot {
  usedPercent: number
  resetsAt: number | null
}

export interface ClaudeUsageLimitSnapshot {
  /** `weekly_all`, `weekly_scoped`, … */
  kind: string
  usedPercent: number
  /** `normal`, `warning` or `critical`. */
  severity: string | null
  resetsAt: number | null
  /** Model of a `weekly_scoped` limit, for example "Fable". */
  model: string | null
}

export interface ClaudeUsageSnapshot {
  planType: string | null
  /** Signed-in account email, when the backend exposes it. */
  accountEmail?: string | null
  session: ClaudeUsageWindowSnapshot | null
  weekly: ClaudeUsageWindowSnapshot | null
  sonnetWeekly: ClaudeUsageWindowSnapshot | null
  /**
   * The endpoint's `limits` list. `weekly_scoped` entries are model limits,
   * for example a Fable weekly limit. Missing from older backends.
   */
  limits?: ClaudeUsageLimitSnapshot[]
  extraUsageSpent: number | null
  extraUsageLimit: number | null
  fetchedAt: number
  /**
   * Stored figures while the Claude CLI renews the expired token of an
   * account that is not active (#134). Missing from older backends.
   */
  renewing?: boolean
  /**
   * Set when these are stored figures because the login failed: the token
   * expired and is not being renewed, or the usage API answered 401/403
   * (#171). Missing when the login works.
   */
  authError?: { kind: 'auth_failed'; message: string }
}

/** How close the end of a Claude login is (#192). */
export type ClaudeLoginStage = 'fiveDays' | 'oneDay' | 'expired'

/** One account's login. Times are unix seconds. */
export interface ClaudeLogin {
  accountId: string
  label: string
  active: boolean
  /** Address for `claude auth login --email`, when known. */
  email: string | null
  /**
   * Log in again before this time. Null when not known, or when the login can
   * end any day now.
   */
  endsAt: number | null
  /** The login ends at this time at the latest. Null when not known. */
  endsBy: number | null
  /** Null while the end is far away or not known. */
  stage: ClaudeLoginStage | null
  /** The reminder a client can claim now. */
  due: ClaudeLoginStage | null
  checkedAt: number
}
