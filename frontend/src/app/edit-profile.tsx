import React from 'react';
import { Header } from '@/components/Header';
import { ProfileDetails } from '@/components/ProfileDetails';
import { Screen } from '@/components/Screen';

/** Profile › ✎ — the same page, but every detail opens its own edit page. */
export default function EditProfile() {
  return (
    <Screen>
      <Header title="Edit profile details" />
      <ProfileDetails editable />
    </Screen>
  );
}
