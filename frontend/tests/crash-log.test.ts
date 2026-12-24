/// <reference types="node" />
/** Crash log: places in the code are kept, personal details are not, and a fatal error is written at once. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crashEntries } from '@/lib/crashReport';
import { createLogger, errorFrames, formatLine, type LogSink } from '@/lib/logger';

const AT = new Date(Date.UTC(2026, 11, 24, 3));
const crash = (stack: string, message = 'boom') => Object.assign(new TypeError(message), { stack });

describe('crash log', () => {
  it('keeps where a release build crashed', () => {
    const err = crash('TypeError: boom\n    at renderRow (address at index.android.bundle:1:1234567)\n    at anonymous (address at /data/app/index.android.bundle:1:98765)\n    at apply (native)');
    assert.deepEqual(errorFrames(err), ['renderRow@index.android.bundle:1:1234567', 'anonymous@index.android.bundle:1:98765']);
    assert.match(formatLine('error', 'js_fatal', { err }, AT), /renderRow@index\.android\.bundle:1:1234567/);
  });

  it('never copies the message or addresses out of a stack', () => {
    const err = crash('Error: call +91 98765 43210\n    at a@b.co said 123456\n    at load (https://x.test/app.js?token=abc123:4:5)', 'call +91 98765 43210');
    const line = formatLine('error', 'js_fatal', { err }, AT);
    assert.doesNotMatch(line, /98765|a@b\.co|123456|token|abc123|x\.test/);
  });

  it('a fatal error is on disk before fatal() returns', () => {
    const written: string[] = [];
    const sink: LogSink = {
      append: async () => { throw new Error('too late'); }, appendNow: (_f, l) => { written.push(l); },
      list: () => [], remove: async () => {}, read: async () => '', uriOf: () => '',
    };
    createLogger({ sink, now: () => AT }).fatal('js_fatal', { err: crash('') });
    assert.equal(written.length, 1);
    assert.match(written[0], / ERROR js_fatal .*boom.*\n$/);
  });

  it('turns the phone’s own reasons into log lines', () => {
    const now = AT.getTime();
    const list = crashEntries(JSON.stringify([
      { reason: 'crash', time: now - 90_000, error: 'java.lang.IllegalStateException', message: 'no user a@b.co', frames: ['app.pingup.notify.PingUpCallService.start(PingUpCallService.kt:1204)', 'my secret text'] },
      { reason: 'low_memory', time: now - 5000, status: 0, inUse: true, memoryMb: 512, message: '' },
      null, { time: 1 },
    ]), now);
    assert.deepEqual(list.map((c) => c.level), ['error', 'warn']);
    const text = list.map((c) => formatLine(c.level, c.event, c.data, AT)).join('\n');
    assert.match(text, /"agoSec":90/);
    assert.match(text, /PingUpCallService\.kt:1204/);
    assert.match(text, /IllegalStateException/);
    assert.doesNotMatch(text, /a@b\.co|my secret/);
    assert.match(text, /"reason":"low_memory","agoSec":5,"status":0,"inUse":true,"memoryMb":512/);
    for (const bad of ['', '{}', 'null', '[1]']) assert.deepEqual(crashEntries(bad, now), []);
  });
});
