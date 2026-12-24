/** Connects live.ts's status hooks to the phone's archive and scheduled list (imported once by the app store). */
import { statusHooks } from '@/lib/statusHooks';
import { archivePosted, statusArchive } from '@/lib/statusArchiveStore';
import { addPendingMentions, rememberScheduledClient, scheduledStatuses, takePendingMentions, takeScheduledClient, type ScheduledStatusDTO } from '@/lib/statusScheduled';

statusHooks.set({
  posted(src, at, scheduled) {
    void archivePosted(src, at);
    if (!scheduled) return;
    scheduledStatuses.added(scheduled as ScheduledStatusDTO);
    const d = scheduled as ScheduledStatusDTO;
    if (d.clientId ?? src.clientId) void rememberScheduledClient(d.id, (d.clientId ?? src.clientId)!).catch(() => undefined);
    if ((scheduled as ScheduledStatusDTO).mentions?.length) void addPendingMentions(src.clientId).catch(() => undefined);
  },
  published(id) {
    scheduledStatuses.gone(id);
    void takeScheduledClient(id).catch(() => undefined);
  },
  failed(id) {
    const was = scheduledStatuses.gone(id);
    // after a restart the list may not be loaded: the phone's own id map still knows the archive entry
    void takeScheduledClient(id).catch(() => undefined).then((kept) => {
      const clientId = was?.clientId ?? kept;
      if (clientId) return statusArchive.remove(clientId);
    });
  },
  refreshScheduled() {
    void scheduledStatuses.refresh().catch(() => undefined);
  },
  owedMentions: (ids) => takePendingMentions(ids).catch(() => []),
  reset() {
    scheduledStatuses.reset();
  },
});
