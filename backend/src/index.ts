import './config/load-env.js'; // must stay first
import { loadConfig } from './config/env.js';
import { startServer } from './server.js';
import { logger } from './utils/logger.js';

async function main() {
  const config = loadConfig(process.env);
  const server = await startServer({ config });
  logger.info('PingUp API listening', {
    port: server.port,
    env: config.env,
    db: config.db.url ? 'postgres' : `pglite (${config.db.pgliteDir})`,
    mail: server.ctx.mailer.kind,
  });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down', { signal });
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await server.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (err) => logger.error('unhandled rejection', { err: (err as Error)?.message }));
}

main().catch((err) => {
  logger.error('failed to start', { err: (err as Error).message });
  process.exit(1);
});
