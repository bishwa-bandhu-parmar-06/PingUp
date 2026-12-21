import type { TextStyle } from 'react-native';

/** Font family names registered in src/app/_layout.tsx via @expo-google-fonts. */
export const fonts = {
  display: 'Montserrat_800ExtraBold',
  headingBold: 'Montserrat_700Bold',
  heading: 'Montserrat_600SemiBold',
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
} as const;

/** Text styles — names match the Typography table in the design system. */
export const type = {
  display: { fontFamily: fonts.display, fontSize: 40, lineHeight: 46, letterSpacing: -0.8 },
  h1: { fontFamily: fonts.headingBold, fontSize: 30, lineHeight: 36 },
  h2: { fontFamily: fonts.headingBold, fontSize: 22, lineHeight: 28 },
  title: { fontFamily: fonts.heading, fontSize: 19, lineHeight: 24 },
  bodyStrong: { fontFamily: fonts.semibold, fontSize: 15.5, lineHeight: 21 },
  body: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 21 },
  message: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 20.5 },
  label: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 18 },
  caption: { fontFamily: fonts.regular, fontSize: 12.5, lineHeight: 17 },
  overline: { fontFamily: fonts.semibold, fontSize: 12, lineHeight: 16, letterSpacing: 0.7, textTransform: 'uppercase' },
  micro: { fontFamily: fonts.bold, fontSize: 11, lineHeight: 14 },
} satisfies Record<string, TextStyle>;
export type TypeVariant = keyof typeof type;
