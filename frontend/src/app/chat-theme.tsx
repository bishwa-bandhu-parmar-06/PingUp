import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Check, CheckCheck, EllipsisVertical, RotateCcw } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { ChatThemePreview } from '@/components/ChatThemePreview';
import { Card, Chip, SectionLabel } from '@/components/Controls';
import { DimSlider } from '@/components/DimSlider';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { PopupMenu } from '@/components/Sheets';
import { BUBBLE_THEMES, DEFAULT_BUBBLE, bubbleTheme, resolveBubbles, useBubbles, useBubbleThemeId } from '@/lib/bubbleTheme';
import { useAppTheme } from '@/lib/appTheme';
import { useChatWallpaper } from '@/lib/useChatWallpaper';
import { DEFAULT_WALLPAPER, MAX_DIM, PHOTO_DIM, dimApplies, wallpaperLabel, type WallpaperChoice } from '@/lib/wallpaper';
import { wallpaperStore } from '@/lib/wallpaperStore';
import { WallpaperPicker } from '@/components/WallpaperPicker';
import { useApp } from '@/store/AppStore';
import { colors, fonts, radii, readTickColors, type ReadTickColor } from '@/theme';

type Tab = 'bubble' | 'wallpaper';

/**
 * Settings › Appearance › Default chat theme: Chat bubble (sent + received colour pairs) and
 * Wallpaper (Featured, Nature, Live, Vibrant, Gradient, Solid colours, Patterns, your photos), with a
 * live preview. ⋮ resets the open tab to PingUp's default. Applies to every chat at once (a chat's own
 * wallpaper, set from inside it, still wins).
 */
export default function ChatTheme() {
  const { state, setReadTick, toast } = useApp();
  const [tab, setTab] = useState<Tab>('bubble');
  const [menu, setMenu] = useState(false);
  const { mode } = useAppTheme();
  const bubbleId = useBubbleThemeId();
  const bubbles = useBubbles();
  const { scheme, global } = useChatWallpaper(null);
  const wall = global ?? DEFAULT_WALLPAPER;

  const pickWallpaper = async (choice: WallpaperChoice) => {
    const kindChanged = (choice.kind === 'photo') !== (wall.choice.kind === 'photo');
    const ok = await wallpaperStore.setGlobal({ choice, dim: kindChanged ? (choice.kind === 'photo' ? PHOTO_DIM : 0) : wall.dim });
    if (!ok) toast('Couldn’t set the wallpaper');
  };
  const reset = async () => {
    setMenu(false);
    if (tab === 'bubble') {
      bubbleTheme.reset();
      toast('Chat bubbles reset to default');
    } else if (await wallpaperStore.setGlobal(DEFAULT_WALLPAPER)) toast('Wallpaper reset to default');
  };

  return (
    <Screen>
      <Header title="Default chat theme" right={<IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenu(true)} />} />
      <ScrollView contentContainerStyle={{ paddingBottom: 8 }} stickyHeaderIndices={[1]}>
        <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
          <ChatThemePreview wallpaper={wall} scheme={scheme} bubbles={bubbles} height={230} />
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 8, textAlign: 'center' }}>
            {tab === 'bubble' ? `${BUBBLE_THEMES.find((t) => t.id === bubbleId)?.label ?? 'Default'} bubbles` : wallpaperLabel(wall.choice)}
          </AppText>
        </View>

        <View style={{ backgroundColor: colors.bg, paddingHorizontal: 16, paddingVertical: 10 }}>
          <View style={{ flexDirection: 'row', backgroundColor: colors.surface, borderRadius: radii.pill, padding: 4, borderWidth: 1, borderColor: colors.border }}>
            {(['bubble', 'wallpaper'] as const).map((t) => (
              <Pressable key={t} onPress={() => setTab(t)} accessibilityRole="tab" accessibilityState={{ selected: tab === t }}
                style={{ flex: 1, paddingVertical: 9, borderRadius: radii.pill, alignItems: 'center', backgroundColor: tab === t ? colors.accent : 'transparent' }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={tab === t ? '#FFFFFF' : colors.textSecondary}>{t === 'bubble' ? 'Chat bubble' : 'Wallpaper'}</AppText>
              </Pressable>
            ))}
          </View>
        </View>

        {tab === 'bubble' ? (
          <View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16, paddingTop: 4 }}>
              {[DEFAULT_BUBBLE, ...BUBBLE_THEMES.map((t) => t.id)].map((id) => {
                const selected = bubbleId === id;
                const label = id === DEFAULT_BUBBLE ? 'Default' : BUBBLE_THEMES.find((t) => t.id === id)!.label;
                return (
                  <Pressable key={id} onPress={() => bubbleTheme.set(id)} accessibilityRole="button" accessibilityLabel={`${label} chat bubbles`} accessibilityState={{ selected }} style={{ width: '48%' }}>
                    <View style={{ borderRadius: 14, borderWidth: 2, borderColor: selected ? colors.accentText : 'transparent' }}>
                      <ChatThemePreview compact height={92} wallpaper={{ choice: { kind: 'solid', color: mode === 'dark' ? '#121216' : '#EFEAE7' }, dim: 0 }} scheme={scheme} bubbles={resolveBubbles(id, mode, colors)} />
                      {selected ? (
                        <View style={{ position: 'absolute', top: 6, right: 6, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
                          <Check size={13} color="#FFFFFF" strokeWidth={3} />
                        </View>
                      ) : null}
                    </View>
                    <AppText variant="caption" color={selected ? colors.text : colors.textSecondary} style={{ textAlign: 'center', marginTop: 5 }}>{label}</AppText>
                  </Pressable>
                );
              })}
            </View>
            <SectionLabel>Read receipt colour</SectionLabel>
            <Card>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 }}>
                <CheckCheck size={22} color={readTickColors[state.readTick]} strokeWidth={2.4} />
                <View style={{ flex: 1, flexDirection: 'row', gap: 8 }}>
                  {(Object.keys(readTickColors) as ReadTickColor[]).map((k) => (
                    <Chip key={k} label={k === 'cyan' ? 'Cyan (default)' : 'Rose'} active={state.readTick === k} onPress={() => setReadTick(k)} />
                  ))}
                </View>
              </View>
            </Card>
          </View>
        ) : (
          <View>
            {dimApplies(wall.choice, scheme) ? (
              <Card style={{ marginBottom: 12 }}>
                <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                    <AppText variant="label" color={colors.textSecondary}>Wallpaper dimming</AppText>
                    <AppText variant="label">{Math.round((wall.dim / MAX_DIM) * 100)}%</AppText>
                  </View>
                  <DimSlider label="Wallpaper dimming" value={wall.dim} max={MAX_DIM} onChange={(dim) => void wallpaperStore.setGlobal({ ...wall, dim })} />
                </View>
              </Card>
            ) : null}
            <WallpaperPicker value={wall.choice} scheme={scheme} onPick={(c) => void pickWallpaper(c)} onError={toast} />
          </View>
        )}
        <BottomInset extra={24} />
      </ScrollView>

      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[
        tab === 'bubble'
          ? { label: 'Reset chat bubble theme', icon: RotateCcw, onPress: () => void reset() }
          : { label: 'Reset wallpaper', icon: RotateCcw, onPress: () => void reset() },
      ]} />
    </Screen>
  );
}
