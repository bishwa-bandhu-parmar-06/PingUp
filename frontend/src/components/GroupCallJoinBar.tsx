import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Phone, Video } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { groupCall, useGroupCall } from '@/lib/groupCall';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

/** Under a group chat's header while the group has a call running (WhatsApp's "Join"): who's in it, and a way in. */
export function GroupCallJoinBar({ chatId, disabled }: { chatId: string; /** left the group, or can't call */ disabled?: boolean }) {
  const gc = useGroupCall();
  const live = gc.chatCalls[chatId];
  const [joining, setJoining] = useState(false);
  // asked when the chat opens and after a reconnect: a notice sent while away is missed
  useEffect(() => {
    if (groupCall.available && gc.ready && !disabled) void groupCall.checkChat(chatId);
  }, [chatId, gc.ready, disabled]);
  if (!live || disabled) return null;
  const inIt = gc.room?.roomId === live.roomId;
  const full = !inIt && live.joined.length >= live.max;
  const Icon = live.media === 'video' ? Video : Phone;
  const join = () => {
    if (inIt) { router.push('/call/group'); return; }
    if (full || joining) return;
    setJoining(true);
    void groupCall.joinChat(live.roomId).then((ok) => { if (ok) router.push('/call/group'); }).finally(() => setJoining(false));
  };
  return (
    <Pressable
      onPress={join} disabled={full}
      accessibilityRole="button" accessibilityState={{ disabled: full, busy: joining }}
      accessibilityLabel={`${live.media === 'video' ? t('callScreen.chatCallVideo') : t('callScreen.chatCallVoice')}, ${t('callScreen.chatCallCount', { count: live.joined.length, max: live.max })}, ${inIt ? t('callScreen.chatCallReturn') : full ? t('callScreen.chatCallFull') : t('callScreen.chatCallJoinA11y')}`}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: pressed ? colors.raised : colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border })}
    >
      <Icon size={18} color={colors.online} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} color={colors.text} numberOfLines={1}>
          {live.media === 'video' ? t('callScreen.chatCallVideo') : t('callScreen.chatCallVoice')}
        </AppText>
        <AppText style={{ fontSize: 12.5 }} color={colors.textSecondary} numberOfLines={1}>{t('callScreen.chatCallCount', { count: live.joined.length, max: live.max })}</AppText>
      </View>
      <View style={{ flexDirection: 'row' }}>
        {live.joined.slice(0, 3).map((id, i) => (
          <View key={id} style={{ marginLeft: i ? -8 : 0, borderRadius: 14, borderWidth: 2, borderColor: colors.surface }}>
            <Avatar id={id === groupCall.myId ? 'me' : id} size={24} />
          </View>
        ))}
      </View>
      <View style={{ paddingHorizontal: 14, paddingVertical: 6, borderRadius: 999, backgroundColor: full ? colors.raised : colors.online, opacity: joining ? 0.6 : 1 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 13 }} color={full ? colors.textSecondary : '#fff'}>
          {inIt ? t('callScreen.chatCallReturn') : full ? t('callScreen.chatCallFull') : t('callScreen.chatCallJoin')}
        </AppText>
      </View>
    </Pressable>
  );
}
