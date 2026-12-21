import { useLocalSearchParams } from 'expo-router';
import { DEFAULT_PERMS, useGroupDraft, type Perms } from '@/lib/groupDraft';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';

/** The permissions of a group (?id=) or of the group being created (?draft=1). */
export function useGroupPerms(): { perms: Perms; draft: boolean; chatId: string; canEdit: boolean } {
  const p = useLocalSearchParams<{ id?: string; draft?: string }>();
  const { state } = useApp();
  const d = useGroupDraft();
  if (p.draft) return { perms: d.perms, draft: true, chatId: '', canEdit: true };
  const chatId = safeId(p.id ?? '') ?? '';
  const c = state.chats.find((x) => x.id === chatId);
  const perms: Perms = c
    ? { adminOnlyAdd: !!c.adminOnlyAdd, adminOnlyInvite: c.adminOnlyInvite !== false, approvalRequired: !!c.approvalRequired, adminOnlyMessages: !!c.adminOnlyMessages, adminOnlyEdit: !!c.adminOnlyEdit }
    : DEFAULT_PERMS;
  return { perms, draft: false, chatId, canEdit: !!c?.adminIds?.includes('me') && !c?.left };
}

