import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import { LegalPage } from '@/components/LegalPage';
import { LEGAL_DOCS } from '@/content/legalDocs.generated';

export const metadata: Metadata = pageMetadata(
  '/community-guidelines',
  'Community Guidelines',
  'What isn’t allowed on PingUp, and how to report abuse, spam or harmful content.',
);

export default function CommunityGuidelinesPage() {
  return <LegalPage doc={LEGAL_DOCS.guidelines} eyebrow="Legal" />;
}
