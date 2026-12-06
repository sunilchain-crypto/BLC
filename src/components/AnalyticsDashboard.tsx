import React, { useState, useEffect, useMemo } from 'react';
import { AlertTriangle, CheckCircle2, Plus, Pencil, Trash2, X } from 'lucide-react';
import {
  UnitEconomicsMetrics,
  OperationalHealthMetrics,
  MarketingSpendChannel,
  MarketingSpendEntry,
  MonthlyAdSpendRollup
} from '../types/index.ts';

interface AnalyticsDashboardProps {
  authToken: string;
  canManageAdSpends?: boolean;
}

interface LowStockAlertsState {
  lowStockSkus: Array<{
    sku: string;
    name: string;
    totalStock: number;
    safetyStock: number;
  }>;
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

const AD_CHANNEL_OPTIONS: Array<{ value: MarketingSpendChannel; label: string }> = [
  { value: 'META_ADS', label: 'Meta Ads (FB / Instagram)' },
  { value: 'GOOGLE_ADS', label: 'Google Ads (Search / Shopping)' },
  { value: 'INFLUENCER_PR', label: 'Influencer & Editorial PR' },
  { value: 'MARKETPLACE_ADS', label: 'Marketplace Sponsored Ads' },
  { value: 'EMAIL_WHATSAPP', label: 'Email & WhatsApp Campaigns' },
  { value: 'OFFLINE_EVENTS', label: 'Offline Events & Pop-ups' },
  { value: 'OTHER', label: 'Other Marketing Spend' }
];

const AD_CHANNEL_LABEL: Record<string, string> = AD_CHANNEL_OPTIONS.reduce(
  (acc, opt) => {
    acc[opt.value] = opt.label;
    return acc;
  },
  {} as Record<string, string>
);

const MONTH_SHORT_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

function formatMonthLabel(monthKey: string): string {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(monthKey);
  if (!match) return monthKey;
  const year = match[1];
  const monthIdx = Number(match[2]) - 1;
  return `${MONTH_SHORT_NAMES[monthIdx]} ${year}`;
}

function getCurrentMonthKey(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export const AnalyticsDashboard: React.FC<AnalyticsDashboardProps> = ({
  authToken,
  canManageAdSpends = false
}) => {
  const [unitEconomics, setUnitEconomics] = useState<UnitEconomicsMetrics | null>(null);
  const [operationalHealth, setOperationalHealth] = useState<OperationalHealthMetrics | null>(null);
  const [cohorts, setCohorts] = useState<any[]>([]);
  const [skuVelocity, setSkuVelocity] = useState<any[]>([]);
  const [marketingSpends, setMarketingSpends] = useState<MarketingSpendEntry[]>([]);
  const [monthlyAdSpends, setMonthlyAdSpends] = useState<MonthlyAdSpendRollup[]>([]);
  const [lowStockAlerts, setLowStockAlerts] = useState<LowStockAlertsState>({
    lowStockSkus: [],
    lowStockBom: []
  });
  const [isLoading, setIsLoading] = useState(false);

  // Ad Spend Form & Filter State
  const [showSpendForm, setShowSpendForm] = useState(false);
  const [editingSpendId, setEditingSpendId] = useState<string | null>(null);
  const [spendMonth, setSpendMonth] = useState<string>(getCurrentMonthKey());
  const [spendChannel, setSpendChannel] = useState<MarketingSpendChannel>('META_ADS');
  const [spendAmount, setSpendAmount] = useState<string>('');
  const [spendCampaign, setSpendCampaign] = useState<string>('');
  const [spendNotes, setSpendNotes] = useState<string>('');
  const [isSavingSpend, setIsSavingSpend] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingSpendId, setDeletingSpendId] = useState<string | null>(null);
  const [selectedMonthFilter, setSelectedMonthFilter] = useState<string>('ALL');
  const [spendFeedback, setSpendFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const fetchAnalytics = async () => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/analytics/dashboard', {
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data = await res.json();
      if (data.success) {
        setUnitEconomics(data.unitEconomics);
        setOperationalHealth(data.operationalHealth);
        setCohorts(data.cohorts);
        setSkuVelocity(data.skuVelocity);
        if (Array.isArray(data.marketingSpends)) {
          setMarketingSpends(data.marketingSpends);
        }
        if (Array.isArray(data.monthlyAdSpends)) {
          setMonthlyAdSpends(data.monthlyAdSpends);
        }
        if (data.lowStockAlerts) {
          setLowStockAlerts(data.lowStockAlerts);
        }
      }
    } catch (e) {
      console.warn('Analytics fetch failed', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchAnalytics();
  }, [authToken]);

  const resetSpendForm = () => {
    setEditingSpendId(null);
    setSpendMonth(getCurrentMonthKey());
    setSpendChannel('META_ADS');
    setSpendAmount('');
    setSpendCampaign('');
    setSpendNotes('');
    setShowSpendForm(false);
  };

  const openNewSpendForm = () => {
    setSpendFeedback(null);
    setEditingSpendId(null);
    setSpendMonth(selectedMonthFilter !== 'ALL' ? selectedMonthFilter : getCurrentMonthKey());
    setSpendChannel('META_ADS');
    setSpendAmount('');
    setSpendCampaign('');
    setSpendNotes('');
    setShowSpendForm(true);
  };

  const openEditSpendForm = (entry: MarketingSpendEntry) => {
    setSpendFeedback(null);
    setEditingSpendId(entry.id);
    setSpendMonth(entry.month);
    setSpendChannel(entry.channel);
    setSpendAmount(String(entry.amount));
    setSpendCampaign(entry.campaignName || '');
    setSpendNotes(entry.notes || '');
    setShowSpendForm(true);
  };

  const handleSaveSpend = async (e: React.FormEvent) => {
    e.preventDefault();
    setSpendFeedback(null);

    const parsedAmount = Number(spendAmount);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(spendMonth.trim())) {
      setSpendFeedback({ type: 'error', message: 'Please choose a valid month (YYYY-MM).' });
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      setSpendFeedback({ type: 'error', message: 'Please enter a valid non-negative spend amount in INR.' });
      return;
    }

    setIsSavingSpend(true);
    try {
      const endpoint = editingSpendId
        ? `/api/analytics/ad-spends/${encodeURIComponent(editingSpendId)}`
        : '/api/analytics/ad-spends';
      const method = editingSpendId ? 'PUT' : 'POST';

      const res = await fetch(endpoint, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          month: spendMonth.trim(),
          channel: spendChannel,
          amount: parsedAmount,
          campaignName: spendCampaign.trim(),
          notes: spendNotes.trim()
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setSpendFeedback({
          type: 'error',
          message: data.error || 'Could not save ad spend entry.'
        });
        return;
      }

      if (Array.isArray(data.marketingSpends)) setMarketingSpends(data.marketingSpends);
      if (Array.isArray(data.monthlyAdSpends)) setMonthlyAdSpends(data.monthlyAdSpends);
      if (data.unitEconomics) setUnitEconomics(data.unitEconomics);

      const savedLabel = formatMonthLabel(spendMonth.trim());
      resetSpendForm();
      setSpendFeedback({
        type: 'success',
        message: editingSpendId
          ? `Updated ad spend entry for ${savedLabel}. CAC and ROAS recalculated.`
          : `Recorded ₹${parsedAmount.toLocaleString('en-IN')} ad spend for ${savedLabel}. CAC and ROAS updated.`
      });
    } catch {
      setSpendFeedback({ type: 'error', message: 'Network error while saving ad spend.' });
    } finally {
      setIsSavingSpend(false);
    }
  };

  const handleDeleteSpend = async (spendId: string) => {
    setSpendFeedback(null);
    setDeletingSpendId(spendId);
    try {
      const res = await fetch(`/api/analytics/ad-spends/${encodeURIComponent(spendId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setSpendFeedback({
          type: 'error',
          message: data.error || 'Could not delete ad spend entry.'
        });
        return;
      }
      if (Array.isArray(data.marketingSpends)) setMarketingSpends(data.marketingSpends);
      if (Array.isArray(data.monthlyAdSpends)) setMonthlyAdSpends(data.monthlyAdSpends);
      if (data.unitEconomics) setUnitEconomics(data.unitEconomics);
      setConfirmDeleteId(null);
      if (editingSpendId === spendId) {
        resetSpendForm();
      }
      setSpendFeedback({
        type: 'success',
        message: 'Ad spend entry removed. CAC and ROAS recalculated.'
      });
    } catch {
      setSpendFeedback({ type: 'error', message: 'Network error while deleting ad spend.' });
    } finally {
      setDeletingSpendId(null);
    }
  };

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    for (const m of monthlyAdSpends) set.add(m.month);
    for (const s of marketingSpends) set.add(s.month);
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [monthlyAdSpends, marketingSpends]);

  const filteredSpendEntries = useMemo(() => {
    if (selectedMonthFilter === 'ALL') return marketingSpends;
    return marketingSpends.filter(sp => sp.month === selectedMonthFilter);
  }, [marketingSpends, selectedMonthFilter]);

  const filteredSpendTotal = useMemo(
    () => filteredSpendEntries.reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
    [filteredSpendEntries]
  );

  const reasons = operationalHealth?.returnRateByReason;
  const maxReturnReason = Math.max(
    5,
    reasons?.colorExpectation ?? 0,
    reasons?.textureExpectation ?? 0,
    reasons?.sizingFit ?? 0,
    reasons?.transitDamage ?? 0
  );
  const barWidth = (value?: number) => {
    const num = value ?? 0;
    if (num <= 0) return '0%';
    return `${Math.min(100, Math.max(4, Math.round((num / maxReturnReason) * 100)))}%`;
  };

  const totalAlerts = lowStockAlerts.lowStockSkus.length + lowStockAlerts.lowStockBom.length;
  const hasRecordedAdSpend = (unitEconomics?.totalMarketingSpend ?? 0) > 0;

  return (
    <div className="max-w-7xl mx-auto px-6 py-8 space-y-8">
      {/* Header */}
      <div className="pb-4 border-b border-[#221C16]/10 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <span className="text-xs font-mono uppercase tracking-widest text-[#8B4513]">
            Performance Insights
          </span>
          <h1 className="font-display text-3xl font-bold text-[#16120E] mt-1">
            Unit Economics & Operational Health
          </h1>
          <p className="text-xs text-[#5C4D3E] mt-1">
            Real ad-spend CAC & ROAS, month-on-month spend ledger, order transit SLA, RMA breakdown, 90-day cohorts, and reorder velocity.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchAnalytics}
          disabled={isLoading}
          className="px-3 py-1.5 text-xs font-semibold border border-[#221C16]/15 rounded hover:bg-white text-[#221C16] disabled:opacity-50 self-start sm:self-auto"
        >
          {isLoading ? 'Refreshing...' : 'Refresh Live Metrics'}
        </button>
      </div>

      {/* KPI Cards Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="p-5 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-1">
          <span className="text-xs text-[#5C4D3E] uppercase tracking-wider block">Customer Acq. Cost (CAC)</span>
          <div className="font-mono text-2xl font-bold text-[#16120E] tabular-nums">
            {unitEconomics ? `₹${unitEconomics.cac.toLocaleString('en-IN')}` : '...'}
          </div>
          <span className="text-[11px] text-[#1B332A] font-mono block">
            {!unitEconomics
              ? 'Loading live spend...'
              : hasRecordedAdSpend
              ? `₹${unitEconomics.totalMarketingSpend.toLocaleString('en-IN')} spend ÷ ${unitEconomics.payingPatrons} paying patrons`
              : 'Log monthly ad spend below'}
          </span>
        </div>

        <div className="p-5 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-1">
          <span className="text-xs text-[#5C4D3E] uppercase tracking-wider block">True Blended ROAS</span>
          <div className="font-mono text-2xl font-bold text-[#16120E] tabular-nums">
            {unitEconomics ? `${unitEconomics.roas}x` : '...'}
          </div>
          <span className="text-[11px] text-[#1B332A] font-mono block">
            {!unitEconomics
              ? 'Loading live attribution...'
              : hasRecordedAdSpend
              ? `₹${unitEconomics.totalRevenue.toLocaleString('en-IN')} rev ÷ ₹${unitEconomics.totalMarketingSpend.toLocaleString('en-IN')} spend`
              : 'No ad spend logged yet'}
          </span>
        </div>

        <div className="p-5 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-1">
          <span className="text-xs text-[#5C4D3E] uppercase tracking-wider block">Average Order Value (AOV)</span>
          <div className="font-mono text-2xl font-bold text-[#16120E] tabular-nums">
            {unitEconomics ? `₹${unitEconomics.aov.toLocaleString('en-IN')}` : '...'}
          </div>
          <span className="text-[11px] text-[#8B4513] font-mono block">
            {unitEconomics
              ? `${unitEconomics.totalOrders} paid order${unitEconomics.totalOrders === 1 ? '' : 's'} · ₹${unitEconomics.totalRevenue.toLocaleString('en-IN')}`
              : 'Loading paid orders...'}
          </span>
        </div>

        <div className="p-5 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-1">
          <span className="text-xs text-[#5C4D3E] uppercase tracking-wider block">Repeat Patron Rate</span>
          <div className="font-mono text-2xl font-bold text-[#16120E] tabular-nums">
            {unitEconomics ? `${unitEconomics.repeatPurchaseRate}%` : '...'}
          </div>
          <span className="text-[11px] text-[#1B332A] font-mono block">
            {unitEconomics
              ? `${unitEconomics.activeCustomers} active patron${unitEconomics.activeCustomers === 1 ? '' : 's'}`
              : 'Loading patrons...'}
          </span>
        </div>
      </div>

      {/* Month-on-Month Ad Spend & Attribution Ledger */}
      <div className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#221C16]/10">
          <div>
            <span className="text-[11px] font-mono uppercase tracking-widest text-[#8B4513]">
              Real Marketing Attribution
            </span>
            <h2 className="font-display text-xl font-bold text-[#16120E] mt-0.5">
              Month-on-Month Ad Spend & Unit Economics
            </h2>
            <p className="text-xs text-[#5C4D3E] mt-1">
              Record actual monthly ad spends by channel. Blended and monthly CAC &amp; ROAS calculate directly from this ledger and paid orders.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filter ad spends by month"
              value={selectedMonthFilter}
              onChange={(e) => setSelectedMonthFilter(e.target.value)}
              className="px-3 py-1.5 text-xs font-mono border border-[#221C16]/15 rounded-lg bg-[#FAF7F2] text-[#16120E] focus:outline-none focus:border-[#8B4513]"
            >
              <option value="ALL">All Months ({availableMonths.length})</option>
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {formatMonthLabel(m)}
                </option>
              ))}
            </select>

            {canManageAdSpends && (
              <button
                type="button"
                onClick={showSpendForm && !editingSpendId ? resetSpendForm : openNewSpendForm}
                className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-[#221C16] text-[#FAF7F2] hover:bg-[#342B22] transition-colors flex items-center gap-1.5"
              >
                {showSpendForm && !editingSpendId ? (
                  <>
                    <X className="w-3.5 h-3.5" />
                    <span>Close Form</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5 text-[#C5A059]" />
                    <span>Record Monthly Ad Spend</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {spendFeedback && (
          <div
            className={`p-3 rounded-lg border text-xs flex items-center justify-between gap-2 ${
              spendFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <span>{spendFeedback.message}</span>
            <button
              type="button"
              onClick={() => setSpendFeedback(null)}
              className="p-1 opacity-70 hover:opacity-100"
              aria-label="Dismiss notification"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Inline Add / Edit Ad Spend Form (Store Managers Only) */}
        {canManageAdSpends && showSpendForm && (
          <form
            onSubmit={handleSaveSpend}
            className="p-4 rounded-xl bg-[#FAF7F2] border border-[#221C16]/15 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#16120E]">
                {editingSpendId ? 'Edit Monthly Ad Spend Entry' : 'Log New Monthly Ad Spend'}
              </h3>
              <button
                type="button"
                onClick={resetSpendForm}
                className="text-xs text-[#5C4D3E] hover:text-[#16120E]"
              >
                Cancel
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block text-[#5C4D3E] font-medium mb-1">Month *</label>
                <input
                  type="month"
                  required
                  value={spendMonth}
                  onChange={(e) => setSpendMonth(e.target.value)}
                  className="w-full px-3 py-2 font-mono border border-[#221C16]/20 rounded-lg bg-white text-[#16120E] focus:outline-none focus:border-[#8B4513]"
                />
              </div>

              <div>
                <label className="block text-[#5C4D3E] font-medium mb-1">Ad Channel *</label>
                <select
                  value={spendChannel}
                  onChange={(e) => setSpendChannel(e.target.value as MarketingSpendChannel)}
                  className="w-full px-3 py-2 border border-[#221C16]/20 rounded-lg bg-white text-[#16120E] focus:outline-none focus:border-[#8B4513]"
                >
                  {AD_CHANNEL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[#5C4D3E] font-medium mb-1">Spend Amount (₹ INR) *</label>
                <input
                  type="number"
                  required
                  min="0"
                  step="0.01"
                  placeholder="e.g. 25000"
                  value={spendAmount}
                  onChange={(e) => setSpendAmount(e.target.value)}
                  className="w-full px-3 py-2 font-mono border border-[#221C16]/20 rounded-lg bg-white text-[#16120E] focus:outline-none focus:border-[#8B4513]"
                />
              </div>

              <div>
                <label className="block text-[#5C4D3E] font-medium mb-1">Campaign / Reference</label>
                <input
                  type="text"
                  maxLength={120}
                  placeholder="e.g. Festive Belts Retargeting"
                  value={spendCampaign}
                  onChange={(e) => setSpendCampaign(e.target.value)}
                  className="w-full px-3 py-2 border border-[#221C16]/20 rounded-lg bg-white text-[#16120E] focus:outline-none focus:border-[#8B4513]"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end text-xs">
              <div className="flex-1">
                <label className="block text-[#5C4D3E] font-medium mb-1">Notes (Optional)</label>
                <input
                  type="text"
                  maxLength={500}
                  placeholder="Invoice reference, agency fee, or campaign remarks"
                  value={spendNotes}
                  onChange={(e) => setSpendNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-[#221C16]/20 rounded-lg bg-white text-[#16120E] focus:outline-none focus:border-[#8B4513]"
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={resetSpendForm}
                  className="px-3.5 py-2 border border-[#221C16]/20 rounded-lg bg-white text-[#5C4D3E] hover:text-[#16120E] font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingSpend}
                  className="px-4 py-2 rounded-lg bg-[#8B4513] text-[#FAF7F2] hover:bg-[#70360E] font-semibold disabled:opacity-50"
                >
                  {isSavingSpend ? 'Saving...' : editingSpendId ? 'Update Entry' : 'Save Ad Spend'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Table 1: Month-on-Month Rollup Summary */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#16120E]">
              Month-on-Month Performance Summary
            </h3>
            <span className="text-[11px] font-mono text-[#5C4D3E]">
              Monthly CAC = Month Ad Spend ÷ New Paying Patrons
            </span>
          </div>

          <div className="overflow-x-auto border border-[#221C16]/10 rounded-lg">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="bg-[#FAF7F2] border-b border-[#221C16]/10 text-[#5C4D3E] uppercase text-[10px]">
                  <th className="p-3">Month</th>
                  <th className="p-3 text-right">Ad Spend</th>
                  <th className="p-3 text-right">Paid Revenue</th>
                  <th className="p-3 text-center">Paid Orders</th>
                  <th className="p-3 text-center">New Patrons</th>
                  <th className="p-3 text-right">Monthly CAC</th>
                  <th className="p-3 text-right">Monthly ROAS</th>
                  <th className="p-3 text-right">Monthly AOV</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221C16]/5">
                {monthlyAdSpends.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-5 text-center text-[#5C4D3E] font-sans">
                      No monthly order or ad spend activity recorded yet.
                    </td>
                  </tr>
                ) : (
                  monthlyAdSpends.map((row) => {
                    const isSelected = selectedMonthFilter === row.month;
                    return (
                      <tr
                        key={row.month}
                        onClick={() =>
                          setSelectedMonthFilter(prev => (prev === row.month ? 'ALL' : row.month))
                        }
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-[#C5A059]/10' : 'hover:bg-[#FAF7F2]/70'
                        }`}
                        title="Click to filter itemized entries for this month"
                      >
                        <td className="p-3 font-bold text-[#16120E]">
                          <div>{formatMonthLabel(row.month)}</div>
                          {row.spendEntries > 0 && (
                            <div className="text-[10px] font-normal text-[#5C4D3E]">
                              {row.spendEntries} spend entr{row.spendEntries === 1 ? 'y' : 'ies'}
                            </div>
                          )}
                        </td>
                        <td className="p-3 text-right tabular-nums font-semibold text-[#8B4513]">
                          ₹{row.adSpend.toLocaleString('en-IN')}
                        </td>
                        <td className="p-3 text-right tabular-nums text-[#16120E]">
                          ₹{row.paidRevenue.toLocaleString('en-IN')}
                        </td>
                        <td className="p-3 text-center tabular-nums text-[#16120E]">
                          {row.paidOrders}
                        </td>
                        <td className="p-3 text-center tabular-nums text-[#16120E]">
                          {row.newPayingPatrons}
                        </td>
                        <td className="p-3 text-right tabular-nums text-[#16120E]">
                          {row.adSpend > 0 && row.newPayingPatrons > 0
                            ? `₹${row.cac.toLocaleString('en-IN')}`
                            : '—'}
                        </td>
                        <td className="p-3 text-right tabular-nums font-bold text-[#1B332A]">
                          {row.adSpend > 0 ? `${row.roas}x` : '—'}
                        </td>
                        <td className="p-3 text-right tabular-nums text-[#5C4D3E]">
                          {row.paidOrders > 0 ? `₹${row.aov.toLocaleString('en-IN')}` : '—'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              {unitEconomics && monthlyAdSpends.length > 0 && (
                <tfoot>
                  <tr className="bg-[#FAF7F2] border-t border-[#221C16]/15 font-bold text-[#16120E]">
                    <td className="p-3 uppercase text-[11px]">Blended All-Time</td>
                    <td className="p-3 text-right tabular-nums text-[#8B4513]">
                      ₹{unitEconomics.totalMarketingSpend.toLocaleString('en-IN')}
                    </td>
                    <td className="p-3 text-right tabular-nums">
                      ₹{unitEconomics.totalRevenue.toLocaleString('en-IN')}
                    </td>
                    <td className="p-3 text-center tabular-nums">{unitEconomics.totalOrders}</td>
                    <td className="p-3 text-center tabular-nums">{unitEconomics.payingPatrons}</td>
                    <td className="p-3 text-right tabular-nums">
                      {hasRecordedAdSpend ? `₹${unitEconomics.cac.toLocaleString('en-IN')}` : '—'}
                    </td>
                    <td className="p-3 text-right tabular-nums text-[#1B332A]">
                      {hasRecordedAdSpend ? `${unitEconomics.roas}x` : '—'}
                    </td>
                    <td className="p-3 text-right tabular-nums">
                      ₹{unitEconomics.aov.toLocaleString('en-IN')}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>

        {/* Table 2: Itemized Ad Spend Entries */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#16120E]">
              Recorded Ad Spend Ledger
              {selectedMonthFilter !== 'ALL' && ` · ${formatMonthLabel(selectedMonthFilter)}`}
            </h3>
            <div className="flex items-center gap-3 text-[11px] font-mono text-[#5C4D3E]">
              <span>
                {filteredSpendEntries.length} entr{filteredSpendEntries.length === 1 ? 'y' : 'ies'} · Total ₹
                {filteredSpendTotal.toLocaleString('en-IN')}
              </span>
              {selectedMonthFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setSelectedMonthFilter('ALL')}
                  className="text-[#8B4513] underline"
                >
                  Show all months
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto border border-[#221C16]/10 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#FAF7F2] border-b border-[#221C16]/10 text-[#5C4D3E] uppercase font-mono text-[10px]">
                  <th className="p-3">Month</th>
                  <th className="p-3">Channel</th>
                  <th className="p-3">Campaign &amp; Notes</th>
                  <th className="p-3 text-right">Amount (₹)</th>
                  <th className="p-3">Recorded By</th>
                  {canManageAdSpends && <th className="p-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221C16]/5">
                {filteredSpendEntries.length === 0 ? (
                  <tr>
                    <td
                      colSpan={canManageAdSpends ? 6 : 5}
                      className="p-6 text-center text-[#5C4D3E]"
                    >
                      {selectedMonthFilter !== 'ALL'
                        ? `No ad spends logged for ${formatMonthLabel(selectedMonthFilter)}.`
                        : 'No ad spends logged yet. Record your monthly marketing spends above to calculate real CAC and ROAS.'}
                    </td>
                  </tr>
                ) : (
                  filteredSpendEntries.map((entry) => (
                    <tr key={entry.id} className="hover:bg-[#FAF7F2]/60">
                      <td className="p-3 font-mono font-bold text-[#16120E] whitespace-nowrap">
                        {formatMonthLabel(entry.month)}
                      </td>
                      <td className="p-3 text-[#16120E] font-medium whitespace-nowrap">
                        {AD_CHANNEL_LABEL[entry.channel] || entry.channel}
                      </td>
                      <td className="p-3 text-[#5C4D3E] max-w-xs">
                        <div className="font-medium text-[#16120E] truncate">
                          {entry.campaignName || 'General Channel Spend'}
                        </div>
                        {entry.notes && (
                          <div className="text-[11px] text-[#5C4D3E] truncate">{entry.notes}</div>
                        )}
                      </td>
                      <td className="p-3 text-right font-mono font-bold tabular-nums text-[#16120E] whitespace-nowrap">
                        ₹{Number(entry.amount || 0).toLocaleString('en-IN')}
                      </td>
                      <td className="p-3 font-mono text-[11px] text-[#5C4D3E] whitespace-nowrap">
                        {entry.recordedBy}
                      </td>
                      {canManageAdSpends && (
                        <td className="p-3 text-right whitespace-nowrap">
                          {confirmDeleteId === entry.id ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={deletingSpendId === entry.id}
                                onClick={() => handleDeleteSpend(entry.id)}
                                className="px-2 py-1 text-[11px] font-semibold bg-red-700 text-white rounded hover:bg-red-800 disabled:opacity-50"
                              >
                                {deletingSpendId === entry.id ? 'Removing...' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 text-[11px] border border-[#221C16]/20 rounded text-[#5C4D3E] hover:text-[#16120E]"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditSpendForm(entry)}
                                className="p-1.5 rounded border border-[#221C16]/15 text-[#5C4D3E] hover:text-[#16120E] hover:bg-white"
                                title="Edit ad spend entry"
                                aria-label="Edit ad spend entry"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(entry.id)}
                                className="p-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50"
                                title="Delete ad spend entry"
                                aria-label="Delete ad spend entry"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Low-Stock & BOM Reorder Alert Strip */}
      <div
        className={`p-5 rounded-xl border shadow-sm space-y-3 ${
          totalAlerts > 0
            ? 'bg-amber-50/70 border-amber-300'
            : 'bg-white border-[#221C16]/10'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {totalAlerts > 0 ? (
              <AlertTriangle className="w-4 h-4 text-amber-800 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            )}
            <h2 className="font-display text-lg font-bold text-[#16120E]">
              Low-Stock & BOM Raw Material Reorder Alerts ({totalAlerts})
            </h2>
          </div>
          <span className="text-[11px] font-mono text-[#5C4D3E]">
            Live threshold monitoring across Pune, Mumbai & Workshop BOM
          </span>
        </div>

        {totalAlerts === 0 ? (
          <p className="text-xs text-[#5C4D3E]">
            All finished SKUs and BOM raw leather/brass supplies are currently above safety stock thresholds.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {lowStockAlerts.lowStockSkus.map((sku) => (
              <div
                key={sku.sku}
                className="p-3 bg-white rounded-lg border border-amber-200 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="font-bold text-[#16120E] truncate">{sku.name}</div>
                  <div className="text-[11px] font-mono text-[#5C4D3E]">
                    Finished SKU · {sku.sku}
                  </div>
                </div>
                <div className="text-right font-mono shrink-0">
                  <span className={`font-bold ${sku.totalStock === 0 ? 'text-red-800' : 'text-amber-900'}`}>
                    {sku.totalStock} pcs left
                  </span>
                  <div className="text-[10px] text-[#5C4D3E]">Safety: {sku.safetyStock} pcs</div>
                </div>
              </div>
            ))}

            {lowStockAlerts.lowStockBom.map((bom) => (
              <div
                key={bom.id}
                className="p-3 bg-white rounded-lg border border-amber-200 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="font-bold text-[#16120E] truncate">{bom.materialName}</div>
                  <div className="text-[11px] font-mono text-[#5C4D3E]">
                    BOM ({bom.parentSku}) · {bom.vendorName}
                  </div>
                </div>
                <div className="text-right font-mono shrink-0">
                  <span className="font-bold text-amber-900">
                    {bom.inventoryOnHand} {bom.unit}
                  </span>
                  <div className="text-[10px] text-[#5C4D3E]">
                    Safety: {bom.safetyStock} {bom.unit}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Operational Health & Return Reasons */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Operational Health Box */}
        <div className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-6">
          <h2 className="font-display text-xl font-bold text-[#16120E]">
            Operational Quality & Transit SLA
          </h2>

          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="p-3 bg-[#FAF7F2] rounded-lg">
              <span className="text-[11px] text-[#5C4D3E] block">Avg Delivery Time</span>
              <span className="font-mono text-lg font-bold text-[#16120E] tabular-nums">
                {operationalHealth ? operationalHealth.averageTransitDays : '—'} Days
              </span>
              <span className="text-[10px] text-[#5C4D3E] block mt-0.5">
                {operationalHealth?.completedDeliveries ?? 0} Completed
              </span>
            </div>

            <div className="p-3 bg-[#FAF7F2] rounded-lg">
              <span className="text-[11px] text-[#5C4D3E] block">On-Time Delivery</span>
              <span className="font-mono text-lg font-bold text-[#1B332A] tabular-nums">
                {operationalHealth ? operationalHealth.onTimeDeliveryRate : '—'}%
              </span>
              <span className="text-[10px] text-[#5C4D3E] block mt-0.5">Air Cargo Route</span>
            </div>

            <div className="p-3 bg-[#FAF7F2] rounded-lg">
              <span className="text-[11px] text-[#5C4D3E] block">Warranty Claims</span>
              <span className="font-mono text-lg font-bold text-[#8B4513] tabular-nums">
                {operationalHealth ? operationalHealth.warrantyClaimFrequency : '—'}%
              </span>
              <span className="text-[10px] text-[#5C4D3E] block mt-0.5">Per 100 Sold Units</span>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#16120E]">
                Return Rate by Root Cause (Target &lt; 5%)
              </h3>
              <span className="text-[11px] font-mono text-[#5C4D3E]">
                {operationalHealth?.totalReturns ?? 0} RMA(s) logged
              </span>
            </div>

            <div className="space-y-2 text-xs">
              <div>
                <div className="flex justify-between text-[#5C4D3E] mb-1 font-mono tabular-nums">
                  <span>Color / Expectation Mismatch</span>
                  <span className="font-bold text-[#16120E]">
                    {operationalHealth?.returnRateByReason.colorExpectation ?? 0}%
                  </span>
                </div>
                <div className="w-full bg-[#FAF7F2] h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-[#8B4513] h-full rounded-full transition-all"
                    style={{ width: barWidth(reasons?.colorExpectation) }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-[#5C4D3E] mb-1 font-mono tabular-nums">
                  <span>Natural Hide Grain Texture</span>
                  <span className="font-bold text-[#16120E]">
                    {operationalHealth?.returnRateByReason.textureExpectation ?? 0}%
                  </span>
                </div>
                <div className="w-full bg-[#FAF7F2] h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-[#A75D28] h-full rounded-full transition-all"
                    style={{ width: barWidth(reasons?.textureExpectation) }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-[#5C4D3E] mb-1 font-mono tabular-nums">
                  <span>Belt Waist Sizing Fit</span>
                  <span className="font-bold text-[#16120E]">
                    {operationalHealth?.returnRateByReason.sizingFit ?? 0}%
                  </span>
                </div>
                <div className="w-full bg-[#FAF7F2] h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-[#C5A059] h-full rounded-full transition-all"
                    style={{ width: barWidth(reasons?.sizingFit) }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-[#5C4D3E] mb-1 font-mono tabular-nums">
                  <span>Transit / Hardware Damage</span>
                  <span className="font-bold text-[#16120E]">
                    {operationalHealth?.returnRateByReason.transitDamage ?? 0}%
                  </span>
                </div>
                <div className="w-full bg-[#FAF7F2] h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-red-700 h-full rounded-full transition-all"
                    style={{ width: barWidth(reasons?.transitDamage) }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Retention Cohorts Box */}
        <div className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-6">
          <h2 className="font-display text-xl font-bold text-[#16120E]">
            Quarterly Patron Retention Curves
          </h2>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="bg-[#FAF7F2] border-b border-[#221C16]/10 text-[#5C4D3E] uppercase text-[10px]">
                  <th className="p-3">Cohort</th>
                  <th className="p-3 text-center">Acquired</th>
                  <th className="p-3 text-center">30-Day Ret.</th>
                  <th className="p-3 text-center">60-Day Ret.</th>
                  <th className="p-3 text-center">90-Day Ret.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#221C16]/5">
                {cohorts.map((c, i) => (
                  <tr key={i} className="hover:bg-[#FAF7F2]/50">
                    <td className="p-3 font-bold text-[#16120E]">{c.cohort}</td>
                    <td className="p-3 text-center tabular-nums">{c.totalPatrons}</td>
                    <td className="p-3 text-center tabular-nums text-emerald-800 font-bold">
                      {c.totalPatrons > 0 ? Math.round((c.day30 / c.totalPatrons) * 100) : 0}%
                    </td>
                    <td className="p-3 text-center tabular-nums text-emerald-800 font-bold">
                      {c.totalPatrons > 0 ? Math.round((c.day60 / c.totalPatrons) * 100) : 0}%
                    </td>
                    <td className="p-3 text-center tabular-nums text-emerald-800 font-bold">
                      {c.totalPatrons > 0 ? Math.round((c.day90 / c.totalPatrons) * 100) : 0}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="p-3 rounded-lg bg-[#FAF7F2] text-xs text-[#5C4D3E] leading-relaxed">
            <strong>Live Cohort Calculation:</strong> Retention columns compute dynamically from customer acquisition quarters and repeat purchase timestamps in the Bharatvarsh order ledger.
          </div>
        </div>
      </div>

      {/* SKU Reorder Velocity */}
      <div className="p-6 bg-white rounded-xl border border-[#221C16]/10 shadow-sm space-y-4">
        <h2 className="font-display text-xl font-bold text-[#16120E]">
          SKU Reorder Velocity & Demand Forecasting
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {skuVelocity.map((sku) => (
            <div key={sku.sku} className="p-3.5 bg-[#FAF7F2] rounded-lg border border-[#221C16]/10 space-y-1">
              <span className="text-[10px] font-mono text-[#5C4D3E] block truncate">{sku.sku}</span>
              <div className="font-bold text-xs text-[#16120E] truncate">{sku.name}</div>
              <div className="flex items-center justify-between pt-2">
                <span className="font-mono text-sm font-bold text-[#16120E] tabular-nums">
                  {sku.unitsSold30d} sold
                </span>
                <span className="text-[11px] font-mono font-bold text-[#1B332A] tabular-nums">
                  {sku.velocityTrend}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
