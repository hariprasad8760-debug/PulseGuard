/**
 * PulseGuard AI — Python FastAPI Backend Client Service
 *
 * Provides communication with the Python FastAPI service on port 8000.
 * Completely separate from Node.js WebRTC signaling on port 3001.
 */

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000';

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
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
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
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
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
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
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
 * Shared JSON POST helper with timeout for AI endpoints.
 */
async function postAiJson(path, payload, timeoutMs = 8000, label = 'Analysis') {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      return {
        success: false,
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
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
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
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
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
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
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
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) return { success: false, error: `HTTP ${response.status}` };
    return { success: true, data: await response.json() };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function resetRiskSession(sessionId, participantId = null) {
  try {
    await fetch(`${API_BASE_URL}/api/risk/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ session_id: sessionId || 'default', participant_id: participantId })
    });
  } catch {
    // Non-blocking cleanup failure
  }
}

/**
 * Retrieves the currently authenticated user profile from local storage.
 *
 * @returns {{ name: string, email: string, role: string, token: string } | null}
 */
export function getCurrentUser() {
  const token = localStorage.getItem('pg_auth_token');
  const name = localStorage.getItem('pg_user_name');
  const email = localStorage.getItem('pg_user_email');
  const role = localStorage.getItem('pg_user_role');

  if (!token || !name) {
    return null;
  }

  return { token, name, email: email || '', role: role || 'Participant' };
}

/**
 * Clears authentication session tokens.
 */
export function logoutUser() {
  localStorage.removeItem('pg_auth_token');
  localStorage.removeItem('pg_user_name');
  localStorage.removeItem('pg_user_email');
  localStorage.removeItem('pg_user_role');
}

/**
 * Returns whether a user session is active.
 *
 * @returns {boolean}
 */
export function isAuthenticated() {
  return Boolean(localStorage.getItem('pg_auth_token'));
}


