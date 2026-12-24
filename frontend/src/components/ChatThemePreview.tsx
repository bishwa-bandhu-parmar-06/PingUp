import React from 'react';
import { View } from 'react-native';
import { AppText } from '@/components/AppText';
import { TickIcon } from '@/components/TickIcon';
import { ChatWallpaper } from '@/components/Wallpaper';
import { BubbleInkProvider, type ResolvedBubbles } from '@/lib/bubbleTheme';
import type { WallpaperScheme, WallpaperSetting } from '@/lib/wallpaper';
import { t } from '@/i18n';
import { colors, radii } from '@/theme';

/** A received and a sent message on the wallpaper, in the bubble colours — the live preview. */
export function ChatThemePreview({ wallpaper, scheme, bubbles, height = 260, compact, mini }: { wallpaper: WallpaperSetting; scheme: WallpaperScheme; bubbles: ResolvedBubbles; height?: number; compact?: boolean; mini?: boolean }) {
  const bubble = { borderRadius: radii.bubble, paddingHorizontal: compact ? 8 : 11, paddingTop: compact ? 4 : 7, paddingBottom: compact ? 4 : 6, maxWidth: '82%' } as const;
  const fs = compact ? 11 : 14;
  // a thumbnail is too narrow for words: plain bubble shapes instead
  if (mini) {
    return (
      <View accessible={false} style={{ height, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: colors.border, justifyContent: 'center', paddingHorizontal: 6, gap: 6 }}>
        <ChatWallpaper setting={wallpaper} scheme={scheme} still />
        <View style={{ alignSelf: 'flex-start', width: '66%', height: 16, borderRadius: 7, borderTopLeftRadius: 2, backgroundColor: bubbles.recv }} />
        <View style={{ alignSelf: 'flex-end', width: '66%', height: 16, borderRadius: 7, borderTopRightRadius: 2, backgroundColor: bubbles.sent }} />
      </View>
    );
  }
  return (
    <View style={{ height, borderRadius: compact ? 12 : 18, overflow: 'hidden', borderWidth: 1, borderColor: colors.border, justifyContent: 'flex-end', padding: compact ? 7 : 12, gap: compact ? 4 : 6 }}>
      <ChatWallpaper setting={wallpaper} scheme={scheme} still={compact} />
      {!compact ? (
        <View style={{ alignSelf: 'center', backgroundColor: scheme === 'dark' ? 'rgba(24,24,29,0.85)' : 'rgba(255,255,255,0.9)', borderRadius: radii.chip, paddingHorizontal: 10, paddingVertical: 4, marginBottom: 4 }}>
          <AppText variant="micro" color={colors.textSecondary}>{t('common.today')}</AppText>
        </View>
      ) : null}
      <BubbleInkProvider value={{ text: bubbles.recvText, secondary: bubbles.recvMeta, accent: bubbles.recvAccent }}>
        <View style={[bubble, { alignSelf: 'flex-start', backgroundColor: bubbles.recv, borderTopLeftRadius: radii.tail }]}>
          <AppText style={{ fontSize: fs }} fixed>{compact ? t('prefs.previewHey') : 'Kal movie chalein? 🍿'}</AppText>
          {!compact ? <AppText style={{ fontSize: 11, alignSelf: 'flex-end', marginTop: 2 }} color={colors.textSecondary} fixed>9:41 PM</AppText> : null}
        </View>
      </BubbleInkProvider>
      <BubbleInkProvider value={{ text: bubbles.sentText, secondary: bubbles.sentMeta, accent: bubbles.sentAccent }}>
        <View style={[bubble, { alignSelf: 'flex-end', backgroundColor: bubbles.sent, borderTopRightRadius: radii.tail }]}>
          <AppText style={{ fontSize: fs }} fixed>{compact ? t('prefs.previewHi') : 'Pakka! Book kar de 🎬'}</AppText>
          {!compact ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-end', gap: 4, marginTop: 2 }}>
              <AppText style={{ fontSize: 11 }} color={colors.textSecondary} fixed>9:42 PM</AppText>
              <TickIcon status="read" size={15} />
            </View>
          ) : null}
        </View>
      </BubbleInkProvider>
    </View>
  );
}
