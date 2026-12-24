import type { ApiClient } from '@/services/api/client';
import type { KeysApi } from './client';
import type { PreKeyBundle } from './x3dh';

/** The public-key directory over the PingUp REST API (only public keys ever go over the wire). */
export const keysApi = (api: Pick<ApiClient, 'request'>): KeysApi => ({
  uploadBundle: (bundle) => api.request<{ count: number }>('/keys/bundle', { body: bundle }),
  fetchBundle: (userId) => api.request<PreKeyBundle>(`/keys/bundle/${encodeURIComponent(userId)}`),
  fetchBundles: (userIds) => api.request<{ bundles: PreKeyBundle[]; missing: string[] }>('/keys/bundles', { body: { userIds } }),
  count: () => api.request<{ count: number; identityKey: string | null; signedPreKeyId: number | null }>('/keys/count'),
  identities: async (userIds) => (await api.request<{ identities: Record<string, string | null> }>('/keys/identities', { body: { userIds } })).identities,
});
