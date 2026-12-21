import { useEffect, useState } from 'react';
import { Keyboard } from 'react-native';

/** True while the software keyboard is shown (used to drop the gesture-bar inset under the input). */
export function useKeyboardVisible() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return visible;
}
