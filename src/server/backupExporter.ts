/**
 * Master Super-Admin Automated Database Backup Exporter (JSON & MySQL .sql)
 * Generates timestamped, credential-redacted snapshots before major catalogue changes or promotions.
 */

import { db } from './db.ts';

export type BackupFormat = 'json' | 'sql';

export interface DatabaseBackupExportResult {
  format: BackupFormat;
  filename: string;
  contentType: string;
  buffer: Buffer;
  exportedAt: string;
  counts: {
    categories: number;
    products: number;
    inventoryItems: number;
    customers: number;
    orders: number;
    gstInvoices: number;
    gstCreditNotes: number;
    warranties: number;
    productReviews: number;
    backInStockAlerts: number;
    auditLogs: number;
  };
}

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '-',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
    'Z'
  ].join('');
}

function toMySqlDateTime(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function sqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'boolean') return val ? '1' : '0';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '0';
  const str = String(val)
    .replace(/\\/g, '\\\\')
    .replace(/\u0000/g, '\\0')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\u001a/g, '\\Z')
    .replace(/'/g, "\\'");
  return `'${str}'`;
}

function sqlJsonLiteral(val: unknown): string {
  return sqlLiteral(JSON.stringify(val ?? null));
}

function buildSqlBackupDump(params: {
  exportedAt: string;
  actorEmail: string;
  snapshot: ReturnType<typeof db.getSanitizedBackupSnapshot>;
  counts: DatabaseBackupExportResult['counts'];
}): string {
  const { exportedAt, actorEmail, snapshot, counts } = params;
  const { catalog, state, mysqlStatus, redactedFields } = snapshot;

  const lines: string[] = [
    '-- ============================================================================',
    '-- Bharatvarsh Leathercrafts LLP — Automated Database Backup Snapshot (MySQL)',
    `-- Exported At (UTC): ${exportedAt}`,
    `-- Exported By: ${actorEmail.replace(/[\r\n]/g, ' ')}`,
    `-- Storage Engine: ${mysqlStatus.connected ? `MySQL (${mysqlStatus.database})` : 'Local Disk Snapshot (MySQL-compatible dump)'}`,
    `-- Record Counts: categories=${counts.categories}, products=${counts.products}, inventory=${counts.inventoryItems}, customers=${counts.customers}, orders=${counts.orders}, invoices=${counts.gstInvoices}, creditNotes=${counts.gstCreditNotes}, reviews=${counts.productReviews}, restockAlerts=${counts.backInStockAlerts}`,
    `-- Security Redactions: ${redactedFields.join('; ')}`,
    '-- ============================================================================',
    '',
    'SET NAMES utf8mb4;',
    'SET TIME_ZONE = "+00:00";',
    'SET FOREIGN_KEY_CHECKS = 0;',
    'START TRANSACTION;',
    '',
    '-- 1. Full Application State & Catalogue Snapshots (bvl_app_state)',
    `REPLACE INTO bvl_app_state (state_key, state_json) VALUES (${sqlLiteral('catalog')}, ${sqlJsonLiteral(catalog)});`,
    `REPLACE INTO bvl_app_state (state_key, state_json) VALUES (${sqlLiteral('state')}, ${sqlJsonLiteral(state)});`,
    ''
  ];

  // 2. Store Operational Configuration (bvl_store_config)
  if (state.config) {
    const cfg = state.config;
    lines.push('-- 2. Store Operational Configuration (bvl_store_config)');
    lines.push(
      `REPLACE INTO bvl_store_config (id, gst_invoicing_enabled, abandonment_threshold_minutes, patron_idle_timeout_minutes, staff_idle_timeout_minutes, primary_hub_city, supplier_gstin, gst_rate_percent, promo_codes_json, master_super_admins_json, permitted_store_managers_json, updated_at, last_updated_by) VALUES (` +
        [
          sqlLiteral(cfg.id || 'default'),
          sqlLiteral(Boolean(cfg.gstInvoicingEnabled)),
          sqlLiteral(Number(cfg.abandonmentThresholdMinutes || 15)),
          sqlLiteral(Number(cfg.patronIdleTimeoutMinutes || 30)),
          sqlLiteral(Number(cfg.staffIdleTimeoutMinutes || 15)),
          sqlLiteral(cfg.primaryHubCity || 'Pune'),
          sqlLiteral(cfg.supplierGstin || '27AABCB1234F1Z8'),
          sqlLiteral(Number(cfg.gstRatePercent ?? 18)),
          sqlJsonLiteral(cfg.promoCodes || []),
          sqlJsonLiteral(cfg.masterSuperAdmins || []),
          sqlJsonLiteral(cfg.permittedStoreManagers || []),
          sqlLiteral(toMySqlDateTime(cfg.updatedAt || exportedAt) || toMySqlDateTime(exportedAt)),
          sqlLiteral(cfg.lastUpdatedBy || 'system')
        ].join(', ') +
        ');'
    );
    lines.push('');
  }

  // 3. Catalogue Categories (bvl_catalog_categories)
  if (catalog.categories.length > 0) {
    lines.push(`-- 3. Catalogue Categories (${catalog.categories.length} rows)`);
    for (const cat of catalog.categories) {
      lines.push(
        `REPLACE INTO bvl_catalog_categories (id, name, slug, description, product_types_json, seo_json) VALUES (` +
          [
            sqlLiteral(cat.id),
            sqlLiteral(cat.name),
            sqlLiteral(cat.slug),
            sqlLiteral(cat.description || ''),
            sqlJsonLiteral(cat.productTypes || []),
            cat.seo ? sqlJsonLiteral(cat.seo) : 'NULL'
          ].join(', ') +
          ');'
      );
    }
    lines.push('');
  }

  // 4. Catalogue Products (bvl_catalog_products)
  if (catalog.products.length > 0) {
    lines.push(`-- 4. Catalogue Products (${catalog.products.length} rows)`);
    for (const prod of catalog.products) {
      lines.push(
        `REPLACE INTO bvl_catalog_products (id, category, product_type, name, sku, price, offer_price, currency, description, features_json, images_json, video_url, hsn_code, gst_rate, solution_engine, allow_customization, allow_bio_cactus, care_kit_included, warranty_option, seo_json, color_variants_json) VALUES (` +
          [
            sqlLiteral(prod.id),
            sqlLiteral(prod.category),
            sqlLiteral(prod.productType),
            sqlLiteral(prod.name),
            sqlLiteral(prod.sku),
            sqlLiteral(Number(prod.price || 0)),
            typeof prod.offerPrice === 'number' && prod.offerPrice > 0 ? sqlLiteral(prod.offerPrice) : 'NULL',
            sqlLiteral(prod.currency || 'INR'),
            sqlLiteral(prod.description || ''),
            sqlJsonLiteral(prod.features || []),
            sqlJsonLiteral(prod.images || (prod.image ? [prod.image] : [])),
            prod.videoUrl ? sqlLiteral(prod.videoUrl) : 'NULL',
            sqlLiteral(prod.hsnCode || ''),
            typeof prod.gstRate === 'number' ? sqlLiteral(prod.gstRate) : 'NULL',
            sqlLiteral(prod.solutionEngine || 'EVERYDAY_CARRY'),
            sqlLiteral(prod.allowCustomization !== false),
            sqlLiteral(prod.allowBioCactus !== false),
            sqlLiteral(prod.careKitIncluded !== false),
            sqlLiteral(prod.warrantyOption || '2-Year Solid Brass Hardware Warranty'),
            prod.seo ? sqlJsonLiteral(prod.seo) : 'NULL',
            Array.isArray(prod.colorVariants) ? sqlJsonLiteral(prod.colorVariants) : 'NULL'
          ].join(', ') +
          ');'
      );
    }
    lines.push('');
  }

  // 5. Inventory (bvl_inventory)
  if (Array.isArray(state.inventory) && state.inventory.length > 0) {
    lines.push(`-- 5. ERP Warehouse Inventory (${state.inventory.length} rows)`);
    for (const inv of state.inventory) {
      lines.push(
        `REPLACE INTO bvl_inventory (sku, id, product_id, name, category, pune_primary_hub, mumbai_warehouse, safety_stock, reorder_point, unit_cost, selling_price, batch_lot_number, lead_time_days) VALUES (` +
          [
            sqlLiteral(inv.sku),
            sqlLiteral(inv.id || inv.sku),
            sqlLiteral(inv.productId || ''),
            sqlLiteral(inv.name || ''),
            sqlLiteral(inv.category || ''),
            sqlLiteral(Math.max(0, Math.floor(Number(inv.stockByLocation?.punePrimaryHub || 0)))),
            sqlLiteral(Math.max(0, Math.floor(Number(inv.stockByLocation?.mumbaiWarehouse || 0)))),
            sqlLiteral(Math.max(0, Math.floor(Number(inv.safetyStock ?? 5)))),
            sqlLiteral(Math.max(0, Math.floor(Number(inv.reorderPoint ?? 10)))),
            sqlLiteral(Number(inv.unitCost || 0)),
            sqlLiteral(Number(inv.sellingPrice || 0)),
            sqlLiteral(inv.batchLotNumber || ''),
            sqlLiteral(Math.max(0, Math.floor(Number(inv.leadTimeDays ?? 7))))
          ].join(', ') +
          ');'
      );
    }
    lines.push('');
  }

  // 6. Bill of Materials (bvl_bill_of_materials)
  if (Array.isArray(state.billOfMaterials) && state.billOfMaterials.length > 0) {
    lines.push(`-- 6. Bill of Materials (${state.billOfMaterials.length} rows)`);
    for (const bom of state.billOfMaterials) {
      lines.push(
        `REPLACE INTO bvl_bill_of_materials (id, parent_sku, material_name, quantity_per_unit, unit, inventory_on_hand, safety_stock, vendor_name) VALUES (` +
          [
            sqlLiteral(bom.id),
            sqlLiteral(bom.parentSku),
            sqlLiteral(bom.materialName),
            sqlLiteral(Number(bom.quantityPerUnit || 1)),
            sqlLiteral(bom.unit || 'PIECES'),
            sqlLiteral(Number(bom.inventoryOnHand || 0)),
            sqlLiteral(Math.max(0, Math.floor(Number(bom.safetyStock ?? 20)))),
            sqlLiteral(bom.vendorName || '')
          ].join(', ') +
          ');'
      );
    }
    lines.push('');
  }

  // 7. Customers (bvl_customers)
  if (Array.isArray(state.customers) && state.customers.length > 0) {
    lines.push(`-- 7. Customers (${state.customers.length} rows)`);
    for (const cust of state.customers) {
      lines.push(
        `REPLACE INTO bvl_customers (id, identity_uid, email, phone, full_name, role, total_orders, lifetime_value, average_order_value, refund_rate, days_since_last_order, last_order_date, rfm_segment, rfm_score_json, discount_orders_count, loyalty_points, store_credit_balance, tags_json, wishlist_json, utm_source, utm_medium, acquisition_cost, is_active, deleted_at, created_at, updated_at) VALUES (` +
          [
            sqlLiteral(cust.id),
            cust.identityUid ? sqlLiteral(cust.identityUid) : 'NULL',
            sqlLiteral(cust.email),
            sqlLiteral(cust.phone || ''),
            sqlLiteral(cust.fullName || ''),
            sqlLiteral(cust.role || 'PATRON'),
            sqlLiteral(Number(cust.totalOrders || 0)),
            sqlLiteral(Number(cust.lifetimeValue || 0)),
            sqlLiteral(Number(cust.averageOrderValue || 0)),
            sqlLiteral(Number(cust.refundRate || 0)),
            sqlLiteral(Number(cust.daysSinceLastOrder || 0)),
            cust.lastOrderDate ? sqlLiteral(toMySqlDateTime(cust.lastOrderDate)) : 'NULL',
            sqlLiteral(cust.rfmSegment || 'Promising/Recent'),
            cust.rfmScore ? sqlJsonLiteral(cust.rfmScore) : 'NULL',
            sqlLiteral(Number(cust.discountOrdersCount || 0)),
            sqlLiteral(Number(cust.loyaltyPoints || 0)),
            sqlLiteral(Number(cust.storeCreditBalance || 0)),
            sqlJsonLiteral(cust.tags || []),
            sqlJsonLiteral(Array.isArray(cust.wishlist) ? cust.wishlist : []),
            cust.utmSource ? sqlLiteral(cust.utmSource) : 'NULL',
            cust.utmMedium ? sqlLiteral(cust.utmMedium) : 'NULL',
            sqlLiteral(Number(cust.acquisitionCost || 0)),
            sqlLiteral(cust.isActive !== false),
            cust.deletedAt ? sqlLiteral(toMySqlDateTime(cust.deletedAt)) : 'NULL',
            sqlLiteral(toMySqlDateTime(cust.createdAt || exportedAt) || toMySqlDateTime(exportedAt)),
            sqlLiteral(toMySqlDateTime(cust.updatedAt || exportedAt) || toMySqlDateTime(exportedAt))
          ].join(', ') +
          ');'
      );
    }
    lines.push('');
  }

  lines.push('COMMIT;');
  lines.push('SET FOREIGN_KEY_CHECKS = 1;');
  lines.push('');

  return lines.join('\n');
}

export function generateDatabaseBackupExport(params: {
  format: BackupFormat;
  actorEmail: string;
}): DatabaseBackupExportResult {
  const now = new Date();
  const exportedAt = now.toISOString();
  const stamp = formatBackupTimestamp(now);
  const snapshot = db.getSanitizedBackupSnapshot();

  const counts: DatabaseBackupExportResult['counts'] = {
    categories: snapshot.catalog.categories.length,
    products: snapshot.catalog.products.length,
    inventoryItems: Array.isArray(snapshot.state.inventory) ? snapshot.state.inventory.length : 0,
    customers: Array.isArray(snapshot.state.customers) ? snapshot.state.customers.length : 0,
    orders: Array.isArray(snapshot.state.orders) ? snapshot.state.orders.length : 0,
    gstInvoices: Array.isArray(snapshot.state.gstInvoices) ? snapshot.state.gstInvoices.length : 0,
    gstCreditNotes: Array.isArray(snapshot.state.gstCreditNotes) ? snapshot.state.gstCreditNotes.length : 0,
    warranties: Array.isArray(snapshot.state.warranties) ? snapshot.state.warranties.length : 0,
    productReviews: Array.isArray(snapshot.state.productReviews) ? snapshot.state.productReviews.length : 0,
    backInStockAlerts: Array.isArray(snapshot.state.backInStockAlerts) ? snapshot.state.backInStockAlerts.length : 0,
    auditLogs: Array.isArray(snapshot.state.auditLogs) ? snapshot.state.auditLogs.length : 0
  };

  db.logAudit(
    params.actorEmail,
    'DATABASE_BACKUP_EXPORT',
    'STORE_MANAGEMENT',
    `Master Super-Admin downloaded ${params.format.toUpperCase()} database backup snapshot (${counts.products} products, ${counts.orders} orders, ${counts.gstInvoices} invoices).`
  );

  if (params.format === 'sql') {
    const sqlText = buildSqlBackupDump({
      exportedAt,
      actorEmail: params.actorEmail,
      snapshot,
      counts
    });
    return {
      format: 'sql',
      filename: `bvl-backup-${stamp}.sql`,
      contentType: 'application/sql; charset=utf-8',
      buffer: Buffer.from(sqlText, 'utf-8'),
      exportedAt,
      counts
    };
  }

  const jsonPayload = {
    metadata: {
      app: 'Bharatvarsh Leathercrafts LLP',
      format: 'json',
      formatVersion: '1.0',
      exportedAt,
      exportedBy: params.actorEmail,
      storageEngine: snapshot.mysqlStatus.connected ? 'MYSQL' : 'LOCAL_SNAPSHOT',
      mysqlDatabase: snapshot.mysqlStatus.connected ? snapshot.mysqlStatus.database : null,
      counts,
      redactedFields: snapshot.redactedFields
    },
    catalog: snapshot.catalog,
    state: snapshot.state
  };

  return {
    format: 'json',
    filename: `bvl-backup-${stamp}.json`,
    contentType: 'application/json; charset=utf-8',
    buffer: Buffer.from(JSON.stringify(jsonPayload, null, 2), 'utf-8'),
    exportedAt,
    counts
  };
}
