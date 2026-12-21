import React, { useState } from 'react';
import { ScrollView } from 'react-native';
import { Archive, ChevronRight, DatabaseBackup, History, Image as ImageIcon, Images, SendHorizontal, SmilePlus, Sticker, Type } from 'lucide-react-native';
import { Card, Row, SectionLabel, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { FontSizeSheet } from '@/components/FontSizeSheet';
import { chatSettings, fontLabel, useChatSettings } from '@/lib/chatSettings';
import { galleryAccess } from '@/lib/gallery';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

const chevron = <ChevronRight size={16} color={colors.textSecondary} />;

/** Settings › Chat settings: how chats look and behave (theme and wallpaper are under Settings › Appearance). */
export default function ChatSettingsScreen() {
  const { state, setKeepArchived, toast } = useApp();
  const s = useChatSettings();
  const [fontSheet, setFontSheet] = useState(false);

  /** turning a gallery feature on asks for access (once); without it the feature quietly does nothing */
  const withGallery = async (write: boolean, on: boolean, patch: Parameters<typeof chatSettings.set>[0], why: string) => {
    chatSettings.set(patch);
    if (on && !(await galleryAccess(write, true))) toast(why);
  };

  return (
    <Screen>
      <Header title="Chat settings" />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <SectionLabel>Display</SectionLabel>
        <Card>
          <Row icon={Type} title="Font size" subtitle={fontLabel(s.fontSize)} right={chevron} onPress={() => setFontSheet(true)} />
          <Row icon={SmilePlus} title="Default reactions" subtitle={s.reactions.join('  ')} right={chevron} onPress={() => nav.push('/default-reactions')} />
        </Card>

        <SectionLabel>Chat settings</SectionLabel>
        <Card>
          <Row icon={SendHorizontal} title="Enter is send" subtitle="The Enter key sends your message"
            right={<Toggle value={s.enterIsSend} onChange={(v) => chatSettings.set({ enterIsSend: v })} label="Enter is send" />} />
          <Row icon={ImageIcon} title="Media visibility" subtitle="Show newly downloaded media in your phone’s gallery"
            right={<Toggle value={s.mediaVisibility} label="Media visibility"
              onChange={(v) => void withGallery(true, v, { mediaVisibility: v }, 'Allow photo access so PingUp can save media to your gallery')} />} />
          <Row icon={Sticker} title="Sticker suggestions" subtitle="Show stickers for the emoji you type"
            right={<Toggle value={s.stickerSuggestions} onChange={(v) => chatSettings.set({ stickerSuggestions: v })} label="Sticker suggestions" />} />
          <Row icon={Images} title="Recent media suggestions" subtitle="Offer photos and videos you just took when you start typing"
            right={<Toggle value={s.recentMediaSuggestions} label="Recent media suggestions"
              onChange={(v) => void withGallery(false, v, { recentMediaSuggestions: v }, 'Allow photo access to see your recent photos here')} />} />
        </Card>

        <SectionLabel>Archived chats</SectionLabel>
        <Card>
          <Row icon={Archive} title="Keep chats archived" subtitle="Archived chats stay archived when you get a new message"
            right={<Toggle value={state.keepArchived} onChange={setKeepArchived} label="Keep chats archived" />} />
        </Card>

        <SectionLabel>History</SectionLabel>
        <Card>
          <Row icon={History} title="Chat history" subtitle="Export, archive, clear or delete all chats" right={chevron} onPress={() => nav.push('/chat-history')} />
          <Row icon={DatabaseBackup} title="Chat backup" subtitle="Encrypted backup of your chats" right={chevron} onPress={() => nav.push('/chat-backup')} />
        </Card>
        <BottomInset extra={24} />
      </ScrollView>

      <FontSizeSheet visible={fontSheet} onClose={() => setFontSheet(false)} />
    </Screen>
  );
}
