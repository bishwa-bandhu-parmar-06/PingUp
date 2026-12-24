import React, { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import makeQr from 'qrcode-generator';
import { t } from '@/i18n';

/** All dark modules as one SVG path: cheap to render, crisp at any size. */
export function qrModules(value: string, level: 'L' | 'M' | 'Q' | 'H' = 'M', mode: 'Byte' | 'Alphanumeric' = 'Byte') {
  const qr = makeQr(0, level);
  qr.addData(value, mode);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  return { d, n };
}

/** A black-on-white QR code. With `center`, the code uses the highest error correction (H, ~30%) so a logo over the
 *  middle still scans. */
export function QrCode({ value, size, center, label = t('misc.qrCode'), mode = 'Byte', quiet = 1 }: {
  value: string; size: number; center?: React.ReactNode; label?: string;
  /** 'Alphanumeric' (upper-case A–Z 0–9 and a few symbols) gives a smaller, easier-to-scan code */
  mode?: 'Byte' | 'Alphanumeric';
  /** white border, in modules */
  quiet?: number;
}) {
  const { d, n } = useMemo(() => qrModules(value, center ? 'H' : 'M', mode), [value, center, mode]);
  return (
    <View style={{ width: size, height: size }} accessibilityLabel={label} accessibilityRole="image">
      <Svg width={size} height={size} viewBox={`${-quiet} ${-quiet} ${n + quiet * 2} ${n + quiet * 2}`}>
        <Rect x={-quiet} y={-quiet} width={n + quiet * 2} height={n + quiet * 2} fill="#FFFFFF" />
        <Path d={d} fill="#000000" />
      </Svg>
      {center ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
          <View style={{ padding: 4, borderRadius: 14, backgroundColor: '#FFFFFF' }}>{center}</View>
        </View>
      ) : null}
    </View>
  );
}
