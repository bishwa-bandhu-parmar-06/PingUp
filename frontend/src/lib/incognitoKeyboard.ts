/** Settings › Privacy › Incognito keyboard (this phone only, off by default). */
import { useCallback, useEffect, useSyncExternalStore, type RefObject } from 'react';
import { findNodeHandle } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { getCatalog } from '@/lib/storage/expo';

const KEY = 'incognitoKeyboard.v1';
const native = requireOptionalNativeModule<{ setIncognito(viewTag: number, on: boolean): Promise<boolean> }>('PingUpKeyboard');
let on = false;
let loaded = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load() {
  if (loaded) return;
  loaded = true;
  void getCatalog()?.getPref(KEY).then((v) => { if (v === '1' && !on) { on = true; emit(); } }).catch(() => undefined);
}

export const incognitoKeyboard = {
  get: () => { load(); return on; },
  set(v: boolean) {
    on = v;
    emit();
    void getCatalog()?.setPref(KEY, v ? '1' : '0').catch(() => undefined);
  },
  /** this build can set Android's "no personalized learning" flag (otherwise suggestions are turned off instead) */
  native: !!native,
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; },
};

export function useIncognitoSetting(): boolean {
  return useSyncExternalStore(incognitoKeyboard.subscribe, incognitoKeyboard.get);
}

/** Props for a chat text field. Call `onFocus` from the field's onFocus (React Native can reset the flag). */
export function useIncognitoInput(ref: RefObject<unknown>) {
  const enabled = useIncognitoSetting();
  const onFocus = useCallback(() => {
    if (!native) return;
    const tag = findNodeHandle(ref.current as never);
    if (tag) void native.setIncognito(tag, enabled).catch(() => undefined);
  }, [ref, enabled]);
  // turned on / off in Settings while the field exists: set it now too
  useEffect(() => { onFocus(); }, [onFocus]);
  // an older build without the native part: word suggestions are turned off instead
  return { onFocus, autoCorrect: enabled && !native ? false : undefined } as const;
}
