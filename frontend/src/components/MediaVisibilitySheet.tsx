import React from 'react';
import { AppText } from '@/components/AppText';
import { Radio } from '@/components/GroupBits';
import { BottomSheet } from '@/components/Sheets';
import { chatPrefs, useChatPrefs, type MediaVis } from '@/lib/chatPrefs';
import { useChatSettings } from '@/lib/chatSettings';
import { galleryAccess } from '@/lib/gallery';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';
import { t } from '@/i18n';

const MEDIA_KEY = { default: 'privacy.mediaDefault', on: 'common.yes', off: 'common.no' } as const;
export const mediaLabel = (v: MediaVis) => t(MEDIA_KEY[v]);
const defaultWith = (on: boolean) => t('privacy.mediaDefaultWith', { value: on ? t('common.yes') : t('common.no') });

/** This chat's Media visibility label: "Default (Yes)", "Yes" or "No". */
export function useMediaVisibilityLabel(chatId: string): string {
  const prefs = useChatPrefs();
  const { mediaVisibility } = useChatSettings();
  const v = prefs.media[chatId] ?? 'default';
  return v === 'default' ? defaultWith(mediaVisibility) : mediaLabel(v);
}

/** Contact info / Group info › Media visibility: save new photos and videos from THIS chat to the gallery — Default
 *  follows Settings › Chats. Choosing a "yes" asks for gallery access if needed. */
export function MediaVisibilitySheet({ chatId, visible, onClose }: { chatId: string; visible: boolean; onClose: () => void }) {
  const prefs = useChatPrefs();
  const { mediaVisibility } = useChatSettings();
  const { toast } = useApp();
  const current = prefs.media[chatId] ?? 'default';
  const pick = async (v: MediaVis) => {
    chatPrefs.setMedia(chatId, v);
    onClose();
    const saves = v === 'on' || (v === 'default' && mediaVisibility);
    if (saves && !(await galleryAccess(true))) toast(t('privacy.mediaStorageAccess'));
  };
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('privacy.mediaVisibility')}>
      <AppText color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingBottom: 8, fontSize: 14, lineHeight: 20 }}>
        {t('privacy.mediaVisNote')}
      </AppText>
      {(['default', 'on', 'off'] as const).map((v) => (
        <Radio key={v} label={v === 'default' ? defaultWith(mediaVisibility) : mediaLabel(v)} on={current === v} onPress={() => void pick(v)} />
      ))}
    </BottomSheet>
  );
}
