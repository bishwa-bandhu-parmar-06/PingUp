/// <reference types="node" />
/** Protect IP (relay-only config) and in-call reactions (pure parts). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildRtcConfig, hasTurn } from '@/lib/rtc/ice';
import { getProtectIp, protectIpNow, setProtectIpLoading, setProtectIpValue } from '@/lib/rtc/ipProtectCore';
import { CALL_REACTIONS, callReactionsNow, pushCallReaction } from '@/lib/callReactions';

const STUN = { urls: ['stun:stun.l.google.com:19302'] };
const TURN = { urls: ['turn:turn.example.org:3478?transport=udp', 'turns:turn.example.org:5349', 'stun:turn.example.org:3478'], username: 'u', credential: 'p' };

describe('Protect IP address in calls', () => {
  it('off: every server, all routes', () => {
    const r = buildRtcConfig([STUN, TURN], false);
    assert.ok(r.ok);
    assert.equal(r.config.iceTransportPolicy, 'all');
    assert.deepEqual(r.config.iceServers, [STUN, TURN]);
  });

  it('on: relay only, TURN urls only', () => {
    const r = buildRtcConfig([STUN, TURN], true);
    assert.ok(r.ok);
    assert.equal(r.config.iceTransportPolicy, 'relay');
    assert.deepEqual(r.config.iceServers, [{ ...TURN, urls: ['turn:turn.example.org:3478?transport=udp', 'turns:turn.example.org:5349'] }]);
  });

  it('on without a usable relay: refused, never a direct connection', () => {
    assert.deepEqual(buildRtcConfig([STUN], true), { ok: false, reason: 'no_relay' });
    assert.deepEqual(buildRtcConfig([], true), { ok: false, reason: 'no_relay' });
    // a TURN url without credentials can't relay
    assert.deepEqual(buildRtcConfig([{ urls: 'turn:x.org' }], true), { ok: false, reason: 'no_relay' });
  });

  it('hasTurn', () => {
    assert.equal(hasTurn([STUN]), false);
    assert.equal(hasTurn([STUN, TURN]), true);
    assert.equal(hasTurn([{ urls: 'turn:x.org' }]), false);
  });

  it('a call waits for the saved choice before reading it', async () => {
    setProtectIpValue(false);
    let release!: () => void;
    setProtectIpLoading(new Promise<void>((r) => { release = () => { setProtectIpValue(true); r(); }; }));
    const pending = protectIpNow();
    release();
    assert.equal(await pending, true);
    assert.equal(getProtectIp(), true);
    setProtectIpValue(false);
  });
});

describe('call reactions', () => {
  it('matches the server’s set', () => {
    assert.deepEqual([...CALL_REACTIONS], ['👍', '❤️', '😂', '😮', '💀', '👏', '🎉']);
  });
  it('keeps at most 12 floating', () => {
    for (let i = 0; i < 20; i++) pushCallReaction('c1', 'u', '👍');
    pushCallReaction('c2', 'v', '🎉');
    const now = callReactionsNow();
    assert.equal(now.length, 12);
    assert.deepEqual(now.at(-1), { key: now.at(-1)!.key, callId: 'c2', userId: 'v', emoji: '🎉' });
  });
});
