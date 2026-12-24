import { api, isApiConfigured } from '@/services/api';
import { flushCrashReports } from './crashUpload';

/** POST waiting crash reports (opt-in, signed in); five at most per request. */
export function sendCrashReportsSoon(delayMs = 0) {
  if (!isApiConfigured) return;
  setTimeout(() => {
    void api.hasSession().then((ok) => {
      if (ok) void flushCrashReports((reports) => api.request('/crash-reports', { body: { reports } }));
    }, () => {});
  }, delayMs);
}
