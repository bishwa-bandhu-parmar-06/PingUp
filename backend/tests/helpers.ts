/// <reference types="node" />
import { io as ioClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { loadConfig } from '../src/config/env.js';
import { startServer, type RunningServer } from '../src/server.js';
import { MemoryMailer } from '../src/services/mail.service.js';
import { MemoryPush } from '../src/services/push.service.js';
import type { GoogleVerifier } from '../src/services/google.service.js';

export interface TestServer extends RunningServer {
  mailer: MemoryMailer;
  push: MemoryPush;
  api: ReturnType<typeof request.agent>;
}

/** Real server on a random port: in-memory Postgres (PGlite), captured emails and pushes. */
export async function startTestServer(env: Record<string, string> = {}, opts: { google?: GoogleVerifier } = {}): Promise<TestServer> {
  const config = loadConfig({
    NODE_ENV: 'test',
    RATE_LIMIT_MULTIPLIER: '1000',
    OTP_RESEND_COOLDOWN_SECONDS: '0',
    JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef0123456789',
    OTP_SECRET: 'test-otp-secret-0123456789abcdef0123456789abcd',
    // the legacy suites exercise the old plaintext API; the E2EE suites pass 'false' (the production default)
    ALLOW_PLAINTEXT_MESSAGES: 'true',
    ...env,
  });
  const mailer = new MemoryMailer();
  const push = new MemoryPush();
  const server = await startServer({ config, memory: true, mailer, push, google: opts.google, port: 0, cleanupIntervalMs: 3_600_000 });
  return Object.assign(server, { mailer, push, api: request.agent(server.http) });
}

let seq = 0;
export interface TestUser {
  id: string;
  name: string;
  username: string;
  email: string;
  mobile: string;
  password: string;
  accessToken: string;
  refreshToken: string;
  deviceId: string;
}

export const PASSWORD = 'Sunrise#2026';
/** What the app sends at signup: the terms version shown + the 18+ confirmation. */
export const CONSENT = { termsVersion: '2026-12-22', ageConfirmed: true as const };

/** Signs up a fresh user (unique username/email/mobile). */
export async function signup(s: TestServer, over: Partial<{ name: string; username: string; email: string; mobile: string; password: string }> = {}): Promise<TestUser> {
  seq++;
  const n = String(seq).padStart(4, '0');
  const body = {
    name: over.name ?? `Tester ${n}`,
    username: over.username ?? `tester_${n}_${Math.random().toString(36).slice(2, 6)}`,
    email: over.email ?? `tester${n}.${Math.random().toString(36).slice(2, 6)}@example.com`,
    mobile: over.mobile ?? `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
    password: over.password ?? PASSWORD,
    consent: CONSENT,
    device: { name: 'Test phone', platform: 'android' as const },
  };
  const res = await s.api.post('/api/v1/auth/signup').send(body);
  if (res.status !== 201) throw new Error(`signup failed ${res.status}: ${JSON.stringify(res.body)}`);
  return {
    id: res.body.user.id,
    name: body.name,
    username: res.body.user.username,
    email: res.body.user.email,
    mobile: res.body.user.mobile,
    password: body.password,
    accessToken: res.body.accessToken,
    refreshToken: res.body.refreshToken,
    deviceId: res.body.deviceId,
  };
}

export const auth = (u: { accessToken: string }) => ({ Authorization: `Bearer ${u.accessToken}` });

export function connect(s: TestServer, u: { accessToken: string }, extra: object = {}): Promise<Socket> {
  return new Promise((resolve, reject) => {
    // like the app: it says in the handshake that it is in front (pass background: true / undefined to change)
    const socket = ioClient(s.url, { auth: { token: u.accessToken, background: false, ...extra }, transports: ['websocket'], reconnection: false, forceNew: true });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (e) => reject(e));
  });
}

export function emitAck<T = unknown>(socket: Socket, event: string, payload?: unknown): Promise<{ ok: boolean; data?: T; error?: { code: string; message: string } }> {
  return new Promise((resolve) => (payload === undefined ? socket.emit(event, resolve) : socket.emit(event, payload, resolve)));
}

/** Wait for one event (optionally matching a predicate). */
export function waitFor<T = any>(socket: Socket, event: string, pred: (p: T) => boolean = () => true, timeoutMs = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timeout waiting for ${event}`));
    }, timeoutMs);
    const handler = (p: T) => {
      if (!pred(p)) return;
      clearTimeout(t);
      socket.off(event, handler);
      resolve(p);
    };
    socket.on(event, handler);
  });
}

/** Resolve if the event does NOT arrive in `ms`. */
export function expectNo(socket: Socket, event: string, pred: (p: any) => boolean = () => true, ms = 300): Promise<void> {
  return new Promise((resolve, reject) => {
    const handler = (p: unknown) => {
      if (!pred(p)) return;
      socket.off(event, handler);
      reject(new Error(`unexpected ${event}: ${JSON.stringify(p)}`));
    };
    socket.on(event, handler);
    setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, ms);
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const cid = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** Two users that already share a direct chat. */
export async function pair(s: TestServer) {
  const a = await signup(s);
  const b = await signup(s);
  const res = await s.api.post('/api/v1/chats/direct').set(auth(a)).send({ userId: b.id });
  if (res.status !== 200) throw new Error(`direct failed ${res.status}: ${JSON.stringify(res.body)}`);
  // both opened it, so each is the other's contact (one side alone isn't enough)
  await s.api.post('/api/v1/chats/direct').set(auth(b)).send({ userId: a.id });
  return { a, b, chatId: res.body.id as string };
}

export async function send(s: TestServer, u: TestUser, chatId: string, text: string, extra: Record<string, unknown> = {}) {
  const res = await s.api.post(`/api/v1/chats/${chatId}/messages`).set(auth(u)).send({ clientMessageId: cid(), kind: 'text', text, ...extra });
  return res;
}
