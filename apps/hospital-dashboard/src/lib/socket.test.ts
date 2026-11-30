import { describe, expect, it, vi } from 'vitest'

// test-setup.ts replaces this module with a fake everywhere; test the real address helper.
const { liveAddress } = await vi.importActual<typeof import('./socket.ts')>('./socket.ts')

describe('liveAddress (KAN-27)', () => {
  it('sits next to the API on the same origin by default', () => {
    expect(liveAddress('/api', 'https://wasla.example')).toEqual({ url: 'https://wasla.example', path: '/api/socket.io' })
  })

  it('follows VITE_API_URL to another host', () => {
    expect(liveAddress('https://gw.example/', 'http://localhost:5173')).toEqual({ url: 'https://gw.example', path: '/socket.io' })
  })
})
