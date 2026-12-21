import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Check, EllipsisVertical, RotateCcw } from 'lucide-react-native';
import { AppIconPreview } from '@/components/AppIconPreview';
import { AppText } from '@/components/AppText';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { PopupMenu } from '@/components/Sheets';
import { APP_ICONS, DEFAULT_ICON, appIcon, iconById, useAppIcon } from '@/lib/appIcon';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/**
 * Settings › Appearance › App icon: pick how PingUp looks on your home screen. The new icon appears
 * when you leave the app. ⋮ › Reset app icon brings back the classic maroon icon.
 */
export default function AppIconScreen() {
  const { toast } = useApp();
  const current = useAppIcon();
  const [menu, setMenu] = useState(false);

  const choose = (id: string) => {
    if (id === current) return;
    if (!appIcon.set(id)) return toast('Update PingUp to change the app icon');
    toast(`${iconById(id).label} icon chosen. It appears on your home screen when you leave PingUp`);
  };

  return (
    <Screen>
      <Header title="App icon" right={<IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenu(true)} />} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <View style={{ alignItems: 'center', paddingVertical: 20 }}>
          <AppIconPreview icon={iconById(current)} size={96} />
          <AppText style={{ fontFamily: fonts.semibold, marginTop: 10 }}>{iconById(current).label}</AppText>
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 4, textAlign: 'center', paddingHorizontal: 32 }}>
            {appIcon.available ? 'Your home screen shows this icon once you leave PingUp.' : 'Changing the icon needs the latest PingUp update.'}
          </AppText>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, rowGap: 18 }}>
          {APP_ICONS.map((ic) => {
            const selected = ic.id === current;
            return (
              <Pressable key={ic.id} onPress={() => choose(ic.id)} accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={`${ic.label} app icon`}
                style={{ width: '25%', alignItems: 'center' }}>
                <View style={{ padding: 3, borderRadius: 20, borderWidth: 2, borderColor: selected ? colors.accentText : 'transparent' }}>
                  <AppIconPreview icon={ic} size={60} />
                  {selected ? (
                    <View style={{ position: 'absolute', right: -4, bottom: -4, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.accent, borderWidth: 2, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
                      <Check size={12} color="#FFFFFF" strokeWidth={3} />
                    </View>
                  ) : null}
                </View>
                <AppText variant="caption" color={selected ? colors.text : colors.textSecondary} style={{ marginTop: 6 }}>{ic.label}</AppText>
              </Pressable>
            );
          })}
        </View>
        <BottomInset extra={24} />
      </ScrollView>
      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[
        { label: 'Reset app icon', icon: RotateCcw, onPress: () => { setMenu(false); if (current !== DEFAULT_ICON && appIcon.reset()) toast('App icon reset to Classic'); } },
      ]} />
    </Screen>
  );
}
