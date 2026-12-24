import React from 'react';
import { Pencil, QrCode } from 'lucide-react-native';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { ProfileDetails } from '@/components/ProfileDetails';
import { Screen } from '@/components/Screen';
import { nav } from '@/lib/nav';
import { t } from '@/i18n';

/** Settings › (my card) — my profile as it is: photo, name, About, username, phone, email; QR to share, ✎ to edit. */
export default function Profile() {
  return (
    <Screen>
      <Header
        title={t('prefs.profileTitle')}
        right={
          <>
            <IconButton icon={QrCode} label={t('prefs.profileShareQr')} onPress={() => nav.push('/profile-qr')} />
            <IconButton icon={Pencil} label={t('prefs.profileEditDetails')} onPress={() => nav.push('/edit-profile')} />
          </>
        }
      />
      <ProfileDetails />
    </Screen>
  );
}
