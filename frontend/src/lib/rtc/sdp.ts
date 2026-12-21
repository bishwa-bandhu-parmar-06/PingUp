/**
 * SDP tuning for low-bandwidth calls (pure — unit tested).
 *
 * Opus goes first in the audio m-line, with in-band FEC (recovers lost packets), DTX (sends
 * almost nothing during silence) and a capped average bitrate, so voice stays clear on 2G/3G.
 */
export interface OpusOptions {
  /** bits/s; 24 kbps is clear wideband speech, 16 kbps for low data mode */
  maxAverageBitrate?: number;
  stereo?: boolean;
}

const OPUS_DEFAULT: Required<OpusOptions> = { maxAverageBitrate: 24_000, stereo: false };

export function preferOpus(sdp: string, opts: OpusOptions = {}): string {
  const o = { ...OPUS_DEFAULT, ...opts };
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);
  let inAudio = false;
  let mIndex = -1;
  let opusPt: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('m=')) {
      if (inAudio) break;
      inAudio = l.startsWith('m=audio');
      if (inAudio) mIndex = i;
      continue;
    }
    if (!inAudio) continue;
    const r = /^a=rtpmap:(\d+) opus\/48000/i.exec(l);
    if (r) { opusPt = r[1]; break; }
  }
  if (mIndex < 0 || !opusPt) return sdp;

  // m=audio <port> <proto> <pt...> → opus first
  const parts = lines[mIndex].split(' ');
  const pts = parts.slice(3).filter((p) => p !== opusPt);
  lines[mIndex] = [...parts.slice(0, 3), opusPt, ...pts].join(' ');

  const params: Record<string, string> = {
    useinbandfec: '1',
    usedtx: '1',
    maxaveragebitrate: String(Math.round(o.maxAverageBitrate)),
    stereo: o.stereo ? '1' : '0',
    'sprop-stereo': o.stereo ? '1' : '0',
  };
  const fmtpAt = lines.findIndex((l) => l.startsWith(`a=fmtp:${opusPt} `));
  if (fmtpAt >= 0) {
    const existing = lines[fmtpAt].slice(`a=fmtp:${opusPt} `.length).split(';').map((kv) => kv.trim()).filter(Boolean);
    const map = new Map(existing.map((kv) => { const [k, ...v] = kv.split('='); return [k.toLowerCase(), v.join('=')] as const; }));
    for (const [k, v] of Object.entries(params)) map.set(k, v);
    lines[fmtpAt] = `a=fmtp:${opusPt} ${[...map].map(([k, v]) => `${k}=${v}`).join(';')}`;
  } else {
    const rtpmapAt = lines.findIndex((l) => l.startsWith(`a=rtpmap:${opusPt} `));
    lines.splice(rtpmapAt + 1, 0, `a=fmtp:${opusPt} minptime=10;${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(';')}`);
  }
  return lines.join(eol);
}

/** a=fmtp parameters of the first Opus payload, for tests/diagnostics. */
export function opusParams(sdp: string): Record<string, string> | null {
  const pt = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp)?.[1];
  if (!pt) return null;
  const line = sdp.split(/\r?\n/).find((l) => l.startsWith(`a=fmtp:${pt} `));
  if (!line) return {};
  return Object.fromEntries(line.slice(`a=fmtp:${pt} `.length).split(';').map((kv) => kv.trim().split('=') as [string, string]));
}
