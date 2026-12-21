import { router } from 'expo-router';
import { throttleLeading } from './rateLimit';

type Href = Parameters<typeof router.push>[0];

/**
 * Double-tap-safe navigation: a second push/replace within 600 ms is ignored, so rapid taps
 * on a list row can't stack the same screen twice.
 */
export const nav = {
  push: throttleLeading((href: Href) => router.push(href), 600),
  replace: throttleLeading((href: Href) => router.replace(href), 600),
  back: () => (router.canGoBack() ? router.back() : router.replace('/chats')),
};
