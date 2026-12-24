import React from 'react';
import { AppText } from '@/components/AppText';
import { RadioRow } from '@/components/Controls';
import { BottomSheet } from '@/components/Sheets';
import { chatSettings, FONT_SCALE, FONT_SIZES, useChatSettings } from '@/lib/chatSettings';
import { t } from '@/i18n';
import { colors } from '@/theme';

/** Font size picker (Small · Medium · Large). The choice resizes text across the whole app at once. */
export function FontSizeSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { fontSize } = useChatSettings();
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('prefs.csFontSize')}>
      {FONT_SIZES.map((f) => (
        <RadioRow
          key={f.key}
          label={f.label}
          selected={fontSize === f.key}
          onPress={() => { chatSettings.set({ fontSize: f.key }); onClose(); }}
          icon={<AppText fixed style={{ fontSize: Math.round(15 * FONT_SCALE[f.key]) }} color={colors.textSecondary}>Aa</AppText>}
        />
      ))}
    </BottomSheet>
  );
}
