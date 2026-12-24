import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Image, Modal, Pressable, StyleSheet, Text, View, useAnimatedValue, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Info, MessageCircle, Phone, Video, type LucideIcon } from 'lucide-react-native';
import { firstName, getPerson, initialsOf } from '@/data/people';
import type { Chat, ChatId } from '@/data/types';
import { startCall } from '@/lib/calls';
import { nav } from '@/lib/nav';
import { callBlockedReason, peekActions, peekLayout, type PeekAction } from '@/lib/profilePeek';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { IconButton } from './IconButton';
import { motionOff } from './Motion';
import { LightStatusBar } from './Screen';
import { t, type TKey } from '@/i18n';

const ACTIONS_H = 56;
const ACTIONS: Record<PeekAction, { icon: LucideIcon; label: TKey }> = {
  message: { icon: MessageCircle, label: 'common.message' },
  voice: { icon: Phone, label: 'contacts.voiceCall' },
  video: { icon: Video, label: 'contacts.videoCall' },
  info: { icon: Info, label: 'common.info' },
};

/** The photo as a square; initials (or the group's emoji) when there's none or it can't load. */
function SquarePhoto({ id, size, url }: { id: string; size: number; url?: string | null }) {
  const p = getPerson(id);
  const [broken, setBroken] = useState<string | null>(null);
  const photo = url && /^(https?|file):/.test(url) && broken !== url ? url : null;
  return (
    <LinearGradient colors={p.gradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Text allowFontScaling={false} style={{ color: colors.white, fontFamily: fonts.semibold, fontSize: size * 0.34 }}>{p.emoji ?? initialsOf(p)}</Text>
      {photo ? (
        <Image source={{ uri: photo }} onError={() => setBroken(photo)} resizeMode="cover" style={{ position: 'absolute', width: size, height: size }} accessibilityIgnoresInvertColors />
      ) : null}
    </LinearGradient>
  );
}

function ProfilePeek({ chat, onClose }: { chat: Chat; onClose: () => void }) {
  const { state, toast } = useApp();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [full, setFull] = useState(false);
  const closing = useRef(false);
  const shown = useAnimatedValue(0);
  const grow = useAnimatedValue(0);
  const at = peekLayout(width, height, ACTIONS_H);

  const personId = chat.isSelf ? 'me' : chat.avatarId;
  const name = chat.isSelf ? t('contacts.nameYou', { name: state.profile.name }) : chat.title;
  const url = chat.isSelf ? state.profile.avatarUrl ?? getPerson('me').avatarUrl : getPerson(personId).avatarUrl;

  useEffect(() => {
    Animated.timing(shown, { toValue: 1, duration: motionOff() ? 0 : 180, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [shown]);

  const close = () => {
    if (closing.current) return;
    closing.current = true;
    Animated.timing(shown, { toValue: 0, duration: motionOff() ? 0 : 130, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(onClose);
  };
  const expand = () => {
    if (closing.current) return;
    setFull(true);
    Animated.timing(grow, { toValue: 1, duration: motionOff() ? 0 : 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  };
  const run = (a: PeekAction) => {
    if (closing.current) return;
    closing.current = true;
    // the popup is its own window: take it away at once so it never covers the next screen or a toast
    onClose();
    if (a === 'message') return nav.push({ pathname: '/chat/[id]', params: { id: chat.id } });
    if (a === 'info') return nav.push({ pathname: chat.type === 'group' ? '/group-info/[id]' : '/contact-info/[id]', params: { id: chat.id } });
    const why = callBlockedReason(chat, state.blocked, firstName(personId));
    if (why) return toast(why);
    startCall(personId, a);
  };

  const small = Animated.multiply(shown, grow.interpolate({ inputRange: [0, 0.5], outputRange: [1, 0], extrapolate: 'clamp' }));
  const pop = shown.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] });

  return (
    <Modal visible transparent animationType="none" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
      {full ? <LightStatusBar /> : null}
      <View style={{ flex: 1 }} accessibilityViewIsModal>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.6)', opacity: shown }]}>
          <Pressable accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={close} disabled={full} accessibilityLabel={t('common.close')} />
        </Animated.View>
        <Animated.View pointerEvents={full ? 'auto' : 'none'} style={[StyleSheet.absoluteFill, { backgroundColor: '#000', opacity: Animated.multiply(shown, grow) }]} />

        {/* message · call · video · info, under the small photo */}
        <Animated.View
          pointerEvents={full ? 'none' : 'auto'}
          importantForAccessibility={full ? 'no-hide-descendants' : 'auto'}
          style={{
            position: 'absolute', left: at.left, top: at.top + at.small, width: at.small, height: ACTIONS_H,
            flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', backgroundColor: colors.raised, opacity: small,
          }}
        >
          {peekActions(chat).map((a) => (
            <IconButton key={a} icon={ACTIONS[a].icon} label={`${t(ACTIONS[a].label)}, ${name}`} color={colors.accentText} size={24} box={48} onPress={() => run(a)} />
          ))}
        </Animated.View>

        <Animated.View
          style={{
            position: 'absolute', left: (width - at.big) / 2, top: (height - at.big) / 2, width: at.big, height: at.big, opacity: shown,
            transform: [
              { translateY: grow.interpolate({ inputRange: [0, 1], outputRange: [at.shift, 0] }) },
              { scale: Animated.multiply(pop, grow.interpolate({ inputRange: [0, 1], outputRange: [at.scale, 1] })) },
            ],
          }}
        >
          <Pressable onPress={expand} disabled={full} accessibilityRole="imagebutton" accessibilityLabel={t('contacts.namePicture', { name })} accessibilityHint={full ? undefined : t('contacts.opensFull')}>
            <SquarePhoto id={personId} size={at.big} url={url} />
          </Pressable>
        </Animated.View>

        <Animated.View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          style={{ position: 'absolute', left: at.left, top: at.top, width: at.small, paddingHorizontal: 14, paddingVertical: 9, backgroundColor: 'rgba(0,0,0,0.4)', opacity: small }}
        >
          <AppText numberOfLines={1} color="#fff" style={{ fontFamily: fonts.medium, fontSize: 17 }}>{name}</AppText>
        </Animated.View>

        {/* full screen: just the back arrow and the name */}
        {full ? (
          <Animated.View style={{ position: 'absolute', left: 0, right: 0, top: insets.top, height: 58, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', gap: 6, opacity: Animated.multiply(shown, grow) }}>
            <IconButton icon={ArrowLeft} label={t('common.back')} color="#fff" onPress={close} />
            <AppText numberOfLines={1} color="#fff" style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 18 }}>{name}</AppText>
          </Animated.View>
        ) : null}
      </View>
    </Modal>
  );
}

/** Tap a chat's photo → small photo with quick actions → tap again → full screen. Render `peek` in the screen. */
export function useProfilePeek() {
  const { state } = useApp();
  const [id, setId] = useState<ChatId | null>(null);
  const chat = id ? state.chats.find((c) => c.id === id) : undefined;
  return { openPeek: setId, peek: chat ? <ProfilePeek key={chat.id} chat={chat} onClose={() => setId(null)} /> : null };
}
