import React, { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Modal, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Archive, Mic, Play, Repeat2, Trash2, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { StatusBackdrop, StatusWords } from '@/components/status/StatusLook';
import { StatusMusicLoop, StatusVideo, StatusVoice } from '@/components/status/StatusPlayback';
import { fmtDate, t } from '@/i18n';
import { nav } from '@/lib/nav';
import { setPendingPhotos, setPendingVideo } from '@/lib/pendingMedia';
import { archiveEnabled, statusArchive, useArchiveVersion, type ArchivedStatus } from '@/lib/statusArchiveStore';
import { STATUS_EDITOR } from '@/lib/statusEditor';
import { statusFontStyle } from '@/lib/statusStyle';
import { nowMs } from '@/lib/time';
import { viewerTime } from '@/services/api/mappers';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const GAP = 3;
const shortDate = (at: number) => fmtDate(at, { day: 'numeric', month: 'short' });

/** One archived status, small. */
function Tile({ e, size, onPress }: { e: ArchivedStatus; size: number; onPress: () => void }) {
  const uri = e.media ? statusArchive.uriOf(e.media.path) : undefined;
  const label = e.kind === 'text' ? t('status.textStatusA11y', { text: e.text ?? '' }) : e.kind === 'image' ? t('status.photoStatus') : e.kind === 'video' ? t('status.videoStatus') : t('status.voiceStatus');
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}, ${shortDate(e.at)}`}
      style={{ width: size, height: size * 1.5, backgroundColor: e.background ?? '#1F1F24', overflow: 'hidden', justifyContent: 'center' }}>
      {e.kind === 'text' ? (
        <>
          <StatusBackdrop background={e.background} style={e.style} />
          <AppText color="#fff" numberOfLines={5} style={[{ fontSize: 14, lineHeight: 18, padding: 8, textAlign: e.style?.align ?? 'center' }, statusFontStyle(e.font)]}>{e.text}</AppText>
        </>
      ) : e.kind === 'image' && uri ? (
        <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
      ) : (
        <View style={{ alignItems: 'center' }}>{e.kind === 'voice' ? <Mic size={28} color="#fff" /> : <Play size={28} color="#fff" fill="#fff" />}</View>
      )}
      <View style={{ position: 'absolute', left: 6, bottom: 6, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8, backgroundColor: 'rgba(0,0,0,0.45)' }}>
        <AppText color="#fff" style={{ fontSize: 11.5, fontFamily: fonts.medium }}>{shortDate(e.at)}</AppText>
      </View>
    </Pressable>
  );
}

/** My status › Archive: my own statuses, kept on this phone only. View, share again, delete one or all. */
export default function StatusArchive() {
  const { postStatus, toast } = useApp();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const version = useArchiveVersion();
  const [items, setItems] = useState<ArchivedStatus[] | null>(null);
  const [saving, setSaving] = useState(true);
  const [open, setOpen] = useState<ArchivedStatus | null>(null);
  const [confirm, setConfirm] = useState<'one' | 'all' | 'share' | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void statusArchive.list(nowMs()).catch(() => []).then((l) => { if (live) setItems(l); });
    return () => { live = false; };
  }, [version]);
  useEffect(() => { void archiveEnabled().then(setSaving).catch(() => undefined); }, []);

  const size = (width - GAP * 2) / 3;

  const removeOne = async () => {
    const e = open;
    setConfirm(null);
    if (!e) return;
    setOpen(null);
    await statusArchive.remove(e.id).catch(() => toast(t('status.couldntDelete')));
  };
  const removeAll = async () => {
    setConfirm(null);
    const n = await statusArchive.clear().catch(() => -1);
    toast(n < 0 ? t('status.couldntClear') : t('status.archiveCleared'));
  };
  /** photo / video → the editor (audience, schedule…); text / voice → posted as it was */
  const shareAgain = async () => {
    const e = open;
    setConfirm(null);
    if (!e || busy) return;
    setBusy(true);
    try {
      if ((e.kind === 'image' || e.kind === 'video') && e.media) {
        const uri = await statusArchive.copyOut(e.media.path);
        setOpen(null);
        if (e.kind === 'video') {
          setPendingVideo(STATUS_EDITOR, { uri, durationSec: e.durationSec });
          nav.push({ pathname: '/video-preview', params: { chatId: STATUS_EDITOR, target: 'status' } });
        } else {
          setPendingPhotos(STATUS_EDITOR, [{ uri, mimeType: e.media.mimeType }]);
          nav.push({ pathname: '/media-preview', params: { chatId: STATUS_EDITOR, target: 'status' } });
        }
        return;
      }
      const ok = e.kind === 'voice' && e.media
        ? await postStatus({ kind: 'voice', uri: await statusArchive.copyOut(e.media.path), mimeType: e.media.mimeType, background: e.background ?? '#5B3FD9', durationSec: e.durationSec ?? 10 })
        : e.kind === 'text'
          ? await postStatus({
            kind: 'text', text: e.text ?? '', background: e.background ?? '#5B3FD9', font: e.font, style: e.style,
            music: e.music ? { ...e.music, uri: await statusArchive.copyOut(e.music.path) } : undefined,
          })
          : false;
      if (ok) {
        toast(t('status.addedToStatus'));
        setOpen(null);
      }
    } catch {
      toast(t('status.couldntReadArchive'));
    } finally {
      setBusy(false);
    }
  };

  const mediaUri = open?.media ? statusArchive.uriOf(open.media.path) : undefined;
  return (
    <Screen>
      <Header title={t('status.statusArchive')} right={items?.length ? <IconButton icon={Trash2} label={t('status.deleteAll')} onPress={() => setConfirm('all')} /> : undefined} />
      <FlatList
        data={items ?? []}
        keyExtractor={(e) => e.id}
        numColumns={3}
        columnWrapperStyle={{ gap: GAP }}
        contentContainerStyle={{ gap: GAP, flexGrow: 1 }}
        renderItem={({ item }) => <Tile e={item} size={size} onPress={() => setOpen(item)} />}
        ListHeaderComponent={
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingVertical: 12, lineHeight: 18 }}>
            {saving ? t('status.archiveOnNote') : t('status.archiveOffNote')}
          </AppText>
        }
        ListEmptyComponent={items ? <EmptyState icon={Archive} title={t('status.noArchived')} sub={t('status.noArchivedSub')} /> : <ActivityIndicator style={{ marginTop: 40 }} color={colors.accentText} />}
        ListFooterComponent={<BottomInset extra={16} />}
      />

      <Modal visible={!!open} animationType="fade" onRequestClose={() => setOpen(null)} statusBarTranslucent>
        <View style={{ flex: 1, backgroundColor: '#000' }}>
          {open?.kind === 'video' && mediaUri ? (
            <StatusVideo uri={mediaUri} paused={!!confirm} label={t('status.archivedVideo')} overlayUrl={open.overlay ? statusArchive.uriOf(open.overlay.path) : undefined} />
          ) : open?.kind === 'voice' && mediaUri ? (
            <StatusVoice uri={mediaUri} personId="me" durationSec={open.durationSec ?? 10} background={open.background} paused={!!confirm} seed={open.id} />
          ) : open?.kind === 'image' && mediaUri ? (
            <Image source={{ uri: mediaUri }} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityLabel={t('status.archivedPhoto')} />
          ) : open?.kind === 'text' ? <StatusBackdrop background={open.background} style={open.style} /> : null}
          {open?.music ? <StatusMusicLoop key={open.id} music={{ uri: statusArchive.uriOf(open.music.path), startSec: open.music.startSec, durationSec: open.music.durationSec }} paused={!!confirm} /> : null}

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: insets.top + 8, paddingHorizontal: 8 }}>
            <IconButton icon={X} label={t('common.close')} color="#fff" onPress={() => setOpen(null)} />
            <AppText color="#fff" style={{ flex: 1, fontFamily: fonts.semibold, fontSize: 15 }}>{open ? viewerTime(open.at, nowMs()) : ''}</AppText>
          </View>
          <View pointerEvents="none" style={{ flex: 1, justifyContent: open?.kind === 'text' ? 'center' : 'flex-end', paddingHorizontal: 28, paddingBottom: 16 }}>
            {open?.kind === 'text' ? <StatusWords text={open.text ?? ''} font={open.font} style={open.style} />
              : open?.caption ? <AppText color="#fff" style={{ textAlign: 'center', fontSize: 17, fontFamily: fonts.medium, textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 8 }}>{open.caption}</AppText> : null}
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 16, paddingBottom: insets.bottom + 20, paddingTop: 8 }}>
            <Pressable onPress={() => setConfirm('share')} disabled={busy} accessibilityRole="button" accessibilityLabel={t('status.shareAgainA11y')}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, height: 48, paddingHorizontal: 20, borderRadius: 24, backgroundColor: pressed ? colors.accentTint : colors.accent })}>
              <Repeat2 size={20} color={colors.white} />
              <AppText color={colors.white} style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{t('status.shareAgain')}</AppText>
            </Pressable>
            <Pressable onPress={() => setConfirm('one')} accessibilityRole="button" accessibilityLabel={t('status.deleteFromArchive')}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, height: 48, paddingHorizontal: 20, borderRadius: 24, backgroundColor: pressed ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.15)' })}>
              <Trash2 size={20} color="#fff" />
              <AppText color="#fff" style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{t('common.delete')}</AppText>
            </Pressable>
          </View>
          <ConfirmDialog visible={confirm === 'one'} title={t('status.deleteFromArchiveTitle')} message={t('status.deleteFromArchiveMsg')}
            confirmLabel={t('common.delete')} onConfirm={() => void removeOne()} onCancel={() => setConfirm(null)} />
          <ConfirmDialog visible={confirm === 'share'} destructive={false} title={t('status.shareAgainTitle')}
            message={open?.kind === 'image' || open?.kind === 'video' ? t('status.shareAgainEditorMsg') : t('status.shareAgainPostMsg')}
            confirmLabel={open?.kind === 'image' || open?.kind === 'video' ? t('common.edit') : t('common.share')} onConfirm={() => void shareAgain()} onCancel={() => setConfirm(null)} />
        </View>
      </Modal>
      <ConfirmDialog visible={confirm === 'all'} title={t('status.deleteAllTitle')} message={t('status.deleteAllMsg')}
        confirmLabel={t('status.deleteAll')} onConfirm={() => void removeAll()} onCancel={() => setConfirm(null)} />
    </Screen>
  );
}
