/**
 * Bulk Catalogue Import / Export Engine (.xlsx & .csv)
 * Exports the complete Bharatvarsh product & colour-variant catalogue
 * (pricing, offer price, HSN, GST %, warranty, Pune/Mumbai stock, safety stock)
 * and applies validated bulk updates in a single atomic transaction.
 */

import * as XLSX from 'xlsx';
import { db } from './db.ts';
import {
  DEFAULT_WARRANTY_OPTION,
  Product,
  ProductColorVariant
} from '../types/index.ts';

const MAX_IMPORT_ROWS = 5000;
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

function sanitizeSpreadsheetCell(value: unknown): string {
  const str = String(value ?? '');
  if (!str) return '';
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function escapeCsvCell(value: unknown): string {
  const safe = sanitizeSpreadsheetCell(value);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function buildVariantSuffix(colorName: string, index: number): string {
  const cleaned = colorName.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();
  return cleaned || `C${index + 1}`;
}

export interface CatalogueExportRow {
  'Product ID': string;
  SKU: string;
  'Variant SKU': string;
  'Product Name': string;
  Category: string;
  'Product Type': string;
  'Colour Name': string;
  'Colour Hex': string;
  'MRP / Price (INR)': number;
  'Offer Price (INR)': number | '';
  'HSN Code': string;
  'GST Rate (%)': number | '';
  'Warranty Option': string;
  'Pune Stock': number;
  'Mumbai Stock': number;
  'Total Stock': number;
  'Safety Stock': number;
  'In Stock (Y/N)': 'Y' | 'N';
  'Default Variant (Y/N)': 'Y' | 'N' | '';
}

export function buildCatalogueExportRows(): CatalogueExportRow[] {
  const catalog = db.getRawCatalog();
  const inventory = db.getInventory();
  const invBySku = new Map(inventory.map((item) => [item.sku.trim().toUpperCase(), item]));
  const rows: CatalogueExportRow[] = [];

  for (const prod of catalog.products || []) {
    const skuKey = String(prod.sku || '').trim().toUpperCase();
    const inv = invBySku.get(skuKey);
    const safetyStock = typeof inv?.safetyStock === 'number' ? inv.safetyStock : 5;
    const gstPercent: number | '' =
      typeof prod.gstRate === 'number' && Number.isFinite(prod.gstRate)
        ? Number((prod.gstRate * 100).toFixed(2))
        : '';
    const offerPrice: number | '' =
      typeof prod.offerPrice === 'number' && prod.offerPrice > 0 ? prod.offerPrice : '';
    const warrantyOption = db.normalizeWarrantyOption(prod.warrantyOption);

    const variants = Array.isArray(prod.colorVariants) ? prod.colorVariants : [];
    if (variants.length > 0) {
      for (const v of variants) {
        const pune = Math.max(0, Math.floor(Number(v.puneStock) || 0));
        const mumbai = Math.max(0, Math.floor(Number(v.mumbaiStock) || 0));
        const total = pune + mumbai;
        rows.push({
          'Product ID': sanitizeSpreadsheetCell(prod.id),
          SKU: sanitizeSpreadsheetCell(prod.sku),
          'Variant SKU': sanitizeSpreadsheetCell(v.variantSku),
          'Product Name': sanitizeSpreadsheetCell(prod.name),
          Category: sanitizeSpreadsheetCell(prod.category),
          'Product Type': sanitizeSpreadsheetCell(prod.productType || ''),
          'Colour Name': sanitizeSpreadsheetCell(v.colorName),
          'Colour Hex': sanitizeSpreadsheetCell(v.colorHex || '#8B4513'),
          'MRP / Price (INR)': Number(prod.price) || 0,
          'Offer Price (INR)': offerPrice,
          'HSN Code': sanitizeSpreadsheetCell(prod.hsnCode || '4202'),
          'GST Rate (%)': gstPercent,
          'Warranty Option': sanitizeSpreadsheetCell(warrantyOption),
          'Pune Stock': pune,
          'Mumbai Stock': mumbai,
          'Total Stock': total,
          'Safety Stock': safetyStock,
          'In Stock (Y/N)': total > 0 ? 'Y' : 'N',
          'Default Variant (Y/N)': v.isDefault ? 'Y' : 'N'
        });
      }
    } else {
      const pune = Math.max(0, Math.floor(Number(inv?.stockByLocation?.punePrimaryHub) || 0));
      const mumbai = Math.max(0, Math.floor(Number(inv?.stockByLocation?.mumbaiWarehouse) || 0));
      const total = pune + mumbai;
      rows.push({
        'Product ID': sanitizeSpreadsheetCell(prod.id),
        SKU: sanitizeSpreadsheetCell(prod.sku),
        'Variant SKU': '',
        'Product Name': sanitizeSpreadsheetCell(prod.name),
        Category: sanitizeSpreadsheetCell(prod.category),
        'Product Type': sanitizeSpreadsheetCell(prod.productType || ''),
        'Colour Name': '',
        'Colour Hex': '',
        'MRP / Price (INR)': Number(prod.price) || 0,
        'Offer Price (INR)': offerPrice,
        'HSN Code': sanitizeSpreadsheetCell(prod.hsnCode || '4202'),
        'GST Rate (%)': gstPercent,
        'Warranty Option': sanitizeSpreadsheetCell(warrantyOption),
        'Pune Stock': pune,
        'Mumbai Stock': mumbai,
        'Total Stock': total,
        'Safety Stock': safetyStock,
        'In Stock (Y/N)': total > 0 ? 'Y' : 'N',
        'Default Variant (Y/N)': ''
      });
    }
  }

  return rows;
}

export function exportCatalogueFile(format: 'xlsx' | 'csv'): {
  buffer: Buffer;
  filename: string;
  rowCount: number;
} {
  const rows = buildCatalogueExportRows();
  const dateTag = new Date().toISOString().slice(0, 10);

  if (format === 'csv') {
    const headers: Array<keyof CatalogueExportRow> = [
      'Product ID',
      'SKU',
      'Variant SKU',
      'Product Name',
      'Category',
      'Product Type',
      'Colour Name',
      'Colour Hex',
      'MRP / Price (INR)',
      'Offer Price (INR)',
      'HSN Code',
      'GST Rate (%)',
      'Warranty Option',
      'Pune Stock',
      'Mumbai Stock',
      'Total Stock',
      'Safety Stock',
      'In Stock (Y/N)',
      'Default Variant (Y/N)'
    ];
    const lines = [
      headers.map((h) => escapeCsvCell(h)).join(','),
      ...rows.map((r) => headers.map((h) => escapeCsvCell(r[h])).join(','))
    ];
    const csvContent = `\uFEFF${lines.join('\r\n')}`;
    return {
      buffer: Buffer.from(csvContent, 'utf-8'),
      filename: `Bharatvarsh-Catalogue-${dateTag}.csv`,
      rowCount: rows.length
    };
  }

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 18 },
    { wch: 18 },
    { wch: 22 },
    { wch: 34 },
    { wch: 12 },
    { wch: 16 },
    { wch: 18 },
    { wch: 11 },
    { wch: 16 },
    { wch: 16 },
    { wch: 11 },
    { wch: 13 },
    { wch: 36 },
    { wch: 12 },
    { wch: 13 },
    { wch: 12 },
    { wch: 13 },
    { wch: 14 },
    { wch: 18 }
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Catalogue_Inventory');

  const instructions = [
    {
      Field: 'SKU / Variant SKU',
      Rule: 'Primary matching keys. Keep SKU unchanged to update existing products & variants.'
    },
    {
      Field: 'MRP / Price (INR) & Offer Price (INR)',
      Rule: 'Positive numbers in INR. Leave Offer Price blank to remove a promotional discount. Offer Price must be strictly lower than MRP.'
    },
    {
      Field: 'GST Rate (%)',
      Rule: 'Enter 0 to 28 (e.g., 18 for 18% GST), or leave blank to inherit the Store Default GST Rate.'
    },
    {
      Field: 'Warranty Option',
      Rule: 'Set to "No Warranty" or any preset/custom label (e.g., "2-Year Solid Brass Hardware Warranty").'
    },
    {
      Field: 'Pune Stock / Mumbai Stock / Safety Stock',
      Rule: 'Non-negative whole integers. Total Stock and In Stock status are recalculated automatically on import.'
    },
    {
      Field: 'Adding a New Colour Variant',
      Rule: 'Duplicate an existing product row with the same SKU, enter a new Variant SKU + Colour Name + Colour Hex, and set Pune/Mumbai stock.'
    }
  ];
  const wsGuide = XLSX.utils.json_to_sheet(instructions);
  wsGuide['!cols'] = [{ wch: 36 }, { wch: 90 }];
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Import_Instructions');

  const outBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return {
    buffer: outBuf,
    filename: `Bharatvarsh-Catalogue-${dateTag}.xlsx`,
    rowCount: rows.length
  };
}

export interface BulkImportRowError {
  rowNumber: number;
  sku: string;
  message: string;
}

export interface BulkImportChangeItem {
  sku: string;
  variantSku?: string;
  productName: string;
  changes: string[];
}

export interface BulkImportResult {
  dryRun: boolean;
  totalRowsRead: number;
  productsUpdated: number;
  variantsUpdated: number;
  variantsAdded: number;
  priceUpdates: number;
  stockUpdates: number;
  safetyStockUpdates: number;
  skippedRows: number;
  errors: BulkImportRowError[];
  changes: BulkImportChangeItem[];
  lowStockBreaches: Array<{
    sku: string;
    variantSku?: string;
    productName: string;
    colorName?: string;
    stockOnHand: number;
    safetyStock: number;
  }>;
}

function getField(row: Record<string, any>, aliases: string[]): any {
  const keys = Object.keys(row);
  for (const alias of aliases) {
    const exact = row[alias];
    if (exact !== undefined) return exact;
    const normAlias = alias.toLowerCase().replace(/[^a-z0-9]/g, '');
    const matchedKey = keys.find(
      (k) => k.toLowerCase().replace(/[^a-z0-9]/g, '') === normAlias
    );
    if (matchedKey && row[matchedKey] !== undefined) {
      return row[matchedKey];
    }
  }
  return undefined;
}

function stripLeadingApostrophe(val: any): string {
  const s = String(val ?? '').trim();
  return s.startsWith("'") ? s.slice(1).trim() : s;
}

function parseOptionalNumber(val: any): { provided: boolean; blank: boolean; value?: number; invalid?: boolean } {
  if (val === undefined || val === null) return { provided: false, blank: false };
  const s = stripLeadingApostrophe(val).replace(/,/g, '');
  if (s === '') return { provided: true, blank: true };
  const n = Number(s);
  if (!Number.isFinite(n)) return { provided: true, blank: false, invalid: true };
  return { provided: true, blank: false, value: n };
}

export async function importCatalogueSpreadsheet(params: {
  buffer: Buffer;
  filename?: string;
  actorEmail: string;
  dryRun?: boolean;
}): Promise<BulkImportResult> {
  const { buffer, actorEmail, dryRun = false } = params;
  if (!buffer || buffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (buffer.length > 6 * 1024 * 1024) {
    throw new Error('Spreadsheet file exceeds the 6 MB maximum size limit.');
  }

  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer' });
  } catch {
    throw new Error('Unable to parse spreadsheet. Please upload a valid .xlsx, .xls, or .csv file.');
  }

  const sheetName =
    workbook.SheetNames.find((n) => n.toLowerCase().includes('catalogue')) ||
    workbook.SheetNames.find((n) => !n.toLowerCase().includes('instruction')) ||
    workbook.SheetNames[0];

  if (!sheetName || !workbook.Sheets[sheetName]) {
    throw new Error('Spreadsheet does not contain a readable worksheet.');
  }

  const rawRows = XLSX.utils.sheet_to_json<Record<string, any>>(workbook.Sheets[sheetName], {
    defval: ''
  });

  if (rawRows.length === 0) {
    throw new Error('Spreadsheet contains no data rows.');
  }
  if (rawRows.length > MAX_IMPORT_ROWS) {
    throw new Error(`Spreadsheet exceeds the ${MAX_IMPORT_ROWS}-row limit per upload.`);
  }

  const workingCatalog = structuredClone(db.getRawCatalog());
  const currentInventory = db.getInventory();
  const invBySku = new Map(currentInventory.map((i) => [i.sku.trim().toUpperCase(), i]));

  const errors: BulkImportRowError[] = [];
  const changeMap = new Map<string, BulkImportChangeItem>();
  const touchedProductIds = new Set<string>();
  const touchedVariants = new Set<string>();
  const addedVariants = new Set<string>();
  const pendingSafetyUpdates = new Map<string, number>();
  const baseSkuStockOverrides = new Map<string, { pune: number; mumbai: number }>();

  let priceUpdates = 0;
  let stockUpdates = 0;
  let safetyStockUpdates = 0;
  let skippedRows = 0;

  const recordChange = (sku: string, productName: string, detail: string, variantSku?: string) => {
    const key = variantSku ? `${sku}::${variantSku}` : sku;
    const existing = changeMap.get(key) || { sku, variantSku, productName, changes: [] };
    if (!existing.changes.includes(detail)) {
      existing.changes.push(detail);
    }
    changeMap.set(key, existing);
  };

  for (let i = 0; i < rawRows.length; i++) {
    const rowNum = i + 2; // 1-indexed + header row
    const row = rawRows[i];

    const rawSku = stripLeadingApostrophe(getField(row, ['SKU', 'Product SKU', 'Base SKU'])).toUpperCase();
    const rawProductId = stripLeadingApostrophe(getField(row, ['Product ID', 'ProductID', 'ID']));
    const rawVariantSku = stripLeadingApostrophe(
      getField(row, ['Variant SKU', 'VariantSKU', 'Colour SKU', 'Color SKU'])
    ).toUpperCase();
    const rawColorName = stripLeadingApostrophe(getField(row, ['Colour Name', 'Color Name', 'Colour', 'Color']));
    const rawColorHex = stripLeadingApostrophe(getField(row, ['Colour Hex', 'Color Hex', 'Hex']));
    const rawName = stripLeadingApostrophe(getField(row, ['Product Name', 'Name', 'Title']));
    const rawHsn = stripLeadingApostrophe(getField(row, ['HSN Code', 'HSN']));
    const rawWarranty = stripLeadingApostrophe(getField(row, ['Warranty Option', 'Warranty']));
    const rawDefaultFlag = stripLeadingApostrophe(getField(row, ['Default Variant (Y/N)', 'Default Variant'])).toUpperCase();

    if (!rawSku && !rawProductId) {
      skippedRows++;
      errors.push({ rowNumber: rowNum, sku: '(blank)', message: 'Missing SKU and Product ID.' });
      continue;
    }

    const product: (Product & { initialPuneStock?: number; initialMumbaiStock?: number }) | undefined =
      workingCatalog.products.find(
        (p: Product) =>
          (rawSku && String(p.sku || '').trim().toUpperCase() === rawSku) ||
          (rawProductId && String(p.id || '').trim() === rawProductId)
      );

    if (!product) {
      skippedRows++;
      errors.push({
        rowNumber: rowNum,
        sku: rawSku || rawProductId,
        message: 'No matching product found in catalogue. Create new pieces in Catalogue Manager first.'
      });
      continue;
    }

    const skuKey = String(product.sku || '').trim().toUpperCase();
    const inv = invBySku.get(skuKey);

    // Validate numeric columns before mutating
    const priceParsed = parseOptionalNumber(getField(row, ['MRP / Price (INR)', 'MRP', 'Price (INR)', 'Price']));
    const offerParsed = parseOptionalNumber(getField(row, ['Offer Price (INR)', 'Offer Price', 'Sale Price']));
    const gstParsed = parseOptionalNumber(getField(row, ['GST Rate (%)', 'GST (%)', 'GST Rate']));
    const puneParsed = parseOptionalNumber(getField(row, ['Pune Stock', 'Pune Primary Hub', 'Pune']));
    const mumbaiParsed = parseOptionalNumber(getField(row, ['Mumbai Stock', 'Mumbai Warehouse', 'Mumbai']));
    const safetyParsed = parseOptionalNumber(getField(row, ['Safety Stock', 'Safety Threshold', 'Reorder Level']));

    if (priceParsed.invalid || (priceParsed.value !== undefined && priceParsed.value <= 0)) {
      skippedRows++;
      errors.push({ rowNumber: rowNum, sku: skuKey, message: 'Invalid MRP / Price (must be > 0).' });
      continue;
    }
    if (offerParsed.invalid || (offerParsed.value !== undefined && offerParsed.value < 0)) {
      skippedRows++;
      errors.push({ rowNumber: rowNum, sku: skuKey, message: 'Invalid Offer Price (must be >= 0 or blank).' });
      continue;
    }
    const effectiveMrp = priceParsed.value !== undefined ? Math.round(priceParsed.value) : product.price;
    if (offerParsed.value !== undefined && offerParsed.value > 0 && offerParsed.value >= effectiveMrp) {
      skippedRows++;
      errors.push({
        rowNumber: rowNum,
        sku: skuKey,
        message: `Offer Price (₹${offerParsed.value}) must be less than MRP (₹${effectiveMrp}).`
      });
      continue;
    }
    if (gstParsed.invalid || (gstParsed.value !== undefined && (gstParsed.value < 0 || gstParsed.value > 28))) {
      skippedRows++;
      errors.push({ rowNumber: rowNum, sku: skuKey, message: 'GST Rate (%) must be between 0 and 28 (or blank).' });
      continue;
    }
    if (puneParsed.invalid || (puneParsed.value !== undefined && puneParsed.value < 0)) {
      skippedRows++;
      errors.push({ rowNumber: rowNum, sku: skuKey, message: 'Pune Stock must be a non-negative integer.' });
      continue;
    }
    if (mumbaiParsed.invalid || (mumbaiParsed.value !== undefined && mumbaiParsed.value < 0)) {
      skippedRows++;
      errors.push({ rowNumber: rowNum, sku: skuKey, message: 'Mumbai Stock must be a non-negative integer.' });
      continue;
    }
    if (safetyParsed.invalid || (safetyParsed.value !== undefined && safetyParsed.value < 0)) {
      skippedRows++;
      errors.push({ rowNumber: rowNum, sku: skuKey, message: 'Safety Stock must be a non-negative integer.' });
      continue;
    }

    let productChanged = false;

    // 1. Product-level updates
    if (rawName && rawName !== product.name) {
      recordChange(skuKey, rawName, `Name: "${product.name}" → "${rawName}"`);
      product.name = rawName;
      productChanged = true;
    }

    if (priceParsed.value !== undefined && Math.round(priceParsed.value) !== product.price) {
      const nextPrice = Math.round(priceParsed.value);
      recordChange(skuKey, product.name, `MRP: ₹${product.price} → ₹${nextPrice}`);
      product.price = nextPrice;
      priceUpdates++;
      productChanged = true;
    }

    if (offerParsed.provided) {
      const prevOffer = typeof product.offerPrice === 'number' && product.offerPrice > 0 ? product.offerPrice : undefined;
      const nextOffer =
        offerParsed.blank || !offerParsed.value || offerParsed.value <= 0
          ? undefined
          : Math.round(offerParsed.value);
      if (prevOffer !== nextOffer) {
        recordChange(
          skuKey,
          product.name,
          `Offer Price: ${prevOffer ? `₹${prevOffer}` : 'None'} → ${nextOffer ? `₹${nextOffer}` : 'None'}`
        );
        if (nextOffer !== undefined) {
          product.offerPrice = nextOffer;
        } else {
          delete product.offerPrice;
        }
        priceUpdates++;
        productChanged = true;
      }
    }

    if (rawHsn && rawHsn !== (product.hsnCode || '')) {
      recordChange(skuKey, product.name, `HSN: ${product.hsnCode || '—'} → ${rawHsn}`);
      product.hsnCode = rawHsn;
      productChanged = true;
    }

    if (gstParsed.provided) {
      const prevRate = typeof product.gstRate === 'number' ? Number((product.gstRate * 100).toFixed(2)) : undefined;
      const nextRate = gstParsed.blank || gstParsed.value === undefined ? undefined : Number(gstParsed.value.toFixed(2));
      if (prevRate !== nextRate) {
        recordChange(
          skuKey,
          product.name,
          `GST: ${prevRate !== undefined ? `${prevRate}%` : 'Default'} → ${nextRate !== undefined ? `${nextRate}%` : 'Default'}`
        );
        if (nextRate !== undefined) {
          product.gstRate = Number((nextRate / 100).toFixed(4));
        } else {
          delete product.gstRate;
        }
        productChanged = true;
      }
    }

    if (rawWarranty) {
      const normalizedW = db.normalizeWarrantyOption(rawWarranty);
      const prevW = db.normalizeWarrantyOption(product.warrantyOption);
      if (normalizedW !== prevW) {
        recordChange(skuKey, product.name, `Warranty: "${prevW}" → "${normalizedW}"`);
        product.warrantyOption = normalizedW;
        productChanged = true;
      }
    }

    if (safetyParsed.value !== undefined) {
      const nextSafety = Math.max(0, Math.floor(safetyParsed.value));
      const prevSafety = typeof inv?.safetyStock === 'number' ? inv.safetyStock : 5;
      const alreadyQueued = pendingSafetyUpdates.get(skuKey);
      if (nextSafety !== prevSafety && alreadyQueued !== nextSafety) {
        pendingSafetyUpdates.set(skuKey, nextSafety);
        recordChange(skuKey, product.name, `Safety Stock: ${prevSafety} → ${nextSafety}`);
        safetyStockUpdates++;
      }
    }

    // 2. Variant-level or Base-SKU Stock Updates
    const hasVariants = Array.isArray(product.colorVariants) && product.colorVariants.length > 0;
    const rowTargetsVariant = Boolean(rawVariantSku || rawColorName);

    if (hasVariants || rowTargetsVariant) {
      if (!Array.isArray(product.colorVariants)) product.colorVariants = [];
      let variant = product.colorVariants.find(
        (v: ProductColorVariant) =>
          (rawVariantSku && String(v.variantSku || '').trim().toUpperCase() === rawVariantSku) ||
          (rawColorName && String(v.colorName || '').trim().toLowerCase() === rawColorName.toLowerCase())
      );

      if (!variant && rowTargetsVariant) {
        // Create new colour variant on existing product
        const cleanColorName = rawColorName || rawVariantSku.split('-').pop() || 'Heritage Tan';
        const resolvedVarSku =
          rawVariantSku || `${skuKey}-${buildVariantSuffix(cleanColorName, product.colorVariants.length)}`;
        const resolvedHex = HEX_COLOR_RE.test(rawColorHex) ? rawColorHex : '#8B4513';
        const puneQty = puneParsed.value !== undefined ? Math.max(0, Math.floor(puneParsed.value)) : 0;
        const mumbaiQty = mumbaiParsed.value !== undefined ? Math.max(0, Math.floor(mumbaiParsed.value)) : 0;
        variant = {
          id: `var_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
          variantSku: resolvedVarSku,
          colorName: cleanColorName,
          colorHex: resolvedHex,
          puneStock: puneQty,
          mumbaiStock: mumbaiQty,
          isDefault: rawDefaultFlag === 'Y' || product.colorVariants.length === 0
        };
        product.colorVariants.push(variant);
        addedVariants.add(resolvedVarSku);
        stockUpdates++;
        productChanged = true;
        recordChange(
          skuKey,
          product.name,
          `Added variant ${cleanColorName} (Pune: ${puneQty}, Mumbai: ${mumbaiQty})`,
          resolvedVarSku
        );
      } else if (variant) {
        let varChanged = false;
        if (rawColorName && rawColorName !== variant.colorName) {
          recordChange(skuKey, product.name, `Colour: "${variant.colorName}" → "${rawColorName}"`, variant.variantSku);
          variant.colorName = rawColorName;
          varChanged = true;
        }
        if (rawColorHex && HEX_COLOR_RE.test(rawColorHex) && rawColorHex.toUpperCase() !== (variant.colorHex || '').toUpperCase()) {
          variant.colorHex = rawColorHex;
          varChanged = true;
        }
        if (puneParsed.value !== undefined) {
          const nextPune = Math.max(0, Math.floor(puneParsed.value));
          const prevPune = Math.max(0, Math.floor(Number(variant.puneStock) || 0));
          if (nextPune !== prevPune) {
            recordChange(skuKey, product.name, `Pune Stock: ${prevPune} → ${nextPune}`, variant.variantSku);
            variant.puneStock = nextPune;
            stockUpdates++;
            varChanged = true;
          }
        }
        if (mumbaiParsed.value !== undefined) {
          const nextMumbai = Math.max(0, Math.floor(mumbaiParsed.value));
          const prevMumbai = Math.max(0, Math.floor(Number(variant.mumbaiStock) || 0));
          if (nextMumbai !== prevMumbai) {
            recordChange(skuKey, product.name, `Mumbai Stock: ${prevMumbai} → ${nextMumbai}`, variant.variantSku);
            variant.mumbaiStock = nextMumbai;
            stockUpdates++;
            varChanged = true;
          }
        }
        if (rawDefaultFlag === 'Y' && !variant.isDefault) {
          product.colorVariants.forEach((v) => {
            v.isDefault = v.id === variant!.id;
          });
          varChanged = true;
        }
        if (varChanged) {
          touchedVariants.add(variant.variantSku);
          productChanged = true;
        }
      }
    } else if (puneParsed.value !== undefined || mumbaiParsed.value !== undefined) {
      const prevPune = Math.max(0, Math.floor(Number(inv?.stockByLocation?.punePrimaryHub) || 0));
      const prevMumbai = Math.max(0, Math.floor(Number(inv?.stockByLocation?.mumbaiWarehouse) || 0));
      const nextPune = puneParsed.value !== undefined ? Math.max(0, Math.floor(puneParsed.value)) : prevPune;
      const nextMumbai = mumbaiParsed.value !== undefined ? Math.max(0, Math.floor(mumbaiParsed.value)) : prevMumbai;
      if (nextPune !== prevPune || nextMumbai !== prevMumbai) {
        if (nextPune !== prevPune) {
          recordChange(skuKey, product.name, `Pune Stock: ${prevPune} → ${nextPune}`);
        }
        if (nextMumbai !== prevMumbai) {
          recordChange(skuKey, product.name, `Mumbai Stock: ${prevMumbai} → ${nextMumbai}`);
        }
        product.initialPuneStock = nextPune;
        product.initialMumbaiStock = nextMumbai;
        baseSkuStockOverrides.set(skuKey, { pune: nextPune, mumbai: nextMumbai });
        stockUpdates++;
        productChanged = true;
      }
    }

    if (productChanged) {
      // Recalculate inStock flag from variants or base stock
      if (Array.isArray(product.colorVariants) && product.colorVariants.length > 0) {
        const total = product.colorVariants.reduce(
          (sum, v) => sum + Math.max(0, Math.floor(Number(v.puneStock) || 0)) + Math.max(0, Math.floor(Number(v.mumbaiStock) || 0)),
          0
        );
        product.inStock = total > 0;
      } else if (baseSkuStockOverrides.has(skuKey)) {
        const st = baseSkuStockOverrides.get(skuKey)!;
        product.inStock = st.pune + st.mumbai > 0;
      }
      if (!product.warrantyOption) {
        product.warrantyOption = DEFAULT_WARRANTY_OPTION;
      }
      touchedProductIds.add(product.id);
    }
  }

  // Detect resulting low-stock breaches for alerts
  const lowStockBreaches: BulkImportResult['lowStockBreaches'] = [];
  for (const prod of workingCatalog.products as Product[]) {
    const skuKey = String(prod.sku || '').trim().toUpperCase();
    const inv = invBySku.get(skuKey);
    const safety = pendingSafetyUpdates.get(skuKey) ?? (typeof inv?.safetyStock === 'number' ? inv.safetyStock : 5);
    const variants = Array.isArray(prod.colorVariants) ? prod.colorVariants : [];
    if (variants.length > 0) {
      const perVariantThreshold = Math.max(1, Math.ceil(safety / Math.max(1, variants.length)));
      for (const v of variants) {
        const vStock = Math.max(0, Math.floor(Number(v.puneStock) || 0)) + Math.max(0, Math.floor(Number(v.mumbaiStock) || 0));
        if (vStock <= perVariantThreshold) {
          lowStockBreaches.push({
            sku: prod.sku,
            variantSku: v.variantSku,
            productName: prod.name,
            colorName: v.colorName,
            stockOnHand: vStock,
            safetyStock: perVariantThreshold
          });
        }
      }
    } else {
      const override = baseSkuStockOverrides.get(skuKey);
      const total = override
        ? override.pune + override.mumbai
        : (inv?.stockByLocation?.punePrimaryHub || 0) + (inv?.stockByLocation?.mumbaiWarehouse || 0);
      if (total <= safety) {
        lowStockBreaches.push({
          sku: prod.sku,
          productName: prod.name,
          stockOnHand: total,
          safetyStock: safety
        });
      }
    }
  }

  if (!dryRun) {
    if (touchedProductIds.size > 0 || addedVariants.size > 0 || touchedVariants.size > 0) {
      await db.saveCatalogAsync(workingCatalog, actorEmail);
    }

    // Apply base-SKU stock overrides for products without colour variants
    for (const [skuKey, stock] of baseSkuStockOverrides.entries()) {
      await db.updateInventoryStockAsync(skuKey, 'punePrimaryHub', stock.pune, actorEmail);
      await db.updateInventoryStockAsync(skuKey, 'mumbaiWarehouse', stock.mumbai, actorEmail);
    }

    // Apply safety stock updates in ERP inventory
    for (const [skuKey, nextSafety] of pendingSafetyUpdates.entries()) {
      await db.updateInventorySafetyStockAsync(skuKey, nextSafety, actorEmail);
    }

    db.logAudit(
      actorEmail,
      'BULK_CATALOG_IMPORT',
      'STORE_MANAGEMENT',
      `Bulk catalogue spreadsheet import applied: ${touchedProductIds.size} products updated, ${touchedVariants.size} variants updated, ${addedVariants.size} variants added, ${priceUpdates} price updates, ${stockUpdates} stock updates, ${safetyStockUpdates} safety-stock updates (${skippedRows} skipped).`
    );
  }

  return {
    dryRun,
    totalRowsRead: rawRows.length,
    productsUpdated: touchedProductIds.size,
    variantsUpdated: touchedVariants.size,
    variantsAdded: addedVariants.size,
    priceUpdates,
    stockUpdates,
    safetyStockUpdates,
    skippedRows,
    errors,
    changes: Array.from(changeMap.values()),
    lowStockBreaches
  };
}
