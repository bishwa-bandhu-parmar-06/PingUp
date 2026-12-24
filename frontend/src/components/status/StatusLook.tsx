import React from 'react';
import { StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { AppText } from '@/components/AppText';
import { statusTextStyle } from '@/components/screenLogic';
import { statusFontStyle, type StatusTextStyle } from '@/lib/statusStyle';

/** A text status's background: its gradient, or the solid colour. */
export function StatusBackdrop({ background, style, opacity }: { background?: string; style?: StatusTextStyle; opacity?: number }) {
  const g = style?.gradient;
  const box: StyleProp<ViewStyle> = [StyleSheet.absoluteFill, opacity !== undefined ? { opacity } : null];
  if (g) return <LinearGradient pointerEvents="none" colors={g} start={{ x: 0.1, y: 0 }} end={{ x: 0.9, y: 1 }} style={box} />;
  return background ? <View pointerEvents="none" style={[box, { backgroundColor: background }]} /> : null;
}

/** The words of a text status, drawn exactly as chosen (font, alignment, size by length). */
export function StatusWords({ text, font, style, extra }: { text: string; font?: string; style?: StatusTextStyle; extra?: StyleProp<TextStyle> }) {
  return (
    <AppText variant="h1" color="#fff" style={[{ textAlign: style?.align ?? 'center' }, statusFontStyle(font), statusTextStyle(text), extra]}>{text}</AppText>
  );
}
