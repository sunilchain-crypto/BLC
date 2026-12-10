/**
 * Monthly GSTR-1 & Tally-Ready GST Accounting Export Engine
 * Generates multi-sheet Excel (.xlsx) workbooks and CSV registers covering:
 * - GSTR-1 Summary (Net Outward Tax Liability after Credit Notes)
 * - B2B Invoices (Table 4A — Registered Buyers with GSTIN)
 * - B2C Invoices (B2CS / B2CL Unregistered Buyers)
 * - B2CS State & Rate Summary (Table 7)
 * - Credit Notes (Table 9B — CDNR B2B & CDNUR B2C)
 * - HSN-Wise Summary of Outward Supplies (Table 12)
 * - Tally Prime / Zoho Books Flat Sales & Credit Note Voucher Register
 */

import * as XLSX from 'xlsx';
import { db } from './db.ts';
import { GSTCreditNote, GSTInvoice, Order } from '../types/index.ts';
import { formatGstPlaceOfSupply, getGstStateCode } from '../lib/indianValidation.ts';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const B2CL_THRESHOLD_INR = 250000;
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface Gstr1PeriodSummary {
  period: string;
  periodLabel: string;
  supplierLegalName: string;
  supplierGstin: string;
  supplierState: string;
  b2bCount: number;
  b2bTaxable: number;
  b2bTax: number;
  b2bTotal: number;
  b2cCount: number;
  b2clCount: number;
  b2cTaxable: number;
  b2cTax: number;
  b2cTotal: number;
  cancelledInvoiceCount: number;
  creditNoteCount: number;
  cdnrCount: number;
  cdnurCount: number;
  creditNoteTaxable: number;
  creditNoteCgst: number;
  creditNoteSgst: number;
  creditNoteIgst: number;
  creditNoteTotal: number;
  grossTaxable: number;
  grossCgst: number;
  grossSgst: number;
  grossIgst: number;
  grossTotal: number;
  netTaxable: number;
  netCgst: number;
  netSgst: number;
  netIgst: number;
  netTax: number;
  netTotal: number;
  hsnCount: number;
  availableMonths: string[];
}

export function getIstYearMonth(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  const ms = Number.isNaN(d.getTime()) ? Date.now() : d.getTime();
  const ist = new Date(ms + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function formatGstr1Date(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mmm = MONTH_ABBR[ist.getUTCMonth()] || 'Jan';
  const yyyy = ist.getUTCFullYear();
  return `${dd}-${mmm}-${yyyy}`;
}

export function normalizeGstr1Period(raw?: string): string {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return getIstYearMonth();
  if (clean === 'all') return 'all';
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(clean)) return clean;
  throw new Error('Invalid GSTR-1 month format. Expected YYYY-MM (e.g. 2026-12) or "all".');
}

function formatPeriodLabel(period: string): string {
  if (period === 'all') return 'All Periods (Cumulative)';
  const [yr, mo] = period.split('-');
  const idx = parseInt(mo, 10) - 1;
  return `${MONTH_ABBR[idx] || mo} ${yr}`;
}

function getHsnDescription(hsnCode: string): string {
  const clean = String(hsnCode || '').trim();
  if (clean.startsWith('4202')) {
    return 'Leather Bags, Wallets, Briefcases, Backpacks & Travel Goods';
  }
  if (clean.startsWith('4203')) {
    return 'Leather Belts, Apparel & Personal Accessories';
  }
  if (clean.startsWith('4205')) {
    return 'Other Articles of Leather or Composition Leather';
  }
  return `Handcrafted Leathercraft Articles (HSN ${clean || '4202'})`;
}

function deriveEffectiveGstRate(
  taxable: number,
  tax: number,
  order: Order | undefined,
  fallbackRatePercent: number
): number {
  const itemRates = (order?.items || [])
    .map((it) => (typeof it.gstRate === 'number' && Number.isFinite(it.gstRate) ? Number((it.gstRate * 100).toFixed(2)) : null))
    .filter((v): v is number => v !== null);
  const uniqueRates = Array.from(new Set(itemRates));
  if (uniqueRates.length === 1) return uniqueRates[0];
  if (taxable > 0 && tax >= 0) {
    const computed = (tax / taxable) * 100;
    const standardSlabs = [0, 5, 12, 18, 28];
    const nearest = standardSlabs.find((s) => Math.abs(s - computed) <= 0.6);
    if (nearest !== undefined) return nearest;
    return Number(computed.toFixed(2));
  }
  return fallbackRatePercent;
}

function autoSizeWorksheet(ws: XLSX.WorkSheet, rows: Record<string, any>[], minWidth = 12, maxWidth = 42) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  ws['!cols'] = headers.map((h) => {
    let maxLen = h.length;
    for (const r of rows) {
      const len = String(r[h] ?? '').length;
      if (len > maxLen) maxLen = len;
    }
    return { wch: Math.min(maxWidth, Math.max(minWidth, maxLen + 3)) };
  });
}

function escapeCsvCell(val: any): string {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

interface Gstr1Dataset {
  summary: Gstr1PeriodSummary;
  b2bRows: Record<string, any>[];
  b2cRows: Record<string, any>[];
  b2csSummaryRows: Record<string, any>[];
  creditNoteRows: Record<string, any>[];
  hsnRows: Record<string, any>[];
  tallyRows: Record<string, any>[];
}

function buildGstr1Dataset(rawPeriod?: string): Gstr1Dataset {
  const period = normalizeGstr1Period(rawPeriod);
  const cfg = db.getConfig();
  const fallbackGstRate = typeof cfg.gstRatePercent === 'number' ? cfg.gstRatePercent : 18;
  const supplierGstin = cfg.supplierGstin || '27AABCB1234F1Z8';

  const allOrders = db.getOrders();
  const allInvoices = db.getInvoices();
  const allCreditNotes = db.getCreditNotes();

  const orderById = new Map<string, Order>();
  for (const o of allOrders) {
    if (o?.id) orderById.set(o.id, o);
  }
  const invoiceByOrderId = new Map<string, GSTInvoice>();
  const invoiceByNumber = new Map<string, GSTInvoice>();
  for (const inv of allInvoices) {
    if (inv?.orderId) invoiceByOrderId.set(inv.orderId, inv);
    if (inv?.invoiceNumber) invoiceByNumber.set(inv.invoiceNumber, inv);
  }

  // Collect all distinct IST months across invoices & credit notes for quick dropdown filtering
  const monthSet = new Set<string>([getIstYearMonth()]);
  for (const inv of allInvoices) {
    if (inv.invoiceDate) monthSet.add(getIstYearMonth(inv.invoiceDate));
  }
  for (const cn of allCreditNotes) {
    if (cn.issuedAt) monthSet.add(getIstYearMonth(cn.issuedAt));
  }
  const availableMonths = Array.from(monthSet).sort((a, b) => b.localeCompare(a));

  const periodInvoices = allInvoices
    .filter((inv) => period === 'all' || getIstYearMonth(inv.invoiceDate) === period)
    .sort((a, b) => new Date(a.invoiceDate).getTime() - new Date(b.invoiceDate).getTime());

  const periodCreditNotes = allCreditNotes
    .filter((cn) => period === 'all' || getIstYearMonth(cn.issuedAt) === period)
    .sort((a, b) => new Date(a.issuedAt).getTime() - new Date(b.issuedAt).getTime());

  const b2bRows: Record<string, any>[] = [];
  const b2cRows: Record<string, any>[] = [];
  const creditNoteRows: Record<string, any>[] = [];
  const tallyRows: Record<string, any>[] = [];

  const b2csMap = new Map<
    string,
    { pos: string; rate: number; taxable: number; igst: number; cgst: number; sgst: number }
  >();

  const hsnMap = new Map<
    string,
    {
      hsnCode: string;
      gstRate: number;
      qty: number;
      grossTaxable: number;
      cnTaxable: number;
      netIgst: number;
      netCgst: number;
      netSgst: number;
    }
  >();

  const getHsnBucket = (hsnCode: string, gstRate: number) => {
    const key = `${hsnCode}__${gstRate}`;
    let bucket = hsnMap.get(key);
    if (!bucket) {
      bucket = {
        hsnCode,
        gstRate,
        qty: 0,
        grossTaxable: 0,
        cnTaxable: 0,
        netIgst: 0,
        netCgst: 0,
        netSgst: 0
      };
      hsnMap.set(key, bucket);
    }
    return bucket;
  };

  let b2bCount = 0;
  let b2bTaxable = 0;
  let b2bTax = 0;
  let b2bTotal = 0;
  let b2cCount = 0;
  let b2clCount = 0;
  let b2cTaxable = 0;
  let b2cTax = 0;
  let b2cTotal = 0;
  let cancelledInvoiceCount = 0;
  let grossTaxable = 0;
  let grossCgst = 0;
  let grossSgst = 0;
  let grossIgst = 0;
  let grossTotal = 0;

  for (const inv of periodInvoices) {
    if (inv.status === 'CANCELLED') {
      cancelledInvoiceCount += 1;
      continue;
    }
    const order = orderById.get(inv.orderId);
    const buyerGstin = String(inv.customerGstin || order?.buyerGstin || '').trim().toUpperCase();
    const buyerCompany = String(inv.buyerCompanyName || order?.buyerCompanyName || '').trim();
    const receiverName = buyerCompany || order?.customerName || inv.customerName || 'Retail Patron';
    const posFormatted = formatGstPlaceOfSupply(inv.placeOfSupply || order?.shippingAddress?.state);
    const invTax = Number(inv.cgstAmount || 0) + Number(inv.sgstAmount || 0) + Number(inv.igstAmount || 0);
    const effRate = deriveEffectiveGstRate(inv.taxableValue, invTax, order, fallbackGstRate);
    const hsnList = Array.from(
      new Set((order?.items || []).map((it) => String(it.hsnCode || '4202').trim()))
    );
    const primaryHsn = hsnList.length > 0 ? hsnList.join(', ') : '4202';

    grossTaxable += Number(inv.taxableValue || 0);
    grossCgst += Number(inv.cgstAmount || 0);
    grossSgst += Number(inv.sgstAmount || 0);
    grossIgst += Number(inv.igstAmount || 0);
    grossTotal += Number(inv.totalInvoiceAmount || 0);

    if (buyerGstin) {
      b2bCount += 1;
      b2bTaxable += Number(inv.taxableValue || 0);
      b2bTax += invTax;
      b2bTotal += Number(inv.totalInvoiceAmount || 0);

      b2bRows.push({
        'GSTIN/UIN of Recipient': buyerGstin,
        'Receiver Name': receiverName,
        'Invoice Number': inv.invoiceNumber,
        'Invoice Date': formatGstr1Date(inv.invoiceDate),
        'Invoice Value (INR)': Number(inv.totalInvoiceAmount || 0),
        'Place Of Supply': posFormatted,
        'Reverse Charge': 'N',
        'Invoice Type': 'Regular B2B',
        'Rate (%)': effRate,
        'Taxable Value (INR)': Number(inv.taxableValue || 0),
        'Integrated Tax (IGST)': Number(inv.igstAmount || 0),
        'Central Tax (CGST)': Number(inv.cgstAmount || 0),
        'State/UT Tax (SGST)': Number(inv.sgstAmount || 0),
        'Cess (INR)': 0,
        'Order Number': order?.orderNumber || inv.orderId,
        Status: inv.status
      });
    } else {
      const isB2cl = Boolean(inv.isInterState && Number(inv.totalInvoiceAmount || 0) > B2CL_THRESHOLD_INR);
      b2cCount += 1;
      if (isB2cl) b2clCount += 1;
      b2cTaxable += Number(inv.taxableValue || 0);
      b2cTax += invTax;
      b2cTotal += Number(inv.totalInvoiceAmount || 0);

      b2cRows.push({
        'Invoice Number': inv.invoiceNumber,
        'Invoice Date': formatGstr1Date(inv.invoiceDate),
        'Customer Name': receiverName,
        'Supply Type': isB2cl ? 'B2CL' : 'B2CS',
        'Place Of Supply': posFormatted,
        'Tax Regime': inv.isInterState ? 'Inter-State' : 'Intra-State',
        'Rate (%)': effRate,
        'Taxable Value (INR)': Number(inv.taxableValue || 0),
        'Integrated Tax (IGST)': Number(inv.igstAmount || 0),
        'Central Tax (CGST)': Number(inv.cgstAmount || 0),
        'State/UT Tax (SGST)': Number(inv.sgstAmount || 0),
        'Total Invoice Value (INR)': Number(inv.totalInvoiceAmount || 0),
        'Order Number': order?.orderNumber || inv.orderId,
        Status: inv.status
      });

      if (!isB2cl) {
        const b2csKey = `${posFormatted}__${effRate}`;
        const existing = b2csMap.get(b2csKey) || {
          pos: posFormatted,
          rate: effRate,
          taxable: 0,
          igst: 0,
          cgst: 0,
          sgst: 0
        };
        existing.taxable += Number(inv.taxableValue || 0);
        existing.igst += Number(inv.igstAmount || 0);
        existing.cgst += Number(inv.cgstAmount || 0);
        existing.sgst += Number(inv.sgstAmount || 0);
        b2csMap.set(b2csKey, existing);
      }
    }

    // HSN Rollup (line-level allocation reconciled to invoice totals)
    const items = order?.items || [];
    if (items.length === 0) {
      const bucket = getHsnBucket('4202', effRate);
      bucket.qty += 1;
      bucket.grossTaxable += Number(inv.taxableValue || 0);
      bucket.netIgst += Number(inv.igstAmount || 0);
      bucket.netCgst += Number(inv.cgstAmount || 0);
      bucket.netSgst += Number(inv.sgstAmount || 0);
    } else {
      let remTaxable = Number(inv.taxableValue || 0);
      let remIgst = Number(inv.igstAmount || 0);
      let remCgst = Number(inv.cgstAmount || 0);
      let remSgst = Number(inv.sgstAmount || 0);
      const rawLineMetrics = items.map((it) => {
        const lineTax = Math.max(0, Math.round(it.taxAmount || 0));
        const lineTotal =
          typeof it.lineTotal === 'number'
            ? Math.max(0, Math.round(it.lineTotal))
            : Math.round(it.unitPrice * it.quantity + lineTax);
        const lineTaxable = Math.max(0, lineTotal - lineTax);
        const lineRate =
          typeof it.gstRate === 'number' ? Number((it.gstRate * 100).toFixed(2)) : fallbackGstRate;
        return { it, lineTaxable, lineTax, lineRate };
      });
      const sumRawTaxable = rawLineMetrics.reduce((s, x) => s + x.lineTaxable, 0);
      const sumRawTax = rawLineMetrics.reduce((s, x) => s + x.lineTax, 0);

      rawLineMetrics.forEach((m, idx) => {
        const isLast = idx === rawLineMetrics.length - 1;
        const shareTaxable = isLast
          ? Math.max(0, remTaxable)
          : sumRawTaxable > 0
          ? Math.min(remTaxable, Math.round((Number(inv.taxableValue || 0) * m.lineTaxable) / sumRawTaxable))
          : 0;
        const shareTax = isLast
          ? Math.max(0, remIgst + remCgst + remSgst)
          : sumRawTax > 0
          ? Math.round((invTax * m.lineTax) / sumRawTax)
          : 0;
        const shareIgst = inv.isInterState ? (isLast ? remIgst : Math.min(remIgst, shareTax)) : 0;
        const shareCgst = inv.isInterState ? 0 : isLast ? remCgst : Math.min(remCgst, Math.round(shareTax / 2));
        const shareSgst = inv.isInterState ? 0 : isLast ? remSgst : Math.min(remSgst, shareTax - shareCgst);

        remTaxable -= shareTaxable;
        remIgst -= shareIgst;
        remCgst -= shareCgst;
        remSgst -= shareSgst;

        const bucket = getHsnBucket(String(m.it.hsnCode || '4202').trim(), m.lineRate);
        bucket.qty += Number(m.it.quantity || 1);
        bucket.grossTaxable += shareTaxable;
        bucket.netIgst += shareIgst;
        bucket.netCgst += shareCgst;
        bucket.netSgst += shareSgst;
      });
    }

    tallyRows.push({
      'Voucher Date': formatGstr1Date(inv.invoiceDate),
      'Voucher Type': 'Sales',
      'Voucher Number': inv.invoiceNumber,
      'Original Invoice Ref': inv.invoiceNumber,
      'Order Number': order?.orderNumber || inv.orderId,
      'Party Ledger Name': receiverName,
      'Party GSTIN': buyerGstin || 'UNREGISTERED',
      'GST Registration Type': buyerGstin ? 'Regular (B2B)' : 'Consumer (B2C)',
      'Place Of Supply': posFormatted,
      'State Code': getGstStateCode(inv.placeOfSupply || order?.shippingAddress?.state),
      'HSN/SAC': primaryHsn,
      'GST Rate (%)': effRate,
      'Taxable Value (INR)': Number(inv.taxableValue || 0),
      'CGST Output (INR)': Number(inv.cgstAmount || 0),
      'SGST Output (INR)': Number(inv.sgstAmount || 0),
      'IGST Output (INR)': Number(inv.igstAmount || 0),
      'Gross Voucher Total (INR)': Number(inv.totalInvoiceAmount || 0),
      Narration: `Sale against ${order?.orderNumber || inv.orderId}`
    });
  }

  let cdnrCount = 0;
  let cdnurCount = 0;
  let creditNoteTaxable = 0;
  let creditNoteCgst = 0;
  let creditNoteSgst = 0;
  let creditNoteIgst = 0;
  let creditNoteTotal = 0;

  for (const cn of periodCreditNotes) {
    const order = orderById.get(cn.orderId);
    const origInv = invoiceByNumber.get(cn.originalInvoiceNumber) || invoiceByOrderId.get(cn.orderId);
    const buyerGstin = String(origInv?.customerGstin || order?.buyerGstin || '').trim().toUpperCase();
    const buyerCompany = String(origInv?.buyerCompanyName || order?.buyerCompanyName || '').trim();
    const receiverName = buyerCompany || order?.customerName || origInv?.customerName || 'Retail Patron';
    const posState = origInv?.placeOfSupply || order?.shippingAddress?.state || 'Maharashtra';
    const posFormatted = formatGstPlaceOfSupply(posState);
    const cnTax = Number(cn.cgstAmount || 0) + Number(cn.sgstAmount || 0) + Number(cn.igstAmount || 0);
    const effRate = deriveEffectiveGstRate(cn.taxableValue, cnTax, order, fallbackGstRate);
    const hsnList = Array.from(
      new Set((order?.items || []).map((it) => String(it.hsnCode || '4202').trim()))
    );
    const primaryHsn = hsnList.length > 0 ? hsnList.join(', ') : '4202';

    if (buyerGstin) cdnrCount += 1;
    else cdnurCount += 1;

    creditNoteTaxable += Number(cn.taxableValue || 0);
    creditNoteCgst += Number(cn.cgstAmount || 0);
    creditNoteSgst += Number(cn.sgstAmount || 0);
    creditNoteIgst += Number(cn.igstAmount || 0);
    creditNoteTotal += Number(cn.totalCreditAmount || 0);

    creditNoteRows.push({
      'Note Category': buyerGstin ? 'CDNR (B2B)' : 'CDNUR (B2C)',
      'GSTIN/UIN of Recipient': buyerGstin || 'UNREGISTERED',
      'Receiver Name': receiverName,
      'Note Number': cn.creditNoteNumber,
      'Note Date': formatGstr1Date(cn.issuedAt),
      'Note Type': 'C (Credit Note)',
      'Original Invoice Number': cn.originalInvoiceNumber,
      'Original Invoice Date': origInv ? formatGstr1Date(origInv.invoiceDate) : '',
      'Place Of Supply': posFormatted,
      'Return Reason': cn.reason,
      'Rate (%)': effRate,
      'Taxable Value Reversed (INR)': Number(cn.taxableValue || 0),
      'IGST Reversed (INR)': Number(cn.igstAmount || 0),
      'CGST Reversed (INR)': Number(cn.cgstAmount || 0),
      'SGST Reversed (INR)': Number(cn.sgstAmount || 0),
      'Total Credit Note Value (INR)': Number(cn.totalCreditAmount || 0),
      'Order Number': order?.orderNumber || cn.orderId
    });

    // Deduct Credit Note from B2CS State Summary if it was a B2CS supply
    if (!buyerGstin) {
      const wasB2cl = Boolean(
        origInv?.isInterState && Number(origInv?.totalInvoiceAmount || 0) > B2CL_THRESHOLD_INR
      );
      if (!wasB2cl) {
        const b2csKey = `${posFormatted}__${effRate}`;
        const existing = b2csMap.get(b2csKey) || {
          pos: posFormatted,
          rate: effRate,
          taxable: 0,
          igst: 0,
          cgst: 0,
          sgst: 0
        };
        existing.taxable -= Number(cn.taxableValue || 0);
        existing.igst -= Number(cn.igstAmount || 0);
        existing.cgst -= Number(cn.cgstAmount || 0);
        existing.sgst -= Number(cn.sgstAmount || 0);
        b2csMap.set(b2csKey, existing);
      }
    }

    // Deduct Credit Note reversals from HSN Summary
    const items = order?.items || [];
    if (items.length === 0) {
      const bucket = getHsnBucket('4202', effRate);
      bucket.cnTaxable += Number(cn.taxableValue || 0);
      bucket.netIgst -= Number(cn.igstAmount || 0);
      bucket.netCgst -= Number(cn.cgstAmount || 0);
      bucket.netSgst -= Number(cn.sgstAmount || 0);
    } else {
      let remTaxable = Number(cn.taxableValue || 0);
      let remIgst = Number(cn.igstAmount || 0);
      let remCgst = Number(cn.cgstAmount || 0);
      let remSgst = Number(cn.sgstAmount || 0);
      const isInterState = cn.igstAmount > 0 || Boolean(origInv?.isInterState);
      const rawLineMetrics = items.map((it) => {
        const lineTax = Math.max(0, Math.round(it.taxAmount || 0));
        const lineTotal =
          typeof it.lineTotal === 'number'
            ? Math.max(0, Math.round(it.lineTotal))
            : Math.round(it.unitPrice * it.quantity + lineTax);
        const lineTaxable = Math.max(0, lineTotal - lineTax);
        const lineRate =
          typeof it.gstRate === 'number' ? Number((it.gstRate * 100).toFixed(2)) : fallbackGstRate;
        return { it, lineTaxable, lineTax, lineRate };
      });
      const sumRawTaxable = rawLineMetrics.reduce((s, x) => s + x.lineTaxable, 0);
      const sumRawTax = rawLineMetrics.reduce((s, x) => s + x.lineTax, 0);

      rawLineMetrics.forEach((m, idx) => {
        const isLast = idx === rawLineMetrics.length - 1;
        const shareTaxable = isLast
          ? Math.max(0, remTaxable)
          : sumRawTaxable > 0
          ? Math.min(remTaxable, Math.round((Number(cn.taxableValue || 0) * m.lineTaxable) / sumRawTaxable))
          : 0;
        const shareTax = isLast
          ? Math.max(0, remIgst + remCgst + remSgst)
          : sumRawTax > 0
          ? Math.round((cnTax * m.lineTax) / sumRawTax)
          : 0;
        const shareIgst = isInterState ? (isLast ? remIgst : Math.min(remIgst, shareTax)) : 0;
        const shareCgst = isInterState ? 0 : isLast ? remCgst : Math.min(remCgst, Math.round(shareTax / 2));
        const shareSgst = isInterState ? 0 : isLast ? remSgst : Math.min(remSgst, shareTax - shareCgst);

        remTaxable -= shareTaxable;
        remIgst -= shareIgst;
        remCgst -= shareCgst;
        remSgst -= shareSgst;

        const bucket = getHsnBucket(String(m.it.hsnCode || '4202').trim(), m.lineRate);
        bucket.qty = Math.max(0, bucket.qty - Number(m.it.quantity || 1));
        bucket.cnTaxable += shareTaxable;
        bucket.netIgst -= shareIgst;
        bucket.netCgst -= shareCgst;
        bucket.netSgst -= shareSgst;
      });
    }

    tallyRows.push({
      'Voucher Date': formatGstr1Date(cn.issuedAt),
      'Voucher Type': 'Credit Note',
      'Voucher Number': cn.creditNoteNumber,
      'Original Invoice Ref': cn.originalInvoiceNumber,
      'Order Number': order?.orderNumber || cn.orderId,
      'Party Ledger Name': receiverName,
      'Party GSTIN': buyerGstin || 'UNREGISTERED',
      'GST Registration Type': buyerGstin ? 'Regular (B2B)' : 'Consumer (B2C)',
      'Place Of Supply': posFormatted,
      'State Code': getGstStateCode(posState),
      'HSN/SAC': primaryHsn,
      'GST Rate (%)': effRate,
      'Taxable Value (INR)': -Number(cn.taxableValue || 0),
      'CGST Output (INR)': -Number(cn.cgstAmount || 0),
      'SGST Output (INR)': -Number(cn.sgstAmount || 0),
      'IGST Output (INR)': -Number(cn.igstAmount || 0),
      'Gross Voucher Total (INR)': -Number(cn.totalCreditAmount || 0),
      Narration: `Credit Note (${cn.reason}) against ${cn.originalInvoiceNumber}`
    });
  }

  const b2csSummaryRows = Array.from(b2csMap.values())
    .sort((a, b) => a.pos.localeCompare(b.pos) || a.rate - b.rate)
    .map((r) => ({
      Type: 'OE',
      'Place Of Supply': r.pos,
      'Applicable % of Tax Rate': 100,
      'Rate (%)': r.rate,
      'Net Taxable Value (INR)': r.taxable,
      'Integrated Tax (IGST)': r.igst,
      'Central Tax (CGST)': r.cgst,
      'State/UT Tax (SGST)': r.sgst,
      'Cess (INR)': 0
    }));

  const hsnRows = Array.from(hsnMap.values())
    .sort((a, b) => a.hsnCode.localeCompare(b.hsnCode) || a.gstRate - b.gstRate)
    .map((h) => {
      const netTaxable = h.grossTaxable - h.cnTaxable;
      const netTotal = netTaxable + h.netIgst + h.netCgst + h.netSgst;
      return {
        HSN: h.hsnCode,
        Description: getHsnDescription(h.hsnCode),
        UQC: 'NOS-NUMBERS',
        'Net Quantity': h.qty,
        'Gross Taxable Value (INR)': h.grossTaxable,
        'Credit Note Reversal (INR)': h.cnTaxable,
        'Net Taxable Value (INR)': netTaxable,
        'GST Rate (%)': h.gstRate,
        'Integrated Tax (IGST)': h.netIgst,
        'Central Tax (CGST)': h.netCgst,
        'State/UT Tax (SGST)': h.netSgst,
        'Cess (INR)': 0,
        'Total Value (INR)': netTotal
      };
    });

  const netTaxable = grossTaxable - creditNoteTaxable;
  const netCgst = grossCgst - creditNoteCgst;
  const netSgst = grossSgst - creditNoteSgst;
  const netIgst = grossIgst - creditNoteIgst;
  const netTax = netCgst + netSgst + netIgst;
  const netTotal = grossTotal - creditNoteTotal;

  const summary: Gstr1PeriodSummary = {
    period,
    periodLabel: formatPeriodLabel(period),
    supplierLegalName: 'Bharatvarsh Leathercrafts LLP',
    supplierGstin,
    supplierState: '27-Maharashtra',
    b2bCount,
    b2bTaxable,
    b2bTax,
    b2bTotal,
    b2cCount,
    b2clCount,
    b2cTaxable,
    b2cTax,
    b2cTotal,
    cancelledInvoiceCount,
    creditNoteCount: periodCreditNotes.length,
    cdnrCount,
    cdnurCount,
    creditNoteTaxable,
    creditNoteCgst,
    creditNoteSgst,
    creditNoteIgst,
    creditNoteTotal,
    grossTaxable,
    grossCgst,
    grossSgst,
    grossIgst,
    grossTotal,
    netTaxable,
    netCgst,
    netSgst,
    netIgst,
    netTax,
    netTotal,
    hsnCount: hsnRows.length,
    availableMonths
  };

  return {
    summary,
    b2bRows,
    b2cRows,
    b2csSummaryRows,
    creditNoteRows,
    hsnRows,
    tallyRows
  };
}

export function getGstr1PeriodSummary(rawPeriod?: string): Gstr1PeriodSummary {
  return buildGstr1Dataset(rawPeriod).summary;
}

export function generateGstr1ExcelWorkbook(rawPeriod?: string): {
  buffer: Buffer;
  filename: string;
  summary: Gstr1PeriodSummary;
} {
  const ds = buildGstr1Dataset(rawPeriod);
  const s = ds.summary;

  const summarySheetRows = [
    { Section: 'Entity & Filing Metadata', Metric: 'Legal Entity Name', Value: s.supplierLegalName },
    { Section: 'Entity & Filing Metadata', Metric: 'Supplier GSTIN', Value: s.supplierGstin },
    { Section: 'Entity & Filing Metadata', Metric: 'Principal State of Supply', Value: s.supplierState },
    { Section: 'Entity & Filing Metadata', Metric: 'GSTR-1 Filing Period', Value: `${s.periodLabel} (${s.period})` },
    { Section: 'Entity & Filing Metadata', Metric: 'Generated At (IST)', Value: formatGstr1Date(new Date().toISOString()) },
    { Section: 'Table 4A - B2B Supplies', Metric: 'B2B Invoices Count', Value: s.b2bCount },
    { Section: 'Table 4A - B2B Supplies', Metric: 'B2B Taxable Value (INR)', Value: s.b2bTaxable },
    { Section: 'Table 4A - B2B Supplies', Metric: 'B2B Total GST (INR)', Value: s.b2bTax },
    { Section: 'Table 4A - B2B Supplies', Metric: 'B2B Invoice Value (INR)', Value: s.b2bTotal },
    { Section: 'Table 7 / 5A - B2C Supplies', Metric: 'B2C Invoices Count (incl. B2CL)', Value: `${s.b2cCount} (B2CL: ${s.b2clCount})` },
    { Section: 'Table 7 / 5A - B2C Supplies', Metric: 'B2C Taxable Value (INR)', Value: s.b2cTaxable },
    { Section: 'Table 7 / 5A - B2C Supplies', Metric: 'B2C Total GST (INR)', Value: s.b2cTax },
    { Section: 'Table 7 / 5A - B2C Supplies', Metric: 'B2C Invoice Value (INR)', Value: s.b2cTotal },
    { Section: 'Table 9B - Credit Notes', Metric: 'Credit Notes Count (CDNR / CDNUR)', Value: `${s.creditNoteCount} (CDNR: ${s.cdnrCount}, CDNUR: ${s.cdnurCount})` },
    { Section: 'Table 9B - Credit Notes', Metric: 'Credit Note Taxable Reversed (INR)', Value: s.creditNoteTaxable },
    { Section: 'Table 9B - Credit Notes', Metric: 'Credit Note CGST Reversed (INR)', Value: s.creditNoteCgst },
    { Section: 'Table 9B - Credit Notes', Metric: 'Credit Note SGST Reversed (INR)', Value: s.creditNoteSgst },
    { Section: 'Table 9B - Credit Notes', Metric: 'Credit Note IGST Reversed (INR)', Value: s.creditNoteIgst },
    { Section: 'Table 9B - Credit Notes', Metric: 'Total Credit Note Value (INR)', Value: s.creditNoteTotal },
    { Section: 'Net Outward Tax Liability', Metric: 'Net Taxable Outward Value (INR)', Value: s.netTaxable },
    { Section: 'Net Outward Tax Liability', Metric: 'Net CGST Payable (INR)', Value: s.netCgst },
    { Section: 'Net Outward Tax Liability', Metric: 'Net SGST Payable (INR)', Value: s.netSgst },
    { Section: 'Net Outward Tax Liability', Metric: 'Net IGST Payable (INR)', Value: s.netIgst },
    { Section: 'Net Outward Tax Liability', Metric: 'Net Total GST Payable (INR)', Value: s.netTax },
    { Section: 'Net Outward Tax Liability', Metric: 'Net Total Supply Value (INR)', Value: s.netTotal },
    { Section: 'Document Audit', Metric: 'Cancelled Invoices Excluded', Value: s.cancelledInvoiceCount }
  ];

  const wb = XLSX.utils.book_new();

  const appendSheet = (name: string, rows: Record<string, any>[], emptyHeaders: string[]) => {
    const ws =
      rows.length > 0
        ? XLSX.utils.json_to_sheet(rows)
        : XLSX.utils.aoa_to_sheet([emptyHeaders]);
    autoSizeWorksheet(ws, rows.length > 0 ? rows : [Object.fromEntries(emptyHeaders.map((h) => [h, '']))]);
    XLSX.utils.book_append_sheet(wb, ws, name);
  };

  appendSheet('GSTR1_Summary', summarySheetRows, ['Section', 'Metric', 'Value']);
  appendSheet('B2B_Invoices', ds.b2bRows, [
    'GSTIN/UIN of Recipient',
    'Receiver Name',
    'Invoice Number',
    'Invoice Date',
    'Invoice Value (INR)',
    'Place Of Supply',
    'Reverse Charge',
    'Invoice Type',
    'Rate (%)',
    'Taxable Value (INR)',
    'Integrated Tax (IGST)',
    'Central Tax (CGST)',
    'State/UT Tax (SGST)',
    'Cess (INR)',
    'Order Number',
    'Status'
  ]);
  appendSheet('B2C_Invoices', ds.b2cRows, [
    'Invoice Number',
    'Invoice Date',
    'Customer Name',
    'Supply Type',
    'Place Of Supply',
    'Tax Regime',
    'Rate (%)',
    'Taxable Value (INR)',
    'Integrated Tax (IGST)',
    'Central Tax (CGST)',
    'State/UT Tax (SGST)',
    'Total Invoice Value (INR)',
    'Order Number',
    'Status'
  ]);
  appendSheet('B2CS_State_Summary', ds.b2csSummaryRows, [
    'Type',
    'Place Of Supply',
    'Applicable % of Tax Rate',
    'Rate (%)',
    'Net Taxable Value (INR)',
    'Integrated Tax (IGST)',
    'Central Tax (CGST)',
    'State/UT Tax (SGST)',
    'Cess (INR)'
  ]);
  appendSheet('Credit_Notes_CDNR_CDNUR', ds.creditNoteRows, [
    'Note Category',
    'GSTIN/UIN of Recipient',
    'Receiver Name',
    'Note Number',
    'Note Date',
    'Note Type',
    'Original Invoice Number',
    'Original Invoice Date',
    'Place Of Supply',
    'Return Reason',
    'Rate (%)',
    'Taxable Value Reversed (INR)',
    'IGST Reversed (INR)',
    'CGST Reversed (INR)',
    'SGST Reversed (INR)',
    'Total Credit Note Value (INR)',
    'Order Number'
  ]);
  appendSheet('HSN_Summary', ds.hsnRows, [
    'HSN',
    'Description',
    'UQC',
    'Net Quantity',
    'Gross Taxable Value (INR)',
    'Credit Note Reversal (INR)',
    'Net Taxable Value (INR)',
    'GST Rate (%)',
    'Integrated Tax (IGST)',
    'Central Tax (CGST)',
    'State/UT Tax (SGST)',
    'Cess (INR)',
    'Total Value (INR)'
  ]);
  appendSheet('Tally_Sales_Register', ds.tallyRows, [
    'Voucher Date',
    'Voucher Type',
    'Voucher Number',
    'Original Invoice Ref',
    'Order Number',
    'Party Ledger Name',
    'Party GSTIN',
    'GST Registration Type',
    'Place Of Supply',
    'State Code',
    'HSN/SAC',
    'GST Rate (%)',
    'Taxable Value (INR)',
    'CGST Output (INR)',
    'SGST Output (INR)',
    'IGST Output (INR)',
    'Gross Voucher Total (INR)',
    'Narration'
  ]);

  const rawBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const buffer = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
  const safePeriod = s.period === 'all' ? 'All_Periods' : s.period;

  return {
    buffer,
    filename: `Bharatvarsh_GSTR1_${safePeriod}.xlsx`,
    summary: s
  };
}

export function generateGstr1CsvExport(rawPeriod?: string): {
  buffer: Buffer;
  filename: string;
  summary: Gstr1PeriodSummary;
} {
  const ds = buildGstr1Dataset(rawPeriod);
  const headers = [
    'Voucher Date',
    'Voucher Type',
    'Voucher Number',
    'Original Invoice Ref',
    'Order Number',
    'Party Ledger Name',
    'Party GSTIN',
    'GST Registration Type',
    'Place Of Supply',
    'State Code',
    'HSN/SAC',
    'GST Rate (%)',
    'Taxable Value (INR)',
    'CGST Output (INR)',
    'SGST Output (INR)',
    'IGST Output (INR)',
    'Gross Voucher Total (INR)',
    'Narration'
  ];

  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...ds.tallyRows.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(','))
  ];
  // UTF-8 BOM ensures Microsoft Excel and Tally open the CSV cleanly with exact encoding
  const csvContent = '\uFEFF' + lines.join('\r\n') + '\r\n';
  const safePeriod = ds.summary.period === 'all' ? 'All_Periods' : ds.summary.period;

  return {
    buffer: Buffer.from(csvContent, 'utf8'),
    filename: `Bharatvarsh_GSTR1_Tally_${safePeriod}.csv`,
    summary: ds.summary
  };
}
