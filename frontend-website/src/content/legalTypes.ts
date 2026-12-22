/** Shapes produced by legal/build.mjs (see legalDocs.generated.ts). Mirrors frontend/src/lib/legalTypes.ts. */
export type LegalDocId = 'privacy' | 'terms' | 'guidelines' | 'grievance' | 'deletion';

export interface LegalSpan { t: 'text' | 'b' | 'code' | 'link'; s: string; href?: string }
export type LegalBlock =
  | { type: 'h1' | 'h2' | 'h3' | 'p' | 'quote'; text: LegalSpan[] }
  | { type: 'hr' }
  | { type: 'ul' | 'ol'; items: LegalSpan[][] }
  | { type: 'table'; head: LegalSpan[][]; rows: LegalSpan[][][] };

export interface LegalDoc { title: string; blocks: LegalBlock[] }
