import React from 'react';
import { Pressable, View } from 'react-native';
import { Phone, Video } from 'lucide-react-native';
import { canJoinEvent, eventWhen, type CallEvent } from '@/lib/callLinks';
import { nowMs } from '@/lib/time';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';
import { AppText } from './AppText';
import { EventCover } from './EventCover';

/** A scheduled call in a list: cover, name, when (or "Happening now"), host / my answer. */
export function EventRow({ ev, onPress }: { ev: CallEvent; onPress: () => void }) {
  const now = nowMs();
  const live = canJoinEvent(ev, now) && now >= Date.parse(ev.startsAt);
  const Icon = ev.media === 'video' ? Video : Phone;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={ev.title} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: pressed ? colors.raised : 'transparent' })}>
      <EventCover cover={ev.cover} size={54} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} numberOfLines={1}>{ev.title}</AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}>
          <Icon size={14} color={live ? colors.success : colors.textSecondary} />
          <AppText variant="caption" color={live ? colors.success : colors.textSecondary} numberOfLines={1}>{live ? t('events.happeningNow') : eventWhen(ev.startsAt, ev.endsAt, now)}</AppText>
        </View>
        <AppText variant="caption" color={colors.textTertiary} numberOfLines={1}>
          {ev.isHost ? t('events.youHosting') : t('events.hostedBy', { name: ev.host?.name ?? t('events.someone') })}{ev.going === true && !ev.isHost ? ` · ${t('events.going')}` : ev.going === false ? ` · ${t('events.notGoing')}` : ''}
        </AppText>
      </View>
    </Pressable>
  );
}
