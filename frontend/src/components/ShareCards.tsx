import React, { useState } from 'react';
import { ActivityIndicator, Linking, Pressable, Share, View } from 'react-native';
import { router } from 'expo-router';
import { Contact, ContactField } from 'expo-contacts';
import { MapPin, MessageCircle, Phone, RefreshCw, Send, UserPlus, UserRound } from 'lucide-react-native';
import type { ChatId } from '@/data/types';
import { useApp } from '@/store/AppStore';
import { askContactsPermission, contactsPermission } from '@/lib/phoneBook';
import { inviteText } from '@/lib/contactSync';
import { BubbleInk } from '@/lib/bubbleTheme';
import { normalizeE164 } from '@/lib/phone';
import { openNewContact } from '@/lib/phoneContactsApp';
import { withSystemUi } from '@/lib/appLock';
import { locateOnce } from '@/lib/currentLocation';
import { t, type TKey } from '@/i18n';
import {
  accuracyText, buildContact, coordsText, geoUri, mapsWebUrl, type SharedContact, type SharedLocation,
} from '@/lib/shareCards';
import { colors, fonts, radii, rgba } from '@/theme';
import { AppText } from './AppText';
import { Button } from './Controls';
import { BottomSheet } from './Sheets';

const LOCATE_ERROR_KEYS: Record<'unavailable' | 'denied' | 'blocked' | 'off' | 'failed', TKey> = {
  unavailable: 'composer.locateUnavailable', denied: 'composer.locateDenied', blocked: 'composer.locateBlocked', off: 'composer.locateOff', failed: 'composer.locateFailed',
};

const initials = (name: string) =>
  name.split(/\s+/).filter((w) => /\p{L}/u.test(w[0] ?? '')).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '#';

/** Maps app at the pin; the browser if no maps app is installed. */
export function openInMaps(l: SharedLocation) {
  void Linking.openURL(geoUri(l)).catch(() => Linking.openURL(mapsWebUrl(l)).catch(() => {}));
}

/* ---------------------------- in-bubble cards ---------------------------- */

export function ContactCard({ contact, onOpen, onLongPress }: { contact: SharedContact; onOpen: () => void; onLongPress?: () => void }) {
  const more = contact.phones.length - 1;
  return (
    <View style={{ minWidth: 220 }}>
      <Pressable onPress={onOpen} onLongPress={onLongPress} delayLongPress={300} accessibilityRole="button" accessibilityLabel={t('bubble.contactA11y', { name: contact.name })}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 11, paddingVertical: 4, paddingRight: 6 }}>
        <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: rgba(colors.accent, 0.22), alignItems: 'center', justifyContent: 'center' }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color={colors.accentText}>{initials(contact.name)}</AppText>
        </View>
        <View style={{ flexShrink: 1 }}>
          <AppText numberOfLines={1} style={{ fontFamily: fonts.semibold, fontSize: 15.5 }}>{contact.name}</AppText>
          <AppText numberOfLines={1} variant="caption" color={colors.textSecondary}>
            {contact.phones[0]?.number}{more > 0 ? ` · ${t('bubble.plusMore', { count: more })}` : ''}
          </AppText>
        </View>
      </Pressable>
      <Pressable onPress={onOpen} onLongPress={onLongPress} accessibilityRole="button" accessibilityLabel={t('chat.viewContact')}
        style={{ marginTop: 6, paddingTop: 9, paddingBottom: 2, borderTopWidth: 1, borderTopColor: rgba(colors.text, 0.12), alignItems: 'center', minHeight: 36 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.accentText}>{t('chat.viewContact')}</AppText>
      </Pressable>
    </View>
  );
}

/** No map tiles (no map service, nothing about the place leaves the chat): a drawn pin over a grid. */
export function LocationCard({ location, onLongPress, onPress }: { location: SharedLocation; onLongPress?: () => void; onPress?: () => void }) {
  const acc = accuracyText(location.accuracy);
  return (
    <Pressable onPress={onPress ?? (() => openInMaps(location))} onLongPress={onLongPress} delayLongPress={300} accessibilityRole="button"
      accessibilityLabel={t('bubble.locationA11y', { coords: coordsText(location) })} style={{ width: 240 }}>
      <View style={{ height: 120, borderRadius: radii.tile, overflow: 'hidden', backgroundColor: rgba(colors.accent, 0.1), alignItems: 'center', justifyContent: 'center' }}>
        {[0, 1, 2, 3, 4].map((i) => (
          <View key={`h${i}`} style={{ position: 'absolute', left: 0, right: 0, top: 12 + i * 24, height: 1, backgroundColor: rgba(colors.text, 0.08) }} />
        ))}
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => (
          <View key={`v${i}`} style={{ position: 'absolute', top: 0, bottom: 0, left: 10 + i * 24, width: 1, backgroundColor: rgba(colors.text, 0.08) }} />
        ))}
        <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
          <MapPin size={22} color={colors.white} />
        </View>
      </View>
      <View style={{ paddingTop: 8, paddingHorizontal: 2 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{t('common.location')}</AppText>
        <AppText variant="caption" color={colors.textSecondary}>{coordsText(location)}{acc ? ` · ${acc}` : ''}</AppText>
      </View>
      <View style={{ marginTop: 8, paddingTop: 9, paddingBottom: 2, borderTopWidth: 1, borderTopColor: rgba(colors.text, 0.12), alignItems: 'center', minHeight: 36 }}>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.accentText}>{t('bubble.openInMaps')}</AppText>
      </View>
    </Pressable>
  );
}

/* ---------------------------- contact details ---------------------------- */

/** A shared contact: call a number, message them on PingUp, save them, or invite them. */
export function ContactSheet({ contact, onClose }: { contact: SharedContact | null; onClose: () => void }) {
  const { lookupNumber, openChatWith, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const [notOnPingUp, setNotOnPingUp] = useState(false);
  const close = () => { setNotOnPingUp(false); onClose(); };

  // asked only on tap: no lookups for every card in the history (each one is a server request)
  const message = async () => {
    if (!contact || busy) return;
    setBusy(true);
    try {
      for (const p of contact.phones) {
        const e164 = p.e164 ?? normalizeE164(p.number);
        if (!e164) continue;
        const hit = await lookupNumber(e164).catch(() => null);
        if (hit?.self) { toast(t('bubble.ownNumber')); return; }
        if (hit?.userId) {
          const chatId = await openChatWith(hit.userId);
          close();
          if (chatId) router.push(`/chat/${chatId}`);
          return;
        }
      }
      setNotOnPingUp(true);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!contact) return;
    const first = contact.phones[0];
    const r = await openNewContact({ name: contact.name, phone: first?.e164 ?? first?.number });
    if (r === 'unavailable') toast(t('bubble.contactsAppUnavailable'));
    else if (r === 'saved') toast(t('bubble.contactSaved'));
  };
  const invite = () => { if (contact) void withSystemUi(() => Share.share({ message: inviteText(contact.name) })).catch(() => {}); };

  return (
    <BubbleInk.Provider value={null}>
    <BottomSheet visible={!!contact} onClose={close} title={contact?.name}>
      {contact ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 4 }}>
          {contact.phones.map((p) => (
            <View key={p.number} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 }}>
              <View style={{ flex: 1 }}>
                <AppText style={{ fontSize: 16 }}>{p.number}</AppText>
                {p.label ? <AppText variant="caption" color={colors.textSecondary}>{p.label}</AppText> : null}
              </View>
              <Pressable onPress={() => void Linking.openURL(`tel:${p.e164 ?? p.number.replace(/[^\d+]/g, '')}`).catch(() => {})}
                accessibilityRole="button" accessibilityLabel={t('bubble.callNumber', { number: p.number })} hitSlop={8}
                style={({ pressed }) => ({ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.pressed : 'transparent' })}>
                <Phone size={21} color={colors.accentText} />
              </Pressable>
            </View>
          ))}
          {notOnPingUp ? (
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingVertical: 6 }}>
              {t('calls.notOnPingUp', { number: contact.name })}
            </AppText>
          ) : null}
          <View style={{ gap: 10, paddingTop: 8 }}>
            {notOnPingUp
              ? <Button title={t('bubble.inviteToPingUp')} icon={Send} onPress={invite} />
              : <Button title={busy ? t('bubble.checking') : t('common.message')} icon={MessageCircle} onPress={() => void message()} disabled={busy} />}
            <Button title={t('bubble.addToContacts')} icon={UserPlus} variant="secondary" onPress={() => void save()} />
          </View>
        </View>
      ) : null}
    </BottomSheet>
    </BubbleInk.Provider>
  );
}

/* ---------------------------- pick and send ---------------------------- */

type Pending =
  | { kind: 'contact'; contact: SharedContact }
  | { kind: 'location'; location: SharedLocation | null; error?: string };

/** Attach › Contact / Location: pick, preview, then send — nothing goes out without the Send tap. */
export function useShareComposer(chatId: ChatId) {
  const { sendContact, sendLocation, toast } = useApp();
  const [pending, setPending] = useState<Pending | null>(null);
  const [locating, setLocating] = useState(false);

  const pickContact = async () => {
    if ((await contactsPermission()) !== 'granted' && !(await askContactsPermission())) {
      toast(t('composer.contactsAccessNeeded'));
      return;
    }
    const picked = await withSystemUi(() => Contact.presentPicker()).catch(() => null);
    if (!picked) return;
    const d = await picked.getDetails([ContactField.FULL_NAME, ContactField.PHONES] as const).catch(() => null);
    const card = d ? buildContact(d.fullName, d.phones ?? [], (n) => normalizeE164(n)) : null;
    if (!card) {
      toast(t('composer.contactNoNumber'));
      return;
    }
    setPending({ kind: 'contact', contact: card });
  };

  const locate = async () => {
    setLocating(true);
    setPending({ kind: 'location', location: null });
    const r = await locateOnce();
    setLocating(false);
    setPending(r.ok ? { kind: 'location', location: r.location } : { kind: 'location', location: null, error: t(LOCATE_ERROR_KEYS[r.reason]) });
  };

  const send = () => {
    if (!pending) return;
    const ok = pending.kind === 'contact' ? sendContact(chatId, pending.contact) : pending.location ? sendLocation(chatId, pending.location) : false;
    if (ok) setPending(null);
  };

  const sheet = (
    <BottomSheet visible={!!pending} onClose={() => setPending(null)} title={pending?.kind === 'contact' ? t('composer.sendContact') : t('composer.sendLocation')}>
      <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 14 }}>
        {pending?.kind === 'contact' ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <UserRound size={22} color={colors.accentText} />
            <View style={{ flex: 1 }}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }}>{pending.contact.name}</AppText>
              {pending.contact.phones.map((p) => (
                <AppText key={p.number} variant="caption" color={colors.textSecondary}>{p.label ? `${p.label} · ` : ''}{p.number}</AppText>
              ))}
            </View>
          </View>
        ) : pending?.kind === 'location' ? (
          locating ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 }}>
              <ActivityIndicator color={colors.accentText} />
              <AppText color={colors.textSecondary}>{t('composer.findingLocation')}</AppText>
            </View>
          ) : pending.location ? (
            <LocationCard location={pending.location} />
          ) : (
            <AppText color={colors.textSecondary}>{pending.error}</AppText>
          )
        ) : null}
        <AppText variant="caption" color={colors.textSecondary}>
          {t('composer.shareE2ee')}
        </AppText>
        <View style={{ gap: 10 }}>
          {pending?.kind === 'location' && !pending.location && !locating ? (
            <Button title={t('common.tryAgain')} icon={RefreshCw} onPress={() => void locate()} />
          ) : (
            <Button title={t('common.send')} icon={Send} onPress={send} disabled={locating || (pending?.kind === 'location' && !pending.location)} />
          )}
          {pending?.kind === 'location' && pending.location && !locating ? (
            <Button title={t('composer.refreshLocation')} icon={RefreshCw} variant="secondary" onPress={() => void locate()} />
          ) : null}
        </View>
      </View>
    </BottomSheet>
  );

  // after the attach sheet has closed: two sheets animating at once glitch on Android
  const later = (f: () => Promise<void>) => () => { setTimeout(() => void f(), 250); };
  return { pickContact: later(pickContact), pickLocation: later(locate), sheet };
}
