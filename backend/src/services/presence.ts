/**
 * Who is online right now. In-memory for a single instance; implement the same interface on Redis
 * (e.g. a hash of userId → socket count with TTL heartbeats) when running more than one instance.
 */
export interface PresenceStore {
  /** returns the user's connection count after adding */
  add(userId: string, socketId: string): number;
  /** returns the user's connection count after removing */
  remove(userId: string, socketId: string): number;
  isOnline(userId: string): boolean;
  count(): number;
}

export class MemoryPresence implements PresenceStore {
  private sockets = new Map<string, Set<string>>();
  add(userId: string, socketId: string) {
    let set = this.sockets.get(userId);
    if (!set) this.sockets.set(userId, (set = new Set()));
    set.add(socketId);
    return set.size;
  }
  remove(userId: string, socketId: string) {
    const set = this.sockets.get(userId);
    if (!set) return 0;
    set.delete(socketId);
    if (!set.size) this.sockets.delete(userId);
    return set.size;
  }
  isOnline(userId: string) { return this.sockets.has(userId); }
  count() { return this.sockets.size; }
}
