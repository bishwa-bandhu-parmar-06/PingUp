import React, { useState } from 'react';
import { ActivityIndicator, Image, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Pencil, Share2 } from 'lucide-react-native';
import { Avatar } from '@/components/Avatar';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { ProfilePhoto } from '@/components/ProfilePhoto';
import { LightStatusBar, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { withSystemUi } from '@/lib/appLock';
import { t } from '@/i18n';
import { colors } from '@/theme';

/** Contact info › photo: the profile picture full width; ✎ to change mine, share to send it on. */
export default function ProfilePhotoViewer() {
  const id = safeId(useLocalSearchParams<{ id: string }>().id) ?? 'me';
  const { state, toast } = useApp();
  const { width } = useWindowDimensions();
  const [sharing, setSharing] = useState(false);
  const mine = id === 'me';
  const person = getPerson(id);
  const url = mine ? state.profile.avatarUrl ?? person.avatarUrl : person.avatarUrl;

  const share = async () => {
    if (!url || sharing) return;
    if (!(await Sharing.isAvailableAsync().catch(() => false))) return toast(t('prefs.profileNoSharing'));
    setSharing(true);
    try {
      let uri = url;
      if (/^https:\/\//i.test(url)) {
        const dir = new Directory(Paths.cache, 'profile-photos');
        if (!dir.exists) dir.create({ intermediates: true });
        const dest = new File(dir, `${id}-${Date.now()}.jpg`);
        await File.downloadFileAsync(url, dest);
        uri = dest.uri;
      }
      await withSystemUi(() => Sharing.shareAsync(uri, { mimeType: 'image/jpeg', dialogTitle: t('prefs.profileSharePicture') }));
    } catch {
      toast(t('prefs.profileShareFailed'));
    } finally {
      setSharing(false);
    }
  };

  return (
    <Screen bg="#000">
      <LightStatusBar />
      <Header
        title={t('prefs.profilePicture')}
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            {mine ? <ProfilePhoto trigger={<View style={{ padding: 10 }}><Pencil size={22} color={colors.text} /></View>} /> : null}
            {url ? (sharing ? <View style={{ padding: 10 }}><ActivityIndicator color={colors.text} /></View> : <IconButton icon={Share2} label={t('prefs.profileSharePicture')} onPress={() => void share()} />) : null}
          </View>
        }
      />
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        {url ? (
          <Image source={{ uri: url }} style={{ width, height: width }} resizeMode="contain" accessibilityLabel={mine ? t('prefs.profileYourPicture') : t('prefs.profileTheirPicture', { name: person.name })} />
        ) : (
          <Avatar id={id} size={Math.min(width - 80, 280)} />
        )}
      </View>
    </Screen>
  );
}
