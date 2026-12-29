import { useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Pause, Play } from 'lucide-react-native';
import { getPerson } from '@/data/people';
import { callTelecom } from '@/lib/callTelecom';
import { focusStep, initialFocus, ringEnded, type FocusCtx, type FocusInput } from '@/lib/callFocusCore';
import { createInflight, telecomAction, telecomMessage, telecomTarget, type AppSnapshot, type TelecomEvent, type TelecomInput, type TelecomTarget } from '@/lib/callTelecomCore';
import { groupCall, groupIsVideo, useGroupCall } from '@/lib/groupCall';
import { callScreen } from '@/lib/useCallSession';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';
import { AppText } from './AppText';

const nowMs = () => Date.now();

/** Calls from other apps (phone, WhatsApp) hold the Vaanio call instead of cutting it, and its end resumes it.
 *  Keeps Android Telecom in step with the call, and runs the audio-focus fallback. Mounted once in the root layout. */
export function CallTelecomHost() {
  const { state, callControls, acceptCall, declineCall, endCall } = useApp();
  const { room } = useGroupCall();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const call = state.activeCall;
  const inc = state.incomingCall;
  const direct = call && call.media !== 'group' && call.callId ? call : null;
  // a group room held for another app's call: my mic and camera are off meanwhile (as they were before, after)
  const groupLocal = useRef<{ muted: boolean; video: boolean } | null>(null);
  const [groupLocalHeld, setGroupLocalHeld] = useState(false);
  const groupHeld = !!room && (groupCall.held || groupLocalHeld);
  const [autoHeld, setAutoHeld] = useState(false);
  /** the other app's call ended: this call stays on hold until Resume is tapped (its id, so a new call starts clean) */
  const [askResume, setAskResume] = useState<string | null>(null);

  const input: TelecomInput = {
    incoming: inc ? { callId: inc.callId, name: getPerson(inc.personId).name, video: inc.media === 'video' } : null,
    active: direct ? { callId: direct.callId!, name: getPerson(direct.personId).name, video: direct.media === 'video', connected: direct.phase === 'connected', heldByMe: !!direct.heldByMe } : null,
    held: state.heldCall?.callId ? { callId: state.heldCall.callId } : null,
    room: room ? { roomId: room.roomId, name: t(groupIsVideo(room) ? 'callScreen.groupVideo' : 'callScreen.groupVoice'), video: groupIsVideo(room), waiting: room.waiting, heldByMe: groupHeld } : null,
  };
  const snapshot: AppSnapshot = {
    incoming: input.incoming,
    active: input.active,
    room: input.room,
  };
  const latest = useRef({ snapshot, inc, room, direct, groupHeld, pathname });
  // first effect: the handlers below always see this render's call state
  useEffect(() => { latest.current = { snapshot, inc, room, direct, groupHeld, pathname }; });

  // 1) Telecom knows the call: added when it rings / is placed, active, held, video or not, ended
  const sent = useRef<TelecomTarget | null>(null);
  const inputKey = JSON.stringify(input);
  useEffect(() => {
    const next = telecomTarget(input, sent.current);
    const msg = telecomMessage(sent.current, next);
    sent.current = next;
    if (msg) callTelecom.update(msg);
  }, [inputKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 2) hold / resume through the existing Vaanio actions (1-to-1: the server tells the other person "On hold")
  const inflight = useRef(createInflight());
  const fm = useRef(initialFocus);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const ctxNow = (): FocusCtx => {
    const l = latest.current;
    return {
      inCall: !!l.direct || !!l.room,
      connected: l.direct ? l.direct.phase === 'connected' : !!l.room && !l.room.waiting,
      held: l.direct ? !!l.direct.heldByMe : l.groupHeld,
      telecom: callTelecom.ownsFocus(),
      ringing: !!l.inc,
    };
  };

  const perform = async (kind: 'hold' | 'resume') => {
    const key = sent.current?.key ?? '';
    const a = telecomAction(kind, latest.current.snapshot, key);
    let ok = true;
    if (a) {
      await inflight.current.run(a, async () => {
        if (a === 'hold' || a === 'resume') ok = await callControls.hold(a === 'hold');
        else if (a === 'holdGroup') {
          // silent here at once: the server's answer can be slow, and the other call is already on
          groupCall.setLocalHold(true);
          // everyone sees "On hold"; the local mute below is only the fallback (offline, older server)
          if ((await groupCall.hold(true, true)).ok) return;
          const r = latest.current.room;
          groupLocal.current = { muted: !!r?.muted, video: !!r?.video };
          groupCall.setMuted(true);
          if (r?.video) groupCall.setVideo(false);
          setGroupLocalHeld(true);
        } else if (a === 'resumeGroup') {
          groupCall.setLocalHold(false);
          if (groupCall.externalHold) { ok = (await groupCall.hold(false, true)).ok; return; }
          const before = groupLocal.current;
          if (before) {
            groupLocal.current = null;
            setGroupLocalHeld(false);
            groupCall.setMuted(before.muted);
            if (before.video) groupCall.setVideo(true);
          } else if (groupCall.held) ok = (await groupCall.hold(false)).ok;
        }
      });
    }
    // our audio mode goes to the other call while held, and comes back after
    callTelecom.setFocusHeld(kind === 'hold' && ok);
    if (kind === 'hold' && !ok) feed({ type: 'holdFailed' });
  };

  const feed = (i: FocusInput) => {
    const r = focusStep(fm.current, ctxNow(), i, nowMs());
    fm.current = r.next;
    setAutoHeld(r.next.autoHeld);
    clearTimeout(timer.current);
    if (r.wakeAt) timer.current = setTimeout(() => feed({ type: 'tick' }), Math.max(0, r.wakeAt - nowMs()) + 20);
    // a phone call ended: ask before the camera and mic come back, instead of resuming by itself
    if (r.action === 'resume' && i.type === 'telecomResume') setAskResume(latest.current.direct?.callId ?? latest.current.room?.roomId ?? null);
    else if (r.action) void perform(r.action);
  };
  const feedRef = useRef(feed);

  const onTelecom = async (action: TelecomEvent, key: string) => {
    // hold / resume: through the focus machine, so the call is resumed by itself only if we held it
    if (action === 'hold') return feedRef.current({ type: 'telecomHold' });
    if (action === 'resume') return feedRef.current({ type: 'telecomResume' });
    const l = latest.current;
    const a = telecomAction(action, l.snapshot, key);
    if (!a) return;
    await inflight.current.run(a, async () => {
      if (a === 'hangup') endCall();
      else if (a === 'leaveGroup') await groupCall.leave().catch(() => {});
      else if (a === 'decline' && l.inc) declineCall(l.inc.callId);
      else if (a === 'answer' && l.inc) {
        // a headset / car / watch answered
        const c = l.inc;
        if (await acceptCall(c.callId)) {
          const target = callScreen({ personId: c.personId, media: c.media });
          if (latest.current.pathname.startsWith('/call')) router.replace(target);
          else router.push(target);
        }
      }
    });
  };
  const onTelecomRef = useRef(onTelecom);
  useEffect(() => { feedRef.current = feed; onTelecomRef.current = onTelecom; });

  useEffect(() => {
    const a = callTelecom.onEvent((e) => void onTelecomRef.current(e.action, e.key));
    const b = callTelecom.onFocus((e) => feedRef.current({ type: 'focus', focus: e.focus, mode: e.mode }));
    return () => { a.remove(); b.remove(); clearTimeout(timer.current); };
  }, []);

  // the call changed (connected, held by hand, ended, a Vaanio ring started / stopped): decide again
  const connected = direct ? direct.phase === 'connected' : !!room && !room.waiting;
  const heldNow = direct ? !!direct.heldByMe : groupHeld;
  const ringing = !!inc;
  const wasRinging = useRef(ringing);
  useEffect(() => {
    if (wasRinging.current && !ringing) fm.current = ringEnded(fm.current, nowMs());
    wasRinging.current = ringing;
    feed({ type: 'tick' });
    // a group call that ended while held here: nothing to restore any more
    if (!room && groupLocal.current) { groupLocal.current = null; setGroupLocalHeld(false); }
  }, [connected, heldNow, ringing, !!room, !!direct]); // eslint-disable-line react-hooks/exhaustive-deps

  const callKey = direct?.callId ?? room?.roomId ?? null;
  if (askResume && askResume === callKey) {
    return (
      <View accessibilityLiveRegion="polite" style={{
        position: 'absolute', top: insets.top + 8, left: 16, right: 16, flexDirection: 'row', alignItems: 'center', gap: 10,
        paddingLeft: 14, paddingRight: 6, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.borderStrong, elevation: 6,
      }}>
        <Pause size={15} color={colors.text} />
        <AppText style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 13.5 }} numberOfLines={2}>{t('callTelecom.otherCallEnded')}</AppText>
        <Pressable
          onPress={() => { setAskResume(null); void perform('resume'); }} accessibilityRole="button" accessibilityLabel={t('callExtras.resumeCall')}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.accent }}>
          <Play size={14} color={colors.white} fill={colors.white} />
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} color={colors.white}>{t('callExtras.resume')}</AppText>
        </Pressable>
      </View>
    );
  }

  // 3) the call screen and the peer see the usual "On hold"; this says why
  if (!autoHeld || (!direct && !room)) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityLiveRegion="polite"
      style={{
        position: 'absolute', top: insets.top + 8, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8,
        paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.borderStrong,
      }}
    >
      <Pause size={15} color={colors.text} />
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} numberOfLines={1}>{t('callTelecom.onHoldOtherCall')}</AppText>
    </View>
  );
}
