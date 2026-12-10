import React, { useState, useEffect, useRef } from 'react';
import { X, Trash2, ArrowRight, CheckCircle2, Clock, Sparkles, AlertCircle, MapPin, Award, Building2 } from 'lucide-react';
import { CartItem, CustomerAddress, PatronLoyaltySummary, ProductColorVariant, PromoCode } from '../types/index.ts';
import {
  INDIAN_STATES_AND_UTS,
  coerceIndianPhoneInput,
  normalizeIndianState,
  validateIndianCheckoutFields,
  validateIndianGstin
} from '../lib/indianValidation.ts';
import { executeRecaptchaEnterprise, loadRecaptchaEnterpriseScript } from '../lib/recaptcha.ts';
import type { LegalPolicyTab } from './LegalPoliciesModal.tsx';
import { evaluatePromoForCart, normalizePromoCode } from '../utils/promoEngine.ts';

interface CatalogStockProduct {
  id: string;
  sku: string;
  gstRate?: number;
  stockCount?: number;
  inStock?: boolean;
  colorVariants?: ProductColorVariant[];
}

interface CartDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  items: CartItem[];
  products?: CatalogStockProduct[];
  onUpdateQty: (index: number, newQty: number) => void;
  onRemoveItem: (index: number) => void;
  onClearCart: () => void;
  patronEmail?: string;
  patronName?: string;
  authToken?: string;
  resumedEmail?: string;
  resumedCartId?: string;
  onStockLimitNotice?: (message: string) => void;
  onOpenPolicy?: (tab: LegalPolicyTab) => void;
}

export const CartDrawer: React.FC<CartDrawerProps> = ({
  isOpen,
  onClose,
  items,
  products = [],
  onUpdateQty,
  onRemoveItem,
  onClearCart,
  patronEmail = '',
  patronName = '',
  authToken = '',
  resumedEmail = '',
  resumedCartId,
  onStockLimitNotice,
  onOpenPolicy
}) => {
  const [email, setEmail] = useState(patronEmail || resumedEmail || '');
  const [phone, setPhone] = useState('+91 ');
  const [fullName, setFullName] = useState(patronName || '');
  const [street, setStreet] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [pincode, setPincode] = useState('');
  const [claimGstItc, setClaimGstItc] = useState(false);
  const [buyerCompanyName, setBuyerCompanyName] = useState('');
  const [buyerGstin, setBuyerGstin] = useState('');
  const [gateway, setGateway] = useState<'RAZORPAY' | 'STRIPE' | 'CASH_ON_DELIVERY'>('RAZORPAY');

  const [promoCode, setPromoCode] = useState('');
  const [appliedDiscount, setAppliedDiscount] = useState<{
    code: string;
    percent: number;
    promo?: PromoCode;
    scopeSummary?: string;
  } | null>(null);
  const [promoFeedback, setPromoFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isValidatingPromo, setIsValidatingPromo] = useState(false);
  const [gstRatePercent, setGstRatePercent] = useState(18);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [orderSuccess, setOrderSuccess] = useState<any | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [savedAddressAutoFilled, setSavedAddressAutoFilled] = useState(false);
  const [abandonNotice, setAbandonNotice] = useState<{ type: 'info' | 'error'; message: string } | null>(null);
  const [loyaltySummary, setLoyaltySummary] = useState<PatronLoyaltySummary | null>(null);
  const [useLoyaltyPoints, setUseLoyaltyPoints] = useState(false);
  const [loyaltyPointsInput, setLoyaltyPointsInput] = useState('');
  const hasEditedRef = useRef(false);

  const clearFieldError = (field: string) => {
    setFieldErrors(prev => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  // Sync email & fullName whenever authentication or resumed cart context changes
  useEffect(() => {
    hasEditedRef.current = false;
    setFieldErrors({});
    setSavedAddressAutoFilled(false);
    if (patronEmail) {
      setEmail(patronEmail);
      setFullName(patronName || '');
    } else if (resumedEmail) {
      setEmail(resumedEmail);
      setFullName('');
      setPhone('+91 ');
      setStreet('');
      setCity('');
      setState('');
      setPincode('');
    } else {
      setEmail('');
      setFullName('');
      setPhone('+91 ');
      setStreet('');
      setCity('');
      setState('');
      setPincode('');
    }
  }, [patronEmail, patronName, resumedEmail]);

  // Auto-fill registered patron shipping address, phone & live loyalty points balance when opening drawer
  useEffect(() => {
    if (!isOpen) {
      hasEditedRef.current = false;
      return;
    }
    if (!patronEmail || !authToken) {
      setLoyaltySummary(null);
      setUseLoyaltyPoints(false);
      setLoyaltyPointsInput('');
      return;
    }

    let cancelled = false;
    fetch('/api/patron/overview', {
      headers: { Authorization: `Bearer ${authToken}` }
    })
      .then(r => r.json())
      .then(data => {
        if (cancelled || !data?.success) return;
        if (data.loyalty) {
          setLoyaltySummary(data.loyalty);
        }
        if (hasEditedRef.current) return;
        const savedAddr = data.defaultAddress || data.patron?.defaultAddress;
        const savedName = data.patron?.fullName || patronName || '';
        const savedEmail = data.patron?.email || patronEmail;
        const rawPhone = savedAddr?.phone || data.patron?.phone || '';
        const formattedPhone = rawPhone ? coerceIndianPhoneInput(rawPhone) : '+91 ';

        if (savedName) setFullName(savedName);
        if (savedEmail) setEmail(savedEmail);
        setPhone(formattedPhone);

        if (savedAddr) {
          setStreet(savedAddr.street || '');
          setCity(savedAddr.city || '');
          setState(normalizeIndianState(savedAddr.state) || '');
          setPincode(savedAddr.pincode || '');
          setSavedAddressAutoFilled(true);
        }
        setFieldErrors({});
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isOpen, patronEmail, patronName, authToken]);

  // Sync public storefront GST rate & lazily inject Google reCAPTCHA Enterprise only when CartDrawer opens
  useEffect(() => {
    if (!isOpen) return;
    loadRecaptchaEnterpriseScript().catch(() => {});
    fetch('/api/storefront/config')
      .then(r => r.json())
      .then(data => {
        if (data?.success && typeof data.gstRatePercent === 'number') {
          setGstRatePercent(data.gstRatePercent);
        }
      })
      .catch(() => {});
  }, [isOpen]);

  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const promoEval =
    appliedDiscount?.promo && items.length > 0
      ? evaluatePromoForCart(
          appliedDiscount.promo,
          items.map((item) => ({
            productId: item.productId,
            sku: item.sku,
            productName: item.productName,
            variantId: item.variantId,
            variantSku: item.variantSku,
            colorName: item.colorName,
            unitPrice: item.unitPrice,
            quantity: item.quantity
          })),
          { products: products as any }
        )
      : null;

  const discountAmount = promoEval
    ? promoEval.valid
      ? promoEval.discountAmount
      : 0
    : appliedDiscount
    ? Math.round((subtotal * appliedDiscount.percent) / 100)
    : 0;
  const taxableBeforeLoyalty = Math.max(0, subtotal - discountAmount);
  const emailMatchesSignedInPatron = Boolean(
    authToken && patronEmail && email.trim().toLowerCase() === patronEmail.trim().toLowerCase()
  );
  const availableLoyaltyPoints = emailMatchesSignedInPatron ? (loyaltySummary?.availablePoints ?? 0) : 0;
  // GST-compliant valuation: Loyalty credit (1 pt = ₹1) reduces taxable value pre-GST,
  // capped at the pre-GST taxable amount after promo discounts.
  const maxRedeemablePoints = Math.min(availableLoyaltyPoints, Math.floor(taxableBeforeLoyalty));
  const parsedRequestedLoyalty = loyaltyPointsInput.trim() === ''
    ? 0
    : Math.max(0, Math.floor(Number(loyaltyPointsInput) || 0));
  const effectiveLoyaltyPointsRedeemed =
    useLoyaltyPoints && maxRedeemablePoints > 0
      ? Math.min(parsedRequestedLoyalty, maxRedeemablePoints)
      : 0;
  const loyaltyDiscountAmount = effectiveLoyaltyPointsRedeemed; // 1 Loyalty Point = ₹1 INR pre-GST credit
  const taxable = Math.max(0, taxableBeforeLoyalty - loyaltyDiscountAmount);

  const lineAfterPromos = items.map((item, idx) => {
    const lineSub = item.unitPrice * item.quantity;
    const linePromoDiscount =
      promoEval && promoEval.valid
        ? promoEval.lineDiscounts[idx] || 0
        : subtotal > 0
        ? lineSub * (discountAmount / subtotal)
        : 0;
    return Math.max(0, lineSub - linePromoDiscount);
  });
  const totalAfterPromo = lineAfterPromos.reduce((sum, val) => sum + val, 0);

  const lineLoyaltyDiscounts: number[] = new Array(items.length).fill(0);
  if (loyaltyDiscountAmount > 0 && totalAfterPromo > 0) {
    let remainingLoyalty = loyaltyDiscountAmount;
    let lastPositiveIdx = -1;
    for (let i = 0; i < items.length; i++) {
      if (lineAfterPromos[i] > 0) lastPositiveIdx = i;
    }
    for (let i = 0; i < items.length; i++) {
      const base = lineAfterPromos[i];
      if (base <= 0 || remainingLoyalty <= 0) continue;
      if (i === lastPositiveIdx) {
        lineLoyaltyDiscounts[i] = Math.min(base, remainingLoyalty);
      } else {
        const share = Math.min(base, Math.round((loyaltyDiscountAmount * base) / totalAfterPromo));
        lineLoyaltyDiscounts[i] = Math.min(share, remainingLoyalty);
      }
      remainingLoyalty -= lineLoyaltyDiscounts[i];
    }
    if (remainingLoyalty > 0) {
      for (let i = 0; i < items.length && remainingLoyalty > 0; i++) {
        const headroom = lineAfterPromos[i] - lineLoyaltyDiscounts[i];
        if (headroom > 0) {
          const add = Math.min(headroom, remainingLoyalty);
          lineLoyaltyDiscounts[i] += add;
          remainingLoyalty -= add;
        }
      }
    }
  }

  const appliedTaxRates = new Set<number>();
  const taxAmount = items.reduce((sum, item, idx) => {
    const liveProd = products.find(p => p.id === item.productId || p.sku === item.sku);
    const effectiveRate = typeof liveProd?.gstRate === 'number' ? liveProd.gstRate : gstRatePercent / 100;
    appliedTaxRates.add(Number((effectiveRate * 100).toFixed(2)));
    const lineNetTaxable = Math.max(0, lineAfterPromos[idx] - lineLoyaltyDiscounts[idx]);
    return sum + Math.round(lineNetTaxable * effectiveRate);
  }, 0);
  const taxLabel =
    appliedTaxRates.size === 1
      ? `GST (${Array.from(appliedTaxRates)[0]}% Statutory Rate)`
      : 'GST (SKU-Specific Statutory Rates)';
  const total = taxable + taxAmount;
  const estimatedPointsToEarn = Math.round(taxable * 0.05);

  // Persist cart state to backend whenever items or contact info change
  useEffect(() => {
    if (items.length > 0 && email.trim()) {
      fetch('/api/cart/persist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cartId: resumedCartId,
          email,
          phone,
          items,
          subtotal
        })
      }).catch(err => console.warn('Cart persistence error', err));
    }
  }, [items, email, phone, subtotal, resumedCartId]);

  // Clear applied promo if shopping bag becomes empty or no longer meets targeting/min-order rules
  useEffect(() => {
    if (items.length === 0) {
      setAppliedDiscount(null);
      setPromoCode('');
      setPromoFeedback(null);
      return;
    }
    if (appliedDiscount?.promo && promoEval && !promoEval.valid) {
      setAppliedDiscount(null);
      setPromoFeedback({
        type: 'error',
        message: promoEval.reason || `Promo code ${appliedDiscount.code} no longer applies to the items in your bag.`
      });
    }
  }, [items.length, promoEval?.valid, promoEval?.reason, appliedDiscount?.code]);

  const handleRemovePromo = () => {
    setAppliedDiscount(null);
    setPromoCode('');
    setPromoFeedback(null);
  };

  if (!isOpen) return null;

  const handleApplyPromo = async () => {
    const trimmed = promoCode.trim().toUpperCase();
    if (!trimmed) {
      setPromoFeedback({ type: 'error', message: 'Enter an incentive code to apply.' });
      return;
    }
    setPromoFeedback(null);
    setIsValidatingPromo(true);
    try {
      const recaptchaToken = await executeRecaptchaEnterprise('PROMO_VALIDATE');
      const res = await fetch('/api/checkout/validate-promo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: trimmed,
          subtotal,
          items,
          recaptchaToken,
          recaptchaAction: 'PROMO_VALIDATE'
        })
      });
      const data = await res.json();
      if (res.ok && data.valid) {
        const normalizedPromo = data.promo
          ? normalizePromoCode(data.promo)
          : normalizePromoCode({
              code: data.code,
              discountType: data.discountType || 'PERCENTAGE',
              discountValue: data.discountValue ?? data.discountPercent ?? 0,
              targetScope: data.targetScope || 'ALL_STOREFRONT',
              targetProductIds: data.targetProductIds,
              targetColorNames: data.targetColorNames,
              targetProductVariants: data.targetProductVariants,
              minOrderAmountInr: data.minOrderAmountInr,
              maxDiscountInr: data.maxDiscountInr,
              validFrom: data.validFrom,
              validUntil: data.validUntil,
              usageLimit: data.usageLimit,
              usedCount: data.usedCount,
              isActive: true,
              description: data.description
            });
        setAppliedDiscount({
          code: data.code,
          percent: data.discountPercent ?? 0,
          promo: normalizedPromo,
          scopeSummary: data.scopeSummary
        });
        const discountLabel =
          normalizedPromo.discountType === 'FLAT_INR'
            ? `₹${Math.round(data.discountAmount || normalizedPromo.discountValue).toLocaleString('en-IN')} off`
            : `${normalizedPromo.discountValue}% off (-₹${Math.round(data.discountAmount || 0).toLocaleString('en-IN')})`;
        const scopeLabel =
          data.targetScope && data.targetScope !== 'ALL_STOREFRONT' && data.scopeSummary
            ? ` · Applies to: ${data.scopeSummary}`
            : '';
        setPromoFeedback({
          type: 'success',
          message: `Promo code ${data.code} applied (${discountLabel}${scopeLabel}).`
        });
      } else {
        setAppliedDiscount(null);
        setPromoFeedback({
          type: 'error',
          message: data.error || 'Invalid or inactive promo code.'
        });
      }
    } catch {
      setPromoFeedback({ type: 'error', message: 'Could not validate promo code right now.' });
    } finally {
      setIsValidatingPromo(false);
    }
  };

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (items.length === 0) return;

    setCheckoutError(null);
    const check = validateIndianCheckoutFields({
      fullName,
      email,
      phone,
      street,
      city,
      state,
      pincode,
      country: 'India',
      ...(claimGstItc
        ? {
            buyerCompanyName,
            buyerGstin
          }
        : {})
    });

    if (!check.valid) {
      setFieldErrors(check.errors);
      setCheckoutError(check.firstError || 'Please complete all required Indian shipping fields.');
      return;
    }

    setFieldErrors({});
    setIsSubmitting(true);
    try {
      const shippingAddress: CustomerAddress = {
        id: `addr_${Date.now()}`,
        customerId: '',
        recipientName: check.normalized.fullName,
        phone: check.normalized.phone,
        street: check.normalized.street,
        city: check.normalized.city,
        state: check.normalized.state,
        pincode: check.normalized.pincode,
        country: 'India',
        isDefault: true,
        addressType: 'SHIPPING'
      };

      const recaptchaToken = await executeRecaptchaEnterprise('CHECKOUT');

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }

      const res = await fetch('/api/checkout/place-order', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          customerName: check.normalized.fullName,
          customerEmail: check.normalized.email,
          customerPhone: check.normalized.phone,
          items,
          subtotal,
          discountAmount: appliedDiscount ? discountAmount : 0,
          discountCode: appliedDiscount ? appliedDiscount.code : undefined,
          useLoyaltyPoints: useLoyaltyPoints && effectiveLoyaltyPointsRedeemed > 0,
          loyaltyPointsToRedeem: useLoyaltyPoints ? effectiveLoyaltyPointsRedeemed : 0,
          shippingAddress,
          billingAddress: shippingAddress,
          ...(check.normalized.buyerCompanyName
            ? { buyerCompanyName: check.normalized.buyerCompanyName }
            : {}),
          ...(check.normalized.buyerGstin ? { buyerGstin: check.normalized.buyerGstin } : {}),
          paymentGateway: gateway,
          recaptchaToken,
          recaptchaAction: 'CHECKOUT'
        })
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setOrderSuccess(data.order);
        if (data.loyaltySummary) {
          setLoyaltySummary(data.loyaltySummary);
        }
        setUseLoyaltyPoints(false);
        setLoyaltyPointsInput('');
        setClaimGstItc(false);
        setBuyerCompanyName('');
        setBuyerGstin('');
        handleRemovePromo();
        onClearCart();
      } else {
        if (data?.errors && typeof data.errors === 'object') {
          setFieldErrors(data.errors);
        }
        setCheckoutError(data.error || 'Failed to place order');
      }
    } catch (err: any) {
      setCheckoutError('Order placement failed: ' + err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSimulateAbandonment = async () => {
    if (items.length === 0) return;
    if (!email.trim()) {
      setAbandonNotice({
        type: 'error',
        message: 'Please enter a patron email address below before simulating cart abandonment.'
      });
      return;
    }

    try {
      // 1. Persist cart
      const persistRes = await fetch('/api/cart/persist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cartId: resumedCartId, email, phone, items, subtotal })
      });
      const persistData = await persistRes.json();
      if (!persistRes.ok || !persistData.success) {
        throw new Error(persistData.error || 'Failed to persist cart snapshot');
      }

      // 2. Trigger isolated non-financial cart abandonment simulator
      const simRes = await fetch('/api/cart/simulate-abandonment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cartId: persistData.cart?.id,
          email,
          phone,
          items
        })
      });
      if (!simRes.ok) {
        const simData = await simRes.json().catch(() => ({}));
        throw new Error(simData.message || simData.error || 'Abandonment simulation failed');
      }

      setAbandonNotice({
        type: 'info',
        message: `Cart for ${email} flagged abandoned! Check the Sales Pipeline Kanban.`
      });
      setTimeout(() => setAbandonNotice(null), 6000);
    } catch (e: any) {
      setAbandonNotice({
        type: 'error',
        message: 'Simulation error: ' + e.message
      });
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-[#16120E]/70 backdrop-blur-sm animate-fadeIn">
      <div className="absolute inset-y-0 right-0 max-w-full flex pl-10">
        <div className="w-screen max-w-lg bg-[#FAF7F2] text-[#221C16] shadow-2xl flex flex-col">
          {/* Header */}
          <div className="p-5 border-b border-[#221C16]/10 flex items-center justify-between">
            <div>
              <h2 className="font-display text-xl font-bold text-[#16120E]">Your Atelier Bag</h2>
              <span className="text-xs text-[#5C4D3E]">
                {items.length} {items.length === 1 ? 'handcrafted piece' : 'handcrafted pieces'}
              </span>
            </div>
            <button
              onClick={onClose}
              className="p-2 text-[#5C4D3E] hover:text-[#16120E] bg-[#EBE4D5]/80 hover:bg-[#EBE4D5] rounded-full transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Body Content */}
          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {orderSuccess ? (
              <div className="p-6 text-center space-y-4 bg-white rounded-xl border border-[#221C16]/10 shadow-sm">
                <CheckCircle2 className="w-12 h-12 text-[#1B332A] mx-auto" />
                <h3 className="font-display text-2xl font-bold text-[#16120E]">Order Confirmed</h3>
                <p className="text-sm text-[#5C4D3E]">
                  Order <strong className="font-mono text-[#16120E]">{orderSuccess.orderNumber}</strong>
                  {orderSuccess.invoiceNumber ? (
                    <>
                      {' '}· GST Invoice <strong className="font-mono text-[#16120E]">{orderSuccess.invoiceNumber}</strong>
                    </>
                  ) : null}{' '}
                  has been generated and dispatched to our master atelier workbench.
                </p>
                <div className="p-3 bg-[#FAF7F2] rounded border text-left text-xs font-mono space-y-1">
                  <div><strong>Order No.:</strong> {orderSuccess.orderNumber}</div>
                  {orderSuccess.invoiceNumber && (
                    <div><strong>GST Invoice:</strong> {orderSuccess.invoiceNumber}</div>
                  )}
                  <div><strong>AWB Tracking:</strong> {orderSuccess.awbNumber}</div>
                  <div><strong>Courier:</strong> {orderSuccess.courierPartner}</div>
                  <div><strong>Status:</strong> {orderSuccess.status}</div>
                  {Number(orderSuccess.loyaltyPointsRedeemed) > 0 && (
                    <div className="text-[#1B332A]">
                      <strong>Loyalty Redeemed:</strong> {orderSuccess.loyaltyPointsRedeemed.toLocaleString('en-IN')} pts (-₹{Number(orderSuccess.loyaltyDiscountAmount || orderSuccess.loyaltyPointsRedeemed).toLocaleString('en-IN')})
                    </div>
                  )}
                  <div><strong>Total Paid:</strong> ₹{orderSuccess.totalAmount.toLocaleString('en-IN')}</div>
                  {Number(orderSuccess.loyaltyPointsEarned) > 0 && (
                    <div className="text-[#8B4513] pt-1 border-t border-[#221C16]/10">
                      <strong>Loyalty Reward:</strong> +{orderSuccess.loyaltyPointsEarned.toLocaleString('en-IN')} pts (5% ex-GST · credits automatically after 10-day return period)
                    </div>
                  )}
                </div>
                <button
                  onClick={() => {
                    setOrderSuccess(null);
                    onClose();
                  }}
                  className="w-full py-2.5 px-4 text-xs font-semibold uppercase tracking-wider bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22]"
                >
                  Return to Storefront
                </button>
              </div>
            ) : items.length === 0 ? (
              <div className="text-center py-16 space-y-3">
                <p className="text-sm text-[#5C4D3E]">Your bag is presently empty.</p>
                <button
                  onClick={onClose}
                  className="text-xs uppercase tracking-widest font-bold text-[#8B4513] underline"
                >
                  Explore Leathercraft Collections
                </button>
              </div>
            ) : (
              <>
                {/* Notice / error banner for abandonment simulation */}
                {abandonNotice && (
                  <div
                    className={`p-3 rounded border text-xs font-medium flex items-center justify-between gap-2 ${
                      abandonNotice.type === 'error'
                        ? 'bg-red-50 border-red-200 text-red-900'
                        : 'bg-[#FAF7F2] border-[#8B4513]/40 text-[#8B4513]'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      {abandonNotice.type === 'error' ? (
                        <AlertCircle className="w-4 h-4 shrink-0" />
                      ) : (
                        <Clock className="w-4 h-4 shrink-0" />
                      )}
                      <span>{abandonNotice.message}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAbandonNotice(null)}
                      className="text-[11px] opacity-70 hover:opacity-100"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/* Items List */}
                <div className="space-y-3">
                  {items.map((item, idx) => {
                    const liveProd = products.find(p => p.id === item.productId || p.sku === item.sku);
                    const liveVariant = Array.isArray(liveProd?.colorVariants)
                      ? liveProd!.colorVariants!.find(
                          (v) =>
                            (item.variantSku && v.variantSku === item.variantSku) ||
                            (item.variantId && v.id === item.variantId)
                        )
                      : undefined;
                    const variantMax = liveVariant
                      ? typeof liveVariant.stockCount === 'number'
                        ? liveVariant.stockCount
                        : typeof liveVariant.puneStock === 'number' || typeof liveVariant.mumbaiStock === 'number'
                        ? (Number(liveVariant.puneStock) || 0) + (Number(liveVariant.mumbaiStock) || 0)
                        : undefined
                      : undefined;
                    const maxStock =
                      typeof variantMax === 'number'
                        ? variantMax
                        : typeof liveProd?.stockCount === 'number'
                        ? liveProd.stockCount
                        : Infinity;
                    const totalQtyForProduct = items
                      .filter((it) =>
                        liveVariant
                          ? it.productId === item.productId &&
                            (it.variantSku || '') === (item.variantSku || '')
                          : it.productId === item.productId
                      )
                      .reduce((s, it) => s + it.quantity, 0);
                    const atMaxStock = Number.isFinite(maxStock) && totalQtyForProduct >= maxStock;

                    return (
                      <div
                        key={idx}
                        className="p-3 bg-white rounded-lg border border-[#221C16]/10 flex gap-3.5 shadow-sm"
                      >
                        <img
                          src={item.imageUrl}
                          alt={item.productName}
                          referrerPolicy="no-referrer"
                          className="w-16 h-16 object-cover rounded bg-[#FAF7F2] shrink-0"
                        />
                        <div className="flex-1 min-w-0">
                          <h4 className="text-xs font-semibold text-[#16120E] truncate">
                            {item.productName}
                          </h4>
                          <div className="text-[11px] text-[#5C4D3E] font-mono mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span>
                              {item.leatherType === 'VEGETABLE_TANNED_HERITAGE' ? 'Heritage Hide' : 'Bio-Cactus'}
                            </span>
                            {item.colorName && (
                              <span className="inline-flex items-center gap-1 text-[#16120E]">
                                <span aria-hidden="true">·</span>
                                <span
                                  className="w-2.5 h-2.5 rounded-full border border-[#221C16]/25 inline-block shrink-0"
                                  style={{ backgroundColor: item.colorHex || '#8B4513' }}
                                />
                                <span>{item.colorName}</span>
                              </span>
                            )}
                          </div>

                          {item.monogram && (
                            <div className="text-[11px] text-[#8B4513] font-mono mt-0.5 flex items-center gap-1">
                              <Sparkles className="w-3 h-3 text-[#C5A059]" />
                              <span>Debossed: "{item.monogram}" ({item.foilStyle || 'GOLD_FOIL'})</span>
                            </div>
                          )}

                          <div className="flex items-center justify-between mt-2">
                            <span className="font-mono text-xs font-bold tabular-nums">
                              ₹{(item.unitPrice * item.quantity).toLocaleString('en-IN')}
                            </span>

                            <div className="flex items-center gap-2">
                              <div className="flex items-center border border-[#221C16]/20 rounded text-xs">
                                <button
                                  type="button"
                                  onClick={() => onUpdateQty(idx, Math.max(1, item.quantity - 1))}
                                  className="px-2 py-0.5 hover:bg-[#FAF7F2]"
                                >
                                  -
                                </button>
                                <span className="px-2 font-mono font-medium">{item.quantity}</span>
                                <button
                                  type="button"
                                  disabled={atMaxStock}
                                  title={atMaxStock ? 'Maximum quantity reached' : 'Increase quantity'}
                                  onClick={() => {
                                    if (atMaxStock) return;
                                    const nextTotal = totalQtyForProduct + 1;
                                    onUpdateQty(idx, item.quantity + 1);
                                    if (nextTotal >= maxStock && Number.isFinite(maxStock)) {
                                      onStockLimitNotice?.(`Reached maximum available quantity for ${item.productName}.`);
                                    }
                                  }}
                                  className={`px-2 py-0.5 ${
                                    atMaxStock ? 'opacity-40 cursor-not-allowed bg-[#FAF7F2]/60' : 'hover:bg-[#FAF7F2]'
                                  }`}
                                >
                                  +
                                </button>
                              </div>

                              <button
                                type="button"
                                onClick={() => onRemoveItem(idx)}
                                className="text-red-700/80 hover:text-red-800 p-1"
                                title="Remove item"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {promoEval?.valid && promoEval.matchedLineIndices.includes(idx) && (promoEval.lineDiscounts[idx] || 0) > 0 && (
                            <div className="mt-1.5 inline-block px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono text-emerald-800">
                              Promo {appliedDiscount?.code}: -₹{Math.round(promoEval.lineDiscounts[idx]).toLocaleString('en-IN')}
                            </div>
                          )}

                          {atMaxStock && Number.isFinite(maxStock) && (
                            <div className="mt-1.5 text-[10px] font-mono text-amber-800">
                              Maximum available quantity reached
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Promo Code Input */}
                <div className="space-y-2">
                  <div className="p-3 bg-white rounded-lg border border-[#221C16]/10 flex gap-2">
                    <input
                      type="text"
                      value={promoCode}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setPromoCode(nextVal);
                        if (appliedDiscount && nextVal.trim().toUpperCase() !== appliedDiscount.code) {
                          setAppliedDiscount(null);
                          if (promoFeedback?.type === 'success') {
                            setPromoFeedback(null);
                          }
                        }
                      }}
                      placeholder="Incentive Code (e.g. HEIRLOOM10)"
                      className="flex-1 px-3 py-1.5 text-xs font-mono uppercase bg-[#FAF7F2] border border-[#221C16]/15 rounded focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={isValidatingPromo}
                      onClick={handleApplyPromo}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-[#221C16] hover:bg-[#342B22] rounded transition-colors shrink-0 disabled:opacity-60"
                    >
                      {isValidatingPromo ? '...' : 'Apply'}
                    </button>
                  </div>
                  {promoFeedback && (
                    <div
                      className={`p-2.5 rounded border text-xs flex items-center justify-between gap-2 ${
                        promoFeedback.type === 'success'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-red-50 border-red-200 text-red-900'
                      }`}
                    >
                      <span>{promoFeedback.message}</span>
                      <button
                        type="button"
                        onClick={promoFeedback.type === 'success' ? handleRemovePromo : () => setPromoFeedback(null)}
                        className="text-[11px] font-semibold underline opacity-80 hover:opacity-100 shrink-0"
                      >
                        {promoFeedback.type === 'success' ? 'Remove Coupon' : 'Dismiss'}
                      </button>
                    </div>
                  )}
                </div>

                {/* Atelier Loyalty Points Redemption Choice */}
                <div className="p-3.5 bg-white rounded-lg border border-[#C5A059]/40 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Award className="w-4 h-4 text-[#8B4513] shrink-0" />
                      <div>
                        <div className="text-xs font-semibold text-[#16120E]">
                          Atelier Loyalty Points
                        </div>
                        <div className="text-[10px] text-[#5C4D3E]">
                          1 pt = ₹1 · Earn 5% ex-GST after 10-day return period · Valid 1 year
                        </div>
                      </div>
                    </div>
                    {authToken && patronEmail && (
                      <span className="font-mono text-xs font-bold text-[#8B4513] shrink-0">
                        {availableLoyaltyPoints.toLocaleString('en-IN')} pts
                      </span>
                    )}
                  </div>

                  {!authToken || !patronEmail ? (
                    <p className="text-[11px] text-[#5C4D3E] bg-[#FAF7F2] px-2.5 py-2 rounded border border-[#221C16]/10">
                      Sign in to your Patron Account to view and redeem your personal loyalty points on this order.
                    </p>
                  ) : !emailMatchesSignedInPatron ? (
                    <p className="text-[11px] text-amber-900 bg-amber-50 px-2.5 py-2 rounded border border-amber-200">
                      Use your signed-in email (<span className="font-mono">{patronEmail}</span>) below to redeem your loyalty points.
                    </p>
                  ) : maxRedeemablePoints > 0 ? (
                    <div className="space-y-2">
                      <label className="flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={useLoyaltyPoints}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setUseLoyaltyPoints(checked);
                            if (checked) {
                              setLoyaltyPointsInput(String(maxRedeemablePoints));
                            } else {
                              setLoyaltyPointsInput('');
                            }
                          }}
                          className="w-4 h-4 accent-[#8B4513] rounded"
                        />
                        <span className="text-xs font-medium text-[#16120E]">
                          Use my Loyalty Points on this purchase (up to ₹{maxRedeemablePoints.toLocaleString('en-IN')} pre-GST credit)
                        </span>
                      </label>

                      {useLoyaltyPoints && (
                        <div className="flex items-center gap-2 pt-1">
                          <input
                            type="number"
                            min={0}
                            max={maxRedeemablePoints}
                            step={1}
                            value={loyaltyPointsInput}
                            onChange={(e) => {
                              const raw = e.target.value.replace(/[^\d]/g, '');
                              if (raw === '') {
                                setLoyaltyPointsInput('');
                                return;
                              }
                              const num = Math.min(maxRedeemablePoints, Math.max(0, parseInt(raw, 10)));
                              setLoyaltyPointsInput(String(num));
                            }}
                            placeholder={`0 - ${maxRedeemablePoints}`}
                            className="w-32 px-2.5 py-1.5 text-xs font-mono bg-[#FAF7F2] border border-[#221C16]/20 rounded focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setLoyaltyPointsInput(String(maxRedeemablePoints))}
                            className="px-2.5 py-1.5 text-[11px] font-semibold text-[#8B4513] bg-[#FAF7F2] border border-[#8B4513]/30 rounded hover:bg-[#EBE4D5]/60"
                          >
                            Use Max ({maxRedeemablePoints.toLocaleString('en-IN')})
                          </button>
                          <span className="text-[11px] font-mono text-[#1B332A] font-semibold ml-auto">
                            -₹{loyaltyDiscountAmount.toLocaleString('en-IN')}
                          </span>
                        </div>
                      )}

                      {loyaltySummary && loyaltySummary.expiringSoonPoints > 0 && loyaltySummary.nextExpiryDate && (
                        <div className="text-[10px] font-mono text-amber-800">
                          {loyaltySummary.expiringSoonPoints.toLocaleString('en-IN')} pts expiring on {loyaltySummary.nextExpiryDate.slice(0, 10)} (oldest points redeemed first)
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-[11px] text-[#5C4D3E] bg-[#FAF7F2] px-2.5 py-2 rounded border border-[#221C16]/10">
                      0 redeemable points currently available
                      {loyaltySummary && loyaltySummary.pendingPoints > 0
                        ? ` (${loyaltySummary.pendingPoints.toLocaleString('en-IN')} pts pending 10-day return period)`
                        : ''}.
                    </div>
                  )}
                </div>

                {/* Checkout Error Banner */}
                {checkoutError && (
                  <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-900 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{checkoutError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCheckoutError(null)}
                      className="text-[11px] opacity-70 hover:opacity-100 shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/* Checkout Shipping & Payment Form */}
                <form noValidate onSubmit={handleCheckout} className="space-y-4 pt-2 border-t border-[#221C16]/10">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold uppercase tracking-wider text-[#16120E]">
                      Shipping & Patron Information
                    </div>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#FAF7F2] border border-[#221C16]/15 text-[10px] font-mono text-[#5C4D3E]">
                      <MapPin className="w-3 h-3 text-[#8B4513]" />
                      India Only
                    </span>
                  </div>

                  {savedAddressAutoFilled && (
                    <div className="px-3 py-2 rounded bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Auto-filled from your saved patron delivery address.</span>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] text-[#5C4D3E] mb-1">Full Name *</label>
                      <input
                        type="text"
                        required
                        placeholder="Full name"
                        value={fullName}
                        onChange={(e) => {
                          hasEditedRef.current = true;
                          setFullName(e.target.value);
                          clearFieldError('fullName');
                        }}
                        className={`w-full px-2.5 py-1.5 text-xs bg-white border rounded ${
                          fieldErrors.fullName ? 'border-red-500' : 'border-[#221C16]/20'
                        }`}
                      />
                      {fieldErrors.fullName && (
                        <p className="mt-0.5 text-[10px] text-red-700">{fieldErrors.fullName}</p>
                      )}
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#5C4D3E] mb-1">Phone (+91 · 10 digits) *</label>
                      <input
                        type="tel"
                        required
                        placeholder="+91 98201 12345"
                        value={phone}
                        onChange={(e) => {
                          hasEditedRef.current = true;
                          setPhone(coerceIndianPhoneInput(e.target.value));
                          clearFieldError('phone');
                        }}
                        className={`w-full px-2.5 py-1.5 text-xs font-mono bg-white border rounded ${
                          fieldErrors.phone ? 'border-red-500' : 'border-[#221C16]/20'
                        }`}
                      />
                      {fieldErrors.phone && (
                        <p className="mt-0.5 text-[10px] text-red-700">{fieldErrors.phone}</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">Patron Email *</label>
                    <input
                      type="email"
                      required
                      placeholder="you@domain.com"
                      value={email}
                      onChange={(e) => {
                        hasEditedRef.current = true;
                        setEmail(e.target.value);
                        clearFieldError('email');
                      }}
                      className={`w-full px-2.5 py-1.5 text-xs bg-white border rounded ${
                        fieldErrors.email ? 'border-red-500' : 'border-[#221C16]/20'
                      }`}
                    />
                    {fieldErrors.email && (
                      <p className="mt-0.5 text-[10px] text-red-700">{fieldErrors.email}</p>
                    )}
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">Street Address *</label>
                    <input
                      type="text"
                      required
                      placeholder="House / Building, Street, Locality"
                      value={street}
                      onChange={(e) => {
                        hasEditedRef.current = true;
                        setStreet(e.target.value);
                        clearFieldError('street');
                      }}
                      className={`w-full px-2.5 py-1.5 text-xs bg-white border rounded ${
                        fieldErrors.street ? 'border-red-500' : 'border-[#221C16]/20'
                      }`}
                    />
                    {fieldErrors.street && (
                      <p className="mt-0.5 text-[10px] text-red-700">{fieldErrors.street}</p>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] text-[#5C4D3E] mb-1">City *</label>
                      <input
                        type="text"
                        required
                        placeholder="City"
                        value={city}
                        onChange={(e) => {
                          hasEditedRef.current = true;
                          setCity(e.target.value);
                          clearFieldError('city');
                        }}
                        className={`w-full px-2 py-1.5 text-xs bg-white border rounded ${
                          fieldErrors.city ? 'border-red-500' : 'border-[#221C16]/20'
                        }`}
                      />
                      {fieldErrors.city && (
                        <p className="mt-0.5 text-[10px] text-red-700">{fieldErrors.city}</p>
                      )}
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#5C4D3E] mb-1">State *</label>
                      <select
                        required
                        value={state}
                        onChange={(e) => {
                          hasEditedRef.current = true;
                          setState(e.target.value);
                          clearFieldError('state');
                        }}
                        className={`w-full px-2 py-1.5 text-xs bg-white border rounded ${
                          fieldErrors.state ? 'border-red-500' : 'border-[#221C16]/20'
                        }`}
                      >
                        <option value="">Select State</option>
                        {INDIAN_STATES_AND_UTS.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                      {fieldErrors.state && (
                        <p className="mt-0.5 text-[10px] text-red-700">{fieldErrors.state}</p>
                      )}
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#5C4D3E] mb-1">PIN Code *</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        required
                        placeholder="411057"
                        value={pincode}
                        onChange={(e) => {
                          hasEditedRef.current = true;
                          setPincode(e.target.value.replace(/\D/g, '').slice(0, 6));
                          clearFieldError('pincode');
                        }}
                        className={`w-full px-2 py-1.5 text-xs font-mono bg-white border rounded ${
                          fieldErrors.pincode ? 'border-red-500' : 'border-[#221C16]/20'
                        }`}
                      />
                      {fieldErrors.pincode && (
                        <p className="mt-0.5 text-[10px] text-red-700">{fieldErrors.pincode}</p>
                      )}
                    </div>
                  </div>

                  {/* Optional B2B GST Input Tax Credit (Company Name & 15-Digit GSTIN) */}
                  <div className="p-3 bg-white rounded-lg border border-[#221C16]/15 space-y-2.5">
                    <label className="flex items-center justify-between gap-2 cursor-pointer">
                      <span className="flex items-center gap-2 text-xs font-semibold text-[#16120E]">
                        <Building2 className="w-3.5 h-3.5 text-[#8B4513] shrink-0" />
                        <span>Claim GST Input Tax Credit (B2B Invoice)</span>
                      </span>
                      <input
                        type="checkbox"
                        checked={claimGstItc}
                        onChange={(e) => {
                          const enabled = e.target.checked;
                          setClaimGstItc(enabled);
                          if (!enabled) {
                            clearFieldError('buyerCompanyName');
                            clearFieldError('buyerGstin');
                          }
                        }}
                        className="w-3.5 h-3.5 accent-[#8B4513] rounded"
                      />
                    </label>
                    <p className="text-[10.5px] text-[#5C4D3E] leading-relaxed">
                      Optional for corporate &amp; business purchases. Your legal entity name and verified 15-digit GSTIN will be printed on the Tax Invoice for ITC claims.
                    </p>

                    {claimGstItc && (() => {
                      const liveGstinCheck = buyerGstin.trim() ? validateIndianGstin(buyerGstin) : null;
                      return (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-[#221C16]/10">
                          <div>
                            <label className="block text-[11px] text-[#5C4D3E] mb-1">
                              Company / Legal Entity Name {buyerGstin.trim() ? '*' : ''}
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. Acme Ventures Pvt. Ltd."
                              value={buyerCompanyName}
                              onChange={(e) => {
                                setBuyerCompanyName(e.target.value);
                                clearFieldError('buyerCompanyName');
                              }}
                              className={`w-full px-2.5 py-1.5 text-xs bg-[#FAF7F2] border rounded ${
                                fieldErrors.buyerCompanyName ? 'border-red-500' : 'border-[#221C16]/20'
                              }`}
                            />
                            {fieldErrors.buyerCompanyName && (
                              <p className="mt-0.5 text-[10px] text-red-700">{fieldErrors.buyerCompanyName}</p>
                            )}
                          </div>
                          <div>
                            <label className="block text-[11px] text-[#5C4D3E] mb-1">
                              15-Digit Buyer GSTIN
                            </label>
                            <input
                              type="text"
                              maxLength={15}
                              placeholder="27AABCB1234F1Z5"
                              value={buyerGstin}
                              onChange={(e) => {
                                setBuyerGstin(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 15));
                                clearFieldError('buyerGstin');
                              }}
                              className={`w-full px-2.5 py-1.5 text-xs font-mono uppercase bg-[#FAF7F2] border rounded ${
                                fieldErrors.buyerGstin || (liveGstinCheck && !liveGstinCheck.valid && buyerGstin.length === 15)
                                  ? 'border-red-500'
                                  : liveGstinCheck?.valid && liveGstinCheck.normalized
                                  ? 'border-emerald-600'
                                  : 'border-[#221C16]/20'
                              }`}
                            />
                            {fieldErrors.buyerGstin ? (
                              <p className="mt-0.5 text-[10px] text-red-700">{fieldErrors.buyerGstin}</p>
                            ) : liveGstinCheck?.normalized ? (
                              liveGstinCheck.valid ? (
                                <p className="mt-0.5 text-[10px] text-emerald-800 font-medium">
                                  Verified GSTIN · {liveGstinCheck.stateCode} – {liveGstinCheck.stateName}
                                </p>
                              ) : buyerGstin.length === 15 ? (
                                <p className="mt-0.5 text-[10px] text-red-700">{liveGstinCheck.error}</p>
                              ) : (
                                <p className="mt-0.5 text-[10px] text-[#5C4D3E] font-mono">
                                  {buyerGstin.length}/15 characters
                                </p>
                              )
                            ) : null}
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Payment Gateway Selector */}
                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1.5 font-semibold">
                      Payment Integration Layer (Sandboxed Gateway)
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => setGateway('RAZORPAY')}
                        className={`py-2 px-2 text-center rounded border text-xs font-medium transition-all ${
                          gateway === 'RAZORPAY'
                            ? 'border-[#0C2340] bg-[#0C2340] text-white'
                            : 'border-[#221C16]/15 bg-white text-[#5C4D3E]'
                        }`}
                      >
                        Razorpay
                      </button>
                      <button
                        type="button"
                        onClick={() => setGateway('STRIPE')}
                        className={`py-2 px-2 text-center rounded border text-xs font-medium transition-all ${
                          gateway === 'STRIPE'
                            ? 'border-[#635BFF] bg-[#635BFF] text-white'
                            : 'border-[#221C16]/15 bg-white text-[#5C4D3E]'
                        }`}
                      >
                        Stripe
                      </button>
                      <button
                        type="button"
                        onClick={() => setGateway('CASH_ON_DELIVERY')}
                        className={`py-2 px-2 text-center rounded border text-xs font-medium transition-all ${
                          gateway === 'CASH_ON_DELIVERY'
                            ? 'border-[#8B4513] bg-[#8B4513] text-white'
                            : 'border-[#221C16]/15 bg-white text-[#5C4D3E]'
                        }`}
                      >
                        COD Verified
                      </button>
                    </div>
                  </div>

                  {/* Price Breakdown */}
                  <div className="p-3.5 bg-white rounded-lg border border-[#221C16]/10 space-y-1.5 text-xs">
                    <div className="flex justify-between text-[#5C4D3E]">
                      <span>Subtotal</span>
                      <span className="font-mono tabular-nums">₹{subtotal.toLocaleString('en-IN')}</span>
                    </div>
                    {appliedDiscount && discountAmount > 0 && (
                      <div className="space-y-0.5 text-[#1B332A]">
                        <div className="flex justify-between items-center font-medium gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="truncate">Bespoke Discount ({appliedDiscount.code})</span>
                            <button
                              type="button"
                              onClick={handleRemovePromo}
                              className="text-[11px] font-semibold text-red-800 hover:text-red-900 underline shrink-0"
                            >
                              Remove
                            </button>
                          </div>
                          <span className="font-mono tabular-nums shrink-0">-₹{discountAmount.toLocaleString('en-IN')}</span>
                        </div>
                        {appliedDiscount.scopeSummary && appliedDiscount.promo?.targetScope !== 'ALL_STOREFRONT' && (
                          <div className="text-[10px] font-mono text-[#5C4D3E]">
                            Eligible items: {appliedDiscount.scopeSummary}
                          </div>
                        )}
                      </div>
                    )}
                    {loyaltyDiscountAmount > 0 && (
                      <div className="flex justify-between text-[#1B332A] font-medium">
                        <span>Loyalty Credit ({effectiveLoyaltyPointsRedeemed.toLocaleString('en-IN')} pts)</span>
                        <span className="font-mono tabular-nums">-₹{loyaltyDiscountAmount.toLocaleString('en-IN')}</span>
                      </div>
                    )}
                    {(discountAmount > 0 || loyaltyDiscountAmount > 0) && (
                      <div className="flex justify-between text-[#16120E] font-medium pt-1 border-t border-dashed border-[#221C16]/10">
                        <span>Taxable Value</span>
                        <span className="font-mono tabular-nums">₹{taxable.toLocaleString('en-IN')}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-[#5C4D3E]">
                      <span>{taxLabel}</span>
                      <span className="font-mono tabular-nums">₹{taxAmount.toLocaleString('en-IN')}</span>
                    </div>
                    <div className="flex justify-between text-[#5C4D3E]">
                      <span>Insured Express Delivery</span>
                      <span className="text-[#1B332A] font-semibold">Complimentary</span>
                    </div>
                    <div className="pt-2 border-t border-[#221C16]/10 flex justify-between font-bold text-sm text-[#16120E]">
                      <span>Total Amount</span>
                      <span className="font-mono tabular-nums">₹{total.toLocaleString('en-IN')}</span>
                    </div>
                    {estimatedPointsToEarn > 0 && (
                      <div className="pt-1.5 border-t border-dashed border-[#221C16]/10 flex justify-between items-center text-[11px] text-[#8B4513]">
                        <span>Loyalty Points to Earn (5% ex-GST · after 10-day return window)</span>
                        <span className="font-mono font-bold tabular-nums shrink-0 ml-2">
                          +{estimatedPointsToEarn.toLocaleString('en-IN')} pts
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full py-3 px-4 text-xs font-semibold uppercase tracking-wider text-white bg-[#221C16] hover:bg-[#342B22] rounded-lg transition-colors shadow-md flex items-center justify-center gap-2"
                  >
                    <span>{isSubmitting ? 'Authorizing Payment...' : `Complete Order · ₹${total.toLocaleString('en-IN')}`}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  {onOpenPolicy && (
                    <div className="text-[11px] text-[#5C4D3E] text-center leading-relaxed pt-1">
                      By completing this order, you agree to our{' '}
                      <button
                        type="button"
                        onClick={() => onOpenPolicy('TERMS')}
                        className="underline hover:text-[#8B4513]"
                      >
                        Terms &amp; Conditions
                      </button>
                      ,{' '}
                      <button
                        type="button"
                        onClick={() => onOpenPolicy('RETURNS')}
                        className="underline hover:text-[#8B4513]"
                      >
                        10-Day Return &amp; Exchange Policy
                      </button>
                      ,{' '}
                      <button
                        type="button"
                        onClick={() => onOpenPolicy('SHIPPING')}
                        className="underline hover:text-[#8B4513]"
                      >
                        Shipping Policy
                      </button>
                      , and{' '}
                      <button
                        type="button"
                        onClick={() => onOpenPolicy('PRIVACY')}
                        className="underline hover:text-[#8B4513]"
                      >
                        Privacy Policy
                      </button>
                      .
                    </div>
                  )}

                  {/* Abandonment Simulator Button */}
                  <button
                    type="button"
                    onClick={handleSimulateAbandonment}
                    className="w-full py-2 px-3 text-[11px] text-[#8B4513] border border-[#8B4513]/30 rounded hover:bg-[#8B4513]/5 transition-colors flex items-center justify-center gap-1.5"
                    title="Simulate patron leaving cart without buying to verify CRM Kanban trigger"
                  >
                    <Clock className="w-3.5 h-3.5 text-[#8B4513]" />
                    <span>Test Idle Cart Abandonment (Triggers CRM Kanban)</span>
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
