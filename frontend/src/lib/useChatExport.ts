import { useState } from 'react';
import { contactText, locationText } from '@/lib/shareCards';
import * as Sharing from 'expo-sharing';
import { Directory, File, Paths } from 'expo-file-system';
import type { Chat, Message } from '@/data/types';
import { getPerson } from '@/data/people';
import { withSystemUi } from '@/lib/appLock';
import { exportFileName, formatChatExport, type ExportLine } from '@/lib/chatSettings';
import { log } from '@/lib/storage/expo';
import { nowMs } from '@/lib/time';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';

const toLine = (m: Message, myName: string, isGroup: boolean, title: string): ExportLine => ({
  createdAt: m.createdAt,
  sender: m.senderId === 'me' ? myName : isGroup ? getPerson(m.senderId)?.name ?? 'Unknown' : title,
  // cards are written out in full as text (they have no media to omit)
  kind: m.kind === 'contact' || m.kind === 'location' ? 'text' : m.kind,
  text: m.kind === 'contact' && m.contact ? contactText(m.contact) : m.kind === 'location' && m.location ? locationText(m.location) : m.text,
  caption: m.caption,
  fileName: m.media?.fileName,
  deleted: m.deleted,
  poll: m.poll?.question,
  system: m.kind === 'system' || !!m.notice,
});

/** Export one chat's messages as a text file (media not included) and open the share sheet. Used by Chat history
 *  and Group info › Export chat. Resolves true once the file was handed to the share sheet. */
export function useChatExport() {
  const { state, chatHistory, toast } = useApp();
  const [exporting, setExporting] = useState<string | null>(null);

  const exportChat = async (chat: Chat): Promise<boolean> => {
    if (exporting) return false;
    setExporting(chat.id);
    try {
      const messages = await chatHistory(chat.id);
      if (!messages.length) {
        toast(t('msgScreens.exportEmpty'));
        return false;
      }
      const myName = state.profile.name || 'You';
      const text = formatChatExport(chat.title, messages.map((m) => toLine(m, myName, chat.type === 'group', chat.title)), nowMs());
      const dir = new Directory(Paths.cache, 'chat-exports');
      if (!dir.exists) dir.create({ intermediates: true });
      const file = new File(dir, exportFileName(chat.title));
      if (file.exists) file.delete();
      file.create();
      file.write(text);
      if (!(await Sharing.isAvailableAsync())) {
        toast(t('msgScreens.sharingUnavailable'));
        return false;
      }
      await withSystemUi(() => Sharing.shareAsync(file.uri, { mimeType: 'text/plain', dialogTitle: t('msgScreens.exportDialogTitle', { name: chat.title }) }));
      return true;
    } catch (e) {
      log.warn('chat_export_failed', { err: e });
      toast(t('msgScreens.exportFailed'));
      return false;
    } finally {
      setExporting(null);
    }
  };

  return { exportChat, exporting };
}
