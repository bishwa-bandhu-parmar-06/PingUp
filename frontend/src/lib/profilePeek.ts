import type { Chat } from '@/data/types';

export type PeekAction = 'message' | 'voice' | 'video' | 'info';

/** Buttons under the small profile photo. You can't call yourself, so your own chat has no call buttons. */
export function peekActions(chat: Pick<Chat, 'isSelf'>): PeekAction[] {
  return chat.isSelf ? ['message', 'info'] : ['message', 'voice', 'video', 'info'];
}

/** Why this chat can't be called right now, or null when it can. */
export function callBlockedReason(chat: Pick<Chat, 'type' | 'left' | 'avatarId'>, blocked: readonly string[], firstName: string): string | null {
  if (chat.type === 'group') return chat.left ? 'You’re no longer in this group' : null;
  return blocked.includes(chat.avatarId) ? `Unblock ${firstName} to call` : null;
}

/** Where the photo sits. It is laid out once at its big size and only scaled / moved to look small, so growing it
 *  runs on the native driver. `shift` moves the small photo up from the screen's centre. */
export function peekLayout(width: number, height: number, actionsHeight: number) {
  const big = Math.min(width, height);
  const small = Math.round(Math.min(300, big * 0.72, Math.max(120, height - actionsHeight - 120)));
  const top = Math.max(40, Math.round((height - small - actionsHeight) * 0.4));
  return { big, small, top, left: Math.round((width - small) / 2), scale: small / big, shift: top + small / 2 - height / 2 };
}
