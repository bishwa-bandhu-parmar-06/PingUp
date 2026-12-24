import { WEB_URL } from '@/lib/webUrl';
import type { Chat } from './types';

export const seedChats: Chat[] = [
  { id: 'priya', type: 'direct', avatarId: 'priya', title: 'Priya Iyer', memberIds: ['me', 'priya'], pinned: true, favorite: true, unread: 0, preview: 'Calling you after my meeting, okay? 📞', time: '10:16', typing: true },
  {
    id: 'goa', type: 'group', avatarId: 'goa', title: 'Goa Trip 2027 🌴',
    memberIds: ['me', 'rohan', 'ananya', 'kabir', 'sneha', 'dev', 'ishita', 'tanvi'],
    adminIds: ['me', 'rohan'], description: 'Jan trip planning — tickets, villa, budget & memes only 🏖️',
    createdBy: 'rohan', createdOn: '12 Dec 2026', inviteLink: `${WEB_URL}/g/Gx7Kq2Lm`,
    pinned: true, unread: 12, preview: 'Villa confirmed!! 🎉', previewSender: 'Rohan', time: '10:09',
  },
  { id: 'mom', type: 'direct', avatarId: 'mom', title: 'Mom', memberIds: ['me', 'mom'], muted: true, favorite: true, unread: 2, preview: 'Khana khaya? 🍛 Call me when free', time: '9:48' },
  { id: 'rohan', type: 'direct', avatarId: 'rohan', title: 'Rohan Mehta', memberIds: ['me', 'rohan'], unread: 0, preview: 'Bhai PPT bhej de, deadline 6 baje', previewFromMe: true, previewStatus: 'read', time: '9:30' },
  { id: 'ananya', type: 'direct', avatarId: 'ananya', title: 'Ananya Reddy', memberIds: ['me', 'ananya'], unread: 0, preview: 'Running 5 mins late, sorry!', previewFromMe: true, previewStatus: 'pending', time: '9:12' },
  {
    id: 'core', type: 'group', avatarId: 'core', title: 'PingUp Core Team',
    memberIds: ['me', 'dev', 'ananya', 'vikram'], adminIds: ['me'], description: 'Build, ship, repeat 🚀',
    createdBy: 'me', createdOn: '2 Nov 2026', inviteLink: `${WEB_URL}/g/Core9Ab`,
    muted: true, unread: 3, preview: 'Pushed build 0.9.3 to internal testing 🚀', previewSender: 'Dev', time: '8:55',
  },
  { id: 'kabir', type: 'direct', avatarId: 'kabir', title: 'Kabir Singh', memberIds: ['me', 'kabir'], unread: 0, preview: 'Photo', previewKind: 'photo', previewFromMe: true, previewStatus: 'sent', time: 'Yesterday' },
  { id: 'sneha', type: 'direct', avatarId: 'sneha', title: 'Sneha Patil', memberIds: ['me', 'sneha'], unread: 1, preview: '0:18', previewKind: 'voice', time: 'Yesterday' },
  { id: 'vikram', type: 'direct', avatarId: 'vikram', title: 'Vikram Nair', memberIds: ['me', 'vikram'], unread: 0, preview: 'Haha sahi hai 😂', previewFromMe: true, previewStatus: 'delivered', time: 'Yesterday' },
  { id: 'ishita', type: 'direct', avatarId: 'ishita', title: 'Ishita Banerjee', memberIds: ['me', 'ishita'], unread: 0, preview: 'See you at the pandal tonight 🪔', time: 'Mon' },
  { id: 'meera', type: 'direct', avatarId: 'meera', title: 'Meera Joshi', memberIds: ['me', 'meera'], unread: 0, preview: 'Thank you so much! ❤️', time: 'Sun' },
  // archived (shown behind the "Archived" row)
  { id: 'tanvi', type: 'direct', avatarId: 'tanvi', title: 'Tanvi Desai', memberIds: ['me', 'tanvi'], archived: true, unread: 2, preview: 'Did you get the wedding card? 💌', time: 'Sat' },
  { id: 'arjun', type: 'direct', avatarId: 'arjun', title: 'Arjun Kapoor', memberIds: ['me', 'arjun'], archived: true, unread: 0, preview: 'Cool, ping me when you’re free', previewFromMe: true, previewStatus: 'read', time: '12/12/26' },
];
