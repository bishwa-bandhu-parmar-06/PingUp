/// <reference types="node" />
/** Group call mesh (up to 4 people, 3 connections per phone): negotiation, repair and uplink budget. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  answerFits, audioLevels, incomingOfferStep, pickSpeaker, SPEAK_LEVEL, MAX_OFFER_RESENDS, MAX_ROOM_PEOPLE, meshDegradation, meshVideo, offerStep, politeTo, restartDelay, STALE_OFFER_MS,
} from '@/lib/rtc/groupCallCore';
import { audioBitrate } from '@/lib/rtc/quality';

const g = readFileSync('src/lib/groupCall.ts', 'utf8');
const fn = (name: string) => {
  const at = g.search(new RegExp(`(async function|function|const) ${name}\\b`));
  assert.ok(at >= 0, name);
  // up to the function's closing brace at column 0
  const end = g.slice(at).search(/\r?\n\}\r?\n/);
  return g.slice(at, end > 0 ? at + end + 3 : at + 3000);
};

describe('who gives way when both offer at once', () => {
  it('exactly one of two people is polite', () => {
    assert.equal(politeTo('a', 'b'), false);
    assert.equal(politeTo('b', 'a'), true);
  });
  it('an incoming offer: polite rolls back, the other keeps its own', () => {
    assert.equal(incomingOfferStep('have-local-offer', true, false), 'rollback-answer');
    assert.equal(incomingOfferStep('have-local-offer', false, false), 'keep-mine');
    assert.equal(incomingOfferStep('stable', true, false), 'answer');
    assert.equal(incomingOfferStep('stable', false, false), 'answer');
  });
  it('a resent copy of an offer I answered: answer again, no renegotiation', () => {
    assert.equal(incomingOfferStep('stable', false, true), 'resend-answer');
    // still glare when I have my own offer out
    assert.equal(incomingOfferStep('have-local-offer', true, true), 'rollback-answer');
  });
});

describe('making an offer', () => {
  it('stable: offer', () => assert.equal(offerStep('stable', false, 0), 'offer'));
  it('an offer of mine is young: wait for its answer; a restart runs after it', () => {
    assert.equal(offerStep('have-local-offer', false, 1000), 'skip');
    assert.equal(offerStep('have-local-offer', true, 1000), 'after-answer');
  });
  it('an offer unanswered too long, or a half-done answer: roll back first', () => {
    assert.equal(offerStep('have-local-offer', false, STALE_OFFER_MS), 'rollback');
    assert.equal(offerStep('have-local-offer', true, STALE_OFFER_MS + 1), 'rollback');
    assert.equal(offerStep('have-remote-offer', false, 0), 'rollback');
  });
  it('a closed connection makes no offer', () => assert.equal(offerStep('closed', true, 0), 'skip'));
});

describe('answers', () => {
  it('only an offer still waiting takes an answer (a repeated one is dropped)', () => {
    assert.equal(answerFits('have-local-offer'), true);
    assert.equal(answerFits('stable'), false);
    assert.equal(answerFits('have-remote-offer'), false);
  });
  it('after an ICE restart, an answer with their old ICE name is for an earlier offer', () => {
    assert.equal(answerFits('have-local-offer', { restart: true, ufrag: 'old', theirs: 'old' }), false);
    assert.equal(answerFits('have-local-offer', { restart: true, ufrag: 'new', theirs: 'old' }), true);
    assert.equal(answerFits('have-local-offer', { restart: false, ufrag: 'old', theirs: 'old' }), true);
  });
  it('unanswered offers are sent again a couple of times', () => {
    assert.ok(MAX_OFFER_RESENDS >= 1 && MAX_OFFER_RESENDS <= 3);
    assert.ok(STALE_OFFER_MS >= 3000 && STALE_OFFER_MS <= 10_000);
  });
});

describe('repairing a broken connection', () => {
  it('failed: the glare winner restarts at once, the other later as a backup', () => {
    assert.equal(restartDelay('failed', 'a', 'b'), 0);
    assert.ok(restartDelay('failed', 'b', 'a') > 0);
  });
  it('disconnected (wifi ↔ mobile): a restart within seconds, not after ICE gives up', () => {
    const first = restartDelay('disconnected', 'a', 'b');
    const backup = restartDelay('disconnected', 'b', 'a');
    assert.ok(first > 0 && first <= 5000, String(first));
    assert.ok(backup > first && backup <= 12_000, String(backup));
  });
});

describe('uplink budget for 3 copies of my video', () => {
  for (const screen of [false, true]) {
    it(`${screen ? 'screen' : 'camera'}: less per person as people join, less on a weak link`, () => {
      for (const q of ['good', 'fair', 'poor'] as const) {
        const [one, two, three] = [1, 2, 3].map((n) => meshVideo(n, q, screen));
        assert.ok(one.maxBitrate > two.maxBitrate && two.maxBitrate > three.maxBitrate, q);
        assert.ok(three.maxFramerate <= one.maxFramerate);
      }
      for (const n of [1, 2, 3]) {
        const [good, fair, poor] = (['good', 'fair', 'poor'] as const).map((q) => meshVideo(n, q, screen));
        assert.ok(good.maxBitrate > fair.maxBitrate && fair.maxBitrate > poor.maxBitrate);
        assert.ok(poor.scaleResolutionDownBy >= good.scaleResolutionDownBy);
      }
    });
  }
  it('camera with 3 people stays near 1 Mbps in all, so voice keeps room on Indian mobile data', () => {
    const total = 3 * meshVideo(3, 'good', false).maxBitrate + 3 * audioBitrate('good');
    assert.ok(total <= 1_000_000, String(total));
    assert.ok(3 * meshVideo(3, 'poor', false).maxBitrate <= 300_000);
  });
  it('more people than the mesh holds: the 3-copy budget', () => {
    assert.deepEqual(meshVideo(MAX_ROOM_PEOPLE + 2, 'good', false), meshVideo(3, 'good', false));
    assert.deepEqual(meshVideo(0, 'good', false), meshVideo(1, 'good', false));
  });
  it('a shared screen keeps its sharpness, the camera bends', () => {
    assert.equal(meshDegradation(true), 'maintain-resolution');
    assert.equal(meshDegradation(false), 'balanced');
  });
  it('voice never drops below intelligible on a poor link', () => {
    assert.ok(audioBitrate('poor') >= 16_000);
  });
});

describe('groupCall.ts wiring', () => {
  it('offers, answers and candidates for one person run one at a time', () => {
    assert.match(fn('onSignal'), /return serial\(d\.from, async \(\) => \{ if \(\(departures\.get\(d\.from\) \?\? 0\) === seen\) await handleSignal\(d\); \}\)/);
    assert.match(g, /const offerTo = \(userId: string, restart = false\) => serial\(userId, \(\) => makeOffer\(userId, restart\)\)/);
    assert.match(g, /const offerAdded = \(userId: string, e: Peer\) => serial\(userId/);
    // inside the queue the un-queued versions are used (no waiting on itself)
    assert.doesNotMatch(fn('handleSignal'), /offerTo\(|offerAdded\(/);
    assert.match(fn('stopMedia'), /chains\.clear\(\)/);
  });
  it('a resend goes only while it is my latest description (not localDescription, which RN rewrites)', () => {
    assert.match(fn('sendSdp'), /e\.desc === desc/);
    assert.doesNotMatch(/const still = [^\n]*/.exec(fn('sendSdp'))?.[0] ?? '', /localDescription/);
  });
  it('glare and duplicates use the pure rules', () => {
    const h = fn('handleSignal');
    assert.match(h, /incomingOfferStep\(signalingState\(e\.pc\), politeTo\(me, d\.from\), e\.lastOffer === d\.sdp\.sdp\)/);
    assert.match(h, /answerFits\(signalingState\(e\.pc\), \{ restart: e\.restartOffer, ufrag, theirs: e\.ufrag \}\)/);
    assert.match(h, /await flushIce\(m, e\);\s+const answer = await e\.pc\.createAnswer\(\)/);
  });
  it('local descriptions carry Opus FEC / DTX at a speech bitrate', () => {
    assert.match(fn('setLocal'), /preferOpus\(raw \?\? '', \{ maxAverageBitrate: 24_000 \}\)/);
    assert.match(fn('makeOffer'), /setLocal\(state\.room\.roomId, userId, e, 'offer', offer\.sdp\)/);
    assert.match(fn('handleSignal'), /setLocal\(d\.roomId, d\.from, e, 'answer', answer\.sdp\)/);
  });
  it('disconnected or failed: an ICE restart after the pure delay', () => {
    assert.match(g, /else if \(s === 'failed' \|\| s === 'disconnected'\) \{[\s\S]{0,200}repairLater\(userId, entry, s\)/);
    assert.match(fn('repairLater'), /restartDelay\(conn, me, userId\)/);
    assert.match(fn('repairLater'), /e\.restarts >= MAX_RESTARTS/);
  });
  it('a restart keeps the pool size it started with, and a failed setConfiguration does not stop it', () => {
    assert.match(g, /const pcConfig = \(c: object\) => \(\{ \.\.\.c, bundlePolicy: 'max-bundle', iceCandidatePoolSize: 1 \}\)/);
    assert.match(g, /new m\.RTCPeerConnection\(pcConfig\(rtcCfg\.config\) as never\)/);
    assert.match(fn('makeOffer'), /try \{\s+if \(cfg\.ok[^\n]*setConfiguration\?\.\(pcConfig\(cfg\.config\)\)/);
  });
  it('every new or closed connection re-shares the uplink; links are watched with stats', () => {
    assert.match(fn('openPeer'), /entry\.audio = pc\.addTrack\(t, local!\);[\s\S]{0,120}tuneAll\(\)/);
    assert.match(fn('dropPeer'), /if \(e\) tuneAll\(\)/);
    assert.match(fn('tune'), /meshVideo\(peers\.size, theirs \? 'poor' : q, !!screen\)/);
    assert.match(fn('watchLinks'), /readStats\(report\.values\(\), e\.counters\)/);
    assert.match(fn('enterRoom'), /watchLinks\(\)/);
    assert.match(fn('stopMedia'), /clearInterval\(statsTimer\)/);
    assert.doesNotMatch(g, /sizeVideo/);
  });
  it('someone who left and comes back: old connection and old mute state are dropped', () => {
    assert.match(g, /case 'gcall:left': if \(room\?\.roomId === roomId\) \{ departures\.set\([^\n]*dropPeer\(d\.userId as string\); forgetMedia\(d\.userId as string\); \}/);
    assert.match(g, /if \(id && id !== me && peers\.has\(id\)\) dropPeer\(id\);/);
  });
  it('timers of a dropped connection are cleared', () => {
    const d = fn('dropPeer');
    for (const t of ['slow', 'late', 'answerWait']) assert.match(d, new RegExp(`clearTimeout\\(e\\.${t}\\)`));
  });
});

describe('active speaker', () => {
  it('the loudest person above the talking level', () => {
    assert.equal(pickSpeaker({ a: 0.2, b: 0.5, c: 0.01 }, null), 'b');
    assert.equal(pickSpeaker({ a: 0.01, b: 0.02 }, null), null);
  });
  it('the current speaker stays through a short dip (no flicker), then nobody', () => {
    assert.equal(pickSpeaker({ a: SPEAK_LEVEL * 0.75, b: 0.01 }, 'a'), 'a');
    assert.equal(pickSpeaker({ a: 0.005 }, 'a'), null);
    assert.equal(pickSpeaker({}, 'gone'), null);
  });
  it('levels from stats: what I hear, and my own microphone', () => {
    const l = audioLevels([
      { type: 'inbound-rtp', kind: 'audio', audioLevel: 0.3 },
      { type: 'inbound-rtp', kind: 'video' },
      { type: 'media-source', kind: 'audio', audioLevel: 0.1 },
      { type: 'candidate-pair' },
    ]);
    assert.deepEqual(l, { heard: 0.3, mine: 0.1 });
    assert.deepEqual(audioLevels([]), { heard: 0, mine: null });
  });
  it('polled each second only on screen; patched only when it changes; quality every third tick', () => {
    const w = fn('watchLinks');
    assert.match(g, /const STATS_MS = 1_000;/);
    assert.match(w, /const speakers = visible && !!state\.room && !state\.room\.waiting;/);
    assert.match(w, /if \(speaking !== room\.speaking\) patchRoom\(\{ speaking \}\)/);
    assert.match(w, /\+\+statsTick % QUALITY_EVERY === 0/);
    assert.match(w, /if \(!room\.muted && !isHeld\(room\.onHold, me\)\) levels\[me\] = mine;/);
  });
});

describe('screen-facing room state', () => {
  it('each person\'s connection state, removed when they go', () => {
    assert.match(g, /peerState\?: Record<string, string>;/);
    assert.match(g, /\['connecting', 'connected', 'disconnected', 'failed'\]\.includes\(s\)[^\n]*patchRoom\(\{ peerState: \{ \.\.\.state\.room\.peerState, \[userId\]: s \} \}\)/);
    assert.match(fn('dropPeer'), /const \{ \[userId\]: _was, \.\.\.peerState \} = room\.peerState \?\? \{\};/);
  });
  it('in the background without PiP remote video rests, and comes back; my camera is left alone', () => {
    assert.match(g, /setVisible\(on: boolean\) \{[\s\S]{0,160}showRemoteVideo\(\)/);
    const show = fn('showRemoteVideo');
    assert.match(show, /if \(r\.track\?\.kind === 'video'\) r\.track\.enabled = visible;/);
    assert.doesNotMatch(show, /local|setVideo/);
    assert.match(g, /if \(e\.track\?\.kind === 'video' && !visible\) \(e\.track as \{ enabled\?: boolean \}\)\.enabled = false;/);
  });
});
