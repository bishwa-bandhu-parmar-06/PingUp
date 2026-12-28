import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Pressable, View, useAnimatedValue } from 'react-native';
import { BarChart3, BellOff, Camera, Check, Heart, LogOut, MapPin, Mic, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, Pin, UserRound, Video as VideoIcon } from 'lucide-react-native';
import type { CallLog, Chat, Message } from '@/data/types';
import { getPerson, namesVersion } from '@/data/people';
import { sameRow } from '@/lib/bubbleMemo';
import { chatPreview, type ChatPreview } from '@/store/AppStore';
import { isUnread } from '@/store/reducer';
import { colors, fonts, rgba } from '@/theme';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { Badge } from './Badge';
import { TypingText } from './Feedback';
import { motionOff } from './Motion';
import { TickIcon } from './TickIcon';
import { t } from '@/i18n';

/** Selected-row tint: maroon over the background (text stays ≥ 7:1, secondary ≥ 5.6:1). */
const SELECTED_BG = 'rgba(139,30,63,0.24)';

/** Check badge that springs onto the avatar when the row is selected (native-driver scale). */
function SelectCheck({ on }: { on: boolean }) {
  const s = useAnimatedValue(on ? 1 : 0);
  useEffect(() => {
    if (motionOff()) { s.setValue(on ? 1 : 0); return; }
    Animated.spring(s, { toValue: on ? 1 : 0, useNativeDriver: true, speed: 22, bounciness: on ? 10 : 0 }).start();
  }, [on, s]);
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: 'absolute', right: -2, bottom: -2, width: 22, height: 22, borderRadius: 11,
        backgroundColor: colors.accent, borderWidth: 2, borderColor: colors.bg, alignItems: 'center', justifyContent: 'center',
        opacity: s, transform: [{ scale: s }],
      }}
    >
      <Check size={13} color={colors.white} strokeWidth={3.5} />
    </Animated.View>
  );
}

interface ChatListItemProps {
  chat: Chat;
  messages?: Message[];
  /** the chat's newest call, and when its calls were deleted from the call log (shown if newer than the last message) */
  lastCall?: CallLog;
  callsDeletedAt?: number;
  onPress: () => void;
  onLongPress?: () => void;
  /** tap on the profile photo (while selecting, the photo toggles the row like the rest of it) */
  onPhotoPress?: () => void;
  selected?: boolean;
  /** selection mode is on (changes the accessibility role/hint) */
  selecting?: boolean;
}

/** A chat row that redraws only when what it shows changes: the preview line, the online dot, a name, the chat
 *  itself or the selection. Its handlers are lasting functions that always call the newest ones. */
export function ChatListItem({ chat, messages, lastCall, callsDeletedAt, onPress, onLongPress, onPhotoPress, selected = false, selecting = false }: ChatListItemProps) {
  const latest = useRef({ onPress, onLongPress, onPhotoPress });
  useLayoutEffect(() => { latest.current = { onPress, onLongPress, onPhotoPress }; });
  const [lasting] = useState(() => ({
    onPress: () => latest.current.onPress(),
    onLongPress: () => latest.current.onLongPress?.(),
    onPhotoPress: () => latest.current.onPhotoPress?.(),
  }));
  return (
    <Row
      chat={chat}
      preview={chatPreview(chat, messages, lastCall, callsDeletedAt)}
      online={chat.type === 'direct' && !!getPerson(chat.avatarId).online}
      names={namesVersion()}
      selected={selected}
      selecting={selecting}
      onPress={lasting.onPress}
      onLongPress={onLongPress && lasting.onLongPress}
      onPhotoPress={onPhotoPress && lasting.onPhotoPress}
    />
  );
}

/** `names` only makes the row redraw when someone's name changes. */
type RowProps = Omit<ChatListItemProps, 'messages' | 'lastCall' | 'callsDeletedAt' | 'selected' | 'selecting'>
  & { preview: ChatPreview; online: boolean; names: number; selected: boolean; selecting: boolean };
const Row = memo(RowView, sameRow);

function RowView({ chat, preview: p, online, onPress, onLongPress, onPhotoPress, selected, selecting }: RowProps) {
  // nothing to show under the name (history not on this phone): the name sits in the middle of the row
  const emptyLine = !chat.typing && !chat.left && p.kind === 'text' && !p.text && !p.fromMe && !chat.unread && !chat.markedUnread && !chat.favorite && !chat.muted && !chat.pinned;
  const unread = isUnread(chat);
  const photoPress = selecting ? undefined : onPhotoPress;
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={320}
      android_ripple={{ color: rgba(colors.text, 0.06) }}
      accessibilityRole={selecting ? 'checkbox' : 'button'}
      accessibilityState={selecting ? { checked: selected } : undefined}
      accessibilityLabel={`${chat.title}${unread ? t('chat.rowUnread') : ''}${chat.muted ? t('chat.rowMuted') : ''}${chat.pinned ? t('chat.rowPinned') : ''}`}
      accessibilityHint={selecting ? t('chat.rowToggleHint') : t('chat.rowOpenHint')}
      // TalkBack can't reach a button inside a row, so the photo is also an action of the row
      accessibilityActions={photoPress ? [{ name: 'photo', label: t('chat.viewProfilePicture') }] : undefined}
      onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'photo') photoPress?.(); }}
      style={({ pressed }) => [
        { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 10 },
        selected ? { backgroundColor: SELECTED_BG } : pressed && { backgroundColor: rgba(colors.text, 0.03) },
      ]}
    >
      <Pressable accessibilityRole="button" onPress={photoPress ?? onPress} onLongPress={onLongPress} delayLongPress={320} hitSlop={6} accessible={false}>
        <Avatar id={chat.avatarId} size={52} online={!selected && online} />
        <SelectCheck on={selected} />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
          <AppText variant="bodyStrong" numberOfLines={1} style={{ flex: 1 }}>{chat.isSelf ? t('chat.selfTitle', { name: getPerson('me').name }) : chat.title}</AppText>
          <AppText variant="caption" color={unread && !chat.muted ? colors.accentText : colors.textSecondary} style={unread && !chat.muted ? { fontFamily: fonts.semibold } : undefined}>
            {p.time}
          </AppText>
        </View>
        {emptyLine ? null : (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 }}>
            {chat.typing && !chat.left ? (
              <TypingText variant="caption" style={{ fontSize: 13.5 }} />
            ) : (
              <>
                {chat.left ? <LogOut size={14} color={colors.textSecondary} /> : null}
                {p.fromMe ? <TickIcon status={p.status} /> : null}
                {p.kind === 'photo' ? <Camera size={15} color={colors.textSecondary} /> : null}
                {p.kind === 'video' ? <VideoIcon size={15} color={colors.textSecondary} /> : null}
                {p.kind === 'voice' ? <Mic size={15} color={colors.accentText} /> : null}
                {p.kind === 'poll' ? <BarChart3 size={15} color={colors.textSecondary} /> : null}
                {p.kind === 'contact' ? <UserRound size={15} color={colors.textSecondary} /> : null}
                {p.kind === 'location' ? <MapPin size={15} color={colors.textSecondary} /> : null}
                {p.kind === 'call' && p.call ? <CallIcon {...p.call} /> : null}
                {p.kind === 'callsDeleted' ? <PhoneOff size={15} color={colors.textSecondary} /> : null}
                <AppText variant="caption" color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 13.5, flexShrink: 1 }}>
                  {p.sender ? <AppText variant="caption" color={rgba(colors.text, 0.85)} style={{ fontSize: 13.5 }}>{p.sender}: </AppText> : null}
                  {p.fromMe && chat.type === 'direct' && !p.status ? t('chat.youPrefix') : ''}
                  {p.text || (chat.left ? t('chat.youLeft') : '')}
                </AppText>
              </>
            )}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {chat.favorite ? <Heart size={13} color={colors.textSecondary} fill={colors.textSecondary} /> : null}
            {chat.muted ? <BellOff size={15} color={colors.textSecondary} /> : null}
            {chat.pinned && !unread ? <Pin size={15} color={colors.textSecondary} /> : null}
            {chat.unread > 0 ? (
              <Badge count={chat.unread} muted={chat.muted} />
            ) : chat.markedUnread ? (
              // "marked as unread": WhatsApp shows a count-less dot
              <View accessibilityLabel={t('chat.markedUnread')} style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: chat.muted ? colors.borderStrong : colors.accent }} />
            ) : null}
          </View>
        </View>
        )}
      </View>
    </Pressable>
  );
}

/** The call line's icon: red when missed, arrows for who rang whom, a camera for video. */
function CallIcon({ missed, video, outgoing }: { missed: boolean; video: boolean; outgoing: boolean }) {
  const color = missed ? colors.danger : colors.textSecondary;
  if (video) return <VideoIcon size={15} color={color} />;
  const Icon = missed ? PhoneMissed : outgoing ? PhoneOutgoing : PhoneIncoming;
  return <Icon size={15} color={color} />;
}
