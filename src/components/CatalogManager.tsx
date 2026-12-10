import React, { useState, useEffect, useRef } from 'react';
import {
  Plus,
  Trash2,
  Edit3,
  HelpCircle,
  CheckCircle2,
  FolderPlus,
  AlertCircle,
  X,
  Upload,
  Film,
  Image as ImageIcon,
  Loader2,
  Palette,
  RefreshCw,
  Download,
  FileSpreadsheet
} from 'lucide-react';
import {
  Category,
  Product,
  ProductColorVariant,
  SolutionEngine,
  DEFAULT_WARRANTY_OPTION,
  WARRANTY_OPTION_PRESETS
} from '../types/index.ts';
import { convertImageFileToWebp } from '../utils/imageToWebp.ts';
import { resolveVideoEmbed } from '../utils/videoEmbed.ts';
import { generateSequentialSku } from '../utils/skuGenerator.ts';

interface CMSProduct extends Product {
  initialPuneStock?: number;
  initialMumbaiStock?: number;
}

const COLOUR_PRESETS = [
  { colorName: 'Cognac Tan', colorHex: '#8B4513', code: 'COG' },
  { colorName: 'Espresso Brown', colorHex: '#3B2314', code: 'ESP' },
  { colorName: 'Obsidian Black', colorHex: '#1C1917', code: 'BLK' },
  { colorName: 'Oxblood Burgundy', colorHex: '#5C1B1B', code: 'OXB' },
  { colorName: 'Midnight Indigo', colorHex: '#1B2A4A', code: 'IND' },
  { colorName: 'Forest Olive', colorHex: '#2E3D2F', code: 'OLV' }
];

function buildVariantSuffix(name: string, index: number): string {
  const cleaned = name.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();
  return cleaned || `C${index + 1}`;
}

function toFourVariantImages(variant?: ProductColorVariant): [string, string, string, string] {
  const raw: string[] = [];
  if (Array.isArray(variant?.images)) {
    for (const u of variant.images) {
      if (typeof u === 'string' && u.trim() && !raw.includes(u.trim())) {
        raw.push(u.trim());
      }
    }
  }
  if (typeof variant?.imageUrl === 'string' && variant.imageUrl.trim() && !raw.includes(variant.imageUrl.trim())) {
    raw.unshift(variant.imageUrl.trim());
  }
  return [raw[0] || '', raw[1] || '', raw[2] || '', raw[3] || ''];
}

interface CatalogManagerProps {
  catalog: { categories: Category[]; products: CMSProduct[] };
  authToken: string;
  onCatalogUpdated: (newCatalog: { categories: Category[]; products: CMSProduct[] }) => void;
}

const DEFAULT_IMAGES = [
  { label: 'Men Belt & Wallet Showcase', url: '/assets/images/product_men_belt_wallet_1794461808951.webp' },
  { label: 'Women Purse & Bag Showcase', url: '/assets/images/product_women_purse_bag_1794461810441.webp' },
  { label: 'Travel Backpack & Folio Showcase', url: '/assets/images/product_travel_backpack_folio_1794461810700.webp' },
  { label: 'Leathercraft Workshop Bench', url: '/assets/images/hero_leathercraft_workshop_1794461808596.webp' },
  { label: 'Custom Monogram Debossing', url: '/assets/images/custom_debossing_monogram_1794461810572.webp' }
];

function formatFileSizeKb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const EMPTY_IMAGE_SLOTS: [string, string, string, string] = ['', '', '', ''];

function toFourImageSlots(p?: Pick<Product, 'images' | 'image'>): [string, string, string, string] {
  const source =
    p?.images && p.images.length > 0
      ? p.images
      : p?.image
      ? [p.image]
      : [];
  return [source[0] || '', source[1] || '', source[2] || '', source[3] || ''];
}

export const CatalogManager: React.FC<CatalogManagerProps> = ({ catalog, authToken, onCatalogUpdated }) => {
  const [categories, setCategories] = useState<Category[]>(catalog.categories || []);
  const [products, setProducts] = useState<CMSProduct[]>(catalog.products || []);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [confirmDeleteProduct, setConfirmDeleteProduct] = useState<CMSProduct | null>(null);

  useEffect(() => {
    setCategories(catalog.categories || []);
    setProducts(catalog.products || []);
  }, [catalog]);

  // Add / Edit Product Modal State
  const [showProductModal, setShowProductModal] = useState(false);
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [prodName, setProdName] = useState('');
  const [prodCategory, setProdCategory] = useState('men');
  const [prodType, setProdType] = useState('Wallets');
  const [prodSku, setProdSku] = useState('BVL-MEN-WAL-01');
  const [skuManuallyEdited, setSkuManuallyEdited] = useState(false);
  const [prodPrice, setProdPrice] = useState(4500);
  const [prodOfferPrice, setProdOfferPrice] = useState('');
  const [prodDesc, setProdDesc] = useState('');
  const [prodFeaturesText, setProdFeaturesText] = useState(
    'Full-grain steerhide\nHand-burnished beeswax edges\nSolid brass hardware'
  );
  const [prodHsn, setProdHsn] = useState('4202');
  const [prodGstPercent, setProdGstPercent] = useState('');
  const [prodSolutionEngine, setProdSolutionEngine] = useState<SolutionEngine>('EVERYDAY_CARRY');
  const [prodAllowCustomization, setProdAllowCustomization] = useState(true);
  const [prodAllowBioCactus, setProdAllowBioCactus] = useState(true);
  const [prodCareKitIncluded, setProdCareKitIncluded] = useState(true);
  const [prodWarrantyPreset, setProdWarrantyPreset] = useState<string>(DEFAULT_WARRANTY_OPTION);
  const [prodCustomWarranty, setProdCustomWarranty] = useState<string>('');
  const [prodImages, setProdImages] = useState<[string, string, string, string]>([
    DEFAULT_IMAGES[0].url,
    '',
    '',
    ''
  ]);
  const [prodVideoUrl, setProdVideoUrl] = useState('');
  const [prodColorVariants, setProdColorVariants] = useState<ProductColorVariant[]>([]);
  const [uploadingSlot, setUploadingSlot] = useState<string | number | null>(null);
  const [uploadStage, setUploadStage] = useState<'converting' | 'uploading' | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [slotSuccessBadges, setSlotSuccessBadges] = useState<Record<string, string>>({});
  const badgeTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [puneInitStock, setPuneInitStock] = useState(15);
  const [mumbaiInitStock, setMumbaiInitStock] = useState(10);
  const [productModalError, setProductModalError] = useState<string | null>(null);
  const [prodNameMissing, setProdNameMissing] = useState(false);
  const prodNameInputRef = useRef<HTMLInputElement | null>(null);

  const clearAllSlotBadges = () => {
    Object.values(badgeTimersRef.current).forEach((t) => {
      if (t) clearTimeout(t);
    });
    badgeTimersRef.current = {};
    setSlotSuccessBadges({});
  };

  const showSlotSuccessBadge = (slot: string | number, message: string) => {
    const key = String(slot);
    const existingTimer = badgeTimersRef.current[key];
    if (existingTimer) clearTimeout(existingTimer);
    setSlotSuccessBadges((prev) => ({ ...prev, [key]: message }));
    badgeTimersRef.current[key] = setTimeout(() => {
      setSlotSuccessBadges((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      delete badgeTimersRef.current[key];
    }, 4000);
  };

  useEffect(() => {
    return () => {
      Object.values(badgeTimersRef.current).forEach((t) => {
        if (t) clearTimeout(t);
      });
    };
  }, []);

  // Add / Edit / Delete Category Modal State
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [editingCategorySlug, setEditingCategorySlug] = useState<string | null>(null);
  const [catName, setCatName] = useState('');
  const [catSlug, setCatSlug] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catTypesText, setCatTypesText] = useState('Belts, Wallets');
  const [confirmDeleteCategory, setConfirmDeleteCategory] = useState<Category | null>(null);
  const [reassignCategorySlug, setReassignCategorySlug] = useState('');

  // Bulk Excel/CSV Export & Import State
  const [exportingCatalogFormat, setExportingCatalogFormat] = useState<'xlsx' | 'csv' | null>(null);
  const [showBulkImportModal, setShowBulkImportModal] = useState(false);
  const [bulkImportFilename, setBulkImportFilename] = useState('');
  const [bulkImportBase64, setBulkImportBase64] = useState('');
  const [bulkImportBusy, setBulkImportBusy] = useState(false);
  const [bulkImportError, setBulkImportError] = useState<string | null>(null);
  const [bulkImportPreview, setBulkImportPreview] = useState<{
    totalRowsRead: number;
    productsUpdated: number;
    variantsUpdated: number;
    variantsAdded: number;
    priceUpdates: number;
    stockUpdates: number;
    safetyStockUpdates: number;
    skippedRows: number;
    errors: Array<{ rowNumber: number; sku: string; message: string }>;
    changes: Array<{ sku: string; variantSku?: string; productName: string; changes: string[] }>;
    lowStockBreaches: Array<{ sku: string; variantSku?: string; productName: string; colorName?: string; stockOnHand: number; safetyStock: number }>;
  } | null>(null);
  const bulkFileInputRef = useRef<HTMLInputElement | null>(null);

  const handleExportCatalogue = async (format: 'xlsx' | 'csv') => {
    setExportingCatalogFormat(format);
    try {
      const res = await fetch(`/api/store-management/catalog/export?format=${format}`, {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed to export catalogue (${format.toUpperCase()}).`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') || '';
      const match = disposition.match(/filename="?([^"]+)"?/i);
      const filename = match?.[1] || `Bharatvarsh-Catalogue.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setFeedback({ type: 'success', message: `Exported full catalogue & variant stock to ${filename}.` });
      setTimeout(() => setFeedback(null), 4500);
    } catch (e: any) {
      setFeedback({ type: 'error', message: e?.message || 'Catalogue export failed.' });
    } finally {
      setExportingCatalogFormat(null);
    }
  };

  const openBulkImportModal = () => {
    setBulkImportFilename('');
    setBulkImportBase64('');
    setBulkImportPreview(null);
    setBulkImportError(null);
    setShowBulkImportModal(true);
  };

  const handleBulkFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBulkImportError(null);
    setBulkImportPreview(null);

    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      setBulkImportError('Please select a valid .xlsx, .xls, or .csv spreadsheet.');
      return;
    }
    if (file.size > 6 * 1024 * 1024) {
      setBulkImportError('File exceeds the 6 MB maximum size limit.');
      return;
    }

    setBulkImportBusy(true);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          resolve(result.includes(',') ? result.split(',').pop() || '' : result);
        };
        reader.onerror = () => reject(new Error('Failed to read file.'));
        reader.readAsDataURL(file);
      });

      setBulkImportFilename(file.name);
      setBulkImportBase64(base64);

      const res = await fetch('/api/store-management/catalog/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({ fileBase64: base64, filename: file.name, dryRun: true })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to validate spreadsheet.');
      }
      setBulkImportPreview(data.result);
    } catch (err: any) {
      setBulkImportError(err?.message || 'Unable to parse uploaded spreadsheet.');
    } finally {
      setBulkImportBusy(false);
      if (bulkFileInputRef.current) bulkFileInputRef.current.value = '';
    }
  };

  const handleCommitBulkImport = async () => {
    if (!bulkImportBase64) return;
    setBulkImportBusy(true);
    setBulkImportError(null);
    try {
      const res = await fetch('/api/store-management/catalog/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          fileBase64: bulkImportBase64,
          filename: bulkImportFilename,
          dryRun: false
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to apply bulk import.');
      }
      if (data.catalog) {
        setCategories(data.catalog.categories || []);
        setProducts(data.catalog.products || []);
        onCatalogUpdated(data.catalog);
      }
      const r = data.result;
      setShowBulkImportModal(false);
      setFeedback({
        type: 'success',
        message: `Bulk import applied: ${r.productsUpdated} product(s), ${r.variantsUpdated + r.variantsAdded} variant(s), ${r.priceUpdates} price change(s), and ${r.stockUpdates} stock update(s) synced.`
      });
      setTimeout(() => setFeedback(null), 6000);
    } catch (err: any) {
      setBulkImportError(err?.message || 'Bulk import failed.');
    } finally {
      setBulkImportBusy(false);
    }
  };

  const handleSaveCatalog = async (updatedCategories: Category[], updatedProducts: CMSProduct[]) => {
    try {
      const res = await fetch('/api/store-management/catalog', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          catalog: {
            categories: updatedCategories,
            products: updatedProducts
          }
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const nextCat = data.catalog || { categories: updatedCategories, products: updatedProducts };
        setCategories(nextCat.categories);
        setProducts(nextCat.products);
        onCatalogUpdated(nextCat);
        setFeedback({ type: 'success', message: 'Catalog and inventory synced permanently.' });
        setTimeout(() => setFeedback(null), 4000);
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to save catalog' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', message: 'Failed to save catalog: ' + e.message });
    }
  };

  const syncAutoSku = (nextCategory: string, nextType: string, previousBaseSku?: string) => {
    const nextSku = generateSequentialSku(nextCategory, nextType, products, {
      excludeProductId: editingProductId
    });
    setProdSku(nextSku);
    const prevClean = (previousBaseSku || '').trim().toUpperCase();
    if (prevClean && prevClean !== nextSku) {
      setProdColorVariants((prev) =>
        prev.map((v) => {
          const curVarSku = (v.variantSku || '').trim().toUpperCase();
          if (curVarSku.startsWith(`${prevClean}-`)) {
            return { ...v, variantSku: `${nextSku}${curVarSku.slice(prevClean.length)}` };
          }
          return v;
        })
      );
    }
    return nextSku;
  };

  const openAddProduct = () => {
    const defaultCategory = categories[0]?.slug || 'men';
    const defaultType = categories[0]?.productTypes[0] || 'Wallets';
    const nextAutoSku = generateSequentialSku(defaultCategory, defaultType, products);
    setEditingProductId(null);
    setProdName('');
    setProdCategory(defaultCategory);
    setProdType(defaultType);
    setProdSku(nextAutoSku);
    setSkuManuallyEdited(false);
    setProdPrice(4500);
    setProdOfferPrice('');
    setProdDesc('');
    setProdFeaturesText('Full-grain vegetable-tanned leather\nHand-burnished beeswax edges\nSolid brass hardware');
    setProdHsn('4202');
    setProdGstPercent('');
    setProdSolutionEngine('EVERYDAY_CARRY');
    setProdAllowCustomization(true);
    setProdAllowBioCactus(true);
    setProdCareKitIncluded(true);
    setProdWarrantyPreset(DEFAULT_WARRANTY_OPTION);
    setProdCustomWarranty('');
    setProdImages([DEFAULT_IMAGES[0].url, '', '', '']);
    setProdVideoUrl('');
    setProdColorVariants([]);
    setUploadingSlot(null);
    setUploadStage(null);
    setUploadError(null);
    clearAllSlotBadges();
    setPuneInitStock(15);
    setMumbaiInitStock(10);
    setProductModalError(null);
    setProdNameMissing(false);
    setShowProductModal(true);
  };

  const openEditProduct = (p: CMSProduct) => {
    setEditingProductId(p.id);
    setProdName(p.name);
    setProdCategory(p.category);
    setProdType(p.productType);
    setProdSku(p.sku);
    setSkuManuallyEdited(true);
    setProdPrice(p.price);
    setProdOfferPrice(typeof p.offerPrice === 'number' && p.offerPrice > 0 ? String(p.offerPrice) : '');
    setProdDesc(p.description);
    setProdFeaturesText((p.features || []).join('\n'));
    setProdHsn(p.hsnCode);
    setProdGstPercent(typeof p.gstRate === 'number' ? String(Math.round(p.gstRate * 100)) : '');
    setProdSolutionEngine(p.solutionEngine || 'EVERYDAY_CARRY');
    setProdAllowCustomization(p.allowCustomization !== false);
    setProdAllowBioCactus(p.allowBioCactus !== false);
    setProdCareKitIncluded(p.careKitIncluded !== false);
    const existingWarranty = (p.warrantyOption || DEFAULT_WARRANTY_OPTION).trim();
    if ((WARRANTY_OPTION_PRESETS as readonly string[]).includes(existingWarranty)) {
      setProdWarrantyPreset(existingWarranty);
      setProdCustomWarranty('');
    } else {
      setProdWarrantyPreset('__CUSTOM__');
      setProdCustomWarranty(existingWarranty);
    }
    const slots = toFourImageSlots(p);
    if (!slots[0]) slots[0] = DEFAULT_IMAGES[0].url;
    setProdImages(slots);
    setProdVideoUrl(p.videoUrl || '');
    setProdColorVariants(
      Array.isArray(p.colorVariants)
        ? p.colorVariants.map((v) => {
            const varImages = toFourVariantImages(v);
            return {
              ...v,
              images: varImages,
              imageUrl: varImages[0] || '',
              videoUrl: v.videoUrl || '',
              puneStock: Math.max(0, Math.floor(Number(v.puneStock) || 0)),
              mumbaiStock: Math.max(0, Math.floor(Number(v.mumbaiStock) || 0))
            };
          })
        : []
    );
    setUploadingSlot(null);
    setUploadStage(null);
    setUploadError(null);
    clearAllSlotBadges();
    setProductModalError(null);
    setProdNameMissing(false);
    setShowProductModal(true);
  };

  const uploadMediaToServer = async (file: File, kind: 'image' | 'video', targetSlot: number | 'video' | string) => {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (kind === 'image') {
      if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext) && !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
        setUploadError('Image must be PNG, JPG, JPEG, or WEBP.');
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        setUploadError('Image size must not exceed 10MB.');
        return;
      }
    } else {
      if (!['mp4', 'webm'].includes(ext) && !['video/mp4', 'video/webm'].includes(file.type)) {
        setUploadError('Video must be MP4 or WEBM.');
        return;
      }
      if (file.size > 50 * 1024 * 1024) {
        setUploadError('Video size must not exceed 50MB.');
        return;
      }
    }

    setUploadingSlot(targetSlot);
    setUploadStage(kind === 'image' ? 'converting' : 'uploading');
    setUploadError(null);
    setProductModalError(null);

    try {
      let fileToUpload = file;
      let imageFormatLabel = 'WebP';

      if (kind === 'image') {
        const converted = await convertImageFileToWebp(file, 1600, 0.85);
        fileToUpload = converted.file;
        imageFormatLabel = converted.format === 'webp' ? 'WebP' : 'Optimized';

        if (fileToUpload.size > 10 * 1024 * 1024) {
          throw new Error('Optimized image still exceeds the 10MB limit.');
        }
        setUploadStage('uploading');
      }

      const formData = new FormData();
      formData.append('file', fileToUpload, fileToUpload.name);

      const res = await fetch('/api/store-management/upload-media', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`
        },
        body: formData
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.url) {
        throw new Error(data.error || 'Media upload failed. Please try again.');
      }

      const sizeText = formatFileSizeKb(data.sizeBytes || fileToUpload.size);
      if (targetSlot === 'video') {
        setProdVideoUrl(data.url);
        showSlotSuccessBadge('video', `✓ Saved to /assets/images/ (Video, ${sizeText})`);
      } else if (typeof targetSlot === 'string' && targetSlot.startsWith('variant:')) {
        const parts = targetSlot.split(':');
        const varIdx = parseInt(parts[1] || '0', 10);
        const mediaKind = parts[2] || 'img';
        if (mediaKind === 'video') {
          setProdColorVariants((prev) =>
            prev.map((v, idx) => (idx === varIdx ? { ...v, videoUrl: data.url } : v))
          );
          showSlotSuccessBadge(targetSlot, `✓ Saved colour video (${sizeText})`);
        } else {
          const imgIdx = Math.min(3, Math.max(0, parseInt(parts[3] || '0', 10) || 0));
          setProdColorVariants((prev) =>
            prev.map((v, idx) => {
              if (idx !== varIdx) return v;
              const nextSlots = toFourVariantImages(v);
              nextSlots[imgIdx] = data.url;
              const firstNonEmpty = nextSlots.find((u) => u.trim()) || '';
              return { ...v, images: nextSlots, imageUrl: firstNonEmpty };
            })
          );
          showSlotSuccessBadge(targetSlot, `✓ Saved (${imageFormatLabel}, ${sizeText})`);
        }
      } else {
        const slotIdx = Number(targetSlot);
        setProdImages((prev) => {
          const next = [...prev] as [string, string, string, string];
          next[slotIdx] = data.url;
          return next;
        });
        showSlotSuccessBadge(slotIdx, `✓ Saved to /assets/images/ (${imageFormatLabel}, ${sizeText})`);
      }
    } catch (err: any) {
      setUploadError(err?.message || 'Failed to upload media file.');
    } finally {
      setUploadingSlot(null);
      setUploadStage(null);
    }
  };

  const handleImageSlotUpload = (slotIndex: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    uploadMediaToServer(file, 'image', slotIndex);
  };

  const handleVideoFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    uploadMediaToServer(file, 'video', 'video');
  };

  const handleSaveProductSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = prodName.trim();
    if (!trimmedName) {
      setProdNameMissing(true);
      setProductModalError('Product Name is required before saving this leathercraft piece.');
      prodNameInputRef.current?.focus();
      prodNameInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setProdNameMissing(false);

    if (!prodType.trim()) {
      setProductModalError('Product Type cannot be empty.');
      return;
    }

    const trimmedSku = prodSku.trim();
    if (!trimmedSku) {
      setProductModalError('Product SKU cannot be empty.');
      return;
    }
    const duplicate = products.find(
      (p) => p.id !== editingProductId && p.sku.trim().toUpperCase() === trimmedSku.toUpperCase()
    );
    if (duplicate) {
      setProductModalError(`SKU "${trimmedSku}" is already assigned to "${duplicate.name}". Please use a unique SKU.`);
      return;
    }

    if (!Number.isFinite(prodPrice) || prodPrice < 0) {
      setProductModalError('MRP Price must be a valid non-negative number.');
      return;
    }

    const trimmedOffer = prodOfferPrice.trim();
    let parsedOfferPrice: number | undefined;
    if (trimmedOffer !== '') {
      const numOffer = Number(trimmedOffer);
      if (!Number.isFinite(numOffer) || numOffer < 0) {
        setProductModalError('Offer Price must be a valid non-negative number.');
        return;
      }
      if (numOffer > 0) {
        if (numOffer > prodPrice) {
          setProductModalError(`Offer price (₹${numOffer.toLocaleString('en-IN')}) cannot exceed MRP price (₹${prodPrice.toLocaleString('en-IN')}).`);
          return;
        }
        parsedOfferPrice = numOffer;
      }
    }

    const cleanImages = prodImages.map((u) => u.trim()).filter(Boolean).slice(0, 4);
    if (cleanImages.length === 0) {
      cleanImages.push(DEFAULT_IMAGES[0].url);
    }
    const cleanVideoUrl = prodVideoUrl.trim();

    // Validate & clean optional colour variants
    const cleanedVariants: ProductColorVariant[] = [];
    if (prodColorVariants.length > 0) {
      const seenVarSkus = new Set<string>();
      const otherProductVarSkus = new Set<string>(
        products
          .filter((p) => p.id !== editingProductId)
          .flatMap((p) => (p.colorVariants || []).map((v) => v.variantSku.trim().toUpperCase()))
      );

      for (let i = 0; i < prodColorVariants.length; i++) {
        const raw = prodColorVariants[i];
        const colorName = raw.colorName.trim();
        if (!colorName) {
          setProductModalError(`Colour Name cannot be empty for colour variant #${i + 1}.`);
          return;
        }
        const suffix = buildVariantSuffix(colorName, i);
        const variantSku = (raw.variantSku.trim() || `${trimmedSku}-${suffix}`).toUpperCase();
        if (seenVarSkus.has(variantSku) || otherProductVarSkus.has(variantSku)) {
          setProductModalError(`Variant SKU "${variantSku}" is already in use. Please enter a unique variant SKU.`);
          return;
        }
        seenVarSkus.add(variantSku);

        const puneStock = Math.max(0, Math.floor(Number(raw.puneStock) || 0));
        const mumbaiStock = Math.max(0, Math.floor(Number(raw.mumbaiStock) || 0));
        const colorHex = /^#[0-9A-Fa-f]{6}$/.test(raw.colorHex.trim()) ? raw.colorHex.trim().toUpperCase() : '#8B4513';
        const rawImages = Array.isArray(raw.images)
          ? raw.images.map((u) => (typeof u === 'string' ? u.trim() : '')).filter(Boolean)
          : [];
        const fallbackImg = raw.imageUrl?.trim() || '';
        const cleanedImages = (
          rawImages.length > 0
            ? rawImages
            : fallbackImg
            ? [fallbackImg]
            : []
        ).slice(0, 4);
        const primaryImageUrl = cleanedImages[0] || '';
        const variantVideoUrl = raw.videoUrl?.trim() || '';

        cleanedVariants.push({
          id: raw.id?.trim() || `var_${trimmedSku.toLowerCase().replace(/[^a-z0-9]/g, '')}_${i + 1}_${suffix.toLowerCase()}`,
          variantSku,
          colorName,
          colorHex,
          ...(primaryImageUrl ? { imageUrl: primaryImageUrl } : {}),
          ...(cleanedImages.length > 0 ? { images: cleanedImages } : {}),
          ...(variantVideoUrl ? { videoUrl: variantVideoUrl } : {}),
          puneStock,
          mumbaiStock,
          ...(raw.isDefault ? { isDefault: true } : {})
        });
      }

      if (!cleanedVariants.some((v) => v.isDefault)) {
        cleanedVariants[0].isDefault = true;
      } else {
        let seenDef = false;
        cleanedVariants.forEach((v) => {
          if (v.isDefault) {
            if (seenDef) delete v.isDefault;
            else seenDef = true;
          }
        });
      }
    }

    const variantPuneTotal = cleanedVariants.reduce((sum, v) => sum + v.puneStock, 0);
    const variantMumbaiTotal = cleanedVariants.reduce((sum, v) => sum + v.mumbaiStock, 0);

    const resolvedWarrantyOption =
      prodWarrantyPreset === '__CUSTOM__'
        ? prodCustomWarranty.trim()
        : prodWarrantyPreset.trim() || DEFAULT_WARRANTY_OPTION;
    if (prodWarrantyPreset === '__CUSTOM__' && !resolvedWarrantyOption) {
      setProductModalError('Please enter your custom warranty wording or choose a preset option.');
      return;
    }

    setProductModalError(null);

    const parsedFeatures = prodFeaturesText
      .split('\n')
      .map((f) => f.trim())
      .filter(Boolean);
    const resolvedFeatures =
      parsedFeatures.length > 0
        ? parsedFeatures
        : ['Full-grain steerhide', 'Hand-burnished beeswax edges', 'Solid brass hardware'];
    const trimmedGst = prodGstPercent.trim();
    const parsedGstNum = trimmedGst === '' ? undefined : Number(trimmedGst);
    const normalizedGstRate =
      typeof parsedGstNum === 'number' && Number.isFinite(parsedGstNum)
        ? Math.max(0, Math.min(28, parsedGstNum)) / 100
        : undefined;

    // Ensure productType is listed in category.productTypes
    const nextCategories = categories.map((c) => {
      if (c.slug === prodCategory && !c.productTypes.includes(prodType.trim())) {
        return { ...c, productTypes: [...c.productTypes, prodType.trim()] };
      }
      return c;
    });

    if (editingProductId) {
      const nextProducts = products.map((p) => {
        if (p.id !== editingProductId) return p;
        const {
          gstRate: _prevGst,
          offerPrice: _prevOffer,
          videoUrl: _prevVideo,
          colorVariants: _prevVariants,
          ...restProduct
        } = p;
        return {
          ...restProduct,
          name: prodName,
          category: prodCategory,
          productType: prodType.trim(),
          sku: trimmedSku,
          price: prodPrice,
          ...(typeof parsedOfferPrice === 'number' ? { offerPrice: parsedOfferPrice } : {}),
          description: prodDesc,
          features: resolvedFeatures,
          hsnCode: prodHsn,
          ...(typeof normalizedGstRate === 'number' ? { gstRate: normalizedGstRate } : {}),
          solutionEngine: prodSolutionEngine,
          allowCustomization: prodAllowCustomization,
          allowBioCactus: prodAllowBioCactus,
          careKitIncluded: prodCareKitIncluded,
          warrantyOption: resolvedWarrantyOption,
          images: cleanImages,
          image: cleanImages[0] || '',
          ...(cleanVideoUrl ? { videoUrl: cleanVideoUrl } : {}),
          ...(cleanedVariants.length > 0
            ? {
                colorVariants: cleanedVariants,
                puneStock: variantPuneTotal,
                mumbaiStock: variantMumbaiTotal,
                stockCount: variantPuneTotal + variantMumbaiTotal,
                inStock: variantPuneTotal + variantMumbaiTotal > 0
              }
            : {})
        };
      });
      handleSaveCatalog(nextCategories, nextProducts);
    } else {
      const hasVariants = cleanedVariants.length > 0;
      const initPune = hasVariants ? variantPuneTotal : puneInitStock;
      const initMumbai = hasVariants ? variantMumbaiTotal : mumbaiInitStock;
      const newProduct: CMSProduct = {
        id: `prod-${Date.now()}`,
        name: prodName,
        category: prodCategory,
        productType: prodType.trim(),
        sku: trimmedSku,
        price: prodPrice,
        ...(typeof parsedOfferPrice === 'number' ? { offerPrice: parsedOfferPrice } : {}),
        currency: 'INR',
        description: prodDesc || 'Handcrafted heirloom leather goods crafted from vegetable-tanned hides.',
        features: resolvedFeatures,
        image: cleanImages[0] || '',
        images: cleanImages,
        ...(cleanVideoUrl ? { videoUrl: cleanVideoUrl } : {}),
        ...(hasVariants ? { colorVariants: cleanedVariants } : {}),
        hsnCode: prodHsn,
        ...(typeof normalizedGstRate === 'number' ? { gstRate: normalizedGstRate } : {}),
        solutionEngine: prodSolutionEngine,
        inStock: initPune + initMumbai > 0,
        allowCustomization: prodAllowCustomization,
        allowBioCactus: prodAllowBioCactus,
        careKitIncluded: prodCareKitIncluded,
        warrantyOption: resolvedWarrantyOption,
        initialPuneStock: initPune,
        initialMumbaiStock: initMumbai
      };
      handleSaveCatalog(nextCategories, [...products, newProduct]);
    }

    setShowProductModal(false);
  };

  const openAddCategoryModal = () => {
    setEditingCategorySlug(null);
    setCatName('');
    setCatSlug('');
    setCatDesc('');
    setCatTypesText('Belts, Wallets');
    setShowCategoryModal(true);
  };

  const openEditCategoryModal = (cat: Category) => {
    setEditingCategorySlug(cat.slug);
    setCatName(cat.name);
    setCatSlug(cat.slug);
    setCatDesc(cat.description);
    setCatTypesText(cat.productTypes.join(', '));
    setShowCategoryModal(true);
  };

  const handleSaveCategorySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!catName.trim()) return;
    const sanitizedSlug = (catSlug || catName)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    if (!sanitizedSlug) return;

    const productTypes = catTypesText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const resolvedTypes = productTypes.length > 0 ? productTypes : ['Essentials'];

    if (editingCategorySlug) {
      if (
        sanitizedSlug !== editingCategorySlug &&
        categories.some((c) => c.slug === sanitizedSlug)
      ) {
        setFeedback({ type: 'error', message: `Category slug "${sanitizedSlug}" already exists.` });
        return;
      }

      const nextCategories = categories.map((c) =>
        c.slug === editingCategorySlug
          ? {
              ...c,
              id: sanitizedSlug,
              name: catName.trim(),
              slug: sanitizedSlug,
              description: catDesc.trim() || c.description,
              productTypes: resolvedTypes
            }
          : c
      );

      const nextProducts =
        sanitizedSlug === editingCategorySlug
          ? products
          : products.map((p) =>
              p.category === editingCategorySlug ? { ...p, category: sanitizedSlug } : p
            );

      handleSaveCatalog(nextCategories, nextProducts);
    } else {
      if (categories.some((c) => c.slug === sanitizedSlug)) {
        setFeedback({ type: 'error', message: `Category "${sanitizedSlug}" already exists.` });
        return;
      }
      const newCat: Category = {
        id: sanitizedSlug,
        name: catName.trim(),
        slug: sanitizedSlug,
        description: catDesc.trim() || `Handcrafted ${catName.trim()} leathercraft essentials.`,
        productTypes: resolvedTypes
      };
      handleSaveCatalog([...categories, newCat], products);
    }

    setShowCategoryModal(false);
    setEditingCategorySlug(null);
    setCatName('');
    setCatSlug('');
    setCatDesc('');
  };

  const openDeleteCategoryModal = (cat: Category) => {
    const otherCats = categories.filter((c) => c.slug !== cat.slug);
    setReassignCategorySlug(otherCats[0]?.slug || '');
    setConfirmDeleteCategory(cat);
  };

  const handleConfirmDeleteCategory = () => {
    if (!confirmDeleteCategory) return;
    const assignedProductsCount = products.filter((p) => p.category === confirmDeleteCategory.slug).length;
    const remainingCategories = categories.filter((c) => c.slug !== confirmDeleteCategory.slug);

    if (assignedProductsCount > 0 && remainingCategories.length === 0) {
      setFeedback({
        type: 'error',
        message: 'Cannot remove the only remaining collection category while products exist in it.'
      });
      setConfirmDeleteCategory(null);
      return;
    }

    const nextProducts =
      assignedProductsCount > 0 && reassignCategorySlug
        ? products.map((p) =>
            p.category === confirmDeleteCategory.slug ? { ...p, category: reassignCategorySlug } : p
          )
        : products;

    setConfirmDeleteCategory(null);
    handleSaveCatalog(remainingCategories, nextProducts);
  };

  const handleConfirmDeleteProduct = () => {
    if (!confirmDeleteProduct) return;
    const nextProducts = products.filter((p) => p.id !== confirmDeleteProduct.id);
    setConfirmDeleteProduct(null);
    handleSaveCatalog(categories, nextProducts);
  };

  const isPresetPrimaryImage = DEFAULT_IMAGES.some((img) => img.url === prodImages[0]);

  return (
    <div className="max-w-7xl mx-auto px-6 py-8 space-y-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-[#221C16]/10">
        <div>
          <span className="text-xs font-mono uppercase tracking-widest text-[#8B4513]">
            Content Management Layer
          </span>
          <h1 className="font-display text-3xl font-bold text-[#16120E] mt-1">
            Product Catalogue & Taxonomy CMS
          </h1>
          <p className="text-xs text-[#5C4D3E] mt-1">
            Add, edit, or delete categories, upload or link custom product photography, manage tax rates, and initialize Pune/Mumbai stock.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={exportingCatalogFormat !== null}
            onClick={() => handleExportCatalogue('xlsx')}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#221C16]/20 bg-white text-[#221C16] rounded hover:bg-[#FAF7F2] disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-[#8B4513]" />
            <span>{exportingCatalogFormat === 'xlsx' ? 'Exporting...' : 'Export (.xlsx)'}</span>
          </button>

          <button
            type="button"
            onClick={openBulkImportModal}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#8B4513]/30 bg-[#FAF7F2] text-[#8B4513] rounded hover:bg-[#F3ECE1]"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Bulk Import</span>
          </button>

          <button
            onClick={openAddCategoryModal}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-[#221C16]/20 text-[#221C16] rounded hover:bg-white"
          >
            <FolderPlus className="w-4 h-4 text-[#8B4513]" />
            <span>Add Category</span>
          </button>

          <button
            onClick={openAddProduct}
            className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22]"
          >
            <Plus className="w-4 h-4 text-[#C5A059]" />
            <span>Add New Product</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 border rounded-lg text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-900'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Categories Overview with Edit & Delete */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {categories.map((cat) => {
          const count = products.filter((p) => p.category === cat.slug).length;
          return (
            <div key={cat.id} className="p-4 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-2 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-display text-base font-bold text-[#16120E]">{cat.name}</div>
                  <div className="text-[10px] font-mono text-[#5C4D3E]">
                    slug: {cat.slug} · {count} piece(s)
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditCategoryModal(cat)}
                    className="p-1 text-[#5C4D3E] hover:text-[#16120E] rounded hover:bg-[#FAF7F2]"
                    title="Edit category"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openDeleteCategoryModal(cat)}
                    className="p-1 text-red-700 hover:text-red-900 rounded hover:bg-red-50"
                    title="Delete category"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <p className="text-[#5C4D3E] text-[11px]">{cat.description}</p>
              <div className="text-[11px] font-mono text-[#8B4513] pt-1">
                Types: {cat.productTypes.join(', ')}
              </div>
            </div>
          );
        })}
      </div>

      {/* Guide Card */}
      <div className="p-5 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-2 text-xs leading-relaxed">
        <h3 className="font-display text-base font-bold text-[#16120E] flex items-center gap-1.5">
          <HelpCircle className="w-4 h-4 text-[#8B4513]" />
          <span>Catalogue & Inventory Administration Guide</span>
        </h3>
        <p className="text-[#5C4D3E]">
          1. <strong>Categories & Types:</strong> Create, rename, or reorganize collections. Deleting a populated category safely reassigns its products so no SKU is orphaned.
        </p>
        <p className="text-[#5C4D3E]">
          2. <strong>Custom Photography & Attributes:</strong> Paste any external image URL or upload an image file directly, configure HSN/GST rates, monogram eligibility, and feature callouts.
        </p>
        <p className="text-[#5C4D3E]">
          3. <strong>Permanent Stock Control:</strong> Adjust live stock counts from ERP & Inventory. When combined stock across Pune Primary Hub and Mumbai Warehouse reaches 0, the piece deactivates on the storefront.
        </p>
      </div>

      {/* Product List */}
      <div className="bg-white rounded-xl border border-[#221C16]/10 shadow-sm overflow-hidden">
        <div className="p-4 bg-[#FAF7F2] border-b border-[#221C16]/10 font-bold text-xs text-[#16120E] flex items-center justify-between">
          <span>Catalogue Pieces ({products.length})</span>
          <span className="font-mono text-[11px] text-[#5C4D3E]">Syncs to Storefront & ERP Permanently</span>
        </div>

        <div className="divide-y divide-[#221C16]/5 text-xs">
          {products.map((p) => {
            const mediaCount = (p.images || []).filter(Boolean).length;
            const hasOffer = typeof p.offerPrice === 'number' && p.offerPrice > 0 && p.offerPrice < p.price;
            const discountPct = hasOffer ? Math.round(((p.price - p.offerPrice!) / p.price) * 100) : 0;
            return (
              <div key={p.id} className="p-4 flex items-center justify-between gap-4 hover:bg-[#FAF7F2]/50">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={p.images?.[0] || p.image || DEFAULT_IMAGES[0].url}
                    alt={p.name}
                    referrerPolicy="no-referrer"
                    className="w-12 h-12 object-cover rounded bg-[#FAF7F2] border shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-bold text-[#16120E] truncate">{p.name}</h4>
                      {hasOffer && discountPct > 0 && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#1B332A] text-[#FAF7F2]">
                          {discountPct}% OFF
                        </span>
                      )}
                      {p.videoUrl && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#EBE4D5] text-[#8B4513] inline-flex items-center gap-1">
                          <Film className="w-3 h-3" />
                          Video
                        </span>
                      )}
                      {p.inStock === false && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-red-100 text-red-900">
                          Out of Stock · Deactivated
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#5C4D3E] font-mono mt-0.5">
                      Category: <strong className="text-[#16120E]">{p.category}</strong> ({p.productType}) · SKU: {p.sku} · HSN: {p.hsnCode} · GST:{' '}
                      {typeof p.gstRate === 'number' ? `${Math.round(p.gstRate * 100)}%` : 'Store Default'} · {mediaCount}/4 img
                      {' · '}Debossing: {p.allowCustomization !== false ? 'On' : 'Off'}
                      {' · '}Bio-Cactus: {p.allowBioCactus !== false ? 'On' : 'Off'}
                      {typeof p.stockCount === 'number' && ` · On Hand: ${p.stockCount} pcs`}
                    </div>
                    {Array.isArray(p.colorVariants) && p.colorVariants.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] font-mono text-[#5C4D3E]">
                        <span className="text-[10px] uppercase tracking-wider text-[#8B4513]">
                          {p.colorVariants.length} Colours:
                        </span>
                        {p.colorVariants.map((v) => {
                          const vTotal = Math.max(0, Number(v.puneStock || 0)) + Math.max(0, Number(v.mumbaiStock || 0));
                          return (
                            <span
                              key={v.id || v.variantSku}
                              title={`${v.colorName} (${v.variantSku}) — Pune: ${v.puneStock}, Mumbai: ${v.mumbaiStock}`}
                              className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded bg-[#FAF7F2] border border-[#221C16]/10"
                            >
                              <span
                                className="w-2.5 h-2.5 rounded-full border border-[#221C16]/25 shrink-0"
                                style={{ backgroundColor: v.colorHex }}
                              />
                              <span className="text-[#16120E]">{v.colorName}</span>
                              <span className="tabular-nums text-[#5C4D3E]">({vTotal})</span>
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 font-mono">
                  <div className="text-right mr-2">
                    {hasOffer ? (
                      <>
                        <span className="font-bold text-sm text-[#1B332A] tabular-nums block">
                          ₹{p.offerPrice!.toLocaleString('en-IN')}
                        </span>
                        <span className="text-[11px] text-[#5C4D3E]/70 line-through tabular-nums block">
                          ₹{p.price.toLocaleString('en-IN')}
                        </span>
                      </>
                    ) : (
                      <span className="font-bold text-sm text-[#16120E] tabular-nums">
                        ₹{p.price.toLocaleString('en-IN')}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => openEditProduct(p)}
                    className="p-1.5 text-[#5C4D3E] hover:text-[#16120E] hover:bg-[#EBE4D5]/60 rounded transition-colors"
                    title="Edit product"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setConfirmDeleteProduct(p)}
                    className="p-1.5 text-red-700 hover:text-red-900 hover:bg-red-50 rounded transition-colors"
                    title="Remove from catalogue"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Modal: Add / Edit Category */}
      {showCategoryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border p-6 max-w-md w-full space-y-4 shadow-2xl">
            <h3 className="font-display text-xl font-bold text-[#16120E]">
              {editingCategorySlug ? 'Edit Collection Category' : 'Add Collection Category'}
            </h3>
            <form onSubmit={handleSaveCategorySubmit} className="space-y-3 text-xs">
              <div>
                <label className="block text-[#5C4D3E] mb-1">Category Name</label>
                <input
                  type="text"
                  required
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="e.g. Executive Desk"
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                />
              </div>
              {editingCategorySlug && (
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Category Slug</label>
                  <input
                    type="text"
                    required
                    value={catSlug}
                    onChange={(e) => setCatSlug(e.target.value)}
                    className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                  />
                </div>
              )}
              <div>
                <label className="block text-[#5C4D3E] mb-1">Product Types (comma separated)</label>
                <input
                  type="text"
                  required
                  value={catTypesText}
                  onChange={(e) => setCatTypesText(e.target.value)}
                  placeholder="e.g. Desk Mats, Folio Cases"
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                />
              </div>
              <div>
                <label className="block text-[#5C4D3E] mb-1">Description</label>
                <textarea
                  rows={2}
                  value={catDesc}
                  onChange={(e) => setCatDesc(e.target.value)}
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t">
                <button
                  type="button"
                  onClick={() => setShowCategoryModal(false)}
                  className="px-3 py-1.5 border rounded text-[#5C4D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-[#221C16] text-[#FAF7F2] font-semibold rounded hover:bg-[#342B22]"
                >
                  {editingCategorySlug ? 'Update Category' : 'Save Category'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Confirm Category Deletion */}
      {confirmDeleteCategory && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border border-[#221C16]/15 p-6 max-w-md w-full space-y-4 shadow-2xl text-xs">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-full bg-red-50 text-red-800 shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="space-y-1.5">
                <h3 className="font-display text-lg font-bold text-[#16120E]">
                  Delete Category "{confirmDeleteCategory.name}"?
                </h3>
                {(() => {
                  const linkedCount = products.filter((p) => p.category === confirmDeleteCategory.slug).length;
                  const otherCategories = categories.filter((c) => c.slug !== confirmDeleteCategory.slug);
                  if (linkedCount === 0) {
                    return (
                      <p className="text-[#5C4D3E]">
                        No catalogue pieces currently reference this category. It will be removed cleanly.
                      </p>
                    );
                  }
                  if (otherCategories.length === 0) {
                    return (
                      <p className="text-red-800 font-medium">
                        {linkedCount} product(s) belong to this category and no fallback category exists. Add another category before deleting this one.
                      </p>
                    );
                  }
                  return (
                    <div className="space-y-2">
                      <p className="text-[#5C4D3E]">
                        <strong>{linkedCount}</strong> product(s) belong to this category. Choose the destination category to reassign them to:
                      </p>
                      <select
                        value={reassignCategorySlug}
                        onChange={(e) => setReassignCategorySlug(e.target.value)}
                        className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                      >
                        {otherCategories.map((c) => (
                          <option key={c.slug} value={c.slug}>
                            {c.name} ({c.slug})
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })()}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#221C16]/10">
              <button
                type="button"
                onClick={() => setConfirmDeleteCategory(null)}
                className="px-3.5 py-1.5 border border-[#221C16]/20 rounded text-[#5C4D3E]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  products.some((p) => p.category === confirmDeleteCategory.slug) &&
                  categories.filter((c) => c.slug !== confirmDeleteCategory.slug).length === 0
                }
                onClick={handleConfirmDeleteCategory}
                className="px-4 py-1.5 bg-red-800 text-white font-semibold rounded hover:bg-red-900 disabled:opacity-50"
              >
                Delete Category
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Add / Edit Product */}
      {showProductModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border p-6 max-w-lg w-full space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto">
            <h3 className="font-display text-xl font-bold text-[#16120E]">
              {editingProductId ? 'Edit Leathercraft Piece' : 'Add New Leathercraft Piece'}
            </h3>

            {productModalError && (
              <div className="p-2.5 bg-red-50 border border-red-200 rounded text-xs text-red-900 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
                <span>{productModalError}</span>
              </div>
            )}

            <form onSubmit={handleSaveProductSubmit} noValidate className="space-y-3 text-xs">
              <div>
                <label
                  className={`block mb-1 font-medium ${
                    prodNameMissing ? 'text-red-700' : 'text-[#5C4D3E]'
                  }`}
                >
                  Product Name <span className="text-red-600">*</span>
                </label>
                <input
                  ref={prodNameInputRef}
                  type="text"
                  required
                  aria-invalid={prodNameMissing}
                  placeholder="e.g. The Sahyadri Travel Duffle"
                  value={prodName}
                  onChange={(e) => {
                    setProdName(e.target.value);
                    if (prodNameMissing && e.target.value.trim()) {
                      setProdNameMissing(false);
                      setProductModalError(null);
                    }
                  }}
                  className={`w-full px-3 py-1.5 border rounded transition-colors ${
                    prodNameMissing
                      ? 'border-red-500 bg-red-50/70 ring-2 ring-red-200 focus:outline-none focus:border-red-600'
                      : 'bg-[#FAF7F2]'
                  }`}
                />
                {prodNameMissing && (
                  <p className="mt-1 text-[11px] text-red-700 font-medium flex items-center gap-1">
                    <AlertCircle className="w-3 h-3 shrink-0" />
                    <span>Please enter a product title before saving.</span>
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Top-Level Category</label>
                  <select
                    value={prodCategory}
                    onChange={(e) => {
                      const nextCategory = e.target.value;
                      const prevCatObj = categories.find((c) => c.slug === prodCategory);
                      const nextCatObj = categories.find((c) => c.slug === nextCategory);
                      const wasPresetType =
                        !prodType.trim() ||
                        Boolean(prevCatObj?.productTypes?.some((t) => t.toLowerCase() === prodType.trim().toLowerCase()));
                      const nextType =
                        !editingProductId && wasPresetType && nextCatObj?.productTypes?.[0]
                          ? nextCatObj.productTypes[0]
                          : prodType;

                      setProdCategory(nextCategory);
                      if (nextType !== prodType) {
                        setProdType(nextType);
                      }
                      if (!editingProductId && !skuManuallyEdited) {
                        syncAutoSku(nextCategory, nextType, prodSku);
                      }
                    }}
                    className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.slug}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[#5C4D3E] mb-1">Product Type</label>
                  <input
                    type="text"
                    required
                    list="catalog-product-type-suggestions"
                    placeholder="e.g. Briefcases / Wallets"
                    value={prodType}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      setProdType(nextType);
                      if (!editingProductId && !skuManuallyEdited) {
                        syncAutoSku(prodCategory, nextType, prodSku);
                      }
                    }}
                    className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                  />
                  <datalist id="catalog-product-type-suggestions">
                    {(categories.find((c) => c.slug === prodCategory)?.productTypes || []).map((pt) => (
                      <option key={pt} value={pt} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="col-span-2 sm:col-span-1">
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <label className="text-[#5C4D3E]">SKU</label>
                    <button
                      type="button"
                      onClick={() => {
                        syncAutoSku(prodCategory, prodType, prodSku);
                        if (!editingProductId) {
                          setSkuManuallyEdited(false);
                        }
                      }}
                      title="Generate next sequential SKU from Category & Product Type"
                      className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#8B6B2E] hover:text-[#221C16] transition-colors"
                    >
                      <RefreshCw className="w-2.5 h-2.5" />
                      <span>{!editingProductId && !skuManuallyEdited ? 'Auto' : 'Auto-SKU'}</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    value={prodSku}
                    onChange={(e) => {
                      setProdSku(e.target.value);
                      setSkuManuallyEdited(true);
                    }}
                    className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                  />
                </div>
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Price / MRP (₹) *</label>
                  <input
                    type="number"
                    required
                    min={0}
                    step={50}
                    value={prodPrice}
                    onChange={(e) => setProdPrice(Math.max(0, parseInt(e.target.value || '0', 10)))}
                    className="w-full px-3 py-1.5 border rounded font-mono font-bold bg-[#FAF7F2]"
                  />
                </div>
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Offer Price (₹)</label>
                  <input
                    type="number"
                    min={0}
                    step={50}
                    placeholder="Optional"
                    value={prodOfferPrice}
                    onChange={(e) => setProdOfferPrice(e.target.value)}
                    className={`w-full px-3 py-1.5 border rounded font-mono font-bold bg-[#FAF7F2] ${
                      prodOfferPrice.trim() && Number(prodOfferPrice) > prodPrice ? 'border-red-500 text-red-800' : ''
                    }`}
                  />
                </div>
                <div>
                  <label className="block text-[#5C4D3E] mb-1">GST % (Blank = Default)</label>
                  <input
                    type="number"
                    min={0}
                    max={28}
                    placeholder="Default"
                    value={prodGstPercent}
                    onChange={(e) => setProdGstPercent(e.target.value)}
                    className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                  />
                </div>
              </div>

              {(() => {
                const trimmed = prodOfferPrice.trim();
                if (!trimmed) return null;
                const offerVal = Number(trimmed);
                if (!Number.isFinite(offerVal) || offerVal <= 0) return null;
                if (offerVal > prodPrice) {
                  return (
                    <div className="px-2.5 py-1.5 rounded bg-red-50 border border-red-200 text-[11px] text-red-800 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>Offer price (₹{offerVal.toLocaleString('en-IN')}) cannot exceed MRP price (₹{prodPrice.toLocaleString('en-IN')}).</span>
                    </div>
                  );
                }
                const pct = prodPrice > 0 ? Math.round(((prodPrice - offerVal) / prodPrice) * 100) : 0;
                return (
                  <div className="px-2.5 py-1.5 rounded bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900 font-mono">
                    Active Offer: ₹{offerVal.toLocaleString('en-IN')} ({pct}% savings off MRP ₹{prodPrice.toLocaleString('en-IN')})
                  </div>
                );
              })()}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[#5C4D3E] mb-1">HSN Code</label>
                  <input
                    type="text"
                    value={prodHsn}
                    onChange={(e) => setProdHsn(e.target.value)}
                    className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                  />
                </div>
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Solution Collection</label>
                  <select
                    value={prodSolutionEngine}
                    onChange={(e) => setProdSolutionEngine(e.target.value as SolutionEngine)}
                    className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                  >
                    <option value="EVERYDAY_CARRY">Everyday Carry</option>
                    <option value="TRANSIT_FOLIOS">Transit Folios</option>
                    <option value="LIFETIME_HEIRLOOM_CARE">Lifetime Heirloom Care</option>
                  </select>
                </div>
              </div>

              {prodColorVariants.length > 0 ? (
                <div className="p-3 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                  <span className="text-[#5C4D3E] font-sans font-semibold">
                    Combined Stock Derived From Colour Variants
                  </span>
                  <div className="flex items-center gap-3 tabular-nums text-[#16120E]">
                    <span>
                      Pune Hub:{' '}
                      <strong>
                        {prodColorVariants.reduce((s, v) => s + Math.max(0, Math.floor(Number(v.puneStock) || 0)), 0)} pcs
                      </strong>
                    </span>
                    <span>
                      Mumbai:{' '}
                      <strong>
                        {prodColorVariants.reduce((s, v) => s + Math.max(0, Math.floor(Number(v.mumbaiStock) || 0)), 0)} pcs
                      </strong>
                    </span>
                    <span className="text-[#8B4513] font-bold">
                      Total:{' '}
                      {prodColorVariants.reduce(
                        (s, v) =>
                          s + Math.max(0, Math.floor(Number(v.puneStock) || 0)) + Math.max(0, Math.floor(Number(v.mumbaiStock) || 0)),
                        0
                      )}{' '}
                      pcs
                    </span>
                  </div>
                </div>
              ) : (
                !editingProductId && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[#5C4D3E] mb-1">Initial Pune Hub Stock</label>
                      <input
                        type="number"
                        min={0}
                        value={puneInitStock}
                        onChange={(e) => setPuneInitStock(Math.max(0, parseInt(e.target.value || '0', 10)))}
                        className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                      />
                    </div>
                    <div>
                      <label className="block text-[#5C4D3E] mb-1">Initial Mumbai Stock</label>
                      <input
                        type="number"
                        min={0}
                        value={mumbaiInitStock}
                        onChange={(e) => setMumbaiInitStock(Math.max(0, parseInt(e.target.value || '0', 10)))}
                        className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                      />
                    </div>
                  </div>
                )
              )}

              {/* Colour Variants & Per-Hub Warehouse Stock */}
              <div className="space-y-3 p-3.5 bg-[#FAF7F2] rounded-lg border border-[#221C16]/10">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <label className="text-[#5C4D3E] font-semibold flex items-center gap-1.5">
                      <Palette className="w-3.5 h-3.5 text-[#8B4513]" />
                      <span>Colour Variants &amp; Per-Hub Stock ({prodColorVariants.length})</span>
                    </label>
                    <p className="text-[10px] text-[#5C4D3E] mt-0.5">
                      Optional leather dye variants with independent Pune Hub &amp; Mumbai Warehouse stock counts and variant SKUs.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const usedNames = new Set(prodColorVariants.map((v) => v.colorName.toLowerCase()));
                      const nextPreset =
                        COLOUR_PRESETS.find((pr) => !usedNames.has(pr.colorName.toLowerCase())) ||
                        COLOUR_PRESETS[prodColorVariants.length % COLOUR_PRESETS.length];
                      const idx = prodColorVariants.length;
                      const baseSku = (prodSku.trim() || 'BVL-SKU').toUpperCase();
                      let candidateSku = `${baseSku}-${nextPreset.code}`;
                      const existingVarSkus = new Set(prodColorVariants.map((v) => v.variantSku.toUpperCase()));
                      if (existingVarSkus.has(candidateSku)) {
                        candidateSku = `${baseSku}-${nextPreset.code}${idx + 1}`;
                      }
                      setProdColorVariants((prev) => [
                        ...prev,
                        {
                          id: `var_${Date.now()}_${idx + 1}`,
                          variantSku: candidateSku,
                          colorName: prev.some((v) => v.colorName.toLowerCase() === nextPreset.colorName.toLowerCase())
                            ? `${nextPreset.colorName} ${idx + 1}`
                            : nextPreset.colorName,
                          colorHex: nextPreset.colorHex,
                          imageUrl: '',
                          images: ['', '', '', ''],
                          videoUrl: '',
                          puneStock: prev.length === 0 ? 10 : 5,
                          mumbaiStock: prev.length === 0 ? 10 : 5,
                          isDefault: prev.length === 0
                        }
                      ]);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#C5A059]" />
                    <span>Add Colour</span>
                  </button>
                </div>

                {prodColorVariants.length === 0 ? (
                  <div className="text-[11px] text-[#5C4D3E] bg-white px-3 py-2 rounded border border-dashed border-[#221C16]/15">
                    No colour variants defined — using single flat SKU stock tracking.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {prodColorVariants.map((variant, vIdx) => {
                      const variantImages = toFourVariantImages(variant);
                      const variantVideoSlotKey = `variant:${vIdx}:video`;
                      const isUploadingVariantVideo = uploadingSlot === variantVideoSlotKey;
                      const variantVideoSuccess = slotSuccessBadges[variantVideoSlotKey];
                      const cleanProductGallery = prodImages.map((u) => u.trim()).filter(Boolean);

                      return (
                        <div
                          key={variant.id || vIdx}
                          className="p-2.5 bg-white rounded border border-[#221C16]/15 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span
                                className="w-4 h-4 rounded-full border border-[#221C16]/25 shrink-0"
                                style={{ backgroundColor: variant.colorHex || '#8B4513' }}
                              />
                              <span className="font-semibold text-[#16120E]">
                                {variant.colorName || `Colour #${vIdx + 1}`}
                              </span>
                              <label className="inline-flex items-center gap-1 text-[10px] font-mono text-[#5C4D3E] cursor-pointer ml-2">
                                <input
                                  type="radio"
                                  name="default-colour-variant"
                                  checked={Boolean(variant.isDefault)}
                                  onChange={() =>
                                    setProdColorVariants((prev) =>
                                      prev.map((item, idx) => ({
                                        ...item,
                                        isDefault: idx === vIdx
                                      }))
                                    )
                                  }
                                />
                                <span>Default</span>
                              </label>
                            </div>

                            <button
                              type="button"
                              onClick={() =>
                                setProdColorVariants((prev) => {
                                  const filtered = prev.filter((_, idx) => idx !== vIdx);
                                  if (filtered.length > 0 && !filtered.some((f) => f.isDefault)) {
                                    filtered[0] = { ...filtered[0], isDefault: true };
                                  }
                                  return filtered;
                                })
                              }
                              className="p-1 text-red-700 hover:text-red-900 hover:bg-red-50 rounded"
                              title="Remove colour variant"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <div>
                              <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Colour Name *</label>
                              <input
                                type="text"
                                value={variant.colorName}
                                placeholder="e.g. Cognac Tan"
                                onChange={(e) => {
                                  const nextName = e.target.value;
                                  setProdColorVariants((prev) =>
                                    prev.map((item, idx) => (idx === vIdx ? { ...item, colorName: nextName } : item))
                                  );
                                }}
                                className="w-full px-2 py-1 border rounded bg-[#FAF7F2] text-[11px]"
                              />
                            </div>

                            <div>
                              <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Variant SKU *</label>
                              <input
                                type="text"
                                value={variant.variantSku}
                                placeholder={`${prodSku || 'BVL'}-COG`}
                                onChange={(e) => {
                                  const nextSku = e.target.value.toUpperCase();
                                  setProdColorVariants((prev) =>
                                    prev.map((item, idx) => (idx === vIdx ? { ...item, variantSku: nextSku } : item))
                                  );
                                }}
                                className="w-full px-2 py-1 border rounded font-mono bg-[#FAF7F2] text-[11px]"
                              />
                            </div>

                            <div>
                              <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Hex Swatch</label>
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="color"
                                  value={/^#[0-9A-Fa-f]{6}$/.test(variant.colorHex) ? variant.colorHex : '#8B4513'}
                                  onChange={(e) => {
                                    const hex = e.target.value.toUpperCase();
                                    setProdColorVariants((prev) =>
                                      prev.map((item, idx) => (idx === vIdx ? { ...item, colorHex: hex } : item))
                                    );
                                  }}
                                  className="w-8 h-7 p-0.5 border rounded bg-[#FAF7F2] cursor-pointer shrink-0"
                                />
                                <input
                                  type="text"
                                  value={variant.colorHex}
                                  maxLength={7}
                                  onChange={(e) => {
                                    const hex = e.target.value.toUpperCase();
                                    setProdColorVariants((prev) =>
                                      prev.map((item, idx) => (idx === vIdx ? { ...item, colorHex: hex } : item))
                                    );
                                  }}
                                  className="w-full px-2 py-1 border rounded font-mono bg-[#FAF7F2] text-[11px]"
                                />
                              </div>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2 items-end">
                            <div>
                              <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Pune Hub Stock</label>
                              <input
                                type="number"
                                min={0}
                                value={variant.puneStock}
                                onChange={(e) => {
                                  const qty = Math.max(0, parseInt(e.target.value || '0', 10) || 0);
                                  setProdColorVariants((prev) =>
                                    prev.map((item, idx) => (idx === vIdx ? { ...item, puneStock: qty } : item))
                                  );
                                }}
                                className="w-full px-2 py-1 border rounded font-mono tabular-nums bg-[#FAF7F2] text-[11px]"
                              />
                            </div>

                            <div>
                              <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Mumbai Stock</label>
                              <input
                                type="number"
                                min={0}
                                value={variant.mumbaiStock}
                                onChange={(e) => {
                                  const qty = Math.max(0, parseInt(e.target.value || '0', 10) || 0);
                                  setProdColorVariants((prev) =>
                                    prev.map((item, idx) => (idx === vIdx ? { ...item, mumbaiStock: qty } : item))
                                  );
                                }}
                                className="w-full px-2 py-1 border rounded font-mono tabular-nums bg-[#FAF7F2] text-[11px]"
                              />
                            </div>
                          </div>

                          {/* Per-Colour 4-Image Gallery */}
                          <div className="pt-2 border-t border-[#221C16]/10 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5C4D3E] flex items-center gap-1">
                                <ImageIcon className="w-3 h-3 text-[#8B4513]" />
                                <span>Colour Images (Up to 4 · Slot 1 = Card Photo)</span>
                              </span>
                              <span className="text-[10px] font-mono text-[#5C4D3E]">
                                {variantImages.filter((u) => u.trim()).length}/4 set
                              </span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {variantImages.map((imgUrl, imgIdx) => {
                                const imgSlotKey = `variant:${vIdx}:img:${imgIdx}`;
                                const isUploadingImg = uploadingSlot === imgSlotKey;
                                const imgSuccessText = slotSuccessBadges[imgSlotKey];
                                return (
                                  <div
                                    key={imgSlotKey}
                                    className="p-1.5 rounded border border-[#221C16]/10 bg-[#FAF7F2]/60 space-y-1"
                                  >
                                    <div className="flex items-center gap-1.5">
                                      <div className="w-8 h-8 rounded border border-[#221C16]/15 bg-white overflow-hidden shrink-0 flex items-center justify-center">
                                        {imgUrl.trim() ? (
                                          <img
                                            src={imgUrl}
                                            alt={`${variant.colorName} #${imgIdx + 1}`}
                                            className="w-full h-full object-cover"
                                          />
                                        ) : (
                                          <span className="text-[9px] font-mono text-[#5C4D3E]/70">#{imgIdx + 1}</span>
                                        )}
                                      </div>

                                      <input
                                        type="text"
                                        value={imgUrl}
                                        placeholder={imgIdx === 0 ? 'Primary colour photo URL' : `Angle ${imgIdx + 1} URL`}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          setProdColorVariants((prev) =>
                                            prev.map((item, idx) => {
                                              if (idx !== vIdx) return item;
                                              const nextSlots = toFourVariantImages(item);
                                              nextSlots[imgIdx] = val;
                                              const firstNonEmpty = nextSlots.find((u) => u.trim()) || '';
                                              return { ...item, images: nextSlots, imageUrl: firstNonEmpty };
                                            })
                                          );
                                        }}
                                        className="flex-1 min-w-0 px-2 py-1 border rounded font-mono text-[10px] bg-white"
                                      />

                                      {cleanProductGallery.length > 0 && (
                                        <select
                                          value={cleanProductGallery.includes(imgUrl) ? imgUrl : ''}
                                          onChange={(e) => {
                                            const picked = e.target.value;
                                            if (!picked) return;
                                            setProdColorVariants((prev) =>
                                              prev.map((item, idx) => {
                                                if (idx !== vIdx) return item;
                                                const nextSlots = toFourVariantImages(item);
                                                nextSlots[imgIdx] = picked;
                                                const firstNonEmpty = nextSlots.find((u) => u.trim()) || '';
                                                return { ...item, images: nextSlots, imageUrl: firstNonEmpty };
                                              })
                                            );
                                          }}
                                          className="px-1 py-1 border rounded bg-white text-[10px]"
                                          title="Pick from main product gallery"
                                        >
                                          <option value="">Pick</option>
                                          {cleanProductGallery.map((gUrl, gIdx) => (
                                            <option key={`${gIdx}_${gUrl}`} value={gUrl}>
                                              Img {gIdx + 1}
                                            </option>
                                          ))}
                                        </select>
                                      )}

                                      <label
                                        className="inline-flex items-center justify-center px-1.5 py-1 border border-[#221C16]/20 rounded bg-white cursor-pointer hover:bg-[#EBE4D5]/50 shrink-0"
                                        title={`Upload ${variant.colorName} image #${imgIdx + 1}`}
                                      >
                                        {isUploadingImg ? (
                                          <Loader2 className="w-3 h-3 text-[#8B4513] animate-spin" />
                                        ) : (
                                          <Upload className="w-3 h-3 text-[#8B4513]" />
                                        )}
                                        <input
                                          type="file"
                                          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                                          disabled={uploadingSlot !== null}
                                          onChange={(e) => {
                                            const f = e.target.files?.[0];
                                            e.target.value = '';
                                            if (f) uploadMediaToServer(f, 'image', imgSlotKey);
                                          }}
                                          className="hidden"
                                        />
                                      </label>

                                      {imgUrl.trim() && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setProdColorVariants((prev) =>
                                              prev.map((item, idx) => {
                                                if (idx !== vIdx) return item;
                                                const nextSlots = toFourVariantImages(item);
                                                nextSlots[imgIdx] = '';
                                                const firstNonEmpty = nextSlots.find((u) => u.trim()) || '';
                                                return { ...item, images: nextSlots, imageUrl: firstNonEmpty };
                                              })
                                            )
                                          }
                                          className="p-1 text-[#5C4D3E] hover:text-red-700"
                                          title="Clear image slot"
                                        >
                                          <X className="w-3 h-3" />
                                        </button>
                                      )}
                                    </div>
                                    {imgSuccessText && (
                                      <div className="text-[10px] font-mono text-emerald-800 px-1">
                                        {imgSuccessText}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>

                          {/* Per-Colour Showcase Video (Optional) */}
                          <div className="pt-2 border-t border-[#221C16]/10 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5C4D3E] flex items-center gap-1">
                                <Film className="w-3 h-3 text-[#8B4513]" />
                                <span>Colour Video URL (Optional · MP4/WEBM or YouTube)</span>
                              </span>
                              <span className="text-[10px] text-[#5C4D3E]">
                                Falls back to product video if blank
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={variant.videoUrl || ''}
                                placeholder="Paste YouTube link, MP4 URL, or upload MP4/WEBM"
                                onChange={(e) => {
                                  const vUrl = e.target.value;
                                  setProdColorVariants((prev) =>
                                    prev.map((item, idx) => (idx === vIdx ? { ...item, videoUrl: vUrl } : item))
                                  );
                                }}
                                className="flex-1 min-w-0 px-2 py-1 border rounded font-mono text-[11px] bg-[#FAF7F2]"
                              />
                              <label
                                className="inline-flex items-center gap-1 px-2 py-1 border border-[#221C16]/20 rounded bg-[#FAF7F2] cursor-pointer hover:bg-[#EBE4D5]/50 text-[10px] font-semibold shrink-0"
                                title={`Upload video for ${variant.colorName}`}
                              >
                                {isUploadingVariantVideo ? (
                                  <Loader2 className="w-3 h-3 text-[#8B4513] animate-spin" />
                                ) : (
                                  <Upload className="w-3 h-3 text-[#8B4513]" />
                                )}
                                <span>Video</span>
                                <input
                                  type="file"
                                  accept=".mp4,.webm,video/mp4,video/webm"
                                  disabled={uploadingSlot !== null}
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    e.target.value = '';
                                    if (f) uploadMediaToServer(f, 'video', variantVideoSlotKey);
                                  }}
                                  className="hidden"
                                />
                              </label>
                              {variant.videoUrl?.trim() && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setProdColorVariants((prev) =>
                                      prev.map((item, idx) => (idx === vIdx ? { ...item, videoUrl: '' } : item))
                                    )
                                  }
                                  className="p-1 text-[#5C4D3E] hover:text-red-700"
                                  title="Clear colour video"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                            {variantVideoSuccess && (
                              <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono text-emerald-800">
                                <span>{variantVideoSuccess}</span>
                              </div>
                            )}
                            {variant.videoUrl?.trim() && (() => {
                              const resolvedVarVid = resolveVideoEmbed(variant.videoUrl, { autoplay: false });
                              if (resolvedVarVid.kind === 'youtube' || resolvedVarVid.kind === 'vimeo') {
                                return (
                                  <iframe
                                    key={resolvedVarVid.src}
                                    src={resolvedVarVid.src}
                                    title={`${variant.colorName} video preview`}
                                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                                    allowFullScreen
                                    referrerPolicy="strict-origin-when-cross-origin"
                                    className="w-full h-32 rounded border bg-[#16120E]"
                                  />
                                );
                              }
                              if (resolvedVarVid.kind === 'direct') {
                                return (
                                  <video
                                    key={resolvedVarVid.src}
                                    src={resolvedVarVid.src}
                                    controls
                                    muted
                                    playsInline
                                    className="w-full max-h-32 rounded border bg-[#16120E] object-contain"
                                  />
                                );
                              }
                              return (
                                <div className="text-[10px] font-mono text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                                  Enter a valid YouTube link or direct MP4/WebM video URL.
                                </div>
                              );
                            })()}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Product Multi-Media: Up to 4 Images + 1 Video uploaded to /assets/images/ */}
              <div className="space-y-3 p-3.5 bg-[#FAF7F2] rounded-lg border border-[#221C16]/10">
                <div className="flex items-center justify-between">
                  <label className="text-[#5C4D3E] font-semibold flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5 text-[#8B4513]" />
                    <span>Product Photography (Up to 4 Images) & 1 Video</span>
                  </label>
                  <span className="text-[10px] font-mono text-[#5C4D3E]">
                    Auto-WebP (≤1600px) · /assets/images/
                  </span>
                </div>

                {uploadError && (
                  <div className="p-2 rounded border text-[11px] flex items-center justify-between gap-2 bg-red-50 border-red-200 text-red-900">
                    <span className="truncate font-mono">{uploadError}</span>
                    <button type="button" onClick={() => setUploadError(null)} className="shrink-0 opacity-70 hover:opacity-100">
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}

                {/* Image Slot 1 Preset Quick-Pick */}
                <div>
                  <select
                    value={isPresetPrimaryImage ? prodImages[0] : 'CUSTOM'}
                    onChange={(e) => {
                      if (e.target.value !== 'CUSTOM') {
                        setProdImages((prev) => [e.target.value, prev[1], prev[2], prev[3]]);
                      }
                    }}
                    className="w-full px-2.5 py-1 border rounded bg-white text-[11px]"
                  >
                    {DEFAULT_IMAGES.map((img) => (
                      <option key={img.url} value={img.url}>
                        Primary Preset: {img.label}
                      </option>
                    ))}
                    {!isPresetPrimaryImage && <option value="CUSTOM">Primary Image: Custom URL / Upload</option>}
                  </select>
                </div>

                {/* 4 Image Slots */}
                <div className="space-y-2">
                  {[0, 1, 2, 3].map((slotIdx) => {
                    const url = prodImages[slotIdx] || '';
                    const isUploadingThis = uploadingSlot === slotIdx;
                    const slotSuccessText = slotSuccessBadges[slotIdx];
                    return (
                      <div key={slotIdx} className="bg-white p-2 rounded border border-[#221C16]/10 space-y-1.5">
                        <div className="flex items-center gap-2">
                        {url ? (
                          <img
                            src={url}
                            alt={`Slot ${slotIdx + 1}`}
                            referrerPolicy="no-referrer"
                            className="w-10 h-10 object-cover rounded border bg-[#FAF7F2] shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded border border-dashed border-[#221C16]/20 bg-[#FAF7F2] flex items-center justify-center text-[10px] font-mono text-[#5C4D3E]/60 shrink-0">
                            {slotIdx + 1}
                          </div>
                        )}

                        <div className="flex-1 min-w-0">
                          <div className="text-[10px] font-mono text-[#5C4D3E] mb-0.5">
                            {slotIdx === 0 ? 'Image 1 (Primary)' : `Image ${slotIdx + 1} (Gallery)`}
                          </div>
                          <input
                            type="text"
                            value={url}
                            onChange={(e) => {
                              const val = e.target.value;
                              setProdImages((prev) => {
                                const next = [...prev] as [string, string, string, string];
                                next[slotIdx] = val;
                                return next;
                              });
                            }}
                            placeholder={slotIdx === 0 ? '/assets/images/... or https://...' : 'Optional gallery image URL or upload'}
                            className="w-full px-2 py-1 border rounded font-mono text-[11px] bg-[#FAF7F2]"
                          />
                        </div>

                        <label className="inline-flex items-center gap-1 px-2 py-1.5 border border-[#221C16]/20 rounded bg-[#FAF7F2] cursor-pointer hover:bg-[#EBE4D5]/50 text-[10px] font-semibold shrink-0">
                          {isUploadingThis ? (
                            <>
                              <Loader2 className="w-3 h-3 text-[#8B4513] animate-spin" />
                              <span>{uploadStage === 'converting' ? 'Optimizing' : 'Uploading'}</span>
                            </>
                          ) : (
                            <>
                              <Upload className="w-3 h-3 text-[#8B4513]" />
                              <span>Upload Image</span>
                            </>
                          )}
                          <input
                            type="file"
                            accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                            disabled={uploadingSlot !== null}
                            onChange={(e) => handleImageSlotUpload(slotIdx, e)}
                            className="hidden"
                          />
                        </label>

                        {url && (
                          <button
                            type="button"
                            onClick={() =>
                              setProdImages((prev) => {
                                const next = [...prev] as [string, string, string, string];
                                next[slotIdx] = '';
                                return next;
                              })
                            }
                            className="p-1 text-[#5C4D3E] hover:text-red-700 shrink-0"
                            title="Clear slot"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                        </div>
                        {slotSuccessText && (
                          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono text-emerald-800">
                            <span>{slotSuccessText}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* 1 Showcase Video Slot */}
                <div className="pt-2 border-t border-[#221C16]/10 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[#5C4D3E] flex items-center gap-1.5">
                      <Film className="w-3.5 h-3.5 text-[#8B4513]" />
                      <span>Product Showcase Video (Optional · YouTube Link or MP4 / WebM ≤ 50MB)</span>
                    </span>
                  </div>

                  <div className="flex items-center gap-2 bg-white p-2 rounded border border-[#221C16]/10">
                    <input
                      type="text"
                      value={prodVideoUrl}
                      onChange={(e) => setProdVideoUrl(e.target.value)}
                      placeholder="https://www.youtube.com/watch?v=... or /assets/images/showcase.mp4"
                      className="flex-1 px-2 py-1 border rounded font-mono text-[11px] bg-[#FAF7F2]"
                    />

                    <label className="inline-flex items-center gap-1 px-2 py-1.5 border border-[#221C16]/20 rounded bg-[#FAF7F2] cursor-pointer hover:bg-[#EBE4D5]/50 text-[10px] font-semibold shrink-0">
                      {uploadingSlot === 'video' ? (
                        <>
                          <Loader2 className="w-3 h-3 text-[#8B4513] animate-spin" />
                          <span>Uploading</span>
                        </>
                      ) : (
                        <>
                          <Upload className="w-3 h-3 text-[#8B4513]" />
                          <span>Upload Video</span>
                        </>
                      )}
                      <input
                        type="file"
                        accept=".mp4,.webm,video/mp4,video/webm"
                        disabled={uploadingSlot !== null}
                        onChange={handleVideoFileUpload}
                        className="hidden"
                      />
                    </label>

                    {prodVideoUrl && (
                      <button
                        type="button"
                        onClick={() => setProdVideoUrl('')}
                        className="p-1 text-[#5C4D3E] hover:text-red-700 shrink-0"
                        title="Remove video"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {slotSuccessBadges.video && (
                    <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono text-emerald-800">
                      <span>{slotSuccessBadges.video}</span>
                    </div>
                  )}

                  {prodVideoUrl.trim() && (() => {
                    const resolvedProdVid = resolveVideoEmbed(prodVideoUrl, { autoplay: false });
                    if (resolvedProdVid.kind === 'youtube' || resolvedProdVid.kind === 'vimeo') {
                      return (
                        <iframe
                          key={resolvedProdVid.src}
                          src={resolvedProdVid.src}
                          title="Product showcase video preview"
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                          allowFullScreen
                          referrerPolicy="strict-origin-when-cross-origin"
                          className="w-full h-44 rounded border bg-[#16120E]"
                        />
                      );
                    }
                    if (resolvedProdVid.kind === 'direct') {
                      return (
                        <video
                          key={resolvedProdVid.src}
                          src={resolvedProdVid.src}
                          controls
                          muted
                          playsInline
                          className="w-full max-h-36 rounded border bg-[#16120E] object-contain"
                        />
                      );
                    }
                    return (
                      <div className="text-[10px] font-mono text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                        Enter a valid YouTube link or direct MP4/WebM video URL.
                      </div>
                    );
                  })()}
                </div>
              </div>

              <div>
                <label className="block text-[#5C4D3E] mb-1">Description</label>
                <textarea
                  rows={2}
                  value={prodDesc}
                  onChange={(e) => setProdDesc(e.target.value)}
                  placeholder="Artisan description and leather tanning details..."
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                />
              </div>

              <div>
                <label className="block text-[#5C4D3E] mb-1">Key Features (one per line)</label>
                <textarea
                  rows={3}
                  value={prodFeaturesText}
                  onChange={(e) => setProdFeaturesText(e.target.value)}
                  placeholder="Full-grain steerhide&#10;Hand-burnished beeswax edges"
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                />
              </div>

              <div className="p-3 bg-[#FAF7F2] rounded-lg border border-[#221C16]/10 space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#5C4D3E]">
                  Material &amp; Personalization Options
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prodAllowCustomization}
                      onChange={(e) => setProdAllowCustomization(e.target.checked)}
                    />
                    <span>Enable Live Debossing &amp; Hot Stamping</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prodAllowBioCactus}
                      onChange={(e) => setProdAllowBioCactus(e.target.checked)}
                    />
                    <span>Enable Bio-Cactus Leather Option</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={prodCareKitIncluded}
                      onChange={(e) => setProdCareKitIncluded(e.target.checked)}
                    />
                    <span>Includes Beeswax Care Kit</span>
                  </label>
                </div>

                <div className="pt-2 border-t border-[#221C16]/10 space-y-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#5C4D3E]">
                    Warranty Registration Option
                  </label>
                  <select
                    value={prodWarrantyPreset}
                    onChange={(e) => setProdWarrantyPreset(e.target.value)}
                    className="w-full px-3 py-1.5 border rounded bg-white text-xs text-[#16120E]"
                  >
                    {WARRANTY_OPTION_PRESETS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                    <option value="__CUSTOM__">Custom Warranty</option>
                  </select>
                  {prodWarrantyPreset === '__CUSTOM__' && (
                    <input
                      type="text"
                      maxLength={200}
                      value={prodCustomWarranty}
                      onChange={(e) => setProdCustomWarranty(e.target.value)}
                      placeholder="e.g., 3-Year Bespoke Leather & Stitch Warranty"
                      className="w-full px-3 py-1.5 border rounded bg-white text-xs text-[#16120E]"
                    />
                  )}
                  <p className="text-[10px] text-[#5C4D3E]">
                    Printed directly on GST Tax Invoices with a unique registration ID (WRN-Order-Item) and auto-enrolled in the patron&apos;s My Atelier warranties.
                  </p>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t">
                <button
                  type="button"
                  onClick={() => setShowProductModal(false)}
                  className="px-3 py-1.5 border rounded text-[#5C4D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-[#221C16] text-[#FAF7F2] font-semibold rounded hover:bg-[#342B22]"
                >
                  {editingProductId ? 'Update Piece' : 'Save Piece to Catalog'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Confirm Product Removal */}
      {confirmDeleteProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border border-[#221C16]/15 p-6 max-w-sm w-full space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-full bg-red-50 text-red-800 shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="font-display text-lg font-bold text-[#16120E]">
                  Remove Catalogue Piece?
                </h3>
                <p className="text-xs text-[#5C4D3E] leading-relaxed">
                  Are you sure you want to remove <strong className="text-[#16120E]">{confirmDeleteProduct.name}</strong> (<span className="font-mono">{confirmDeleteProduct.sku}</span>) from the catalogue? Its matching inventory slot will also be removed.
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#221C16]/10 text-xs">
              <button
                type="button"
                onClick={() => setConfirmDeleteProduct(null)}
                className="px-3.5 py-1.5 border border-[#221C16]/20 rounded text-[#5C4D3E] hover:bg-[#FAF7F2]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteProduct}
                className="px-4 py-1.5 bg-red-800 text-white font-semibold rounded hover:bg-red-900"
              >
                Remove Piece
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Bulk Catalogue Excel / CSV Import */}
      {showBulkImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border border-[#221C16]/15 p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto space-y-5 shadow-2xl text-xs">
            <div className="flex items-start justify-between gap-3 border-b border-[#221C16]/10 pb-3">
              <div>
                <div className="text-[10px] font-mono uppercase tracking-widest text-[#8B4513]">
                  Bulk Catalogue &amp; Inventory Sync
                </div>
                <h3 className="font-display text-xl font-bold text-[#16120E] mt-0.5">
                  Import Price, Tax, Warranty &amp; Stock Updates
                </h3>
                <p className="text-[#5C4D3E] mt-1">
                  Export your current catalogue first, update MRP, Offer Price, HSN, GST %, Warranty, or Pune/Mumbai stock in Excel, then upload to preview and apply in one step.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBulkImportModal(false)}
                className="p-1 text-[#5C4D3E] hover:text-[#16120E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10">
              <span className="text-[11px] font-medium text-[#5C4D3E] mr-auto">
                Step 1: Download current catalogue sheet as your editing template
              </span>
              <button
                type="button"
                disabled={exportingCatalogFormat !== null}
                onClick={() => handleExportCatalogue('xlsx')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white border border-[#221C16]/20 rounded text-[11px] font-semibold text-[#16120E] hover:bg-[#F3ECE1]"
              >
                <Download className="w-3.5 h-3.5 text-[#8B4513]" />
                <span>Download .xlsx</span>
              </button>
              <button
                type="button"
                disabled={exportingCatalogFormat !== null}
                onClick={() => handleExportCatalogue('csv')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white border border-[#221C16]/20 rounded text-[11px] font-semibold text-[#16120E] hover:bg-[#F3ECE1]"
              >
                <Download className="w-3.5 h-3.5 text-[#5C4D3E]" />
                <span>Download .csv</span>
              </button>
            </div>

            <div className="space-y-2">
              <label className="block font-semibold text-[#16120E]">
                Step 2: Upload Edited Spreadsheet (.xlsx, .xls, or .csv)
              </label>
              <div className="flex items-center gap-3">
                <input
                  ref={bulkFileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleBulkFileSelected}
                  disabled={bulkImportBusy}
                  className="block w-full text-xs text-[#5C4D3E] file:mr-3 file:py-1.5 file:px-3 file:rounded file:border file:border-[#221C16]/20 file:text-xs file:font-semibold file:bg-[#221C16] file:text-[#FAF7F2] hover:file:bg-[#342B22]"
                />
                {bulkImportBusy && <Loader2 className="w-4 h-4 animate-spin text-[#8B4513] shrink-0" />}
              </div>
              {bulkImportFilename && (
                <div className="text-[11px] font-mono text-[#5C4D3E]">
                  Loaded: <span className="font-semibold text-[#16120E]">{bulkImportFilename}</span>
                </div>
              )}
            </div>

            {bulkImportError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-900 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{bulkImportError}</span>
              </div>
            )}

            {bulkImportPreview && (
              <div className="space-y-4 border-t border-[#221C16]/10 pt-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
                  <div className="p-2.5 rounded bg-[#FAF7F2] border border-[#221C16]/10">
                    <div className="text-[10px] uppercase text-[#5C4D3E]">Rows Scanned</div>
                    <div className="text-base font-bold text-[#16120E]">{bulkImportPreview.totalRowsRead}</div>
                  </div>
                  <div className="p-2.5 rounded bg-emerald-50 border border-emerald-200">
                    <div className="text-[10px] uppercase text-emerald-800">Products / Variants</div>
                    <div className="text-base font-bold text-emerald-950">
                      {bulkImportPreview.productsUpdated} / {bulkImportPreview.variantsUpdated + bulkImportPreview.variantsAdded}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-amber-50 border border-amber-200">
                    <div className="text-[10px] uppercase text-amber-800">Price / Stock Edits</div>
                    <div className="text-base font-bold text-amber-950">
                      {bulkImportPreview.priceUpdates} / {bulkImportPreview.stockUpdates}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-red-50 border border-red-200">
                    <div className="text-[10px] uppercase text-red-800">Skipped / Errors</div>
                    <div className="text-base font-bold text-red-950">{bulkImportPreview.skippedRows}</div>
                  </div>
                </div>

                {bulkImportPreview.changes.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-[#16120E]">
                      Detected Changes ({bulkImportPreview.changes.length} item{bulkImportPreview.changes.length === 1 ? '' : 's'})
                    </div>
                    <div className="max-h-48 overflow-y-auto border border-[#221C16]/10 rounded-lg divide-y divide-[#221C16]/5">
                      {bulkImportPreview.changes.slice(0, 40).map((ch, idx) => (
                        <div key={`${ch.sku}-${ch.variantSku || idx}`} className="p-2.5 flex flex-col gap-0.5">
                          <div className="font-semibold text-[#16120E]">
                            {ch.productName}{' '}
                            <span className="font-mono text-[10px] text-[#8B4513]">
                              ({ch.variantSku || ch.sku})
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-[#5C4D3E]">
                            {ch.changes.join(' · ')}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="p-3 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10 text-[#5C4D3E]">
                    No differences detected compared to the live catalogue.
                  </div>
                )}

                {bulkImportPreview.errors.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-semibold text-red-900">
                      Row Validation Warnings ({bulkImportPreview.errors.length})
                    </div>
                    <div className="max-h-32 overflow-y-auto border border-red-200 bg-red-50/60 rounded-lg p-2 space-y-1 font-mono text-[11px] text-red-900">
                      {bulkImportPreview.errors.slice(0, 20).map((err, i) => (
                        <div key={i}>
                          Row {err.rowNumber} ({err.sku}): {err.message}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-[#221C16]/10">
              <button
                type="button"
                onClick={() => setShowBulkImportModal(false)}
                className="px-3.5 py-1.5 border border-[#221C16]/20 rounded text-[#5C4D3E] hover:bg-[#FAF7F2]"
              >
                Close
              </button>
              <button
                type="button"
                disabled={
                  bulkImportBusy ||
                  !bulkImportPreview ||
                  (bulkImportPreview.productsUpdated === 0 &&
                    bulkImportPreview.variantsUpdated === 0 &&
                    bulkImportPreview.variantsAdded === 0 &&
                    bulkImportPreview.safetyStockUpdates === 0)
                }
                onClick={handleCommitBulkImport}
                className="px-4 py-1.5 bg-[#221C16] text-[#FAF7F2] font-semibold rounded hover:bg-[#342B22] disabled:opacity-40"
              >
                {bulkImportBusy ? 'Applying...' : 'Confirm & Apply Bulk Update'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
