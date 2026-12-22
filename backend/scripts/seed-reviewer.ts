/**
 * `npm run db:seed-reviewer`: create or restore the Google Play review account in DATABASE_URL.
 * Reads REVIEW_TEST_EMAIL and REVIEW_TEST_PASSWORD; never prints them. Doesn't run migrations.
 */
import '../src/config/load-env.js'; // must stay first
import { loadConfig } from '../src/config/env.js';
import { createDatabase } from '../src/db/index.js';
import { seedReviewer } from '../src/db/seedReviewer.js';
import { email as emailSchema, password as passwordSchema } from '../src/validators/auth.js';

const email = emailSchema.safeParse(process.env.REVIEW_TEST_EMAIL);
const password = passwordSchema.safeParse(process.env.REVIEW_TEST_PASSWORD);
if (!email.success || !password.success) {
  console.error('Set a valid REVIEW_TEST_EMAIL and REVIEW_TEST_PASSWORD first.');
  process.exit(1);
}
const database = await createDatabase(loadConfig());
try {
  const r = await seedReviewer(database.db, { email: email.data, password: password.data });
  console.log(`Review account ${r.created ? 'created' : 'already existed, restored'} (${database.kind}, id ${r.id})`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await database.close();
}
