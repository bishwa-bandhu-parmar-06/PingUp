/** My communities and the open community's details, kept in memory only (refetched on every connect, gone at
 *  logout) and refreshed by the server's community:* events. */
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '@/services/api';
import { sockets } from '@/services/socket';
import type { CommunityInfo, CommunityPreview, CommunitySummary } from './communityCore';

const listeners = new Set<() => void>();
let list: CommunitySummary[] = [];
const infos = new Map<string, CommunityInfo | null>();
/** ids whose last load failed (not a 404): screens show Retry instead of a spinner */
const failed = new Set<string>();
const emit = () => listeners.forEach((f) => f());
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

export async function reloadCommunities() {
  const r = await api.request<{ communities: CommunitySummary[] }>('/communities');
  list = r.communities;
  emit();
}

export async function loadCommunity(id: string): Promise<CommunityInfo | null> {
  try {
    const info = await api.request<CommunityInfo>(`/communities/${id}`);
    infos.set(id, info);
    failed.delete(id);
    return info;
  } catch (e) {
    // 404: not (or no longer) a member
    if ((e as { status?: number }).status === 404) { infos.set(id, null); failed.delete(id); } else failed.add(id);
    throw e;
  } finally {
    emit();
  }
}

function forget(id: string) {
  list = list.filter((c) => c.id !== id);
  infos.set(id, null);
  emit();
}

const refresh = (id?: string) => {
  void reloadCommunities().catch(() => {});
  if (id && infos.has(id)) void loadCommunity(id).catch(() => {});
};

sockets.onLifecycle(
  (s) => {
    s.on('connect', () => refresh());
    s.on('community:updated', (p: { communityId?: string }) => refresh(p?.communityId));
    s.on('community:removed', (p: { communityId?: string }) => p?.communityId && forget(p.communityId));
    s.on('community:deleted', (p: { communityId?: string }) => p?.communityId && forget(p.communityId));
    // a group linked or unlinked changes the open community's list
    s.on('chat:settings', () => { for (const id of infos.keys()) if (infos.get(id)) void loadCommunity(id).catch(() => {}); });
    if (s.connected) refresh();
  },
  () => {
    // logged out (or "Log out and clear local data"): nothing of this account stays
    list = [];
    infos.clear();
    failed.clear();
    emit();
  },
);

export function useCommunities(): CommunitySummary[] {
  return useSyncExternalStore(subscribe, () => list);
}

/** undefined while loading, null when it isn't (or is no longer) mine. */
export function useCommunity(id: string): CommunityInfo | null | undefined {
  const info = useSyncExternalStore(subscribe, () => infos.get(id));
  useEffect(() => {
    if (id) void loadCommunity(id).catch(() => {});
  }, [id]);
  return info;
}

/** The last load of this community failed (offline, server error); `retryCommunity` tries again. */
export function useCommunityFailed(id: string): boolean {
  return useSyncExternalStore(subscribe, () => failed.has(id));
}
export function retryCommunity(id: string) {
  failed.delete(id);
  emit();
  void loadCommunity(id).catch(() => {});
}

/** Community API calls; each throws ApiError with the server's reason. */
export const communities = {
  async create(body: { name: string; description?: string; avatarUrl?: string; groupIds?: string[] }) {
    const info = await api.request<CommunityInfo>('/communities', { body });
    infos.set(info.id, info);
    await reloadCommunities().catch(() => {});
    return info;
  },
  async update(id: string, patch: { name?: string; description?: string; avatarUrl?: string | null; adminOnlyAddGroups?: boolean }) {
    infos.set(id, await api.request<CommunityInfo>(`/communities/${id}`, { method: 'PATCH', body: patch }));
    emit();
    void reloadCommunities().catch(() => {});
  },
  async link(id: string, chatIds: string[]) {
    await api.request(`/communities/${id}/groups`, { body: { chatIds } });
    await loadCommunity(id);
  },
  async newGroup(id: string, body: { title: string; description?: string; approvalRequired?: boolean }) {
    const r = await api.request<{ chat: { id: string } }>(`/communities/${id}/groups/new`, { body });
    await loadCommunity(id).catch(() => {});
    return r.chat.id;
  },
  async unlink(id: string, chatId: string) {
    await api.request(`/communities/${id}/groups/${chatId}`, { method: 'DELETE' });
    await loadCommunity(id).catch(() => {});
  },
  async joinGroup(id: string, chatId: string) {
    const r = await api.request<{ chatId: string; pending: boolean; alreadyMember: boolean }>(`/communities/${id}/groups/${chatId}/join`, { body: {} });
    await loadCommunity(id).catch(() => {});
    return r;
  },
  members: (id: string) => api.request<{ members: { user: { id: string; name: string; avatarUrl?: string | null; about?: string | null }; role: 'admin' | 'member'; joinedAt: string }[] }>(`/communities/${id}/members`),
  async addMembers(id: string, userIds: string[]) {
    const r = await api.request<{ added: string[]; skipped: string[]; needsInvite: string[] }>(`/communities/${id}/members`, { body: { userIds } });
    await loadCommunity(id).catch(() => {});
    return r;
  },
  async removeMember(id: string, userId: string) {
    await api.request(`/communities/${id}/members/${userId}`, { method: 'DELETE' });
    await loadCommunity(id).catch(() => {});
    return true;
  },
  async setAdmin(id: string, userId: string, admin: boolean) {
    await api.request(`/communities/${id}/admins/${userId}`, { method: admin ? 'PUT' : 'DELETE' });
    await loadCommunity(id).catch(() => {});
  },
  async resetInvite(id: string) {
    await api.request(`/communities/${id}/invite`, { body: {} });
    await loadCommunity(id).catch(() => {});
  },
  /** true when done (the screen then leaves; see community-info's `leaving`) */
  async exit(id: string) {
    await api.request(`/communities/${id}/exit`, { body: {} });
    forget(id);
    return true;
  },
  async deactivate(id: string) {
    await api.request(`/communities/${id}`, { method: 'DELETE' });
    forget(id);
    return true;
  },
  preview: (code: string) => api.request<CommunityPreview>(`/communities/invite/${code}`),
  async join(code: string) {
    const r = await api.request<{ communityId: string; announcementChatId: string; alreadyMember: boolean }>('/communities/join', { body: { code } });
    await reloadCommunities().catch(() => {});
    return r;
  },
};
