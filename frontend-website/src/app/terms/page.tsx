import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import { LegalPage } from '@/components/LegalPage';
import { LEGAL_DOCS } from '@/content/legalDocs.generated';

export const metadata: Metadata = pageMetadata(
  '/terms',
  'Terms of Service',
  'The rules for using PingUp: who can use it, acceptable use, reporting and blocking, enforcement, disclaimers and how disputes are handled.',
);

export default function TermsPage() {
  return <LegalPage doc={LEGAL_DOCS.terms} eyebrow="Legal" />;
}
