/** The phone's E2EE engine: owns my keys and every session, and turns payloads into wire envelopes (and back). The
 *  server is treated as an untrusted relay — it only ever receives public keys and ciphertext. */
import { fromB64, fromUtf8, toB64, utf8 } from './bytes';
import { parsePayload, type EnvelopeType, type GroupBody, type PairwiseBody, type Payload, type WireEnvelope } from './protocol';
import { initAlice, initBob, ratchetDecrypt, ratchetEncrypt, type RatchetState } from './ratchet';
import { safetyNumber } from './safetyNumber';
import { createSenderKey, distributionOf, fromDistribution, groupDecrypt, groupEncrypt, type SenderKeyState } from './senderKeys';
import type { SqlStmt } from '@/lib/storage/catalog';
import type { SecretKV } from './store';
import {
  generateIdentity, generateOneTimePreKeys, generateSignedPreKey, initiate, publicBundle, respond,
  type IdentityKeyPair, type PreKeyBundle, type PreKeyHeader,
} from './x3dh';

/** The key-server endpoints (REST). Injected so tests can run against a real or fake backend. */
export interface KeysApi {
  uploadBundle(bundle: ReturnType<typeof publicBundle> & { replace?: boolean }): Promise<{ count: number }>;
  fetchBundle(userId: string): Promise<PreKeyBundle>;
  /** up to 100 people at once; anyone without keys is in `missing` (absent on older servers: `route_not_found`) */
  fetchBundles?(userIds: string[]): Promise<{ bundles: PreKeyBundle[]; missing: string[] }>;
  count(): Promise<{ count: number; identityKey: string | null; signedPreKeyId: number | null }>;
  identities(userIds: string[]): Promise<Record<string, string | null>>;
}

export const OTK_BATCH = 100;
export const OTK_LOW_WATER = 20;
const SPK_ROTATE_MS = 7 * 86_400_000;
const MAX_ARCHIVED = 3;
const MAX_RETIRED = 4;
/** Longer than the server keeps an undelivered message (30 days). */
const RETIRED_MS = 35 * 86_400_000;
/** A first message can be scheduled 30 days ahead, then wait 30 days on the server: its signed key must still be here. */
const SPK_KEEP_MS = 65 * 86_400_000;
const BUNDLE_CHUNK = 100;

interface StoredIdentity { pub: string; priv: string; registrationId: number }
interface StoredSpk { keyId: number; pub: string; priv: string; signature: string; createdAt: number; retiredAt?: number }
/** `older`: replaced before `previous` */
interface StoredSpks { current: StoredSpk; previous?: StoredSpk; older?: StoredSpk[] }
interface StoredOtks { next: number; keys: Record<string, { pub: string; priv: string }> }
interface SessionRecord {
  ratchet: RatchetState;
  /** X3DH ephemeral key that started it — a repeated pre-key message maps back to this session */
  baseKey: string;
  /** I started it and haven't heard back: keep sending the X3DH header */
  pending?: PreKeyHeader;
}
/** `retired`: dropped sessions (they reinstalled, or it broke). Only for opening messages already on their way. */
interface Sessions { current?: SessionRecord; archived: SessionRecord[]; retired?: (SessionRecord & { at: number })[] }
interface MySenderKey { state: SenderKeyState; members: string[]; distributedTo: string[] }

/** The server's lasting "no" for one person (no keys, not allowed), not a passing problem. */
const refused = (e: unknown) => {
  const s = (e as { status?: unknown })?.status;
  return typeof s === 'number' && s >= 400 && s < 500 && ![401, 408, 429].includes(s);
};

export type IdentityEvent = { userId: string; previous: string; current: string };

export interface E2eeDeps {
  kv: SecretKV;
  keys: KeysApi;
  myId: () => string;
  /** someone's identity key changed (reinstall / new phone): show the security-code notice */
  onIdentityChanged?: (e: IdentityEvent) => void;
  log?: { warn: (e: string, d?: Record<string, unknown>) => void; event?: (e: string, d?: Record<string, unknown>) => void };
  now?: () => number;
}

export function createE2ee(deps: E2eeDeps) {
  const { keys } = deps;
  const now = deps.now ?? Date.now;
  /** while a message is being opened, its writes wait here until they can be saved together with the message */
  let staged: Map<string, string | null> | undefined;
  let events: IdentityEvent[] = [];
  /** the phone's storage failed while a message was being opened: that isn't a bad message */
  let readFailed = false;
  const reading = async <T>(run: () => Promise<T>): Promise<T> => {
    try { return await run(); } catch (e) { if (staged) readFailed = true; throw e; }
  };
  const kv: Omit<SecretKV, 'statements'> = {
    get: async (k) => (staged?.has(k) ? staged.get(k)! : reading(() => deps.kv.get(k))),
    // the identity lives in the Keystore, never in the staged batch
    set: async (k, v) => (staged && k !== 'identity' ? void staged.set(k, v) : deps.kv.set(k, v)),
    delete: async (k) => (staged ? void staged.set(k, null) : deps.kv.delete(k)),
    list: async (p) => {
      const saved = await reading(() => deps.kv.list(p));
      if (!staged) return saved;
      const added = [...staged].filter(([k, v]) => v !== null && k.startsWith(p)).map(([k]) => k);
      return [...new Set([...saved.filter((k) => staged!.get(k) !== null), ...added])];
    },
  };
  const identityChanged = (e: IdentityEvent) => (staged ? void events.push(e) : deps.onIdentityChanged?.(e));

  /** Run `open` and save what it changed only if it worked: `save` gets the new state as SQL when the store can do
   *  that, otherwise it runs first and the state follows. */
  async function opening<T>(open: () => Promise<T>, save?: (r: T, state: SqlStmt[]) => Promise<void>): Promise<T> {
    staged = new Map();
    events = [];
    readFailed = false;
    try {
      const r = await open();
      if (readFailed) throw new Error('save_failed');
      const writes = [...staged];
      try {
        const stmts = save && deps.kv.statements ? await deps.kv.statements(writes) : undefined;
        await save?.(r, stmts ?? []);
        if (!stmts) for (const [k, v] of writes) await (v === null ? deps.kv.delete(k) : deps.kv.set(k, v));
      } catch (e) {
        throw new Error('save_failed', { cause: e });
      }
      staged = undefined;
      for (const e of events) deps.onIdentityChanged?.(e);
      return r;
    } catch (e) {
      throw readFailed ? new Error('save_failed', { cause: e }) : e;
    } finally {
      staged = undefined;
      events = [];
    }
  }
  const getJson = async <T,>(k: string): Promise<T | null> => {
    const v = await kv.get(k);
    return v ? (JSON.parse(v) as T) : null;
  };
  const putJson = (k: string, v: unknown) => kv.set(k, JSON.stringify(v));

  /* one operation at a time */
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T,>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  /* ------------------------------ my keys ------------------------------ */
  let identityCache: IdentityKeyPair | undefined;
  async function identity(): Promise<IdentityKeyPair> {
    if (identityCache) return identityCache;
    const stored = await getJson<StoredIdentity>('identity');
    if (stored) {
      identityCache = { pub: fromB64(stored.pub), priv: fromB64(stored.priv), registrationId: stored.registrationId };
      return identityCache;
    }
    const id = generateIdentity();
    await putJson('identity', { pub: toB64(id.pub), priv: toB64(id.priv), registrationId: id.registrationId } satisfies StoredIdentity);
    identityCache = id;
    return id;
  }

  async function signedPreKeys(): Promise<StoredSpks> {
    const rec = await getJson<StoredSpks>('spk');
    if (rec) return rec;
    const id = await identity();
    const spk = generateSignedPreKey(id, 1, now());
    const fresh = { current: { keyId: spk.keyId, pub: toB64(spk.pair.pub), priv: toB64(spk.pair.priv), signature: toB64(spk.signature), createdAt: spk.createdAt } };
    await putJson('spk', fresh);
    return fresh;
  }

  async function newOtks(count: number) {
    const rec = (await getJson<StoredOtks>('otks')) ?? { next: 1, keys: {} };
    const batch = generateOneTimePreKeys(rec.next, count);
    for (const k of batch) rec.keys[k.keyId] = { pub: toB64(k.pair.pub), priv: toB64(k.pair.priv) };
    rec.next += count;
    await putJson('otks', rec);
    return batch;
  }

  /** Make sure the server has my current public bundle and enough one-time pre-keys. Call on every connect: it's a
   *  single small request when nothing needs doing. */
  const ensureKeys = () => serial(async () => {
    const id = await identity();
    let spks = await signedPreKeys();
    const server = await keys.count();
    const mine = toB64(id.pub);
    if (now() - spks.current.createdAt > SPK_ROTATE_MS) {
      const spk = generateSignedPreKey(id, spks.current.keyId + 1, now());
      const older = [spks.previous, ...(spks.older ?? [])].filter((s): s is StoredSpk => !!s && now() - (s.retiredAt ?? s.createdAt) < SPK_KEEP_MS);
      spks = { current: { keyId: spk.keyId, pub: toB64(spk.pair.pub), priv: toB64(spk.pair.priv), signature: toB64(spk.signature), createdAt: spk.createdAt }, previous: { ...spks.current, retiredAt: now() }, older };
      await putJson('spk', spks);
    }
    const spkView = { keyId: spks.current.keyId, pair: { pub: fromB64(spks.current.pub), priv: fromB64(spks.current.priv) }, signature: fromB64(spks.current.signature), createdAt: spks.current.createdAt };
    if (server.identityKey !== mine) {
      // first install, or the server has another phone's keys: replace everything there
      await kv.set('otks', JSON.stringify({ next: 1, keys: {} }));
      const otks = await newOtks(OTK_BATCH);
      await keys.uploadBundle({ ...publicBundle(id, spkView, otks), replace: true });
      deps.log?.event?.('e2ee_keys_uploaded', { count: otks.length });
      return { uploaded: otks.length };
    }
    const spkChanged = server.signedPreKeyId !== spks.current.keyId;
    if (server.count < OTK_LOW_WATER || spkChanged) {
      const otks = server.count < OTK_LOW_WATER ? await newOtks(OTK_BATCH) : [];
      await keys.uploadBundle(publicBundle(id, spkView, otks));
      deps.log?.event?.('e2ee_keys_replenished', { count: otks.length });
      return { uploaded: otks.length };
    }
    return { uploaded: 0 };
  });

  /* ------------------------------ trust ------------------------------ */
  /** Trust on first use; a different key later = the security code changed (notice, never silent). */
  async function checkTrust(userId: string, identityKey: string): Promise<boolean> {
    const known = await kv.get(`trust:${userId}`);
    if (known === identityKey) return false;
    await kv.set(`trust:${userId}`, identityKey);
    if (known) {
      // messages from before the change may still be waiting: keep the old session for reading them
      await retireSessions(userId);
      await savePastKeys(userId, [{ ik: known, at: now() }, ...(await pastKeys(userId)).filter((p) => p.ik !== known && p.ik !== identityKey)]);
      await kv.delete(`verified:${userId}`);
      // their new install has none of my group keys: hand them over again with my next message
      await forgetDistribution(userId);
      identityChanged({ userId, previous: known, current: identityKey });
      return true;
    }
    return false;
  }

  /** identity keys this person had until recently (messages sent before a reinstall still carry them) */
  const pastKeys = async (userId: string) => ((await getJson<{ ik: string; at: number }[]>(`pastkeys:${userId}`)) ?? []).filter((p) => now() - p.at < RETIRED_MS);
  const savePastKeys = (userId: string, list: { ik: string; at: number }[]) => putJson(`pastkeys:${userId}`, list.slice(0, 3));

  /** Stop using the sessions with someone, but keep them for reading what is already on its way. */
  async function retireSessions(userId: string) {
    const s = await loadSessions(userId);
    const at = now();
    const retired = [...[s.current, ...s.archived].filter((x): x is SessionRecord => !!x).map((x) => ({ ...x, at })), ...(s.retired ?? [])];
    if (retired.length) await saveSessions(userId, { archived: [], retired });
  }

  /** Make my next message in each group (or just `onlyGroup`) carry my group key to `userId` again. */
  async function forgetDistribution(userId: string, onlyGroup?: string) {
    const keys = onlyGroup ? [`skmine:${onlyGroup}`] : await kv.list('skmine:');
    for (const k of keys) {
      const rec = await getJson<MySenderKey>(k);
      if (rec?.distributedTo.includes(userId)) await putJson(k, { ...rec, distributedTo: rec.distributedTo.filter((u) => u !== userId) });
    }
  }

  /* ------------------------------ pairwise ------------------------------ */
  const loadSessions = async (userId: string) => (await getJson<Sessions>(`session:${userId}`)) ?? { archived: [] };
  const saveSessions = (userId: string, s: Sessions) => putJson(`session:${userId}`, {
    current: s.current, archived: s.archived.slice(0, MAX_ARCHIVED),
    ...(s.retired?.length ? { retired: s.retired.filter((r) => now() - r.at < RETIRED_MS).slice(0, MAX_RETIRED) } : {}),
  });

  /** Start a session from someone's public keys. */
  async function startSession(userId: string, bundle: PreKeyBundle): Promise<void> {
    await checkTrust(userId, bundle.identityKey);
    const x = initiate(await identity(), bundle);
    const { retired } = await loadSessions(userId);
    await saveSessions(userId, { current: { ratchet: initAlice(x.sk, x.theirRatchetKey, x.ad), baseKey: x.header.ek, pending: x.header }, archived: [], retired });
  }

  async function encryptPairwise(userId: string, plaintext: Uint8Array): Promise<{ type: EnvelopeType; body: PairwiseBody }> {
    let sessions = await loadSessions(userId);
    if (!sessions.current) {
      await startSession(userId, await keys.fetchBundle(userId));
      sessions = await loadSessions(userId);
    }
    const cur = sessions.current!;
    const r = ratchetEncrypt(cur.ratchet, plaintext);
    sessions.current = { ...cur, ratchet: r.state };
    await saveSessions(userId, sessions);
    const body: PairwiseBody = { v: 1, h: r.header, ct: toB64(r.ciphertext), ...(cur.pending ? { pk: cur.pending } : {}) };
    return { type: cur.pending ? 'prekey' : 'msg', body };
  }

  async function decryptPairwise(userId: string, body: PairwiseBody): Promise<Uint8Array> {
    if (body?.v !== 1 || !body.h || typeof body.ct !== 'string') throw new Error('bad_envelope');
    const ct = fromB64(body.ct);
    let sessions = await loadSessions(userId);
    if (body.pk) {
      // sent before they reinstalled: readable, but their new identity stays the trusted one
      const past = (await kv.get(`trust:${userId}`)) !== body.pk.ik && (await pastKeys(userId)).some((p) => p.ik === body.pk!.ik);
      if (!past && (await checkTrust(userId, body.pk.ik))) sessions = await loadSessions(userId);
      const all = [sessions.current, ...sessions.archived, ...(sessions.retired ?? [])].filter(Boolean) as SessionRecord[];
      if (!all.some((s) => s.baseKey === body.pk!.ek)) {
        // a new session started by them (X3DH as the responder)
        const id = await identity();
        const spks = await signedPreKeys();
        const spk = [spks.current, spks.previous, ...(spks.older ?? [])].find((s) => s?.keyId === body.pk!.spk);
        if (!spk) throw new Error('unknown_signed_prekey');
        const otks = (await getJson<StoredOtks>('otks')) ?? { next: 1, keys: {} };
        const otk = body.pk.opk !== undefined ? otks.keys[body.pk.opk] : undefined;
        if (body.pk.opk !== undefined && !otk) throw new Error('one_time_prekey_used');
        const x = respond(id, { pub: fromB64(spk.pub), priv: fromB64(spk.priv) }, otk ? { pub: fromB64(otk.pub), priv: fromB64(otk.priv) } : undefined, body.pk);
        const fresh: SessionRecord = { ratchet: initBob(x.sk, { pub: fromB64(spk.pub), priv: fromB64(spk.priv) }, x.ad), baseKey: body.pk.ek };
        const r = ratchetDecrypt(fresh.ratchet, body.h, ct);
        // only now (it authenticated) is the one-time key used up
        if (body.pk.opk !== undefined) {
          delete otks.keys[body.pk.opk];
          await putJson('otks', otks);
        }
        const opened = { ...fresh, ratchet: r.state };
        await saveSessions(userId, past
          ? { ...sessions, retired: [{ ...opened, at: now() }, ...(sessions.retired ?? [])] }
          : { ...sessions, current: opened, archived: sessions.current ? [sessions.current, ...sessions.archived] : sessions.archived });
        return r.plaintext;
      }
    }
    // existing sessions: current first, then archived (simultaneous starts, late messages)
    const candidates = [sessions.current, ...sessions.archived].filter(Boolean) as SessionRecord[];
    let lastErr: unknown = new Error('no_session');
    for (const cand of candidates) {
      try {
        const r = ratchetDecrypt(cand.ratchet, body.h, ct);
        // they answered → stop sending the X3DH header; the working session becomes current
        const updated: SessionRecord = { ...cand, ratchet: r.state, pending: undefined };
        const rest = candidates.filter((c) => c !== cand);
        await saveSessions(userId, { ...sessions, current: updated, archived: rest });
        return r.plaintext;
      } catch (e) {
        lastErr = e;
        if ((e as Error).message === 'duplicate_message' && cand === sessions.current) throw e;
      }
    }
    for (const cand of sessions.retired ?? []) {
      try {
        const r = ratchetDecrypt(cand.ratchet, body.h, ct);
        await saveSessions(userId, { ...sessions, retired: sessions.retired!.map((x) => (x === cand ? { ...x, ratchet: r.state } : x)) });
        return r.plaintext;
      } catch (e) {
        if (!candidates.length || (e as Error).message === 'duplicate_message') lastErr = e;
      }
    }
    throw lastErr;
  }

  /* ------------------------------ groups ------------------------------ */
  async function mySenderKey(groupId: string, members: string[]): Promise<{ rec: MySenderKey; rotated: boolean }> {
    const rec = await getJson<MySenderKey>(`skmine:${groupId}`);
    const removed = rec ? rec.members.filter((m) => !members.includes(m)) : [];
    if (rec && !removed.length) return { rec, rotated: false };
    // first message, or someone left / was removed → a brand-new key they never get
    return { rec: { state: createSenderKey(), members: [], distributedTo: [] }, rotated: !!rec };
  }

  /** Sessions with these people. Returns the ones that have none and can't get one now (no keys): they're skipped. */
  async function ensureSessions(userIds: string[]): Promise<Set<string>> {
    const skip = new Set<string>();
    const wanted: string[] = [];
    for (const u of userIds) if (!(await loadSessions(u)).current) wanted.push(u);
    const start = async (u: string, bundle: PreKeyBundle) => {
      try {
        await startSession(u, bundle);
      } catch (e) {
        deps.log?.warn('e2ee_member_keys_invalid', { errorCode: (e as Error).message });
        skip.add(u);
      }
    };
    let single = !keys.fetchBundles;
    for (let i = 0; i < wanted.length; i += BUNDLE_CHUNK) {
      const part = wanted.slice(i, i + BUNDLE_CHUNK);
      if (!single) {
        try {
          const r = await keys.fetchBundles!(part);
          const got = new Map(r.bundles.map((b) => [b.userId, b]));
          for (const u of part) {
            const b = got.get(u);
            if (b) await start(u, b);
            else skip.add(u);
          }
          continue;
        } catch (e) {
          if ((e as { code?: string }).code !== 'route_not_found') throw e;
          single = true; // an older server
        }
      }
      for (const u of part) {
        let bundle: PreKeyBundle;
        try {
          bundle = await keys.fetchBundle(u);
        } catch (e) {
          if (!refused(e)) throw e; // offline / too many requests: sessions made so far are kept for the retry
          skip.add(u);
          continue;
        }
        await start(u, bundle);
      }
    }
    if (skip.size) deps.log?.warn('e2ee_members_skipped', { count: skip.size });
    return skip;
  }

  async function encryptGroupLocked(groupId: string, memberIds: string[], payload: Payload): Promise<WireEnvelope[]> {
    const me = deps.myId();
    const members = [...new Set(memberIds.filter((m) => m && m !== me))];
    const { rec, rotated } = await mySenderKey(groupId, members);
    const skip = await ensureSessions(members.filter((m) => !rec.distributedTo.includes(m)));
    if (rotated) deps.log?.event?.('e2ee_sender_key_rotated');
    const dist = distributionOf(groupId, rec.state);
    const g = groupEncrypt(rec.state, groupId, me, utf8(JSON.stringify(payload)));
    const out: WireEnvelope[] = [];
    for (const to of members) {
      if (skip.has(to)) continue;
      let d: PairwiseBody | undefined;
      if (!rec.distributedTo.includes(to)) {
        d = (await encryptPairwise(to, utf8(JSON.stringify({ t: 'skdm', chatId: groupId, dist } satisfies Payload)))).body;
      }
      out.push({ to, type: 'group', body: JSON.stringify({ v: 1, ...(d ? { d } : {}), g: g.message } satisfies GroupBody) });
    }
    await putJson(`skmine:${groupId}`, { state: g.state, members, distributedTo: rec.distributedTo } satisfies MySenderKey);
    return out;
  }

  /** The server took these group envelopes: whoever got my key with one doesn't need it again. */
  async function distributedLocked(groupId: string, envelopes: WireEnvelope[], rejected: string[]) {
    const rec = await getJson<MySenderKey>(`skmine:${groupId}`);
    if (!rec) return;
    const got = envelopes.filter((e) => {
      if (e.type !== 'group' || rejected.includes(e.to)) return false;
      const b = JSON.parse(e.body) as GroupBody;
      return !!b.d && b.g.kid === rec.state.keyId;
    }).map((e) => e.to);
    if (got.length) await putJson(`skmine:${groupId}`, { ...rec, distributedTo: [...new Set([...rec.distributedTo, ...got])] });
  }

  async function decryptGroupLocked(senderId: string, groupId: string, body: GroupBody): Promise<Payload | null> {
    if (body?.v !== 1 || !body.g) throw new Error('bad_envelope');
    const k = `skin:${groupId}:${senderId}`;
    const states = (await getJson<SenderKeyState[]>(k)) ?? [];
    if (body.d) {
      const inner = parsePayload(fromUtf8(await decryptPairwise(senderId, body.d)));
      if (inner?.t !== 'skdm' || inner.chatId !== groupId) throw new Error('bad_sender_key');
      const fresh = fromDistribution(inner.dist);
      const have = states.find((s) => s.keyId === fresh.keyId && s.signingPub === fresh.signingPub);
      if (have) {
        // the same key again: mine may still open messages sent before this one, so it stays
        try {
          groupDecrypt(have, groupId, senderId, body.g);
        } catch {
          const r = groupDecrypt(fresh, groupId, senderId, body.g);
          await putJson(k, states.map((s) => (s === have && have.iteration <= fresh.iteration ? r.state : s)));
          return parsePayload(fromUtf8(r.plaintext));
        }
      } else {
        const others = states.filter((s) => s.keyId !== fresh.keyId);
        states.splice(0, states.length, fresh, ...others.slice(0, 2));
      }
    }
    const st = states.find((s) => s.keyId === body.g.kid);
    if (!st) throw new Error('unknown_sender_key');
    const r = groupDecrypt(st, groupId, senderId, body.g);
    await putJson(k, states.map((s) => (s === st ? r.state : s)));
    return parsePayload(fromUtf8(r.plaintext));
  }

  /* ------------------------------ public API ------------------------------ */
  return {
    ensureKeys,

    /** 1-to-1: one envelope for the other person. */
    encryptDirect: (to: string, payload: Payload) => serial(async (): Promise<WireEnvelope> => {
      const r = await encryptPairwise(to, utf8(JSON.stringify(payload)));
      return { to, type: r.type, body: JSON.stringify(r.body) };
    }),

    /** Group: encrypted once with my sender key; one envelope per current member. */
    encryptGroup: (groupId: string, memberIds: string[], payload: Payload) => serial(() => encryptGroupLocked(groupId, memberIds, payload)),
    /** Call once the server accepted encryptGroup's envelopes (until then every message carries my group key). */
    distributed: (groupId: string, envelopes: WireEnvelope[], rejected: string[] = []) => serial(() => distributedLocked(groupId, envelopes, rejected)),

    /** Any incoming envelope → its payload (null = undecodable / unexpected shape). Throws when it can't be
     *  decrypted (e.g. a duplicate, or keys that no longer exist). `save` stores the payload together with the new
     *  encryption state; if it throws, nothing changed and the envelope can be opened again. */
    decrypt: (env: { senderId: string; chatId: string; type: EnvelopeType; body: string }, save?: (p: Payload | null, state: SqlStmt[]) => Promise<void>) => serial(() => opening(async (): Promise<Payload | null> => {
      const body = JSON.parse(env.body) as PairwiseBody | GroupBody;
      if (env.type === 'group') return decryptGroupLocked(env.senderId, env.chatId, body as GroupBody);
      const p = parsePayload(fromUtf8(await decryptPairwise(env.senderId, body as PairwiseBody)));
      return p;
    }, save)),

    /** Boot: compare the identity keys I trust with what the server has now (offline reinstalls). */
    checkIdentities: (userIds: string[]) => serial(async () => {
      const ids = [...new Set(userIds)].filter(Boolean);
      if (!ids.length) return [] as string[];
      const current = await keys.identities(ids);
      const changed: string[] = [];
      for (const [userId, key] of Object.entries(current)) {
        if (!key) continue;
        const known = await kv.get(`trust:${userId}`);
        if (known && known !== key && (await checkTrust(userId, key))) changed.push(userId);
      }
      return changed;
    }),
    /** A realtime "keys changed" hint: re-check this person now. */
    async refreshIdentity(userId: string) {
      const [changed] = await this.checkIdentities([userId]);
      return !!changed;
    },

    /** Do we have an active pairwise session (→ the chat is end-to-end encrypted)? */
    hasSession: async (userId: string) => !!(await loadSessions(userId)).current,
    /** 60-digit safety number with someone (null until I know their identity key). */
    async safetyNumberWith(userId: string): Promise<string | null> {
      let theirs = await kv.get(`trust:${userId}`);
      if (!theirs) {
        const r = await keys.identities([userId]);
        theirs = r[userId] ?? null;
        if (theirs) await serial(() => checkTrust(userId, theirs!));
      }
      if (!theirs) return null;
      const mine = await identity();
      return safetyNumber({ userId: deps.myId(), identityKey: mine.pub }, { userId, identityKey: fromB64(theirs) });
    },
    isVerified: async (userId: string) => (await kv.get(`verified:${userId}`)) === (await kv.get(`trust:${userId}`)) && !!(await kv.get(`trust:${userId}`)),
    setVerified: (userId: string, verified: boolean) => serial(async () => {
      const key = await kv.get(`trust:${userId}`);
      if (verified && key) await kv.set(`verified:${userId}`, key);
      else await kv.delete(`verified:${userId}`);
    }),
    /** Stop using the session with someone (the next message starts a fresh X3DH). */
    resetSession: (userId: string) => serial(() => retireSessions(userId)),
    /** A member asked for my group key again (they lost it / couldn't decrypt). */
    resendGroupKey: (groupId: string, userId: string) => serial(() => forgetDistribution(userId, groupId)),
    /** Someone left or was removed: my next group message uses a brand-new key. */
    rotateGroupKey: (groupId: string) => serial(() => kv.delete(`skmine:${groupId}`)),
    /** Members changed: the next group message rotates my sender key if anyone left. */
    membersChanged: (groupId: string, memberIds: string[]) => serial(async () => {
      const rec = await getJson<MySenderKey>(`skmine:${groupId}`);
      if (rec && rec.members.some((m) => !memberIds.includes(m))) await kv.delete(`skmine:${groupId}`);
    }),
  };
}

export type E2ee = ReturnType<typeof createE2ee>;
