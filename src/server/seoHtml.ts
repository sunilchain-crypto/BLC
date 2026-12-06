import { buildSeoHeadPayload } from '../lib/seo.ts';
import { Category, Product } from '../types/index.ts';

function escapeHtmlAttr(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeJsonLd(value: Record<string, any>): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function upsertHeadMeta(html: string, attrName: 'name' | 'property', attrValue: string, content: string): string {
  const escaped = escapeHtmlAttr(content);
  const tag = `<meta ${attrName}="${attrValue}" content="${escaped}" />`;
  const regex = new RegExp(`<meta\\s+[^>]*${attrName}=["']${attrValue}["'][^>]*>`, 'i');
  if (regex.test(html)) {
    return html.replace(regex, tag);
  }
  return html.replace('</head>', `    ${tag}\n  </head>`);
}

export function injectSeoMetaIntoHtml(
  html: string,
  params: {
    catalog: { categories: Category[]; products: Product[] };
    categoryQuery?: string;
    productQuery?: string;
    origin: string;
    pathname?: string;
  }
): string {
  const { catalog, categoryQuery, productQuery, origin, pathname = '/' } = params;
  const trimmedProduct = typeof productQuery === 'string' ? productQuery.trim() : '';
  const trimmedCategory = typeof categoryQuery === 'string' ? categoryQuery.trim() : '';

  const matchedProduct = trimmedProduct
    ? (catalog.products || []).find(
        (p) =>
          p.id === trimmedProduct ||
          p.sku?.toLowerCase() === trimmedProduct.toLowerCase()
      ) || null
    : null;

  const payload = buildSeoHeadPayload({
    catalog,
    selectedCategoryId: trimmedCategory || undefined,
    selectedProduct: matchedProduct,
    origin,
    pathname
  });

  let next = html;
  const safeTitle = escapeHtmlAttr(payload.title);
  if (/<title>[\s\S]*?<\/title>/i.test(next)) {
    next = next.replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`);
  } else {
    next = next.replace('</head>', `    <title>${safeTitle}</title>\n  </head>`);
  }

  next = upsertHeadMeta(next, 'name', 'description', payload.description);
  next = upsertHeadMeta(next, 'name', 'keywords', payload.keywords);
  next = upsertHeadMeta(next, 'property', 'og:type', payload.ogType);
  next = upsertHeadMeta(next, 'property', 'og:site_name', 'Bharatvarsh Leathercrafts LLP');
  next = upsertHeadMeta(next, 'property', 'og:title', payload.title);
  next = upsertHeadMeta(next, 'property', 'og:description', payload.description);
  next = upsertHeadMeta(next, 'property', 'og:image', payload.ogImage);
  next = upsertHeadMeta(next, 'property', 'og:url', payload.canonicalUrl);
  next = upsertHeadMeta(next, 'name', 'twitter:card', 'summary_large_image');
  next = upsertHeadMeta(next, 'name', 'twitter:title', payload.title);
  next = upsertHeadMeta(next, 'name', 'twitter:description', payload.description);
  next = upsertHeadMeta(next, 'name', 'twitter:image', payload.ogImage);

  const canonicalTag = `<link rel="canonical" href="${escapeHtmlAttr(payload.canonicalUrl)}" />`;
  if (/<link\s+[^>]*rel=["']canonical["'][^>]*>/i.test(next)) {
    next = next.replace(/<link\s+[^>]*rel=["']canonical["'][^>]*>/i, canonicalTag);
  } else {
    next = next.replace('</head>', `    ${canonicalTag}\n  </head>`);
  }

  const ldTag = `<script id="bvl-jsonld" type="application/ld+json">${escapeJsonLd(payload.jsonLd)}</script>`;
  if (/<script[^>]*id=["']bvl-jsonld["'][^>]*>[\s\S]*?<\/script>/i.test(next)) {
    next = next.replace(/<script[^>]*id=["']bvl-jsonld["'][^>]*>[\s\S]*?<\/script>/i, ldTag);
  } else {
    next = next.replace('</head>', `    ${ldTag}\n  </head>`);
  }

  return next;
}
