/**
 * GST-Compliant Tax Invoice & Credit Note Renderer
 * Produces deterministic standards-compliant binary PDF 1.4 documents AND print-ready HTML previews,
 * complete with the Bharatvarsh Leathercrafts LLP crest logo, Registered Office address, GSTIN,
 * and auto-filled patron phone & shipping/billing address details.
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import {
  Customer,
  CustomerAddress,
  DEFAULT_WARRANTY_OPTION,
  GSTInvoice,
  GSTCreditNote,
  Order,
  OrderItem,
  StoreManagementConfig
} from '../types/index.ts';

export const REGISTERED_OFFICE_ADDRESS_HTML =
  'NT2-1703, The Crown Greens, Plot 7, Hinjewadi Phase 2, Pune, Maharashtra \u2013 411057';
export const REGISTERED_OFFICE_ADDRESS_PDF =
  'NT2-1703, The Crown Greens, Plot 7, Hinjewadi Phase 2, Pune, Maharashtra - 411057';

export interface InvoiceRecipientFallback {
  customer?: Customer;
  defaultAddress?: CustomerAddress;
}

interface PdfImageResource {
  width: number;
  height: number;
  flateRgb: Buffer;
}

let cachedLogoDataUri: string | null | undefined = undefined;
let cachedLogoPdfImage: PdfImageResource | null | undefined = undefined;

function resolveLogoFilePath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'public', 'assets', 'logo.png'),
    path.resolve(process.cwd(), 'dist', 'assets', 'logo.png'),
    path.resolve(process.cwd(), 'public', 'assets', 'aistudio', 'Circular_with_Stitch_and_ring_Bharatvarsh_2405b0e7.png')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function getLogoDataUri(): string | null {
  if (cachedLogoDataUri !== undefined) return cachedLogoDataUri;
  try {
    const filePath = resolveLogoFilePath();
    if (!filePath) {
      cachedLogoDataUri = null;
      return null;
    }
    const buf = fs.readFileSync(filePath);
    cachedLogoDataUri = `data:image/png;base64,${buf.toString('base64')}`;
    return cachedLogoDataUri;
  } catch {
    cachedLogoDataUri = null;
    return null;
  }
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToPdfRgb(pngBuf: Buffer): PdfImageResource | null {
  try {
    const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (pngBuf.length < 33 || !pngBuf.subarray(0, 8).equals(PNG_SIG)) {
      return null;
    }

    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    const idatChunks: Buffer[] = [];

    while (offset + 8 <= pngBuf.length) {
      const length = pngBuf.readUInt32BE(offset);
      const type = pngBuf.subarray(offset + 4, offset + 8).toString('ascii');
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > pngBuf.length) break;
      const chunk = pngBuf.subarray(dataStart, dataEnd);

      if (type === 'IHDR') {
        width = chunk.readUInt32BE(0);
        height = chunk.readUInt32BE(4);
        bitDepth = chunk[8];
        colorType = chunk[9];
      } else if (type === 'IDAT') {
        idatChunks.push(chunk);
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4;
    }

    if (!width || !height || bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || idatChunks.length === 0) {
      return null;
    }

    const bpp = colorType === 6 ? 4 : 3;
    const stride = width * bpp;
    const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
    if (inflated.length < height * (stride + 1)) {
      return null;
    }

    const rawRgba = Buffer.alloc(height * stride);
    for (let y = 0; y < height; y++) {
      const filterType = inflated[y * (stride + 1)];
      const rowStart = y * (stride + 1) + 1;
      const outStart = y * stride;
      const prevStart = (y - 1) * stride;

      for (let x = 0; x < stride; x++) {
        const raw = inflated[rowStart + x];
        const a = x >= bpp ? rawRgba[outStart + x - bpp] : 0;
        const b = y > 0 ? rawRgba[prevStart + x] : 0;
        const c = x >= bpp && y > 0 ? rawRgba[prevStart + x - bpp] : 0;

        let val = raw;
        if (filterType === 1) val = (raw + a) & 0xff;
        else if (filterType === 2) val = (raw + b) & 0xff;
        else if (filterType === 3) val = (raw + Math.floor((a + b) / 2)) & 0xff;
        else if (filterType === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
        rawRgba[outStart + x] = val;
      }
    }

    // Composite onto warm parchment header background (#FAF7F2 -> 250, 247, 242)
    const bgR = 250;
    const bgG = 247;
    const bgB = 242;
    const rgbOut = Buffer.alloc(width * height * 3);
    for (let i = 0, j = 0; i < width * height; i++) {
      const srcIdx = i * bpp;
      const r = rawRgba[srcIdx];
      const g = rawRgba[srcIdx + 1];
      const b = rawRgba[srcIdx + 2];
      if (bpp === 4) {
        const alpha = rawRgba[srcIdx + 3] / 255;
        rgbOut[j++] = Math.round(r * alpha + bgR * (1 - alpha));
        rgbOut[j++] = Math.round(g * alpha + bgG * (1 - alpha));
        rgbOut[j++] = Math.round(b * alpha + bgB * (1 - alpha));
      } else {
        rgbOut[j++] = r;
        rgbOut[j++] = g;
        rgbOut[j++] = b;
      }
    }

    return {
      width,
      height,
      flateRgb: zlib.deflateSync(rgbOut)
    };
  } catch {
    return null;
  }
}

function getLogoPdfImage(): PdfImageResource | null {
  if (cachedLogoPdfImage !== undefined) return cachedLogoPdfImage;
  try {
    const filePath = resolveLogoFilePath();
    if (!filePath) {
      cachedLogoPdfImage = null;
      return null;
    }
    cachedLogoPdfImage = decodePngToPdfRgb(fs.readFileSync(filePath));
    return cachedLogoPdfImage;
  } catch {
    cachedLogoPdfImage = null;
    return null;
  }
}

function toPdfAscii(input: string): string {
  return String(input || '')
    .replace(/₹/g, 'Rs. ')
    .replace(/•/g, '-')
    .replace(/[–—]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E]/g, ' ');
}

function escapePdfString(input: string): string {
  return toPdfAscii(input)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function escapeHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInrAscii(n: number): string {
  return `Rs. ${Math.round(n).toLocaleString('en-IN')}`;
}

function formatNumInr(n: number): string {
  return Math.round(n).toLocaleString('en-IN');
}

function formatInrHtml(n: number): string {
  return `&#8377;${Math.round(n).toLocaleString('en-IN')}`;
}

function estimatePdfTextWidth(text: string, fontSize: number, bold = false): number {
  const ascii = toPdfAscii(text);
  let widthUnits = 0;
  for (let i = 0; i < ascii.length; i++) {
    const ch = ascii[i];
    if (ch === ' ') widthUnits += 0.28;
    else if ("ilI|!.,:;'`".includes(ch)) widthUnits += 0.28;
    else if ('frtj()[]-/\\'.includes(ch)) widthUnits += 0.36;
    else if ('WM@%'.includes(ch)) widthUnits += 0.88;
    else if (ch >= '0' && ch <= '9') widthUnits += 0.56;
    else if (ch >= 'A' && ch <= 'Z') widthUnits += 0.68;
    else widthUnits += 0.53;
  }
  return widthUnits * fontSize * (bold ? 1.05 : 1.0);
}

function wrapPdfText(text: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const clean = toPdfAscii(text).replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  const pushWordHard = (word: string) => {
    let part = '';
    for (let i = 0; i < word.length; i++) {
      const candidate = part + word[i];
      if (part && estimatePdfTextWidth(candidate, fontSize, bold) > maxWidth) {
        lines.push(part);
        part = word[i];
      } else {
        part = candidate;
      }
    }
    return part;
  };

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (estimatePdfTextWidth(candidate, fontSize, bold) <= maxWidth) {
      current = candidate;
    } else if (!current) {
      current = pushWordHard(word);
    } else {
      lines.push(current);
      if (estimatePdfTextWidth(word, fontSize, bold) <= maxWidth) {
        current = word;
      } else {
        current = pushWordHard(word);
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function resolveItemWarrantyDisplay(
  item: OrderItem,
  idx: number,
  orderRef: string
): { warrantyOption: string; warrantyRegId: string; isNoWarranty: boolean; summaryText: string } {
  const rawOption =
    typeof item.warrantyOption === 'string' && item.warrantyOption.trim()
      ? item.warrantyOption.trim()
      : DEFAULT_WARRANTY_OPTION;
  const isNoWarranty = rawOption.toLowerCase() === 'no warranty';
  const regId = isNoWarranty
    ? 'N/A'
    : typeof item.warrantyRegId === 'string' && item.warrantyRegId.trim()
    ? item.warrantyRegId.trim()
    : `WRN-${orderRef}-${String(idx + 1).padStart(2, '0')}`;
  const summaryText = isNoWarranty
    ? 'Warranty: No Warranty'
    : `Warranty: ${rawOption} | Reg ID: ${regId}`;
  return { warrantyOption: rawOption, warrantyRegId: regId, isNoWarranty, summaryText };
}

function computeItemTaxMetrics(item: OrderItem, fallbackGstPercent: number) {
  const lineTax = Math.max(0, Math.round(item.taxAmount || 0));
  const lineTotal =
    typeof item.lineTotal === 'number' && Number.isFinite(item.lineTotal)
      ? Math.max(0, Math.round(item.lineTotal))
      : Math.max(0, Math.round(item.unitPrice * item.quantity + lineTax));
  const lineTaxable = Math.max(0, lineTotal - lineTax);
  const rawPct =
    typeof item.gstRate === 'number' && Number.isFinite(item.gstRate)
      ? item.gstRate * 100
      : fallbackGstPercent;
  const gstPercent = Number(rawPct.toFixed(2));
  return { lineTaxable, lineTax, lineTotal, gstPercent };
}

function resolveRecipientDetails(
  invoice: GSTInvoice | undefined,
  order: Order | undefined,
  fallback?: InvoiceRecipientFallback
) {
  const addr = order?.shippingAddress || order?.billingAddress || fallback?.defaultAddress;
  const cust = fallback?.customer;
  const name =
    addr?.recipientName ||
    order?.customerName ||
    cust?.fullName ||
    'Valued Patron';
  const email = order?.customerEmail || cust?.email || '';
  const phone = order?.customerPhone || addr?.phone || cust?.phone || '';
  const street = addr?.street || cust?.address || '';
  const city = addr?.city || cust?.city || '';
  const state = addr?.state || cust?.state || invoice?.placeOfSupply || '';
  const pincode = addr?.pincode || cust?.pincode || '';
  const country = addr?.country || 'India';

  const addressParts = [
    street,
    [city, state].filter(Boolean).join(', '),
    pincode ? `PIN: ${pincode}` : '',
    country
  ].filter(Boolean);

  const companyName =
    String(order?.buyerCompanyName || invoice?.buyerCompanyName || '').trim();
  const buyerGstin =
    String(invoice?.customerGstin || order?.buyerGstin || '').trim().toUpperCase();

  return {
    name,
    companyName,
    buyerGstin,
    email,
    phone,
    street,
    city,
    state,
    pincode,
    country,
    formattedLine: addressParts.join(', ')
  };
}

/**
 * Serializes a single-page A4 PDF 1.4 document from raw PDF drawing operators with Helvetica / Helvetica-Bold
 * Type1 fonts and optional embedded Bharatvarsh crest logo XObject (/Im1).
 */
function serializeSinglePagePdf(ops: string[], logoImg: PdfImageResource | null): Buffer {
  const streamContent = ops.join('\n');
  const streamLen = Buffer.byteLength(streamContent, 'utf8');

  const xObjectDict = logoImg ? '/XObject << /Im1 7 0 R >> ' : '';
  const chunks: Buffer[] = [];
  const offsets: number[] = [0];
  let bytePos = 0;

  const pushStr = (s: string) => {
    const b = Buffer.from(s, 'utf8');
    chunks.push(b);
    bytePos += b.length;
  };
  const pushObjHeader = () => {
    offsets.push(bytePos);
  };

  pushStr('%PDF-1.4\n');

  pushObjHeader();
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  pushObjHeader();
  pushStr('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  pushObjHeader();
  pushStr(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> ${xObjectDict}>> /Contents 6 0 R >>\nendobj\n`
  );

  pushObjHeader();
  pushStr('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  pushObjHeader();
  pushStr('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n');

  pushObjHeader();
  pushStr(`6 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamContent}\nendstream\nendobj\n`);

  if (logoImg) {
    pushObjHeader();
    pushStr(
      `7 0 obj\n<< /Type /XObject /Subtype /Image /Width ${logoImg.width} /Height ${logoImg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${logoImg.flateRgb.length} >>\nstream\n`
    );
    chunks.push(logoImg.flateRgb);
    bytePos += logoImg.flateRgb.length;
    pushStr('\nendstream\nendobj\n');
  }

  const totalObjects = offsets.length - 1;
  const xrefPos = bytePos;
  pushStr(`xref\n0 ${totalObjects + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i <= totalObjects; i++) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  return Buffer.concat(chunks);
}

function pdfText(
  ops: string[],
  text: string,
  x: number,
  y: number,
  size: number,
  opts?: { bold?: boolean; color?: string; align?: 'left' | 'center' | 'right'; width?: number }
) {
  const bold = Boolean(opts?.bold);
  const color = opts?.color || '0.086 0.071 0.055';
  const align = opts?.align || 'left';
  let drawX = x;
  if (align !== 'left' && typeof opts?.width === 'number') {
    const textW = estimatePdfTextWidth(text, size, bold);
    if (align === 'center') {
      drawX = x + Math.max(0, (opts.width - textW) / 2);
    } else if (align === 'right') {
      drawX = x + Math.max(0, opts.width - textW);
    }
  }
  const font = bold ? '/F2' : '/F1';
  ops.push(`${color} rg`);
  ops.push('BT');
  ops.push(`${font} ${size.toFixed(2)} Tf`);
  ops.push(`${drawX.toFixed(2)} ${y.toFixed(2)} Td`);
  ops.push(`(${escapePdfString(text)}) Tj`);
  ops.push('ET');
}

function pdfFillRect(ops: string[], x: number, y: number, w: number, h: number, rgb: string) {
  ops.push(`${rgb} rg`);
  ops.push(`${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
}

function pdfStrokeRect(
  ops: string[],
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: string,
  lineWidth = 0.65
) {
  ops.push(`${rgb} RG`);
  ops.push(`${lineWidth.toFixed(2)} w`);
  ops.push(`${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
}

function pdfLine(
  ops: string[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rgb: string,
  lineWidth = 0.6
) {
  ops.push(`${rgb} RG`);
  ops.push(`${lineWidth.toFixed(2)} w`);
  ops.push(`${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
}

export function renderTaxInvoicePdf(
  invoice: GSTInvoice,
  order: Order | undefined,
  config: StoreManagementConfig,
  customerFallback?: InvoiceRecipientFallback
): Buffer {
  const logoImg = getLogoPdfImage();
  const gstRate = config.gstRatePercent || 18;
  const halfRate = Number((gstRate / 2).toFixed(2));
  const supplierGstin = invoice.supplierGstin || config.supplierGstin || '27AABCB1234F1Z8';
  const recipient = resolveRecipientDetails(invoice, order, customerFallback);
  const orderRef = order?.orderNumber || invoice.orderId;

  const ops: string[] = [];

  // Palette constants
  const INK_DARK = '0.086 0.071 0.055'; // #16120E
  const INK_MUTED = '0.361 0.302 0.243'; // #5C4D3E
  const ACCENT_BRONZE = '0.545 0.271 0.075'; // #8B4513
  const WARRANTY_INK = '0.431 0.216 0.051'; // #6E370D
  const FILL_PARCHMENT = '0.980 0.969 0.949'; // #FAF7F2
  const FILL_HEADER = '0.945 0.914 0.863'; // #F1E9DC
  const FILL_WARRANTY = '0.984 0.957 0.898'; // #FBF4E5
  const FILL_TOTAL_DARK = '0.133 0.110 0.086'; // #221C16
  const BORDER_LIGHT = '0.820 0.780 0.725'; // #D1C7B9
  const BORDER_DARK = '0.549 0.494 0.431'; // #8C7E6E
  const WHITE = '1 1 1';

  const PAGE_LEFT = 36;
  const PAGE_RIGHT = 559;
  const PAGE_WIDTH = PAGE_RIGHT - PAGE_LEFT; // 523 pt

  // 1. HEADER BANNER (y = 742..810)
  pdfFillRect(ops, PAGE_LEFT, 742, PAGE_WIDTH, 68, FILL_PARCHMENT);
  pdfStrokeRect(ops, PAGE_LEFT, 742, PAGE_WIDTH, 68, BORDER_LIGHT, 0.7);
  pdfLine(ops, PAGE_LEFT, 742, PAGE_RIGHT, 742, ACCENT_BRONZE, 1.5);

  if (logoImg) {
    ops.push('q');
    ops.push('48 0 0 48 44 752 cm');
    ops.push('/Im1 Do');
    ops.push('Q');
  }

  const brandX = logoImg ? 102 : 46;
  pdfText(ops, 'BHARATVARSH LEATHERCRAFTS LLP', brandX, 792, 13, { bold: true, color: INK_DARK });
  pdfText(ops, `Registered Office: ${REGISTERED_OFFICE_ADDRESS_PDF}`, brandX, 777, 7.3, { color: INK_MUTED });
  pdfText(
    ops,
    `Supplier GSTIN: ${supplierGstin}  |  State Code: 27 - Maharashtra`,
    brandX,
    763,
    8,
    { bold: true, color: ACCENT_BRONZE }
  );
  pdfText(ops, 'Primary Supply Hub: Pune, Maharashtra', brandX, 751, 7.2, { color: INK_MUTED });

  // Right-aligned invoice badge
  const rightColX = 415;
  const rightColW = PAGE_RIGHT - rightColX - 8;
  pdfText(ops, 'TAX INVOICE', rightColX, 793, 11.5, { bold: true, color: ACCENT_BRONZE, align: 'right', width: rightColW });
  pdfText(ops, 'ORIGINAL FOR RECIPIENT', rightColX, 781, 6.8, { bold: true, color: INK_MUTED, align: 'right', width: rightColW });
  pdfText(ops, invoice.invoiceNumber, rightColX, 767, 9.2, { bold: true, color: INK_DARK, align: 'right', width: rightColW });
  pdfText(
    ops,
    `Date: ${invoice.invoiceDate.slice(0, 10)} | ${invoice.status}`,
    rightColX,
    754,
    7.4,
    { color: INK_MUTED, align: 'right', width: rightColW }
  );

  // 2. BILLED TO & SUPPLY REFERENCE BOXES (y = 650..732)
  const infoBoxH = recipient.buyerGstin || recipient.companyName ? 82 : 72;
  const infoBoxY = 732 - infoBoxH;
  const halfBoxW = 256;
  const rightBoxX = PAGE_LEFT + halfBoxW + 11;

  // Left box: Billed & Shipped To
  pdfFillRect(ops, PAGE_LEFT, infoBoxY, halfBoxW, infoBoxH, FILL_PARCHMENT);
  pdfStrokeRect(ops, PAGE_LEFT, infoBoxY, halfBoxW, infoBoxH, BORDER_LIGHT, 0.7);
  pdfText(
    ops,
    recipient.buyerGstin ? 'BILLED & SHIPPED TO (B2B ITC)' : 'BILLED & SHIPPED TO',
    PAGE_LEFT + 8,
    infoBoxY + infoBoxH - 12,
    7.4,
    {
      bold: true,
      color: ACCENT_BRONZE
    }
  );
  let recY = infoBoxY + infoBoxH - 23;
  if (recipient.companyName) {
    const compLine = wrapPdfText(recipient.companyName, halfBoxW - 16, 8.6, true).slice(0, 1);
    pdfText(ops, compLine[0], PAGE_LEFT + 8, recY, 8.6, { bold: true, color: INK_DARK });
    recY -= 10.5;
  }
  if (recipient.buyerGstin) {
    pdfText(ops, `Buyer GSTIN: ${recipient.buyerGstin}`, PAGE_LEFT + 8, recY, 7.7, {
      bold: true,
      color: ACCENT_BRONZE
    });
    recY -= 10;
  }
  pdfText(
    ops,
    recipient.companyName ? `Attn: ${recipient.name}` : recipient.name,
    PAGE_LEFT + 8,
    recY,
    recipient.companyName ? 7.8 : 8.8,
    {
      bold: !recipient.companyName,
      color: INK_DARK
    }
  );
  recY -= 10;
  const contactLine = [recipient.email, recipient.phone ? `Ph: ${recipient.phone}` : '']
    .filter(Boolean)
    .join('  |  ');
  if (contactLine) {
    const contactWrapped = wrapPdfText(contactLine, halfBoxW - 16, 7.2, false).slice(0, 1);
    pdfText(ops, contactWrapped[0], PAGE_LEFT + 8, recY, 7.2, { color: INK_MUTED });
    recY -= 9.5;
  }
  const maxAddrLines = recipient.buyerGstin || recipient.companyName ? 2 : 3;
  const addrLines = wrapPdfText(recipient.formattedLine || invoice.placeOfSupply, halfBoxW - 16, 7.4, false).slice(
    0,
    maxAddrLines
  );
  for (const al of addrLines) {
    if (recY < infoBoxY + 4) break;
    pdfText(ops, al, PAGE_LEFT + 8, recY, 7.4, { color: INK_DARK });
    recY -= 9.2;
  }

  // Right box: Supply & Logistics Reference
  pdfFillRect(ops, rightBoxX, infoBoxY, halfBoxW, infoBoxH, FILL_PARCHMENT);
  pdfStrokeRect(ops, rightBoxX, infoBoxY, halfBoxW, infoBoxH, BORDER_LIGHT, 0.7);
  pdfText(ops, 'SUPPLY & LOGISTICS REFERENCE', rightBoxX + 8, infoBoxY + infoBoxH - 12, 7.4, {
    bold: true,
    color: ACCENT_BRONZE
  });
  pdfText(ops, `Order Reference: ${orderRef}`, rightBoxX + 8, infoBoxY + infoBoxH - 25, 8.2, {
    bold: true,
    color: INK_DARK
  });
  pdfText(
    ops,
    `Place of Supply: ${invoice.placeOfSupply}`,
    rightBoxX + 8,
    infoBoxY + infoBoxH - 37,
    7.8,
    { color: INK_DARK }
  );
  pdfText(
    ops,
    `Tax Regime: ${invoice.isInterState ? `Inter-State (IGST @ ${gstRate}%)` : `Intra-State (CGST @ ${halfRate}% + SGST @ ${halfRate}%)`}`,
    rightBoxX + 8,
    infoBoxY + infoBoxH - 49,
    7.5,
    { color: INK_MUTED }
  );
  pdfText(
    ops,
    `Courier / AWB: ${order?.courierPartner || 'SHIPROCKET'} | ${order?.awbNumber || 'Pending'}`,
    rightBoxX + 8,
    infoBoxY + infoBoxH - 61,
    7.5,
    { color: INK_MUTED }
  );
  if (recipient.buyerGstin) {
    pdfText(
      ops,
      'Supply Type: Regular B2B (Input Tax Credit Eligible)',
      rightBoxX + 8,
      infoBoxY + infoBoxH - 73,
      7.4,
      { bold: true, color: ACCENT_BRONZE }
    );
  }

  // 3. BORDERED 6-COLUMN ITEMIZED SCHEDULE TABLE
  const tableTitleY = infoBoxY - 14;
  pdfText(ops, 'ITEMIZED SUPPLY & WARRANTY REGISTRATION SCHEDULE', PAGE_LEFT, tableTitleY, 8.2, {
    bold: true,
    color: ACCENT_BRONZE
  });

  // 6 columns summing to 523 pt (42% / 8% / 12% / 13% / 12% / 13%)
  const cols = [
    { x: 36, w: 220, align: 'left' as const },   // Particular & Warranty Registration (42%)
    { x: 256, w: 42, align: 'center' as const }, // Qty (8%)
    { x: 298, w: 63, align: 'right' as const },  // Rate (Rs.) (12%)
    { x: 361, w: 68, align: 'right' as const },  // Amount / Taxable (Rs.) (13%)
    { x: 429, w: 63, align: 'right' as const },  // Tax (Rs.) (12%)
    { x: 492, w: 67, align: 'right' as const }   // Total Amount (Rs.) (13%)
  ];

  const tableTop = tableTitleY - 6;
  const headerH = 26;
  const headerBottom = tableTop - headerH;

  // Table header background
  pdfFillRect(ops, PAGE_LEFT, headerBottom, PAGE_WIDTH, headerH, FILL_HEADER);

  // Header labels
  const hTopY = tableTop - 11;
  const hSubY = tableTop - 20;
  pdfText(ops, 'Particular & Warranty Registration', cols[0].x + 5, hTopY - 3, 7.6, {
    bold: true,
    color: INK_DARK
  });
  pdfText(ops, 'Qty', cols[1].x + 3, hTopY - 3, 7.6, {
    bold: true,
    color: INK_DARK,
    align: 'center',
    width: cols[1].w - 6
  });
  pdfText(ops, 'Rate', cols[2].x + 4, hTopY, 7.5, {
    bold: true,
    color: INK_DARK,
    align: 'right',
    width: cols[2].w - 8
  });
  pdfText(ops, '(Rs.)', cols[2].x + 4, hSubY, 6.8, {
    color: INK_MUTED,
    align: 'right',
    width: cols[2].w - 8
  });
  pdfText(ops, 'Amount /', cols[3].x + 4, hTopY, 7.3, {
    bold: true,
    color: INK_DARK,
    align: 'right',
    width: cols[3].w - 8
  });
  pdfText(ops, 'Taxable (Rs.)', cols[3].x + 4, hSubY, 6.8, {
    color: INK_MUTED,
    align: 'right',
    width: cols[3].w - 8
  });
  pdfText(ops, 'Tax', cols[4].x + 4, hTopY, 7.5, {
    bold: true,
    color: INK_DARK,
    align: 'right',
    width: cols[4].w - 8
  });
  pdfText(ops, '(Rs. / %)', cols[4].x + 4, hSubY, 6.8, {
    color: INK_MUTED,
    align: 'right',
    width: cols[4].w - 8
  });
  pdfText(ops, 'Total', cols[5].x + 4, hTopY, 7.5, {
    bold: true,
    color: INK_DARK,
    align: 'right',
    width: cols[5].w - 8
  });
  pdfText(ops, 'Amount (Rs.)', cols[5].x + 4, hSubY, 6.8, {
    color: INK_MUTED,
    align: 'right',
    width: cols[5].w - 8
  });

  // Header bottom border
  pdfLine(ops, PAGE_LEFT, headerBottom, PAGE_RIGHT, headerBottom, BORDER_DARK, 0.85);

  const items = order?.items || [];
  let cursorY = headerBottom;
  const MIN_TABLE_BOTTOM = 235; // Leave comfortable room for Taxation Summary box (incl. Promo & Loyalty) & Statutory Footer

  if (items.length === 0) {
    const emptyH = 26;
    cursorY -= emptyH;
    pdfText(ops, 'No line items recorded for this invoice.', cols[0].x + 6, cursorY + 10, 8, {
      color: INK_MUTED
    });
    pdfLine(ops, PAGE_LEFT, cursorY, PAGE_RIGHT, cursorY, BORDER_LIGHT, 0.55);
  } else {
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      const { lineTaxable, lineTax, lineTotal, gstPercent } = computeItemTaxMetrics(it, gstRate);
      const warranty = resolveItemWarrantyDisplay(it, idx, orderRef);

      const titleStr = `${it.productName}${it.colorName ? ` [${it.colorName}]` : ''}`;
      const titleLines = wrapPdfText(titleStr, cols[0].w - 10, 8.1, true);

      const leatherLabel =
        it.leatherType === 'BIO_SUBSTITUTE_CACTUS' ? 'Bio-Cactus Leather' : 'Veg-Tanned Steerhide';
      const metaParts = [
        `SKU: ${it.variantSku || it.sku || 'N/A'}`,
        `HSN: ${it.hsnCode || '4202'}`,
        leatherLabel
      ];
      if (it.customization?.monogramInitials) {
        metaParts.push(
          `Monogram: "${it.customization.monogramInitials}" (${it.customization.foilType})`
        );
      }
      const metaLines = wrapPdfText(metaParts.join(' | '), cols[0].w - 10, 7.0, false);
      const warrantyLines = wrapPdfText(warranty.summaryText, cols[0].w - 16, 7.0, true);

      const titleH = titleLines.length * 10;
      const metaH = metaLines.length * 9;
      const warrantyBoxH = warrantyLines.length * 9 + 6;
      const rowH = Math.max(40, 8 + titleH + 2 + metaH + 4 + warrantyBoxH + 6);

      if (cursorY - rowH < MIN_TABLE_BOTTOM) {
        const noticeH = 18;
        cursorY -= noticeH;
        pdfText(
          ops,
          `+ ${items.length - idx} additional item(s) — see full digital invoice schedule.`,
          cols[0].x + 6,
          cursorY + 6,
          7.3,
          { color: INK_MUTED }
        );
        pdfLine(ops, PAGE_LEFT, cursorY, PAGE_RIGHT, cursorY, BORDER_LIGHT, 0.55);
        break;
      }

      const rowTop = cursorY;
      const rowBottom = cursorY - rowH;

      // Subtle alternating tint on even rows
      if (idx % 2 === 1) {
        pdfFillRect(ops, PAGE_LEFT, rowBottom, PAGE_WIDTH, rowH, '0.992 0.988 0.980');
      }

      // Col 1: Particular & Warranty Registration
      let textY = rowTop - 11;
      for (const tl of titleLines) {
        pdfText(ops, tl, cols[0].x + 5, textY, 8.1, { bold: true, color: INK_DARK });
        textY -= 10;
      }
      textY -= 1;
      for (const ml of metaLines) {
        pdfText(ops, ml, cols[0].x + 5, textY, 7.0, { color: INK_MUTED });
        textY -= 9;
      }
      // Tinted Warranty Registration sub-box
      const wBoxBottom = rowBottom + 5;
      pdfFillRect(ops, cols[0].x + 5, wBoxBottom, cols[0].w - 10, warrantyBoxH, FILL_WARRANTY);
      pdfStrokeRect(ops, cols[0].x + 5, wBoxBottom, cols[0].w - 10, warrantyBoxH, '0.875 0.788 0.608', 0.45);
      // Left bronze accent bar on warranty box
      pdfFillRect(ops, cols[0].x + 5, wBoxBottom, 2.2, warrantyBoxH, ACCENT_BRONZE);
      let wTextY = wBoxBottom + warrantyBoxH - 9.5;
      for (const wl of warrantyLines) {
        pdfText(ops, wl, cols[0].x + 10, wTextY, 7.0, { bold: true, color: WARRANTY_INK });
        wTextY -= 9;
      }

      // Cols 2–6 numeric values aligned cleanly near top of row
      const numY = rowTop - 13;
      pdfText(ops, String(it.quantity), cols[1].x + 3, numY, 8.2, {
        bold: true,
        color: INK_DARK,
        align: 'center',
        width: cols[1].w - 6
      });
      pdfText(ops, formatNumInr(it.unitPrice), cols[2].x + 4, numY, 8.0, {
        color: INK_DARK,
        align: 'right',
        width: cols[2].w - 8
      });
      pdfText(ops, formatNumInr(lineTaxable), cols[3].x + 4, numY, 8.0, {
        color: INK_DARK,
        align: 'right',
        width: cols[3].w - 8
      });
      pdfText(ops, formatNumInr(lineTax), cols[4].x + 4, numY, 8.0, {
        color: INK_DARK,
        align: 'right',
        width: cols[4].w - 8
      });
      pdfText(ops, `GST ${gstPercent}%`, cols[4].x + 4, numY - 10, 6.7, {
        color: INK_MUTED,
        align: 'right',
        width: cols[4].w - 8
      });
      pdfText(ops, formatNumInr(lineTotal), cols[5].x + 4, numY, 8.3, {
        bold: true,
        color: INK_DARK,
        align: 'right',
        width: cols[5].w - 8
      });

      // Row horizontal grid divider
      pdfLine(ops, PAGE_LEFT, rowBottom, PAGE_RIGHT, rowBottom, BORDER_LIGHT, 0.55);
      cursorY = rowBottom;
    }
  }

  const tableBottom = cursorY;

  // Draw vertical column grid lines across entire table (header + body)
  for (let c = 1; c < cols.length; c++) {
    pdfLine(ops, cols[c].x, tableTop, cols[c].x, tableBottom, BORDER_LIGHT, 0.55);
  }
  // Crisp outer table border
  pdfStrokeRect(ops, PAGE_LEFT, tableBottom, PAGE_WIDTH, tableTop - tableBottom, BORDER_DARK, 0.85);

  // 4. RIGHT-ALIGNED BORDERED TAXATION & VALUE SUMMARY BOX
  const summaryW = 256;
  const summaryX = PAGE_RIGHT - summaryW; // 303
  const summaryTop = tableBottom - 12;

  const summaryRows: Array<{ label: string; value: string; bold?: boolean; muted?: boolean }> = [];
  const hasPromoDiscount = Boolean(order && Number(order.discountAmount || 0) > 0);
  const hasLoyaltyDiscount = Boolean(order && Number(order.loyaltyDiscountAmount || 0) > 0);
  if (order && (hasPromoDiscount || hasLoyaltyDiscount)) {
    summaryRows.push({
      label: 'Subtotal',
      value: formatInrAscii(order.subtotal),
      muted: true
    });
  }
  if (order && hasPromoDiscount) {
    summaryRows.push({
      label: `Privilege Discount (${order.discountCode || 'PROMO'})`,
      value: `-${formatInrAscii(order.discountAmount)}`,
      muted: true
    });
  }
  if (order && hasLoyaltyDiscount) {
    const redeemedPts = order.loyaltyPointsRedeemed || order.loyaltyDiscountAmount || 0;
    summaryRows.push({
      label: `Loyalty Credit (${redeemedPts} pts)`,
      value: `-${formatInrAscii(order.loyaltyDiscountAmount || 0)}`,
      muted: true
    });
  }
  summaryRows.push({
    label: 'Taxable Value',
    value: formatInrAscii(invoice.taxableValue),
    bold: true
  });
  if (invoice.isInterState) {
    summaryRows.push({
      label: `IGST @ ${gstRate}%`,
      value: formatInrAscii(invoice.igstAmount)
    });
  } else {
    summaryRows.push({
      label: `CGST @ ${halfRate}%`,
      value: formatInrAscii(invoice.cgstAmount)
    });
    summaryRows.push({
      label: `SGST @ ${halfRate}%`,
      value: formatInrAscii(invoice.sgstAmount)
    });
  }

  const sHeaderH = 19;
  const sRowH = 16.5;
  const sGrandH = 22;
  const sTotalH = sHeaderH + summaryRows.length * sRowH + sGrandH;
  const summaryBottom = summaryTop - sTotalH;

  // Box background
  pdfFillRect(ops, summaryX, summaryBottom, summaryW, sTotalH, WHITE);
  // Header strip
  pdfFillRect(ops, summaryX, summaryTop - sHeaderH, summaryW, sHeaderH, FILL_HEADER);
  pdfText(ops, 'TAXATION & VALUE SUMMARY', summaryX + 8, summaryTop - 13, 7.8, {
    bold: true,
    color: ACCENT_BRONZE
  });
  pdfLine(ops, summaryX, summaryTop - sHeaderH, summaryX + summaryW, summaryTop - sHeaderH, BORDER_DARK, 0.7);

  let sY = summaryTop - sHeaderH;
  for (const r of summaryRows) {
    sY -= sRowH;
    pdfText(ops, r.label, summaryX + 8, sY + 5, 8.0, {
      bold: r.bold,
      color: r.muted ? INK_MUTED : INK_DARK
    });
    pdfText(ops, r.value, summaryX + 8, sY + 5, 8.1, {
      bold: r.bold,
      color: r.muted ? INK_MUTED : INK_DARK,
      align: 'right',
      width: summaryW - 16
    });
    pdfLine(ops, summaryX, sY, summaryX + summaryW, sY, BORDER_LIGHT, 0.5);
  }

  // Grand Total footer band
  pdfFillRect(ops, summaryX, summaryBottom, summaryW, sGrandH, FILL_TOTAL_DARK);
  pdfText(ops, 'TOTAL TAX INVOICE AMOUNT', summaryX + 8, summaryBottom + 7.5, 8.2, {
    bold: true,
    color: WHITE
  });
  pdfText(ops, formatInrAscii(invoice.totalInvoiceAmount), summaryX + 8, summaryBottom + 7.5, 9.2, {
    bold: true,
    color: WHITE,
    align: 'right',
    width: summaryW - 16
  });

  // Outer summary box border
  pdfStrokeRect(ops, summaryX, summaryBottom, summaryW, sTotalH, BORDER_DARK, 0.85);

  // Left-side Invoice Compliance & Warranty Registry Note alongside Summary Box
  const leftNoteW = summaryX - PAGE_LEFT - 11; // 256
  pdfFillRect(ops, PAGE_LEFT, summaryBottom, leftNoteW, sTotalH, FILL_PARCHMENT);
  pdfStrokeRect(ops, PAGE_LEFT, summaryBottom, leftNoteW, sTotalH, BORDER_LIGHT, 0.7);
  pdfText(ops, 'WARRANTY & GST COMPLIANCE', PAGE_LEFT + 8, summaryTop - 13, 7.5, {
    bold: true,
    color: ACCENT_BRONZE
  });
  const noteText =
    'Each eligible leather commission carries the warranty coverage and unique Registration ID (WRN) listed in the schedule above. Retain this Tax Invoice for My Atelier warranty claims.';
  const noteLines = wrapPdfText(noteText, leftNoteW - 16, 7.3, false);
  let nY = summaryTop - 27;
  for (const nl of noteLines) {
    if (nY < summaryBottom + 20) break;
    pdfText(ops, nl, PAGE_LEFT + 8, nY, 7.3, { color: INK_MUTED });
    nY -= 9.5;
  }
  pdfText(
    ops,
    `State Code: 27 (Maharashtra) | Currency: INR`,
    PAGE_LEFT + 8,
    summaryBottom + 8,
    7.2,
    { bold: true, color: INK_DARK }
  );

  // 5. STATUTORY DECLARATION FOOTER (no hardcoded warranty wording)
  const footerRuleY = 76;
  pdfLine(ops, PAGE_LEFT, footerRuleY, PAGE_RIGHT, footerRuleY, ACCENT_BRONZE, 0.9);
  const declText =
    'Statutory Declaration: Certified true & correct under Section 31 of the CGST Act, 2017. All particulars, HSN classifications, tax computations, and applicable warranty registrations stated above are true and binding.';
  const declLines = wrapPdfText(declText, 368, 7.2, false);
  let fY = footerRuleY - 12;
  for (const dl of declLines) {
    pdfText(ops, dl, PAGE_LEFT, fY, 7.2, { color: INK_MUTED });
    fY -= 9.5;
  }

  const sigX = 415;
  const sigW = PAGE_RIGHT - sigX;
  pdfText(ops, 'Authorized Signatory', sigX, footerRuleY - 14, 7.6, {
    color: INK_MUTED,
    align: 'right',
    width: sigW
  });
  pdfText(ops, 'Bharatvarsh Leathercrafts LLP', sigX, footerRuleY - 26, 8.2, {
    bold: true,
    color: INK_DARK,
    align: 'right',
    width: sigW
  });

  return serializeSinglePagePdf(ops, logoImg);
}

function buildCreditNoteScheduleRows(
  creditNote: GSTCreditNote,
  order: Order | undefined,
  fallbackGstPercent: number
): Array<{
  title: string;
  colorName?: string;
  sku: string;
  hsnCode: string;
  leatherLabel: string;
  monogramText?: string;
  quantity: number;
  unitPrice: number;
  taxableReversed: number;
  taxReversed: number;
  gstPercent: number;
  creditTotal: number;
}> {
  const items = order?.items || [];
  if (items.length === 0) {
    return [
      {
        title: `GST Credit Note Adjustment (${creditNote.reason.replace(/_/g, ' ')})`,
        sku: creditNote.originalInvoiceNumber,
        hsnCode: '4202',
        leatherLabel: 'Section 34 Tax Reversal',
        quantity: 1,
        unitPrice: creditNote.taxableValue,
        taxableReversed: creditNote.taxableValue,
        taxReversed: creditNote.cgstAmount + creditNote.sgstAmount + creditNote.igstAmount,
        gstPercent: fallbackGstPercent,
        creditTotal: creditNote.totalCreditAmount
      }
    ];
  }

  const baseMetrics = items.map((it) => computeItemTaxMetrics(it, fallbackGstPercent));
  const sumBaseTaxable = baseMetrics.reduce((s, m) => s + m.lineTaxable, 0);
  const sumBaseTax = baseMetrics.reduce((s, m) => s + m.lineTax, 0);
  const targetTaxable = Math.max(0, Math.round(creditNote.taxableValue));
  const targetTax = Math.max(
    0,
    Math.round(creditNote.cgstAmount + creditNote.sgstAmount + creditNote.igstAmount)
  );
  const scaleTaxable = sumBaseTaxable > 0 ? targetTaxable / sumBaseTaxable : 1;
  const scaleTax = sumBaseTax > 0 ? targetTax / sumBaseTax : 1;

  let remTaxable = targetTaxable;
  let remTax = targetTax;

  return items.map((it, idx) => {
    const m = baseMetrics[idx];
    const isLast = idx === items.length - 1;
    const taxableReversed = isLast
      ? Math.max(0, remTaxable)
      : Math.min(remTaxable, Math.max(0, Math.round(m.lineTaxable * scaleTaxable)));
    const taxReversed = isLast
      ? Math.max(0, remTax)
      : Math.min(remTax, Math.max(0, Math.round(m.lineTax * scaleTax)));
    remTaxable -= taxableReversed;
    remTax -= taxReversed;

    return {
      title: it.productName,
      colorName: it.colorName,
      sku: it.variantSku || it.sku || 'N/A',
      hsnCode: it.hsnCode || '4202',
      leatherLabel:
        it.leatherType === 'BIO_SUBSTITUTE_CACTUS' ? 'Bio-Cactus Leather' : 'Veg-Tanned Steerhide',
      monogramText: it.customization?.monogramInitials
        ? `"${it.customization.monogramInitials}" (${it.customization.foilType})`
        : undefined,
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      taxableReversed,
      taxReversed,
      gstPercent: m.gstPercent,
      creditTotal: taxableReversed + taxReversed
    };
  });
}

export function renderCreditNotePdf(
  creditNote: GSTCreditNote,
  invoice: GSTInvoice | undefined,
  order: Order | undefined,
  config: StoreManagementConfig,
  customerFallback?: InvoiceRecipientFallback
): Buffer {
  const logoImg = getLogoPdfImage();
  const gstRate = config.gstRatePercent || 18;
  const halfRate = Number((gstRate / 2).toFixed(2));
  const supplierGstin = invoice?.supplierGstin || config.supplierGstin || '27AABCB1234F1Z8';
  const recipient = resolveRecipientDetails(invoice, order, customerFallback);
  const orderRef = order?.orderNumber || creditNote.orderId;
  const isInterState = creditNote.igstAmount > 0 || Boolean(invoice?.isInterState);
  const placeOfSupply = invoice?.placeOfSupply || recipient.state || 'Maharashtra';

  const ops: string[] = [];

  // Palette constants (Crimson-burgundy credit note accents with exact Tax Invoice table parity)
  const INK_DARK = '0.086 0.071 0.055'; // #16120E
  const INK_MUTED = '0.361 0.302 0.243'; // #5C4D3E
  const ACCENT_CRIMSON = '0.600 0.106 0.106'; // #991B1B
  const CREDIT_INK = '0.498 0.114 0.114'; // #7F1D1D
  const FILL_PARCHMENT = '0.980 0.969 0.949'; // #FAF7F2
  const FILL_HEADER = '0.969 0.910 0.910'; // #F7E8E8
  const FILL_SUB_TAG = '0.992 0.949 0.949'; // #FDF2F2
  const FILL_TOTAL_DARK = '0.498 0.114 0.114'; // #7F1D1D
  const BORDER_LIGHT = '0.847 0.776 0.776'; // #D8C6C6
  const BORDER_DARK = '0.600 0.360 0.360'; // #995C5C
  const WHITE = '1 1 1';

  const PAGE_LEFT = 36;
  const PAGE_RIGHT = 559;
  const PAGE_WIDTH = PAGE_RIGHT - PAGE_LEFT; // 523 pt

  // 1. HEADER BANNER (y = 742..810)
  pdfFillRect(ops, PAGE_LEFT, 742, PAGE_WIDTH, 68, FILL_PARCHMENT);
  pdfStrokeRect(ops, PAGE_LEFT, 742, PAGE_WIDTH, 68, BORDER_LIGHT, 0.7);
  pdfLine(ops, PAGE_LEFT, 742, PAGE_RIGHT, 742, ACCENT_CRIMSON, 1.5);

  if (logoImg) {
    ops.push('q');
    ops.push('48 0 0 48 44 752 cm');
    ops.push('/Im1 Do');
    ops.push('Q');
  }

  const brandX = logoImg ? 102 : 46;
  pdfText(ops, 'BHARATVARSH LEATHERCRAFTS LLP', brandX, 792, 13, { bold: true, color: INK_DARK });
  pdfText(ops, `Registered Office: ${REGISTERED_OFFICE_ADDRESS_PDF}`, brandX, 777, 7.3, { color: INK_MUTED });
  pdfText(
    ops,
    `Supplier GSTIN: ${supplierGstin}  |  State Code: 27 - Maharashtra`,
    brandX,
    763,
    8,
    { bold: true, color: ACCENT_CRIMSON }
  );
  pdfText(ops, 'Primary Supply Hub: Pune, Maharashtra', brandX, 751, 7.2, { color: INK_MUTED });

  // Right-aligned Credit Note badge
  const rightColX = 398;
  const rightColW = PAGE_RIGHT - rightColX - 8;
  pdfText(ops, 'GST CREDIT NOTE', rightColX, 793, 11.5, { bold: true, color: ACCENT_CRIMSON, align: 'right', width: rightColW });
  pdfText(ops, 'SECTION 34 - CGST ACT, 2017', rightColX, 781, 6.7, { bold: true, color: INK_MUTED, align: 'right', width: rightColW });
  pdfText(ops, creditNote.creditNoteNumber, rightColX, 767, 9.2, { bold: true, color: INK_DARK, align: 'right', width: rightColW });
  pdfText(
    ops,
    `Issued: ${creditNote.issuedAt.slice(0, 10)} | ${creditNote.reason}`,
    rightColX,
    754,
    7.2,
    { color: INK_MUTED, align: 'right', width: rightColW }
  );

  // 2. RECIPIENT & ORIGINAL INVOICE REFERENCE BOXES
  const infoBoxH = recipient.buyerGstin || recipient.companyName ? 82 : 72;
  const infoBoxY = 732 - infoBoxH;
  const halfBoxW = 256;
  const rightBoxX = PAGE_LEFT + halfBoxW + 11;

  // Left box: Recipient / Patron Details
  pdfFillRect(ops, PAGE_LEFT, infoBoxY, halfBoxW, infoBoxH, FILL_PARCHMENT);
  pdfStrokeRect(ops, PAGE_LEFT, infoBoxY, halfBoxW, infoBoxH, BORDER_LIGHT, 0.7);
  pdfText(
    ops,
    recipient.buyerGstin ? 'CREDIT ISSUED TO (B2B REGISTERED)' : 'PATRON BILLING & RETURN ADDRESS',
    PAGE_LEFT + 8,
    infoBoxY + infoBoxH - 12,
    7.3,
    { bold: true, color: ACCENT_CRIMSON }
  );
  let recY = infoBoxY + infoBoxH - 23;
  if (recipient.companyName) {
    const compLine = wrapPdfText(recipient.companyName, halfBoxW - 16, 8.6, true).slice(0, 1);
    pdfText(ops, compLine[0], PAGE_LEFT + 8, recY, 8.6, { bold: true, color: INK_DARK });
    recY -= 10.5;
  }
  if (recipient.buyerGstin) {
    pdfText(ops, `Buyer GSTIN: ${recipient.buyerGstin}`, PAGE_LEFT + 8, recY, 7.7, {
      bold: true,
      color: ACCENT_CRIMSON
    });
    recY -= 10;
  }
  pdfText(
    ops,
    recipient.companyName ? `Attn: ${recipient.name}` : recipient.name,
    PAGE_LEFT + 8,
    recY,
    recipient.companyName ? 7.8 : 8.8,
    { bold: !recipient.companyName, color: INK_DARK }
  );
  recY -= 10;
  const contactLine = [recipient.email, recipient.phone ? `Ph: ${recipient.phone}` : '']
    .filter(Boolean)
    .join('  |  ');
  if (contactLine) {
    const contactWrapped = wrapPdfText(contactLine, halfBoxW - 16, 7.2, false).slice(0, 1);
    pdfText(ops, contactWrapped[0], PAGE_LEFT + 8, recY, 7.2, { color: INK_MUTED });
    recY -= 9.5;
  }
  const maxAddrLines = recipient.buyerGstin || recipient.companyName ? 2 : 3;
  const addrLines = wrapPdfText(recipient.formattedLine || placeOfSupply, halfBoxW - 16, 7.4, false).slice(
    0,
    maxAddrLines
  );
  for (const al of addrLines) {
    if (recY < infoBoxY + 4) break;
    pdfText(ops, al, PAGE_LEFT + 8, recY, 7.4, { color: INK_DARK });
    recY -= 9.2;
  }

  // Right box: Original Invoice & Return Reference
  pdfFillRect(ops, rightBoxX, infoBoxY, halfBoxW, infoBoxH, FILL_PARCHMENT);
  pdfStrokeRect(ops, rightBoxX, infoBoxY, halfBoxW, infoBoxH, BORDER_LIGHT, 0.7);
  pdfText(ops, 'ORIGINAL INVOICE & RETURN REFERENCE', rightBoxX + 8, infoBoxY + infoBoxH - 12, 7.3, {
    bold: true,
    color: ACCENT_CRIMSON
  });
  pdfText(ops, `Original Tax Invoice: ${creditNote.originalInvoiceNumber}`, rightBoxX + 8, infoBoxY + infoBoxH - 25, 8.1, {
    bold: true,
    color: INK_DARK
  });
  pdfText(
    ops,
    `Order Ref: ${orderRef}${invoice?.invoiceDate ? ` | Inv Date: ${invoice.invoiceDate.slice(0, 10)}` : ''}`,
    rightBoxX + 8,
    infoBoxY + infoBoxH - 37,
    7.5,
    { color: INK_DARK }
  );
  pdfText(
    ops,
    `Place of Supply: ${placeOfSupply} (${isInterState ? `IGST @ ${gstRate}%` : `CGST @ ${halfRate}% + SGST @ ${halfRate}%`})`,
    rightBoxX + 8,
    infoBoxY + infoBoxH - 49,
    7.4,
    { color: INK_MUTED }
  );
  pdfText(
    ops,
    `Return Reason Classification: ${creditNote.reason}`,
    rightBoxX + 8,
    infoBoxY + infoBoxH - 61,
    7.5,
    { bold: true, color: CREDIT_INK }
  );
  if (recipient.buyerGstin) {
    pdfText(
      ops,
      'GSTR-1 Table 9B: CDNR (Registered B2B Credit Note)',
      rightBoxX + 8,
      infoBoxY + infoBoxH - 73,
      7.3,
      { bold: true, color: ACCENT_CRIMSON }
    );
  }

  // 3. BORDERED 6-COLUMN ITEMIZED CREDIT SCHEDULE TABLE (exact parity with Tax Invoice)
  const tableTitleY = infoBoxY - 14;
  pdfText(ops, 'ITEMIZED CREDIT ADJUSTMENT & TAX REVERSAL SCHEDULE', PAGE_LEFT, tableTitleY, 8.2, {
    bold: true,
    color: ACCENT_CRIMSON
  });

  const cols = [
    { x: 36, w: 220, align: 'left' as const },   // Particular & Original Supply Ref (42%)
    { x: 256, w: 42, align: 'center' as const }, // Qty (8%)
    { x: 298, w: 63, align: 'right' as const },  // Rate (Rs.) (12%)
    { x: 361, w: 68, align: 'right' as const },  // Taxable Reversed (Rs.) (13%)
    { x: 429, w: 63, align: 'right' as const },  // Tax Reversed (Rs.) (12%)
    { x: 492, w: 67, align: 'right' as const }   // Credit Total (Rs.) (13%)
  ];

  const tableTop = tableTitleY - 6;
  const headerH = 26;
  const headerBottom = tableTop - headerH;

  pdfFillRect(ops, PAGE_LEFT, headerBottom, PAGE_WIDTH, headerH, FILL_HEADER);

  const hTopY = tableTop - 11;
  const hSubY = tableTop - 20;
  pdfText(ops, 'Particular & Original Supply Reference', cols[0].x + 5, hTopY - 3, 7.6, {
    bold: true,
    color: INK_DARK
  });
  pdfText(ops, 'Qty', cols[1].x + 3, hTopY - 3, 7.6, {
    bold: true,
    color: INK_DARK,
    align: 'center',
    width: cols[1].w - 6
  });
  pdfText(ops, 'Rate', cols[2].x + 4, hTopY, 7.5, {
    bold: true,
    color: INK_DARK,
    align: 'right',
    width: cols[2].w - 8
  });
  pdfText(ops, '(Rs.)', cols[2].x + 4, hSubY, 6.8, {
    color: INK_MUTED,
    align: 'right',
    width: cols[2].w - 8
  });
  pdfText(ops, 'Taxable', cols[3].x + 4, hTopY, 7.3, {
    bold: true,
    color: INK_DARK,
    align: 'right',
    width: cols[3].w - 8
  });
  pdfText(ops, 'Reversed (Rs.)', cols[3].x + 4, hSubY, 6.7, {
    color: INK_MUTED,
    align: 'right',
    width: cols[3].w - 8
  });
  pdfText(ops, 'Tax Rev.', cols[4].x + 4, hTopY, 7.5, {
    bold: true,
    color: INK_DARK,
    align: 'right',
    width: cols[4].w - 8
  });
  pdfText(ops, '(Rs. / %)', cols[4].x + 4, hSubY, 6.8, {
    color: INK_MUTED,
    align: 'right',
    width: cols[4].w - 8
  });
  pdfText(ops, 'Credit', cols[5].x + 4, hTopY, 7.5, {
    bold: true,
    color: INK_DARK,
    align: 'right',
    width: cols[5].w - 8
  });
  pdfText(ops, 'Total (Rs.)', cols[5].x + 4, hSubY, 6.8, {
    color: INK_MUTED,
    align: 'right',
    width: cols[5].w - 8
  });

  pdfLine(ops, PAGE_LEFT, headerBottom, PAGE_RIGHT, headerBottom, BORDER_DARK, 0.85);

  const scheduleRows = buildCreditNoteScheduleRows(creditNote, order, gstRate);
  let cursorY = headerBottom;
  const MIN_TABLE_BOTTOM = 220;

  for (let idx = 0; idx < scheduleRows.length; idx++) {
    const row = scheduleRows[idx];
    const titleStr = `${row.title}${row.colorName ? ` [${row.colorName}]` : ''}`;
    const titleLines = wrapPdfText(titleStr, cols[0].w - 10, 8.1, true);

    const metaParts = [`SKU: ${row.sku}`, `HSN: ${row.hsnCode}`, row.leatherLabel];
    if (row.monogramText) metaParts.push(`Monogram: ${row.monogramText}`);
    const metaLines = wrapPdfText(metaParts.join(' | '), cols[0].w - 10, 7.0, false);

    const refSubText = `Reversal against ${creditNote.originalInvoiceNumber} | Reason: ${creditNote.reason}`;
    const refLines = wrapPdfText(refSubText, cols[0].w - 16, 6.9, true);

    const titleH = titleLines.length * 10;
    const metaH = metaLines.length * 9;
    const refBoxH = refLines.length * 9 + 6;
    const rowH = Math.max(40, 8 + titleH + 2 + metaH + 4 + refBoxH + 6);

    if (cursorY - rowH < MIN_TABLE_BOTTOM) {
      const noticeH = 18;
      cursorY -= noticeH;
      pdfText(
        ops,
        `+ ${scheduleRows.length - idx} additional line(s) — see full digital credit note.`,
        cols[0].x + 6,
        cursorY + 6,
        7.3,
        { color: INK_MUTED }
      );
      pdfLine(ops, PAGE_LEFT, cursorY, PAGE_RIGHT, cursorY, BORDER_LIGHT, 0.55);
      break;
    }

    const rowTop = cursorY;
    const rowBottom = cursorY - rowH;

    if (idx % 2 === 1) {
      pdfFillRect(ops, PAGE_LEFT, rowBottom, PAGE_WIDTH, rowH, '0.996 0.986 0.986');
    }

    let textY = rowTop - 11;
    for (const tl of titleLines) {
      pdfText(ops, tl, cols[0].x + 5, textY, 8.1, { bold: true, color: INK_DARK });
      textY -= 10;
    }
    textY -= 1;
    for (const ml of metaLines) {
      pdfText(ops, ml, cols[0].x + 5, textY, 7.0, { color: INK_MUTED });
      textY -= 9;
    }
    const rBoxBottom = rowBottom + 5;
    pdfFillRect(ops, cols[0].x + 5, rBoxBottom, cols[0].w - 10, refBoxH, FILL_SUB_TAG);
    pdfStrokeRect(ops, cols[0].x + 5, rBoxBottom, cols[0].w - 10, refBoxH, '0.910 0.745 0.745', 0.45);
    pdfFillRect(ops, cols[0].x + 5, rBoxBottom, 2.2, refBoxH, ACCENT_CRIMSON);
    let rTextY = rBoxBottom + refBoxH - 9.5;
    for (const rl of refLines) {
      pdfText(ops, rl, cols[0].x + 10, rTextY, 6.9, { bold: true, color: CREDIT_INK });
      rTextY -= 9;
    }

    const numY = rowTop - 13;
    pdfText(ops, String(row.quantity), cols[1].x + 3, numY, 8.2, {
      bold: true,
      color: INK_DARK,
      align: 'center',
      width: cols[1].w - 6
    });
    pdfText(ops, formatNumInr(row.unitPrice), cols[2].x + 4, numY, 8.0, {
      color: INK_DARK,
      align: 'right',
      width: cols[2].w - 8
    });
    pdfText(ops, formatNumInr(row.taxableReversed), cols[3].x + 4, numY, 8.0, {
      color: INK_DARK,
      align: 'right',
      width: cols[3].w - 8
    });
    pdfText(ops, formatNumInr(row.taxReversed), cols[4].x + 4, numY, 8.0, {
      color: INK_DARK,
      align: 'right',
      width: cols[4].w - 8
    });
    pdfText(ops, `GST ${row.gstPercent}%`, cols[4].x + 4, numY - 10, 6.7, {
      color: INK_MUTED,
      align: 'right',
      width: cols[4].w - 8
    });
    pdfText(ops, formatNumInr(row.creditTotal), cols[5].x + 4, numY, 8.3, {
      bold: true,
      color: CREDIT_INK,
      align: 'right',
      width: cols[5].w - 8
    });

    pdfLine(ops, PAGE_LEFT, rowBottom, PAGE_RIGHT, rowBottom, BORDER_LIGHT, 0.55);
    cursorY = rowBottom;
  }

  const tableBottom = cursorY;

  for (let c = 1; c < cols.length; c++) {
    pdfLine(ops, cols[c].x, tableTop, cols[c].x, tableBottom, BORDER_LIGHT, 0.55);
  }
  pdfStrokeRect(ops, PAGE_LEFT, tableBottom, PAGE_WIDTH, tableTop - tableBottom, BORDER_DARK, 0.85);

  // 4. RIGHT-ALIGNED BORDERED CREDIT & TAX REVERSAL SUMMARY BOX
  const summaryW = 256;
  const summaryX = PAGE_RIGHT - summaryW;
  const summaryTop = tableBottom - 12;

  const summaryRows: Array<{ label: string; value: string; bold?: boolean }> = [
    {
      label: 'Taxable Value Reversed',
      value: formatInrAscii(creditNote.taxableValue),
      bold: true
    }
  ];
  if (isInterState) {
    summaryRows.push({
      label: `IGST Reversed @ ${gstRate}%`,
      value: formatInrAscii(creditNote.igstAmount)
    });
  } else {
    summaryRows.push({
      label: `CGST Reversed @ ${halfRate}%`,
      value: formatInrAscii(creditNote.cgstAmount)
    });
    summaryRows.push({
      label: `SGST Reversed @ ${halfRate}%`,
      value: formatInrAscii(creditNote.sgstAmount)
    });
  }

  const sHeaderH = 19;
  const sRowH = 17;
  const sGrandH = 22;
  const sTotalH = sHeaderH + summaryRows.length * sRowH + sGrandH;
  const summaryBottom = summaryTop - sTotalH;

  pdfFillRect(ops, summaryX, summaryBottom, summaryW, sTotalH, WHITE);
  pdfFillRect(ops, summaryX, summaryTop - sHeaderH, summaryW, sHeaderH, FILL_HEADER);
  pdfText(ops, 'CREDIT & TAX REVERSAL SUMMARY', summaryX + 8, summaryTop - 13, 7.6, {
    bold: true,
    color: ACCENT_CRIMSON
  });
  pdfLine(ops, summaryX, summaryTop - sHeaderH, summaryX + summaryW, summaryTop - sHeaderH, BORDER_DARK, 0.7);

  let sY = summaryTop - sHeaderH;
  for (const r of summaryRows) {
    sY -= sRowH;
    pdfText(ops, r.label, summaryX + 8, sY + 5, 8.0, {
      bold: r.bold,
      color: INK_DARK
    });
    pdfText(ops, r.value, summaryX + 8, sY + 5, 8.1, {
      bold: r.bold,
      color: INK_DARK,
      align: 'right',
      width: summaryW - 16
    });
    pdfLine(ops, summaryX, sY, summaryX + summaryW, sY, BORDER_LIGHT, 0.5);
  }

  pdfFillRect(ops, summaryX, summaryBottom, summaryW, sGrandH, FILL_TOTAL_DARK);
  pdfText(ops, 'TOTAL GST CREDIT NOTE VALUE', summaryX + 8, summaryBottom + 7.5, 7.9, {
    bold: true,
    color: WHITE
  });
  pdfText(ops, formatInrAscii(creditNote.totalCreditAmount), summaryX + 8, summaryBottom + 7.5, 9.2, {
    bold: true,
    color: WHITE,
    align: 'right',
    width: summaryW - 16
  });
  pdfStrokeRect(ops, summaryX, summaryBottom, summaryW, sTotalH, BORDER_DARK, 0.85);

  // Left-side Section 34 GST Compliance Box
  const leftNoteW = summaryX - PAGE_LEFT - 11;
  pdfFillRect(ops, PAGE_LEFT, summaryBottom, leftNoteW, sTotalH, FILL_PARCHMENT);
  pdfStrokeRect(ops, PAGE_LEFT, summaryBottom, leftNoteW, sTotalH, BORDER_LIGHT, 0.7);
  pdfText(ops, 'SECTION 34 GST ADJUSTMENT NOTE', PAGE_LEFT + 8, summaryTop - 13, 7.4, {
    bold: true,
    color: ACCENT_CRIMSON
  });
  const cnNoteText =
    'This GST Credit Note reduces the outward tax liability against the original Tax Invoice referenced above. Recipients claiming B2B ITC must reverse corresponding input credit in GSTR-3B.';
  const cnNoteLines = wrapPdfText(cnNoteText, leftNoteW - 16, 7.2, false);
  let nY = summaryTop - 26;
  for (const nl of cnNoteLines) {
    if (nY < summaryBottom + 18) break;
    pdfText(ops, nl, PAGE_LEFT + 8, nY, 7.2, { color: INK_MUTED });
    nY -= 9.2;
  }
  pdfText(
    ops,
    `State Code: 27 (Maharashtra) | Currency: INR`,
    PAGE_LEFT + 8,
    summaryBottom + 7,
    7.1,
    { bold: true, color: INK_DARK }
  );

  // 5. STATUTORY FOOTER
  const footerRuleY = 76;
  pdfLine(ops, PAGE_LEFT, footerRuleY, PAGE_RIGHT, footerRuleY, ACCENT_CRIMSON, 0.9);
  const declText =
    'Statutory Declaration: Issued under Section 34 of the Central Goods & Services Tax Act, 2017 against goods return / RMA cancellation. All tax reversals and HSN classifications stated above are certified true and correct.';
  const declLines = wrapPdfText(declText, 368, 7.2, false);
  let fY = footerRuleY - 12;
  for (const dl of declLines) {
    pdfText(ops, dl, PAGE_LEFT, fY, 7.2, { color: INK_MUTED });
    fY -= 9.5;
  }

  const sigX = 415;
  const sigW = PAGE_RIGHT - sigX;
  pdfText(ops, 'Authorized Signatory', sigX, footerRuleY - 14, 7.6, {
    color: INK_MUTED,
    align: 'right',
    width: sigW
  });
  pdfText(ops, 'Bharatvarsh Leathercrafts LLP', sigX, footerRuleY - 26, 8.2, {
    bold: true,
    color: INK_DARK,
    align: 'right',
    width: sigW
  });

  return serializeSinglePagePdf(ops, logoImg);
}

export function renderTaxInvoiceHtml(
  invoice: GSTInvoice,
  order: Order | undefined,
  config: StoreManagementConfig,
  customerFallback?: InvoiceRecipientFallback
): string {
  const gstRate = config.gstRatePercent || 18;
  const halfRate = Number((gstRate / 2).toFixed(2));
  const supplierGstin = invoice.supplierGstin || config.supplierGstin || '27AABCB1234F1Z8';
  const items = order?.items || [];
  const recipient = resolveRecipientDetails(invoice, order, customerFallback);
  const logoUri = getLogoDataUri() || '/assets/logo.png';
  const orderRef = order?.orderNumber || invoice.orderId;

  const rowsHtml =
    items.length === 0
      ? `<tr><td colspan="6" class="center meta" style="padding:16px;">No line items recorded for this invoice.</td></tr>`
      : items
          .map((it, idx) => {
            const { lineTaxable, lineTax, lineTotal, gstPercent } = computeItemTaxMetrics(it, gstRate);
            const warranty = resolveItemWarrantyDisplay(it, idx, orderRef);
            const leatherLabel =
              it.leatherType === 'BIO_SUBSTITUTE_CACTUS'
                ? 'Bio-Cactus Leather'
                : 'Veg-Tanned Steerhide';

            return `
      <tr>
        <td class="col-particular">
          <div class="item-title">
            <strong>${escapeHtml(it.productName)}</strong>${
              it.colorName ? ` <span class="variant-tag">${escapeHtml(it.colorName)}</span>` : ''
            }
          </div>
          <div class="meta">
            <span class="mono">SKU: ${escapeHtml(it.variantSku || it.sku)}</span> &middot;
            <span class="mono">HSN: ${escapeHtml(it.hsnCode || '4202')}</span> &middot;
            ${escapeHtml(leatherLabel)}${
              it.customization?.monogramInitials
                ? ` &middot; Monogram &ldquo;<strong>${escapeHtml(it.customization.monogramInitials)}</strong>&rdquo; (${escapeHtml(it.customization.foilType)})`
                : ''
            }
          </div>
          <div class="warranty-pill${warranty.isNoWarranty ? ' warranty-none' : ''}">
            ${
              warranty.isNoWarranty
                ? 'Warranty: No Warranty'
                : `Warranty: ${escapeHtml(warranty.warrantyOption)} <span class="warranty-sep">|</span> Reg ID: <span class="mono">${escapeHtml(warranty.warrantyRegId)}</span>`
            }
          </div>
        </td>
        <td class="mono center bold">${it.quantity}</td>
        <td class="mono right">${formatInrHtml(it.unitPrice)}</td>
        <td class="mono right">${formatInrHtml(lineTaxable)}</td>
        <td class="mono right">
          <div>${formatInrHtml(lineTax)}</div>
          <div class="tax-rate-sub">${gstPercent}% GST</div>
        </td>
        <td class="mono right bold">${formatInrHtml(lineTotal)}</td>
      </tr>`;
          })
          .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Tax Invoice ${escapeHtml(invoice.invoiceNumber)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #16120E; background: #FAF7F2; margin: 0; padding: 28px; }
    .sheet { max-width: 860px; margin: 0 auto; background: #FFFFFF; border: 1px solid #C8BEB0; padding: 34px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; gap: 18px; border-bottom: 2px solid #8B4513; padding-bottom: 18px; margin-bottom: 22px; }
    .brand-wrap { display: flex; align-items: center; gap: 14px; }
    .logo { width: 64px; height: 64px; border-radius: 9999px; border: 1px solid #C5A059; object-fit: cover; flex-shrink: 0; background: #FAF7F2; }
    .brand { font-family: Georgia, serif; font-size: 20px; font-weight: 700; letter-spacing: 0.04em; color: #16120E; }
    .sub { font-size: 11.5px; color: #5C4D3E; margin-top: 4px; line-height: 1.5; }
    .doc-label { text-align: right; flex-shrink: 0; }
    .doc-label h1 { font-size: 15px; letter-spacing: 0.14em; text-transform: uppercase; color: #8B4513; margin: 0 0 4px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; margin-bottom: 22px; font-size: 12px; line-height: 1.6; }
    .box { background: #FAF7F2; border: 1px solid #D1C7B9; padding: 13px 14px; }
    .box-title { font-size: 10px; text-transform: uppercase; letter-spacing: 0.1em; color: #8B4513; font-weight: 700; margin-bottom: 6px; }
    .schedule-heading { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.1em; color: #8B4513; font-weight: 700; margin: 0 0 8px; }
    table.invoice-table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-bottom: 20px; font-size: 12px; border: 1.5px solid #8C7E6E; }
    table.invoice-table th { background: #F1E9DC; border: 1px solid #B9AC9B; border-bottom: 1.5px solid #8C7E6E; padding: 9px 8px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: #221C16; font-weight: 700; vertical-align: middle; }
    table.invoice-table td { padding: 10px 8px; border: 1px solid #D1C7B9; vertical-align: top; word-wrap: break-word; }
    table.invoice-table tbody tr:nth-child(even) { background: #FDFBF7; }
    .item-title { font-size: 12.5px; color: #16120E; line-height: 1.35; }
    .variant-tag { display: inline-block; font-size: 10.5px; font-weight: 600; color: #5C4D3E; background: #F1E9DC; border: 1px solid #D8CFC2; padding: 0 5px; margin-left: 4px; }
    .meta { font-size: 11px; color: #5C4D3E; margin-top: 4px; line-height: 1.45; }
    .warranty-pill { margin-top: 7px; padding: 5px 8px; background: #FBF4E5; border: 1px solid #DFC99B; border-left: 3px solid #8B4513; font-size: 11px; font-weight: 700; color: #6E370D; line-height: 1.4; }
    .warranty-pill.warranty-none { background: #F5F2EC; border-color: #D8CFC2; border-left-color: #8C7E6E; color: #5C4D3E; font-weight: 600; }
    .warranty-sep { margin: 0 4px; opacity: 0.6; }
    .tax-rate-sub { font-size: 10px; color: #5C4D3E; margin-top: 2px; }
    .center { text-align: center; }
    .right { text-align: right; }
    .bold { font-weight: 700; }
    .summary-grid { display: grid; grid-template-columns: 1fr 340px; gap: 20px; align-items: stretch; }
    .compliance-note { background: #FAF7F2; border: 1px solid #D1C7B9; padding: 13px 14px; font-size: 11.5px; color: #5C4D3E; line-height: 1.55; display: flex; flex-direction: column; justify-content: space-between; }
    .summary-box { border: 1.5px solid #8C7E6E; background: #FFFFFF; font-size: 12px; }
    .summary-header { background: #F1E9DC; border-bottom: 1.5px solid #8C7E6E; padding: 8px 12px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.09em; font-weight: 700; color: #8B4513; }
    .totals-row { display: flex; justify-content: space-between; gap: 12px; padding: 7px 12px; border-bottom: 1px solid #E5DDD0; }
    .totals-row.muted { color: #5C4D3E; }
    .totals-row.grand { font-size: 13.5px; font-weight: 700; background: #221C16; color: #FAF7F2; border-bottom: none; padding: 10px 12px; }
    .footer { margin-top: 24px; padding-top: 14px; border-top: 1.5px solid #8B4513; font-size: 11px; color: #5C4D3E; display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; line-height: 1.5; }
    @media print { body { background: #FFFFFF; padding: 0; } .sheet { border: none; padding: 16px; } .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div class="brand-wrap">
        <img class="logo" src="${logoUri}" alt="Bharatvarsh Leathercrafts LLP Logo" />
        <div>
          <div class="brand">BHARATVARSH LEATHERCRAFTS LLP</div>
          <div class="sub">
            Registered Office: ${escapeHtml(REGISTERED_OFFICE_ADDRESS_HTML)}<br/>
            Supplier GSTIN: <strong class="mono">${escapeHtml(supplierGstin)}</strong> &middot; State Code: 27 &ndash; Maharashtra
          </div>
        </div>
      </div>
      <div class="doc-label">
        <h1>Tax Invoice</h1>
        <div style="font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:#5C4D3E;margin-bottom:4px;">Original for Recipient</div>
        <div class="mono" style="font-size:13px;font-weight:700;">${escapeHtml(invoice.invoiceNumber)}</div>
        <div class="sub">Date: <span class="mono">${escapeHtml(invoice.invoiceDate.slice(0, 10))}</span> &middot; Status: ${escapeHtml(invoice.status)}</div>
      </div>
    </div>

    <div class="grid">
      <div class="box">
        <div class="box-title">${recipient.buyerGstin ? 'Billed &amp; Shipped To (B2B ITC)' : 'Billed &amp; Shipped To'}</div>
        ${
          recipient.companyName
            ? `<div style="font-size:13px;font-weight:700;color:#16120E;">${escapeHtml(recipient.companyName)}</div>`
            : ''
        }
        ${
          recipient.buyerGstin
            ? `<div style="margin:2px 0 4px;font-size:11.5px;color:#8B4513;font-weight:700;">Buyer GSTIN: <span class="mono">${escapeHtml(recipient.buyerGstin)}</span></div>`
            : ''
        }
        ${recipient.companyName ? `Attn: <strong>${escapeHtml(recipient.name)}</strong>` : `<strong>${escapeHtml(recipient.name)}</strong>`}<br/>
        ${recipient.email ? `${escapeHtml(recipient.email)}` : ''}${recipient.phone ? ` &middot; <span class="mono">${escapeHtml(recipient.phone)}</span>` : ''}<br/>
        ${
          recipient.street
            ? `${escapeHtml(recipient.street)}<br/>${escapeHtml(recipient.city)}${recipient.state ? `, ${escapeHtml(recipient.state)}` : ''}${recipient.pincode ? ` &ndash; <span class="mono">${escapeHtml(recipient.pincode)}</span>` : ''}<br/>${escapeHtml(recipient.country)}`
            : escapeHtml(invoice.placeOfSupply)
        }
      </div>
      <div class="box">
        <div class="box-title">Supply &amp; Logistics Reference</div>
        Order Number: <strong class="mono">${escapeHtml(orderRef)}</strong><br/>
        Place of Supply: <strong>${escapeHtml(invoice.placeOfSupply)}</strong> (${invoice.isInterState ? 'Inter-State IGST' : 'Intra-State CGST + SGST'})<br/>
        Courier / AWB: <span class="mono">${escapeHtml(order?.courierPartner || 'SHIPROCKET')} &middot; ${escapeHtml(order?.awbNumber || 'Pending')}</span>
        ${
          recipient.buyerGstin
            ? `<br/><span style="display:inline-block;margin-top:4px;font-size:11px;font-weight:700;color:#8B4513;">Supply Type: Regular B2B (Input Tax Credit Eligible)</span>`
            : ''
        }
      </div>
    </div>

    <div class="schedule-heading">Itemized Supply &amp; Warranty Registration Schedule</div>
    <table class="invoice-table">
      <colgroup>
        <col style="width:42%;" />
        <col style="width:8%;" />
        <col style="width:12%;" />
        <col style="width:13%;" />
        <col style="width:12%;" />
        <col style="width:13%;" />
      </colgroup>
      <thead>
        <tr>
          <th style="text-align:left;">Particular &amp; Warranty Registration</th>
          <th class="center">Qty</th>
          <th class="right">Rate (&#8377;)</th>
          <th class="right">Amount / Taxable (&#8377;)</th>
          <th class="right">Tax (&#8377;)</th>
          <th class="right">Total Amount (&#8377;)</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    <div class="summary-grid">
      <div class="compliance-note">
        <div>
          <div class="box-title">Warranty &amp; GST Compliance</div>
          Each eligible leather commission carries the product-level warranty option and unique Registration ID (<span class="mono">WRN</span>) recorded in the itemized schedule above. Retain this Tax Invoice for My Atelier warranty claims.
        </div>
        <div class="mono" style="margin-top:10px;font-size:11px;color:#16120E;font-weight:600;">
          Supply State Code: 27 (Maharashtra) &middot; Currency: INR
        </div>
      </div>

      <div class="summary-box">
        <div class="summary-header">Taxation &amp; Value Summary</div>
        ${
          order && (Number(order.discountAmount || 0) > 0 || Number(order.loyaltyDiscountAmount || 0) > 0)
            ? `<div class="totals-row muted"><span>Subtotal</span><span class="mono">${formatInrHtml(order.subtotal)}</span></div>`
            : ''
        }
        ${
          order && Number(order.discountAmount || 0) > 0
            ? `<div class="totals-row muted"><span>Privilege Discount (${escapeHtml(order.discountCode || 'PROMO')})</span><span class="mono">-${formatInrHtml(order.discountAmount)}</span></div>`
            : ''
        }
        ${
          order && Number(order.loyaltyDiscountAmount || 0) > 0
            ? `<div class="totals-row muted"><span>Loyalty Credit (${escapeHtml(String(order.loyaltyPointsRedeemed || order.loyaltyDiscountAmount || 0))} pts)</span><span class="mono">-${formatInrHtml(order.loyaltyDiscountAmount || 0)}</span></div>`
            : ''
        }
        <div class="totals-row bold"><span>Taxable Value</span><span class="mono">${formatInrHtml(invoice.taxableValue)}</span></div>
        ${
          invoice.isInterState
            ? `<div class="totals-row"><span>IGST @ ${gstRate}%</span><span class="mono">${formatInrHtml(invoice.igstAmount)}</span></div>`
            : `<div class="totals-row"><span>CGST @ ${halfRate}%</span><span class="mono">${formatInrHtml(invoice.cgstAmount)}</span></div>
               <div class="totals-row"><span>SGST @ ${halfRate}%</span><span class="mono">${formatInrHtml(invoice.sgstAmount)}</span></div>`
        }
        <div class="totals-row grand"><span>TOTAL TAX INVOICE AMOUNT</span><span class="mono">${formatInrHtml(invoice.totalInvoiceAmount)}</span></div>
      </div>
    </div>

    <div class="footer">
      <div><strong>Statutory Declaration:</strong> Certified true &amp; correct under Section 31 of the CGST Act, 2017. All particulars, HSN classifications, tax computations, and applicable warranty registrations stated in the itemized schedule above are true and binding.</div>
      <div class="right" style="white-space:nowrap;">Authorized Signatory<br/><strong>Bharatvarsh Leathercrafts LLP</strong></div>
    </div>
  </div>
</body>
</html>`;
}

export function renderCreditNoteHtml(
  creditNote: GSTCreditNote,
  invoice: GSTInvoice | undefined,
  order: Order | undefined,
  config: StoreManagementConfig,
  customerFallback?: InvoiceRecipientFallback
): string {
  const gstRate = config.gstRatePercent || 18;
  const halfRate = Number((gstRate / 2).toFixed(2));
  const supplierGstin = invoice?.supplierGstin || config.supplierGstin || '27AABCB1234F1Z8';
  const recipient = resolveRecipientDetails(invoice, order, customerFallback);
  const logoUri = getLogoDataUri() || '/assets/logo.png';
  const orderRef = order?.orderNumber || creditNote.orderId;
  const isInterState = creditNote.igstAmount > 0 || Boolean(invoice?.isInterState);
  const placeOfSupply = invoice?.placeOfSupply || recipient.state || 'Maharashtra';
  const scheduleRows = buildCreditNoteScheduleRows(creditNote, order, gstRate);

  const rowsHtml = scheduleRows
    .map(
      (row) => `
      <tr>
        <td class="col-particular">
          <div class="item-title">
            <strong>${escapeHtml(row.title)}</strong>${
              row.colorName ? ` <span class="variant-tag">${escapeHtml(row.colorName)}</span>` : ''
            }
          </div>
          <div class="meta">
            <span class="mono">SKU: ${escapeHtml(row.sku)}</span> &middot;
            <span class="mono">HSN: ${escapeHtml(row.hsnCode)}</span> &middot;
            ${escapeHtml(row.leatherLabel)}${
              row.monogramText ? ` &middot; Monogram ${escapeHtml(row.monogramText)}` : ''
            }
          </div>
          <div class="credit-pill">
            Reversal against <span class="mono">${escapeHtml(creditNote.originalInvoiceNumber)}</span> <span class="pill-sep">|</span> Reason: <span class="mono">${escapeHtml(creditNote.reason)}</span>
          </div>
        </td>
        <td class="mono center bold">${row.quantity}</td>
        <td class="mono right">${formatInrHtml(row.unitPrice)}</td>
        <td class="mono right">${formatInrHtml(row.taxableReversed)}</td>
        <td class="mono right">
          <div>${formatInrHtml(row.taxReversed)}</div>
          <div class="tax-rate-sub">${row.gstPercent}% GST</div>
        </td>
        <td class="mono right bold" style="color:#7F1D1D;">${formatInrHtml(row.creditTotal)}</td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>GST Credit Note ${escapeHtml(creditNote.creditNoteNumber)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #16120E; background: #FAF7F2; margin: 0; padding: 28px; }
    .sheet { max-width: 860px; margin: 0 auto; background: #FFFFFF; border: 1px solid #D8C6C6; padding: 34px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; gap: 18px; border-bottom: 2px solid #991B1B; padding-bottom: 18px; margin-bottom: 22px; }
    .brand-wrap { display: flex; align-items: center; gap: 14px; }
    .logo { width: 64px; height: 64px; border-radius: 9999px; border: 1px solid #C5A059; object-fit: cover; flex-shrink: 0; background: #FAF7F2; }
    .brand { font-family: Georgia, serif; font-size: 20px; font-weight: 700; letter-spacing: 0.04em; color: #16120E; }
    .sub { font-size: 11.5px; color: #5C4D3E; margin-top: 4px; line-height: 1.5; }
    .doc-label { text-align: right; flex-shrink: 0; }
    .doc-label h1 { font-size: 15px; letter-spacing: 0.14em; text-transform: uppercase; color: #991B1B; margin: 0 0 4px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; margin-bottom: 22px; font-size: 12px; line-height: 1.6; }
    .box { background: #FAF7F2; border: 1px solid #D8C6C6; padding: 13px 14px; }
    .box-title { font-size: 10px; text-transform: uppercase; letter-spacing: 0.1em; color: #991B1B; font-weight: 700; margin-bottom: 6px; }
    .schedule-heading { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.1em; color: #991B1B; font-weight: 700; margin: 0 0 8px; }
    table.invoice-table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-bottom: 20px; font-size: 12px; border: 1.5px solid #995C5C; }
    table.invoice-table th { background: #F7E8E8; border: 1px solid #CBA9A9; border-bottom: 1.5px solid #995C5C; padding: 9px 8px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: #221C16; font-weight: 700; vertical-align: middle; }
    table.invoice-table td { padding: 10px 8px; border: 1px solid #DFCACA; vertical-align: top; word-wrap: break-word; }
    table.invoice-table tbody tr:nth-child(even) { background: #FFFBFB; }
    .item-title { font-size: 12.5px; color: #16120E; line-height: 1.35; }
    .variant-tag { display: inline-block; font-size: 10.5px; font-weight: 600; color: #5C4D3E; background: #F7E8E8; border: 1px solid #DFCACA; padding: 0 5px; margin-left: 4px; }
    .meta { font-size: 11px; color: #5C4D3E; margin-top: 4px; line-height: 1.45; }
    .credit-pill { margin-top: 7px; padding: 5px 8px; background: #FDF2F2; border: 1px solid #E8BEBE; border-left: 3px solid #991B1B; font-size: 11px; font-weight: 700; color: #7F1D1D; line-height: 1.4; }
    .pill-sep { margin: 0 4px; opacity: 0.6; }
    .tax-rate-sub { font-size: 10px; color: #5C4D3E; margin-top: 2px; }
    .center { text-align: center; }
    .right { text-align: right; }
    .bold { font-weight: 700; }
    .summary-grid { display: grid; grid-template-columns: 1fr 340px; gap: 20px; align-items: stretch; }
    .compliance-note { background: #FAF7F2; border: 1px solid #D8C6C6; padding: 13px 14px; font-size: 11.5px; color: #5C4D3E; line-height: 1.55; display: flex; flex-direction: column; justify-content: space-between; }
    .summary-box { border: 1.5px solid #995C5C; background: #FFFFFF; font-size: 12px; }
    .summary-header { background: #F7E8E8; border-bottom: 1.5px solid #995C5C; padding: 8px 12px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.09em; font-weight: 700; color: #991B1B; }
    .totals-row { display: flex; justify-content: space-between; gap: 12px; padding: 7px 12px; border-bottom: 1px solid #EDE0E0; }
    .totals-row.grand { font-size: 13.5px; font-weight: 700; background: #7F1D1D; color: #FAF7F2; border-bottom: none; padding: 10px 12px; }
    .footer { margin-top: 24px; padding-top: 14px; border-top: 1.5px solid #991B1B; font-size: 11px; color: #5C4D3E; display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; line-height: 1.5; }
    @media print { body { background: #FFFFFF; padding: 0; } .sheet { border: none; padding: 16px; } .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div class="brand-wrap">
        <img class="logo" src="${logoUri}" alt="Bharatvarsh Leathercrafts LLP Logo" />
        <div>
          <div class="brand">BHARATVARSH LEATHERCRAFTS LLP</div>
          <div class="sub">
            Registered Office: ${escapeHtml(REGISTERED_OFFICE_ADDRESS_HTML)}<br/>
            Supplier GSTIN: <strong class="mono">${escapeHtml(supplierGstin)}</strong> &middot; State Code: 27 &ndash; Maharashtra
          </div>
        </div>
      </div>
      <div class="doc-label">
        <h1>GST Credit Note</h1>
        <div style="font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:#5C4D3E;margin-bottom:4px;">Section 34 &ndash; CGST Act, 2017</div>
        <div class="mono" style="font-size:13px;font-weight:700;">${escapeHtml(creditNote.creditNoteNumber)}</div>
        <div class="sub">Issued: <span class="mono">${escapeHtml(creditNote.issuedAt.slice(0, 10))}</span> &middot; Reason: <span class="mono">${escapeHtml(creditNote.reason)}</span></div>
      </div>
    </div>

    <div class="grid">
      <div class="box">
        <div class="box-title">${recipient.buyerGstin ? 'Credit Issued To (B2B Registered)' : 'Patron Billing &amp; Return Address'}</div>
        ${
          recipient.companyName
            ? `<div style="font-size:13px;font-weight:700;color:#16120E;">${escapeHtml(recipient.companyName)}</div>`
            : ''
        }
        ${
          recipient.buyerGstin
            ? `<div style="margin:2px 0 4px;font-size:11.5px;color:#991B1B;font-weight:700;">Buyer GSTIN: <span class="mono">${escapeHtml(recipient.buyerGstin)}</span></div>`
            : ''
        }
        ${recipient.companyName ? `Attn: <strong>${escapeHtml(recipient.name)}</strong>` : `<strong>${escapeHtml(recipient.name)}</strong>`}<br/>
        ${recipient.email ? `${escapeHtml(recipient.email)}` : ''}${recipient.phone ? ` &middot; <span class="mono">${escapeHtml(recipient.phone)}</span>` : ''}<br/>
        ${
          recipient.street
            ? `${escapeHtml(recipient.street)}<br/>${escapeHtml(recipient.city)}${recipient.state ? `, ${escapeHtml(recipient.state)}` : ''}${recipient.pincode ? ` &ndash; <span class="mono">${escapeHtml(recipient.pincode)}</span>` : ''}<br/>${escapeHtml(recipient.country)}`
            : escapeHtml(placeOfSupply)
        }
      </div>
      <div class="box">
        <div class="box-title">Original Invoice &amp; Return Reference</div>
        Original Tax Invoice: <strong class="mono">${escapeHtml(creditNote.originalInvoiceNumber)}</strong>${
          invoice?.invoiceDate ? ` (<span class="mono">${escapeHtml(invoice.invoiceDate.slice(0, 10))}</span>)` : ''
        }<br/>
        Order Reference: <strong class="mono">${escapeHtml(orderRef)}</strong><br/>
        Place of Supply: <strong>${escapeHtml(placeOfSupply)}</strong> (${isInterState ? 'Inter-State IGST' : 'Intra-State CGST + SGST'})<br/>
        Reason Code: <strong class="mono" style="color:#7F1D1D;">${escapeHtml(creditNote.reason)}</strong>
      </div>
    </div>

    <div class="schedule-heading">Itemized Credit Adjustment &amp; Tax Reversal Schedule</div>
    <table class="invoice-table">
      <colgroup>
        <col style="width:42%;" />
        <col style="width:8%;" />
        <col style="width:12%;" />
        <col style="width:13%;" />
        <col style="width:12%;" />
        <col style="width:13%;" />
      </colgroup>
      <thead>
        <tr>
          <th style="text-align:left;">Particular &amp; Original Supply Reference</th>
          <th class="center">Qty</th>
          <th class="right">Rate (&#8377;)</th>
          <th class="right">Taxable Reversed (&#8377;)</th>
          <th class="right">Tax Reversed (&#8377;)</th>
          <th class="right">Credit Total (&#8377;)</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    <div class="summary-grid">
      <div class="compliance-note">
        <div>
          <div class="box-title">Section 34 GST Adjustment Note</div>
          This GST Credit Note reduces outward tax liability against original Tax Invoice <span class="mono">${escapeHtml(creditNote.originalInvoiceNumber)}</span>. B2B recipients must reverse corresponding Input Tax Credit (ITC) in GSTR-3B.
        </div>
        <div class="mono" style="margin-top:10px;font-size:11px;color:#16120E;font-weight:600;">
          Supply State Code: 27 (Maharashtra) &middot; Currency: INR
        </div>
      </div>

      <div class="summary-box">
        <div class="summary-header">Credit &amp; Tax Reversal Summary</div>
        <div class="totals-row bold"><span>Taxable Value Reversed</span><span class="mono">${formatInrHtml(creditNote.taxableValue)}</span></div>
        ${
          isInterState
            ? `<div class="totals-row"><span>IGST Reversed @ ${gstRate}%</span><span class="mono">${formatInrHtml(creditNote.igstAmount)}</span></div>`
            : `<div class="totals-row"><span>CGST Reversed @ ${halfRate}%</span><span class="mono">${formatInrHtml(creditNote.cgstAmount)}</span></div>
               <div class="totals-row"><span>SGST Reversed @ ${halfRate}%</span><span class="mono">${formatInrHtml(creditNote.sgstAmount)}</span></div>`
        }
        <div class="totals-row grand"><span>TOTAL GST CREDIT NOTE VALUE</span><span class="mono">${formatInrHtml(creditNote.totalCreditAmount)}</span></div>
      </div>
    </div>

    <div class="footer">
      <div><strong>Statutory Declaration:</strong> Issued under Section 34 of the Central Goods &amp; Services Tax Act, 2017 against goods return / RMA cancellation. All tax reversals, HSN classifications, and credit totals stated above are certified true and correct.</div>
      <div class="right" style="white-space:nowrap;">Authorized Signatory<br/><strong>Bharatvarsh Leathercrafts LLP</strong></div>
    </div>
  </div>
</body>
</html>`;
}
