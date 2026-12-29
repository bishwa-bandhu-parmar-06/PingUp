import { useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, View } from 'react-native';
import { router, usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { Merge, Pause, PhoneOff, PhoneIncoming, X } from 'lucide-react-native';
import { getPerson } from '@/data/people';
import { canMergeIntoGroup, waitingChoice } from '@/lib/callWaiting';
import { MAX_ROOM_PEOPLE } from '@/lib/rtc/groupCallCore';
import { groupCall } from '@/lib/groupCall';
import { usePip } from '@/lib/pip';
import { callScreen } from '@/lib/useCallSession';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';
import { AppText } from './AppText';
import { Avatar } from './Avatar';

/** the soft call-waiting beep repeats this often */
const BEEP_EVERY_MS = 3_000;

let beep: AudioPlayer | null = null;
function playBeep() {
  try {
    beep ??= createAudioPlayer(require('../../assets/sounds/call-waiting.wav'));
    beep.volume = 0.35;
    void beep.seekTo(0).then(() => beep?.play()).catch(() => {});
  } catch {
    /* the sheet is the signal; the beep is a courtesy */
  }
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
}

/** Call waiting: someone calls while I'm on a call. A sheet over everything with Decline / Hold & accept /
 *  Add to group call / End & accept, and a soft beep instead of the ringtone. Mounted once in the root layout. */
export function CallWaiting() {
  const { state, declineCall, acceptCall, callControls, toast } = useApp();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const group = useSyncExternalStore(groupCall.subscribe, groupCall.getState, groupCall.getState);
  const inc = state.incomingCall;
  const choice = waitingChoice(inc, state.activeCall, state.heldCall, !!group.room, groupCall.held);
  const waiting = !!inc && choice.waiting;
  const [busy, setBusy] = useState<string | null>(null);
  const [handled, setHandled] = useState<string | null>(null);
  // picture-in-picture: the phone's call notification asks instead (the app is in the background there)
  const inPip = usePip();

  useEffect(() => {
    if (!waiting || !inc) return;
    playBeep();
    const timer = setInterval(playBeep, BEEP_EVERY_MS);
    return () => { clearInterval(timer); try { beep?.pause(); } catch { /* gone */ } };
  }, [waiting, inc?.callId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!waiting || !inc || handled === inc.callId || inPip) return null;
  const p = getPerson(inc.personId);
  const callId = inc.callId;
  // ringing during my group call: they can join it instead of a separate call
  const canMerge = choice.ends === 'group' && canMergeIntoGroup(callId, state.activeCall, state.heldCall, group.room?.joined.length ?? 0, MAX_ROOM_PEOPLE);
  const go = () => {
    const target = callScreen({ personId: inc.personId, media: inc.media });
    if (pathname.startsWith('/call')) router.replace(target);
    else router.push(target);
  };
  const run = async (what: 'hold' | 'end' | 'decline' | 'merge') => {
    if (busy) return;
    setBusy(what);
    try {
      if (what === 'decline') {
        setHandled(callId);
        declineCall(callId);
        return;
      }
      if (what === 'merge') {
        // they join the group call I'm already on: nothing to open
        if (await callControls.mergeIntoGroup(callId)) setHandled(callId);
        return;
      }
      let ok: boolean;
      if (choice.ends === 'group' && what === 'end') {
        // leave the group call first: the server answers only when I'm in no group call
        await groupCall.leave().catch(() => {});
        ok = await acceptCall(callId);
      } else if (choice.ends === 'group') ok = await callControls.holdGroupAndAnswer(callId);
      else ok = await callControls.answerWaiting(callId, what);
      if (ok) {
        setHandled(callId);
        go();
      }
    } catch {
      toast(t('callExtras.answerFailed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <View
      accessibilityViewIsModal
      accessibilityLiveRegion="assertive"
      style={{
        position: 'absolute', left: 10, right: 10, bottom: insets.bottom + 12, padding: 14, borderRadius: 20, gap: 12,
        backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.borderStrong,
        shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 18,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Avatar id={inc.personId} size={44} bg={colors.raised} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} numberOfLines={1}>{p.name}</AppText>
          <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>
            {t(inc.media === 'video' ? 'callExtras.waitingVideo' : 'callExtras.waitingVoice')}
          </AppText>
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Btn busy={busy} id="decline" label={t('callExtras.decline')} icon={X} bg={colors.endCall} onPress={() => void run('decline')} />
        {choice.canHold && <Btn busy={busy} id="hold" label={t('callExtras.holdAccept')} icon={Pause} bg="#2563EB" onPress={() => void run('hold')} />}
        {canMerge && <Btn busy={busy} id="merge" label={t('callExtras.mergeAccept')} icon={Merge} bg="#7C3AED" onPress={() => void run('merge')} />}
        {/* nothing to end (only a call on hold): a plain Accept */}
        <Btn busy={busy} id="end" label={choice.ends ? t('callExtras.endAccept') : t('callScreen.accept')} icon={choice.ends ? PhoneOff : PhoneIncoming} bg="#16A34A" onPress={() => void run('end')} />
      </View>
    </View>
  );
}

function Btn({ label, icon: Icon, bg, onPress, id, busy }: { label: string; icon: typeof X; bg: string; onPress: () => void; id: string; busy: string | null }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={!!busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 64, alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: 8, paddingHorizontal: 4, borderRadius: 14, backgroundColor: bg, opacity: pressed || (busy && busy !== id) ? 0.7 : 1 })}
    >
      <Icon size={20} color="#fff" />
      {/* long labels (Tamil, Malayalam, Kannada) wrap to a second line instead of being cut */}
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5, lineHeight: 16, textAlign: 'center' }} color="#fff" numberOfLines={2}>{label}</AppText>
    </Pressable>
  );
}
