import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { ArrowDown, ArrowUp, Check, MinusCircle, Pencil, Phone, Plus, Video } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { setFavourites, useCallFavourites } from '@/lib/callPrefs';
import { startCall } from '@/lib/calls';
import { nav } from '@/lib/nav';
import { useContacts } from '@/lib/useContacts';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const AVATAR = 50;

/**
 * Calls › Favourites (WhatsApp): "Add people or groups", then each favourite with one-tap voice / video
 * call. ✎ edits the list — remove someone or move them up / down (the order the Calls tab shows them
 * in). Kept on this phone.
 */
export default function Favourites() {
  const { state, toast } = useApp();
  const favs = useCallFavourites(state.live);
  const { book } = useContacts();
  const [editing, setEditing] = useState(false);

  const savedName = useMemo(() => new Map((book?.onPingUp ?? []).map((r) => [r.user.id, r.contactName.trim() || r.user.name])), [book]);
  const nameOf = (id: string) => savedName.get(id) ?? getPerson(id).name;

  const call = (id: string, media: 'voice' | 'video') =>
    state.blocked.includes(id) ? toast(`Unblock ${nameOf(id)} to call`) : startCall(id, media);
  const remove = (id: string) => void setFavourites(favs.filter((x) => x !== id));
  const move = (i: number, by: -1 | 1) => {
    const j = i + by;
    if (j < 0 || j >= favs.length) return;
    const next = [...favs];
    [next[i], next[j]] = [next[j], next[i]];
    void setFavourites(next);
  };

  return (
    <Screen>
      <Header
        title="Favourites"
        right={
          <IconButton
            icon={editing ? Check : Pencil}
            label={editing ? 'Done' : 'Edit favourites'}
            onPress={() => (editing || favs.length ? setEditing((e) => !e) : toast('Add people or groups first, then edit them here'))}
          />
        }
      />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        {/* always here — also while editing — so adding is one tap away */}
        <Pressable onPress={() => nav.push('/favourites-add')} accessibilityRole="button" accessibilityLabel="Add people or groups"
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: pressed ? colors.raised : 'transparent' })}>
          <View style={{ width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
            <Plus size={24} color={colors.text} />
          </View>
          <AppText style={{ fontSize: 16.5, fontFamily: fonts.medium }}>Add people or groups</AppText>
        </Pressable>

        {favs.map((id, i) => (
          <View key={id} style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingLeft: 16, paddingRight: 8, paddingVertical: 10 }}>
            {editing ? <IconButton icon={MinusCircle} label={`Remove ${nameOf(id)} from favourites`} color={colors.danger} onPress={() => remove(id)} /> : null}
            <Avatar id={id} size={AVATAR} />
            <AppText style={{ flex: 1, fontSize: 16.5, fontFamily: fonts.medium }} numberOfLines={1}>{nameOf(id)}</AppText>
            {editing ? (
              <>
                <IconButton icon={ArrowUp} label={`Move ${nameOf(id)} up`} color={i === 0 ? colors.textTertiary : colors.text} onPress={() => move(i, -1)} />
                <IconButton icon={ArrowDown} label={`Move ${nameOf(id)} down`} color={i === favs.length - 1 ? colors.textTertiary : colors.text} onPress={() => move(i, 1)} />
              </>
            ) : (
              <>
                <IconButton icon={Phone} label={`Voice call ${nameOf(id)}`} onPress={() => call(id, 'voice')} />
                <IconButton icon={Video} label={`Video call ${nameOf(id)}`} onPress={() => call(id, 'video')} />
              </>
            )}
          </View>
        ))}

        <View style={{ paddingHorizontal: 16, paddingTop: 18, gap: 18 }}>
          <AppText color={colors.textSecondary} style={{ fontSize: 15, lineHeight: 22 }}>
            Favourite your contacts or groups to instantly call them with one tap, just like speed dial.
          </AppText>
          <AppText color={colors.textSecondary} style={{ fontSize: 15, lineHeight: 22 }}>
            You can edit favourites here or reorder how they appear on the Calls tab.
          </AppText>
        </View>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
