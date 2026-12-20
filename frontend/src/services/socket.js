import { io } from 'socket.io-client';
import { getAuthToken } from './api';

// Use explicit Socket.IO signaling URL in production (Vercel -> Render), or local port 3001 in dev
const ENV_SOCKET_URL = (
  import.meta.env.VITE_SOCKET_URL ||
  import.meta.env.VITE_SIGNALING_URL ||
  ''
)
  .trim()
  .replace(/\/+$/, '');

const SERVER_URL =
  ENV_SOCKET_URL ||
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
    ? 'http://localhost:3001'
    : window.location.origin);

let socket = null;

export function getSocket() {
  if (!socket) {
    socket = io(SERVER_URL, {
      autoConnect: true,
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
      auth: (cb) => {
        try {
          cb({ token: getAuthToken() || '' });
        } catch {
          cb({ token: '' });
        }
      }
    });

    socket.on('connect', () => {
      console.log('[Socket] Connected with ID:', socket.id);
    });

    socket.on('connect_error', (err) => {
      console.warn('[Socket] Connection error:', err.message);
    });
  }
  return socket;
}

export function disconnectSocket() {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
}

export function refreshSocketAuth() {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
  return getSocket();
}
