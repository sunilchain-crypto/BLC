import { Product, PromoCode, PromoTargetScope, PromoVariantTarget } from '../types/index.ts';

export interface PromoEvaluatableLine {
  productId: string;
  sku?: string;
  productName?: string;
  variantId?: string;
  variantSku?: string;
  colorName?: string;
  unitPrice: number;
  quantity: number;
}

export interface PromoEvaluationResult {
  valid: boolean;
  reason?: string;
  promo: PromoCode;
  cartSubtotal: number;
  eligibleSubtotal: number;
  discountAmount: number;
  matchedLineIndices: number[];
  lineDiscounts: number[];
  summary: string;
}

const VALID_SCOPES = new Set<PromoTargetScope>([
  'ALL_STOREFRONT',
  'SELECTED_PRODUCTS',
  'SPECIFIC_COLOR_ALL',
  'SPECIFIC_PRODUCT_COLOR'
]);

function cleanStringArray(arr: any): string[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    const val = typeof item === 'string' ? item.trim() : '';
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(val);
  }
  return out;
}

function cleanVariantTargets(arr: any): PromoVariantTarget[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: PromoVariantTarget[] = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== 'object') continue;
    const productId = typeof raw.productId === 'string' ? raw.productId.trim() : '';
    const colorName = typeof raw.colorName === 'string' ? raw.colorName.trim() : '';
    const variantSku = typeof raw.variantSku === 'string' && raw.variantSku.trim() ? raw.variantSku.trim() : undefined;
    if (!productId || (!colorName && !variantSku)) continue;
    const dedupeKey = `${productId.toLowerCase()}::${(variantSku || '').toLowerCase()}::${colorName.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      productId,
      ...(variantSku ? { variantSku } : {}),
      colorName: colorName || variantSku || ''
    });
  }
  return out;
}

function parsePromoDateMs(raw?: string, endOfDayIfDateOnly = false): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (endOfDayIfDateOnly && /^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = Date.parse(`${trimmed}T23:59:59.999Z`);
    return Number.isNaN(parsed) ? null : parsed;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

export function normalizePromoCode(raw: any): PromoCode {
  const code = String(raw?.code || '').trim().toUpperCase();
  const discountType: 'PERCENTAGE' | 'FLAT_INR' =
    raw?.discountType === 'FLAT_INR' ? 'FLAT_INR' : 'PERCENTAGE';

  const rawValue =
    raw?.discountValue !== undefined && raw?.discountValue !== null && raw?.discountValue !== ''
      ? Number(raw.discountValue)
      : Number(raw?.discountPercent ?? 0);
  const discountValue = Number.isFinite(rawValue) ? Number(rawValue.toFixed(2)) : 0;

  const targetScope: PromoTargetScope = VALID_SCOPES.has(raw?.targetScope)
    ? raw.targetScope
    : 'ALL_STOREFRONT';

  const targetProductIds =
    targetScope === 'SELECTED_PRODUCTS' ? cleanStringArray(raw?.targetProductIds) : [];
  const targetColorNames =
    targetScope === 'SPECIFIC_COLOR_ALL' ? cleanStringArray(raw?.targetColorNames) : [];
  const targetProductVariants =
    targetScope === 'SPECIFIC_PRODUCT_COLOR' ? cleanVariantTargets(raw?.targetProductVariants) : [];

  const isActive =
    typeof raw?.isActive === 'boolean'
      ? raw.isActive
      : typeof raw?.active === 'boolean'
      ? raw.active
      : true;

  const minOrderAmountInr =
    raw?.minOrderAmountInr !== undefined && raw?.minOrderAmountInr !== null && Number(raw.minOrderAmountInr) > 0
      ? Math.round(Number(raw.minOrderAmountInr))
      : undefined;

  const maxDiscountInr =
    raw?.maxDiscountInr !== undefined && raw?.maxDiscountInr !== null && Number(raw.maxDiscountInr) > 0
      ? Math.round(Number(raw.maxDiscountInr))
      : undefined;

  const usageLimit =
    raw?.usageLimit !== undefined && raw?.usageLimit !== null && Math.floor(Number(raw.usageLimit)) > 0
      ? Math.floor(Number(raw.usageLimit))
      : undefined;

  const usedCount =
    raw?.usedCount !== undefined && raw?.usedCount !== null && Number(raw.usedCount) >= 0
      ? Math.floor(Number(raw.usedCount))
      : 0;

  const validFrom = typeof raw?.validFrom === 'string' && raw.validFrom.trim() ? raw.validFrom.trim() : undefined;
  const validUntil = typeof raw?.validUntil === 'string' && raw.validUntil.trim() ? raw.validUntil.trim() : undefined;

  const safeSlug = code.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'rule';
  const id = typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim() : `promo_${safeSlug}`;

  const defaultDesc =
    discountType === 'FLAT_INR'
      ? `₹${Math.round(discountValue).toLocaleString('en-IN')} off`
      : `${discountValue}% bespoke discount`;

  return {
    id,
    code,
    description: typeof raw?.description === 'string' && raw.description.trim() ? raw.description.trim() : defaultDesc,
    discountType,
    discountValue,
    targetScope,
    targetProductIds,
    targetColorNames,
    targetProductVariants,
    ...(minOrderAmountInr !== undefined ? { minOrderAmountInr } : {}),
    ...(maxDiscountInr !== undefined ? { maxDiscountInr } : {}),
    ...(validFrom ? { validFrom } : {}),
    ...(validUntil ? { validUntil } : {}),
    ...(usageLimit !== undefined ? { usageLimit } : {}),
    usedCount,
    isActive,
    updatedAt: typeof raw?.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date().toISOString(),
    // Backwards-compatible aliases
    discountPercent: discountType === 'PERCENTAGE' ? discountValue : 0,
    active: isActive
  };
}

export function getPromoScopeSummary(promo: PromoCode, products: Product[] = []): string {
  const scope = promo.targetScope || 'ALL_STOREFRONT';
  if (scope === 'ALL_STOREFRONT') {
    return 'All Storefront Products';
  }
  if (scope === 'SELECTED_PRODUCTS') {
    const ids = promo.targetProductIds || [];
    if (ids.length === 0) return 'Selected Products (none configured)';
    if (ids.length === 1) {
      const match = products.find(
        (p) => p.id.toLowerCase() === ids[0].toLowerCase() || p.sku.toLowerCase() === ids[0].toLowerCase()
      );
      return `Single Product: ${match ? match.name : ids[0]}`;
    }
    const names = ids
      .slice(0, 2)
      .map((id) => {
        const match = products.find(
          (p) => p.id.toLowerCase() === id.toLowerCase() || p.sku.toLowerCase() === id.toLowerCase()
        );
        return match ? match.name : id;
      })
      .join(', ');
    return ids.length > 2 ? `${ids.length} Products (${names}, +${ids.length - 2})` : `${ids.length} Products (${names})`;
  }
  if (scope === 'SPECIFIC_COLOR_ALL') {
    const colors = promo.targetColorNames || [];
    if (colors.length === 0) return 'Specific Colour Across All Products (none configured)';
    return `Colour Across Store: ${colors.join(', ')}`;
  }
  if (scope === 'SPECIFIC_PRODUCT_COLOR') {
    const targets = promo.targetProductVariants || [];
    if (targets.length === 0) return 'Product + Colour Variants (none configured)';
    if (targets.length === 1) {
      const t = targets[0];
      const match = products.find(
        (p) => p.id.toLowerCase() === t.productId.toLowerCase() || p.sku.toLowerCase() === t.productId.toLowerCase()
      );
      return `${match ? match.name : t.productId} · ${t.colorName}`;
    }
    return `${targets.length} Product + Colour Combinations`;
  }
  return 'All Storefront Products';
}

export function doesLineMatchPromo(
  line: Pick<PromoEvaluatableLine, 'productId' | 'sku' | 'variantSku' | 'colorName'>,
  promo: PromoCode
): boolean {
  const scope = promo.targetScope || 'ALL_STOREFRONT';
  if (scope === 'ALL_STOREFRONT') {
    return true;
  }

  const linePid = (line.productId || '').trim().toLowerCase();
  const lineSku = (line.sku || '').trim().toLowerCase();
  const lineVariantSku = (line.variantSku || '').trim().toLowerCase();
  const lineColor = (line.colorName || '').trim().toLowerCase();

  if (scope === 'SELECTED_PRODUCTS') {
    const targets = (promo.targetProductIds || []).map((id) => id.trim().toLowerCase()).filter(Boolean);
    if (targets.length === 0) return false;
    return targets.includes(linePid) || (Boolean(lineSku) && targets.includes(lineSku));
  }

  if (scope === 'SPECIFIC_COLOR_ALL') {
    const targetColors = (promo.targetColorNames || []).map((c) => c.trim().toLowerCase()).filter(Boolean);
    if (targetColors.length === 0 || !lineColor) return false;
    return targetColors.includes(lineColor);
  }

  if (scope === 'SPECIFIC_PRODUCT_COLOR') {
    const targets = promo.targetProductVariants || [];
    if (targets.length === 0) return false;
    return targets.some((t) => {
      const targetPid = (t.productId || '').trim().toLowerCase();
      const productMatches = targetPid === linePid || (Boolean(lineSku) && targetPid === lineSku);
      if (!productMatches) return false;

      const targetVariantSku = (t.variantSku || '').trim().toLowerCase();
      const targetColor = (t.colorName || '').trim().toLowerCase();

      if (targetVariantSku && lineVariantSku) {
        return targetVariantSku === lineVariantSku;
      }
      return Boolean(targetColor && lineColor && targetColor === lineColor);
    });
  }

  return false;
}

export function isPromoWithinScheduleAndQuota(
  rawPromo: PromoCode,
  nowMs: number = Date.now()
): { ok: boolean; reason?: string } {
  const promo = normalizePromoCode(rawPromo);
  if (!promo.isActive) {
    return { ok: false, reason: `Promo code ${promo.code} is currently paused or inactive.` };
  }

  const fromMs = parsePromoDateMs(promo.validFrom, false);
  if (fromMs !== null && nowMs < fromMs) {
    return { ok: false, reason: `Promo code ${promo.code} is not active yet.` };
  }

  const untilMs = parsePromoDateMs(promo.validUntil, true);
  if (untilMs !== null && nowMs > untilMs) {
    return { ok: false, reason: `Promo code ${promo.code} has expired.` };
  }

  if (typeof promo.usageLimit === 'number' && promo.usageLimit > 0) {
    if ((promo.usedCount || 0) >= promo.usageLimit) {
      return { ok: false, reason: `Promo code ${promo.code} has reached its usage limit.` };
    }
  }

  return { ok: true };
}

export function evaluatePromoForCart(
  rawPromo: PromoCode,
  lines: PromoEvaluatableLine[],
  options?: {
    nowMs?: number;
    fallbackSubtotal?: number;
    products?: Product[];
  }
): PromoEvaluationResult {
  const promo = normalizePromoCode(rawPromo);
  const nowMs = options?.nowMs ?? Date.now();
  const hasLines = Array.isArray(lines) && lines.length > 0;
  const lineSubtotals = hasLines
    ? lines.map((l) => Math.max(0, Number(l.unitPrice) || 0) * Math.max(0, Math.floor(Number(l.quantity) || 0)))
    : [];
  const cartSubtotal = hasLines
    ? lineSubtotals.reduce((sum, v) => sum + v, 0)
    : Math.max(0, Number(options?.fallbackSubtotal) || 0);
  const summary = getPromoScopeSummary(promo, options?.products);

  const sched = isPromoWithinScheduleAndQuota(promo, nowMs);
  if (!sched.ok) {
    return {
      valid: false,
      reason: sched.reason,
      promo,
      cartSubtotal,
      eligibleSubtotal: 0,
      discountAmount: 0,
      matchedLineIndices: [],
      lineDiscounts: lineSubtotals.map(() => 0),
      summary
    };
  }

  const hasSubtotalContext = hasLines || options?.fallbackSubtotal !== undefined;
  if (
    hasSubtotalContext &&
    typeof promo.minOrderAmountInr === 'number' &&
    promo.minOrderAmountInr > 0 &&
    cartSubtotal < promo.minOrderAmountInr
  ) {
    return {
      valid: false,
      reason: `Minimum order value of ₹${promo.minOrderAmountInr.toLocaleString('en-IN')} is required for ${promo.code}.`,
      promo,
      cartSubtotal,
      eligibleSubtotal: 0,
      discountAmount: 0,
      matchedLineIndices: [],
      lineDiscounts: lineSubtotals.map(() => 0),
      summary
    };
  }

  let matchedLineIndices: number[] = [];
  let eligibleSubtotal = cartSubtotal;

  if (hasLines) {
    eligibleSubtotal = 0;
    lines.forEach((line, idx) => {
      if (doesLineMatchPromo(line, promo)) {
        matchedLineIndices.push(idx);
        eligibleSubtotal += lineSubtotals[idx];
      }
    });

    if (matchedLineIndices.length === 0 || eligibleSubtotal <= 0) {
      return {
        valid: false,
        reason: `Promo code ${promo.code} applies only to ${summary}. None of the items in your bag qualify.`,
        promo,
        cartSubtotal,
        eligibleSubtotal: 0,
        discountAmount: 0,
        matchedLineIndices: [],
        lineDiscounts: lineSubtotals.map(() => 0),
        summary
      };
    }
  } else if (promo.targetScope !== 'ALL_STOREFRONT') {
    // Metadata-only ping with no cart lines: return 0 discount until bag items are supplied
    eligibleSubtotal = cartSubtotal;
  }

  let discountAmount = 0;
  if (promo.discountType === 'FLAT_INR') {
    discountAmount = Math.min(Math.round(promo.discountValue), eligibleSubtotal);
  } else {
    discountAmount = Math.round((eligibleSubtotal * promo.discountValue) / 100);
  }

  if (typeof promo.maxDiscountInr === 'number' && promo.maxDiscountInr > 0) {
    discountAmount = Math.min(discountAmount, Math.round(promo.maxDiscountInr));
  }
  discountAmount = Math.max(0, Math.min(discountAmount, eligibleSubtotal));

  const matchedSet = new Set(matchedLineIndices);
  const lineDiscounts = hasLines
    ? lineSubtotals.map((lineSub, idx) => {
        if (!matchedSet.has(idx) || eligibleSubtotal <= 0 || discountAmount <= 0) return 0;
        return lineSub * (discountAmount / eligibleSubtotal);
      })
    : [];

  return {
    valid: true,
    promo,
    cartSubtotal,
    eligibleSubtotal,
    discountAmount,
    matchedLineIndices,
    lineDiscounts,
    summary
  };
}
