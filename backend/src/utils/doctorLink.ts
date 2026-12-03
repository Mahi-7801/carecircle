import { pool } from '../config/db.js';

let schemaPromise: Promise<void> | null = null;

/**
 * Idempotently ensure schema columns needed for:
 *  - Linking `doctors` rows to registered CareCircle `users` (`doctor_user_id`)
 *  - Tracking appointment reminder delivery (`early_notified_at`, `due_notified_at`)
 */
export async function ensureDoctorLinkSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const [cols] = await pool.execute(
        `SELECT table_name, column_name
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE table_schema = DATABASE()
           AND (
             (table_name = 'doctors' AND column_name = 'doctor_user_id')
             OR (table_name = 'appointments' AND column_name IN ('early_notified_at', 'due_notified_at'))
           )`
      );
      const present = new Set(
        (cols as Array<{ table_name: string; column_name: string }>).map(
          (r) => `${r.table_name}.${r.column_name}`
        )
      );

      if (!present.has('doctors.doctor_user_id')) {
        await pool
          .execute(`ALTER TABLE doctors ADD COLUMN doctor_user_id BIGINT UNSIGNED DEFAULT NULL AFTER email`)
          .catch(() => {});
        await pool
          .execute(`CREATE INDEX idx_doc_user ON doctors (doctor_user_id)`)
          .catch(() => {});
      }
      if (!present.has('appointments.early_notified_at')) {
        await pool
          .execute(`ALTER TABLE appointments ADD COLUMN early_notified_at DATETIME DEFAULT NULL AFTER remind_before_min`)
          .catch(() => {});
      }
      if (!present.has('appointments.due_notified_at')) {
        await pool
          .execute(`ALTER TABLE appointments ADD COLUMN due_notified_at DATETIME DEFAULT NULL AFTER early_notified_at`)
          .catch(() => {});
      }
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

/** Extract canonical digit suffix (last 10 digits when >= 10 digits) for phone matching. */
export function normalizePhoneKey(raw?: string | null): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length < 7) return null;
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

/** Find an existing CareCircle user matching a doctor's email or phone number. */
export async function findMatchingUserId(params: {
  email?: string | null;
  phone?: string | null;
}): Promise<number | null> {
  const cleanEmail = params.email?.trim().toLowerCase() ?? '';
  if (cleanEmail) {
    const [byEmail] = await pool.execute(
      `SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND status = 'active' LIMIT 1`,
      [cleanEmail]
    );
    const id = (byEmail as Array<{ id: number }>)[0]?.id;
    if (id) return Number(id);
  }

  const phoneKey = normalizePhoneKey(params.phone);
  if (phoneKey) {
    const [byPhone] = await pool.execute(
      `SELECT id, phone FROM users WHERE phone IS NOT NULL AND phone != '' AND status = 'active'`
    );
    for (const row of byPhone as Array<{ id: number; phone: string | null }>) {
      if (normalizePhoneKey(row.phone) === phoneKey) {
        return Number(row.id);
      }
    }
  }
  return null;
}

/** Match and link a single `doctors` record to any registered CareCircle user by email or phone. */
export async function linkDoctorRecord(doctorId: number): Promise<number | null> {
  await ensureDoctorLinkSchema();
  const [rows] = await pool.execute(`SELECT id, email, phone, doctor_user_id FROM doctors WHERE id = ?`, [doctorId]);
  const doc = (rows as Array<{ id: number; email: string | null; phone: string | null; doctor_user_id: number | null }>)[0];
  if (!doc) return null;
  const matched = await findMatchingUserId({ email: doc.email, phone: doc.phone });
  if (matched !== (doc.doctor_user_id ? Number(doc.doctor_user_id) : null)) {
    await pool.execute(`UPDATE doctors SET doctor_user_id = ? WHERE id = ?`, [matched, doctorId]);
  }
  return matched;
}

/**
 * When a doctor installs CareCircle and registers or signs in, automatically link
 * any matching `doctors` records (by email or phone) to their user account.
 */
export async function linkUserToMatchingDoctors(params: {
  userId: number;
  email?: string | null;
  phone?: string | null;
}): Promise<number[]> {
  await ensureDoctorLinkSchema();
  const cleanEmail = params.email?.trim().toLowerCase() ?? '';
  const phoneKey = normalizePhoneKey(params.phone);
  if (!cleanEmail && !phoneKey) return [];

  const [rows] = await pool.execute(
    `SELECT id, family_id, email, phone, doctor_user_id FROM doctors
     WHERE doctor_user_id IS NULL OR doctor_user_id = ?`,
    [params.userId]
  );

  const linkedFamilyIds = new Set<number>();
  for (const doc of rows as Array<{
    id: number;
    family_id: number;
    email: string | null;
    phone: string | null;
    doctor_user_id: number | null;
  }>) {
    const emailMatch = Boolean(cleanEmail && doc.email && doc.email.trim().toLowerCase() === cleanEmail);
    const phoneMatch = Boolean(phoneKey && normalizePhoneKey(doc.phone) === phoneKey);
    if (!emailMatch && !phoneMatch) continue;

    if (Number(doc.doctor_user_id ?? 0) !== params.userId) {
      await pool.execute(`UPDATE doctors SET doctor_user_id = ? WHERE id = ?`, [params.userId, doc.id]);
    }
    linkedFamilyIds.add(Number(doc.family_id));
  }
  return Array.from(linkedFamilyIds);
}
