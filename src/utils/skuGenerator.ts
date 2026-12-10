export interface SkuReferenceProduct {
  id?: string;
  sku?: string;
  colorVariants?: Array<{ variantSku?: string }>;
}

const CATEGORY_CODE_MAP: Record<string, string> = {
  men: 'MEN',
  mens: 'MEN',
  women: 'WOM',
  womens: 'WOM',
  travel: 'TRV',
  travell: 'TRV',
  transit: 'TRV',
  luggage: 'TRV',
  accessories: 'ACC',
  accessory: 'ACC',
  corporate: 'CRP',
  gifting: 'CRP',
  gifts: 'CRP',
  desk: 'DSK',
  office: 'DSK',
  stationery: 'DSK',
  home: 'HOM',
  decor: 'HOM',
  living: 'HOM',
  bespoke: 'BSP'
};

/**
 * Ordered keyword-to-3-letter SKU code rules aligned with Bharatvarsh Leathercrafts
 * catalog convention (e.g., Leather Belts -> BLT, Wallets -> WAL, Purses -> PRS,
 * Backpacks -> BPK, Briefcases -> BRF).
 */
const PRODUCT_TYPE_CODE_RULES: Array<{ pattern: RegExp; code: string }> = [
  { pattern: /\bbelts?\b/i, code: 'BLT' },
  { pattern: /\b(card\s*holders?|card\s*cases?|cardholders?)\b/i, code: 'CRD' },
  { pattern: /\b(passport\s*(holders?|cases?|wallets?)?)\b/i, code: 'PSP' },
  { pattern: /\b(wallets?|bifolds?|trifolds?|billfolds?|continentals?)\b/i, code: 'WAL' },
  { pattern: /\b(purses?|clutch(es)?)\b/i, code: 'PRS' },
  { pattern: /\b(backpacks?|rucksacks?|daypacks?)\b/i, code: 'BPK' },
  { pattern: /\b(briefcases?|folios?|attaches?|portfolios?)\b/i, code: 'BRF' },
  { pattern: /\b(duffles?|duffels?|weekenders?|holdalls?)\b/i, code: 'DFL' },
  { pattern: /\b(totes?)\b/i, code: 'TOT' },
  { pattern: /\b(slings?|crossbod(y|ies))\b/i, code: 'SLG' },
  { pattern: /\b(messengers?|satchels?)\b/i, code: 'MSG' },
  { pattern: /\b(pouches?|organi[sz]ers?|dopp\s*kits?|toiletr(y|ies))\b/i, code: 'PCH' },
  { pattern: /\b(sleeves?|laptop\s*cases?)\b/i, code: 'SLV' },
  { pattern: /\b(handbags?|bags?)\b/i, code: 'BAG' },
  { pattern: /\b(keychains?|key\s*fobs?|key\s*holders?)\b/i, code: 'KEY' },
  { pattern: /\b(journals?|notebooks?|diar(y|ies))\b/i, code: 'JRN' },
  { pattern: /\b(watch\s*(rolls?|straps?|cases?)?)\b/i, code: 'WTC' },
  { pattern: /\b(jackets?|coats?)\b/i, code: 'JKT' },
  { pattern: /\b(shoes?|loafers?|boots?|footwear)\b/i, code: 'SHW' },
  { pattern: /\b(trays?|valets?|coasters?|desk\s*mats?)\b/i, code: 'DSK' },
  { pattern: /\b(tags?|luggage\s*tags?)\b/i, code: 'TAG' }
];

const IGNORED_MODIFIER_WORDS = new Set([
  'leather',
  'full',
  'grain',
  'fullgrain',
  'handmade',
  'handcrafted',
  'heritage',
  'artisan',
  'bespoke',
  'luxury',
  'classic',
  'mens',
  'men',
  'womens',
  'women',
  'travel',
  'travell',
  'the',
  'and',
  'for'
]);

/**
 * Derives a clean 3-character uppercase Category code for SKUs.
 */
export function getCategorySkuCode(category: string): string {
  const raw = String(category || '').trim().toLowerCase();
  if (!raw) return 'GEN';

  const slugClean = raw.replace(/[^a-z0-9]/g, '');
  if (CATEGORY_CODE_MAP[raw]) return CATEGORY_CODE_MAP[raw];
  if (CATEGORY_CODE_MAP[slugClean]) return CATEGORY_CODE_MAP[slugClean];

  // Check first word in multi-word category names (e.g., "Men's Heritage" -> MEN)
  const firstWord = raw.split(/[^a-z0-9]+/).find(Boolean) || '';
  if (CATEGORY_CODE_MAP[firstWord]) return CATEGORY_CODE_MAP[firstWord];

  const letters = slugClean.toUpperCase();
  if (letters.length >= 3) return letters.slice(0, 3);
  return letters || 'GEN';
}

/**
 * Derives a clean 3-character uppercase Product Type code for SKUs.
 */
export function getProductTypeSkuCode(productType: string): string {
  const raw = String(productType || '').trim();
  if (!raw) return 'PRD';

  for (const rule of PRODUCT_TYPE_CODE_RULES) {
    if (rule.pattern.test(raw)) {
      return rule.code;
    }
  }

  // Fallback for custom types: skip generic adjectives like "Leather" if another meaningful word exists
  const words = raw
    .split(/[^A-Za-z0-9]+/)
    .map((w) => w.trim())
    .filter(Boolean);
  const meaningful = words.filter((w) => !IGNORED_MODIFIER_WORDS.has(w.toLowerCase()));
  const targetWord = (meaningful[0] || words[0] || '').toUpperCase();

  if (targetWord.length >= 3) {
    return targetWord.slice(0, 3);
  }
  if (meaningful.length >= 2) {
    return meaningful
      .map((w) => w[0])
      .join('')
      .toUpperCase()
      .slice(0, 3);
  }
  return targetWord || 'PRD';
}

/**
 * Generates the next unique sequential SKU in `BVL-<CAT>-<TYPE>-<NN>` format
 * by inspecting existing catalog products (and avoiding any SKU / variantSku collision).
 */
export function generateSequentialSku(
  category: string,
  productType: string,
  existingProducts: SkuReferenceProduct[],
  options?: { excludeProductId?: string | null; extraReservedSkus?: Iterable<string> }
): string {
  const catCode = getCategorySkuCode(category);
  const typeCode = getProductTypeSkuCode(productType);
  const prefix = `BVL-${catCode}-${typeCode}-`;
  const seqRegex = new RegExp(`^BVL-${catCode}-${typeCode}-(\\d+)$`, 'i');

  const reserved = new Set<string>();
  let maxSeq = 0;

  for (const prod of existingProducts || []) {
    if (options?.excludeProductId && prod.id && prod.id === options.excludeProductId) {
      continue;
    }
    const sku = typeof prod.sku === 'string' ? prod.sku.trim().toUpperCase() : '';
    if (sku) {
      reserved.add(sku);
      const match = sku.match(seqRegex);
      if (match) {
        const num = parseInt(match[1], 10);
        if (Number.isFinite(num) && num > maxSeq) {
          maxSeq = num;
        }
      }
    }
    if (Array.isArray(prod.colorVariants)) {
      for (const v of prod.colorVariants) {
        const vSku = typeof v?.variantSku === 'string' ? v.variantSku.trim().toUpperCase() : '';
        if (vSku) reserved.add(vSku);
      }
    }
  }

  if (options?.extraReservedSkus) {
    for (const s of options.extraReservedSkus) {
      const clean = String(s || '').trim().toUpperCase();
      if (!clean) continue;
      reserved.add(clean);
      const match = clean.match(seqRegex);
      if (match) {
        const num = parseInt(match[1], 10);
        if (Number.isFinite(num) && num > maxSeq) {
          maxSeq = num;
        }
      }
    }
  }

  let nextSeq = maxSeq + 1;
  let candidate = `${prefix}${String(nextSeq).padStart(2, '0')}`;
  while (reserved.has(candidate)) {
    nextSeq += 1;
    candidate = `${prefix}${String(nextSeq).padStart(2, '0')}`;
  }

  return candidate;
}
