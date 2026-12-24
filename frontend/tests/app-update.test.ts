/** App versions: when an update is offered or required, and the version bump command. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { isOlder, parseLater, REMIND_AFTER_MS, shouldOffer, updateRoute, updateStatus, type PlayUpdateInfo } from '@/lib/appUpdateCore';

const info = (latest: string | null, minimum: string | null) => ({ latest, minimum, url: 'https://play.google.com', notes: null });

describe('app updates', () => {
  it('compares numbers, not text', () => {
    assert.equal(isOlder('1.9.0', '1.10.0'), true);
    assert.equal(isOlder('1.10.0', '1.9.9'), false);
    assert.equal(isOlder('2.0.0', '1.99.99'), false);
    assert.equal(isOlder('1.0.0', '1.0.0'), false);
  });

  it('none, optional or required', () => {
    assert.equal(updateStatus('1.0.0', null), 'none', 'server not reached');
    assert.equal(updateStatus('1.0.0', info(null, null)), 'none');
    assert.equal(updateStatus('1.1.0', info('1.1.0', '1.0.0')), 'none');
    assert.equal(updateStatus('1.2.0', info('1.1.0', '1.0.0')), 'none', 'newer than the store (testing)');
    assert.equal(updateStatus('1.0.0', info('1.1.0', '1.0.0')), 'optional');
    assert.equal(updateStatus('0.9.0', info('1.1.0', '1.0.0')), 'required');
    assert.equal(updateStatus('1.0.0', info('soon', 'x')), 'none', 'a bad value never blocks the app');
  });

  it('Later waits 3 days, but a newer version is offered at once', () => {
    const later = { version: '1.1.0', at: 1_000 };
    assert.equal(shouldOffer('1.1.0', null, 1_000), true);
    assert.equal(shouldOffer('1.1.0', later, 1_000 + REMIND_AFTER_MS - 1), false);
    assert.equal(shouldOffer('1.1.0', later, 1_000 + REMIND_AFTER_MS), true);
    assert.equal(shouldOffer('1.2.0', later, 1_001), true);
    assert.equal(shouldOffer(null, null, 0), false);
    assert.deepEqual(parseLater(JSON.stringify(later)), later);
    for (const bad of [null, '{', '{}', '"x"']) assert.equal(parseLater(bad), null);
  });

  it('bump: next version, never the same or lower', async () => {
    const { nextVersion } = (await import('../scripts/bump-version.mjs' as string)) as { nextVersion(c: string, how?: string): string };
    assert.equal(nextVersion('1.2.3', 'patch'), '1.2.4');
    assert.equal(nextVersion('1.2.3', 'minor'), '1.3.0');
    assert.equal(nextVersion('1.2.3', 'major'), '2.0.0');
    assert.equal(nextVersion('1.9.0', '1.10.0'), '1.10.0');
    for (const bad of [undefined, '1.2.3', '1.2.2', 'next']) assert.throws(() => nextVersion('1.2.3', bad));
  });

  it('app.json and package.json agree on the version', () => {
    const v = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as { version: string; expo?: { version: string } };
    assert.equal(v('app.json').expo!.version, v('package.json').version);
    assert.equal(v('package-lock.json').version, v('package.json').version);
  });
});

describe('local release signing', () => {
  it('uses the upload key when present, keeps debug builds on the test key, and is applied once', async () => {
    const { addReleaseSigning } = (await import('../plugins/withReleaseSigning.js' as string)).default as { addReleaseSigning(s: string): string };
    const gradle = 'signingConfigs {\n debug { }\n}\nbuildTypes {\n debug {\n signingConfig signingConfigs.debug\n }\n release {\n signingConfig signingConfigs.debug\n }\n}';
    const out = addReleaseSigning(gradle);
    assert.match(out, /credentials\.json/);
    assert.match(out, /debug \{\n signingConfig signingConfigs\.debug\n/);
    assert.match(out, /release \{\n signingConfig signingConfigs\.findByName\("release"\) \?: signingConfigs\.debug/);
    assert.equal(addReleaseSigning(out), out);
    assert.throws(() => addReleaseSigning('android {}'));
  });
});

describe('saving local builds', () => {
  it('keeps every .aab with its mapping by version, and only the newest APK', async () => {
    const { saveBuild } = (await import('../scripts/save-build.mjs' as string)) as { saveBuild(o: Record<string, unknown>): string[] };
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'pingup-build-'));
    const outputs = path.join(project, 'outputs');
    const put = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(outputs, file)), { recursive: true });
      fs.writeFileSync(path.join(outputs, file), text);
    };
    try {
      for (const [version, versionCode] of [['1.0.1', 4], ['1.0.1', 5], ['1.0.2', 6]] as const) {
        put('bundle/release/app-release.aab', `aab ${versionCode}`);
        put('mapping/release/mapping.txt', `map ${versionCode}`);
        put('apk/release/app-release.apk', `apk ${versionCode}`);
        const saved = saveBuild({ kind: 'aab', version, versionCode, outputs, project });
        assert.deepEqual(saved.map((f) => fs.readFileSync(f, 'utf8')), [`aab ${versionCode}`, `map ${versionCode}`]);
        saveBuild({ kind: 'apk', version, versionCode, outputs, project });
      }
      assert.deepEqual(fs.readdirSync(path.join(project, 'release', '1.0.1')).sort(), ['PingUp-1.0.1-4.aab', 'PingUp-1.0.1-5.aab', 'mapping-1.0.1-4.txt', 'mapping-1.0.1-5.txt']);
      assert.equal(fs.readdirSync(path.join(project, 'release', '1.0.2')).length, 2);
      assert.deepEqual(fs.readdirSync(path.join(project, 'apk')).sort(), ['PingUp-mapping.txt', 'PingUp.apk']);
      assert.equal(fs.readFileSync(path.join(project, 'apk', 'PingUp.apk'), 'utf8'), 'apk 6');
      fs.rmSync(path.join(outputs, 'mapping'), { recursive: true });
      assert.throws(() => saveBuild({ kind: 'aab', version: '1.0.3', versionCode: 7, outputs, project }), /mapping/);
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });
});

describe('Google Play in-app updates (the server still decides)', () => {
  const play = (p: Partial<PlayUpdateInfo> = {}): PlayUpdateInfo => ({ available: true, inProgress: false, flexible: true, immediate: true, status: 'unknown', ...p });
  it('no update from the server: nothing, whatever Play says', () => {
    assert.equal(updateRoute('none', play()), 'none');
  });
  it('optional: flexible download in the app', () => {
    assert.equal(updateRoute('optional', play()), 'flexible');
    assert.equal(updateRoute('optional', play({ flexible: false })), 'immediate');
  });
  it('required: immediate, resumed when interrupted', () => {
    assert.equal(updateRoute('required', play()), 'immediate');
    assert.equal(updateRoute('required', play({ available: false, inProgress: true })), 'immediate');
    assert.equal(updateRoute('required', play({ immediate: false })), 'store');
  });
  it('sideloaded / dev builds and Play not knowing the update yet: the store link', () => {
    assert.equal(updateRoute('optional', null), 'store');
    assert.equal(updateRoute('required', null), 'store');
    assert.equal(updateRoute('optional', play({ available: false })), 'store');
  });
  it('a finished download restarts instead of downloading again', () => {
    assert.equal(updateRoute('optional', play({ status: 'downloaded', available: false })), 'downloaded');
  });
});
