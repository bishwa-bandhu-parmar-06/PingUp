import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useScreenParams } from '@/lib/settingsPane';
import { Info, Timer } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { useApp, type DisappearingTimer } from '@/store/AppStore';
import { secondsToDefault, TIMER_CHOICES, defaultToSeconds } from '@/lib/disappearing';
import { colors } from '@/theme';
import { t } from '@/i18n';

/** TIMER_CHOICES labels in the app language. */
const timerChoiceLabel = (seconds: number) =>
  seconds >= 86_400 * 2 ? t('privacy.timerDays', { count: seconds / 86_400 }) : seconds ? t('privacy.timerHours', { count: seconds / 3600 }) : t('common.off');

/** Disappearing messages. */
export default function Disappearing() {
  const { chatId } = useScreenParams<{ chatId?: string }>();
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
      toast(seconds ? t('privacy.defaultTimerSet', { timer: timerChoiceLabel(seconds) }) : t('privacy.defaultTimerOff'));
      return;
    }
    if (ended) return toast(t('privacy.noLongerInGroup'));
    if (locked) return toast(t('privacy.onlyAdmins'));
    setBusy(true);
    await setChatTimer(chat.id, seconds);
    setBusy(false);
  };

  return (
    <Screen>
      <Header title={perChat ? t('privacy.disappearing') : t('privacy.defaultTimer')} />
      <ScrollView>
        <View style={{ alignItems: 'center', paddingHorizontal: 32, paddingTop: 28 }}>
          <LinearGradient colors={['rgba(139,30,63,0.5)', 'rgba(139,30,63,0.06)']} style={{ width: 112, height: 112, borderRadius: 56, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: 80, height: 80, borderRadius: 40, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
              <Timer size={40} color="#fff" strokeWidth={1.8} />
            </View>
          </LinearGradient>
          <AppText variant="h2" style={{ marginTop: 22, fontSize: 21, textAlign: 'center' }}>{perChat ? t('privacy.disappearing') : t('privacy.makeDisappear')}</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 8, textAlign: 'center', fontSize: 14, lineHeight: 21 }}>
            {perChat ? t('privacy.chatTimerText') : t('privacy.defaultTimerText')}
          </AppText>
        </View>
        <SectionLabel>{perChat ? t('privacy.messageTimer') : t('privacy.defaultTimer')}</SectionLabel>
        <Card>
          {TIMER_CHOICES.map((o) => (
            <RadioRow
              key={o.seconds}
              label={timerChoiceLabel(o.seconds)}
              selected={current === o.seconds}
              onPress={() => void pick(o.seconds)}
            />
          ))}
        </Card>
        {locked ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, marginTop: 12 }}>
            {t('privacy.onlyAdminsGroup')}
          </AppText>
        ) : null}
        <View style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 24, marginTop: 16 }}>
          <Info size={14} color={colors.textSecondary} style={{ marginTop: 2 }} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            {t('privacy.disappearNote')}
          </AppText>
        </View>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
