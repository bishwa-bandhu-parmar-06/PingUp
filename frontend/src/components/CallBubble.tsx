import React from 'react';
import { Pressable, View } from 'react-native';
import { ArrowDownLeft, ArrowUpRight, PhoneIncoming, PhoneMissed, PhoneOutgoing, Video } from 'lucide-react-native';
import type { Message } from '@/data/types';
import { callEventText } from '@/lib/callEvents';
import { formatTime } from '@/store/AppStore';
import { colors, fonts, radii, rgba } from '@/theme';
import { AppText } from './AppText';
import { BubbleInkProvider, useBubbleInk, useBubbles } from '@/lib/bubbleTheme';
import { t } from '@/i18n';

/** soft red behind a missed call's icon (the danger token at ~16 %) */
const missedTint = () => `${colors.danger}29`;

function CallIcon({ media, outgoing, missed }: { media: 'voice' | 'video'; outgoing: boolean; missed: boolean }) {
  const text = useBubbleInk()?.text ?? colors.text;
  const tint = missed ? colors.danger : text;
  const Arrow = outgoing ? ArrowUpRight : ArrowDownLeft;
  return (
    <View style={{ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: missed ? missedTint() : rgba(text, 0.09) }}>
      {media === 'video' ? (
        <View>
          <Video size={21} color={tint} />
          {/* direction arrow on the camera, like WhatsApp's video call icons */}
          <View style={{ position: 'absolute', left: 3, top: 5 }}><Arrow size={11} color={tint} strokeWidth={3} /></View>
        </View>
      ) : missed ? (
        <PhoneMissed size={20} color={tint} />
      ) : outgoing ? (
        <PhoneOutgoing size={20} color={tint} />
      ) : (
        <PhoneIncoming size={20} color={tint} />
      )}
    </View>
  );
}

/** A call in the chat (WhatsApp): icon, "Missed video call" / "Voice call", "Tap to call back" or the duration, and
 *  the time. Tapping it calls back with the same kind of call. */
export function CallBubble({ m, onCall, first }: { m: Message; onCall: (personId: string, media: 'voice' | 'video') => void; first: boolean }) {
  const c = m.call;
  const bubbles = useBubbles();
  if (!c) return null;
  const { title, subtitle, missed } = callEventText(c);
  const mine = c.outgoing;
  const bg = mine ? bubbles.sent : bubbles.recv;
  return (
    <BubbleInkProvider value={mine ? { text: bubbles.sentText, secondary: bubbles.sentMeta, accent: bubbles.sentAccent } : { text: bubbles.recvText, secondary: bubbles.recvMeta, accent: bubbles.recvAccent }}>
    <View style={{ flexDirection: 'row', justifyContent: mine ? 'flex-end' : 'flex-start', marginTop: first ? 8 : 2 }}>
      <Pressable
        onPress={() => onCall(c.callbackId, c.media)}
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${subtitle}, ${formatTime(m.createdAt)}`}
        accessibilityHint={c.media === 'video' ? t('bubble.startsVideoCall') : t('bubble.startsVoiceCall')}
        style={({ pressed }) => ({
          flexDirection: 'row', alignItems: 'center', gap: 12, minWidth: 210, maxWidth: '82%',
          paddingLeft: 10, paddingRight: 10, paddingVertical: 9, borderRadius: radii.bubble,
          borderTopLeftRadius: !mine && first ? radii.tail : radii.bubble,
          borderTopRightRadius: mine && first ? radii.tail : radii.bubble,
          backgroundColor: bg, opacity: pressed ? 0.8 : 1,
        })}
      >
        <CallIcon media={c.media} outgoing={mine} missed={missed} />
        <View style={{ flexShrink: 1 }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} numberOfLines={1}>{title}</AppText>
          <AppText style={{ fontSize: 14 }} color={colors.textSecondary} numberOfLines={1}>{subtitle}</AppText>
        </View>
        <AppText style={{ fontSize: 11, alignSelf: 'flex-end', marginLeft: 'auto', paddingLeft: 6, marginBottom: -2 }} color={colors.textSecondary}>{formatTime(m.createdAt)}</AppText>
      </Pressable>
    </View>
    </BubbleInkProvider>
  );
}
