import React, { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, View, useAnimatedValue } from 'react-native';
import * as Haptics from 'expo-haptics';
import { Delete } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { PIN_LENGTH } from '@/lib/appLockCore';
import { colors, fonts } from '@/theme';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'] as const;

/**
 * 4 masked dots and an on-screen numeric keypad (no system keyboard, no biometrics).
 * When the 4th digit is entered `onComplete` runs; resolving `false` shakes the dots and clears them.
 * The digits live only in this component's state and are never logged.
 */
export function PinPad({ title, message, error, disabled, onComplete, resetKey }: {
  title: string;
  /** the line under the title (hint, countdown…) */
  message?: string;
  /** shown in the danger colour instead of `message` */
  error?: string;
  /** cooldown: keys do nothing */
  disabled?: boolean;
  onComplete: (pin: string) => Promise<boolean> | boolean;
  /** change it to clear the dots (e.g. next step of a flow) */
  resetKey?: string | number;
}) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const shake = useAnimatedValue(0);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  // a new step of a flow starts with empty dots
  const [shownKey, setShownKey] = useState(resetKey);
  if (shownKey !== resetKey) { setShownKey(resetKey); setPin(''); }

  const wrong = () => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    Animated.sequence([10, -10, 7, -7, 3, 0].map((v) => Animated.timing(shake, { toValue: v, duration: 55, useNativeDriver: true })))
      .start(() => { if (mounted.current) setPin(''); });
  };

  const press = async (k: (typeof KEYS)[number]) => {
    if (busy || disabled || !k) return;
    if (k === 'del') { setPin((p) => p.slice(0, -1)); return; }
    if (pin.length >= PIN_LENGTH) return;
    Haptics.selectionAsync().catch(() => {});
    const next = pin + k;
    setPin(next);
    if (next.length < PIN_LENGTH) return;
    setBusy(true);
    try {
      const ok = await onComplete(next);
      if (!mounted.current) return;
      if (ok) setPin(''); else wrong();
    } catch {
      if (mounted.current) wrong();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const line = error || message;
  return (
    <View style={{ alignItems: 'center', width: '100%' }}>
      <AppText variant="h2" style={{ textAlign: 'center' }}>{title}</AppText>
      <AppText
        style={{ marginTop: 8, fontSize: 13.5, textAlign: 'center', minHeight: 20 }}
        color={error ? colors.danger : colors.textSecondary}
        accessibilityLiveRegion="polite"
      >
        {line ?? ' '}
      </AppText>
      <Animated.View
        style={{ flexDirection: 'row', gap: 20, marginTop: 26, transform: [{ translateX: shake }] }}
        accessibilityLabel={`${pin.length} of ${PIN_LENGTH} digits entered`}
      >
        {Array.from({ length: PIN_LENGTH }, (_, i) => {
          const filled = i < pin.length;
          const c = colors.text;
          return <View key={i} style={{ width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: filled ? c : colors.borderStrong, backgroundColor: filled ? c : 'transparent' }} />;
        })}
      </Animated.View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', width: '100%', maxWidth: 320, marginTop: 40, rowGap: 10, opacity: disabled ? 0.4 : 1 }}>
        {KEYS.map((k, i) => (
          <View key={k || `blank${i}`} style={{ width: '33.33%', alignItems: 'center' }}>
            {k ? (
              <Pressable
                onPress={() => void press(k)}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityState={{ disabled: !!disabled }}
                accessibilityLabel={k === 'del' ? 'Delete digit' : k}
                style={({ pressed }) => ({ width: 72, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed && !disabled ? colors.raised : 'transparent' })}
              >
                {k === 'del' ? <Delete size={24} color={colors.textSecondary} /> : (
                  <AppText style={{ fontFamily: fonts.heading, fontSize: 26, lineHeight: 32 }}>{k}</AppText>
                )}
              </Pressable>
            ) : <View style={{ width: 72, height: 64 }} />}
          </View>
        ))}
      </View>
    </View>
  );
}
