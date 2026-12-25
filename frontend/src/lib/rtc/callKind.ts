import type { ActiveCall } from '@/data/types';

/** Like WhatsApp: a call is a video call while anyone's camera (or shared screen) is on, else a voice call. */
export function callKind(call: Pick<ActiveCall, 'media' | 'lowData' | 'peerVideoPaused' | 'screenShare'>, cameraOff: boolean): { mine: boolean; peer: boolean; kind: 'voice' | 'video' } {
  const mine = call.screenShare === 'me' || (!cameraOff && !call.lowData);
  // nothing heard from them yet: their camera is as the call started
  const peer = call.screenShare === 'peer' || !(call.peerVideoPaused ?? call.media !== 'video');
  return { mine, peer, kind: mine || peer ? 'video' : 'voice' };
}

/** What to do when a camera (mine or theirs) changed: tell them about mine, and turn the call into voice or video.
 *  `said`: what they last heard about my camera (null: unsure, say it again; undefined: nothing yet). */
export function kindStep(call: ActiveCall, cameraOff: boolean, said: boolean | null | undefined, online: boolean): { tell: boolean; said: boolean | null; mine: boolean; next: ActiveCall | null } {
  const { mine, peer, kind } = callKind(call, cameraOff);
  return {
    mine,
    tell: online && mine !== (said === undefined ? call.media === 'video' : said),
    said: online ? mine : said ?? null,
    next: kind === call.media ? null : { ...call, media: kind, peerVideoPaused: !peer },
  };
}

/** The same for a group call. Alone in it (still ringing), it stays what it was started as. */
export function roomIsVideo(room: { media: 'voice' | 'video'; video: boolean; sharing?: boolean; joined: string[]; peerMedia: Record<string, { video: boolean }> }, me: string): boolean {
  const others = room.joined.filter((id) => id !== me);
  const mine = room.video || !!room.sharing;
  if (mine || !others.length) return mine || room.media === 'video';
  return others.some((id) => room.peerMedia[id]?.video ?? room.media === 'video');
}

/** Loudspeaker for video, earpiece for voice. A speaker the person chose stays on when a call turns into voice. */
export function speakerFor(kind: 'voice' | 'video', s: { speaker: boolean; speakerPicked: boolean }): { speaker: boolean; picked: boolean } {
  const chosen = s.speaker && s.speakerPicked;
  return { speaker: kind === 'video' || chosen, picked: chosen };
}
