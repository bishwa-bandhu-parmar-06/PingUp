import { router } from 'expo-router';
import { getPerson } from '@/data/people';
import { requireOnline } from '@/lib/connectivity';
import { groupCall } from '@/lib/groupCall';

/** Group avatars use an emoji; that's how we tell a group "person" apart from a contact. */
export const isGroupId = (id: string) => !!getPerson(id).emoji;

/** Call several people at once (live, up to 3 others). */
export function startGroupCall(userIds: string[], media: 'voice' | 'video') {
  if (userIds.length === 1) return startCall(userIds[0], media);
  if (!requireOnline()) return;
  void groupCall.start({ userIds, media }).then((ok) => { if (ok) router.push('/call/group'); });
}

/** Opens the right active-call screen for a contact or group. */
export function startCall(personId: string, media: 'voice' | 'video') {
  // offline-first: every screen opens offline; the call itself is where we say there's no connection
  if (!requireOnline()) return;
  if (isGroupId(personId)) {
    // live: a real group call with the group's members (up to 4 people); demo: the sample call
    if (groupCall.available) void groupCall.start({ chatId: personId, media }).then((ok) => {
      if (ok === 'pick') router.push({ pathname: '/new-call', params: { group: personId } });
      else if (ok) router.push('/call/group');
    });
    else router.push({ pathname: '/call/group', params: { id: personId } });
    return;
  }
  router.push({ pathname: media === 'video' ? '/call/video' : '/call/voice', params: { id: personId } });
}
