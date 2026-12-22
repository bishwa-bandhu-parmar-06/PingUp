import type { Metadata } from 'next';
import { SITE } from './site';

/**
 * Per-page metadata. A page's own `openGraph` replaces the root one instead of merging, so the shared
 * preview image (app/opengraph-image.tsx) is repeated here for every page.
 */
export function pageMetadata(path: string, title: string, description: string): Metadata {
  const ogTitle = `${title} · ${SITE.name}`;
  const images = [{ url: '/opengraph-image', width: 1200, height: 630, alt: `${SITE.name}: private, end-to-end encrypted messaging` }];
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: { type: 'website', siteName: SITE.name, locale: 'en_IN', url: path, title: ogTitle, description, images },
    twitter: { card: 'summary_large_image', title: ogTitle, description, images },
  };
}
