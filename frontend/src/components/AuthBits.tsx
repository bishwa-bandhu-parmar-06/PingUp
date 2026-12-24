import React from 'react';
import { Pressable, View } from 'react-native';
import { AppText } from '@/components/AppText';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

/** Splits translated text on {name} slots and puts the given nodes in them. */
export function fillParts(text: string, slots: Record<string, React.ReactNode>): React.ReactNode[] {
  return text.split(/(\{\w+\})/).map((part, i) => {
    const key = /^\{(\w+)\}$/.exec(part)?.[1];
    return key && key in slots ? <React.Fragment key={i}>{slots[key]}</React.Fragment> : part;
  });
}

/** Inline error line under a field or a form (announced by screen readers). */
export function FormError({ text }: { text?: string | null }) {
  if (!text) return null;
  return (
    <AppText variant="caption" color={colors.danger} style={{ marginTop: 6 }} accessibilityLiveRegion="polite" accessibilityRole="alert">
      {text}
    </AppText>
  );
}

/** "Didn't get it? Resend in 0:42" / "Resend code". */
export function ResendRow({ secondsLeft, busy, onResend }: { secondsLeft: number; busy?: boolean; onResend: () => void }) {
  const waiting = secondsLeft > 0;
  const mmss = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', marginTop: 18 }}>
      <AppText color={colors.textSecondary} style={{ fontSize: 14 }}>{t('auth.didntGetIt')}</AppText>
      <Pressable onPress={onResend} disabled={waiting || busy} hitSlop={8} accessibilityRole="button" accessibilityState={{ disabled: waiting || busy }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={waiting || busy ? colors.textTertiary : colors.accentText}>
          {waiting ? t('auth.resendIn', { time: mmss }) : t('auth.resendCode')}
        </AppText>
      </Pressable>
    </View>
  );
}

/** Small "Demo build" note shown when EXPO_PUBLIC_API_URL isn't set. */
export function DemoNote({ text }: { text: string }) {
  return <AppText variant="caption" color={colors.textTertiary} style={{ textAlign: 'center', marginTop: 10 }}>{text}</AppText>;
}
