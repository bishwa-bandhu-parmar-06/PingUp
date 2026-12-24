import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { Plus, Send, Sticker as StickerIcon, Trash2, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, EmptyState } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog } from '@/components/Sheets';
import { withSystemUi } from '@/lib/appLock';
import { addToPack, createPack, deletePack, exportPack, removeSticker, restoreStickerFiles, stickerUri, useStickerPacks } from '@/lib/stickerStore';
import { fitsBackup, MAX_PER_PACK, PACK_MIME, type StickerPack } from '@/lib/stickers';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';
import { errorText } from '@/services/api';

/** Pick pictures one at a time with a square crop (the system photo picker: no storage permission). */
async function pickSquare(): Promise<string | null> {
  const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1, exif: false })).catch(() => null);
  return r && !r.canceled ? r.assets[0]?.uri ?? null : null;
}

/** My sticker packs: make one from my own pictures, add / remove stickers, share a whole pack to a chat. */
export default function StickerPacks() {
  const { chatId } = useLocalSearchParams<{ chatId?: string }>();
  const { state, toast, sendMedia } = useApp();
  const packs = useStickerPacks();
  const chat = chatId ? state.chats.find((c) => c.id === chatId) : undefined;
  const [making, setMaking] = useState<{ name: string; picked: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [delAsk, setDelAsk] = useState<StickerPack | null>(null);
  /** hold on a sticker: asked first (it can't be undone) */
  const [stickerAsk, setStickerAsk] = useState<{ pack: string; sticker: string } | null>(null);
  useEffect(() => { void restoreStickerFiles(); }, []);

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      toast(errorText(e, t('common.somethingWrong'), { local: true }));
    } finally {
      setBusy(false);
    }
  };
  const share = (p: StickerPack) => void run(async () => {
    if (!chat) return;
    const f = await exportPack(p.id);
    if (sendMedia(chat.id, { kind: 'document', uri: f.uri, mimeType: PACK_MIME, fileName: f.fileName })) toast(t('msgExtras.sentPackTo', { pack: p.name, chat: chat.title }));
  });

  return (
    <Screen>
      <Header title={t('msgExtras.stickerPacks')} subtitle={chat ? t('msgExtras.shareTo', { chat: chat.title }) : undefined}
        right={<IconButton icon={Plus} label={t('msgExtras.createAPack')} onPress={() => setMaking({ name: '', picked: [] })} />} />
      {!packs.length ? (
        <EmptyState icon={StickerIcon} title={t('msgExtras.noPacks')} sub={t('msgExtras.noPacksSub')} />
      ) : (
        <ScrollView contentContainerStyle={{ padding: 12, gap: 12 }}>
          {packs.map((p) => (
            <View key={p.id} style={{ padding: 12, borderRadius: 16, gap: 10, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <View style={{ flex: 1 }}>
                  <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} numberOfLines={1}>{p.name}</AppText>
                  <AppText variant="caption" color={colors.textSecondary}>{t(p.origin === 'added' ? 'msgExtras.packCountAdded' : 'msgExtras.packCount', { n: p.stickers.length, max: MAX_PER_PACK })}</AppText>
                </View>
                {chat ? <IconButton icon={Send} label={t('msgExtras.sharePack', { name: p.name })} color={colors.accentText} onPress={() => share(p)} /> : null}
                {p.origin === 'mine' && p.stickers.length < MAX_PER_PACK ? <IconButton icon={Plus} label={t('msgExtras.addSticker')} onPress={() => void (async () => { const uri = await pickSquare(); if (uri) await run(() => addToPack(p.id, [uri])); })()} /> : null}
                <IconButton icon={Trash2} label={t('msgExtras.deletePackLabel', { name: p.name })} color={colors.danger} onPress={() => setDelAsk(p)} />
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {p.stickers.map((s) => (
                  <Pressable key={s.id} onLongPress={p.origin === 'mine' ? () => setStickerAsk({ pack: p.id, sticker: s.id }) : undefined} accessibilityRole="image" accessibilityLabel={t('msgExtras.sticker')} accessibilityHint={p.origin === 'mine' ? t('msgExtras.holdToRemove') : undefined}>
                    <Image source={{ uri: stickerUri(p.id, s) }} style={{ width: 64, height: 64 }} resizeMode="contain" />
                  </Pressable>
                ))}
              </View>
            </View>
          ))}
          <AppText variant="caption" color={colors.textSecondary}>
            {`${fitsBackup(packs) ? t('msgExtras.backupFits') : t('msgExtras.backupTooBig')} ${t('msgExtras.stickersEncrypted')}`}
          </AppText>
          {!chat ? <AppText variant="caption" color={colors.textSecondary}>{t('msgExtras.howToShare')}</AppText> : null}
          <BottomInset />
        </ScrollView>
      )}
      {busy ? <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.3)' }}><ActivityIndicator size="large" color={colors.white} /></View> : null}

      <BottomSheet visible={!!making} onClose={() => setMaking(null)} title={t('msgExtras.newPack')}>
        {making ? (
          <View style={{ padding: 16, gap: 12 }}>
            <TextInput value={making.name} onChangeText={(name) => setMaking({ ...making, name })} placeholder={t('msgExtras.packName')} placeholderTextColor={colors.textSecondary} maxLength={40}
              accessibilityLabel={t('msgExtras.packName')} style={{ color: colors.text, fontFamily: fonts.regular, fontSize: 15.5, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border }} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {making.picked.map((uri) => (
                <View key={uri}>
                  <Image source={{ uri }} style={{ width: 64, height: 64, borderRadius: 8 }} />
                  <Pressable onPress={() => setMaking({ ...making, picked: making.picked.filter((x) => x !== uri) })} accessibilityRole="button" accessibilityLabel={t('common.remove')}
                    style={{ position: 'absolute', top: -6, right: -6, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.raised }}>
                    <X size={13} color={colors.text} />
                  </Pressable>
                </View>
              ))}
              {making.picked.length < MAX_PER_PACK ? (
                <Pressable onPress={() => void (async () => { const uri = await pickSquare(); if (uri) setMaking((m) => (m ? { ...m, picked: [...m.picked, uri] } : m)); })()} accessibilityRole="button" accessibilityLabel={t('msgExtras.addPicture')}
                  style={{ width: 64, height: 64, borderRadius: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}>
                  <Plus size={22} color={colors.textSecondary} />
                </Pressable>
              ) : null}
            </View>
            <Button title={t('msgExtras.createPack')} disabled={busy || !making.name.trim() || !making.picked.length}
              onPress={() => { const m = making; setMaking(null); void run(() => createPack(m.name, m.picked)); }} />
          </View>
        ) : null}
      </BottomSheet>
      <ConfirmDialog visible={!!delAsk} title={t('msgExtras.deletePackTitle', { name: delAsk?.name ?? '' })} message={t('msgExtras.deletePackBody')} confirmLabel={t('common.delete')}
        onConfirm={() => { const p = delAsk; setDelAsk(null); if (p) void deletePack(p.id); }} onCancel={() => setDelAsk(null)} />
      <ConfirmDialog visible={!!stickerAsk} title={t('more.removeStickerTitle')} message={t('more.removeStickerBody')} confirmLabel={t('common.remove')}
        onConfirm={() => { const a = stickerAsk; setStickerAsk(null); if (a) void run(() => removeSticker(a.pack, a.sticker)); }} onCancel={() => setStickerAsk(null)} />
    </Screen>
  );
}
