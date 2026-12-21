/**
 * Concurrency check: N real Socket.io clients (default 120) connected at once, chatting in pairs and in
 * groups, typing and heart-beating — then reports connect time, ack latency (p50/p95/p99), delivery
 * completeness, duplicates and server memory.
 *
 *   npm run load-test                         # in-process server, in-memory Postgres (PGlite)
 *   USERS=200 MESSAGES=10 npm run load-test
 *   LOAD_TEST_URL=http://localhost:4000 npm run load-test   # against a running server
 *     (start that server with RATE_LIMIT_MULTIPLIER=100 so 100+ signups from one IP aren't throttled)
 */
import { performance } from 'node:perf_hooks';
import { io as ioClient, type Socket } from 'socket.io-client';
import { loadConfig } from '../src/config/env.js';
import { startServer, type RunningServer } from '../src/server.js';
import { MemoryMailer } from '../src/services/mail.service.js';
import { MemoryPush } from '../src/services/push.service.js';

const USERS = Number(process.env.USERS ?? 120);
const MESSAGES = Number(process.env.MESSAGES ?? 5); // per user per chat
const GROUP_SIZE = 10;
const STEADY_SECONDS = Number(process.env.STEADY_SECONDS ?? 15);
const STEADY_INTERVAL_MS = Number(process.env.STEADY_INTERVAL_MS ?? 5000); // avg gap between one user's messages

const pct = (arr: number[], p: number) => {
  const s = [...arr].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : 0;
};
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const ms = (n: number) => `${n.toFixed(1)} ms`;

async function pool<T>(items: T[], size: number, fn: (x: T, i: number) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  }));
}

async function main() {
  let server: RunningServer | undefined;
  let base = process.env.LOAD_TEST_URL;
  if (!base) {
    const config = loadConfig({
      NODE_ENV: 'test',
      RATE_LIMIT_MULTIPLIER: '100',
      JWT_ACCESS_SECRET: 'load-test-access-secret-0123456789abcdef0123',
      OTP_SECRET: 'load-test-otp-secret-0123456789abcdef0123456789',
      ...(process.env.DATABASE_URL ? { DATABASE_URL: process.env.DATABASE_URL, DB_SSL: process.env.DB_SSL ?? 'false', DB_POOL_MAX: '20' } : {}),
    });
    server = await startServer({ config, memory: !config.db.url, mailer: new MemoryMailer(), push: new MemoryPush(), port: 0, cleanupIntervalMs: 3_600_000 });
    base = server.url;
  }
  const api = async (path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + '/api/v1' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${path} ${res.status} ${JSON.stringify(json)}`);
    return json as any;
  };

  console.log(`\nPingUp load test → ${base}  (${USERS} users, ${MESSAGES} msgs/user/chat)\n`);
  const run = Date.now().toString(36);

  // 1. accounts
  let t = performance.now();
  const users: { id: string; token: string }[] = new Array(USERS);
  await pool([...Array(USERS).keys()], 16, async (i) => {
    const r = await api('/auth/signup', {
      name: `Load ${i}`, username: `load_${run}_${i}`, email: `load.${run}.${i}@example.com`,
      mobile: `+9197${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, password: 'LoadTest#2026',
    });
    users[i] = { id: r.user.id, token: r.accessToken };
  });
  const signupMs = performance.now() - t;

  // 2. chats: pairs (0-1, 2-3, …) + groups of GROUP_SIZE
  const directs: { chatId: string; members: number[] }[] = [];
  for (let i = 0; i + 1 < USERS; i += 2) {
    const c = await api('/chats/direct', { userId: users[i + 1].id }, users[i].token);
    directs.push({ chatId: c.id, members: [i, i + 1] });
  }
  const groups: { chatId: string; members: number[] }[] = [];
  for (let i = 0; i + GROUP_SIZE <= USERS; i += GROUP_SIZE) {
    const members = [...Array(GROUP_SIZE).keys()].map((k) => i + k);
    const g = await api('/groups', { title: `Load group ${i / GROUP_SIZE}`, memberIds: members.slice(1).map((m) => users[m].id) }, users[i].token);
    groups.push({ chatId: g.chat.id, members });
  }

  // 3. connect everyone at once
  t = performance.now();
  const connectTimes: number[] = [];
  const sockets: Socket[] = await Promise.all(
    users.map((u) => new Promise<Socket>((resolve, reject) => {
      const t0 = performance.now();
      const s = ioClient(base!, { auth: { token: u.token }, transports: ['websocket'], reconnection: false, forceNew: true, timeout: 20_000 });
      s.once('connect', () => { connectTimes.push(performance.now() - t0); resolve(s); });
      s.once('connect_error', reject);
    })),
  );
  const connectAllMs = performance.now() - t;
  const peakConnected = server ? server.io.engine.clientsCount : sockets.filter((s) => s.connected).length;

  // 4. traffic
  const received = new Map<number, Set<string>>();
  let duplicates = 0;
  sockets.forEach((s, i) => {
    received.set(i, new Set());
    s.on('message:new', (m: { id: string; senderId: string }) => {
      if (m.senderId === users[i].id) return;
      const set = received.get(i)!;
      if (set.has(m.id)) duplicates++;
      set.add(m.id);
      // recipients ack delivery like the app does
      s.emit('message:delivered', { messageIds: [m.id] });
    });
  });

  const ackLatency: number[] = [];
  let failed = 0;
  const expected = new Map<number, number>();
  const chats = [...directs, ...groups];
  for (const c of chats) for (const m of c.members) expected.set(m, (expected.get(m) ?? 0) + (c.members.length - 1) * MESSAGES);

  const memBefore = process.memoryUsage();
  t = performance.now();
  const sendOne = (i: number, chatId: string, n: number) => new Promise<void>((resolve) => {
    const t0 = performance.now();
    sockets[i].emit('typing', { chatId, isTyping: true });
    sockets[i].emit('message:send', { chatId, clientMessageId: `lt${run}u${i}c${chatId.slice(0, 8)}n${n}`, text: `msg ${n} from ${i} 🚀` }, (ack: { ok: boolean }) => {
      if (ack?.ok) ackLatency.push(performance.now() - t0);
      else failed++;
      resolve();
    });
  });
  await Promise.all(
    users.map(async (_, i) => {
      const mine = chats.filter((c) => c.members.includes(i));
      for (let n = 0; n < MESSAGES; n++) {
        await Promise.all(mine.map((c) => sendOne(i, c.chatId, n)));
        sockets[i].emit('heartbeat', () => {});
      }
    }),
  );
  const sendPhaseMs = performance.now() - t;

  // wait for fan-out to settle
  const totalExpected = [...expected.values()].reduce((a, b) => a + b, 0);
  const deadline = Date.now() + 30_000;
  let totalReceived = 0;
  while (Date.now() < deadline) {
    totalReceived = [...received.values()].reduce((a, s) => a + s.size, 0);
    if (totalReceived >= totalExpected) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const sent = ackLatency.length;

  // 5. steady state: everyone chats at a human pace (one message every ~5 s each, jittered)
  const steadyLatency: number[] = [];
  let steadyFailed = 0;
  let steadySent = 0;
  const steadyEnd = Date.now() + STEADY_SECONDS * 1000;
  t = performance.now();
  await Promise.all(
    users.map(async (_, i) => {
      const mine = chats.filter((c) => c.members.includes(i));
      let n = 1000;
      await new Promise((r) => setTimeout(r, Math.random() * STEADY_INTERVAL_MS));
      while (Date.now() < steadyEnd) {
        const c = mine[n % mine.length];
        const t0 = performance.now();
        steadySent++;
        await new Promise<void>((resolve) => {
          sockets[i].emit('message:send', { chatId: c.chatId, clientMessageId: `lt${run}u${i}s${n++}`, text: 'steady 💬' }, (ack: { ok: boolean }) => {
            if (ack?.ok) steadyLatency.push(performance.now() - t0);
            else steadyFailed++;
            resolve();
          });
        });
        await new Promise((r) => setTimeout(r, STEADY_INTERVAL_MS * (0.5 + Math.random())));
      }
    }),
  );
  const steadyMs = performance.now() - t;
  const memAfter = process.memoryUsage();

  // a reconnect storm: everyone drops and comes back
  t = performance.now();
  sockets.forEach((s) => s.disconnect());
  await Promise.all(sockets.map((s) => new Promise<void>((resolve) => { s.once('connect', () => resolve()); s.connect(); })));
  const reconnectMs = performance.now() - t;

  const health = await (await fetch(base + '/health')).json().catch(() => ({}));
  sockets.forEach((s) => s.close());
  await server?.close();

  const ok = sent > 0 && failed === 0 && steadyFailed === 0 && duplicates === 0 && totalReceived >= totalExpected;
  const rows: [string, string][] = [
    ['Users / concurrent sockets', `${USERS} / ${peakConnected}`],
    ['Chats', `${directs.length} direct + ${groups.length} groups of ${GROUP_SIZE}`],
    ['Signup (16 parallel, argon2id)', `${ms(signupMs)} total`],
    ['Connect all sockets at once', `${ms(connectAllMs)} (p95 per socket ${ms(pct(connectTimes, 95))})`],
    ['Messages sent (acked)', `${sent} in ${ms(sendPhaseMs)} → ${(sent / (sendPhaseMs / 1000)).toFixed(0)} msg/s`],
    ['Burst ack latency p50 / p95 / p99', `${ms(pct(ackLatency, 50))} / ${ms(pct(ackLatency, 95))} / ${ms(pct(ackLatency, 99))}  (all ${USERS} users sending at once)`],
    ['Steady state (human pace)', `${steadySent} msgs in ${(steadyMs / 1000).toFixed(1)} s → ${(steadySent / (steadyMs / 1000)).toFixed(1)} msg/s, ${steadyFailed} failed`],
    ['Steady ack latency p50 / p95 / p99', `${ms(pct(steadyLatency, 50))} / ${ms(pct(steadyLatency, 95))} / ${ms(pct(steadyLatency, 99))}`],
    ['Deliveries received / expected', `${totalReceived} / ${totalExpected}`],
    ['Failed sends / duplicate deliveries', `${failed} / ${duplicates}`],
    ['Reconnect storm (all sockets)', ms(reconnectMs)],
    ['Process heap before → after', `${mb(memBefore.heapUsed)} → ${mb(memAfter.heapUsed)} (rss ${mb(memAfter.rss)})`],
    ['Server /health online users', String((health as any).onlineUsers ?? 'n/a')],
  ];
  const w = Math.max(...rows.map((r) => r[0].length));
  for (const [k, v] of rows) console.log(`  ${k.padEnd(w)}  ${v}`);
  console.log(`\n  RESULT: ${ok ? 'PASS ✅' : 'FAIL ❌'}${server ? '  (client and server share this process, so memory includes both)' : ''}\n`);
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
