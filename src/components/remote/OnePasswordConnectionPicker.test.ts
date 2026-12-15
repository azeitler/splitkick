import { describe, expect, it } from 'vitest'
import {
  toPrefill,
  type OnePasswordConnection,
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
