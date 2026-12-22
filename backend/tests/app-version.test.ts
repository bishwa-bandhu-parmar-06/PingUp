/** GET /app/version: what the app compares itself with to offer or require an update. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { loadConfig } from '../src/config/env.js';
import { startTestServer, type TestServer } from './helpers.js';

const PLAY = 'https://play.google.com/store/apps/details?id=app.pingup.mobile';
const config = (env: Record<string, string>) => loadConfig({ NODE_ENV: 'test', ...env }).appVersion;

describe('app version', () => {
  let s: TestServer;
  before(async () => { s = await startTestServer({ APP_LATEST_VERSION: '1.10.0', APP_MIN_VERSION: '1.9.0', APP_UPDATE_NOTES: 'Faster calls' }); });
  after(() => s.close());

  test('is public and returns the configured versions', async () => {
    const res = await s.api.get('/api/v1/app/version');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { latest: '1.10.0', minimum: '1.9.0', url: PLAY, notes: 'Faster calls' });
  });

  test('blank values mean no prompts', () => {
    assert.deepEqual(config({ APP_LATEST_VERSION: '', APP_MIN_VERSION: '', APP_UPDATE_URL: '', APP_UPDATE_NOTES: '' }), { latest: null, minimum: null, url: PLAY, notes: null });
  });

  test('mistakes that would lock people out stop the deploy', () => {
    assert.throws(() => config({ APP_LATEST_VERSION: '1.9.0', APP_MIN_VERSION: '1.10.0' }), /APP_MIN_VERSION/);
    assert.throws(() => config({ APP_MIN_VERSION: '1.0.0' }), /set both/);
    assert.throws(() => config({ APP_LATEST_VERSION: 'v2' }), /1\.2\.0/);
    assert.throws(() => config({ APP_UPDATE_URL: 'http://example.com/app.apk' }), /APP_UPDATE_URL/);
    assert.equal(config({ APP_LATEST_VERSION: '2.0.0', APP_MIN_VERSION: '2.0.0' }).minimum, '2.0.0');
  });
});
