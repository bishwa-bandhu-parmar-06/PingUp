import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { LIVE_API_URL, pickApiUrl } from '../src/lib/apiUrl';

describe('API URL per environment', () => {
  it('development uses the local server and never the live one', () => {
    assert.equal(pickApiUrl(' http://192.168.1.3:4000/ ', true), 'http://192.168.1.3:4000');
    assert.equal(pickApiUrl(undefined, true), '');
    assert.equal(pickApiUrl(`${LIVE_API_URL}/`, true), '');
    assert.equal(pickApiUrl(LIVE_API_URL, true, '192.168.1.3:8081'), 'http://192.168.1.3:4000');
  });

  it('development with nothing set follows the PC running Expo, whatever its address', () => {
    assert.equal(pickApiUrl('', true, '192.168.1.3:8081'), 'http://192.168.1.3:4000');
    assert.equal(pickApiUrl(undefined, true, '10.55.0.7:8082'), 'http://10.55.0.7:4000');
    assert.equal(pickApiUrl('', true, '10.0.2.2:8081'), 'http://10.0.2.2:4000');
    assert.equal(pickApiUrl('', true, 'http://localhost:8081/'), 'http://localhost:4000');
    assert.equal(pickApiUrl('http://192.168.1.9:4000', true, '192.168.1.3:8081'), 'http://192.168.1.9:4000');
    assert.equal(pickApiUrl('', true, 'abc-8081.exp.direct'), '');
    assert.equal(pickApiUrl('demo', true, '192.168.1.3:8081'), '');
  });

  it('release uses the live server, even with a local address left in .env', () => {
    assert.equal(pickApiUrl('', false, '192.168.1.3:8081'), LIVE_API_URL);
    for (const v of ['demo', undefined, '', 'http://192.168.1.3:4000', 'http://localhost:4000']) assert.equal(pickApiUrl(v, false), LIVE_API_URL);
    assert.equal(pickApiUrl('https://api.example.com/', false), 'https://api.example.com');
  });

  it('EAS preview and production builds name the live server; development doesn’t', () => {
    const { build } = JSON.parse(readFileSync('eas.json', 'utf8')) as { build: Record<string, { env?: Record<string, string> }> };
    assert.equal(build.preview.env?.EXPO_PUBLIC_API_URL, LIVE_API_URL);
    assert.equal(build.production.env?.EXPO_PUBLIC_API_URL, LIVE_API_URL);
    assert.equal(build.development.env?.EXPO_PUBLIC_API_URL, undefined);
  });
});
