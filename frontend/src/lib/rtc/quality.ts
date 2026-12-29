/** Call link quality + adaptive video (pure — unit tested). */
export type Quality = 'good' | 'fair' | 'poor';

export interface Sample {
  /** % of packets lost in the window (0–100) */
  lossPct: number;
  rttMs: number;
  jitterMs: number;
  /** how the call's media travels: straight between phones, or through the TURN relay (unknown: not reported) */
  route?: 'direct' | 'relay';
}

export function classify(s: Sample): Quality {
  if (s.lossPct >= 8 || s.rttMs >= 700 || s.jitterMs >= 80) return 'poor';
  if (s.lossPct >= 2 || s.rttMs >= 300 || s.jitterMs >= 30) return 'fair';
  return 'good';
}

const RANK: Record<Quality, number> = { good: 0, fair: 1, poor: 2 };

export class QualityTracker {
  private level: Quality = 'good';
  private better = 0;
  private worse = 0;
  /** `worsenAfter`: bad samples in a row before stepping down (1 = at once; more ignores a single spike) */
  constructor(private readonly recoverAfter = 3, private readonly worsenAfter = 1) {}
  get current(): Quality { return this.level; }
  /** returns the (stable) level after this sample */
  push(q: Quality): Quality {
    if (RANK[q] > RANK[this.level]) {
      this.better = 0;
      if (++this.worse >= this.worsenAfter) { this.level = q; this.worse = 0; }
    } else if (RANK[q] < RANK[this.level]) {
      this.worse = 0;
      if (++this.better >= this.recoverAfter) {
        this.level = RANK[this.level] - 1 === RANK.fair ? 'fair' : 'good';
        this.better = 0;
      }
    } else {
      this.better = 0;
      this.worse = 0;
    }
    return this.level;
  }
}

export interface Counters {
  packetsLost: number;
  packetsReceived: number;
}

/** Minimal shape of RTCStatsReport entries we use (RN-WebRTC returns a Map-like of these). */
export interface StatEntry {
  type: string;
  kind?: string;
  mediaType?: string;
  packetsLost?: number;
  packetsReceived?: number;
  jitter?: number;
  roundTripTime?: number;
  currentRoundTripTime?: number;
  state?: string;
  nominated?: boolean;
  fractionLost?: number;
  bytesSent?: number;
  bytesReceived?: number;
  id?: string;
  localCandidateId?: string;
  candidateType?: string;
}

/** Turn a stats snapshot into a window sample (loss from counter deltas vs. the previous snapshot). */
export function readStats(entries: Iterable<StatEntry>, prev?: Counters): { sample: Sample; counters: Counters } {
  let lost = 0, received = 0, jitter = 0, rtt = 0, remoteLoss: number | null = null;
  const types = new Map<string, string>();
  let localId: string | undefined;
  for (const e of entries) {
    if (e.type === 'local-candidate' && e.id && e.candidateType) types.set(e.id, e.candidateType);
    if (e.type === 'candidate-pair' && e.nominated && e.state === 'succeeded' && e.localCandidateId) localId = e.localCandidateId;
    if (e.type === 'inbound-rtp') {
      lost += Math.max(0, e.packetsLost ?? 0);
      received += e.packetsReceived ?? 0;
      if ((e.kind ?? e.mediaType) === 'audio' && e.jitter != null) jitter = Math.max(jitter, e.jitter * 1000);
    } else if (e.type === 'candidate-pair' && (e.nominated || e.state === 'succeeded') && e.currentRoundTripTime != null) {
      rtt = Math.max(rtt, e.currentRoundTripTime * 1000);
    } else if (e.type === 'remote-inbound-rtp') {
      if (e.roundTripTime != null) rtt = Math.max(rtt, e.roundTripTime * 1000);
      if (e.fractionLost != null) remoteLoss = Math.max(remoteLoss ?? 0, e.fractionLost * 100);
    }
  }
  const type = localId ? types.get(localId) : undefined;
  const route = type ? (type === 'relay' ? 'relay' as const : 'direct' as const) : undefined;
  const dLost = prev ? Math.max(0, lost - prev.packetsLost) : 0;
  const dRecv = prev ? Math.max(0, received - prev.packetsReceived) : 0;
  const inLoss = dLost + dRecv > 0 ? (dLost / (dLost + dRecv)) * 100 : 0;
  return {
    sample: { lossPct: Math.max(inLoss, remoteLoss ?? 0), rttMs: Math.round(rtt), jitterMs: Math.round(jitter), ...(route ? { route } : {}) },
    counters: { packetsLost: lost, packetsReceived: received },
  };
}

export interface VideoProfile {
  /** send video at all (false = audio-only) */
  enabled: boolean;
  maxBitrate: number;
  scaleResolutionDownBy: number;
  maxFramerate: number;
}

/** What to send for the current link — low data mode is audio-only, screen share favours sharpness over fps. */
export function videoProfile(q: Quality, opts: { lowData?: boolean; screen?: boolean; saver?: boolean } = {}): VideoProfile {
  // Use less data for calls: never above the "fair" profile (video stays on)
  if (opts.saver && q === 'good') q = 'fair';
  // a screen someone chose to share is always sent; low data only makes it smaller
  if (opts.lowData && opts.screen) q = 'poor';
  else if (opts.lowData) return { enabled: false, maxBitrate: 0, scaleResolutionDownBy: 4, maxFramerate: 1 };
  if (opts.screen) {
    return q === 'good'
      ? { enabled: true, maxBitrate: 1_500_000, scaleResolutionDownBy: 1, maxFramerate: 15 }
      : q === 'fair'
        ? { enabled: true, maxBitrate: 700_000, scaleResolutionDownBy: 1.25, maxFramerate: 10 }
        : { enabled: true, maxBitrate: 250_000, scaleResolutionDownBy: 2, maxFramerate: 5 };
  }
  return q === 'good'
    ? { enabled: true, maxBitrate: 900_000, scaleResolutionDownBy: 1, maxFramerate: 24 }
    : q === 'fair'
      ? { enabled: true, maxBitrate: 350_000, scaleResolutionDownBy: 2, maxFramerate: 15 }
      : { enabled: true, maxBitrate: 120_000, scaleResolutionDownBy: 4, maxFramerate: 10 };
}

/** Opus target for the link: voice stays first — it never drops below intelligible wideband. */
/** `shared`: music or a video's sound travels with it, which needs more than speech */
export const audioBitrate = (q: Quality, lowData?: boolean, saver?: boolean, shared?: boolean) => (shared ? (lowData || q === 'poor' ? 24_000 : q === 'fair' || saver ? 40_000 : 64_000) : lowData || q === 'poor' ? 16_000 : q === 'fair' || saver ? 20_000 : 28_000);

/** Bytes sent / received so far on the call's transport (for Network usage). */
export function transportBytes(entries: Iterable<StatEntry>): { sent: number; received: number } {
  let sent = 0, received = 0, pairSent = 0, pairReceived = 0;
  for (const e of entries) {
    if (e.type === 'transport') { sent += e.bytesSent ?? 0; received += e.bytesReceived ?? 0; }
    else if (e.type === 'candidate-pair' && (e.nominated || e.state === 'succeeded')) { pairSent += e.bytesSent ?? 0; pairReceived += e.bytesReceived ?? 0; }
  }
  return sent || received ? { sent, received } : { sent: pairSent, received: pairReceived };
}
