import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { AppText } from '@/components/AppText';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { chatSettings, DEFAULT_CHAT_SETTINGS, setReaction, useChatSettings } from '@/lib/chatSettings';
import { ALL_REACTIONS, EMOJI_GROUPS } from '@/lib/emoji';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

const CHOICES = [...new Set([...ALL_REACTIONS, ...EMOJI_GROUPS.flatMap((g) => g.list)])];

/** Settings › Chat settings › Default reactions: the 6 emoji shown when you long-press a message or photo. Tap a
 *  slot, then tap an emoji below to put it there (one already in use swaps places). */
export default function DefaultReactions() {
  const { toast } = useApp();
  const { reactions } = useChatSettings();
  const [slot, setSlot] = useState(0);
  const isDefault = reactions.join() === DEFAULT_CHAT_SETTINGS.reactions.join();

  const pick = (e: string) => {
    chatSettings.set({ reactions: setReaction(reactions, slot, e) });
    setSlot((i) => (i + 1) % reactions.length);
  };

  return (
    <Screen>
      <Header title={t('prefs.csDefaultReactions')} right={!isDefault ? (
        <Pressable onPress={() => { chatSettings.set({ reactions: DEFAULT_CHAT_SETTINGS.reactions }); setSlot(0); toast(t('prefs.drResetDone')); }} hitSlop={10} accessibilityRole="button" style={{ paddingHorizontal: 12 }}>
          <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{t('prefs.drReset')}</AppText>
        </Pressable>
      ) : undefined} />
      <View style={{ alignItems: 'center', paddingTop: 20, paddingBottom: 8, paddingHorizontal: 12 }}>
        <View style={{ flexDirection: 'row', maxWidth: '100%', gap: 6, padding: 8, borderRadius: 32, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
          {reactions.map((e, i) => (
            <Pressable key={`${i}-${e}`} onPress={() => setSlot(i)} accessibilityRole="button" accessibilityState={{ selected: slot === i }} accessibilityLabel={t('prefs.drSlot', { n: i + 1, emoji: e })}
              style={{ width: 46, flexShrink: 1, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: slot === i ? colors.accentTint : 'transparent', borderWidth: 2, borderColor: slot === i ? colors.accentText : 'transparent' }}>
              <AppText style={{ fontSize: 26, lineHeight: 32 }}>{e}</AppText>
            </Pressable>
          ))}
        </View>
        <AppText color={colors.textSecondary} style={{ fontSize: 13.5, marginTop: 12, paddingHorizontal: 32, textAlign: 'center' }}>
          {t('prefs.drHint')}
        </AppText>
      </View>
      <ScrollView contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, paddingTop: 8 }}>
        {CHOICES.map((e) => {
          const used = reactions.includes(e);
          return (
            <Pressable key={e} onPress={() => pick(e)} accessibilityRole="button" accessibilityLabel={t('prefs.drUse', { emoji: e })}
              style={({ pressed }) => ({ width: '12.5%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: pressed ? colors.raised : used ? colors.pressed : 'transparent' })}>
              <AppText style={{ fontSize: 26, lineHeight: 32, opacity: used ? 0.45 : 1 }}>{e}</AppText>
            </Pressable>
          );
        })}
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
