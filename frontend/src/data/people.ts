import { setMentionNamer } from '@/lib/textFormat';
import type { Person } from './types';

/** Mock contacts. Avatars are gradient + initials, so there are no image URLs to break. */
export const ME_ID = 'me';

/** Shown until a person's real name is known. The old app name still arrives from saved chats and older servers. */
export const PLACEHOLDER_NAME = 'Vaanio user';
export const isPlaceholderName = (name: string) => name === PLACEHOLDER_NAME || name === 'PingUp user';

export const people: Record<string, Person> = {
  me: { id: 'me', name: 'Aditya Verma', username: 'aditya.v', about: 'Building Vaanio ✨ | Chai > Coffee', gradient: ['#A6264C', '#3B0A1A'] },
  priya: { id: 'priya', name: 'Priya Iyer', username: 'priya.iyer', about: 'Filter coffee enthusiast ☕', gradient: ['#DB2777', '#4C0519'], online: true },
  rohan: { id: 'rohan', name: 'Rohan Mehta', username: 'rohanm', about: 'Bhai, kal milte hai', gradient: ['#0891B2', '#083344'], online: true },
  ananya: { id: 'ananya', name: 'Ananya Reddy', username: 'ananya.r', about: 'Design · Hyderabad', gradient: ['#7C3AED', '#2E1065'] },
  kabir: { id: 'kabir', name: 'Kabir Singh', username: 'kabir', about: '🏏 Cricket > everything', gradient: ['#D97706', '#451A03'] },
  sneha: { id: 'sneha', name: 'Sneha Patil', username: 'snehap', about: 'At the gym 💪', gradient: ['#059669', '#022C22'], online: true },
  vikram: { id: 'vikram', name: 'Vikram Nair', username: 'vikram.n', about: 'Available', gradient: ['#2563EB', '#172554'] },
  ishita: { id: 'ishita', name: 'Ishita Banerjee', username: 'ishita', about: 'Kolkata ❤️', gradient: ['#C026D3', '#4A044E'] },
  arjun: { id: 'arjun', name: 'Arjun Kapoor', username: 'arjunk', about: 'Busy', gradient: ['#64748B', '#0F172A'] },
  meera: { id: 'meera', name: 'Meera Joshi', username: 'meera.j', about: 'Busy', gradient: ['#E11D48', '#500724'] },
  dev: { id: 'dev', name: 'Dev Malhotra', username: 'devm', about: 'Shipping things 🚀', gradient: ['#0D9488', '#042F2E'] },
  tanvi: { id: 'tanvi', name: 'Tanvi Desai', username: 'tanvi', about: 'Hey there! I am using Vaanio', gradient: ['#EA580C', '#431407'] },
  mom: { id: 'mom', name: 'Mom', username: 'mom', about: 'Family first ❤️', gradient: ['#BE123C', '#4C0519'], initials: 'M' },
  // unknown numbers (seeded in Blocked contacts)
  spam1: { id: 'spam1', name: '+91 98XXX 41207', username: 'unknown', about: 'Blocked 3 weeks ago', gradient: ['#3A3A44', '#18181D'], initials: '#' },
  spam2: { id: 'spam2', name: '+91 70XXX 88310', username: 'unknown', about: 'Blocked 2 months ago', gradient: ['#3A3A44', '#18181D'], initials: '#' },
  // group avatars
  goa: { id: 'goa', name: 'Goa Trip 2027 🌴', username: 'goa-trip', about: '', gradient: ['#F59E0B', '#7C2D12'], emoji: '🏝️' },
  core: { id: 'core', name: 'Vaanio Core Team', username: 'core', about: '', gradient: ['#8B1E3F', '#1F1F25'], emoji: '🚀' },
};

export const contactIds = ['rohan', 'ananya', 'kabir', 'sneha', 'vikram', 'ishita', 'dev', 'meera', 'tanvi', 'arjun', 'priya'];

/* ------------------------------------------------------------------ */
/* Live registry: people (and group avatars) learned from the Vaanio API */
/* ------------------------------------------------------------------ */
const live = new Map<string, Person>();
const GRADIENTS: readonly (readonly [string, string])[] = [
  ['#DB2777', '#4C0519'], ['#0891B2', '#083344'], ['#7C3AED', '#2E1065'], ['#D97706', '#451A03'], ['#059669', '#022C22'],
  ['#2563EB', '#172554'], ['#C026D3', '#4A044E'], ['#E11D48', '#500724'], ['#0D9488', '#042F2E'], ['#EA580C', '#431407'],
];
/** Stable avatar colours for a server id. */
export function gradientFor(id: string): readonly [string, string] {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return GRADIENTS[Math.abs(h) % GRADIENTS.length];
}
/** Observers of the registry (avatars repaint when someone's photo changes). */
let version = 0;
const watchers = new Set<() => void>();
const bump = () => { version++; watchers.forEach((f) => f()); };
export const peopleVersion = () => version;
/** goes up when a shown name changes (chat bubbles skip redraws, so they need to be told) */
let names = 0;
export const namesVersion = () => names;
export function subscribePeople(fn: () => void) {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}
/** Add or update people from the API (merged, so a partial update keeps known fields). */
export function registerPeople(list: (Partial<Person> & { id: string })[]) {
  let photoChanged = false;
  for (const p of list) {
    // a bare id or a broken record is no person (it would throw below and lose the event)
    if (!p || typeof p.id !== 'string' || !p.id) continue;
    const prev = live.get(p.id);
    if (p.avatarUrl !== undefined && (prev?.avatarUrl ?? null) !== (p.avatarUrl ?? null)) photoChanged = true;
    const next = { username: '', about: '', gradient: gradientFor(p.id), name: PLACEHOLDER_NAME, ...prev, ...p } as Person;
    if (next.name !== prev?.name) names++;
    live.set(p.id, next);
  }
  if (photoChanged) bump();
}
export function setPresence(id: string, online: boolean, lastSeenAt?: number) {
  const prev = live.get(id);
  if (prev) live.set(id, { ...prev, online, lastSeenAt: lastSeenAt ?? prev.lastSeenAt });
}
export function clearLivePeople() {
  live.clear();
  savedNames.clear();
  names++;
  bump();
}
/** user id → the name I saved them under in my phone's contacts (from contact sync; stays on the phone) */
const savedNames = new Map<string, string>();
/** Replace the phonebook names (after a contact sync, or loading the cached one). */
export function setSavedNames(saved: Record<string, string>) {
  names++;
  savedNames.clear();
  for (const [id, n] of Object.entries(saved)) if (n.trim()) savedNames.set(id, n.trim());
}
export const savedNameOf = (id: string): string | undefined => savedNames.get(id);
/** a real account I haven't saved in my phonebook (demo people count as saved) */
export const unsavedLive = (id: string): boolean => live.has(id) && !savedNames.has(id);

export function getPerson(id: string): Person {
  const p = live.get(id) ?? people[id] ?? { id, name: /^[0-9a-f-]{36}$/i.test(id) ? PLACEHOLDER_NAME : id, username: id, about: '', gradient: gradientFor(id) };
  const saved = savedNames.get(id);
  return saved && saved !== p.name ? { ...p, name: saved, profileName: p.name } : p;
}

/** People I saved under another name (as shown: saved name + their profile name), for name swaps in text. */
export const renamedPeople = (): Person[] => [...savedNames.keys()].map(getPerson).filter((p) => !!p.profileName);
/** A live user by @username (case-insensitive), for showing mentions. */
export function personByUsername(username: string): Person | undefined {
  const u = username.toLowerCase();
  for (const p of live.values()) if (p.username?.toLowerCase() === u) return getPerson(p.id);
  return undefined;
}
/** the name a mention shows: a contact's saved name, or mine */
export function mentionName(username: string): string | undefined {
  const me = getPerson(ME_ID);
  if (me.username && me.username.toLowerCase() === username.toLowerCase()) return me.name;
  return personByUsername(username)?.name;
}
setMentionNamer(mentionName);

export function firstName(id: string): string {
  // skip emoji-only words, so a contact saved as "❤️ Mummy ❤️" reads "Mummy"
  const name = getPerson(id).name.trim();
  return name.split(/\s+/).find((w) => /\p{L}/u.test(w)) ?? name;
}

export function initialsOf(p: Person): string {
  if (p.initials) return p.initials;
  return p.name
    .split(' ')
    .filter((w) => /^[A-Za-z]/.test(w))
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
}
