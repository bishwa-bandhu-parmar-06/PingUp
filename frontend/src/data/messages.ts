import type { Chat, Message } from './types';

const today = new Date();
const at = (h: number, m: number, dayOffset = 0) => {
  const d = new Date(today);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};

const priya: Message[] = [
  { id: 'p1', chatId: 'priya', senderId: 'priya', kind: 'text', text: 'Heyy! Did you reach Bengaluru safely? 🚆', createdAt: at(10, 2), dayLabel: 'Today' },
  { id: 'p2', chatId: 'priya', senderId: 'me', kind: 'text', text: 'Yes!! Just checked in. Traffic from Majestic was insane 😅', createdAt: at(10, 4), status: 'read' },
  { id: 'p3', chatId: 'priya', senderId: 'priya', kind: 'image', caption: 'Look what I found near Cubbon Park 🌳', createdAt: at(10, 6) },
  {
    id: 'p4', chatId: 'priya', senderId: 'me', kind: 'text', text: 'So pretty!! Save some filter coffee for me ☕', createdAt: at(10, 7), status: 'read',
    replyTo: { id: 'p3', senderId: 'priya', text: 'Look what I found near Cubbon Park 🌳', kind: 'image' },
    reactions: [{ emoji: '❤️', count: 1 }, { emoji: '😂', count: 1 }],
  },
  { id: 'p5', chatId: 'priya', senderId: 'priya', kind: 'voice', durationSec: 42, createdAt: at(10, 12) },
  { id: 'p6', chatId: 'priya', senderId: 'priya', kind: 'viewOnce', createdAt: at(10, 14) },
  { id: 'p7', chatId: 'priya', senderId: 'me', kind: 'text', text: 'Calling you after my meeting, okay? 📞', createdAt: at(10, 15), status: 'delivered' },
  { id: 'p8', chatId: 'priya', senderId: 'me', kind: 'text', text: 'Also send me the Airbnb link for Goa 🙏', createdAt: at(10, 16), status: 'pending' },
];

const goa: Message[] = [
  { id: 'g0', chatId: 'goa', senderId: 'system', kind: 'system', text: 'Kabir added Sneha', createdAt: at(9, 58), dayLabel: 'Today' },
  { id: 'g1', chatId: 'goa', senderId: 'rohan', kind: 'text', text: 'Guys villa in Anjuna is confirmed!! 🎉\n₹4,200/night, split 6 ways', createdAt: at(10, 2), reactions: [{ emoji: '🔥', count: 3 }, { emoji: '🎉', count: 2 }] },
  { id: 'g2', chatId: 'goa', senderId: 'ananya', kind: 'text', text: 'Yesss finally 😭🙌', createdAt: at(10, 3) },
  { id: 'g3', chatId: 'goa', senderId: 'kabir', kind: 'text', text: '@Aditya can you book the train tickets? You always have IRCTC open na 😂', createdAt: at(10, 5) },
  { id: 'g4', chatId: 'goa', senderId: 'me', kind: 'text', text: 'On it 🫡 Konkan Kanya Express, sleeper ok for everyone?', createdAt: at(10, 6), status: 'read' },
  {
    id: 'g5', chatId: 'goa', senderId: 'rohan', kind: 'poll', createdAt: at(10, 8),
    poll: {
      question: 'Which week works for everyone? 🗓️',
      options: [
        { id: 'a', text: 'Jan 10 – 14', votes: 3, voters: ['rohan', 'ananya', 'kabir'] },
        { id: 'b', text: 'Jan 17 – 21', votes: 5, voters: ['sneha', 'dev', 'ishita', 'tanvi', 'vikram'] },
        { id: 'c', text: 'Jan 24 – 28', votes: 1, voters: ['arjun'] },
      ],
    },
  },
  { id: 'g6', chatId: 'goa', senderId: 'sneha', kind: 'text', text: 'Count me in for scuba at Grande Island 🤿', createdAt: at(10, 9) },
  { id: 'g7', chatId: 'goa', senderId: 'sneha', kind: 'text', text: "Also @Rohan don't forget the speaker this time", createdAt: at(10, 9) },
];

const core: Message[] = [
  { id: 'c1', chatId: 'core', senderId: 'ananya', kind: 'text', text: 'New chat list designs are in Figma 🎨', createdAt: at(8, 40, 0), dayLabel: 'Today' },
  { id: 'c2', chatId: 'core', senderId: 'me', kind: 'text', text: 'Looks 🔥 — shipping the offline queue next', createdAt: at(8, 48), status: 'read' },
  { id: 'c3', chatId: 'core', senderId: 'dev', kind: 'text', text: 'Pushed build 0.9.3 to internal testing 🚀', createdAt: at(8, 55) },
];

export const seedMessages: Record<string, Message[]> = { priya, goa, core };

/** For chats without hand-written history, build a tiny believable thread from the preview. */
export function fallbackThread(chat: Chat): Message[] {
  const base = at(9, 0);
  const otherId = chat.avatarId;
  const msgs: Message[] = [
    { id: `${chat.id}-1`, chatId: chat.id, senderId: otherId, kind: 'text', text: 'Hey! 👋', createdAt: base, dayLabel: chat.time === 'Yesterday' ? 'Yesterday' : 'Today' },
    { id: `${chat.id}-2`, chatId: chat.id, senderId: 'me', kind: 'text', text: 'Hii, kaise ho?', createdAt: base + 60_000, status: 'read' },
  ];
  const last: Message = chat.previewFromMe
    ? { id: `${chat.id}-3`, chatId: chat.id, senderId: 'me', kind: chat.previewKind === 'photo' ? 'image' : 'text', text: chat.preview, caption: chat.previewKind === 'photo' ? '' : undefined, createdAt: base + 120_000, status: chat.previewStatus ?? 'read' }
    : chat.previewKind === 'voice'
      ? { id: `${chat.id}-3`, chatId: chat.id, senderId: otherId, kind: 'voice', durationSec: 18, createdAt: base + 120_000 }
      : { id: `${chat.id}-3`, chatId: chat.id, senderId: otherId, kind: 'text', text: chat.preview, createdAt: base + 120_000 };
  return [...msgs, last];
}
