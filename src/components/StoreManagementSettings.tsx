import React, { useState, useEffect, useMemo } from 'react';
import { AlertTriangle, Lock, Database, CheckCircle2, Server, Sliders, Plus, Trash2, Radio, FileSpreadsheet, BookOpen, Upload, Download, Film, Globe, Tag, Edit3 } from 'lucide-react';
import {
  StoreManagementConfig,
  AuditLogEntry,
  AuthUser,
  PromoCodeRule,
  PromoTargetScope,
  PromoVariantTarget,
  KnowledgeBaseEntry,
  ConsolidatedReportPeriod,
  DailyReportDispatchStatus,
  Category,
  Product
} from '../types/index.ts';
import { SeoMetadataManager } from './SeoMetadataManager.tsx';
import { normalizePromoCode, getPromoScopeSummary } from '../utils/promoEngine.ts';

interface MySQLStatus {
  connected: boolean;
  host: string;
  port: number;
  database: string;
  user: string;
  configSource?: 'env' | 'persisted_ui' | 'none';
  lastSyncAt?: string | null;
  lastError?: string | null;
}

interface ProviderReadiness {
  provider: string;
  category: 'PAYMENTS' | 'LOGISTICS' | 'MESSAGING' | 'SECURITY';
  configured: boolean;
  mode: 'LIVE' | 'SANDBOX_FALLBACK';
  summary: string;
}

interface StoreManagementSettingsProps {
  currentUser: AuthUser | null;
  authToken: string;
  catalog?: { categories: Category[]; products: Product[] };
  onCatalogUpdated?: (nextCatalog: { categories: any[]; products: any[] }) => void;
  onOperationalConfigUpdated?: (cfg: {
    gstRatePercent?: number;
    patronIdleTimeoutMinutes?: number;
    staffIdleTimeoutMinutes?: number;
  }) => void;
}

export const StoreManagementSettings: React.FC<StoreManagementSettingsProps> = ({
  currentUser,
  authToken,
  catalog,
  onCatalogUpdated,
  onOperationalConfigUpdated
}) => {
  const [config, setConfig] = useState<StoreManagementConfig | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [isMasterSuperAdmin, setIsMasterSuperAdmin] = useState(false);
  const [mysqlStatus, setMysqlStatus] = useState<MySQLStatus | null>(null);
  const [integrations, setIntegrations] = useState<ProviderReadiness[]>([]);
  const [lastPersistError, setLastPersistError] = useState<string | null>(null);

  // Add Authorized Admin User ID Form
  const [newUserId, setNewUserId] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<'STORE_MANAGER' | 'SUPPORT_AGENT' | 'LOGISTICS_COORDINATOR'>('STORE_MANAGER');

  // Operational Rules, GST Metadata & Promo Engine Form
  const [abandonmentMinutes, setAbandonmentMinutes] = useState(15);
  const [patronIdleTimeoutMinutes, setPatronIdleTimeoutMinutes] = useState(30);
  const [staffIdleTimeoutMinutes, setStaffIdleTimeoutMinutes] = useState(15);
  const [supplierGstin, setSupplierGstin] = useState('27AABCB1234F1Z8');
  const [gstRatePercent, setGstRatePercent] = useState(18);
  const [promoCodes, setPromoCodes] = useState<PromoCodeRule[]>([]);
  const [editingPromoCode, setEditingPromoCode] = useState<string | null>(null);
  const [newPromoCode, setNewPromoCode] = useState('');
  const [newPromoDiscountType, setNewPromoDiscountType] = useState<'PERCENTAGE' | 'FLAT_INR'>('PERCENTAGE');
  const [newPromoDiscount, setNewPromoDiscount] = useState(10);
  const [newPromoDesc, setNewPromoDesc] = useState('');
  const [promoUiMode, setPromoUiMode] = useState<
    'ALL_STOREFRONT' | 'SELECTED_PRODUCTS' | 'SINGLE_PRODUCT' | 'SPECIFIC_COLOR_ALL' | 'SPECIFIC_PRODUCT_COLOR'
  >('ALL_STOREFRONT');
  const [selectedPromoProductIds, setSelectedPromoProductIds] = useState<string[]>([]);
  const [singlePromoProductId, setSinglePromoProductId] = useState<string>('');
  const [selectedPromoColorNames, setSelectedPromoColorNames] = useState<string[]>([]);
  const [customPromoColorInput, setCustomPromoColorInput] = useState('');
  const [selectedPromoVariants, setSelectedPromoVariants] = useState<PromoVariantTarget[]>([]);
  const [promoMinOrderInr, setPromoMinOrderInr] = useState('');
  const [promoMaxDiscountInr, setPromoMaxDiscountInr] = useState('');
  const [promoValidFrom, setPromoValidFrom] = useState('');
  const [promoValidUntil, setPromoValidUntil] = useState('');
  const [promoUsageLimit, setPromoUsageLimit] = useState('');
  const [isSavingRules, setIsSavingRules] = useState(false);

  const catalogProducts = catalog?.products || [];
  const availableStoreColors = useMemo(() => {
    const colorMap = new Map<string, { colorName: string; colorHex: string; count: number }>();
    for (const prod of catalogProducts) {
      for (const variant of prod.colorVariants || []) {
        const name = (variant.colorName || '').trim();
        if (!name) continue;
        const key = name.toLowerCase();
        const existing = colorMap.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          colorMap.set(key, {
            colorName: name,
            colorHex: variant.colorHex || '#8B4513',
            count: 1
          });
        }
      }
    }
    return Array.from(colorMap.values()).sort((a, b) => a.colorName.localeCompare(b.colorName));
  }, [catalogProducts]);

  // Hostinger Local MySQL Configuration Form
  const [mysqlHost, setMysqlHost] = useState('localhost');
  const [mysqlPort, setMysqlPort] = useState(3306);
  const [mysqlDatabase, setMysqlDatabase] = useState('');
  const [mysqlUser, setMysqlUser] = useState('');
  const [mysqlPassword, setMysqlPassword] = useState('');
  const [isConnectingMysql, setIsConnectingMysql] = useState(false);

  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isTogglingGst, setIsTogglingGst] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [isResettingTransactional, setIsResettingTransactional] = useState(false);
  const [lastDailyReportDate, setLastDailyReportDate] = useState<string | null>(null);
  const [dailyReportStatus, setDailyReportStatus] = useState<{
    status: DailyReportDispatchStatus;
    attempts: number;
    nextRetryAt: string | null;
    lastError: string | null;
    failureNotifiedAt: string | null;
    yesterdayIstDate: string;
  } | null>(null);
  const [isSendingDailyReport, setIsSendingDailyReport] = useState(false);
  const [downloadingReportPeriod, setDownloadingReportPeriod] = useState<ConsolidatedReportPeriod | null>(null);
  const [gstr1ExportMonth, setGstr1ExportMonth] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [downloadingGstr1Format, setDownloadingGstr1Format] = useState<'xlsx' | 'csv' | null>(null);
  const [downloadingBackupFormat, setDownloadingBackupFormat] = useState<'json' | 'sql' | null>(null);
  const [lastBackupNote, setLastBackupNote] = useState<string | null>(null);
  const [seoDiscoveryStatus, setSeoDiscoveryStatus] = useState<{
    sitemapUrl: string;
    robotsUrl: string;
    urlCount: number;
    categoryCount: number;
    productCount: number;
    generatedAt: string;
  } | null>(null);

  // Leather Knowledge Base Presentations & Videos State
  const [kbEntries, setKbEntries] = useState<KnowledgeBaseEntry[]>([]);
  const [kbEditingId, setKbEditingId] = useState<string>('');
  const [kbTitle, setKbTitle] = useState('');
  const [kbDescription, setKbDescription] = useState('');
  const [kbCategory, setKbCategory] = useState<KnowledgeBaseEntry['category']>('LEATHER_GUIDE');
  const [kbFile, setKbFile] = useState<File | null>(null);
  const [kbVideoFile, setKbVideoFile] = useState<File | null>(null);
  const [kbVideoUrl, setKbVideoUrl] = useState('');
  const [kbRemoveVideo, setKbRemoveVideo] = useState(false);
  const [isUploadingKb, setIsUploadingKb] = useState(false);

  const tokenHeader = `Bearer ${authToken}`;

  const fetchConfig = async () => {
    try {
      const res = await fetch('/api/store-management/config', {
        headers: { Authorization: tokenHeader }
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setConfig(data.config);
        setAuditLogs(data.auditLogs);
        setIsMasterSuperAdmin(data.isMasterSuperAdmin);
        setLastPersistError(data.lastPersistError || null);
        setLastDailyReportDate(data.lastDailyReportDate || null);
        if (data.dailyReportStatus) {
          setDailyReportStatus(data.dailyReportStatus);
        }
        if (Array.isArray(data.integrations)) {
          setIntegrations(data.integrations);
        }
        if (data.config) {
          setAbandonmentMinutes(data.config.abandonmentThresholdMinutes ?? 15);
          setPatronIdleTimeoutMinutes(data.config.patronIdleTimeoutMinutes ?? 30);
          setStaffIdleTimeoutMinutes(data.config.staffIdleTimeoutMinutes ?? 15);
          setSupplierGstin(data.config.supplierGstin || '27AABCB1234F1Z8');
          setGstRatePercent(data.config.gstRatePercent ?? 18);
          setPromoCodes(
            Array.isArray(data.config.promoCodes)
              ? data.config.promoCodes.map((p: any) => normalizePromoCode(p))
              : []
          );
        }
        if (data.mysqlStatus) {
          setMysqlStatus(data.mysqlStatus);
          setMysqlHost(data.mysqlStatus.host || 'localhost');
          setMysqlPort(data.mysqlStatus.port || 3306);
          setMysqlDatabase((prev) =>
            prev || (data.mysqlStatus.database && data.mysqlStatus.database !== '(not configured)' ? data.mysqlStatus.database : '')
          );
          setMysqlUser((prev) =>
            prev || (data.mysqlStatus.user && data.mysqlStatus.user !== '(not configured)' ? data.mysqlStatus.user : '')
          );
        }
        fetch('/api/store-management/seo-discovery-status', {
          headers: { Authorization: tokenHeader }
        })
          .then((r) => r.json())
          .then((seoData) => {
            if (seoData?.success) {
              setSeoDiscoveryStatus({
                sitemapUrl: seoData.sitemapUrl,
                robotsUrl: seoData.robotsUrl,
                urlCount: seoData.urlCount,
                categoryCount: seoData.categoryCount,
                productCount: seoData.productCount,
                generatedAt: seoData.generatedAt
              });
            }
          })
          .catch(() => {});
      } else {
        setFeedback({
          type: 'error',
          message: data.message || data.error || 'Access Denied: You are not authorized to view Store Management.'
        });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', message: e.message });
    }
  };

  const fetchKnowledgeBase = async () => {
    try {
      const res = await fetch('/api/knowledge-base', {
        headers: { Authorization: tokenHeader }
      });
      const data = await res.json();
      if (res.ok && data.success && Array.isArray(data.entries)) {
        setKbEntries(data.entries);
      }
    } catch {
      // non-fatal
    }
  };

  const handleDownloadKnowledgeBaseFile = async (entry: KnowledgeBaseEntry) => {
    try {
      const res = await fetch(`/api/knowledge-base/${encodeURIComponent(entry.id)}/download`, {
        headers: { Authorization: tokenHeader }
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setFeedback({ type: 'error', message: errData.error || 'Failed to download presentation.' });
        return;
      }
      const blob = await res.blob();
      const disp = res.headers.get('content-disposition') || '';
      const match = disp.match(/filename="?([^"]+)"?/i);
      const filename = match?.[1] || entry.fileName || `${entry.id}.pptx`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to download presentation.' });
    }
  };

  useEffect(() => {
    if (authToken) {
      fetchConfig();
      fetchKnowledgeBase();
    }
  }, [currentUser, authToken]);

  const handleToggleGst = async () => {
    if (!config) return;
    setIsTogglingGst(true);
    try {
      const res = await fetch('/api/store-management/gst-toggle', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: tokenHeader
        },
        body: JSON.stringify({ enabled: !config.gstInvoicingEnabled })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setConfig((prev) => (prev ? { ...prev, gstInvoicingEnabled: data.gstInvoicingEnabled } : prev));
        setFeedback({ type: 'success', message: data.message });
        fetchConfig();
      } else {
        setFeedback({ type: 'error', message: data.message || data.error || 'Action failed' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', message: e.message });
    } finally {
      setIsTogglingGst(false);
    }
  };

  const handleSendDailyOrderReportNow = async () => {
    setIsSendingDailyReport(true);
    try {
      const res = await fetch('/api/admin/reports/send-daily-orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: tokenHeader
        },
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setLastDailyReportDate(data.dateKey || lastDailyReportDate);
        setFeedback({
          type: 'success',
          message: `Consolidated Excel report ${data.filename} (${data.orderCount} orders, ₹${Math.round(
            data.grossRevenue || 0
          ).toLocaleString('en-IN')}) dispatched via ${data.deliveryMode}${
            data.transportUsed ? ` (${data.transportUsed})` : ''
          }${data.fallbackReason ? ` — ${data.fallbackReason}` : ''}.`
        });
        fetchConfig();
      } else {
        setFeedback({
          type: 'error',
          message: data.fallbackReason || data.error || data.message || 'Failed to dispatch yesterday consolidated order report.'
        });
        fetchConfig();
      }
    } catch (e: any) {
      setFeedback({ type: 'error', message: e.message });
    } finally {
      setIsSendingDailyReport(false);
    }
  };

  const handleDownloadConsolidatedExcel = async (period: ConsolidatedReportPeriod) => {
    setDownloadingReportPeriod(period);
    setFeedback(null);
    const fallbackFilenames: Record<ConsolidatedReportPeriod, string> = {
      yesterday: 'Orders_Yesterday.xlsx',
      last_week: 'Orders_LastWeek.xlsx',
      last_month: 'Orders_LastMonth.xlsx'
    };
    const periodLabels: Record<ConsolidatedReportPeriod, string> = {
      yesterday: 'Yesterday',
      last_week: 'Last Week',
      last_month: 'Last Month'
    };
    try {
      const res = await fetch(`/api/admin/reports/daily-orders-excel?period=${encodeURIComponent(period)}`, {
        headers: { Authorization: tokenHeader }
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setFeedback({
          type: 'error',
          message: errData.error || `Failed to download ${periodLabels[period]} consolidated Excel report.`
        });
        return;
      }
      const blob = await res.blob();
      const disp = res.headers.get('content-disposition') || '';
      const match = disp.match(/filename="?([^"]+)"?/i);
      const filename = match?.[1] || fallbackFilenames[period];
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setFeedback({
        type: 'success',
        message: `Downloaded ${periodLabels[period]} consolidated report (${filename}) successfully.`
      });
    } catch (e: any) {
      setFeedback({ type: 'error', message: e.message || 'Failed to download consolidated Excel report.' });
    } finally {
      setDownloadingReportPeriod(null);
    }
  };

  const handleDownloadGstr1Export = async (format: 'xlsx' | 'csv') => {
    setDownloadingGstr1Format(format);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/admin/reports/gstr1-export?month=${encodeURIComponent(gstr1ExportMonth)}&format=${format}`,
        { headers: { Authorization: tokenHeader } }
      );
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setFeedback({
          type: 'error',
          message: errData.error || `Failed to download GSTR-1 ${format.toUpperCase()} export.`
        });
        return;
      }
      const blob = await res.blob();
      const disp = res.headers.get('content-disposition') || '';
      const match = disp.match(/filename="?([^"]+)"?/i);
      const filename =
        match?.[1] ||
        `Bharatvarsh_GSTR1_${gstr1ExportMonth === 'all' ? 'All_Periods' : gstr1ExportMonth}.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setFeedback({
        type: 'success',
        message: `Downloaded Monthly GSTR-1 & Credit Note export (${filename}).`
      });
    } catch (e: any) {
      setFeedback({ type: 'error', message: e.message || 'Failed to download GSTR-1 export.' });
    } finally {
      setDownloadingGstr1Format(null);
    }
  };

  const resetPromoComposer = () => {
    setEditingPromoCode(null);
    setNewPromoCode('');
    setNewPromoDiscountType('PERCENTAGE');
    setNewPromoDiscount(10);
    setNewPromoDesc('');
    setPromoUiMode('ALL_STOREFRONT');
    setSelectedPromoProductIds([]);
    setSinglePromoProductId('');
    setSelectedPromoColorNames([]);
    setCustomPromoColorInput('');
    setSelectedPromoVariants([]);
    setPromoMinOrderInr('');
    setPromoMaxDiscountInr('');
    setPromoValidFrom('');
    setPromoValidUntil('');
    setPromoUsageLimit('');
  };

  const persistPromoList = async (nextList: PromoCodeRule[], successMsg: string) => {
    setIsSavingRules(true);
    try {
      const res = await fetch('/api/store-management/operational-rules', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: tokenHeader
        },
        body: JSON.stringify({
          abandonmentThresholdMinutes: abandonmentMinutes,
          patronIdleTimeoutMinutes,
          staffIdleTimeoutMinutes,
          supplierGstin,
          gstRatePercent,
          promoCodes: nextList
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const updatedList = Array.isArray(data.config?.promoCodes)
          ? data.config.promoCodes.map((p: any) => normalizePromoCode(p))
          : nextList;
        setPromoCodes(updatedList);
        setFeedback({ type: 'success', message: successMsg });
        return true;
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to save promo code.' });
        return false;
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to save promo code.' });
      return false;
    } finally {
      setIsSavingRules(false);
    }
  };

  const handleEditPromo = (promo: PromoCodeRule) => {
    const norm = normalizePromoCode(promo);
    setEditingPromoCode(norm.code);
    setNewPromoCode(norm.code);
    setNewPromoDiscountType(norm.discountType);
    setNewPromoDiscount(norm.discountValue);
    setNewPromoDesc(norm.description || '');
    setPromoMinOrderInr(norm.minOrderAmountInr ? String(norm.minOrderAmountInr) : '');
    setPromoMaxDiscountInr(norm.maxDiscountInr ? String(norm.maxDiscountInr) : '');
    setPromoValidFrom(norm.validFrom ? norm.validFrom.slice(0, 10) : '');
    setPromoValidUntil(norm.validUntil ? norm.validUntil.slice(0, 10) : '');
    setPromoUsageLimit(norm.usageLimit ? String(norm.usageLimit) : '');

    if (norm.targetScope === 'SELECTED_PRODUCTS') {
      const ids = norm.targetProductIds || [];
      if (ids.length === 1) {
        setPromoUiMode('SINGLE_PRODUCT');
        setSinglePromoProductId(ids[0]);
        setSelectedPromoProductIds([]);
      } else {
        setPromoUiMode('SELECTED_PRODUCTS');
        setSelectedPromoProductIds(ids);
        setSinglePromoProductId('');
      }
      setSelectedPromoColorNames([]);
      setSelectedPromoVariants([]);
    } else if (norm.targetScope === 'SPECIFIC_COLOR_ALL') {
      setPromoUiMode('SPECIFIC_COLOR_ALL');
      setSelectedPromoColorNames(norm.targetColorNames || []);
      setSelectedPromoProductIds([]);
      setSinglePromoProductId('');
      setSelectedPromoVariants([]);
    } else if (norm.targetScope === 'SPECIFIC_PRODUCT_COLOR') {
      setPromoUiMode('SPECIFIC_PRODUCT_COLOR');
      setSelectedPromoVariants(norm.targetProductVariants || []);
      setSelectedPromoProductIds([]);
      setSinglePromoProductId('');
      setSelectedPromoColorNames([]);
    } else {
      setPromoUiMode('ALL_STOREFRONT');
      setSelectedPromoProductIds([]);
      setSinglePromoProductId('');
      setSelectedPromoColorNames([]);
      setSelectedPromoVariants([]);
    }
  };

  const handleAddPromoCode = async () => {
    const clean = newPromoCode.trim().toUpperCase();
    if (!clean) {
      setFeedback({ type: 'error', message: 'Enter a promo code (e.g., COGNAC15).' });
      return;
    }

    if (!editingPromoCode && promoCodes.some((p) => p.code.toUpperCase() === clean)) {
      setFeedback({ type: 'error', message: `Promo code "${clean}" already exists.` });
      return;
    }

    const numericVal = Number(newPromoDiscount);
    if (newPromoDiscountType === 'PERCENTAGE' && (!Number.isFinite(numericVal) || numericVal <= 0 || numericVal > 90)) {
      setFeedback({ type: 'error', message: 'Percentage discount must be between 1% and 90%.' });
      return;
    }
    if (newPromoDiscountType === 'FLAT_INR' && (!Number.isFinite(numericVal) || numericVal <= 0 || numericVal > 500000)) {
      setFeedback({ type: 'error', message: 'Flat INR discount must be between ₹1 and ₹5,00,000.' });
      return;
    }

    let targetScope: PromoTargetScope = 'ALL_STOREFRONT';
    let targetProductIds: string[] = [];
    let targetColorNames: string[] = [];
    let targetProductVariants: PromoVariantTarget[] = [];

    if (promoUiMode === 'SELECTED_PRODUCTS') {
      targetScope = 'SELECTED_PRODUCTS';
      targetProductIds = selectedPromoProductIds;
      if (targetProductIds.length === 0) {
        setFeedback({ type: 'error', message: 'Select at least one product for Selected Products targeting.' });
        return;
      }
    } else if (promoUiMode === 'SINGLE_PRODUCT') {
      targetScope = 'SELECTED_PRODUCTS';
      targetProductIds = singlePromoProductId ? [singlePromoProductId] : [];
      if (targetProductIds.length === 0) {
        setFeedback({ type: 'error', message: 'Choose a target product for Single Product targeting.' });
        return;
      }
    } else if (promoUiMode === 'SPECIFIC_COLOR_ALL') {
      targetScope = 'SPECIFIC_COLOR_ALL';
      targetColorNames = selectedPromoColorNames;
      if (targetColorNames.length === 0) {
        setFeedback({ type: 'error', message: 'Select at least one colour for Specific Colour targeting.' });
        return;
      }
    } else if (promoUiMode === 'SPECIFIC_PRODUCT_COLOR') {
      targetScope = 'SPECIFIC_PRODUCT_COLOR';
      targetProductVariants = selectedPromoVariants;
      if (targetProductVariants.length === 0) {
        setFeedback({
          type: 'error',
          message: 'Select at least one Product + Colour combination for variant targeting.'
        });
        return;
      }
    }

    const existing = editingPromoCode
      ? promoCodes.find((p) => p.code.toUpperCase() === editingPromoCode.toUpperCase())
      : undefined;

    const nextPromo = normalizePromoCode({
      id: existing?.id || `promo_${clean.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
      code: clean,
      discountType: newPromoDiscountType,
      discountValue: numericVal,
      targetScope,
      targetProductIds,
      targetColorNames,
      targetProductVariants,
      minOrderAmountInr: promoMinOrderInr.trim() ? Math.max(0, Number(promoMinOrderInr) || 0) : undefined,
      maxDiscountInr: promoMaxDiscountInr.trim() ? Math.max(0, Number(promoMaxDiscountInr) || 0) : undefined,
      validFrom: promoValidFrom.trim() || undefined,
      validUntil: promoValidUntil.trim() || undefined,
      usageLimit: promoUsageLimit.trim() ? Math.max(1, Math.floor(Number(promoUsageLimit) || 0)) : undefined,
      usedCount: existing?.usedCount ?? 0,
      isActive: existing ? existing.isActive : true,
      description: newPromoDesc.trim() || undefined
    });

    const nextList = editingPromoCode
      ? promoCodes.map((p) => (p.code.toUpperCase() === editingPromoCode.toUpperCase() ? nextPromo : p))
      : [...promoCodes, nextPromo];

    const saved = await persistPromoList(
      nextList,
      editingPromoCode
        ? `Updated targeted promo ${clean} (${getPromoScopeSummary(nextPromo, catalogProducts)}).`
        : `Created promo ${clean} (${getPromoScopeSummary(nextPromo, catalogProducts)}).`
    );
    if (saved) {
      resetPromoComposer();
    }
  };

  const handleTogglePromoActive = async (code: string) => {
    const nextList = promoCodes.map((p) =>
      p.code === code
        ? normalizePromoCode({ ...p, isActive: !(p.isActive ?? p.active), active: !(p.isActive ?? p.active) })
        : p
    );
    setPromoCodes(nextList);
    await persistPromoList(nextList, `Updated status for promo code ${code}.`);
  };

  const handleRemovePromo = async (code: string) => {
    const nextList = promoCodes.filter((p) => p.code !== code);
    setPromoCodes(nextList);
    if (editingPromoCode?.toUpperCase() === code.toUpperCase()) {
      resetPromoComposer();
    }
    await persistPromoList(nextList, `Removed promo code ${code}.`);
  };

  const handleSaveOperationalRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingRules(true);
    try {
      const res = await fetch('/api/store-management/operational-rules', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: tokenHeader
        },
        body: JSON.stringify({
          abandonmentThresholdMinutes: abandonmentMinutes,
          patronIdleTimeoutMinutes,
          staffIdleTimeoutMinutes,
          supplierGstin,
          gstRatePercent,
          promoCodes
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setFeedback({ type: 'success', message: data.message });
        onOperationalConfigUpdated?.({
          gstRatePercent: data.config?.gstRatePercent ?? gstRatePercent,
          patronIdleTimeoutMinutes: data.config?.patronIdleTimeoutMinutes ?? patronIdleTimeoutMinutes,
          staffIdleTimeoutMinutes: data.config?.staffIdleTimeoutMinutes ?? staffIdleTimeoutMinutes
        });
        fetchConfig();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to save operational rules' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', message: e.message });
    } finally {
      setIsSavingRules(false);
    }
  };

  const handleAddManager = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserId.trim()) return;

    try {
      const res = await fetch('/api/store-management/permitted-managers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: tokenHeader
        },
        body: JSON.stringify({
          userId: newUserId.trim(),
          displayName: newDisplayName.trim() || undefined,
          password: newPassword || undefined,
          role: newStaffRole
        })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setNewUserId('');
        setNewDisplayName('');
        setNewPassword('');
        setNewStaffRole('STORE_MANAGER');
        setFeedback({ type: 'success', message: data.message });
        fetchConfig();
      } else {
        setFeedback({ type: 'error', message: data.message || data.error || 'Failed to add Admin User ID' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', message: e.message });
    }
  };

  const handleRemoveManager = async (userId: string) => {
    try {
      const res = await fetch(`/api/admin-users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        headers: {
          Authorization: tokenHeader
        }
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setFeedback({ type: 'success', message: data.message });
        fetchConfig();
      } else {
        setFeedback({ type: 'error', message: data.message || data.error || 'Failed to revoke Admin User ID' });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', message: e.message });
    }
  };

  const handleResetTransactionalData = async () => {
    if (resetConfirmText.trim().toUpperCase() !== 'RESET') {
      setFeedback({ type: 'error', message: 'Type RESET to confirm clearing sandbox orders and invoices.' });
      return;
    }
    setIsResettingTransactional(true);
    try {
      const res = await fetch('/api/admin/reset-transactional-data', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: tokenHeader
        },
        body: JSON.stringify({ confirm: true })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setShowResetConfirm(false);
        setResetConfirmText('');
        setFeedback({
          type: 'success',
          message:
            data.message ||
            'Sandbox orders, GST invoices, credit notes, warranties, care kits, carts, and personalization vectors cleared.'
        });
        fetchConfig();
      } else {
        setFeedback({
          type: 'error',
          message: data.error || data.message || `Failed to reset transactional data (HTTP ${res.status}).`
        });
      }
    } catch (e: any) {
      setFeedback({ type: 'error', message: e?.message || 'Failed to reset transactional data.' });
    } finally {
      setIsResettingTransactional(false);
    }
  };

  const handleDownloadBackup = async (format: 'json' | 'sql') => {
    setDownloadingBackupFormat(format);
    setLastBackupNote(null);
    try {
      const res = await fetch(`/api/admin/backup?format=${format}`, {
        headers: { Authorization: tokenHeader }
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || `Failed to download ${format.toUpperCase()} backup (HTTP ${res.status}).`);
      }
      const disposition = res.headers.get('content-disposition') || '';
      const filenameMatch = disposition.match(/filename="?([^";]+)"?/i);
      const fallbackStamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const filename = filenameMatch?.[1] || `bvl-backup-${fallbackStamp}.${format}`;
      const countsHeader = res.headers.get('x-backup-record-counts');

      const blob = await res.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(downloadUrl);

      let summaryText = `Downloaded ${filename}`;
      if (countsHeader) {
        try {
          const c = JSON.parse(countsHeader);
          summaryText = `Downloaded ${filename} (${c.products} products, ${c.orders} orders, ${c.gstInvoices} invoices).`;
        } catch {
          // keep default text
        }
      }
      setLastBackupNote(summaryText);
      setFeedback({ type: 'success', message: summaryText });
      fetchConfig();
    } catch (e: any) {
      setFeedback({ type: 'error', message: e?.message || 'Backup export failed.' });
    } finally {
      setDownloadingBackupFormat(null);
    }
  };

  const handleConnectMySQL = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsConnectingMysql(true);
    try {
      const res = await fetch('/api/store-management/mysql-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: tokenHeader
        },
        body: JSON.stringify({
          host: mysqlHost,
          port: mysqlPort,
          database: mysqlDatabase,
          user: mysqlUser,
          password: mysqlPassword
        })
      });
      const data = await res.json();
      if (data.mysqlStatus) {
        setMysqlStatus(data.mysqlStatus);
      }
      setFeedback({
        type: data.success ? 'success' : 'error',
        message: data.message || data.error || (data.success ? 'Hostinger MySQL connected and synced.' : 'MySQL connection failed.')
      });
      if (data.success) {
        setMysqlPassword('');
        fetchConfig();
      }
    } catch (e: any) {
      setFeedback({ type: 'error', message: e.message });
    } finally {
      setIsConnectingMysql(false);
    }
  };

  const handleUploadKnowledgeBase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kbTitle.trim()) {
      setFeedback({ type: 'error', message: 'Knowledge Base entry title is required.' });
      return;
    }
    if (!kbEditingId && !kbFile && !kbVideoFile && !kbVideoUrl.trim()) {
      setFeedback({
        type: 'error',
        message: 'Select a presentation file (.pdf, .pptx, .ppt), upload a video (.mp4, .webm, .mov), or enter a video URL.'
      });
      return;
    }

    setIsUploadingKb(true);
    try {
      const formData = new FormData();
      if (kbEditingId) formData.append('id', kbEditingId);
      formData.append('title', kbTitle.trim());
      formData.append('description', kbDescription.trim());
      formData.append('category', kbCategory);
      if (kbFile) formData.append('file', kbFile);
      if (kbVideoFile) formData.append('videoFile', kbVideoFile);
      if (kbVideoUrl.trim()) formData.append('videoUrl', kbVideoUrl.trim());
      if (kbRemoveVideo) formData.append('removeVideo', 'true');

      const res = await fetch('/api/store-management/knowledge-base', {
        method: 'POST',
        headers: { Authorization: tokenHeader },
        body: formData
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setKbEntries(Array.isArray(data.entries) ? data.entries : kbEntries);
        setKbEditingId('');
        setKbTitle('');
        setKbDescription('');
        setKbCategory('LEATHER_GUIDE');
        setKbFile(null);
        setKbVideoFile(null);
        setKbVideoUrl('');
        setKbRemoveVideo(false);
        setFeedback({ type: 'success', message: data.message || 'Knowledge Base entry published.' });
        fetchConfig();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Knowledge Base upload failed.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Knowledge Base upload failed.' });
    } finally {
      setIsUploadingKb(false);
    }
  };

  const handleDeleteKnowledgeBase = async (id: string) => {
    try {
      const res = await fetch(`/api/store-management/knowledge-base/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: tokenHeader }
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setKbEntries(Array.isArray(data.entries) ? data.entries : kbEntries.filter(k => k.id !== id));
        if (kbEditingId === id) {
          setKbEditingId('');
          setKbTitle('');
          setKbDescription('');
          setKbFile(null);
        }
        setFeedback({ type: 'success', message: data.message || 'Presentation removed.' });
        fetchConfig();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to delete presentation.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to delete presentation.' });
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-6 py-8 space-y-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-[#221C16]/10">
        <div>
          <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-widest text-[#8B4513]">
            <Lock className="w-3.5 h-3.5 text-[#C5A059]" />
            <span>Strict Access Enforced Server-Side · Primary Hub: Pune</span>
          </div>
          <h1 className="font-display text-3xl font-bold text-[#16120E] mt-1">
            Admin Console, Database & Access Control
          </h1>
          <p className="text-xs text-[#5C4D3E] mt-1">
            Manage authorized Admin User IDs, Hostinger local MySQL database, tax/promo rules, and external gateway integrations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => document.getElementById('seo-metadata-manager')?.scrollIntoView({ behavior: 'smooth' })}
            className="px-3 py-1.5 text-xs font-semibold bg-white text-[#16120E] border border-[#221C16]/20 rounded shadow-sm hover:border-[#C5A059] transition-colors flex items-center gap-1.5"
          >
            <Globe className="w-3.5 h-3.5 text-[#8B4513]" />
            <span>SEO &amp; OpenGraph</span>
          </button>
          <div className="text-xs font-mono bg-white px-3 py-1.5 rounded border shadow-sm">
            Active Identity: <strong className="text-[#16120E]">{currentUser?.email}</strong>
          </div>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-4 rounded-xl border text-xs font-medium flex items-center justify-between ${
            feedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
              : 'bg-red-50 text-red-900 border-red-200'
          }`}
        >
          <span>{feedback.message}</span>
          <button onClick={() => setFeedback(null)} className="underline ml-4">
            Dismiss
          </button>
        </div>
      )}

      {!config ? (
        <div className="p-12 text-center bg-white rounded-xl border border-red-200 text-xs text-red-800 space-y-2">
          <AlertTriangle className="w-8 h-8 text-red-600 mx-auto" />
          <h3 className="font-bold text-sm">Access Denied</h3>
          <p>
            Your current logged-in identity does not have permission to view or administer the Admin Console.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* Left Column (6 Cols) */}
          <div className="lg:col-span-6 space-y-6">
            {/* 1. Hostinger Local MySQL Database Configuration */}
            <div className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-[#16120E] flex items-center gap-2">
                    <Database className="w-4 h-4 text-[#8B4513]" />
                    <span>Hostinger Local MySQL Database</span>
                  </h2>
                  <p className="text-xs text-[#5C4D3E] mt-1 leading-relaxed">
                    Supply your Hostinger local MySQL database name, User ID, and password below (or via server environment variables) for permanent relational persistence across refreshes and restarts.
                  </p>
                </div>
                <span
                  className={`px-2.5 py-1 text-[10px] font-mono font-bold rounded border shrink-0 ${
                    mysqlStatus?.connected
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-amber-50 text-amber-900 border-amber-200'
                  }`}
                >
                  {mysqlStatus?.connected ? 'MySQL Connected' : 'Local Disk Fallback'}
                </span>
              </div>

              {mysqlStatus && (
                <div className="p-3 bg-[#FAF7F2] rounded-lg border text-[11px] font-mono space-y-1 text-[#5C4D3E]">
                  <div className="flex items-center gap-1.5 text-[#16120E] font-bold">
                    <Server className="w-3.5 h-3.5 text-[#8B4513]" />
                    <span>
                      Endpoint: {mysqlStatus.host}:{mysqlStatus.port} / DB: {mysqlStatus.database || '(not set)'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>User ID: {mysqlStatus.user || '(not set)'}</span>
                    <span>
                      Source:{' '}
                      {mysqlStatus.configSource === 'env'
                        ? 'Environment Variables'
                        : mysqlStatus.configSource === 'persisted_ui'
                        ? 'Encrypted Saved Config (Auto-Reconnect)'
                        : 'Not Configured'}
                    </span>
                  </div>
                  {mysqlStatus.lastSyncAt && (
                    <div>Last MySQL Sync: {mysqlStatus.lastSyncAt.slice(0, 19).replace('T', ' ')} UTC</div>
                  )}
                  {(mysqlStatus.lastError || lastPersistError) && (
                    <div className={mysqlStatus.connected ? 'text-red-700 font-semibold' : 'text-amber-800'}>
                      {mysqlStatus.connected ? 'Sync Error: ' : 'Status Note: '}
                      {mysqlStatus.lastError || lastPersistError}
                    </div>
                  )}
                </div>
              )}

              <form onSubmit={handleConnectMySQL} className="space-y-3 text-xs pt-2 border-t border-[#221C16]/10">
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">MySQL Host</label>
                    <input
                      type="text"
                      required
                      value={mysqlHost}
                      onChange={(e) => setMysqlHost(e.target.value)}
                      placeholder="localhost"
                      className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">Port</label>
                    <input
                      type="number"
                      required
                      value={mysqlPort}
                      onChange={(e) => setMysqlPort(parseInt(e.target.value || '3306', 10))}
                      className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-[#5C4D3E] mb-1">Hostinger MySQL Database Name</label>
                  <input
                    type="text"
                    required
                    value={mysqlDatabase}
                    onChange={(e) => setMysqlDatabase(e.target.value)}
                    placeholder="e.g. u123456789_bharatvarsh"
                    className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">MySQL User ID</label>
                    <input
                      type="text"
                      required
                      value={mysqlUser}
                      onChange={(e) => setMysqlUser(e.target.value)}
                      placeholder="e.g. u123456789_admin"
                      className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">MySQL Password</label>
                    <input
                      type="password"
                      value={mysqlPassword}
                      onChange={(e) => setMysqlPassword(e.target.value)}
                      placeholder="Enter database password"
                      className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isConnectingMysql}
                  className="w-full py-2 text-xs font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] disabled:opacity-60 flex items-center justify-center gap-1.5"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#C5A059]" />
                  <span>{isConnectingMysql ? 'Connecting & Syncing...' : 'Save Credentials & Sync Hostinger MySQL'}</span>
                </button>
              </form>
            </div>

            {/* 2. Operational Rules, GST Metadata & Dynamic Promo Codes */}
            <div className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#16120E] flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-[#8B4513]" />
                  <span>Operational Rules, Tax & Promo Engine</span>
                </h2>
                <p className="text-xs text-[#5C4D3E] mt-1">
                  Configure abandoned-cart sweep threshold, tiered idle session timeouts, supplier GSTIN &amp; rate, and live storefront promo codes.
                </p>
              </div>

              <form onSubmit={handleSaveOperationalRules} className="space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">Abandonment (min)</label>
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={abandonmentMinutes}
                      onChange={(e) => setAbandonmentMinutes(Math.max(1, parseInt(e.target.value || '15', 10)))}
                      className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">Supplier GSTIN</label>
                    <input
                      type="text"
                      value={supplierGstin}
                      onChange={(e) => setSupplierGstin(e.target.value.toUpperCase())}
                      className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">Default GST (%)</label>
                    <input
                      type="number"
                      min={0}
                      max={28}
                      value={gstRatePercent}
                      onChange={(e) => setGstRatePercent(Math.max(0, Math.min(28, parseInt(e.target.value || '18', 10))))}
                      className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono tabular-nums"
                    />
                  </div>
                </div>

                {/* Idle Session Security Policy */}
                <div className="pt-2 border-t border-[#221C16]/10 space-y-2">
                  <div className="text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E]">
                    Idle Session Timeout Policy · 2-Min Countdown Warning
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] text-[#5C4D3E] mb-1">
                        Patron Idle Timeout (min)
                      </label>
                      <input
                        type="number"
                        min={5}
                        max={240}
                        value={patronIdleTimeoutMinutes}
                        onChange={(e) =>
                          setPatronIdleTimeoutMinutes(Math.max(5, Math.min(240, parseInt(e.target.value || '30', 10))))
                        }
                        className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono tabular-nums"
                      />
                      <span className="block text-[10px] text-[#5C4D3E] mt-1">
                        Range 5–240 min · Shopping bag stays preserved
                      </span>
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#5C4D3E] mb-1">
                        Staff &amp; Admin Idle Timeout (min)
                      </label>
                      <input
                        type="number"
                        min={5}
                        max={120}
                        value={staffIdleTimeoutMinutes}
                        onChange={(e) =>
                          setStaffIdleTimeoutMinutes(Math.max(5, Math.min(120, parseInt(e.target.value || '15', 10))))
                        }
                        className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono tabular-nums"
                      />
                      <span className="block text-[10px] text-[#5C4D3E] mt-1">
                        Range 5–120 min · Applies to Manager, Support &amp; Logistics
                      </span>
                    </div>
                  </div>
                </div>

                {/* Granular Promo Codes List & Builder */}
                <div className="space-y-3 pt-2 border-t border-[#221C16]/10">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] font-mono uppercase tracking-wider text-[#5C4D3E] flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5 text-[#8B4513]" />
                      <span>Storefront Promo Codes &amp; Targeting ({promoCodes.length})</span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {promoCodes.map((rawPromo) => {
                      const promo = normalizePromoCode(rawPromo);
                      const isActive = promo.isActive;
                      const discountBadge =
                        promo.discountType === 'FLAT_INR'
                          ? `₹${Math.round(promo.discountValue).toLocaleString('en-IN')} OFF`
                          : `${promo.discountValue}% OFF`;
                      const scopeSummary = getPromoScopeSummary(promo, catalogProducts);

                      return (
                        <div
                          key={promo.code}
                          className="p-3 bg-[#FAF7F2] rounded-lg border border-[#221C16]/10 flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-bold text-[#16120E]">{promo.code}</span>
                              <span className="px-1.5 py-0.5 text-[10px] font-mono font-bold bg-[#EBE4D5] text-[#16120E] rounded">
                                {discountBadge}
                              </span>
                              <span className="px-1.5 py-0.5 text-[10px] font-mono bg-white border border-[#221C16]/15 text-[#8B4513] rounded">
                                {promo.targetScope}
                              </span>
                            </div>
                            <div className="text-[11px] font-medium text-[#16120E] truncate">{scopeSummary}</div>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-[#5C4D3E] font-mono">
                              {promo.minOrderAmountInr && (
                                <span>Min Order: ₹{promo.minOrderAmountInr.toLocaleString('en-IN')}</span>
                              )}
                              {promo.maxDiscountInr && (
                                <span>Max Cap: ₹{promo.maxDiscountInr.toLocaleString('en-IN')}</span>
                              )}
                              {promo.usageLimit ? (
                                <span>
                                  Uses: {promo.usedCount ?? 0}/{promo.usageLimit}
                                </span>
                              ) : (promo.usedCount ?? 0) > 0 ? (
                                <span>Uses: {promo.usedCount}</span>
                              ) : null}
                              {(promo.validFrom || promo.validUntil) && (
                                <span>
                                  Window: {promo.validFrom ? promo.validFrom.slice(0, 10) : 'Now'} →{' '}
                                  {promo.validUntil ? promo.validUntil.slice(0, 10) : 'Open'}
                                </span>
                              )}
                            </div>
                            {promo.description && (
                              <div className="text-[11px] text-[#5C4D3E] truncate">{promo.description}</div>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleEditPromo(promo)}
                              className="p-1 text-[#5C4D3E] hover:text-[#16120E] hover:bg-white rounded border border-transparent hover:border-[#221C16]/15"
                              title="Edit promo targeting & rules"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleTogglePromoActive(promo.code)}
                              className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded border ${
                                isActive
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : 'bg-white text-[#5C4D3E] border-[#221C16]/20'
                              }`}
                            >
                              {isActive ? 'ACTIVE' : 'PAUSED'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemovePromo(promo.code)}
                              className="p-1 text-red-700 hover:bg-red-50 rounded"
                              title="Delete promo code"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Promo Composer (5 Targeting Modes) */}
                  <div className="p-3.5 bg-[#FAF7F2]/80 rounded-lg border border-[#221C16]/15 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#16120E]">
                        {editingPromoCode ? `Editing Promo: ${editingPromoCode}` : 'Create Targeted Promo Code'}
                      </span>
                      {editingPromoCode && (
                        <button
                          type="button"
                          onClick={resetPromoComposer}
                          className="text-[11px] underline text-[#8B4513]"
                        >
                          Cancel Edit
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <div className="sm:col-span-4">
                        <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Promo Code *</label>
                        <input
                          type="text"
                          placeholder="e.g. COGNAC15"
                          value={newPromoCode}
                          disabled={Boolean(editingPromoCode)}
                          onChange={(e) => setNewPromoCode(e.target.value.toUpperCase())}
                          className="w-full px-2.5 py-1.5 bg-white border rounded font-mono text-[11px] disabled:opacity-70"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Discount Type</label>
                        <select
                          value={newPromoDiscountType}
                          onChange={(e) =>
                            setNewPromoDiscountType(e.target.value === 'FLAT_INR' ? 'FLAT_INR' : 'PERCENTAGE')
                          }
                          className="w-full px-2 py-1.5 bg-white border rounded text-[11px]"
                        >
                          <option value="PERCENTAGE">Percentage (%)</option>
                          <option value="FLAT_INR">Flat (₹ INR)</option>
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] text-[#5C4D3E] mb-0.5">
                          {newPromoDiscountType === 'FLAT_INR' ? 'Amount (₹)' : 'Percent (%)'}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={newPromoDiscountType === 'FLAT_INR' ? 500000 : 90}
                          value={newPromoDiscount}
                          onChange={(e) => setNewPromoDiscount(Number(e.target.value || '0'))}
                          className="w-full px-2 py-1.5 bg-white border rounded font-mono text-[11px]"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Description</label>
                        <input
                          type="text"
                          placeholder="Optional note"
                          value={newPromoDesc}
                          onChange={(e) => setNewPromoDesc(e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-white border rounded text-[11px]"
                        />
                      </div>
                    </div>

                    {/* 5 Targeting Mode Selector */}
                    <div>
                      <label className="block text-[10px] font-mono uppercase tracking-wider text-[#5C4D3E] mb-1">
                        Targeting Scope (Applies To)
                      </label>
                      <select
                        value={promoUiMode}
                        onChange={(e) => setPromoUiMode(e.target.value as any)}
                        className="w-full px-2.5 py-1.5 bg-white border border-[#221C16]/20 rounded text-xs font-medium text-[#16120E]"
                      >
                        <option value="ALL_STOREFRONT">1. All Storefront Products (Global Cart Discount)</option>
                        <option value="SELECTED_PRODUCTS">2. Selected Multiple Products (All Colours)</option>
                        <option value="SINGLE_PRODUCT">3. Single Specific Product (All Colours)</option>
                        <option value="SPECIFIC_COLOR_ALL">4. Specific Colour Across All Products (e.g. Cognac Tan)</option>
                        <option value="SPECIFIC_PRODUCT_COLOR">5. Specific Product + Colour Combination(s)</option>
                      </select>
                    </div>

                    {/* Mode 2: Selected Multiple Products */}
                    {promoUiMode === 'SELECTED_PRODUCTS' && (
                      <div className="p-2.5 bg-white rounded border border-[#221C16]/15 space-y-1.5">
                        <div className="text-[10px] font-mono text-[#5C4D3E] flex justify-between">
                          <span>Pick multiple products ({selectedPromoProductIds.length} selected)</span>
                          {selectedPromoProductIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setSelectedPromoProductIds([])}
                              className="underline text-[#8B4513]"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                        <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                          {catalogProducts.map((prod) => {
                            const checked = selectedPromoProductIds.includes(prod.id);
                            return (
                              <label
                                key={prod.id}
                                className={`flex items-center justify-between gap-2 px-2 py-1 rounded text-[11px] cursor-pointer border ${
                                  checked ? 'bg-[#FAF7F2] border-[#8B4513]/40' : 'border-transparent hover:bg-[#FAF7F2]'
                                }`}
                              >
                                <span className="flex items-center gap-2 truncate">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => {
                                      setSelectedPromoProductIds((prev) =>
                                        prev.includes(prod.id)
                                          ? prev.filter((id) => id !== prod.id)
                                          : [...prev, prod.id]
                                      );
                                    }}
                                  />
                                  <span className="truncate font-medium text-[#16120E]">{prod.name}</span>
                                </span>
                                <span className="font-mono text-[10px] text-[#5C4D3E] shrink-0">{prod.sku}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Mode 3: Single Specific Product */}
                    {promoUiMode === 'SINGLE_PRODUCT' && (
                      <div className="p-2.5 bg-white rounded border border-[#221C16]/15 space-y-1">
                        <label className="block text-[10px] font-mono text-[#5C4D3E]">
                          Select Single Target Product (All Colours Eligible)
                        </label>
                        <select
                          value={singlePromoProductId}
                          onChange={(e) => setSinglePromoProductId(e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-[#FAF7F2] border rounded text-xs"
                        >
                          <option value="">— Choose a Product —</option>
                          {catalogProducts.map((prod) => (
                            <option key={prod.id} value={prod.id}>
                              {prod.name} ({prod.sku})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {/* Mode 4: Specific Colour Across All Products */}
                    {promoUiMode === 'SPECIFIC_COLOR_ALL' && (
                      <div className="p-2.5 bg-white rounded border border-[#221C16]/15 space-y-2">
                        <div className="text-[10px] font-mono text-[#5C4D3E]">
                          Select Colour(s) Across All Storefront Products ({selectedPromoColorNames.length} selected)
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {availableStoreColors.map((clr) => {
                            const active = selectedPromoColorNames.some(
                              (c) => c.toLowerCase() === clr.colorName.toLowerCase()
                            );
                            return (
                              <button
                                key={clr.colorName}
                                type="button"
                                onClick={() => {
                                  setSelectedPromoColorNames((prev) =>
                                    prev.some((c) => c.toLowerCase() === clr.colorName.toLowerCase())
                                      ? prev.filter((c) => c.toLowerCase() !== clr.colorName.toLowerCase())
                                      : [...prev, clr.colorName]
                                  );
                                }}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] border transition-colors ${
                                  active
                                    ? 'bg-[#221C16] text-white border-[#221C16]'
                                    : 'bg-[#FAF7F2] text-[#16120E] border-[#221C16]/20 hover:border-[#8B4513]'
                                }`}
                              >
                                <span
                                  className="w-2.5 h-2.5 rounded-full border border-white/40 shrink-0"
                                  style={{ backgroundColor: clr.colorHex }}
                                />
                                <span>{clr.colorName}</span>
                                <span className="opacity-70 text-[10px]">({clr.count})</span>
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            placeholder="Or type custom colour name (e.g. Oxblood)"
                            value={customPromoColorInput}
                            onChange={(e) => setCustomPromoColorInput(e.target.value)}
                            className="flex-1 px-2.5 py-1 bg-[#FAF7F2] border rounded text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const trimmed = customPromoColorInput.trim();
                              if (!trimmed) return;
                              if (!selectedPromoColorNames.some((c) => c.toLowerCase() === trimmed.toLowerCase())) {
                                setSelectedPromoColorNames((prev) => [...prev, trimmed]);
                              }
                              setCustomPromoColorInput('');
                            }}
                            className="px-2.5 py-1 bg-[#EBE4D5] rounded text-[11px] font-semibold"
                          >
                            Add Colour
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Mode 5: Specific Product + Colour Combinations */}
                    {promoUiMode === 'SPECIFIC_PRODUCT_COLOR' && (
                      <div className="p-2.5 bg-white rounded border border-[#221C16]/15 space-y-2">
                        <div className="text-[10px] font-mono text-[#5C4D3E] flex justify-between">
                          <span>Pick exact Product + Colour variants ({selectedPromoVariants.length} selected)</span>
                          {selectedPromoVariants.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setSelectedPromoVariants([])}
                              className="underline text-[#8B4513]"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                        <div className="max-h-44 overflow-y-auto space-y-2 pr-1">
                          {catalogProducts.map((prod) => {
                            const variants = prod.colorVariants || [];
                            if (variants.length === 0) return null;
                            return (
                              <div key={prod.id} className="p-2 bg-[#FAF7F2]/70 rounded border border-[#221C16]/10 space-y-1">
                                <div className="text-[11px] font-semibold text-[#16120E]">
                                  {prod.name}{' '}
                                  <span className="font-mono text-[10px] font-normal text-[#5C4D3E]">({prod.sku})</span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {variants.map((v) => {
                                    const checked = selectedPromoVariants.some(
                                      (t) =>
                                        t.productId === prod.id &&
                                        ((t.variantSku && t.variantSku === v.variantSku) ||
                                          t.colorName.toLowerCase() === v.colorName.toLowerCase())
                                    );
                                    return (
                                      <button
                                        key={v.id || v.variantSku}
                                        type="button"
                                        onClick={() => {
                                          setSelectedPromoVariants((prev) =>
                                            checked
                                              ? prev.filter(
                                                  (t) =>
                                                    !(
                                                      t.productId === prod.id &&
                                                      ((t.variantSku && t.variantSku === v.variantSku) ||
                                                        t.colorName.toLowerCase() === v.colorName.toLowerCase())
                                                    )
                                                )
                                              : [
                                                  ...prev,
                                                  {
                                                    productId: prod.id,
                                                    variantSku: v.variantSku,
                                                    colorName: v.colorName
                                                  }
                                                ]
                                          );
                                        }}
                                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] border ${
                                          checked
                                            ? 'bg-[#221C16] text-white border-[#221C16]'
                                            : 'bg-white text-[#16120E] border-[#221C16]/20'
                                        }`}
                                      >
                                        <span
                                          className="w-2 h-2 rounded-full border border-white/40 shrink-0"
                                          style={{ backgroundColor: v.colorHex || '#8B4513' }}
                                        />
                                        <span>{v.colorName}</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Optional Guardrails: Min Order, Max Cap, Validity Window, Usage Limit */}
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                      <div>
                        <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Min Bag (₹)</label>
                        <input
                          type="number"
                          min={0}
                          placeholder="Optional"
                          value={promoMinOrderInr}
                          onChange={(e) => setPromoMinOrderInr(e.target.value)}
                          className="w-full px-2 py-1 bg-white border rounded font-mono text-[11px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Max Cap (₹)</label>
                        <input
                          type="number"
                          min={0}
                          placeholder="Optional"
                          value={promoMaxDiscountInr}
                          onChange={(e) => setPromoMaxDiscountInr(e.target.value)}
                          className="w-full px-2 py-1 bg-white border rounded font-mono text-[11px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Valid From</label>
                        <input
                          type="date"
                          value={promoValidFrom}
                          onChange={(e) => setPromoValidFrom(e.target.value)}
                          className="w-full px-1.5 py-1 bg-white border rounded font-mono text-[10px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Valid Until</label>
                        <input
                          type="date"
                          value={promoValidUntil}
                          onChange={(e) => setPromoValidUntil(e.target.value)}
                          className="w-full px-1.5 py-1 bg-white border rounded font-mono text-[10px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[#5C4D3E] mb-0.5">Usage Limit</label>
                        <input
                          type="number"
                          min={1}
                          placeholder="Unlimited"
                          value={promoUsageLimit}
                          onChange={(e) => setPromoUsageLimit(e.target.value)}
                          className="w-full px-2 py-1 bg-white border rounded font-mono text-[11px]"
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isSavingRules}
                      onClick={handleAddPromoCode}
                      className="w-full py-2 px-3 bg-[#EBE4D5] text-[#16120E] font-semibold text-xs rounded hover:bg-[#DFD4BF] flex items-center justify-center gap-1.5 disabled:opacity-60"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{editingPromoCode ? `Save Changes to ${editingPromoCode}` : 'Add & Publish Promo Code'}</span>
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isSavingRules}
                  className="w-full py-2 text-xs font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] disabled:opacity-60"
                >
                  {isSavingRules ? 'Saving Operational Rules...' : 'Save Operational Rules & Promos'}
                </button>
              </form>
            </div>

            {/* 3. Authorized Admin User IDs (UI-Based Provisioning) */}
            <div className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#16120E]">
                  Authorized Admin User IDs
                </h2>
                <p className="text-xs text-[#5C4D3E] mt-1">
                  Only User IDs listed below can view admin modules and make inventory or catalog changes. Customers never see admin options.
                </p>
              </div>

              {/* Master Super-Admins (Permanent) */}
              <div className="space-y-2">
                <span className="text-[11px] font-mono text-[#8B4513] uppercase tracking-wider block">
                  Founding Master Accounts (Permanent)
                </span>
                <div className="space-y-1.5">
                  {config.masterSuperAdmins.map((adm) => (
                    <div
                      key={adm}
                      className="p-2.5 rounded bg-[#FAF7F2] border text-xs font-mono flex items-center justify-between"
                    >
                      <span className="font-bold text-[#16120E]">{adm}</span>
                      <span className="text-[10px] text-[#8B4513] bg-[#C5A059]/20 px-2 py-0.5 rounded">
                        Master Admin
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Delegated Authorized Admin User IDs */}
              <div className="space-y-2 pt-2 border-t border-[#221C16]/10">
                <span className="text-[11px] font-mono text-[#5C4D3E] uppercase tracking-wider block">
                  Delegated Admin User IDs
                </span>

                <div className="space-y-1.5">
                  {config.permittedStoreManagers
                    .filter((mgr) => !config.masterSuperAdmins.includes(mgr))
                    .map((mgr) => {
                      const cred = config.adminCredentials?.find((c) => c.userId.toLowerCase() === mgr.toLowerCase());
                      const staffRole = cred?.role || 'STORE_MANAGER';
                      const roleLabel =
                        staffRole === 'SUPPORT_AGENT'
                          ? 'Support Agent'
                          : staffRole === 'LOGISTICS_COORDINATOR'
                          ? 'Logistics Coordinator'
                          : 'Store Manager';
                      return (
                        <div
                          key={mgr}
                          className="p-2.5 rounded bg-white border text-xs font-mono flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[#16120E] font-bold truncate">{mgr}</span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#EBE4D5] text-[#8B4513] font-semibold shrink-0">
                                {roleLabel}
                              </span>
                            </div>
                            {cred?.displayName && (
                              <div className="text-[10px] text-[#5C4D3E] font-sans">
                                {cred.displayName} · Added {cred.addedAt?.slice(0, 10)}
                              </div>
                            )}
                          </div>
                          {isMasterSuperAdmin && (
                            <button
                              onClick={() => handleRemoveManager(mgr)}
                              className="text-red-700 hover:text-red-800 text-[11px] underline shrink-0"
                            >
                              Revoke Access
                            </button>
                          )}
                        </div>
                      );
                    })}
                  {config.permittedStoreManagers.filter((m) => !config.masterSuperAdmins.includes(m)).length === 0 && (
                    <div className="text-[11px] text-[#5C4D3E] italic">
                      No additional delegated Admin User IDs configured yet.
                    </div>
                  )}
                </div>
              </div>

              {/* UI Provisioning Form: Add More Authorized Admin User IDs */}
              {isMasterSuperAdmin && (
                <form onSubmit={handleAddManager} className="pt-3 border-t space-y-2.5 text-xs">
                  <label className="block text-[11px] text-[#16120E] font-semibold">
                    Provision New Authorized Staff / Admin User ID
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      required
                      placeholder="Staff User ID or Email"
                      value={newUserId}
                      onChange={(e) => setNewUserId(e.target.value)}
                      className="px-3 py-1.5 text-xs bg-[#FAF7F2] border rounded focus:outline-none"
                    />
                    <input
                      type="text"
                      placeholder="Display Name"
                      value={newDisplayName}
                      onChange={(e) => setNewDisplayName(e.target.value)}
                      className="px-3 py-1.5 text-xs bg-[#FAF7F2] border rounded focus:outline-none"
                    />
                    <select
                      value={newStaffRole}
                      onChange={(e) =>
                        setNewStaffRole(
                          e.target.value as 'STORE_MANAGER' | 'SUPPORT_AGENT' | 'LOGISTICS_COORDINATOR'
                        )
                      }
                      aria-label="Staff RBAC Role"
                      className="px-3 py-1.5 text-xs bg-[#FAF7F2] border rounded font-mono focus:outline-none"
                    >
                      <option value="STORE_MANAGER">Store Manager (Full Access)</option>
                      <option value="SUPPORT_AGENT">Support Agent (CRM & Inbox)</option>
                      <option value="LOGISTICS_COORDINATOR">Logistics Coordinator (ERP & RMA)</option>
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      placeholder="Set / update Staff Password (optional; required for password login)"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="flex-1 px-3 py-1.5 text-xs bg-[#FAF7F2] border rounded focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="px-4 py-1.5 text-xs font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] shrink-0"
                    >
                      Authorize User ID
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* 4. GST Invoicing Module Toggle */}
            <div className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#16120E]">
                  GST Invoicing Module (Pune Primary Hub)
                </h2>
                <p className="text-xs text-[#5C4D3E] mt-1 leading-relaxed">
                  Automated {gstRatePercent}% GST tax invoices and credit notes issued from Maharashtra Primary Hub (GSTIN {supplierGstin}). Every state toggle is recorded permanently in the audit log.
                </p>
              </div>

              <div className="flex items-center justify-between p-4 bg-[#FAF7F2] rounded-lg border">
                <div>
                  <span className="text-xs font-bold text-[#16120E] block">
                    Current Module State:
                  </span>
                  <span
                    className={`text-xs font-mono font-bold ${
                      config.gstInvoicingEnabled ? 'text-emerald-800' : 'text-red-800'
                    }`}
                  >
                    {config.gstInvoicingEnabled ? '● ENABLED (Running)' : '○ SUSPENDED (Halted)'}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={!isMasterSuperAdmin || isTogglingGst}
                  onClick={handleToggleGst}
                  className={`px-4 py-2 rounded text-xs font-bold uppercase tracking-wider transition-colors shadow-sm ${
                    config.gstInvoicingEnabled
                      ? 'bg-red-800 text-white hover:bg-red-900'
                      : 'bg-emerald-800 text-white hover:bg-emerald-900'
                  } disabled:opacity-50`}
                >
                  {config.gstInvoicingEnabled ? 'Suspend Invoicing' : 'Enable Invoicing'}
                </button>
              </div>
            </div>

            {/* 4B. Automated Database Backup Download (Master Super-Admin) */}
            <div className="p-6 bg-white rounded-xl border border-[#221C16]/15 shadow-sm space-y-4">
              <div>
                <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-[#8B4513] font-bold">
                  <Database className="w-3.5 h-3.5" />
                  <span>Master Super-Admin Reliability &amp; Recovery</span>
                </div>
                <h2 className="font-display text-lg font-bold text-[#16120E] mt-1">
                  Automated Database Backup Snapshot
                </h2>
                <p className="text-xs text-[#5C4D3E] mt-1 leading-relaxed">
                  Download a complete timestamped snapshot of your catalogue, colour variants, ERP inventory, customers, orders, GST invoices, credit notes, warranties, reviews, and promo rules before major catalogue imports or seasonal promotions. Password hashes and server secrets are automatically redacted.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-[#FAF7F2] rounded-lg border border-[#221C16]/10">
                <div className="text-xs text-[#5C4D3E]">
                  {isMasterSuperAdmin ? (
                    <span>
                      Choose <span className="font-mono font-semibold text-[#16120E]">.json</span> for portable archival or{' '}
                      <span className="font-mono font-semibold text-[#16120E]">.sql</span> for direct Hostinger phpMyAdmin / MySQL restore.
                    </span>
                  ) : (
                    <span>Restricted to Founding Master Super-Admin accounts.</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={!isMasterSuperAdmin || downloadingBackupFormat !== null}
                    onClick={() => handleDownloadBackup('json')}
                    title={!isMasterSuperAdmin ? 'Master Super-Admin access required' : 'Download timestamped JSON backup'}
                    className="px-3.5 py-2 rounded text-xs font-bold uppercase tracking-wider bg-[#221C16] text-[#FAF7F2] hover:bg-[#342B22] transition-colors shadow-sm flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5 text-[#C5A059]" />
                    <span>{downloadingBackupFormat === 'json' ? 'Exporting JSON...' : 'Download JSON'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!isMasterSuperAdmin || downloadingBackupFormat !== null}
                    onClick={() => handleDownloadBackup('sql')}
                    title={!isMasterSuperAdmin ? 'Master Super-Admin access required' : 'Download Hostinger MySQL-compatible .sql dump'}
                    className="px-3.5 py-2 rounded text-xs font-bold uppercase tracking-wider bg-[#1B332A] text-[#FAF7F2] hover:bg-[#26473B] transition-colors shadow-sm flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5 text-[#C5A059]" />
                    <span>{downloadingBackupFormat === 'sql' ? 'Exporting SQL...' : 'Download MySQL (.sql)'}</span>
                  </button>
                </div>
              </div>

              {lastBackupNote && (
                <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>{lastBackupNote}</span>
                </div>
              )}
            </div>

            {/* 4C. Dynamic SEO Discovery: Live sitemap.xml & robots.txt */}
            <div className="p-6 bg-white rounded-xl border border-[#221C16]/15 shadow-sm space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-[#8B4513] font-bold">
                    <Globe className="w-3.5 h-3.5" />
                    <span>Search Engine Discovery &amp; Indexing</span>
                  </div>
                  <h2 className="font-display text-lg font-bold text-[#16120E] mt-1">
                    Live XML Sitemap &amp; Robots.txt
                  </h2>
                  <p className="text-xs text-[#5C4D3E] mt-1 leading-relaxed">
                    Automatically reflects every category, product, and colour-variant image alongside server-side OpenGraph &amp; JSON-LD structured data so Google indexes new leather pieces immediately.
                  </p>
                </div>
                {seoDiscoveryStatus && (
                  <div className="shrink-0 px-3 py-2 rounded-lg bg-[#FAF7F2] border border-[#C5A059]/35 text-right font-mono">
                    <div className="text-sm font-bold text-[#16120E]">
                      {seoDiscoveryStatus.urlCount} URLs Live
                    </div>
                    <div className="text-[10px] text-[#5C4D3E]">
                      {seoDiscoveryStatus.categoryCount} categories · {seoDiscoveryStatus.productCount} products
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <a
                  href="/sitemap.xml"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-3.5 rounded-lg bg-[#FAF7F2] hover:bg-[#EFE7DA] border border-[#221C16]/15 transition-colors flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-semibold text-[#16120E]">Dynamic Sitemap XML</div>
                    <div className="font-mono text-[11px] text-[#8B4513]">/sitemap.xml</div>
                  </div>
                  <span className="text-[11px] font-mono uppercase font-semibold text-[#221C16]">Open →</span>
                </a>
                <a
                  href="/robots.txt"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-3.5 rounded-lg bg-[#FAF7F2] hover:bg-[#EFE7DA] border border-[#221C16]/15 transition-colors flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-semibold text-[#16120E]">Crawler Directives</div>
                    <div className="font-mono text-[11px] text-[#8B4513]">/robots.txt</div>
                  </div>
                  <span className="text-[11px] font-mono uppercase font-semibold text-[#221C16]">Open →</span>
                </a>
              </div>
            </div>

            {/* 5. Master Super-Admin Sandbox Transactional Reset */}
            <div className="p-6 bg-white rounded-xl border border-red-900/20 shadow-sm space-y-4">
              <div>
                <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-red-800 font-bold">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Master Super-Admin Maintenance</span>
                </div>
                <h2 className="font-display text-lg font-bold text-[#16120E] mt-1">
                  Reset Sandbox Orders &amp; Invoices
                </h2>
                <p className="text-xs text-[#5C4D3E] mt-1 leading-relaxed">
                  Permanently clears all test orders, GST invoices, credit notes, brass warranty registrations, heirloom care kit dispatches, abandoned carts, and hot-stamping vectors across memory, local snapshot, and Hostinger MySQL, resetting order and invoice counters back to <span className="font-mono font-semibold text-[#16120E]">0001</span>. Product catalogue, admin accounts, and operational settings remain untouched.
                </p>
              </div>

              {!showResetConfirm ? (
                <div className="flex items-center justify-between gap-3 p-4 bg-red-50/70 rounded-lg border border-red-200">
                  <div className="text-xs text-red-950">
                    {isMasterSuperAdmin
                      ? 'Use before going live to start with zero sandbox transactions.'
                      : 'Restricted to Founding Master Super-Admin accounts.'}
                  </div>
                  <button
                    type="button"
                    disabled={!isMasterSuperAdmin || isResettingTransactional}
                    onClick={() => {
                      setResetConfirmText('');
                      setShowResetConfirm(true);
                    }}
                    className="px-4 py-2 rounded text-xs font-bold uppercase tracking-wider bg-red-800 text-white hover:bg-red-900 transition-colors shadow-sm shrink-0 flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Reset Sandbox Orders &amp; Invoices</span>
                  </button>
                </div>
              ) : (
                <div className="p-4 bg-red-50 rounded-lg border border-red-300 space-y-3">
                  <div className="text-xs font-semibold text-red-950">
                    Confirm permanent transactional reset: type <span className="font-mono px-1.5 py-0.5 bg-white border border-red-300 rounded">RESET</span> below to clear all orders, GST invoices, credit notes, warranties, care kits, carts, and personalization vectors.
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={resetConfirmText}
                      onChange={(e) => setResetConfirmText(e.target.value)}
                      placeholder="Type RESET to confirm"
                      className="flex-1 px-3 py-1.5 text-xs font-mono bg-white border border-red-300 rounded focus:outline-none focus:border-red-700"
                    />
                    <button
                      type="button"
                      disabled={isResettingTransactional || resetConfirmText.trim().toUpperCase() !== 'RESET'}
                      onClick={handleResetTransactionalData}
                      className="px-4 py-1.5 text-xs font-bold uppercase tracking-wider bg-red-800 text-white rounded hover:bg-red-900 disabled:opacity-50 shrink-0"
                    >
                      {isResettingTransactional ? 'Resetting...' : 'Confirm Permanent Reset'}
                    </button>
                    <button
                      type="button"
                      disabled={isResettingTransactional}
                      onClick={() => {
                        setShowResetConfirm(false);
                        setResetConfirmText('');
                      }}
                      className="px-3 py-1.5 text-xs font-semibold bg-white text-[#16120E] border border-[#221C16]/20 rounded hover:bg-[#FAF7F2] shrink-0"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Column: External Integrations Status + Append-Only Audit Log (6 Cols) */}
          <div className="lg:col-span-6 space-y-6">
            {/* External Provider Readiness Card */}
            <div className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-4">
              <div>
                <h3 className="font-display text-lg font-bold text-[#16120E] flex items-center gap-2">
                  <Radio className="w-4 h-4 text-[#8B4513]" />
                  <span>External Provider & Gateway Readiness</span>
                </h3>
                <p className="text-xs text-[#5C4D3E] mt-1">
                  Adapters execute live API calls when valid credentials exist in the server environment, and automatically fall back to deterministic sandbox mode otherwise.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                {integrations.map((item) => (
                  <div
                    key={item.provider}
                    className="p-3 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#16120E]">{item.provider}</span>
                      <span
                        className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${
                          item.mode === 'LIVE'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-amber-50 text-amber-900 border-amber-200'
                        }`}
                      >
                        {item.mode === 'LIVE' ? 'LIVE' : 'SANDBOX'}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#5C4D3E] leading-snug">{item.summary}</div>
                  </div>
                ))}
              </div>

              <div className="pt-4 border-t border-[#221C16]/10 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="text-xs font-bold text-[#16120E] flex items-center gap-2 flex-wrap">
                      <span className="inline-flex items-center gap-1.5">
                        <FileSpreadsheet className="w-4 h-4 text-[#8B4513]" />
                        <span>Consolidated Order Reports (.xlsx)</span>
                      </span>
                      {dailyReportStatus && (
                        <span
                          className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${
                            dailyReportStatus.status === 'SENT'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : dailyReportStatus.status === 'RETRY_SCHEDULED'
                              ? 'bg-amber-50 text-amber-900 border-amber-200'
                              : dailyReportStatus.status === 'FAILED_NOTIFIED'
                              ? 'bg-red-50 text-red-800 border-red-200'
                              : 'bg-[#FAF7F2] text-[#5C4D3E] border-[#221C16]/15'
                          }`}
                        >
                          {dailyReportStatus.status === 'SENT'
                            ? `SENT (${dailyReportStatus.yesterdayIstDate})`
                            : dailyReportStatus.status === 'RETRY_SCHEDULED'
                            ? 'RETRY IN 30M'
                            : dailyReportStatus.status === 'FAILED_NOTIFIED'
                            ? 'FAILED · ALERT SENT'
                            : 'PENDING'}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#5C4D3E] leading-relaxed">
                      Strictly <strong>1 automated email/day</strong> after 12:00 AM IST to{' '}
                      <strong>Support@bharatvarshcrafts.com</strong> (single 30-min retry on failure, then failure alert to Support &amp; Master Admins).{' '}
                      <span className="font-mono text-[#16120E]">
                        Last dispatched: {lastDailyReportDate || 'Pending initial run'}
                      </span>
                    </div>
                    {dailyReportStatus?.status === 'RETRY_SCHEDULED' && dailyReportStatus.nextRetryAt && (
                      <div className="text-[11px] font-mono text-amber-900 bg-amber-50 border border-amber-200 rounded px-2.5 py-1">
                        Initial attempt failed ({dailyReportStatus.lastError || 'SMTP error'}). Single 30-minute retry queued for{' '}
                        {new Date(dailyReportStatus.nextRetryAt).toLocaleTimeString('en-IN', {
                          hour: '2-digit',
                          minute: '2-digit',
                          hour12: true
                        })}{' '}
                        IST.
                      </div>
                    )}
                    {dailyReportStatus?.status === 'FAILED_NOTIFIED' && (
                      <div className="text-[11px] text-red-900 bg-red-50 border border-red-200 rounded px-2.5 py-1.5">
                        Daily email and 30-minute retry failed ({dailyReportStatus.lastError || 'SMTP error'}). Failure alert sent — download the workbook directly below.
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={!isMasterSuperAdmin || isSendingDailyReport}
                    onClick={handleSendDailyOrderReportNow}
                    title={!isMasterSuperAdmin ? 'Master Super-Admin access required' : undefined}
                    className="px-3.5 py-2 text-xs font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] disabled:opacity-50 shrink-0"
                  >
                    {isSendingDailyReport ? 'Sending Email...' : "Email Yesterday's Report Now"}
                  </button>
                </div>

                {/* On-Demand Multi-Period Consolidated Excel Downloads (Store Manager & Master Admin) */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={downloadingReportPeriod !== null}
                    onClick={() => handleDownloadConsolidatedExcel('yesterday')}
                    className="px-3 py-2 text-xs font-semibold bg-[#FAF7F2] text-[#16120E] border border-[#221C16]/20 rounded hover:bg-[#EBE4D5] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 transition-colors"
                    title="Download yesterday's consolidated IST order ledger (.xlsx)"
                  >
                    <Download className="w-3.5 h-3.5 text-[#8B4513] shrink-0" />
                    <span>
                      {downloadingReportPeriod === 'yesterday' ? 'Preparing...' : 'Yesterday (.xlsx)'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={downloadingReportPeriod !== null}
                    onClick={() => handleDownloadConsolidatedExcel('last_week')}
                    className="px-3 py-2 text-xs font-semibold bg-[#FAF7F2] text-[#16120E] border border-[#221C16]/20 rounded hover:bg-[#EBE4D5] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 transition-colors"
                    title="Download rolling last 7 days consolidated order ledger (.xlsx)"
                  >
                    <Download className="w-3.5 h-3.5 text-[#8B4513] shrink-0" />
                    <span>
                      {downloadingReportPeriod === 'last_week' ? 'Preparing...' : 'Last Week (.xlsx)'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={downloadingReportPeriod !== null}
                    onClick={() => handleDownloadConsolidatedExcel('last_month')}
                    className="px-3 py-2 text-xs font-semibold bg-[#FAF7F2] text-[#16120E] border border-[#221C16]/20 rounded hover:bg-[#EBE4D5] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 transition-colors"
                    title="Download previous calendar month consolidated order ledger (.xlsx)"
                  >
                    <Download className="w-3.5 h-3.5 text-[#8B4513] shrink-0" />
                    <span>
                      {downloadingReportPeriod === 'last_month' ? 'Preparing...' : 'Last Month (.xlsx)'}
                    </span>
                  </button>
                </div>

                {/* Monthly GSTR-1 & Credit Note Filing Export (Excel / Tally CSV) */}
                <div className="pt-3 border-t border-[#221C16]/10 space-y-2.5">
                  <div>
                    <div className="text-xs font-semibold text-[#16120E]">
                      Monthly GSTR-1 &amp; Credit Note Export (GST Portal &amp; Tally Ready)
                    </div>
                    <p className="text-[11px] text-[#5C4D3E] mt-0.5">
                      Exports B2B (Table 4A), B2C / B2CS State Summary (Table 7), Credit Notes CDNR/CDNUR (Table 9B), HSN Summary (Table 12), and a flat Tally Sales Register.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="month"
                      value={gstr1ExportMonth === 'all' ? '' : gstr1ExportMonth}
                      onChange={(e) => {
                        if (e.target.value) setGstr1ExportMonth(e.target.value);
                      }}
                      className="px-2.5 py-1.5 text-xs font-mono bg-[#FAF7F2] border border-[#221C16]/20 rounded"
                    />
                    <button
                      type="button"
                      onClick={() => setGstr1ExportMonth('all')}
                      className={`px-2.5 py-1.5 text-[11px] font-semibold rounded border transition-colors ${
                        gstr1ExportMonth === 'all'
                          ? 'bg-[#221C16] text-[#FAF7F2] border-[#221C16]'
                          : 'bg-[#FAF7F2] text-[#5C4D3E] border-[#221C16]/20 hover:bg-[#EBE4D5]'
                      }`}
                    >
                      All Periods
                    </button>
                    <button
                      type="button"
                      disabled={downloadingGstr1Format !== null}
                      onClick={() => handleDownloadGstr1Export('xlsx')}
                      className="px-3 py-1.5 text-xs font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5 text-[#C5A059] shrink-0" />
                      <span>{downloadingGstr1Format === 'xlsx' ? 'Preparing...' : 'GSTR-1 Workbook (.xlsx)'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={downloadingGstr1Format !== null}
                      onClick={() => handleDownloadGstr1Export('csv')}
                      className="px-3 py-1.5 text-xs font-semibold bg-[#FAF7F2] text-[#16120E] border border-[#221C16]/20 rounded hover:bg-[#EBE4D5] disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5 text-[#8B4513] shrink-0" />
                      <span>{downloadingGstr1Format === 'csv' ? 'Preparing...' : 'Tally / GST Register (.csv)'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Leather Knowledge Base Presentations & Videos Manager */}
            <div className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-4">
              <div>
                <h3 className="font-display text-lg font-bold text-[#16120E] flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-[#8B4513]" />
                  <span>Leather Knowledge Base (Presentations &amp; Videos)</span>
                </h3>
                <p className="text-xs text-[#5C4D3E] mt-1">
                  Upload or update patron-facing leathercraft decks (.pdf, .pptx, .ppt) and craft videos (.mp4, .webm, .mov up to 50MB or video URL). Published items appear immediately in the public Knowledge Base tab.
                </p>
              </div>

              <form onSubmit={handleUploadKnowledgeBase} className="space-y-3 text-xs p-4 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#8B4513] font-semibold">
                    {kbEditingId ? 'Update / Replace Presentation or Video' : 'Publish New Presentation / Video'}
                  </span>
                  {kbEditingId && (
                    <button
                      type="button"
                      onClick={() => {
                        setKbEditingId('');
                        setKbTitle('');
                        setKbDescription('');
                        setKbFile(null);
                        setKbVideoFile(null);
                        setKbVideoUrl('');
                        setKbRemoveVideo(false);
                      }}
                      className="text-[11px] underline text-[#5C4D3E]"
                    >
                      Cancel Edit
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">Entry Title *</label>
                    <input
                      type="text"
                      required
                      value={kbTitle}
                      onChange={(e) => setKbTitle(e.target.value)}
                      placeholder="e.g. Full-Grain Patina & Hide Selection Guide"
                      className="w-full px-3 py-1.5 bg-white border rounded text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">Category</label>
                    <select
                      value={kbCategory}
                      onChange={(e) => setKbCategory(e.target.value as KnowledgeBaseEntry['category'])}
                      className="w-full px-2.5 py-1.5 bg-white border rounded text-xs"
                    >
                      <option value="LEATHER_GUIDE">Leather Guide</option>
                      <option value="CARE_MANUAL">Care Manual</option>
                      <option value="CRAFT_DECK">Atelier Craft Deck</option>
                      <option value="SUSTAINABILITY">Sustainability</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-[#5C4D3E] mb-1">Summary Description</label>
                  <textarea
                    rows={2}
                    value={kbDescription}
                    onChange={(e) => setKbDescription(e.target.value)}
                    placeholder="Briefly describe what patrons will learn from this presentation or video..."
                    className="w-full px-3 py-1.5 bg-white border rounded text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-[#5C4D3E] mb-1">
                    Presentation File (.pdf, .pptx, .ppt · max 50MB){kbEditingId ? ' — optional when keeping current file' : ' — optional if adding a video below'}
                  </label>
                  <input
                    type="file"
                    accept=".pdf,.pptx,.ppt,application/pdf,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation"
                    onChange={(e) => setKbFile(e.target.files?.[0] || null)}
                    className="w-full text-xs text-[#5C4D3E] file:mr-3 file:rounded file:border-0 file:bg-[#221C16] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-[#FAF7F2] hover:file:bg-[#8B4513]"
                  />
                </div>

                <div className="p-3 rounded-lg bg-white border border-[#221C16]/10 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#8B4513] font-semibold flex items-center gap-1.5">
                      <Film className="w-3.5 h-3.5" />
                      <span>Knowledge Base Video (Upload or Link)</span>
                    </span>
                    {kbEditingId && (kbVideoUrl || kbEntries.find((x) => x.id === kbEditingId)?.videoUrl) && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-red-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={kbRemoveVideo}
                          onChange={(e) => {
                            setKbRemoveVideo(e.target.checked);
                            if (e.target.checked) {
                              setKbVideoFile(null);
                              setKbVideoUrl('');
                            }
                          }}
                        />
                        <span>Remove video</span>
                      </label>
                    )}
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">
                      Upload Video File (.mp4, .webm, .mov · max 50MB)
                    </label>
                    <input
                      type="file"
                      accept=".mp4,.webm,.mov,video/mp4,video/webm,video/quicktime"
                      disabled={kbRemoveVideo}
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null;
                        setKbVideoFile(f);
                        if (f) setKbRemoveVideo(false);
                      }}
                      className="w-full text-xs text-[#5C4D3E] file:mr-3 file:rounded file:border-0 file:bg-[#8B4513] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-[#6E360F] disabled:opacity-50"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] text-[#5C4D3E] mb-1">
                      Or Paste Video URL (YouTube, Vimeo, or direct .mp4/.webm URL)
                    </label>
                    <input
                      type="text"
                      disabled={kbRemoveVideo}
                      value={kbVideoUrl}
                      onChange={(e) => {
                        setKbVideoUrl(e.target.value);
                        if (e.target.value.trim()) setKbRemoveVideo(false);
                      }}
                      placeholder="https://www.youtube.com/watch?v=... or /assets/knowledge-base/craft.mp4"
                      className="w-full px-3 py-1.5 bg-[#FAF7F2] border rounded font-mono text-[11px] disabled:opacity-50"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isUploadingKb}
                  className="w-full py-2 text-xs font-semibold bg-[#221C16] text-[#FAF7F2] rounded hover:bg-[#342B22] disabled:opacity-60 flex items-center justify-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5 text-[#C5A059]" />
                  <span>
                    {isUploadingKb
                      ? 'Uploading & Saving...'
                      : kbEditingId
                      ? 'Save Changes to Entry'
                      : 'Upload & Publish to Knowledge Base'}
                  </span>
                </button>
              </form>

              <div className="space-y-2 text-xs">
                <div className="font-mono text-[11px] uppercase tracking-wider text-[#5C4D3E]">
                  Published Decks &amp; Videos ({kbEntries.length})
                </div>
                {kbEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="p-3 rounded-lg bg-[#FAF7F2] border border-[#221C16]/10 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#16120E] truncate flex items-center gap-1.5">
                        <span className="truncate">{entry.title}</span>
                        {entry.videoUrl && (
                          <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#1B332A] text-[#FAF7F2] shrink-0 inline-flex items-center gap-1">
                            <Film className="w-2.5 h-2.5" />
                            Video
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[10px] text-[#8B4513] mt-0.5">
                        {entry.fileType} · {entry.category.replace(/_/g, ' ')}
                        {entry.slides && entry.slides.length > 0 ? ` · ${entry.slides.length} interactive slides` : ''}
                        {' · '}Updated {entry.uploadedAt?.slice(0, 10)}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 mt-1">
                        {entry.fileUrl && (
                          <button
                            type="button"
                            onClick={() => handleDownloadKnowledgeBaseFile(entry)}
                            className="text-[11px] underline text-[#5C4D3E] hover:text-[#8B4513]"
                          >
                            {entry.fileName || entry.fileUrl}
                          </button>
                        )}
                        {entry.videoUrl && (
                          <span className="text-[11px] font-mono text-[#1B332A] truncate max-w-[260px]">
                            Video: {entry.videoFileName || entry.videoUrl}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setKbEditingId(entry.id);
                          setKbTitle(entry.title);
                          setKbDescription(entry.description);
                          setKbCategory(entry.category);
                          setKbFile(null);
                          setKbVideoFile(null);
                          setKbVideoUrl(entry.videoUrl || '');
                          setKbRemoveVideo(false);
                        }}
                        className="text-[11px] underline text-[#221C16] hover:text-[#8B4513]"
                      >
                        Edit / Video
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteKnowledgeBase(entry.id)}
                        className="p-1 text-red-700 hover:bg-red-50 rounded"
                        title="Delete entry"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Audit Trail */}
            <div className="bg-white rounded-xl border border-[#221C16]/10 shadow-sm overflow-hidden flex flex-col h-[700px]">
              <div className="p-4 bg-[#FAF7F2] border-b border-[#221C16]/10 flex items-center justify-between">
                <div>
                  <h3 className="font-display text-base font-bold text-[#16120E]">
                    Regulatory Audit Trail
                  </h3>
                  <span className="text-[11px] text-[#5C4D3E]">
                    Append-only immutable record of system changes
                  </span>
                </div>
                <span className="font-mono text-xs px-2 py-0.5 rounded bg-white border text-[#16120E]">
                  {auditLogs.length} events
                </span>
              </div>

              <div className="flex-1 overflow-y-auto p-4 divide-y divide-[#221C16]/5 font-mono text-xs">
                {auditLogs.map((log) => (
                  <div key={log.id} className="py-3 first:pt-0 last:pb-0 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-[#5C4D3E]">
                      <span className="font-bold text-[#8B4513]">{log.action}</span>
                      <span>{log.timestamp.slice(0, 19).replace('T', ' ')}</span>
                    </div>
                    <div className="text-[#16120E] font-sans text-xs">{log.details}</div>
                    <div className="text-[10px] text-[#5C4D3E]">
                      Actor: <strong className="text-[#16120E]">{log.actorEmail}</strong> · Category: {log.category}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {config && (
        <div id="seo-metadata-manager" className="scroll-mt-24">
          <SeoMetadataManager
            catalog={catalog || { categories: [], products: [] }}
            authToken={authToken}
            onCatalogUpdated={onCatalogUpdated}
            onNotify={(type, message) => setFeedback({ type, message })}
          />
        </div>
      )}
    </div>
  );
};
