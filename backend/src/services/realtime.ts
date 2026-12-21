import type { Server } from 'socket.io';

/**
 * Fan-out of real-time events. Services call this (REST and socket paths alike); the Socket.io layer
 * attaches the server at boot. Rooms: `user:<id>` (all of a user's devices), `session:<id>` (one device).
 * With @socket.io/redis-adapter installed on `io`, these calls work unchanged across instances.
 */
export interface Realtime {
  toUser(userId: string, event: string, payload: unknown): void;
  toUsers(userIds: Iterable<string>, event: string, payload: unknown, exceptUserId?: string): void;
  /** Forcefully disconnect one device (logout) */
  disconnectSession(sessionId: string): void;
  /**
   * Single-device login: tell one device it was signed out because the account signed in elsewhere
   * (`force_logout`, then the legacy `session:revoked`), and drop its sockets.
   */
  forceLogout(sessionId: string, reason: ForceLogoutReason): void;
  disconnectUser(userId: string, reason?: 'password_changed' | 'account_deleted'): void;
}

export type ForceLogoutReason = 'signed_in_elsewhere';
export const FORCE_LOGOUT_MESSAGES: Record<ForceLogoutReason, string> = {
  signed_in_elsewhere: 'You were logged out because your account was signed in on another device.',
};

export class RealtimeHub implements Realtime {
  private io?: Server;
  attach(io: Server) { this.io = io; }
  toUser(userId: string, event: string, payload: unknown) {
    this.io?.to(`user:${userId}`).emit(event, payload);
  }
  toUsers(userIds: Iterable<string>, event: string, payload: unknown, exceptUserId?: string) {
    const rooms = [...new Set(userIds)].filter((id) => id !== exceptUserId).map((id) => `user:${id}`);
    if (rooms.length) this.io?.to(rooms).emit(event, payload);
  }
  disconnectSession(sessionId: string) {
    this.io?.to(`session:${sessionId}`).emit('session:revoked', { reason: 'logged_out' });
    this.io?.in(`session:${sessionId}`).disconnectSockets(true);
  }
  forceLogout(sessionId: string, reason: ForceLogoutReason) {
    const room = `session:${sessionId}`;
    this.io?.to(room).emit('force_logout', { reason, message: FORCE_LOGOUT_MESSAGES[reason] });
    this.io?.to(room).emit('session:revoked', { reason });
    this.io?.in(room).disconnectSockets(true);
  }
  disconnectUser(userId: string, reason: 'password_changed' | 'account_deleted' = 'password_changed') {
    this.io?.to(`user:${userId}`).emit('session:revoked', { reason });
    this.io?.in(`user:${userId}`).disconnectSockets(true);
  }
}
