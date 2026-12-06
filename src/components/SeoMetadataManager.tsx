import React, { useEffect, useMemo, useState } from 'react';
import { Globe, Search, CheckCircle2, Sparkles, ExternalLink, RotateCcw } from 'lucide-react';
import { Category, Product, SeoMetadata } from '../types/index.ts';
import {
  DEFAULT_STOREFRONT_SEO,
  resolveCategorySeoDefaults,
  resolveProductSeoDefaults
} from '../lib/seo.ts';

interface SeoMetadataManagerProps {
  catalog: { categories: Category[]; products: Product[] };
  authToken: string;
  onCatalogUpdated?: (nextCatalog: { categories: any[]; products: any[] }) => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
}

type SeoScopeTab = 'CATEGORIES' | 'PRODUCTS';

function getTitleLengthGuidance(len: number): { label: string; toneClass: string } {
  if (len === 0) return { label: 'Using storefront default', toneClass: 'text-[#5C4D3E]' };
  if (len >= 30 && len <= 60) return { label: `${len} chars · Optimal (30–60)`, toneClass: 'text-emerald-800' };
  if (len < 30) return { label: `${len} chars · Short (<30)`, toneClass: 'text-amber-800' };
  return { label: `${len} chars · Long (>60)`, toneClass: 'text-amber-800' };
}

function getDescriptionLengthGuidance(len: number): { label: string; toneClass: string } {
  if (len === 0) return { label: 'Using storefront default', toneClass: 'text-[#5C4D3E]' };
  if (len >= 120 && len <= 160) return { label: `${len} chars · Optimal (120–160)`, toneClass: 'text-emerald-800' };
  if (len < 120) return { label: `${len} chars · Short (<120)`, toneClass: 'text-amber-800' };
  return { label: `${len} chars · Truncates (>160)`, toneClass: 'text-amber-800' };
}

export const SeoMetadataManager: React.FC<SeoMetadataManagerProps> = ({
  catalog,
  authToken,
  onCatalogUpdated,
  onNotify
}) => {
  const categories = Array.isArray(catalog?.categories) ? catalog.categories : [];
  const products = Array.isArray(catalog?.products) ? catalog.products : [];

  const [scopeTab, setScopeTab] = useState<SeoScopeTab>('CATEGORIES');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedId, setSelectedId] = useState<string>('');
  const [categoryDrafts, setCategoryDrafts] = useState<Record<string, SeoMetadata>>({});
  const [productDrafts, setProductDrafts] = useState<Record<string, SeoMetadata>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [localStatus, setLocalStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    const nextCatDrafts: Record<string, SeoMetadata> = {};
    for (const c of categories) {
      nextCatDrafts[c.id] = {
        ogTitle: c.seo?.ogTitle || '',
        ogDescription: c.seo?.ogDescription || '',
        keywords: c.seo?.keywords || ''
      };
    }
    const nextProdDrafts: Record<string, SeoMetadata> = {};
    for (const p of products) {
      nextProdDrafts[p.id] = {
        ogTitle: p.seo?.ogTitle || '',
        ogDescription: p.seo?.ogDescription || '',
        keywords: p.seo?.keywords || ''
      };
    }
    setCategoryDrafts(nextCatDrafts);
    setProductDrafts(nextProdDrafts);
  }, [catalog]);

  const filteredCategories = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        (c.productTypes || []).some((pt) => pt.toLowerCase().includes(q))
    );
  }, [categories, searchTerm]);

  const filteredProducts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.productType.toLowerCase().includes(q)
    );
  }, [products, searchTerm]);

  useEffect(() => {
    if (scopeTab === 'CATEGORIES') {
      if (!filteredCategories.some((c) => c.id === selectedId)) {
        setSelectedId(filteredCategories[0]?.id || '');
      }
    } else {
      if (!filteredProducts.some((p) => p.id === selectedId)) {
        setSelectedId(filteredProducts[0]?.id || '');
      }
    }
  }, [scopeTab, filteredCategories, filteredProducts, selectedId]);

  const activeCategory =
    scopeTab === 'CATEGORIES' ? filteredCategories.find((c) => c.id === selectedId) || null : null;
  const activeProduct =
    scopeTab === 'PRODUCTS' ? filteredProducts.find((p) => p.id === selectedId) || null : null;

  const activeDraft: SeoMetadata = activeCategory
    ? categoryDrafts[activeCategory.id] || { ogTitle: '', ogDescription: '', keywords: '' }
    : activeProduct
    ? productDrafts[activeProduct.id] || { ogTitle: '', ogDescription: '', keywords: '' }
    : { ogTitle: '', ogDescription: '', keywords: '' };

  const activeDefaults = activeCategory
    ? resolveCategorySeoDefaults(activeCategory)
    : activeProduct
    ? resolveProductSeoDefaults(activeProduct)
    : {
        ogTitle: DEFAULT_STOREFRONT_SEO.title,
        ogDescription: DEFAULT_STOREFRONT_SEO.description,
        keywords: DEFAULT_STOREFRONT_SEO.keywords
      };

  const updateActiveDraft = (field: keyof SeoMetadata, value: string) => {
    if (activeCategory) {
      setCategoryDrafts((prev) => ({
        ...prev,
        [activeCategory.id]: {
          ...(prev[activeCategory.id] || {}),
          [field]: value
        }
      }));
    } else if (activeProduct) {
      setProductDrafts((prev) => ({
        ...prev,
        [activeProduct.id]: {
          ...(prev[activeProduct.id] || {}),
          [field]: value
        }
      }));
    }
  };

  const handleApplyRecommended = () => {
    if (activeCategory) {
      const rec = resolveCategorySeoDefaults(activeCategory);
      setCategoryDrafts((prev) => ({ ...prev, [activeCategory.id]: rec }));
    } else if (activeProduct) {
      const rec = resolveProductSeoDefaults(activeProduct);
      setProductDrafts((prev) => ({ ...prev, [activeProduct.id]: rec }));
    }
  };

  const handleClearCustom = () => {
    if (activeCategory) {
      setCategoryDrafts((prev) => ({
        ...prev,
        [activeCategory.id]: { ogTitle: '', ogDescription: '', keywords: '' }
      }));
    } else if (activeProduct) {
      setProductDrafts((prev) => ({
        ...prev,
        [activeProduct.id]: { ogTitle: '', ogDescription: '', keywords: '' }
      }));
    }
  };

  const handleSaveSeoMetadata = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setIsSaving(true);
    setLocalStatus(null);
    try {
      const res = await fetch('/api/store-management/seo-metadata', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          categories: categoryDrafts,
          products: productDrafts
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (data.catalog && onCatalogUpdated) {
          onCatalogUpdated(data.catalog);
        }
        const msg = data.message || 'SEO & OpenGraph metadata saved successfully.';
        setLocalStatus({ type: 'success', message: msg });
        onNotify?.('success', msg);
      } else {
        const msg = data.error || 'Failed to save SEO metadata.';
        setLocalStatus({ type: 'error', message: msg });
        onNotify?.('error', msg);
      }
    } catch (err: any) {
      const msg = err?.message || 'Network error while saving SEO metadata.';
      setLocalStatus({ type: 'error', message: msg });
      onNotify?.('error', msg);
    } finally {
      setIsSaving(false);
    }
  };

  const previewTitle = activeDraft.ogTitle?.trim() || activeDefaults.ogTitle;
  const previewDescription = activeDraft.ogDescription?.trim() || activeDefaults.ogDescription;
  const previewKeywords = activeDraft.keywords?.trim() || activeDefaults.keywords;
  const keywordTerms = previewKeywords
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  const previewImage = activeProduct
    ? (Array.isArray(activeProduct.images) && activeProduct.images[0]) ||
      activeProduct.image ||
      DEFAULT_STOREFRONT_SEO.ogImage
    : activeCategory
    ? (Array.isArray(products.find((p) => p.category === activeCategory.id)?.images) &&
        products.find((p) => p.category === activeCategory.id)?.images[0]) ||
      DEFAULT_STOREFRONT_SEO.ogImage
    : DEFAULT_STOREFRONT_SEO.ogImage;

  const previewQueryPath = activeProduct
    ? `?product=${encodeURIComponent(activeProduct.sku || activeProduct.id)}`
    : activeCategory
    ? `?category=${encodeURIComponent(activeCategory.slug || activeCategory.id)}`
    : '/';

  const titleGuidance = getTitleLengthGuidance((activeDraft.ogTitle || '').trim().length);
  const descGuidance = getDescriptionLengthGuidance((activeDraft.ogDescription || '').trim().length);

  return (
    <section
      id="seo-metadata-manager"
      className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-6"
    >
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-[#221C16]/10">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-widest text-[#8B4513]">
            <Globe className="w-3.5 h-3.5 text-[#C5A059]" />
            <span>OpenGraph · Twitter Cards · Schema.org JSON-LD</span>
          </div>
          <h2 className="font-display text-2xl font-bold text-[#16120E] mt-1">
            SEO &amp; OpenGraph Metadata Manager
          </h2>
          <p className="text-xs text-[#5C4D3E] mt-1">
            Define custom OpenGraph titles, social descriptions, and search keywords for every category and product page. Updates immediately reflect in live storefront head tags and share links.
          </p>
        </div>

        <button
          type="button"
          onClick={() => handleSaveSeoMetadata()}
          disabled={isSaving}
          className="px-4 py-2 text-xs font-semibold uppercase tracking-wider bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] disabled:opacity-60 inline-flex items-center gap-2 shrink-0 shadow-sm"
        >
          <CheckCircle2 className="w-4 h-4 text-[#C5A059]" />
          <span>{isSaving ? 'Saving SEO Metadata...' : 'Save All SEO Metadata'}</span>
        </button>
      </div>

      {localStatus && (
        <div
          className={`p-3 rounded-lg border text-xs font-medium flex items-center justify-between ${
            localStatus.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
              : 'bg-red-50 text-red-900 border-red-200'
          }`}
        >
          <span>{localStatus.message}</span>
          <button
            type="button"
            onClick={() => setLocalStatus(null)}
            className="underline ml-4"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Scope Switcher & Filter */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-6 border-b border-[#221C16]/10">
          <button
            type="button"
            onClick={() => setScopeTab('CATEGORIES')}
            className={`pb-2 text-xs font-semibold uppercase tracking-wider transition-colors ${
              scopeTab === 'CATEGORIES'
                ? 'text-[#8B4513] border-b-2 border-[#8B4513]'
                : 'text-[#5C4D3E] hover:text-[#16120E]'
            }`}
          >
            Category Pages ({categories.length})
          </button>
          <button
            type="button"
            onClick={() => setScopeTab('PRODUCTS')}
            className={`pb-2 text-xs font-semibold uppercase tracking-wider transition-colors ${
              scopeTab === 'PRODUCTS'
                ? 'text-[#8B4513] border-b-2 border-[#8B4513]'
                : 'text-[#5C4D3E] hover:text-[#16120E]'
            }`}
          >
            Product Pages ({products.length})
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 text-[#5C4D3E] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={
              scopeTab === 'CATEGORIES'
                ? 'Filter categories...'
                : 'Filter products by name or SKU...'
            }
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FAF7F2] border border-[#221C16]/15 rounded focus:outline-none focus:border-[#8B4513]"
          />
        </div>
      </div>

      {/* Master-Detail Editor Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left List (4 Cols) */}
        <div className="lg:col-span-4 space-y-2 max-h-[540px] overflow-y-auto pr-1">
          {scopeTab === 'CATEGORIES' ? (
            filteredCategories.length === 0 ? (
              <div className="p-4 text-xs text-[#5C4D3E] bg-[#FAF7F2] rounded border">
                No matching categories found.
              </div>
            ) : (
              filteredCategories.map((cat) => {
                const draft = categoryDrafts[cat.id] || {};
                const hasCustom = Boolean(
                  draft.ogTitle?.trim() || draft.ogDescription?.trim() || draft.keywords?.trim()
                );
                const isSelected = activeCategory?.id === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedId(cat.id)}
                    className={`w-full text-left p-3 rounded-lg border transition-colors space-y-1 ${
                      isSelected
                        ? 'bg-[#EBE4D5]/50 border-[#8B4513] ring-1 ring-[#8B4513]/30'
                        : 'bg-[#FAF7F2] border-[#221C16]/10 hover:border-[#221C16]/30'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display font-bold text-sm text-[#16120E]">
                        {cat.name}
                      </span>
                      <span
                        className={`text-[10px] font-mono uppercase tracking-wider ${
                          hasCustom ? 'text-emerald-800 font-semibold' : 'text-[#5C4D3E]'
                        }`}
                      >
                        {hasCustom ? 'Custom SEO' : 'Default'}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-[#5C4D3E] truncate">
                      /?category={cat.slug || cat.id} · {(cat.productTypes || []).join(', ')}
                    </div>
                  </button>
                );
              })
            )
          ) : filteredProducts.length === 0 ? (
            <div className="p-4 text-xs text-[#5C4D3E] bg-[#FAF7F2] rounded border">
              No matching products found.
            </div>
          ) : (
            filteredProducts.map((prod) => {
              const draft = productDrafts[prod.id] || {};
              const hasCustom = Boolean(
                draft.ogTitle?.trim() || draft.ogDescription?.trim() || draft.keywords?.trim()
              );
              const isSelected = activeProduct?.id === prod.id;
              return (
                <button
                  key={prod.id}
                  type="button"
                  onClick={() => setSelectedId(prod.id)}
                  className={`w-full text-left p-3 rounded-lg border transition-colors flex items-center gap-3 ${
                    isSelected
                      ? 'bg-[#EBE4D5]/50 border-[#8B4513] ring-1 ring-[#8B4513]/30'
                      : 'bg-[#FAF7F2] border-[#221C16]/10 hover:border-[#221C16]/30'
                  }`}
                >
                  <img
                    src={(Array.isArray(prod.images) && prod.images[0]) || prod.image || ''}
                    alt={prod.name}
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 rounded object-cover border border-[#221C16]/10 shrink-0 bg-white"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display font-bold text-xs text-[#16120E] truncate">
                        {prod.name}
                      </span>
                      <span
                        className={`text-[10px] font-mono uppercase shrink-0 ${
                          hasCustom ? 'text-emerald-800 font-semibold' : 'text-[#5C4D3E]'
                        }`}
                      >
                        {hasCustom ? 'Custom' : 'Default'}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-[#5C4D3E] truncate">
                      {prod.sku} · {prod.category}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Right Editor + Live Preview (8 Cols) */}
        <div className="lg:col-span-8 space-y-5">
          {!activeCategory && !activeProduct ? (
            <div className="p-8 text-center text-xs text-[#5C4D3E] bg-[#FAF7F2] rounded-xl border">
              Select a category or product on the left to customize its OpenGraph and search metadata.
            </div>
          ) : (
            <form onSubmit={handleSaveSeoMetadata} className="space-y-4">
              <div className="p-5 rounded-xl bg-[#FAF7F2] border border-[#221C16]/10 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#221C16]/10">
                  <div>
                    <span className="text-[10px] font-mono uppercase tracking-wider text-[#8B4513] block">
                      {activeCategory
                        ? `Editing Category Page · /?category=${activeCategory.slug || activeCategory.id}`
                        : `Editing Product Page · /?product=${activeProduct?.sku || activeProduct?.id}`}
                    </span>
                    <h3 className="font-display text-lg font-bold text-[#16120E]">
                      {activeCategory ? activeCategory.name : activeProduct?.name}
                    </h3>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleApplyRecommended}
                      className="px-2.5 py-1 text-[11px] font-medium bg-white border border-[#221C16]/20 rounded hover:bg-[#EBE4D5]/50 inline-flex items-center gap-1 text-[#16120E]"
                    >
                      <Sparkles className="w-3 h-3 text-[#C5A059]" />
                      <span>Fill Recommended</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleClearCustom}
                      className="px-2.5 py-1 text-[11px] font-medium bg-white border border-[#221C16]/20 rounded hover:bg-red-50 inline-flex items-center gap-1 text-[#5C4D3E] hover:text-red-800"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset to Default</span>
                    </button>
                  </div>
                </div>

                {/* OpenGraph Title */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="seo-og-title-input"
                      className="text-xs font-semibold text-[#16120E]"
                    >
                      OpenGraph &amp; Page Title (<code className="font-mono text-[11px]">og:title</code>)
                    </label>
                    <span className={`text-[11px] font-mono ${titleGuidance.toneClass}`}>
                      {titleGuidance.label}
                    </span>
                  </div>
                  <input
                    id="seo-og-title-input"
                    type="text"
                    maxLength={160}
                    value={activeDraft.ogTitle || ''}
                    onChange={(e) => updateActiveDraft('ogTitle', e.target.value)}
                    placeholder={activeDefaults.ogTitle}
                    className="w-full px-3 py-2 text-xs bg-white border border-[#221C16]/20 rounded focus:outline-none focus:border-[#8B4513]"
                  />
                </div>

                {/* OpenGraph Description */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="seo-og-desc-input"
                      className="text-xs font-semibold text-[#16120E]"
                    >
                      OpenGraph &amp; Meta Description (<code className="font-mono text-[11px]">og:description</code>)
                    </label>
                    <span className={`text-[11px] font-mono ${descGuidance.toneClass}`}>
                      {descGuidance.label}
                    </span>
                  </div>
                  <textarea
                    id="seo-og-desc-input"
                    rows={3}
                    maxLength={320}
                    value={activeDraft.ogDescription || ''}
                    onChange={(e) => updateActiveDraft('ogDescription', e.target.value)}
                    placeholder={activeDefaults.ogDescription}
                    className="w-full px-3 py-2 text-xs bg-white border border-[#221C16]/20 rounded focus:outline-none focus:border-[#8B4513]"
                  />
                </div>

                {/* SEO Keywords */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="seo-keywords-input"
                      className="text-xs font-semibold text-[#16120E]"
                    >
                      Meta Keywords (comma-separated)
                    </label>
                    <span className="text-[11px] font-mono text-[#5C4D3E]">
                      {keywordTerms.length} keyword{keywordTerms.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <input
                    id="seo-keywords-input"
                    type="text"
                    maxLength={500}
                    value={activeDraft.keywords || ''}
                    onChange={(e) => updateActiveDraft('keywords', e.target.value)}
                    placeholder={activeDefaults.keywords}
                    className="w-full px-3 py-2 text-xs font-mono bg-white border border-[#221C16]/20 rounded focus:outline-none focus:border-[#8B4513]"
                  />
                </div>
              </div>

              {/* Live Social Share Card & Search Preview */}
              <div className="p-5 rounded-xl bg-white border border-[#221C16]/15 space-y-4">
                <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E]">
                  <span>Live Search &amp; OpenGraph Share Preview</span>
                  <a
                    href={previewQueryPath}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#8B4513] hover:underline normal-case"
                  >
                    <span>Open share URL</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                  {/* Search Snippet Preview */}
                  <div className="p-3.5 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10 space-y-1">
                    <div className="text-[11px] font-mono text-emerald-900 truncate">
                      bharatvarshcrafts.com{previewQueryPath}
                    </div>
                    <div className="text-sm font-semibold text-[#1a0dab] leading-snug line-clamp-2">
                      {previewTitle}
                    </div>
                    <p className="text-xs text-[#4A3E31] leading-relaxed line-clamp-3">
                      {previewDescription}
                    </p>
                  </div>

                  {/* OpenGraph Card Preview */}
                  <div className="rounded-lg border border-[#221C16]/15 overflow-hidden bg-[#FAF7F2]">
                    <div className="aspect-[16/9] bg-[#16120E] overflow-hidden">
                      <img
                        src={previewImage}
                        alt={previewTitle}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="p-3 space-y-0.5 bg-white border-t border-[#221C16]/10">
                      <div className="text-[10px] font-mono uppercase tracking-wider text-[#8B4513]">
                        Bharatvarsh Leathercrafts LLP · {activeProduct ? 'Product' : 'Website'}
                      </div>
                      <div className="text-xs font-bold text-[#16120E] line-clamp-1">
                        {previewTitle}
                      </div>
                      <div className="text-[11px] text-[#5C4D3E] line-clamp-2">
                        {previewDescription}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-5 py-2 text-xs font-semibold uppercase tracking-wider bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] disabled:opacity-60"
                >
                  {isSaving ? 'Saving...' : 'Save SEO & OpenGraph Metadata'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </section>
  );
};
