import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/AppText';
import { CropStage } from '@/components/editor/EditorParts';
import { centredSquare, fitContain, rectToPixels, type NormRect } from '@/lib/editorMath';
import { canEditPhotos, cropRotate } from '@/lib/imagePrep';
import { nav } from '@/lib/nav';
import { takePendingCrop, type PendingCrop } from '@/lib/pendingMedia';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { useStatusBarStyle } from '@/components/Screen';
import { useDiscardGuard } from '@/components/UiDiscardGuard';
import { t } from '@/i18n';

/** Crop a photo into a square for my profile photo or a group icon. */
export default function AvatarCrop() {
  useStatusBarStyle('light'); // always dark: light status-bar icons while focused
  const [job] = useState<PendingCrop | null>(takePendingCrop);
  const { setAvatar, setGroupIcon, toast } = useApp();
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const [photo, setPhoto] = useState(job ? { uri: job.uri, width: job.width ?? 0, height: job.height ?? 0 } : null);
  const [rect, setRect] = useState<NormRect>(() => centredSquare(job?.width && job.height ? job.width / job.height : 1));
  const [busy, setBusy] = useState<string | null>(null);
  /** moved / resized the box or rotated: leaving without Done asks first */
  const [edited, setEdited] = useState(false);
  const guard = useDiscardGuard(edited);

  // some photos come without a size: read it (the square needs the real shape)
  useEffect(() => {
    if (!photo || (photo.width && photo.height)) return;
    Image.getSize(photo.uri, (w, h) => {
      setPhoto((p) => (p ? { ...p, width: w, height: h } : p));
      setRect(centredSquare(w / h));
    }, () => undefined);
  }, [photo]);

  if (!job || !photo) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
        <AppText color={colors.textSecondary}>{t('contacts.noPhotoCrop')}</AppText>
        <Pressable onPress={nav.back} accessibilityRole="button"><AppText color={colors.accentText} style={{ fontFamily: fonts.semibold }}>{t('common.back')}</AppText></Pressable>
      </View>
    );
  }

  const box = fitContain(photo.width || 1, photo.height || 1, winW - 40, winH - insets.top - insets.bottom - 150);

  const rotate = async () => {
    if (busy) return;
    if (!canEditPhotos()) return toast(t('contacts.rotateNeedsBuild'));
    setBusy(t('contacts.rotating'));
    const out = await cropRotate(photo.uri, { rotate: 90 });
    setBusy(null);
    if (!out) return toast(t('contacts.couldntRotate'));
    setPhoto({ uri: out.uri, width: out.width, height: out.height });
    setRect(centredSquare(out.width / out.height));
    setEdited(true);
  };

  const done = async () => {
    if (busy || !photo.width || !photo.height) return;
    if (!canEditPhotos()) return toast(t('contacts.cropNeedsBuild'));
    setBusy(job.target === 'profile' ? t('contacts.updatingProfile') : t('contacts.updatingIcon'));
    try {
      const out = await cropRotate(photo.uri, { crop: rectToPixels(rect, photo.width, photo.height) });
      if (!out) return toast(t('contacts.couldntCrop'));
      const size = { width: out.width, height: out.height };
      const ok = job.target === 'profile' ? await setAvatar(out.uri, size) : job.chatId ? await setGroupIcon(job.chatId, out.uri, size) : false;
      if (!ok) return;
      toast(job.target === 'profile' ? t('contacts.profileUpdated') : t('groups.iconUpdated'));
      guard.leave(nav.back);
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#000', paddingTop: insets.top + 12, paddingBottom: insets.bottom }}>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 17, textAlign: 'center', marginBottom: 8 }} color={colors.white}>
        {job.target === 'profile' ? t('contacts.cropProfile') : t('contacts.cropIcon')}
      </AppText>
      <CropStage
        uri={photo.uri}
        box={box}
        rect={rect}
        onRect={(r) => { setRect(r); setEdited(true); }}
        square
        busy={!!busy}
        onRotate={() => void rotate()}
        onReset={() => { setRect(centredSquare(photo.width / photo.height || 1)); setEdited(photo.uri !== job.uri); }}
        onCancel={nav.back}
        onDone={() => void done()}
      />
      {busy ? (
        <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <ActivityIndicator color={colors.white} size="large" />
          <AppText color={colors.white}>{busy}</AppText>
        </View>
      ) : null}
      {guard.dialog}
    </View>
  );
}
