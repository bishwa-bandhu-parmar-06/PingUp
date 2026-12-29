import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Image, Pressable, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Check, CornerUpRight, ImageOff, Play, Video as VideoIcon } from 'lucide-react-native';
import type { Message } from '@/data/types';
import { decryptMedia } from '@/lib/e2ee/media';
import { albumTiles } from '@/lib/imageSize';
import { docBadge, shortFileName } from '@/lib/mediaLayout';
import { openWithDefaultApp, shareFile } from '@/lib/openFile';
import { formatBytes } from '@/lib/storage/paths';
import { getMediaStore, log } from '@/lib/storage/expo';
import { transfers } from '@/lib/transfers';
import { useBubbleApp } from '@/store/AppStore';
import { colors, fonts, radii, rgba } from '@/theme';
import { AppText } from './AppText';
import { ParkScene } from './Illustrations';
import { LiveVoiceNote, PendingVoiceNote, VoiceNote } from './VoiceNote';
import { MediaLoader, type LoaderState } from './MediaLoader';
import { useBubbleWidth } from './bubbleWidth';
import { t } from '@/i18n';
import { requireOnline } from '@/lib/connectivity';
import { autoDownloadAllowed } from '@/lib/dataSettingsCore';
import { isQuietChat } from '@/lib/messageRequests';
import { getVideoKit } from '@/lib/videoKit';

const noop = () => () => {};
const zero = () => 0;

/** Width of a photo bubble's image (WhatsApp-like: most of the row, never the whole screen). */
export const PHOTO_W = 264;
/** Inset between the bubble edge and the photo. */
export const PHOTO_PAD = 3;

type Fetch = 'idle' | 'busy' | 'failed' | 'cancelled';

/** Where to show a message's file from: the phone's Vaanio folder first, then the network. */
export function useLocalMedia(m: Message, { auto: wanted = true }: { auto?: boolean } = {}) {
  // Settings › Storage and data › Media auto-download decides, per network and type
  // never in a message request (until it's accepted)
  const [auto] = useState(() => wanted && autoDownloadAllowed(m.media?.mimeType) && !isQuietChat(m.chatId));
  const store = getMediaStore();
  useSyncExternalStore(store?.subscribe ?? noop, store?.version ?? zero);
  const media = m.media;
  const local = media && store ? store.localUri({ id: m.server ? m.id : undefined, clientId: m.clientId, url: media.url }) : undefined;
  const canFetch = !!store && !!media?.url && !local && !media.expired && m.senderId !== 'me' && !m.deleted && !!m.server;
  const [fetch, setFetch] = useState<Fetch>('idle');
  /** which download attempt is current: a cancelled one's late result is ignored */
  const gen = useRef(0);

  /** fetch → verify + decrypt → save; the outcome lands in `fetch` */
  const run = useCallback(() => {
    if (!canFetch || !store || !media?.url) return;
    const enc = media.enc;
    const mine = ++gen.current;
    void store
      .ensureReceived({ messageId: m.id, chatId: m.chatId, url: media.url, mimeType: media.mimeType, fileName: media.fileName, moreUrls: enc?.parts?.map((p) => p.url), decrypt: enc ? (blob) => decryptMedia(blob, enc) : undefined })
      .then((uri) => { if (gen.current === mine) setFetch(uri ? 'idle' : 'failed'); }, () => { if (gen.current === mine) setFetch('failed'); });
  }, [canFetch, store, media, m.id, m.chatId]);
  const download = useCallback(() => {
    // tapped ↓ with no connection: say so, keep the ↓ for later
    if (!requireOnline()) return;
    setFetch('busy');
    run();
  }, [run]);

  // photos and voice notes download on their own (documents wait for a tap)
  useEffect(() => {
    if (auto && canFetch) run();
  }, [auto, canFetch, m.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // never hand the raw URL of an encrypted file to an <Image> (it would be ciphertext)
  const uri = local ?? media?.localUri ?? (media?.expired || media?.enc ? undefined : media?.url);
  return {
    uri,
    expired: !!media?.expired && !local && !media?.localUri,
    downloading: canFetch && (fetch === 'busy' || (auto && fetch === 'idle')),
    /** received, not on the phone yet (tap to download) */
    needsDownload: canFetch && (fetch === 'cancelled' || (fetch === 'idle' && !auto)),
    downloadFailed: canFetch && fetch === 'failed',
    download,
    /** ✕ while downloading: the download is dropped (not decrypted / saved) and ↓ shows again */
    cancelDownload: () => { gen.current += 1; store?.cancelReceive?.(m.id); setFetch('cancelled'); },
  };
}

/** Which loader (if any) a media bubble shows — derived only from real work in progress. */
export function useMediaLoader(m: Message, local: ReturnType<typeof useLocalMedia>, labels: { size?: string } = {}): LoaderState | null {
  const { retrySend } = useBubbleApp();
  useSyncExternalStore(transfers.subscribe, transfers.version);
  const t = transfers.get(m.id);
  if (m.senderId === 'me') {
    if (t) return { kind: 'active', direction: 'up', progress: t.progress, onCancel: t.cancel ? () => transfers.cancel(m.id) : undefined };
    if (m.failed) return { kind: 'retry', direction: 'up', onPress: () => retrySend(m.chatId, m.id) };
    // queued (offline): an ↑ to send now — never a spinner without work behind it
    if (m.media && !m.media.url && !m.server && m.status === 'pending') return { kind: 'idle', direction: 'up', onPress: () => retrySend(m.chatId, m.id) };
    return null;
  }
  if (local.downloading) return { kind: 'active', direction: 'down', onCancel: local.cancelDownload };
  if (local.downloadFailed) return { kind: 'retry', direction: 'down', onPress: local.download };
  if (local.needsDownload) return { kind: 'idle', direction: 'down', onPress: local.download, label: labels.size };
  return null;
}

export function ForwardedLabel({ color }: { color?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 4, paddingBottom: 2 }} accessibilityLabel={t('bubble.forwarded')}>
      <CornerUpRight size={12} color={color ?? colors.textSecondary} />
      <AppText style={{ fontSize: 12, fontStyle: 'italic' }} color={color ?? colors.textSecondary}>{t('bubble.forwarded')}</AppText>
    </View>
  );
}

export function ExpiredMedia({ label, width = PHOTO_W }: { label: string; width?: number }) {
  return (
    <View style={{ width, height: 140, borderRadius: radii.bubble - PHOTO_PAD, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
      <ImageOff size={22} color={colors.textSecondary} />
      <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', paddingHorizontal: 16 }}>{label}</AppText>
    </View>
  );
}

/** Aspect ratio kept, only extreme panoramas / screenshots are trimmed (like WhatsApp). */
const photoHeight = (w: number, media?: Message['media']) =>
  Math.round(w * Math.min(1.33, Math.max(0.56, (media?.height ?? 3) / (media?.width ?? 4))));

/** Photo bubble body: edge-to-edge image with rounded corners. Upload/download state sits in the middle; with no
 *  caption the time + ticks sit on a soft gradient in the bottom-right corner. */
/** a long press on a photo selects the message (the photo's own tap target would otherwise swallow it) */
export const LONG_PRESS_MS = 350;

export function PhotoBody({ m, onOpen, onLongPress, disabled, overlay, width = PHOTO_W }: { m: Message; onOpen?: (uri: string) => void; onLongPress?: () => void; disabled?: boolean; overlay?: React.ReactNode; width?: number }) {
  const local = useLocalMedia(m);
  const loader = useMediaLoader(m, local);
  const { uri, expired } = local;
  if (expired) return <ExpiredMedia width={width} label={t('bubble.photoExpired')} />;
  const media = m.media;
  const h = photoHeight(width, media);
  const r = radii.bubble - PHOTO_PAD;
  return (
    <Pressable
      disabled={disabled || (!onOpen && !onLongPress)}
      onPress={() => uri && onOpen?.(uri)}
      onLongPress={onLongPress}
      delayLongPress={LONG_PRESS_MS}
      accessibilityRole="imagebutton"
      accessibilityLabel={m.caption ? t('bubble.photoCaptionOpen', { caption: m.caption }) : t('bubble.photoOpen')}
      style={{ width, height: h, borderRadius: r, overflow: 'hidden', backgroundColor: colors.raised }}
    >
      {uri ? <Image source={{ uri }} style={{ width, height: h }} resizeMode="cover" /> : m.media ? null : <ParkScene width={width} height={h} radius={r} />}
      {loader ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.22)' }}>
          <MediaLoader state={loader} />
        </View>
      ) : null}
      {overlay ? (
        <LinearGradient
          colors={['transparent', 'rgba(0,0,0,0.55)']}
          pointerEvents="none"
          style={{ position: 'absolute', right: 0, bottom: 0, width: 140, height: 36, borderBottomRightRadius: r, alignItems: 'flex-end', justifyContent: 'flex-end', paddingRight: 8, paddingBottom: 5 }}
        >
          {overlay}
        </LinearGradient>
      ) : null}
    </Pressable>
  );
}

function AlbumTile({ m, w, h, more, onOpen, onLongPress, onSelect, selecting, selected, meta, disabled }: {
  m: Message; w: number; h: number; more: number; onOpen?: (uri: string) => void; onLongPress?: () => void;
  /** selection mode: a tap picks / unpicks just this photo */
  onSelect?: () => void; selecting?: boolean; selected?: boolean;
  /** this photo's own time + ticks */
  meta?: React.ReactNode; disabled?: boolean;
}) {
  const local = useLocalMedia(m);
  const loader = useMediaLoader(m, local);
  const { uri } = local;
  const reaction = m.reactions?.length ? m.reactions : null;
  return (
    <Pressable
      disabled={disabled}
      onPress={() => (selecting ? onSelect?.() : uri && onOpen?.(uri))}
      onLongPress={selecting ? onSelect : onLongPress}
      delayLongPress={LONG_PRESS_MS}
      accessibilityRole={selecting ? 'checkbox' : 'imagebutton'}
      accessibilityState={selecting ? { checked: !!selected } : undefined}
      accessibilityLabel={more ? t('bubble.photoAndMore', { count: more }) : t('bubble.photoOpen')}
      style={{ width: w, height: h, borderRadius: 4, overflow: 'hidden', backgroundColor: colors.raised }}>
      {uri ? <Image source={{ uri }} style={{ width: w, height: h }} resizeMode="cover" /> : null}
      {meta && !more ? (
        <LinearGradient colors={['transparent', 'rgba(0,0,0,0.55)']} pointerEvents="none"
          style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 30, alignItems: 'flex-end', justifyContent: 'flex-end', paddingRight: 6, paddingBottom: 4 }}>
          {meta}
        </LinearGradient>
      ) : null}
      {reaction && !more ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: 5, bottom: 4, flexDirection: 'row', gap: 1, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.55)' }}>
          {reaction.map((r) => <AppText key={r.emoji} style={{ fontSize: 12 }}>{r.emoji}</AppText>)}
        </View>
      ) : null}
      {selected ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.selection, borderWidth: 2, borderColor: colors.accentText, borderRadius: 4 }}>
          <View style={{ position: 'absolute', top: 6, right: 6, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
            <Check size={13} color={colors.white} strokeWidth={3} />
          </View>
        </View>
      ) : null}
      {more ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 26 }} color={colors.white}>{`+${more}`}</AppText>
        </View>
      ) : loader ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.22)' }}>
          <MediaLoader state={loader.kind === 'active' ? loader : { ...loader, label: undefined }} size={40} />
        </View>
      ) : null}
    </Pressable>
  );
}

/** WhatsApp-style album: 2 side by side, 3 as one wide + two, 4+ as a 2×2 grid with "+N" on the last tile. Tapping
 *  a tile opens the swipeable viewer at that photo. */
export function AlbumBody({ album, onOpen, onLongPress, onLongPressTile, onSelectTile, selecting, selectedIds, tileMeta, disabled, overlay, width = PHOTO_W }: {
  album: Message[]; onOpen?: (m: Message, uri: string) => void; onLongPress?: () => void;
  /** long press on one tile: select just that photo (falls back to the whole album) */
  onLongPressTile?: (m: Message) => void;
  /** group: the "+N" tile also stands for the photos it hides */
  onSelectTile?: (m: Message, group?: Message[]) => void; selecting?: boolean; selectedIds?: readonly string[];
  tileMeta?: (m: Message) => React.ReactNode; disabled?: boolean; overlay?: React.ReactNode; width?: number;
}) {
  const gap = 2;
  const { shown, more } = albumTiles(album.length);
  const half = Math.floor((width - gap) / 2);
  const tiles = album.slice(0, shown);
  const tile = (m: Message, i: number, w: number, h: number) => {
    const group = i === shown - 1 && more ? album.slice(i) : undefined;
    return (
    <AlbumTile
      key={m.id} m={m} w={w} h={h} more={i === shown - 1 ? more : 0} disabled={disabled}
      onOpen={(uri) => onOpen?.(m, uri)}
      onLongPress={onLongPressTile ? () => onLongPressTile(m) : onLongPress}
      // the "+N" tile stands for the hidden photos too: selecting it picks them all
      onSelect={() => onSelectTile?.(m, group)} selecting={selecting}
      selected={(group ?? [m]).every((x) => !!selectedIds?.includes(x.id))} meta={tileMeta?.(m)}
    />
    );
  };
  let grid: React.ReactNode;
  if (shown === 2) grid = <View style={{ flexDirection: 'row', gap }}>{tiles.map((m, i) => tile(m, i, half, half))}</View>;
  else if (shown === 3)
    grid = (
      <View style={{ gap }}>
        {tile(tiles[0], 0, width, Math.round(width * 0.56))}
        <View style={{ flexDirection: 'row', gap }}>{tiles.slice(1).map((m, i) => tile(m, i + 1, half, half))}</View>
      </View>
    );
  else
    grid = (
      <View style={{ gap }}>
        <View style={{ flexDirection: 'row', gap }}>{tiles.slice(0, 2).map((m, i) => tile(m, i, half, half))}</View>
        <View style={{ flexDirection: 'row', gap }}>{tiles.slice(2, 4).map((m, i) => tile(m, i + 2, half, half))}</View>
      </View>
    );
  return (
    <View style={{ width, borderRadius: radii.bubble - PHOTO_PAD, overflow: 'hidden' }} accessibilityLabel={t('bubble.albumA11y', { count: album.length })}>
      {grid}
      {overlay ? (
        <LinearGradient colors={['transparent', 'rgba(0,0,0,0.55)']} pointerEvents="none"
          style={{ position: 'absolute', right: 0, bottom: 0, width: 140, height: 36, alignItems: 'flex-end', justifyContent: 'flex-end', paddingRight: 8, paddingBottom: 5 }}>
          {overlay}
        </LinearGradient>
      ) : null}
    </View>
  );
}

/** Document bubble: type badge (PDF, XLSX…), name, size and state. Received files download on tap (verified +
 *  decrypted on the phone); a downloaded file opens in the phone's default app for its type. */
/** Video bubble: the first frame (sent inside the encrypted message), ▶ in the middle, length (or GIF) bottom-left,
 *  time + ticks bottom-right; upload / download progress and Retry like photos. */
export function VideoBody({ m, onOpen, onLongPress, disabled, overlay, width = PHOTO_W }: { m: Message; onOpen?: (uri: string) => void; onLongPress?: () => void; disabled?: boolean; overlay?: React.ReactNode; width?: number }) {
  const local = useLocalMedia(m);
  const loader = useMediaLoader(m, local);
  const { uri, expired } = local;
  if (expired) return <ExpiredMedia width={width} label={t('bubble.videoExpired')} />;
  const h = photoHeight(width, m.media);
  const r = radii.bubble - PHOTO_PAD;
  const thumb = m.media?.thumb;
  const len = m.media?.durationSec ?? m.durationSec ?? 0;
  // a GIF on this phone plays by itself, silent and looping (like WhatsApp); a video keeps its ▶
  const gifNow = !!m.media?.gif && !!uri && !loader && !!getVideoKit();
  return (
    <Pressable
      disabled={disabled}
      onPress={() => uri && !loader && onOpen?.(uri)}
      onLongPress={onLongPress}
      delayLongPress={LONG_PRESS_MS}
      accessibilityRole="button"
      accessibilityLabel={t('bubble.playA11y', { what: `${m.media?.gif ? 'GIF' : t('bubble.videoLength', { time: `${Math.floor(len / 60)}:${String(Math.round(len % 60)).padStart(2, '0')}` })}${m.caption ? `: ${m.caption}` : ''}` })}
      style={{ width, height: h, borderRadius: r, overflow: 'hidden', backgroundColor: '#000' }}
    >
      {gifNow ? <GifLoop uri={uri!} width={width} height={h} />
        : thumb ? <Image source={{ uri: thumb }} style={{ width, height: h }} resizeMode="cover" blurRadius={uri ? 0 : 2} /> : <View style={{ width, height: h, backgroundColor: colors.raised }} />}
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
        {gifNow ? null : loader ? (
          <MediaLoader state={loader} />
        ) : (
          <View style={{ width: 54, height: 54, borderRadius: 27, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' }}>
            <Play size={24} color={colors.white} fill={colors.white} style={{ marginLeft: 3 }} />
          </View>
        )}
      </View>
      <LinearGradient colors={['transparent', 'rgba(0,0,0,0.55)']} pointerEvents="none"
        style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 36, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', paddingHorizontal: 8, paddingBottom: 5 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {m.media?.gif ? (
            <AppText style={{ fontFamily: fonts.bold, fontSize: 11 }} color={colors.white}>GIF</AppText>
          ) : (
            <>
              <VideoIcon size={13} color={colors.white} />
              <AppText style={{ fontSize: 11 }} color={colors.white}>{`${Math.floor(len / 60)}:${String(Math.round(len % 60)).padStart(2, '0')}`}</AppText>
            </>
          )}
        </View>
        {overlay}
      </LinearGradient>
    </Pressable>
  );
}

function setupGif(p: { loop: boolean; muted: boolean; play: () => void }) {
  p.loop = true;
  p.muted = true;
  p.play();
}

/** a GIF (sent as a small silent video) playing inside its bubble */
function GifLoop({ uri, width, height }: { uri: string; width: number; height: number }) {
  // a real .gif / .webp animates as a picture; GIPHY's usual small .mp4 needs the video player
  if (/\.(gif|webp)(\?|$)/i.test(uri)) return <Image source={{ uri }} style={{ width, height }} resizeMode="cover" />;
  return <GifVideo uri={uri} width={width} height={height} />;
}

function GifVideo({ uri, width, height }: { uri: string; width: number; height: number }) {
  const kit = getVideoKit()!;
  const player = kit.useVideoPlayer(uri, setupGif);
  return <kit.VideoView player={player} nativeControls={false} contentFit="cover" style={{ width, height }} pointerEvents="none" />;
}

/** "① Photo": a view-once photo. The receiver taps once to open it; afterwards it reads "Opened". */
export function ViewOnceBody({ m, onOpen, onLongPress, disabled }: { m: Message; onOpen: (uri: string) => void; onLongPress?: () => void; disabled?: boolean }) {
  const mine = m.senderId === 'me';
  const local = useLocalMedia(m, { auto: !mine && !m.opened });
  const loader = useMediaLoader(m, local);
  const ready = !mine && !m.opened && !!local.uri;
  const sub = mine ? t('bubble.viewOnce') : m.opened ? t('bubble.opened') : local.expired ? t('bubble.noLongerAvailable') : ready ? t('bubble.viewOnceTap') : loader ? t('bubble.downloading') : t('bubble.viewOnce');
  return (
    <Pressable onPress={() => ready && local.uri && onOpen(local.uri)} onLongPress={onLongPress} delayLongPress={LONG_PRESS_MS} disabled={disabled} accessibilityRole="button" accessibilityLabel={`${m.kind === 'video' ? t('bubble.viewOnceVideo') : t('bubble.viewOncePhoto')}. ${sub}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 2, paddingRight: 4 }}>
      <View style={{ width: 36, height: 36, borderRadius: 18, borderWidth: 2, borderStyle: m.opened || mine ? 'solid' : 'dashed', borderColor: m.opened ? colors.textTertiary : colors.accentText, alignItems: 'center', justifyContent: 'center' }}>
        <AppText style={{ fontFamily: fonts.headingBold, fontSize: 13 }} color={m.opened ? colors.textTertiary : colors.accentText}>1</AppText>
      </View>
      <View>
        <AppText style={{ fontFamily: fonts.medium, fontSize: 15 }}>{m.kind === 'video' ? t('common.video') : t('common.photo')}</AppText>
        <AppText variant="caption" color={colors.textSecondary}>{sub}</AppText>
      </View>
    </Pressable>
  );
}

/** The small picture in a quote: the real photo / video frame when this phone has it, else nothing. */
export function QuoteThumb({ m }: { m: Message }) {
  const { uri } = useLocalMedia(m, { auto: false });
  if (m.viewOnce || m.deleted) return null;
  // demo photos have no file
  if (!m.media) return m.kind === 'image' ? <ParkScene width={36} height={36} radius={6} /> : null;
  const src = m.media.thumb ?? (m.kind === 'image' ? uri : undefined);
  return src ? <Image source={{ uri: src }} style={{ width: 36, height: 36, borderRadius: 6 }} resizeMode="cover" /> : null;
}

export function DocumentCard({ m, onLongPress }: { m: Message; onLongPress?: () => void }) {
  const { toast, retrySend } = useBubbleApp();
  const local = useLocalMedia(m, { auto: false });
  const boxWidth = useBubbleWidth(260);
  const { uri, expired, downloading, needsDownload, downloadFailed, download } = local;
  const loader = useMediaLoader(m, local);
  const name = m.media?.fileName ?? t('common.document');
  const mime = m.media?.mimeType ?? 'application/octet-stream';
  const badge = docBadge(name, mime);
  const mine = m.senderId === 'me';
  const uploading = mine && loader?.kind === 'active';
  const ready = !!uri && uri.startsWith('file:');

  const open = async () => {
    if (expired) return toast(t('bubble.fileExpired'));
    if (m.failed) return retrySend(m.chatId, m.id);
    if (needsDownload || downloadFailed) return download();
    if (!ready) return toast(downloading ? t('bubble.downloading') : t('bubble.stillUploading'));
    const r = await openWithDefaultApp(uri, mime).catch((e) => { log.warn('document_open_failed', { err: e }); return 'error' as const; });
    if (r === 'opened') return;
    Alert.alert(
      r === 'no_app' ? t('bubble.noAppTitle', { type: badge.label }) : t('bubble.couldntOpenFile'),
      r === 'no_app' ? t('bubble.noAppMessage') : t('bubble.sendToOtherApp'),
      [{ text: t('common.cancel'), style: 'cancel' }, { text: t('bubble.shareEllipsis'), onPress: () => void shareFile(uri, mime, name).catch(() => {}) }],
    );
  };

  const status = expired ? t('bubble.noLongerAvailable')
    : m.failed ? t('bubble.uploadFailed')
      : downloadFailed ? t('bubble.downloadFailed')
        : uploading ? t('bubble.sending')
          : downloading ? t('bubble.downloading')
            : [badge.label, m.media?.size ? formatBytes(m.media.size) : ''].filter(Boolean).join(' · ');

  return (
    <Pressable onPress={() => void open()} onLongPress={onLongPress} delayLongPress={LONG_PRESS_MS} accessibilityRole="button" accessibilityLabel={t('bubble.documentA11y', { type: badge.label, name, status })}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, width: boxWidth, borderRadius: 12, backgroundColor: pressed ? 'rgba(0,0,0,0.3)' : 'rgba(0,0,0,0.18)' })}>
      <View style={{ width: 40, height: 48, borderRadius: 6, backgroundColor: badge.color, alignItems: 'center', justifyContent: 'flex-end', paddingBottom: 6 }}>
        <View style={{ position: 'absolute', top: 0, right: 0, width: 12, height: 12, borderBottomLeftRadius: 4, backgroundColor: 'rgba(255,255,255,0.35)' }} />
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 10, letterSpacing: 0.3 }} color={colors.white}>{badge.label}</AppText>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontFamily: fonts.medium, fontSize: 14.5 }} numberOfLines={2}>{shortFileName(name)}</AppText>
        <AppText variant="caption" color={m.failed || downloadFailed ? colors.danger : colors.textSecondary}>{status}</AppText>
      </View>
      {loader ? <MediaLoader state={loader.kind === 'active' ? loader : { ...loader, label: undefined }} size={40} /> : null}
    </Pressable>
  );
}

/** Voice message body: the decrypted file plays from this phone; until it's here (downloading, decrypting, waiting
 *  to retry, or still uploading) the same bubble shows the loader instead of ▶. */
export function VoiceBody({ m, bubbleColor, meta, onLongPress }: { m: Message; bubbleColor: string; meta?: React.ReactNode; onLongPress?: () => void }) {
  const local = useLocalMedia(m);
  const loader = useMediaLoader(m, local);
  const shared = { id: m.id, senderId: m.senderId, bubbleColor, meta, onLongPress };
  if (local.expired) {
    return (
      <View style={{ maxWidth: 268 }}>
        <AppText variant="caption" color={colors.textSecondary} style={{ paddingVertical: 6 }}>{t('bubble.voiceExpired')}</AppText>
        <View style={{ flexDirection: 'row' }}>{meta}</View>
      </View>
    );
  }
  // demo chats have no file at all: a pretend player
  if (!m.media) return <VoiceNote {...shared} durationSec={m.durationSec ?? 30} />;
  if (local.uri && !(m.senderId === 'me' && loader?.kind === 'active')) {
    return <LiveVoiceNote {...shared} uri={local.uri} durationSec={m.durationSec ?? 0} loader={m.senderId === 'me' ? loader : null} />;
  }
  return <PendingVoiceNote {...shared} durationSec={m.durationSec ?? 0} loader={loader} />;
}

/** Ready to forward: mine once it has really gone out (not queued, uploading or failed); a received one once its
 *  file is on this phone. An album is ready when every photo is. */
export function useMediaReady(list: readonly Message[]): boolean {
  const store = getMediaStore();
  useSyncExternalStore(store?.subscribe ?? noop, store?.version ?? zero);
  useSyncExternalStore(transfers.subscribe, transfers.version);
  return list.length > 0 && list.every((m) => {
    if (m.deleted || !m.media || m.media.expired) return false;
    if (m.senderId === 'me') return !m.failed && m.status !== 'pending' && !transfers.get(m.id);
    return !!m.media.localUri || !!store?.localUri({ id: m.server ? m.id : undefined, clientId: m.clientId, url: m.media.url });
  });
}

/** WhatsApp's one-tap forward beside a photo / album / document bubble. */
export function QuickForward({ list, onPress }: { list: readonly Message[]; onPress: () => void }) {
  const ready = useMediaReady(list);
  if (!ready) return <View style={{ width: 34 }} />;
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={list.length > 1 ? t('bubble.forwardPhotos', { count: list.length }) : t('common.forward')}
      style={({ pressed }) => ({
        alignSelf: 'center', width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center',
        backgroundColor: pressed ? rgba(colors.text, 0.22) : colors.pressedStrong,
      })}
    >
      <CornerUpRight size={17} color={colors.text} strokeWidth={2.3} />
    </Pressable>
  );
}
