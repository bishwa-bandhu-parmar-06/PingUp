import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { Config } from '../config/env.js';
import { logger } from '../utils/logger.js';
import * as schema from './schema.js';

/** Works with both drivers (node-postgres pool in production, PGlite for local dev/tests). */
export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
/** Anything you can run a query on: the db or an open transaction */
export type Q = DB | Tx;

export interface Database {
  db: DB;
  kind: 'postgres' | 'pglite';
  migrate: () => Promise<void>;
  close: () => Promise<void>;
}

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle');

/**
 * Connect to Postgres when DATABASE_URL is set (Neon / Supabase / any Postgres; pooled), otherwise
 * start an embedded PGlite database — on disk for `npm run dev`, in memory when `memory` is true (tests).
 */
export async function createDatabase(config: Config, opts: { memory?: boolean } = {}): Promise<Database> {
  if (config.db.url && !opts.memory) {
    const { Pool } = await import('pg');
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    const pool = new Pool({
      connectionString: config.db.url,
      max: config.db.poolMax,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: config.db.ssl ? { rejectUnauthorized: true } : undefined,
    });
    pool.on('error', (err) => logger.error('pg pool error', { err: err.message }));
    const db = drizzle(pool, { schema }) as unknown as DB;
    return {
      db,
      kind: 'postgres',
      migrate: () => migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_DIR }),
      close: () => pool.end(),
    };
  }

  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  let client: InstanceType<typeof PGlite>;
  if (opts.memory) client = new PGlite();
  else {
    mkdirSync(config.db.pgliteDir, { recursive: true });
    client = new PGlite(config.db.pgliteDir);
  }
  await client.waitReady;
  const db = drizzle(client, { schema });
  return {
    db: db as unknown as DB,
    kind: 'pglite',
    migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_DIR }),
    close: () => client.close(),
  };
}

export { schema };
