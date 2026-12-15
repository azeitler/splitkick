import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@/test/test-utils'
import type { Project } from '@/types/projects'
import { FolderStyleDialog } from './FolderStyleDialog'

const mutate = vi.fn()
vi.mock('@/services/projects', () => ({
  useSetFolderStyle: () => ({ mutate }),
}))

const folder: Project = {
  id: 'folder-1',
  name: 'Clients',
  path: '',
  default_branch: '',
  added_at: 0,
  order: 0,
  is_folder: true,
  icon: 'rocket',
}

describe('FolderStyleDialog (#186)', () => {
  beforeEach(() => mutate.mockClear())

  it('saves a color and keeps the icon', async () => {
    const user = userEvent.setup()
    render(<FolderStyleDialog folder={folder} open onOpenChange={vi.fn()} />)

    await user.click(screen.getByRole('radio', { name: 'Blue' }))
    expect(mutate).toHaveBeenCalledWith({
      folderId: 'folder-1',
      icon: 'rocket',
      color: '#3B82F6',
    })
  })

  it('clears the icon with None and keeps the color', async () => {
    const user = userEvent.setup()
    render(
      <FolderStyleDialog
        folder={{ ...folder, color: '#22C55E' }}
        open
        onOpenChange={vi.fn()}
      />
    )

    await user.click(await screen.findByRole('button', { name: 'Icon' }))
    await user.click(await screen.findByRole('button', { name: 'None' }))
    expect(mutate).toHaveBeenCalledWith({
      folderId: 'folder-1',
      icon: null,
      color: '#22C55E',
    })
  })
})
