# TableTurn – Kitchen Order and Dispatch System

Kitchen Order and Dispatch Management System built for **Bowlful Kitchens Pvt. Ltd., Bengaluru** (HSR Layout & Whitefield) by **Team No 2 — LogicVeda**.

## Live Deployment (Render)
- **Frontend UI:** https://tableturn-frontend-urk1.onrender.com
- **Backend API Health Check:** https://tableturn-backend-4l1t.onrender.com/health
- **Project Report PDF:** https://drive.google.com/file/d/1_R9pdoxAYWK-L5QiLv4wr4gTVd6pnitk/view?usp=sharing

*(Note: Render free tier may take ~30–50 seconds to wake up on the first request after inactivity.)*

## Technology Stack
- **Frontend:** React 18 + TypeScript 7 + Vite 8 + `oxlint`
- **Backend:** Node.js 22 + Express 5 + TypeScript (ESM / NodeNext)
- **Database Schema:** PostgreSQL + Prisma (`database/prisma/schema.prisma`)
- **Queue / Real-time (planned integration):** Redis + BullMQ + Socket.io
- **CI/CD & Hosting:** GitHub Actions (`.github/workflows/ci.yml`), Docker Compose (`docker-compose.yml`), Render Blueprint (`render.yaml` with `/health` on port `5000`)

## Project Structure
- `frontend/` – React Order Creation & Tablet Reconnect Recovery Desk (`App.tsx`, `utils/kitchenReconnect.ts`, `Dockerfile`)
- `backend/` – Express 5 API (`/health`, `/api/v1/orders`, `/api/v1/kitchen`), monotonic event log, `15/15` automated tests, `Dockerfile`
- `database/prisma/schema.prisma` – Multi-tenant Prisma schema aligned to **SDD v1.4 (`LV/DEL/SDD/2026-144`)**
- `docs/DECISION_LOG.md` – Confirmed decisions (`C-01`–`C-10`), assumptions (`A-01`–`A-08`), pending items (`P-01`–`P-12`), and canonical CR-01 Plan of Record
- `docs/API_DOCS.md` – Full REST API documentation & error reference

## Quick Start (Local)
```powershell
# 1. Backend (port 5000)
cd backend
npm ci
npm test          # 15/15 unit + end-to-end screen-disconnect recovery tests
npm run dev       # http://localhost:5000/health

# 2. Frontend (separate terminal, port 5173)
cd frontend
npm ci
npx vite build    # production build check
npm run dev       # http://localhost:5173
```

## Docker Compose & Render Deployment
```powershell
docker compose up --build
```
- Backend health check: `GET http://localhost:5000/health`
- Frontend UI: `http://localhost:5173`
- **Render Blueprint:** Connect this repo on Render using [render.yaml](render.yaml) — `tableturn-backend` uses `healthCheckPath: /health` on port `5000`.

## Implemented Features (Merged to `main`)
- **PR #1 (`4d1a5fe`):** Express 5 `/health`, Dockerfile, Prisma schema, `DECISION_LOG.md`, **Order Creation API** (`COUNTER`, `CAPTAIN`, `TABLE_QR`, `ORDER_DESK`, `WEBSITE`, `PHONE`, `APP_1`, `APP_2` with server-side paise totals, per-kitchen sold-out `409`, cross-tenant `404`, masked `**XX` code), **Kitchen Event Log & Reconnect Catch-Up API**, and end-to-end disconnect recovery test (`15/15` passing).
- **PR #2 (`f872d9e`):** **React 18 Order Creation & Reconnect Recovery Desk** wired to port `5000` with `Simulate Drop` / `Reconnect & Catch Up` (`oxlint` 0 warnings/errors, Vite 8 build clean).
- See [docs/API_DOCS.md](docs/API_DOCS.md) for every endpoint and sample payload.
