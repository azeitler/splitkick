import { lazy, Suspense } from 'react'
import { Lock, Pencil, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  INSTANCE_COLORS,
  InstanceColorSwatches,
} from '@/components/preferences/panes/InstanceColorSwatches'
import { ServerTile, type ServerStatus } from '@/components/servers/ServerTile'
import type { RemoteInstanceStyle } from '@/lib/remote-version'

// Lazy: both import every Lucide icon (the picker also the Lucide tags).
const ServerIconGlyph = lazy(
  () => import('@/components/servers/server-icon-glyph')
)
// Lazy: the picker imports every Lucide icon and the Lucide tags.
const InstanceIconPicker = lazy(
  () => import('@/components/preferences/panes/InstanceIconPicker')
)

/** Where the server's style in the form comes from. */
export type ServerStyleSource =
  | 'server'
  | 'link'
  | 'onepassword'
  | 'remembered'
  | null

const SOURCE_TEXT: Record<Exclude<ServerStyleSource, null>, string> = {
  server: 'From the server.',
  link: 'From the connect link, until the server answers.',
  onepassword: 'From the 1Password item, until the server answers.',
  remembered: 'As the server reported last.',
}

const NO_STYLE: RemoteInstanceStyle = { color: null, group: null, icon: null }
const GROUP_MAX_LENGTH = 40

function colorLabel(hex: string | null): string {
  if (!hex) return 'None'
  return (
    INSTANCE_COLORS.find(color => color.hex === hex.toUpperCase())?.name ?? hex
  )
}

/**
 * Group, color and icon of a server in the add/edit form (#187).
 *
 * Locked (`override` null): shows the server's values, which keep following
 * the server. Edit: the user's values, saved on the connection as a local
 * override. Reset goes back to the server's values.
 */
export function ConnectionStyleFields({
  name,
  serverStyle,
  source,
  status,
  override,
  onChange,
  disabled = false,
}: {
  name: string
  serverStyle: RemoteInstanceStyle | null
  source: ServerStyleSource
  status: ServerStatus
  override: RemoteInstanceStyle | null
  onChange: (override: RemoteInstanceStyle | null) => void
  disabled?: boolean
}) {
  const locked = override === null
  const shown = override ?? serverStyle ?? NO_STYLE
  const patch = (next: Partial<RemoteInstanceStyle>) =>
    onChange({ ...shown, ...next })

  return (
    <div
      className="space-y-3 rounded-md border p-3"
      data-testid="connection-style"
      data-locked={locked}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Group, color and icon</p>
          <p
            className="text-xs text-muted-foreground"
            data-testid="connection-style-source"
          >
            {locked
              ? `${source ? SOURCE_TEXT[source] : 'Not known until the server answers.'} Follows changes on the server.`
              : 'Your values, saved on this machine only. They win over the server’s values.'}
          </p>
        </div>
        {locked ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => onChange({ ...(serverStyle ?? NO_STYLE) })}
            data-testid="connection-style-edit"
          >
            <Pencil className="mr-1.5 size-3.5" />
            Edit
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => onChange(null)}
            data-testid="connection-style-reset"
          >
            <RotateCcw className="mr-1.5 size-3.5" />
            Reset to server
          </Button>
        )}
      </div>

      <div className="flex items-center gap-3">
        <ServerTile
          name={name || 'Server'}
          color={shown.color}
          icon={shown.icon}
          status={status}
          className="[&>span:last-child]:ring-background"
        />
        {locked && (
          <dl
            className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
            data-testid="connection-style-summary"
          >
            <div className="flex items-center gap-1.5">
              <dt className="text-muted-foreground">Group</dt>
              <dd data-testid="connection-style-group">
                {shown.group ?? 'None'}
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="text-muted-foreground">Color</dt>
              <dd
                data-testid="connection-style-color"
                className="flex items-center gap-1"
              >
                {shown.color && (
                  <span
                    className="size-3 rounded-full"
                    style={{ backgroundColor: shown.color }}
                    aria-hidden="true"
                  />
                )}
                {colorLabel(shown.color)}
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="text-muted-foreground">Icon</dt>
              <dd
                data-testid="connection-style-icon"
                data-icon={shown.icon ?? ''}
                title={shown.icon ?? undefined}
                className="flex items-center"
              >
                {shown.icon ? (
                  <Suspense fallback={null}>
                    <ServerIconGlyph
                      name={shown.icon}
                      fallback={shown.icon}
                      className="size-4"
                      aria-label={shown.icon}
                    />
                  </Suspense>
                ) : (
                  'None'
                )}
              </dd>
            </div>
          </dl>
        )}
        {locked && <Lock className="ml-auto size-3.5 text-muted-foreground" />}
      </div>

      {!locked && (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="remote-style-group">Group</Label>
            <Input
              id="remote-style-group"
              value={shown.group ?? ''}
              maxLength={GROUP_MAX_LENGTH}
              onChange={event => patch({ group: event.target.value || null })}
              placeholder="for example Home, Office, Servers"
              disabled={disabled}
            />
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Color</p>
            <InstanceColorSwatches
              value={shown.color}
              onSave={color => patch({ color })}
            />
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Icon</p>
            <Suspense
              fallback={
                <div className="h-9 w-64 rounded-md border border-input" />
              }
            >
              <InstanceIconPicker
                value={shown.icon}
                color={shown.color}
                onSave={icon => patch({ icon })}
              />
            </Suspense>
          </div>
        </div>
      )}
    </div>
  )
}
