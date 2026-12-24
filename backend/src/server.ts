import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { lt, or, and, inArray, isNotNull } from 'drizzle-orm';
import { Server } from 'socket.io';
import { createApp } from './app.js';
import type { Config } from './config/env.js';
import type { AppContext } from './context.js';
import { createDatabase, type Database } from './db/index.js';
import { cancelledSends, otps, reports, sessions } from './db/schema.js';
import { REPORT_RETENTION_DAYS } from './legal.js';
import { CallManager, closeStaleCalls } from './services/call.service.js';
import { GroupCallManager } from './services/groupcall.service.js';
import { createMailer, type Mailer } from './services/mail.service.js';
import { purgeExpired } from './services/message.service.js';
import { cleanupMedia } from './services/mediaLifecycle.service.js';
import { cleanupRelayMedia, purgeRelay, pushLeftWaiting } from './services/relay.service.js';
import { MemoryPresence } from './services/presence.js';
import { FcmPush, NoPush, type PushService } from './services/push.service.js';
import { createGoogleVerifier, type GoogleVerifier } from './services/google.service.js';
import { RealtimeHub } from './services/realtime.js';
import { armStatusScheduler, publishDueStatuses, purgeExpiredStatuses, stopStatusScheduler } from './services/status.service.js';
import { armScheduledMessages, purgeScheduledMessages, releaseDueMessages, stopScheduledMessages } from './services/scheduled.service.js';
import { persistLoginGuard, purgeLoginLockouts } from './services/loginGuard.js';
import { purgeCrashReports } from './services/crashReport.service.js';
import { registerSockets } from './sockets/index.js';
import { logger } from './utils/logger.js';

export interface RunningServer {
  ctx: AppContext;
  http: HttpServer;
  io: Server;
  calls: CallManager;
  port: number;
  url: string;
  cleanup: () => Promise<void>;
  close: () => Promise<void>;
}

/** Expired messages and statuses are hidden the moment they expire (every read checks), so this only frees space.
 *  Every minute kept the database awake around the clock; Neon suspends after 5 idle minutes. */
const CLEANUP_EVERY_MS = 15 * 60_000;

/** Housekeeping: disappeared messages, 24 h statuses, used/expired OTPs, long-dead sessions. */
async function cleanup(ctx: AppContext) {
  const now = new Date();
  const [messages, statuses] = await Promise.all([purgeExpired(ctx), purgeExpiredStatuses(ctx)]);
  // backstop for the scheduled-status timer (the database is awake now anyway)
  await publishDueStatuses(ctx);
  await releaseDueMessages(ctx);
  await purgeScheduledMessages(ctx, now);
  // cloud media past MEDIA_TTL_DAYS (download ACKs clean up immediately; this catches the rest)
  const media = await cleanupMedia(ctx, { now, limit: 50 });
  // E2EE relay: undelivered envelopes past RELAY_TTL_DAYS, encrypted blobs past MEDIA_TTL_DAYS
  const relay = await purgeRelay(ctx, now);
  const encMedia = await cleanupRelayMedia(ctx, now);
  if (media || relay || encMedia) logger.info('cleanup', { media, relay, encMedia });
  await ctx.db.delete(otps).where(lt(otps.expiresAt, new Date(now.getTime() - 86_400_000)));
  await purgeLoginLockouts(ctx, now);
  await purgeCrashReports(ctx, now);
  await closeStaleCalls(ctx, now);
  await ctx.db.delete(cancelledSends).where(lt(cancelledSends.createdAt, new Date(now.getTime() - 7 * 86_400_000)));
  await ctx.db
    .delete(sessions)
    .where(or(lt(sessions.expiresAt, now), and(isNotNull(sessions.revokedAt), lt(sessions.revokedAt, new Date(now.getTime() - 30 * 86_400_000)))));
  // closed abuse reports (and the messages attached to them) after the legal preservation window
  await ctx.db
    .delete(reports)
    .where(and(inArray(reports.status, ['actioned', 'dismissed']), lt(reports.resolvedAt, new Date(now.getTime() - REPORT_RETENTION_DAYS * 86_400_000))));
  if (messages || statuses) logger.info('cleanup', { messages, statuses });
}

/** Boot everything. Tests pass `{ memory: true }` with a MemoryMailer/MemoryPush and `port: 0`. */
export async function startServer(opts: {
  config: Config;
  database?: Database;
  memory?: boolean;
  mailer?: Mailer;
  push?: PushService;
  /** tests: a stub Google ID-token verifier */
  google?: GoogleVerifier;
  port?: number;
  cleanupIntervalMs?: number;
}): Promise<RunningServer> {
  const { config } = opts;
  const database = opts.database ?? (await createDatabase(config, { memory: opts.memory }));
  await database.migrate();

  const realtime = new RealtimeHub();
  const ctx: AppContext = {
    config,
    db: database.db,
    mailer: opts.mailer ?? createMailer(config),
    realtime,
    presence: new MemoryPresence(),
    push: opts.push ?? (config.fcm ? new FcmPush(database.db, config.fcm) : new NoPush()),
    google: opts.google ?? createGoogleVerifier(config),
  };
  // login lockouts saved before a restart still apply
  await persistLoginGuard(ctx);
  const calls = new CallManager(ctx);
  ctx.calls = calls;
  const groupCalls = new GroupCallManager(ctx, calls);
  ctx.groupCalls = groupCalls;
  const app = createApp(ctx, { health: () => ({ activeCalls: calls.activeCount(), db_kind: database.kind, push: !!config.fcm }) });
  const http = createServer(app);
  // keep-alive slightly above typical load balancer idle timeouts
  http.keepAliveTimeout = 65_000;
  http.headersTimeout = 66_000;

  const io = new Server(http, {
    cors: { origin: config.corsOrigins === '*' ? true : config.corsOrigins },
    // signalling + encrypted envelopes (a 256-member group's key rotation is ~150 KB); media goes to storage
    maxHttpBufferSize: 1024 * 1024,
    // a dead connection (airplane mode, lost Wi-Fi) is noticed within ~30 s instead of ~45 s, so the
    // app's "Waiting for network…" / offline queue kick in sooner (heartbeats are tiny)
    pingInterval: 20_000,
    pingTimeout: 10_000,
    connectionStateRecovery: { maxDisconnectionDuration: 2 * 60_000, skipMiddlewares: false },
  });
  realtime.attach(io);
  registerSockets(io, ctx, calls, groupCalls);

  await new Promise<void>((resolve) => http.listen(opts.port ?? config.port, resolve));
  const port = (http.address() as AddressInfo).port;

  const runCleanup = () => void cleanup(ctx).catch((e) => logger.warn('cleanup failed', { err: (e as Error).message }));
  const interval = setInterval(runCleanup, opts.cleanupIntervalMs ?? CLEANUP_EVERY_MS);
  interval.unref();
  // a free host may sleep before the first interval is up: also run once, soon after waking
  const startedAt = new Date();
  const firstCleanup = opts.cleanupIntervalMs === undefined ? setTimeout(() => {
    runCleanup();
    // by now the phones that are awake have reconnected
    void pushLeftWaiting(ctx, startedAt).catch((e) => logger.warn('waiting push sweep failed', { err: (e as Error).message }));
  }, 60_000) : undefined;
  firstCleanup?.unref();

  // scheduled statuses: one timer for the next one due
  void armStatusScheduler(ctx);
  // scheduled messages: the same, one timer for the next one due
  void armScheduledMessages(ctx);

  let closed = false;
  return {
    ctx,
    http,
    io,
    calls,
    port,
    url: `http://127.0.0.1:${port}`,
    cleanup: () => cleanup(ctx),
    close: async () => {
      if (closed) return;
      closed = true;
      clearInterval(interval);
      clearTimeout(firstCleanup);
      stopStatusScheduler(ctx);
      stopScheduledMessages(ctx);
      const callsClosed = Promise.all([calls.close(), groupCalls.close()]);
      io.disconnectSockets(true);
      const closing = new Promise<void>((resolve) => io.close(() => resolve()));
      // drop idle keep-alive connections so http.close() can't hang on them
      http.closeIdleConnections();
      setTimeout(() => http.closeAllConnections(), 2_000).unref();
      await Promise.all([closing, callsClosed]);
      await database.close();
    },
  };
}
