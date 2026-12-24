import React, { useState } from 'react';
import { ScrollView } from 'react-native';
import { Archive, AudioLines, ChevronRight, DatabaseBackup, History, Image as ImageIcon, Languages, SendHorizontal, SmilePlus, Sticker, Type } from 'lucide-react-native';
import { Card, Row, SectionLabel, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { FontSizeSheet } from '@/components/FontSizeSheet';
import { chatSettings, fontLabel, useChatSettings } from '@/lib/chatSettings';
import { galleryAccess } from '@/lib/gallery';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { languagePrefs, useLanguagePrefs } from '@/lib/language/prefs';
import { colors } from '@/theme';

const chevron = <ChevronRight size={16} color={colors.textSecondary} />;

/** Settings › Chat settings: how chats look and behave (theme and wallpaper are under Settings › Appearance). */
export default function ChatSettingsScreen() {
  const { state, setKeepArchived, toast } = useApp();
  const s = useChatSettings();
  const lp = useLanguagePrefs();
  const [fontSheet, setFontSheet] = useState(false);

  /** turning a gallery feature on asks for access (once); without it the feature quietly does nothing */
  const withGallery = async (on: boolean, patch: Parameters<typeof chatSettings.set>[0], why: string) => {
    chatSettings.set(patch);
    if (on && !(await galleryAccess(true))) toast(why);
  };

  return (
    <Screen>
      <Header title={t('prefs.csTitle')} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <SectionLabel>{t('prefs.csDisplay')}</SectionLabel>
        <Card>
          <Row icon={Type} title={t('prefs.csFontSize')} subtitle={fontLabel(s.fontSize)} right={chevron} onPress={() => setFontSheet(true)} />
          <Row icon={SmilePlus} title={t('prefs.csDefaultReactions')} subtitle={s.reactions.join('  ')} right={chevron} onPress={() => nav.push('/default-reactions')} />
        </Card>

        <SectionLabel>{t('prefs.csTitle')}</SectionLabel>
        <Card>
          <Row icon={SendHorizontal} title={t('prefs.csEnterSend')} subtitle={t('prefs.csEnterSendSub')}
            right={<Toggle value={s.enterIsSend} onChange={(v) => chatSettings.set({ enterIsSend: v })} label={t('prefs.csEnterSend')} />} />
          <Row icon={ImageIcon} title={t('prefs.csMediaVis')} subtitle={t('prefs.csMediaVisSub')}
            right={<Toggle value={s.mediaVisibility} label={t('prefs.csMediaVis')}
              onChange={(v) => void withGallery(v, { mediaVisibility: v }, t('prefs.csMediaVisNeedsAccess'))} />} />
          <Row icon={Sticker} title={t('prefs.csStickers')} subtitle={t('prefs.csStickersSub')}
            right={<Toggle value={s.stickerSuggestions} onChange={(v) => chatSettings.set({ stickerSuggestions: v })} label={t('prefs.csStickers')} />} />
          <Row icon={AudioLines} title={t('features.voiceTranscripts')} subtitle={t('features.voiceTranscriptsSub')}
            right={<Toggle value={lp.voiceTranscripts} onChange={(v) => languagePrefs.set({ voiceTranscripts: v })} label={t('features.voiceTranscripts')} />} />
          <Row icon={Languages} title={t('features.translation')} subtitle={t('features.translationSub')} right={chevron} onPress={() => nav.push('/translation-settings')} />
        </Card>

        <SectionLabel>{t('prefs.csArchived')}</SectionLabel>
        <Card>
          <Row icon={Archive} title={t('prefs.csKeepArchived')} subtitle={t('prefs.csKeepArchivedSub')}
            right={<Toggle value={state.keepArchived} onChange={setKeepArchived} label={t('prefs.csKeepArchived')} />} />
        </Card>

        <SectionLabel>{t('prefs.csHistory')}</SectionLabel>
        <Card>
          <Row icon={History} title={t('prefs.csChatHistory')} subtitle={t('prefs.csChatHistorySub')} right={chevron} onPress={() => nav.push('/chat-history')} />
          <Row icon={DatabaseBackup} title={t('prefs.csChatBackup')} subtitle={t('prefs.csChatBackupSub')} right={chevron} onPress={() => nav.push('/chat-backup')} />
        </Card>
        <BottomInset extra={24} />
      </ScrollView>

      <FontSizeSheet visible={fontSheet} onClose={() => setFontSheet(false)} />
    </Screen>
  );
}
