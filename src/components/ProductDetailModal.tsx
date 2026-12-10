import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Sparkles,
  Shield,
  Droplets,
  Award,
  Ban,
  Play,
  Heart,
  Share2,
  Check,
  Copy,
  MessageCircle,
  Mail,
  ExternalLink,
  Bell,
  Star,
  Camera,
  CheckCircle2,
  Loader2,
  Trash2
} from 'lucide-react';
import {
  CartItem,
  Product,
  ProductColorVariant,
  ProductReview,
  ProductReviewSummary
} from '../types/index.ts';
import { resolveVideoEmbed } from '../utils/videoEmbed.ts';
import { convertImageFileToWebp } from '../utils/imageToWebp.ts';

interface ProductDetailModalProps {
  product: Product | null;
  initialVariantId?: string;
  cartItems?: CartItem[];
  bagQuantityForProduct?: number;
  defaultGstRatePercent?: number;
  isWishlisted?: boolean;
  isWishlistBusy?: boolean;
  onToggleWishlist?: (productId: string) => void;
  onClose: () => void;
  onAddToCart: (item: CartItem) => void;
  customerId?: string;
  authToken?: string;
  userEmail?: string;
  userPhone?: string;
  onOpenAuth?: () => void;
  onReviewsUpdated?: (summaries: Record<string, ProductReviewSummary>) => void;
}

function isVariantInStock(v: ProductColorVariant): boolean {
  if (typeof v.inStock === 'boolean') return v.inStock;
  if (typeof v.stockCount === 'number') return v.stockCount > 0;
  if (typeof v.puneStock === 'number' || typeof v.mumbaiStock === 'number') {
    return (Number(v.puneStock) || 0) + (Number(v.mumbaiStock) || 0) > 0;
  }
  return true;
}

function getOptionalVariantStockCount(v: ProductColorVariant): number | undefined {
  if (typeof v.stockCount === 'number') return Math.max(0, v.stockCount);
  if (typeof v.puneStock === 'number' || typeof v.mumbaiStock === 'number') {
    return Math.max(0, Number(v.puneStock) || 0) + Math.max(0, Number(v.mumbaiStock) || 0);
  }
  return undefined;
}

function pickInitialVariant(product: Product | null, preferredVariantId?: string): ProductColorVariant | null {
  const variants = Array.isArray(product?.colorVariants) ? product!.colorVariants! : [];
  if (variants.length === 0) return null;
  if (preferredVariantId) {
    const exact = variants.find((v) => v.id === preferredVariantId);
    if (exact) return exact;
  }
  const def = variants.find((v) => v.isDefault);
  if (def && isVariantInStock(def)) return def;
  return variants.find((v) => isVariantInStock(v)) || def || variants[0];
}

function resolveGalleryImagesForVariant(
  product: Product | null,
  variant: ProductColorVariant | null
): string[] {
  if (!product) return [];
  const variantImages: string[] = [];
  if (Array.isArray(variant?.images)) {
    for (const u of variant.images) {
      if (typeof u === 'string' && u.trim() && !variantImages.includes(u.trim())) {
        variantImages.push(u.trim());
      }
    }
  }
  if (typeof variant?.imageUrl === 'string' && variant.imageUrl.trim() && !variantImages.includes(variant.imageUrl.trim())) {
    variantImages.unshift(variant.imageUrl.trim());
  }
  if (variantImages.length > 0) {
    return variantImages.slice(0, 4);
  }
  return (
    product.images && product.images.length > 0
      ? product.images
      : product.image
      ? [product.image]
      : []
  )
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter(Boolean)
    .slice(0, 4);
}

function resolveVideoUrlForVariant(
  product: Product | null,
  variant: ProductColorVariant | null
): string {
  return variant?.videoUrl?.trim() || product?.videoUrl?.trim() || '';
}

export const ProductDetailModal: React.FC<ProductDetailModalProps> = ({
  product,
  initialVariantId,
  cartItems,
  bagQuantityForProduct = 0,
  defaultGstRatePercent = 18,
  isWishlisted = false,
  isWishlistBusy = false,
  onToggleWishlist,
  onClose,
  onAddToCart,
  customerId,
  authToken,
  userEmail,
  userPhone,
  onOpenAuth,
  onReviewsUpdated
}) => {
  const initialVariant = pickInitialVariant(product, initialVariantId);
  const initialImages = resolveGalleryImagesForVariant(product, initialVariant);
  const initialVideo = resolveVideoUrlForVariant(product, initialVariant);

  const [selectedVariantId, setSelectedVariantId] = useState<string>(() => initialVariant?.id || '');
  const [activeMedia, setActiveMedia] = useState<{ type: 'image' | 'video'; url: string }>(() =>
    initialImages[0]
      ? { type: 'image', url: initialImages[0] }
      : initialVideo
      ? { type: 'video', url: initialVideo }
      : { type: 'image', url: '' }
  );
  const [leatherType, setLeatherType] = useState<'VEGETABLE_TANNED_HERITAGE' | 'BIO_SUBSTITUTE_CACTUS'>('VEGETABLE_TANNED_HERITAGE');
  const [monogram, setMonogram] = useState('BLC');
  const [foilStyle, setFoilStyle] = useState<'BLIND' | 'GOLD_FOIL' | 'SILVER_FOIL'>('GOLD_FOIL');
  const [isDebossingActive, setIsDebossingActive] = useState(product?.allowCustomization !== false);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [shareStatusNote, setShareStatusNote] = useState<string | null>(null);
  const shareMenuRef = useRef<HTMLDivElement | null>(null);

  // Back-in-Stock Alert State
  const [restockEmail, setRestockEmail] = useState<string>(userEmail || '');
  const [restockWhatsapp, setRestockWhatsapp] = useState<string>(userPhone || '');
  const [restockSubmitting, setRestockSubmitting] = useState(false);
  const [restockFeedback, setRestockFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Verified Patron Reviews & Patina Photos State
  const [reviews, setReviews] = useState<ProductReview[]>([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [reviewEligibility, setReviewEligibility] = useState<{
    eligible: boolean;
    alreadyReviewed: boolean;
    reason?: string;
    qualifyingOrder?: { orderId: string; orderNumber: string; colorName?: string; deliveredAt?: string };
  } | null>(null);
  const [showReviewForm, setShowReviewForm] = useState(false);
  const [reviewRating, setReviewRating] = useState<number>(5);
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [reviewPatinaAge, setReviewPatinaAge] = useState('1–3 Months Patina');
  const [reviewPhotos, setReviewPhotos] = useState<string[]>([]);
  const [reviewPhotoUploading, setReviewPhotoUploading] = useState(false);
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewFeedback, setReviewFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [lightboxPhotoUrl, setLightboxPhotoUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!product) return;
    const initVar = pickInitialVariant(product, initialVariantId);
    setSelectedVariantId(initVar?.id || '');
    const imgs = resolveGalleryImagesForVariant(product, initVar);
    const vid = resolveVideoUrlForVariant(product, initVar);
    setActiveMedia(
      imgs[0]
        ? { type: 'image', url: imgs[0] }
        : vid
        ? { type: 'video', url: vid }
        : { type: 'image', url: '' }
    );
    setLeatherType('VEGETABLE_TANNED_HERITAGE');
    setMonogram('BLC');
    setFoilStyle('GOLD_FOIL');
    setIsDebossingActive(product.allowCustomization !== false);
    setIsShareOpen(false);
    setShareCopied(false);
    setShareStatusNote(null);
    setRestockFeedback(null);
    setShowReviewForm(false);
    setReviewFeedback(null);
    setReviewTitle('');
    setReviewComment('');
    setReviewRating(5);
    setReviewPhotos([]);
    setLightboxPhotoUrl(null);
  }, [product?.id, initialVariantId, product?.allowBioCactus, product?.allowCustomization]);

  useEffect(() => {
    if (userEmail && !restockEmail) setRestockEmail(userEmail);
    if (userPhone && !restockWhatsapp) setRestockWhatsapp(userPhone);
  }, [userEmail, userPhone]);

  useEffect(() => {
    setRestockFeedback(null);
  }, [selectedVariantId]);

  useEffect(() => {
    if (!product?.id) return;
    let cancelled = false;
    setReviewsLoading(true);

    fetch(`/api/reviews?productId=${encodeURIComponent(product.id)}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (data?.success && Array.isArray(data.reviews)) {
          setReviews(data.reviews);
          if (data.summaries && onReviewsUpdated) {
            onReviewsUpdated(data.summaries);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReviewsLoading(false);
      });

    if (authToken) {
      fetch(`/api/reviews/eligibility?productId=${encodeURIComponent(product.id)}`, {
        headers: { Authorization: `Bearer ${authToken}` }
      })
        .then((res) => res.json())
        .then((data) => {
          if (cancelled) return;
          if (data?.success) {
            setReviewEligibility({
              eligible: Boolean(data.eligible),
              alreadyReviewed: Boolean(data.alreadyReviewed),
              reason: data.reason,
              qualifyingOrder: data.qualifyingOrder
            });
          } else {
            setReviewEligibility(null);
          }
        })
        .catch(() => {
          if (!cancelled) setReviewEligibility(null);
        });
    } else {
      setReviewEligibility(null);
    }

    return () => {
      cancelled = true;
    };
  }, [product?.id, authToken]);

  useEffect(() => {
    if (!isShareOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (shareMenuRef.current && !shareMenuRef.current.contains(event.target as Node)) {
        setIsShareOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsShareOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isShareOpen]);

  if (!product) return null;

  const supportsBioCactus = product.allowBioCactus !== false;
  const supportsLiveDebossing = product.allowCustomization !== false;

  const colorVariants = Array.isArray(product.colorVariants) ? product.colorVariants : [];
  const selectedVariant: ProductColorVariant | null =
    colorVariants.length > 0
      ? colorVariants.find((v) => v.id === selectedVariantId) || pickInitialVariant(product, initialVariantId)
      : null;

  const galleryImages = resolveGalleryImagesForVariant(product, selectedVariant);
  const videoUrl = resolveVideoUrlForVariant(product, selectedVariant);
  const hasAnyCatalogStock =
    product.inStock !== false && (product.stockCount === undefined || product.stockCount > 0);
  const selectedVariantStock = selectedVariant ? getOptionalVariantStockCount(selectedVariant) : undefined;
  const isAvailable = selectedVariant
    ? hasAnyCatalogStock && isVariantInStock(selectedVariant)
    : hasAnyCatalogStock;
  const maxStock =
    typeof selectedVariantStock === 'number'
      ? selectedVariantStock
      : typeof product.stockCount === 'number'
      ? product.stockCount
      : Infinity;
  const effectiveBagQty =
    selectedVariant && Array.isArray(cartItems)
      ? cartItems
          .filter(
            (it) =>
              it.productId === product.id &&
              (it.variantSku || '') === selectedVariant.variantSku
          )
          .reduce((sum, it) => sum + it.quantity, 0)
      : bagQuantityForProduct;
  const remainingStock = Math.max(0, maxStock - effectiveBagQty);
  const isAtBagLimit = isAvailable && Number.isFinite(maxStock) && remainingStock <= 0;
  const effectiveGstPercent =
    typeof product.gstRate === 'number'
      ? Number((product.gstRate * 100).toFixed(2))
      : defaultGstRatePercent;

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

  const productShareUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}?product=${encodeURIComponent(
          product.sku || product.id
        )}`
      : `?product=${encodeURIComponent(product.sku || product.id)}`;
  const shareTitle = product.seo?.ogTitle?.trim() || `${product.name} — Bharatvarsh Leathercrafts`;
  const shareDescription =
    product.seo?.ogDescription?.trim() ||
    `Discover ${product.name} (₹${effectivePrice.toLocaleString('en-IN')}) handcrafted at Bharatvarsh Leathercrafts LLP.`;
  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(
    `${shareTitle}\n₹${effectivePrice.toLocaleString('en-IN')} · ${shareDescription}\n${productShareUrl}`
  )}`;
  const twitterShareUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(
    `${shareTitle} (₹${effectivePrice.toLocaleString('en-IN')})`
  )}&url=${encodeURIComponent(productShareUrl)}`;
  const facebookShareUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(
    productShareUrl
  )}&quote=${encodeURIComponent(shareTitle)}`;
  const linkedInShareUrl = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(
    productShareUrl
  )}`;
  const emailShareUrl = `mailto:?subject=${encodeURIComponent(
    shareTitle
  )}&body=${encodeURIComponent(`${shareDescription}\n\nView product: ${productShareUrl}`)}`;
  const supportsWebShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleNativeShare = async () => {
    if (!supportsWebShare) return;
    setShareStatusNote(null);
    try {
      await navigator.share({
        title: shareTitle,
        text: `${shareTitle} — ₹${effectivePrice.toLocaleString('en-IN')}`,
        url: productShareUrl
      });
      setIsShareOpen(false);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setShareStatusNote('Device share unavailable here — choose a platform below or copy the link.');
      }
    }
  };

  const handleCopyShareLink = async () => {
    setShareStatusNote(null);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(productShareUrl);
      } else {
        const tempInput = document.createElement('input');
        tempInput.value = productShareUrl;
        document.body.appendChild(tempInput);
        tempInput.select();
        document.execCommand('copy');
        document.body.removeChild(tempInput);
      }
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2500);
    } catch {
      setShareStatusNote('Could not copy automatically. Please copy the link manually.');
    }
  };

  const handleAdd = async () => {
    if (!isAvailable || isAtBagLimit) return;

    const effectiveLeatherType = supportsBioCactus ? leatherType : 'VEGETABLE_TANNED_HERITAGE';
    const applyDebossing = supportsLiveDebossing && isDebossingActive;

    if (applyDebossing && monogram.trim()) {
      try {
        await fetch('/api/personalization-vector', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(authToken ? { Authorization: `Bearer ${authToken}` } : {})
          },
          body: JSON.stringify({
            customerId: customerId || 'cust_guest',
            productId: product.id,
            productName: product.name,
            monogramText: monogram.toUpperCase().trim(),
            foilStyle,
            fontFamily: 'CINZEL'
          })
        });
      } catch (e) {
        console.warn('Vector save failed:', e);
      }
    }

    onAddToCart({
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      unitPrice: effectivePrice,
      quantity: 1,
      leatherType: effectiveLeatherType,
      ...(selectedVariant
        ? {
            variantId: selectedVariant.id,
            variantSku: selectedVariant.variantSku,
            colorName: selectedVariant.colorName,
            colorHex: selectedVariant.colorHex
          }
        : {}),
      monogram: applyDebossing ? monogram.toUpperCase().trim() : undefined,
      foilStyle: applyDebossing ? foilStyle : undefined,
      imageUrl:
        selectedVariant?.images?.[0] ||
        selectedVariant?.imageUrl ||
        (activeMedia.type === 'image' ? activeMedia.url : galleryImages[0]) ||
        ''
    });
    onClose();
  };

  const handleSubscribeBackInStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restockEmail.trim() && !restockWhatsapp.trim()) {
      setRestockFeedback({
        type: 'error',
        message: 'Please enter an email address or 10-digit WhatsApp mobile number.'
      });
      return;
    }
    setRestockSubmitting(true);
    setRestockFeedback(null);
    try {
      const res = await fetch('/api/back-in-stock/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: product.id,
          variantId: selectedVariant?.id,
          variantSku: selectedVariant?.variantSku,
          colorName: selectedVariant?.colorName,
          email: restockEmail.trim() || undefined,
          whatsapp: restockWhatsapp.trim() || undefined
        })
      });
      const data = await res.json();
      if (!res.ok) {
        setRestockFeedback({
          type: 'error',
          message: data?.error || 'Could not register restock alert.'
        });
      } else {
        setRestockFeedback({
          type: 'success',
          message:
            data?.message ||
            'Alert registered! We will notify you automatically once this colour variant is back in stock.'
        });
      }
    } catch {
      setRestockFeedback({
        type: 'error',
        message: 'Network error while saving your restock alert. Please try again.'
      });
    } finally {
      setRestockSubmitting(false);
    }
  };

  const handlePatinaPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !authToken) return;
    const remainingSlots = Math.max(0, 3 - reviewPhotos.length);
    if (remainingSlots === 0) return;

    setReviewPhotoUploading(true);
    setReviewFeedback(null);
    try {
      const selectedFiles = Array.from(files).slice(0, remainingSlots);
      const uploadedUrls: string[] = [];
      for (const rawFile of selectedFiles) {
        const converted = await convertImageFileToWebp(rawFile, 1400, 0.82);
        const fileToRead = converted.file;
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Failed to read selected photo.'));
          reader.readAsDataURL(fileToRead);
        });
        const uploadRes = await fetch('/api/reviews/upload-photo', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`
          },
          body: JSON.stringify({ dataUrl, filename: fileToRead.name })
        });
        const uploadData = await uploadRes.json();
        if (!uploadRes.ok || !uploadData?.url) {
          throw new Error(uploadData?.error || 'Patina photo upload failed.');
        }
        uploadedUrls.push(uploadData.url);
      }
      setReviewPhotos((prev) => [...prev, ...uploadedUrls].slice(0, 3));
    } catch (err: any) {
      setReviewFeedback({
        type: 'error',
        message: err?.message || 'Could not upload patina photo.'
      });
    } finally {
      setReviewPhotoUploading(false);
      e.target.value = '';
    }
  };

  const handleSubmitVerifiedReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authToken) return;
    setReviewSubmitting(true);
    setReviewFeedback(null);
    try {
      const res = await fetch('/api/reviews', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          productId: product.id,
          rating: reviewRating,
          title: reviewTitle.trim(),
          comment: reviewComment.trim(),
          patinaAgeLabel: reviewPatinaAge,
          photoUrls: reviewPhotos
        })
      });
      const data = await res.json();
      if (!res.ok) {
        setReviewFeedback({
          type: 'error',
          message: data?.error || 'Could not submit review.'
        });
      } else {
        setReviewFeedback({
          type: 'success',
          message:
            data?.message ||
            'Your verified review has been submitted and will publish after atelier moderation.'
        });
        setShowReviewForm(false);
        setReviewTitle('');
        setReviewComment('');
        setReviewPhotos([]);
        setReviewEligibility((prev) =>
          prev ? { ...prev, eligible: false, alreadyReviewed: true } : prev
        );
      }
    } catch {
      setReviewFeedback({
        type: 'error',
        message: 'Network error while submitting your review.'
      });
    } finally {
      setReviewSubmitting(false);
    }
  };

  const averageReviewRating =
    reviews.length > 0
      ? Number((reviews.reduce((sum, r) => sum + (Number(r.rating) || 5), 0) / reviews.length).toFixed(1))
      : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-[#16120E]/70 backdrop-blur-sm animate-fadeIn">
      <div className="relative w-full max-w-4xl max-h-[92vh] overflow-y-auto bg-[#FAF7F2] rounded-xl border border-[#221C16]/15 shadow-2xl text-[#221C16]">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 z-10 p-2 text-[#5C4D3E] hover:text-[#16120E] bg-[#EBE4D5]/80 hover:bg-[#EBE4D5] rounded-full transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 p-6 sm:p-8">
          <div className="flex flex-col gap-4">
            <div className="relative aspect-[4/3] w-full rounded-lg overflow-hidden bg-[#221C16]/5 border border-[#221C16]/10">
              {activeMedia.type === 'video' && activeMedia.url ? (() => {
                const resolvedVid = resolveVideoEmbed(activeMedia.url, { autoplay: true });
                if (resolvedVid.kind === 'youtube' || resolvedVid.kind === 'vimeo') {
                  return (
                    <iframe
                      key={resolvedVid.src}
                      src={resolvedVid.src}
                      title={
                        selectedVariant
                          ? `${product.name} — ${selectedVariant.colorName} Video`
                          : `${product.name} Showcase Video`
                      }
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                      allowFullScreen
                      referrerPolicy="strict-origin-when-cross-origin"
                      className="w-full h-full border-0 bg-[#16120E]"
                    />
                  );
                }
                if (resolvedVid.kind === 'direct') {
                  return (
                    <video
                      key={resolvedVid.src}
                      src={resolvedVid.src}
                      controls
                      autoPlay
                      playsInline
                      className="w-full h-full object-cover bg-[#16120E]"
                    />
                  );
                }
                return (
                  <div className="w-full h-full flex items-center justify-center bg-[#16120E] text-[#FAF7F2]/80 text-xs font-mono px-4 text-center">
                    Unsupported video URL. Use a YouTube link or uploaded MP4/WebM video.
                  </div>
                );
              })() : (
                <>
                  <img
                    key={activeMedia.url || galleryImages[0] || 'main'}
                    src={activeMedia.url || galleryImages[0] || ''}
                    alt={selectedVariant ? `${product.name} — ${selectedVariant.colorName}` : product.name}
                    referrerPolicy="no-referrer"
                    className={`w-full h-full object-cover transition-transform duration-300 ${
                      isAvailable ? 'hover:scale-105' : 'grayscale opacity-60'
                    }`}
                  />
                  <div className="absolute bottom-3 left-3 bg-[#16120E]/80 backdrop-blur-md px-2.5 py-1 rounded text-[11px] font-mono text-[#FAF7F2] tracking-wider uppercase">
                    {supportsBioCactus && leatherType === 'BIO_SUBSTITUTE_CACTUS'
                      ? 'Organic Cactus Bio-Leather'
                      : 'Heritage Full-Grain Hide'}
                  </div>
                </>
              )}
              {!isAvailable && (
                <div className="absolute top-3 left-3 bg-red-800 text-white px-2.5 py-1 rounded text-[11px] font-mono font-bold uppercase tracking-wider">
                  Out of Stock · Deactivated
                </div>
              )}
            </div>

            {(galleryImages.length > 1 || Boolean(videoUrl)) && (
              <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                {galleryImages.map((img, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setActiveMedia({ type: 'image', url: img })}
                    className={`relative w-20 h-16 shrink-0 rounded border overflow-hidden transition-all ${
                      activeMedia.type === 'image' && activeMedia.url === img
                        ? 'border-[#8B4513] ring-2 ring-[#8B4513]/30'
                        : 'border-[#221C16]/15 opacity-70 hover:opacity-100'
                    }`}
                    title={`View angle ${idx + 1}`}
                  >
                    <img src={img} alt={`Angle ${idx + 1}`} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                  </button>
                ))}
                {videoUrl && (
                  <button
                    type="button"
                    onClick={() => setActiveMedia({ type: 'video', url: videoUrl })}
                    className={`relative w-20 h-16 shrink-0 rounded border bg-[#16120E] text-[#FAF7F2] flex flex-col items-center justify-center gap-1 transition-all ${
                      activeMedia.type === 'video'
                        ? 'border-[#8B4513] ring-2 ring-[#C5A059]'
                        : 'border-[#221C16]/25 opacity-80 hover:opacity-100'
                    }`}
                    title="Play showcase video"
                  >
                    <Play className="w-4 h-4 text-[#C5A059] fill-[#C5A059]" />
                    <span className="text-[10px] font-mono uppercase tracking-wider">Video</span>
                  </button>
                )}
              </div>
            )}

            <div className="mt-4 pt-4 border-t border-[#221C16]/10 space-y-2.5 text-xs text-[#5C4D3E]">
              <div className="flex items-center gap-2.5">
                <Shield className="w-4 h-4 text-[#8B4513] shrink-0" />
                <span>
                  {(product.warrantyOption || '2-Year Solid Brass Hardware Warranty').trim().toLowerCase() === 'no warranty'
                    ? 'Standard Craftsmanship Piece (No Separate Warranty Registration)'
                    : `${product.warrantyOption || '2-Year Solid Brass Hardware Warranty'} Included`}
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <Droplets className="w-4 h-4 text-[#8B4513] shrink-0" />
                <span>Complimentary Organic Beeswax Conditioning Kit Dispatched</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Award className="w-4 h-4 text-[#C5A059] shrink-0" />
                <span>Atelier Heirloom Certified · Lifetime Reconditioning</span>
              </div>
            </div>
          </div>

          <div className="flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between gap-2 pr-8">
                <div className="flex flex-wrap items-center gap-2 text-xs font-mono uppercase tracking-widest text-[#8B4513]">
                  <span>{product.category}</span>
                  <span aria-hidden="true">·</span>
                  <span>{product.productType}</span>
                  <span aria-hidden="true">·</span>
                  <span>HSN {product.hsnCode}</span>
                </div>

                <div ref={shareMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setShareStatusNote(null);
                      setIsShareOpen((prev) => !prev);
                    }}
                    aria-haspopup="menu"
                    aria-expanded={isShareOpen}
                    aria-label="Share this product"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#221C16]/20 bg-white text-[11px] font-semibold uppercase tracking-wider text-[#221C16] hover:border-[#8B4513] hover:text-[#8B4513] transition-colors shadow-xs"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Share</span>
                  </button>

                  {isShareOpen && (
                    <div
                      role="menu"
                      aria-label="Share product options"
                      className="absolute right-0 mt-2 w-64 rounded-xl bg-white border border-[#221C16]/15 shadow-xl p-2.5 z-20 space-y-1.5 text-xs"
                    >
                      <div className="px-2 py-1 border-b border-[#221C16]/10">
                        <div className="font-semibold text-[#16120E] truncate">{product.name}</div>
                        <div className="text-[10px] font-mono text-[#5C4D3E] truncate">
                          Share Atelier Product Link
                        </div>
                      </div>

                      {shareStatusNote && (
                        <div className="px-2 py-1.5 rounded bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                          {shareStatusNote}
                        </div>
                      )}

                      {supportsWebShare && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={handleNativeShare}
                          className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg bg-[#221C16] text-[#FAF7F2] hover:bg-[#342B22] font-semibold transition-colors"
                        >
                          <span className="flex items-center gap-2">
                            <Share2 className="w-3.5 h-3.5 text-[#C5A059]" />
                            <span>Share via Device…</span>
                          </span>
                        </button>
                      )}

                      <a
                        role="menuitem"
                        href={whatsappShareUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setIsShareOpen(false)}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[#16120E] hover:bg-emerald-50 hover:text-emerald-900 transition-colors"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <MessageCircle className="w-3.5 h-3.5 text-emerald-700" />
                          <span>WhatsApp</span>
                        </span>
                        <ExternalLink className="w-3 h-3 opacity-50" />
                      </a>

                      <a
                        role="menuitem"
                        href={twitterShareUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setIsShareOpen(false)}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[#16120E] hover:bg-[#FAF7F2] transition-colors"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <Share2 className="w-3.5 h-3.5 text-[#5C4D3E]" />
                          <span>X (Twitter)</span>
                        </span>
                        <ExternalLink className="w-3 h-3 opacity-50" />
                      </a>

                      <a
                        role="menuitem"
                        href={facebookShareUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setIsShareOpen(false)}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[#16120E] hover:bg-[#FAF7F2] transition-colors"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <Share2 className="w-3.5 h-3.5 text-[#5C4D3E]" />
                          <span>Facebook</span>
                        </span>
                        <ExternalLink className="w-3 h-3 opacity-50" />
                      </a>

                      <a
                        role="menuitem"
                        href={linkedInShareUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setIsShareOpen(false)}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[#16120E] hover:bg-[#FAF7F2] transition-colors"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <Share2 className="w-3.5 h-3.5 text-[#5C4D3E]" />
                          <span>LinkedIn</span>
                        </span>
                        <ExternalLink className="w-3 h-3 opacity-50" />
                      </a>

                      <a
                        role="menuitem"
                        href={emailShareUrl}
                        onClick={() => setIsShareOpen(false)}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[#16120E] hover:bg-[#FAF7F2] transition-colors"
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <Mail className="w-3.5 h-3.5 text-[#8B4513]" />
                          <span>Email</span>
                        </span>
                        <ExternalLink className="w-3 h-3 opacity-50" />
                      </a>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={handleCopyShareLink}
                        className="w-full flex items-center justify-between px-2.5 py-2 mt-1 border-t border-[#221C16]/10 rounded-b-lg text-[#16120E] hover:bg-[#EBE4D5]/50 font-medium transition-colors"
                      >
                        <span className="flex items-center gap-2">
                          {shareCopied ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                          ) : (
                            <Copy className="w-3.5 h-3.5 text-[#8B4513]" />
                          )}
                          <span>{shareCopied ? 'Link Copied' : 'Copy Product Link'}</span>
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <h2 className="font-display font-bold text-2xl sm:text-3xl text-[#16120E] mt-1 tracking-tight">
                {product.name}
              </h2>

              <div className="flex flex-wrap items-baseline gap-2.5 mt-3">
                <span className="font-mono text-2xl font-bold text-[#16120E] tabular-nums">
                  ₹{effectivePrice.toLocaleString('en-IN')}
                </span>
                {hasActiveOffer && (
                  <>
                    <span className="font-mono text-sm text-[#5C4D3E]/70 line-through tabular-nums">
                      ₹{product.price.toLocaleString('en-IN')}
                    </span>
                    {discountPercent > 0 && (
                      <span className="px-2 py-0.5 rounded bg-[#1B332A] text-[#FAF7F2] text-[10px] font-mono font-bold uppercase tracking-wider">
                        {discountPercent}% OFF
                      </span>
                    )}
                  </>
                )}
                <span className="text-xs text-[#5C4D3E] font-sans">
                  (+ {effectiveGstPercent}% GST at checkout · Complimentary Insured Dispatch)
                </span>
              </div>

              <p className="mt-4 text-sm text-[#4A3E31] leading-relaxed font-sans">
                {product.description}
              </p>

              {colorVariants.length > 0 && selectedVariant && (
                <div className="mt-5">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <label className="text-xs font-semibold uppercase tracking-wider text-[#221C16]">
                      Select Colour:{' '}
                      <span className="text-[#8B4513]">{selectedVariant.colorName}</span>
                    </label>
                    <span className="text-[11px] font-mono text-[#5C4D3E]">
                      {selectedVariant.variantSku}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {colorVariants.map((variant) => {
                      const isSelected = variant.id === selectedVariant.id;
                      const isVarOutOfStock = !hasAnyCatalogStock || !isVariantInStock(variant);
                      return (
                        <button
                          key={variant.id}
                          type="button"
                          onClick={() => {
                            setSelectedVariantId(variant.id);
                            const nextGallery = resolveGalleryImagesForVariant(product, variant);
                            const nextVideo = resolveVideoUrlForVariant(product, variant);
                            if (nextGallery[0]) {
                              setActiveMedia({ type: 'image', url: nextGallery[0] });
                            } else if (nextVideo) {
                              setActiveMedia({ type: 'video', url: nextVideo });
                            }
                          }}
                          aria-pressed={isSelected}
                          title={`${variant.colorName}${isVarOutOfStock ? ' (Out of Stock)' : ''}`}
                          className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs transition-all ${
                            isSelected
                              ? 'border-[#8B4513] bg-[#EBE4D5]/55 text-[#16120E] font-semibold ring-1 ring-[#8B4513]'
                              : isVarOutOfStock
                              ? 'border-[#221C16]/10 bg-white/60 text-[#5C4D3E]/60 opacity-65 hover:opacity-90'
                              : 'border-[#221C16]/15 bg-white text-[#221C16] hover:border-[#8B4513]/50'
                          }`}
                        >
                          <span
                            className="w-4 h-4 rounded-full border border-[#221C16]/25 shrink-0 flex items-center justify-center"
                            style={{ backgroundColor: variant.colorHex }}
                          >
                            {isSelected && <Check className="w-2.5 h-2.5 text-white drop-shadow" />}
                          </span>
                          <span className={isVarOutOfStock ? 'line-through' : ''}>
                            {variant.colorName}
                          </span>
                          {isVarOutOfStock && (
                            <span className="text-[10px] font-mono text-red-700 uppercase">
                              Out
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="mt-5">
                <label className="block text-xs font-semibold uppercase tracking-wider text-[#221C16] mb-2">
                  {supportsBioCactus ? 'Select Hide Material' : 'Hide Material'}
                </label>
                <div className={`grid ${supportsBioCactus ? 'grid-cols-2' : 'grid-cols-1'} gap-2.5`}>
                  <button
                    type="button"
                    onClick={() => setLeatherType('VEGETABLE_TANNED_HERITAGE')}
                    className={`p-3 text-left rounded-lg border text-xs transition-all ${
                      !supportsBioCactus || leatherType === 'VEGETABLE_TANNED_HERITAGE'
                        ? 'border-[#8B4513] bg-[#EBE4D5]/40 text-[#16120E] font-medium ring-1 ring-[#8B4513]'
                        : 'border-[#221C16]/15 hover:border-[#221C16]/30 text-[#5C4D3E]'
                    }`}
                  >
                    <div className="font-semibold text-sm">Vegetable-Tanned Hide</div>
                    <div className="text-[11px] opacity-80 mt-0.5">
                      {supportsBioCactus
                        ? 'Full-Grain Steer · Rich Patina'
                        : 'Crafted exclusively in Heritage Vegetable-Tanned Steerhide'}
                    </div>
                  </button>

                  {supportsBioCactus && (
                    <button
                      type="button"
                      onClick={() => setLeatherType('BIO_SUBSTITUTE_CACTUS')}
                      className={`p-3 text-left rounded-lg border text-xs transition-all ${
                        leatherType === 'BIO_SUBSTITUTE_CACTUS'
                          ? 'border-[#8B4513] bg-[#EBE4D5]/40 text-[#16120E] font-medium ring-1 ring-[#8B4513]'
                          : 'border-[#221C16]/15 hover:border-[#221C16]/30 text-[#5C4D3E]'
                      }`}
                    >
                      <div className="font-semibold text-sm">Bio-Cactus Leather</div>
                      <div className="text-[11px] opacity-80 mt-0.5">Desert Nopal · Organic Plant</div>
                    </button>
                  )}
                </div>
              </div>

              {/* Live Debossing Preview Module (only when enabled on this product) */}
              {supportsLiveDebossing && (
              <div className="mt-6 p-4 rounded-xl bg-[#221C16]/5 border border-[#221C16]/15">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[#C5A059]" />
                    <span className="text-xs font-semibold uppercase tracking-wider text-[#16120E]">
                      Live Debossing & Hot Stamping
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsDebossingActive(!isDebossingActive)}
                    className="text-xs text-[#8B4513] underline font-medium"
                  >
                    {isDebossingActive ? 'Remove Monogram' : 'Add Personalization'}
                  </button>
                </div>

                {isDebossingActive ? (
                  <div className="space-y-4">
                    <div className="relative h-28 w-full rounded-lg bg-gradient-to-br from-[#271E17] via-[#1D1611] to-[#120E0A] flex flex-col items-center justify-center p-4 shadow-inner border border-[#C5A059]/20 overflow-hidden">
                      <div className="absolute inset-0 opacity-15 pointer-events-none bg-[radial-gradient(#ffffff_1px,transparent_1px)] [background-size:12px_12px]" />

                      <div className="relative text-center">
                        <span className="text-[10px] tracking-[0.2em] uppercase text-[#A75D28] font-mono block mb-1">
                          Artisan Heated Brass Die
                        </span>
                        <div
                          className={`font-display text-4xl sm:text-5xl font-bold tracking-[0.3em] uppercase select-none transition-all ${
                            foilStyle === 'GOLD_FOIL'
                              ? 'gold-foil-deboss'
                              : foilStyle === 'SILVER_FOIL'
                              ? 'silver-foil-deboss'
                              : 'blind-deboss'
                          }`}
                        >
                          {monogram || 'BLC'}
                        </div>
                        <span className="text-[9px] text-[#C5A059]/80 font-mono tracking-wider mt-1 block">
                          HAND-PRESSED AT OUR MASTER ATELIER
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-[#5C4D3E] mb-1">
                          Monogram (1-4 Chars)
                        </label>
                        <input
                          type="text"
                          maxLength={4}
                          value={monogram}
                          onChange={(e) => setMonogram(e.target.value.toUpperCase())}
                          placeholder="e.g. V.S"
                          className="w-full px-3 py-1.5 text-xs font-mono font-bold tracking-widest bg-white border border-[#221C16]/20 rounded focus:outline-none focus:border-[#8B4513]"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-[#5C4D3E] mb-1">
                          Foil Finish
                        </label>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setFoilStyle('GOLD_FOIL')}
                            className={`flex-1 py-1 px-1.5 text-[11px] rounded border transition-colors ${
                              foilStyle === 'GOLD_FOIL'
                                ? 'bg-[#C5A059] text-[#16120E] font-bold border-[#C5A059]'
                                : 'bg-white text-[#5C4D3E] border-[#221C16]/15'
                            }`}
                          >
                            24k Gold
                          </button>
                          <button
                            type="button"
                            onClick={() => setFoilStyle('BLIND')}
                            className={`flex-1 py-1 px-1.5 text-[11px] rounded border transition-colors ${
                              foilStyle === 'BLIND'
                                ? 'bg-[#221C16] text-[#FAF7F2] font-bold border-[#221C16]'
                                : 'bg-white text-[#5C4D3E] border-[#221C16]/15'
                            }`}
                          >
                            Blind
                          </button>
                          <button
                            type="button"
                            onClick={() => setFoilStyle('SILVER_FOIL')}
                            className={`flex-1 py-1 px-1.5 text-[11px] rounded border transition-colors ${
                              foilStyle === 'SILVER_FOIL'
                                ? 'bg-[#D8D8D8] text-[#16120E] font-bold border-[#8A8A8A]'
                                : 'bg-white text-[#5C4D3E] border-[#221C16]/15'
                            }`}
                          >
                            Silver
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[#5C4D3E]">
                    Standard piece with authentic blind craftsman heat stamp mark on reverse.
                  </p>
                )}
              </div>
              )}
            </div>

            <div className="mt-6 pt-4 border-t border-[#221C16]/10 space-y-2">
              {isAvailable && effectiveBagQty > 0 && (
                <div className="flex items-center justify-end text-[11px] font-mono text-[#8B4513] font-semibold tabular-nums">
                  <span>{effectiveBagQty} already in bag</span>
                </div>
              )}
              <div className="flex flex-col sm:flex-row gap-2.5">
                {!isAvailable ? (
                  <button
                    type="button"
                    disabled
                    className="flex-1 py-3 px-6 text-sm font-mono font-semibold tracking-wider uppercase text-red-900 bg-red-100 border border-red-300 rounded-lg cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    <Ban className="w-4 h-4" />
                    <span>
                      {selectedVariant && hasAnyCatalogStock
                        ? `${selectedVariant.colorName} Out of Stock`
                        : 'Currently Out of Stock'}
                    </span>
                  </button>
                ) : isAtBagLimit ? (
                  <button
                    type="button"
                    disabled
                    className="flex-1 py-3 px-6 text-sm font-mono font-semibold tracking-wider uppercase text-amber-900 bg-amber-100 border border-amber-300 rounded-lg cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    <Ban className="w-4 h-4" />
                    <span>Maximum Quantity in Bag</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleAdd}
                    className="flex-1 py-3 px-6 text-sm font-semibold tracking-wider uppercase text-[#FAF7F2] bg-[#221C16] hover:bg-[#342B22] rounded-lg transition-colors shadow-md flex items-center justify-center gap-2"
                  >
                    <span>Add to Bag</span>
                    <span className="font-mono tabular-nums">· ₹{effectivePrice.toLocaleString('en-IN')}</span>
                  </button>
                )}

                {onToggleWishlist && (
                  <button
                    type="button"
                    disabled={isWishlistBusy}
                    aria-pressed={isWishlisted}
                    onClick={() => onToggleWishlist(product.id)}
                    className={`py-3 px-4 text-xs font-semibold tracking-wider uppercase rounded-lg border transition-colors flex items-center justify-center gap-2 shrink-0 disabled:opacity-60 ${
                      isWishlisted
                        ? 'border-[#8B4513] bg-[#8B4513]/10 text-[#8B4513]'
                        : 'border-[#221C16]/25 bg-white text-[#221C16] hover:bg-[#EBE4D5]/50'
                    }`}
                  >
                    <Heart className={`w-4 h-4 ${isWishlisted ? 'fill-[#8B4513] text-[#8B4513]' : ''}`} />
                    <span>{isWishlisted ? 'Saved in Wishlist' : 'Save to Wishlist'}</span>
                  </button>
                )}
              </div>

              {/* Back-in-Stock Alert Widget when selected colour variant or piece is out of stock */}
              {!isAvailable && (
                <form
                  onSubmit={handleSubscribeBackInStock}
                  className="mt-3 p-4 rounded-xl bg-white border border-[#C5A059]/45 shadow-xs space-y-3"
                >
                  <div className="flex items-start gap-2.5">
                    <Bell className="w-4 h-4 text-[#8B4513] shrink-0 mt-0.5" />
                    <div>
                      <div className="text-xs font-semibold text-[#16120E]">
                        Notify Me When{' '}
                        {selectedVariant ? `${selectedVariant.colorName} ` : ''}
                        Is Back in Stock
                      </div>
                      <p className="text-[11px] text-[#5C4D3E] mt-0.5">
                        Leave your email or WhatsApp number and we will alert you automatically once our Pune or Mumbai hub is replenished.
                      </p>
                    </div>
                  </div>

                  {restockFeedback && (
                    <div
                      className={`p-2.5 rounded-lg text-xs flex items-start gap-2 ${
                        restockFeedback.type === 'success'
                          ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                          : 'bg-red-50 border border-red-200 text-red-900'
                      }`}
                    >
                      {restockFeedback.type === 'success' && (
                        <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      )}
                      <span>{restockFeedback.message}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="email"
                      value={restockEmail}
                      onChange={(e) => setRestockEmail(e.target.value)}
                      placeholder="Email address (optional)"
                      aria-label="Email for back-in-stock alert"
                      className="w-full px-3 py-2 text-xs bg-[#FAF7F2] border border-[#221C16]/15 rounded-lg focus:outline-none focus:border-[#8B4513]"
                    />
                    <input
                      type="tel"
                      value={restockWhatsapp}
                      onChange={(e) => setRestockWhatsapp(e.target.value)}
                      placeholder="WhatsApp 10-digit mobile"
                      aria-label="WhatsApp mobile for back-in-stock alert"
                      className="w-full px-3 py-2 text-xs bg-[#FAF7F2] border border-[#221C16]/15 rounded-lg focus:outline-none focus:border-[#8B4513]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={restockSubmitting}
                    className="w-full py-2.5 px-4 bg-[#221C16] hover:bg-[#342B22] text-[#FAF7F2] text-xs font-mono font-semibold uppercase tracking-wider rounded-lg transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
                  >
                    {restockSubmitting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Registering Alert...</span>
                      </>
                    ) : (
                      <>
                        <Bell className="w-3.5 h-3.5 text-[#C5A059]" />
                        <span>Notify Me Automatically</span>
                      </>
                    )}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>

        {/* Verified Patron Reviews & Patina Photos Section */}
        <div className="border-t border-[#221C16]/10 px-6 sm:px-8 py-6 bg-[#F4EFE6]/60 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono uppercase tracking-widest text-[#8B4513]">
                  Verified Patron Chronicle
                </span>
                {reviews.length > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#C5A059]/40 text-xs font-mono font-bold text-[#16120E]">
                    <Star className="w-3.5 h-3.5 text-[#C5A059] fill-[#C5A059]" />
                    <span>{averageReviewRating.toFixed(1)}</span>
                    <span className="text-[#5C4D3E] font-normal">({reviews.length})</span>
                  </span>
                )}
              </div>
              <h3 className="font-display text-xl font-bold text-[#16120E] mt-0.5">
                Verified Reviews & Patina Photos
              </h3>
            </div>

            {reviewEligibility?.eligible ? (
              <button
                type="button"
                onClick={() => setShowReviewForm((prev) => !prev)}
                className="px-4 py-2 bg-[#221C16] hover:bg-[#342B22] text-[#FAF7F2] text-xs font-mono font-semibold uppercase tracking-wider rounded-lg transition-colors flex items-center gap-2 self-start sm:self-auto"
              >
                <Camera className="w-3.5 h-3.5 text-[#C5A059]" />
                <span>{showReviewForm ? 'Close Review Form' : 'Write a Verified Review'}</span>
              </button>
            ) : !authToken && onOpenAuth ? (
              <button
                type="button"
                onClick={onOpenAuth}
                className="px-3.5 py-2 bg-white hover:bg-[#EBE4D5]/60 text-[#221C16] border border-[#221C16]/20 text-xs font-medium rounded-lg transition-colors self-start sm:self-auto"
              >
                Sign in to review your delivered piece
              </button>
            ) : reviewEligibility?.alreadyReviewed ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-mono text-emerald-900">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                Verified Review Submitted
              </span>
            ) : authToken ? (
              <span className="text-[11px] text-[#5C4D3E]">
                Reviews unlock once your order for this piece is delivered.
              </span>
            ) : null}
          </div>

          {reviewFeedback && (
            <div
              className={`p-3 rounded-lg text-xs flex items-start gap-2 ${
                reviewFeedback.type === 'success'
                  ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border border-red-200 text-red-900'
              }`}
            >
              {reviewFeedback.type === 'success' && (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              )}
              <span>{reviewFeedback.message}</span>
            </div>
          )}

          {/* Eligible Patron Review Form */}
          {showReviewForm && reviewEligibility?.eligible && (
            <form
              onSubmit={handleSubmitVerifiedReview}
              className="p-5 bg-white rounded-xl border border-[#221C16]/15 shadow-xs space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#16120E]">
                  Verified Order {reviewEligibility.qualifyingOrder?.orderNumber}
                  {reviewEligibility.qualifyingOrder?.colorName
                    ? ` · ${reviewEligibility.qualifyingOrder.colorName}`
                    : ''}
                </span>
                <span className="text-[11px] text-[#5C4D3E]">
                  Published after quick atelier moderation
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E] mb-1.5">
                    Your Rating
                  </label>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => setReviewRating(star)}
                        aria-label={`Rate ${star} star${star > 1 ? 's' : ''}`}
                        className="p-1 rounded hover:bg-[#FAF7F2] transition-colors"
                      >
                        <Star
                          className={`w-6 h-6 ${
                            star <= reviewRating
                              ? 'text-[#C5A059] fill-[#C5A059]'
                              : 'text-[#221C16]/20'
                          }`}
                        />
                      </button>
                    ))}
                    <span className="text-xs font-mono font-bold text-[#16120E] ml-1">
                      {reviewRating}.0 / 5
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E] mb-1.5">
                    Patina Milestone
                  </label>
                  <select
                    value={reviewPatinaAge}
                    onChange={(e) => setReviewPatinaAge(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-[#FAF7F2] border border-[#221C16]/15 rounded-lg focus:outline-none focus:border-[#8B4513]"
                  >
                    <option value="Fresh from Atelier">Fresh from Atelier</option>
                    <option value="1–3 Months Patina">1–3 Months Patina</option>
                    <option value="6 Months Patina">6 Months Patina</option>
                    <option value="1+ Year Heirloom Patina">1+ Year Heirloom Patina</option>
                    <option value="2+ Years Patina">2+ Years Patina</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E] mb-1">
                  Review Headline
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  maxLength={140}
                  value={reviewTitle}
                  onChange={(e) => setReviewTitle(e.target.value)}
                  placeholder="e.g. Rich amber patina after six months of daily travel"
                  className="w-full px-3 py-2 text-xs bg-[#FAF7F2] border border-[#221C16]/15 rounded-lg focus:outline-none focus:border-[#8B4513]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E] mb-1">
                  Your Experience & Craftsmanship Notes
                </label>
                <textarea
                  required
                  minLength={10}
                  maxLength={2000}
                  rows={3}
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                  placeholder="Share how the hide feels, stitching quality, brass hardware, and how the patina is developing..."
                  className="w-full px-3 py-2 text-xs bg-[#FAF7F2] border border-[#221C16]/15 rounded-lg focus:outline-none focus:border-[#8B4513]"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E]">
                    Patina Photos (Optional, up to 3)
                  </label>
                  <span className="text-[10px] font-mono text-[#5C4D3E]">
                    {reviewPhotos.length}/3 uploaded
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  {reviewPhotos.map((url, idx) => (
                    <div
                      key={url}
                      className="relative w-16 h-16 rounded-lg overflow-hidden border border-[#221C16]/15 bg-[#FAF7F2]"
                    >
                      <img src={url} alt={`Patina ${idx + 1}`} className="w-full h-full object-cover" />
                      <button
                        type="button"
                        onClick={() => setReviewPhotos((prev) => prev.filter((u) => u !== url))}
                        aria-label="Remove patina photo"
                        className="absolute top-0.5 right-0.5 p-0.5 bg-[#16120E]/80 text-white rounded"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                  {reviewPhotos.length < 3 && (
                    <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-[#8B4513]/50 bg-[#FAF7F2] hover:bg-[#EFE7DA] text-xs font-medium text-[#8B4513] transition-colors">
                      {reviewPhotoUploading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Camera className="w-3.5 h-3.5" />
                      )}
                      <span>{reviewPhotoUploading ? 'Uploading...' : 'Add Patina Photo'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        multiple
                        disabled={reviewPhotoUploading}
                        onChange={handlePatinaPhotoUpload}
                        className="hidden"
                      />
                    </label>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowReviewForm(false)}
                  className="px-4 py-2 text-xs text-[#5C4D3E] hover:text-[#16120E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={reviewSubmitting || reviewPhotoUploading}
                  className="px-5 py-2 bg-[#221C16] hover:bg-[#342B22] text-[#FAF7F2] text-xs font-mono font-semibold uppercase tracking-wider rounded-lg transition-colors disabled:opacity-60 flex items-center gap-2"
                >
                  {reviewSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Submit Verified Review</span>
                </button>
              </div>
            </form>
          )}

          {/* Published Reviews List */}
          {reviewsLoading ? (
            <div className="text-xs text-[#5C4D3E] py-4">Loading verified patron reviews...</div>
          ) : reviews.length === 0 ? (
            <div className="p-5 rounded-xl bg-white/80 border border-[#221C16]/10 text-xs text-[#5C4D3E]">
              No published patron reviews for this piece yet. Once patrons receive their handcrafted order, their verified impressions and patina photos appear here.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {reviews.map((rev) => (
                <div
                  key={rev.id}
                  className="p-4 rounded-xl bg-white border border-[#221C16]/10 shadow-xs space-y-2.5 flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-0.5">
                        {[1, 2, 3, 4, 5].map((s) => (
                          <Star
                            key={s}
                            className={`w-3.5 h-3.5 ${
                              s <= rev.rating ? 'text-[#C5A059] fill-[#C5A059]' : 'text-[#221C16]/15'
                            }`}
                          />
                        ))}
                      </div>
                      <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                        <CheckCircle2 className="w-3 h-3" />
                        Verified Order
                      </span>
                    </div>

                    <h4 className="font-semibold text-sm text-[#16120E]">{rev.title}</h4>
                    <p className="text-xs text-[#4A3E31] leading-relaxed whitespace-pre-line">
                      {rev.comment}
                    </p>

                    {Array.isArray(rev.photoUrls) && rev.photoUrls.length > 0 && (
                      <div className="flex items-center gap-2 pt-1">
                        {rev.photoUrls.map((photoUrl, idx) => (
                          <button
                            key={photoUrl}
                            type="button"
                            onClick={() => setLightboxPhotoUrl(photoUrl)}
                            className="w-16 h-16 rounded-lg overflow-hidden border border-[#221C16]/15 hover:border-[#8B4513] transition-colors shrink-0"
                            title="View patina photo"
                          >
                            <img
                              src={photoUrl}
                              alt={`Patron patina photo ${idx + 1}`}
                              className="w-full h-full object-cover"
                            />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="pt-2 border-t border-[#221C16]/10 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#5C4D3E]">
                    <span>{rev.customerName}</span>
                    <div className="flex items-center gap-1.5">
                      {rev.colorName && (
                        <span className="px-1.5 py-0.5 bg-[#FAF7F2] border border-[#221C16]/10 rounded text-[10px]">
                          {rev.colorName}
                        </span>
                      )}
                      {rev.patinaAgeLabel && (
                        <span className="px-1.5 py-0.5 bg-[#EBE4D5]/70 rounded text-[10px] text-[#8B4513]">
                          {rev.patinaAgeLabel}
                        </span>
                      )}
                      <span>
                        {new Date(rev.createdAt).toLocaleDateString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric'
                        })}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Patina Photo Lightbox */}
        {lightboxPhotoUrl && (
          <div
            onClick={() => setLightboxPhotoUrl(null)}
            className="fixed inset-0 z-[60] bg-[#16120E]/85 flex items-center justify-center p-4"
          >
            <div className="relative max-w-2xl max-h-[85vh]" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => setLightboxPhotoUrl(null)}
                className="absolute -top-3 -right-3 p-1.5 rounded-full bg-white text-[#16120E] shadow-lg"
                aria-label="Close patina photo preview"
              >
                <X className="w-4 h-4" />
              </button>
              <img
                src={lightboxPhotoUrl}
                alt="Patron patina photo enlarged"
                className="max-w-full max-h-[80vh] rounded-lg border border-[#C5A059]/30 shadow-2xl object-contain"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
