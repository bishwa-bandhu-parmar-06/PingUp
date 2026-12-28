import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Chat, Message } from '@/data/types';
import { hiddenAfterClear } from '@/lib/clearedChatsCore';

const chat = (p: Partial<Chat>): Chat => ({ id: 'c1', type: 'direct', avatarId: 'u1', title: 'A', memberIds: [], unread: 0, ...p } as Chat);
const msg = (p: Partial<Message>): Message => ({ id: 'm', chatId: 'c1', senderId: 'u1', kind: 'text', text: 'hi', createdAt: 5, ...p } as Message);

test('a cleared chat stays off the list until something new comes', () => {
  assert.equal(hiddenAfterClear(chat({ lastActivity: 100 }), 100, []), true);
  assert.equal(hiddenAfterClear(chat({ lastActivity: 100 }), undefined, []), false);
  // a newer message, call or unread brings it back
  assert.equal(hiddenAfterClear(chat({ lastActivity: 101 }), 100, []), false);
  assert.equal(hiddenAfterClear(chat({ lastActivity: 100, unread: 1 }), 100, []), false);
  assert.equal(hiddenAfterClear(chat({ lastActivity: 100 }), 100, [msg({})]), false);
  // starred messages kept by the clear don't count
  assert.equal(hiddenAfterClear(chat({ lastActivity: 100 }), 100, [msg({ starred: true })]), true);
});

test('a quote counts its own width, so a short reply does not cut it', () => {
  const src = readFileSync('src/components/MessageBubble.tsx', 'utf8');
  assert.match(src, /flexShrink: 1, flexGrow: 1, minWidth: 0/);
  assert.match(src, /numberOfLines=\{4\}[^>]*>\{plainPreview\(nameMentions\(m\.replyTo\.text\)\)\}/);
});

test('notifications and the call screen use the name saved in contacts', () => {
  const svc = readFileSync('modules/pingup-notify/android/src/main/java/app/pingup/notify/PingUpMessagingService.kt', 'utf8');
  assert.match(svc, /Notifier\.savedName\(ctx, d\["senderId"\] \?: d\["callerId"\]\)/);
  assert.match(svc, /\.put\("name", person\)/);
  const js = readFileSync('src/lib/notifier.ts', 'utf8');
  assert.match(js, /nativeNotify\.setSavedNames\(names\)/);
});
