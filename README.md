# PulseGuard AI — Real-Time Deepfake & Liveness Video Security Platform

PulseGuard AI is cleanly separated into **`frontend/`** (for **Vercel**) and **`backend/`** (for **Render**).

---

## 📁 Project Structure

```text
pluseguard/
├── frontend/                  # React + Vite + Tailwind CSS app (Deploy to Vercel)
│   ├── src/                   # Pages, components, WebRTC hook, API & Socket.IO clients
│   ├── package.json
│   ├── vite.config.js
│   ├── vercel.json            # SPA fallback routing for Vercel
│   └── .env.example           # VITE_API_URL & VITE_SOCKET_URL template
├── backend/                   # Unified Backend (Deploy to Render)
│   ├── app/                   # Python FastAPI REST API, MySQL SQLAlchemy ORM & AI models
│   ├── signaling/             # Node.js Express + Socket.IO WebRTC signaling (+ FastAPI proxy)
│   ├── tests/                 # Automated pytest suite
│   ├── Dockerfile             # Single-container Render build (FastAPI + Node.js Signaling)
│   ├── start.sh               # Startup script launching uvicorn + signaling/index.js
│   ├── requirements.txt       # Python dependencies
│   └── .env.example           # Backend MySQL, CORS & SMTP environment variables
├── render.yaml                # Render Blueprint targeting backend/Dockerfile
├── package.json               # Local full-stack dev scripts
└── run.bat                    # Windows one-click local launcher
```

---

## 🚀 Deployment Guide (Vercel + Render)

### 1. Deploy Backend (`backend/`) on Render
1. Push this repository to GitHub (`.gitignore` excludes `venv/`, `node_modules/`, and `.env` secrets).
2. In **Render**, click **New + -> Web Service** (or **New + -> Blueprint** using `render.yaml`).
3. Set **Root Directory** to `backend` and **Language / Runtime** to **Docker** (`backend/Dockerfile`).
4. Set Render **Environment Variables** (connecting to your hosted MySQL database such as Aiven, Railway, or Cloud MySQL):
   - `DATABASE_URL` *(or `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE=pulseguard_ai`)*
   - `CORS_ORIGINS` = `https://your-project.vercel.app`
   - `CORS_ORIGIN_REGEX` = `^https://.*\.vercel\.app$`
   - `FRONTEND_URL` = `https://your-project.vercel.app`
5. Copy your deployed Render service URL (e.g. `https://pulseguard-backend.onrender.com`). It serves both `/api/*` (FastAPI + MySQL + AI) and `/socket.io/*` (WebRTC signaling).

### 2. Deploy Frontend (`frontend/`) on Vercel
1. In **Vercel**, import the same GitHub repository.
2. Set **Root Directory** to `frontend` (Framework Preset: **Vite**, Build Command: `npm run build`, Output Directory: `dist`).
3. Add Vercel **Environment Variables**:
   - `VITE_API_URL` = `https://your-render-backend.onrender.com`
   - `VITE_SOCKET_URL` = `https://your-render-backend.onrender.com`
4. Deploy!

---

## 💻 Running Locally

Start all local services (Vite on `:3000`, Signaling on `:3001`, FastAPI on `:8000`):
```bash
npm run dev
```
Or run tests:
```bash
npm run backend:test
```
