import type { NextFunction, Request, Response } from 'express';
import { AppError, uniqueViolation } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export const notFoundHandler = (req: Request, res: Response) => {
  res.status(404).json({ error: { code: 'route_not_found', message: `No route for ${req.method} ${req.path}` } });
};

/** Uniform error body: { error: { code, message, details? } }. Internals never leak to clients. */
export const errorHandler = (err: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: err.toJSON() });
    return;
  }
  const e = err as { type?: string; status?: number; message?: string };
  if (e?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'invalid_json', message: 'Request body is not valid JSON' } });
    return;
  }
  if (e?.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'payload_too_large', message: 'Request body is too large' } });
    return;
  }
  if (uniqueViolation(err)) {
    res.status(409).json({ error: { code: 'conflict', message: 'That already exists' } });
    return;
  }
  logger.error('unhandled error', { method: req.method, path: req.path, err: e?.message });
  res.status(500).json({ error: { code: 'internal', message: 'Something went wrong on our side' } });
};
