import type { Request, Response, NextFunction } from 'express';
import { pool } from '../config/db.js';
import { verifyAccessToken } from '../utils/tokens.js';
import { forbidden, unauthorized } from '../utils/errors.js';

export interface AuthedRequest extends Request {
  userId: number;
  userEmail: string;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next(unauthorized());
    return;
  }
  try {
    const payload = verifyAccessToken(header.slice(7));
    (req as unknown as AuthedRequest).userId = payload.sub;
    (req as unknown as AuthedRequest).userEmail = payload.email;
    next();
  } catch {
    next(unauthorized('Invalid or expired token'));
  }
}

export async function requireAdmin(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const r = req as unknown as AuthedRequest;
    const [rows] = await pool.execute('SELECT role, status FROM users WHERE id = ?', [r.userId]);
    const user = (rows as Array<{ role: string; status: string }>)[0];
    if (!user || user.status !== 'active' || user.role !== 'admin') {
      next(forbidden('Admin access required'));
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}
