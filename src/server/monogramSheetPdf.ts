/**
 * Bespoke Monogram & Hot-Stamping Workshop Production Sheet Engine
 * Compiles pending/filtered hot-stamping jobs (initials, foil type, font, placement,
 * order number, SKU, colour variant, quantity) and renders both a print-ready HTML
 * workshop sheet and a true binary A4 PDF (%PDF-1.4) with explicit vector grid lines.
 */

import { db } from './db.ts';
import { HotStampingVector, Order } from '../types/index.ts';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export interface MonogramProductionJob {
  id: string;
  vectorId?: string;
  orderId?: string;
  orderNumber: string;
  orderStatus: string;
  orderDateIso: string;
  orderDateIst: string;
  customerName: string;
  productId: string;
  productName: string;
  sku: string;
  variantSku?: string;
  colorName: string;
  colorHex?: string;
  leatherType: string;
  monogramText: string;
  foilStyle: 'BLIND' | 'GOLD_FOIL' | 'SILVER_FOIL';
  foilLabel: string;
  fontFamily: 'CINZEL' | 'SERIF' | 'MODERN';
  placement: string;
  quantity: number;
}

export interface MonogramProductionSheetResult {
  dateFilter: string;
  dateLabel: string;
  statusFilter: 'pending' | 'all';
  statusLabel: string;
  generatedAtIst: string;
  jobs: MonogramProductionJob[];
  summary: {
    totalJobs: number;
    totalPieces: number;
    goldFoilCount: number;
    silverFoilCount: number;
    blindDebossCount: number;
  };
}

function toIstDateKey(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  const ms = Number.isNaN(d.getTime()) ? Date.now() : d.getTime();
  const ist = new Date(ms + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatIstDisplayDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

function formatFoilLabel(foil: string): string {
  if (foil === 'GOLD_FOIL') return '24K Gold Foil';
  if (foil === 'SILVER_FOIL') return 'Silver Foil';
  return 'Blind Deboss';
}

function normalizeFoil(foil?: string): 'BLIND' | 'GOLD_FOIL' | 'SILVER_FOIL' {
  if (foil === 'GOLD_FOIL' || foil === 'SILVER_FOIL' || foil === 'BLIND') return foil;
  return 'GOLD_FOIL';
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pdfAscii(raw: string): string {
  return String(raw || '')
    .replace(/₹/g, 'Rs.')
    .replace(/[–—]/g, '-')
    .replace(/[•·]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pdfEsc(raw: string): string {
  return pdfAscii(raw)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapText(text: string, maxChars: number): string[] {
  const clean = pdfAscii(text);
  if (!clean) return [''];
  const words = clean.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ` ${w}`;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

export function getMonogramProductionJobs(params?: {
  date?: string;
  status?: string;
}): MonogramProductionSheetResult {
  const rawDate = typeof params?.date === 'string' ? params.date.trim() : 'all';
  const dateFilter = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : 'all';
  const statusFilter: 'pending' | 'all' =
    typeof params?.status === 'string' && params.status.trim().toLowerCase() === 'all' ? 'all' : 'pending';

  const orders: Order[] = db.getOrders();
  const vectors: HotStampingVector[] = db.getHotStampingVectors();
  const customers = db.getCustomers();
  const customerNameById = new Map(
    customers.map((c) => [c.id, (c.fullName || '').trim() || c.email])
  );

  const vectorByOrderAndProd = new Map<string, HotStampingVector>();
  const matchedVectorIds = new Set<string>();

  for (const v of vectors) {
    if (v.orderId) {
      vectorByOrderAndProd.set(`${v.orderId}::${v.productId}::${v.monogramText.toUpperCase()}`, v);
    }
  }

  const jobs: MonogramProductionJob[] = [];

  for (const ord of orders) {
    if (ord.status === 'CANCELLED' || ord.status === 'RETURNED') continue;
    if (statusFilter === 'pending' && ord.status !== 'PROCESSING') continue;

    const istKey = toIstDateKey(ord.createdAt);
    if (dateFilter !== 'all' && istKey !== dateFilter) continue;

    for (let idx = 0; idx < (ord.items || []).length; idx++) {
      const it = ord.items[idx];
      const initials = it.customization?.monogramInitials?.trim();
      if (!initials) continue;

      const vecKey = `${ord.id}::${it.productId}::${initials.toUpperCase()}`;
      const matchedVec = vectorByOrderAndProd.get(vecKey);
      if (matchedVec) matchedVectorIds.add(matchedVec.id);

      const foilStyle = normalizeFoil(it.customization?.foilType || matchedVec?.foilStyle);
      jobs.push({
        id: `${ord.id}_item_${idx + 1}`,
        vectorId: matchedVec?.id,
        orderId: ord.id,
        orderNumber: ord.orderNumber,
        orderStatus: ord.status,
        orderDateIso: ord.createdAt,
        orderDateIst: formatIstDisplayDate(ord.createdAt),
        customerName: ord.customerName || customerNameById.get(ord.customerId) || 'Atelier Patron',
        productId: it.productId,
        productName: it.productName,
        sku: it.sku,
        variantSku: it.variantSku,
        colorName: it.colorName || 'Signature Heritage Finish',
        colorHex: it.colorHex,
        leatherType:
          it.leatherType === 'BIO_SUBSTITUTE_CACTUS' ? 'Bio-Cactus Vegan' : 'Veg-Tanned Full-Grain',
        monogramText: initials,
        foilStyle,
        foilLabel: formatFoilLabel(foilStyle),
        fontFamily: matchedVec?.fontFamily || 'CINZEL',
        placement: it.customization?.placement || 'Lower Right Front',
        quantity: Math.max(1, Number(it.quantity) || 1)
      });
    }
  }

  // Include standalone saved hot-stamping vectors not attached to an order line
  for (const v of vectors) {
    if (matchedVectorIds.has(v.id)) continue;
    if (v.orderId) continue; // Already governed by order lifecycle above
    const istKey = toIstDateKey(v.recordedAt);
    if (dateFilter !== 'all' && istKey !== dateFilter) continue;

    const foilStyle = normalizeFoil(v.foilStyle);
    jobs.push({
      id: v.id,
      vectorId: v.id,
      orderNumber: 'ATELIER-BENCH',
      orderStatus: 'PROCESSING',
      orderDateIso: v.recordedAt,
      orderDateIst: formatIstDisplayDate(v.recordedAt),
      customerName: customerNameById.get(v.customerId) || 'Atelier Patron',
      productId: v.productId,
      productName: v.productName,
      sku: v.productId,
      colorName: 'Standard Atelier Finish',
      leatherType: 'Veg-Tanned Full-Grain',
      monogramText: v.monogramText,
      foilStyle,
      foilLabel: formatFoilLabel(foilStyle),
      fontFamily: v.fontFamily || 'CINZEL',
      placement: 'Standard Atelier Position',
      quantity: 1
    });
  }

  // Sort oldest-first for FIFO workshop execution
  jobs.sort((a, b) => new Date(a.orderDateIso).getTime() - new Date(b.orderDateIso).getTime());

  let totalPieces = 0;
  let goldFoilCount = 0;
  let silverFoilCount = 0;
  let blindDebossCount = 0;
  for (const j of jobs) {
    totalPieces += j.quantity;
    if (j.foilStyle === 'GOLD_FOIL') goldFoilCount += j.quantity;
    else if (j.foilStyle === 'SILVER_FOIL') silverFoilCount += j.quantity;
    else blindDebossCount += j.quantity;
  }

  return {
    dateFilter,
    dateLabel: dateFilter === 'all' ? 'All Dates' : dateFilter,
    statusFilter,
    statusLabel: statusFilter === 'pending' ? 'Pending Workshop Queue (Processing)' : 'All Active Orders',
    generatedAtIst: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST',
    jobs,
    summary: {
      totalJobs: jobs.length,
      totalPieces,
      goldFoilCount,
      silverFoilCount,
      blindDebossCount
    }
  };
}

export function renderMonogramProductionSheetHtml(data: MonogramProductionSheetResult): string {
  const rowsHtml =
    data.jobs.length === 0
      ? `<tr><td colspan="8" style="padding:28px;text-align:center;color:#5C4D3E;font-style:italic;">No bespoke monogram hot-stamping jobs match the selected workshop queue (${escapeHtml(
          data.dateLabel
        )} · ${escapeHtml(data.statusLabel)}).</td></tr>`
      : data.jobs
          .map((job, i) => {
            const foilBadgeBg =
              job.foilStyle === 'GOLD_FOIL'
                ? '#FEF3C7'
                : job.foilStyle === 'SILVER_FOIL'
                ? '#F1F5F9'
                : '#F5EFE6';
            const foilBadgeColor =
              job.foilStyle === 'GOLD_FOIL'
                ? '#92400E'
                : job.foilStyle === 'SILVER_FOIL'
                ? '#334155'
                : '#4A3728';
            const swatch = job.colorHex
              ? `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${escapeHtml(
                  job.colorHex
                )};border:1px solid #221C16;vertical-align:middle;margin-right:4px;"></span>`
              : '';
            return `
              <tr>
                <td class="c mono">${i + 1}</td>
                <td>
                  <div class="mono bold">${escapeHtml(job.orderNumber)}</div>
                  <div class="muted">${escapeHtml(job.customerName)}</div>
                  <div class="muted mono">${escapeHtml(job.orderDateIst)}</div>
                </td>
                <td>
                  <div class="bold">${escapeHtml(job.productName)}</div>
                  <div class="muted">${swatch}${escapeHtml(job.colorName)} · <span class="mono">${escapeHtml(
                    job.variantSku || job.sku
                  )}</span></div>
                  <div class="muted">${escapeHtml(job.leatherType)}</div>
                </td>
                <td class="c">
                  <div class="monogram-box">${escapeHtml(job.monogramText)}</div>
                  <div class="muted mono" style="margin-top:3px;">Font: ${escapeHtml(job.fontFamily)}</div>
                </td>
                <td class="c">
                  <span class="foil-pill" style="background:${foilBadgeBg};color:${foilBadgeColor};">
                    ${escapeHtml(job.foilLabel)}
                  </span>
                </td>
                <td>${escapeHtml(job.placement)}</td>
                <td class="c mono bold" style="font-size:13px;">${job.quantity}</td>
                <td class="c">
                  <div class="qc-box"></div>
                  <div class="muted" style="font-size:9px;margin-top:2px;">Stamped</div>
                </td>
              </tr>`;
          })
          .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Monogram Production Sheet — ${escapeHtml(data.dateLabel)} | Bharatvarsh Leathercrafts LLP</title>
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #16120E; background: #FAF7F2; margin: 0; padding: 18px; }
    .sheet { max-width: 820px; margin: 0 auto; background: #FFFFFF; border: 1.5px solid #221C16; }
    .header { background: #221C16; color: #FAF7F2; padding: 16px 20px; display: flex; justify-content: space-between; align-items: flex-end; }
    .eyebrow { font-family: monospace; font-size: 10px; letter-spacing: 0.16em; text-transform: uppercase; color: #D4A574; }
    h1 { font-family: Georgia, serif; font-size: 20px; margin: 4px 0 0; }
    .meta-right { text-align: right; font-family: monospace; font-size: 11px; color: #E7DFD5; line-height: 1.5; }
    .summary-bar { display: grid; grid-template-columns: repeat(5, 1fr); border-bottom: 1.5px solid #221C16; background: #FAF7F2; }
    .stat { padding: 10px 12px; border-right: 1px solid #D6CCC0; }
    .stat:last-child { border-right: none; }
    .stat-label { font-family: monospace; font-size: 9px; text-transform: uppercase; color: #5C4D3E; letter-spacing: 0.08em; }
    .stat-val { font-family: monospace; font-size: 15px; font-weight: 700; color: #16120E; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    th { background: #EFEAE2; color: #221C16; font-family: monospace; font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; padding: 9px 7px; border: 1px solid #B5A898; text-align: left; }
    td { padding: 9px 7px; border: 1px solid #D6CCC0; vertical-align: middle; }
    .c { text-align: center; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .bold { font-weight: 700; }
    .muted { font-size: 10px; color: #5C4D3E; margin-top: 2px; }
    .monogram-box { display: inline-block; padding: 5px 12px; border: 1.5px solid #221C16; background: #FAF7F2; font-family: Georgia, serif; font-size: 16px; font-weight: 700; letter-spacing: 0.18em; color: #16120E; }
    .foil-pill { display: inline-block; padding: 3px 8px; border-radius: 4px; font-family: monospace; font-size: 10px; font-weight: 700; border: 1px solid rgba(34,28,22,0.18); }
    .qc-box { width: 18px; height: 18px; border: 1.5px solid #221C16; margin: 0 auto; background: #FFFFFF; }
    .signoff { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; padding: 16px 20px; border-top: 1.5px solid #221C16; background: #FAF7F2; font-size: 11px; }
    .sig-line { border-bottom: 1px solid #5C4D3E; height: 22px; margin-bottom: 4px; }
    .print-bar { max-width: 820px; margin: 0 auto 12px; display: flex; justify-content: flex-end; gap: 8px; }
    .btn { padding: 7px 14px; background: #221C16; color: #FAF7F2; border: none; border-radius: 5px; font-size: 12px; font-weight: 600; cursor: pointer; }
    @media print {
      body { background: #FFFFFF; padding: 0; }
      .print-bar { display: none; }
      .sheet { border: 1px solid #221C16; max-width: none; }
    }
  </style>
</head>
<body>
  <div class="print-bar">
    <button class="btn" onclick="window.print()">Print Production Sheet</button>
  </div>
  <div class="sheet">
    <div class="header">
      <div>
        <div class="eyebrow">Bharatvarsh Leathercrafts LLP · Pune Primary Atelier</div>
        <h1>Bespoke Monogram &amp; Hot-Stamping Production Sheet</h1>
      </div>
      <div class="meta-right">
        <div>Batch Date: <strong>${escapeHtml(data.dateLabel)}</strong></div>
        <div>Queue: ${escapeHtml(data.statusLabel)}</div>
        <div>Generated: ${escapeHtml(data.generatedAtIst)}</div>
      </div>
    </div>

    <div class="summary-bar">
      <div class="stat">
        <div class="stat-label">Hot-Stamp Jobs</div>
        <div class="stat-val">${data.summary.totalJobs}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Total Pieces</div>
        <div class="stat-val">${data.summary.totalPieces}</div>
      </div>
      <div class="stat">
        <div class="stat-label">24K Gold Foil</div>
        <div class="stat-val">${data.summary.goldFoilCount} pcs</div>
      </div>
      <div class="stat">
        <div class="stat-label">Silver Foil</div>
        <div class="stat-val">${data.summary.silverFoilCount} pcs</div>
      </div>
      <div class="stat">
        <div class="stat-label">Blind Deboss</div>
        <div class="stat-val">${data.summary.blindDebossCount} pcs</div>
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="c" style="width:5%;">#</th>
          <th style="width:18%;">Order &amp; Patron</th>
          <th style="width:27%;">Piece &amp; Colour Variant</th>
          <th class="c" style="width:15%;">Initials</th>
          <th class="c" style="width:12%;">Foil Type</th>
          <th style="width:11%;">Placement</th>
          <th class="c" style="width:5%;">Qty</th>
          <th class="c" style="width:7%;">QC</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>

    <div class="signoff">
      <div>
        <div class="sig-line"></div>
        <div class="muted">Master Artisan / Brass Die Operator</div>
      </div>
      <div>
        <div class="sig-line"></div>
        <div class="muted">Press Temp &amp; Foil QC Verified</div>
      </div>
      <div>
        <div class="sig-line"></div>
        <div class="muted">Dispatch Supervisor Sign-Off</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

// =========================================================================
// True Binary A4 PDF Renderer (%PDF-1.4) with Explicit Vector Table Borders
// =========================================================================

function pdfFillRect(ops: string[], x: number, y: number, w: number, h: number, r: number, g: number, b: number) {
  ops.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
  ops.push(`${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
}

function pdfStrokeRect(
  ops: string[],
  x: number,
  y: number,
  w: number,
  h: number,
  r = 0.72,
  g = 0.67,
  b = 0.61,
  lineWidth = 0.6
) {
  ops.push(`${lineWidth.toFixed(2)} w`);
  ops.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`);
  ops.push(`${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
}

function pdfLine(
  ops: string[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r = 0.72,
  g = 0.67,
  b = 0.61,
  lineWidth = 0.5
) {
  ops.push(`${lineWidth.toFixed(2)} w`);
  ops.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`);
  ops.push(`${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
}

function pdfText(
  ops: string[],
  text: string,
  x: number,
  y: number,
  size: number,
  opts?: { font?: 'F1' | 'F2' | 'F3'; color?: [number, number, number] }
) {
  const font = opts?.font || 'F1';
  const [r, g, b] = opts?.color || [0.09, 0.07, 0.05];
  ops.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
  ops.push(`BT /${font} ${size.toFixed(1)} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${pdfEsc(text)}) Tj ET`);
}

function buildMultiPagePdfBuffer(pageStreams: string[]): Buffer {
  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Helvetica (F1), 4: Helvetica-Bold (F2), 5: Times-Bold (F3)
  const pageObjNums: number[] = [];
  let nextObj = 6;
  const pageEntries: Array<{ pageObj: number; contentObj: number; stream: string }> = [];
  for (const stream of pageStreams) {
    const pageObj = nextObj++;
    const contentObj = nextObj++;
    pageObjNums.push(pageObj);
    pageEntries.push({ pageObj, contentObj, stream });
  }

  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj`);
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>\nendobj`
  );
  objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj`);
  objects.push(`4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj`);
  objects.push(`5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold >>\nendobj`);

  for (const entry of pageEntries) {
    const streamBytes = Buffer.byteLength(entry.stream, 'latin1');
    objects.push(
      `${entry.pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${entry.contentObj} 0 R >>\nendobj`
    );
    objects.push(
      `${entry.contentObj} 0 obj\n<< /Length ${streamBytes} >>\nstream\n${entry.stream}\nendstream\nendobj`
    );
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${obj}\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

export function renderMonogramProductionSheetPdf(data: MonogramProductionSheetResult): Buffer {
  const PAGE_W = 595;
  const LEFT = 32;
  const RIGHT = PAGE_W - 32; // 563 -> usable width 531
  const TABLE_W = RIGHT - LEFT;

  // 7 crisp bordered columns spanning 531pt
  const cols = [
    { x: LEFT, w: 22, label: '#' },
    { x: LEFT + 22, w: 96, label: 'Order / Patron' },
    { x: LEFT + 118, w: 158, label: 'Piece & Colour Variant' },
    { x: LEFT + 276, w: 72, label: 'Initials' },
    { x: LEFT + 348, w: 74, label: 'Foil & Font' },
    { x: LEFT + 422, w: 69, label: 'Placement' },
    { x: LEFT + 491, w: 40, label: 'Qty/QC' }
  ];

  const JOBS_PER_PAGE = 11;
  const totalPages = Math.max(1, Math.ceil(data.jobs.length / JOBS_PER_PAGE));
  const pageStreams: string[] = [];

  for (let p = 0; p < totalPages; p++) {
    const ops: string[] = [];
    const slice = data.jobs.slice(p * JOBS_PER_PAGE, (p + 1) * JOBS_PER_PAGE);

    // Dark Atelier Banner
    pdfFillRect(ops, LEFT, 764, TABLE_W, 48, 0.133, 0.11, 0.086);
    pdfText(ops, 'BHARATVARSH LEATHERCRAFTS LLP  -  PUNE PRIMARY ATELIER', LEFT + 12, 797, 7.5, {
      font: 'F2',
      color: [0.83, 0.65, 0.45]
    });
    pdfText(ops, 'BESPOKE MONOGRAM & HOT-STAMPING PRODUCTION SHEET', LEFT + 12, 779, 12.5, {
      font: 'F3',
      color: [0.98, 0.97, 0.95]
    });
    pdfText(ops, `Batch: ${data.dateLabel}  |  Page ${p + 1} of ${totalPages}`, RIGHT - 165, 796, 7.5, {
      font: 'F1',
      color: [0.92, 0.89, 0.85]
    });
    pdfText(ops, `Queue: ${data.statusFilter === 'pending' ? 'Pending Workshop' : 'All Active'}`, RIGHT - 165, 784, 7.5, {
      font: 'F1',
      color: [0.92, 0.89, 0.85]
    });
    pdfText(ops, `Generated: ${data.generatedAtIst}`, RIGHT - 165, 772, 7.0, {
      font: 'F1',
      color: [0.83, 0.65, 0.45]
    });

    // Summary KPI strip
    const stripY = 724;
    const stripH = 34;
    pdfFillRect(ops, LEFT, stripY, TABLE_W, stripH, 0.98, 0.969, 0.949);
    pdfStrokeRect(ops, LEFT, stripY, TABLE_W, stripH, 0.25, 0.2, 0.16, 0.8);
    const stats = [
      { label: 'HOT-STAMP JOBS', value: `${data.summary.totalJobs}` },
      { label: 'TOTAL PIECES', value: `${data.summary.totalPieces}` },
      { label: '24K GOLD FOIL', value: `${data.summary.goldFoilCount} pcs` },
      { label: 'SILVER FOIL', value: `${data.summary.silverFoilCount} pcs` },
      { label: 'BLIND DEBOSS', value: `${data.summary.blindDebossCount} pcs` }
    ];
    const statW = TABLE_W / stats.length;
    stats.forEach((st, idx) => {
      const sx = LEFT + idx * statW;
      if (idx > 0) pdfLine(ops, sx, stripY, sx, stripY + stripH, 0.78, 0.73, 0.67, 0.5);
      pdfText(ops, st.label, sx + 8, stripY + 22, 6.8, { font: 'F2', color: [0.36, 0.3, 0.24] });
      pdfText(ops, st.value, sx + 8, stripY + 8, 10.5, { font: 'F2', color: [0.09, 0.07, 0.05] });
    });

    // Table Header
    const headerY = 696;
    const headerH = 22;
    pdfFillRect(ops, LEFT, headerY, TABLE_W, headerH, 0.937, 0.918, 0.886);
    pdfStrokeRect(ops, LEFT, headerY, TABLE_W, headerH, 0.25, 0.2, 0.16, 0.8);
    cols.forEach((c, idx) => {
      if (idx > 0) pdfLine(ops, c.x, headerY, c.x, headerY + headerH, 0.55, 0.5, 0.44, 0.6);
      pdfText(ops, c.label.toUpperCase(), c.x + 4, headerY + 8, 7.2, {
        font: 'F2',
        color: [0.13, 0.11, 0.09]
      });
    });

    // Rows
    let curTopY = headerY;
    if (slice.length === 0) {
      const emptyH = 44;
      const rowBottom = curTopY - emptyH;
      pdfStrokeRect(ops, LEFT, rowBottom, TABLE_W, emptyH, 0.72, 0.67, 0.61, 0.6);
      pdfText(
        ops,
        'No pending bespoke monogram jobs found for the selected workshop queue.',
        LEFT + 110,
        rowBottom + 18,
        9.0,
        { font: 'F1', color: [0.36, 0.3, 0.24] }
      );
      curTopY = rowBottom;
    } else {
      slice.forEach((job, localIdx) => {
        const globalIdx = p * JOBS_PER_PAGE + localIdx + 1;
        const rowH = 52;
        const rowBottom = curTopY - rowH;

        if (localIdx % 2 === 1) {
          pdfFillRect(ops, LEFT, rowBottom, TABLE_W, rowH, 0.988, 0.984, 0.976);
        }
        pdfStrokeRect(ops, LEFT, rowBottom, TABLE_W, rowH, 0.72, 0.67, 0.61, 0.55);
        cols.forEach((c, cIdx) => {
          if (cIdx > 0) pdfLine(ops, c.x, rowBottom, c.x, curTopY, 0.76, 0.71, 0.65, 0.45);
        });

        // Col 0: #
        pdfText(ops, `${globalIdx}`, cols[0].x + 6, curTopY - 22, 8.5, { font: 'F2' });

        // Col 1: Order / Patron
        pdfText(ops, job.orderNumber.slice(0, 18), cols[1].x + 4, curTopY - 14, 7.8, { font: 'F2' });
        pdfText(ops, job.customerName.slice(0, 20), cols[1].x + 4, curTopY - 26, 7.2, {
          font: 'F1',
          color: [0.32, 0.27, 0.22]
        });
        pdfText(ops, job.orderDateIst, cols[1].x + 4, curTopY - 38, 6.8, {
          font: 'F1',
          color: [0.45, 0.38, 0.32]
        });

        // Col 2: Piece & Colour Variant
        const nameLines = wrapText(job.productName, 30).slice(0, 2);
        nameLines.forEach((ln, li) => {
          pdfText(ops, ln, cols[2].x + 4, curTopY - 13 - li * 10, 7.8, { font: 'F2' });
        });
        pdfText(ops, `${job.colorName} | ${job.variantSku || job.sku}`.slice(0, 34), cols[2].x + 4, curTopY - 35, 6.9, {
          font: 'F1',
          color: [0.54, 0.27, 0.08]
        });
        pdfText(ops, job.leatherType.slice(0, 34), cols[2].x + 4, curTopY - 45, 6.5, {
          font: 'F1',
          color: [0.42, 0.36, 0.3]
        });

        // Col 3: Initials Box (prominent serif display)
        pdfFillRect(ops, cols[3].x + 6, rowBottom + 14, cols[3].w - 12, 26, 0.98, 0.969, 0.949);
        pdfStrokeRect(ops, cols[3].x + 6, rowBottom + 14, cols[3].w - 12, 26, 0.133, 0.11, 0.086, 0.9);
        pdfText(ops, job.monogramText.slice(0, 8), cols[3].x + 12, rowBottom + 23, 12.5, { font: 'F3' });

        // Col 4: Foil & Font
        pdfText(ops, job.foilLabel, cols[4].x + 4, curTopY - 19, 7.6, {
          font: 'F2',
          color: job.foilStyle === 'GOLD_FOIL' ? [0.57, 0.25, 0.05] : [0.18, 0.15, 0.12]
        });
        pdfText(ops, `Font: ${job.fontFamily}`, cols[4].x + 4, curTopY - 32, 7.0, {
          font: 'F1',
          color: [0.38, 0.32, 0.26]
        });

        // Col 5: Placement
        const placeLines = wrapText(job.placement, 14).slice(0, 3);
        placeLines.forEach((ln, li) => {
          pdfText(ops, ln, cols[5].x + 4, curTopY - 16 - li * 10, 7.2, { font: 'F1' });
        });

        // Col 6: Qty + QC Checkbox
        pdfText(ops, `Qty: ${job.quantity}`, cols[6].x + 6, curTopY - 16, 7.6, { font: 'F2' });
        pdfStrokeRect(ops, cols[6].x + 12, rowBottom + 12, 14, 14, 0.133, 0.11, 0.086, 0.9);

        curTopY = rowBottom;
      });
    }

    // Artisan Sign-Off Footer
    const footerY = 44;
    const footerH = 44;
    pdfFillRect(ops, LEFT, footerY, TABLE_W, footerH, 0.98, 0.969, 0.949);
    pdfStrokeRect(ops, LEFT, footerY, TABLE_W, footerH, 0.25, 0.2, 0.16, 0.7);
    const sigLabels = ['Master Artisan / Brass Die Operator', 'Foil Temp & Alignment QC Verified', 'Dispatch Supervisor Sign-Off'];
    const sigW = TABLE_W / 3;
    sigLabels.forEach((lbl, idx) => {
      const sx = LEFT + idx * sigW;
      if (idx > 0) pdfLine(ops, sx, footerY, sx, footerY + footerH, 0.78, 0.73, 0.67, 0.5);
      pdfLine(ops, sx + 12, footerY + 20, sx + sigW - 12, footerY + 20, 0.45, 0.38, 0.32, 0.6);
      pdfText(ops, lbl, sx + 12, footerY + 8, 6.8, { font: 'F1', color: [0.36, 0.3, 0.24] });
    });

    pageStreams.push(ops.join('\n'));
  }

  return buildMultiPagePdfBuffer(pageStreams);
}
