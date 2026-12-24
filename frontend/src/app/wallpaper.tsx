import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useScreenParams } from '@/lib/settingsPane';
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
import { t } from '@/i18n';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

/** One chat's wallpaper (or all chats): the full wallpaper library, a live preview and dimming. */
export default function WallpaperScreen() {
  const params = useScreenParams<{ chatId?: string }>();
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
    if (!ok) return toast(t('prefs.wpSetFailed'));
    toast(chatId ? t('prefs.wpSetForChat') : t('prefs.wpSetForAll'));
    nav.back();
  };

  const resetToDefault = async () => {
    if (!chatId) return;
    if (await wallpaperStore.setChat(chatId, null)) {
      toast(t('prefs.wpChatUsesDefault'));
      nav.back();
    }
  };

  const unchanged = !draft || sameSetting(draft, chatId ? override ?? undefined : global ?? undefined);
  const showDim = dimApplies(current.choice, scheme);

  return (
    <Screen>
      <Header title={t('prefs.wpTitle')} subtitle={chatId ? (chat?.title ? t('prefs.wpFor', { name: chat.title }) : t('prefs.wpForThisChat')) : t('prefs.wpAllChats')} />
      <ScrollView contentContainerStyle={{ paddingBottom: 8 }}>
        <View style={{ padding: 16 }}>
          <ChatThemePreview wallpaper={current} scheme={scheme} bubbles={bubbles} height={280} />
          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 8, textAlign: 'center' }}>
            {current.choice.kind === 'doodle' ? t('prefs.wpAdapts', { label: wallpaperLabel(current.choice) }) : wallpaperLabel(current.choice)}
          </AppText>
        </View>

        {showDim ? (
          <>
            <SectionLabel>{t('prefs.wpDimSection')}</SectionLabel>
            <Card>
              <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                  <AppText variant="label" color={colors.textSecondary}>{t('prefs.wpDimming')}</AppText>
                  <AppText variant="label">{Math.round((current.dim / MAX_DIM) * 100)}%</AppText>
                </View>
                <DimSlider label={t('prefs.wpDimming')} value={current.dim} max={MAX_DIM} onChange={(dim) => setDraft({ ...current, dim })} />
              </View>
            </Card>
          </>
        ) : null}

        <SectionLabel>{t('prefs.wpChoose')}</SectionLabel>
        <WallpaperPicker value={current.choice} scheme={scheme} onPick={choose} onError={toast} />

        <View style={{ padding: 16, gap: 10 }}>
          <Button title={saving ? t('prefs.wpSaving') : chatId ? t('prefs.wpSetChat') : t('prefs.wpSet')} icon={Check} onPress={() => void apply()} disabled={saving || unchanged} />
          {chatId && override ? <Button title={t('prefs.wpUseDefault')} variant="secondary" icon={RotateCcw} onPress={() => void resetToDefault()} /> : null}
        </View>
        <BottomInset extra={16} />
      </ScrollView>
    </Screen>
  );
}
