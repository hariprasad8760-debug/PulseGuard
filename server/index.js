const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

// Serve static frontend build if available
const clientDistPath = path.join(__dirname, '../client/dist');
app.use(express.static(clientDistPath));

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 3001;
const MAX_ROOM_PARTICIPANTS = 5;
const AUTH_API_URL = process.env.AUTH_API_URL || 'http://127.0.0.1:8000';

/**
 * Validates an authentication session token against Python FastAPI (/api/auth/verify).
 * Rejects missing, guest, invalid, or expired tokens without bypassing backend auth.
 */
async function verifyAuthToken(rawToken) {
  const cleaned = typeof rawToken === 'string'
    ? rawToken.replace(/^Bearer\s+/i, '').trim()
    : '';

  if (!cleaned || cleaned.startsWith('pg_guest_')) {
    return {
      ok: false,
      statusCode: 401,
      error: 'auth_required',
      message: 'Authentication required. Please log in with a valid PulseGuard AI account.'
    };
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(`${AUTH_API_URL}/api/auth/verify`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cleaned}`,
        Accept: 'application/json'
      },
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (res.ok) {
      const data = await res.json();
      if (data && data.authenticated && data.user) {
        return {
          ok: true,
          token: cleaned,
          user: data.user,
          expiresAt: data.expires_at
        };
      }
    }

    const errBody = await res.json().catch(() => ({}));
    const detail = errBody?.detail || 'Invalid or expired session. Please log in again.';
    const isExpired = detail.toLowerCase().includes('expired');
    return {
      ok: false,
      statusCode: 401,
      error: isExpired ? 'session_expired' : 'auth_required',
      message: detail
    };
  } catch (err) {
    console.warn('[Auth Verify Warning]', err?.message || err);
    return {
      ok: false,
      statusCode: 503,
      error: 'auth_unavailable',
      message: 'Authentication service is temporarily unavailable.'
    };
  }
}

function extractRestToken(req) {
  return (
    req.headers['authorization'] ||
    req.headers['x-auth-token'] ||
    req.query?.token ||
    req.body?.token ||
    ''
  );
}

async function requireAuthenticatedRest(req, res, next) {
  const authRes = await verifyAuthToken(extractRestToken(req));
  if (!authRes.ok) {
    return res.status(authRes.statusCode || 401).json({
      success: false,
      error: authRes.error,
      message: authRes.message
    });
  }
  req.authUser = authRes.user;
  req.authToken = authRes.token;
  next();
}

// In-memory room store: roomCode -> RoomData
// RoomData: {
//   code: string,
//   hostId: string,
//   participants: Map<string, { socketId: string, name: string, isHost: boolean }>,
//   createdAt: number
// }
const rooms = new Map();

// Helper to generate unique room code (e.g. PG-7K4X92)
function generateRoomCode() {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // Exclude ambiguous chars like 0, O, 1, I
  let code = '';
  do {
    let randomPart = '';
    for (let i = 0; i < 6; i++) {
      randomPart += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    code = `PG-${randomPart}`;
  } while (rooms.has(code));
  return code;
}

// REST endpoints
app.get('/health', (req, res) => {
  res.json({ status: 'ok', activeRooms: rooms.size, maxParticipants: MAX_ROOM_PARTICIPANTS, timestamp: Date.now() });
});

app.get('/api/room/:code', requireAuthenticatedRest, (req, res) => {
  const code = req.params.code.toUpperCase().trim();
  const room = rooms.get(code);
  if (!room) {
    return res.status(404).json({ exists: false, message: 'Invalid room code. Please check and try again.' });
  }
  const participantCount = room.participants.size;
  if (participantCount >= MAX_ROOM_PARTICIPANTS) {
    return res.status(400).json({ 
      exists: true, 
      full: true, 
      message: `This room is already full (maximum ${MAX_ROOM_PARTICIPANTS} participants).`,
      count: participantCount,
      max: MAX_ROOM_PARTICIPANTS
    });
  }
  return res.json({ 
    exists: true, 
    full: false, 
    count: participantCount, 
    max: MAX_ROOM_PARTICIPANTS 
  });
});

app.post('/api/room/create', requireAuthenticatedRest, (req, res) => {
  const roomCode = generateRoomCode();
  const cleanName = (req.body?.userName || req.authUser?.name || 'Host').trim();
  const maxLimit = Math.min(5, Math.max(1, parseInt(req.body?.maxParticipants, 10) || 5));
  return res.status(200).json({
    success: true,
    roomCode,
    userName: cleanName,
    maxParticipants: maxLimit,
    authenticatedUser: req.authUser
  });
});

app.post('/api/room/join', requireAuthenticatedRest, (req, res) => {
  const code = (req.body?.roomCode || '').toUpperCase().trim();
  const room = rooms.get(code);
  if (!room) {
    return res.status(404).json({
      success: false,
      error: 'invalid_code',
      message: 'Invalid room code. Please check and try again.'
    });
  }
  return res.status(200).json({
    success: true,
    roomCode: code,
    maxParticipants: room.maxParticipants || MAX_ROOM_PARTICIPANTS,
    authenticatedUser: req.authUser
  });
});

// Socket.IO signaling handlers
io.on('connection', (socket) => {
  console.log(`[Socket Connected] ID: ${socket.id}`);

  // Create room (Protected: requires valid non-expired auth token)
  socket.on('create-room', async (payload, callback) => {
    try {
      const { userName, maxParticipants, token: payloadToken } = payload || {};
      const authRes = await verifyAuthToken(payloadToken || socket.handshake?.auth?.token);
      if (!authRes.ok) {
        if (typeof callback === 'function') {
          return callback({
            success: false,
            statusCode: authRes.statusCode,
            error: authRes.error,
            message: authRes.message
          });
        }
        return;
      }

      const roomCode = generateRoomCode();
      const cleanName = (userName || authRes.user?.name || 'Host').trim();
      const maxLimit = Math.min(5, Math.max(1, parseInt(maxParticipants, 10) || 5));

      const newRoom = {
        code: roomCode,
        hostId: socket.id,
        participants: new Map(),
        riskStates: new Map(),
        screenShares: new Map(),
        selectedScreenAnalysis: null,
        maxParticipants: maxLimit,
        createdAt: Date.now()
      };

      const hostUser = {
        socketId: socket.id,
        name: cleanName,
        email: authRes.user?.email,
        isHost: true
      };

      newRoom.participants.set(socket.id, hostUser);
      rooms.set(roomCode, newRoom);

      socket.join(roomCode);
      socket.data.roomCode = roomCode;
      socket.data.userName = cleanName;
      socket.data.authEmail = authRes.user?.email;
      socket.data.isHost = true;

      console.log(`[Room Created] Code: ${roomCode} by Host: ${cleanName} (${socket.id}). Selected Capacity: ${maxLimit}`);

      if (typeof callback === 'function') {
        callback({
          success: true,
          roomCode,
          userName: cleanName,
          isHost: true,
          existingPeers: [],
          maxParticipants: maxLimit
        });
      }
    } catch (err) {
      console.error('[Create Room Error]', err);
      if (typeof callback === 'function') {
        callback({ success: false, error: 'server_error', message: 'Failed to create room.' });
      }
    }
  });

  // Join room (Protected: requires valid non-expired auth token)
  socket.on('join-room', async (payload, callback) => {
    try {
      const { roomCode, userName, token: payloadToken } = payload || {};
      const authRes = await verifyAuthToken(payloadToken || socket.handshake?.auth?.token);
      if (!authRes.ok) {
        if (typeof callback === 'function') {
          return callback({
            success: false,
            statusCode: authRes.statusCode,
            error: authRes.error,
            message: authRes.message
          });
        }
        return;
      }

      const formattedCode = (roomCode || '').toUpperCase().trim();
      const cleanName = (userName || authRes.user?.name || 'Participant').trim();
      const room = rooms.get(formattedCode);

      if (!room) {
        if (typeof callback === 'function') {
          return callback({
            success: false,
            error: 'invalid_code',
            message: 'Invalid room code. Please check and try again.'
          });
        }
        return;
      }

      // Check if room is already full
      const maxLimit = room.maxParticipants || MAX_ROOM_PARTICIPANTS;
      const currentCount = room.participants.size;
      const isAlreadyInRoom = room.participants.has(socket.id);

      if (!isAlreadyInRoom && currentCount >= maxLimit) {
        if (typeof callback === 'function') {
          return callback({
            success: false,
            error: 'room_full',
            message: `This room is already full (maximum ${maxLimit} participants).`
          });
        }
        return;
      }

      // If user is already registered in this room
      if (isAlreadyInRoom) {
        const existingPeers = Array.from(room.participants.values())
          .filter(p => p.socketId !== socket.id)
          .map(p => ({ peerId: p.socketId, peerName: p.name, isHost: p.isHost }));

        return callback({
          success: true,
          roomCode: formattedCode,
          userName: cleanName,
          isHost: room.participants.get(socket.id).isHost,
          existingPeers,
          maxParticipants: maxLimit
        });
      }

      // Collect existing peers before adding this participant
      const existingPeers = Array.from(room.participants.values())
        .map(p => ({ peerId: p.socketId, peerName: p.name, isHost: p.isHost }));

      // Register new participant
      const newParticipant = {
        socketId: socket.id,
        name: cleanName,
        isHost: false
      };

      room.participants.set(socket.id, newParticipant);
      socket.join(formattedCode);
      socket.data.roomCode = formattedCode;
      socket.data.userName = cleanName;
      socket.data.isHost = false;

      console.log(`[Participant Joined] Code: ${formattedCode} - ${cleanName} (${socket.id}). Total: ${room.participants.size}/${maxLimit}`);

      // Notify all existing peers in the room that a new participant has joined
      socket.to(formattedCode).emit('user-joined', {
        peerId: socket.id,
        peerName: cleanName,
        isHost: false,
        totalParticipants: room.participants.size
      });

      if (typeof callback === 'function') {
        callback({
          success: true,
          roomCode: formattedCode,
          userName: cleanName,
          isHost: false,
          existingPeers,
          maxParticipants: maxLimit
        });
      }
    } catch (err) {
      console.error('[Join Room Error]', err);
      if (typeof callback === 'function') {
        callback({ success: false, error: 'server_error', message: 'Failed to join room.' });
      }
    }
  });

  // WebRTC Signaling: Offer (supports targeted peer in mesh or broadcast)
  socket.on('offer', ({ roomCode, targetId, offer }) => {
    if (targetId) {
      io.to(targetId).emit('offer', {
        offer,
        senderId: socket.id,
        senderName: socket.data.userName
      });
    } else if (roomCode) {
      socket.to(roomCode).emit('offer', {
        offer,
        senderId: socket.id,
        senderName: socket.data.userName
      });
    }
  });

  // WebRTC Signaling: Answer
  socket.on('answer', ({ roomCode, targetId, answer }) => {
    if (targetId) {
      io.to(targetId).emit('answer', {
        answer,
        senderId: socket.id,
        senderName: socket.data.userName
      });
    } else if (roomCode) {
      socket.to(roomCode).emit('answer', {
        answer,
        senderId: socket.id,
        senderName: socket.data.userName
      });
    }
  });

  // WebRTC Signaling: ICE Candidate
  socket.on('ice-candidate', ({ roomCode, targetId, candidate }) => {
    if (targetId) {
      io.to(targetId).emit('ice-candidate', {
        candidate,
        senderId: socket.id
      });
    } else if (roomCode) {
      socket.to(roomCode).emit('ice-candidate', {
        candidate,
        senderId: socket.id
      });
    }
  });

  // Live Step 6 Risk Assessment broadcast & non-disruptive notifications (Candidate & Interviewer)
  socket.on('risk-assessment-update', ({ roomCode, assessment }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code) || !assessment) return;

    const room = rooms.get(code);
    const entry = {
      peerId: socket.id,
      participantName: socket.data.userName || assessment.participant_name || 'Participant',
      isHost: Boolean(socket.data.isHost),
      assessment,
      updatedAt: Date.now()
    };
    if (!room.riskStates) {
      room.riskStates = new Map();
    }
    room.riskStates.set(socket.id, entry);

    // Relay update to all other participants in room (e.g. Interviewer <-> Candidate)
    socket.to(code).emit('risk-assessment-updated', entry);
  });

  socket.on('request-risk-state', ({ roomCode }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code)) return;
    const room = rooms.get(code);
    if (!room.riskStates) return;
    socket.emit('room-risk-snapshot', Array.from(room.riskStates.values()));
  });

  // Live Screen Sharing & Authoritative Screen Analysis Source Selection
  socket.on('screen-share-started', ({ roomCode, source }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code) || !source || !source.sourceId) return;
    const room = rooms.get(code);
    if (!room.screenShares) room.screenShares = new Map();

    const entry = {
      sourceId: source.sourceId,
      ownerId: socket.id,
      ownerName: socket.data.userName || source.ownerName || 'Participant',
      streamId: source.streamId || null,
      trackId: source.trackId || null,
      label: source.label || 'Screen 1',
      displaySurface: source.displaySurface || null,
      width: source.width || null,
      height: source.height || null,
      active: true,
      updatedAt: Date.now()
    };
    room.screenShares.set(source.sourceId, entry);
    io.to(code).emit('screen-shares-updated', {
      screenShares: Array.from(room.screenShares.values())
    });
  });

  socket.on('screen-share-stopped', ({ roomCode, sourceId }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code) || !sourceId) return;
    const room = rooms.get(code);
    if (room.screenShares) {
      room.screenShares.delete(sourceId);
      io.to(code).emit('screen-shares-updated', {
        screenShares: Array.from(room.screenShares.values())
      });
    }
    if (room.selectedScreenAnalysis && room.selectedScreenAnalysis.sourceId === sourceId) {
      room.selectedScreenAnalysis = {
        ...room.selectedScreenAnalysis,
        active: false,
        statusLabel: 'SCREEN SHARING STOPPED',
        reason: 'Shared screen stopped.',
        updatedAt: Date.now()
      };
      io.to(code).emit('screen-analysis-selected', room.selectedScreenAnalysis);
    }
  });

  socket.on('screen-analysis-select', ({ roomCode, sourceId }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code)) return;
    if (!socket.data.isHost) return; // Interviewer controls selected analysis source
    const room = rooms.get(code);

    if (!sourceId) {
      room.selectedScreenAnalysis = null;
      io.to(code).emit('screen-analysis-selected', null);
      return;
    }

    const found = room.screenShares ? room.screenShares.get(sourceId) : null;
    if (!found || !found.active) {
      room.selectedScreenAnalysis = {
        sourceId,
        label: sourceId,
        active: false,
        statusLabel: 'SCREEN UNAVAILABLE',
        reason: 'Selected screen source is no longer available.',
        updatedBy: socket.data.userName || 'Interviewer',
        updatedAt: Date.now()
      };
    } else {
      room.selectedScreenAnalysis = {
        sourceId: found.sourceId,
        ownerId: found.ownerId,
        ownerName: found.ownerName,
        streamId: found.streamId,
        label: found.label,
        displaySurface: found.displaySurface,
        active: true,
        statusLabel: 'SCREEN SELECTED',
        reason: `Screen analysis source set to ${found.label}.`,
        updatedBy: socket.data.userName || 'Interviewer',
        updatedAt: Date.now()
      };
    }
    io.to(code).emit('screen-analysis-selected', room.selectedScreenAnalysis);
  });

  socket.on('screen-analysis-status', ({ roomCode, sourceId, statusLabel, activityState, visualContentProfile, unexpectedChangeDetected }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code) || !socket.data.isHost) return;
    const room = rooms.get(code);
    if (!room.selectedScreenAnalysis || room.selectedScreenAnalysis.sourceId !== sourceId) return;

    room.selectedScreenAnalysis = {
      ...room.selectedScreenAnalysis,
      statusLabel: statusLabel || room.selectedScreenAnalysis.statusLabel,
      activityState: activityState || null,
      visualContentProfile: visualContentProfile || null,
      unexpectedChangeDetected: Boolean(unexpectedChangeDetected),
      updatedAt: Date.now()
    };
    socket.to(code).emit('screen-analysis-status-updated', room.selectedScreenAnalysis);
  });

  socket.on('request-screen-state', ({ roomCode }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code)) return;
    const room = rooms.get(code);
    socket.emit('room-screen-snapshot', {
      screenShares: room.screenShares ? Array.from(room.screenShares.values()) : [],
      selectedScreenAnalysis: room.selectedScreenAnalysis || null
    });
  });

  // Explicit Leave Room
  socket.on('leave-room', () => {
    handleUserLeave(socket);
  });

  // Disconnect
  socket.on('disconnect', () => {
    console.log(`[Socket Disconnected] ID: ${socket.id}`);
    handleUserLeave(socket);
  });
});

function handleUserLeave(socket) {
  const roomCode = socket.data.roomCode;
  if (!roomCode || !rooms.has(roomCode)) return;

  const room = rooms.get(roomCode);
  const userName = socket.data.userName || 'User';

  console.log(`[User Left] ${userName} (${socket.id}) from room ${roomCode}`);

  // Remove participant from room
  room.participants.delete(socket.id);
  if (room.riskStates) {
    room.riskStates.delete(socket.id);
  }
  if (room.screenShares) {
    let removedSelected = false;
    let removedAny = false;
    for (const [sid, share] of room.screenShares.entries()) {
      if (share.ownerId === socket.id) {
        room.screenShares.delete(sid);
        removedAny = true;
        if (room.selectedScreenAnalysis && room.selectedScreenAnalysis.sourceId === sid) {
          removedSelected = true;
        }
      }
    }
    if (removedAny) {
      socket.to(roomCode).emit('screen-shares-updated', {
        screenShares: Array.from(room.screenShares.values())
      });
    }
    if (removedSelected) {
      room.selectedScreenAnalysis = {
        ...room.selectedScreenAnalysis,
        active: false,
        statusLabel: 'SCREEN UNAVAILABLE',
        reason: `${userName} disconnected while sharing this screen.`,
        updatedAt: Date.now()
      };
      socket.to(roomCode).emit('screen-analysis-selected', room.selectedScreenAnalysis);
    }
  }

  // Notify all remaining participants in the room
  socket.to(roomCode).emit('user-left', {
    message: 'Participant Disconnected',
    disconnectedId: socket.id,
    userName,
    totalParticipants: room.participants.size
  });

  // If room is empty, clean it up
  if (room.participants.size === 0) {
    rooms.delete(roomCode);
    console.log(`[Room Closed] All participants left room: ${roomCode}`);
  } else {
    console.log(`[Room Updated] Room ${roomCode} remaining participants: ${room.participants.size}/${MAX_ROOM_PARTICIPANTS}`);
  }

  socket.leave(roomCode);
  delete socket.data.roomCode;
}

// Fallback for SPA routing if dist exists
app.get('*', (req, res) => {
  const indexPath = path.join(clientDistPath, 'index.html');
  res.sendFile(indexPath, (err) => {
    if (err) {
      res.status(404).send('PulseGuard AI Server active. Frontend build not found.');
    }
  });
});

server.listen(PORT, () => {
  console.log(`=========================================`);
  console.log(`PulseGuard AI Signaling Server running`);
  console.log(`Port: ${PORT}`);
  console.log(`Max Room Participants: ${MAX_ROOM_PARTICIPANTS}`);
  console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(`=========================================`);
});
