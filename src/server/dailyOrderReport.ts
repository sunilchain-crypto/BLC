/**
 * Daily Post-Midnight & Multi-Period Consolidated Excel (.xlsx) Order Report Engine
 *
 * Automation Guarantees:
 *  - Strictly at most 1 automated consolidated order email per IST calendar day.
 *  - Persisted atomic dispatch lock (MySQL bvl_daily_report_dispatch + local disk ledger)
 *    prevents duplicate emails across server restarts and multi-worker deployments.
 *  - On initial failure, schedules exactly ONE retry after 30 minutes.
 *  - If the 30-minute retry also fails, marks the day terminal (FAILED_NOTIFIED) and sends
 *    a lightweight failure alert email to Support + Master Super-Admins so an admin can
 *    download the consolidated report directly from the web app.
 *
 * On-Demand Admin Console Exports:
 *  - Yesterday (previous IST calendar day)
 *  - Last Week (rolling last 7 completed IST days ending yesterday)
 *  - Last Month (full previous IST calendar month)
 */

import os from 'os';
import * as XLSX from 'xlsx';
import { db, MASTER_AUTHORIZED_ACCOUNTS } from './db.ts';
import { mysqlAdapter } from './mysqlAdapter.ts';
import { sendEmail, getSupportOrderEmailRecipient } from './integrations.ts';
import {
  ConsolidatedReportPeriod,
  DailyReportDispatchRecord,
  DailyReportDispatchStatus,
  Order
} from '../types/index.ts';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const DAILY_REPORT_RETRY_DELAY_MS = 30 * 60 * 1000; // Exactly 30 minutes
const STALE_IN_PROGRESS_LEASE_MS = 10 * 60 * 1000;

let reportTimer: NodeJS.Timeout | null = null;
let initialBootTimer: NodeJS.Timeout | null = null;
let reportInFlight = false;

export interface DailyReportSchedulerStatus {
  status: DailyReportDispatchStatus;
  attempts: number;
  consecutiveFailures: number;
  nextRetryAt: string | null;
  lastError: string | null;
  failureNotifiedAt: string | null;
  lastDispatchedDate: string | null;
  yesterdayIstDate: string;
}

export interface ConsolidatedReportWindow {
  period: ConsolidatedReportPeriod;
  periodLabel: string;
  startDateKey: string;
  endDateKey: string;
  startUtcMs: number;
  endUtcMs: number;
  filename: string;
}

export interface ConsolidatedOrderWorkbook {
  period: ConsolidatedReportPeriod;
  periodLabel: string;
  dateKey: string;
  startDateKey: string;
  endDateKey: string;
  filename: string;
  buffer: Buffer;
  orderCount: number;
  grossRevenue: number;
  totalDiscount: number;
  totalTaxableValue: number;
  totalTax: number;
  orders: Order[];
}

export interface HostingOriginMetadata {
  envLabel: 'PRODUCTION' | 'PREVIEW' | 'DEVELOPMENT';
  platformHint: string;
  hostLabel: string;
  appUrl: string;
  adminLinkUrl: string;
  serverHostname: string;
  nodeEnv: string;
  storageMode: 'MySQL Connected' | 'Local Disk Fallback';
}

function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Resolves non-sensitive hosting & runtime origin metadata so every automated email
 * and Excel workbook clearly identifies which server/host generated it.
 */
export function getHostingOriginMetadata(): HostingOriginMetadata {
  const rawAppUrl = (process.env.APP_URL || process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
  const serverHostname = os.hostname() || 'unknown-host';
  const nodeEnv = (process.env.NODE_ENV || 'development').trim();

  let envLabel: 'PRODUCTION' | 'PREVIEW' | 'DEVELOPMENT';
  if (/ais-pre-/i.test(rawAppUrl)) {
    envLabel = 'PREVIEW';
  } else if (/ais-dev-/i.test(rawAppUrl)) {
    envLabel = 'DEVELOPMENT';
  } else if (nodeEnv.toLowerCase() === 'production') {
    envLabel = 'PRODUCTION';
  } else {
    envLabel = 'DEVELOPMENT';
  }

  let hostLabel = serverHostname;
  if (rawAppUrl && !(envLabel === 'PRODUCTION' && /localhost|127\.0\.0\.1/i.test(rawAppUrl))) {
    try {
      hostLabel = new URL(rawAppUrl).host || serverHostname;
    } catch {
      hostLabel = rawAppUrl.replace(/^https?:\/\//i, '').split('/')[0] || serverHostname;
    }
  }

  let platformHint: string;
  if (/ais-dev-/i.test(rawAppUrl)) {
    platformHint = 'AI Studio Development Container';
  } else if (/ais-pre-/i.test(rawAppUrl)) {
    platformHint = 'AI Studio Shared Preview Container';
  } else if (/hostinger|bharatvarshcrafts\.com/i.test(rawAppUrl) || /hstgr|hostinger/i.test(serverHostname)) {
    platformHint = 'Hostinger Live Web Host';
  } else if (envLabel === 'PRODUCTION') {
    platformHint = 'Production Web Server';
  } else {
    platformHint = 'Development / Local Instance';
  }

  const adminLinkUrl =
    rawAppUrl && /^https?:\/\//i.test(rawAppUrl) ? rawAppUrl : 'https://bharatvarshcrafts.com';

  return {
    envLabel,
    platformHint,
    hostLabel,
    appUrl: rawAppUrl || 'Not configured (set APP_URL)',
    adminLinkUrl,
    serverHostname,
    nodeEnv,
    storageMode: mysqlAdapter.isConnected() ? 'MySQL Connected' : 'Local Disk Fallback'
  };
}

/**
 * Determines whether the background daily report scheduler should auto-start on boot.
 * Only PRODUCTION hosts run the automatic scheduler by default so dev/preview containers
 * cannot send duplicate live emails alongside the live hosted application.
 */
export function shouldAutoStartDailyReportScheduler(): {
  allowed: boolean;
  reason: string;
  origin: HostingOriginMetadata;
} {
  const origin = getHostingOriginMetadata();
  if (String(process.env.DISABLE_DAILY_REPORT_SCHEDULER || '').trim().toLowerCase() === 'true') {
    return {
      allowed: false,
      reason: 'Disabled via DISABLE_DAILY_REPORT_SCHEDULER=true',
      origin
    };
  }
  if (String(process.env.ENABLE_DEV_DAILY_REPORT_SCHEDULER || '').trim().toLowerCase() === 'true') {
    return {
      allowed: true,
      reason: 'Explicitly enabled via ENABLE_DEV_DAILY_REPORT_SCHEDULER=true',
      origin
    };
  }
  if (origin.envLabel !== 'PRODUCTION') {
    return {
      allowed: false,
      reason: `Non-production host detected (${origin.envLabel} · ${origin.hostLabel}); auto-scheduler runs only in PRODUCTION to prevent duplicate emails alongside the live site`,
      origin
    };
  }
  return {
    allowed: true,
    reason: `Production host verified (${origin.hostLabel})`,
    origin
  };
}

export function getYesterdayIstDateKey(referenceNow: Date = new Date()): string {
  const istNow = new Date(referenceNow.getTime() + IST_OFFSET_MS);
  const yesterdayUtcMidnight = new Date(
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate() - 1)
  );
  return yesterdayUtcMidnight.toISOString().slice(0, 10);
}

export function getIstDayUtcWindow(dateKey: string): { startUtcMs: number; endUtcMs: number } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    throw new Error(`Invalid IST date key "${dateKey}". Expected YYYY-MM-DD.`);
  }
  const [yr, mo, dy] = dateKey.split('-').map((n) => parseInt(n, 10));
  const istMidnightAsUtcMs = Date.UTC(yr, mo - 1, dy, 0, 0, 0, 0);
  const startUtcMs = istMidnightAsUtcMs - IST_OFFSET_MS;
  const endUtcMs = startUtcMs + 24 * 60 * 60 * 1000 - 1;
  return { startUtcMs, endUtcMs };
}

function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const [yr, mo, dy] = dateKey.split('-').map((n) => parseInt(n, 10));
  const d = new Date(Date.UTC(yr, mo - 1, dy + deltaDays));
  return d.toISOString().slice(0, 10);
}

/**
 * Resolves IST date boundaries for:
 *  - yesterday: previous IST calendar day (or explicit YYYY-MM-DD dateKey)
 *  - last_week: rolling last 7 completed IST days (ending yesterday)
 *  - last_month: full previous IST calendar month (1st through last day of previous month)
 */
export function resolveConsolidatedReportWindow(
  period: ConsolidatedReportPeriod = 'yesterday',
  options?: {
    targetDateIst?: string;
    referenceNow?: Date;
    useCompactDailyFilename?: boolean;
  }
): ConsolidatedReportWindow {
  const refNow = options?.referenceNow || new Date();
  const yesterdayKey = getYesterdayIstDateKey(refNow);

  if (period === 'last_week') {
    const endDateKey = yesterdayKey;
    const startDateKey = addDaysToDateKey(endDateKey, -6); // 7 full completed IST days inclusive
    const startUtcMs = getIstDayUtcWindow(startDateKey).startUtcMs;
    const endUtcMs = getIstDayUtcWindow(endDateKey).endUtcMs;
    return {
      period: 'last_week',
      periodLabel: `Last Week (Rolling 7 Days: ${startDateKey} to ${endDateKey} IST)`,
      startDateKey,
      endDateKey,
      startUtcMs,
      endUtcMs,
      filename: `Orders_LastWeek_${startDateKey}_to_${endDateKey}.xlsx`
    };
  }

  if (period === 'last_month') {
    const istNow = new Date(refNow.getTime() + IST_OFFSET_MS);
    const currentYear = istNow.getUTCFullYear();
    const currentMonth = istNow.getUTCMonth(); // 0-indexed
    const firstDayPrevMonth = new Date(Date.UTC(currentYear, currentMonth - 1, 1));
    const lastDayPrevMonth = new Date(Date.UTC(currentYear, currentMonth, 0));
    const startDateKey = firstDayPrevMonth.toISOString().slice(0, 10);
    const endDateKey = lastDayPrevMonth.toISOString().slice(0, 10);
    const monthKey = startDateKey.slice(0, 7); // YYYY-MM
    const startUtcMs = getIstDayUtcWindow(startDateKey).startUtcMs;
    const endUtcMs = getIstDayUtcWindow(endDateKey).endUtcMs;
    return {
      period: 'last_month',
      periodLabel: `Last Month (${monthKey}: ${startDateKey} to ${endDateKey} IST)`,
      startDateKey,
      endDateKey,
      startUtcMs,
      endUtcMs,
      filename: `Orders_LastMonth_${monthKey}.xlsx`
    };
  }

  // Default: 'yesterday' (or explicit YYYY-MM-DD date)
  const dateKey =
    options?.targetDateIst && /^\d{4}-\d{2}-\d{2}$/.test(options.targetDateIst)
      ? options.targetDateIst
      : yesterdayKey;
  const { startUtcMs, endUtcMs } = getIstDayUtcWindow(dateKey);
  return {
    period: 'yesterday',
    periodLabel: `Yesterday (${dateKey} IST)`,
    startDateKey: dateKey,
    endDateKey: dateKey,
    startUtcMs,
    endUtcMs,
    filename: options?.useCompactDailyFilename ? `Orders_${dateKey}.xlsx` : `Orders_Yesterday_${dateKey}.xlsx`
  };
}

function formatIstDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  return `${ist.toISOString().slice(0, 19).replace('T', ' ')} IST`;
}

/**
 * Generates a consolidated 2-sheet Excel (.xlsx) workbook ('Orders' + 'Summary')
 * for Yesterday, Last Week (rolling 7 days), or Last Month (previous calendar month).
 */
export function generateConsolidatedOrderWorkbook(
  period: ConsolidatedReportPeriod = 'yesterday',
  options?: {
    targetDateIst?: string;
    referenceNow?: Date;
    useCompactDailyFilename?: boolean;
  }
): ConsolidatedOrderWorkbook {
  const win = resolveConsolidatedReportWindow(period, options);
  const allOrders = db.getOrders();
  const invoices = db.getInvoices();

  const periodOrders = allOrders
    .filter((o) => {
      const ts = new Date(o.createdAt).getTime();
      return Number.isFinite(ts) && ts >= win.startUtcMs && ts <= win.endUtcMs;
    })
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  let grossRevenue = 0;
  let totalDiscount = 0;
  let totalTaxableValue = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalIgst = 0;
  let totalTax = 0;

  const orderRows = periodOrders.map((order) => {
    const matchedInv = invoices.find(
      (inv) => inv.orderId === order.id || (order.invoiceNumber && inv.invoiceNumber === order.invoiceNumber)
    );
    const shipCity = order.shippingAddress?.city || order.billingAddress?.city || '';
    const shipState =
      order.shippingAddress?.state || order.billingAddress?.state || matchedInv?.placeOfSupply || '';
    const pincode = order.shippingAddress?.pincode || order.billingAddress?.pincode || '';

    const taxableValue = matchedInv
      ? Number(matchedInv.taxableValue)
      : Math.max(
          0,
          Number(order.subtotal || 0) -
            Number(order.discountAmount || 0) -
            Number(order.loyaltyDiscountAmount || 0)
        );

    const isInterState = matchedInv
      ? matchedInv.isInterState
      : shipState.trim().toLowerCase() !== 'maharashtra';

    const cgst = matchedInv
      ? Number(matchedInv.cgstAmount || 0)
      : isInterState
      ? 0
      : Math.round(Number(order.taxAmount || 0) / 2);

    const sgst = matchedInv
      ? Number(matchedInv.sgstAmount || 0)
      : isInterState
      ? 0
      : Number(order.taxAmount || 0) - Math.round(Number(order.taxAmount || 0) / 2);

    const igst = matchedInv
      ? Number(matchedInv.igstAmount || 0)
      : isInterState
      ? Number(order.taxAmount || 0)
      : 0;

    const itemsSummary = (order.items || [])
      .map((it) => `${it.productName}${it.colorName ? ` [${it.colorName}]` : ''} (${it.variantSku || it.sku}) x${it.quantity}`)
      .join('; ');

    const monogramSpecs =
      (order.items || [])
        .filter((it) => it.customization?.monogramInitials)
        .map((it) => `${it.variantSku || it.sku}: ${it.customization!.monogramInitials} (${it.customization!.foilType})`)
        .join('; ') || 'None';

    grossRevenue += Number(order.totalAmount || 0);
    totalDiscount += Number(order.discountAmount || 0);
    totalTaxableValue += taxableValue;
    totalCgst += cgst;
    totalSgst += sgst;
    totalIgst += igst;
    totalTax += cgst + sgst + igst;

    return {
      'Order Number': order.orderNumber,
      'Order Date/Time (IST)': formatIstDateTime(order.createdAt),
      'Invoice Number': order.invoiceNumber || 'Pending / Exempt',
      'Customer Name': order.customerName,
      Email: order.customerEmail,
      Phone: order.customerPhone || '',
      'Shipping City & State': [shipCity, shipState].filter(Boolean).join(', '),
      Pincode: pincode,
      'Items & SKUs': itemsSummary,
      'Monogram Specs': monogramSpecs,
      'Subtotal (INR)': Number(order.subtotal || 0),
      'Discount (INR)': Number(order.discountAmount || 0),
      'Taxable Value (INR)': taxableValue,
      'CGST (INR)': cgst,
      'SGST (INR)': sgst,
      'IGST (INR)': igst,
      'Total Amount (INR)': Number(order.totalAmount || 0),
      'Payment Gateway': order.paymentGateway,
      'Payment Status': order.paymentStatus,
      'Order Status': order.status,
      'AWB Number': order.awbNumber || 'Pending Allocation'
    };
  });

  const origin = getHostingOriginMetadata();
  const summaryRows = [
    { Metric: 'Report Period', Value: win.periodLabel },
    { Metric: 'Start Date (IST)', Value: win.startDateKey },
    { Metric: 'End Date (IST)', Value: win.endDateKey },
    { Metric: 'Generated At (IST)', Value: formatIstDateTime(new Date().toISOString()) },
    { Metric: 'Hosted Environment', Value: origin.envLabel },
    { Metric: 'Hosted Platform', Value: origin.platformHint },
    { Metric: 'Hosted App URL', Value: origin.appUrl },
    { Metric: 'Server Hostname', Value: origin.serverHostname },
    { Metric: 'Database Mode', Value: origin.storageMode },
    { Metric: 'Total Orders', Value: periodOrders.length },
    { Metric: 'Gross Revenue (INR)', Value: grossRevenue },
    { Metric: 'Total Discounts (INR)', Value: totalDiscount },
    { Metric: 'Total Taxable Value (INR)', Value: totalTaxableValue },
    { Metric: 'Total CGST Collected (INR)', Value: totalCgst },
    { Metric: 'Total SGST Collected (INR)', Value: totalSgst },
    { Metric: 'Total IGST Collected (INR)', Value: totalIgst },
    { Metric: 'Total Tax Collected (INR)', Value: totalTax }
  ];

  const wb = XLSX.utils.book_new();
  const ordersSheet =
    orderRows.length > 0
      ? XLSX.utils.json_to_sheet(orderRows)
      : XLSX.utils.aoa_to_sheet([
          [
            'Order Number',
            'Order Date/Time (IST)',
            'Invoice Number',
            'Customer Name',
            'Email',
            'Phone',
            'Shipping City & State',
            'Pincode',
            'Items & SKUs',
            'Monogram Specs',
            'Subtotal (INR)',
            'Discount (INR)',
            'Taxable Value (INR)',
            'CGST (INR)',
            'SGST (INR)',
            'IGST (INR)',
            'Total Amount (INR)',
            'Payment Gateway',
            'Payment Status',
            'Order Status',
            'AWB Number'
          ]
        ]);

  const summarySheet = XLSX.utils.json_to_sheet(summaryRows);
  XLSX.utils.book_append_sheet(wb, ordersSheet, 'Orders');
  XLSX.utils.book_append_sheet(wb, summarySheet, 'Summary');

  const rawOut = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const buffer = Buffer.isBuffer(rawOut) ? rawOut : Buffer.from(rawOut);

  return {
    period: win.period,
    periodLabel: win.periodLabel,
    dateKey: win.endDateKey,
    startDateKey: win.startDateKey,
    endDateKey: win.endDateKey,
    filename: win.filename,
    buffer,
    orderCount: periodOrders.length,
    grossRevenue,
    totalDiscount,
    totalTaxableValue,
    totalTax,
    orders: periodOrders
  };
}

/**
 * Backwards-compatible helper for yesterday's (or specific IST date's) consolidated order workbook.
 */
export function generateDailyOrderWorkbook(targetDateIst?: string): ConsolidatedOrderWorkbook {
  return generateConsolidatedOrderWorkbook('yesterday', {
    targetDateIst,
    useCompactDailyFilename: true
  });
}

/**
 * Returns deduplicated failure-alert email recipients:
 * Support inbox + all Master Super-Admin emails.
 */
export function getFailureAlertRecipients(): string[] {
  const seen = new Set<string>();
  const recipients: string[] = [];

  const pushIfEmail = (candidate?: string | null) => {
    const clean = String(candidate || '').trim();
    if (!clean || !clean.includes('@')) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      recipients.push(clean);
    }
  };

  pushIfEmail(getSupportOrderEmailRecipient());
  for (const master of MASTER_AUTHORIZED_ACCOUNTS) {
    pushIfEmail(master);
  }
  const cfgMasters = db.getConfig()?.masterSuperAdmins || [];
  for (const master of cfgMasters) {
    pushIfEmail(master);
  }

  return recipients;
}

/**
 * Resets persisted dispatch state for a given IST date (defaults to yesterday).
 * Used primarily by automated tests or explicit administrative resets.
 */
export function resetDailyReportSchedulerBackoff(targetDateIst?: string): void {
  const dateKey =
    targetDateIst && /^\d{4}-\d{2}-\d{2}$/.test(targetDateIst)
      ? targetDateIst
      : getYesterdayIstDateKey();
  db.clearDailyReportDispatch(dateKey);
}

/**
 * Returns current persisted scheduler status for yesterday's IST date.
 */
export function getDailyReportSchedulerStatus(referenceNow?: Date): DailyReportSchedulerStatus {
  const yesterdayIstDate = getYesterdayIstDateKey(referenceNow);
  const lastDispatchedDate = db.getLastDailyReportDate() || null;
  const record = db.getDailyReportDispatch(yesterdayIstDate);

  if (record) {
    return {
      status: record.status,
      attempts: record.attempts,
      consecutiveFailures:
        record.status === 'RETRY_SCHEDULED'
          ? 1
          : record.status === 'FAILED_NOTIFIED'
          ? 2
          : 0,
      nextRetryAt: record.nextRetryAt,
      lastError: record.lastError,
      failureNotifiedAt: record.failureNotifiedAt,
      lastDispatchedDate,
      yesterdayIstDate
    };
  }

  if (lastDispatchedDate === yesterdayIstDate) {
    return {
      status: 'SENT',
      attempts: 1,
      consecutiveFailures: 0,
      nextRetryAt: null,
      lastError: null,
      failureNotifiedAt: null,
      lastDispatchedDate,
      yesterdayIstDate
    };
  }

  return {
    status: 'PENDING',
    attempts: 0,
    consecutiveFailures: 0,
    nextRetryAt: null,
    lastError: null,
    failureNotifiedAt: null,
    lastDispatchedDate,
    yesterdayIstDate
  };
}

async function persistDispatchRecord(record: DailyReportDispatchRecord): Promise<void> {
  db.setDailyReportDispatch(record);
  await mysqlAdapter.updateDailyReportDispatch(record);
}

/**
 * Atomically claims the daily automated report slot across workers (MySQL) and restarts (local disk).
 * Guarantees at most 2 total automated attempts per calendar day:
 *   - Attempt 1 (initial)
 *   - Attempt 2 (only after 30-minute retry delay if Attempt 1 failed)
 */
async function claimAutomatedDailyDispatchSlot(
  dateKey: string,
  nowMs: number
): Promise<{ claimed: boolean; attemptNumber: number; existingStatus: DailyReportDispatchStatus }> {
  // Fast legacy check before touching locks
  if (db.getLastDailyReportDate() === dateKey) {
    const existing = db.getDailyReportDispatch(dateKey);
    if (!existing || existing.status !== 'SENT') {
      await persistDispatchRecord({
        reportDate: dateKey,
        status: 'SENT',
        attempts: Math.max(1, existing?.attempts || 1),
        nextRetryAt: null,
        lastError: null,
        failureNotifiedAt: null,
        updatedAt: new Date(nowMs).toISOString()
      });
    }
    return { claimed: false, attemptNumber: 1, existingStatus: 'SENT' };
  }

  // Cross-worker MySQL atomic claim when connected
  if (mysqlAdapter.isConnected()) {
    const mysqlClaim = await mysqlAdapter.claimDailyReportDispatch(
      dateKey,
      nowMs,
      STALE_IN_PROGRESS_LEASE_MS
    );
    if (mysqlClaim) {
      db.setDailyReportDispatch(mysqlClaim.record);
      return {
        claimed: mysqlClaim.claimed,
        attemptNumber: mysqlClaim.attemptNumber,
        existingStatus: mysqlClaim.record.status
      };
    }
  }

  // Local write-locked disk claim fallback (persisted immediately to store_db.json)
  return db.withWriteLock(async () => {
    const existing = db.getDailyReportDispatch(dateKey);

    if (existing) {
      if (existing.status === 'SENT' || existing.status === 'FAILED_NOTIFIED') {
        return {
          claimed: false,
          attemptNumber: existing.attempts,
          existingStatus: existing.status
        };
      }

      if (existing.status === 'IN_PROGRESS') {
        const updatedMs = new Date(existing.updatedAt).getTime();
        if (Number.isFinite(updatedMs) && nowMs - updatedMs < STALE_IN_PROGRESS_LEASE_MS) {
          return {
            claimed: false,
            attemptNumber: existing.attempts,
            existingStatus: 'IN_PROGRESS'
          };
        }
        // Stale lease expired: never re-claim if max 2 attempts were already exhausted
        if (existing.attempts >= 2) {
          const terminalRecord: DailyReportDispatchRecord = {
            ...existing,
            status: 'FAILED_NOTIFIED',
            nextRetryAt: null,
            lastError:
              existing.lastError ||
              'Automated dispatch exhausted max 2 attempts after stale worker lease; halted to prevent duplicate emails.',
            failureNotifiedAt: existing.failureNotifiedAt || new Date(nowMs).toISOString(),
            updatedAt: new Date(nowMs).toISOString()
          };
          db.setDailyReportDispatch(terminalRecord);
          return {
            claimed: false,
            attemptNumber: existing.attempts,
            existingStatus: 'FAILED_NOTIFIED'
          };
        }
      }

      if (existing.status === 'RETRY_SCHEDULED') {
        if (existing.attempts >= 2) {
          return {
            claimed: false,
            attemptNumber: existing.attempts,
            existingStatus: existing.status
          };
        }
        const retryAtMs = existing.nextRetryAt ? new Date(existing.nextRetryAt).getTime() : 0;
        if (Number.isFinite(retryAtMs) && nowMs < retryAtMs) {
          return {
            claimed: false,
            attemptNumber: existing.attempts,
            existingStatus: 'RETRY_SCHEDULED'
          };
        }
      }

      // Hard ceiling across all statuses: never allow more than 2 total attempts per day
      if (existing.attempts >= 2) {
        return {
          claimed: false,
          attemptNumber: existing.attempts,
          existingStatus: existing.status
        };
      }
    }

    const nextAttempt = (existing?.attempts || 0) + 1;
    const inProgressRecord: DailyReportDispatchRecord = {
      reportDate: dateKey,
      status: 'IN_PROGRESS',
      attempts: nextAttempt,
      nextRetryAt: null,
      lastError: existing?.lastError || null,
      failureNotifiedAt: existing?.failureNotifiedAt || null,
      updatedAt: new Date(nowMs).toISOString()
    };
    db.setDailyReportDispatch(inProgressRecord);
    return {
      claimed: true,
      attemptNumber: nextAttempt,
      existingStatus: 'IN_PROGRESS'
    };
  });
}

/**
 * Sends a lightweight failure notification email (no heavy attachment) to Support + Master Super-Admins
 * after both Attempt 1 and the 30-minute retry fail, directing admins to download the report from the web app.
 */
async function sendDailyReportFailureAlertEmail(params: {
  dateKey: string;
  filename: string;
  failureReason: string;
  actorEmail?: string;
}): Promise<{ recipients: string[]; attempted: boolean; delivered: boolean }> {
  const recipients = getFailureAlertRecipients();
  if (recipients.length === 0) {
    return { recipients: [], attempted: false, delivered: false };
  }

  const origin = getHostingOriginMetadata();
  const appUrl = origin.adminLinkUrl;

  const subject = `[${origin.envLabel} · ${origin.hostLabel}] [Action Required] Daily Consolidated Order Report Failed (${params.dateKey} IST) — Download in Admin Console`;

  const text = [
    `Bharatvarsh Leathercrafts LLP — Automated Daily Report Delivery Alert`,
    '',
    `The automated daily consolidated order email for ${params.dateKey} IST (${params.filename}) failed on both the initial dispatch and the 30-minute retry.`,
    `No further automated emails will be attempted today to prevent duplicate dispatches.`,
    '',
    `Error Details: ${params.failureReason}`,
    '',
    `Hosted Application Origin:`,
    `- Environment: ${origin.envLabel} (NODE_ENV=${origin.nodeEnv})`,
    `- Platform: ${origin.platformHint}`,
    `- Hosted App URL: ${origin.appUrl}`,
    `- Host Domain: ${origin.hostLabel}`,
    `- Server Hostname: ${origin.serverHostname}`,
    `- Database Mode: ${origin.storageMode}`,
    '',
    `How to Download Your Report Now:`,
    `1. Sign in to the web app as a Store Manager or Master Super-Admin: ${appUrl}`,
    `2. Open Admin Console -> Consolidated Order Reports (.xlsx).`,
    `3. Download Yesterday's, Last Week's (Rolling 7 Days), or Last Month's consolidated Excel report directly.`
  ].join('\n');

  const html = `
  <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#FAF7F2;padding:24px;color:#16120E;">
    <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #D8CFC2;padding:24px;border-radius:8px;">
      <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#991B1B;font-weight:700;">Bharatvarsh Leathercrafts LLP · Delivery Failure Alert</div>
      <h2 style="font-family:Georgia,serif;font-size:20px;margin:8px 0;color:#16120E;">Daily Order Report Email Failed (${escapeHtml(params.dateKey)} IST)</h2>
      <p style="font-size:13px;color:#3D3228;line-height:1.6;">
        Automated delivery of <strong>${escapeHtml(params.filename)}</strong> failed on both the initial post-midnight attempt and the 30-minute retry. No additional automated emails will be sent for <strong>${escapeHtml(params.dateKey)}</strong>.
      </p>
      <div style="background:#FEF2F2;border:1px solid #FECACA;padding:12px 14px;border-radius:6px;font-size:12px;color:#7F1D1D;font-family:monospace;margin:14px 0;">
        <strong>Failure Reason:</strong> ${escapeHtml(params.failureReason)}
      </div>
      <div style="background:#F5F1EA;border:1px solid #DDD3C3;padding:12px 14px;border-radius:6px;font-size:12px;color:#3D3228;line-height:1.7;margin:14px 0;">
        <div style="font-weight:700;text-transform:uppercase;letter-spacing:0.08em;font-size:11px;color:#6E5A46;margin-bottom:4px;">Hosted Application Origin</div>
        <div><strong>Environment:</strong> ${escapeHtml(origin.envLabel)} (NODE_ENV=${escapeHtml(origin.nodeEnv)})</div>
        <div><strong>Platform:</strong> ${escapeHtml(origin.platformHint)}</div>
        <div><strong>Hosted App URL:</strong> ${escapeHtml(origin.appUrl)}</div>
        <div><strong>Server Hostname:</strong> ${escapeHtml(origin.serverHostname)}</div>
        <div><strong>Database Mode:</strong> ${escapeHtml(origin.storageMode)}</div>
      </div>
      <div style="background:#FAF7F2;border:1px solid #E5DDD0;padding:14px;border-radius:6px;font-size:13px;line-height:1.6;">
        <strong>Download Directly from the Web App:</strong><br/>
        Open <strong>Admin Console &rarr; Consolidated Order Reports (.xlsx)</strong> to download:
        <ul style="margin:8px 0 0 18px;padding:0;">
          <li>Yesterday&apos;s Consolidated Report (.xlsx)</li>
          <li>Last Week Consolidated Report — Rolling 7 Days (.xlsx)</li>
          <li>Last Month Consolidated Report — Previous Calendar Month (.xlsx)</li>
        </ul>
      </div>
      <p style="margin-top:16px;">
        <a href="${escapeHtml(appUrl)}" style="display:inline-block;padding:10px 18px;background:#16120E;color:#FAF7F2;text-decoration:none;border-radius:6px;font-size:12px;font-weight:600;">
          Open Admin Console
        </a>
      </p>
    </div>
  </div>`;

  let deliveredAny = false;
  for (const to of recipients) {
    try {
      const res = await sendEmail({ to, subject, text, html });
      if (!res.smtpConfigured || res.mode === 'LIVE') {
        deliveredAny = true;
      }
    } catch {
      // Failure alert email must never throw or re-trigger retries
    }
  }

  db.logAudit(
    params.actorEmail || 'daily_report_scheduler',
    'DAILY_ORDER_REPORT_FAILURE_ALERT',
    'STORE_MANAGEMENT',
    `Sent failure notification alert for ${params.filename} to ${recipients.join(', ')} after 30-minute retry failed (${params.failureReason}) [Host: ${origin.envLabel}/${origin.hostLabel} (${origin.serverHostname})]. Admin can download Yesterday / Last Week / Last Month reports from Admin Console.`
  );

  return { recipients, attempted: true, delivered: deliveredAny };
}

export async function sendDailyOrdersReport(options?: {
  force?: boolean;
  targetDateIst?: string;
  actorEmail?: string;
  nowMs?: number;
}): Promise<{
  success: boolean;
  skipped: boolean;
  dateKey: string;
  filename: string;
  orderCount: number;
  grossRevenue: number;
  totalTax: number;
  deliveryMode: 'LIVE' | 'SANDBOX_FALLBACK';
  smtpConfigured: boolean;
  transportUsed?: string;
  messageId?: string;
  fallbackReason?: string;
  dispatchStatus?: DailyReportDispatchStatus;
  retryScheduledAt?: string | null;
  failureAlertSent?: boolean;
}> {
  const nowMs = typeof options?.nowMs === 'number' ? options.nowMs : Date.now();
  const targetDateKey =
    options?.targetDateIst && /^\d{4}-\d{2}-\d{2}$/.test(options.targetDateIst)
      ? options.targetDateIst
      : getYesterdayIstDateKey(new Date(nowMs));

  let attemptNumber = 1;

  if (!options?.force) {
    const claim = await claimAutomatedDailyDispatchSlot(targetDateKey, nowMs);
    if (!claim.claimed) {
      const existing = db.getDailyReportDispatch(targetDateKey);
      return {
        success: claim.existingStatus === 'SENT',
        skipped: true,
        dateKey: targetDateKey,
        filename: `Orders_${targetDateKey}.xlsx`,
        orderCount: 0,
        grossRevenue: 0,
        totalTax: 0,
        deliveryMode: 'SANDBOX_FALLBACK',
        smtpConfigured: false,
        dispatchStatus: claim.existingStatus,
        retryScheduledAt: existing?.nextRetryAt || null,
        fallbackReason:
          claim.existingStatus === 'SENT'
            ? `Report for ${targetDateKey} already dispatched today`
            : claim.existingStatus === 'FAILED_NOTIFIED'
            ? `Report for ${targetDateKey} failed after 30-minute retry; failure alert already sent`
            : claim.existingStatus === 'RETRY_SCHEDULED'
            ? `Single 30-minute retry scheduled for ${existing?.nextRetryAt || 'later'}`
            : `Dispatch for ${targetDateKey} is already in progress`
      };
    }
    attemptNumber = claim.attemptNumber;
  }

  const report = generateDailyOrderWorkbook(targetDateKey);
  const recipient = getSupportOrderEmailRecipient();
  const origin = getHostingOriginMetadata();
  const triggerLabel = options?.force ? 'Manual Admin Dispatch' : 'Automated Daily Scheduler';
  const formattedGross = Math.round(report.grossRevenue).toLocaleString('en-IN');
  const formattedTax = Math.round(report.totalTax).toLocaleString('en-IN');
  const subject = `[${origin.envLabel} · ${origin.hostLabel}] Daily Consolidated Order Summary (${report.dateKey}) — ${report.orderCount} Orders | ₹${formattedGross}`;

  const envBadgeColors =
    origin.envLabel === 'PRODUCTION'
      ? { bg: '#ECFDF5', border: '#A7F3D0', text: '#065F46' }
      : origin.envLabel === 'PREVIEW'
      ? { bg: '#FFFBEB', border: '#FDE68A', text: '#92400E' }
      : { bg: '#EFF6FF', border: '#BFDBFE', text: '#1E40AF' };

  const text = [
    `Bharatvarsh Leathercrafts LLP — Daily Consolidated Order Summary (${report.dateKey} IST)`,
    `Total Orders: ${report.orderCount}`,
    `Gross Revenue: ₹${formattedGross}`,
    `Total Tax Collected: ₹${formattedTax}`,
    '',
    `Hosted Application Origin:`,
    `- Environment: ${origin.envLabel} (NODE_ENV=${origin.nodeEnv})`,
    `- Platform: ${origin.platformHint}`,
    `- Hosted App URL: ${origin.appUrl}`,
    `- Host Domain: ${origin.hostLabel}`,
    `- Server Hostname: ${origin.serverHostname}`,
    `- Database Mode: ${origin.storageMode}`,
    `- Dispatch Trigger: ${triggerLabel} (Attempt #${attemptNumber})`,
    '',
    `Attached workbook: ${report.filename} (Sheets: Orders, Summary)`
  ].join('\n');

  const html = `
  <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#FAF7F2;padding:24px;color:#16120E;">
    <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #D8CFC2;padding:24px;border-radius:8px;">
      <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#8B4513;font-weight:700;">Bharatvarsh Leathercrafts LLP · Automated Ledger</div>
      <h2 style="font-family:Georgia,serif;font-size:20px;margin:8px 0;">Daily Consolidated Order Summary (${escapeHtml(report.dateKey)} IST)</h2>
      <div style="background:#FAF7F2;border:1px solid #E5DDD0;padding:14px;border-radius:6px;font-size:13px;line-height:1.8;font-family:monospace;">
        <div><strong>Total Orders:</strong> ${report.orderCount}</div>
        <div><strong>Gross Revenue:</strong> &#8377;${escapeHtml(formattedGross)}</div>
        <div><strong>Total Tax Collected:</strong> &#8377;${escapeHtml(formattedTax)}</div>
      </div>
      <div style="margin-top:14px;background:${envBadgeColors.bg};border:1px solid ${envBadgeColors.border};padding:12px 14px;border-radius:6px;font-size:12px;line-height:1.7;color:#1F2937;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:${envBadgeColors.text};margin-bottom:4px;">
          Hosted Application Origin · ${escapeHtml(origin.envLabel)}
        </div>
        <div><strong>Platform:</strong> ${escapeHtml(origin.platformHint)}</div>
        <div><strong>Hosted App URL:</strong> ${escapeHtml(origin.appUrl)}</div>
        <div><strong>Host Domain:</strong> ${escapeHtml(origin.hostLabel)}</div>
        <div><strong>Server Hostname:</strong> ${escapeHtml(origin.serverHostname)}</div>
        <div><strong>Database Mode:</strong> ${escapeHtml(origin.storageMode)} &nbsp;|&nbsp; <strong>NODE_ENV:</strong> ${escapeHtml(origin.nodeEnv)}</div>
        <div><strong>Dispatch Trigger:</strong> ${escapeHtml(triggerLabel)} (Attempt #${attemptNumber})</div>
      </div>
      <p style="font-size:12px;color:#5C4D3E;margin-top:14px;">
        Full itemized order &amp; GST breakdown workbook is attached as <strong>${escapeHtml(report.filename)}</strong>.
      </p>
    </div>
  </div>`;

  let delivery: Awaited<ReturnType<typeof sendEmail>>;
  try {
    delivery = await sendEmail({
      to: recipient,
      subject,
      text,
      html,
      attachments: [
        {
          filename: report.filename,
          content: report.buffer,
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        }
      ]
    });
  } catch (err: any) {
    delivery = {
      mode: 'SANDBOX_FALLBACK',
      channel: 'EMAIL',
      messageId: '',
      smtpConfigured: true,
      fallbackReason: err?.message || 'Unexpected SMTP error during dispatch'
    };
  }

  const liveDispatchFailed = delivery.smtpConfigured && delivery.mode !== 'LIVE';
  const completedIso = new Date(nowMs).toISOString();

  if (!liveDispatchFailed) {
    const sentRecord: DailyReportDispatchRecord = {
      reportDate: report.dateKey,
      status: 'SENT',
      attempts: attemptNumber,
      nextRetryAt: null,
      lastError: null,
      failureNotifiedAt: null,
      updatedAt: completedIso
    };

    // 1. Immediately finalize SENT in MySQL dispatch table BEFORE full-state sync
    //    so a transient snapshot error can never leave bvl_daily_report_dispatch stuck IN_PROGRESS.
    await mysqlAdapter.updateDailyReportDispatch(sentRecord);

    // 2. Persist SENT to local memory/disk immediately
    if (!options?.targetDateIst || options.targetDateIst === getYesterdayIstDateKey(new Date(nowMs))) {
      db.setLastDailyReportDate(report.dateKey);
    }
    db.setDailyReportDispatch(sentRecord);

    // 3. Record audit log (non-fatal if secondary full-state MySQL sync has a transient error)
    try {
      db.logAudit(
        options?.actorEmail || 'daily_report_scheduler',
        'DAILY_ORDER_REPORT_SENT',
        'STORE_MANAGEMENT',
        `Dispatched ${report.filename} to ${recipient} (${report.orderCount} orders, ₹${formattedGross}, Attempt #${attemptNumber}, Mode: ${delivery.mode}${
          delivery.transportUsed ? `, Transport: ${delivery.transportUsed}` : ''
        }, Host: ${origin.envLabel}/${origin.hostLabel} [${origin.serverHostname}])`
      );
    } catch (auditErr: any) {
      console.warn('[DailyOrderReport] Post-send audit log warning (report already marked SENT):', auditErr?.message || auditErr);
    }

    return {
      success: true,
      skipped: false,
      dateKey: report.dateKey,
      filename: report.filename,
      orderCount: report.orderCount,
      grossRevenue: report.grossRevenue,
      totalTax: report.totalTax,
      deliveryMode: delivery.mode,
      smtpConfigured: delivery.smtpConfigured,
      transportUsed: delivery.transportUsed,
      messageId: delivery.messageId,
      fallbackReason: delivery.fallbackReason,
      dispatchStatus: 'SENT',
      retryScheduledAt: null,
      failureAlertSent: false
    };
  }

  // Delivery failed
  const failureReason = delivery.fallbackReason || 'SMTP transport error';

  // Manual forced send: report the error directly without corrupting automated schedule
  if (options?.force) {
    db.logAudit(
      options?.actorEmail || 'master_admin',
      'DAILY_ORDER_REPORT_ERROR',
      'STORE_MANAGEMENT',
      `Manual dispatch of ${report.filename} to ${recipient} failed: ${failureReason}`
    );
    return {
      success: false,
      skipped: false,
      dateKey: report.dateKey,
      filename: report.filename,
      orderCount: report.orderCount,
      grossRevenue: report.grossRevenue,
      totalTax: report.totalTax,
      deliveryMode: delivery.mode,
      smtpConfigured: delivery.smtpConfigured,
      transportUsed: delivery.transportUsed,
      messageId: delivery.messageId,
      fallbackReason: failureReason,
      dispatchStatus: db.getDailyReportDispatch(report.dateKey)?.status || 'PENDING',
      retryScheduledAt: db.getDailyReportDispatch(report.dateKey)?.nextRetryAt || null,
      failureAlertSent: false
    };
  }

  // Automated Attempt 1 failed -> schedule exactly ONE retry after 30 minutes
  if (attemptNumber < 2) {
    const retryAtIso = new Date(nowMs + DAILY_REPORT_RETRY_DELAY_MS).toISOString();
    const retryRecord: DailyReportDispatchRecord = {
      reportDate: report.dateKey,
      status: 'RETRY_SCHEDULED',
      attempts: 1,
      nextRetryAt: retryAtIso,
      lastError: failureReason,
      failureNotifiedAt: null,
      updatedAt: completedIso
    };
    await persistDispatchRecord(retryRecord);

    db.logAudit(
      options?.actorEmail || 'daily_report_scheduler',
      'DAILY_ORDER_REPORT_ERROR',
      'STORE_MANAGEMENT',
      `Initial dispatch of ${report.filename} to ${recipient} failed: ${failureReason}. Scheduled single retry in 30 minutes (${formatIstDateTime(
        retryAtIso
      )}).`
    );

    return {
      success: false,
      skipped: false,
      dateKey: report.dateKey,
      filename: report.filename,
      orderCount: report.orderCount,
      grossRevenue: report.grossRevenue,
      totalTax: report.totalTax,
      deliveryMode: delivery.mode,
      smtpConfigured: delivery.smtpConfigured,
      transportUsed: delivery.transportUsed,
      messageId: delivery.messageId,
      fallbackReason: failureReason,
      dispatchStatus: 'RETRY_SCHEDULED',
      retryScheduledAt: retryAtIso,
      failureAlertSent: false
    };
  }

  // Automated Attempt 2 (the 30-minute retry) ALSO failed -> mark terminal FAILED_NOTIFIED & alert admins
  const terminalRecord: DailyReportDispatchRecord = {
    reportDate: report.dateKey,
    status: 'FAILED_NOTIFIED',
    attempts: 2,
    nextRetryAt: null,
    lastError: failureReason,
    failureNotifiedAt: completedIso,
    updatedAt: completedIso
  };
  await persistDispatchRecord(terminalRecord);

  db.logAudit(
    options?.actorEmail || 'daily_report_scheduler',
    'DAILY_ORDER_REPORT_ERROR',
    'STORE_MANAGEMENT',
    `30-minute retry of ${report.filename} to ${recipient} failed: ${failureReason}. Automated delivery halted for ${report.dateKey}; sending admin failure alert email.`
  );

  const alertResult = await sendDailyReportFailureAlertEmail({
    dateKey: report.dateKey,
    filename: report.filename,
    failureReason,
    actorEmail: options?.actorEmail
  });

  return {
    success: false,
    skipped: false,
    dateKey: report.dateKey,
    filename: report.filename,
    orderCount: report.orderCount,
    grossRevenue: report.grossRevenue,
    totalTax: report.totalTax,
    deliveryMode: delivery.mode,
    smtpConfigured: delivery.smtpConfigured,
    transportUsed: delivery.transportUsed,
    messageId: delivery.messageId,
    fallbackReason: failureReason,
    dispatchStatus: 'FAILED_NOTIFIED',
    retryScheduledAt: null,
    failureAlertSent: alertResult.attempted
  };
}

export async function runScheduledDailyOrderReportIfDue(nowMs: number = Date.now()): Promise<void> {
  if (reportInFlight) return;
  const yesterdayKey = getYesterdayIstDateKey(new Date(nowMs));

  // Quick pre-check against local persisted state to avoid unnecessary lock churn
  if (db.getLastDailyReportDate() === yesterdayKey) return;
  const existing = db.getDailyReportDispatch(yesterdayKey);
  if (existing) {
    if (existing.status === 'SENT' || existing.status === 'FAILED_NOTIFIED') return;
    if (existing.status === 'RETRY_SCHEDULED') {
      const retryAtMs = existing.nextRetryAt ? new Date(existing.nextRetryAt).getTime() : 0;
      if (existing.attempts >= 2 || (Number.isFinite(retryAtMs) && nowMs < retryAtMs)) {
        return;
      }
    }
  }

  reportInFlight = true;
  try {
    const result = await sendDailyOrdersReport({
      force: false,
      targetDateIst: yesterdayKey,
      nowMs
    });
    if (!result.skipped) {
      if (result.success) {
        console.log(
          `[DailyOrderReport] Dispatched ${result.filename} (${result.orderCount} orders, mode: ${result.deliveryMode}${
            result.transportUsed ? `, via ${result.transportUsed}` : ''
          })`
        );
      } else if (result.dispatchStatus === 'RETRY_SCHEDULED') {
        console.warn(
          `[DailyOrderReport] Attempt 1 failed for ${result.filename} (${result.fallbackReason}). Single retry scheduled in 30 minutes at ${result.retryScheduledAt}.`
        );
      } else if (result.dispatchStatus === 'FAILED_NOTIFIED') {
        console.error(
          `[DailyOrderReport] 30-minute retry failed for ${result.filename} (${result.fallbackReason}). Failure alert sent to Support + Master Super-Admins; automated delivery stopped for ${result.dateKey}.`
        );
      }
    }
  } catch (err: any) {
    console.error('[DailyOrderReport] Scheduled report failed:', err?.message || err);
  } finally {
    reportInFlight = false;
  }
}

export function startDailyOrderReportScheduler(intervalMs: number = 60000): void {
  if (reportTimer) return;
  const gate = shouldAutoStartDailyReportScheduler();
  if (!gate.allowed) {
    console.log(
      `[DailyOrderReport] Auto-scheduler paused: ${gate.reason}. Manual Admin Console dispatch remains available.`
    );
    return;
  }
  // Run initial check shortly after boot so restarts past 12:00 AM IST catch up safely
  // (strictly gated by persistent once-per-day ledger + 30-minute retry window)
  initialBootTimer = setTimeout(() => {
    runScheduledDailyOrderReportIfDue().catch(() => {});
  }, 5000);
  reportTimer = setInterval(() => {
    runScheduledDailyOrderReportIfDue().catch(() => {});
  }, intervalMs);
  console.log(
    `[DailyOrderReport] Scheduler active on ${gate.origin.envLabel} (${gate.origin.hostLabel} / ${gate.origin.serverHostname}) — strict 1/day limit, single 30m retry on failure, check every ${intervalMs / 1000}s`
  );
}

export function stopDailyOrderReportScheduler(): void {
  if (initialBootTimer) {
    clearTimeout(initialBootTimer);
    initialBootTimer = null;
  }
  if (reportTimer) {
    clearInterval(reportTimer);
    reportTimer = null;
  }
}
