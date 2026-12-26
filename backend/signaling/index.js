const express = require('express');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const cors = require('cors');

try {
  require('dotenv').config({ path: path.join(__dirname, '.env') });
} catch (_) {}

const PORT = process.env.SIGNALING_PORT || process.env.PORT || 3001;
const MAX_ROOM_PARTICIPANTS = 5;
const AUTH_API_URL = (process.env.AUTH_API_URL || 'http://127.0.0.1:8000').trim().replace(/\/+$/, '');
const ENABLE_FASTAPI_PROXY = String(process.env.ENABLE_FASTAPI_PROXY || '').toLowerCase() === 'true';

const rawCors = (process.env.CORS_ORIGINS || '*').trim();
const corsOriginConfig =
  rawCors === '*'
    ? '*'
    : rawCors.split(',').map((origin) => origin.trim()).filter(Boolean);

const app = express();

// In single-container Render deployment, stream FastAPI HTTP routes (/api/auth, /api/rooms, /api/interviews, AI, docs) directly to uvicorn
if (ENABLE_FASTAPI_PROXY) {
  const targetUrl = new URL(AUTH_API_URL);
  app.use((req, res, next) => {
    const p = req.path || '';
    const isSignalingRoomApi =
      p === '/api/room/create' || p === '/api/room/join' || /^\/api\/room\/[^/]+$/.test(p);
    const shouldProxy =
      !isSignalingRoomApi &&
      (p.startsWith('/api/') || p === '/docs' || p.startsWith('/docs/') || p === '/redoc' || p === '/openapi.json');
    if (!shouldProxy) return next();

    const proxyReq = http.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
        path: req.originalUrl,
        method: req.method,
        headers: {
          ...req.headers,
          host: targetUrl.host
        }
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res, { end: true });
      }
    );

    proxyReq.on('error', (err) => {
      console.error('[FastAPI Proxy Error]', err?.message || err);
      if (!res.headersSent) {
        res.status(502).json({
          status: 'error',
          message: 'Backend FastAPI service unavailable.'
        });
      }
    });

    req.pipe(proxyReq, { end: true });
  });
}

app.use(cors({ origin: corsOriginConfig }));
app.use(express.json());

// Serve static frontend build only if present (for local monolithic preview)
const clientDistPath = path.join(__dirname, '../../frontend/dist');
if (fs.existsSync(clientDistPath)) {
  app.use(express.static(clientDistPath));
}

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: corsOriginConfig,
    methods: ['GET', 'POST']
  }
});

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

async function callBackendRoomApi(endpoint, token, method = 'POST', body = null) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4500);
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json'
    };
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${AUTH_API_URL}${endpoint}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        statusCode: res.status,
        data,
        errorDetail: data?.detail || data?.message || 'Room operation failed.'
      };
    }
    return { ok: true, statusCode: res.status, data };
  } catch (err) {
    console.warn('[Backend Room API Warning]', endpoint, err?.message || err);
    return {
      ok: false,
      statusCode: 503,
      data: null,
      errorDetail: 'Database backend service is temporarily unavailable.'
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

app.post('/api/room/create', requireAuthenticatedRest, async (req, res) => {
  const cleanName = (req.body?.userName || req.authUser?.name || 'Host').trim();
  const maxLimit = Math.min(5, Math.max(1, parseInt(req.body?.maxParticipants, 10) || 5));
  const dbRes = await callBackendRoomApi('/api/rooms/create', req.authToken, 'POST', {
    user_name: cleanName,
    max_participants: maxLimit
  });
  if (!dbRes.ok || !dbRes.data?.room_code) {
    return res.status(dbRes.statusCode || 500).json({
      success: false,
      error: dbRes.statusCode === 401 ? 'auth_required' : 'db_error',
      message: dbRes.errorDetail || 'Failed to create room.'
    });
  }

  const roomCode = dbRes.data.room_code;
  if (!rooms.has(roomCode)) {
    rooms.set(roomCode, {
      code: roomCode,
      dbRoomId: dbRes.data.room_id,
      dbInterviewId: dbRes.data.interview_id,
      hostId: null,
      participants: new Map(),
      riskStates: new Map(),
      screenShares: new Map(),
      selectedScreenAnalysis: null,
      maxParticipants: maxLimit,
      createdAt: Date.now()
    });
  }

  return res.status(200).json({
    success: true,
    roomId: dbRes.data.room_id,
    roomCode,
    interviewId: dbRes.data.interview_id,
    userName: cleanName,
    maxParticipants: maxLimit,
    authenticatedUser: req.authUser
  });
});

app.post('/api/room/join', requireAuthenticatedRest, async (req, res) => {
  const code = (req.body?.roomCode || '').toUpperCase().trim();
  const cleanName = (req.body?.userName || req.authUser?.name || 'Participant').trim();
  const dbRes = await callBackendRoomApi('/api/rooms/join', req.authToken, 'POST', {
    room_code: code,
    user_name: cleanName
  });
  if (!dbRes.ok) {
    const mappedErr =
      dbRes.statusCode === 403
        ? 'user_blocked'
        : dbRes.statusCode === 404
        ? 'invalid_code'
        : 'room_error';
    return res.status(dbRes.statusCode || 404).json({
      success: false,
      error: mappedErr,
      message: dbRes.errorDetail || 'Invalid Room Code'
    });
  }

  const room = rooms.get(code);
  return res.status(200).json({
    success: true,
    roomId: dbRes.data.room_id,
    roomCode: code,
    interviewId: dbRes.data.interview_id,
    maxParticipants: room?.maxParticipants || dbRes.data.max_participants || MAX_ROOM_PARTICIPANTS,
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

      const cleanName = (userName || authRes.user?.name || 'Host').trim();
      const maxLimit = Math.min(5, Math.max(1, parseInt(maxParticipants, 10) || 5));
      const { roomMode: rawRoomMode, enabledAnalyses: rawEnabledAnalyses } = payload || {};

      const dbRes = await callBackendRoomApi('/api/rooms/create', authRes.token, 'POST', {
        user_name: cleanName,
        max_participants: maxLimit,
        room_mode: rawRoomMode || 'interview',
        enabled_analyses: Array.isArray(rawEnabledAnalyses) ? rawEnabledAnalyses : null
      });
      if (!dbRes.ok || !dbRes.data?.room_code) {
        if (typeof callback === 'function') {
          return callback({
            success: false,
            statusCode: dbRes.statusCode || 500,
            error: dbRes.statusCode === 401 ? 'auth_required' : 'server_error',
            message: dbRes.errorDetail || 'Failed to create room in database.'
          });
        }
        return;
      }

      const roomCode = dbRes.data.room_code;
      const roomMode = dbRes.data.room_mode || 'interview';
      const enabledAnalyses = Array.isArray(dbRes.data.enabled_analyses) ? dbRes.data.enabled_analyses : [];
      const newRoom = {
        code: roomCode,
        dbRoomId: dbRes.data.room_id,
        dbInterviewId: dbRes.data.interview_id,
        hostId: socket.id,
        participants: new Map(),
        riskStates: new Map(),
        latestTelemetry: null,
        activeAnalysisTargetId: null,
        screenShares: new Map(),
        selectedScreenAnalysis: null,
        maxParticipants: maxLimit,
        roomMode,
        enabledAnalyses,
        createdAt: Date.now()
      };

      const hostParticipantId = dbRes.data.host_participant_id || null;
      const hostUser = {
        socketId: socket.id,
        participantId: hostParticipantId,
        participantRecordId: dbRes.data.host_participant_record_id || null,
        clientSessionId: null,
        name: cleanName,
        email: authRes.user?.email,
        userId: authRes.user?.id,
        isHost: true,
        canViewSecurity: true
      };

      newRoom.participants.set(socket.id, hostUser);
      rooms.set(roomCode, newRoom);

      socket.join(roomCode);
      socket.data.roomCode = roomCode;
      socket.data.userName = cleanName;
      socket.data.participantId = hostParticipantId;
      socket.data.participantRecordId = dbRes.data.host_participant_record_id || null;
      socket.data.clientSessionId = null;
      socket.data.authEmail = authRes.user?.email;
      socket.data.authUserId = authRes.user?.id;
      socket.data.authToken = authRes.token;
      socket.data.dbRoomId = dbRes.data.room_id;
      socket.data.dbInterviewId = dbRes.data.interview_id;
      socket.data.isHost = true;
      socket.data.canViewSecurity = true;

      console.log(`[Room Created] Code: ${roomCode} (DB #${dbRes.data.room_id}) by Host: ${cleanName} (${hostParticipantId || socket.id}). Mode: ${roomMode}. Capacity: ${maxLimit}`);

      if (typeof callback === 'function') {
        callback({
          success: true,
          roomId: dbRes.data.room_id,
          roomCode,
          interviewId: dbRes.data.interview_id,
          participantId: hostParticipantId,
          participantRecordId: dbRes.data.host_participant_record_id || null,
          userId: authRes.user?.id || null,
          email: authRes.user?.email || null,
          userName: cleanName,
          isHost: true,
          canViewSecurity: true,
          activeAnalysisTargetId: null,
          roomMode,
          enabledAnalyses,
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

  // Validate room code before candidate starts pre-interview voice verification (without prematurely joining WebRTC)
  socket.on('validate-room', async (payload, callback) => {
    try {
      const { roomCode, userName, token: payloadToken, clientSessionId, forceParticipant } = payload || {};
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
      const qParams = new URLSearchParams();
      if (forceParticipant !== false) qParams.set('force_participant', 'true');
      if (clientSessionId) qParams.set('client_session_id', String(clientSessionId).trim());
      if (userName) qParams.set('user_name', String(userName).trim());
      const qStr = qParams.toString() ? `?${qParams.toString()}` : '';
      const dbCheck = await callBackendRoomApi(
        `/api/rooms/validate/${encodeURIComponent(formattedCode)}${qStr}`,
        authRes.token,
        'GET',
        null
      );
      if (!dbCheck.ok) {
        const mappedError =
          dbCheck.statusCode === 403
            ? 'user_blocked'
            : dbCheck.statusCode === 404
            ? 'invalid_code'
            : dbCheck.statusCode === 401
            ? 'auth_required'
            : (dbCheck.errorDetail || '').toLowerCase().includes('full')
            ? 'room_full'
            : 'invalid_code';
        if (typeof callback === 'function') {
          return callback({
            success: false,
            statusCode: dbCheck.statusCode,
            error: mappedError,
            message: dbCheck.errorDetail || 'Invalid Room Code'
          });
        }
        return;
      }

      const liveRoom = rooms.get(formattedCode);
      const maxLimit = liveRoom?.maxParticipants || dbCheck.data.max_participants || MAX_ROOM_PARTICIPANTS;
      if (liveRoom && !liveRoom.participants.has(socket.id) && liveRoom.participants.size >= maxLimit) {
        if (typeof callback === 'function') {
          return callback({
            success: false,
            error: 'room_full',
            message: `This room is already full (maximum ${maxLimit} participants).`
          });
        }
        return;
      }

      if (typeof callback === 'function') {
        return callback({
          success: true,
          roomId: dbCheck.data.room_id,
          roomCode: formattedCode,
          maxParticipants: maxLimit,
          roomMode: liveRoom?.roomMode || dbCheck.data.room_mode || 'interview',
          enabledAnalyses: Array.isArray(liveRoom?.enabledAnalyses)
            ? liveRoom.enabledAnalyses
            : (Array.isArray(dbCheck.data.enabled_analyses) ? dbCheck.data.enabled_analyses : []),
          isHost: Boolean(dbCheck.data.is_host)
        });
      }
    } catch (err) {
      console.error('[Validate Room Error]', err);
      if (typeof callback === 'function') {
        callback({ success: false, error: 'server_error', message: 'Failed to validate room code.' });
      }
    }
  });

  // Join room (Protected: requires valid non-expired auth token)
  socket.on('join-room', async (payload, callback) => {
    try {
      const {
        roomCode,
        userName,
        token: payloadToken,
        forceParticipant,
        clientSessionId,
        isHost: payloadIsHost
      } = payload || {};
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
      const cleanCsid = clientSessionId ? String(clientSessionId).trim().slice(0, 64) : null;
      const shouldForceParticipant = Boolean(forceParticipant || payloadIsHost === false);
      let room = rooms.get(formattedCode);
      const isAlreadyInRoom = Boolean(room && room.participants.has(socket.id));

      // If user is already registered in this active socket room (e.g. JoinCard -> CallScreen mount), return live peers without duplicating DB row
      if (isAlreadyInRoom) {
        const selfEntry = room.participants.get(socket.id);
        const existingPeers = Array.from(room.participants.values())
          .filter((p) => p.socketId !== socket.id)
          .map((p) => ({
            peerId: p.socketId,
            peerName: p.name,
            participantId: p.participantId || null,
            email: p.email || null,
            isHost: p.isHost,
            userId: p.userId || null,
            canViewSecurity: Boolean(p.canViewSecurity)
          }));

        return callback({
          success: true,
          roomId: room.dbRoomId || null,
          roomCode: formattedCode,
          interviewId: room.dbInterviewId || null,
          participantId: selfEntry.participantId || null,
          participantRecordId: selfEntry.participantRecordId || null,
          userId: selfEntry.userId || null,
          email: selfEntry.email || null,
          userName: cleanName,
          isHost: selfEntry.isHost,
          canViewSecurity: Boolean(selfEntry.canViewSecurity),
          activeAnalysisTargetId: room.activeAnalysisTargetId || null,
          roomMode: room.roomMode || 'interview',
          enabledAnalyses: Array.isArray(room.enabledAnalyses) ? room.enabledAnalyses : [],
          existingPeers,
          maxParticipants: room.maxParticipants || MAX_ROOM_PARTICIPANTS
        });
      }

      // Validate room existence, active state, and persist membership in MySQL
      const dbJoin = await callBackendRoomApi('/api/rooms/join', authRes.token, 'POST', {
        room_code: formattedCode,
        user_name: cleanName,
        force_participant: shouldForceParticipant,
        client_session_id: cleanCsid
      });
      if (!dbJoin.ok) {
        const mappedError =
          dbJoin.statusCode === 403
            ? 'user_blocked'
            : dbJoin.statusCode === 404
            ? 'invalid_code'
            : dbJoin.statusCode === 401
            ? 'auth_required'
            : (dbJoin.errorDetail || '').toLowerCase().includes('full')
            ? 'room_full'
            : 'invalid_code';
        if (typeof callback === 'function') {
          return callback({
            success: false,
            statusCode: dbJoin.statusCode,
            error: mappedError,
            message: dbJoin.errorDetail || 'Invalid Room Code'
          });
        }
        return;
      }

      const isHostMember = shouldForceParticipant ? false : Boolean(dbJoin.data.is_host);
      const joinedParticipantId = dbJoin.data.participant_id || null;
      const joinedRecordId = dbJoin.data.participant_record_id || null;

      if (!room) {
        room = {
          code: formattedCode,
          dbRoomId: dbJoin.data.room_id,
          dbInterviewId: dbJoin.data.interview_id,
          hostId: isHostMember ? socket.id : null,
          participants: new Map(),
          riskStates: new Map(),
          voiceStatuses: new Map(),
          latestTelemetry: null,
          activeAnalysisTargetId: null,
          screenShares: new Map(),
          selectedScreenAnalysis: null,
          maxParticipants: dbJoin.data.max_participants || MAX_ROOM_PARTICIPANTS,
          roomMode: dbJoin.data.room_mode || 'interview',
          enabledAnalyses: Array.isArray(dbJoin.data.enabled_analyses) ? dbJoin.data.enabled_analyses : [],
          createdAt: Date.now()
        };
        rooms.set(formattedCode, room);
      }

      const maxLimit = room.maxParticipants || dbJoin.data.max_participants || MAX_ROOM_PARTICIPANTS;
      const currentCount = room.participants.size;
      if (currentCount >= maxLimit) {
        if (typeof callback === 'function') {
          return callback({
            success: false,
            error: 'room_full',
            message: `This room is already full (maximum ${maxLimit} participants).`
          });
        }
        return;
      }

      // Collect existing peers before adding this participant
      const existingPeers = Array.from(room.participants.values()).map((p) => ({
        peerId: p.socketId,
        peerName: p.name,
        participantId: p.participantId || null,
        email: p.email || null,
        isHost: p.isHost,
        userId: p.userId || null,
        canViewSecurity: Boolean(p.canViewSecurity)
      }));

      if (isHostMember && !room.hostId) {
        room.hostId = socket.id;
      }

      // Newly joined candidates ALWAYS default to normal video call (no AI security privileges)
      const canViewSecurityMember = isHostMember
        ? true
        : (shouldForceParticipant ? false : Boolean(dbJoin.data.can_view_security));

      const newParticipant = {
        socketId: socket.id,
        participantId: joinedParticipantId,
        participantRecordId: joinedRecordId,
        clientSessionId: cleanCsid,
        name: cleanName,
        email: authRes.user?.email,
        userId: authRes.user?.id,
        isHost: isHostMember,
        canViewSecurity: canViewSecurityMember
      };

      room.participants.set(socket.id, newParticipant);
      socket.join(formattedCode);
      socket.data.roomCode = formattedCode;
      socket.data.userName = cleanName;
      socket.data.participantId = joinedParticipantId;
      socket.data.participantRecordId = joinedRecordId;
      socket.data.clientSessionId = cleanCsid;
      socket.data.authEmail = authRes.user?.email;
      socket.data.authUserId = authRes.user?.id;
      socket.data.authToken = authRes.token;
      socket.data.dbRoomId = dbJoin.data.room_id;
      socket.data.dbInterviewId = dbJoin.data.interview_id || room.dbInterviewId;
      socket.data.isHost = isHostMember;
      socket.data.canViewSecurity = canViewSecurityMember;

      console.log(`[Participant Joined] Code: ${formattedCode} - ${cleanName} (${joinedParticipantId || socket.id}). Total: ${room.participants.size}/${maxLimit}`);

      // Notify all existing peers in the room that a new participant has joined
      socket.to(formattedCode).emit('user-joined', {
        peerId: socket.id,
        peerName: cleanName,
        participantId: joinedParticipantId,
        email: authRes.user?.email || null,
        userId: authRes.user?.id || null,
        isHost: isHostMember,
        canViewSecurity: canViewSecurityMember,
        totalParticipants: room.participants.size
      });

      // Immediately notify Host socket(s) to refresh Access Privilege & Manage All lists
      for (const p of room.participants.values()) {
        if (p.isHost && p.socketId !== socket.id) {
          io.to(p.socketId).emit('participants-roster-updated', {
            roomCode: formattedCode,
            participantId: joinedParticipantId,
            reason: 'joined',
            timestampMs: Date.now()
          });
        }
      }

      if (typeof callback === 'function') {
        callback({
          success: true,
          roomId: dbJoin.data.room_id,
          roomCode: formattedCode,
          interviewId: dbJoin.data.interview_id || room.dbInterviewId || null,
          participantId: joinedParticipantId,
          participantRecordId: joinedRecordId,
          userId: authRes.user?.id || null,
          email: authRes.user?.email || null,
          userName: cleanName,
          isHost: isHostMember,
          canViewSecurity: canViewSecurityMember,
          activeAnalysisTargetId: room.activeAnalysisTargetId || null,
          roomMode: room.roomMode || dbJoin.data.room_mode || 'interview',
          enabledAnalyses: Array.isArray(room.enabledAnalyses)
            ? room.enabledAnalyses
            : (Array.isArray(dbJoin.data.enabled_analyses) ? dbJoin.data.enabled_analyses : []),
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

  // Live Step 6 Risk Assessment broadcast — STRICTLY gated to Host & explicitly permitted participants
  socket.on('risk-assessment-update', ({ roomCode, assessment }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code) || !assessment) return;
    if (!socket.data.isHost && !socket.data.canViewSecurity) return;

    const room = rooms.get(code);
    const targetPeerKey = assessment.participant_id || socket.id;
    const resolvedPeerId = assessment.peer_id || targetPeerKey;
    const entry = {
      peerId: resolvedPeerId,
      socketId: socket.id,
      participantName: assessment.participant_name || socket.data.userName || 'Participant',
      isHost: Boolean(assessment.role === 'interviewer'),
      assessment,
      updatedAt: Date.now()
    };
    if (!room.riskStates) {
      room.riskStates = new Map();
    }
    room.riskStates.set(entry.peerId, entry);

    // Relay security update ONLY to other authorized sockets (Host or explicitly granted canViewSecurity)
    for (const p of room.participants.values()) {
      if (p.socketId !== socket.id && (p.isHost || p.canViewSecurity)) {
        io.to(p.socketId).emit('risk-assessment-updated', entry);
      }
    }
  });

  // Live Complete AI Security Telemetry sync — STRICTLY gated to Host & explicitly permitted participants
  socket.on('security-telemetry-update', ({ roomCode, telemetry }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code) || !telemetry) return;
    if (!socket.data.isHost && !socket.data.canViewSecurity) return;

    const room = rooms.get(code);
    room.latestTelemetry = { ...telemetry, updatedAt: Date.now() };
    for (const p of room.participants.values()) {
      if (p.socketId !== socket.id && (p.isHost || p.canViewSecurity)) {
        io.to(p.socketId).emit('security-telemetry-updated', room.latestTelemetry);
      }
    }
  });

  socket.on('request-risk-state', ({ roomCode }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code)) return;
    if (!socket.data.isHost && !socket.data.canViewSecurity) {
      socket.emit('room-risk-snapshot', []);
      socket.emit('room-telemetry-snapshot', null);
      socket.emit('active-analysis-target-updated', { roomCode: code, activeParticipantId: null });
      return;
    }
    const room = rooms.get(code);
    socket.emit('room-risk-snapshot', room.riskStates ? Array.from(room.riskStates.values()) : []);
    socket.emit('room-telemetry-snapshot', room.latestTelemetry || null);
    socket.emit('active-analysis-target-updated', {
      roomCode: code,
      activeParticipantId: room.activeAnalysisTargetId || null
    });
  });

  // HOST ONLY: grants/revokes AI Security privilege for an individual candidate (verified against MySQL via FastAPI)
  socket.on('security-permission-sync', async ({ roomCode, targetUserId, targetParticipantId, targetPeerId, canViewSecurity }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code)) return;
    if (!socket.data.isHost) return;
    const room = rooms.get(code);

    let verifiedGranted = Boolean(canViewSecurity);
    let verifiedPid = targetParticipantId || null;
    if (socket.data.authToken && (targetParticipantId || targetUserId)) {
      const dbList = await callBackendRoomApi(`/api/rooms/${encodeURIComponent(code)}/participants`, socket.data.authToken, 'GET', null);
      if (!dbList.ok) return;
      const allRows = dbList.data?.participants || [];
      const matchRow = targetParticipantId
        ? allRows.find((p) => p.participant_id === targetParticipantId)
        : allRows.find((p) => !p.is_host && Number(p.user_id) === Number(targetUserId));
      if (!matchRow || matchRow.is_host) return;
      verifiedGranted = Boolean(matchRow.can_view_security);
      verifiedPid = matchRow.participant_id || verifiedPid;
      if (dbList.data?.active_analysis_target_id !== undefined) {
        room.activeAnalysisTargetId = dbList.data.active_analysis_target_id || null;
      }
    }

    for (const p of room.participants.values()) {
      if (p.isHost) continue;
      const matchesPid = verifiedPid && p.participantId && p.participantId === verifiedPid;
      const matchesPeer = !verifiedPid && targetPeerId && p.socketId === targetPeerId;
      const matchesUser =
        !verifiedPid &&
        !targetPeerId &&
        targetUserId &&
        p.userId &&
        Number(p.userId) === Number(targetUserId);
      if (matchesPid || matchesPeer || matchesUser) {
        p.canViewSecurity = verifiedGranted;
        const targetSock = io.sockets.sockets.get(p.socketId);
        if (targetSock) {
          targetSock.data.canViewSecurity = verifiedGranted;
          targetSock.emit('security-permission-updated', {
            roomCode: code,
            participantId: p.participantId || null,
            canViewSecurity: verifiedGranted,
            updatedBy: socket.data.userName || 'Host',
            timestampMs: Date.now()
          });
          if (verifiedGranted) {
            targetSock.emit('room-risk-snapshot', room.riskStates ? Array.from(room.riskStates.values()) : []);
            targetSock.emit('room-telemetry-snapshot', room.latestTelemetry || null);
            targetSock.emit('active-analysis-target-updated', {
              roomCode: code,
              activeParticipantId: room.activeAnalysisTargetId || null
            });
            targetSock.emit('room-screen-snapshot', {
              screenShares: room.screenShares ? Array.from(room.screenShares.values()) : [],
              selectedScreenAnalysis: room.selectedScreenAnalysis || null,
              screenAnalysisResults: room.screenAnalysisResults
                ? Array.from(room.screenAnalysisResults.values())
                : []
            });
          } else {
            targetSock.emit('room-risk-snapshot', []);
            targetSock.emit('room-telemetry-snapshot', null);
            targetSock.emit('active-analysis-target-updated', {
              roomCode: code,
              activeParticipantId: null
            });
          }
        }
      }
    }

    for (const p of room.participants.values()) {
      if (p.isHost) {
        io.to(p.socketId).emit('participants-roster-updated', { roomCode: code, timestampMs: Date.now() });
      }
    }
  });

  // HOST ONLY: cuts a candidate from the live call or blocks them from rejoining this room code
  socket.on('moderate-participant', async ({ roomCode, targetUserId, targetParticipantId, targetPeerId, action }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code)) return;
    if (!socket.data.isHost) return;
    if (!['kick', 'block', 'unblock'].includes(action)) return;

    const room = rooms.get(code);
    let verifiedPid = targetParticipantId || null;
    let verifiedUserId = targetUserId || null;
    let isSameAccountCandidate = false;
    if (socket.data.authToken && (targetParticipantId || targetUserId)) {
      const dbList = await callBackendRoomApi(`/api/rooms/${encodeURIComponent(code)}/participants`, socket.data.authToken, 'GET', null);
      if (!dbList.ok) return;
      const allRows = dbList.data?.participants || [];
      const targetIsSameAcct = Boolean(targetUserId && Number(targetUserId) === Number(socket.data.authUserId));
      let matchRow = targetParticipantId
        ? allRows.find((p) => p.participant_id === targetParticipantId)
        : null;
      // Distinct non-creator account fallback: handles Cut -> rapid rejoin rotating participant_uid
      if (!matchRow && targetUserId && !targetIsSameAcct) {
        matchRow = allRows.find((p) => !p.is_host && Number(p.user_id) === Number(targetUserId));
      }
      if (!matchRow || matchRow.is_host) return;
      if (action === 'block' && !matchRow.is_blocked) return;
      if (action === 'unblock' && matchRow.is_blocked) return;
      if (action === 'kick' && matchRow.is_active) return;
      verifiedPid = matchRow.participant_id || verifiedPid;
      verifiedUserId = matchRow.user_id || verifiedUserId;
      isSameAccountCandidate = Boolean(verifiedUserId && Number(verifiedUserId) === Number(socket.data.authUserId));
      if (dbList.data?.active_analysis_target_id !== undefined) {
        room.activeAnalysisTargetId = dbList.data.active_analysis_target_id || null;
      }
    }

    if (action === 'kick' || action === 'block') {
      const toRemove = [];
      for (const p of room.participants.values()) {
        if (p.isHost || p.socketId === socket.id) continue;
        const matchesPid = verifiedPid && p.participantId && p.participantId === verifiedPid;
        const matchesPeer = targetPeerId && p.socketId === targetPeerId;
        const matchesAccount =
          !isSameAccountCandidate &&
          verifiedUserId &&
          p.userId &&
          Number(p.userId) === Number(verifiedUserId);
        if (matchesPid || matchesPeer || matchesAccount) {
          toRemove.push(p);
        }
      }

      for (const victim of toRemove) {
        const victimSock = io.sockets.sockets.get(victim.socketId);
        const actorName = socket.data.userName || 'Host';
        const reason =
          action === 'block'
            ? `Your access has been blocked from joining room ${code} by ${actorName}.`
            : `You were cut from room ${code} by ${actorName}.`;

        room.participants.delete(victim.socketId);
        if (room.riskStates) {
          room.riskStates.delete(victim.socketId);
          if (victim.participantId) room.riskStates.delete(victim.participantId);
        }
        if (victim.participantId && room.activeAnalysisTargetId === victim.participantId) {
          room.activeAnalysisTargetId = null;
          room.latestTelemetry = null;
          io.to(code).emit('active-analysis-target-updated', {
            roomCode: code,
            activeParticipantId: null,
            reason: action
          });
        }

        if (room.screenShares) {
          let removedAnyShare = false;
          let removedSelected = false;
          for (const [sid, share] of room.screenShares.entries()) {
            if (share.ownerId === victim.socketId) {
              room.screenShares.delete(sid);
              if (room.screenAnalysisResults) room.screenAnalysisResults.delete(sid);
              removedAnyShare = true;
              if (room.selectedScreenAnalysis && room.selectedScreenAnalysis.sourceId === sid) {
                removedSelected = true;
              }
            }
          }
          if (removedAnyShare) {
            io.to(code).emit('screen-shares-updated', {
              screenShares: Array.from(room.screenShares.values())
            });
          }
          if (removedSelected) {
            room.selectedScreenAnalysis = {
              ...room.selectedScreenAnalysis,
              active: false,
              statusLabel: 'SCREEN UNAVAILABLE',
              reason: `${victim.name} was removed while sharing this screen.`,
              updatedAt: Date.now()
            };
            io.to(code).emit('screen-analysis-selected', room.selectedScreenAnalysis);
          }
        }

        if (victimSock) {
          victimSock.emit('participant-removed', {
            roomCode: code,
            participantId: victim.participantId || null,
            action,
            reason,
            removedBy: actorName,
            timestampMs: Date.now()
          });
          victimSock.leave(code);
          delete victimSock.data.roomCode;
          victimSock.data.canViewSecurity = false;
        }

        io.to(code).emit('user-left', {
          message: action === 'block' ? 'Participant Blocked' : 'Participant Removed',
          disconnectedId: victim.socketId,
          participantId: victim.participantId || null,
          userName: victim.name,
          totalParticipants: room.participants.size,
          removed: true,
          action
        });
      }
    }

    for (const p of room.participants.values()) {
      if (p.isHost) {
        io.to(p.socketId).emit('participants-roster-updated', { roomCode: code, timestampMs: Date.now() });
      }
    }
  });

  // HOST ONLY: synchronize single selected active candidate for AI analysis
  socket.on('active-analysis-target-select', async ({ roomCode, targetParticipantId }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code) || !socket.data.isHost) return;
    const room = rooms.get(code);
    const cleanedPid = targetParticipantId ? String(targetParticipantId).trim() : null;

    if (cleanedPid && socket.data.authToken) {
      const dbList = await callBackendRoomApi(`/api/rooms/${encodeURIComponent(code)}/participants`, socket.data.authToken, 'GET', null);
      if (!dbList.ok) return;
      const matchRow = (dbList.data?.participants || []).find((p) => p.participant_id === cleanedPid);
      if (!matchRow || !matchRow.is_active || matchRow.is_blocked) {
        return;
      }
    }

    room.activeAnalysisTargetId = cleanedPid;
    room.latestTelemetry = null;
    if (room.riskStates) room.riskStates.clear();

    for (const p of room.participants.values()) {
      if (p.isHost || p.canViewSecurity) {
        io.to(p.socketId).emit('active-analysis-target-updated', {
          roomCode: code,
          activeParticipantId: cleanedPid,
          updatedBy: socket.data.userName || 'Host',
          timestampMs: Date.now()
        });
      }
    }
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
    if (room.screenAnalysisResults) {
      room.screenAnalysisResults.delete(sourceId);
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
    if (!socket.data.isHost && !socket.data.canViewSecurity) return; // Host & privileged participants control screen source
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

  socket.on('screen-analysis-status', ({ roomCode, sourceId, sourceLabel, statusLabel, activityState, visualContentProfile, unexpectedChangeDetected, applicationSwitchDetected, externalOverlayDetected, frameChangeScore, edgeDensityScore, switchCountInWindow, resolution, observations, timestampMs }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code) || (!socket.data.isHost && !socket.data.canViewSecurity)) return;
    if (!sourceId) return;
    const room = rooms.get(code);
    if (!room.screenAnalysisResults) room.screenAnalysisResults = new Map();

    const foundShare = room.screenShares ? room.screenShares.get(sourceId) : null;
    const record = {
      sourceId,
      label: sourceLabel || foundShare?.label || sourceId,
      ownerName: foundShare?.ownerName || 'Participant',
      displaySurface: foundShare?.displaySurface || null,
      statusLabel: statusLabel || 'ANALYSIS ACTIVE',
      activityState: activityState || null,
      visualContentProfile: visualContentProfile || null,
      unexpectedChangeDetected: Boolean(unexpectedChangeDetected),
      applicationSwitchDetected: Boolean(applicationSwitchDetected),
      externalOverlayDetected: Boolean(externalOverlayDetected),
      frameChangeScore: frameChangeScore ?? null,
      edgeDensityScore: edgeDensityScore ?? null,
      switchCountInWindow: switchCountInWindow ?? 0,
      resolution: resolution || null,
      observations: Array.isArray(observations) ? observations : [],
      timestampMs: timestampMs || Date.now(),
      updatedAt: Date.now()
    };
    room.screenAnalysisResults.set(sourceId, record);

    if (room.selectedScreenAnalysis && room.selectedScreenAnalysis.sourceId === sourceId) {
      room.selectedScreenAnalysis = {
        ...room.selectedScreenAnalysis,
        statusLabel: record.statusLabel,
        activityState: record.activityState,
        visualContentProfile: record.visualContentProfile,
        unexpectedChangeDetected: record.unexpectedChangeDetected,
        updatedAt: record.updatedAt
      };
    }

    const sanitized = {
      ...record,
      activityState: null,
      visualContentProfile: null,
      unexpectedChangeDetected: false,
      applicationSwitchDetected: false,
      externalOverlayDetected: false,
      observations: []
    };
    for (const p of room.participants.values()) {
      if (p.socketId === socket.id) continue;
      if (p.isHost || p.canViewSecurity) {
        io.to(p.socketId).emit('screen-analysis-status-updated', record);
      } else {
        io.to(p.socketId).emit('screen-analysis-status-updated', sanitized);
      }
    }
  });

  socket.on('request-screen-state', ({ roomCode }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code)) return;
    const room = rooms.get(code);
    const canView = Boolean(socket.data.isHost || socket.data.canViewSecurity);
    const selectedPayload = room.selectedScreenAnalysis
      ? (canView
          ? room.selectedScreenAnalysis
          : {
              ...room.selectedScreenAnalysis,
              activityState: null,
              visualContentProfile: null,
              unexpectedChangeDetected: false
            })
      : null;
    socket.emit('room-screen-snapshot', {
      screenShares: room.screenShares ? Array.from(room.screenShares.values()) : [],
      selectedScreenAnalysis: selectedPayload,
      screenAnalysisResults: canView && room.screenAnalysisResults
        ? Array.from(room.screenAnalysisResults.values())
        : []
    });
  });

  // Synchronized Pre/In-Call Voice Verification Alerts & Live Voice Match Status (Host & ALL Candidates)
  socket.on('verification-alert', ({ roomCode, alertType, severity, message, clear, participantName, participantId, matchLabel, similarityPct, directionKey, timestampMs }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code) || !alertType) return;
    const alertPayload = {
      roomCode: code,
      senderId: socket.id,
      participantId: participantId || socket.data.participantId || null,
      participantName: participantName || socket.data.userName || 'Candidate',
      alertType,
      matchLabel: matchLabel || null,
      similarityPct: typeof similarityPct === 'number' ? similarityPct : null,
      directionKey: directionKey || null,
      severity: severity || 'warning',
      message: message || '',
      clear: Boolean(clear),
      timestampMs: timestampMs || Date.now()
    };
    io.to(code).emit('verification-alert', alertPayload);
  });

  socket.on('voice-status-update', (payload) => {
    const code = (payload?.roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code)) return;
    const room = rooms.get(code);
    if (!room.voiceStatuses) room.voiceStatuses = new Map();
    const resolvedPid = payload?.participantId || socket.data.participantId || socket.id;
    const voicePayload = {
      roomCode: code,
      senderId: socket.id,
      participantId: resolvedPid,
      participantName: payload?.participantName || socket.data.userName || 'Candidate',
      status: payload?.status || 'listening',
      matchLabel: payload?.matchLabel || 'Listening',
      verified: typeof payload?.verified === 'boolean' ? payload.verified : null,
      voiceMatchDetected: typeof payload?.voiceMatchDetected === 'boolean' ? payload.voiceMatchDetected : null,
      similarityScore: typeof payload?.similarityScore === 'number' ? payload.similarityScore : null,
      similarityPct: typeof payload?.similarityPct === 'number' ? payload.similarityPct : null,
      snrDb: typeof payload?.snrDb === 'number' ? payload.snrDb : null,
      clarityScorePct: typeof payload?.clarityScorePct === 'number' ? payload.clarityScorePct : null,
      estimatedPitchHz: typeof payload?.estimatedPitchHz === 'number' ? payload.estimatedPitchHz : null,
      baselinePitchHz: typeof payload?.baselinePitchHz === 'number' ? payload.baselinePitchHz : null,
      activeSpeechSeconds: typeof payload?.activeSpeechSeconds === 'number' ? payload.activeSpeechSeconds : null,
      message: payload?.message || '',
      timestampMs: payload?.timestampMs || Date.now()
    };
    room.voiceStatuses.set(resolvedPid, voicePayload);
    io.to(code).emit('voice-status-update', voicePayload);
  });

  socket.on('request-voice-state', ({ roomCode }) => {
    const code = (roomCode || socket.data.roomCode || '').toUpperCase().trim();
    if (!code || !rooms.has(code)) return;
    const room = rooms.get(code);
    socket.emit('room-voice-snapshot', {
      roomCode: code,
      voiceStatuses: room.voiceStatuses ? Array.from(room.voiceStatuses.values()) : []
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
  const leavingParticipantId = socket.data.participantId || null;
  const leavingClientSessionId = socket.data.clientSessionId || null;
  room.participants.delete(socket.id);
  if (room.riskStates) {
    room.riskStates.delete(socket.id);
    if (leavingParticipantId) room.riskStates.delete(leavingParticipantId);
  }
  if (room.voiceStatuses) {
    room.voiceStatuses.delete(socket.id);
    if (leavingParticipantId) room.voiceStatuses.delete(leavingParticipantId);
    io.to(roomCode).emit('room-voice-snapshot', {
      roomCode,
      voiceStatuses: Array.from(room.voiceStatuses.values())
    });
  }
  if (leavingParticipantId && room.activeAnalysisTargetId === leavingParticipantId) {
    room.activeAnalysisTargetId = null;
    room.latestTelemetry = null;
    socket.to(roomCode).emit('active-analysis-target-updated', {
      roomCode,
      activeParticipantId: null,
      reason: 'disconnected'
    });
  }
  if (room.screenShares) {
    let removedSelected = false;
    let removedAny = false;
    for (const [sid, share] of room.screenShares.entries()) {
      if (share.ownerId === socket.id) {
        room.screenShares.delete(sid);
        if (room.screenAnalysisResults) room.screenAnalysisResults.delete(sid);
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
    participantId: leavingParticipantId,
    userName,
    totalParticipants: room.participants.size
  });

  // Notify Host socket(s) to immediately update roster
  for (const p of room.participants.values()) {
    if (p.isHost) {
      io.to(p.socketId).emit('participants-roster-updated', {
        roomCode,
        participantId: leavingParticipantId,
        reason: 'left',
        timestampMs: Date.now()
      });
    }
  }

  // If room is empty or Host left, clean it up
  const shouldEndInDb = room.participants.size === 0 || Boolean(socket.data.isHost);
  if (room.participants.size === 0) {
    rooms.delete(roomCode);
    console.log(`[Room Closed] All participants left room: ${roomCode}`);
  } else {
    console.log(`[Room Updated] Room ${roomCode} remaining participants: ${room.participants.size}/${MAX_ROOM_PARTICIPANTS}`);
  }

  if (socket.data.authToken) {
    callBackendRoomApi('/api/rooms/leave', socket.data.authToken, 'POST', {
      room_code: roomCode,
      end_room: shouldEndInDb,
      participant_id: leavingParticipantId,
      client_session_id: leavingClientSessionId
    }).catch(() => {});

    // Clear temporary voice baseline template when call ends or participant leaves
    const resetBody = {
      session_id: roomCode,
      participant_id: shouldEndInDb ? null : (leavingParticipantId || socket.data.userName || 'local')
    };
    callBackendRoomApi('/api/voice/reset', socket.data.authToken, 'POST', resetBody).catch(() => {});
  }

  socket.leave(roomCode);
  delete socket.data.roomCode;
}

// Fallback for SPA routing if dist exists, else return backend service status JSON
app.get('*', (req, res) => {
  const indexPath = path.join(clientDistPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath, (err) => {
      if (err) {
        res.status(404).send('PulseGuard AI Server active. Frontend build not found.');
      }
    });
  }
  return res.status(200).json({
    status: 'ok',
    service: 'PulseGuard AI Backend Signaling Server',
    fastapiProxy: ENABLE_FASTAPI_PROXY,
    health: '/health'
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
