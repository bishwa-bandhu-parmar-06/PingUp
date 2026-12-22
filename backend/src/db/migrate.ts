/** `npm run db:migrate` — apply SQL migrations in ./drizzle to DATABASE_URL (or the local PGlite dir). */
import '../config/load-env.js'; // must stay first
import { loadConfig } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { createDatabase } from './index.js';

const config = loadConfig();
const database = await createDatabase(config);
try {
  await database.migrate();
  logger.info('migrations applied', { db: database.kind });
} finally {
  await database.close();
}
