/**
 * Dynamic SEO Discovery Generators: sitemap.xml & robots.txt
 * Automatically reflects live categories, products, colour variant images, and canonical URLs
 * paired with Bharatvarsh Leathercrafts' server-side OpenGraph / JSON-LD injection.
 */

import { Category, Product } from '../types/index.ts';

function escapeXml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function resolveSafePublicOrigin(rawOrigin?: string): string {
  const fallback = 'https://bharatvarshcrafts.com';
  const candidate = String(rawOrigin || '').trim();
  if (!candidate) return fallback;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallback;
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return fallback;
  }
}

function toAbsoluteUrl(urlOrPath: string, origin: string): string {
  const clean = String(urlOrPath || '').trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  const cleanPath = clean.startsWith('/') ? clean : `/${clean}`;
  return `${origin}${cleanPath}`;
}

export interface SitemapBuildResult {
  xml: string;
  urlCount: number;
  categoryCount: number;
  productCount: number;
  generatedAt: string;
}

export function buildSitemapXml(params: {
  origin: string;
  catalog: { categories: Category[]; products: Product[] };
  lastModifiedIso?: string;
}): SitemapBuildResult {
  const safeOrigin = resolveSafePublicOrigin(params.origin);
  const generatedAt = params.lastModifiedIso || new Date().toISOString();
  const lastmodDate = generatedAt.slice(0, 10);

  const categories = Array.isArray(params.catalog?.categories) ? params.catalog.categories : [];
  const products = Array.isArray(params.catalog?.products) ? params.catalog.products : [];

  const entries: string[] = [];

  // 1. Storefront Home URL
  entries.push(
    [
      '  <url>',
      `    <loc>${escapeXml(`${safeOrigin}/`)}</loc>`,
      `    <lastmod>${escapeXml(lastmodDate)}</lastmod>`,
      '    <changefreq>daily</changefreq>',
      '    <priority>1.0</priority>',
      '  </url>'
    ].join('\n')
  );

  // 2. Category Collection URLs (matches buildSeoHeadPayload canonical: /?category=<slug>)
  const seenCategoryKeys = new Set<string>();
  let categoryCount = 0;
  for (const cat of categories) {
    const slugOrId = String(cat.slug || cat.id || '').trim();
    if (!slugOrId || slugOrId.toLowerCase() === 'all') continue;
    const dedupeKey = slugOrId.toLowerCase();
    if (seenCategoryKeys.has(dedupeKey)) continue;
    seenCategoryKeys.add(dedupeKey);
    categoryCount++;

    const loc = `${safeOrigin}/?category=${encodeURIComponent(slugOrId)}`;
    entries.push(
      [
        '  <url>',
        `    <loc>${escapeXml(loc)}</loc>`,
        `    <lastmod>${escapeXml(lastmodDate)}</lastmod>`,
        '    <changefreq>weekly</changefreq>',
        '    <priority>0.85</priority>',
        '  </url>'
      ].join('\n')
    );
  }

  // 3. Individual Product URLs (matches buildSeoHeadPayload canonical: /?product=<sku>) + Image Sitemap Tags
  const seenProductKeys = new Set<string>();
  let productCount = 0;
  for (const prod of products) {
    const skuOrId = String(prod.sku || prod.id || '').trim();
    if (!skuOrId) continue;
    const dedupeKey = skuOrId.toLowerCase();
    if (seenProductKeys.has(dedupeKey)) continue;
    seenProductKeys.add(dedupeKey);
    productCount++;

    const loc = `${safeOrigin}/?product=${encodeURIComponent(skuOrId)}`;
    const imageUrls = new Set<string>();
    const addImg = (u?: string) => {
      const abs = toAbsoluteUrl(u || '', safeOrigin);
      if (abs && /^https?:\/\//i.test(abs)) imageUrls.add(abs);
    };
    if (Array.isArray(prod.images)) prod.images.forEach(addImg);
    if (prod.image) addImg(prod.image);
    if (Array.isArray(prod.colorVariants)) {
      for (const v of prod.colorVariants) {
        if (Array.isArray(v.images)) v.images.forEach(addImg);
        if (v.imageUrl) addImg(v.imageUrl);
      }
    }

    const imageTags = Array.from(imageUrls)
      .slice(0, 6)
      .map((imgLoc) =>
        [
          '    <image:image>',
          `      <image:loc>${escapeXml(imgLoc)}</image:loc>`,
          `      <image:title>${escapeXml(prod.seo?.ogTitle?.trim() || prod.name)}</image:title>`,
          '    </image:image>'
        ].join('\n')
      );

    entries.push(
      [
        '  <url>',
        `    <loc>${escapeXml(loc)}</loc>`,
        `    <lastmod>${escapeXml(lastmodDate)}</lastmod>`,
        '    <changefreq>weekly</changefreq>',
        '    <priority>0.9</priority>',
        ...imageTags,
        '  </url>'
      ].join('\n')
    );
  }

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
    ...entries,
    '</urlset>',
    ''
  ].join('\n');

  return {
    xml,
    urlCount: entries.length,
    categoryCount,
    productCount,
    generatedAt
  };
}

export function buildRobotsTxt(origin: string): string {
  const safeOrigin = resolveSafePublicOrigin(origin);
  return [
    '# Bharatvarsh Leathercrafts LLP — Search Crawler Directives',
    'User-agent: *',
    'Allow: /',
    'Allow: /assets/images/',
    'Disallow: /api/',
    'Disallow: /assets/knowledge-base/',
    '',
    `Sitemap: ${safeOrigin}/sitemap.xml`,
    ''
  ].join('\n');
}
