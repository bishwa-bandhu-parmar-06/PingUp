import React, { useContext } from 'react';
import { StyleSheet, Text, type TextProps } from 'react-native';
import { BubbleInk } from '@/lib/bubbleTheme';
import { scaleFont, useFontScale } from '@/lib/fontScale';
import { fitLineHeight } from '@/lib/fontScaleCore';
import { colors, type, type TypeVariant } from '@/theme';

export interface AppTextProps extends TextProps {
  variant?: TypeVariant;
  color?: string;
  /** keep this exact size whatever the Font size setting (previews, badges that must fit a shape) */
  fixed?: boolean;
}

/** Text with PingUp type styles baked in. Never set fontWeight — the family carries the weight. Follows Settings ›
 *  Chat settings › Font size everywhere in the app. */
/** Cap on the phone's own font-size setting. It multiplies with the in-app Font size (up to 1.2), and bars, chips
 *  and pills have fixed-ish heights: 1.3 × 1.2 still reads large without clipping them. */
export const MAX_OS_FONT_SCALE = 1.3;

export function AppText({ variant = 'body', color: given, style, fixed, maxFontSizeMultiplier = MAX_OS_FONT_SCALE, ...rest }: AppTextProps) {
  const k = useFontScale();
  // inside a chat bubble the theme tokens become that bubble's own readable colours (chat bubble themes)
  const ink = useContext(BubbleInk);
  let color = given ?? colors.text;
  if (ink) {
    if (given === undefined || given === colors.text) color = ink.text;
    else if (given === colors.textSecondary || given === colors.textTertiary) color = ink.secondary;
    else if (given === colors.accentText) color = ink.accent;
  }
  const own = StyleSheet.flatten(style);
  // bigger text needs a taller line; a line height the caller chose is kept as it is
  const fit = own?.fontSize && own.lineHeight === undefined ? { lineHeight: fitLineHeight(own.fontSize, type[variant].lineHeight) } : null;
  const flat = StyleSheet.flatten([type[variant], { color }, own, fit]);
  return <Text maxFontSizeMultiplier={maxFontSizeMultiplier} {...rest} style={fixed || rest.allowFontScaling === false ? flat : scaleFont(flat, k)} />;
}
