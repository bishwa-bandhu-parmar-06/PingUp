import React from 'react';
import { MapPin } from 'lucide-react-native';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { Screen } from '@/components/Screen';

/** Settings › Privacy › Live location: the chats you're sharing live location in (none: PingUp doesn't share it). */
export default function LiveLocation() {
  return (
    <Screen>
      <Header title="Live location" />
      <EmptyState icon={MapPin} title="You aren’t sharing live location in any chats." sub="Live location shares would appear here, so you can stop them at any time." />
    </Screen>
  );
}
