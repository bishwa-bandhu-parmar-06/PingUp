/** Who is online right now. In-memory for a single instance; implement the same interface on Redis (e.g. a hash of
 *  userId → socket count with TTL heartbeats) when running more than one instance. */
export interface PresenceStore {
  /** returns the user's connection count after adding. `background` from the handshake: undefined = not told yet
   *  (counts as background for pushes, online for presence). */
  add(userId: string, socketId: string, opts?: { background?: boolean; deviceId?: string }): number;
  /** returns the user's connection count after removing */
  remove(userId: string, socketId: string): number;
  isOnline(userId: string): boolean;
  /** the app said it went to the background (Android may pause or freeze it there) */
  setBackground(socketId: string, on: boolean): void;
  /** online with at least one app in front: only then can a push be skipped */
  isForeground(userId: string): boolean;
  count(): number;
}

export class MemoryPresence implements PresenceStore {
  private sockets = new Map<string, Set<string>>();
  /** sockets whose app said it is in front */
  private foreground = new Set<string>();
  private deviceOf = new Map<string, string>();
  add(userId: string, socketId: string, opts: { background?: boolean; deviceId?: string } = {}) {
    let set = this.sockets.get(userId);
    if (!set) this.sockets.set(userId, (set = new Set()));
    // a phone runs one app: its older connections (maybe half-open) no longer speak for it
    if (opts.deviceId) {
      for (const id of set) if (this.deviceOf.get(id) === opts.deviceId) this.foreground.delete(id);
      this.deviceOf.set(socketId, opts.deviceId);
    }
    set.add(socketId);
    if (opts.background === false) this.foreground.add(socketId);
    else this.foreground.delete(socketId);
    return set.size;
  }
  remove(userId: string, socketId: string) {
    this.foreground.delete(socketId);
    this.deviceOf.delete(socketId);
    const set = this.sockets.get(userId);
    if (!set) return 0;
    set.delete(socketId);
    if (!set.size) this.sockets.delete(userId);
    return set.size;
  }
  isOnline(userId: string) { return this.sockets.has(userId); }
  setBackground(socketId: string, on: boolean) {
    if (on) this.foreground.delete(socketId);
    else this.foreground.add(socketId);
  }
  isForeground(userId: string) {
    const set = this.sockets.get(userId);
    if (!set) return false;
    for (const id of set) if (this.foreground.has(id)) return true;
    return false;
  }
  count() { return this.sockets.size; }
}
