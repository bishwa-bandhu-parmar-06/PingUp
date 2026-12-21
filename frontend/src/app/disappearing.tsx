import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useLocalSearchParams } from 'expo-router';
import { Info, Timer } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { useApp, type DisappearingTimer } from '@/store/AppStore';
import { secondsToDefault, TIMER_CHOICES, defaultToSeconds } from '@/lib/disappearing';
import { colors } from '@/theme';

const CHAT_TEXT = 'New messages sent in this chat will disappear after the selected duration. This setting does not affect messages sent before turning it on.';
const DEFAULT_TEXT = 'Start new chats with disappearing messages set to your timer. Existing chats aren’t affected.';

/**
 * Disappearing messages.
 *  - `/disappearing?chatId=…` (Contact info / Group info / chat menu): this chat's timer, kept in step on
 *    both sides; changing it posts "You turned on disappearing messages…" in the chat.
 *  - `/disappearing` (Settings › Privacy): the default timer for chats I start from now on.
 */
export default function Disappearing() {
  const { chatId } = useLocalSearchParams<{ chatId?: string }>();
  const { state, setDisappearing, setChatTimer, toast } = useApp();
  const chat = chatId ? state.chats.find((c) => c.id === chatId) : undefined;
  const [busy, setBusy] = useState(false);

  const perChat = !!chat;
  const current = perChat ? chat.disappearingSeconds ?? 0 : defaultToSeconds(state.disappearing);
  // groups where only admins edit settings: members see the timer but can't change it
  const locked = !!chat && chat.type === 'group' && !!chat.adminOnlyEdit && !(chat.adminIds ?? []).includes('me');
  const ended = !!chat?.left;

  const pick = async (seconds: number) => {
    if (busy || seconds === current) return;
    if (!chat) {
      const v: DisappearingTimer = secondsToDefault(seconds);
      setDisappearing(v);
      toast(seconds ? `Default timer set to ${TIMER_CHOICES.find((c) => c.seconds === seconds)?.label}` : 'Default timer off');
      return;
    }
    if (ended) return toast('You’re no longer in this group');
    if (locked) return toast('Only admins can change this');
    setBusy(true);
    await setChatTimer(chat.id, seconds);
    setBusy(false);
  };

  return (
    <Screen>
      <Header title={perChat ? 'Disappearing messages' : 'Default message timer'} />
      <ScrollView>
        <View style={{ alignItems: 'center', paddingHorizontal: 32, paddingTop: 28 }}>
          <LinearGradient colors={['rgba(139,30,63,0.5)', 'rgba(139,30,63,0.06)']} style={{ width: 112, height: 112, borderRadius: 56, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 80, height: 80, borderRadius: 40, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
              <Timer size={40} color="#fff" strokeWidth={1.8} />
            </View>
          </LinearGradient>
          <AppText variant="h2" style={{ marginTop: 22, fontSize: 21, textAlign: 'center' }}>{perChat ? 'Disappearing messages' : 'Make messages disappear'}</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 8, textAlign: 'center', fontSize: 14, lineHeight: 21 }}>
            {perChat ? CHAT_TEXT : DEFAULT_TEXT}
          </AppText>
        </View>
        <SectionLabel>{perChat ? 'Message timer' : 'Default message timer'}</SectionLabel>
        <Card>
          {TIMER_CHOICES.map((o) => (
            <RadioRow
              key={o.seconds}
              label={o.label}
              selected={current === o.seconds}
              onPress={() => void pick(o.seconds)}
            />
          ))}
        </Card>
        {locked ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, marginTop: 12 }}>
            Only admins can change this group’s settings.
          </AppText>
        ) : null}
        <View style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 24, marginTop: 16 }}>
          <Info size={14} color={colors.textSecondary} style={{ marginTop: 2 }} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            Messages disappear from every phone in the chat, starred ones too. Anyone in the chat can still screenshot, copy or forward them before they disappear, and backups never include messages that have disappeared.
          </AppText>
        </View>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
