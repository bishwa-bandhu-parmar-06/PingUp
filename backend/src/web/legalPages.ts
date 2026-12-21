import { Router } from 'express';
import { LEGAL_PAGES } from './legalDocs.generated.js';

/**
 * Public legal pages — the URLs to paste into Google Play Console and the store listing:
 *   /legal/privacy · /legal/terms · /legal/community-guidelines · /legal/grievance · /legal/account-deletion
 * Content is generated from /legal/*.md by `node legal/build.mjs` (static HTML, escaped at build time).
 */
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const shell = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · PingUp</title>
<style>
body{margin:0;background:#0F0F12;color:#E9E9EE;font:15px/1.6 Inter,Segoe UI,Arial,sans-serif}
main{max-width:760px;margin:0 auto;padding:32px 20px 64px}
h1{font:800 26px/1.25 Montserrat,Arial,sans-serif;color:#E0577F;margin:0 0 12px}
h2{font-size:19px;margin:28px 0 8px;color:#fff} h3{font-size:16px;margin:20px 0 6px}
a{color:#E0577F} code{background:#1F1F26;border-radius:6px;padding:1px 5px;font-size:13px}
blockquote{margin:16px 0;padding:10px 14px;border-left:3px solid #E0577F;background:#18181D;border-radius:8px;color:#C9C9D2}
.t{overflow-x:auto} table{border-collapse:collapse;width:100%;margin:12px 0;font-size:14px}
th,td{border:1px solid #2A2A33;padding:8px 10px;text-align:left;vertical-align:top} th{background:#18181D}
nav{margin-bottom:20px;font-size:13px;color:#9A9AA5} nav a{margin-right:12px}
</style></head><body><main><nav>${Object.entries(LEGAL_PAGES).map(([slug, p]) => `<a href="/legal/${slug}">${esc(p.title.replace(/^PingUp\s+/, ''))}</a>`).join('')}<a href="/account/delete">Delete account</a></nav><h1>${esc(title)}</h1>${body}</main></body></html>`;

export function legalPagesRouter() {
  const r = Router();
  r.get('/', (_req, res) => {
    res.type('html').send(shell('PingUp legal', `<ul>${Object.entries(LEGAL_PAGES).map(([slug, p]) => `<li><a href="/legal/${slug}">${esc(p.title)}</a></li>`).join('')}<li><a href="/account/delete">Delete your account</a></li></ul>`));
  });
  r.get('/:slug', (req, res, next) => {
    const page = Object.hasOwn(LEGAL_PAGES, req.params.slug) ? LEGAL_PAGES[req.params.slug] : undefined;
    if (!page) return next();
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type('html').send(shell(page.title, page.html));
  });
  return r;
}
