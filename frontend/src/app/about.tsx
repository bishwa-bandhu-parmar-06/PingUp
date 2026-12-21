import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, TextInput, View } from 'react-native';
import { Check, EllipsisVertical, History, Pencil } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { useEmojiInput } from '@/components/EmojiInput';
import { Button, SectionLabel } from '@/components/Controls';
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

const MAX = LIMITS.about.max;
/** this phone's copy of my About history, so the list shows at once (and offline) */
const cacheKey = () => aboutCacheKey(getPerson('me').username);

/**
 * About — like WhatsApp: "Currently set to" with a pencil, then "Select About": everything I've used
 * before (kept on the server, survives reinstalls) and the usual presets. Tap to use one; long-press a
 * past one to delete it; ⋮ › Clear history.
 */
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
  const load = useCallback(async () => {
    try {
      keep(await aboutHistory());
    } catch {
      /* offline: the cached list stays */
    }
  }, [aboutHistory, keep]);

  useEffect(() => {
    let alive = true;
    void getCatalog().getPref(cacheKey()).then((v) => {
      if (!alive || !v) return;
      try { setHistory(JSON.parse(v) as AboutHistoryItem[]); } catch { /* ignore a broken cache */ }
    }).catch(() => {});
    // then the server copy (offline: the cached list stays)
    void aboutHistory().then((items) => { if (alive) keep(items); }, () => {});
    return () => { alive = false; };
  }, [aboutHistory, keep]);

  const rows = useMemo(() => aboutRows(history, current), [history, current]);

  const choose = async (text: string) => {
    const t = text.trim();
    if (!t || t === current) return;
    // shows at once; my history moves it to the top
    keep([{ id: history.find((h) => h.text === t)?.id ?? `local-${t}`, text: t, usedAt: new Date().toISOString() }, ...history.filter((h) => h.text !== t)]);
    if (await setAbout(t)) void load();
  };
  const saveDraft = () => {
    setEditing(false);
    void choose(draft);
  };
  const confirmDelete = (row: AboutRow) => {
    if (!row.historyId) return;
    Alert.alert('Delete this About?', `“${row.text}” will be removed from your list.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: () => {
          const before = history;
          keep(history.filter((h) => h.id !== row.historyId));
          if (row.historyId!.startsWith('local-')) return;
          void deleteAbout(row.historyId!).catch(() => { keep(before); toast('Couldn’t delete — try again'); });
        },
      },
    ]);
  };
  const confirmClear = () => {
    setMenu(false);
    if (!history.length) return toast('No About history yet');
    Alert.alert('Clear About history?', 'Every About you used before is removed from this list. Your current About stays.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Clear', style: 'destructive',
        onPress: () => {
          const before = history;
          keep([]);
          void clearAbouts().catch(() => { keep(before); toast('Couldn’t clear — try again'); });
        },
      },
    ]);
  };

  return (
    <Screen>
      <Header title="About" right={<IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenu(true)} />} />
      <FlatList
        data={rows}
        keyExtractor={(r) => r.text}
        ListHeaderComponent={
          <View>
            <SectionLabel>Currently set to</SectionLabel>
            <Pressable onPress={() => { setDraft(current); setEditing(true); }} accessibilityRole="button" accessibilityLabel={`Current About: ${current || 'not set'}. Edit`}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? 'rgba(255,255,255,0.03)' : 'transparent' })}>
              <AppText style={{ flex: 1, fontSize: 16 }}>{current || 'Add an About'}</AppText>
              <Pencil size={18} color={colors.accentText} />
            </Pressable>
            <SectionLabel>Select About</SectionLabel>
          </View>
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => void choose(item.text)}
            onLongPress={item.historyId ? () => confirmDelete(item) : undefined}
            delayLongPress={350}
            accessibilityRole="button"
            accessibilityState={{ selected: item.current }}
            accessibilityHint={item.historyId ? 'Long-press to delete' : undefined}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? 'rgba(255,255,255,0.03)' : 'transparent' })}
          >
            {item.historyId ? <History size={16} color={colors.textSecondary} /> : <View style={{ width: 16 }} />}
            <AppText style={{ flex: 1, fontSize: 15.5, fontFamily: item.current ? fonts.semibold : fonts.regular }}>{item.text}</AppText>
            {item.current ? <Check size={18} color={colors.accentText} /> : null}
          </Pressable>
        )}
        ListFooterComponent={
          <View>
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 12, lineHeight: 18 }}>
              Your past Abouts are kept with your account. Long-press one to delete it.
            </AppText>
            <BottomInset extra={16} />
          </View>
        }
      />

      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[{ label: 'Clear history', onPress: confirmClear, danger: true }]} />

      <BottomSheet visible={editing} onClose={() => setEditing(false)} title="Add About">
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 14, borderWidth: 1, borderColor: colors.accentText, backgroundColor: colors.surface, paddingHorizontal: 14, paddingVertical: 4 }}>
            <TextInput
              ref={emojiRef}
              {...emojiProps}
              value={draft}
              onChangeText={(t) => setDraft(t.replace(/\n/g, ' ').slice(0, MAX))}
              autoFocus
              maxLength={MAX}
              placeholder="Hey there! I’m using PingUp"
              placeholderTextColor={colors.textSecondary}
              style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingVertical: 10 }}
              accessibilityLabel="About"
              returnKeyType="done"
              onSubmitEditing={saveDraft}
            />
            {emojiButton}
          </View>
          {emojiPanel}
          <AppText variant="caption" color={draft.length >= MAX ? colors.danger : colors.textSecondary} style={{ textAlign: 'right' }}>{`${draft.length} / ${MAX}`}</AppText>
          <Button title="Save" onPress={saveDraft} disabled={!draft.trim()} />
          <Button title="Cancel" variant="text" onPress={() => setEditing(false)} />
        </View>
      </BottomSheet>
    </Screen>
  );
}
