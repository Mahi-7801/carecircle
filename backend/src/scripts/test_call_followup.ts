import { pool } from '../config/db.js';

const BASE = 'http://localhost:4000/api/v1';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${detail}`); }
}

async function call(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, data: json };
}

async function login(email: string, password: string): Promise<string> {
  const res = await call('/auth/login', { method: 'POST', body: { email, password } });
  if (res.status !== 200) throw new Error(`login failed ${JSON.stringify(res.data)}`);
  return res.data.accessToken;
}

async function freshAlert(): Promise<number> {
  const [med] = await pool.execute(
    `INSERT INTO medicines (family_id, senior_user_id, name, dosage, status, created_by)
     VALUES (1, 1, 'Workflow Test Medicine', '1 tablet', 'ACTIVE', 2)`
  );
  const medId = Number((med as any).insertId);
  const [sched] = await pool.execute(
    `INSERT INTO medicine_schedules (medicine_id, label, time_of_day, recurrence, start_date)
     VALUES (?, 'Test', '12:00:00', 'DAILY', CURDATE())`,
    [medId]
  );
  const scheduleId = Number((sched as any).insertId);
  const when = new Date(Date.now() + 3600_000 + Math.floor(Math.random() * 100000)).toISOString().slice(0, 19).replace('T', ' ');
  const [occ] = await pool.execute(
    `INSERT INTO schedule_occurrences (schedule_id, medicine_id, family_id, scheduled_at)
     VALUES (?, ?, 1, ?)`,
    [scheduleId, medId, when]
  );
  const occId = Number((occ as any).insertId);
  const [al] = await pool.execute(
    `INSERT INTO family_alerts (family_id, occurrence_id, medicine_id, type, status, scheduled_at, deadline_at)
     VALUES (1, ?, ?, 'MEDICINE', 'PENDING', ?, DATE_ADD(?, INTERVAL 10 MINUTE))`,
    [occId, medId, when, when]
  );
  return Number((al as any).insertId);
}

async function main(): Promise<void> {
  console.log('=== CareCircle call follow-up tests ===\n');
  const son = await login('son@carecircle.test', 'Password123!');
  const daughter = await login('daughter@carecircle.test', 'Password123!');

  // ---- Scenario 6: submit without outcome ----
  console.log('Scenario 6: missing outcome');
  let alertId = await freshAlert();
  await call(`/alerts/${alertId}/accept`, { method: 'POST', token: son, body: {} });
  let res = await call(`/alerts/${alertId}/call-updates`, { method: 'POST', token: son, body: {} });
  check('rejects missing call outcome', res.status === 400 && res.data.error.code === 'VALIDATION_ERROR', JSON.stringify(res.data));

  // ---- Scenario 6b: ANSWERED without response category ----
  res = await call(`/alerts/${alertId}/call-updates`, { method: 'POST', token: son, body: { callOutcome: 'ANSWERED' } });
  check('requires response when answered', res.status === 400 && res.data.error.code === 'RESPONSE_REQUIRED', JSON.stringify(res.data));

  // ---- Scenario 6c: NO_ANSWER without NO_RESPONSE confirmation ----
  res = await call(`/alerts/${alertId}/call-updates`, { method: 'POST', token: son, body: { callOutcome: 'NO_ANSWER' } });
  check('requires no-response record', res.status === 400 && res.data.error.code === 'NO_RESPONSE_REQUIRED', JSON.stringify(res.data));

  // ---- Scenario 7: invalid image ----
  console.log('\nScenario 7: invalid image');
  res = await call(`/alerts/${alertId}/call-updates`, { method: 'POST', token: son, body: { callOutcome: 'ANSWERED', responseCategory: 'CONFIRMED_TAKEN' } });
  check('call update draft created', res.status === 201, JSON.stringify(res.data));
  const draftId = res.data.id;
  res = await call(`/call-updates/${draftId}/evidence`, { method: 'POST', token: son, body: { fileName: 'bad.png', mimeType: 'image/png', base64: 'bm90LWFuLWltYWdlLWF0LWFsbA==' } });
  check('rejects invalid image bytes', res.status === 400 && ['INVALID_IMAGE', 'VALIDATION_ERROR'].includes(res.data.error.code), JSON.stringify(res.data));

  // ---- Mandatory screenshot: submit blocked without evidence ----
  console.log('\nMandatory screenshot rule');
  res = await call(`/call-updates/${draftId}/submit`, { method: 'POST', token: son, body: {} });
  check('submit blocked without screenshot', res.status === 400 && res.data.error.code === 'SCREENSHOT_REQUIRED', JSON.stringify(res.data));

  // ---- Scenario 1: answered, with screenshot ----
  console.log('\nScenario 1: answered + screenshot');
  res = await call(`/call-updates/${draftId}/evidence`, { method: 'POST', token: son, body: { fileName: 'call.png', mimeType: 'image/png', base64: PNG } });
  check('valid screenshot uploaded', res.status === 201, JSON.stringify(res.data));
  const evidenceId = res.data.id;
  res = await call(`/call-updates/${draftId}/submit`, { method: 'POST', token: son, body: {} });
  check('follow-up submitted', res.status === 200, JSON.stringify(res.data));

  // ---- Scenario 2: second evidence / replacement behavior ----
  console.log('\nScenario 2: evidence attachment recorded');
  res = await call(`/alerts/${alertId}`, { token: son });
  check('detail shows evidence attached', res.data.calls?.some((c: any) => c.hasEvidence === true), JSON.stringify(res.data.calls));

  // ---- Scenario 8: cross-family access ----
  console.log('\nScenario 8: cross-family screenshot access');
  const email = `outsider${Date.now()}@test.com`;
  res = await call('/auth/register', { method: 'POST', body: { email, password: 'Password123!', fullName: 'Outsider' } });
  const outsider = res.data.accessToken;
  res = await call(`/evidence/${evidenceId}/url`, { token: outsider });
  check('other family cannot access evidence', res.status === 403, JSON.stringify(res.data));

  // ---- Signed URL works for authorised member ----
  res = await call(`/evidence/${evidenceId}/url`, { token: son });
  check('signed URL issued to member', res.status === 200 && res.data.url?.includes('token='), JSON.stringify(res.data));
  const signed = res.data.url as string;
  const contentRes = await fetch(`${BASE.replace('/api/v1', '')}${signed}`, { headers: { Authorization: `Bearer ${son}` } });
  check('signed URL serves image bytes', contentRes.status === 200 && contentRes.headers.get('content-type') === 'image/png');

  // ---- Resolve gating + medicine confirmation ----
  console.log('\nResolve workflow');
  res = await call(`/alerts/${alertId}/resolve`, { method: 'POST', token: son, body: { medicineStatus: 'CONFIRMED' } });
  check('resolve succeeds after follow-up', res.status === 200, JSON.stringify(res.data));
  res = await call(`/alerts/${alertId}`, { token: daughter });
  check('other member sees synchronized state', res.data.alert.status === 'MEDICINE_CONFIRMED' && res.data.acceptance.memberName === 'Ravi Kumar', JSON.stringify(res.data.alert));

  // ---- Scenario 3: NO_ANSWER keeps alert unresolved ----
  console.log('\nScenario 3: grandmother did not answer');
  const alert2 = await freshAlert();
  await call(`/alerts/${alert2}/accept`, { method: 'POST', token: daughter, body: {} });
  res = await call(`/alerts/${alert2}/accept`, { method: 'POST', token: son, body: {} });
  check('atomic acceptance: second blocked', res.status === 409 && res.data.error.code === 'ALREADY_ACCEPTED', JSON.stringify(res.data));
  res = await call(`/alerts/${alert2}/call-updates`, { method: 'POST', token: daughter, body: { callOutcome: 'NO_ANSWER', responseCategory: 'NO_RESPONSE', notes: 'Rang twice, no answer' } });
  check('no-answer call recorded', res.status === 201, JSON.stringify(res.data));
  const draft2 = res.data.id;
  await call(`/call-updates/${draft2}/evidence`, { method: 'POST', token: daughter, body: { fileName: 'noanswer.png', mimeType: 'image/png', base64: PNG } });
  await call(`/call-updates/${draft2}/submit`, { method: 'POST', token: daughter, body: {} });
  res = await call(`/alerts/${alert2}`, { token: daughter });
  check('alert stays unresolved (FOLLOW_UP_REQUIRED)', res.data.alert.status === 'FOLLOW_UP_REQUIRED', JSON.stringify(res.data.alert));
  res = await call(`/alerts/${alert2}/escalate`, { method: 'POST', token: son, body: {} });
  check('backup escalation available', res.status === 200, JSON.stringify(res.data));

  // ---- Scenario 4/5: unable to call with notes, screenshot required ----
  console.log('\nScenarios 4 & 5: unable to call + notes only');
  const alert3 = await freshAlert();
  await call(`/alerts/${alert3}/accept`, { method: 'POST', token: son, body: {} });
  res = await call(`/alerts/${alert3}/call-updates`, { method: 'POST', token: son, body: { callOutcome: 'UNABLE_TO_CALL', notes: 'Network issue' } });
  const draft3 = res.data.id;
  check('notes recorded without screenshot in draft', res.status === 201 && !!draft3, JSON.stringify(res.data));
  res = await call(`/alerts/${alert3}/resolve`, { method: 'POST', token: son, body: { medicineStatus: 'CONFIRMED' } });
  check('resolve still blocked until screenshot submitted', res.status === 400, JSON.stringify(res.data));
  res = await call(`/call-updates/${draft3}/evidence`, { method: 'POST', token: son, body: { fileName: 'unable.png', mimeType: 'image/png', base64: PNG } });
  check('screenshot attached', res.status === 201, JSON.stringify(res.data));
  res = await call(`/call-updates/${draft3}/submit`, { method: 'POST', token: son, body: {} });
  check('submit works with notes + screenshot', res.status === 200, JSON.stringify(res.data));

  // ---- Scenario 9: worker restart resilience (DB source of truth) ----
  console.log('\nScenario 9: state persists in DB');
  res = await call(`/alerts/${alertId}`, { token: daughter });
  check('submitted follow-up persisted', res.data.calls?.[0]?.submittedAt != null, JSON.stringify(res.data.calls));

  // ---- Dashboard fields ----
  console.log('\nDashboard');
  res = await call('/families/1/overview', { token: son });
  const dashAlert = res.data.activeAlerts?.find((x: any) => x.id === alertId);
  check('dashboard shows acceptance/call/screenshot/medicine status',
    !!dashAlert && dashAlert.acceptedBy && dashAlert.callOutcome && dashAlert.screenshotAttached === true && dashAlert.medicineStatus === 'CONFIRMED',
    JSON.stringify(dashAlert));

  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  await pool.end();
  if (fail > 0) process.exit(1);
}

main().catch(async (err) => { console.error(err); await pool.end(); process.exit(1); });
