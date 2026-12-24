import React, { useState } from 'react';
import { Image, KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Camera } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { useCommunityRun } from '@/components/CommunityBits';
import { Button, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { withSystemUi } from '@/lib/appLock';
import { communities } from '@/lib/communityStore';
import { prepareImage } from '@/lib/imagePrep';
import { nav } from '@/lib/nav';
import { LIMITS, sanitizeGroupName, sanitizeText } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** Chats › ⋮ › New community: name, description and photo; groups are added on the next screen. */
export default function NewCommunity() {
  const { groupAction } = useApp();
  const run = useCommunityRun();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [photo, setPhoto] = useState<{ uri: string; width?: number; height?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const clean = sanitizeGroupName(name);

  const pick = async () => {
    const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1 })).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : undefined;
    if (a) setPhoto({ uri: a.uri, width: a.width, height: a.height });
  };

  const create = async () => {
    if (busy || !clean) return;
    setBusy(true);
    let avatarUrl: string | undefined;
    if (photo) {
      const p = await prepareImage(photo, 'avatar').catch(() => null);
      avatarUrl = (p && (await groupAction((l) => l.uploadPhoto(p.uri), t('communities.photoFailed')))) || undefined;
    }
    const info = await run(() => communities.create({ name: clean, description: sanitizeText(description, LIMITS.groupDescription.max, { multiline: true }) || undefined, avatarUrl }));
    setBusy(false);
    if (info) nav.replace({ pathname: '/community/[id]', params: { id: info.id, fresh: '1' } });
  };

  return (
    <Screen>
      <Header title={t('communities.newCommunity')} />
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 18 }} keyboardShouldPersistTaps="handled">
          <View style={{ alignItems: 'center', gap: 12 }}>
            <Pressable onPress={() => void pick()} accessibilityRole="button" accessibilityLabel={t('communities.addPhoto')}
              style={{ width: 112, height: 112, borderRadius: 28, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
              {photo ? <Image source={{ uri: photo.uri }} style={{ width: 112, height: 112 }} /> : <Camera size={36} color={colors.textSecondary} />}
            </Pressable>
            <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('communities.intro')}</AppText>
          </View>
          <Field label={t('communities.nameLabel')} value={name} onChangeText={setName} maxLength={LIMITS.groupName.max * 2} placeholder={t('communities.namePlaceholder')} />
          <Field label={t('communities.descLabel')} value={description} onChangeText={setDescription} multiline maxLength={LIMITS.groupDescription.max} placeholder={t('communities.descPlaceholder')} style={{ minHeight: 80 }} />
          <Button title={busy ? t('communities.creating') : t('communities.create')} onPress={() => void create()} disabled={busy || !clean} />
          <AppText variant="caption" color={colors.textSecondary} style={{ fontFamily: fonts.regular, textAlign: 'center' }}>{t('communities.e2eeNote')}</AppText>
        </ScrollView>
      </KeyboardAvoidingView>
      <BottomInset />
    </Screen>
  );
}
