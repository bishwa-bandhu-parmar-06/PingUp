import { useSyncExternalStore } from 'react';
import { log } from '@/lib/storage/expo';
import { createCallEngine, type EngineState } from './engine';

/** The app's single call media engine (inert in Expo Go — `available` is false there). */
export const callEngine = createCallEngine({ log });

export function useCallEngine(): EngineState {
  return useSyncExternalStore(callEngine.subscribe, callEngine.getState, callEngine.getState);
}
