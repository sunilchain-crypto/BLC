import React, { useState } from 'react';
import { Sparkles, Shield, ArrowRight, CheckCircle2, Ban, Film, Heart } from 'lucide-react';
import { CartItem, Category, Product, ProductColorVariant } from '../types/index.ts';

interface StorefrontProps {
  categories: Category[];
  products: Product[];
  selectedCategory?: string;
  onSelectCategory?: (categoryId: string) => void;
  cartItems?: CartItem[];
  bagQtyByProductId?: Record<string, number>;
  wishlistedProductIds?: Set<string> | string[];
  wishlistBusyIds?: Record<string, boolean>;
  onSelectProduct: (product: Product, initialVariantId?: string) => void;
  onQuickAdd: (item: CartItem) => void;
  onToggleWishlist?: (productId: string) => void;
}

const PACKAGED_WEBP_BASES = new Set<string>([
  '/assets/images/hero_leathercraft_workshop_1794461808596',
  '/assets/images/product_men_belt_wallet_1794461808951',
  '/assets/images/product_travel_backpack_folio_1794461810700',
  '/assets/images/product_women_purse_bag_1794461810441',
  '/assets/images/custom_debossing_monogram_1794461810572'
]);

function resolveWebpSibling(src: string): string | null {
  const [basePath, query] = src.split('?');
  const stem = basePath.replace(/\.(jpg|jpeg|webp)$/i, '');
  if (!PACKAGED_WEBP_BASES.has(stem)) return null;
  const webpPath = `${stem}.webp`;
  return query ? `${webpPath}?${query}` : webpPath;
}

function resolveResponsiveWebpSrcSet(src: string, fullWidth: number): string | null {
  const [basePath, query] = src.split('?');
  const stem = basePath.replace(/\.(jpg|jpeg|webp)$/i, '');
  if (!PACKAGED_WEBP_BASES.has(stem)) return null;
  const suffix = query ? `?${query}` : '';
  return `${stem}-480w.webp${suffix} 480w, ${stem}-768w.webp${suffix} 768w, ${stem}.webp${suffix} ${fullWidth}w`;
}

export const PRIORITY_CATEGORIES = ['All Pieces', 'Men', 'Women', 'Travel'];

function getCategoryPriorityIndex(cat: Pick<Category, 'id' | 'name' | 'slug'>): number {
  const candidates = [cat.name, cat.slug, cat.id]
    .map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : ''))
    .filter(Boolean);

  for (let i = 0; i < PRIORITY_CATEGORIES.length; i++) {
    const target = PRIORITY_CATEGORIES[i].toLowerCase();
    for (const candidate of candidates) {
      if (candidate === target) return i;
      if (target === 'all pieces' && candidate === 'all') return i;
      if (target === 'travel' && candidate === 'travell') return i;
    }
  }
  return PRIORITY_CATEGORIES.length;
}

export function sortCategoriesWithPriority(categories: Category[]): Category[] {
  return [...(categories || [])]
    .filter((cat) => getCategoryPriorityIndex(cat) !== 0)
    .sort((a, b) => {
      const idxA = getCategoryPriorityIndex(a);
      const idxB = getCategoryPriorityIndex(b);
      if (idxA !== idxB) return idxA - idxB;
      return (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });
    });
}

function getCardVariantStock(v: ProductColorVariant): number {
  if (typeof v.stockCount === 'number') return Math.max(0, v.stockCount);
  return Math.max(0, Number(v.puneStock) || 0) + Math.max(0, Number(v.mumbaiStock) || 0);
}

export const Storefront: React.FC<StorefrontProps> = ({
  categories,
  products,
  selectedCategory: controlledCategory,
  onSelectCategory,
  cartItems,
  bagQtyByProductId = {},
  wishlistedProductIds,
  wishlistBusyIds = {},
  onSelectProduct,
  onQuickAdd,
  onToggleWishlist
}) => {
  const [internalCategory, setInternalCategory] = useState<string>('all');
  const selectedCategory = controlledCategory !== undefined ? controlledCategory : internalCategory;
  const setSelectedCategory = (categoryId: string) => {
    if (onSelectCategory) {
      onSelectCategory(categoryId);
    } else {
      setInternalCategory(categoryId);
    }
  };

  const [selectedProductType, setSelectedProductType] = useState<string>('all');
  const [selectedVariantByProductId, setSelectedVariantByProductId] = useState<Record<string, string>>({});
  const wishlistSet =
    wishlistedProductIds instanceof Set
      ? wishlistedProductIds
      : new Set(Array.isArray(wishlistedProductIds) ? wishlistedProductIds : []);

  const sortedCategories = React.useMemo(
    () => sortCategoriesWithPriority(categories),
    [categories]
  );

  const currentCategoryObj = sortedCategories.find(
    c => c.id === selectedCategory || c.slug?.toLowerCase() === selectedCategory.toLowerCase()
  );

  const filteredProducts = products.filter(p => {
    if (selectedCategory !== 'all') {
      const catMatches = currentCategoryObj
        ? p.category === currentCategoryObj.id || p.category === currentCategoryObj.slug
        : p.category === selectedCategory;
      if (!catMatches) return false;
    }
    if (selectedProductType !== 'all' && p.productType !== selectedProductType) return false;
    return true;
  });

  const availableProductTypes = currentCategoryObj ? currentCategoryObj.productTypes : [];

  return (
    <div className="space-y-16 pb-20">
      {/* 1. Hero Campaign Section: Craftsmanship & Heritage */}
      <section className="relative overflow-hidden bg-[#16120E] text-[#FAF7F2]">
        <div className="max-w-7xl mx-auto px-6 py-16 lg:py-24 grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
          <div className="space-y-6 z-10">
            <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-[0.25em] text-[#C5A059]">
              <span>Master Atelier Craftsmanship</span>
              <span aria-hidden="true">·</span>
              <span>Full-Grain Vegetable Tannage</span>
            </div>

            <h1 className="font-display text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-[#FAF7F2] leading-[1.1] text-balance">
              Heirloom Leathercraft Built for Generations.
            </h1>

            <p className="text-base sm:text-lg text-[#EBE4D5]/80 font-sans max-w-xl leading-relaxed">
              Cut from uncorrected 4mm steerhides, saddle-stitched with bonded filament thread, and hand-burnished using pure Himalayan beeswax. Personalize with live brass debossing.
            </p>

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <a
                href="#collections"
                className="px-6 py-3 text-xs font-bold tracking-widest uppercase text-[#16120E] bg-[#C5A059] hover:bg-[#D4AF37] rounded transition-all shadow-md flex items-center gap-2"
              >
                <span>Explore The Atelier</span>
                <ArrowRight className="w-4 h-4" />
              </a>

              <div className="flex items-center gap-4 text-xs font-mono text-[#EBE4D5]/70 pl-2">
                <span className="flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-[#C5A059]" />
                  2-Yr Hardware Warranty
                </span>
                <span className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#C5A059]" />
                  24k Gold Foil Stamping
                </span>
              </div>
            </div>
          </div>

          {/* Hero Photography Asset */}
          <div className="relative aspect-[16/10] lg:aspect-[4/3] rounded-lg overflow-hidden border border-[#C5A059]/20 shadow-2xl">
            <picture className="w-full h-full block">
              <source
                srcSet="/assets/images/hero_leathercraft_workshop_1794461808596-480w.webp 480w, /assets/images/hero_leathercraft_workshop_1794461808596-768w.webp 768w, /assets/images/hero_leathercraft_workshop_1794461808596.webp 1200w"
                sizes="(max-width: 1023px) 100vw, 50vw"
                type="image/webp"
              />
              <img
                src="/assets/images/hero_leathercraft_workshop_1794461808596.webp"
                alt="Artisan Leathercraft Workshop Bench"
                width={1200}
                height={670}
                loading="eager"
                fetchPriority="high"
                decoding="sync"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </picture>
            <div className="absolute inset-0 bg-gradient-to-t from-[#16120E]/80 via-transparent to-transparent" />
            <div className="absolute bottom-4 left-4 right-4 flex items-center justify-between text-xs text-[#EBE4D5]/90 font-mono">
              <span>Master Artisan Workbench · Small-Batch Craft</span>
              <span>100% Solid Brass Hardware</span>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Signature Atelier Pillars */}
      <section className="max-w-7xl mx-auto px-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="p-6 rounded-xl bg-white border border-[#221C16]/10 shadow-sm flex flex-col justify-between">
            <div className="space-y-3">
              <span className="text-[11px] font-mono font-bold tracking-widest text-[#8B4513] uppercase block">
                01 · Everyday Carry
              </span>
              <h3 className="font-display text-xl font-bold text-[#16120E]">Everyday Carry</h3>
              <p className="text-xs text-[#5C4D3E] leading-relaxed">
                Slim bifold wallets, hand-creased bridle belts, and key lanyards calibrated to mold to your posture with rich pull-up amber luster.
              </p>
            </div>
            <div className="mt-4 pt-4 border-t border-[#221C16]/10 text-xs font-mono text-[#8B4513] flex items-center gap-1">
              <span>Free Personalization Included</span>
            </div>
          </div>

          <div className="p-6 rounded-xl bg-white border border-[#221C16]/10 shadow-sm flex flex-col justify-between">
            <div className="space-y-3">
              <span className="text-[11px] font-mono font-bold tracking-widest text-[#8B4513] uppercase block">
                02 · Transit Folios
              </span>
              <h3 className="font-display text-xl font-bold text-[#16120E]">Transit Folios</h3>
              <p className="text-xs text-[#5C4D3E] leading-relaxed">
                Water-resistant waxed rucksacks and triple-gusset briefcases tailored for business journeys, fitted with luggage trolley pass-through sleeves.
              </p>
            </div>
            <div className="mt-4 pt-4 border-t border-[#221C16]/10 text-xs font-mono text-[#8B4513] flex items-center gap-1">
              <span>Padded 16" Laptop Armor</span>
            </div>
          </div>

          <div className="p-6 rounded-xl bg-white border border-[#221C16]/10 shadow-sm flex flex-col justify-between">
            <div className="space-y-3">
              <span className="text-[11px] font-mono font-bold tracking-widest text-[#8B4513] uppercase block">
                03 · Lifetime Heirloom Care
              </span>
              <h3 className="font-display text-xl font-bold text-[#16120E]">Lifetime Heirloom Care</h3>
              <p className="text-xs text-[#5C4D3E] leading-relaxed">
                Every purchase automatically registers a 2-year solid hardware warranty and triggers dispatch of an organic beeswax balm conditioning kit.
              </p>
            </div>
            <div className="mt-4 pt-4 border-t border-[#221C16]/10 text-xs font-mono text-[#8B4513] flex items-center gap-1">
              <span>Digital Balm Guides Included</span>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Product Catalogue & Browsable Taxonomy */}
      <section id="collections" className="max-w-7xl mx-auto px-6 scroll-mt-24">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-6 border-b border-[#221C16]/10">
          <div>
            <div className="text-xs font-mono text-[#8B4513] uppercase tracking-widest">
              Permanent Collection
            </div>
            <h2 className="font-display text-3xl font-bold text-[#16120E] mt-1">
              Curated Leather Masterpieces
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 p-1 bg-[#EBE4D5]/60 rounded-lg">
            <button
              onClick={() => {
                setSelectedCategory('all');
                setSelectedProductType('all');
              }}
              className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors ${
                selectedCategory === 'all'
                  ? 'bg-[#221C16] text-[#FAF7F2] shadow-sm font-semibold'
                  : 'text-[#5C4D3E] hover:text-[#16120E]'
              }`}
            >
              All Pieces
            </button>
            {sortedCategories.map((cat) => (
              <button
                key={cat.id}
                onClick={() => {
                  setSelectedCategory(cat.id);
                  setSelectedProductType('all');
                }}
                className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors ${
                  selectedCategory === cat.id
                    ? 'bg-[#221C16] text-[#FAF7F2] shadow-sm font-semibold'
                    : 'text-[#5C4D3E] hover:text-[#16120E]'
                }`}
              >
                {cat.name}
              </button>
            ))}
          </div>
        </div>

        {availableProductTypes.length > 0 && (
          <div className="flex items-center gap-3 py-4 text-xs">
            <span className="text-[#5C4D3E] font-medium">Types:</span>
            <button
              onClick={() => setSelectedProductType('all')}
              className={`px-2.5 py-1 rounded text-xs transition-colors ${
                selectedProductType === 'all'
                  ? 'bg-[#8B4513] text-white font-medium'
                  : 'text-[#5C4D3E] hover:text-[#16120E] underline'
              }`}
            >
              All {currentCategoryObj?.name}
            </button>
            {availableProductTypes.map((pt) => (
              <button
                key={pt}
                onClick={() => setSelectedProductType(pt)}
                className={`px-2.5 py-1 rounded text-xs transition-colors ${
                  selectedProductType === pt
                    ? 'bg-[#8B4513] text-white font-medium'
                    : 'text-[#5C4D3E] hover:text-[#16120E] underline'
                }`}
              >
                {pt}
              </button>
            ))}
          </div>
        )}

        {/* Product Cards Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8 mt-8">
          {filteredProducts.map((product) => {
            const variants = Array.isArray(product.colorVariants) ? product.colorVariants : [];
            const chosenVariantId = selectedVariantByProductId[product.id];
            const activeVariant: ProductColorVariant | null =
              variants.length > 0
                ? variants.find((v) => v.id === chosenVariantId) ||
                  (() => {
                    const def = variants.find((v) => v.isDefault);
                    if (def && getCardVariantStock(def) > 0) return def;
                    return variants.find((v) => getCardVariantStock(v) > 0) || def || variants[0];
                  })()
                : null;

            const hasAnyProductStock =
              product.inStock !== false && (product.stockCount === undefined || product.stockCount > 0);
            const activeVariantStock = activeVariant ? getCardVariantStock(activeVariant) : product.stockCount;
            const isAvailable = activeVariant
              ? hasAnyProductStock && (activeVariantStock ?? 0) > 0
              : hasAnyProductStock;

            const inBagQty =
              activeVariant && Array.isArray(cartItems)
                ? cartItems
                    .filter(
                      (it) =>
                        it.productId === product.id &&
                        (it.variantSku || '') === activeVariant.variantSku
                    )
                    .reduce((sum, it) => sum + it.quantity, 0)
                : bagQtyByProductId[product.id] || 0;
            const isWishlisted = wishlistSet.has(product.id);
            const isWishlistBusy = Boolean(wishlistBusyIds[product.id]);
            const maxStock = typeof activeVariantStock === 'number' ? activeVariantStock : Infinity;
            const isAtBagLimit = isAvailable && inBagQty >= maxStock;
            const primaryImage =
              activeVariant?.images?.[0] ||
              activeVariant?.imageUrl ||
              product.images?.[0] ||
              product.image ||
              '/assets/images/product_men_belt_wallet_1794461808951.jpg';
            const activeVideoUrl = activeVariant?.videoUrl?.trim() || product.videoUrl?.trim() || '';
            const hasActiveOffer =
              typeof product.offerPrice === 'number' &&
              product.offerPrice > 0 &&
              product.offerPrice < product.price;
            const effectivePrice =
              typeof product.offerPrice === 'number' &&
              product.offerPrice > 0 &&
              product.offerPrice <= product.price
                ? product.offerPrice
                : product.price;
            const discountPercent = hasActiveOffer
              ? Math.round(((product.price - product.offerPrice!) / product.price) * 100)
              : 0;

            return (
              <div
                key={product.id}
                className={`group bg-white rounded-xl border border-[#221C16]/10 overflow-hidden shadow-sm transition-all duration-200 flex flex-col justify-between ${
                  isAvailable ? 'hover:shadow-md' : 'opacity-80'
                }`}
              >
                <div>
                  <div
                    onClick={() => onSelectProduct(product, activeVariant?.id)}
                    className="relative aspect-[4/3] bg-[#FAF7F2] overflow-hidden cursor-pointer"
                  >
                    {(() => {
                      const webpSrc = resolveWebpSibling(primaryImage);
                      const responsiveSrcSet = resolveResponsiveWebpSrcSet(primaryImage, 900);
                      const imgClass = `w-full h-full object-cover transition-transform duration-300 ${
                        isAvailable ? 'group-hover:scale-105' : 'grayscale opacity-55'
                      }`;
                      return (
                        <picture key={primaryImage} className="w-full h-full block">
                          {responsiveSrcSet ? (
                            <source
                              srcSet={responsiveSrcSet}
                              sizes="(max-width: 767px) 100vw, (max-width: 1023px) 50vw, 33vw"
                              type="image/webp"
                            />
                          ) : webpSrc ? (
                            <source srcSet={webpSrc} type="image/webp" />
                          ) : null}
                          <img
                            key={primaryImage}
                            src={webpSrc || primaryImage}
                            alt={activeVariant ? `${product.name} — ${activeVariant.colorName}` : product.name}
                            width={900}
                            height={672}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className={imgClass}
                          />
                        </picture>
                      );
                    })()}
                    <div className="absolute top-3 left-3 flex items-center gap-1.5">
                      <span className="bg-[#FAF7F2]/90 backdrop-blur-sm px-2 py-0.5 rounded text-[10px] font-mono uppercase tracking-wider text-[#16120E]">
                        {product.productType}
                      </span>
                      {hasActiveOffer && discountPercent > 0 && (
                        <span className="bg-[#1B332A] text-[#FAF7F2] px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase tracking-wider shadow-sm">
                          {discountPercent}% OFF
                        </span>
                      )}
                    </div>

                    {onToggleWishlist && (
                      <button
                        type="button"
                        disabled={isWishlistBusy}
                        aria-pressed={isWishlisted}
                        aria-label={isWishlisted ? `Remove ${product.name} from wishlist` : `Save ${product.name} to wishlist`}
                        title={isWishlisted ? 'Saved in Wishlist' : 'Save to Wishlist'}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleWishlist(product.id);
                        }}
                        className="absolute top-3 right-3 z-20 w-10 h-10 rounded-full bg-[#FAF7F2]/95 hover:bg-white border border-[#221C16]/15 shadow-sm flex items-center justify-center transition-all disabled:opacity-60"
                      >
                        <Heart
                          className={`w-4 h-4 transition-colors ${
                            isWishlisted ? 'text-[#8B4513] fill-[#8B4513]' : 'text-[#221C16]'
                          }`}
                        />
                      </button>
                    )}

                    {activeVideoUrl && isAvailable && (
                      <div className="absolute bottom-3 right-3 bg-[#16120E]/80 backdrop-blur-sm px-2 py-0.5 rounded text-[10px] font-mono uppercase tracking-wider text-[#FAF7F2] flex items-center gap-1">
                        <Film className="w-3 h-3 text-[#C5A059]" />
                        <span>Film</span>
                      </div>
                    )}

                    {!hasAnyProductStock ? (
                      <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#16120E]/45 backdrop-blur-[1px]">
                        <span className="px-3.5 py-1.5 bg-[#16120E] text-[#FAF7F2] border border-[#C5A059]/40 rounded text-xs font-mono font-bold uppercase tracking-widest flex items-center gap-1.5 shadow-lg">
                          <Ban className="w-3.5 h-3.5 text-red-400" />
                          Out of Stock
                        </span>
                      </div>
                    ) : (
                      product.allowCustomization && (
                        <div className="absolute bottom-3 left-3 bg-[#16120E]/85 backdrop-blur-sm px-2 py-0.5 rounded text-[10px] font-mono uppercase tracking-wider text-[#C5A059] flex items-center gap-1">
                          <Sparkles className="w-3 h-3" />
                          Debossing
                        </div>
                      )
                    )}
                  </div>

                  <div className="p-5">
                    <div className="flex items-center justify-between text-[11px] font-mono text-[#8B4513] uppercase tracking-wider">
                      <span>{product.category} · HSN {product.hsnCode}</span>
                      {!isAvailable ? (
                        <span className="text-red-700 font-bold">
                          {activeVariant && hasAnyProductStock ? 'Colour Out' : 'Out of Stock'}
                        </span>
                      ) : typeof activeVariantStock === 'number' && activeVariantStock <= 10 ? (
                        <span className="text-amber-800 font-semibold tabular-nums">
                          {activeVariantStock} left{inBagQty > 0 ? ` · ${inBagQty} in bag` : ''}
                        </span>
                      ) : inBagQty > 0 ? (
                        <span className="text-[#5C4D3E] font-semibold tabular-nums">{inBagQty} in bag</span>
                      ) : null}
                    </div>
                    <h3
                      onClick={() => onSelectProduct(product, activeVariant?.id)}
                      className="font-display font-bold text-lg text-[#16120E] mt-1 hover:text-[#8B4513] transition-colors cursor-pointer"
                    >
                      {product.name}
                    </h3>

                    {variants.length > 0 && activeVariant && (
                      <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5">
                          {variants.map((variant) => {
                            const vStock = getCardVariantStock(variant);
                            const isSelected = variant.id === activeVariant.id;
                            const isVarOut = !hasAnyProductStock || vStock <= 0;
                            return (
                              <button
                                key={variant.id}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedVariantByProductId((prev) => ({
                                    ...prev,
                                    [product.id]: variant.id
                                  }));
                                }}
                                aria-label={`Select colour ${variant.colorName}`}
                                aria-pressed={isSelected}
                                title={`${variant.colorName}${isVarOut ? ' (Out of Stock)' : ` (${vStock} left)`}`}
                                className={`relative w-5 h-5 rounded-full border transition-all ${
                                  isSelected
                                    ? 'border-[#16120E] ring-2 ring-[#8B4513] ring-offset-1 scale-105'
                                    : 'border-[#221C16]/25 hover:scale-105'
                                } ${isVarOut ? 'opacity-40' : ''}`}
                                style={{ backgroundColor: variant.colorHex }}
                              />
                            );
                          })}
                        </div>
                        <span className="text-[11px] font-mono text-[#5C4D3E] truncate">
                          {activeVariant.colorName}
                        </span>
                      </div>
                    )}

                    <p className="text-xs text-[#5C4D3E] mt-2 line-clamp-2 leading-relaxed font-sans">
                      {product.description}
                    </p>
                  </div>
                </div>

                <div className="p-5 pt-0 border-t border-[#221C16]/5 mt-2 flex items-center justify-between">
                  <div>
                    <span className="text-[11px] text-[#5C4D3E] block">
                      {hasActiveOffer ? 'Atelier Offer (+ GST)' : 'Price (+ GST)'}
                    </span>
                    <div className="flex items-baseline gap-2">
                      <span className="font-mono text-base font-bold text-[#16120E] tabular-nums">
                        ₹{effectivePrice.toLocaleString('en-IN')}
                      </span>
                      {hasActiveOffer && (
                        <span className="font-mono text-xs text-[#5C4D3E]/70 line-through tabular-nums">
                          ₹{product.price.toLocaleString('en-IN')}
                        </span>
                      )}
                    </div>
                  </div>

                  {isAvailable ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectProduct(product, activeVariant?.id)}
                        className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-[#221C16] border border-[#221C16]/20 rounded hover:bg-[#FAF7F2] transition-colors"
                      >
                        {product.allowCustomization !== false ? 'Personalize' : 'Details'}
                      </button>
                      <button
                        type="button"
                        disabled={isAtBagLimit}
                        title={isAtBagLimit ? `Maximum stock (${maxStock}) already in bag` : 'Add to bag'}
                        onClick={() =>
                          onQuickAdd({
                            productId: product.id,
                            productName: product.name,
                            sku: product.sku,
                            unitPrice: effectivePrice,
                            quantity: 1,
                            leatherType: 'VEGETABLE_TANNED_HERITAGE',
                            ...(activeVariant
                              ? {
                                  variantId: activeVariant.id,
                                  variantSku: activeVariant.variantSku,
                                  colorName: activeVariant.colorName,
                                  colorHex: activeVariant.colorHex
                                }
                              : {}),
                            imageUrl: primaryImage
                          })
                        }
                        className={`px-3 py-1.5 text-xs font-semibold uppercase tracking-wider rounded transition-colors ${
                          isAtBagLimit
                            ? 'bg-[#221C16]/20 text-[#5C4D3E] cursor-not-allowed'
                            : 'text-white bg-[#221C16] hover:bg-[#342B22]'
                        }`}
                      >
                        {isAtBagLimit ? 'Max in Bag' : 'Add'}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="px-3.5 py-1.5 text-xs font-mono font-semibold uppercase tracking-wider text-red-800 bg-red-50 border border-red-200 rounded cursor-not-allowed"
                    >
                      {activeVariant && hasAnyProductStock ? 'Colour Out' : 'Out of Stock'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 4. Brand Craftsmanship & Leather Ethics Commitment */}
      <section className="bg-[#FAF7F2] border-y border-[#221C16]/10 py-16">
        <div className="max-w-7xl mx-auto px-6 grid grid-cols-1 md:grid-cols-2 gap-12 items-center">
          <div className="space-y-4">
            <span className="text-xs font-mono uppercase tracking-[0.2em] text-[#8B4513]">
              The Bharatvarsh Standard
            </span>
            <h2 className="font-display text-3xl font-bold text-[#16120E]">
              Traceable Full-Grain Hides. Hand-Assembled for Life.
            </h2>
            <p className="text-sm text-[#4A3E31] leading-relaxed">
              Modern fast-fashion hides rely on toxic chromium baths that decay within three years. We exclusively use traditional tree bark tannins (mimosa, chestnut, and quebracho) steeped over 60 days and hand-assembled by our master artisans. The result is leather that does not wear out—it wears in, accumulating an individual story with every transit.
            </p>
            <div className="grid grid-cols-2 gap-4 pt-2 text-xs text-[#5C4D3E]">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#1B332A]" />
                <span>Zero Chromium-6 Runoff</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#1B332A]" />
                <span>Cast Brass Rivet Hardware</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#1B332A]" />
                <span>GST Compliant Invoicing</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#1B332A]" />
                <span>Shiprocket/Delhivery AWBs</span>
              </div>
            </div>
          </div>

          <div className="relative aspect-[4/3] rounded-xl overflow-hidden border border-[#221C16]/15 shadow-lg">
            <picture className="w-full h-full block">
              <source
                srcSet="/assets/images/custom_debossing_monogram_1794461810572-480w.webp?v=blc 480w, /assets/images/custom_debossing_monogram_1794461810572-768w.webp?v=blc 768w, /assets/images/custom_debossing_monogram_1794461810572.webp?v=blc 900w"
                sizes="(max-width: 767px) 100vw, 50vw"
                type="image/webp"
              />
              <img
                src="/assets/images/custom_debossing_monogram_1794461810572.webp?v=blc"
                alt="Artisan Hot Stamping BLC Gold Monogram Debossing"
                width={900}
                height={672}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </picture>
          </div>
        </div>
      </section>
    </div>
  );
};
