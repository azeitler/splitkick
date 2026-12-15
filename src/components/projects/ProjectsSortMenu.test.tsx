import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@/test/test-utils'
import { useUIStore } from '@/store/ui-store'
import { ProjectsSortMenu, describeProjectsSort } from './ProjectsSortMenu'

const trigger = () => screen.getByTestId('projects-sort-trigger')
const sort = () => {
  const { projectsSort, projectsSortDirection } = useUIStore.getState()
  return [projectsSort, projectsSortDirection]
}

describe('ProjectsSortMenu (#186)', () => {
  beforeEach(() => {
    useUIStore.getState().setProjectsSort('manual', 'asc')
  })

  it('starts on manual, the drag order', () => {
    render(<ProjectsSortMenu />)
    expect(trigger()).toHaveAccessibleName('Sort projects')
  })

  it('picks a mode with its natural direction', async () => {
    const user = userEvent.setup()
    render(<ProjectsSortMenu />)

    await user.click(trigger())
    await user.click(
      await screen.findByRole('menuitemradio', { name: 'Last activity' })
    )
    expect(sort()).toEqual(['last_activity', 'desc'])
    expect(trigger()).toHaveAccessibleName(
      'Sort projects: Last activity, Newest first'
    )
  })

  it('flips the direction when the active mode is picked again', async () => {
    const user = userEvent.setup()
    useUIStore.getState().setProjectsSort('name', 'asc')
    render(<ProjectsSortMenu />)

    await user.click(trigger())
    await user.click(await screen.findByRole('menuitemradio', { name: 'Name' }))
    expect(sort()).toEqual(['name', 'desc'])
  })

  it('offers the direction only for a sort other than manual', async () => {
    const user = userEvent.setup()
    render(<ProjectsSortMenu />)
    await user.click(trigger())
    await screen.findByRole('menuitemradio', { name: 'Manual' })
    expect(screen.queryByRole('menuitemradio', { name: 'A → Z' })).toBeNull()
  })

  it('describes the active order', () => {
    expect(describeProjectsSort('name', 'desc')).toBe(
      'Sort projects: Name, Z → A'
    )
  })
})
