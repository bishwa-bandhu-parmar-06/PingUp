import { LEGAL_CONTACT, LEGAL_HAS_PLACEHOLDERS } from '@/content/legalDocs.generated';

/** Strip a trailing slash so `${API_URL}/path` never doubles it. */
const clean = (v: string | undefined) => (v ?? '').trim().replace(/\/+$/, '');

const LIVE_API_URL = 'https://pingup-l3dl.onrender.com';
const LOCAL_API_URL = 'http://localhost:4000';
const configuredApiUrl = clean(process.env.NEXT_PUBLIC_API_URL);

/**
 * The PingUp API (backend/), inlined at build time. NEXT_PUBLIC_API_URL overrides the defaults, except that
 * `next dev` never uses the live API and a production build never uses a local http:// one.
 */
export const API_URL =
  process.env.NODE_ENV === 'production'
    ? /^https:\/\//i.test(configuredApiUrl) ? configuredApiUrl : LIVE_API_URL
    : configuredApiUrl && configuredApiUrl.toLowerCase() !== LIVE_API_URL ? configuredApiUrl : LOCAL_API_URL;

/** Public URL of this website, for canonical links, Open Graph, robots.txt and sitemap.xml. */
export const SITE_URL =
  clean(process.env.NEXT_PUBLIC_SITE_URL) ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '') ||
  'http://localhost:3000';

export const SITE = {
  name: 'PingUp',
  tagline: 'Private messaging that stays yours.',
  description:
    'PingUp is a privacy-first, end-to-end encrypted messaging and calling app for Android. Fast offline-first chats, voice and video calls, disappearing messages and App Lock.',
} as const;

/** A legal.config.json value that is still a "[placeholder]". */
export const isPlaceholder = (v: string) => /\[[^\]]+\]/.test(v);

/** Contact details from legal/legal.config.json; null while still a placeholder. */
export const CONTACT = {
  supportEmail: isPlaceholder(LEGAL_CONTACT.SUPPORT_EMAIL) ? null : LEGAL_CONTACT.SUPPORT_EMAIL,
  grievanceEmail: isPlaceholder(LEGAL_CONTACT.GRIEVANCE_EMAIL) ? null : LEGAL_CONTACT.GRIEVANCE_EMAIL,
  grievanceName: isPlaceholder(LEGAL_CONTACT.GRIEVANCE_OFFICER_NAME) ? null : LEGAL_CONTACT.GRIEVANCE_OFFICER_NAME,
  grievanceDesignation: LEGAL_CONTACT.GRIEVANCE_OFFICER_DESIGNATION,
  grievancePhone: isPlaceholder(LEGAL_CONTACT.GRIEVANCE_PHONE) ? null : LEGAL_CONTACT.GRIEVANCE_PHONE,
  grievanceHours: LEGAL_CONTACT.GRIEVANCE_HOURS,
  company: isPlaceholder(LEGAL_CONTACT.COMPANY_NAME) ? null : LEGAL_CONTACT.COMPANY_NAME,
  address: isPlaceholder(LEGAL_CONTACT.COMPANY_ADDRESS) ? null : LEGAL_CONTACT.COMPANY_ADDRESS,
} as const;

/** true until legal/legal.config.json is filled in and `node legal/build.mjs --release` is run. */
export const LEGAL_DRAFT = LEGAL_HAS_PLACEHOLDERS;

export const NAV = [
  { href: '/#features', label: 'Features' },
  { href: '/privacy-policy', label: 'Privacy' },
  { href: '/support', label: 'Support' },
] as const;

export const LEGAL_LINKS = [
  { href: '/privacy-policy', label: 'Privacy Policy' },
  { href: '/terms', label: 'Terms of Service' },
  { href: '/community-guidelines', label: 'Community Guidelines' },
  { href: '/delete-account', label: 'Delete account' },
  { href: '/support', label: 'Support & Grievances' },
] as const;
