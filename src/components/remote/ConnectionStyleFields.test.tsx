import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { RemoteInstanceStyle } from '@/lib/remote-version'
import { ConnectionStyleFields } from './ConnectionStyleFields'

const SERVER = { color: '#3B82F6', group: 'Office', icon: 'server' }

function Harness({ source }: { source: 'server' | 'link' }) {
  const [override, setOverride] = useState<RemoteInstanceStyle | null>(null)
  return (
    <TooltipProvider>
      <ConnectionStyleFields
        name="Build box"
        serverStyle={SERVER}
        source={source}
        status="ok"
        override={override}
        onChange={setOverride}
      />
      <output data-testid="override">{JSON.stringify(override)}</output>
    </TooltipProvider>
  )
}

describe('ConnectionStyleFields (#187)', () => {
  it('shows the server values locked, with where they come from', () => {
    render(<Harness source="link" />)
    expect(screen.getByTestId('connection-style')).toHaveAttribute(
      'data-locked',
      'true'
    )
    expect(screen.getByTestId('connection-style-group')).toHaveTextContent(
      'Office'
    )
    expect(screen.getByTestId('connection-style-color')).toHaveTextContent(
      'Blue'
    )
    // The icon itself, not its name.
    const icon = screen.getByTestId('connection-style-icon')
    expect(icon).toHaveAttribute('data-icon', 'server')
    expect(icon).not.toHaveTextContent('server')
    expect(screen.getByTestId('connection-style-source')).toHaveTextContent(
      'From the connect link'
    )
    expect(screen.queryByLabelText('Group')).toBeNull()
  })

  it('Edit starts from the server values; changes go into the override; reset locks again', () => {
    render(<Harness source="server" />)
    fireEvent.click(screen.getByTestId('connection-style-edit'))
    expect(
      JSON.parse(screen.getByTestId('override').textContent ?? 'null')
    ).toEqual(SERVER)

    fireEvent.change(screen.getByLabelText('Group'), {
      target: { value: 'Home' },
    })
    fireEvent.click(screen.getByRole('radio', { name: 'Green' }))
    expect(
      JSON.parse(screen.getByTestId('override').textContent ?? 'null')
    ).toEqual({
      color: '#22C55E',
      group: 'Home',
      icon: 'server',
    })

    fireEvent.click(screen.getByTestId('connection-style-reset'))
    expect(screen.getByTestId('override')).toHaveTextContent('null')
    expect(screen.getByTestId('connection-style-group')).toHaveTextContent(
      'Office'
    )
  })
})
