import { router } from 'expo-router';
import { throttleLeading } from './rateLimit';
import { settingsPane } from './settingsPane';

type Href = Parameters<typeof router.push>[0];

/** Double-tap-safe navigation: a second push/replace within 600 ms is ignored, so rapid taps on a list row can't
 *  stack the same screen twice. */
export const nav = {
  // wide Settings: a settings screen's links open in its right pane
  push: throttleLeading((href: Href) => { if (!settingsPane.tryPush(href as never)) router.push(href); }, 600),
  replace: throttleLeading((href: Href) => router.replace(href), 600),
  /** Signing in is done: Chats opens with no sign-in screen left under it for Back to find. */
  home: throttleLeading(() => {
    if (router.canDismiss()) router.dismissAll();
    router.replace('/chats');
  }, 600),
  back: () => (settingsPane.back() ? undefined : router.canGoBack() ? router.back() : router.replace('/chats')),
};
