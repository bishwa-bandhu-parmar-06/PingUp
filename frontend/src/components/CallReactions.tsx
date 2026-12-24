import React, { useEffect, useState } from 'react';
import { Animated, Easing, Pressable, View, useAnimatedValue } from 'react-native';
import { Hand, Smile } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { motionOff } from '@/components/Motion';
import { CALL_REACTIONS, REACTION_MS, pushCallReaction, useCallReactions, type CallReaction, type FloatingReaction } from '@/lib/callReactions';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';

/** One emoji rising and fading out; a still emoji with reduce motion on. */
function Floater({ emoji, index }: { emoji: string; index: number }) {
  const [still] = useState(motionOff);
  const a = useAnimatedValue(0);
  useEffect(() => {
    if (!still) Animated.timing(a, { toValue: 1, duration: REACTION_MS, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  }, [a, still]);
  // small sideways spread so several reactions don't stack exactly
  const dx = ((index * 37) % 5 - 2) * 9;
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: 'absolute', bottom: 0, left: dx,
        opacity: still ? 1 : a.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 1, 0] }),
        transform: still ? [] : [
          { translateY: a.interpolate({ inputRange: [0, 1], outputRange: [0, -140] }) },
          { scale: a.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0.6, 1.15, 1] }) },
        ],
      }}
    >
      <AppText style={{ fontSize: 34 }}>{emoji}</AppText>
    </Animated.View>
  );
}

/** Reactions floating up from the bottom of a tile (or the whole screen in a 1-to-1 call). */
export function FloatingReactions({ items, style }: { items: FloatingReaction[]; style?: object }) {
  if (!items.length) return null;
  return (
    <View pointerEvents="none" style={[{ position: 'absolute', bottom: 48, left: 0, right: 0, alignItems: 'center' }, style]}>
      {items.map((r) => <Floater key={r.key} emoji={r.emoji} index={r.key} />)}
    </View>
  );
}

/** ✋ badge with the hand's place in line. */
export function HandBadge({ position }: { position: number }) {
  return (
    <View accessibilityLabel={t('callScreen.handRaised', { position })} style={{ position: 'absolute', top: 8, left: 8, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: '#F5C451' }}>
      <AppText style={{ fontSize: 13 }}>✋</AppText>
      <AppText style={{ fontSize: 12, fontWeight: '700' }} color="#111">{position}</AppText>
    </View>
  );
}

/** The emoji row, plus a hand toggle in group calls. */
export function CallReactionBar({ onReact, hand, onHand }: { onReact: (e: CallReaction) => void; hand?: boolean; onHand?: () => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'center', gap: 2, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, backgroundColor: 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
      {onHand ? (
        <Pressable
          onPress={onHand}
          accessibilityRole="button"
          accessibilityLabel={hand ? t('callScreen.lowerHand') : t('callScreen.raiseHand')}
          accessibilityState={{ selected: !!hand }}
          hitSlop={4}
          style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: hand ? '#F5C451' : 'transparent', opacity: pressed ? 0.7 : 1 })}
        >
          <Hand size={20} color={hand ? '#111' : '#fff'} />
        </Pressable>
      ) : null}
      {CALL_REACTIONS.map((e) => (
        <Pressable
          key={e}
          onPress={() => onReact(e)}
          accessibilityRole="button"
          accessibilityLabel={t('callScreen.reactA11y', { emoji: e })}
          hitSlop={2}
          style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 1.25 : 1 }] })}
        >
          <AppText style={{ fontSize: 24 }}>{e}</AppText>
        </Pressable>
      ))}
    </View>
  );
}

/** 1-to-1 calls: a reactions toggle, the bar, and reactions floating over the screen. */
export function DirectCallReactions({ callId, connected }: { callId: string | undefined; connected: boolean }) {
  const { callControls, toast } = useApp();
  const [open, setOpen] = useState(false);
  const items = useCallReactions(callId);
  const react = async (emoji: CallReaction) => {
    const port = callControls.group;
    if (!callId || !port) return;
    const r = await port.emit('call:react', { callId, emoji });
    if (r.ok) pushCallReaction(callId, callControls.myId, emoji);
    else if (r.error.code === 'rate_limited') toast(t('callScreen.tooMany'));
  };
  return (
    <>
      <FloatingReactions items={items} style={{ bottom: 0 }} />
      {connected && callId ? (
        <View style={{ alignItems: 'center', gap: 8 }}>
          {open ? <CallReactionBar onReact={(e) => void react(e)} /> : null}
          <Pressable
            onPress={() => setOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityLabel={open ? t('callScreen.hideReactions') : t('callScreen.reactions')}
            hitSlop={6}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: open ? '#fff' : 'rgba(15,15,18,0.72)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', opacity: pressed ? 0.8 : 1 })}
          >
            <Smile size={15} color={open ? '#111' : '#fff'} />
            <AppText variant="caption" color={open ? '#111' : '#fff'}>{t('callScreen.react')}</AppText>
          </Pressable>
        </View>
      ) : null}
    </>
  );
}
