import type { StatusUpdate, StatusViewer } from './types';

export const myStatus = {
  segments: 2,
  time: 'Today, 8:02 AM',
  text: 'Shipping PingUp v1 this week 🚀',
  sub: 'Beta testers, check your DMs 👀',
};

export const myStatusViewers: StatusViewer[] = [
  { personId: 'priya', time: 'Just now', reaction: '❤️' },
  { personId: 'rohan', time: '5 min ago', reaction: '🔥' },
  { personId: 'ananya', time: '12 min ago' },
  { personId: 'kabir', time: '40 min ago', reaction: '😂' },
  { personId: 'sneha', time: '1 hr ago' },
  { personId: 'dev', time: '2 hr ago', reaction: '🚀' },
];
export const myStatusViewCount = 24;

export const statusUpdates: StatusUpdate[] = [
  { id: 's1', personId: 'rohan', time: '12 minutes ago', segments: 3, viewed: false, caption: 'Marine Drive never gets old 🌅', place: 'Mumbai', scene: 'marine-drive' },
  { id: 's2', personId: 'ishita', time: 'Today, 8:15 AM', segments: 1, viewed: false, caption: 'Morning walk at Cubbon Park 🌳', place: 'Bengaluru', scene: 'park' },
  { id: 's3', personId: 'meera', time: 'Today, 7:40 AM', segments: 2, viewed: false, caption: 'Monsoon + chai = perfect ☔', scene: 'text' },
  { id: 's4', personId: 'dev', time: 'Yesterday, 11:02 PM', segments: 4, viewed: false, caption: 'Late-night deploys hit different 🌙', scene: 'text' },
  { id: 's5', personId: 'ananya', time: 'Today, 9:05 AM', segments: 1, viewed: true, caption: 'New sketchbook day ✏️', scene: 'text' },
  { id: 's6', personId: 'vikram', time: 'Yesterday, 6:30 PM', segments: 2, viewed: true, caption: 'Sunset from Marine Drive 🌇', place: 'Mumbai', scene: 'marine-drive' },
  // owners muted below — shown only in the collapsed "Muted updates" section
  { id: 's7', personId: 'tanvi', time: 'Today, 10:20 AM', segments: 2, viewed: false, caption: 'Garba practice tonight 💃', scene: 'text' },
  { id: 's8', personId: 'arjun', time: 'Today, 9:48 AM', segments: 1, viewed: false, caption: 'Weekend trek to Rajmachi ⛰️', place: 'Lonavala', scene: 'park' },
  { id: 's9', personId: 'kabir', time: 'Yesterday, 9:12 PM', segments: 3, viewed: true, caption: 'India won!! 🏏🇮🇳', scene: 'text' },
];

/** People whose status updates you've muted (seed). */
export const seedMutedStatus = ['tanvi', 'arjun', 'kabir'];
/** Contacts you've blocked (seed). */
export const seedBlocked = ['spam1', 'spam2'];
