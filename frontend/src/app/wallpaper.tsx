import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Check, RotateCcw } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Card, SectionLabel } from '@/components/Controls';
import { DimSlider } from '@/components/DimSlider';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { nav } from '@/lib/nav';
import { useChatWallpaper } from '@/lib/useChatWallpaper';
import { safeId } from '@/lib/validation';
import { MAX_DIM, PHOTO_DIM, dimApplies, sameSetting, wallpaperLabel, type WallpaperChoice, type WallpaperSetting } from '@/lib/wallpaper';
import { useBubbles } from '@/lib/bubbleTheme';
import { ChatThemePreview } from '@/components/ChatThemePreview';
import { WallpaperPicker } from '@/components/WallpaperPicker';
import { wallpaperStore } from '@/lib/wallpaperStore';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

/** One chat's wallpaper (or all chats): the full wallpaper library, a live preview and dimming. */
export default function WallpaperScreen() {
  const params = useLocalSearchParams<{ chatId?: string }>();
  const chatId = params.chatId ? safeId(params.chatId) : null;
  const { state, toast } = useApp();
  const chat = chatId ? state.chats.find((c) => c.id === chatId) : undefined;
  const { setting, scheme, global, override } = useChatWallpaper(chatId);
  const [draft, setDraft] = useState<WallpaperSetting | null>(null);
  const [saving, setSaving] = useState(false);
  const current = draft ?? setting;
  const bubbles = useBubbles();

  const choose = (choice: WallpaperChoice) => {
    const kindChanged = (choice.kind === 'photo') !== (current.choice.kind === 'photo');
    setDraft({ choice, dim: kindChanged ? (choice.kind === 'photo' ? PHOTO_DIM : 0) : current.dim });
  };

  const apply = async () => {
    setSaving(true);
    const ok = chatId ? await wallpaperStore.setChat(chatId, current) : await wallpaperStore.setGlobal(current);
    setSaving(false);
    if (!ok) return toast('Couldn’t set the wallpaper');
    toast(chatId ? 'Wallpaper set for this chat' : 'Wallpaper set for all chats');
    nav.back();
  };

  const resetToDefault = async () => {
    if (!chatId) return;
    if (await wallpaperStore.setChat(chatId, null)) {
      toast('This chat now uses your default wallpaper');
      nav.back();
    }
  };

  const unchanged = !draft || sameSetting(draft, chatId ? override ?? undefined : global ?? undefined);
  const showDim = dimApplies(current.choice, scheme);

  return (
    <Screen>
      <Header title="Chat wallpaper" subtitle={chatId ? `For ${chat?.title || 'this chat'}` : 'All chats'} />
      <ScrollView contentContainerStyle={{ paddingBottom: 8 }}>
        <View style={{ padding: 16 }}>
          <ChatThemePreview wallpaper={current} scheme={scheme} bubbles={bubbles} height={280} />
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 8, textAlign: 'center' }}>
            {wallpaperLabel(current.choice)}{current.choice.kind === 'doodle' ? ' · adapts to light and dark' : ''}
          </AppText>
        </View>

        {showDim ? (
          <>
            <SectionLabel>Dimming</SectionLabel>
            <Card>
              <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                  <AppText variant="label" color={colors.textSecondary}>Wallpaper dimming</AppText>
                  <AppText variant="label">{Math.round((current.dim / MAX_DIM) * 100)}%</AppText>
                </View>
                <DimSlider label="Wallpaper dimming" value={current.dim} max={MAX_DIM} onChange={(dim) => setDraft({ ...current, dim })} />
              </View>
            </Card>
          </>
        ) : null}

        <SectionLabel>Choose a wallpaper</SectionLabel>
        <WallpaperPicker value={current.choice} scheme={scheme} onPick={choose} onError={toast} />

        <View style={{ padding: 16, gap: 10 }}>
          <Button title={saving ? 'Saving…' : chatId ? 'Set for this chat' : 'Set wallpaper'} icon={Check} onPress={() => void apply()} disabled={saving || unchanged} />
          {chatId && override ? <Button title="Use default wallpaper" variant="secondary" icon={RotateCcw} onPress={() => void resetToDefault()} /> : null}
        </View>
        <BottomInset extra={16} />
      </ScrollView>
    </Screen>
  );
}
