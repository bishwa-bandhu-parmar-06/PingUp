import React, { useEffect } from 'react';
import { Animated, Pressable, ScrollView, View, useAnimatedValue, useWindowDimensions } from 'react-native';
import { Plus } from 'lucide-react-native';
import { colors } from '@/theme';
import { AppText } from './AppText';
import type { BubbleAnchor } from './MessageBubble';
import { ALL_REACTIONS } from '@/lib/emoji';
import { useChatSettings } from '@/lib/chatSettings';
import { BottomSheet } from './Sheets';
import { t } from '@/i18n';

const BAR_H = 52;
const BAR_W = 7 * 44 + 12;

/** WhatsApp's floating reaction pill for one selected message: above the bubble (below it when the bubble is near
 *  the top), lined up with the bubble's side. My current reaction is highlighted; tapping it again removes it. */
export function ReactionBar({ anchor, current, topLimit, onReact, onMore }: {
  anchor: BubbleAnchor;
  current?: string;
  /** the bar never goes above this (bottom of the header) */
  topLimit: number;
  onReact: (emoji: string) => void;
  onMore: () => void;
}) {
  const { width, height } = useWindowDimensions();
  // Settings › Chats › Default reactions
  const { reactions } = useChatSettings();
  const p = useAnimatedValue(0);
  useEffect(() => {
    Animated.spring(p, { toValue: 1, useNativeDriver: true, speed: 22, bounciness: 7 }).start();
  }, [p]);
  const above = anchor.y - BAR_H - 8;
  const top = above >= topLimit + 4 ? above : Math.min(anchor.y + anchor.height + 8, height - BAR_H - 90);
  const w = Math.min(BAR_W, width - 16);
  const left = anchor.mine ? Math.max(8, anchor.x + anchor.width - w) : Math.min(anchor.x, width - w - 8);

  return (
    <Animated.View
      accessibilityRole="toolbar"
      accessibilityLabel={t('bubble.reactToMessage')}
      style={{
        position: 'absolute', top, left, width: w, height: BAR_H, borderRadius: BAR_H / 2, zIndex: 20,
        flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingHorizontal: 6,
        backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border, elevation: 8,
        shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
        opacity: p, transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) }],
      }}
    >
      {reactions.map((e) => (
        <Pressable key={e} onPress={() => onReact(e)} hitSlop={4} accessibilityRole="button" accessibilityLabel={t('bubble.reactWith', { emoji: e })} accessibilityState={{ selected: current === e }}
          style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: current === e ? colors.pressedStrong : pressed ? colors.pressed : 'transparent', transform: [{ scale: pressed ? 1.2 : 1 }] })}>
          <AppText style={{ fontSize: 25, lineHeight: 32 }}>{e}</AppText>
        </Pressable>
      ))}
      <Pressable onPress={onMore} hitSlop={4} accessibilityRole="button" accessibilityLabel={t('bubble.moreReactions')}
        style={({ pressed }) => ({ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.pressedStrong : colors.pressed })}>
        <Plus size={20} color={colors.textSecondary} />
      </Pressable>
    </Animated.View>
  );
}

/** Every reaction emoji (the "+" in the bar). */
export { ALL_REACTIONS };

export function EmojiPickerSheet({ visible, current, onPick, onClose }: { visible: boolean; current?: string; onPick: (emoji: string) => void; onClose: () => void }) {
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('bubble.reactions')}>
      <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, paddingBottom: 8 }}>
        {ALL_REACTIONS.map((e) => (
          <Pressable key={e} onPress={() => onPick(e)} accessibilityRole="button" accessibilityLabel={t('bubble.reactWith', { emoji: e })} accessibilityState={{ selected: current === e }}
            style={({ pressed }) => ({ width: '12.5%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: current === e ? colors.pressedStrong : pressed ? colors.pressed : 'transparent' })}>
            <AppText style={{ fontSize: 27, lineHeight: 34 }}>{e}</AppText>
          </Pressable>
        ))}
        <View style={{ height: 4, width: '100%' }} />
      </ScrollView>
    </BottomSheet>
  );
}
