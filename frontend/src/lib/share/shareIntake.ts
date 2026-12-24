/** Share → PingUp on the JS side: the share the native module copied in, waiting for a chat to be picked. */
import { requireOptionalNativeModule } from 'expo';
import type { EventSubscription } from 'expo-modules-core';
import type { IncomingShare } from './shareCore';

interface ShareNative {
  getPending(): IncomingShare | null;
  consume(id: string): void;
  prune(keep: string | null): Promise<void>;
  clear(id: string | null): Promise<void>;
  addListener(event: 'onShare', fn: (s: IncomingShare) => void): EventSubscription;
}
const native = requireOptionalNativeModule<ShareNative>('PingUpShare');

let current: IncomingShare | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const shareIntake = {
  available: !!native,
  /** the share on the picker screen (null = none) */
  current: () => current,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  /** Start listening; returns a stop function. The cold-start share is picked up at once. */
  start(): () => void {
    if (!native) return () => {};
    const take = (s: IncomingShare | null) => {
      if (!s?.id) return;
      native.consume(s.id);
      // a newer share replaces the one on screen: its copied files go
      if (current && current.id !== s.id) void native.clear(current.id).catch(() => {});
      current = { ...s, files: s.files ?? [], skipped: s.skipped ?? [] };
      emit();
    };
    const sub = native.addListener('onShare', take);
    take(native.getPending());
    void native.prune(current?.id ?? null).catch(() => {});
    return () => sub.remove();
  },
  /** Sent or cancelled: the picker closes (sent files stay until the next prune, as uploads may still read them). */
  done(opts: { sent: boolean; id?: string }) {
    const s = current;
    // the picker closing late must not drop a newer share
    if (opts.id && s?.id !== opts.id) return;
    current = null;
    emit();
    if (s && !opts.sent) void native?.clear(s.id).catch(() => {});
  },
  /** Logout / clear local data: drop every copied file. */
  async clearAll() {
    current = null;
    emit();
    await native?.clear(null).catch(() => {});
  },
};
