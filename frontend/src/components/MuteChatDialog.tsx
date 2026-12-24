import React from 'react';
import { MUTE_CHOICES, muteUntilFor } from '@/lib/muteUntil';
import { nowMs } from '@/lib/time';
import { ChoiceDialog } from './Sheets';
import { t } from '@/i18n';

/** WhatsApp's "Mute notifications" picker: 8 hours / 1 week / Always. `onPick` gets when the mute ends (epoch ms)
 *  or null for Always — pass it straight to the store's `muteChat(chatId, until)`. */
export function MuteChatDialog({ visible, onPick, onCancel }: { visible: boolean; onPick: (until: number | null) => void; onCancel: () => void }) {
  return (
    <ChoiceDialog
      visible={visible}
      title={t('chat.muteNotifications')}
      message={t('chat.muteMessage')}
      choices={MUTE_CHOICES.map((c) => ({ label: c.label, onPress: () => onPick(muteUntilFor(c, nowMs())) }))}
      onCancel={onCancel}
    />
  );
}
