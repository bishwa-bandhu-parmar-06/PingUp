import { useEffect, useRef } from 'react';
import { useAppLock } from '@/lib/appLock';
import { chatLock, useChatLock } from '@/lib/chatLock';
import { nativeNotify } from '@/lib/nativeNotify';
import { keepableChatIds, pickChatShortcuts, withShareTargets } from '@/lib/shortcutsCore';
import { useApp } from '@/store/AppStore';

/** Keeps the long-press chat shortcuts (also Direct Share targets, plus recent chats) in step with pinned /
 *  favourite chats, Chat lock and App lock.
 *  Logout clears them (see _layout's onSessionEnded). */
export function AppShortcutsHost() {
  const { state, callControls } = useApp();
  const lock = useChatLock();
  const app = useAppLock();
  const last = useRef('');
  const signedIn = state.live && !!callControls.myId;
  useEffect(() => {
    // until this account's locked chats are known, publish nothing that could be locked
    if (!signedIn) last.current = '';
    if (!nativeNotify.available || !app.ready || !signedIn || !chatLock.readyFor(callControls.myId)) return;
    const opts = { locked: lock.locked, appLockOn: app.enabled, signedIn };
    // the share picker's own rules: no read-only groups, no blocked people
    const canSend = (id: string) => {
      const c = state.chats.find((x) => x.id === id);
      return !!c && !(c.type === 'group' && c.adminOnlyMessages && !(c.adminIds ?? []).includes('me'))
        && !(c.type === 'direct' && state.blocked.includes(c.avatarId));
    };
    const list = withShareTargets(pickChatShortcuts(state.chats, opts), state.chats, { ...opts, canSend: (c) => canSend(c.id) });
    // an empty list may just be still loading: don't disable pinned shortcuts on that
    const keep = state.chats.length ? keepableChatIds(state.chats, { locked: lock.locked, signedIn }) : null;
    const key = JSON.stringify([list, keep]);
    if (key === last.current) return;
    last.current = key;
    nativeNotify.syncChatShortcuts(list, keep);
  }, [state.chats, state.blocked, lock, app.ready, app.enabled, signedIn, callControls.myId]);
  return null;
}
