import express, { Router } from 'express';
import type { AppContext } from '../context.js';
import { authController } from '../controllers/auth.controller.js';
import { chatsController } from '../controllers/chats.controller.js';
import { callsController, groupsController, mediaController, statusController } from '../controllers/social.controller.js';
import { usersController } from '../controllers/users.controller.js';
import { e2eeController } from '../controllers/e2ee.controller.js';
import { complianceController } from '../controllers/compliance.controller.js';
import { requireAuth } from '../middleware/auth.js';
import type { Limiters } from '../middleware/rateLimit.js';

/** All REST routes, mounted at /api/v1. Real-time events live in src/sockets. */
export function apiRouter(ctx: AppContext, limit: Limiters) {
  const r = Router();
  const authed = [requireAuth(ctx), limit.api];

  /* app updates: public, so a signed-out or very old app can ask too ------ */
  r.get('/app/version', (_req, res) => { res.json(ctx.config.appVersion); });

  /* auth ------------------------------------------------------------- */
  const a = authController(ctx);
  r.post('/auth/signup', limit.signup, a.signup);
  r.get('/auth/availability', limit.availability, a.availability);
  r.post('/auth/login', limit.login, a.login);
  r.post('/auth/google', limit.google, a.google);
  r.post('/auth/google/link/code', limit.otpSend, a.googleLinkCode);
  r.post('/auth/google/link', limit.login, a.googleLink);
  r.post('/auth/complete-profile', ...authed, limit.profileSetup, a.completeProfile);
  r.post('/auth/otp/request', limit.otpSend, a.requestLoginOtp);
  r.post('/auth/otp/verify', limit.otpVerify, a.verifyLoginOtp);
  r.post('/auth/password/forgot', limit.otpSend, a.forgotPassword);
  r.post('/auth/password/verify', limit.otpVerify, a.verifyResetOtp);
  r.post('/auth/password/reset', limit.otpVerify, a.resetPassword);
  r.post('/auth/refresh', limit.refresh, a.refresh);
  r.post('/auth/logout', limit.refresh, a.logout);
  r.post('/auth/logout-all', ...authed, a.logoutAll);
  r.get('/auth/devices', ...authed, a.devices);
  r.delete('/auth/devices/:deviceId', ...authed, a.revokeDevice);
  // Settings › Account › Sign-in methods
  r.get('/auth/methods', ...authed, a.methods);
  r.post('/auth/methods/google', ...authed, limit.google, a.linkGoogleToMe);
  r.post('/auth/email/verify/request', ...authed, limit.otpSend, a.requestEmailVerification);
  r.post('/auth/email/verify', ...authed, limit.otpVerify, a.verifyEmail);
  r.post('/auth/password/code', ...authed, limit.otpSend, a.requestPasswordCode);
  r.post('/auth/password/set', ...authed, limit.accountDelete, a.setPassword);
  r.post('/auth/email/change/code', ...authed, limit.otpSend, a.requestEmailProofCode);
  r.post('/auth/email/change/request', ...authed, limit.otpSend, a.requestEmailChange);
  r.post('/auth/email/change', ...authed, limit.otpVerify, a.confirmEmailChange);
  r.put('/auth/username', ...authed, limit.profileSetup, a.changeUsername);
  r.put('/auth/mobile', ...authed, limit.profileSetup, a.changeMobile);

  /* users & contacts --------------------------------------------------- */
  const u = usersController(ctx);
  r.get('/users/me', ...authed, u.me);
  r.post('/contacts/sync', ...authed, limit.contactSync, u.syncContacts);
  r.patch('/users/me', ...authed, u.updateMe);
  r.patch('/users/me/settings', ...authed, u.settings);
  r.get('/users/me/privacy', ...authed, u.privacy);
  r.put('/users/me/push-token', ...authed, u.pushToken);
  r.get('/users/me/blocked', ...authed, u.blocked);
  r.get('/users/me/about-history', ...authed, u.aboutHistory);
  r.delete('/users/me/about-history', ...authed, u.clearAbout);
  r.delete('/users/me/about-history/:id', ...authed, u.deleteAbout);

  /* account deletion, consent, abuse reports ------------------------------ */
  const legal = complianceController(ctx);
  r.post('/users/me/delete-code', ...authed, limit.otpSend, legal.deletionCode);
  r.delete('/users/me', ...authed, limit.accountDelete, legal.deleteMe);
  r.post('/users/me/consent', ...authed, legal.consent);
  r.post('/reports', ...authed, limit.report, legal.report);
  r.get('/reports/mine', ...authed, legal.myReports);
  r.get('/users/search', ...authed, limit.search, u.search);
  // POST, so the typed number never lands in a URL / access log
  r.post('/users/lookup-number', ...authed, limit.numberLookup, u.lookupNumber);
  r.get('/users/:id', ...authed, u.profile);
  r.put('/users/:id/block', ...authed, u.block);
  r.delete('/users/:id/block', ...authed, u.unblock);

  /* chats & messages ---------------------------------------------------- */
  const c = chatsController(ctx);
  r.get('/chats', ...authed, c.list);
  r.post('/chats/direct', ...authed, c.openDirect);
  r.post('/chats/self', ...authed, c.openSelf);
  r.post('/chats/actions', ...authed, c.actions);
  r.get('/chats/:id', ...authed, c.get);
  r.get('/chats/:id/messages', ...authed, c.messages);
  r.post('/chats/:id/messages', ...authed, c.send);
  r.post('/chats/:id/read', ...authed, c.read);
  r.post('/chats/:id/clear', ...authed, c.clear);
  r.put('/chats/:id/disappearing', ...authed, c.disappearing);
  r.delete('/chats/:id', ...authed, c.remove);

  r.get('/messages/starred', ...authed, c.starred);
  r.post('/messages/delivered', ...authed, c.delivered);
  r.post('/messages/forward', ...authed, c.forward);
  r.post('/messages/media-downloaded', ...authed, c.mediaDownloaded);
  r.post('/messages/hide', ...authed, c.hide);
  r.post('/messages/cancel', ...authed, c.cancel);
  r.patch('/messages/:id', ...authed, c.edit);
  r.delete('/messages/:id', ...authed, c.deleteMessage);
  r.put('/messages/:id/reaction', ...authed, c.react);
  r.put('/messages/:id/star', ...authed, c.star);
  r.post('/messages/:id/vote', ...authed, c.vote);
  r.get('/sync', ...authed, c.sync);

  /* end-to-end encryption: public key bundles + the ciphertext relay -------- */
  const e = e2eeController(ctx);
  r.post('/keys/bundle', ...authed, e.uploadBundle);
  r.get('/keys/count', ...authed, e.count);
  // 30/min/user on top of the service's hourly id budget
  r.post('/keys/identities', ...authed, limit.identities, e.identities);
  r.get('/keys/bundle/:userId', ...authed, limit.search, e.fetchBundle);
  r.post('/relay/send', ...authed, e.send);
  r.get('/relay/pending', ...authed, e.pending);
  r.post('/relay/ack', ...authed, e.ack);
  r.post('/relay/media-downloaded', ...authed, e.mediaDownloaded);

  /* groups ---------------------------------------------------------------- */
  const g = groupsController(ctx);
  r.post('/groups', ...authed, g.create);
  r.post('/groups/join', ...authed, g.join);
  r.get('/groups/invite/:code', ...authed, g.preview);
  r.get('/groups/:id', ...authed, g.info);
  r.patch('/groups/:id', ...authed, g.update);
  r.post('/groups/:id/members', ...authed, g.addMembers);
  r.delete('/groups/:id/members/:userId', ...authed, g.removeMember);
  r.put('/groups/:id/admins/:userId', ...authed, g.promote);
  r.delete('/groups/:id/admins/:userId', ...authed, g.demote);
  r.post('/groups/:id/invite', ...authed, g.rotateInvite);
  r.post('/groups/:id/exit', ...authed, g.exit);
  r.post('/groups/:id/requests/:userId', ...authed, g.answerRequest);
  r.put('/groups/:id/tag', ...authed, g.tag);

  /* status ---------------------------------------------------------------- */
  const s = statusController(ctx);
  r.get('/statuses', ...authed, s.feed);
  r.post('/statuses', ...authed, s.post);
  r.get('/statuses/audience', ...authed, s.getAudience);
  r.put('/statuses/audience', ...authed, s.audience);
  r.get('/statuses/close-friends', ...authed, s.closeFriends);
  r.put('/statuses/close-friends', ...authed, s.setCloseFriends);
  r.put('/statuses/mutes/:userId', ...authed, s.mute);
  r.delete('/statuses/mutes/:userId', ...authed, s.unmute);
  r.delete('/statuses/:id', ...authed, s.remove);
  r.post('/statuses/:id/view', ...authed, s.view);
  r.put('/statuses/:id/reaction', ...authed, s.react);
  r.get('/statuses/:id/viewers', ...authed, s.viewers);
  r.post('/statuses/:id/reply', ...authed, s.reply);

  /* calls & media --------------------------------------------------------- */
  const k = callsController(ctx);
  r.get('/calls', ...authed, k.history);
  // "Decline" on a call notification: no sign-in, a token that can only decline that one call
  r.post('/calls/:id/decline-from-push', limit.refresh, async (req, res) => {
    const out = ctx.calls ? await ctx.calls.declineFromPush(String(req.params.id), String((req.body as { token?: unknown })?.token ?? '')) : { declined: false };
    res.json(out);
  });
  // the same for a group call ringing on the notification (token for that one room and person)
  r.post('/group-calls/:id/decline-from-push', limit.refresh, async (req, res) => {
    const out = ctx.groupCalls ? await ctx.groupCalls.declineFromPush(String(req.params.id), String((req.body as { token?: unknown })?.token ?? '')) : { declined: false };
    res.json(out);
  });
  r.get('/calls/ice-servers', ...authed, k.iceServers);
  r.delete('/calls', ...authed, k.clear);
  r.post('/calls/links', ...authed, k.createLink);
  r.patch('/calls/links/:code', ...authed, k.updateLink);
  r.get('/calls/events', ...authed, k.events);
  r.post('/calls/events', ...authed, k.createEvent);
  r.get('/calls/events/:id', ...authed, k.event);
  r.put('/calls/events/:id', ...authed, k.updateEvent);
  r.delete('/calls/events/:id', ...authed, k.cancelEvent);
  r.put('/calls/events/:id/rsvp', ...authed, k.rsvp);

  const m = mediaController(ctx);
  r.post('/media/upload-url', ...authed, limit.upload, m.uploadUrl);
  // local dev storage only: the signed URL is the credential (like a presigned cloud upload), checked before
  // the body is read. With cloud storage (production) the route doesn't exist.
  if (ctx.config.storage.provider === 'local') {
    r.put('/media/local/*key', limit.upload, m.localCheck, express.raw({ type: () => true, limit: '101mb', inflate: false }), m.localPut);
  }

  return r;
}
