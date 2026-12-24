import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, TextInput, View } from 'react-native';
import { Check, EllipsisVertical, History, Pencil } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { useEmojiInput } from '@/components/EmojiInput';
import { Button, SectionLabel } from '@/components/Controls';
import { useLatest } from '@/components/editor/EditCanvas';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, PopupMenu } from '@/components/Sheets';
import { getPerson } from '@/data/people';
import { aboutCacheKey, aboutRows, type AboutHistoryItem, type AboutRow } from '@/lib/aboutList';
import { getCatalog } from '@/lib/storage/expo';
import { LIMITS } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

const MAX = LIMITS.about.max;
/** this phone's copy of my About history, so the list shows at once (and offline) */
const cacheKey = () => aboutCacheKey(getPerson('me').username);

/** About — like WhatsApp: "Currently set to" with a pencil, then "Select About": everything I've used before (kept
 *  on the server, survives reinstalls) and the usual presets. */
export default function About() {
  const { state, setAbout, aboutHistory, deleteAbout, clearAbouts, toast } = useApp();
  const current = state.profile.about;
  const [history, setHistory] = useState<AboutHistoryItem[]>([]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(current);
  const { ref: emojiRef, inputProps: emojiProps, button: emojiButton, panel: emojiPanel } = useEmojiInput(draft, setDraft, { max: MAX });
  const [menu, setMenu] = useState(false);

  const keep = useCallback((items: AboutHistoryItem[]) => {
    setHistory(items);
    void getCatalog().setPref(cacheKey(), JSON.stringify(items)).catch(() => {});
  }, []);
  // (read through a ref: the store's functions change with every update)
  const latest = useLatest({ aboutHistory });
  const load = useCallback(async () => {
    try {
      keep(await latest().aboutHistory());
    } catch {
      /* offline: the cached list stays */
    }
  }, [latest, keep]);

  useEffect(() => {
    let alive = true;
    void getCatalog().getPref(cacheKey()).then((v) => {
      if (!alive || !v) return;
      try { setHistory(JSON.parse(v) as AboutHistoryItem[]); } catch { /* ignore a broken cache */ }
    }).catch(() => {});
    // then the server copy (offline: the cached list stays)
    void latest().aboutHistory().then((items) => { if (alive) keep(items); }, () => {});
    return () => { alive = false; };
  }, [latest, keep]);

  const rows = useMemo(() => aboutRows(history, current), [history, current]);

  const choose = async (text: string) => {
    const v = text.trim();
    if (!v || v === current) return;
    // shows at once; my history moves it to the top
    keep([{ id: history.find((h) => h.text === v)?.id ?? `local-${v}`, text: v, usedAt: new Date().toISOString() }, ...history.filter((h) => h.text !== v)]);
    if (await setAbout(v)) void load();
  };
  const saveDraft = () => {
    setEditing(false);
    void choose(draft);
  };
  const confirmDelete = (row: AboutRow) => {
    if (!row.historyId) return;
    Alert.alert(t('notify.aboutDeleteTitle'), t('notify.aboutDeleteMsg', { text: row.text }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'), style: 'destructive',
        onPress: () => {
          const before = history;
          keep(history.filter((h) => h.id !== row.historyId));
          if (row.historyId!.startsWith('local-')) return;
          void deleteAbout(row.historyId!).catch(() => { keep(before); toast(t('notify.aboutDeleteFailed')); });
        },
      },
    ]);
  };
  const confirmClear = () => {
    setMenu(false);
    if (!history.length) return toast(t('notify.aboutNoHistory'));
    Alert.alert(t('notify.aboutClearTitle'), t('notify.aboutClearMsg'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('notify.clear'), style: 'destructive',
        onPress: () => {
          const before = history;
          keep([]);
          void clearAbouts().catch(() => { keep(before); toast(t('notify.aboutClearFailed')); });
        },
      },
    ]);
  };

  return (
    <Screen>
      <Header title={t('notify.aboutTitle')} right={<IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenu(true)} />} />
      <FlatList
        data={rows}
        keyExtractor={(r) => r.text}
        ListHeaderComponent={
          <View>
            <SectionLabel>{t('notify.aboutCurrently')}</SectionLabel>
            <Pressable onPress={() => { setDraft(current); setEditing(true); }} accessibilityRole="button" accessibilityLabel={t('notify.aboutCurrentA11y', { about: current || t('notify.aboutNotSet') })}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
              <AppText style={{ flex: 1, fontSize: 16 }}>{current || t('notify.aboutAdd')}</AppText>
              <Pencil size={18} color={colors.accentText} />
            </Pressable>
            <SectionLabel>{t('notify.aboutSelect')}</SectionLabel>
          </View>
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => void choose(item.text)}
            onLongPress={item.historyId ? () => confirmDelete(item) : undefined}
            delayLongPress={350}
            accessibilityRole="button"
            accessibilityState={{ selected: item.current }}
            accessibilityHint={item.historyId ? t('notify.aboutLongPress') : undefined}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.pressed : 'transparent' })}
          >
            {item.historyId ? <History size={16} color={colors.textSecondary} /> : <View style={{ width: 16 }} />}
            <AppText style={{ flex: 1, fontSize: 15.5, fontFamily: item.current ? fonts.semibold : fonts.regular }}>{item.text}</AppText>
            {item.current ? <Check size={18} color={colors.accentText} /> : null}
          </Pressable>
        )}
        ListFooterComponent={
          <View>
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 12, lineHeight: 18 }}>
              {t('notify.aboutFooter')}
            </AppText>
            <BottomInset extra={16} />
          </View>
        }
      />

      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[{ label: t('notify.aboutClearHistory'), onPress: confirmClear, danger: true }]} />

      <BottomSheet visible={editing} onClose={() => setEditing(false)} title={t('notify.aboutAddSheet')}>
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 14, borderWidth: 1, borderColor: colors.accentText, backgroundColor: colors.surface, paddingHorizontal: 14, paddingVertical: 4 }}>
            <TextInput
              ref={emojiRef}
              {...emojiProps}
              value={draft}
              onChangeText={(v) => setDraft(v.replace(/\n/g, ' ').slice(0, MAX))}
              autoFocus
              maxLength={MAX}
              placeholder={t('notify.aboutPlaceholder')}
              placeholderTextColor={colors.textSecondary}
              style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingVertical: 10 }}
              accessibilityLabel={t('notify.aboutTitle')}
              returnKeyType="done"
              onSubmitEditing={saveDraft}
            />
            {emojiButton}
          </View>
          {emojiPanel}
          <AppText variant="caption" color={draft.length >= MAX ? colors.danger : colors.textSecondary} style={{ textAlign: 'right' }}>{`${draft.length} / ${MAX}`}</AppText>
          <Button title={t('common.save')} onPress={saveDraft} disabled={!draft.trim()} />
          <Button title={t('common.cancel')} variant="text" onPress={() => setEditing(false)} />
        </View>
      </BottomSheet>
    </Screen>
  );
}
