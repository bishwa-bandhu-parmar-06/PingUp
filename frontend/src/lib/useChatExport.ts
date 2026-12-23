import { useState } from 'react';
import * as Sharing from 'expo-sharing';
import { Directory, File, Paths } from 'expo-file-system';
import type { Chat, Message } from '@/data/types';
import { getPerson } from '@/data/people';
import { exportFileName, formatChatExport, type ExportLine } from '@/lib/chatSettings';
import { log } from '@/lib/storage/expo';
import { nowMs } from '@/lib/time';
import { useApp } from '@/store/AppStore';

const toLine = (m: Message, myName: string, isGroup: boolean, title: string): ExportLine => ({
  createdAt: m.createdAt,
  sender: m.senderId === 'me' ? myName : isGroup ? getPerson(m.senderId)?.name ?? 'Unknown' : title,
  kind: m.kind,
  text: m.text,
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
        toast('This chat has no messages to export');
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
        toast('Sharing isn’t available on this phone');
        return false;
      }
      await Sharing.shareAsync(file.uri, { mimeType: 'text/plain', dialogTitle: `Export chat with ${chat.title}` });
      return true;
    } catch (e) {
      log.warn('chat_export_failed', { err: e });
      toast('Couldn’t export this chat');
      return false;
    } finally {
      setExporting(null);
    }
  };

  return { exportChat, exporting };
}
