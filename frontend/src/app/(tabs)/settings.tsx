import React, { useState } from 'react';
import { Pressable, ScrollView, Share, View } from 'react-native';
import {
  Bell, ChevronRight, Database, Globe, KeyRound, ListChecks, Lock, MessageCircle, Palette, QrCode, Search, Users, type LucideIcon,
} from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Card, EmptyState, Row, SearchBar } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { Logo, Wordmark } from '@/components/Logo';
import { Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { inviteText } from '@/lib/contactSync';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const Chev = () => <ChevronRight size={17} color={colors.textSecondary} />;

interface Item { title: string; subtitle?: string; icon: LucideIcon; iconBg?: string; iconColor?: string; onPress: () => void; keywords?: string }

/**
 * Settings tab: profile card, then Account · Privacy · Lists · Chats · Appearance · Notifications ·
 * Storage and data · Invite a friend · App language (searchable).
 */
export default function Settings() {
  const { state } = useApp();
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState('');
  const invite = () => void Share.share({ message: inviteText('') }).catch(() => {});

  const groups: Item[][] = [
    [
      { title: 'Account', subtitle: 'Sign-in methods, email, delete account', icon: KeyRound, iconBg: 'rgba(37,99,235,0.16)', iconColor: '#60A5FA', onPress: () => nav.push('/account'), keywords: 'email password delete account remove erase data devices sign in methods username mobile google verify logout log out help support' },
      { title: 'Privacy', subtitle: 'Last seen, read receipts, app lock, blocked', icon: Lock, iconBg: colors.accentTint, iconColor: colors.accentText, onPress: () => nav.push('/privacy'), keywords: 'last seen profile photo about status read receipts typing app lock chat lock blocked block disappearing timer' },
      { title: 'Lists', subtitle: 'Manage chat lists and favourites', icon: ListChecks, iconBg: 'rgba(5,150,105,0.16)', iconColor: '#34D399', onPress: () => nav.push('/manage-lists'), keywords: 'list filter favourites favorites groups unread' },
    ],
    [
      { title: 'Chats', subtitle: 'Enter is send, media visibility, chat backup', icon: MessageCircle, iconBg: 'rgba(124,58,237,0.18)', iconColor: '#A78BFA', onPress: () => nav.push('/chat-settings'), keywords: 'enter send media gallery backup restore' },
      { title: 'Appearance', subtitle: 'Chat theme, app icon, app theme', icon: Palette, iconBg: 'rgba(236,72,153,0.16)', iconColor: '#F472B6', onPress: () => nav.push('/appearance'), keywords: 'theme dark light system wallpaper bubble colour color accent app icon tick cyan rose live gradient nature' },
      { title: 'Notifications', subtitle: 'Message, group & call tones', icon: Bell, iconBg: 'rgba(217,119,6,0.18)', iconColor: '#FBBF24', onPress: () => nav.push('/notifications'), keywords: 'sound tone vibrate ringtone light badge reminders reactions high priority' },
      { title: 'Storage and data', subtitle: 'Media, recordings, logs on this phone', icon: Database, iconBg: 'rgba(8,145,178,0.18)', iconColor: '#22D3EE', onPress: () => nav.push('/storage'), keywords: 'network download media space delete clear folder recordings' },
    ],
    [
      { title: 'Invite a friend', icon: Users, onPress: invite, keywords: 'share invite' },
      { title: 'App language', subtitle: 'English', icon: Globe, onPress: () => nav.push('/app-language'), keywords: 'language english hindi' },
    ],
  ];

  const term = q.trim().toLowerCase();
  const filtered = groups.map((g) => g.filter((i) => !term || `${i.title} ${i.subtitle ?? ''} ${i.keywords ?? ''}`.toLowerCase().includes(term))).filter((g) => g.length);

  return (
    <Screen>
      <Header large title="Settings" right={<IconButton icon={Search} label="Search settings" onPress={() => { setSearching((v) => !v); setQ(''); }} />} />
      {searching ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
          <SearchBar placeholder="Search settings" value={q} onChangeText={setQ} autoFocus onClose={() => setSearching(false)} />
        </View>
      ) : null}
      <ScrollView contentContainerStyle={{ paddingBottom: 32, flexGrow: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        {!term ? (
          <Pressable
            onPress={() => nav.push('/profile')}
            accessibilityRole="button"
            accessibilityLabel="Profile"
            style={({ pressed }) => ({ marginHorizontal: 16, marginBottom: 4, flexDirection: 'row', alignItems: 'center', gap: 16, padding: 16, borderRadius: 18, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.raised : colors.surface })}
          >
            <Avatar id="me" size={64} bg={colors.surface} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="title" numberOfLines={1}>{state.profile.name}</AppText>
              <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{state.profile.about}</AppText>
              <AppText variant="caption" color={colors.accentText} style={{ marginTop: 2 }} numberOfLines={1}>@{getPerson('me').username}</AppText>
            </View>
            <IconButton icon={QrCode} label="My QR code" color={colors.accentText} bg="rgba(255,255,255,0.06)" onPress={() => nav.push('/profile-qr')} />
          </Pressable>
        ) : null}

        {filtered.map((g, gi) => (
          <Card key={gi} style={{ marginTop: 12 }}>
            {g.map((i) => (
              <Row key={i.title} icon={i.icon} iconBg={i.iconBg} iconColor={i.iconColor} title={i.title} subtitle={i.subtitle} right={<Chev />} onPress={i.onPress} />
            ))}
          </Card>
        ))}
        {term && !filtered.length ? <EmptyState title={`No settings match “${q.trim()}”`} sub="Try “privacy”, “wallpaper” or “language”." /> : null}

        {!term ? (
          <View style={{ alignItems: 'center', marginTop: 28, gap: 10 }}>
            <Logo size={44} />
            <Wordmark size={18} />
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', fontFamily: fonts.regular }}>
              v1.0.0 (build 42){'\n'}Made with ❤️ in India
            </AppText>
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
