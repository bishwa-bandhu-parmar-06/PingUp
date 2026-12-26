import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { BarChart3, Check } from 'lucide-react-native';
import type { Poll } from '@/data/types';
import { getPerson } from '@/data/people';
import { BubbleInk } from '@/lib/bubbleTheme';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { useBubbleWidth } from './bubbleWidth';
import { BottomSheet } from './Sheets';
import { t } from '@/i18n';

/** Interactive poll (one answer, or several when it allows multiple answers). Tap an option to vote; tap again to retract. "View votes" lists who voted for what. */
export function PollCard({ poll, onVote, bubbleColor, onLongPress }: { poll: Poll; onVote: (optionId: string) => void; bubbleColor: string; onLongPress?: () => void }) {
  const width = useBubbleWidth(258);
  const [votesOpen, setVotesOpen] = useState(false);
  const total = poll.options.reduce((a, o) => a + o.votes, 0);
  const nameOf = (id: string) => (id === 'me' ? t('common.you') : getPerson(id).name);
  return (
    <View style={{ width }}>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{poll.question}</AppText>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, marginBottom: 6 }}>
        <BarChart3 size={13} color={colors.textSecondary} />
        <AppText variant="caption" color={colors.textSecondary}>{poll.multi ? t('bubble.pollSelectMany') : t('bubble.pollSelectOne')} · {t('bubble.votes', { count: total })}</AppText>
      </View>
      {poll.options.map((o) => {
        const mine = poll.multi ? o.voters.includes('me') : poll.myVote === o.id;
        return (
          <Pressable key={o.id} onPress={() => onVote(o.id)} onLongPress={onLongPress} delayLongPress={350} style={{ paddingVertical: 7 }} accessibilityRole={poll.multi ? 'checkbox' : 'radio'} accessibilityState={poll.multi ? { checked: mine } : { selected: mine }} accessibilityLabel={`${o.text}, ${t('bubble.votes', { count: o.votes })}`}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ width: 20, height: 20, borderRadius: poll.multi ? 5 : 10, borderWidth: 2, borderColor: mine ? colors.accentText : colors.control, backgroundColor: mine ? colors.accentText : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                {mine ? <Check size={12} color={colors.surface} strokeWidth={3.5} /> : null}
              </View>
              <AppText style={{ flex: 1, fontSize: 14 }}>{o.text}</AppText>
              <View style={{ flexDirection: 'row' }}>
                {o.voters.slice(0, 2).map((v, i) => (
                  <View key={v} style={{ marginLeft: i ? -6 : 0, borderRadius: 10, borderWidth: 1.5, borderColor: bubbleColor }}>
                    <Avatar id={v} size={17} />
                  </View>
                ))}
              </View>
              <AppText variant="caption" color={colors.textSecondary} style={{ minWidth: 16, textAlign: 'right' }}>{o.votes}</AppText>
            </View>
            {/* the track is a wash of the text colour, so it shows on dark and light bubbles alike */}
            <View style={{ marginLeft: 30, marginTop: 6, height: 5, borderRadius: 3, backgroundColor: colors.pressedStrong, overflow: 'hidden' }}>
              <View style={{ height: '100%', width: `${total ? (o.votes / total) * 100 : 0}%`, backgroundColor: colors.accentText, borderRadius: 3 }} />
            </View>
          </Pressable>
        );
      })}
      <Pressable
        onPress={() => setVotesOpen(true)}
        onLongPress={onLongPress}
        delayLongPress={350}
        accessibilityRole="button"
        accessibilityLabel={t('bubble.viewVotes')}
        style={({ pressed }) => ({ borderTopWidth: 1, borderTopColor: colors.pressedStrong, marginTop: 8, paddingTop: 8, paddingBottom: 2, alignItems: 'center', opacity: pressed ? 0.6 : 1 })}
      >
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} color={colors.accentText}>{t('bubble.viewVotes')}</AppText>
      </Pressable>
      {/* the sheet isn't on the bubble: it uses the app's own text colours */}
      <BubbleInk.Provider value={null}>
      <BottomSheet visible={votesOpen} onClose={() => setVotesOpen(false)} title={t('bubble.pollDetails')}>
        <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 12, gap: 14 }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }}>{poll.question}</AppText>
          {poll.options.map((o) => (
            <View key={o.id} style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <AppText style={{ flex: 1, fontFamily: fonts.medium, fontSize: 14.5 }}>{o.text}</AppText>
                <AppText variant="caption" color={colors.textSecondary}>{t('bubble.votes', { count: o.votes })}</AppText>
              </View>
              {o.voters.length ? o.voters.map((v) => (
                <View key={v} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <Avatar id={v} size={32} />
                  <AppText style={{ fontSize: 14.5 }}>{nameOf(v)}</AppText>
                </View>
              )) : <AppText variant="caption" color={colors.textSecondary}>{t('bubble.noVotes')}</AppText>}
            </View>
          ))}
        </ScrollView>
      </BottomSheet>
      </BubbleInk.Provider>
    </View>
  );
}
