import React, { useMemo, useState } from 'react';
import { Pressable, Share, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { Delete, Phone, UserPlus, Video } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { withSystemUi } from '@/lib/appLock';
import { Avatar } from '@/components/Avatar';
import { Header } from '@/components/Header';
import { Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { startCall } from '@/lib/calls';
import { digitsOf, numberLookupTarget } from '@/lib/contactSearch';
import { inviteText } from '@/lib/contactSync';
import { nav } from '@/lib/nav';
import { normalizeE164, prettyE164 } from '@/lib/phone';
import { useContacts } from '@/lib/useContacts';
import { useNumberLookup } from '@/lib/useNumberLookup';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

const DISPLAY_H = 64;
const KEYS: [string, string][] = [
  ['1', ''], ['2', 'ABC'], ['3', 'DEF'], ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'],
  ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'], ['*', ''], ['0', '+'], ['#', ''],
];

/** Calls → Keypad / "Call a number": dial a number, see if it's on PingUp, then voice or video call. */
export default function Keypad() {
  const { state, toast } = useApp();
  const insets = useSafeAreaInsets();
  const { book } = useContacts();
  const [num, setNum] = useState('');
  const e164 = useMemo(() => (digitsOf(num).length >= 8 ? normalizeE164(num) : undefined), [num]);
  const inBook = e164 ? book?.onPingUp.find((r) => r.number === e164) : undefined;
  const lookup = useNumberLookup(useMemo(() => numberLookupTarget(num, book), [num, book]));
  const userId = inBook?.user.id ?? (lookup?.state === 'found' ? lookup.userId : undefined);
  /** my own number: PingUp can't call me */
  const isSelf = lookup?.state === 'self';
  const notOnPingUp = !userId && !isSelf && (lookup?.state === 'invite' || (!!e164 && !!book?.invite.some((r) => r.number === e164)));

  /** big while short, smaller as it grows (adjustsFontSizeToFit handles the rest) */
  const size = num.length > 16 ? 26 : num.length > 12 ? 30 : 36;
  const press = (k: string) => {
    void Haptics.selectionAsync().catch(() => {});
    setNum((n) => (n.length >= 20 ? n : n + k));
  };
  const call = (media: 'voice' | 'video') => {
    if (isSelf) return toast(t('calls.thatsOwnNumber'));
    if (!userId) return toast(e164 ? (notOnPingUp ? t('calls.numberNotOn') : t('calls.checkingNumber')) : t('calls.enterFull'));
    if (state.blocked.includes(userId)) return toast(t('calls.unblockContact'));
    router.back();
    startCall(userId, media);
  };

  return (
    <Screen>
      <Header title={t('calls.callNumber')} back />
      <View style={{ flex: 1, minHeight: 150, alignItems: 'stretch', justifyContent: 'flex-end', paddingHorizontal: 24 }}>
        {/* the number: its own line height (so tall digits aren't clipped), shrinks to fit long numbers */}
        <View style={{ height: DISPLAY_H, justifyContent: 'center' }} accessibilityLiveRegion="polite" accessibilityLabel={num ? t('calls.numberA11y', { digits: num.split('').join(' ') }) : t('calls.noNumber')}>
          {num ? (
            <AppText
              style={{ fontFamily: fonts.medium, fontSize: size, lineHeight: Math.round(size * 1.3), letterSpacing: 1, textAlign: 'center', includeFontPadding: false, textAlignVertical: 'center' }}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.5}
            >
              {num}
            </AppText>
          ) : (
            <AppText style={{ fontSize: 18, lineHeight: 24, textAlign: 'center' }} color={colors.textTertiary}>{t('calls.enterNumber')}</AppText>
          )}
        </View>
        <View style={{ minHeight: 76, alignItems: 'center', justifyContent: 'center', paddingVertical: 8 }}>
          {userId ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Avatar id={userId} size={40} />
              <View>
                <AppText style={{ fontFamily: fonts.semibold }}>{inBook?.contactName ?? getPerson(userId).name}</AppText>
                <AppText variant="caption" color={colors.textSecondary}>{t('calls.onPingUpNum', { number: prettyE164(e164 ?? '') })}</AppText>
              </View>
            </View>
          ) : isSelf ? (
            <AppText variant="caption" color={colors.textSecondary}>{t('calls.yourNumber')}</AppText>
          ) : lookup?.state === 'searching' ? (
            <AppText variant="caption" color={colors.textSecondary}>{t('calls.checking', { number: prettyE164(lookup.number) })}</AppText>
          ) : notOnPingUp ? (
            <View style={{ alignItems: 'center', gap: 6 }}>
              <AppText variant="caption" color={colors.textSecondary}>{t('calls.numberNotOn')}</AppText>
              <Pressable onPress={() => void withSystemUi(() => Share.share({ message: inviteText('') })).catch(() => {})} accessibilityRole="button">
                <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{t('calls.invite')}</AppText>
              </Pressable>
            </View>
          ) : lookup?.state === 'error' ? (
            <AppText variant="caption" color={colors.danger}>{lookup.message}</AppText>
          ) : e164 ? (
            <Pressable onPress={() => nav.push({ pathname: '/new-contact', params: { phone: e164 } })} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <UserPlus size={16} color={colors.accentText} />
              <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{t('calls.addContacts')}</AppText>
            </Pressable>
          ) : (
            <AppText variant="caption" color={colors.textTertiary}>{t('calls.includeCode')}</AppText>
          )}
        </View>
      </View>

      <View style={{ paddingHorizontal: 32, paddingBottom: insets.bottom + 20, gap: 10 }}>
        {[0, 3, 6, 9].map((row) => (
          <View key={row} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            {KEYS.slice(row, row + 3).map(([d, letters]) => (
              <Pressable
                key={d}
                onPress={() => press(d)}
                onLongPress={d === '0' ? () => press('+') : undefined}
                accessibilityRole="button"
                accessibilityLabel={d}
                style={({ pressed }) => ({ width: 76, height: 66, borderRadius: 33, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.raised : 'transparent' })}
              >
                <AppText style={{ fontFamily: fonts.medium, fontSize: 28 }}>{d}</AppText>
                {letters ? <AppText variant="micro" color={colors.textSecondary}>{letters}</AppText> : null}
              </Pressable>
            ))}
          </View>
        ))}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
          <Pressable onPress={() => call('video')} accessibilityRole="button" accessibilityLabel={t('calls.videoCall')} style={{ width: 76, height: 60, alignItems: 'center', justifyContent: 'center' }}>
            <Video size={26} color={userId ? colors.text : colors.textTertiary} />
          </Pressable>
          <Pressable onPress={() => call('voice')} accessibilityRole="button" accessibilityLabel={t('calls.voiceCall')} style={{ width: 68, height: 68, borderRadius: 34, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center', opacity: userId ? 1 : 0.6 }}>
            <Phone size={28} color={colors.white} />
          </Pressable>
          <Pressable
            onPress={() => setNum((n) => n.slice(0, -1))}
            onLongPress={() => setNum('')}
            disabled={!num}
            accessibilityRole="button"
            accessibilityLabel={t('common.delete')}
            style={{ width: 76, height: 60, alignItems: 'center', justifyContent: 'center', opacity: num ? 1 : 0.3 }}
          >
            <Delete size={26} color={colors.text} />
          </Pressable>
        </View>
      </View>
    </Screen>
  );
}
