import React from 'react';
import { Header } from '@/components/Header';
import { ProfileDetails } from '@/components/ProfileDetails';
import { Screen } from '@/components/Screen';
import { t } from '@/i18n';

/** Profile › ✎ — the same page, but every detail opens its own edit page. */
export default function EditProfile() {
  return (
    <Screen>
      <Header title={t('prefs.profileEditDetails')} />
      <ProfileDetails editable />
    </Screen>
  );
}
