#!/usr/bin/env bash
set -euo pipefail

export PORT="${PORT:-10000}"
export AUTH_API_URL="${AUTH_API_URL:-http://127.0.0.1:8000}"
export ENABLE_FASTAPI_PROXY="${ENABLE_FASTAPI_PROXY:-true}"

# Start FastAPI AI + MySQL backend on internal loopback port 8000
uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1 &
FASTAPI_PID=$!

# Ensure child terminates cleanly on shutdown
trap 'kill -TERM "$FASTAPI_PID" 2>/dev/null || true' EXIT INT TERM

# Wait briefly for FastAPI readiness before exposing external signaling + proxy traffic
for _ in $(seq 1 45); do
  if ! kill -0 "$FASTAPI_PID" 2>/dev/null; then
    echo "FastAPI process exited unexpectedly during startup."
    exit 1
  fi
  if curl -fsS "http://127.0.0.1:8000/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

# Launch Node.js Socket.IO WebRTC signaling server + FastAPI reverse proxy on public $PORT
exec node /app/signaling/index.js
