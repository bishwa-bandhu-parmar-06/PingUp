import React from 'react';
import { Pressable, View } from 'react-native';
import { BarChart3, Check } from 'lucide-react-native';
import type { Poll } from '@/data/types';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { Avatar } from './Avatar';

/** Interactive single-choice poll. Tap an option to vote; tap again to retract. */
export function PollCard({ poll, onVote, bubbleColor }: { poll: Poll; onVote: (optionId: string) => void; bubbleColor: string }) {
  const total = poll.options.reduce((a, o) => a + o.votes, 0);
  return (
    <View style={{ width: 258 }}>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{poll.question}</AppText>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, marginBottom: 6 }}>
        <BarChart3 size={13} color={colors.textSecondary} />
        <AppText variant="caption" color={colors.textSecondary}>Select one · {total} votes</AppText>
      </View>
      {poll.options.map((o) => {
        const mine = poll.myVote === o.id;
        return (
          <Pressable key={o.id} onPress={() => onVote(o.id)} style={{ paddingVertical: 7 }} accessibilityRole="radio" accessibilityState={{ selected: mine }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: mine ? colors.accentText : '#6A6A76', backgroundColor: mine ? colors.accentText : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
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
              <AppText variant="caption" color={colors.textSecondary} style={{ width: 16, textAlign: 'right' }}>{o.votes}</AppText>
            </View>
            <View style={{ marginLeft: 30, marginTop: 6, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.1)', overflow: 'hidden' }}>
              <View style={{ height: '100%', width: `${total ? (o.votes / total) * 100 : 0}%`, backgroundColor: colors.accentText, borderRadius: 3 }} />
            </View>
          </Pressable>
        );
      })}
      <View style={{ borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.1)', marginTop: 8, paddingTop: 8, alignItems: 'center' }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} color={colors.accentText}>View votes</AppText>
      </View>
    </View>
  );
}
