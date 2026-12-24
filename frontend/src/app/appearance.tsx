import React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { AppIconPreview } from '@/components/AppIconPreview';
import { AppText } from '@/components/AppText';
import { ChatThemePreview } from '@/components/ChatThemePreview';
import { Card } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { iconById, useAppIcon } from '@/lib/appIcon';
import { useAppTheme } from '@/lib/appTheme';
import { bubbleLabel, useBubbles, useBubbleThemeId } from '@/lib/bubbleTheme';
import { nav } from '@/lib/nav';
import { useChatWallpaper } from '@/lib/useChatWallpaper';
import { wallpaperLabel } from '@/lib/wallpaper';
import { t } from '@/i18n';
import { accentById, colors } from '@/theme';

const modeLabel = (m: string) => (m === 'dark' ? t('prefs.themeDark') : m === 'light' ? t('prefs.themeLight') : t('common.systemDefault'));

/** Settings › Appearance: Default chat theme, App icon, App theme. */
export default function Appearance() {
  const { setting } = useAppTheme();
  const bubbles = useBubbles();
  const bubbleId = useBubbleThemeId();
  const wall = useChatWallpaper(null);
  const icon = useAppIcon();
  const accent = accentById(setting.accent);

  return (
    <Screen>
      <Header title={t('prefs.apTitle')} />
      <ScrollView contentContainerStyle={{ paddingTop: 12 }}>
        <Card>
          <Item title={t('prefs.apChatTheme')} sub={t('prefs.apChatThemeSub', { bubble: bubbleLabel(bubbleId), wallpaper: wallpaperLabel(wall.setting.choice) })} onPress={() => nav.push('/chat-theme')}
            lead={<View style={{ width: 52, height: 72 }}><ChatThemePreview mini height={72} wallpaper={wall.setting} scheme={wall.scheme} bubbles={bubbles} /></View>} />
          <Item title={t('prefs.apAppIcon')} sub={iconById(icon).label} onPress={() => nav.push('/app-icon')}
            lead={<View style={{ width: 52, alignItems: 'center' }}><AppIconPreview icon={iconById(icon)} size={46} /></View>} />
          <Item title={t('prefs.apAppTheme')} sub={`${modeLabel(setting.mode)} · ${accent.label.replace('PingUp ', '')}`} onPress={() => nav.push('/app-theme')}
            lead={(
              <View style={{ width: 52, alignItems: 'center' }}>
                <View style={{ width: 44, height: 44, borderRadius: 22, overflow: 'hidden', borderWidth: 1, borderColor: colors.border, flexDirection: 'row' }}>
                  <View style={{ flex: 1, backgroundColor: colors.bg }} />
                  <View style={{ flex: 1, backgroundColor: accent.hex }} />
                </View>
              </View>
            )} />
        </Card>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}

function Item({ title, sub, lead, onPress }: { title: string; sub: string; lead: React.ReactNode; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={t('prefs.apItemA11y', { title, sub })} android_ripple={{ color: colors.accentTint }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 14 }}>
      {lead}
      <View style={{ flex: 1 }}>
        <AppText variant="bodyStrong">{title}</AppText>
        <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 2 }} numberOfLines={2}>{sub}</AppText>
      </View>
      <ChevronRight size={16} color={colors.textSecondary} />
    </Pressable>
  );
}
