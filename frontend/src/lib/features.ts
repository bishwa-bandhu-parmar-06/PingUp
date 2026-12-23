import { NativeModules, Platform } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';

/** Native capability flags. */
export const isExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

/** react-native-webrtc's native module is linked into this binary */
export const rtcAvailable = !isExpoGo && !!NativeModules.WebRTCModule;

/** screen share = WebRTC + Android MediaProjection (iOS needs a Broadcast Upload Extension — not set up) */
export const screenShareSupported = rtcAvailable && Platform.OS === 'android';

export const DEV_BUILD_NOTICE = 'This needs the PingUp development build — it isn’t available in Expo Go.';
