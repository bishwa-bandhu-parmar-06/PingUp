import { useEffect, useRef } from 'react';
import { usePathname } from 'expo-router';
import { captions, captionsNative, useCaptions } from '@/lib/captions';
import { shouldTranscribe, WANT_REPEAT_MS, type CaptionMsg, type CaptionUnavailable } from '@/lib/captionsCore';
import { groupCall, useGroupCall, groupIsVideo } from '@/lib/groupCall';
import { pip, pipWanted } from '@/lib/pip';
import { callEngine, useCallEngine } from '@/lib/rtc';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';

/** partial captions go out at most this often (final lines at once) */
const PARTIAL_EVERY_MS = 300;

/** Mounted once in the root layout: live captions (both directions) and picture-in-picture for video calls. */
export function CallFeaturesHost() {
  const { state, toast, endCall } = useApp();
  const engine = useCallEngine();
  const { room } = useGroupCall();
  const pathname = usePathname();
  const call = state.activeCall;
  const direct = call?.callId && call.phase === 'connected' && call.media !== 'group' ? call : null;
  const inRoom = !!room && !room.waiting;
  const key = direct ? `d:${direct.callId}` : inRoom ? `g:${room.roomId}` : null;
  const peerId = direct?.personId;

  /* ---------------- live captions ---------------- */
  const send = (msg: CaptionMsg) => (key?.startsWith('d:') ? callEngine.sendData(msg) : groupCall.sendData(msg) > 0);
  useEffect(() => { captions.reset(); }, [key]);
  useEffect(() => {
    if (!key) return;
    if (peerId) return callEngine.onData((m) => captions.receive(peerId, m, Date.now()));
    return groupCall.onData((from, m) => captions.receive(from, m, Date.now()));
  }, [key, peerId]);

  const { s, now } = useCaptions();
  // my ask to see captions, repeated so late joiners (and a data channel still opening) get it
  const asked = useRef(false);
  useEffect(() => {
    if (!key) return;
    if (!s.want) {
      if (asked.current) send({ t: 'cc-want', on: false });
      asked.current = false;
      return;
    }
    asked.current = true;
    send({ t: 'cc-want', on: true });
    const timer = setInterval(() => send({ t: 'cc-want', on: true }), WANT_REPEAT_MS);
    return () => clearInterval(timer);
  }, [key, s.want]); // eslint-disable-line react-hooks/exhaustive-deps

  // my speech becomes text only while someone asks, my mic is on and the call isn't on hold
  const muted = direct ? engine.muted : !!room?.muted;
  const held = !!direct?.heldByMe || !!direct?.heldByPeer;
  const transcribe = !!key && shouldTranscribe(s, now, { muted, held });
  const failed = useRef<CaptionUnavailable | null>(null);
  const noticed = useRef(new Set<string>());
  useEffect(() => {
    if (!transcribe || !key) return;
    let alive = true;
    failed.current = null;
    if (!noticed.current.has(key)) {
      noticed.current.add(key);
      toast(t('callExtras.captionsNotice'));
    }
    let lastSent = 0;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const fail = (reason: CaptionUnavailable) => {
      failed.current = reason;
      captions.setSpeaking(false);
      send({ t: 'cc-na', reason });
    };
    const onText = captionsNative.onCaption((text, final) => {
      clearTimeout(pending);
      const go = () => { lastSent = Date.now(); send({ t: 'cc', text, final }); };
      if (final || Date.now() - lastSent >= PARTIAL_EVERY_MS) go();
      else pending = setTimeout(go, PARTIAL_EVERY_MS);
    });
    const onErr = captionsNative.onError(fail);
    void captionsNative.start().then((r) => {
      if (!alive) return;
      if (r.ok) captions.setSpeaking(true);
      else fail(r.reason);
    });
    return () => {
      alive = false;
      clearTimeout(pending);
      onText.remove();
      onErr.remove();
      captionsNative.stop();
      captions.setSpeaking(false);
    };
  }, [transcribe, key]); // eslint-disable-line react-hooks/exhaustive-deps
  // someone (new) asks again while my phone can't caption: tell them why
  const wanters = Object.keys(s.wantedBy).sort().join(',');
  useEffect(() => {
    if (failed.current && key) send({ t: 'cc-na', reason: failed.current });
  }, [wanters]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------- picture-in-picture (video calls on their call screen) ---------------- */
  const onCallScreen = pathname.startsWith('/call/video') || pathname.startsWith('/call/group');
  const pipOn = onCallScreen && pipWanted({
    sharing: direct ? engine.sharing || engine.shareAsking : !!room?.sharing || !!room?.shareAsking,
    direct: direct ? { media: direct.media, connected: true, held } : null,
    room: inRoom ? { media: groupIsVideo(room) ? 'video' : 'voice', joined: true } : null,
  });
  useEffect(() => {
    pip.setEnabled(pipOn, { muted });
  }, [pipOn, muted]);
  useEffect(() => () => pip.setEnabled(false), []);
  // the PiP window's own buttons
  useEffect(() => {
    if (!pipOn) return;
    const sub = pip.onAction((a) => {
      if (a === 'hangup') {
        if (direct) endCall();
        else void groupCall.leave();
        return;
      }
      const m = a === 'mute';
      if (direct) callEngine.setMuted(m);
      else groupCall.setMuted(m);
    });
    return () => sub.remove();
  }, [pipOn, direct?.callId]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
