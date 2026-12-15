import { describe, expect, it } from 'vitest'
import {
  pickerRows,
  toPrefill,
  type OnePasswordConnection,
  type OnePasswordConnectionItem,
} from '@/components/remote/OnePasswordConnectionPicker'

const ITEM: OnePasswordConnection = {
  name: 'Mac 1',
  urls: [{ label: 'Web Access', href: 'http://192.168.1.20:3456' }],
  token: 'tok',
}

describe('toPrefill (#189)', () => {
  it('fills group, color and icon from the item', () => {
    const instance = { color: '#3B82F6', group: 'Office', icon: 'building-2' }
    expect(
      toPrefill({ ...ITEM, instance }, 'http://192.168.1.20:3456')
    ).toEqual({
      name: 'Mac 1',
      url: 'http://192.168.1.20:3456',
      token: 'tok',
      instance,
      notice:
        'Filled in from 1Password. Check the values, then click Save & Connect.',
    })
  })

  it('an older item without a connect link gives no style', () => {
    expect(toPrefill(ITEM, 'http://h:1').instance).toBeNull()
    expect(
      toPrefill({ ...ITEM, instance: null }, 'http://h:1').instance
    ).toBeNull()
  })

  it('an item without a token says so', () => {
    const prefill = toPrefill({ ...ITEM, token: null }, 'http://h:1')
    expect(prefill.token).toBe('')
    expect(prefill.notice).toMatch(/has no access token/)
  })
})

describe('pickerRows (#190)', () => {
  const item = (
    id: string,
    account: string,
    vault: string,
    urls: string[]
  ): OnePasswordConnectionItem => ({
    id,
    title: `Splitkick – ${id}`,
    vault: `Vault ${vault}`,
    vaultId: `v${vault}`,
    account: `acc${account}`,
    accountName: `account-${account}.1password.com`,
    urls,
  })
  const saved = {
    id: 'remote-1',
    name: 'Box',
    url: 'https://box.tail1234.ts.net',
    token: 'tok',
  }

  it('marks an item whose URL is a saved connection, not by title', () => {
    const rows = pickerRows(
      [
        item('Box', 'A', '1', [
          'http://192.168.1.20:3456',
          'HTTPS://box.tail1234.ts.net:443/',
        ]),
        item('Other', 'A', '1', ['http://10.0.0.9:3456']),
        { id: 'x', title: 'Splitkick – Box', vault: null },
      ],
      [saved]
    )
    expect(rows.map(row => row.added?.id ?? null)).toEqual([
      'remote-1',
      null,
      null,
    ])
  })

  it('shows account and vault only when there is more than one', () => {
    const one = pickerRows(
      [item('a', 'A', '1', []), item('b', 'A', '1', [])],
      []
    )
    expect(one.map(row => row.location)).toEqual([null, null])
    const vaults = pickerRows(
      [item('a', 'A', '1', []), item('b', 'A', '2', [])],
      []
    )
    expect(vaults.map(row => row.location)).toEqual(['Vault 1', 'Vault 2'])
    const accounts = pickerRows(
      [item('a', 'A', '1', []), item('b', 'B', '2', [])],
      []
    )
    expect(accounts.map(row => row.location)).toEqual([
      'account-A.1password.com · Vault 1',
      'account-B.1password.com · Vault 2',
    ])
  })
})
