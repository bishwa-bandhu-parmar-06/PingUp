import React, { useState } from 'react';
import { TextInput, View, type TextInputProps } from 'react-native';
import { useFontScale } from '@/lib/fontScale';
import { groupDigits, indianDigits } from '@/lib/phone';
import { t } from '@/i18n';
import { colors, fonts, radii } from '@/theme';
import { AppText } from './AppText';

/** Mobile number with a fixed 🇮🇳 +91 (India only for now) — only the 10 digits can be typed. Pasting "+91 98765
 *  43210" or "098765…" keeps just the digits. `value` / `onChangeDigits` are the bare digits. */
export function PhoneField({ label, value, onChangeDigits, hint, outlined, ...rest }: Omit<TextInputProps, 'value' | 'onChangeText'> & {
  label?: string; value: string; onChangeDigits: (digits: string) => void; hint?: React.ReactNode; outlined?: boolean;
}) {
  const [focus, setFocus] = useState(false);
  const k = useFontScale();
  const border = outlined ? colors.accentText : focus ? colors.accentText : colors.border;
  return (
    <View>
      {label && !outlined ? <AppText variant="label" color={colors.textSecondary} style={{ marginBottom: 8 }}>{label}</AppText> : null}
      <View style={{ minHeight: outlined ? 60 : 52, borderRadius: outlined ? 14 : radii.input, borderWidth: outlined ? 2 : 1, borderColor: border, backgroundColor: outlined ? 'transparent' : colors.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16 }}>
        {label && outlined ? (
          <AppText variant="caption" style={{ position: 'absolute', top: -10, left: 12, paddingHorizontal: 6, backgroundColor: colors.bg, fontFamily: fonts.medium }}>{label}</AppText>
        ) : null}
        <View accessible accessibilityLabel={t('auth.countryCodeIndia')} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 12, marginRight: 12, borderRightWidth: 1, borderRightColor: colors.border, alignSelf: 'stretch' }}>
          <AppText style={{ fontSize: 17 }}>🇮🇳</AppText>
          <AppText style={{ fontSize: outlined ? 17 : 15, fontFamily: fonts.medium }}>+91</AppText>
        </View>
        <TextInput
          {...rest}
          value={groupDigits(value)}
          onChangeText={(t) => onChangeDigits(indianDigits(t))}
          onFocus={(e) => { setFocus(true); rest.onFocus?.(e); }}
          onBlur={(e) => { setFocus(false); rest.onBlur?.(e); }}
          keyboardType="number-pad"
          autoComplete="tel-national"
          textContentType="telephoneNumber"
          maxLength={16}
          placeholder={rest.placeholder ?? '98765 43210'}
          placeholderTextColor={colors.textTertiary}
          selectionColor={colors.accentText}
          accessibilityLabel={label ?? t('auth.mobileNumber')}
          style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: (outlined ? 17 : 15) * k, paddingVertical: 14, letterSpacing: 0.5 }}
        />
      </View>
      {hint}
    </View>
  );
}
