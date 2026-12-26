import React, { useCallback, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import * as Sharing from 'expo-sharing';
import { Pause, Pencil, Play, Share2, Trash2, Video } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, EmptyState, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog } from '@/components/Sheets';
import type { RecordingRow } from '@/lib/storage/catalog';
import { getMediaStore, log } from '@/lib/storage/expo';
import { formatBytes } from '@/lib/storage/paths';
import { useApp } from '@/store/AppStore';
import { withSystemUi } from '@/lib/appLock';
import { shortDateTime, t } from '@/i18n';
import { colors, fonts } from '@/theme';

const dur = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** Call recordings — stored only in PingUp/Recordings (private), with play, rename, share, delete. */
export default function Recordings() {
  const { toast } = useApp();
  const store = getMediaStore();
  const [rows, setRows] = useState<RecordingRow[] | null>(null);
  const [playing, setPlaying] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<RecordingRow | null>(null);
  const [title, setTitle] = useState('');
  const [deleting, setDeleting] = useState<RecordingRow | null>(null);
  const player = useAudioPlayer(null, { updateInterval: 250 });
  const status = useAudioPlayerStatus(player);

  const refresh = useCallback(async () => { setRows(store ? await store.listRecordings().catch(() => []) : []); }, [store]);
  useFocusEffect(useCallback(() => { void refresh(); return () => player.pause(); }, [refresh, player]));
  /** what's playing now (a finished clip counts as stopped) */
  const current = status.didJustFinish ? null : playing;

  const toggle = (r: RecordingRow) => {
    if (!store) return;
    if (current === r.id) {
      player.pause();
      setPlaying(null);
      return;
    }
    void setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    player.replace({ uri: store.recordingUri(r) });
    player.play();
    setPlaying(r.id);
  };
  const share = async (r: RecordingRow) => {
    if (!store) return;
    try {
      await withSystemUi(() => Sharing.shareAsync(store.recordingUri(r), { mimeType: r.mime_type, dialogTitle: r.title }));
    } catch (e) {
      log.warn('recording_share_failed', { err: e });
    }
  };
  const saveTitle = async () => {
    if (!store || !renaming) return;
    if (await store.renameRecording(renaming.id, title)) toast(t('storage.renamed'));
    setRenaming(null);
    await refresh();
  };
  const remove = async () => {
    if (!store || !deleting) return;
    if (current === deleting.id) { player.pause(); setPlaying(null); }
    await store.deleteRecording(deleting.id);
    setDeleting(null);
    toast(t('storage.recDeleted'));
    await refresh();
  };

  return (
    <Screen>
      <Header title={t('storage.callRecordings')} subtitle={t('storage.recSub')} />
      <FlatList
        contentContainerStyle={{ flexGrow: 1 }}
        data={rows ?? []}
        keyExtractor={(r) => String(r.id)}
        ListEmptyComponent={rows ? <EmptyState title={t('storage.noRecordings')} sub={t('storage.noRecordingsSub')} /> : undefined}
        renderItem={({ item: r }) => (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10 }}>
            <IconButton icon={current === r.id && status.playing ? Pause : Play} label={current === r.id ? t('storage.pause') : t('storage.playName', { name: r.title })} onPress={() => toggle(r)} bg={colors.accent} color={colors.white} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                {r.media === 'video' ? <Video size={13} color={colors.textSecondary} /> : null}
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 15, flexShrink: 1 }} numberOfLines={1}>{r.title}</AppText>
              </View>
              <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>
                {`${r.peer_name ? `${r.peer_name} · ` : ''}${dur(r.duration_sec)} · ${formatBytes(r.size)} · ${shortDateTime(r.created_at)}`}
              </AppText>
            </View>
            <IconButton icon={Pencil} label={t('storage.renameName', { name: r.title })} size={18} color={colors.textSecondary} onPress={() => { setTitle(r.title); setRenaming(r); }} />
            <IconButton icon={Share2} label={t('storage.shareName', { name: r.title })} size={18} color={colors.textSecondary} onPress={() => void share(r)} />
            <IconButton icon={Trash2} label={t('storage.deleteName', { name: r.title })} size={18} color={colors.danger} onPress={() => setDeleting(r)} />
          </View>
        )}
        ListFooterComponent={<BottomInset extra={16} />}
      />
      <BottomSheet visible={!!renaming} onClose={() => setRenaming(null)} title={t('storage.renameTitle')}>
        <View style={{ paddingHorizontal: 20, gap: 14, paddingBottom: 8 }}>
          <Field value={title} onChangeText={setTitle} maxLength={60} autoFocus placeholder={t('storage.recName')} returnKeyType="done" onSubmitEditing={() => void saveTitle()} />
          <Button title={t('common.save')} onPress={() => void saveTitle()} disabled={!title.trim()} />
        </View>
      </BottomSheet>
      <ConfirmDialog
        visible={!!deleting}
        title={t('storage.deleteRecTitle')}
        message={t('storage.deleteRecMsg')}
        confirmLabel={t('common.delete')}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void remove()}
      />
    </Screen>
  );
}
