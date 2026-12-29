import express, { Router, type Request } from 'express';
import type { AppContext } from '../context.js';
import { authController } from '../controllers/auth.controller.js';
import { chatsController } from '../controllers/chats.controller.js';
import { callsController, groupsController, mediaController, statusController } from '../controllers/social.controller.js';
import { communitiesController } from '../controllers/community.controller.js';
import { usersController } from '../controllers/users.controller.js';
import { e2eeController } from '../controllers/e2ee.controller.js';
import { complianceController } from '../controllers/compliance.controller.js';
import { extrasController } from '../controllers/extras.controller.js';
import { securityController } from '../controllers/security.controller.js';
import { me, requireAuth } from '../middleware/auth.js';
import { markPushDelivered, verifyDeliveryToken } from '../services/delivery.service.js';
import { verifyDeclineToken } from '../services/call.service.js';
import { verifyGroupDeclineToken } from '../services/groupcall.service.js';
import { saveCrashReports } from '../services/crashReport.service.js';
import { parse } from '../validators/common.js';
import { crashReportsSchema } from '../validators/crash.js';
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
  r.post('/auth/google/link/code', limit.otpSendIp, a.googleLinkCode);
  r.post('/auth/google/link', limit.login, a.googleLink);
  r.post('/auth/complete-profile', ...authed, limit.profileSetup, a.completeProfile);
  r.post('/auth/otp/request', limit.otpSend, a.requestLoginOtp);
  r.post('/auth/otp/verify', limit.otpVerify, a.verifyLoginOtp);
  r.post('/auth/password/forgot', limit.otpSend, a.forgotPassword);
  r.post('/auth/password/verify', limit.otpVerify, a.verifyResetOtp);
  r.post('/auth/password/reset', limit.otpVerify, a.resetPassword);
  r.post('/auth/refresh', limit.refresh, a.refresh);
  r.post('/auth/logout', limit.logout, a.logout);
  r.post('/auth/logout-all', ...authed, a.logoutAll);
  r.get('/auth/devices', ...authed, a.devices);
  r.delete('/auth/devices/:deviceId', ...authed, a.revokeDevice);
  // Settings › Account › Sign-in methods
  r.get('/auth/methods', ...authed, a.methods);
  r.post('/auth/methods/google', ...authed, limit.otpVerifyUser, a.linkGoogleToMe);
  r.post('/auth/email/verify/request', ...authed, limit.otpSendUser, a.requestEmailVerification);
  r.post('/auth/email/verify', ...authed, limit.otpVerifyUser, a.verifyEmail);
  r.post('/auth/password/code', ...authed, limit.otpSendUser, a.requestPasswordCode);
  r.post('/auth/password/set', ...authed, limit.accountDelete, a.setPassword);
  r.post('/auth/email/change/code', ...authed, limit.otpSendUser, a.requestEmailProofCode);
  r.post('/auth/email/change/request', ...authed, limit.otpSendUser, a.requestEmailChange);
  r.post('/auth/email/change', ...authed, limit.otpVerifyUser, a.confirmEmailChange);
  r.put('/auth/username', ...authed, limit.profileSetup, a.changeUsername);
  r.put('/auth/mobile', ...authed, limit.profileSetup, a.changeMobile);

  /* two-step verification PIN & passkeys -------------------------------- */
  const sec = securityController(ctx);
  r.post('/auth/two-step/verify', limit.twoStepVerify, sec.twoStepVerify);
  r.post('/auth/two-step/forgot', limit.otpSend, sec.twoStepForgot);
  r.post('/auth/two-step/reset', limit.otpVerify, sec.twoStepReset);
  r.get('/auth/two-step', ...authed, sec.twoStepStatus);
  r.post('/auth/two-step', ...authed, limit.accountDelete, sec.twoStepEnable);
  r.put('/auth/two-step/pin', ...authed, limit.accountDelete, sec.twoStepChange);
  r.post('/auth/two-step/disable', ...authed, limit.accountDelete, sec.twoStepDisable);
  r.post('/auth/two-step/confirm', ...authed, limit.otpVerifyUser, sec.twoStepConfirm);
  r.put('/auth/two-step/email', ...authed, limit.otpSendUser, sec.twoStepEmail);
  r.post('/auth/two-step/email/code', ...authed, limit.otpSendUser, sec.twoStepEmailResend);
  r.post('/auth/two-step/email/verify', ...authed, limit.otpVerifyUser, sec.twoStepEmailVerify);
  r.delete('/auth/two-step/reset', ...authed, sec.twoStepCancelReset);
  r.get('/auth/passkeys/config', sec.passkeyConfig);
  r.post('/auth/passkeys/login/options', limit.passkeyLogin, sec.passkeyLoginOptions);
  r.post('/auth/passkeys/login', limit.passkeyLogin, sec.passkeyLogin);
  r.post('/auth/reauth/code', ...authed, limit.otpSendUser, sec.reauthCode);
  r.get('/auth/passkeys', ...authed, sec.passkeyList);
  r.post('/auth/passkeys/register/options', ...authed, limit.accountDelete, sec.passkeyRegisterOptions);
  r.post('/auth/passkeys', ...authed, limit.profileSetup, sec.passkeyRegister);
  r.patch('/auth/passkeys/:id', ...authed, sec.passkeyRename);
  r.delete('/auth/passkeys/:id', ...authed, sec.passkeyDelete);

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
  r.post('/users/me/delete-code', ...authed, limit.otpSendUser, legal.deletionCode);
  r.delete('/users/me', ...authed, limit.accountDelete, legal.deleteMe);
  r.post('/users/me/consent', ...authed, legal.consent);
  r.post('/reports', ...authed, limit.report, legal.report);
  r.get('/reports/mine', ...authed, legal.myReports);
  // Settings › Help › Send crash reports automatically (opt-in)
  r.post('/crash-reports', ...authed, limit.crashReport, async (req, res) => {
    res.status(201).json(await saveCrashReports(ctx, me(req), parse(crashReportsSchema, req.body).reports));
  });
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
  // its own budget of people per hour (keys.service)
  r.post('/keys/bundles', ...authed, e.fetchBundles);
  r.get('/keys/bundle/:userId', ...authed, limit.search, e.fetchBundle);
  r.post('/relay/send', ...authed, e.send);
  r.get('/relay/pending', ...authed, e.pending);
  r.post('/relay/ack', ...authed, e.ack);
  r.post('/relay/media-downloaded', ...authed, e.mediaDownloaded);
  // the phone got a message push (Vaanio closed): ✓✓ for the messages that push names; its signed token is the proof
  r.post('/relay/delivered', ...limit.pushDelivered((req) => {
    const b = (req.body ?? {}) as { u?: unknown; k?: unknown };
    return verifyDeliveryToken(ctx.config.jwt.accessSecret, String(b.u ?? ''), String(b.k ?? '')) ? `d:${String(b.u)}` : null;
  }), async (req, res) => {
    const b = (req.body ?? {}) as { u?: unknown; k?: unknown };
    res.json(await markPushDelivered(ctx, String(b.u ?? ''), String(b.k ?? '')));
  });

  /* scheduled messages (ciphertext), message requests, broadcast reach, GIF proxy ------------- */
  const x = extrasController(ctx);
  r.post('/scheduled-messages', ...authed, x.schedule);
  r.get('/scheduled-messages', ...authed, x.scheduled);
  r.delete('/scheduled-messages/:id', ...authed, x.cancelScheduled);
  r.post('/scheduled-messages/:id/send-now', ...authed, x.sendNow);
  r.post('/chats/:id/accept', ...authed, x.accept);
  r.post('/broadcasts/reach', ...authed, limit.search, x.broadcastReach);
  r.get('/gifs/config', ...authed, x.gifConfig);
  r.get('/gifs/search', ...authed, limit.gifSearch, x.gifSearch);
  r.get('/gifs/media/:token', requireAuth(ctx), limit.gifMedia, x.gifMedia);
  r.get('/emoji/anim/:code', requireAuth(ctx), limit.gifMedia, x.animatedEmoji);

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
  r.put('/groups/:id/roles/:userId', ...authed, g.role);

  /* communities: an announcement group plus linked groups ----------------- */
  const cm = communitiesController(ctx);
  r.get('/communities', ...authed, cm.list);
  r.post('/communities', ...authed, cm.create);
  r.post('/communities/join', ...authed, cm.join);
  r.get('/communities/invite/:code', ...authed, cm.preview);
  r.get('/communities/:id', ...authed, cm.info);
  r.patch('/communities/:id', ...authed, cm.update);
  r.delete('/communities/:id', ...authed, cm.deactivate);
  r.get('/communities/:id/members', ...authed, cm.members);
  r.post('/communities/:id/members', ...authed, cm.addMembers);
  r.delete('/communities/:id/members/:userId', ...authed, cm.removeMember);
  r.put('/communities/:id/admins/:userId', ...authed, cm.promote);
  r.delete('/communities/:id/admins/:userId', ...authed, cm.demote);
  r.post('/communities/:id/invite', ...authed, cm.rotateInvite);
  r.post('/communities/:id/exit', ...authed, cm.exit);
  r.post('/communities/:id/groups', ...authed, cm.link);
  r.post('/communities/:id/groups/new', ...authed, cm.newGroup);
  r.delete('/communities/:id/groups/:chatId', ...authed, cm.unlink);
  r.post('/communities/:id/groups/:chatId/join', ...authed, cm.joinGroup);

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
  r.get('/statuses/scheduled', ...authed, s.scheduled);
  r.post('/statuses/scheduled', ...authed, s.schedule);
  r.patch('/statuses/scheduled/:id', ...authed, s.reschedule);
  r.delete('/statuses/scheduled/:id', ...authed, s.cancelScheduled);
  r.delete('/statuses/:id', ...authed, s.remove);
  r.post('/statuses/:id/view', ...authed, s.view);
  r.put('/statuses/:id/reaction', ...authed, s.react);
  r.get('/statuses/:id/viewers', ...authed, s.viewers);
  r.post('/statuses/:id/reply', ...authed, s.reply);

  /* calls & media --------------------------------------------------------- */
  const k = callsController(ctx);
  r.get('/calls', ...authed, k.history);
  // "Decline" on a call notification: no sign-in, a token that can only decline that one call
  const pushTok = (req: Request) => String((req.body as { token?: unknown } | undefined)?.token ?? '');
  const callKey = (req: Request) => { const u = verifyDeclineToken(ctx.config.jwt.accessSecret, String(req.params.id), pushTok(req)); return u && `c:${req.params.id}:${u}`; };
  const groupKey = (req: Request) => { const u = verifyGroupDeclineToken(ctx.config.jwt.accessSecret, String(req.params.id), pushTok(req)); return u && `g:${req.params.id}:${u}`; };
  r.post('/calls/:id/decline-from-push', ...limit.callPush(callKey), async (req, res) => {
    const out = ctx.calls ? await ctx.calls.declineFromPush(String(req.params.id), String((req.body as { token?: unknown })?.token ?? '')) : { declined: false };
    res.json(out);
  });
  // the phone rings from the push (app closed / locked): the caller sees "Ringing" (same one-call token)
  r.post('/calls/:id/ringing-from-push', ...limit.callPush(callKey), (req, res) => {
    const out = ctx.calls ? ctx.calls.ringingFromPush(String(req.params.id), String((req.body as { token?: unknown })?.token ?? '')) : { ringing: false };
    res.json(out);
  });
  // the same for a group call ringing on the notification (token for that one room and person)
  r.post('/group-calls/:id/decline-from-push', ...limit.callPush(groupKey), async (req, res) => {
    const out = ctx.groupCalls ? await ctx.groupCalls.declineFromPush(String(req.params.id), String((req.body as { token?: unknown })?.token ?? '')) : { declined: false };
    res.json(out);
  });
  // after a reconnect: which call am I in, or ringing for?
  r.get('/calls/current', ...authed, k.current);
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
