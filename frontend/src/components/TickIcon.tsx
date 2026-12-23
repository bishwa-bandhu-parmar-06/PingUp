import React from 'react';
import { Check, CheckCheck, Clock } from 'lucide-react-native';
import type { MessageStatus } from '@/data/types';
import { useBubbleInk } from '@/lib/bubbleTheme';
import { useBubbleApp } from '@/store/AppStore';
import { colors, readTickColors } from '@/theme';

/** Message status: clock (offline queue) → ✓ sent → ✓✓ delivered → ✓✓ read (cyan/rose). */
export function TickIcon({ status, size = 16 }: { status?: MessageStatus; size?: number }) {
  const { readTick } = useBubbleApp();
  // inside a themed bubble: grey ticks in that bubble's own secondary colour
  const ink = useBubbleInk();
  switch (status) {
    case 'pending':
      return <Clock size={size - 3} color={ink?.secondary ?? colors.tickPending} strokeWidth={2.4} />;
    case 'sent':
      return <Check size={size} color={ink?.secondary ?? colors.tickSent} strokeWidth={2.4} />;
    case 'delivered':
      return <CheckCheck size={size} color={ink?.secondary ?? colors.tickDelivered} strokeWidth={2.4} />;
    case 'read':
      return <CheckCheck size={size} color={readTickColors[readTick]} strokeWidth={2.4} />;
    default:
      return null;
  }
}
