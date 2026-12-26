import { AppState } from 'react-native';
import { sockets } from '@/services/socket';
import type { Socket } from 'socket.io-client';

/** Tells the server when Vaanio goes to the background. Android may pause the app there, so messages and calls
 *  then also come by push, which rings and alerts natively (the app's own notification merges with it). */
let started = false;
export function startAppStateBeacon() {
  if (started) return;
  started = true;
  const background = () => AppState.currentState === 'background';
  // the handshake says it too, so a reconnect while locked counts as background at once
  sockets.setBackgroundProbe(background);
  const tell = (s: Socket | null) => { if (s?.connected) s.emit('app:state', { background: background() }); };
  sockets.onLifecycle((s) => { s.on('connect', () => tell(s)); tell(s); }, () => {});
  AppState.addEventListener('change', () => tell(sockets.get()));
}
