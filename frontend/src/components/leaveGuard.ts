import { useSyncExternalStore } from 'react';
import { router, usePreventRemove } from 'expo-router';
import { createSessionEnd } from './sessionEnd';

const session = createSessionEnd((ended) => {
  if (router.canDismiss()) router.dismissAll();
  router.replace(ended ? { pathname: '/login', params: { ended } } : '/login');
});

/** The session is over: close every screen (so Back can't reopen a chat), then show Log in. */
export const goToLogin = (ended?: string) => session.start(ended);

/** "Discard?" before leaving a screen with unsaved work; off once the session has ended. */
export function useLeaveGuard(on: boolean, ask: (repeat: () => void) => void) {
  const ending = useSyncExternalStore(session.subscribe, session.ending);
  return usePreventRemove(on && !ending, ({ repeat }) => {
    if (session.ending()) session.retry();
    else ask(repeat);
  });
}
