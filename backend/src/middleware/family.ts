import type { Request, Response, NextFunction } from 'express';
import { pool } from '../config/db.js';
import { ensureDoctorLinkSchema } from '../utils/doctorLink.js';
import { forbidden, notFound } from '../utils/errors.js';
import type { AuthedRequest } from './auth.js';

export interface FamilyAccess {
  familyId: number;
  role: 'ADMIN' | 'CAREGIVER' | 'MEMBER' | 'SENIOR' | 'DOCTOR';
  userId: number;
}

async function resolveFamilyAccess(
  userId: number,
  familyId: number,
  allowLinkedDoctor: boolean
): Promise<FamilyAccess> {
  const [rows] = await pool.execute(
    'SELECT role FROM family_members WHERE family_id = ? AND user_id = ? AND status = ?',
    [familyId, userId, 'ACTIVE']
  );
  const row = (rows as Array<{ role: string }>)[0];
  if (row) {
    return { familyId, role: row.role as FamilyAccess['role'], userId };
  }
  if (allowLinkedDoctor) {
    await ensureDoctorLinkSchema();
    const [docRows] = await pool.execute(
      'SELECT id FROM doctors WHERE family_id = ? AND doctor_user_id = ? LIMIT 1',
      [familyId, userId]
    );
    if ((docRows as unknown[]).length > 0) {
      return { familyId, role: 'DOCTOR', userId };
    }
  }
  throw forbidden('You are not a member of this family');
}

function makeFamilyMiddleware(allowLinkedDoctor: boolean) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const authReq = req as unknown as AuthedRequest;
      const familyId = Number(req.params.familyId);
      if (!Number.isInteger(familyId) || familyId <= 0) throw notFound('Family not found');
      const access = await resolveFamilyAccess(authReq.userId, familyId, allowLinkedDoctor);
      const fa = req as unknown as FamilyAccess;
      fa.familyId = access.familyId;
      fa.role = access.role;
      fa.userId = access.userId;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Resolves :familyId param and verifies ACTIVE membership of the caller.
 * Prevents IDOR: never trust a client-supplied family id without this check.
 */
export const requireFamily = makeFamilyMiddleware(false);

/** Allows either an ACTIVE family member or a doctor linked via `doctors.doctor_user_id`. */
export const requireFamilyOrLinkedDoctor = makeFamilyMiddleware(true);

/** For routes scoped by entity id (e.g. /medicines/:id): loads family membership for the entity's family. */
export async function assertMemberOfFamily(
  userId: number,
  familyId: number
): Promise<FamilyAccess> {
  return resolveFamilyAccess(userId, familyId, false);
}

/** Allows either an active family member or a linked doctor in that family. */
export async function assertMemberOrLinkedDoctor(
  userId: number,
  familyId: number
): Promise<FamilyAccess> {
  return resolveFamilyAccess(userId, familyId, true);
}

export function requireRole(...roles: Array<FamilyAccess['role']>) {
  return (req: Request & Partial<FamilyAccess>, _res: Response, next: NextFunction): void => {
    if (!req.role || !roles.includes(req.role)) {
      next(forbidden('Your role does not allow this action'));
      return;
    }
    next();
  };
}
