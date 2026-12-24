/// <reference types="node" />
/** Opt-in crash reports: nothing personal leaves the phone. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CRASH_SECURE_KEYS, buildCrashReport, enqueue, MAX_QUEUED, nativeKind, parseQueue, safeErrorName, scrubCrashText } from '@/lib/crashReportsCore';

const device = { appVersion: '1.4.2', osVersion: 'Android 15', deviceModel: 'Google Pixel 8' };

describe('crash report scrubber', () => {
  it('masks emails, phone numbers and tokens', () => {
    assert.equal(scrubCrashText('mail priya.k@example.co.in now'), 'mail [email] now');
    assert.equal(scrubCrashText('call +91 98765 43210'), 'call [phone]');
    assert.equal(scrubCrashText('call 9876543210'), 'call [phone]');
    assert.equal(scrubCrashText('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fw'), '[jwt]');
    assert.equal(scrubCrashText('Bearer abcdefghijklmnop123'), 'Bearer [token]');
    assert.equal(scrubCrashText('k=0123456789abcdef0123456789abcdef'), 'k=[hex]');
    assert.equal(scrubCrashText('token: s3cr3t-value'), 'token=[redacted]');
    assert.equal(scrubCrashText('blob QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0123456789+/=='), 'blob [b64]');
  });

  it('masks account names in file paths', () => {
    assert.equal(scrubCrashText('/Users/priya/dev/app.js'), '/Users/[user]/dev/[file].js');
    assert.equal(scrubCrashText('/home/rahul/x'), '/home/[user]/x');
    assert.equal(scrubCrashText('C:\\Users\\Asha\\x'), 'C:_Users_[user]_x');
    assert.equal(scrubCrashText('/data/user/0/app.pingup.mobile/files'), '/data/user/0/[app]/files');
  });

  it('masks file names, usernames in links, IPs and email:port; API paths stay', () => {
    assert.equal(scrubCrashText('/data/user/0/app.pingup.mobile/files/IMG_priya.jpg'), '/data/user/0/[app]/files/[file].jpg');
    assert.equal(scrubCrashText('https://pingup.app/u/priya_k ok'), 'https://pingup.app/u/[user] ok');
    assert.equal(scrubCrashText('/users/by-username/rahul99'), '/users/by-username/[user]');
    assert.equal(scrubCrashText('connect 192.168.1.5:8081 failed'), 'connect [ip] failed');
    assert.equal(scrubCrashText('[fe80::1c2a:3b4c]:443 x'), '[ip] x');
    assert.equal(scrubCrashText('priya@gmail.com:5 x'), '[email]:5 x');
    assert.equal(scrubCrashText('GET https://api.pingup.app/api/v1/users/home/feed'), 'GET https://api.pingup.app/api/v1/users/home/feed');
    assert.equal(scrubCrashText('at x (/src/app/chat.tsx:10:5)'), 'at x (/src/app/chat.tsx:10:5)');
  });

  it('keeps code locations readable', () => {
    assert.equal(scrubCrashText('app.pingup.notify.Notifier.show(Notifier.kt:120)'), 'app.pingup.notify.Notifier.show(Notifier.kt:120)');
    assert.equal(scrubCrashText('ChatScreen@index.android.bundle:1:234567'), 'ChatScreen@index.android.bundle:1:234567');
  });

  it('only characters the server accepts, capped', () => {
    assert.equal(scrubCrashText('a"b\'c\nd'), 'a_b_c d');
    assert.equal(scrubCrashText('ab '.repeat(200)).length, 200);
  });

  it('error names: identifiers only', () => {
    assert.equal(safeErrorName('TypeError'), 'TypeError');
    assert.equal(safeErrorName('java.lang.IllegalStateException'), 'java.lang.IllegalStateException');
    assert.equal(safeErrorName('Cannot read "Priya"'), 'Error');
    assert.equal(safeErrorName(undefined), 'Error');
  });
});

describe('crash reports', () => {
  it('a report carries only name, frames, versions and model', () => {
    const r = buildCrashReport('js_fatal', { errorName: 'TypeError', frames: ['send@index.android.bundle:1:2', 'see priya@x.com', 42], at: 1000 }, device);
    assert.deepEqual(Object.keys(r).sort(), ['appVersion', 'at', 'deviceModel', 'errorName', 'frames', 'kind', 'osVersion']);
    assert.deepEqual(r.frames, ['send@index.android.bundle:1:2', 'see [email]']);
    assert.equal(r.deviceModel, 'Google Pixel 8');
  });

  it('phone-caused stops are not crashes', () => {
    assert.equal(nativeKind('crash'), 'native_crash');
    assert.equal(nativeKind('not_responding'), 'anr');
    assert.equal(nativeKind('native_crash'), 'native');
    for (const r of ['low_memory', 'killed', 'too_much_battery', undefined]) assert.equal(nativeKind(r), null);
  });

  it('queue: bounded, the same crash once, survives a bad value', () => {
    let q = parseQueue('not json');
    assert.deepEqual(q, []);
    const a = buildCrashReport('js_fatal', { errorName: 'TypeError', frames: ['a@b.bundle:1:1'], at: 1 }, device);
    q = enqueue(enqueue(q, a), { ...a, at: 2 });
    assert.equal(q.length, 1);
    for (let i = 0; i < 10; i++) q = enqueue(q, { ...a, errorName: `E${i}` });
    assert.equal(q.length, MAX_QUEUED);
    assert.equal(parseQueue(JSON.stringify(q)).length, MAX_QUEUED);
  });
});

describe('crash-report opt-in is per person', () => {
  const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
  it('the switch and queue use the shared keys', () => {
    assert.deepEqual(Object.values(CRASH_SECURE_KEYS).sort(), ['pingup.crashAutoSend.v1', 'pingup.crashQueue.v1']);
    assert.match(src('src/lib/crashUpload.ts'), /CRASH_SECURE_KEYS\.on[\s\S]*CRASH_SECURE_KEYS\.queue/);
  });
  it('wiping local data deletes both keys', () => {
    assert.match(src('src/lib/accountWipe.ts'), /step\('crash'[^\n]*CRASH_SECURE_KEYS/);
  });
  it('every session end turns it off and clears the queue', () => {
    assert.match(src('src/app/_layout.tsx'), /onSessionEnded\([\s\S]*crashAutoSend\.set\(false\)[\s\S]*\}\), \[\]\);/);
  });
});
