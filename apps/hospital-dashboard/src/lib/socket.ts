import { io } from 'socket.io-client'
import { API_BASE_URL, session } from './api.ts'

/**
 * What the server says changed (KAN-27). Only IDs: the screen asks the API
 * again, which decides what this user may see.
 */
export interface LiveChange {
  type: 'appointment.changed' | 'test.changed' | 'slots.changed' | 'queue.changed'
  appointmentId?: string
  testId?: string
  clinicId?: string
}

export interface LiveHandlers {
  /** Something on a screen may be out of date. */
  onChange(change: LiveChange): void
  /** The connection came back after dropping: anything may have changed meanwhile. */
  onReconnect(): void
}

/** The gateway's Socket.IO address, next to the API (`/api/socket.io` by default). */
export function liveAddress(base = API_BASE_URL, origin = window.location.origin): { url: string; path: string } {
  const address = new URL(base, origin)
  return { url: address.origin, path: `${address.pathname.replace(/\/+$/, '')}/socket.io` }
}

/**
 * Opens the live connection with this tab's session, through the gateway like
 * every request. Long-polling only: it can carry the Authorization header,
 * which a browser WebSocket can't, so the token never goes in a URL.
 * Returns a function that closes it.
 */
export function connectLive(handlers: LiveHandlers): () => void {
  const token = session.token
  if (!token) return () => {}
  const { url, path } = liveAddress()
  const socket = io(url, {
    path,
    transports: ['polling'],
    extraHeaders: { Authorization: `Bearer ${token}` },
    reconnectionDelayMax: 10_000,
  })
  let dropped = false
  socket.on('changed', (change: LiveChange) => handlers.onChange(change))
  socket.on('disconnect', () => {
    dropped = true
  })
  socket.on('connect', () => {
    if (!dropped) return
    dropped = false
    handlers.onReconnect()
  })
  return () => {
    socket.off()
    socket.disconnect()
  }
}
