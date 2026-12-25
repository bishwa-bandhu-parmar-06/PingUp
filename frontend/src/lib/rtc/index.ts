import { useSyncExternalStore } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { log } from '@/lib/storage/expo';
import { createCallPair } from './callPair';
import { createCallEngine, type EngineState } from './engine';
import { setScreenNative, type ScreenNative } from './screenCapture';

setScreenNative(requireOptionalNativeModule<ScreenNative>('PingUpScreen'));

/** The app's call media engine (inert in Expo Go — `available` is false there): the active 1-to-1 call, with a
 *  second engine for a call on hold (call waiting). */
export const callEngine = createCallPair(() => createCallEngine({ log }));

export function useCallEngine(): EngineState {
  return useSyncExternalStore(callEngine.subscribe, callEngine.getState, callEngine.getState);
}
