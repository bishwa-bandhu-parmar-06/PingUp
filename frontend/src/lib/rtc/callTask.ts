import { AppRegistry } from 'react-native';

/** Runs for the length of a call, so timers (reconnecting, ringing out) work with the screen off.
 *  PingUpCallService starts it and finishes it when the call ends; it never finishes by itself. */
AppRegistry.registerHeadlessTask('PingUpCall', () => () => new Promise<void>(() => {}));
