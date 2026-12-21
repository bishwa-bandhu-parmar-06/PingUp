import React from 'react';
import { AppText } from '@/components/AppText';
import { Radio } from '@/components/GroupBits';
import { BottomSheet } from '@/components/Sheets';
import { chatPrefs, useChatPrefs, type MediaVis } from '@/lib/chatPrefs';
import { useChatSettings } from '@/lib/chatSettings';
import { galleryAccess } from '@/lib/gallery';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

export const MEDIA_LABEL: Record<MediaVis, string> = { default: 'Default', on: 'Yes', off: 'No' };

/** This chat's Media visibility label: "Default (Yes)", "Yes" or "No". */
export function useMediaVisibilityLabel(chatId: string): string {
  const prefs = useChatPrefs();
  const { mediaVisibility } = useChatSettings();
  const v = prefs.media[chatId] ?? 'default';
  return v === 'default' ? `Default (${mediaVisibility ? 'Yes' : 'No'})` : MEDIA_LABEL[v];
}

/**
 * Contact info / Group info › Media visibility: save new photos and videos from THIS chat to the
 * gallery — Default follows Settings › Chats. Choosing a "yes" asks for gallery access if needed.
 */
export function MediaVisibilitySheet({ chatId, visible, onClose }: { chatId: string; visible: boolean; onClose: () => void }) {
  const prefs = useChatPrefs();
  const { mediaVisibility } = useChatSettings();
  const { toast } = useApp();
  const current = prefs.media[chatId] ?? 'default';
  const pick = async (v: MediaVis) => {
    chatPrefs.setMedia(chatId, v);
    onClose();
    const saves = v === 'on' || (v === 'default' && mediaVisibility);
    if (saves && !(await galleryAccess(true, true))) toast('Allow photo access so PingUp can save media to your gallery');
  };
  return (
    <BottomSheet visible={visible} onClose={onClose} title="Media visibility">
      <AppText color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingBottom: 8, fontSize: 14, lineHeight: 20 }}>
        Save new photos and videos from this chat to your phone’s gallery (PingUp album)? View-once media is never saved.
      </AppText>
      {(['default', 'on', 'off'] as const).map((v) => (
        <Radio key={v} label={v === 'default' ? `Default (${mediaVisibility ? 'Yes' : 'No'})` : MEDIA_LABEL[v]} on={current === v} onPress={() => void pick(v)} />
      ))}
    </BottomSheet>
  );
}
