import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { MAX_COOLDOWN_MS, cooldownKey, cooldownLeft, parseEndsAt } from '@/lib/cooldownCore';

describe('resend-code countdown', () => {
  it('counts from the clock, so time spent with the app closed is taken off', () => {
    const start = 1_000_000;
    const endsAt = start + 60_000;
    assert.equal(cooldownLeft(endsAt, start), 60);
    // the app sat in the background (timers paused) for 45 s
    assert.equal(cooldownLeft(endsAt, start + 45_000), 15);
    assert.equal(cooldownLeft(endsAt, start + 59_001), 1);
    assert.equal(cooldownLeft(endsAt, start + 60_000), 0);
    assert.equal(cooldownLeft(endsAt, start + 600_000), 0);
  });
  it('a saved end time is used only while it is still ahead and believable', () => {
    const now = 5_000_000;
    assert.equal(parseEndsAt(String(now + 30_000), now), now + 30_000);
    assert.equal(parseEndsAt(String(now - 1), now), 0);
    assert.equal(parseEndsAt(String(now + MAX_COOLDOWN_MS + 1), now), 0);
    for (const junk of [null, undefined, '', 'abc', 'NaN']) assert.equal(parseEndsAt(junk, now), 0);
  });
  it('every resend screen keeps its countdown across an app restart', () => {
    for (const f of ['login', 'forgot-password', 'verify-email', 'set-password', 'google-link', 'delete-account', 'two-step', 'two-step-verify', 'edit-field']) {
      assert.match(readFileSync(`src/app/${f}.tsx`, 'utf8'), /useCooldown\('[a-z-]+'(, \w+)?\)/, f);
    }
  });
  it('screens where the email / phone can change keep one countdown per identifier', () => {
    for (const [f, id] of [['login', 'otpEmail'], ['forgot-password', 'identifier'], ['edit-field', 'value']]) {
      assert.match(readFileSync(`src/app/${f}.tsx`, 'utf8'), new RegExp(`useCooldown\\('${f}', ${id}\\)`), f);
    }
    // "use a different email" isn't blocked by the first one's countdown
    assert.notEqual(cooldownKey('login', 'a@example.com'), cooldownKey('login', 'b@example.com'));
  });
});
