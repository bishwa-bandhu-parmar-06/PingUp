import { Keyboard } from 'react-native';
import { router } from 'expo-router';

/** ✕ on a sheet-style screen: hide the keyboard first (Android can swallow the first tap), then go back or to
 *  Chats. */
export function closeSheet() {
  Keyboard.dismiss();
  if (router.canGoBack()) router.back();
  else router.replace('/chats');
}
