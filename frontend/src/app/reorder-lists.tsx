import React, { useMemo, useState } from 'react';
import { PanResponder, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, Equal, Trash2, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { useLatest } from '@/components/editor/EditCanvas';
import { chatListStore } from '@/lib/chatListStore';
import { filterOrder, isPreset, listIdOf, moveItem, PRESETS, REMOVABLE, removeFilter, restorePreset, type ListPrefs, type PresetKey } from '@/lib/chatLists';
import { IconButton } from '@/components/IconButton';
import { ConfirmDialog } from '@/components/Sheets';
import { closeSheet } from '@/lib/closeSheet';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

const ROW = 72;

/** Reorder lists (WhatsApp): drag ≡ to change the order of the filter pills, 🗑 removes Unread / Groups (they move
 *  to "Available presets", Add brings them back) or deletes a custom list. Nothing changes until ✓; ✕ discards. */
export default function ReorderLists() {
  const insets = useSafeAreaInsets();
  const { toast } = useApp();
  const [draft, setDraft] = useState<ListPrefs>(() => {
    const p = chatListStore.prefs();
    return { ...p, order: filterOrder(p) };
  });
  const order = draft.order;
  const [drag, setDrag] = useState<{ key: string; offset: number } | null>(null);
  // a custom list's 🗑 asks first, like the pill menu and the list page (presets just move to "Available")
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const labelOf = (k: string) => {
    const id = listIdOf(k);
    return id ? draft.lists.find((l) => l.id === id)?.name ?? '' : PRESETS.find((p) => p.key === k)?.label ?? k;
  };

  const latest = useLatest({ order });
  const responders = useMemo(() => {
    const make = (key: string) => {
      const g = { shift: 0 };
      return PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => { g.shift = 0; setDrag({ key, offset: 0 }); },
        onPanResponderMove: (_, s) => {
          const cur = latest().order;
          const i = cur.indexOf(key);
          let offset = s.dy - g.shift;
          // past half a row: swap with the neighbour and carry on from there
          if (offset > ROW / 2 && i < cur.length - 1) {
            setDraft((d) => ({ ...d, order: moveItem(d.order, i, i + 1) }));
            g.shift += ROW;
            offset -= ROW;
          } else if (offset < -ROW / 2 && i > 0) {
            setDraft((d) => ({ ...d, order: moveItem(d.order, i, i - 1) }));
            g.shift -= ROW;
            offset += ROW;
          }
          setDrag({ key, offset });
        },
        onPanResponderRelease: () => setDrag(null),
        onPanResponderTerminate: () => setDrag(null),
      });
    };
    return new Map<string, ReturnType<typeof make>>(
      [...PRESETS.map((p) => p.key as string), ...draft.lists.map((l) => `list:${l.id}`)].map((k) => [k, make(k)]),
    );
  }, [draft.lists, latest]);

  const remove = (k: string) => {
    setDraft((d) => {
      const next = removeFilter(d, k);
      return { ...next, order: d.order.filter((x) => x !== k) };
    });
  };
  const add = (k: PresetKey) => setDraft((d) => {
    const next = restorePreset({ ...d, order: d.order }, k);
    return { ...next, order: [...d.order.filter((x) => x !== k), k] };
  });
  const save = () => {
    chatListStore.apply(draft);
    toast(t('contacts.listsUpdated'));
    closeSheet();
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ flex: 1, marginTop: insets.top + 8, backgroundColor: colors.surface, borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: 'hidden' }}>
        <View style={{ alignItems: 'center', paddingTop: 10 }}>
          <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.textTertiary }} />
        </View>
        {/* above the list (zIndex/elevation): nothing scrolled or dragged can sit over ✕ / ✓ */}
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, height: 64, zIndex: 10, elevation: 10, backgroundColor: colors.surface }}>
          <IconButton icon={X} size={26} box={48} label={t('misc.discardChanges')} onPress={closeSheet} />
          <AppText style={{ flex: 1, textAlign: 'center', fontFamily: fonts.semibold, fontSize: 20 }} pointerEvents="none">{t('contacts.reorderLists')}</AppText>
          <IconButton icon={Check} size={26} box={48} label={t('contacts.saveOrder')} onPress={save} />
        </View>

        <ScrollView scrollEnabled={!drag} contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4, fontSize: 14 }}>{t('contacts.yourLists')}</AppText>
          {order.map((k) => {
            const dragging = drag?.key === k;
            const removable = !isPreset(k) || (REMOVABLE as string[]).includes(k);
            const preset = isPreset(k) && k !== 'favorites';
            return (
              <View key={k}
                style={{
                  height: ROW, flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 8,
                  backgroundColor: dragging ? colors.raised : 'transparent', zIndex: dragging ? 2 : 0, elevation: dragging ? 8 : 0,
                  transform: [{ translateY: dragging ? drag.offset : 0 }],
                }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText style={{ fontFamily: fonts.medium, fontSize: 17 }} numberOfLines={1}>{labelOf(k)}</AppText>
                  {preset ? <AppText variant="caption" color={colors.textSecondary}>{t('contacts.preset')}</AppText> : null}
                </View>
                {removable ? (
                  <Pressable onPress={() => (isPreset(k) ? remove(k) : setConfirmDelete(k))} hitSlop={8} accessibilityRole="button" accessibilityLabel={isPreset(k) ? `${t('common.remove')} ${labelOf(k)}` : t('contacts.deleteName', { name: labelOf(k) })}
                    style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                    <Trash2 size={22} color={colors.textSecondary} />
                  </Pressable>
                ) : null}
                <View {...responders.get(k)?.panHandlers} accessibilityLabel={t('contacts.dragMove', { name: labelOf(k) })}
                  style={{ width: 48, height: ROW, alignItems: 'center', justifyContent: 'center' }}>
                  <Equal size={24} color={dragging ? colors.accentText : colors.textSecondary} />
                </View>
              </View>
            );
          })}

          {draft.hidden.length ? (
            <>
              <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 28, paddingBottom: 4, fontSize: 14 }}>{t('contacts.availablePresets')}</AppText>
              {draft.hidden.map((k) => (
                <View key={k} style={{ height: ROW, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20 }}>
                  <View style={{ flex: 1 }}>
                    <AppText style={{ fontFamily: fonts.medium, fontSize: 17 }}>{labelOf(k)}</AppText>
                    <AppText variant="caption" color={colors.textSecondary}>{t('contacts.preset')}</AppText>
                  </View>
                  <Pressable onPress={() => add(k)} accessibilityRole="button" accessibilityLabel={t('contacts.addThing', { name: labelOf(k) })}
                    style={({ pressed }) => ({ paddingHorizontal: 24, paddingVertical: 9, borderRadius: 20, backgroundColor: pressed ? colors.accentHover : colors.accentTint })}>
                    <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{t('common.add')}</AppText>
                  </Pressable>
                </View>
              ))}
            </>
          ) : null}
        </ScrollView>
      </View>
      <ConfirmDialog
        visible={!!confirmDelete}
        title={t('contacts.deleteListTitle', { name: (confirmDelete && labelOf(confirmDelete)) || t('contacts.listWord') })}
        message={t('contacts.deleteOnSaveMsg')}
        confirmLabel={t('common.delete')}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) remove(confirmDelete);
          setConfirmDelete(null);
        }}
      />
    </View>
  );
}
