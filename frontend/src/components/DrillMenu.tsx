import React, { useEffect, useState } from 'react';
import { Animated, Modal, Pressable, StyleSheet, View, useAnimatedValue } from 'react-native';
import { ArrowLeft, ChevronRight } from 'lucide-react-native';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { t } from '@/i18n';

export interface DrillItem {
  label: string;
  /** a small grey line under the label */
  note?: string;
  onPress?: () => void;
  /** opens a nested level (shown with ▸) */
  sub?: DrillItem[];
  disabled?: boolean;
  danger?: boolean;
  /** keep the menu open after the tap (e.g. Rotate, tapped several times) */
  keepOpen?: boolean;
}

/** WhatsApp-style ⋮ menu that drills down: "More ▸" slides in its own list with a "← Back" row at the top.
 *  Top-right, like Android overflow menus. */
export function DrillMenu({ visible, items, onClose, top = 8 }: { visible: boolean; items: DrillItem[]; onClose: () => void; top?: number }) {
  const [path, setPath] = useState<string[]>([]);
  const [shownFor, setShownFor] = useState(visible);
  // every opening starts at the top level
  if (visible !== shownFor) {
    setShownFor(visible);
    if (visible) setPath([]);
  }
  const slide = useAnimatedValue(1);
  useEffect(() => {
    slide.setValue(0);
    Animated.timing(slide, { toValue: 1, duration: 160, useNativeDriver: true }).start();
  }, [path.length, slide]);

  if (!visible) return null;
  let level = items;
  const titles: string[] = [];
  for (const p of path) {
    const next = level.find((i) => i.label === p)?.sub;
    if (!next) break;
    titles.push(p);
    level = next;
  }
  const close = () => { setPath([]); onClose(); };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => (path.length ? setPath(path.slice(0, -1)) : close())} statusBarTranslucent>
      <Pressable accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel={t('misc.closeMenu')} />
      <Animated.View
        accessibilityRole="menu"
        style={{
          position: 'absolute', top, right: 8, minWidth: 220, maxWidth: 300, borderRadius: 14, paddingVertical: 6,
          backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border, elevation: 10,
          shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 12, shadowOffset: { width: 0, height: 6 },
          opacity: slide, transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [path.length ? 24 : 0, 0] }) }],
        }}
      >
        {titles.length ? (
          <Pressable onPress={() => setPath(path.slice(0, -1))} accessibilityRole="button" accessibilityLabel={t('misc.backFrom', { name: titles.at(-1) ?? '' })}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 11, backgroundColor: pressed ? colors.pressed : 'transparent', borderBottomWidth: 1, borderBottomColor: colors.border, marginBottom: 4 })}>
            <ArrowLeft size={18} color={colors.textSecondary} />
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={colors.textSecondary}>{titles.at(-1)}</AppText>
          </Pressable>
        ) : null}
        {level.map((it) => (
          <Pressable
            key={it.label}
            disabled={it.disabled}
            onPress={() => {
              if (it.sub) return setPath([...path, it.label]);
              if (!it.keepOpen) close();
              it.onPress?.();
            }}
            accessibilityRole="menuitem"
            accessibilityState={{ disabled: !!it.disabled }}
            accessibilityHint={it.sub ? t('misc.opensMore') : undefined}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 11, backgroundColor: pressed ? colors.pressed : 'transparent', opacity: it.disabled ? 0.45 : 1 })}
          >
            <View style={{ flex: 1 }}>
              <AppText style={{ fontSize: 15 }} color={it.danger ? colors.danger : colors.text}>{it.label}</AppText>
              {it.note ? <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 1 }}>{it.note}</AppText> : null}
            </View>
            {it.sub ? <ChevronRight size={18} color={colors.textSecondary} /> : null}
          </Pressable>
        ))}
      </Animated.View>
    </Modal>
  );
}
