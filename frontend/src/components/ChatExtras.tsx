/** Link preview cards, stickers, sticker packs, the GIF / sticker search panel and the message request bar. */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Linking, Pressable, ScrollView, TextInput, View } from 'react-native';
import { Link2, Plus, Search, Settings2, ShieldAlert, Sticker as StickerIcon, X } from 'lucide-react-native';
import type { LinkPreview, Message } from '@/data/types';
import { firstUrl, hostOf, safeUrl } from '@/lib/linkPreview';
import { fetchLinkPreview, useLinkPreviewsOn } from '@/lib/linkPreviewFetch';
import { downloadGif, gifConfig, gifHeaders, proxyUrl, searchGifs, type GifItem, type GifKind } from '@/lib/gifSearch';
import { addReceivedPack, readPackFile, restoreStickerFiles, stickerUri, useStickerPacks } from '@/lib/stickerStore';
import { STICKER_PX, type PackFile, type Sticker } from '@/lib/stickers';
import { nav } from '@/lib/nav';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { IconButton } from './IconButton';
import { useBubbleWidth } from './bubbleWidth';
import { useLocalMedia, useMediaLoader } from './MediaBits';
import { MediaLoader } from './MediaLoader';
import { useApp } from '@/store/AppStore';

/* ------------------------------ link previews ------------------------------ */
export function LinkPreviewCard({ preview, loading, onClose, onLongPress, inBubble }: { preview?: LinkPreview | null; loading?: boolean; onClose?: () => void; onLongPress?: () => void; inBubble?: boolean }) {
  if (!preview && !loading) return null;
  const open = () => { if (preview && inBubble) void Linking.openURL(preview.url).catch(() => undefined); };
  return (
    <Pressable onPress={inBubble ? open : undefined} onLongPress={onLongPress} delayLongPress={350} accessibilityRole={inBubble ? 'link' : undefined}
      accessibilityLabel={preview ? [preview.title, preview.siteName ?? hostOf(preview.url)].filter(Boolean).join(', ') : t('msgExtras.loadingPreview')}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8, marginBottom: inBubble ? 6 : 6, marginHorizontal: inBubble ? 0 : 4, borderRadius: 12,
        backgroundColor: inBubble ? 'rgba(0,0,0,0.18)' : colors.surface, borderWidth: inBubble ? 0 : 1, borderColor: colors.border, maxWidth: inBubble ? 280 : undefined }}>
      {preview?.image ? <Image source={{ uri: preview.image }} style={{ width: 56, height: 56, borderRadius: 8 }} resizeMode="cover" accessibilityIgnoresInvertColors />
        : <View style={{ width: 40, height: 40, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.raised }}>{loading ? <ActivityIndicator size="small" color={colors.accentText} /> : <Link2 size={18} color={colors.textSecondary} />}</View>}
      <View style={{ flex: 1, minWidth: 0 }}>
        {preview ? (
          <>
            {preview.title ? <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} numberOfLines={2}>{preview.title}</AppText> : null}
            {preview.description ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={2}>{preview.description}</AppText> : null}
            <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{preview.siteName ?? hostOf(preview.url)}</AppText>
          </>
        ) : <AppText variant="caption" color={colors.textSecondary}>{t('msgExtras.gettingPreview')}</AppText>}
      </View>
      {onClose ? <IconButton icon={X} label={t('msgExtras.removePreview')} size={16} box={30} color={colors.textSecondary} onPress={onClose} /> : null}
    </Pressable>
  );
}

/* ------------------------------ stickers in chats ------------------------------ */
export const STICKER_BOX = 150;
/** a received / sent sticker: no bubble, just the picture */
export function StickerBody({ m, onLongPress, meta }: { m: Message; onLongPress?: () => void; meta?: React.ReactNode }) {
  const local = useLocalMedia(m);
  const { uri, expired, needsDownload, downloadFailed, download } = local;
  // failed: tap to try again (sending or loading)
  const retry = useMediaLoader(m, local);
  return (
    <Pressable onPress={needsDownload || downloadFailed ? download : retry?.kind === 'retry' ? retry.onPress : undefined} onLongPress={onLongPress} delayLongPress={350} accessibilityRole="image" accessibilityLabel={t('msgExtras.sticker')}
      style={{ width: STICKER_BOX, height: STICKER_BOX, alignItems: 'center', justifyContent: 'center' }}>
      {uri && !expired ? <Image source={{ uri }} style={{ width: STICKER_BOX, height: STICKER_BOX }} resizeMode="contain" />
        : <View style={{ width: STICKER_BOX, height: STICKER_BOX, borderRadius: 20, backgroundColor: 'rgba(127,127,127,0.18)', alignItems: 'center', justifyContent: 'center' }}>
          {downloadFailed ? <AppText variant="caption" color={colors.danger}>{t('bubble.downloadFailed')}</AppText> : needsDownload ? <AppText variant="caption" color={colors.textSecondary}>{t('msgExtras.tapToLoad')}</AppText> : expired ? <AppText variant="caption" color={colors.textSecondary}>{t('msgExtras.noLongerAvailable')}</AppText> : <ActivityIndicator color={colors.accentText} />}
        </View>}
      {uri && !expired && retry?.kind === 'retry' ? <View style={{ position: 'absolute' }}><MediaLoader state={retry} /></View> : null}
      {meta ? <View style={{ position: 'absolute', right: 2, bottom: 2, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10, backgroundColor: 'rgba(0,0,0,0.45)' }}>{meta}</View> : null}
    </Pressable>
  );
}

/** a shared pack: a few of its stickers and "Add pack" */
export function StickerPackCard({ m, onLongPress }: { m: Message; onLongPress?: () => void }) {
  const local = useLocalMedia(m, { auto: true });
  const boxWidth = useBubbleWidth(250);
  const retry = useMediaLoader(m, local);
  const toLoad = local.needsDownload || local.downloadFailed;
  const [pack, setPack] = useState<PackFile | null | undefined>(undefined);
  const [state, setState] = useState<'idle' | 'busy' | 'added' | 'have' | 'full' | 'invalid' | 'failed'>('idle');
  const packs = useStickerPacks();
  useEffect(() => {
    if (!local.uri?.startsWith('file:')) return;
    let live = true;
    void readPackFile(local.uri).then((p) => { if (live) setPack(p); });
    return () => { live = false; };
  }, [local.uri]);
  const have = !!pack && packs.some((p) => p.id === pack.id);
  const add = async () => {
    if (!pack) return toLoad ? local.download() : undefined;
    setState('busy');
    setState(await addReceivedPack(pack).catch(() => 'failed' as const));
  };
  return (
    <Pressable onLongPress={onLongPress} delayLongPress={350} style={{ width: boxWidth, gap: 8, paddingVertical: 2 }}>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} numberOfLines={1}>{pack ? pack.name : t('msgExtras.stickerPack')}</AppText>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        {(pack?.stickers ?? []).slice(0, 4).map((s) => <Image key={s.id} source={{ uri: `data:${s.mime};base64,${s.data}` }} style={{ width: 56, height: 56 }} resizeMode="contain" />)}
        {pack === undefined ? (local.downloadFailed ? <AppText variant="caption" color={colors.danger}>{t('bubble.downloadFailed')}</AppText> : toLoad ? null : <ActivityIndicator color={colors.accentText} />) : pack === null ? <AppText variant="caption" color={colors.danger}>{t('msgExtras.invalidPack')}</AppText> : null}
      </View>
      {pack ? <AppText variant="caption" color={colors.textSecondary}>{t('msgExtras.stickerCount', { count: pack.stickers.length })}</AppText> : null}
      {m.senderId === 'me' && retry?.kind === 'retry' ? <MediaLoader state={retry} /> : null}
      {m.senderId !== 'me' && pack !== null ? (
        <Pressable onPress={() => void add()} disabled={have || state === 'busy'} accessibilityRole="button"
          style={({ pressed }) => ({ alignItems: 'center', paddingVertical: 8, borderRadius: 10, backgroundColor: have ? 'rgba(127,127,127,0.18)' : pressed ? colors.pressed : colors.accent })}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={have ? colors.textSecondary : colors.white}>
            {have || state === 'added' ? t('msgExtras.added') : state === 'busy' ? t('msgExtras.adding') : state === 'full' ? t('msgExtras.addFailedFull') : state === 'invalid' ? t('msgExtras.invalidPack') : state === 'failed' ? t('msgExtras.couldntDoThat') : toLoad ? t('msgExtras.downloadPack') : t('msgExtras.addPack')}
          </AppText>
        </Pressable>
      ) : null}
    </Pressable>
  );
}

/** Sticker tab of the emoji panel: my packs. */
export function StickerPanel({ onSend, chatId }: { onSend: (packId: string, s: Sticker, uri: string) => void; chatId?: string }) {
  const packs = useStickerPacks();
  const [packId, setPackId] = useState<string | null>(null);
  useEffect(() => { void restoreStickerFiles(); }, []);
  const pack = packs.find((p) => p.id === packId) ?? packs[0];
  if (!packs.length) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 20 }}>
        <AppText style={{ textAlign: 'center' }} color={colors.textSecondary}>{t('msgExtras.makePacksHint')}</AppText>
        <Pressable onPress={() => nav.push({ pathname: '/sticker-packs', params: chatId ? { chatId } : {} })} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 20, backgroundColor: pressed ? colors.pressed : colors.accent })}>
          <Plus size={16} color={colors.white} />
          <AppText style={{ fontFamily: fonts.semibold }} color={colors.white}>{t('msgExtras.createAPack')}</AppText>
        </Pressable>
      </View>
    );
  }
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={{ gap: 4, paddingHorizontal: 6, paddingVertical: 4 }} style={{ flex: 1 }}>
          {packs.map((p) => (
            <Pressable key={p.id} onPress={() => setPackId(p.id)} accessibilityRole="tab" accessibilityLabel={p.name} accessibilityState={{ selected: p.id === pack?.id }}
              style={{ padding: 3, borderRadius: 10, borderWidth: 2, borderColor: p.id === pack?.id ? colors.accentText : 'transparent' }}>
              {p.stickers[0] ? <Image source={{ uri: stickerUri(p.id, p.stickers[0]) }} style={{ width: 30, height: 30 }} resizeMode="contain" /> : <View style={{ width: 30, height: 30 }} />}
            </Pressable>
          ))}
        </ScrollView>
        <IconButton icon={Settings2} label={t('msgExtras.stickerPacks')} size={18} box={36} color={colors.textSecondary} onPress={() => nav.push({ pathname: '/sticker-packs', params: chatId ? { chatId } : {} })} />
      </View>
      <ScrollView keyboardShouldPersistTaps="always" nestedScrollEnabled contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', padding: 4 }}>
        {pack?.stickers.map((s) => {
          const uri = stickerUri(pack.id, s);
          return (
            <Pressable key={s.id} onPress={() => onSend(pack.id, s, uri)} accessibilityRole="button" accessibilityLabel={t('msgExtras.sendStickerFrom', { pack: pack.name })}
              style={({ pressed }) => ({ width: '25%', aspectRatio: 1, padding: 6, borderRadius: 12, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
              <Image source={{ uri }} style={{ width: '100%', height: '100%' }} resizeMode="contain" />
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** GIF / sticker search tab (through Vaanio's server). */
/** one tap to popular topics (search words go to the GIF provider in English, which it understands best) */
const GIF_TOPICS: Record<GifKind, string[]> = {
  gifs: ['meme', 'lol', 'love', 'sad', 'wow', 'thank you', 'bye', 'dance'],
  stickers: ['meme', 'lol', 'love', 'cute', 'sad', 'wow', 'hi', 'ok'],
};

export function GifPanel({ kind, onPick, provider }: { kind: GifKind; onPick: (item: GifItem, file: { uri: string; mimeType: string; width: number; height: number }) => void; provider: string | null }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<GifItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'idle' | 'error'>('loading');
  const [busy, setBusy] = useState<string | null>(null);
  const { toast } = useApp();
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  const gen = useRef(0);
  useEffect(() => { void gifHeaders().then(setHeaders).catch(() => setHeaders({})); }, []);
  useEffect(() => {
    const mine = ++gen.current;
    const timer = setTimeout(() => {
      searchGifs(q, kind).then((p) => { if (gen.current === mine) { setItems(p.items); setNext(p.next); setState('idle'); } }, () => { if (gen.current === mine) setState('error'); });
    }, q ? 400 : 0);
    return () => clearTimeout(timer);
  }, [q, kind]);
  const more = () => {
    if (!next || state === 'loading') return;
    const mine = gen.current;
    searchGifs(q, kind, next).then((p) => { if (gen.current === mine) { setItems((cur) => [...cur, ...p.items.filter((x) => !cur.some((c) => c.id === x.id))]); setNext(p.next); } }, () => undefined);
  };
  const pick = async (it: GifItem) => {
    if (busy) return;
    setBusy(it.id);
    try {
      onPick(it, await downloadGif(it));
    } catch {
      // the grid stays: say why nothing was sent
      toast(t(kind === 'gifs' ? 'errors.gifFailed' : 'errors.stickerFailed'));
    } finally {
      setBusy(null);
    }
  };
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: 6, marginVertical: 4, paddingHorizontal: 10, borderRadius: 18, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
        <Search size={15} color={colors.textSecondary} />
        <TextInput value={q} onChangeText={(v) => { setQ(v); setState('loading'); }} placeholder={kind === 'gifs' ? t('msgExtras.searchGifs') : t('msgExtras.searchStickers')} placeholderTextColor={colors.textSecondary} maxLength={100}
          style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 14, paddingVertical: 6 }} accessibilityLabel={kind === 'gifs' ? t('msgExtras.searchGifs') : t('msgExtras.searchStickers')} />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 6, paddingHorizontal: 6, paddingBottom: 4 }}>
        {['', ...GIF_TOPICS[kind]].map((topic) => {
          const on = q.trim().toLowerCase() === topic;
          return (
            <Pressable key={topic || 'trending'} onPress={() => { if (!on) { setQ(topic); setState('loading'); } }} accessibilityRole="button" accessibilityState={{ selected: on }}
              style={{ paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, backgroundColor: on ? colors.accent : colors.surface, borderWidth: 1, borderColor: on ? colors.accent : colors.border }}>
              <AppText style={{ fontSize: 13, fontFamily: fonts.medium }} color={on ? colors.white : colors.text}>{topic || t('msgExtras.gifTrending')}</AppText>
            </Pressable>
          );
        })}
      </ScrollView>
      {state === 'error' && !items.length ? <AppText style={{ textAlign: 'center', marginTop: 30 }} color={colors.textSecondary}>{t('msgExtras.couldntLoad')}</AppText>
        : state === 'loading' && !items.length ? <ActivityIndicator style={{ marginTop: 30 }} color={colors.accentText} />
          : !items.length ? <AppText style={{ textAlign: 'center', marginTop: 30 }} color={colors.textSecondary}>{t('msgExtras.nothingFound')}</AppText>
            : headers ? (
              <FlatList data={items} keyExtractor={(i) => i.id} numColumns={3} onEndReached={more} onEndReachedThreshold={0.5} keyboardShouldPersistTaps="always" nestedScrollEnabled
                renderItem={({ item }) => {
                  const uri = proxyUrl(item.preview.url);
                  return (
                    <Pressable onPress={() => void pick(item)} accessibilityRole="button" accessibilityLabel={item.title || (kind === 'gifs' ? 'GIF' : t('msgExtras.sticker'))} style={{ width: '33.33%', aspectRatio: 1, padding: 2 }}>
                      {uri ? <Image source={{ uri, headers }} style={{ width: '100%', height: '100%', borderRadius: 6, backgroundColor: kind === 'gifs' ? colors.raised : 'transparent' }} resizeMode={kind === 'gifs' ? 'cover' : 'contain'} /> : null}
                      {busy === item.id ? <View style={{ position: 'absolute', top: 2, left: 2, right: 2, bottom: 2, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.35)', borderRadius: 6 }}><ActivityIndicator color={colors.white} /></View> : null}
                    </Pressable>
                  );
                }} />
            ) : null}
      {provider === 'giphy' ? <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'right', marginRight: 8, fontSize: 10 }}>Powered by GIPHY</AppText>
        : provider === 'klipy' ? <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'right', marginRight: 8, fontSize: 10 }}>Powered by KLIPY</AppText> : null}
    </View>
  );
}

/* ------------------------------ message requests ------------------------------ */
/** in place of the composer while a chat is a message request */
export function RequestBar({ name, bottomInset, onAccept, onDelete, onBlockReport }: { name: string; bottomInset: number; onAccept: () => void; onDelete: () => void; onBlockReport: () => void }) {
  const btn = (label: string, onPress: () => void, tone: 'danger' | 'plain' | 'accent') => (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => ({ flex: 1, alignItems: 'center', paddingVertical: 11, borderRadius: 12, backgroundColor: tone === 'accent' ? (pressed ? colors.pressed : colors.accent) : pressed ? colors.raised : colors.surface, borderWidth: tone === 'accent' ? 0 : 1, borderColor: colors.border })}>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={tone === 'accent' ? colors.white : tone === 'danger' ? colors.danger : colors.text}>{label}</AppText>
    </Pressable>
  );
  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: bottomInset + 12, gap: 10, backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.border }}>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
        <ShieldAlert size={18} color={colors.textSecondary} />
        <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1 }}>
          {t('msgExtras.requestNotice', { name })}
        </AppText>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {btn(t('msgExtras.blockReport'), onBlockReport, 'danger')}
        {btn(t('common.delete'), onDelete, 'plain')}
        {btn(t('msgExtras.accept'), onAccept, 'accent')}
      </View>
    </View>
  );
}

/* ------------------------------ composer wiring ------------------------------ */
/** Link preview for what's being typed, plus the sticker / GIF tabs of the emoji panel. */
export function useComposerExtras(chatId: string | undefined, text: string, send: { sticker: (uri: string, mime: string, w: number, h: number, pack?: string) => void; gif: (uri: string, w: number, h: number) => void }) {
  const previewsOn = useLinkPreviewsOn();
  const [done, setDone] = useState<{ url: string; preview: LinkPreview | null } | null>(null);
  const [dismissedIn, setDismissed] = useState<{ chatId?: string; urls: string[] }>({ urls: [] });
  const dismissed = dismissedIn.chatId === chatId ? dismissedIn.urls : [];
  const [gifs, setGifs] = useState<{ enabled: boolean; provider: string | null }>({ enabled: false, provider: null });
  useEffect(() => { void gifConfig().then(setGifs); }, []);
  const url = previewsOn ? firstUrl(text) : null;
  const wanted = url && safeUrl(url) && !dismissed.includes(url) ? url : null;
  // the card being made / made for the link typed now (no card when the site gave nothing)
  const card = !wanted ? null : done?.url === wanted ? (done.preview ? { url: wanted, preview: done.preview, loading: false } : null) : { url: wanted, preview: null, loading: true };
  useEffect(() => {
    if (!wanted || done?.url === wanted) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      void fetchLinkPreview(wanted, ctrl.signal).then((p) => { if (!ctrl.signal.aborted) setDone({ url: wanted, preview: p }); });
    }, 700);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  const above = card ? <LinkPreviewCard preview={card.preview} loading={card.loading} onClose={() => setDismissed({ chatId, urls: [...dismissed, card.url] })} /> : null;
  const panelTabs = [
    { key: 'stickers', label: t('msgExtras.stickersTab'), icon: <StickerIcon size={20} color={colors.text} />, render: () => <StickerPanel chatId={chatId} onSend={(pack, s, uri) => send.sticker(uri, s.mime, STICKER_PX, STICKER_PX, pack)} /> },
    ...(gifs.enabled ? [
      { key: 'gifs', label: t('msgExtras.gifsTab'), icon: <AppText style={{ fontFamily: fonts.semibold, fontSize: 12 }}>GIF</AppText>, render: () => <GifPanel kind="gifs" provider={gifs.provider} onPick={(_, f) => send.gif(f.uri, f.width, f.height)} /> },
      { key: 'gifstickers', label: t('msgExtras.searchStickers'), icon: <Search size={18} color={colors.text} />, render: () => <GifPanel kind="stickers" provider={gifs.provider} onPick={(_, f) => send.sticker(f.uri, f.mimeType, f.width, f.height)} /> },
    ] : []),
  ];
  return {
    above,
    panelTabs,
    /** the card to send with this text (only when it's ready and still matches) */
    previewFor: (body: string) => (card?.preview && body.includes(card.url) ? card.preview : undefined),
    clear: () => setDone(null),
  };
}
