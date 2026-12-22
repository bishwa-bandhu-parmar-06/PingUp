import type { MetadataRoute } from 'next';
import { LEGAL_VERSION } from '@/content/legalDocs.generated';
import { SITE_URL } from '@/lib/site';

/** Legal pages change when the documents do: use their version date as lastModified. */
export default function sitemap(): MetadataRoute.Sitemap {
  const legal = new Date(`${LEGAL_VERSION}T00:00:00Z`);
  const page = (path: string, priority: number, changeFrequency: 'monthly' | 'yearly') => ({
    url: `${SITE_URL}${path}`,
    lastModified: legal,
    changeFrequency,
    priority,
  });
  return [
    page('/', 1, 'monthly'),
    page('/privacy-policy', 0.8, 'yearly'),
    page('/terms', 0.7, 'yearly'),
    page('/delete-account', 0.7, 'yearly'),
    page('/support', 0.6, 'monthly'),
    page('/community-guidelines', 0.5, 'yearly'),
  ];
}
