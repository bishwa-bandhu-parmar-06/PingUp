import React from 'react';
import { Modal, Pressable, View, useWindowDimensions } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { colors, fonts, rgba } from '@/theme';
import { t } from '@/i18n';

export interface ListMenuItem { key: string; label: string; icon: LucideIcon; danger?: boolean; onPress: () => void; dividerBefore?: boolean }

const W = 260;

/** The small menu that opens under a filter pill on long-press (WhatsApp lists): Manage, Mute, Edit, Delete,
 *  Reorder lists… Tap outside to close. */
export function ListMenu({ anchor, items, onClose }: { anchor: { x: number; y: number } | null; items: ListMenuItem[]; onClose: () => void }) {
  const { width } = useWindowDimensions();
  if (!anchor) return null;
  const left = Math.max(12, Math.min(width - W - 12, anchor.x - W / 3));
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable accessibilityRole="button" onPress={onClose} style={{ flex: 1 }} accessibilityLabel={t('chat.closeMenu')}>
        <View
          accessibilityRole="menu"
          style={{ position: 'absolute', top: anchor.y, left, width: W, borderRadius: 16, backgroundColor: colors.raised, paddingVertical: 6, elevation: 12, shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 16, shadowOffset: { width: 0, height: 6 } }}
        >
          {items.map((it) => (
            <View key={it.key}>
              {it.dividerBefore ? <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 4 }} /> : null}
              <Pressable
                onPress={() => { onClose(); it.onPress(); }}
                accessibilityRole="menuitem"
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 20, paddingVertical: 15, backgroundColor: pressed ? rgba(colors.text, 0.05) : 'transparent' })}
              >
                <it.icon size={22} color={it.danger ? colors.danger : colors.textSecondary} />
                <AppText style={{ fontFamily: fonts.medium, fontSize: 16 }} color={it.danger ? colors.danger : colors.text}>{it.label}</AppText>
              </Pressable>
            </View>
          ))}
        </View>
      </Pressable>
    </Modal>
  );
}
