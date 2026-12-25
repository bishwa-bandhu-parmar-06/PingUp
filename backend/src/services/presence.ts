/** Who is online right now. In-memory for a single instance; implement the same interface on Redis (e.g. a hash of
 *  userId → socket count with TTL heartbeats) when running more than one instance. */
export interface PresenceStore {
  /** returns the user's connection count after adding */
  add(userId: string, socketId: string): number;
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
  private background = new Set<string>();
  add(userId: string, socketId: string) {
    let set = this.sockets.get(userId);
    if (!set) this.sockets.set(userId, (set = new Set()));
    set.add(socketId);
    return set.size;
  }
  remove(userId: string, socketId: string) {
    this.background.delete(socketId);
    const set = this.sockets.get(userId);
    if (!set) return 0;
    set.delete(socketId);
    if (!set.size) this.sockets.delete(userId);
    return set.size;
  }
  isOnline(userId: string) { return this.sockets.has(userId); }
  setBackground(socketId: string, on: boolean) {
    if (on) this.background.add(socketId);
    else this.background.delete(socketId);
  }
  isForeground(userId: string) {
    const set = this.sockets.get(userId);
    if (!set) return false;
    for (const id of set) if (!this.background.has(id)) return true;
    return false;
  }
  count() { return this.sockets.size; }
}
