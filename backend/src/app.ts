import compression from 'compression';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import type { AppContext } from './context.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { createLimiters } from './middleware/rateLimit.js';
import { apiRouter } from './routes/index.js';
import { accountDeletionRouter } from './web/accountDeletion.js';
import { legalPagesRouter } from './web/legalPages.js';

export const startedAt = Date.now();

export function createApp(ctx: AppContext, extra: { health?: () => Record<string, unknown> } = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', ctx.config.trustProxy); // Render / Railway / Fly sit behind one proxy hop
  app.use(helmet());
  app.use(cors({ origin: ctx.config.corsOrigins === '*' ? true : ctx.config.corsOrigins, credentials: false, maxAge: 600 }));
  app.use(compression());
  // relay:send (REST fallback) carries one small envelope per group member (≤256): allow 1 MB there
  const jsonSmall = express.json({ limit: '100kb' });
  const jsonRelay = express.json({ limit: '1mb' });
  app.use((req, res, next) => (req.path === '/api/v1/relay/send' ? jsonRelay : jsonSmall)(req, res, next));

  const limit = createLimiters(ctx.config);

  /** Liveness + readiness for the host's health check (and for keeping free instances warm). */
  app.get('/health', async (_req, res) => {
    let db = 'ok';
    try {
      await ctx.db.execute(sql`select 1`);
    } catch {
      db = 'down';
    }
    res.status(db === 'ok' ? 200 : 503).json({
      status: db === 'ok' ? 'ok' : 'degraded',
      db,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      onlineUsers: ctx.presence.count(),
      mail: ctx.mailer.kind,
      media: ctx.config.storage.provider,
      google: !!ctx.google,
      ...extra.health?.(),
    });
  });
  // local dev storage (STORAGE_PROVIDER=local): uploaded files, read-only, never as HTML
  if (ctx.config.storage.provider === 'local') {
    app.use('/media', (_req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Security-Policy', "default-src 'none'"); next(); },
      express.static(path.resolve(ctx.config.storage.mediaDir), { index: false, dotfiles: 'deny', immutable: true, maxAge: '30d', fallthrough: true }));
  }
  app.get('/', (_req, res) => res.json({ name: 'PingUp API', version: 'v1', health: '/health' }));

  app.use(limit.global);
  app.use('/api/v1', apiRouter(ctx, limit));
  // public web page for Google Play's "delete your account" link
  app.use('/account/delete', accountDeletionRouter(ctx, limit));
  // public Privacy Policy, Terms, Community Guidelines, Grievance Officer, account-deletion info
  app.use('/legal', legalPagesRouter());
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
