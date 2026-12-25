import type { StyleProp, ViewStyle } from 'react-native';
import { rtcAvailable } from '@/lib/features';

type RTCViewType = typeof import('react-native-webrtc').RTCView;
let RTCViewImpl: RTCViewType | null = null;
/** Live video surface (development build); `null` in Expo Go so callers keep their illustration.
 *  `overlay`: drawn over another video (Android puts two surfaces in any order otherwise). */
export function RtcVideo({ url, mirror, style, fit = 'cover', overlay }: { url: string | null; mirror?: boolean; style?: StyleProp<ViewStyle>; fit?: 'cover' | 'contain'; overlay?: boolean }) {
  if (!url || !rtcAvailable) return null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  RTCViewImpl ??= (require('react-native-webrtc') as typeof import('react-native-webrtc')).RTCView;
  const V = RTCViewImpl;
  return <V streamURL={url} mirror={mirror} objectFit={fit} style={style as never} zOrder={overlay ? 1 : 0} />;
}
