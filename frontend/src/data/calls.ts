import type { CallLog } from './types';

export const favouriteCallers = ['priya', 'rohan', 'mom', 'ananya', 'kabir'];

export const callLogs: CallLog[] = [
  { id: 'cl1', personId: 'priya', chatId: 'priya', direction: 'outgoing', media: 'video', when: 'Today, 10:20 AM' },
  { id: 'cl2', personId: 'rohan', chatId: 'rohan', direction: 'missed', media: 'voice', when: 'Today, 9:41 AM', count: 2 },
  { id: 'cl3', personId: 'goa', chatId: 'goa', direction: 'incoming', media: 'video', when: 'Today, 8:15 AM' },
  { id: 'cl4', personId: 'mom', chatId: 'mom', direction: 'incoming', media: 'voice', when: 'Yesterday, 9:02 PM' },
  { id: 'cl5', personId: 'kabir', chatId: 'kabir', direction: 'outgoing', media: 'voice', when: 'Yesterday, 6:47 PM' },
  { id: 'cl6', personId: 'ananya', chatId: 'ananya', direction: 'missed', media: 'video', when: 'Yesterday, 1:10 PM' },
  { id: 'cl7', personId: 'core', chatId: 'core', direction: 'outgoing', media: 'video', when: 'Mon, 11:00 AM' },
  { id: 'cl8', personId: 'vikram', chatId: 'vikram', direction: 'incoming', media: 'voice', when: 'Sun, 4:22 PM' },
];
