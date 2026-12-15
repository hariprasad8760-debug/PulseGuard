/**
 * PulseGuard AI — Python FastAPI Backend Client Service
 *
 * Provides communication with the Python FastAPI service on port 8000.
 * Completely separate from Node.js WebRTC signaling on port 3001.
 */

const API_BASE_URL = (import.meta.env.VITE_API_URL || 'http://localhost:8000')
  .trim()
  .replace(/\/+$/, '');

/**
 * Checks connectivity with the Python FastAPI health endpoint.
 *
 * @returns {Promise<{ available: boolean, data?: object, error?: string }>}
 */
export async function checkBackendHealth() {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);

    const response = await fetch(`${API_BASE_URL}/api/health`, {
      method: 'GET',
      headers: {
        'Accept': 'application/json'
      },
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      return {
        available: false,
        error: `HTTP ${response.status}: ${response.statusText}`
      };
    }

    const data = await response.json();
    if (data && data.status === 'ok') {
      return {
        available: true,
        data
      };
    }

    return {
      available: false,
      error: 'Invalid response format from backend'
    };
  } catch (err) {
    return {
      available: false,
      error: err.name === 'AbortError' ? 'Connection timed out' : 'Backend unavailable'
    };
  }
}

/**
 * Retrieves the implementation status of all backend AI modules.
 *
 * @returns {Promise<{ success: boolean, data?: object, error?: string }>}
 */
export async function getBackendStatus() {
  try {
    const response = await fetch(`${API_BASE_URL}/api/status`, {
      method: 'GET',
      headers: {
        'Accept': 'application/json'
      }
    });

    if (!response.ok) {
      return { success: false, error: `HTTP ${response.status}` };
    }

    const data = await response.json();
    return { success: true, data };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Validates analysis contract against the backend.
 *
 * @param {object} payload
 * @returns {Promise<{ status: string, message: string }>}
 */
export async function requestAnalysis(payload) {
  try {
    const response = await fetch(`${API_BASE_URL}/api/analyze`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    const data = await response.json();
    return {
      statusCode: response.status,
      ...data
    };
  } catch (err) {
    return {
      statusCode: 503,
      status: 'error',
      message: 'Failed to reach AI analysis service.'
    };
  }
}

function buildAuthHeaders(extra = {}) {
  const token = getAuthToken();
  return {
    Accept: 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra
  };
}

export { API_BASE_URL };

/**
 * Sends a captured webcam frame to the OpenCV & MediaPipe face detection API.
 *
 * @param {string} frameBase64 - Base64 encoded JPEG or PNG image
 * @param {string} [roomCode] - Optional room session identifier
 * @returns {Promise<{ success: boolean, data?: object, error?: string }>}
 */
export async function detectFaceFromFrame(frameBase64, roomCode = null) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);

    const response = await fetch(`${API_BASE_URL}/api/face/detect`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        frame_base64: frameBase64,
        room_code: roomCode
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      return {
        success: false,
        statusCode: response.status,
        forbidden: response.status === 403,
        error: errData.detail || `HTTP ${response.status}: ${response.statusText}`
      };
    }

    const data = await response.json();
    return {
      success: true,
      data
    };
  } catch (err) {
    return {
      success: false,
      error: err.name === 'AbortError' ? 'Analysis timed out' : 'Backend unavailable'
    };
  }
}

/**
 * Sends a temporal sequence of face ROI frames to the PhysNet rPPG analysis API.
 *
 * @param {Array<{ frame_base64: string, timestamp_ms?: number }>} frames - Sequence of frames
 * @param {number} [fps] - Optional client estimated capture frame rate
 * @param {string} [sessionId] - Optional room or call identifier
 * @returns {Promise<{ success: boolean, data?: object, error?: string }>}
 */
export async function analyzeRPPGSequence(frames, fps = null, sessionId = null) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    const response = await fetch(`${API_BASE_URL}/api/rppg/analyze`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        frames,
        fps,
        session_id: sessionId
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      return {
        success: false,
        statusCode: response.status,
        forbidden: response.status === 403,
        error: errData.detail || `HTTP ${response.status}: ${response.statusText}`
      };
    }

    const data = await response.json();
    return {
      success: true,
      data
    };
  } catch (err) {
    return {
      success: false,
      error: err.name === 'AbortError' ? 'rPPG analysis timed out' : 'AI backend unavailable'
    };
  }
}

/**
 * Sends a single captured face frame to the pretrained EfficientNet-B4 deepfake CNN API.
 *
 * @param {string} frameBase64 - Base64 encoded JPEG or PNG frame
 * @param {object|null} [boundingBox] - Optional normalized face bounding box {x, y, width, height}
 * @param {string|null} [sessionId] - Optional room or call identifier
 * @returns {Promise<{ success: boolean, unavailable?: boolean, data?: object, error?: string }>}
 */
export async function analyzeDeepfakeFrame(frameBase64, boundingBox = null, sessionId = null) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    const response = await fetch(`${API_BASE_URL}/api/deepfake/analyze`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        frame_base64: frameBase64,
        bounding_box: boundingBox,
        session_id: sessionId
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      return {
        success: false,
        statusCode: response.status,
        forbidden: response.status === 403,
        unavailable: response.status === 503,
        error: errData.detail || `HTTP ${response.status}: ${response.statusText}`
      };
    }

    const data = await response.json();
    return {
      success: true,
      data
    };
  } catch (err) {
    return {
      success: false,
      unavailable: true,
      error: err.name === 'AbortError' ? 'Deepfake CNN timed out' : 'Model Unavailable'
    };
  }
}

/**
 * Shared JSON POST helper with timeout and Bearer auth headers for AI endpoints.
 */
async function postAiJson(path, payload, timeoutMs = 8000, label = 'Analysis') {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      return {
        success: false,
        statusCode: response.status,
        forbidden: response.status === 403,
        unavailable: response.status === 503,
        error: errData.detail || `HTTP ${response.status}: ${response.statusText}`
      };
    }

    const data = await response.json();
    return { success: true, data };
  } catch (err) {
    return {
      success: false,
      unavailable: true,
      error: err.name === 'AbortError' ? `${label} timed out` : 'AI backend unavailable'
    };
  }
}

export async function analyzeTemporalSequence(payload) {
  return postAiJson('/api/temporal/analyze', payload, 8000, 'Temporal analysis');
}

export async function resetTemporalSession(sessionId, participantId = null) {
  try {
    await fetch(`${API_BASE_URL}/api/temporal/reset`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ session_id: sessionId || 'default', participant_id: participantId })
    });
  } catch {
    // Non-blocking cleanup failure
  }
}

export async function analyzeLipSequence(payload) {
  return postAiJson('/api/lip/analyze', payload, 8000, 'Lip analysis');
}

export async function resetLipSession(sessionId, participantId = null) {
  try {
    await fetch(`${API_BASE_URL}/api/lip/reset`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ session_id: sessionId || 'default', participant_id: participantId })
    });
  } catch {
    // Non-blocking cleanup failure
  }
}

export async function analyzeGazeSequence(payload) {
  return postAiJson('/api/gaze/analyze', payload, 8000, 'Eye gaze analysis');
}

export async function resetGazeSession(sessionId, participantId = null) {
  try {
    await fetch(`${API_BASE_URL}/api/gaze/reset`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ session_id: sessionId || 'default', participant_id: participantId })
    });
  } catch {
    // Non-blocking cleanup failure
  }
}

export async function assessRiskState(payload) {
  return postAiJson('/api/risk/assess', payload, 8000, 'Risk assessment');
}

export async function getLatestRiskAssessment(sessionId, participantId = null) {
  try {
    const qs = participantId ? `?participant_id=${encodeURIComponent(participantId)}` : '';
    const response = await fetch(`${API_BASE_URL}/api/risk/latest/${encodeURIComponent(sessionId || 'default')}${qs}`, {
      method: 'GET',
      headers: buildAuthHeaders()
    });
    if (!response.ok) return { success: false, statusCode: response.status, error: `HTTP ${response.status}` };
    return { success: true, data: await response.json() };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function resetRiskSession(sessionId, participantId = null) {
  try {
    await fetch(`${API_BASE_URL}/api/risk/reset`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ session_id: sessionId || 'default', participant_id: participantId })
    });
  } catch {
    // Non-blocking cleanup failure
  }
}

export async function analyzeScreenFrame(payload) {
  return postAiJson('/api/screen/analyze', payload, 8000, 'Screen analysis');
}

export async function resetScreenSession(sessionId, sourceId = null) {
  try {
    await fetch(`${API_BASE_URL}/api/screen/reset`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ session_id: sessionId || 'default', source_id: sourceId })
    });
  } catch {
    // Non-blocking cleanup failure
  }
}

/**
 * Stores authenticated user credentials and expiration cleanly in localStorage.
 */
export function saveAuthSession({ token, user, expiresAt = null }) {
  if (!token || !user?.name) return;
  localStorage.setItem('pg_auth_token', token);
  localStorage.setItem('pg_user_name', user.name);
  localStorage.setItem('pg_user_email', user.email || '');
  localStorage.setItem('pg_user_role', user.role || 'Participant');
  if (user.id !== undefined && user.id !== null) {
    localStorage.setItem('pg_user_id', String(user.id));
  }
  if (expiresAt) {
    localStorage.setItem('pg_auth_expires_at', String(expiresAt));
  } else {
    localStorage.removeItem('pg_auth_expires_at');
  }
}

/**
 * Clears authentication session tokens locally.
 */
export function clearLocalAuthSession() {
  localStorage.removeItem('pg_auth_token');
  localStorage.removeItem('pg_user_id');
  localStorage.removeItem('pg_user_name');
  localStorage.removeItem('pg_user_email');
  localStorage.removeItem('pg_user_role');
  localStorage.removeItem('pg_auth_expires_at');
}

/**
 * Retrieves the currently authenticated user profile from local storage.
 * Returns null (Guest Participant mode) if missing, guest token, or locally expired.
 *
 * @returns {{ id?: number, name: string, email: string, role: string, token: string, expiresAt?: number } | null}
 */
export function getCurrentUser() {
  const token = localStorage.getItem('pg_auth_token');
  const idRaw = localStorage.getItem('pg_user_id');
  const name = localStorage.getItem('pg_user_name');
  const email = localStorage.getItem('pg_user_email');
  const role = localStorage.getItem('pg_user_role');
  const expiresAtRaw = localStorage.getItem('pg_auth_expires_at');

  if (!token || !name || token.startsWith('pg_guest_') || !token.startsWith('pg_sec_')) {
    return null;
  }

  if (expiresAtRaw) {
    const expiresAt = Number(expiresAtRaw);
    if (!Number.isNaN(expiresAt) && Date.now() / 1000 >= expiresAt) {
      clearLocalAuthSession();
      return null;
    }
  }

  return {
    id: idRaw ? Number(idRaw) : null,
    token,
    name,
    email: email || '',
    role: role || 'Participant',
    expiresAt: expiresAtRaw ? Number(expiresAtRaw) : null
  };
}

/**
 * Returns raw authentication token if currently valid.
 */
export function getAuthToken() {
  return getCurrentUser()?.token || null;
}

/**
 * Validates the current session token directly against FastAPI GET /api/auth/verify.
 * Handles expired or revoked sessions by clearing local credentials cleanly.
 */
export async function verifyAuthSession() {
  const user = getCurrentUser();
  if (!user?.token) {
    return { authenticated: false, expired: false, error: 'Not logged in' };
  }

  try {
    const response = await fetch(`${API_BASE_URL}/api/auth/verify`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${user.token}`,
        Accept: 'application/json'
      }
    });

    if (response.ok) {
      const data = await response.json();
      if (data?.authenticated && data?.user) {
        saveAuthSession({ token: user.token, user: data.user, expiresAt: data.expires_at });
        return { authenticated: true, user: { ...data.user, token: user.token, expiresAt: data.expires_at } };
      }
    }

    if (response.status === 401) {
      const errData = await response.json().catch(() => ({}));
      const detail = errData?.detail || 'Session expired or invalid.';
      clearLocalAuthSession();
      return {
        authenticated: false,
        expired: detail.toLowerCase().includes('expired'),
        error: detail
      };
    }

    return { authenticated: true, user, unverified: true };
  } catch {
    // Keep existing local session only if transient network hiccup; backend room endpoints still guard real actions
    return { authenticated: true, user, offlineCheck: true };
  }
}

/**
 * Clears authentication session tokens both on backend and locally.
 */
export function logoutUser() {
  const token = localStorage.getItem('pg_auth_token');
  if (token && token.startsWith('pg_sec_')) {
    fetch(`${API_BASE_URL}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json'
      }
    }).catch(() => {});
  }
  clearLocalAuthSession();
}

/**
 * Returns whether an authenticated (non-guest, non-expired) user session is active.
 *
 * @returns {boolean}
 */
export function isAuthenticated() {
  return Boolean(getCurrentUser());
}

async function authenticatedFetchJson(endpoint, options = {}) {
  const token = getAuthToken();
  if (!token) {
    return { success: false, unauthorized: true, error: 'Authentication required. Please log in.' };
  }

  try {
    const res = await fetch(`${API_BASE_URL}${endpoint}`, {
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
        Authorization: `Bearer ${token}`
      }
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      clearLocalAuthSession();
      return {
        success: false,
        unauthorized: true,
        expired: (data?.detail || '').toLowerCase().includes('expired'),
        error: data?.detail || 'Session expired. Please log in again.'
      };
    }
    if (!res.ok) {
      return { success: false, statusCode: res.status, error: data?.detail || data?.message || `HTTP ${res.status}` };
    }
    return { success: true, data };
  } catch (err) {
    return { success: false, error: err?.message || 'Network error reaching backend.' };
  }
}

export async function fetchCurrentUserProfile() {
  return authenticatedFetchJson('/api/auth/me', { method: 'GET' });
}

export async function createRoomRecord({ userName, maxParticipants = 5 }) {
  return authenticatedFetchJson('/api/rooms/create', {
    method: 'POST',
    body: JSON.stringify({ user_name: userName, max_participants: maxParticipants })
  });
}

export async function joinRoomRecord({ roomCode, userName }) {
  return authenticatedFetchJson('/api/rooms/join', {
    method: 'POST',
    body: JSON.stringify({ room_code: roomCode, user_name: userName })
  });
}

export async function leaveRoomRecord({ roomCode, endRoom = false }) {
  if (!roomCode) return { success: false };
  return authenticatedFetchJson('/api/rooms/leave', {
    method: 'POST',
    body: JSON.stringify({ room_code: roomCode, end_room: Boolean(endRoom) })
  });
}

export async function fetchMyRooms() {
  return authenticatedFetchJson('/api/rooms/my-rooms', { method: 'GET' });
}

export async function fetchInterviewHistory() {
  return authenticatedFetchJson('/api/interviews/history', { method: 'GET' });
}

export async function fetchInterviewDetail(interviewId) {
  return authenticatedFetchJson(`/api/interviews/${encodeURIComponent(interviewId)}`, { method: 'GET' });
}

export const INTERVIEW_ANALYSIS_OPTIONS = [
  { key: 'face_liveness', label: 'Face & PhysNet rPPG Liveness', shortLabel: 'Face & Liveness' },
  { key: 'deepfake', label: 'Deepfake CNN Detection', shortLabel: 'Deepfake CNN' },
  { key: 'temporal', label: 'Temporal & Head Pose Analysis', shortLabel: 'Temporal & Head' },
  { key: 'lip', label: 'Lip Movement Analysis', shortLabel: 'Lip Movement' },
  { key: 'screen', label: 'Screen Analysis', shortLabel: 'Screen Analysis' },
  { key: 'eye', label: 'Eye Calibration & Eye Alerts', shortLabel: 'Eye Analysis' },
  { key: 'voice', label: 'Voice Baseline & Voice Alerts', shortLabel: 'Voice Analysis' }
];

export const ALL_ANALYSIS_KEYS = INTERVIEW_ANALYSIS_OPTIONS.map((opt) => opt.key);

export async function deleteInterviewHistory(interviewId) {
  return authenticatedFetchJson(`/api/interviews/${encodeURIComponent(interviewId)}`, { method: 'DELETE' });
}

export async function bulkDeleteInterviewHistory(interviewIds) {
  return authenticatedFetchJson('/api/interviews/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ interview_ids: interviewIds })
  });
}

export async function fetchRoomParticipants(roomCode) {
  return authenticatedFetchJson(`/api/rooms/${encodeURIComponent(roomCode)}/participants`, { method: 'GET' });
}

export async function updateRoomSecurityPermission(roomCode, targetUserId, canViewSecurity) {
  return authenticatedFetchJson(`/api/rooms/${encodeURIComponent(roomCode)}/permissions`, {
    method: 'POST',
    body: JSON.stringify({
      target_user_id: Number(targetUserId),
      can_view_security: Boolean(canViewSecurity)
    })
  });
}

export async function fetchMyRoomPermissions(roomCode) {
  return authenticatedFetchJson(`/api/rooms/${encodeURIComponent(roomCode)}/my-permissions`, { method: 'GET' });
}

export async function verifyEyeCalibrationStep(payload) {
  return postAiJson('/api/calibration/eye/step', payload, 8000, 'Eye calibration');
}

export async function monitorEyeCalibration(payload) {
  return postAiJson('/api/calibration/eye/monitor', payload, 6000, 'Eye monitor');
}

export async function resetEyeCalibration(sessionId, participantId = null) {
  try {
    await fetch(`${API_BASE_URL}/api/calibration/eye/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ session_id: sessionId || 'default', participant_id: participantId })
    });
  } catch {}
}

export async function enrollVoiceBaseline(payload) {
  return postAiJson('/api/voice/baseline', payload, 12000, 'Voice baseline');
}

export async function verifyVoiceSegment(payload) {
  return postAiJson('/api/voice/verify', payload, 8000, 'Voice verification');
}

export async function resetVoiceBaseline(sessionId, participantId = null) {
  try {
    await fetch(`${API_BASE_URL}/api/voice/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ session_id: sessionId || 'default', participant_id: participantId })
    });
  } catch {}
}


