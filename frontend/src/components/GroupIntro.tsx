import React from 'react';
import { Pressable, View } from 'react-native';
import { Camera, Pencil, UserPlus } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { getPerson } from '@/data/people';
import type { Chat } from '@/data/types';
import { allowed } from '@/lib/groupDraft';
import { nav } from '@/lib/nav';
import { colors, fonts } from '@/theme';

/**
 * The card at the top of a group chat (WhatsApp): icon with a camera badge, "You created this group",
 * "Group · N members", "Add description…", and "Name this group" / "Add members" buttons — each
 * shown only when this member is allowed to do it.
 */
export function GroupIntro({ chat }: { chat: Chat }) {
  const iAmAdmin = !!chat.adminIds?.includes('me') && !chat.left;
  const canEdit = !chat.left && allowed(chat.adminOnlyEdit, iAmAdmin);
  const canAdd = !chat.left && allowed(chat.adminOnlyAdd, iAmAdmin);
  const who = chat.createdBy === 'me' ? 'You' : chat.createdBy ? getPerson(chat.createdBy).name : 'Someone';
  const n = chat.memberIds.length;
  const info = () => nav.push({ pathname: '/group-info/[id]', params: { id: chat.id } });
  return (
    <View style={{ alignSelf: 'center', width: '86%', maxWidth: 380, marginVertical: 12, paddingVertical: 20, paddingHorizontal: 18, borderRadius: 22, backgroundColor: colors.surface, alignItems: 'center' }}>
      <Pressable onPress={info} accessibilityRole="button" accessibilityLabel={canEdit ? 'Change group icon' : 'Group info'}>
        <Avatar id={chat.avatarId} size={88} />
        {canEdit && !getPerson(chat.avatarId).avatarUrl ? (
          <View style={{ position: 'absolute', right: 0, bottom: 0, width: 28, height: 28, borderRadius: 14, backgroundColor: colors.accent, borderWidth: 2, borderColor: colors.surface, alignItems: 'center', justifyContent: 'center' }}>
            <Camera size={14} color={colors.white} />
          </View>
        ) : null}
      </Pressable>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 17, marginTop: 12, textAlign: 'center' }}>{who} created this group</AppText>
      <AppText color={colors.textSecondary} style={{ marginTop: 2 }}>Group · {n} member{n === 1 ? '' : 's'}</AppText>
      {chat.description ? (
        <AppText style={{ marginTop: 8, textAlign: 'center' }} numberOfLines={3}>{chat.description}</AppText>
      ) : canEdit ? (
        <Pressable onPress={() => nav.push({ pathname: '/group-edit', params: { id: chat.id, field: 'description' } })} style={{ marginTop: 8 }} accessibilityRole="button">
          <AppText color={colors.accentText} style={{ fontFamily: fonts.semibold }}>Add description…</AppText>
        </Pressable>
      ) : null}
      {canEdit && chat.named === false ? (
        <IntroButton icon={<Pencil size={17} color={colors.accentText} />} label="Name this group" onPress={() => nav.push({ pathname: '/group-edit', params: { id: chat.id, field: 'name' } })} />
      ) : null}
      {canAdd ? (
        <IntroButton icon={<UserPlus size={17} color={colors.accentText} />} label="Add members" onPress={() => nav.push({ pathname: '/create-group', params: { add: chat.id } })} />
      ) : null}
    </View>
  );
}

function IntroButton({ icon, label, onPress }: { icon: React.ReactNode; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => ({ marginTop: 12, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 46, borderRadius: 23, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.raised : 'transparent' })}>
      {icon}
      <AppText color={colors.accentText} style={{ fontFamily: fonts.semibold, fontSize: 15.5 }}>{label}</AppText>
    </Pressable>
  );
}
