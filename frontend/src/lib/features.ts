import { NativeModules, Platform } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';

/**
 * Native capability flags. Expo Go only bundles Expo's own modules, so live audio/video (react-native-
 * webrtc), screen share (Android MediaProjection) and concurrent call recording need a development
 * build (`npx expo run:android` or `eas build --profile development`). Everything checks these first
 * and shows a friendly notice instead of crashing.
 */
export const isExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

/** react-native-webrtc's native module is linked into this binary */
export const rtcAvailable = !isExpoGo && !!NativeModules.WebRTCModule;

/** screen share = WebRTC + Android MediaProjection (iOS needs a Broadcast Upload Extension — not set up) */
export const screenShareSupported = rtcAvailable && Platform.OS === 'android';

export const DEV_BUILD_NOTICE = 'This needs the PingUp development build — it isn’t available in Expo Go.';
