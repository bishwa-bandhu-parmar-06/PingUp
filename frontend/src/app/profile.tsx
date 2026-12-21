import React from 'react';
import { Pencil, QrCode } from 'lucide-react-native';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { ProfileDetails } from '@/components/ProfileDetails';
import { Screen } from '@/components/Screen';
import { nav } from '@/lib/nav';

/** Settings › (my card) — my profile as it is: photo, name, About, username, phone, email; QR to share, ✎ to edit. */
export default function Profile() {
  return (
    <Screen>
      <Header
        title="Profile"
        right={
          <>
            <IconButton icon={QrCode} label="Share my profile (QR code)" onPress={() => nav.push('/profile-qr')} />
            <IconButton icon={Pencil} label="Edit profile details" onPress={() => nav.push('/edit-profile')} />
          </>
        }
      />
      <ProfileDetails />
    </Screen>
  );
}
