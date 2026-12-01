import { io } from 'socket.io-client';
import { getApiBaseUrl, getSessionToken } from './api';

/**
 * What the server says changed (KAN-27). Only IDs, and only the patient's
 * own: "queue.changed" means someone ahead in their doctor's line moved.
 * The screen asks the API again for the details.
 */
export interface LiveChange {
  type:
    | 'appointment.changed'
    | 'test.changed'
    | 'slots.changed'
    | 'notification.changed'
    | 'notifications.changed'
    | 'queue.changed';
  appointmentId?: string;
  testId?: string;
  clinicId?: string;
  notificationId?: string;
}

export interface LiveHandlers {
  /** Something about the patient's visit, or their place in line, may have changed. */
  onChange(change: LiveChange): void;
  /** The connection came back after dropping: anything may have changed meanwhile. */
  onReconnect(): void;
}

/**
 * Opens the live connection with the patient's session, through the gateway
 * like every request (`<gateway>/socket.io`). Long-polling only, so the
 * session goes in the Authorization header and never in a URL. Returns a
 * function that closes it.
 */
export function connectLive(handlers: LiveHandlers): () => void {
  const token = getSessionToken();
  if (!token) return () => {};
  const address = new URL(getApiBaseUrl());
  const socket = io(address.origin, {
    path: `${address.pathname.replace(/\/+$/, '')}/socket.io`,
    transports: ['polling'],
    extraHeaders: { Authorization: `Bearer ${token}` },
    reconnectionDelayMax: 10_000,
  });
  let dropped = false;
  socket.on('changed', (change: LiveChange) => handlers.onChange(change));
  socket.on('disconnect', () => {
    dropped = true;
  });
  socket.on('connect', () => {
    if (!dropped) return;
    dropped = false;
    handlers.onReconnect();
  });
  return () => {
    socket.off();
    socket.disconnect();
  };
}
