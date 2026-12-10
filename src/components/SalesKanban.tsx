import React, { useState, useEffect } from 'react';
import {
  Sparkles,
  Clock,
  Plus,
  AlertCircle,
  PackageCheck,
  Trash2,
  GripVertical,
  Mail,
  MessageCircle
} from 'lucide-react';
import { CorporateGiftingLead, CorporateGiftingLeadItem, CartRecord, ProductColorVariant } from '../types/index.ts';

type AbandonedBoardStage = 'DETECTED' | 'EMAIL_SENT' | 'WHATSAPP_SENT' | 'RECOVERED';
type LeadBoardStage = 'NEW_LEAD' | 'SWATCH_DISPATCHED' | 'QUOTE_ISSUED' | 'ORDER_CONFIRMED';

const ABANDONED_STAGE_LABELS: Record<AbandonedBoardStage, string> = {
  DETECTED: '01. Idle Detected',
  EMAIL_SENT: '02. Email Dispatched',
  WHATSAPP_SENT: '03. WhatsApp Follow-Up',
  RECOVERED: '04. Recovered'
};

interface CatalogProductOption {
  id: string;
  sku: string;
  name: string;
  price: number;
  stockCount?: number;
  colorVariants?: ProductColorVariant[];
}

interface SalesKanbanProps {
  authToken: string;
  canPushToErp?: boolean;
}

export const SalesKanban: React.FC<SalesKanbanProps> = ({ authToken, canPushToErp = true }) => {
  const [pipeline, setPipeline] = useState<{
    corporateLeads: CorporateGiftingLead[];
    abandonedCarts: CartRecord[];
  }>({ corporateLeads: [], abandonedCarts: [] });
  const [catalogProducts, setCatalogProducts] = useState<CatalogProductOption[]>([]);

  const [isLoading, setIsLoading] = useState(false);
  const [triggeringAction, setTriggeringAction] = useState<{ cartId: string; channel: 'EMAIL' | 'WHATSAPP' } | null>(null);
  const [confirmDeleteCartId, setConfirmDeleteCartId] = useState<string | null>(null);
  const [deletingCartId, setDeletingCartId] = useState<string | null>(null);
  const [movingCartId, setMovingCartId] = useState<string | null>(null);
  const [draggingCartId, setDraggingCartId] = useState<string | null>(null);
  const [dragOverCartStage, setDragOverCartStage] = useState<AbandonedBoardStage | null>(null);
  const [draggingLeadId, setDraggingLeadId] = useState<string | null>(null);
  const [dragOverLeadStage, setDragOverLeadStage] = useState<LeadBoardStage | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [recoveryFeedback, setRecoveryFeedback] = useState<{ type: 'success' | 'warning' | 'info' | 'error'; message: string } | null>(null);

  // Live 30s ticker so cooldown buttons automatically re-enable as soon as the 2-hour window expires
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const isValidContactEmail = (email?: string) => {
    const clean = (email || '').trim();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean);
  };

  const isValidIndianMobile = (phone?: string) => {
    const digits = (phone || '').replace(/[^\d]/g, '');
    const normalized = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
    return /^[6-9]\d{9}$/.test(normalized);
  };

  const getCooldownInfo = (lastTriggerAt?: string, nowMs: number = nowTick) => {
    if (!lastTriggerAt) return { active: false, remainingMs: 0, label: '2h cooldown window', shortRemaining: '' };
    const twoHoursMs = 2 * 60 * 60 * 1000;
    const triggerMs = new Date(lastTriggerAt).getTime();
    if (!Number.isFinite(triggerMs)) {
      return { active: false, remainingMs: 0, label: '2h cooldown window', shortRemaining: '' };
    }
    const elapsedMs = nowMs - triggerMs;
    const remainingMs = twoHoursMs - elapsedMs;
    if (remainingMs <= 0) {
      return {
        active: false,
        remainingMs: 0,
        label: '2h cooldown complete — ready for follow-up',
        shortRemaining: ''
      };
    }
    const totalMins = Math.ceil(remainingMs / 60000);
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    const formatted = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
    return {
      active: true,
      remainingMs,
      label: `Cooldown Active (${formatted} left of 2h)`,
      shortRemaining: formatted
    };
  };

  // New Lead Modal state
  const [showAddLead, setShowAddLead] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [leadEmail, setLeadEmail] = useState('');
  const [leadPhone, setLeadPhone] = useState('');
  const [quantity, setQuantity] = useState(10);
  const [dealValue, setDealValue] = useState(42000);
  const [interestCategory, setInterestCategory] = useState<'TRANSIT_FOLIOS' | 'EVERYDAY_CARRY'>('TRANSIT_FOLIOS');
  const [newLeadItems, setNewLeadItems] = useState<CorporateGiftingLeadItem[]>([]);

  // Push to ERP Sales Order Confirmation Modal state
  const [pushModalLead, setPushModalLead] = useState<CorporateGiftingLead | null>(null);
  const [pushItems, setPushItems] = useState<CorporateGiftingLeadItem[]>([]);
  const [isPushingOrder, setIsPushingOrder] = useState(false);

  const fetchPipeline = async () => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/crm/kanban', {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data = await res.json();
      if (data.success) {
        setPipeline(data.pipeline);
      }
    } catch (e) {
      console.warn('Failed to load Kanban', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetch('/api/catalog', {
      headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined
    })
      .then(r => r.json())
      .then(data => {
        if (data?.success && Array.isArray(data.catalog?.products)) {
          setCatalogProducts(data.catalog.products);
        }
      })
      .catch(() => {});
  }, [authToken]);

  useEffect(() => {
    if (authToken) {
      fetchPipeline();
    }
  }, [authToken]);

  const handleTriggerRecovery = async (cartId: string, channel: 'EMAIL' | 'WHATSAPP') => {
    setTriggeringAction({ cartId, channel });
    try {
      const res = await fetch('/api/crm/cart-recovery/trigger', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({ cartId, channel })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setRecoveryFeedback({
          type: 'error',
          message: data.error || data.message || `Recovery ${channel.toLowerCase()} dispatch failed.`
        });
        return;
      }

      const mode = data.deliveryMode || data.delivery?.mode || 'SANDBOX_FALLBACK';
      const msgId = data.messageId || data.delivery?.messageId || '';
      const reason = data.fallbackReason || data.delivery?.fallbackReason || '';
      const stageDestLabel = channel === 'WHATSAPP' ? 'WhatsApp Follow-Up' : 'Email Dispatched';

      if (mode === 'LIVE') {
        setRecoveryFeedback({
          type: 'success',
          message: `LIVE ${channel} dispatched to ${
            channel === 'WHATSAPP' ? data.cart?.phone || data.cart?.email || 'patron' : data.cart?.email || 'patron'
          } (Message ID: ${msgId}). Card moved to ${stageDestLabel}.`
        });
      } else {
        const configHint =
          channel === 'WHATSAPP'
            ? 'Configure WHATSAPP_API_TOKEN / WHATSAPP_PHONE_NUMBER_ID to deliver live WhatsApp messages.'
            : 'Configure SMTP_HOST / SMTP_USER / SMTP_PASS to deliver live emails.';
        setRecoveryFeedback({
          type: 'warning',
          message: `Card moved to ${stageDestLabel} in SANDBOX_FALLBACK mode${reason ? ` (${reason})` : ''}. ${configHint}`
        });
      }

      setNowTick(Date.now());
      await fetchPipeline();
      setTimeout(() => setRecoveryFeedback(null), 7000);
    } catch (e: any) {
      setRecoveryFeedback({ type: 'error', message: 'Recovery dispatch failed: ' + e.message });
    } finally {
      setTriggeringAction(null);
    }
  };

  const handleMoveCartStage = async (cartId: string, targetStage: AbandonedBoardStage) => {
    const existing = pipeline.abandonedCarts.find((c) => c.id === cartId);
    if (!existing || existing.recoveryStage === targetStage) return;

    const previousStage = existing.recoveryStage;
    setMovingCartId(cartId);
    setConfirmDeleteCartId(null);

    // Optimistic board update for instant drag-and-drop response
    setPipeline((prev) => ({
      ...prev,
      abandonedCarts: prev.abandonedCarts.map((c) =>
        c.id === cartId ? { ...c, recoveryStage: targetStage } : c
      )
    }));

    try {
      const res = await fetch(`/api/crm/abandoned-carts/${encodeURIComponent(cartId)}/stage`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({ recoveryStage: targetStage })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setPipeline((prev) => ({
          ...prev,
          abandonedCarts: prev.abandonedCarts.map((c) =>
            c.id === cartId ? { ...c, recoveryStage: previousStage } : c
          )
        }));
        setRecoveryFeedback({
          type: 'error',
          message: data.error || 'Failed to move card to the selected column.'
        });
        return;
      }

      if (data.cart) {
        setPipeline((prev) => ({
          ...prev,
          abandonedCarts: prev.abandonedCarts.map((c) => (c.id === cartId ? data.cart : c))
        }));
      }
      setRecoveryFeedback({
        type: 'info',
        message: `Moved ${existing.email || existing.phone || 'card'} to ${ABANDONED_STAGE_LABELS[targetStage]}.`
      });
      setTimeout(() => setRecoveryFeedback(null), 4000);
    } catch (e: any) {
      setPipeline((prev) => ({
        ...prev,
        abandonedCarts: prev.abandonedCarts.map((c) =>
          c.id === cartId ? { ...c, recoveryStage: previousStage } : c
        )
      }));
      setRecoveryFeedback({ type: 'error', message: 'Failed to move card: ' + e.message });
    } finally {
      setMovingCartId(null);
    }
  };

  const handleDropCartOnStage = (e: React.DragEvent<HTMLDivElement>, targetStage: AbandonedBoardStage) => {
    e.preventDefault();
    const cartId = e.dataTransfer.getData('text/bvl-cart-id') || draggingCartId;
    setDraggingCartId(null);
    setDragOverCartStage(null);
    if (cartId) {
      handleMoveCartStage(cartId, targetStage);
    }
  };

  const handleDropLeadOnStage = (e: React.DragEvent<HTMLDivElement>, targetStage: LeadBoardStage) => {
    e.preventDefault();
    const leadId = e.dataTransfer.getData('text/bvl-lead-id') || draggingLeadId;
    setDraggingLeadId(null);
    setDragOverLeadStage(null);
    if (!leadId) return;
    const lead = pipeline.corporateLeads.find((l) => l.id === leadId);
    if (!lead) return;
    if (lead.status === targetStage || (targetStage === 'ORDER_CONFIRMED' && lead.status === 'FULFILLED')) return;
    if (lead.erpOrderId && targetStage !== 'ORDER_CONFIRMED') {
      setRecoveryFeedback({
        type: 'warning',
        message: `Lead "${lead.companyName}" is already linked to ERP Order ${lead.erpOrderNumber || lead.erpOrderId} and cannot be moved backward.`
      });
      return;
    }
    if (targetStage === 'ORDER_CONFIRMED') {
      openPushToErpModal(lead);
      return;
    }
    handleUpdateLeadStatus(lead.id, targetStage);
  };

  const handleRunSweep = async () => {
    try {
      const res = await fetch('/api/crm/cart/detect-sweep', {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data = await res.json();
      setRecoveryFeedback({ type: 'info', message: `Sweep finished: ${data.detectedCount} new idle carts flagged.` });
      fetchPipeline();
      setTimeout(() => setRecoveryFeedback(null), 5000);
    } catch (e: any) {
      setRecoveryFeedback({ type: 'error', message: 'Sweep failed: ' + e.message });
    }
  };

  const handleRemoveAbandonedCart = async (cartId: string) => {
    setDeletingCartId(cartId);
    try {
      const res = await fetch(`/api/crm/abandoned-carts/${encodeURIComponent(cartId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setRecoveryFeedback({
          type: 'error',
          message: data.error || 'Failed to remove card from Abandoned Checkout Recovery Board.'
        });
        return;
      }
      setConfirmDeleteCartId(null);
      setRecoveryFeedback({
        type: 'info',
        message: data.message || 'Abandoned checkout card removed from board.'
      });
      await fetchPipeline();
      setTimeout(() => setRecoveryFeedback(null), 5000);
    } catch (e: any) {
      setRecoveryFeedback({ type: 'error', message: 'Remove failed: ' + e.message });
    } finally {
      setDeletingCartId(null);
    }
  };

  const getDefaultVariantFields = (prod?: CatalogProductOption) => {
    const vars = Array.isArray(prod?.colorVariants) ? prod!.colorVariants! : [];
    const def = vars.find((v) => v.isDefault) || vars[0];
    return def
      ? {
          variantId: def.id,
          variantSku: def.variantSku,
          colorName: def.colorName,
          colorHex: def.colorHex
        }
      : {
          variantId: undefined,
          variantSku: undefined,
          colorName: undefined,
          colorHex: undefined
        };
  };

  const openNewLeadModal = () => {
    const firstProd = catalogProducts[0];
    if (firstProd) {
      setNewLeadItems([
        {
          sku: firstProd.sku,
          productId: firstProd.id,
          productName: firstProd.name,
          quantity: 10,
          unitPrice: firstProd.price,
          leatherType: 'VEGETABLE_TANNED_HERITAGE',
          ...getDefaultVariantFields(firstProd)
        }
      ]);
      setQuantity(10);
      setDealValue(firstProd.price * 10);
    } else {
      setNewLeadItems([]);
    }
    setShowAddLead(true);
  };

  const handleAddLeadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/crm/leads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          companyName,
          contactPerson,
          email: leadEmail,
          phone: leadPhone,
          estimatedQuantity: quantity,
          budgetRangeInr: `₹${dealValue.toLocaleString('en-IN')}`,
          interestCategory,
          status: 'NEW_LEAD',
          items: newLeadItems.length > 0 ? newLeadItems : undefined,
          dealValueInr: dealValue,
          notes: 'Added through concierge sales pipeline'
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setShowAddLead(false);
        setCompanyName('');
        setContactPerson('');
        setLeadEmail('');
        setLeadPhone('');
        fetchPipeline();
      } else {
        setRecoveryFeedback({ type: 'error', message: data.error || 'Failed to add lead' });
      }
    } catch (e: any) {
      setRecoveryFeedback({ type: 'error', message: 'Failed to add lead: ' + e.message });
    }
  };

  const handleUpdateLeadStatus = async (leadId: string, nextStatus: CorporateGiftingLead['status']) => {
    try {
      const res = await fetch(`/api/crm/leads/${leadId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          status: nextStatus,
          swatchKitAwb: nextStatus === 'SWATCH_DISPATCHED' ? `SR-SWATCH-${Math.floor(100000 + Math.random() * 900000)}` : undefined
        })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setRecoveryFeedback({ type: 'error', message: data.error || 'Failed to update stage' });
        return;
      }
      fetchPipeline();
    } catch (e: any) {
      setRecoveryFeedback({ type: 'error', message: 'Failed to update stage: ' + e.message });
    }
  };

  const openPushToErpModal = (lead: CorporateGiftingLead) => {
    if (!canPushToErp) {
      setRecoveryFeedback({
        type: 'error',
        message: 'Pushing corporate quotes to ERP Sales Orders requires Store Manager or Logistics Coordinator privileges.'
      });
      return;
    }
    if (lead.erpOrderId) {
      setRecoveryFeedback({
        type: 'error',
        message: `Lead "${lead.companyName}" already has ERP Order ${lead.erpOrderNumber || lead.erpOrderId}.`
      });
      return;
    }
    if (Array.isArray(lead.items) && lead.items.length > 0) {
      setPushItems(
        lead.items.map((it) => {
          const prod = catalogProducts.find((p) => p.sku === it.sku || p.id === it.productId);
          return it.variantSku ? { ...it } : { ...it, ...getDefaultVariantFields(prod) };
        })
      );
    } else {
      const defaultProd = catalogProducts[0];
      setPushItems(
        defaultProd
          ? [
              {
                sku: defaultProd.sku,
                productId: defaultProd.id,
                productName: defaultProd.name,
                quantity: Math.max(1, Math.min(lead.estimatedQuantity || 1, defaultProd.stockCount || 1)),
                unitPrice: defaultProd.price,
                leatherType: 'VEGETABLE_TANNED_HERITAGE',
                ...getDefaultVariantFields(defaultProd)
              }
            ]
          : []
      );
    }
    setPushModalLead(lead);
  };

  const handleConfirmPushToErp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pushModalLead || isPushingOrder || pushItems.length === 0) return;

    setIsPushingOrder(true);
    try {
      const res = await fetch('/api/erp/quotes/push-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          leadId: pushModalLead.id,
          dealType: 'WHOLESALE_BULK',
          items: pushItems
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setRecoveryFeedback({ type: 'error', message: data.error || data.message || 'ERP order creation failed.' });
        return;
      }
      setPushModalLead(null);
      setRecoveryFeedback({
        type: 'info',
        message: `Created ERP Sales Order ${data.order.orderNumber} (₹${data.order.totalAmount.toLocaleString('en-IN')}), deducted Pune/Mumbai stock & BOM inputs, and issued GST invoice ${data.order.invoiceNumber || ''}.`
      });
      fetchPipeline();
    } catch (e: any) {
      setRecoveryFeedback({ type: 'error', message: 'Failed to push ERP order: ' + e.message });
    } finally {
      setIsPushingOrder(false);
    }
  };

  const leadsByStage = {
    NEW_LEAD: pipeline.corporateLeads.filter((l) => l.status === 'NEW_LEAD'),
    SWATCH_DISPATCHED: pipeline.corporateLeads.filter((l) => l.status === 'SWATCH_DISPATCHED'),
    QUOTE_ISSUED: pipeline.corporateLeads.filter((l) => l.status === 'QUOTE_ISSUED'),
    ORDER_CONFIRMED: pipeline.corporateLeads.filter((l) => l.status === 'ORDER_CONFIRMED' || l.status === 'FULFILLED')
  };

  return (
    <div className="max-w-7xl mx-auto px-6 py-8 space-y-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-[#221C16]/10">
        <div>
          <span className="text-xs font-mono uppercase tracking-widest text-[#8B4513]">
            Strategy & Value Creation
          </span>
          <h1 className="font-display text-3xl font-bold text-[#16120E] mt-1">
            Concierge & Corporate Gifting Pipeline
          </h1>
          <p className="text-xs text-[#5C4D3E] mt-1">
            B2B institutional orders, sample leather swatch dispatches, and automated abandoned cart recovery Kanban board.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={handleRunSweep}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#221C16] border border-[#221C16]/15 rounded hover:bg-white"
            title="Scan for idle carts past 15 min threshold"
          >
            <Clock className="w-3.5 h-3.5 text-[#8B4513]" />
            <span>Scan Abandoned Carts</span>
          </button>

          <button
            onClick={openNewLeadModal}
            className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22]"
          >
            <Plus className="w-4 h-4 text-[#C5A059]" />
            <span>New Enterprise Lead</span>
          </button>
        </div>
      </div>

      {/* Notice Feedback Banner */}
      {recoveryFeedback && (
        <div
          className={`p-3 border rounded-lg text-xs font-medium flex items-center justify-between gap-2 ${
            recoveryFeedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-900'
              : recoveryFeedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : recoveryFeedback.type === 'warning'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-[#EBE4D5]/80 border-[#8B4513]/30 text-[#16120E]'
          }`}
        >
          <div className="flex items-center gap-2">
            {recoveryFeedback.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
            ) : (
              <Sparkles className="w-4 h-4 text-[#8B4513] shrink-0" />
            )}
            <span>{recoveryFeedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setRecoveryFeedback(null)}
            className="text-[11px] opacity-70 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* SECTION A: Abandoned Carts Kanban Board */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-xl font-bold text-[#16120E] flex items-center gap-2">
            <span>Abandoned Checkout Recovery Board</span>
            <span className="font-mono text-xs px-2 py-0.5 rounded bg-[#FAF7F2] border text-[#8B4513]">
              {pipeline.abandonedCarts.length} idle checkouts
            </span>
          </h2>
          <span className="text-[11px] text-[#5C4D3E] flex items-center gap-1.5">
            <GripVertical className="w-3.5 h-3.5 text-[#8B4513]" />
            <span>Drag cards between columns · Follow-up actions re-activate after 2h cooldown until Recovered</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {(['DETECTED', 'EMAIL_SENT', 'WHATSAPP_SENT', 'RECOVERED'] as AbandonedBoardStage[]).map((stage) => {
            const stageCarts = pipeline.abandonedCarts.filter((c) => c.recoveryStage === stage);
            const isRecoveredCol = stage === 'RECOVERED';
            const isDropTarget = dragOverCartStage === stage && Boolean(draggingCartId);

            return (
              <div
                key={stage}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverCartStage !== stage) setDragOverCartStage(stage);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDragOverCartStage((prev) => (prev === stage ? null : prev));
                  }
                }}
                onDrop={(e) => handleDropCartOnStage(e, stage)}
                className={`rounded-xl border p-4 space-y-3 min-h-[220px] transition-all ${
                  isDropTarget
                    ? 'bg-[#FAF7F2] border-[#8B4513] ring-2 ring-[#8B4513]/35 shadow-sm'
                    : 'bg-white border-[#221C16]/10'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-[#16120E] pb-2 border-b">
                  <span>{ABANDONED_STAGE_LABELS[stage]}</span>
                  <span
                    className={`font-mono text-[10px] ${
                      isRecoveredCol ? 'text-[#1B332A]' : 'text-[#5C4D3E]'
                    }`}
                  >
                    {stageCarts.length}
                  </span>
                </div>

                <div className="space-y-3">
                  {stageCarts.length === 0 && (
                    <div
                      className={`p-4 rounded-lg border border-dashed text-center text-[11px] transition-colors ${
                        isDropTarget
                          ? 'border-[#8B4513] text-[#8B4513] bg-white/80 font-medium'
                          : 'border-[#221C16]/15 text-[#5C4D3E]/70'
                      }`}
                    >
                      {isDropTarget ? `Drop here to move to ${ABANDONED_STAGE_LABELS[stage]}` : 'No cards in this stage'}
                    </div>
                  )}

                  {stageCarts.map((cart) => {
                    const hasEmail = isValidContactEmail(cart.email);
                    const hasIndianMobile = isValidIndianMobile(cart.phone);
                    const isUncontactable = !isRecoveredCol && !hasEmail && !hasIndianMobile;
                    const cooldown = getCooldownInfo(cart.lastRecoveryTriggerAt, nowTick);
                    const isTriggeringThisCart = triggeringAction?.cartId === cart.id;
                    const isTriggeringEmail = isTriggeringThisCart && triggeringAction?.channel === 'EMAIL';
                    const isTriggeringWhatsapp = isTriggeringThisCart && triggeringAction?.channel === 'WHATSAPP';
                    const isBusy = isTriggeringThisCart || movingCartId === cart.id;
                    const isDraggingThis = draggingCartId === cart.id;
                    const canDrag = confirmDeleteCartId !== cart.id && !isBusy;
                    const followUpDisabled = isBusy || cooldown.active;
                    const emailBtnLabel = isTriggeringEmail
                      ? 'Sending Email...'
                      : cart.recoveryAttempts > 0
                      ? 'Follow-Up Email'
                      : 'Send Email (10% Off)';
                    const whatsappBtnLabel = isTriggeringWhatsapp ? 'Sending...' : 'WhatsApp';

                    return (
                      <div
                        key={cart.id}
                        draggable={canDrag}
                        onDragStart={(e) => {
                          if (!canDrag) {
                            e.preventDefault();
                            return;
                          }
                          e.dataTransfer.setData('text/bvl-cart-id', cart.id);
                          e.dataTransfer.effectAllowed = 'move';
                          setDraggingCartId(cart.id);
                        }}
                        onDragEnd={() => {
                          setDraggingCartId(null);
                          setDragOverCartStage(null);
                        }}
                        className={`p-3 rounded-lg border space-y-2 text-xs transition-all ${
                          canDrag ? 'cursor-grab active:cursor-grabbing' : ''
                        } ${isDraggingThis ? 'opacity-45 scale-[0.98]' : ''} ${
                          isRecoveredCol
                            ? 'bg-emerald-50 border-emerald-200'
                            : isUncontactable
                            ? 'bg-amber-50/70 border-amber-300'
                            : 'bg-[#FAF7F2] border-[#221C16]/10'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-1.5 min-w-0">
                            <GripVertical
                              className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                                isRecoveredCol ? 'text-emerald-700/60' : 'text-[#8B4513]/60'
                              }`}
                              aria-hidden="true"
                            />
                            <div
                              className={`font-semibold truncate ${
                                isRecoveredCol ? 'text-emerald-900' : 'text-[#16120E]'
                              }`}
                            >
                              {cart.email || cart.phone || '(No contact captured)'}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteCartId(confirmDeleteCartId === cart.id ? null : cart.id);
                            }}
                            className={`p-1 hover:text-red-700 hover:bg-red-50 rounded shrink-0 ${
                              isRecoveredCol ? 'text-emerald-800/70' : 'text-[#5C4D3E]'
                            }`}
                            title="Remove card from Abandoned Checkout Recovery Board"
                            aria-label={`Remove abandoned cart ${cart.id}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className={`text-[11px] ${isRecoveredCol ? 'text-emerald-800' : 'text-[#5C4D3E]'}`}>
                          {stage === 'EMAIL_SENT'
                            ? 'Incentive Link Sent'
                            : stage === 'WHATSAPP_SENT'
                            ? 'WhatsApp Follow-Up Sent'
                            : isRecoveredCol
                            ? 'Order placed / Recovered'
                            : `${cart.items.length} item(s)`}{' '}
                          ·{' '}
                          <span
                            className={`font-mono font-bold ${
                              isRecoveredCol ? 'text-emerald-950' : 'text-[#16120E]'
                            }`}
                          >
                            ₹{cart.subtotal.toLocaleString('en-IN')}
                          </span>
                        </div>

                        {!isRecoveredCol && (cart.recoveryAttempts > 0 || Boolean(cart.lastRecoveryTriggerAt)) && (
                          <div
                            className={`text-[10px] font-mono leading-snug ${
                              cooldown.active ? 'text-[#8B4513]' : 'text-emerald-800'
                            }`}
                          >
                            Attempt #{cart.recoveryAttempts || 1} · {cooldown.label}
                          </div>
                        )}

                        {!isRecoveredCol && (!hasEmail || !hasIndianMobile) && (
                          <div className="text-[10px] font-mono text-amber-900 bg-amber-100/70 border border-amber-200 rounded px-2 py-1 leading-snug">
                            {!hasEmail && !hasIndianMobile
                              ? 'Missing valid email & Indian mobile (+91) — consider removing card'
                              : !hasEmail
                              ? 'Missing valid email address'
                              : 'Missing valid Indian mobile (+91) for WhatsApp'}
                          </div>
                        )}

                        {confirmDeleteCartId === cart.id ? (
                          <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-red-200">
                            <span className="text-[10px] font-semibold text-red-900">Remove card?</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setConfirmDeleteCartId(null);
                                }}
                                className="px-2 py-0.5 text-[10px] border rounded bg-white text-[#5C4D3E]"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={deletingCartId === cart.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRemoveAbandonedCart(cart.id);
                                }}
                                className="px-2 py-0.5 text-[10px] font-semibold bg-red-700 text-white rounded hover:bg-red-800 disabled:opacity-50"
                              >
                                {deletingCartId === cart.id ? 'Removing...' : 'Confirm'}
                              </button>
                            </div>
                          </div>
                        ) : !isRecoveredCol ? (
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={followUpDisabled}
                              title={
                                cooldown.active
                                  ? `Email follow-up unlocks after cooldown (${cooldown.shortRemaining} left)`
                                  : 'Send recovery email with 10% bespoke incentive'
                              }
                              onClick={(e) => {
                                e.stopPropagation();
                                handleTriggerRecovery(cart.id, 'EMAIL');
                              }}
                              className="flex-1 py-1 px-1.5 text-[10px] font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] inline-flex items-center justify-center gap-1 disabled:opacity-45 disabled:cursor-not-allowed"
                            >
                              <Mail className="w-3 h-3 shrink-0" />
                              <span className="truncate">{emailBtnLabel}</span>
                            </button>
                            <button
                              type="button"
                              disabled={followUpDisabled}
                              title={
                                cooldown.active
                                  ? `WhatsApp follow-up unlocks after cooldown (${cooldown.shortRemaining} left)`
                                  : 'Send WhatsApp recovery message'
                              }
                              onClick={(e) => {
                                e.stopPropagation();
                                handleTriggerRecovery(cart.id, 'WHATSAPP');
                              }}
                              className="py-1 px-2 text-[10px] font-semibold bg-emerald-800 text-white rounded hover:bg-emerald-900 inline-flex items-center justify-center gap-1 disabled:opacity-45 disabled:cursor-not-allowed"
                            >
                              <MessageCircle className="w-3 h-3 shrink-0" />
                              <span>{whatsappBtnLabel}</span>
                            </button>
                          </div>
                        ) : (
                          <div className="text-[10px] font-mono text-emerald-800 pt-0.5">
                            Follow-ups complete · Drag back if reopened
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* SECTION B: Corporate Gifting & Custom Bespoke Pipeline */}
      <div className="space-y-4 pt-6 border-t border-[#221C16]/10">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-xl font-bold text-[#16120E]">
            Enterprise & Corporate Gifting Funnel
          </h2>
          <span className="text-[11px] text-[#5C4D3E] flex items-center gap-1.5">
            <GripVertical className="w-3.5 h-3.5 text-[#8B4513]" />
            <span>Drag leads between stages (dropping on Production opens ERP order confirmation)</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {/* Stage 1: New Lead */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (dragOverLeadStage !== 'NEW_LEAD') setDragOverLeadStage('NEW_LEAD');
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragOverLeadStage((prev) => (prev === 'NEW_LEAD' ? null : prev));
              }
            }}
            onDrop={(e) => handleDropLeadOnStage(e, 'NEW_LEAD')}
            className={`rounded-xl border p-4 space-y-3 transition-all ${
              dragOverLeadStage === 'NEW_LEAD' && draggingLeadId
                ? 'bg-[#FAF7F2] border-[#8B4513] ring-2 ring-[#8B4513]/35'
                : 'bg-white border-[#221C16]/10'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-[#16120E] pb-2 border-b">
              <span>01. Inbound Inquiries</span>
              <span className="font-mono text-[10px]">{leadsByStage.NEW_LEAD.length}</span>
            </div>
            {leadsByStage.NEW_LEAD.map((l) => (
              <div
                key={l.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/bvl-lead-id', l.id);
                  e.dataTransfer.effectAllowed = 'move';
                  setDraggingLeadId(l.id);
                }}
                onDragEnd={() => {
                  setDraggingLeadId(null);
                  setDragOverLeadStage(null);
                }}
                className={`p-3 rounded-lg bg-[#FAF7F2] border space-y-2 text-xs cursor-grab active:cursor-grabbing ${
                  draggingLeadId === l.id ? 'opacity-45' : ''
                }`}
              >
                <div className="flex items-center gap-1.5 font-bold text-[#16120E]">
                  <GripVertical className="w-3.5 h-3.5 text-[#8B4513]/60 shrink-0" />
                  <span className="truncate">{l.companyName}</span>
                </div>
                <div className="text-[11px] text-[#5C4D3E]">Contact: {l.contactPerson}</div>
                <div className="text-[11px] font-mono font-bold text-[#8B4513]">
                  Qty: {l.estimatedQuantity} pcs · {l.budgetRangeInr}
                </div>
                <button
                  onClick={() => handleUpdateLeadStatus(l.id, 'SWATCH_DISPATCHED')}
                  className="w-full py-1 text-[11px] font-semibold bg-[#221C16] text-[#FAF7F2] rounded mt-2"
                >
                  Dispatch Swatch Kit
                </button>
              </div>
            ))}
          </div>

          {/* Stage 2: Swatch Dispatched */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (dragOverLeadStage !== 'SWATCH_DISPATCHED') setDragOverLeadStage('SWATCH_DISPATCHED');
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragOverLeadStage((prev) => (prev === 'SWATCH_DISPATCHED' ? null : prev));
              }
            }}
            onDrop={(e) => handleDropLeadOnStage(e, 'SWATCH_DISPATCHED')}
            className={`rounded-xl border p-4 space-y-3 transition-all ${
              dragOverLeadStage === 'SWATCH_DISPATCHED' && draggingLeadId
                ? 'bg-[#FAF7F2] border-[#8B4513] ring-2 ring-[#8B4513]/35'
                : 'bg-white border-[#221C16]/10'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-[#16120E] pb-2 border-b">
              <span>02. Swatch In Transit</span>
              <span className="font-mono text-[10px]">{leadsByStage.SWATCH_DISPATCHED.length}</span>
            </div>
            {leadsByStage.SWATCH_DISPATCHED.map((l) => (
              <div
                key={l.id}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/bvl-lead-id', l.id);
                  e.dataTransfer.effectAllowed = 'move';
                  setDraggingLeadId(l.id);
                }}
                onDragEnd={() => {
                  setDraggingLeadId(null);
                  setDragOverLeadStage(null);
                }}
                className={`p-3 rounded-lg bg-[#FAF7F2] border space-y-2 text-xs cursor-grab active:cursor-grabbing ${
                  draggingLeadId === l.id ? 'opacity-45' : ''
                }`}
              >
                <div className="flex items-center gap-1.5 font-bold text-[#16120E]">
                  <GripVertical className="w-3.5 h-3.5 text-[#8B4513]/60 shrink-0" />
                  <span className="truncate">{l.companyName}</span>
                </div>
                <div className="text-[11px] font-mono text-[#1B332A]">
                  AWB: {l.swatchKitAwb || 'SR-SWATCH-99120'}
                </div>
                <button
                  onClick={() => handleUpdateLeadStatus(l.id, 'QUOTE_ISSUED')}
                  className="w-full py-1 text-[11px] font-semibold bg-[#8B4513] text-white rounded mt-2"
                >
                  Generate Official Quote
                </button>
              </div>
            ))}
          </div>

          {/* Stage 3: Quote Issued */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (dragOverLeadStage !== 'QUOTE_ISSUED') setDragOverLeadStage('QUOTE_ISSUED');
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragOverLeadStage((prev) => (prev === 'QUOTE_ISSUED' ? null : prev));
              }
            }}
            onDrop={(e) => handleDropLeadOnStage(e, 'QUOTE_ISSUED')}
            className={`rounded-xl border p-4 space-y-3 transition-all ${
              dragOverLeadStage === 'QUOTE_ISSUED' && draggingLeadId
                ? 'bg-[#FAF7F2] border-[#8B4513] ring-2 ring-[#8B4513]/35'
                : 'bg-white border-[#221C16]/10'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-[#16120E] pb-2 border-b">
              <span>03. Quote Issued</span>
              <span className="font-mono text-[10px]">{leadsByStage.QUOTE_ISSUED.length}</span>
            </div>
            {leadsByStage.QUOTE_ISSUED.map((l) => (
              <div
                key={l.id}
                draggable={!l.erpOrderId}
                onDragStart={(e) => {
                  if (l.erpOrderId) {
                    e.preventDefault();
                    return;
                  }
                  e.dataTransfer.setData('text/bvl-lead-id', l.id);
                  e.dataTransfer.effectAllowed = 'move';
                  setDraggingLeadId(l.id);
                }}
                onDragEnd={() => {
                  setDraggingLeadId(null);
                  setDragOverLeadStage(null);
                }}
                className={`p-3 rounded-lg bg-[#FAF7F2] border space-y-2 text-xs ${
                  !l.erpOrderId ? 'cursor-grab active:cursor-grabbing' : ''
                } ${draggingLeadId === l.id ? 'opacity-45' : ''}`}
              >
                <div className="flex items-center gap-1.5 font-bold text-[#16120E]">
                  {!l.erpOrderId && <GripVertical className="w-3.5 h-3.5 text-[#8B4513]/60 shrink-0" />}
                  <span className="truncate">{l.companyName}</span>
                </div>
                <div className="text-[11px] font-mono text-[#16120E] font-bold">
                  Deal: ₹{l.dealValueInr?.toLocaleString('en-IN')}
                </div>
                {Array.isArray(l.items) && l.items.length > 0 && (
                  <div className="text-[10px] font-mono text-[#5C4D3E]">
                    {l.items
                      .map((it) => `${it.variantSku || it.sku}${it.colorName ? ` [${it.colorName}]` : ''} ×${it.quantity}`)
                      .join(', ')}
                  </div>
                )}
                <button
                  type="button"
                  disabled={!canPushToErp || Boolean(l.erpOrderId)}
                  title={!canPushToErp ? 'Requires Store Manager or Logistics Coordinator role' : undefined}
                  onClick={() => openPushToErpModal(l)}
                  className="w-full py-1 text-[11px] font-semibold bg-[#1B332A] text-white rounded mt-2 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {l.erpOrderId
                    ? `Pushed (${l.erpOrderNumber || l.erpOrderId})`
                    : canPushToErp
                    ? 'Push to ERP Sales Order'
                    : 'Push to ERP (Manager/Logistics Only)'}
                </button>
              </div>
            ))}
          </div>

          {/* Stage 4: Order Confirmed */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (dragOverLeadStage !== 'ORDER_CONFIRMED') setDragOverLeadStage('ORDER_CONFIRMED');
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragOverLeadStage((prev) => (prev === 'ORDER_CONFIRMED' ? null : prev));
              }
            }}
            onDrop={(e) => handleDropLeadOnStage(e, 'ORDER_CONFIRMED')}
            className={`rounded-xl border p-4 space-y-3 transition-all ${
              dragOverLeadStage === 'ORDER_CONFIRMED' && draggingLeadId
                ? 'bg-emerald-50/70 border-emerald-600 ring-2 ring-emerald-500/35'
                : 'bg-white border-[#221C16]/10'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-[#16120E] pb-2 border-b">
              <span>04. Production & Fulfilled</span>
              <span className="font-mono text-[10px]">{leadsByStage.ORDER_CONFIRMED.length}</span>
            </div>
            {leadsByStage.ORDER_CONFIRMED.map((l) => (
              <div key={l.id} className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 space-y-1 text-xs">
                <div className="font-bold text-emerald-900">{l.companyName}</div>
                <div className="text-[11px] text-emerald-800 font-mono">
                  {l.erpOrderNumber ? `ERP Order ${l.erpOrderNumber}` : 'ERP Order Active'} · Pune Primary Hub Allocated
                </div>
                {l.dealValueInr && (
                  <div className="text-[10px] font-mono text-emerald-900">
                    Value: ₹{l.dealValueInr.toLocaleString('en-IN')}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Modal: New Enterprise Lead */}
      {showAddLead && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border p-6 max-w-lg w-full space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto">
            <h3 className="font-display text-xl font-bold text-[#16120E]">
              New Corporate Gifting Opportunity
            </h3>
            <form onSubmit={handleAddLeadSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block text-[#5C4D3E] mb-1">Company / Institution Name</label>
                <input
                  type="text"
                  required
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="e.g. Bain & Company India"
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                />
              </div>

              <div>
                <label className="block text-[#5C4D3E] mb-1">Contact Person & Title</label>
                <input
                  type="text"
                  required
                  value={contactPerson}
                  onChange={(e) => setContactPerson(e.target.value)}
                  placeholder="e.g. Rajesh Khurana (VP Procurement)"
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Email</label>
                  <input
                    type="email"
                    required
                    value={leadEmail}
                    onChange={(e) => setLeadEmail(e.target.value)}
                    className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                  />
                </div>
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Phone</label>
                  <input
                    type="text"
                    required
                    value={leadPhone}
                    onChange={(e) => setLeadPhone(e.target.value)}
                    className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                  />
                </div>
              </div>

              {/* Catalog SKU Line Items Selector */}
              <div className="p-3 bg-[#FAF7F2] rounded-lg border space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#16120E]">Quoted Catalog SKUs</span>
                  {catalogProducts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const p = catalogProducts[0];
                        const next = [
                          ...newLeadItems,
                          {
                            sku: p.sku,
                            productId: p.id,
                            productName: p.name,
                            quantity: 5,
                            unitPrice: p.price,
                            leatherType: 'VEGETABLE_TANNED_HERITAGE' as const,
                            ...getDefaultVariantFields(p)
                          }
                        ];
                        setNewLeadItems(next);
                        setQuantity(next.reduce((s, it) => s + it.quantity, 0));
                        setDealValue(next.reduce((s, it) => s + (it.unitPrice || 0) * it.quantity, 0));
                      }}
                      className="text-[11px] font-semibold text-[#8B4513] underline"
                    >
                      + Add SKU Line
                    </button>
                  )}
                </div>

                {newLeadItems.map((row, idx) => {
                  const rowProd = catalogProducts.find((p) => p.sku === row.sku || p.id === row.productId);
                  const rowVars = Array.isArray(rowProd?.colorVariants) ? rowProd!.colorVariants! : [];
                  return (
                    <div key={idx} className="space-y-1">
                      <div className="grid grid-cols-12 gap-1.5 items-center">
                        <select
                          value={row.sku}
                          onChange={(e) => {
                            const prod = catalogProducts.find(p => p.sku === e.target.value);
                            const next = newLeadItems.map((item, i) =>
                              i === idx
                                ? {
                                    ...item,
                                    sku: e.target.value,
                                    productId: prod?.id,
                                    productName: prod?.name,
                                    unitPrice: prod?.price ?? item.unitPrice,
                                    ...getDefaultVariantFields(prod)
                                  }
                                : item
                            );
                            setNewLeadItems(next);
                            setQuantity(next.reduce((s, it) => s + it.quantity, 0));
                            setDealValue(next.reduce((s, it) => s + (it.unitPrice || 0) * it.quantity, 0));
                          }}
                          className="col-span-7 px-2 py-1 bg-white border rounded font-mono text-[11px]"
                        >
                          {catalogProducts.map(p => (
                            <option key={p.sku} value={p.sku}>
                              {p.sku} — {p.name} (₹{p.price.toLocaleString('en-IN')})
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min={1}
                          value={row.quantity}
                          onChange={(e) => {
                            const qty = Math.max(1, parseInt(e.target.value || '1', 10));
                            const next = newLeadItems.map((item, i) => (i === idx ? { ...item, quantity: qty } : item));
                            setNewLeadItems(next);
                            setQuantity(next.reduce((s, it) => s + it.quantity, 0));
                            setDealValue(next.reduce((s, it) => s + (it.unitPrice || 0) * it.quantity, 0));
                          }}
                          className="col-span-3 px-2 py-1 bg-white border rounded font-mono text-[11px]"
                          aria-label="Line Quantity"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const next = newLeadItems.filter((_, i) => i !== idx);
                            setNewLeadItems(next);
                            if (next.length > 0) {
                              setQuantity(next.reduce((s, it) => s + it.quantity, 0));
                              setDealValue(next.reduce((s, it) => s + (it.unitPrice || 0) * it.quantity, 0));
                            }
                          }}
                          className="col-span-2 p-1 text-red-700 hover:bg-red-50 rounded flex justify-center"
                          title="Remove line"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      {rowVars.length > 0 && (
                        <select
                          value={row.variantSku || ''}
                          onChange={(e) => {
                            const v = rowVars.find((rv) => rv.variantSku === e.target.value);
                            setNewLeadItems((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      variantId: v?.id,
                                      variantSku: v?.variantSku,
                                      colorName: v?.colorName,
                                      colorHex: v?.colorHex
                                    }
                                  : item
                              )
                            );
                          }}
                          aria-label="Quote line colour variant"
                          className="w-full px-2 py-1 bg-white border rounded font-mono text-[11px] text-[#5C4D3E]"
                        >
                          {rowVars.map((v) => (
                            <option key={v.id} value={v.variantSku}>
                              Colour: {v.colorName} ({v.variantSku}) — {(v.puneStock || 0) + (v.mumbaiStock || 0)} pcs avail
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Estimated Quantity</label>
                  <input
                    type="number"
                    min={1}
                    value={quantity}
                    onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value || '1', 10)))}
                    className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                  />
                </div>
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Estimated Deal Value (₹)</label>
                  <input
                    type="number"
                    step={500}
                    value={dealValue}
                    onChange={(e) => setDealValue(Math.max(0, parseInt(e.target.value || '0', 10)))}
                    className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t">
                <button
                  type="button"
                  onClick={() => setShowAddLead(false)}
                  className="px-3 py-1.5 border rounded text-[#5C4D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-[#221C16] text-[#FAF7F2] font-semibold rounded hover:bg-[#342B22]"
                >
                  Save Lead
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Confirm SKU Line Items & Push to ERP Sales Order */}
      {pushModalLead && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border p-6 max-w-lg w-full space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-start gap-2.5">
              <PackageCheck className="w-5 h-5 text-[#1B332A] mt-0.5 shrink-0" />
              <div>
                <h3 className="font-display text-xl font-bold text-[#16120E]">
                  Confirm ERP Sales Order Allocation
                </h3>
                <p className="text-xs text-[#5C4D3E] mt-0.5">
                  Pushing <strong>{pushModalLead.companyName}</strong> creates a real ERP Sales Order, locks & deducts Pune/Mumbai warehouse stock + BOM materials, and issues a GST tax invoice.
                </p>
              </div>
            </div>

            <form onSubmit={handleConfirmPushToErp} className="space-y-3 text-xs">
              <div className="space-y-2 p-3 bg-[#FAF7F2] rounded-lg border">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#16120E]">Catalog SKUs & Quantities</span>
                  {catalogProducts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const p = catalogProducts[0];
                        setPushItems(prev => [
                          ...prev,
                          {
                            sku: p.sku,
                            productId: p.id,
                            productName: p.name,
                            quantity: 1,
                            unitPrice: p.price,
                            leatherType: 'VEGETABLE_TANNED_HERITAGE',
                            ...getDefaultVariantFields(p)
                          }
                        ]);
                      }}
                      className="text-[11px] font-semibold text-[#8B4513] underline"
                    >
                      + Add Line Item
                    </button>
                  )}
                </div>

                {pushItems.map((row, idx) => {
                  const rowProd = catalogProducts.find((p) => p.sku === row.sku || p.id === row.productId);
                  const rowVars = Array.isArray(rowProd?.colorVariants) ? rowProd!.colorVariants! : [];
                  return (
                    <div key={idx} className="space-y-1">
                      <div className="grid grid-cols-12 gap-1.5 items-center">
                        <select
                          value={row.sku}
                          onChange={(e) => {
                            const prod = catalogProducts.find(p => p.sku === e.target.value);
                            setPushItems(prev =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      sku: e.target.value,
                                      productId: prod?.id,
                                      productName: prod?.name,
                                      unitPrice: prod?.price ?? item.unitPrice,
                                      ...getDefaultVariantFields(prod)
                                    }
                                  : item
                              )
                            );
                          }}
                          className="col-span-6 px-2 py-1.5 bg-white border rounded font-mono text-[11px]"
                        >
                          {catalogProducts.map(p => (
                            <option key={p.sku} value={p.sku}>
                              {p.sku} · {p.name} ({typeof p.stockCount === 'number' ? `${p.stockCount} avail` : 'Catalog'})
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min={1}
                          value={row.quantity}
                          onChange={(e) => {
                            const qty = Math.max(1, parseInt(e.target.value || '1', 10));
                            setPushItems(prev => prev.map((it, i) => (i === idx ? { ...it, quantity: qty } : it)));
                          }}
                          className="col-span-2 px-2 py-1.5 bg-white border rounded font-mono text-[11px]"
                          aria-label="Order Qty"
                        />
                        <input
                          type="number"
                          min={100}
                          value={row.unitPrice || 0}
                          onChange={(e) => {
                            const price = Math.max(1, parseInt(e.target.value || '100', 10));
                            setPushItems(prev => prev.map((it, i) => (i === idx ? { ...it, unitPrice: price } : it)));
                          }}
                          className="col-span-3 px-2 py-1.5 bg-white border rounded font-mono text-[11px]"
                          aria-label="Unit Price INR"
                        />
                        <button
                          type="button"
                          disabled={pushItems.length <= 1}
                          onClick={() => setPushItems(prev => prev.filter((_, i) => i !== idx))}
                          className="col-span-1 p-1 text-red-700 hover:bg-red-50 rounded disabled:opacity-30"
                          title="Remove line item"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      {rowVars.length > 0 && (
                        <select
                          value={row.variantSku || ''}
                          onChange={(e) => {
                            const v = rowVars.find((rv) => rv.variantSku === e.target.value);
                            setPushItems((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      variantId: v?.id,
                                      variantSku: v?.variantSku,
                                      colorName: v?.colorName,
                                      colorHex: v?.colorHex
                                    }
                                  : item
                              )
                            );
                          }}
                          aria-label="ERP sales order line colour variant"
                          className="w-full px-2 py-1 bg-white border rounded font-mono text-[11px] text-[#5C4D3E]"
                        >
                          {rowVars.map((v) => (
                            <option key={v.id} value={v.variantSku}>
                              Colour: {v.colorName} ({v.variantSku}) — {(v.puneStock || 0) + (v.mumbaiStock || 0)} pcs avail
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between p-2.5 bg-white border rounded font-mono">
                <span className="text-[#5C4D3E]">Estimated Subtotal (excl. GST):</span>
                <strong className="text-[#16120E]">
                  ₹{pushItems.reduce((s, it) => s + (it.unitPrice || 0) * it.quantity, 0).toLocaleString('en-IN')}
                </strong>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t">
                <button
                  type="button"
                  onClick={() => setPushModalLead(null)}
                  className="px-3 py-1.5 border rounded text-[#5C4D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isPushingOrder || pushItems.length === 0}
                  className="px-4 py-1.5 bg-[#1B332A] text-white font-semibold rounded hover:bg-emerald-950 disabled:opacity-50"
                >
                  {isPushingOrder ? 'Creating ERP Order...' : 'Confirm & Create ERP Sales Order'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
