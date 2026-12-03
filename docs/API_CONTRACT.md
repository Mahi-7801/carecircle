# CareCircle API Contract (v1)

Base URL: `http://<host>:4000/api/v1`
All request/response bodies are JSON. Timestamps are UTC ISO strings (or `YYYY-MM-DD HH:mm:ss` UTC for scheduled times).

## Conventions

Success: the resource object directly (single) or `{ "items": [...], "total": n }` (list).
Error: `{ "error": { "code": "SNAKE_CASE_CODE", "message": "Human readable", "details": {} } }`

HTTP codes: 400 invalid input, 401 unauthenticated, 403 forbidden, 404 not found, 409 conflict, 429 rate limit, 500 server error.

Auth: `Authorization: Bearer <accessToken>` (15 min). Refresh token (30 days) returned on register/login/refresh.

## Auth

- `POST /auth/register` `{ email, password, fullName, phone? }` → `{ user, accessToken, refreshToken }`
- `POST /auth/login` `{ email, password }` → `{ user, accessToken, refreshToken }`
- `POST /auth/refresh` `{ refreshToken }` → `{ accessToken, refreshToken }`
- `POST /auth/logout` `{ refreshToken }` → `{ ok: true }`
- `GET /auth/me` → `{ user }` (user: `{ id, email, phone, fullName, locale, timezone, easyMode, ttsEnabled }`)

## Families

- `POST /families` `{ name }` → family (creator = ADMIN member). Max 10 active members enforced server-side.
- `GET /families` → `{ items: [family...] }`
- `GET /families/:familyId` → family + `{ members: [...] }`
- `GET /families/:familyId/members` → `{ items: [{ id, userId, role, status, fullName, email, phone }] }`
- `POST /families/:familyId/invites` `{ role?, email?, expiresInHours? }` → `{ token, expiresAt, url }`
- `POST /invites/join` `{ token }` → family
- `DELETE /families/:familyId/members/:memberId` → `{ ok: true }` (admin only; cannot remove last admin)

## Medicines

- `POST /families/:familyId/medicines` `{ name, dosage?, instructions?, foodNote?, doctorName?, startDate?, endDate?, notes?, seniorUserId? }`
- `GET /families/:familyId/medicines` → `{ items }`
- `GET /medicines/:medicineId` → medicine + `{ schedules: [...] }`
- `PATCH /medicines/:medicineId` partial fields
- `DELETE /medicines/:medicineId` → `{ ok: true }`
- `POST /medicines/:medicineId/schedules` `{ label?, timeOfDay: "HH:MM:SS", recurrence: "DAILY"|"WEEKDAYS"|"CUSTOM", weekdays?: [1-7], startDate, endDate? }`
- `PATCH /schedules/:scheduleId` partial → schedule
- `DELETE /schedules/:scheduleId` → `{ ok: true }`
- `GET /families/:familyId/medicines/today?date=YYYY-MM-DD` → `{ items: [{ occurrenceId, medicineId, name, dosage, foodNote, scheduledAt, status, time, takenBy, takenAt }] }`
- `POST /occurrences/:occurrenceId/confirm` `{ status: "TAKEN"|"SKIPPED", note? }` → occurrence

## Alerts (critical)

- `GET /alerts/active` → `{ items: [alert...] }`
- `GET /alerts/:alertId` → alert + `{ events, acceptance, calls }`
  - alert: `{ id, familyId, familyName, type, status, escalationLevel, scheduledAt, deadlineAt, medicine: { id, name, dosage }, seniorName, occurrenceStatus }`
  - acceptance: `{ memberId, memberName, acceptedAt } | null`
- `POST /alerts/:alertId/accept` → 200 `{ alert, acceptance }` if won; **409 CONFLICT** `{ error: { code: "ALREADY_ACCEPTED", message } }` if someone else already accepted (atomic — only one winner).
- `POST /alerts/:alertId/call-updates` `{ outcome: "ANSWERED"|"NO_ANSWER"|"UNABLE_TO_CALL"|"FOLLOW_UP_REQUIRED", note? }` → call record
- `POST /alerts/:alertId/resolve` `{ medicineStatus: "CONFIRMED"|"UNCONFIRMED"|"FOLLOW_UP_REQUIRED", note? }` → alert
- `POST /alerts/:alertId/escalate` → alert (admin/caregiver)
- `POST /alerts/:alertId/cancel` → alert

## Check-ins

- `POST /families/:familyId/check-ins` `{ period: "MORNING"|"AFTERNOON"|"NIGHT", expectedAt }` → check-in
- `GET /families/:familyId/check-ins?from=&to=` → `{ items }`
- `POST /check-ins/:checkInId/respond` `{ response: "FINE"|"NEEDS_HELP", note? }` → check-in

## SOS / Emergency

- `POST /families/:familyId/emergency` `{ type?, message?, latitude?, longitude?, locationShared? }` → event (status ACTIVE)
- `GET /families/:familyId/emergency` → `{ items }`
- `POST /emergency/:eventId/ack` → event
- `POST /emergency/:eventId/resolve` `{ status: "RESOLVED"|"FALSE_ALARM" }` → event

## Doctors & Appointments

- `POST /families/:familyId/doctors` `{ name, specialty?, hospital?, phone?, email?, notes? }`
- `GET /families/:familyId/doctors` → `{ items }`
- `PATCH /doctors/:doctorId`, `DELETE /doctors/:doctorId`
- `POST /families/:familyId/appointments` `{ doctorId?, doctorName?, hospital?, appointmentAt, reason?, notes?, remindBeforeMin? }`
- `GET /families/:familyId/appointments?status=` → `{ items }`
- `PATCH /appointments/:appointmentId` `{ status?, appointmentAt?, ... }`
- `DELETE /appointments/:appointmentId`

## Care tasks

- `POST /families/:familyId/tasks` `{ title, description?, assignedTo?, dueAt?, priority? }`
- `GET /families/:familyId/tasks?status=` → `{ items }`
- `PATCH /tasks/:taskId` `{ status?, assignedTo?, priority?, dueAt?, title?, description? }` (COMPLETED sets completedAt)
- `DELETE /tasks/:taskId`

## Health records

- `POST /families/:familyId/health-records` `{ userId, kind, valueNum1?, valueNum2?, unit?, note?, measuredAt }`
- `GET /families/:familyId/health-records?userId=&kind=&from=&to=` → `{ items }`
- `DELETE /health-records/:recordId`

## Expenses

- `POST /families/:familyId/expenses` `{ category, amount, spentOn, paidBy, description?, notes? }`
- `GET /families/:familyId/expenses?from=&to=&category=` → `{ items, total }`
- `DELETE /expenses/:expenseId`

## Care shifts

- `POST /families/:familyId/shifts` `{ memberId, startsAt, endsAt, notes? }`
- `GET /families/:familyId/shifts?from=&to=` → `{ items }`
- `PATCH /shifts/:shiftId` `{ status?, notes?, startsAt?, endsAt? }`
- `DELETE /shifts/:shiftId`
- `POST /shifts/:shiftId/handover` `{ toMember, notes }`

## Documents

- `POST /families/:familyId/documents` `{ title, category, fileName, contentType, sizeBytes }` (metadata only in dev; returns document)
- `GET /families/:familyId/documents` → `{ items }`
- `DELETE /documents/:documentId` (sets isRevoked)

## Devices

- `POST /devices/register` `{ fcmToken, platform?, deviceName?, appVersion? }` → device
- `DELETE /devices/:deviceId` → `{ ok: true }`

## Dashboard

- `GET /families/:familyId/overview` →
```json
{
  "family": { "id": 1, "name": "Devi Family" },
  "todayMedicines": [{ "occurrenceId", "medicineId", "name", "dosage", "time", "scheduledAt", "status" }],
  "activeAlerts": [{ "id", "status", "scheduledAt", "medicineName", "seniorName" }],
  "pendingTasks": [{ "id", "title", "dueAt", "priority", "assignedToName" }],
  "upcomingAppointments": [{ "id", "appointmentAt", "doctorName", "reason" }],
  "lowStock": [{ "id", "name", "quantity", "unit", "refillThreshold" }],
  "pendingCheckIns": [{ "id", "period", "expectedAt" }],
  "memberCount": 4
}
```

## Workers (backend-internal, run in-process)

- Occurrence generator: every 60s, creates `schedule_occurrences` for upcoming schedule times (idempotent via unique key) and one `family_alerts` row per occurrence (unique on occurrenceId), enqueues `notification_outbox` rows (idempotencyKey = `alert:{alertId}:created`).
- Outbox sender: every 15s, picks PENDING rows with `next_attempt_at <= now`, attempts delivery via notification adapter (log adapter in dev), records `notification_deliveries`, exponential backoff with jitter, max attempts.
- Escalation: every 60s, PENDING alerts older than `deadline_at` (default 10 min) escalate level++ and re-notify (bounded by escalation level max 3).
- Check-in overdue: marks EXPECTED past-due check-ins OVERDUE and notifies caregivers.

## Notes for frontend

- Access token stored in memory + SecureStore (expo-secure-store); refresh token in SecureStore.
- On 401 → try refresh once → retry request; on refresh failure → logout.
- Family-scoped data requires a selected family (store `familyId` after login; first family auto-selected).
- Alert accept returns 409 when another member won — show "Your family member has accepted this reminder." with member name.
