import { useEffect, useRef } from 'react';
import { usePathname } from 'expo-router';
import { captionPrefs, captions, captionsNative, captionTranslate, useCaptions } from '@/lib/captions';
import { needsTranslation, shouldTranscribe, spokenLanguages, WANT_REPEAT_MS, type CaptionMsg, type CaptionUnavailable } from '@/lib/captionsCore';
import { groupCall, useGroupCall, groupIsVideo } from '@/lib/groupCall';
import { pip, pipWanted } from '@/lib/pip';
import { callEngine, useCallEngine } from '@/lib/rtc';
import { useApp } from '@/store/AppStore';
import { getLocale, LOCALE_INFO, t } from '@/i18n';

/** partial captions go out at most this often (final lines at once) */
const PARTIAL_EVERY_MS = 300;
/** words still being spoken are translated at most this often per person (finished lines at once) */
const TRANSLATE_PARTIAL_MS = 700;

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

  const { s, now, prefs } = useCaptions();
  useEffect(() => { void captionPrefs.load(); }, []);

  // shown in English: others' lines in Hindi (or another language) are translated on this phone
  const lines = s.want && prefs.english ? s.lines : null;
  const tx = useRef(new Map<string, { busy: boolean; done: string; next: string | null; at: number; timer?: ReturnType<typeof setTimeout> }>());
  useEffect(() => {
    if (!lines || !captionTranslate.available()) return;
    for (const [from, l] of Object.entries(lines)) {
      const src = needsTranslation(l.text, l.lang, 'en');
      if (!src) continue;
      const j = tx.current.get(from) ?? { busy: false, done: '', next: null, at: 0 };
      tx.current.set(from, j);
      if (j.done === l.text) continue;
      j.next = l.text;
      const run = () => {
        const text = j.next;
        if (!text || j.busy) return;
        j.busy = true; j.next = null; j.at = Date.now();
        void captionTranslate.translate(text, src, 'en').then((out) => {
          j.busy = false; j.done = text;
          if (out) captions.translated(from, text, out);
          if (j.next) run();
        });
      };
      clearTimeout(j.timer);
      const wait = l.final ? 0 : Math.max(0, TRANSLATE_PARTIAL_MS - (Date.now() - j.at));
      if (wait) j.timer = setTimeout(run, wait); else run();
    }
  }, [lines]);
  useEffect(() => {
    if (lines) return;
    for (const j of tx.current.values()) clearTimeout(j.timer);
    tx.current.clear();
  }, [!!lines]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => captionTranslate.release(), [key]);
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
    const onText = captionsNative.onCaption((text, final, lang) => {
      clearTimeout(pending);
      const go = () => { lastSent = Date.now(); send({ t: 'cc', text, final, ...(lang ? { lang } : {}) }); };
      if (final || Date.now() - lastSent >= PARTIAL_EVERY_MS) go();
      else pending = setTimeout(go, PARTIAL_EVERY_MS);
    });
    const onErr = captionsNative.onError(fail);
    const spoken = spokenLanguages(captionPrefs.get().speech, LOCALE_INFO[getLocale()].tag);
    void captionsNative.start(spoken).then((r) => {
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
  }, [transcribe, key, prefs.speech]); // eslint-disable-line react-hooks/exhaustive-deps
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
