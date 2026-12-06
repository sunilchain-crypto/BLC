import { Category, Product } from '../types/index.ts';

export interface ResolvedSeoPayload {
  title: string;
  description: string;
  keywords: string;
  ogType: 'website' | 'product';
  ogImage: string;
  canonicalUrl: string;
  jsonLd: Record<string, any>;
}

export const DEFAULT_STOREFRONT_SEO = {
  title: 'Bharatvarsh Leathercrafts LLP — Heirloom Leather Goods',
  description:
    'Explore full-grain vegetable-tanned leather belts, bespoke wallets, and travel folios crafted at Bharatvarsh Leathercrafts LLP with custom debossing.',
  keywords:
    'Bharatvarsh Leathercrafts, full-grain leather goods, vegetable-tanned belts, personalized leather wallets, bespoke briefcases India',
  ogImage: '/assets/images/hero_leathercraft_workshop_1794461808596.webp',
  siteName: 'Bharatvarsh Leathercrafts LLP'
};

export function resolveCategorySeoDefaults(category: Category): {
  ogTitle: string;
  ogDescription: string;
  keywords: string;
} {
  const name = category?.name || 'Leather Collection';
  const typesText = Array.isArray(category?.productTypes) && category.productTypes.length > 0
    ? category.productTypes.join(', ')
    : 'leather goods';
  return {
    ogTitle: `${name} Heritage Leather Collection — Bharatvarsh`,
    ogDescription:
      category?.description?.trim() ||
      `Explore handcrafted ${name.toLowerCase()} leather goods (${typesText}) in full-grain vegetable-tanned leather at Bharatvarsh Leathercrafts LLP.`,
    keywords: `${name.toLowerCase()} leather goods, ${typesText.toLowerCase()}, vegetable-tanned leather, Bharatvarsh Leathercrafts`
  };
}

export function resolveProductSeoDefaults(product: Product): {
  ogTitle: string;
  ogDescription: string;
  keywords: string;
} {
  const name = product?.name || 'Handcrafted Leather Piece';
  const productType = product?.productType || 'Leather Accessory';
  const desc = product?.description?.trim() || '';
  const compactDesc = desc.length > 155 ? `${desc.slice(0, 152).trim()}...` : desc;
  return {
    ogTitle: `${name} — Bharatvarsh Leathercrafts`,
    ogDescription:
      compactDesc ||
      `Discover ${name} crafted from full-grain leather at Bharatvarsh Leathercrafts LLP with insured pan-India dispatch.`,
    keywords: `${name}, ${productType}, ${product?.sku || ''}, full-grain leather, Bharatvarsh Leathercrafts`
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .join(', ')
  };
}

function toAbsoluteUrl(urlOrPath: string, origin: string): string {
  if (!urlOrPath) return `${origin}${DEFAULT_STOREFRONT_SEO.ogImage}`;
  if (/^https?:\/\//i.test(urlOrPath)) return urlOrPath;
  const cleanOrigin = origin.replace(/\/+$/, '');
  const cleanPath = urlOrPath.startsWith('/') ? urlOrPath : `/${urlOrPath}`;
  return cleanOrigin ? `${cleanOrigin}${cleanPath}` : cleanPath;
}

export function buildSeoHeadPayload(params: {
  catalog: { categories: Category[]; products: Product[] };
  selectedCategoryId?: string;
  selectedProduct?: Product | null;
  origin: string;
  pathname: string;
}): ResolvedSeoPayload {
  const { catalog, selectedCategoryId, selectedProduct, origin, pathname } = params;
  const cleanOrigin = (origin || '').replace(/\/+$/, '');
  const cleanPath = pathname || '/';

  if (selectedProduct) {
    const defaults = resolveProductSeoDefaults(selectedProduct);
    const title = selectedProduct.seo?.ogTitle?.trim() || defaults.ogTitle;
    const description = selectedProduct.seo?.ogDescription?.trim() || defaults.ogDescription;
    const keywords = selectedProduct.seo?.keywords?.trim() || defaults.keywords;
    const rawImg =
      (Array.isArray(selectedProduct.images) && selectedProduct.images[0]) ||
      selectedProduct.image ||
      DEFAULT_STOREFRONT_SEO.ogImage;
    const ogImage = toAbsoluteUrl(rawImg, cleanOrigin);
    const canonicalUrl = `${cleanOrigin}${cleanPath}?product=${encodeURIComponent(
      selectedProduct.sku || selectedProduct.id
    )}`;
    const effectivePrice =
      typeof selectedProduct.offerPrice === 'number' &&
      selectedProduct.offerPrice > 0 &&
      selectedProduct.offerPrice <= selectedProduct.price
        ? selectedProduct.offerPrice
        : selectedProduct.price;
    const inStock =
      selectedProduct.inStock !== false &&
      (selectedProduct.stockCount === undefined || selectedProduct.stockCount > 0);

    return {
      title,
      description,
      keywords,
      ogType: 'product',
      ogImage,
      canonicalUrl,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: title,
        description,
        sku: selectedProduct.sku,
        image: [ogImage],
        brand: {
          '@type': 'Brand',
          name: DEFAULT_STOREFRONT_SEO.siteName
        },
        offers: {
          '@type': 'Offer',
          url: canonicalUrl,
          priceCurrency: selectedProduct.currency || 'INR',
          price: String(effectivePrice || 0),
          availability: inStock
            ? 'https://schema.org/InStock'
            : 'https://schema.org/OutOfStock'
        }
      }
    };
  }

  if (selectedCategoryId && selectedCategoryId !== 'all') {
    const cat = (catalog.categories || []).find(
      (c) =>
        c.id === selectedCategoryId ||
        c.slug?.toLowerCase() === selectedCategoryId.toLowerCase()
    );
    if (cat) {
      const defaults = resolveCategorySeoDefaults(cat);
      const title = cat.seo?.ogTitle?.trim() || defaults.ogTitle;
      const description = cat.seo?.ogDescription?.trim() || defaults.ogDescription;
      const keywords = cat.seo?.keywords?.trim() || defaults.keywords;
      const matchingProd = (catalog.products || []).find((p) => p.category === cat.id || p.category === cat.slug);
      const rawCatImg =
        (Array.isArray(matchingProd?.images) && matchingProd.images[0]) ||
        matchingProd?.image ||
        DEFAULT_STOREFRONT_SEO.ogImage;
      const ogImage = toAbsoluteUrl(rawCatImg, cleanOrigin);
      const canonicalUrl = `${cleanOrigin}${cleanPath}?category=${encodeURIComponent(cat.slug || cat.id)}`;

      return {
        title,
        description,
        keywords,
        ogType: 'website',
        ogImage,
        canonicalUrl,
        jsonLd: {
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: title,
          description,
          url: canonicalUrl
        }
      };
    }
  }

  const canonicalUrl = `${cleanOrigin}${cleanPath}`;
  const ogImage = toAbsoluteUrl(DEFAULT_STOREFRONT_SEO.ogImage, cleanOrigin);
  return {
    title: DEFAULT_STOREFRONT_SEO.title,
    description: DEFAULT_STOREFRONT_SEO.description,
    keywords: DEFAULT_STOREFRONT_SEO.keywords,
    ogType: 'website',
    ogImage,
    canonicalUrl,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Store',
      name: DEFAULT_STOREFRONT_SEO.siteName,
      description: DEFAULT_STOREFRONT_SEO.description,
      url: canonicalUrl
    }
  };
}

function upsertMetaTag(attrName: 'name' | 'property', attrValue: string, content: string) {
  let el = document.head.querySelector(`meta[${attrName}="${attrValue}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

export function applyDocumentSeo(payload: ResolvedSeoPayload) {
  if (typeof document === 'undefined') return;

  document.title = payload.title;
  upsertMetaTag('name', 'description', payload.description);
  upsertMetaTag('name', 'keywords', payload.keywords);

  upsertMetaTag('property', 'og:type', payload.ogType);
  upsertMetaTag('property', 'og:site_name', DEFAULT_STOREFRONT_SEO.siteName);
  upsertMetaTag('property', 'og:title', payload.title);
  upsertMetaTag('property', 'og:description', payload.description);
  upsertMetaTag('property', 'og:image', payload.ogImage);
  upsertMetaTag('property', 'og:url', payload.canonicalUrl);

  upsertMetaTag('name', 'twitter:card', 'summary_large_image');
  upsertMetaTag('name', 'twitter:title', payload.title);
  upsertMetaTag('name', 'twitter:description', payload.description);
  upsertMetaTag('name', 'twitter:image', payload.ogImage);

  let canonicalEl = document.head.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!canonicalEl) {
    canonicalEl = document.createElement('link');
    canonicalEl.setAttribute('rel', 'canonical');
    document.head.appendChild(canonicalEl);
  }
  canonicalEl.setAttribute('href', payload.canonicalUrl);

  let ldEl = document.head.querySelector('script#bvl-jsonld') as HTMLScriptElement | null;
  if (!ldEl) {
    ldEl = document.createElement('script');
    ldEl.id = 'bvl-jsonld';
    ldEl.type = 'application/ld+json';
    document.head.appendChild(ldEl);
  }
  ldEl.textContent = JSON.stringify(payload.jsonLd);
}
