import { afterEach, describe, expect, it, vi } from 'vitest'
import { PRODUCT_NAME } from '@/lib/build-info'
import {
  buildRemoteAuthUrl,
  checkRemoteVersionCompatibility,
  fetchRemoteServerInfo,
  parseInstanceStyle,
  formatJeanVersionLabel,
  formatRemoteServerLabel,
  isBlockingProbeError,
  isSsoProxyMessage,
  isSsoProxyResponse,
  probeRemoteConnectionVersion,
  resetRemoteVersionMismatchNotification,
  SSO_PROXY_ERROR,
  warnRemoteVersionMismatch,
} from './remote-version'

const toastWarning = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({
  toast: {
    warning: toastWarning,
  },
}))

vi.mock('./logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

describe('remote version helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetRemoteVersionMismatchNotification()
    toastWarning.mockClear()
  })

  it('builds auth URLs with optional tokens', () => {
    expect(buildRemoteAuthUrl('https://jean.example.com/', '')).toBe(
      'https://jean.example.com/api/auth'
    )
    expect(buildRemoteAuthUrl('https://jean.example.com', 'secret token')).toBe(
      'https://jean.example.com/api/auth?token=secret+token'
    )
  })

  it('formats version labels', () => {
    expect(formatJeanVersionLabel('0.1.69')).toBe('v0.1.69')
    expect(formatJeanVersionLabel('v0.1.69')).toBe('v0.1.69')
    expect(formatJeanVersionLabel(null)).toBe('version unknown')
  })

  it('treats equal versions as compatible', () => {
    expect(checkRemoteVersionCompatibility('0.1.69', '0.1.69')).toEqual({
      compatible: true,
      localVersion: '0.1.69',
      remoteVersion: '0.1.69',
    })
  })

  it('allows missing remote versions for older servers', () => {
    expect(checkRemoteVersionCompatibility(null, '0.1.69')).toEqual({
      compatible: true,
      localVersion: '0.1.69',
      remoteVersion: null,
    })
  })

  it('marks when the local app is older than the remote', () => {
    const result = checkRemoteVersionCompatibility('0.2.0', '0.1.69')
    expect(result.compatible).toBe(false)
    if (!result.compatible) {
      expect(result.message).toContain('Consider updating this app')
      expect(result.message).toContain('v0.1.69')
      expect(result.message).toContain('v0.2.0')
    }
  })

  it('marks when the local app is newer than the remote', () => {
    const result = checkRemoteVersionCompatibility('0.1.50', '0.1.69')
    expect(result.compatible).toBe(false)
    if (!result.compatible) {
      expect(result.message).toContain(
        `Consider updating the remote ${PRODUCT_NAME} server`
      )
    }
  })

  it('fetches remote server version from /api/auth', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        appVersion: '0.1.70',
        webBuildId: '0.1.70-abc',
      }),
    })

    await expect(
      fetchRemoteServerInfo('https://jean.example.com', 'secret', fetchImpl)
    ).resolves.toEqual({
      ok: true,
      appVersion: '0.1.70',
      serverVersion: null,
      webBuildId: '0.1.70-abc',
      instanceName: null,
      instance: null,
    })

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://jean.example.com/api/auth?token=secret',
      expect.objectContaining({ signal: expect.anything() })
    )
  })

  it('reads the Instance Name the server reports', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, instanceName: '  Mac 1 ' }),
    })

    const info = await fetchRemoteServerInfo(
      'https://jean.example.com',
      'secret',
      fetchImpl
    )

    expect(info.instanceName).toBe('Mac 1')
  })

  it('reads the headless server release next to the app version', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        appVersion: '1.5.16',
        serverVersion: '1.0.0-pre.1',
        webBuildId: '1.5.16-abc',
      }),
    })

    const info = await fetchRemoteServerInfo(
      'https://jean.example.com',
      'secret',
      fetchImpl
    )

    expect(info.serverVersion).toBe('1.0.0-pre.1')
    expect(formatRemoteServerLabel(info)).toBe(
      'server v1.0.0-pre.1 (app v1.5.16)'
    )
  })

  it('names a server in the app version once', () => {
    expect(
      formatRemoteServerLabel({ appVersion: '1.8.0', serverVersion: '1.8.0' })
    ).toBe('server v1.8.0')
  })

  it('does not warn for a pre-release server built from the same app', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        appVersion: '1.5.16',
        serverVersion: '1.0.0-pre.1',
      }),
    })

    const result = await probeRemoteConnectionVersion(
      { url: 'https://jean.example.com', token: 'secret' },
      { fetchImpl, localVersion: '1.5.16' }
    )

    expect(result.warning).toBeNull()
    expect(result.check.compatible).toBe(true)
  })

  it('labels a desktop host by its app version only', () => {
    expect(
      formatRemoteServerLabel({ appVersion: '1.5.16', serverVersion: null })
    ).toBe('v1.5.16')
  })

  it('maps 401 responses to a clear token error', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
    })

    await expect(
      fetchRemoteServerInfo('https://jean.example.com', 'bad', fetchImpl)
    ).rejects.toThrow('Invalid access token')
  })

  it('probes without blocking on version mismatch', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, appVersion: '0.1.70' }),
    })

    await expect(
      probeRemoteConnectionVersion(
        { url: 'https://jean.example.com', token: 'secret' },
        { fetchImpl, localVersion: '0.1.69' }
      )
    ).resolves.toMatchObject({
      appVersion: '0.1.70',
      warning: expect.stringContaining('Consider updating'),
    })
  })

  it('shows a deduped toast warning on mismatch', () => {
    expect(warnRemoteVersionMismatch('9.9.9', '0.1.69')).toBe(true)
    expect(toastWarning).toHaveBeenCalledWith(
      'Server version mismatch',
      expect.objectContaining({
        description: expect.stringContaining('v9.9.9'),
      })
    )

    expect(warnRemoteVersionMismatch('9.9.9', '0.1.69')).toBe(true)
    expect(toastWarning).toHaveBeenCalledTimes(1)
  })
})

describe('SSO login proxy detection (issue #15)', () => {
  const authUrl = 'https://jean.example.com/api/auth?token=secret'
  const headers = (contentType: string | null) => ({
    get: (name: string) =>
      name.toLowerCase() === 'content-type' ? contentType : null,
  })

  it('flags an HTML sign-in page returned with 200', () => {
    expect(
      isSsoProxyResponse(
        { status: 200, headers: headers('text/html; charset=utf-8') },
        authUrl
      )
    ).toBe(true)
  })

  it('flags a redirect to a different origin', () => {
    expect(
      isSsoProxyResponse(
        {
          status: 200,
          redirected: true,
          url: 'https://team.cloudflareaccess.com/cdn-cgi/access/login',
          headers: headers('application/json'),
        },
        authUrl
      )
    ).toBe(true)
  })

  it('accepts JSON from Jean itself, including its 401', () => {
    expect(
      isSsoProxyResponse(
        { status: 200, headers: headers('application/json') },
        authUrl
      )
    ).toBe(false)
    expect(
      isSsoProxyResponse(
        { status: 401, headers: headers('application/json') },
        authUrl
      )
    ).toBe(false)
  })

  it('does not flag an http to https redirect on the same host', () => {
    expect(
      isSsoProxyResponse(
        {
          status: 200,
          redirected: true,
          url: 'https://jean.example.com:8080/api/auth',
          headers: headers('application/json'),
        },
        'http://jean.example.com:8080/api/auth?token=secret'
      )
    ).toBe(false)
  })

  it('does not flag a same-origin redirect', () => {
    expect(
      isSsoProxyResponse(
        {
          status: 200,
          redirected: true,
          url: 'https://jean.example.com/api/auth',
          headers: headers('application/json'),
        },
        authUrl
      )
    ).toBe(false)
  })

  it('leaves 5xx and a missing content type to the status handler', () => {
    expect(
      isSsoProxyResponse(
        { status: 502, headers: headers('text/html') },
        authUrl
      )
    ).toBe(false)
    expect(
      isSsoProxyResponse({ status: 200, headers: headers(null) }, authUrl)
    ).toBe(false)
    expect(isSsoProxyResponse({ status: 200 }, authUrl)).toBe(false)
  })

  it('reports the proxy instead of a raw JSON parse error', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      redirected: true,
      url: 'https://team.cloudflareaccess.com/cdn-cgi/access/login',
      headers: headers('text/html'),
      json: async () => {
        throw new SyntaxError("Unexpected token '<'")
      },
    })

    await expect(
      fetchRemoteServerInfo('https://jean.example.com', 'secret', fetchImpl)
    ).rejects.toThrow(SSO_PROXY_ERROR)
  })

  it('blocks saving on proxy and token errors, but not on an offline server', () => {
    expect(isBlockingProbeError(new Error(SSO_PROXY_ERROR))).toBe(true)
    expect(
      isBlockingProbeError(
        new Error(`Invalid access token for this ${PRODUCT_NAME} server.`)
      )
    ).toBe(true)
    expect(
      isBlockingProbeError(
        new Error(`Timed out reaching the ${PRODUCT_NAME} server.`)
      )
    ).toBe(false)
    expect(isBlockingProbeError('not an error')).toBe(false)
  })

  it('recognises its own message', () => {
    expect(isSsoProxyMessage(SSO_PROXY_ERROR)).toBe(true)
    expect(isSsoProxyMessage('Connection lost.')).toBe(false)
    expect(isSsoProxyMessage(null)).toBe(false)
  })
})

describe('parseInstanceStyle', () => {
  it('keeps valid color, group and icon, drops the rest', () => {
    expect(
      parseInstanceStyle({
        color: '#3b82f6',
        group: ' Office ',
        icon: 'building-2',
      })
    ).toEqual({ color: '#3B82F6', group: 'Office', icon: 'building-2' })
    expect(
      parseInstanceStyle({ color: 'blue', group: '', icon: 'Bad Icon' })
    ).toEqual({ color: null, group: null, icon: null })
    expect(parseInstanceStyle(undefined)).toBeNull()
  })
})
