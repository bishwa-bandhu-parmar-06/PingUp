import { Keyboard } from 'react-native';
import { router } from 'expo-router';

/**
 * ✕ on a sheet-style screen (New list, Reorder lists): hide the keyboard first (on Android the first
 * tap can otherwise go to dismissing it), then go back — or to Chats when there's nothing behind.
 */
export function closeSheet() {
  Keyboard.dismiss();
  if (router.canGoBack()) router.back();
  else router.replace('/chats');
}
