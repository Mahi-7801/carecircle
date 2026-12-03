# CareCircle — Project Status

**Tagline:** Care Today. Together Always.
**Stack:** Expo SDK 54 (React Native) · Node.js + Express (TypeScript) · MySQL/MariaDB (XAMPP, port 3306)

## What is built

### ✅ Database (XAMPP MariaDB 10.4, port 3306, database `carecircle`)
- 34 tables + 2 views covering every module in the master prompt:
  auth/family, medicines/schedules/occurrences, alerts/acceptances/calls/outbox,
  check-ins, emergency/SOS, doctors/appointments, tasks, health records,
  expenses, shifts/handovers, documents/permissions, audit logs.
- Constraints: unique occurrence per (schedule, time), one alert per occurrence,
  one acceptance per alert, unique fcm token, unique invite tokens, FK + indexes.
- `database/schema.sql` (idempotent), `database/seed.sql` (demo family + data).

### ✅ Backend (`backend/`, port 4000, `/api/v1`)
- Auth: register / login / refresh (rotation + reuse detection) / logout / me / forgot+reset.
- Families: create, list, members, invites (random tokens, expiry, limited use),
  transactional join with **10-member limit enforcement**, remove/leave (last-admin guard).
- Medicines: CRUD, schedules (daily/weekdays/custom weekdays), today's occurrences,
  confirm taken/skipped with medicine log.
- Alerts: active list, detail (events/acceptance/calls), **atomic acceptance**
  (row lock + unique key → exactly one winner, 409 for the loser),
  call outcomes, separate medicine confirmation, escalate, cancel.
- Check-ins (fine/help + overdue monitor), SOS emergency events (ack/resolve),
  doctors/appointments CRUD, care tasks, health records, expenses (total),
  shifts (conflict prevention + handover), documents (revoke-not-delete + audit).
- Dashboard: single `GET /families/:id/overview` for the Home screen.
- Security: helmet, CORS, request size limits, Zod validation, rate limits
  (global + stricter on auth), IDOR protection via `requireFamily` on every
  family-scoped route, structured error responses, request IDs, health/ready endpoints.
- Workers (in-process, idempotent, restart-safe):
  1. occurrence generator (24h horizon, unique-key dedupe, creates alerts + outbox rows)
  2. notification outbox sender (exponential backoff + jitter, bounded retries,
     delivery records; `log` adapter in dev — FCM hook documented, no fake credentials)
  3. alert escalation (configurable deadline/levels, bounded)
  4. check-in overdue monitor
- Graceful shutdown, DB connection pool, fail-fast startup retry.

### ✅ Mobile app (`carecircle/`, Expo SDK 54)
- See the app README section — full UI built per `docs/API_CONTRACT.md`.

## Demo accounts (seeded)

| Email | Password | Role |
|---|---|---|
| son@carecircle.test | Password123! | ADMIN (Ravi) |
| grandma@carecircle.test | Password123! | SENIOR (Lakshmi) |
| daughter@carecircle.test | Password123! | CAREGIVER (Sunita) |
| grandson@carecircle.test | Password123! | MEMBER (Arjun) |

## Run it

```powershell
# 1. MySQL (XAMPP Control Panel → Start MySQL) — port 3306
# 2. Backend
cd backend
npm install
npm start                 # http://localhost:4000/api/v1
# 3. App
cd carecircle
npx expo start --android
```

## Known gaps / next steps
- FCM push: adapter is pluggable (`NOTIFICATION_ADAPTER=log` in dev); configure
  Firebase Admin env vars for real push (documented in `.env`).
- Document storage: metadata + revocation implemented; object storage backend
  (S3/Railway volume) not wired — no credentials supplied.
- Mail for password reset: token is logged in dev; wire an SMTP provider for prod.
- Native Android/Kotlin app from the master prompt: this project implements the
  Expo (React Native) version as requested; the API/DB layer is platform-agnostic
  and reusable from a native client later.
