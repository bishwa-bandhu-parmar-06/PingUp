import React, { useState } from 'react';
import { ActivityIndicator, Alert, Image, Linking, Pressable, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Camera, Image as ImageIcon, Plus, RotateCcw, Trash2, X } from 'lucide-react-native';
import { canEditPhotos } from '@/lib/imagePrep';
import { nav } from '@/lib/nav';
import { setPendingCrop } from '@/lib/pendingMedia';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { BottomSheet } from './Sheets';
import { IconButton } from './IconButton';
import { withSystemUi } from '@/lib/appLock';
import { t } from '@/i18n';

/** My profile photo with WhatsApp's flow: tap → Camera / Gallery (🗑 when there is a photo) → crop it square
 *  (Cancel · ⟳ · Done) → compressed, uploaded and shown everywhere at once. No photo = my initials. */
/** `trigger`: show this (e.g. a ✎ button) instead of the photo — it opens the same sheet. */
export function ProfilePhoto({ size = 124, trigger }: { size?: number; trigger?: React.ReactNode }) {
  const { state, setAvatar, removeAvatar, toast } = useApp();
  const [sheet, setSheet] = useState(false);
  const [pending, setPending] = useState<{ uri: string; failed: boolean } | null>(null);
  const has = !!state.profile.avatarUrl;
  const busy = !!pending && !pending.failed;

  const upload = async (uri: string) => {
    setPending({ uri, failed: false });
    const ok = await setAvatar(uri);
    setPending(ok ? null : { uri, failed: true });
    if (ok) toast(t('prefs.profilePhotoUpdated'));
  };
  const pick = async (source: 'camera' | 'gallery') => {
    setSheet(false);
    // the gallery is Android's own photo picker: it needs no permission
    const perm = source === 'camera' ? await withSystemUi(() => ImagePicker.requestCameraPermissionsAsync()) : null;
    if (perm && !perm.granted) {
      if (perm.canAskAgain === false) {
        Alert.alert(t('prefs.profileAllowCamera'), t('prefs.profileCameraNeeded'), [
          { text: t('common.notNow'), style: 'cancel' },
          { text: t('prefs.profileOpenSettings'), onPress: () => void Linking.openSettings() },
        ]);
      } else toast(t('prefs.profileAllowCameraToast'));
      return;
    }
    // our own square cropper (drag, ⟳ rotate, Cancel / Done); builds without the image editor get the system one
    const ownCrop = canEditPhotos();
    const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], allowsEditing: !ownCrop, aspect: [1, 1], quality: 1, exif: false };
    const r = await (source === 'camera' ? withSystemUi(() => ImagePicker.launchCameraAsync(opts)) : withSystemUi(() => ImagePicker.launchImageLibraryAsync(opts))).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : undefined;
    if (!a) return;
    if (ownCrop) {
      setPendingCrop({ uri: a.uri, width: a.width, height: a.height, target: 'profile' });
      nav.push('/avatar-crop');
    } else void upload(a.uri);
  };
  const remove = () => {
    setSheet(false);
    Alert.alert(t('prefs.profileRemoveQ'), t('prefs.profileRemoveMsg'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.remove'), style: 'destructive', onPress: () => void removeAvatar().then((ok) => ok && toast(t('prefs.profilePhotoRemoved'))) },
    ]);
  };

  const sheetEl = (
    <BottomSheet visible={sheet} onClose={() => setSheet(false)}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingBottom: 6 }}>
        <IconButton icon={X} label={t('common.close')} onPress={() => setSheet(false)} />
        <AppText style={{ flex: 1, textAlign: 'center', fontFamily: fonts.semibold, fontSize: 19 }}>{t('prefs.profilePicture')}</AppText>
        {has ? <IconButton icon={Trash2} label={t('prefs.profileRemovePhoto')} onPress={remove} /> : <View style={{ width: 42 }} />}
      </View>
      <View style={{ paddingBottom: 8 }}>
        {([['camera', Camera, t('prefs.profileCamera')], ['gallery', ImageIcon, t('prefs.profileGallery')]] as const).map(([src, Icon, label]) => (
          <Pressable key={src} onPress={() => void pick(src)} accessibilityRole="button"
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 24, paddingHorizontal: 24, paddingVertical: 16, backgroundColor: pressed ? colors.raised : 'transparent' })}>
            <Icon size={24} color={colors.textSecondary} />
            <AppText style={{ fontSize: 17 }}>{label}</AppText>
          </Pressable>
        ))}
      </View>
    </BottomSheet>
  );
  if (trigger) {
    return (
      <>
        <Pressable onPress={() => setSheet(true)} disabled={busy} accessibilityRole="button" accessibilityLabel={has ? t('prefs.profileChangePhoto') : t('prefs.profileAddPhoto')} hitSlop={8}>
          {busy ? <ActivityIndicator color={colors.white} /> : trigger}
        </Pressable>
        {sheetEl}
      </>
    );
  }

  return (
    <View style={{ alignItems: 'center' }}>
      <Pressable onPress={() => (pending?.failed ? void upload(pending.uri) : setSheet(true))} disabled={busy} accessibilityRole="button"
        accessibilityLabel={pending?.failed ? t('prefs.profileUploadFailedRetry') : has ? t('prefs.profileChangePhoto') : t('prefs.profileAddPhoto')}>
        {pending ? (
          <Image source={{ uri: pending.uri }} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.raised }} />
        ) : (
          // the photo, or my first + last name's initials when there's none
          <Avatar id="me" size={size} />
        )}
        {pending ? (
          <View style={{ position: 'absolute', top: 0, left: 0, width: size, height: size, borderRadius: size / 2, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
            {pending.failed ? (
              <>
                <RotateCcw size={24} color={colors.white} />
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 13 }} color={colors.white}>{t('common.retry')}</AppText>
              </>
            ) : <ActivityIndicator color={colors.white} accessibilityLabel={t('prefs.profileUploading')} />}
          </View>
        ) : null}
        <View style={{ position: 'absolute', right: 0, bottom: 0, width: Math.round(size * 0.3), height: Math.round(size * 0.3), borderRadius: size, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', borderWidth: 3, borderColor: colors.bg }}>
          {has ? <Camera size={Math.round(size * 0.14)} color={colors.white} /> : <Plus size={Math.round(size * 0.16)} color={colors.white} strokeWidth={2.5} />}
        </View>
      </Pressable>
      {pending?.failed ? <AppText variant="caption" color={colors.danger} style={{ marginTop: 8 }}>{t('prefs.profileUploadFailed')}</AppText> : null}

      {sheetEl}
    </View>
  );
}
