import { useEffect, useRef, useSyncExternalStore } from 'react';
import { usePathname } from 'expo-router';
import { useAppLock } from '@/lib/appLock';
import { chatLock, useChatLock } from '@/lib/chatLock';
import { nav } from '@/lib/nav';
import { shareIntake } from '@/lib/share/shareIntake';
import { useApp } from '@/store/AppStore';

/** Share → PingUp: opens the chat picker once signed in and past App lock (never on top of the lock pad). */
export function ShareIntentHost() {
  const { state, callControls } = useApp();
  const app = useAppLock();
  const lock = useChatLock();
  const share = useSyncExternalStore(shareIntake.subscribe, shareIntake.current);
  const path = usePathname();
  const opened = useRef<string | null>(null);
  const signedIn = state.live && !!callControls.myId;

  useEffect(() => shareIntake.start(), []);
  useEffect(() => {
    if (!share || opened.current === share.id) return;
    if (!signedIn || !app.ready || app.locked || app.covered || !chatLock.readyFor(callControls.myId)) return;
    opened.current = share.id;
    if (path !== '/share-to') nav.push('/share-to');
  }, [share, signedIn, app.ready, app.locked, app.covered, path, lock, callControls.myId]);
  return null;
}
