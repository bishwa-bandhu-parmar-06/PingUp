import { useSyncExternalStore } from 'react';
import { log } from '@/lib/storage/expo';
import { createCallPair } from './callPair';
import { createCallEngine, type EngineState } from './engine';

/** The app's call media engine (inert in Expo Go — `available` is false there): the active 1-to-1 call, with a
 *  second engine for a call on hold (call waiting). */
export const callEngine = createCallPair(() => createCallEngine({ log }));

export function useCallEngine(): EngineState {
  return useSyncExternalStore(callEngine.subscribe, callEngine.getState, callEngine.getState);
}
