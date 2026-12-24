import { useEffect, useMemo, useState } from 'react';
import { useIsFocused } from 'expo-router';
import type { Message } from '@/data/types';
import { useApp } from '@/store/AppStore';
import { mergeMessages } from './screenLogic';

const NONE: Message[] = [];

/** A chat's messages with everything shared in it (oldest first), also what is only stored on this phone. */
export function useChatMediaMessages(chatId?: string): Message[] {
  const { state, chatMedia } = useApp();
  const focused = useIsFocused();
  const loaded = state.messages[chatId ?? ''] ?? NONE;
  const [stored, setStored] = useState<{ chatId: string; list: Message[] } | null>(null);
  // new messages are already in `loaded`; only a removed one means the stored list is out of date
  const [seen, setSeen] = useState({ count: loaded.length, removals: 0 });
  if (seen.count !== loaded.length) setSeen({ count: loaded.length, removals: seen.removals + (loaded.length < seen.count ? 1 : 0) });
  useEffect(() => {
    if (!chatId || !focused) return;
    let live = true;
    // reading again waits until the phone has stored what was removed
    const timer = setTimeout(() => {
      void chatMedia(chatId).then((list) => { if (live) setStored({ chatId, list }); }).catch(() => {});
    }, stored?.chatId === chatId ? 500 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [chatId, focused, seen.removals]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => (stored && stored.chatId === chatId ? mergeMessages(loaded, stored.list) : loaded), [loaded, stored, chatId]);
}
