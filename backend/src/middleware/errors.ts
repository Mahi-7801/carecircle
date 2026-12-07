import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { ApiError } from '../utils/errors.js';
import { env } from '../config/env.js';

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request data',
        details: err.flatten().fieldErrors,
      },
    });
    return;
  }
  // Malformed JSON request body → 400
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Malformed JSON request body' } });
    return;
  }
  // MySQL duplicate key → 409
  const anyErr = err as { code?: string; errno?: number; message?: string };
  if (anyErr?.code === 'ER_DUP_ENTRY' || anyErr?.errno === 1062) {
    res.status(409).json({ error: { code: 'CONFLICT', message: 'Duplicate value violates a unique constraint' } });
    return;
  }
  console.error('[error]', new Date().toISOString(), anyErr?.message ?? err);
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: env.nodeEnv === 'production' ? 'Something went wrong' : String((err as Error)?.message ?? err),
    },
  });
}
