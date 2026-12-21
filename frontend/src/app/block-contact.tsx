import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { Ban } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { EmptyState, SearchBar } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { getPerson } from '@/data/people';
import type { UserId } from '@/data/types';
import { searchBook } from '@/lib/contactSearch';
import { useContacts } from '@/lib/useContacts';
import { usePeople } from '@/lib/usePeople';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

type Pick = { id: UserId; name: string; sub: string };

const pressBg = ({ pressed }: { pressed: boolean }) => ({ backgroundColor: pressed ? 'rgba(255,255,255,0.03)' : 'transparent' });

/**
 * Blocked accounts › user+ : pick ONE account to block (tap → confirm → back to the list). Shows my
 * phone contacts on PingUp first, then people I chat with; search also finds anyone on PingUp.
 */
export default function BlockContact() {
  const { state, toggleBlock } = useApp();
  const { book } = useContacts();
  const [q, setQ] = useState('');
  const { ids: people, searching } = usePeople(q);
  const [picked, setPicked] = useState<Pick | null>(null);

  const rows = useMemo<Pick[]>(() => {
    const blocked = new Set(state.blocked);
    const seen = new Set<UserId>();
    const out: Pick[] = [];
    for (const r of searchBook(book, q).onPingUp) {
      if (blocked.has(r.user.id) || seen.has(r.user.id)) continue;
      seen.add(r.user.id);
      out.push({ id: r.user.id, name: r.contactName.trim() || r.user.name, sub: r.user.about || r.number });
    }
    for (const id of people) {
      if (blocked.has(id) || seen.has(id)) continue;
      seen.add(id);
      const p = getPerson(id);
      out.push({ id, name: p.name, sub: p.about || (p.username && p.username !== 'unknown' ? `@${p.username}` : '') });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }, [book, q, people, state.blocked]);

  const block = () => {
    if (!picked) return;
    toggleBlock(picked.id);
    setPicked(null);
    nav.back();
  };

  return (
    <Screen>
      <Header title="Select contact" subtitle="Choose an account to block" />
      <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 6 }}>
        <SearchBar placeholder="Search name, number or @username" value={q} onChangeText={setQ} />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(r) => r.id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ flexGrow: 1, paddingTop: 4 }}
        ListEmptyComponent={
          searching ? <EmptyState title="Searching…" />
            : q.trim() ? <EmptyState title={`No results for “${q.trim()}”`} sub="Try a saved name, mobile number or @username." />
              : <EmptyState icon={Ban} title="No one to block" sub="Search for someone by name, number or @username." />
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => setPicked(item)}
            accessibilityRole="button"
            accessibilityLabel={`Block ${item.name}`}
            style={(s) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 10 }, pressBg(s)]}
          >
            <Avatar id={item.id} size={44} bg={colors.surface} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} numberOfLines={1}>{item.name}</AppText>
              {item.sub ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{item.sub}</AppText> : null}
            </View>
          </Pressable>
        )}
        ListFooterComponent={<BottomInset extra={16} />}
      />

      <ConfirmDialog
        visible={!!picked}
        title={picked ? `Block ${picked.name}?` : ''}
        message="Blocked accounts can’t call you or send you messages, and won’t see your last seen, online status or profile updates."
        confirmLabel="Block"
        onConfirm={block}
        onCancel={() => setPicked(null)}
      />
    </Screen>
  );
}
