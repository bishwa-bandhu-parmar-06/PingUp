/**
 * Legal constants shared by the API and the web account-deletion page. The documents themselves live in /legal
 * (drafts — have a lawyer review them).
 */

import { LEGAL_VERSION } from './web/legalDocs.generated.js';

/**
 * Version (date) of the Terms of Service + Privacy Policy the app currently shows — from
 * legal/legal.config.json via `node legal/build.mjs`. Bumping it asks every user to accept again.
 */
export const TERMS_VERSION = LEGAL_VERSION;

/** PingUp is for adults only: no verifiable-parental-consent flow exists (DPDP Act s.9). */
export const MIN_AGE = 18;

/**
 * IT Rules 2021, Rule 3(2), as amended from 20 February 2026 (reported: resolution 15 → 7 days, and the
 * intimate-imagery / impersonation window 24 → 2 hours). Have a lawyer confirm against the Gazette text. */
export const GRIEVANCE_ACK_HOURS = 24;
export const GRIEVANCE_RESOLVE_DAYS = 7;
export const URGENT_ACTION_HOURS = 2;

/**
 * Closed abuse reports (with any messages the reporter attached) are deleted this many days after they
 * were resolved — IT Rules 2021, Rule 3(1)(g) asks intermediaries to preserve such records for 180 days.
 * Open reports are kept until they are resolved.
 */
export const REPORT_RETENTION_DAYS = 180;
