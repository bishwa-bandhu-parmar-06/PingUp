/// <reference types="node" />
/** Starting a call on a connection that died without the phone noticing. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import net, { type AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { createSocketManager } from '@/services/socket/manager';

type Ack = (r: unknown) => void;
type ServerSocket = { on: (e: string, fn: (p: unknown, ack: Ack) => void) => void };
const { Server } = createRequire(import.meta.url)('../../backend/node_modules/socket.io') as {
  Server: new (s: unknown) => { on: (e: 'connection', fn: (s: ServerSocket) => void) => void; close: () => void };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** phone → proxy → server; the proxy plays the phone's network */
async function setup() {
  const http = createServer();
  const io = new Server(http);
  const invites: unknown[] = [];
  io.on('connection', (s) => s.on('call:invite', (p, ack) => { invites.push(p); ack({ ok: true, data: { callId: `c${invites.length}` } }); }));
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  /** drop: the next data from the phone meets a closed connection; hang: it goes nowhere */
  let fault: 'drop' | 'hang' | null = null;
  let up = true;
  const open = new Set<net.Socket>();
  const proxy = net.createServer((a) => {
    if (!up) return void a.destroy();
    const b = net.connect((http.address() as AddressInfo).port, '127.0.0.1');
    let hung = false;
    open.add(a);
    a.on('data', (d) => {
      if (fault === 'drop') { fault = null; a.destroy(); b.destroy(); return; }
      if (fault === 'hang') { fault = null; hung = true; }
      if (!hung) b.write(d);
    });
    b.on('data', (d) => { if (!hung) a.write(d); });
    for (const [x, y] of [[a, b], [b, a]]) { x.on('error', () => {}); x.on('close', () => { open.delete(a); y.destroy(); }); }
  });
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  const m = createSocketManager(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, { getAccessToken: async () => 't', refresh: async () => 't', endSession: async () => {} } as never);
  const s = m.connect();
  for (let i = 0; i < 100 && !s.connected; i++) await sleep(20);
  await sleep(50);
  assert.ok(s.connected);
  return {
    m, invites,
    fault: (f: 'drop' | 'hang') => { fault = f; },
    cut: () => { up = false; open.forEach((x) => x.destroy()); },
    close: () => { m.close(); proxy.close(); io.close(); },
  };
}

describe('Starting a call when the connection died unnoticed', () => {
  it('a plain request fails at once (what cut the call)', async () => {
    const t = await setup();
    try {
      t.fault('drop');
      await assert.rejects(t.m.emitWithAck('call:invite', {}));
      assert.equal(t.invites.length, 0);
    } finally { t.close(); }
  });
  for (const f of ['drop', 'hang'] as const) {
    it(`${f}: reconnects and the call goes through, once`, async () => {
      const t = await setup();
      try {
        t.fault(f);
        const r = await t.m.emitReconnecting('call:invite', { toUserId: 'b' }, { totalMs: 10_000, tryMs: 500 });
        assert.deepEqual(r, { ok: true, data: { callId: 'c1' } });
        assert.equal(t.invites.length, 1);
      } finally { t.close(); }
    });
  }
  it('really offline: gives up after the time limit; End stops it earlier', async () => {
    const t = await setup();
    try {
      t.cut();
      const from = Date.now();
      await assert.rejects(t.m.emitReconnecting('call:invite', {}, { totalMs: 700 }), /offline/);
      assert.ok(Date.now() - from >= 600);
      let ended = false;
      setTimeout(() => { ended = true; }, 200);
      const again = Date.now();
      await assert.rejects(t.m.emitReconnecting('call:invite', {}, { totalMs: 8_000, stop: () => ended }), /offline/);
      assert.ok(Date.now() - again < 1_500);
    } finally { t.close(); }
  });
  it('signed out: fails at once', async () => {
    const t = await setup();
    try {
      t.m.close();
      await assert.rejects(t.m.emitReconnecting('call:invite', {}), /offline/);
    } finally { t.close(); }
  });
});
