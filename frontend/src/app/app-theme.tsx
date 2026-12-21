import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Check, EllipsisVertical, Moon, RotateCcw, Smartphone, Sun } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { PopupMenu } from '@/components/Sheets';
import { appTheme, useAppTheme } from '@/lib/appTheme';
import { useApp } from '@/store/AppStore';
import { ACCENTS, DEFAULT_APP_THEME, colors, fonts, radii, resolvePalette, type ThemePref } from '@/theme';

/**
 * Settings › Appearance › App theme: Dark, Light or System default, and the accent colour used for
 * buttons, highlights and your chat bubbles (when they're on Default). Applies at once everywhere.
 * ⋮ › Reset app theme brings back PingUp dark + maroon.
 */
export default function AppThemeScreen() {
  const { toast } = useApp();
  const { setting, mode } = useAppTheme();
  const [menu, setMenu] = useState(false);
  const modes: { key: ThemePref; label: string; sub?: string; icon: React.ReactNode }[] = [
    { key: 'dark', label: 'Dark', sub: 'PingUp’s classic look', icon: <Moon size={16} color={colors.textSecondary} /> },
    { key: 'light', label: 'Light', icon: <Sun size={16} color={colors.textSecondary} /> },
    { key: 'system', label: 'System default', sub: 'Follows your phone’s dark / light setting', icon: <Smartphone size={16} color={colors.textSecondary} /> },
  ];

  return (
    <Screen>
      <Header title="App theme" right={<IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenu(true)} />} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <MiniApp />

        <SectionLabel>Theme</SectionLabel>
        <Card>
          {modes.map((m) => (
            <RadioRow key={m.key} icon={m.icon} label={m.label} sub={m.sub} selected={setting.mode === m.key} onPress={() => appTheme.set({ mode: m.key })} />
          ))}
        </Card>

        <SectionLabel>Colour</SectionLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, rowGap: 16 }}>
          {ACCENTS.map((a) => {
            const selected = setting.accent === a.id;
            const swatch = resolvePalette(mode, a.id);
            return (
              <Pressable key={a.id} onPress={() => appTheme.set({ accent: a.id })} accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={`${a.label} colour`}
                style={{ width: '25%', alignItems: 'center' }}>
                <View style={{ width: 54, height: 54, borderRadius: 27, borderWidth: 2, borderColor: selected ? swatch.accentText : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: a.hex, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
                    {/* the lower half shows the matching sent-bubble colour */}
                    <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 22, backgroundColor: swatch.bubbleSent }} />
                    {selected ? <Check size={20} color="#FFFFFF" strokeWidth={3} /> : null}
                  </View>
                </View>
                <AppText variant="caption" numberOfLines={1} color={selected ? colors.text : colors.textSecondary} style={{ marginTop: 6 }}>{a.label.replace('PingUp ', '')}</AppText>
              </Pressable>
            );
          })}
        </View>
        <BottomInset extra={24} />
      </ScrollView>
      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[
        {
          label: 'Reset app theme', icon: RotateCcw, onPress: () => {
            setMenu(false);
            if (setting.mode === DEFAULT_APP_THEME.mode && setting.accent === DEFAULT_APP_THEME.accent) return;
            appTheme.reset();
            toast('App theme reset to Dark · Maroon');
          },
        },
      ]} />
    </Screen>
  );
}

/** A tiny PingUp screen in the current colours. */
function MiniApp() {
  return (
    <View style={{ marginHorizontal: 16, borderRadius: radii.card, overflow: 'hidden', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 12, backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <AppText style={{ fontFamily: fonts.headingBold, fontSize: 18 }} color={colors.accentText} fixed>PingUp</AppText>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {['All', 'Unread', 'Groups'].map((t, i) => (
            <View key={t} style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: radii.pill, backgroundColor: i === 0 ? colors.accentTint : colors.raised }}>
              <AppText style={{ fontSize: 11 }} color={i === 0 ? colors.accentText : colors.textSecondary} fixed>{t}</AppText>
            </View>
          ))}
        </View>
      </View>
      {[['Meera', 'See you at 7! 🎉', 2], ['Family', 'Mom: Dinner ready', 0]].map(([name, msg, unread]) => (
        <View key={name as string} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10 }}>
          <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border }} />
          <View style={{ flex: 1 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} fixed>{name as string}</AppText>
            <AppText style={{ fontSize: 12 }} color={colors.textSecondary} fixed>{msg as string}</AppText>
          </View>
          {unread ? (
            <View style={{ minWidth: 20, height: 20, borderRadius: 10, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
              <AppText style={{ fontSize: 11, fontFamily: fonts.semibold }} color="#FFFFFF" fixed>{String(unread)}</AppText>
            </View>
          ) : null}
        </View>
      ))}
      <View style={{ position: 'absolute', right: 12, bottom: 12, width: 40, height: 40, borderRadius: 14, backgroundColor: colors.accent }} />
    </View>
  );
}
