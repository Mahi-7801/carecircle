# carecircle

CareCircle is a family elder-care coordination platform with an Express + TypeScript + MySQL backend (`backend/`), an Expo / React Native mobile app (`carecircle/`), and MySQL schema definitions (`database/`).

## Repository Structure

- `backend/` — REST API, WebSocket real-time hub, medicine/SOS escalation workers, and automatic MySQL schema bootstrap
- `carecircle/` — Expo / React Native application (medicine tracking, real-time family chat, live SOS map & voice alerts, subscriptions)
- `database/schema.sql` — MySQL schema (mirrored at `backend/sql/schema.sql` for standalone backend deployments)
- `docs/` — API contract and development status docs

## Deploy Backend + MySQL on Railway

1. Create a new project on [Railway](https://railway.com/new) and select **Deploy from GitHub Repo** -> `Mahi-7801/carecircle`.
   - Works out-of-the-box from the repository root (`railway.toml`), or with Root Directory set to `backend` (`backend/railway.json`).
2. Add a **MySQL** service in the same Railway project (`+ New` -> `Database` -> `MySQL`).
3. Link the MySQL database to the backend service by adding a **Reference Variable** in the backend service's **Variables** tab:
   - `MYSQL_URL` -> `${{MySQL.MYSQL_URL}}` (or `DATABASE_URL` / `MYSQLHOST`, `MYSQLPORT`, `MYSQLUSER`, `MYSQLPASSWORD`, `MYSQLDATABASE` — all are read automatically by `backend/src/config/env.ts`).
4. Set production secrets in the backend service **Variables**:
   - `NODE_ENV=production`
   - `JWT_ACCESS_SECRET` (32+ random characters)
   - `JWT_REFRESH_SECRET` (32+ random characters)
   - `EVIDENCE_SIGNING_SECRET` (32+ random characters)
   - `ADMIN_EMAIL` / `ADMIN_PASSWORD` (for admin portal access)
5. On first startup against an empty Railway MySQL database, `ensureCoreSchema()` automatically applies all core tables and views from `schema.sql` before running incremental migrations — no manual SQL import needed.
6. Generate a public domain in Railway **Networking** (healthcheck endpoint: `/health`) and configure the mobile app with:
   ```env
   EXPO_PUBLIC_API_URL=https://<your-railway-domain>/api/v1
   ```
