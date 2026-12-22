import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import { LegalPage } from '@/components/LegalPage';
import { LEGAL_DOCS } from '@/content/legalDocs.generated';

export const metadata: Metadata = pageMetadata(
  '/privacy-policy',
  'Privacy Policy',
  'What personal data PingUp collects, why, how it is protected with end-to-end encryption, how long we keep it, and your rights under India’s DPDP Act 2023.',
);

export default function PrivacyPolicyPage() {
  return <LegalPage doc={LEGAL_DOCS.privacy} eyebrow="Legal" />;
}
