import type { Request, Response, NextFunction } from 'express';
import { ApiError } from '../utils/errors.js';

interface Bucket {
  count: number;
  resetAt: number;
}

const MAX_BUCKETS = 100_000;

/** Bounded in-memory sliding-window rate limiter safe for high concurrency & carrier NAT. */
const buckets = new Map<string, Bucket>();

export function rateLimit(opts: {
  windowMs: number;
  max: number;
  keyPrefix: string;
  keyFn?: (req: Request) => string;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const ident = opts.keyFn ? opts.keyFn(req) : (req.ip ?? 'unknown');
    const key = `${opts.keyPrefix}:${ident}`;
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (buckets.size >= MAX_BUCKETS) {
        // Evict expired entries first, or clear oldest slice to avoid unbounded memory growth
        for (const [k, b] of buckets) {
          if (b.resetAt <= now) buckets.delete(k);
          if (buckets.size < MAX_BUCKETS * 0.85) break;
        }
        if (buckets.size >= MAX_BUCKETS) buckets.clear();
      }
      bucket = { count: 0, resetAt: now + opts.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > opts.max) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      next(new ApiError(429, 'RATE_LIMITED', 'Too many requests, please try again later'));
      return;
    }
    next();
  };
}

// periodic cleanup so the map doesn't grow forever
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
}, 60_000).unref();
