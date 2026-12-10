import React, { Suspense, useState, useEffect, useRef } from 'react';
import {
  RefreshCw,
  Plus,
  AlertCircle,
  CheckCircle2,
  X,
  Eye,
  Download,
  AlertTriangle,
  Sliders,
  Mail,
  Stamp,
  Printer
} from 'lucide-react';
import { ProductInventory, BillOfMaterialsItem, GSTInvoice, GSTCreditNote, Order } from '../types/index.ts';
import { downloadGstDocumentPdf } from '../lib/gstDocumentDownload.ts';

const InvoicePreviewModal = React.lazy(() =>
  import('./InvoicePreviewModal.tsx').then((m) => ({ default: m.InvoicePreviewModal }))
);

interface ERPWarehouseViewProps {
  authToken: string;
  onInventoryChanged?: () => void;
}

interface LowStockVariantAlert {
  sku: string;
  variantSku: string;
  productName: string;
  colorName: string;
  colorHex: string;
  puneStock: number;
  mumbaiStock: number;
  totalStock: number;
  safetyThreshold: number;
  parentSafetyStock: number;
  isOut: boolean;
}

interface LowStockAlertsState {
  lowStockSkus: Array<{
    sku: string;
    name: string;
    totalStock: number;
    safetyStock: number;
  }>;
  lowStockVariants?: LowStockVariantAlert[];
  lowStockBom: Array<{
    id: string;
    materialName: string;
    parentSku: string;
    inventoryOnHand: number;
    safetyStock: number;
    unit: string;
    vendorName: string;
  }>;
}

interface MonogramJobRow {
  id: string;
  orderNumber: string;
  orderStatus: string;
  orderDateIst: string;
  customerName: string;
  productName: string;
  sku: string;
  variantSku?: string;
  colorName: string;
  colorHex?: string;
  leatherType: string;
  monogramText: string;
  foilStyle: 'BLIND' | 'GOLD_FOIL' | 'SILVER_FOIL';
  foilLabel: string;
  fontFamily: string;
  placement: string;
  quantity: number;
}

interface MonogramSheetPayload {
  dateFilter: string;
  dateLabel: string;
  statusFilter: 'pending' | 'all';
  statusLabel: string;
  generatedAtIst: string;
  jobs: MonogramJobRow[];
  summary: {
    totalJobs: number;
    totalPieces: number;
    goldFoilCount: number;
    silverFoilCount: number;
    blindDebossCount: number;
  };
}

export const ERPWarehouseView: React.FC<ERPWarehouseViewProps> = ({ authToken, onInventoryChanged }) => {
  const [activeTab, setActiveTab] = useState<'INVENTORY' | 'ORDERS' | 'INVOICES' | 'BOM' | 'MONOGRAMS'>('INVENTORY');
  const [inventoryFilter, setInventoryFilter] = useState<'ALL' | 'RESTOCK_NEEDED' | 'OUT_OF_STOCK'>('ALL');
  const [sendingAlertEmail, setSendingAlertEmail] = useState(false);
  const [inventory, setInventory] = useState<ProductInventory[]>([]);
  const [bom, setBom] = useState<BillOfMaterialsItem[]>([]);
  const [lowStockAlerts, setLowStockAlerts] = useState<LowStockAlertsState>({
    lowStockSkus: [],
    lowStockVariants: [],
    lowStockBom: []
  });
  const [orders, setOrders] = useState<Order[]>([]);
  const [invoices, setInvoices] = useState<GSTInvoice[]>([]);
  const [creditNotes, setCreditNotes] = useState<GSTCreditNote[]>([]);
  const [monogramDate, setMonogramDate] = useState<string>('all');
  const [monogramStatus, setMonogramStatus] = useState<'pending' | 'all'>('pending');
  const [monogramSheet, setMonogramSheet] = useState<MonogramSheetPayload | null>(null);
  const [downloadingMonogram, setDownloadingMonogram] = useState(false);
  const [monogramPrintHtml, setMonogramPrintHtml] = useState<string | null>(null);
  const monogramIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [gstEnabled, setGstEnabled] = useState(true);
  const [supplierGstin, setSupplierGstin] = useState('27AABCB1234F1Z8');
  const [gstRatePercent, setGstRatePercent] = useState(18);
  const [erpFeedback, setErpFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [previewDocNumber, setPreviewDocNumber] = useState<string | null>(null);
  const [gstr1Month, setGstr1Month] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [gstr1Summary, setGstr1Summary] = useState<{
    period: string;
    periodLabel: string;
    b2bCount: number;
    b2cCount: number;
    creditNoteCount: number;
    netTaxable: number;
    netCgst: number;
    netSgst: number;
    netIgst: number;
    netTax: number;
    netTotal: number;
  } | null>(null);
  const [downloadingGstr1Format, setDownloadingGstr1Format] = useState<'xlsx' | 'csv' | null>(null);

  // Stock Adjustment Modal
  const [adjustingItem, setAdjustingItem] = useState<ProductInventory | null>(null);
  const [adjustVariantSku, setAdjustVariantSku] = useState<string>('');
  const [adjustLocation, setAdjustLocation] = useState<'punePrimaryHub' | 'mumbaiWarehouse'>('punePrimaryHub');
  const [newQty, setNewQty] = useState(0);
  const [adjustSafetyStock, setAdjustSafetyStock] = useState(5);
  // Inline Safety Stock drafts keyed by SKU
  const [safetyStockDrafts, setSafetyStockDrafts] = useState<Record<string, number>>({});
  const [savingSafetySku, setSavingSafetySku] = useState<string | null>(null);

  // BOM Adjustment Modal
  const [adjustingBom, setAdjustingBom] = useState<BillOfMaterialsItem | null>(null);
  const [bomAdjustOnHand, setBomAdjustOnHand] = useState(0);
  const [bomAdjustSafety, setBomAdjustSafety] = useState(50);

  // RMA Modal
  const [rmaOrder, setRmaOrder] = useState<Order | null>(null);
  const [rmaReason, setRmaReason] = useState<'COLOR_MISMATCH' | 'TEXTURE_DEFECT' | 'HARDWARE_DAMAGE' | 'INCORRECT_SIZE'>('TEXTURE_DEFECT');
  const [restockChecked, setRestockChecked] = useState(true);
  const [restockLocation, setRestockLocation] = useState<'punePrimaryHub' | 'mumbaiWarehouse'>('punePrimaryHub');

  // Add BOM Material Modal
  const [showAddBom, setShowAddBom] = useState(false);
  const [bomMaterialName, setBomMaterialName] = useState('');
  const [bomParentSku, setBomParentSku] = useState('BVL-ALL');
  const [bomQtyPerUnit, setBomQtyPerUnit] = useState(1);
  const [bomUnit, setBomUnit] = useState<'SQ_FT' | 'METERS' | 'PIECES' | 'GRAMS'>('PIECES');
  const [bomOnHand, setBomOnHand] = useState(100);
  const [bomSafetyStock, setBomSafetyStock] = useState(50);
  const [bomVendor, setBomVendor] = useState('');

  const fetchErpData = async () => {
    try {
      const authHeader = { Authorization: `Bearer ${authToken}` };

      const [invRes, ordRes, invcRes, cfgRes] = await Promise.all([
        fetch('/api/erp/inventory', { headers: authHeader }),
        fetch('/api/erp/orders', { headers: authHeader }),
        fetch('/api/erp/invoices', { headers: authHeader }),
        fetch('/api/storefront/config')
      ]);

      const [invData, ordData, invcData, cfgData] = await Promise.all([
        invRes.json(),
        ordRes.json(),
        invcRes.json(),
        cfgRes.json()
      ]);

      if (invData.success) {
        setInventory(invData.inventory);
        setBom(invData.billOfMaterials);
        if (invData.lowStockAlerts) {
          setLowStockAlerts(invData.lowStockAlerts);
        }
      }
      if (ordData.success) setOrders(ordData.orders);
      if (invcData.success) {
        setInvoices(invcData.invoices);
        setCreditNotes(invcData.creditNotes);
        setGstEnabled(invcData.gstEnabled);
      }
      if (cfgData?.success) {
        if (cfgData.supplierGstin) setSupplierGstin(cfgData.supplierGstin);
        if (typeof cfgData.gstRatePercent === 'number') setGstRatePercent(cfgData.gstRatePercent);
      }
    } catch (e) {
      console.warn('ERP fetch error', e);
    }
  };

  useEffect(() => {
    if (authToken) {
      fetchErpData();
    }
  }, [authToken]);

  useEffect(() => {
    if (!authToken) return;
    let cancelled = false;
    const loadGstr1Summary = async () => {
      try {
        const res = await fetch(
          `/api/admin/reports/gstr1-summary?month=${encodeURIComponent(gstr1Month)}`,
          { headers: { Authorization: `Bearer ${authToken}` } }
        );
        const data = await res.json();
        if (!cancelled && res.ok && data?.success && data.summary) {
          setGstr1Summary(data.summary);
        }
      } catch (e) {
        console.warn('GSTR-1 summary fetch error', e);
      }
    };
    loadGstr1Summary();
    return () => {
      cancelled = true;
    };
  }, [authToken, gstr1Month, invoices.length, creditNotes.length]);

  const showErpBanner = (type: 'success' | 'error', message: string) => {
    setErpFeedback({ type, message });
    if (type === 'success') {
      setTimeout(() => setErpFeedback(null), 4500);
    }
  };

  const handleDownloadGstr1 = async (format: 'xlsx' | 'csv') => {
    if (!authToken) return;
    setDownloadingGstr1Format(format);
    try {
      const res = await fetch(
        `/api/admin/reports/gstr1-export?month=${encodeURIComponent(gstr1Month)}&format=${format}`,
        { headers: { Authorization: `Bearer ${authToken}` } }
      );
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Failed to export GSTR-1 (${format.toUpperCase()}).`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') || '';
      const match = disposition.match(/filename="?([^"]+)"?/i);
      const fallbackName =
        format === 'xlsx'
          ? `Bharatvarsh-GSTR1-${gstr1Month}.xlsx`
          : `Bharatvarsh-Tally-GST-Register-${gstr1Month}.csv`;
      const filename = match?.[1] || fallbackName;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showErpBanner(
        'success',
        `Downloaded ${filename} (${gstr1Month === 'all' ? 'All Periods' : gstr1Month}).`
      );
    } catch (e: any) {
      showErpBanner('error', e?.message || 'GSTR-1 export failed.');
    } finally {
      setDownloadingGstr1Format(null);
    }
  };

  useEffect(() => {
    if (!authToken) return;
    let cancelled = false;
    const loadMonogramQueue = async () => {
      try {
        const res = await fetch(
          `/api/erp/monograms?date=${encodeURIComponent(monogramDate)}&status=${encodeURIComponent(monogramStatus)}`,
          { headers: { Authorization: `Bearer ${authToken}` } }
        );
        const data = await res.json();
        if (!cancelled && res.ok && data?.success) {
          setMonogramSheet({
            dateFilter: data.dateFilter,
            dateLabel: data.dateLabel,
            statusFilter: data.statusFilter,
            statusLabel: data.statusLabel,
            generatedAtIst: data.generatedAtIst,
            jobs: Array.isArray(data.jobs) ? data.jobs : [],
            summary: data.summary
          });
        }
      } catch (e) {
        console.warn('Monogram queue fetch error', e);
      }
    };
    loadMonogramQueue();
    return () => {
      cancelled = true;
    };
  }, [authToken, monogramDate, monogramStatus, orders.length]);

  const handleSendLowStockAlertEmail = async () => {
    if (!authToken) return;
    setSendingAlertEmail(true);
    try {
      const res = await fetch('/api/erp/inventory/notify-low-stock', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        }
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to dispatch low-stock alert email.');
      }
      if (data.sent) {
        showErpBanner(
          'success',
          `Low-stock reorder alert emailed to ${(data.recipients || []).join(', ')} (${data.variantCount} variant(s), ${data.skuCount} SKU(s), ${data.bomCount} BOM material(s)).`
        );
      } else {
        showErpBanner('success', data.skippedReason || 'All inventory items are above safety stock.');
      }
    } catch (e: any) {
      showErpBanner('error', e?.message || 'Unable to send reorder alert email.');
    } finally {
      setSendingAlertEmail(false);
    }
  };

  const handleDownloadMonogramPdf = async () => {
    if (!authToken) return;
    setDownloadingMonogram(true);
    try {
      const res = await fetch(
        `/api/erp/monograms/production-sheet?date=${encodeURIComponent(monogramDate)}&status=${encodeURIComponent(monogramStatus)}&format=pdf`,
        { headers: { Authorization: `Bearer ${authToken}` } }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to generate monogram PDF.');
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') || '';
      const match = disposition.match(/filename="?([^"]+)"?/i);
      const filename = match?.[1] || `Bharatvarsh-Monogram-Sheet-${monogramDate}.pdf`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showErpBanner('success', `Downloaded ${filename} for workshop hot-stamping.`);
    } catch (e: any) {
      showErpBanner('error', e?.message || 'Failed to download monogram production PDF.');
    } finally {
      setDownloadingMonogram(false);
    }
  };

  const handleOpenMonogramPrintPreview = async () => {
    if (!authToken) return;
    setDownloadingMonogram(true);
    try {
      const res = await fetch(
        `/api/erp/monograms/production-sheet?date=${encodeURIComponent(monogramDate)}&status=${encodeURIComponent(monogramStatus)}&format=html`,
        { headers: { Authorization: `Bearer ${authToken}` } }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to render printable monogram sheet.');
      }
      const html = await res.text();
      setMonogramPrintHtml(html);
    } catch (e: any) {
      showErpBanner('error', e?.message || 'Unable to load print preview.');
    } finally {
      setDownloadingMonogram(false);
    }
  };

  const handleUpdateOrderStatus = async (orderId: string, status: Order['status']) => {
    try {
      const res = await fetch(`/api/erp/orders/${orderId}/status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({ status })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        fetchErpData();
        const awbMsg = data.logistics?.awbNumber
          ? ` AWB ${data.logistics.awbNumber} allocated via ${data.logistics.courier} (${data.logistics.mode}).`
          : '';
        showErpBanner('success', `Order status updated to ${status}.${awbMsg}`);
      } else {
        showErpBanner('error', data.error || 'Failed to update status');
      }
    } catch (e: any) {
      showErpBanner('error', e?.message || 'Failed to update status');
    }
  };

  const handleSaveStockAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustingItem) return;

    try {
      const res = await fetch('/api/erp/inventory/adjust', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          sku: adjustingItem.sku,
          location: adjustLocation,
          newQty,
          safetyStock: adjustSafetyStock,
          ...(adjustVariantSku ? { variantSku: adjustVariantSku } : {})
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const updatedSku = adjustVariantSku || adjustingItem.sku;
        const parentSku = adjustingItem.sku;
        setAdjustingItem(null);
        setAdjustVariantSku('');
        setSafetyStockDrafts(prev => {
          const next = { ...prev };
          delete next[parentSku];
          return next;
        });
        await fetchErpData();
        onInventoryChanged?.();
        showErpBanner('success', `Inventory count and safety stock updated for ${updatedSku}.`);
      } else {
        showErpBanner('error', data.error || 'Adjustment failed');
      }
    } catch (e: any) {
      showErpBanner('error', e?.message || 'Adjustment failed');
    }
  };

  const handleSaveInlineSafetyStock = async (item: ProductInventory) => {
    const draftVal = safetyStockDrafts[item.sku];
    const targetSafety = typeof draftVal === 'number' ? Math.max(0, Math.floor(draftVal)) : item.safetyStock;
    if (targetSafety === item.safetyStock) return;

    setSavingSafetySku(item.sku);
    try {
      const res = await fetch(`/api/erp/inventory/${encodeURIComponent(item.sku)}/safety-stock`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({ safetyStock: targetSafety })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setSafetyStockDrafts(prev => {
          const next = { ...prev };
          delete next[item.sku];
          return next;
        });
        await fetchErpData();
        onInventoryChanged?.();
        showErpBanner('success', `Safety stock for ${item.sku} updated to ${targetSafety} pcs.`);
      } else {
        showErpBanner('error', data.error || 'Failed to update safety stock');
      }
    } catch (e: any) {
      showErpBanner('error', e?.message || 'Failed to update safety stock');
    } finally {
      setSavingSafetySku(null);
    }
  };

  const handleSaveBomAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustingBom) return;

    try {
      const res = await fetch(`/api/erp/bom/${encodeURIComponent(adjustingBom.id)}/adjust`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          inventoryOnHand: bomAdjustOnHand,
          safetyStock: bomAdjustSafety
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const name = adjustingBom.materialName;
        setAdjustingBom(null);
        await fetchErpData();
        showErpBanner('success', `Updated BOM raw material stock for "${name}".`);
      } else {
        showErpBanner('error', data.error || 'BOM adjustment failed');
      }
    } catch (e: any) {
      showErpBanner('error', e?.message || 'BOM adjustment failed');
    }
  };

  const handleProcessRma = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rmaOrder) return;

    try {
      const res = await fetch('/api/erp/rma/process', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          orderId: rmaOrder.id,
          customerId: rmaOrder.customerId,
          reason: rmaReason,
          restockInWarehouse: restockChecked,
          restockLocation
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const hubLabel = restockLocation === 'punePrimaryHub' ? 'Pune Primary Hub' : 'Mumbai Warehouse';
        setRmaOrder(null);
        await fetchErpData();
        onInventoryChanged?.();
        showErpBanner(
          'success',
          restockChecked
            ? `RMA processed and stock returned to ${hubLabel}.`
            : 'RMA processed without restocking inventory.'
        );
      } else {
        showErpBanner('error', data.error || 'RMA processing failed');
      }
    } catch (e: any) {
      showErpBanner('error', e?.message || 'RMA failed');
    }
  };

  const handleAddBomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/erp/bom', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          materialName: bomMaterialName,
          parentSku: bomParentSku,
          quantityPerUnit: bomQtyPerUnit,
          unit: bomUnit,
          inventoryOnHand: bomOnHand,
          safetyStock: bomSafetyStock,
          vendorName: bomVendor
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setShowAddBom(false);
        setBomMaterialName('');
        setBomVendor('');
        setBomSafetyStock(50);
        fetchErpData();
        showErpBanner('success', 'Raw material entry added to BOM.');
      } else {
        showErpBanner('error', data.error || 'Failed to add BOM item');
      }
    } catch (e: any) {
      showErpBanner('error', e?.message || 'Failed to add BOM item');
    }
  };

  const handleDownloadPdf = async (docNumber: string) => {
    try {
      await downloadGstDocumentPdf(docNumber, authToken);
    } catch (e: any) {
      showErpBanner('error', e?.message || 'Unable to download PDF');
    }
  };

  const lowStockVariants = lowStockAlerts.lowStockVariants || [];
  const lowStockVariantSet = new Set(lowStockVariants.map((v) => v.variantSku.toUpperCase()));
  const totalAlerts = lowStockAlerts.lowStockSkus.length + lowStockVariants.length + lowStockAlerts.lowStockBom.length;

  const isInventoryRestockNeeded = (item: ProductInventory): boolean => {
    const total = item.stockByLocation.punePrimaryHub + item.stockByLocation.mumbaiWarehouse;
    if (total <= item.safetyStock) return true;
    const variants = Array.isArray(item.colorVariants) ? item.colorVariants : [];
    if (variants.length === 0) return false;
    const perVariantThreshold = Math.max(1, Math.ceil((item.safetyStock || 5) / variants.length));
    return variants.some((v) => {
      const vt = Math.max(0, Number(v.puneStock) || 0) + Math.max(0, Number(v.mumbaiStock) || 0);
      return vt <= perVariantThreshold || lowStockVariantSet.has(String(v.variantSku || '').toUpperCase());
    });
  };

  const restockNeededCount = inventory.filter(isInventoryRestockNeeded).length;
  const outOfStockCount = inventory.filter(
    (item) => item.stockByLocation.punePrimaryHub + item.stockByLocation.mumbaiWarehouse <= 0
  ).length;

  const filteredInventory = inventory.filter((item) => {
    if (inventoryFilter === 'RESTOCK_NEEDED') return isInventoryRestockNeeded(item);
    if (inventoryFilter === 'OUT_OF_STOCK') {
      return item.stockByLocation.punePrimaryHub + item.stockByLocation.mumbaiWarehouse <= 0;
    }
    return true;
  });

  const pendingMonogramCount = monogramSheet?.summary?.totalJobs ?? 0;

  return (
    <div className="max-w-7xl mx-auto px-6 py-8 space-y-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-[#221C16]/10">
        <div>
          <span className="text-xs font-mono uppercase tracking-widest text-[#8B4513]">
            Multichannel & Fulfillment Integration
          </span>
          <h1 className="font-display text-3xl font-bold text-[#16120E] mt-1">
            ERP, Inventory & Warehouse Ledger
          </h1>
          <p className="text-xs text-[#5C4D3E] mt-1">
            Multi-location stock tracking (Pune Primary Hub / Mumbai Warehouse), automated BOM consumption, GST invoicing, and atelier hot-stamping sheets.
          </p>
        </div>

        <button
          onClick={fetchErpData}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#221C16] border border-[#221C16]/15 rounded hover:bg-white"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Sync ERP State</span>
        </button>
      </div>

      {erpFeedback && (
        <div
          className={`p-3 rounded-lg border text-xs font-medium flex items-center justify-between gap-2 ${
            erpFeedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-900'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {erpFeedback.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            )}
            <span>{erpFeedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setErpFeedback(null)}
            className="p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {totalAlerts > 0 && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-800 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">
                Reorder Attention Required ({lowStockAlerts.lowStockSkus.length} SKU, {lowStockVariants.length} Colour Variant, {lowStockAlerts.lowStockBom.length} BOM Material)
              </div>
              <div className="text-[11px] text-amber-900 mt-0.5 font-mono">
                {[
                  ...lowStockVariants.slice(0, 6).map((v) => `${v.variantSku} (${v.totalStock}/${v.safetyThreshold})`),
                  ...lowStockAlerts.lowStockSkus
                    .filter((s) => !lowStockVariants.some((v) => v.sku === s.sku))
                    .map((s) => `${s.sku} (${s.totalStock}/${s.safetyStock})`),
                  ...lowStockAlerts.lowStockBom.map((b) => `${b.materialName} (${b.inventoryOnHand}/${b.safetyStock} ${b.unit})`)
                ].join(' · ')}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={sendingAlertEmail}
              onClick={handleSendLowStockAlertEmail}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-amber-800/30 bg-white text-amber-950 rounded text-[11px] font-semibold hover:bg-amber-100 disabled:opacity-50"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>{sendingAlertEmail ? 'Sending...' : 'Email Reorder Alert'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (lowStockAlerts.lowStockSkus.length > 0 || lowStockVariants.length > 0) {
                  setActiveTab('INVENTORY');
                  setInventoryFilter('RESTOCK_NEEDED');
                } else {
                  setActiveTab('BOM');
                }
              }}
              className="px-3 py-1.5 bg-amber-900 text-white rounded text-[11px] font-semibold hover:bg-amber-950"
            >
              Filter Restock Needed
            </button>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-[#221C16]/10 pb-2 overflow-x-auto">
        <button
          onClick={() => setActiveTab('INVENTORY')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
            activeTab === 'INVENTORY' ? 'bg-[#221C16] text-[#FAF7F2]' : 'text-[#5C4D3E] hover:text-[#16120E]'
          }`}
        >
          Stock by Location ({inventory.length})
        </button>
        <button
          onClick={() => setActiveTab('ORDERS')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
            activeTab === 'ORDERS' ? 'bg-[#221C16] text-[#FAF7F2]' : 'text-[#5C4D3E] hover:text-[#16120E]'
          }`}
        >
          Fulfillment & AWBs ({orders.length})
        </button>
        <button
          onClick={() => setActiveTab('INVOICES')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
            activeTab === 'INVOICES' ? 'bg-[#221C16] text-[#FAF7F2]' : 'text-[#5C4D3E] hover:text-[#16120E]'
          }`}
        >
          GST Invoices & Credit Notes ({invoices.length + creditNotes.length})
        </button>
        <button
          onClick={() => setActiveTab('BOM')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
            activeTab === 'BOM' ? 'bg-[#221C16] text-[#FAF7F2]' : 'text-[#5C4D3E] hover:text-[#16120E]'
          }`}
        >
          Bill of Materials ({bom.length})
        </button>
        <button
          onClick={() => setActiveTab('MONOGRAMS')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
            activeTab === 'MONOGRAMS' ? 'bg-[#221C16] text-[#FAF7F2]' : 'text-[#5C4D3E] hover:text-[#16120E]'
          }`}
        >
          <Stamp className="w-3.5 h-3.5" />
          <span>Monogram Production ({pendingMonogramCount})</span>
        </button>
      </div>

      {/* Tab 1: INVENTORY BY LOCATION */}
      {activeTab === 'INVENTORY' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white px-4 py-3 rounded-xl border border-[#221C16]/10 shadow-sm text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setInventoryFilter('ALL')}
                className={`px-3 py-1.5 rounded font-semibold transition-colors ${
                  inventoryFilter === 'ALL'
                    ? 'bg-[#221C16] text-[#FAF7F2]'
                    : 'bg-[#FAF7F2] text-[#5C4D3E] hover:text-[#16120E]'
                }`}
              >
                All Products ({inventory.length})
              </button>
              <button
                type="button"
                onClick={() => setInventoryFilter('RESTOCK_NEEDED')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded font-semibold transition-colors ${
                  inventoryFilter === 'RESTOCK_NEEDED'
                    ? 'bg-amber-800 text-white'
                    : 'bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Restock Needed ({restockNeededCount})</span>
              </button>
              <button
                type="button"
                onClick={() => setInventoryFilter('OUT_OF_STOCK')}
                className={`px-3 py-1.5 rounded font-semibold transition-colors ${
                  inventoryFilter === 'OUT_OF_STOCK'
                    ? 'bg-red-800 text-white'
                    : 'bg-red-50 text-red-900 border border-red-200 hover:bg-red-100'
                }`}
              >
                Out of Stock ({outOfStockCount})
              </button>
            </div>

            <button
              type="button"
              disabled={sendingAlertEmail || totalAlerts === 0}
              onClick={handleSendLowStockAlertEmail}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#221C16]/20 rounded font-semibold text-[#16120E] hover:bg-[#FAF7F2] disabled:opacity-40"
            >
              <Mail className="w-3.5 h-3.5 text-[#8B4513]" />
              <span>{sendingAlertEmail ? 'Sending Alert...' : 'Email Store Managers'}</span>
            </button>
          </div>

          <div className="bg-white rounded-xl border border-[#221C16]/10 shadow-sm overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#FAF7F2] border-b border-[#221C16]/10 text-[11px] font-mono text-[#5C4D3E] uppercase">
                  <th className="p-3.5">SKU / Product Name</th>
                  <th className="p-3.5 text-center">Pune Primary Hub</th>
                  <th className="p-3.5 text-center">Mumbai Hub</th>
                  <th className="p-3.5 text-center">Total On-Hand</th>
                  <th className="p-3.5 text-center">Safety Stock</th>
                  <th className="p-3.5 text-right">Selling Price</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221C16]/5 font-mono">
                {filteredInventory.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center font-sans text-xs text-[#5C4D3E]">
                      {inventoryFilter === 'RESTOCK_NEEDED'
                        ? 'All products and colour variants are comfortably above their ERP safety stock thresholds.'
                        : 'No products match the selected stock filter.'}
                    </td>
                  </tr>
                ) : filteredInventory.map((item) => {
                  const total = item.stockByLocation.punePrimaryHub + item.stockByLocation.mumbaiWarehouse;
                  const isOut = total <= 0;
                  const isLow = total > 0 && total <= item.safetyStock;

                  const variants = Array.isArray(item.colorVariants) ? item.colorVariants : [];
                  const perVariantThreshold = Math.max(1, Math.ceil((item.safetyStock || 5) / Math.max(1, variants.length)));
                  return (
                    <React.Fragment key={item.id}>
                      <tr className={`hover:bg-[#FAF7F2]/60 transition-colors ${isOut ? 'bg-red-50/40' : ''}`}>
                        <td className="p-3.5 font-sans font-medium text-[#16120E]">
                          <div className="font-bold flex items-center gap-2">
                            <span>{item.name}</span>
                            {isOut && (
                              <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-red-100 text-red-900">
                                Deactivated
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#5C4D3E] font-mono">
                            {item.sku} · Lot: {item.batchLotNumber}
                            {variants.length > 0 ? ` · ${variants.length} Colour Variants` : ''}
                          </div>
                        </td>
                        <td className="p-3.5 text-center tabular-nums font-bold">
                          {item.stockByLocation.punePrimaryHub} pcs
                        </td>
                        <td className="p-3.5 text-center tabular-nums font-bold">
                          {item.stockByLocation.mumbaiWarehouse} pcs
                        </td>
                        <td className="p-3.5 text-center tabular-nums">
                          <span
                            className={`px-2 py-0.5 rounded font-bold ${
                              isOut
                                ? 'bg-red-100 text-red-900'
                                : isLow
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {total} pcs {isOut ? '· Out of Stock' : isLow ? '· Low Stock' : ''}
                          </span>
                        </td>
                        <td className="p-3.5 text-center tabular-nums text-[#5C4D3E]">
                          <div className="inline-flex items-center justify-center gap-1.5">
                            <input
                              type="number"
                              min={0}
                              aria-label={`Safety stock for ${item.sku}`}
                              value={
                                safetyStockDrafts[item.sku] !== undefined
                                  ? safetyStockDrafts[item.sku]
                                  : item.safetyStock
                              }
                              onChange={(e) => {
                                const parsed = Math.max(0, parseInt(e.target.value || '0', 10) || 0);
                                setSafetyStockDrafts(prev => ({ ...prev, [item.sku]: parsed }));
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleSaveInlineSafetyStock(item);
                                }
                              }}
                              className="w-16 px-2 py-1 text-center border border-[#221C16]/20 rounded bg-[#FAF7F2] font-mono text-xs text-[#16120E] font-semibold focus:border-[#8B4513] focus:outline-none"
                            />
                            <span className="text-[11px] text-[#5C4D3E]">pcs</span>
                            {safetyStockDrafts[item.sku] !== undefined &&
                              safetyStockDrafts[item.sku] !== item.safetyStock && (
                                <button
                                  type="button"
                                  disabled={savingSafetySku === item.sku}
                                  onClick={() => handleSaveInlineSafetyStock(item)}
                                  className="px-2 py-1 text-[10px] font-sans font-semibold bg-[#8B4513] text-white rounded hover:bg-[#6E360F] disabled:opacity-50"
                                >
                                  {savingSafetySku === item.sku ? '...' : 'Save'}
                                </button>
                              )}
                          </div>
                        </td>
                        <td className="p-3.5 text-right tabular-nums font-bold text-[#16120E]">
                          ₹{item.sellingPrice.toLocaleString('en-IN')}
                        </td>
                        <td className="p-3.5 text-right">
                          <button
                            onClick={() => {
                              setAdjustingItem(item);
                              setAdjustVariantSku('');
                              setAdjustLocation('punePrimaryHub');
                              setNewQty(item.stockByLocation.punePrimaryHub);
                              setAdjustSafetyStock(item.safetyStock);
                            }}
                            className="px-2.5 py-1 text-[11px] font-sans font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22]"
                          >
                            Adjust Count
                          </button>
                        </td>
                      </tr>

                      {variants.map((v) => {
                        const vTotal = Math.max(0, Number(v.puneStock) || 0) + Math.max(0, Number(v.mumbaiStock) || 0);
                        const vOut = vTotal <= 0;
                        const vNeedsRestock = vTotal <= perVariantThreshold;
                        return (
                          <tr
                            key={`${item.id}_${v.variantSku}`}
                            className={`text-[11px] ${
                              vOut
                                ? 'bg-red-50/40 text-red-900/80'
                                : vNeedsRestock
                                ? 'bg-amber-50/40 text-amber-950'
                                : 'bg-[#FAF7F2]/50 text-[#5C4D3E]'
                            }`}
                          >
                            <td className="py-2 pl-8 pr-3.5 font-sans">
                              <div className="flex items-center gap-2">
                                <span
                                  className="w-3 h-3 rounded-full border border-[#221C16]/25 shrink-0"
                                  style={{ backgroundColor: v.colorHex }}
                                />
                                <span className="font-medium text-[#16120E]">{v.colorName}</span>
                                <span className="font-mono text-[10px] text-[#5C4D3E]">{v.variantSku}</span>
                                {v.isDefault && (
                                  <span className="font-mono text-[9px] uppercase tracking-wider px-1 py-0.5 rounded bg-[#EBE4D5] text-[#8B4513]">
                                    Default
                                  </span>
                                )}
                                {vNeedsRestock && (
                                  <span
                                    className={`font-mono text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded font-bold ${
                                      vOut ? 'bg-red-100 text-red-900' : 'bg-amber-100 text-amber-900'
                                    }`}
                                  >
                                    {vOut ? 'Out · Restock' : 'Restock Needed'}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2 px-3.5 text-center tabular-nums">{v.puneStock} pcs</td>
                            <td className="py-2 px-3.5 text-center tabular-nums">{v.mumbaiStock} pcs</td>
                            <td className="py-2 px-3.5 text-center tabular-nums">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                  vOut
                                    ? 'bg-red-100 text-red-900'
                                    : vNeedsRestock
                                    ? 'bg-amber-100 text-amber-900'
                                    : 'bg-white border border-[#221C16]/10 text-[#16120E]'
                                }`}
                              >
                                {vTotal} pcs {vOut ? '· Out' : vNeedsRestock ? `· ≤${perVariantThreshold}` : ''}
                              </span>
                            </td>
                            <td className="py-2 px-3.5 text-center text-[#5C4D3E]/50">—</td>
                            <td className="py-2 px-3.5 text-right text-[#5C4D3E]/50">—</td>
                            <td className="py-2 px-3.5 text-right font-sans">
                              <button
                                type="button"
                                onClick={() => {
                                  setAdjustingItem(item);
                                  setAdjustVariantSku(v.variantSku);
                                  setAdjustLocation('punePrimaryHub');
                                  setNewQty(v.puneStock);
                                  setAdjustSafetyStock(item.safetyStock);
                                }}
                                className="px-2 py-1 text-[10px] font-semibold border border-[#221C16]/20 bg-white text-[#221C16] rounded hover:bg-[#EBE4D5]/50"
                              >
                                Adjust Colour
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: FULFILLMENT & ORDERS */}
      {activeTab === 'ORDERS' && (
        <div className="space-y-4">
          {orders.some((o) => o.returnRequestStatus === 'REQUESTED') && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-800 shrink-0" />
                <span>
                  <strong>
                    {orders.filter((o) => o.returnRequestStatus === 'REQUESTED').length} Patron Return / Exchange Request(s)
                  </strong>{' '}
                  awaiting warehouse RMA review &amp; inspection.
                </span>
              </div>
            </div>
          )}
          <div className="bg-white rounded-xl border border-[#221C16]/10 shadow-sm overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#FAF7F2] border-b border-[#221C16]/10 text-[11px] font-mono text-[#5C4D3E] uppercase">
                  <th className="p-3.5">Order / Invoice / Date</th>
                  <th className="p-3.5">Patron</th>
                  <th className="p-3.5">Fulfillment Status</th>
                  <th className="p-3.5">Courier & AWB</th>
                  <th className="p-3.5 text-right">Amount</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221C16]/5 font-mono">
                {orders.map((ord) => {
                  const matchedInv = invoices.find((i) => i.orderId === ord.id);
                  const displayInvoiceNum = ord.invoiceNumber || matchedInv?.invoiceNumber;
                  return (
                  <tr key={ord.id} className="hover:bg-[#FAF7F2]/60 transition-colors">
                    <td className="p-3.5">
                      <div className="font-bold text-[#16120E]">{ord.orderNumber}</div>
                      {displayInvoiceNum && (
                        <button
                          type="button"
                          onClick={() => setPreviewDocNumber(displayInvoiceNum)}
                          className="mt-0.5 block text-left text-[11px] font-semibold text-[#8B4513] hover:underline"
                          title={`Preview GST Tax Invoice ${displayInvoiceNum}`}
                        >
                          {displayInvoiceNum}
                        </button>
                      )}
                      <div className="text-[10px] text-[#5C4D3E]">{ord.createdAt?.slice(0, 10)}</div>
                      {Array.isArray(ord.items) && ord.items.length > 0 && (
                        <div className="mt-1 space-y-0.5 font-sans">
                          {ord.items.map((it) => (
                            <div key={it.id} className="text-[10px] text-[#5C4D3E] flex items-center gap-1.5">
                              {it.colorHex && (
                                <span
                                  className="w-2 h-2 rounded-full border border-[#221C16]/25 shrink-0"
                                  style={{ backgroundColor: it.colorHex }}
                                />
                              )}
                              <span className="truncate max-w-[180px]">{it.productName}</span>
                              {it.colorName && <span className="font-mono text-[#8B4513]">[{it.colorName}]</span>}
                              <span className="font-mono">×{it.quantity}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="p-3.5 font-sans">
                      <div className="font-semibold text-[#16120E]">{ord.customerName}</div>
                      <div className="text-[11px] text-[#5C4D3E]">{ord.customerEmail}</div>
                    </td>
                    <td className="p-3.5">
                      <div className="space-y-1">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${
                            ord.status === 'DELIVERED'
                              ? 'bg-emerald-100 text-emerald-800'
                              : ord.status === 'DISPATCHED'
                              ? 'bg-blue-100 text-blue-800'
                              : ord.status === 'RETURNED'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {ord.status}
                        </span>
                        {ord.returnRequestStatus === 'REQUESTED' && (
                          <div className="text-[10px] font-sans text-amber-900 bg-amber-50 border border-amber-300 rounded px-2 py-1">
                            <strong className="font-mono">RETURN REQUESTED</strong>
                            {ord.returnReason ? ` · ${ord.returnReason.replace(/_/g, ' ')}` : ''}
                            {ord.returnNotes ? <div className="text-[#5C4D3E] truncate max-w-[200px]">{ord.returnNotes}</div> : null}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="p-3.5">
                      <div>{ord.awbNumber || 'Generating AWB...'}</div>
                      <div className="text-[10px] text-[#5C4D3E]">
                        {ord.courierPartner} · {ord.courierStatus}
                      </div>
                    </td>
                    <td className="p-3.5 text-right tabular-nums font-bold text-[#16120E]">
                      ₹{ord.totalAmount.toLocaleString('en-IN')}
                    </td>
                    <td className="p-3.5 text-right font-sans">
                      <div className="flex items-center justify-end gap-1.5">
                        {ord.status === 'PROCESSING' && (
                          <button
                            onClick={() => handleUpdateOrderStatus(ord.id, 'DISPATCHED')}
                            className="px-2 py-1 text-[10px] font-semibold bg-[#221C16] text-[#FAF7F2] rounded"
                          >
                            Dispatch Batch
                          </button>
                        )}
                        {ord.status === 'DISPATCHED' && (
                          <button
                            onClick={() => handleUpdateOrderStatus(ord.id, 'DELIVERED')}
                            className="px-2 py-1 text-[10px] font-semibold bg-emerald-800 text-white rounded"
                          >
                            Mark Delivered
                          </button>
                        )}
                        {ord.status !== 'RETURNED' && (
                          <button
                            onClick={() => {
                              setRestockChecked(true);
                              setRestockLocation('punePrimaryHub');
                              setRmaReason(ord.returnReason || 'TEXTURE_DEFECT');
                              setRmaOrder(ord);
                            }}
                            className={`px-2 py-1 text-[10px] font-semibold rounded ${
                              ord.returnRequestStatus === 'REQUESTED'
                                ? 'bg-amber-800 text-white hover:bg-amber-900'
                                : 'border border-red-300 text-red-800 hover:bg-red-50'
                            }`}
                          >
                            {ord.returnRequestStatus === 'REQUESTED' ? 'Review Return / RMA' : 'Initiate RMA'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: GST INVOICES & CREDIT NOTES */}
      {activeTab === 'INVOICES' && (
        <div className="space-y-6">
          <div className="p-4 rounded-xl bg-white border border-[#221C16]/10 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-bold text-[#16120E]">
                  GST Invoicing &amp; Monthly GSTR-1 Filing Export
                </h3>
                <p className="text-xs text-[#5C4D3E]">
                  Statutory GSTIN: <strong className="font-mono text-[#16120E]">{supplierGstin}</strong> (Rate: {gstRatePercent}% · State Code 27 – Maharashtra)
                </p>
              </div>
              <span
                className={`px-3 py-1 text-xs font-mono font-bold rounded border self-start sm:self-auto ${
                  gstEnabled
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                    : 'bg-red-50 text-red-800 border-red-300'
                }`}
              >
                {gstEnabled ? 'Active · Generation Enabled' : 'Suspended by Store Management'}
              </span>
            </div>

            {/* One-Click Monthly GSTR-1 & Tally Export Bar */}
            <div className="p-3.5 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10 space-y-3">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label className="font-semibold text-[#16120E]">Filing Period:</label>
                  <input
                    type="month"
                    value={gstr1Month === 'all' ? '' : gstr1Month}
                    onChange={(e) => {
                      if (e.target.value) setGstr1Month(e.target.value);
                    }}
                    className="px-2.5 py-1.5 text-xs font-mono bg-white border border-[#221C16]/20 rounded"
                  />
                  <button
                    type="button"
                    onClick={() => setGstr1Month('all')}
                    className={`px-2.5 py-1.5 text-[11px] font-semibold rounded border transition-colors ${
                      gstr1Month === 'all'
                        ? 'bg-[#221C16] text-[#FAF7F2] border-[#221C16]'
                        : 'bg-white text-[#5C4D3E] border-[#221C16]/20 hover:bg-[#EBE4D5]'
                    }`}
                  >
                    All Periods
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={downloadingGstr1Format !== null}
                    onClick={() => handleDownloadGstr1('xlsx')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5 text-[#C5A059]" />
                    <span>{downloadingGstr1Format === 'xlsx' ? 'Exporting...' : 'Download GSTR-1 (.xlsx)'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={downloadingGstr1Format !== null}
                    onClick={() => handleDownloadGstr1('csv')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white text-[#16120E] border border-[#221C16]/20 rounded hover:bg-[#EBE4D5] disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5 text-[#8B4513]" />
                    <span>{downloadingGstr1Format === 'csv' ? 'Exporting...' : 'Tally / GST Register (.csv)'}</span>
                  </button>
                </div>
              </div>

              {gstr1Summary && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 border-t border-[#221C16]/10 text-[11px] font-mono">
                  <div className="bg-white rounded p-2 border border-[#221C16]/10">
                    <div className="text-[10px] text-[#5C4D3E] font-sans">B2B / B2C Invoices</div>
                    <div className="font-bold text-[#16120E] mt-0.5">
                      {gstr1Summary.b2bCount} B2B · {gstr1Summary.b2cCount} B2C
                    </div>
                  </div>
                  <div className="bg-white rounded p-2 border border-[#221C16]/10">
                    <div className="text-[10px] text-[#5C4D3E] font-sans">Credit Notes</div>
                    <div className="font-bold text-red-900 mt-0.5">{gstr1Summary.creditNoteCount} Issued</div>
                  </div>
                  <div className="bg-white rounded p-2 border border-[#221C16]/10">
                    <div className="text-[10px] text-[#5C4D3E] font-sans">Net Taxable</div>
                    <div className="font-bold text-[#16120E] mt-0.5">
                      ₹{Math.round(gstr1Summary.netTaxable).toLocaleString('en-IN')}
                    </div>
                  </div>
                  <div className="bg-white rounded p-2 border border-[#221C16]/10">
                    <div className="text-[10px] text-[#5C4D3E] font-sans">CGST + SGST</div>
                    <div className="font-bold text-[#16120E] mt-0.5">
                      ₹{Math.round(gstr1Summary.netCgst + gstr1Summary.netSgst).toLocaleString('en-IN')}
                    </div>
                  </div>
                  <div className="bg-white rounded p-2 border border-[#221C16]/10">
                    <div className="text-[10px] text-[#5C4D3E] font-sans">Net IGST / Total Tax</div>
                    <div className="font-bold text-[#8B4513] mt-0.5">
                      ₹{Math.round(gstr1Summary.netIgst).toLocaleString('en-IN')} / ₹{Math.round(gstr1Summary.netTax).toLocaleString('en-IN')}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-[#221C16]/10 shadow-sm overflow-x-auto">
            <div className="p-3.5 bg-[#FAF7F2] border-b border-[#221C16]/10 font-bold text-xs text-[#16120E]">
              Tax Invoices Issued ({invoices.length})
            </div>
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="border-b border-[#221C16]/10 text-[11px] text-[#5C4D3E] uppercase">
                  <th className="p-3.5">Invoice No.</th>
                  <th className="p-3.5">Order Ref &amp; AWB</th>
                  <th className="p-3.5">Supply State</th>
                  <th className="p-3.5 text-right">Taxable Value</th>
                  <th className="p-3.5 text-right">CGST / SGST</th>
                  <th className="p-3.5 text-right">IGST</th>
                  <th className="p-3.5 text-right">Total Invoice</th>
                  <th className="p-3.5 text-right font-sans">Tax Document</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221C16]/5">
                {invoices.map((inv) => {
                  const linkedOrd = orders.find((o) => o.id === inv.orderId);
                  const orderRef = inv.orderNumber || linkedOrd?.orderNumber || inv.orderId;
                  const awbRef = inv.awbNumber || linkedOrd?.awbNumber;
                  const patronName = inv.customerName || linkedOrd?.customerName;
                  const buyerGstin = inv.customerGstin || linkedOrd?.buyerGstin;
                  const buyerCompany = inv.buyerCompanyName || linkedOrd?.buyerCompanyName;
                  return (
                  <tr key={inv.id} className="hover:bg-[#FAF7F2]/60">
                    <td className="p-3.5 font-bold text-[#16120E]">
                      <div>{inv.invoiceNumber}</div>
                      {buyerGstin && (
                        <div className="mt-1 inline-block px-1.5 py-0.5 text-[9.5px] font-semibold bg-[#FBF4E5] text-[#8B4513] border border-[#DFC99B] rounded">
                          B2B · {buyerGstin}
                        </div>
                      )}
                    </td>
                    <td className="p-3.5">
                      <div className="font-semibold text-[#16120E]">{orderRef}</div>
                      {buyerCompany && (
                        <div className="text-[10.5px] font-sans font-semibold text-[#221C16]">{buyerCompany}</div>
                      )}
                      <div className="text-[10px] text-[#5C4D3E]">
                        {awbRef ? `AWB: ${awbRef}` : ''}
                        {patronName ? `${awbRef ? ' · ' : ''}${patronName}` : ''}
                      </div>
                    </td>
                    <td className="p-3.5 text-[#5C4D3E]">
                      {inv.placeOfSupply} {inv.isInterState ? '(Inter-State)' : '(Intra-State)'}
                    </td>
                    <td className="p-3.5 text-right tabular-nums">₹{inv.taxableValue.toLocaleString('en-IN')}</td>
                    <td className="p-3.5 text-right tabular-nums text-[#5C4D3E]">
                      ₹{(inv.cgstAmount + inv.sgstAmount).toLocaleString('en-IN')}
                    </td>
                    <td className="p-3.5 text-right tabular-nums text-[#8B4513]">
                      ₹{inv.igstAmount.toLocaleString('en-IN')}
                    </td>
                    <td className="p-3.5 text-right tabular-nums font-bold text-[#16120E]">
                      ₹{inv.totalInvoiceAmount.toLocaleString('en-IN')}
                    </td>
                    <td className="p-3.5 text-right font-sans">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setPreviewDocNumber(inv.invoiceNumber)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold border border-[#221C16]/20 text-[#221C16] rounded hover:bg-[#FAF7F2]"
                        >
                          <Eye className="w-3 h-3 text-[#8B4513]" />
                          <span>Preview / Print</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadPdf(inv.invoiceNumber)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22]"
                        >
                          <Download className="w-3 h-3 text-[#C5A059]" />
                          <span>PDF</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {creditNotes.length > 0 && (
            <div className="bg-white rounded-xl border border-[#221C16]/10 shadow-sm overflow-x-auto">
              <div className="p-3.5 bg-red-50/60 border-b border-red-200 font-bold text-xs text-red-900">
                GST Credit Notes ({creditNotes.length})
              </div>
              <table className="w-full text-left border-collapse text-xs font-mono">
                <thead>
                  <tr className="border-b border-[#221C16]/10 text-[11px] text-[#5C4D3E] uppercase">
                    <th className="p-3.5">Credit Note No.</th>
                    <th className="p-3.5">Against Invoice</th>
                    <th className="p-3.5">Reason</th>
                    <th className="p-3.5 text-right">Total Credit Value</th>
                    <th className="p-3.5 text-right font-sans">Credit Note Doc</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#221C16]/5">
                  {creditNotes.map((cn) => (
                    <tr key={cn.id}>
                      <td className="p-3.5 font-bold text-red-900">{cn.creditNoteNumber}</td>
                      <td className="p-3.5 text-[#5C4D3E]">{cn.originalInvoiceNumber}</td>
                      <td className="p-3.5 text-[#5C4D3E]">{cn.reason}</td>
                      <td className="p-3.5 text-right tabular-nums font-bold text-red-900">
                        ₹{cn.totalCreditAmount.toLocaleString('en-IN')}
                      </td>
                      <td className="p-3.5 text-right font-sans">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setPreviewDocNumber(cn.creditNoteNumber)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold border border-[#221C16]/20 text-[#221C16] rounded hover:bg-[#FAF7F2]"
                          >
                            <Eye className="w-3 h-3 text-[#8B4513]" />
                            <span>Preview</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownloadPdf(cn.creditNoteNumber)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22]"
                          >
                            <Download className="w-3 h-3 text-[#C5A059]" />
                            <span>PDF</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 4: BILL OF MATERIALS (BOM) */}
      {activeTab === 'BOM' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-[#221C16]/10 shadow-sm overflow-x-auto">
            <div className="p-3.5 bg-[#FAF7F2] border-b border-[#221C16]/10 font-bold text-xs text-[#16120E] flex items-center justify-between">
              <span>Raw Materials & Supply Chain Sourcing ({bom.length})</span>
              <button
                onClick={() => setShowAddBom(true)}
                className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22]"
              >
                <Plus className="w-3.5 h-3.5 text-[#C5A059]" />
                <span>Add Raw Material</span>
              </button>
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#221C16]/10 text-[11px] font-mono text-[#5C4D3E] uppercase">
                  <th className="p-3.5">Raw Material</th>
                  <th className="p-3.5">Target SKU</th>
                  <th className="p-3.5">Qty / Finished Unit</th>
                  <th className="p-3.5">Inventory On Hand</th>
                  <th className="p-3.5">Safety Threshold</th>
                  <th className="p-3.5">Guild / Vendor Partner</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221C16]/5 font-mono">
                {bom.map((b) => {
                  const threshold = typeof b.safetyStock === 'number' ? b.safetyStock : 50;
                  const isLow = b.inventoryOnHand <= threshold;
                  return (
                    <tr key={b.id} className={`hover:bg-[#FAF7F2]/60 ${isLow ? 'bg-amber-50/40' : ''}`}>
                      <td className="p-3.5 font-sans font-semibold text-[#16120E]">
                        <div className="flex items-center gap-2">
                          <span>{b.materialName}</span>
                          {isLow && (
                            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-amber-100 text-amber-900">
                              Reorder
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-3.5 text-[#5C4D3E]">{b.parentSku}</td>
                      <td className="p-3.5 tabular-nums">{b.quantityPerUnit} {b.unit}</td>
                      <td className={`p-3.5 font-bold tabular-nums ${isLow ? 'text-amber-900' : 'text-[#1B332A]'}`}>
                        {b.inventoryOnHand} {b.unit}
                      </td>
                      <td className="p-3.5 tabular-nums text-[#5C4D3E]">{threshold} {b.unit}</td>
                      <td className="p-3.5 font-sans text-[#5C4D3E]">{b.vendorName}</td>
                      <td className="p-3.5 text-right font-sans">
                        <button
                          type="button"
                          onClick={() => {
                            setAdjustingBom(b);
                            setBomAdjustOnHand(b.inventoryOnHand);
                            setBomAdjustSafety(threshold);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22]"
                        >
                          <Sliders className="w-3 h-3 text-[#C5A059]" />
                          <span>Replenish</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 5: BESPOKE MONOGRAM PRODUCTION SHEET */}
      {activeTab === 'MONOGRAMS' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-[#221C16]/10 shadow-sm p-4 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <div className="text-[10px] font-mono uppercase tracking-widest text-[#8B4513]">
                  Pune Primary Atelier · Hot-Stamping Bench Queue
                </div>
                <h2 className="font-display text-lg font-bold text-[#16120E]">
                  Bespoke Monogram Production Sheet
                </h2>
                <p className="text-xs text-[#5C4D3E]">
                  Export a daily batch PDF or print sheet of pending hot-stamping vectors (initials, foil type, font, placement, order ID, colour variant) for workshop artisans.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={monogramStatus}
                  onChange={(e) => setMonogramStatus(e.target.value === 'all' ? 'all' : 'pending')}
                  className="px-2.5 py-1.5 border border-[#221C16]/20 rounded bg-[#FAF7F2] font-medium text-[#16120E]"
                >
                  <option value="pending">Pending Workshop Queue</option>
                  <option value="all">All Active Orders</option>
                </select>

                <input
                  type="date"
                  value={monogramDate === 'all' ? '' : monogramDate}
                  onChange={(e) => setMonogramDate(e.target.value || 'all')}
                  aria-label="Filter monogram batch date"
                  className="px-2.5 py-1.5 border border-[#221C16]/20 rounded bg-[#FAF7F2] font-mono text-[#16120E]"
                />

                <button
                  type="button"
                  onClick={() => setMonogramDate(new Date().toISOString().slice(0, 10))}
                  className="px-2.5 py-1.5 border border-[#221C16]/20 rounded text-[11px] font-semibold text-[#5C4D3E] hover:bg-[#FAF7F2]"
                >
                  Today
                </button>

                <button
                  type="button"
                  onClick={() => setMonogramDate('all')}
                  className={`px-2.5 py-1.5 rounded text-[11px] font-semibold border ${
                    monogramDate === 'all'
                      ? 'bg-[#221C16] text-[#FAF7F2] border-[#221C16]'
                      : 'border-[#221C16]/20 text-[#5C4D3E] hover:bg-[#FAF7F2]'
                  }`}
                >
                  All Dates
                </button>

                <button
                  type="button"
                  disabled={downloadingMonogram}
                  onClick={handleDownloadMonogramPdf}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#221C16] text-[#FAF7F2] rounded font-semibold hover:bg-[#342B22] disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5 text-[#C5A059]" />
                  <span>{downloadingMonogram ? 'Preparing...' : 'Download Sheet (PDF)'}</span>
                </button>

                <button
                  type="button"
                  disabled={downloadingMonogram}
                  onClick={handleOpenMonogramPrintPreview}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#221C16]/20 bg-white text-[#16120E] rounded font-semibold hover:bg-[#FAF7F2] disabled:opacity-50"
                >
                  <Printer className="w-3.5 h-3.5 text-[#8B4513]" />
                  <span>Print Preview</span>
                </button>
              </div>
            </div>

            {monogramSheet && (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 font-mono text-xs pt-2 border-t border-[#221C16]/10">
                <div className="p-2.5 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10">
                  <div className="text-[10px] uppercase text-[#5C4D3E]">Hot-Stamp Jobs</div>
                  <div className="text-base font-bold text-[#16120E]">{monogramSheet.summary.totalJobs}</div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10">
                  <div className="text-[10px] uppercase text-[#5C4D3E]">Total Pieces</div>
                  <div className="text-base font-bold text-[#16120E]">{monogramSheet.summary.totalPieces}</div>
                </div>
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200">
                  <div className="text-[10px] uppercase text-amber-800">24K Gold Foil</div>
                  <div className="text-base font-bold text-amber-950">{monogramSheet.summary.goldFoilCount} pcs</div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[10px] uppercase text-slate-600">Silver Foil</div>
                  <div className="text-base font-bold text-slate-900">{monogramSheet.summary.silverFoilCount} pcs</div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#F5EFE6] border border-[#221C16]/15">
                  <div className="text-[10px] uppercase text-[#5C4D3E]">Blind Deboss</div>
                  <div className="text-base font-bold text-[#16120E]">{monogramSheet.summary.blindDebossCount} pcs</div>
                </div>
              </div>
            )}
          </div>

          <div className="bg-white rounded-xl border border-[#221C16]/10 shadow-sm overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#FAF7F2] border-b border-[#221C16]/10 text-[11px] font-mono text-[#5C4D3E] uppercase">
                  <th className="p-3.5">Order ID / Patron</th>
                  <th className="p-3.5">Piece &amp; Colour Variant</th>
                  <th className="p-3.5 text-center">Monogram Initials</th>
                  <th className="p-3.5 text-center">Foil Type &amp; Font</th>
                  <th className="p-3.5">Placement</th>
                  <th className="p-3.5 text-center">Qty</th>
                  <th className="p-3.5 text-center">Order Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221C16]/5">
                {!monogramSheet || monogramSheet.jobs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-[#5C4D3E]">
                      No bespoke monogram hot-stamping jobs match this filter ({monogramDate === 'all' ? 'All Dates' : monogramDate} · {monogramStatus === 'pending' ? 'Pending Queue' : 'All Orders'}).
                    </td>
                  </tr>
                ) : (
                  monogramSheet.jobs.map((job) => (
                    <tr key={job.id} className="hover:bg-[#FAF7F2]/60">
                      <td className="p-3.5">
                        <div className="font-mono font-bold text-[#16120E]">{job.orderNumber}</div>
                        <div className="text-[11px] text-[#5C4D3E]">{job.customerName}</div>
                        <div className="text-[10px] font-mono text-[#5C4D3E]/80">{job.orderDateIst}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="font-semibold text-[#16120E]">{job.productName}</div>
                        <div className="flex items-center gap-1.5 text-[11px] text-[#5C4D3E] mt-0.5">
                          {job.colorHex && (
                            <span
                              className="w-2.5 h-2.5 rounded-full border border-[#221C16]/30 inline-block"
                              style={{ backgroundColor: job.colorHex }}
                            />
                          )}
                          <span>{job.colorName}</span>
                          <span className="font-mono text-[10px]">({job.variantSku || job.sku})</span>
                        </div>
                      </td>
                      <td className="p-3.5 text-center">
                        <span className="inline-block px-3 py-1 border-2 border-[#221C16] bg-[#FAF7F2] font-display text-base font-bold tracking-[0.2em] text-[#16120E] rounded">
                          {job.monogramText}
                        </span>
                      </td>
                      <td className="p-3.5 text-center">
                        <span
                          className={`inline-block px-2 py-0.5 rounded font-mono text-[10px] font-bold ${
                            job.foilStyle === 'GOLD_FOIL'
                              ? 'bg-amber-100 text-amber-900'
                              : job.foilStyle === 'SILVER_FOIL'
                              ? 'bg-slate-100 text-slate-800'
                              : 'bg-[#EBE4D5] text-[#4A3728]'
                          }`}
                        >
                          {job.foilLabel}
                        </span>
                        <div className="text-[10px] font-mono text-[#5C4D3E] mt-0.5">{job.fontFamily}</div>
                      </td>
                      <td className="p-3.5 text-[#16120E]">{job.placement}</td>
                      <td className="p-3.5 text-center font-mono font-bold text-[#16120E]">{job.quantity}</td>
                      <td className="p-3.5 text-center">
                        <span className="px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#FAF7F2] border border-[#221C16]/15 text-[#16120E]">
                          {job.orderStatus}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal: Printable Monogram Production Sheet Preview */}
      {monogramPrintHtml && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/75 backdrop-blur-sm">
          <div className="bg-white rounded-xl border border-[#221C16]/20 w-full max-w-4xl h-[88vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-5 py-3 bg-[#221C16] text-[#FAF7F2] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-mono">
                <Stamp className="w-4 h-4 text-[#C5A059]" />
                <span>Atelier Bespoke Monogram Production Sheet Preview</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => monogramIframeRef.current?.contentWindow?.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1 bg-[#C5A059] text-[#16120E] rounded text-xs font-bold hover:bg-[#D4B06A]"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Sheet</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadMonogramPdf}
                  className="inline-flex items-center gap-1.5 px-3 py-1 border border-[#FAF7F2]/30 text-[#FAF7F2] rounded text-xs font-semibold hover:bg-white/10"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Save PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMonogramPrintHtml(null)}
                  className="p-1 text-[#FAF7F2]/75 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <iframe
              ref={monogramIframeRef}
              title="Bespoke Monogram Production Sheet"
              sandbox="allow-modals allow-same-origin"
              srcDoc={monogramPrintHtml}
              className="w-full flex-1 bg-[#FAF7F2]"
            />
          </div>
        </div>
      )}

      {/* Modal: Adjust Stock Count */}
      {adjustingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border p-6 max-w-sm w-full space-y-4 shadow-2xl">
            <h3 className="font-display text-lg font-bold text-[#16120E]">
              Adjust Inventory Count
            </h3>
            <p className="text-xs text-[#5C4D3E]">
              Item: <strong>{adjustingItem.name}</strong> ({adjustingItem.sku})
            </p>
            <p className="text-[11px] text-[#8B4513] bg-[#FAF7F2] p-2 rounded border">
              Setting total stock across locations to 0 automatically deactivates this product as Out of Stock. Changes persist permanently in the database.
            </p>

            <form onSubmit={handleSaveStockAdjust} className="space-y-3 text-xs">
              {Array.isArray(adjustingItem.colorVariants) && adjustingItem.colorVariants.length > 0 && (
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Target Colour Variant</label>
                  <select
                    value={adjustVariantSku}
                    onChange={(e) => {
                      const nextVarSku = e.target.value;
                      setAdjustVariantSku(nextVarSku);
                      if (nextVarSku) {
                        const matched = adjustingItem.colorVariants?.find((v) => v.variantSku === nextVarSku);
                        if (matched) {
                          setNewQty(adjustLocation === 'punePrimaryHub' ? matched.puneStock : matched.mumbaiStock);
                        }
                      } else {
                        setNewQty(adjustingItem.stockByLocation[adjustLocation]);
                      }
                    }}
                    className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                  >
                    <option value="">All Colours (Whole SKU Rebalance)</option>
                    {adjustingItem.colorVariants.map((v) => (
                      <option key={v.variantSku} value={v.variantSku}>
                        {v.colorName} ({v.variantSku}) — Pune: {v.puneStock}, Mumbai: {v.mumbaiStock}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-[#5C4D3E] mb-1">Target Location</label>
                <select
                  value={adjustLocation}
                  onChange={(e) => {
                    const loc = e.target.value as 'punePrimaryHub' | 'mumbaiWarehouse';
                    setAdjustLocation(loc);
                    if (adjustVariantSku && adjustingItem.colorVariants) {
                      const matched = adjustingItem.colorVariants.find((v) => v.variantSku === adjustVariantSku);
                      if (matched) {
                        setNewQty(loc === 'punePrimaryHub' ? matched.puneStock : matched.mumbaiStock);
                        return;
                      }
                    }
                    setNewQty(adjustingItem.stockByLocation[loc]);
                  }}
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                >
                  <option value="punePrimaryHub">Pune Primary Hub</option>
                  <option value="mumbaiWarehouse">Mumbai Warehouse Hub</option>
                </select>
              </div>

              <div>
                <label className="block text-[#5C4D3E] mb-1">New Verified Count (pcs)</label>
                <input
                  type="number"
                  min={0}
                  value={newQty}
                  onChange={(e) => setNewQty(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full px-3 py-1.5 border rounded font-mono font-bold bg-[#FAF7F2]"
                />
              </div>

              <div>
                <label className="block text-[#5C4D3E] mb-1">Safety Stock Threshold (pcs)</label>
                <input
                  type="number"
                  min={0}
                  value={adjustSafetyStock}
                  onChange={(e) => setAdjustSafetyStock(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full px-3 py-1.5 border rounded font-mono font-bold bg-[#FAF7F2]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t">
                <button
                  type="button"
                  onClick={() => setAdjustingItem(null)}
                  className="px-3 py-1.5 border rounded text-[#5C4D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-[#221C16] text-[#FAF7F2] font-semibold rounded hover:bg-[#342B22]"
                >
                  Save Permanently
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Replenish / Adjust BOM Material */}
      {adjustingBom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border p-6 max-w-sm w-full space-y-4 shadow-2xl">
            <h3 className="font-display text-lg font-bold text-[#16120E]">
              Replenish BOM Raw Material
            </h3>
            <p className="text-xs text-[#5C4D3E]">
              <strong>{adjustingBom.materialName}</strong> ({adjustingBom.parentSku})
            </p>
            <form onSubmit={handleSaveBomAdjust} className="space-y-3 text-xs">
              <div>
                <label className="block text-[#5C4D3E] mb-1">
                  Inventory On Hand ({adjustingBom.unit})
                </label>
                <input
                  type="number"
                  min={0}
                  value={bomAdjustOnHand}
                  onChange={(e) => setBomAdjustOnHand(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full px-3 py-1.5 border rounded font-mono font-bold bg-[#FAF7F2]"
                />
              </div>

              <div>
                <label className="block text-[#5C4D3E] mb-1">
                  Safety Reorder Threshold ({adjustingBom.unit})
                </label>
                <input
                  type="number"
                  min={0}
                  value={bomAdjustSafety}
                  onChange={(e) => setBomAdjustSafety(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t">
                <button
                  type="button"
                  onClick={() => setAdjustingBom(null)}
                  className="px-3 py-1.5 border rounded text-[#5C4D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-[#221C16] text-[#FAF7F2] font-semibold rounded hover:bg-[#342B22]"
                >
                  Save BOM Stock
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add BOM Material */}
      {showAddBom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border p-6 max-w-md w-full space-y-4 shadow-2xl">
            <h3 className="font-display text-lg font-bold text-[#16120E]">
              Add Bill of Materials Entry
            </h3>
            <form onSubmit={handleAddBomSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block text-[#5C4D3E] mb-1">Raw Material Name</label>
                <input
                  type="text"
                  required
                  value={bomMaterialName}
                  onChange={(e) => setBomMaterialName(e.target.value)}
                  placeholder="e.g. Solid Brass YKK #8 Zipper Coil"
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Target SKU</label>
                  <input
                    type="text"
                    required
                    value={bomParentSku}
                    onChange={(e) => setBomParentSku(e.target.value)}
                    className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                  />
                </div>
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Unit</label>
                  <select
                    value={bomUnit}
                    onChange={(e) => setBomUnit(e.target.value as any)}
                    className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                  >
                    <option value="SQ_FT">SQ_FT</option>
                    <option value="METERS">METERS</option>
                    <option value="PIECES">PIECES</option>
                    <option value="GRAMS">GRAMS</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Qty Per Unit</label>
                  <input
                    type="number"
                    min={1}
                    value={bomQtyPerUnit}
                    onChange={(e) => setBomQtyPerUnit(parseInt(e.target.value || '1', 10))}
                    className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                  />
                </div>
                <div>
                  <label className="block text-[#5C4D3E] mb-1">On Hand</label>
                  <input
                    type="number"
                    min={0}
                    value={bomOnHand}
                    onChange={(e) => setBomOnHand(parseInt(e.target.value || '0', 10))}
                    className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                  />
                </div>
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Safety Alert</label>
                  <input
                    type="number"
                    min={0}
                    value={bomSafetyStock}
                    onChange={(e) => setBomSafetyStock(parseInt(e.target.value || '0', 10))}
                    className="w-full px-3 py-1.5 border rounded font-mono bg-[#FAF7F2]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[#5C4D3E] mb-1">Vendor / Tannery Partner</label>
                <input
                  type="text"
                  required
                  value={bomVendor}
                  onChange={(e) => setBomVendor(e.target.value)}
                  placeholder="e.g. Pune Precision Hardware Works"
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t">
                <button
                  type="button"
                  onClick={() => setShowAddBom(false)}
                  className="px-3 py-1.5 border rounded text-[#5C4D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-[#221C16] text-[#FAF7F2] font-semibold rounded hover:bg-[#342B22]"
                >
                  Add Material
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: RMA Return */}
      {rmaOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#16120E]/70 backdrop-blur-sm">
          <div className="bg-white rounded-xl border p-6 max-w-md w-full space-y-4 shadow-2xl">
            <h3 className="font-display text-lg font-bold text-[#16120E]">
              Initiate RMA Return & Credit Note
            </h3>
            <p className="text-xs text-[#5C4D3E]">
              Order: <strong className="font-mono text-[#16120E]">{rmaOrder.orderNumber}</strong> ({rmaOrder.customerName})
            </p>

            <form onSubmit={handleProcessRma} className="space-y-3 text-xs">
              <div>
                <label className="block text-[#5C4D3E] mb-1">Return Reason</label>
                <select
                  value={rmaReason}
                  onChange={(e) => setRmaReason(e.target.value as any)}
                  className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                >
                  <option value="COLOR_MISMATCH">Color / Texture Expectation Mismatch</option>
                  <option value="TEXTURE_DEFECT">Natural Leather Grain Defect</option>
                  <option value="HARDWARE_DAMAGE">Solid Brass Hardware Transit Damage</option>
                  <option value="INCORRECT_SIZE">Waist Size Belt Exchange</option>
                </select>
              </div>

              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={restockChecked}
                  onChange={(e) => setRestockChecked(e.target.checked)}
                />
                <span>Restock inspected piece into warehouse inventory</span>
              </label>

              {restockChecked && (
                <div>
                  <label className="block text-[#5C4D3E] mb-1">Destination Warehouse Hub</label>
                  <select
                    value={restockLocation}
                    onChange={(e) => setRestockLocation(e.target.value as 'punePrimaryHub' | 'mumbaiWarehouse')}
                    className="w-full px-3 py-1.5 border rounded bg-[#FAF7F2]"
                  >
                    <option value="punePrimaryHub">Pune Primary Hub</option>
                    <option value="mumbaiWarehouse">Mumbai Warehouse</option>
                  </select>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t">
                <button
                  type="button"
                  onClick={() => setRmaOrder(null)}
                  className="px-3 py-1.5 border rounded text-[#5C4D3E]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 bg-red-800 text-white font-semibold rounded hover:bg-red-900"
                >
                  Authorize RMA & Credit Note
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {previewDocNumber && (
        <Suspense fallback={null}>
          <InvoicePreviewModal
            documentNumber={previewDocNumber}
            authToken={authToken}
            onClose={() => setPreviewDocNumber(null)}
          />
        </Suspense>
      )}
    </div>
  );
};
