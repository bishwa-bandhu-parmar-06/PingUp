import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Captions, EllipsisVertical, Pause, Play, PhoneOff, Repeat, ScreenShare, Users } from 'lucide-react-native';
import type { ActiveCall } from '@/data/types';
import { getPerson } from '@/data/people';
import { captions, captionsNative, useCaptions } from '@/lib/captions';
import { captionProblem, captionsActive, localProblem, visibleCaption } from '@/lib/captionsCore';
import { groupCallName } from '@/lib/callsUi';
import { groupCall, useGroupCall } from '@/lib/groupCall';
import { isHeld } from '@/lib/groupHoldCore';
import { useApp } from '@/store/AppStore';
import { fonts } from '@/theme';
import { t } from '@/i18n';
import { AppText } from './AppText';
import { IconButton } from './IconButton';
import { PopupMenu, type MenuItem } from './Sheets';

const glass = { backgroundColor: 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' } as const;
const firstName = (id: string) => getPerson(id).name.split(' ')[0];
/** the small Swap / Return pills reach a 44 dp touch target */
const HIT = { top: 12, bottom: 12, left: 6, right: 6 } as const;

/** Call waiting: "Priya · On hold" with Swap and End, on the active call's screen. */
export function HeldCallStrip() {
  const { state, callControls } = useApp();
  const { room } = useGroupCall();
  const h = state.heldCall;
  // a group call held for this one: its name and Return (this call goes on hold then)
  if (!h) return room && isHeld(room.onHold, groupCall.myId) ? <HeldGroupStrip name={groupCallName(room.joined.filter((id) => id !== groupCall.myId), room.ringing)} /> : null;
  const name = getPerson(h.personId).name;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'center', paddingLeft: 12, paddingRight: 4, paddingVertical: 4, borderRadius: 999, ...glass }}>
      <Pause size={13} color="#FDE68A" />
      <AppText variant="caption" color="#fff" numberOfLines={1} style={{ maxWidth: 150 }}>{t('callExtras.nameOnHold', { name })}</AppText>
      <Pressable onPress={() => void callControls.swap()} hitSlop={HIT} accessibilityRole="button" accessibilityLabel={t('callExtras.swapTo', { name })}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: '#2563EB' }}>
        <Repeat size={13} color="#fff" />
        <AppText variant="caption" color="#fff" style={{ fontFamily: fonts.semibold }}>{t('callExtras.swap')}</AppText>
      </Pressable>
      <IconButton icon={PhoneOff} label={t('callExtras.endCallWith', { name })} color="#fff" box={28} size={15} onPress={callControls.endHeld} />
    </View>
  );
}

function HeldGroupStrip({ name }: { name: string }) {
  const { callControls } = useApp();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'center', paddingLeft: 12, paddingRight: 4, paddingVertical: 4, borderRadius: 999, ...glass }}>
      <Users size={13} color="#FDE68A" />
      <AppText variant="caption" color="#fff" numberOfLines={1} style={{ maxWidth: 170 }}>{t('callExtras.nameOnHold', { name })}</AppText>
      <Pressable onPress={() => void callControls.returnToGroup()} hitSlop={HIT} accessibilityRole="button" accessibilityLabel={t('callExtras.returnToGroupA11y')}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: '#2563EB' }}>
        <Repeat size={13} color="#fff" />
        <AppText variant="caption" color="#fff" style={{ fontFamily: fonts.semibold }}>{t('callExtras.returnToGroup')}</AppText>
      </Pressable>
    </View>
  );
}

/** "On hold": I put this call on hold (Resume), or the other person did. */
export function HoldNotice({ call }: { call: ActiveCall | null }) {
  const { callControls } = useApp();
  if (!call || (!call.heldByMe && !call.heldByPeer)) return null;
  const name = firstName(call.personId);
  return (
    <View accessibilityLiveRegion="polite" style={{ alignSelf: 'center', alignItems: 'center', gap: 10, paddingHorizontal: 18, paddingVertical: 14, borderRadius: 18, ...glass }}>
      <Pause size={22} color="#FDE68A" />
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }} color="#fff">
        {call.heldByMe ? t('callExtras.callOnHold') : t('callExtras.putYouOnHold', { name })}
      </AppText>
      {call.heldByMe ? (
        <Pressable onPress={() => void callControls.hold(false)} accessibilityRole="button" accessibilityLabel={t('callExtras.resumeCall')}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: '#16A34A' }}>
          <Play size={15} color="#fff" />
          <AppText variant="caption" color="#fff" style={{ fontFamily: fonts.semibold }}>{t('callExtras.resume')}</AppText>
        </Pressable>
      ) : (
        <AppText variant="caption" color="rgba(255,255,255,0.75)">{t('callExtras.neitherHear')}</AppText>
      )}
    </View>
  );
}

/** The call's ⋮ menu: Hold / Resume (1-to-1) and Live captions. */
export function CallMoreMenu({ call, top, onShare, sharing }: { call?: ActiveCall | null; top?: number; onShare?: () => void; sharing?: boolean }) {
  const { state, callControls, toast } = useApp();
  const [open, setOpen] = useState(false);
  const { s } = useCaptions();
  const items: MenuItem[] = [];
  if (call?.callId && call.phase === 'connected' && !state.heldCall) {
    items.push(call.heldByMe
      ? { label: t('callExtras.resumeCall'), icon: Play, onPress: () => void callControls.hold(false) }
      : { label: t('callExtras.holdCall'), icon: Pause, onPress: () => void callControls.hold(true) });
  }
  if (onShare) items.push({ label: sharing ? t('callScreen.stopShare') : t('callScreen.shareScreen'), icon: ScreenShare, onPress: onShare });
  items.push({
    label: t('callExtras.liveCaptions'),
    icon: Captions,
    checked: s.want,
    onPress: () => {
      const on = !s.want;
      captions.setWant(on, Date.now());
      if (!on) return toast(t('callExtras.captionsOff'));
      const mine = localProblem(captionsNative.availability());
      toast(mine ? t('callExtras.captionsOnProblem', { problem: mine }) : t('callExtras.captionsOnInfo'));
    },
  });
  return (
    <>
      <IconButton icon={EllipsisVertical} label={t('callExtras.moreCallOptions')} color="#fff" box={32} size={20} onPress={() => setOpen(true)} />
      <PopupMenu visible={open} onClose={() => setOpen(false)} items={items} top={top} />
    </>
  );
}

/** "CC": someone in this call has live captions on (shown to everyone, the speaker included). */
export function CcBadge() {
  const { s, now, speaking } = useCaptions();
  if (!captionsActive(s, now) && !speaking) return null;
  return (
    <View accessibilityLabel={speaking ? t('callExtras.ccSpeaking') : t('callExtras.ccOn')}
      style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, borderWidth: 1, borderColor: '#fff' }}>
      <AppText variant="micro" color="#fff" style={{ fontSize: 10, fontFamily: fonts.semibold }}>CC</AppText>
    </View>
  );
}

/** Someone's live caption, under their video (or why none are coming). */
export function CaptionBar({ userId, compact }: { userId: string; compact?: boolean }) {
  const { s, now } = useCaptions();
  const text = visibleCaption(s, userId, now);
  const problem = text ? null : captionProblem(s, userId, firstName(userId), now);
  if (!text && !problem) return null;
  return (
    <View accessibilityLiveRegion="polite" style={{ alignSelf: 'center', maxWidth: '100%', paddingHorizontal: compact ? 6 : 12, paddingVertical: compact ? 3 : 6, borderRadius: compact ? 6 : 10, backgroundColor: 'rgba(0,0,0,0.72)' }}>
      <AppText color={text ? '#fff' : 'rgba(255,255,255,0.7)'} numberOfLines={compact ? 2 : 3} style={{ fontSize: compact ? 11.5 : 15, lineHeight: compact ? 15 : 21 }}>
        {text ?? problem}
      </AppText>
    </View>
  );
}
