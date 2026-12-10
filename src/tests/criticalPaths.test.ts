/**
 * Critical Path Tests for Bharatvarsh Leathercrafts LLP
 * Covers:
 * 1. Webhook ingestion & idempotency
 * 2. RFM classification & segmentation
 * 3. ERP custom quote to Sales Order push & permanent Pune Primary Hub inventory deduction
 * 4. Abandoned cart detection & idempotent recovery
 * 5. Store Management server-side access enforcement & Out-of-Stock deactivation at 0 inventory
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import { db } from '../server/db.ts';
import { mysqlAdapter, MYSQL_TABLE_NAMES } from '../server/mysqlAdapter.ts';
import { processWebhookEvent } from '../server/webhooks.ts';
import {
  classifyCustomerRFM,
  computeOperationalHealth,
  computeCohortRetention,
  computeSkuReorderVelocity
} from '../server/rfm.ts';
import { buildSeoHeadPayload } from '../lib/seo.ts';
import { injectSeoMetaIntoHtml } from '../server/seoHtml.ts';
import { buildSitemapXml, buildRobotsTxt } from '../server/seoDiscovery.ts';
import { PRIORITY_CATEGORIES, sortCategoriesWithPriority } from '../components/Storefront.tsx';
import { resolvePersistentUploadsDir, ensurePersistentUploadDirs } from '../server/uploadsDir.ts';
import { normalizePromoCode, evaluatePromoForCart } from '../utils/promoEngine.ts';
import { generateSequentialSku, getCategorySkuCode, getProductTypeSkuCode } from '../utils/skuGenerator.ts';
import * as XLSX from 'xlsx';
import {
  isConfiguredCredential,
  createPaymentLink,
  createGatewayOrderOrIntent,
  allocateCourierAwb,
  sendTransactionalEmail,
  sendWhatsAppMessage,
  dispatchOrderInvoiceEmailToSupport,
  dispatchOrderConfirmationAndCareGuide,
  getSupportOrderEmailRecipient,
  buildSmtpTransportAttempts,
  isPerOrderEmailDisabled,
  resetLowStockAlertCooldownForTests
} from '../server/integrations.ts';
import {
  generateDailyOrderWorkbook,
  sendDailyOrdersReport,
  runScheduledDailyOrderReportIfDue,
  getYesterdayIstDateKey,
  resetDailyReportSchedulerBackoff,
  getDailyReportSchedulerStatus
} from '../server/dailyOrderReport.ts';
import { erpSync } from '../server/erpSync.ts';
import { cartRecovery } from '../server/cartRecovery.ts';
import { verifyFirebaseIdToken } from '../server/firebaseAuthVerifier.ts';
import {
  resolveAuthToken,
  requireMasterAdminAccess,
  requireStoreManagementAccess
} from '../server/authMiddleware.ts';
import {
  hashPassword,
  verifyPassword,
  signSessionJwt,
  verifySessionJwt,
  touchSessionActivity,
  resetSessionActivityForTests
} from '../server/security.ts';
import { apiRouter } from '../server/api.ts';
import { verifyRecaptchaEnterpriseToken } from '../server/recaptcha.ts';
import { executeRecaptchaEnterprise } from '../lib/recaptcha.ts';
import {
  computeGstinCheckDigit,
  validateIndianGstin,
  validateIndianCheckoutFields
} from '../lib/indianValidation.ts';
import {
  renderTaxInvoiceHtml,
  renderTaxInvoicePdf,
  renderCreditNoteHtml,
  renderCreditNotePdf
} from '../server/invoicePdf.ts';
import { getIstYearMonth } from '../server/gstr1Export.ts';

export async function runCriticalPathTests(): Promise<{ passed: boolean; results: Array<{ test: string; status: 'PASS' | 'FAIL'; message: string }> }> {
  const results: Array<{ test: string; status: 'PASS' | 'FAIL'; message: string }> = [];

  console.log('\n--- STARTING CRITICAL PATH TESTS ---\n');

  // TEST 1: Webhook Ingestion & Idempotency
  try {
    const testEventId = `evt_test_${Date.now()}`;
    const firstCall = await processWebhookEvent({
      eventId: testEventId,
      event: 'order.placed',
      timestamp: new Date().toISOString(),
      data: {
        customerEmail: 'test.patron@domain.com',
        customerName: 'Test Patron',
        subtotal: 10000,
        totalAmount: 11800,
        items: [
          {
            productId: 'prod-m-belt-01',
            productName: 'The Rajputana Bridle Belt',
            sku: 'BVL-MEN-BLT-01',
            category: 'men',
            quantity: 1,
            unitPrice: 10000,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            hsnCode: '4203',
            gstRate: 0.18,
            taxAmount: 1800,
            lineTotal: 11800
          }
        ]
      }
    });

    const secondCall = await processWebhookEvent({
      eventId: testEventId,
      event: 'order.placed',
      timestamp: new Date().toISOString(),
      data: {}
    });

    // Restore deducted belt unit so test stays non-destructive
    const beltInv = db.getInventory().find(i => i.sku === 'BVL-MEN-BLT-01');
    if (beltInv) {
      db.updateInventoryStock('BVL-MEN-BLT-01', 'punePrimaryHub', beltInv.stockByLocation.punePrimaryHub + 1, 'sunilchain@gmail.com');
    }

    if (firstCall.status === 'PROCESSED' && secondCall.status === 'IGNORED_DUPLICATE') {
      results.push({ test: 'Webhook Ingestion & Idempotency', status: 'PASS', message: 'First call processed order, second duplicate call ignored idempotently.' });
    } else {
      results.push({ test: 'Webhook Ingestion & Idempotency', status: 'FAIL', message: `Expected PROCESSED then IGNORED_DUPLICATE, got ${firstCall.status} and ${secondCall.status}` });
    }
  } catch (e: any) {
    results.push({ test: 'Webhook Ingestion & Idempotency', status: 'FAIL', message: e.message });
  }

  // TEST 2: RFM Classification
  try {
    const vipPatron = {
      id: 'c_test_vip',
      email: 'vip@test.com',
      phone: '',
      fullName: 'VIP Patron',
      role: 'PATRON' as const,
      createdAt: '',
      updatedAt: '',
      totalOrders: 6,
      lifetimeValue: 80000,
      averageOrderValue: 13333,
      refundRate: 0,
      daysSinceLastOrder: 15,
      rfmSegment: 'Promising/Recent' as const,
      rfmScore: { recency: 5, frequency: 5, monetary: 5 },
      discountOrdersCount: 0,
      loyaltyPoints: 0,
      storeCreditBalance: 0,
      tags: [],
      acquisitionCost: 0
    };

    const atRiskPatron = {
      ...vipPatron,
      id: 'c_test_atrisk',
      daysSinceLastOrder: 120,
      totalOrders: 2
    };

    const bargainPatron = {
      ...vipPatron,
      id: 'c_test_bargain',
      totalOrders: 3,
      discountOrdersCount: 3,
      lifetimeValue: 9000
    };

    const rfmVip = classifyCustomerRFM(vipPatron);
    const rfmAtRisk = classifyCustomerRFM(atRiskPatron);
    const rfmBargain = classifyCustomerRFM(bargainPatron);

    if (
      rfmVip.segment === 'Champions/VIPs' &&
      rfmAtRisk.segment === 'At-Risk/Churning' &&
      rfmBargain.segment === 'Bargain Hunters'
    ) {
      results.push({ test: 'RFM Customer Segmentation', status: 'PASS', message: 'Accurately classified VIP, At-Risk, and Bargain Hunter archetypes.' });
    } else {
      results.push({ test: 'RFM Customer Segmentation', status: 'FAIL', message: `Mismatch in RFM output: VIP=${rfmVip.segment}, AtRisk=${rfmAtRisk.segment}, Bargain=${rfmBargain.segment}` });
    }
  } catch (e: any) {
    results.push({ test: 'RFM Customer Segmentation', status: 'FAIL', message: e.message });
  }

  // TEST 3: ERP Order Push & Pune Primary Hub Inventory Deduction
  try {
    const initialInv = db.getInventory().find(i => i.sku === 'BVL-TRV-BRF-01');
    const initialQty = initialInv ? initialInv.stockByLocation.punePrimaryHub : 0;

    const pushedOrder = await erpSync.pushCustomQuoteToSalesOrder({
      customerId: 'cust_quote_test',
      customerName: 'Enterprise Client',
      customerEmail: 'corp@client.com',
      dealType: 'WHOLESALE_BULK',
      items: [
        {
          productId: 'prod-t-brf-01',
          productName: 'The Viceroy Diplomat Briefcase',
          sku: 'BVL-TRV-BRF-01',
          quantity: 1,
          unitPrice: 28900,
          leatherType: 'VEGETABLE_TANNED_HERITAGE'
        }
      ]
    }, 'sunilchain@gmail.com');

    const updatedInv = db.getInventory().find(i => i.sku === 'BVL-TRV-BRF-01');
    const updatedQty = updatedInv ? updatedInv.stockByLocation.punePrimaryHub : 0;

    // Restore stock after test
    if (updatedInv) {
      await db.updateInventoryStockAsync('BVL-TRV-BRF-01', 'punePrimaryHub', initialQty, 'sunilchain@gmail.com');
    }

    if (pushedOrder && pushedOrder.orderNumber && updatedQty === initialQty - 1) {
      results.push({ test: 'ERP Sales Order Push & Pune Hub Sync', status: 'PASS', message: `Sales order ${pushedOrder.orderNumber} created and Pune Hub stock deducted from ${initialQty} to ${updatedQty}.` });
    } else {
      results.push({ test: 'ERP Sales Order Push & Pune Hub Sync', status: 'FAIL', message: `Inventory deduction failed. Initial: ${initialQty}, Updated: ${updatedQty}` });
    }
  } catch (e: any) {
    results.push({ test: 'ERP Sales Order Push & Pune Hub Sync', status: 'FAIL', message: e.message });
  }

  // TEST 4: Abandoned Cart Detection & Idempotent Recovery
  try {
    const testCart = cartRecovery.persistStorefrontCart({
      cartId: `cart_test_${Date.now()}`,
      email: 'idle.shopper@test.com',
      items: [
        {
          productId: 'prod-m-wal-01',
          productName: 'The Bifold Heirloom Folio',
          sku: 'BVL-MEN-WAL-01',
          unitPrice: 3800,
          quantity: 1,
          leatherType: 'VEGETABLE_TANNED_HERITAGE',
          imageUrl: ''
        }
      ],
      subtotal: 3800
    });

    testCart.lastActiveAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();

    const sweep = cartRecovery.runAbandonmentDetectionSweep();
    const isFound = sweep.carts.some(c => c.id === testCart.id && c.isAbandoned);

    const recovery1 = cartRecovery.dispatchRecoveryMessage(testCart.id, 'EMAIL');
    const recovery2 = cartRecovery.dispatchRecoveryMessage(testCart.id, 'EMAIL');

    if (isFound && recovery1.success && !recovery2.success) {
      results.push({ test: 'Abandoned Cart Detection & Idempotent Recovery', status: 'PASS', message: 'Cart detected as abandoned after idle threshold; duplicate recovery blocked idempotently.' });
    } else {
      results.push({ test: 'Abandoned Cart Detection & Idempotent Recovery', status: 'FAIL', message: `Found: ${isFound}, Recovery1: ${recovery1.success}, Recovery2 (should be false): ${recovery2.success}` });
    }
  } catch (e: any) {
    results.push({ test: 'Abandoned Cart Detection & Idempotent Recovery', status: 'FAIL', message: e.message });
  }

  // TEST 5: Store Management Access & Zero-Inventory Out-of-Stock Deactivation
  try {
    const masterSunil = 'sunilchain@gmail.com';
    const masterSupport = 'support@bharatvarshcrafts.com';
    const unauthorizedUser = 'intruder@external.com';

    const sunilAllowed = db.isStoreManagementAuthorized(masterSunil);
    const supportAllowed = db.isStoreManagementAuthorized(masterSupport);
    const intruderBlocked = !db.isStoreManagementAuthorized(unauthorizedUser);

    const tempManager = 'artisan.manager@bharatvarshcrafts.com';
    db.addPermittedManager(tempManager, masterSunil, 'Artisan Manager');
    const tempAllowed = db.isStoreManagementAuthorized(tempManager);

    db.removePermittedManager(tempManager, masterSunil);
    const tempRevoked = !db.isStoreManagementAuthorized(tempManager);

    let intruderRejected = false;
    try {
      db.addPermittedManager('hacker@domain.com', unauthorizedUser);
    } catch {
      intruderRejected = true;
    }

    // Zero-inventory out-of-stock deactivation test
    const testSku = 'BVL-WOM-BLT-01';
    const inv = db.getInventory().find(i => i.sku === testSku)!;
    const origPune = inv.stockByLocation.punePrimaryHub;
    const origMumbai = inv.stockByLocation.mumbaiWarehouse;

    db.updateInventoryStock(testSku, 'punePrimaryHub', 0, masterSunil);
    db.updateInventoryStock(testSku, 'mumbaiWarehouse', 0, masterSunil);
    const catAfterZero = db.getCatalog();
    const deactivatedProd = catAfterZero.products.find((p: any) => p.sku === testSku);

    // Restore original stock
    db.updateInventoryStock(testSku, 'punePrimaryHub', origPune, masterSunil);
    db.updateInventoryStock(testSku, 'mumbaiWarehouse', origMumbai, masterSunil);

    if (
      sunilAllowed &&
      supportAllowed &&
      intruderBlocked &&
      tempAllowed &&
      tempRevoked &&
      intruderRejected &&
      deactivatedProd &&
      deactivatedProd.inStock === false &&
      deactivatedProd.isActive === false
    ) {
      results.push({
        test: 'Store Management Access & Zero-Stock Deactivation',
        status: 'PASS',
        message: 'Access restricted to authorized IDs; products with 0 inventory deactivate and report out of stock.'
      });
    } else {
      results.push({ test: 'Store Management Access & Zero-Stock Deactivation', status: 'FAIL', message: 'Access control or zero-stock check failed.' });
    }
  } catch (e: any) {
    results.push({ test: 'Store Management Access & Zero-Stock Deactivation', status: 'FAIL', message: e.message });
  }

  // TEST 6: Google Firebase ID Token Verifier Security Checks
  try {
    const forgedToken =
      'eyJhbGciOiJSUzI1NiIsImtpZCI6ImZha2Uta2lkIn0.' +
      Buffer.from(
        JSON.stringify({
          aud: 'gen-lang-client-0774833728',
          iss: 'https://securetoken.google.com/gen-lang-client-0774833728',
          sub: 'fake-uid',
          email: 'sunilchain@gmail.com',
          email_verified: true,
          iat: Math.floor(Date.now() / 1000) - 10,
          exp: Math.floor(Date.now() / 1000) + 3600
        })
      ).toString('base64url') +
      '.ZmFrZS1zaWduYXR1cmU';

    const forgedResult = await verifyFirebaseIdToken(forgedToken);
    const malformedResult = await verifyFirebaseIdToken('not.a.valid-jwt');

    const certsRes = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
    const certsJson = (await certsRes.json()) as Record<string, string>;
    const certCount = Object.keys(certsJson).length;

    if (forgedResult === null && malformedResult === null && certsRes.ok && certCount > 0) {
      results.push({
        test: 'Google Firebase Auth Token Verifier',
        status: 'PASS',
        message: `Rejected forged/malformed JWTs; fetched ${certCount} live Google x509 signing certificates.`
      });
    } else {
      results.push({
        test: 'Google Firebase Auth Token Verifier',
        status: 'FAIL',
        message: `Verifier failed: forged=${Boolean(forgedResult)}, malformed=${Boolean(malformedResult)}, certs=${certCount}`
      });
    }
  } catch (e: any) {
    results.push({ test: 'Google Firebase Auth Token Verifier', status: 'FAIL', message: e.message });
  }

  // TEST 7: Snapshot Protection (No NOT IN Deletes on Admin/Customers, Empty-List Guards & Catalog Replication)
  try {
    const executedQueries: Array<{ sql: string; params?: any[] }> = [];
    const mockConn: any = {
      query: async (sql: string, params?: any[]) => {
        executedQueries.push({ sql: sql.trim(), params });
        return [[]];
      }
    };

    const stateSnap = structuredClone(db.getFullStateSnapshot());
    const catalogSnap = structuredClone(db.getRawCatalog());

    await mysqlAdapter.syncStateWithConnection(mockConn, stateSnap);
    await mysqlAdapter.saveCatalogSnapshot(catalogSnap, mockConn);

    const sqlTexts = executedQueries.map(q => q.sql);
    const syncedTables = [
      'bvl_app_state',
      'bvl_inventory',
      'bvl_admin_users',
      'bvl_customers',
      'bvl_orders',
      'bvl_audit_logs',
      'bvl_catalog_categories',
      'bvl_catalog_products'
    ].every(tbl => sqlTexts.some(s => s.includes(tbl)));

    const noIdentityDeletes =
      !sqlTexts.some(s => s.includes('DELETE FROM bvl_admin_users')) &&
      !sqlTexts.some(s => s.includes('DELETE FROM bvl_customers'));

    const guardedInventoryAndOrdersCleanup =
      sqlTexts.some(s => s.includes('DELETE FROM bvl_inventory WHERE sku NOT IN')) &&
      sqlTexts.some(s => s.includes('DELETE FROM bvl_orders WHERE id NOT IN'));

    // Empty-array guard test: empty arrays MUST skip all DELETE cleanup statements
    executedQueries.length = 0;
    await mysqlAdapter.syncStateWithConnection(mockConn, {
      ...stateSnap,
      inventory: [],
      orders: [],
      customers: [],
      config: { ...stateSnap.config, adminCredentials: [] }
    });
    const emptySnapshotSql = executedQueries.map(q => q.sql);
    const noDeletesOnEmptySnapshot = !emptySnapshotSql.some(s => s.startsWith('DELETE FROM'));

    if (syncedTables && noIdentityDeletes && guardedInventoryAndOrdersCleanup && noDeletesOnEmptySnapshot) {
      results.push({
        test: 'Protected MySQL Snapshot Sync & Empty-List Guards',
        status: 'PASS',
        message: 'Verified upsert-only identity tables (no DELETE on admin/customers) and empty-array guards on orders/inventory.'
      });
    } else {
      results.push({
        test: 'Protected MySQL Snapshot Sync & Empty-List Guards',
        status: 'FAIL',
        message: `syncedTables=${syncedTables}, noIdentityDeletes=${noIdentityDeletes}, guardedCleanup=${guardedInventoryAndOrdersCleanup}, noDeletesOnEmpty=${noDeletesOnEmptySnapshot}`
      });
    }
  } catch (e: any) {
    results.push({ test: 'Protected MySQL Snapshot Sync & Empty-List Guards', status: 'FAIL', message: e.message });
  }

  // TEST 8: Encrypted Hostinger MySQL Credential Persistence Across Restarts
  try {
    const credFile = path.resolve(process.cwd(), 'src/server/data/mysql_credentials.enc.json');
    const keyFile = path.resolve(process.cwd(), 'src/server/data/.mysql_key');
    const hadCredFile = fs.existsSync(credFile);
    const prevCredBytes = hadCredFile ? fs.readFileSync(credFile) : null;
    const hadKeyFile = fs.existsSync(keyFile);
    const prevKeyBytes = hadKeyFile ? fs.readFileSync(keyFile) : null;

    try {
      const sampleCfg = {
        host: '127.0.0.1',
        port: 3306,
        database: 'u999999_bharatvarsh',
        user: 'u999999_admin',
        password: 'Test#Hostinger!Password2026'
      };
      mysqlAdapter.saveEncryptedConfig(sampleCfg);
      const rawFile = fs.readFileSync(credFile, 'utf-8');
      const plaintextLeaked = rawFile.includes(sampleCfg.password) || rawFile.includes(sampleCfg.database);
      const loaded = mysqlAdapter.loadEncryptedConfig();

      if (
        !plaintextLeaked &&
        loaded &&
        loaded.host === sampleCfg.host &&
        loaded.port === sampleCfg.port &&
        loaded.database === sampleCfg.database &&
        loaded.user === sampleCfg.user &&
        loaded.password === sampleCfg.password
      ) {
        results.push({
          test: 'Encrypted MySQL Credentials Persistence',
          status: 'PASS',
          message: 'AES-256-GCM credentials saved without plaintext leakage and decrypted accurately for auto-reconnect.'
        });
      } else {
        results.push({
          test: 'Encrypted MySQL Credentials Persistence',
          status: 'FAIL',
          message: `plaintextLeaked=${plaintextLeaked}, loadedMatch=${Boolean(loaded)}`
        });
      }
    } finally {
      if (hadCredFile && prevCredBytes) {
        fs.writeFileSync(credFile, prevCredBytes);
      } else if (fs.existsSync(credFile)) {
        fs.unlinkSync(credFile);
      }
      if (hadKeyFile && prevKeyBytes) {
        fs.writeFileSync(keyFile, prevKeyBytes);
      } else if (fs.existsSync(keyFile)) {
        fs.unlinkSync(keyFile);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Encrypted MySQL Credentials Persistence', status: 'FAIL', message: e.message });
  }

  // TEST 9: Transactional SELECT FOR UPDATE Stock Locking & Failure Rollback
  try {
    const adapterAny = mysqlAdapter as any;
    const origPool = adapterAny.pool;
    const origConnected = adapterAny.connected;
    const origLastError = adapterAny.lastError;
    const origLastSyncAt = adapterAny.lastSyncAt;

    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const sku = 'BVL-MEN-BLT-01';
    const invBefore = db.getInventory().find(i => i.sku === sku)!;
    const origPune = invBefore.stockByLocation.punePrimaryHub;
    const origMumbai = invBefore.stockByLocation.mumbaiWarehouse;
    const origOrderCount = db.getOrders().length;

    let failOnWrite = false;
    const txEvents: string[] = [];

    const mockConn: any = {
      beginTransaction: async () => {
        txEvents.push('BEGIN');
      },
      commit: async () => {
        txEvents.push('COMMIT');
      },
      rollback: async () => {
        txEvents.push('ROLLBACK');
      },
      release: () => {
        txEvents.push('RELEASE');
      },
      query: async (sql: string) => {
        const trimmed = sql.trim();
        if (trimmed.includes('FOR UPDATE')) {
          txEvents.push('FOR_UPDATE');
          return [
            [
              {
                sku,
                product_id: invBefore.productId,
                name: invBefore.name,
                pune_primary_hub: origPune,
                mumbai_warehouse: origMumbai
              }
            ]
          ];
        }
        if (failOnWrite && trimmed.startsWith('INSERT INTO bvl_orders')) {
          throw new Error('Simulated MySQL transaction write failure');
        }
        return [[]];
      }
    };

    adapterAny.pool = { getConnection: async () => mockConn };
    adapterAny.connected = true;

    try {
      // Phase A: Simulated MySQL write failure triggers ROLLBACK and restores memory + disk
      failOnWrite = true;
      let surfacedError = '';
      try {
        await db.createOrderAsync({
          customerId: 'cust_01_vip',
          customerName: 'Vikramaditya Singhania',
          customerEmail: 'vikram.singhania@heritagecrafts.in',
          customerPhone: '+91 98201 12345',
          status: 'PROCESSING',
          currency: 'INR',
          subtotal: 4200,
          discountAmount: 0,
          taxAmount: 756,
          shippingFee: 0,
          totalAmount: 4956,
          paymentGateway: 'RAZORPAY',
          paymentId: 'pay_rollback_test',
          paymentStatus: 'PAID',
          items: [
            {
              id: 'item_rb_1',
              orderId: '',
              productId: invBefore.productId,
              productName: invBefore.name,
              sku,
              category: 'men',
              quantity: 1,
              unitPrice: 4200,
              leatherType: 'VEGETABLE_TANNED_HERITAGE',
              hsnCode: '4203',
              gstRate: 0.18,
              taxAmount: 756,
              lineTotal: 4956
            }
          ],
          shippingAddress: {
            id: 'addr_test',
            customerId: 'cust_01_vip',
            street: 'Test',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India',
            isDefault: true,
            addressType: 'SHIPPING'
          },
          billingAddress: {
            id: 'addr_test_b',
            customerId: 'cust_01_vip',
            street: 'Test',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India',
            isDefault: true,
            addressType: 'BILLING'
          }
        });
      } catch (err: any) {
        surfacedError = err.message;
      }

      const invAfterFail = db.getInventory().find(i => i.sku === sku)!;
      const diskAfterFail = JSON.parse(fs.readFileSync(dbFile, 'utf-8'));
      const diskInvAfterFail = diskAfterFail.inventory.find((i: any) => i.sku === sku);
      const rollbackOk =
        surfacedError.includes('Simulated MySQL transaction write failure') &&
        txEvents.includes('FOR_UPDATE') &&
        txEvents.includes('ROLLBACK') &&
        invAfterFail.stockByLocation.punePrimaryHub === origPune &&
        diskInvAfterFail.stockByLocation.punePrimaryHub === origPune &&
        db.getOrders().length === origOrderCount;

      // Phase B: Successful inventory adjustment commits inside SELECT ... FOR UPDATE transaction
      txEvents.length = 0;
      failOnWrite = false;
      await db.updateInventoryStockAsync(sku, 'punePrimaryHub', origPune + 2, 'sunilchain@gmail.com');
      const commitOk =
        txEvents.includes('BEGIN') &&
        txEvents.includes('FOR_UPDATE') &&
        txEvents.includes('COMMIT') &&
        db.getInventory().find(i => i.sku === sku)!.stockByLocation.punePrimaryHub === origPune + 2;

      if (rollbackOk && commitOk) {
        results.push({
          test: 'Transactional SELECT FOR UPDATE & Failure Rollback',
          status: 'PASS',
          message: 'Locked bvl_inventory rows with SELECT FOR UPDATE, surfaced DB error on failure, and rolled back memory & disk.'
        });
      } else {
        results.push({
          test: 'Transactional SELECT FOR UPDATE & Failure Rollback',
          status: 'FAIL',
          message: `rollbackOk=${rollbackOk}, commitOk=${commitOk}, surfacedError=${surfacedError}`
        });
      }
    } finally {
      adapterAny.pool = origPool;
      adapterAny.connected = origConnected;
      adapterAny.lastError = origLastError;
      adapterAny.lastSyncAt = origLastSyncAt;
      await db.updateInventoryStockAsync(sku, 'punePrimaryHub', origPune, 'sunilchain@gmail.com').catch(() => {});
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Transactional SELECT FOR UPDATE & Failure Rollback', status: 'FAIL', message: e.message });
  }

  // TEST 10: Customer Soft-Delete (History Preserved) & Targeted Admin Deletion
  try {
    const adapterAny = mysqlAdapter as any;
    const origPool = adapterAny.pool;
    const origConnected = adapterAny.connected;
    const origLastError = adapterAny.lastError;
    const origLastSyncAt = adapterAny.lastSyncAt;

    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const capturedQueries: Array<{ sql: string; params?: any[] }> = [];
    const mockConn: any = {
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => {},
      query: async (sql: string, params?: any[]) => {
        capturedQueries.push({ sql: sql.trim(), params });
        return [[]];
      }
    };
    adapterAny.pool = { getConnection: async () => mockConn };
    adapterAny.connected = true;

    try {
      // 1. Soft-delete customer who has historical orders
      const targetCustomerId = 'cust_01_vip';
      const ordersBefore = db.getOrders().filter(o => o.customerId === targetCustomerId).length;
      const archived = await db.softDeleteCustomerAsync(targetCustomerId, 'sunilchain@gmail.com');
      const archivedStateCaptured = archived.isActive === false && Boolean(archived.deletedAt);

      const hiddenInCrmList = !db.getCustomers().some(c => c.id === targetCustomerId);
      const retainedForHistoryLookup = db.getCustomerById(targetCustomerId)?.isActive === false;
      const ordersPreserved = db.getOrders().filter(o => o.customerId === targetCustomerId).length === ordersBefore;
      const softDeleteSqlIssued = capturedQueries.some(
        q =>
          q.sql.includes('UPDATE bvl_customers SET is_active = 0, deleted_at = NOW()') &&
          q.params?.[0] === targetCustomerId
      );

      // Verify returning patron reactivates seamlessly
      const { customer: reactivated } = db.findOrCreateCustomer({
        email: archived.email,
        fullName: archived.fullName
      });
      const reactivatedOk = reactivated.isActive === true && !reactivated.deletedAt;

      // 2. Targeted Admin User deletion (delegated account deleted, master account blocked)
      capturedQueries.length = 0;
      const delegatedAdmin = 'delegated.protect.test@bharatvarshcrafts.com';
      db.addPermittedManager(delegatedAdmin, 'sunilchain@gmail.com', 'Delegated Test Admin');
      await db.deleteAdminUserAsync(delegatedAdmin, 'sunilchain@gmail.com');
      const targetedAdminDeleteSql = capturedQueries.some(
        q => q.sql === 'DELETE FROM bvl_admin_users WHERE user_id = ?' && q.params?.[0] === delegatedAdmin
      );

      let masterProtected = false;
      try {
        await db.deleteAdminUserAsync('support@bharatvarshcrafts.com', 'sunilchain@gmail.com');
      } catch {
        masterProtected = true;
      }

      if (
        archivedStateCaptured &&
        hiddenInCrmList &&
        retainedForHistoryLookup &&
        ordersPreserved &&
        softDeleteSqlIssued &&
        reactivatedOk &&
        targetedAdminDeleteSql &&
        masterProtected
      ) {
        results.push({
          test: 'Customer Soft-Delete & Targeted Admin Deletion',
          status: 'PASS',
          message: 'Soft-deleted customer (is_active=0) hidden from CRM while preserving orders/audit trail; targeted admin DELETE verified.'
        });
      } else {
        results.push({
          test: 'Customer Soft-Delete & Targeted Admin Deletion',
          status: 'FAIL',
          message: `hidden=${hiddenInCrmList}, lookup=${retainedForHistoryLookup}, orders=${ordersPreserved}, softSql=${softDeleteSqlIssued}, reactivated=${reactivatedOk}, adminSql=${targetedAdminDeleteSql}, masterProtected=${masterProtected}`
        });
      }
    } finally {
      adapterAny.pool = origPool;
      adapterAny.connected = origConnected;
      adapterAny.lastError = origLastError;
      adapterAny.lastSyncAt = origLastSyncAt;
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Customer Soft-Delete & Targeted Admin Deletion', status: 'FAIL', message: e.message });
  }

  // TEST 11: RMA Restock Warehouse Routing (Pune Primary Hub vs Mumbai Warehouse)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    try {
      const targetOrder = await db.createOrderAsync({
        customerId: 'cust_02_recent',
        customerName: 'Ananya Deshmukh',
        customerEmail: 'ananya.deshmukh@gmail.com',
        customerPhone: '+91 99887 65432',
        status: 'DISPATCHED',
        currency: 'INR',
        subtotal: 14500,
        discountAmount: 0,
        taxAmount: 2610,
        shippingFee: 0,
        totalAmount: 17110,
        paymentGateway: 'STRIPE',
        paymentId: 'pi_test_rma_routing',
        paymentStatus: 'PAID',
        items: [
          {
            id: 'item_rma_test_1',
            orderId: '',
            productId: 'prod-w-purse-01',
            productName: 'The Meera Structured Flap Purse',
            sku: 'BVL-WOM-PRS-01',
            category: 'women',
            quantity: 1,
            unitPrice: 14500,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            hsnCode: '4202',
            gstRate: 0.18,
            taxAmount: 2610,
            lineTotal: 17110
          }
        ],
        shippingAddress: {
          id: 'addr_rma_1',
          customerId: 'cust_02_recent',
          recipientName: 'Ananya Deshmukh',
          phone: '+91 99887 65432',
          street: 'Penthouse 12B, Koregaon Park Plaza',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        },
        billingAddress: {
          id: 'addr_rma_1',
          customerId: 'cust_02_recent',
          recipientName: 'Ananya Deshmukh',
          phone: '+91 99887 65432',
          street: 'Penthouse 12B, Koregaon Park Plaza',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          country: 'India',
          isDefault: true,
          addressType: 'BILLING'
        }
      }, { skipStockDeduction: true });
      const purseSku = targetOrder.items[0].sku;
      const invBefore = db.getInventory().find(i => i.sku === purseSku)!;
      const puneBefore = invBefore.stockByLocation.punePrimaryHub;
      const mumbaiBefore = invBefore.stockByLocation.mumbaiWarehouse;

      // Default / explicit Pune Primary Hub restock
      await erpSync.processRMA({
        orderId: targetOrder.id,
        customerId: targetOrder.customerId,
        reason: 'TEXTURE_DEFECT',
        restockInWarehouse: true,
        restockLocation: 'punePrimaryHub',
        actorEmail: 'sunilchain@gmail.com'
      });

      const afterPune = db.getInventory().find(i => i.sku === purseSku)!;
      const puneIncrementedOnly =
        afterPune.stockByLocation.punePrimaryHub === puneBefore + 1 &&
        afterPune.stockByLocation.mumbaiWarehouse === mumbaiBefore;

      // Explicit Mumbai Warehouse restock
      await erpSync.processRMA({
        orderId: targetOrder.id,
        customerId: targetOrder.customerId,
        reason: 'COLOR_MISMATCH',
        restockInWarehouse: true,
        restockLocation: 'mumbaiWarehouse',
        actorEmail: 'sunilchain@gmail.com'
      });

      const afterMumbai = db.getInventory().find(i => i.sku === purseSku)!;
      const mumbaiIncrementedOnly =
        afterMumbai.stockByLocation.punePrimaryHub === puneBefore + 1 &&
        afterMumbai.stockByLocation.mumbaiWarehouse === mumbaiBefore + 1;

      if (puneIncrementedOnly && mumbaiIncrementedOnly) {
        results.push({
          test: 'RMA Restock Location Selector Routing',
          status: 'PASS',
          message: 'RMA restock routed accurately to Pune Primary Hub and Mumbai Warehouse based on operator selection.'
        });
      } else {
        results.push({
          test: 'RMA Restock Location Selector Routing',
          status: 'FAIL',
          message: `puneOnly=${puneIncrementedOnly}, mumbaiOnly=${mumbaiIncrementedOnly}`
        });
      }
    } finally {
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'RMA Restock Location Selector Routing', status: 'FAIL', message: e.message });
  }

  // TEST 12: Dual-Mode Cart Recovery Resume Links (Direct ID + Signed HMAC Token)
  try {
    const dbFile12 = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preDb12 = fs.existsSync(dbFile12) ? fs.readFileSync(dbFile12, 'utf-8') : null;
    try {
      const seededCart = db.saveCartState({
        id: 'cart_abandoned_01',
        customerId: 'cust_03_atrisk',
        email: 'karan.mehra@apextech.co',
        phone: '+91 97112 34567',
        items: [
          {
            productId: 'prod-t-bpk-01',
            productName: 'The Himalayan Transit Rucksack',
            sku: 'BVL-TRV-BPK-01',
            unitPrice: 24800,
            quantity: 1,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            imageUrl: '/assets/images/himalayan_transit_rucksack_editorial_1773992389098.jpg'
          }
        ],
        subtotal: 24800,
        currency: 'INR',
        isAbandoned: true,
        abandonedAt: new Date().toISOString(),
        recoveryStage: 'DETECTED',
        recoveryAttempts: 1,
        checkoutUrl: 'https://bharatvarshcrafts.com/checkout?resume=cart_abandoned_01',
        lastActiveAt: new Date().toISOString()
      });
      const directRes = cartRecovery.resolveResumableCart(seededCart.id);
      const signedToken = cartRecovery.signResumeToken(seededCart.id);
      const signedRes = cartRecovery.resolveResumableCart(seededCart.id, signedToken);
      const tamperedRes = cartRecovery.resolveResumableCart(seededCart.id, `${signedToken}tamper`);
      const missingRes = cartRecovery.resolveResumableCart('cart_does_not_exist');
      const resumeUrl = cartRecovery.buildCheckoutResumeUrl(seededCart.id);

      if (
        directRes.status === 'OK' &&
        !directRes.tokenVerified &&
        directRes.cart.items.length > 0 &&
        signedRes.status === 'OK' &&
        signedRes.tokenVerified &&
        signedRes.cart.email === 'karan.mehra@apextech.co' &&
        tamperedRes.status === 'INVALID_TOKEN' &&
        missingRes.status === 'NOT_FOUND' &&
        resumeUrl.includes('resume=cart_abandoned_01&token=')
      ) {
      results.push({
        test: 'Cart Recovery Resume Links & Token Verification',
        status: 'PASS',
        message: 'Verified direct cart ID lookup, HMAC-signed resume token validation, and tampered token rejection.'
      });
    } else {
      results.push({
        test: 'Cart Recovery Resume Links & Token Verification',
        status: 'FAIL',
        message: `direct=${directRes.status}, signed=${signedRes.status}, tampered=${tamperedRes.status}, missing=${missingRes.status}`
      });
      }
    } finally {
      if (preDb12) {
        fs.writeFileSync(dbFile12, preDb12, 'utf-8');
        (db as any).state = JSON.parse(preDb12);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Cart Recovery Resume Links & Token Verification', status: 'FAIL', message: e.message });
  }

  // TEST 13: Server-Side Master Admin Privilege Enforcement
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    try {
      const delegatedEmail = 'delegated.manager.rbac@bharatvarshcrafts.com';
      db.addPermittedManager(delegatedEmail, 'sunilchain@gmail.com', 'Delegated Ops Lead', 'OpsLead#2026');

      const delegatedJwt = signSessionJwt({
        sub: 'uid_delegated_rbac',
        email: delegatedEmail,
        name: 'Delegated Ops Lead',
        role: 'STORE_MANAGER'
      });
      const masterJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      const invokeMiddleware = async (mw: any, authHeader?: string) => {
        let statusCode = 200;
        let nextCalled = false;
        let body: any = null;
        const mockReq: any = {
          headers: authHeader ? { authorization: authHeader } : {},
          method: 'POST',
          originalUrl: '/api/store-management/gst-toggle',
          ip: '127.0.0.1'
        };
        const mockRes: any = {
          status(code: number) {
            statusCode = code;
            return this;
          },
          json(payload: any) {
            body = payload;
            return this;
          }
        };
        await mw(mockReq, mockRes, () => {
          nextCalled = true;
        });
        return { statusCode, nextCalled, body };
      };

      const delegatedStoreCheck = await invokeMiddleware(requireStoreManagementAccess, `Bearer ${delegatedJwt}`);
      const delegatedMasterCheck = await invokeMiddleware(requireMasterAdminAccess, `Bearer ${delegatedJwt}`);
      const unauthMasterCheck = await invokeMiddleware(requireMasterAdminAccess, undefined);
      const masterAllowedCheck = await invokeMiddleware(requireMasterAdminAccess, `Bearer ${masterJwt}`);

      let domainGstBlocked = false;
      try {
        db.updateGstInvoicing(false, delegatedEmail);
      } catch {
        domainGstBlocked = true;
      }

      if (
        delegatedStoreCheck.nextCalled &&
        !delegatedMasterCheck.nextCalled &&
        delegatedMasterCheck.statusCode === 403 &&
        !unauthMasterCheck.nextCalled &&
        unauthMasterCheck.statusCode === 401 &&
        masterAllowedCheck.nextCalled &&
        domainGstBlocked
      ) {
        results.push({
          test: 'Master-Admin Server-Side Enforcement',
          status: 'PASS',
          message: 'Blocked delegated Store Managers (403) and guests (401) from Master-only routes and domain helpers; allowed Master Super-Admin.'
        });
      } else {
        results.push({
          test: 'Master-Admin Server-Side Enforcement',
          status: 'FAIL',
          message: `store=${delegatedStoreCheck.nextCalled}, delMasterStatus=${delegatedMasterCheck.statusCode}, unauth=${unauthMasterCheck.statusCode}, masterNext=${masterAllowedCheck.nextCalled}, domainBlocked=${domainGstBlocked}`
        });
      }
    } finally {
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Master-Admin Server-Side Enforcement', status: 'FAIL', message: e.message });
  }

  // TEST 14: Signed Session JWTs, Salted scrypt Passwords, Passwordless Admin Block & Test Token Isolation
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const prevTestFlag = process.env.ENABLE_TEST_AUTH_TOKENS;

    try {
      // 1. Predictable unsigned tokens are always rejected
      const forgedAuth = resolveAuthToken('Bearer auth_token:sunilchain@gmail.com:STORE_MANAGER');
      const forgedFb = resolveAuthToken('Bearer fb_token:support@bharatvarshcrafts.com:STORE_MANAGER');

      // 2. Hardcoded test tokens are disabled when test flag is off, active only when enabled
      delete process.env.ENABLE_TEST_AUTH_TOKENS;
      const staticOff = process.env.NODE_ENV === 'test' ? null : resolveAuthToken('Bearer token_sunil');
      process.env.ENABLE_TEST_AUTH_TOKENS = 'true';
      const staticOn = resolveAuthToken('Bearer token_sunil');
      delete process.env.ENABLE_TEST_AUTH_TOKENS;

      // 3. HMAC-SHA256 JWT issuance + tamper rejection
      const validJwt = signSessionJwt({
        sub: 'uid_jwt_test',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const jwtVerified = verifySessionJwt(validJwt);
      const tamperedJwt = `${validJwt.slice(0, -4)}AAAA`;
      const jwtTamperedRejected = verifySessionJwt(tamperedJwt) === null;
      const resolvedJwt = resolveAuthToken(`Bearer ${validJwt}`);

      // 4. Salted scrypt hashing + passwordless founding admin block + patron registration/login
      const h1 = hashPassword('AtelierSecret#2026');
      const h2 = hashPassword('AtelierSecret#2026');
      const scryptFormatOk = h1.startsWith('scrypt$') && h1 !== h2 && verifyPassword('AtelierSecret#2026', h1).valid;

      const passwordlessAdminBlocked = !db.verifyAdminLogin('sunilchain@gmail.com', 'any_password').valid;

      const { customer: regCust } = db.registerPatronWithPassword({
        email: 'patron.scrypt.test@example.com',
        password: 'StrongPassword!99',
        fullName: 'Meera Kulkarni'
      });
      const patronValidLogin = db.verifyPatronLogin('patron.scrypt.test@example.com', 'StrongPassword!99').valid;
      const patronWrongPasswordRejected = !db.verifyPatronLogin('patron.scrypt.test@example.com', 'WrongPass!99').valid;

      if (
        forgedAuth === null &&
        forgedFb === null &&
        staticOff === null &&
        staticOn?.email === 'sunilchain@gmail.com' &&
        jwtVerified?.email === 'sunilchain@gmail.com' &&
        jwtTamperedRejected &&
        resolvedJwt?.isMasterAdmin === true &&
        scryptFormatOk &&
        passwordlessAdminBlocked &&
        regCust.email === 'patron.scrypt.test@example.com' &&
        patronValidLogin &&
        patronWrongPasswordRejected
      ) {
        results.push({
          test: 'Signed JWTs, Salted scrypt Passwords & Token Isolation',
          status: 'PASS',
          message: 'Rejected predictable auth_token strings and tampered JWTs; enforced salted scrypt for admins/patrons and isolated test tokens.'
        });
      } else {
        results.push({
          test: 'Signed JWTs, Salted scrypt Passwords & Token Isolation',
          status: 'FAIL',
          message: `forgedNull=${forgedAuth === null && forgedFb === null}, staticOff=${staticOff === null}, jwtOk=${Boolean(resolvedJwt)}, scrypt=${scryptFormatOk}, pwlessAdminBlocked=${passwordlessAdminBlocked}, patronOk=${patronValidLogin && patronWrongPasswordRejected}`
        });
      }
    } finally {
      if (prevTestFlag === undefined) {
        delete process.env.ENABLE_TEST_AUTH_TOKENS;
      } else {
        process.env.ENABLE_TEST_AUTH_TOKENS = prevTestFlag;
      }
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Signed JWTs, Salted scrypt Passwords & Token Isolation', status: 'FAIL', message: e.message });
  }

  // TEST 15: Authoritative Server-Side Checkout Pricing & Promo Code Enforcement
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const res = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Price Tamper Tester',
          customerEmail: 'price.audit.test@example.com',
          customerPhone: '+91 98201 12345',
          shippingAddress: {
            street: '204 Heritage Arcade, FC Road',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411004',
            country: 'India'
          },
          items: [
            {
              productId: 'prod-m-belt-01',
              sku: 'BVL-MEN-BLT-01',
              productName: 'Tampered Cheap Belt',
              unitPrice: 1,
              quantity: 1,
              leatherType: 'VEGETABLE_TANNED_HERITAGE'
            }
          ],
          subtotal: 1,
          discountAmount: 99999,
          discountCode: 'HEIRLOOM10'
        })
      });
      const data = await res.json();
      // Rajputana Bridle Belt catalog price = 4200; HEIRLOOM10 = 10% (420); taxable = 3780; 18% tax = 680; total = 4460
      const order = data.order;
      const serverPriceEnforced =
        res.status === 201 &&
        order &&
        order.items[0].unitPrice === 4200 &&
        order.subtotal === 4200 &&
        order.discountCode === 'HEIRLOOM10' &&
        order.discountAmount === 420 &&
        order.taxAmount === 680 &&
        order.totalAmount === 4460;

      const fakePromoRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Price Tamper Tester',
          customerEmail: 'price.audit.test@example.com',
          customerPhone: '+91 98201 12345',
          shippingAddress: {
            street: '204 Heritage Arcade, FC Road',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411004',
            country: 'India'
          },
          items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 1 }],
          discountCode: 'FREE99'
        })
      });

      if (serverPriceEnforced && fakePromoRes.status === 400) {
        results.push({
          test: 'Server-Side Checkout Pricing & Promo Enforcement',
          status: 'PASS',
          message: 'Ignored tampered client unitPrice/subtotal/discountAmount and enforced live catalog pricing (₹4,200) + HEIRLOOM10 math.'
        });
      } else {
        results.push({
          test: 'Server-Side Checkout Pricing & Promo Enforcement',
          status: 'FAIL',
          message: `serverPriceEnforced=${serverPriceEnforced}, fakePromoStatus=${fakePromoRes.status}, orderTotal=${order?.totalAmount}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Server-Side Checkout Pricing & Promo Enforcement', status: 'FAIL', message: e.message });
  }

  // TEST 16: Webhook Cryptographic Signature Verification & Isolated Abandonment Simulator
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const prevRzpSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    const prevStripeSecret = process.env.STRIPE_WEBHOOK_SECRET;
    const prevUnsignedFlag = process.env.ALLOW_UNSIGNED_TEST_WEBHOOKS;

    process.env.RAZORPAY_WEBHOOK_SECRET = 'test_rzp_webhook_secret_2026';
    process.env.STRIPE_WEBHOOK_SECRET = 'test_stripe_webhook_secret_2026';
    delete process.env.ALLOW_UNSIGNED_TEST_WEBHOOKS;

    const app = express();
    app.use(
      express.json({
        verify: (req: any, _res, buf) => {
          req.rawBody = buf;
        }
      })
    );
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const webhookPayload = JSON.stringify({
        eventId: `evt_sig_verify_${Date.now()}`,
        event: 'customer.created',
        timestamp: new Date().toISOString(),
        data: { email: 'signed.webhook.patron@example.com', fullName: 'Signed Webhook Patron' }
      });

      // 1. Missing signature (when unsigned bypass off)
      let missingSigRejected = true;
      if (process.env.NODE_ENV !== 'test') {
        const missingRes = await fetch(`http://127.0.0.1:${port}/api/webhooks/gateway`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: webhookPayload
        });
        missingSigRejected = missingRes.status === 401;
      }

      // 2. Invalid Razorpay signature -> 401
      const forgedRzpRes = await fetch(`http://127.0.0.1:${port}/api/webhooks/gateway`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': '0000000000000000deadbeef'
        },
        body: webhookPayload
      });

      // 3. Valid Razorpay HMAC-SHA256 signature -> 200
      const validRzpSig = crypto
        .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
        .update(webhookPayload, 'utf8')
        .digest('hex');
      const validRzpRes = await fetch(`http://127.0.0.1:${port}/api/webhooks/gateway`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': validRzpSig
        },
        body: webhookPayload
      });

      // 4. Valid Stripe HMAC-SHA256 signature -> 200 (idempotent duplicate)
      const ts = Math.floor(Date.now() / 1000);
      const validStripeHmac = crypto
        .createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET)
        .update(`${ts}.${webhookPayload}`, 'utf8')
        .digest('hex');
      const validStripeRes = await fetch(`http://127.0.0.1:${port}/api/webhooks/gateway`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'stripe-signature': `t=${ts},v1=${validStripeHmac}`
        },
        body: webhookPayload
      });

      // 5. Storefront abandonment simulator isolated endpoint -> 200 without gateway secrets
      const simRes = await fetch(`http://127.0.0.1:${port}/api/cart/simulate-abandonment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'sim.abandon@example.com',
          items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 1 }]
        })
      });
      const simData = await simRes.json();

      if (
        missingSigRejected &&
        forgedRzpRes.status === 401 &&
        validRzpRes.status === 200 &&
        validStripeRes.status === 200 &&
        simRes.status === 200 &&
        simData.cart?.isAbandoned === true &&
        simData.cart?.subtotal === 4200
      ) {
        results.push({
          test: 'Webhook HMAC Signatures & Simulator Isolation',
          status: 'PASS',
          message: 'Verified Razorpay and Stripe raw-body HMAC signatures (rejected forged/missing with 401) and isolated storefront abandonment simulator.'
        });
      } else {
        results.push({
          test: 'Webhook HMAC Signatures & Simulator Isolation',
          status: 'FAIL',
          message: `missing=${missingSigRejected}, forged=${forgedRzpRes.status}, rzp=${validRzpRes.status}, stripe=${validStripeRes.status}, sim=${simRes.status}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (prevRzpSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
      else process.env.RAZORPAY_WEBHOOK_SECRET = prevRzpSecret;
      if (prevStripeSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
      else process.env.STRIPE_WEBHOOK_SECRET = prevStripeSecret;
      if (prevUnsignedFlag === undefined) delete process.env.ALLOW_UNSIGNED_TEST_WEBHOOKS;
      else process.env.ALLOW_UNSIGNED_TEST_WEBHOOKS = prevUnsignedFlag;
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Webhook HMAC Signatures & Simulator Isolation', status: 'FAIL', message: e.message });
  }

  // TEST 17: Authenticated Scoping on /api/personalization-vector
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;

      // 1. Unauthenticated request cannot spoof 'cust_01_vip'
      const guestRes = await fetch(`http://127.0.0.1:${port}/api/personalization-vector`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_01_vip',
          productId: 'prod-m-belt-01',
          productName: 'The Rajputana Bridle Belt',
          monogramText: 'HACK'
        })
      });
      const guestData = await guestRes.json();

      // 2. Authenticated patron request binds strictly to authenticated customer's record
      const ananyaJwt = signSessionJwt({
        sub: 'uid_patron_02',
        email: 'ananya.deshmukh@gmail.com',
        name: 'Ananya Deshmukh',
        role: 'PATRON'
      });
      const authRes = await fetch(`http://127.0.0.1:${port}/api/personalization-vector`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ananyaJwt}`
        },
        body: JSON.stringify({
          customerId: 'cust_01_vip',
          productId: 'prod-w-purse-01',
          productName: 'The Meera Structured Flap Purse',
          monogramText: 'A.D'
        })
      });
      const authData = await authRes.json();

      if (
        guestRes.status === 201 &&
        guestData.vector?.customerId === 'cust_guest' &&
        authRes.status === 201 &&
        authData.vector?.customerId === 'cust_02_recent'
      ) {
        results.push({
          test: 'Personalization Vector Customer Scoping',
          status: 'PASS',
          message: 'Blocked spoofed customerId on guest requests (forced cust_guest) and bound authenticated requests to verified patron identity.'
        });
      } else {
        results.push({
          test: 'Personalization Vector Customer Scoping',
          status: 'FAIL',
          message: `guest=${guestData.vector?.customerId}, auth=${authData.vector?.customerId}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Personalization Vector Customer Scoping', status: 'FAIL', message: e.message });
  }

  // TEST 18: Dynamic Analytics & Retention Computation
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    try {
      const analyticsOrder = await db.createOrderAsync({
        customerId: 'cust_01_vip',
        customerName: 'Vikramaditya Singhania',
        customerEmail: 'vikram.singhania@heritagecrafts.in',
        customerPhone: '+91 98201 12345',
        status: 'DELIVERED',
        currency: 'INR',
        subtotal: 28900,
        discountAmount: 0,
        taxAmount: 5202,
        shippingFee: 0,
        totalAmount: 34102,
        paymentGateway: 'RAZORPAY',
        paymentId: 'pay_test_analytics_rma',
        paymentStatus: 'PAID',
        items: [
          {
            id: 'item_anl_1',
            orderId: '',
            productId: 'prod-t-brf-01',
            productName: 'The Viceroy Diplomat Briefcase',
            sku: 'BVL-TRV-BRF-01',
            category: 'travell',
            quantity: 1,
            unitPrice: 28900,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            hsnCode: '4202',
            gstRate: 0.18,
            taxAmount: 5202,
            lineTotal: 34102
          }
        ],
        shippingAddress: {
          id: 'addr_anl_1',
          customerId: 'cust_01_vip',
          recipientName: 'Vikramaditya Singhania',
          phone: '+91 98201 12345',
          street: '42 Singhania Manor, Altamount Road',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400026',
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        },
        billingAddress: {
          id: 'addr_anl_1',
          customerId: 'cust_01_vip',
          recipientName: 'Vikramaditya Singhania',
          phone: '+91 98201 12345',
          street: '42 Singhania Manor, Altamount Road',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400026',
          country: 'India',
          isDefault: true,
          addressType: 'BILLING'
        }
      }, { skipStockDeduction: true });

      const beforeHealth = computeOperationalHealth();
      const beforeCohorts = computeCohortRetention();
      const beforeVelocity = computeSkuReorderVelocity();

      // Trigger an RMA on the created order for HARDWARE_DAMAGE and check dynamic health recalculation
      await erpSync.processRMA({
        orderId: analyticsOrder.id,
        customerId: 'cust_01_vip',
        reason: 'HARDWARE_DAMAGE',
        restockInWarehouse: false,
        actorEmail: 'sunilchain@gmail.com'
      });

      const afterHealth = computeOperationalHealth();
      const totalReturnsIncreased = (afterHealth.totalReturns ?? 0) > (beforeHealth.totalReturns ?? 0);
      const transitDamageIncreased =
        afterHealth.returnRateByReason.transitDamage > beforeHealth.returnRateByReason.transitDamage;
      const cohortsValid = Array.isArray(beforeCohorts) && beforeCohorts.length > 0 && beforeCohorts.some(c => c.totalPatrons > 0);
      const velocityValid =
        Array.isArray(beforeVelocity) &&
        beforeVelocity.length > 0 &&
        beforeVelocity.every(v => typeof v.unitsSold30d === 'number' && typeof v.velocityTrend === 'string');

      if (totalReturnsIncreased && transitDamageIncreased && cohortsValid && velocityValid) {
        results.push({
          test: 'Dynamic Analytics, RMA Health & Cohort Computation',
          status: 'PASS',
          message: 'Derived RMA return-reason shares, transit SLAs, quarterly retention cohorts, and 30d SKU reorder velocity dynamically.'
        });
      } else {
        results.push({
          test: 'Dynamic Analytics, RMA Health & Cohort Computation',
          status: 'FAIL',
          message: `returnsInc=${totalReturnsIncreased}, transitInc=${transitDamageIncreased}, cohorts=${cohortsValid}, velocity=${velocityValid}`
        });
      }
    } finally {
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Dynamic Analytics, RMA Health & Cohort Computation', status: 'FAIL', message: e.message });
  }

  // TEST 19: Patron Self-Service Portal Scoping (/api/patron/overview)
  try {
    const dbFile19 = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preDb19 = fs.existsSync(dbFile19) ? fs.readFileSync(dbFile19, 'utf-8') : null;
    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      await db.createOrderAsync({
        customerId: 'cust_01_vip',
        customerName: 'Vikramaditya Singhania',
        customerEmail: 'vikram.singhania@heritagecrafts.in',
        customerPhone: '+91 98201 12345',
        status: 'DELIVERED',
        currency: 'INR',
        subtotal: 28900,
        discountAmount: 0,
        taxAmount: 5202,
        shippingFee: 0,
        totalAmount: 34102,
        paymentGateway: 'RAZORPAY',
        paymentId: 'pay_test_patron_scope',
        paymentStatus: 'PAID',
        items: [
          {
            id: 'item_scope_1',
            orderId: '',
            productId: 'prod-t-brf-01',
            productName: 'The Viceroy Diplomat Briefcase',
            sku: 'BVL-TRV-BRF-01',
            category: 'travell',
            quantity: 1,
            unitPrice: 28900,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            hsnCode: '4202',
            gstRate: 0.18,
            taxAmount: 5202,
            lineTotal: 34102
          }
        ],
        shippingAddress: {
          id: 'addr_scope_1',
          customerId: 'cust_01_vip',
          recipientName: 'Vikramaditya Singhania',
          phone: '+91 98201 12345',
          street: '42 Singhania Manor, Altamount Road',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400026',
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        },
        billingAddress: {
          id: 'addr_scope_1',
          customerId: 'cust_01_vip',
          recipientName: 'Vikramaditya Singhania',
          phone: '+91 98201 12345',
          street: '42 Singhania Manor, Altamount Road',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400026',
          country: 'India',
          isDefault: true,
          addressType: 'BILLING'
        }
      }, { skipStockDeduction: true });

      const port = (server.address() as any).port;
      const guestRes = await fetch(`http://127.0.0.1:${port}/api/patron/overview`);

      const vikramJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });
      const vikramRes = await fetch(`http://127.0.0.1:${port}/api/patron/overview`, {
        headers: { Authorization: `Bearer ${vikramJwt}` }
      });
      const vikramData = await vikramRes.json();

      const onlyVikramOrders =
        Array.isArray(vikramData.orders) &&
        vikramData.orders.length > 0 &&
        vikramData.orders.every((o: any) => o.customerEmail.toLowerCase() === 'vikram.singhania@heritagecrafts.in');
      const onlyVikramInvoices =
        Array.isArray(vikramData.invoices) &&
        vikramData.invoices.length > 0 &&
        vikramData.invoices.every((inv: any) => inv.customerId === vikramData.patron.customerId);
      const hasWarranties = Array.isArray(vikramData.warranties) && vikramData.warranties.length > 0;
      const hasCareKits = Array.isArray(vikramData.careKits) && vikramData.careKits.length > 0;

      if (guestRes.status === 401 && vikramRes.status === 200 && onlyVikramOrders && onlyVikramInvoices && hasWarranties && hasCareKits) {
        results.push({
          test: 'Patron Self-Service Portal Scoping',
          status: 'PASS',
          message: 'Rejected unauthenticated callers (401) and returned strictly patron-scoped orders, GST invoices, warranties, and care kits.'
        });
      } else {
        results.push({
          test: 'Patron Self-Service Portal Scoping',
          status: 'FAIL',
          message: `guest=${guestRes.status}, vikram=${vikramRes.status}, orders=${onlyVikramOrders}, inv=${onlyVikramInvoices}, warranties=${hasWarranties}, care=${hasCareKits}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preDb19) {
        fs.writeFileSync(dbFile19, preDb19, 'utf-8');
        (db as any).state = JSON.parse(preDb19);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Patron Self-Service Portal Scoping', status: 'FAIL', message: e.message });
  }

  // TEST 20: Real GST Invoice PDF & HTML Rendering + Ownership Enforcement
  try {
    const dbFile20 = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preDb20 = fs.existsSync(dbFile20) ? fs.readFileSync(dbFile20, 'utf-8') : null;
    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const createdInvOrder = await db.createOrderAsync({
        customerId: 'cust_01_vip',
        customerName: 'Vikramaditya Singhania',
        customerEmail: 'vikram.singhania@heritagecrafts.in',
        customerPhone: '+91 98201 12345',
        status: 'DELIVERED',
        currency: 'INR',
        subtotal: 28900,
        discountAmount: 0,
        taxAmount: 5202,
        shippingFee: 0,
        totalAmount: 34102,
        paymentGateway: 'RAZORPAY',
        paymentId: 'pay_test_pdf_acl',
        paymentStatus: 'PAID',
        items: [
          {
            id: 'item_pdf_1',
            orderId: '',
            productId: 'prod-t-brf-01',
            productName: 'The Viceroy Diplomat Briefcase',
            sku: 'BVL-TRV-BRF-01',
            category: 'travell',
            quantity: 1,
            unitPrice: 28900,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            hsnCode: '4202',
            gstRate: 0.18,
            taxAmount: 5202,
            lineTotal: 34102
          }
        ],
        shippingAddress: {
          id: 'addr_pdf_1',
          customerId: 'cust_01_vip',
          recipientName: 'Vikramaditya Singhania',
          phone: '+91 98201 12345',
          street: '42 Singhania Manor, Altamount Road',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400026',
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        },
        billingAddress: {
          id: 'addr_pdf_1',
          customerId: 'cust_01_vip',
          recipientName: 'Vikramaditya Singhania',
          phone: '+91 98201 12345',
          street: '42 Singhania Manor, Altamount Road',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400026',
          country: 'India',
          isDefault: true,
          addressType: 'BILLING'
        }
      }, { skipStockDeduction: true });

      const port = (server.address() as any).port;
      const invNum = createdInvOrder.invoiceNumber!;
      const slug = `${invNum.replace(/\//g, '-')}.pdf`;

      const unauthRes = await fetch(`http://127.0.0.1:${port}/api/erp/invoices/${slug}`);

      const ananyaJwt = signSessionJwt({
        sub: 'uid_ananya',
        email: 'ananya.deshmukh@gmail.com',
        name: 'Ananya Deshmukh',
        role: 'PATRON'
      });
      const otherPatronRes = await fetch(`http://127.0.0.1:${port}/api/erp/invoices/${slug}`, {
        headers: { Authorization: `Bearer ${ananyaJwt}` }
      });

      const vikramJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });
      const ownerPdfRes = await fetch(`http://127.0.0.1:${port}/api/erp/invoices/${slug}`, {
        headers: { Authorization: `Bearer ${vikramJwt}` }
      });
      const pdfBytes = Buffer.from(await ownerPdfRes.arrayBuffer());
      const isPdfValid =
        ownerPdfRes.status === 200 &&
        ownerPdfRes.headers.get('content-type')?.includes('application/pdf') === true &&
        pdfBytes.subarray(0, 8).toString('ascii').startsWith('%PDF-1.4');

      const ownerHtmlRes = await fetch(`http://127.0.0.1:${port}/api/erp/invoices/${slug}?format=html`, {
        headers: { Authorization: `Bearer ${vikramJwt}` }
      });
      const htmlBody = await ownerHtmlRes.text();
      const isHtmlValid =
        ownerHtmlRes.status === 200 &&
        htmlBody.includes(invNum) &&
        htmlBody.includes('27AABCB1234F1Z8');

      if (unauthRes.status === 401 && otherPatronRes.status === 403 && isPdfValid && isHtmlValid) {
        results.push({
          test: 'GST Invoice PDF & HTML Rendering + Access Control',
          status: 'PASS',
          message: 'Enforced 401/403 ownership rules and served valid %PDF-1.4 bytes and printable HTML tax invoice.'
        });
      } else {
        results.push({
          test: 'GST Invoice PDF & HTML Rendering + Access Control',
          status: 'FAIL',
          message: `unauth=${unauthRes.status}, other=${otherPatronRes.status}, pdfValid=${isPdfValid}, htmlValid=${isHtmlValid}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preDb20) {
        fs.writeFileSync(dbFile20, preDb20, 'utf-8');
        (db as any).state = JSON.parse(preDb20);
      }
    }
  } catch (e: any) {
    results.push({ test: 'GST Invoice PDF & HTML Rendering + Access Control', status: 'FAIL', message: e.message });
  }

  // TEST 21: External Integrations Live-or-Sandbox Graceful Adapters
  try {
    const prevRzpKey = process.env.RAZORPAY_KEY_ID;
    const prevRzpSec = process.env.RAZORPAY_KEY_SECRET;
    const prevStripe = process.env.STRIPE_SECRET_KEY;
    const prevShipToken = process.env.SHIPROCKET_API_TOKEN;
    const prevSmtpHost = process.env.SMTP_HOST;
    const prevWaToken = process.env.WHATSAPP_ACCESS_TOKEN;

    process.env.RAZORPAY_KEY_ID = 'rzp_test_placeholder_key';
    delete process.env.RAZORPAY_KEY_SECRET;
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.SHIPROCKET_API_TOKEN;
    delete process.env.SMTP_HOST;
    delete process.env.WHATSAPP_ACCESS_TOKEN;

    try {
      const placeholderBlocked = !isConfiguredCredential('rzp_test_placeholder_key') && !isConfiguredCredential('your_secret');
      const gwOrder = await createGatewayOrderOrIntent({
        gateway: 'RAZORPAY',
        amountInr: 4200,
        receipt: 'BVL-SBX-01',
        customerName: 'Sandbox Patron',
        customerEmail: 'sandbox@example.com'
      });
      const payLink = await createPaymentLink({
        gateway: 'STRIPE',
        amountInr: 4200,
        description: 'Bespoke Belt',
        customerName: 'Sandbox Patron',
        customerEmail: 'sandbox@example.com'
      });
      const awbRes = await allocateCourierAwb({
        order: db.getOrders()[0],
        courierPreference: 'SHIPROCKET'
      });
      const emailRes = await sendTransactionalEmail({
        to: 'sandbox@example.com',
        subject: 'Order Confirmation',
        text: 'Confirmed'
      });
      const waRes = await sendWhatsAppMessage({
        toPhone: '+91 98201 12345',
        text: 'Care Guide Ready'
      });

      if (
        placeholderBlocked &&
        gwOrder.mode === 'SANDBOX_FALLBACK' &&
        payLink.mode === 'SANDBOX_FALLBACK' &&
        payLink.paymentUrl.startsWith('https://') &&
        awbRes.mode === 'SANDBOX_FALLBACK' &&
        Boolean(awbRes.awbNumber) &&
        emailRes.mode === 'SANDBOX_FALLBACK' &&
        waRes.mode === 'SANDBOX_FALLBACK'
      ) {
        results.push({
          test: 'External Gateway Adapters & Sandbox Fallback',
          status: 'PASS',
          message: 'Filtered placeholder secrets and executed deterministic sandbox fallbacks across Razorpay, Stripe, Shiprocket, SMTP, and WhatsApp.'
        });
      } else {
        results.push({
          test: 'External Gateway Adapters & Sandbox Fallback',
          status: 'FAIL',
          message: `placeholderBlocked=${placeholderBlocked}, gw=${gwOrder.mode}, link=${payLink.mode}, awb=${awbRes.mode}`
        });
      }
    } finally {
      if (prevRzpKey === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = prevRzpKey;
      if (prevRzpSec === undefined) delete process.env.RAZORPAY_KEY_SECRET;
      else process.env.RAZORPAY_KEY_SECRET = prevRzpSec;
      if (prevStripe === undefined) delete process.env.STRIPE_SECRET_KEY;
      else process.env.STRIPE_SECRET_KEY = prevStripe;
      if (prevShipToken === undefined) delete process.env.SHIPROCKET_API_TOKEN;
      else process.env.SHIPROCKET_API_TOKEN = prevShipToken;
      if (prevSmtpHost === undefined) delete process.env.SMTP_HOST;
      else process.env.SMTP_HOST = prevSmtpHost;
      if (prevWaToken === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
      else process.env.WHATSAPP_ACCESS_TOKEN = prevWaToken;
    }
  } catch (e: any) {
    results.push({ test: 'External Gateway Adapters & Sandbox Fallback', status: 'FAIL', message: e.message });
  }

  // TEST 22: BOM Raw Material Deduction on Order Placement & Low-Stock Reorder Alerts
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    try {
      const targetBom = db.getBillOfMaterials().find(b => b.parentSku === 'BVL-TRV-BRF-01')!;
      const initialBomHand = targetBom.inventoryOnHand;

      // Set safety stock just below initial so deducting 1 order crosses threshold
      db.updateBomItemStock(targetBom.id, initialBomHand, initialBomHand - 1, 'sunilchain@gmail.com');

      await db.createOrderAsync({
        customerId: 'cust_bom_test',
        customerName: 'BOM Tester',
        customerEmail: 'bom.test@example.com',
        customerPhone: '+91 98000 00000',
        status: 'PROCESSING',
        currency: 'INR',
        subtotal: 57800,
        discountAmount: 0,
        taxAmount: 10404,
        shippingFee: 0,
        totalAmount: 68204,
        paymentGateway: 'RAZORPAY',
        paymentId: 'pay_bom_test',
        paymentStatus: 'PAID',
        items: [
          {
            id: 'item_bom_1',
            orderId: '',
            productId: 'prod-t-brf-01',
            productName: 'The Viceroy Diplomat Briefcase',
            sku: 'BVL-TRV-BRF-01',
            category: 'travell',
            quantity: 2,
            unitPrice: 28900,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            hsnCode: '4202',
            gstRate: 0.18,
            taxAmount: 10404,
            lineTotal: 68204
          }
        ],
        shippingAddress: {
          id: 'addr_bom',
          customerId: 'cust_bom_test',
          street: 'Test St',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        },
        billingAddress: {
          id: 'addr_bom_b',
          customerId: 'cust_bom_test',
          street: 'Test St',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          country: 'India',
          isDefault: true,
          addressType: 'BILLING'
        }
      });

      const updatedBom = db.getBillOfMaterials().find(b => b.id === targetBom.id)!;
      const expectedBomHand = Math.max(0, initialBomHand - targetBom.quantityPerUnit * 2);
      const alerts = db.getLowStockAlerts();
      const alertTriggered = alerts.lowStockBom.some(b => b.id === targetBom.id);

      if (updatedBom.inventoryOnHand === expectedBomHand && alertTriggered) {
        results.push({
          test: 'BOM Consumption on Order & Low-Stock Alerts',
          status: 'PASS',
          message: `Deducted ${targetBom.quantityPerUnit * 2} ${targetBom.unit} from BOM on order placement and raised low-stock alert.`
        });
      } else {
        results.push({
          test: 'BOM Consumption on Order & Low-Stock Alerts',
          status: 'FAIL',
          message: `bomHand=${updatedBom.inventoryOnHand} (expected ${expectedBomHand}), alertTriggered=${alertTriggered}`
        });
      }
    } finally {
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'BOM Consumption on Order & Low-Stock Alerts', status: 'FAIL', message: e.message });
  }

  // TEST 23: Operational Rules & Dynamic Promo Code Validation
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      const rulesRes = await fetch(`http://127.0.0.1:${port}/api/store-management/operational-rules`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminJwt}`
        },
        body: JSON.stringify({
          abandonmentThresholdMinutes: 25,
          supplierGstin: '27AABCB1234F1Z8',
          gstRatePercent: 12,
          promoCodes: [
            { code: 'ATELIER20', discountPercent: 20, active: true, description: 'Bespoke VIP 20% Off' }
          ]
        })
      });

      const validateRes = await fetch(`http://127.0.0.1:${port}/api/checkout/validate-promo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'atelier20' })
      });
      const validateData = await validateRes.json();

      const checkoutRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Promo Config Tester',
          customerEmail: 'promo.rules@example.com',
          customerPhone: '+91 98201 23456',
          shippingAddress: {
            street: '18 Koregaon Park Lane 5',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          },
          items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 1 }],
          discountCode: 'ATELIER20'
        })
      });
      const checkoutData = await checkoutRes.json();
      // Belt=4200, ATELIER20 -> discount=840, taxable=3360, 12% GST = 403, total = 3763
      const o = checkoutData.order;

      if (
        rulesRes.status === 200 &&
        validateRes.status === 200 &&
        validateData.discountPercent === 20 &&
        checkoutRes.status === 201 &&
        o?.discountAmount === 840 &&
        o?.taxAmount === 403 &&
        o?.totalAmount === 3763 &&
        db.getConfig().abandonmentThresholdMinutes === 25
      ) {
        results.push({
          test: 'Operational Rules & Dynamic Promo Engine',
          status: 'PASS',
          message: 'Persisted dynamic GST rate (12%), abandonment threshold (25m), and custom promo ATELIER20 enforced cleanly in checkout.'
        });
      } else {
        results.push({
          test: 'Operational Rules & Dynamic Promo Engine',
          status: 'FAIL',
          message: `rules=${rulesRes.status}, validate=${validateRes.status}, total=${o?.totalAmount}, tax=${o?.taxAmount}, disc=${o?.discountAmount}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Operational Rules & Dynamic Promo Engine', status: 'FAIL', message: e.message });
  }

  // TEST 24: Firebase RS256 Token Verification Edge Cases (Offline RSA-2048 & Key Rotation)
  try {
    const origFetch = globalThis.fetch;
    const projectId = 'gen-lang-client-0774833728';
    const expectedIss = `https://securetoken.google.com/${projectId}`;

    const keyPair1 = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    const keyPair2 = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });

    let activeCerts: Record<string, string> = { 'kid-primary-1': keyPair1.publicKey };
    let certFetchCount = 0;

    globalThis.fetch = (async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('securetoken@system.gserviceaccount.com')) {
        certFetchCount += 1;
        return new Response(JSON.stringify(activeCerts), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=3600'
          }
        });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    const signRs256Jwt = (
      headerObj: Record<string, any>,
      payloadObj: Record<string, any>,
      privKey: string
    ): string => {
      const h = Buffer.from(JSON.stringify(headerObj)).toString('base64url');
      const p = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
      const signer = crypto.createSign('RSA-SHA256');
      signer.update(`${h}.${p}`);
      signer.end();
      const sig = signer.sign(privKey).toString('base64url');
      return `${h}.${p}.${sig}`;
    };

    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const basePayload = {
        aud: projectId,
        iss: expectedIss,
        sub: 'firebase-uid-edge-01',
        email: 'RS256.Patron@Example.COM ',
        email_verified: true,
        name: 'Aarav Rao',
        iat: nowSec - 30,
        exp: nowSec + 1800
      };

      // 1. Valid RS256 token & normalized email + verification
      const validJwt = signRs256Jwt({ alg: 'RS256', kid: 'kid-primary-1' }, basePayload, keyPair1.privateKey);
      const validClaims = await verifyFirebaseIdToken(validJwt);

      // 2. Cache hit check (no duplicate cert fetch)
      const fetchBeforeCacheHit = certFetchCount;
      const cachedClaims = await verifyFirebaseIdToken(validJwt);
      const cacheHitAvoidedRefetch = certFetchCount === fetchBeforeCacheHit && cachedClaims?.uid === 'firebase-uid-edge-01';

      // 3. Key rotation: unknown kid triggers one refresh and succeeds with rotated cert
      activeCerts = { 'kid-primary-1': keyPair1.publicKey, 'kid-rotated-2': keyPair2.publicKey };
      const rotatedJwt = signRs256Jwt(
        { alg: 'RS256', kid: 'kid-rotated-2' },
        { ...basePayload, sub: 'firebase-uid-rotated' },
        keyPair2.privateKey
      );
      const rotatedClaims = await verifyFirebaseIdToken(rotatedJwt);

      // 4. Edge-case rejections
      const expiredJwt = signRs256Jwt(
        { alg: 'RS256', kid: 'kid-primary-1' },
        { ...basePayload, exp: nowSec - 5 },
        keyPair1.privateKey
      );
      const wrongAudJwt = signRs256Jwt(
        { alg: 'RS256', kid: 'kid-primary-1' },
        { ...basePayload, aud: 'wrong-firebase-project' },
        keyPair1.privateKey
      );
      const wrongIssJwt = signRs256Jwt(
        { alg: 'RS256', kid: 'kid-primary-1' },
        { ...basePayload, iss: 'https://securetoken.google.com/wrong-project' },
        keyPair1.privateKey
      );
      const futureIatJwt = signRs256Jwt(
        { alg: 'RS256', kid: 'kid-primary-1' },
        { ...basePayload, iat: nowSec + 600 },
        keyPair1.privateKey
      );
      const missingEmailJwt = signRs256Jwt(
        { alg: 'RS256', kid: 'kid-primary-1' },
        { ...basePayload, email: '' },
        keyPair1.privateKey
      );
      const hs256AlgJwt = signRs256Jwt({ alg: 'HS256', kid: 'kid-primary-1' }, basePayload, keyPair1.privateKey);
      const tamperedSigJwt = `${validJwt.slice(0, -8)}AAAAAAAA`;

      const [rExp, rAud, rIss, rIat, rEmail, rAlg, rSig] = await Promise.all([
        verifyFirebaseIdToken(expiredJwt),
        verifyFirebaseIdToken(wrongAudJwt),
        verifyFirebaseIdToken(wrongIssJwt),
        verifyFirebaseIdToken(futureIatJwt),
        verifyFirebaseIdToken(missingEmailJwt),
        verifyFirebaseIdToken(hs256AlgJwt),
        verifyFirebaseIdToken(tamperedSigJwt)
      ]);

      const allEdgeRejectionsNull = [rExp, rAud, rIss, rIat, rEmail, rAlg, rSig].every(r => r === null);

      // 5. Env override precedence check for custom Hostinger Firebase project
      const prevFbProjectEnv = process.env.FIREBASE_PROJECT_ID;
      let envOverrideOk = false;
      try {
        process.env.FIREBASE_PROJECT_ID = 'custom-hostinger-fb';
        const customJwt = signRs256Jwt(
          { alg: 'RS256', kid: 'kid-primary-1' },
          {
            ...basePayload,
            aud: 'custom-hostinger-fb',
            iss: 'https://securetoken.google.com/custom-hostinger-fb',
            sub: 'firebase-uid-custom-env'
          },
          keyPair1.privateKey
        );
        const customClaims = await verifyFirebaseIdToken(customJwt);
        envOverrideOk = customClaims?.uid === 'firebase-uid-custom-env';
      } finally {
        if (prevFbProjectEnv === undefined) delete process.env.FIREBASE_PROJECT_ID;
        else process.env.FIREBASE_PROJECT_ID = prevFbProjectEnv;
      }

      if (
        validClaims?.email === 'rs256.patron@example.com' &&
        validClaims?.emailVerified === true &&
        cacheHitAvoidedRefetch &&
        rotatedClaims?.uid === 'firebase-uid-rotated' &&
        allEdgeRejectionsNull &&
        envOverrideOk
      ) {
        results.push({
          test: 'Firebase RS256 Edge Cases & Key Rotation',
          status: 'PASS',
          message: 'Verified valid RS256 JWTs, token cache reuse, kid key rotation refresh, env project override, and rejected expired/aud/iss/iat/alg/email/signature edge cases.'
        });
      } else {
        results.push({
          test: 'Firebase RS256 Edge Cases & Key Rotation',
          status: 'FAIL',
          message: `valid=${Boolean(validClaims)}, cache=${cacheHitAvoidedRefetch}, rotated=${Boolean(rotatedClaims)}, rejections=${allEdgeRejectionsNull}, envOverride=${envOverrideOk}`
        });
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  } catch (e: any) {
    results.push({ test: 'Firebase RS256 Edge Cases & Key Rotation', status: 'FAIL', message: e.message });
  }

  // TEST 25: Checkout Price Manipulation, Quantity/SKU Mismatch & Inactive Promo Rejection
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;

      // Seed an inactive promo rule to ensure inactive promos are rejected at checkout
      db.updateOperationalSettings(
        {
          promoCodes: [
            ...db.getConfig().promoCodes,
            { code: 'EXPIRED50', discountPercent: 50, active: false, description: 'Retired seasonal promo' }
          ]
        },
        'sunilchain@gmail.com'
      );

      // 1. Negative / zero quantity rejected (400)
      const validTamperShipping = {
        customerName: 'Tamper Audit Patron',
        customerEmail: 'tamper@example.com',
        customerPhone: '+91 98201 34567',
        shippingAddress: {
          street: '42 Marine Drive Apartments',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400020',
          country: 'India'
        }
      };

      const zeroQtyRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...validTamperShipping,
          items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 0 }]
        })
      });
      const negQtyRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...validTamperShipping,
          items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: -3 }]
        })
      });

      // 2. Mismatched productId / sku pair rejected (400)
      const mismatchRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...validTamperShipping,
          items: [{ productId: 'prod-m-belt-01', sku: 'BVL-TRV-BRF-01', quantity: 1 }]
        })
      });

      // 3. Unknown SKU rejected (400)
      const unknownRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...validTamperShipping,
          items: [{ productId: 'prod-nonexistent', sku: 'BVL-FAKE-999', quantity: 1 }]
        })
      });

      // 4. Inactive promo code rejected (400)
      const inactivePromoRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...validTamperShipping,
          items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 1 }],
          discountCode: 'EXPIRED50'
        })
      });

      // 5. Multi-item manipulated unitPrice/subtotal/tax/total ignored in favor of authoritative catalog prices
      const multiTamperRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Multi-Item Tamper Audit',
          customerEmail: 'multi.tamper@example.com',
          customerPhone: '+91 98201 34568',
          shippingAddress: {
            street: '42 Marine Drive Apartments',
            city: 'Mumbai',
            state: 'Maharashtra',
            pincode: '400020',
            country: 'India'
          },
          items: [
            { productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 2, unitPrice: 1 },
            { productId: 'prod-m-wal-01', sku: 'BVL-MEN-WAL-01', quantity: 1, unitPrice: 5 }
          ],
          subtotal: 7,
          discountAmount: 5000,
          taxAmount: 0,
          totalAmount: 7
        })
      });
      const multiData = await multiTamperRes.json();
      const o = multiData.order;
      // 2 * 4200 + 1 * 3800 = 12200; 18% GST = 2196; total = 14396
      const multiTotalsEnforced =
        multiTamperRes.status === 201 &&
        o?.items?.[0]?.unitPrice === 4200 &&
        o?.items?.[1]?.unitPrice === 3800 &&
        o?.subtotal === 12200 &&
        o?.discountAmount === 0 &&
        o?.taxAmount === 2196 &&
        o?.totalAmount === 14396;

      if (
        zeroQtyRes.status === 400 &&
        negQtyRes.status === 400 &&
        mismatchRes.status === 400 &&
        unknownRes.status === 400 &&
        inactivePromoRes.status === 400 &&
        multiTotalsEnforced
      ) {
        results.push({
          test: 'Checkout Tampering, SKU Mismatch & Promo Guards',
          status: 'PASS',
          message: 'Rejected 0/negative quantities, ID/SKU mismatches, unknown SKUs, inactive promos (400), and overwrote multi-item price tampering.'
        });
      } else {
        results.push({
          test: 'Checkout Tampering, SKU Mismatch & Promo Guards',
          status: 'FAIL',
          message: `zero=${zeroQtyRes.status}, neg=${negQtyRes.status}, mismatch=${mismatchRes.status}, unknown=${unknownRes.status}, inactivePromo=${inactivePromoRes.status}, multi=${multiTotalsEnforced}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Checkout Tampering, SKU Mismatch & Promo Guards', status: 'FAIL', message: e.message });
  }

  // TEST 26: Concurrent Stock Depletion (Race-Safe Allocation Without Overselling)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      // Set exact stock = 2 units total across both hubs
      await db.updateInventoryStockAsync('BVL-MEN-BLT-01', 'punePrimaryHub', 2, 'sunilchain@gmail.com');
      await db.updateInventoryStockAsync('BVL-MEN-BLT-01', 'mumbaiWarehouse', 0, 'sunilchain@gmail.com');

      // Fire 5 parallel checkout requests for 1 unit each
      const responses = await Promise.all(
        [1, 2, 3, 4, 5].map(idx =>
          fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              customerName: `Concurrent Patron ${idx}`,
              customerEmail: `concurrent.${idx}@example.com`,
              customerPhone: `+91 98201 4455${idx}`,
              shippingAddress: {
                street: `${idx}00 Residency Road`,
                city: 'Bengaluru',
                state: 'Karnataka',
                pincode: '560025',
                country: 'India'
              },
              items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 1 }]
            })
          })
        )
      );

      const statuses = responses.map(r => r.status);
      const createdCount = statuses.filter(s => s === 201).length;
      const conflictCount = statuses.filter(s => s === 409).length;
      const finalInv = db.getInventory().find(i => i.sku === 'BVL-MEN-BLT-01')!;
      const finalDeactivated = db.getCatalog().products.find((p: any) => p.sku === 'BVL-MEN-BLT-01')!;

      if (
        createdCount === 2 &&
        conflictCount === 3 &&
        finalInv.stockByLocation.punePrimaryHub === 0 &&
        finalInv.stockByLocation.mumbaiWarehouse === 0 &&
        finalDeactivated.inStock === false
      ) {
        results.push({
          test: 'Concurrent Stock Depletion & Oversell Prevention',
          status: 'PASS',
          message: 'Serialized 5 parallel checkout requests for 2 remaining units: 2 succeeded (201), 3 rejected (409), 0 negative stock.'
        });
      } else {
        results.push({
          test: 'Concurrent Stock Depletion & Oversell Prevention',
          status: 'FAIL',
          message: `created=${createdCount}, conflict=${conflictCount}, pune=${finalInv.stockByLocation.punePrimaryHub}, mumbai=${finalInv.stockByLocation.mumbaiWarehouse}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Concurrent Stock Depletion & Oversell Prevention', status: 'FAIL', message: e.message });
  }

  // TEST 27: RMA Restock & GST Credit-Note Math (Intra-State CGST/SGST vs Inter-State IGST)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    try {
      // A. Intra-State (Maharashtra) Order -> Restock in Mumbai Warehouse + CGST/SGST Credit Note
      const intraOrder = await db.createOrderAsync({
        customerId: 'cust_rma_intra',
        customerName: 'Intra RMA Patron',
        customerEmail: 'intra.rma@example.com',
        customerPhone: '+91 98200 11111',
        status: 'PROCESSING',
        currency: 'INR',
        subtotal: 4200,
        discountAmount: 0,
        taxAmount: 756,
        shippingFee: 0,
        totalAmount: 4956,
        paymentGateway: 'RAZORPAY',
        paymentId: 'pay_rma_intra',
        paymentStatus: 'PAID',
        items: [
          {
            id: 'item_rma_intra',
            orderId: '',
            productId: 'prod-m-belt-01',
            productName: 'The Rajputana Bridle Belt',
            sku: 'BVL-MEN-BLT-01',
            category: 'men',
            quantity: 1,
            unitPrice: 4200,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            hsnCode: '4203',
            gstRate: 0.18,
            taxAmount: 756,
            lineTotal: 4956
          }
        ],
        shippingAddress: {
          id: 'addr_mh',
          customerId: 'cust_rma_intra',
          street: 'FC Road',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411004',
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        },
        billingAddress: {
          id: 'addr_mh_b',
          customerId: 'cust_rma_intra',
          street: 'FC Road',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411004',
          country: 'India',
          isDefault: true,
          addressType: 'BILLING'
        }
      });

      const mumbaiBeforeRma = db.getInventory().find(i => i.sku === 'BVL-MEN-BLT-01')!.stockByLocation.mumbaiWarehouse;
      const intraRma = await erpSync.processRMA({
        orderId: intraOrder.id,
        customerId: intraOrder.customerId,
        reason: 'COLOR_MISMATCH',
        restockInWarehouse: true,
        restockLocation: 'mumbaiWarehouse',
        actorEmail: 'sunilchain@gmail.com'
      });
      const mumbaiAfterRma = db.getInventory().find(i => i.sku === 'BVL-MEN-BLT-01')!.stockByLocation.mumbaiWarehouse;

      const intraMathOk =
        mumbaiAfterRma === mumbaiBeforeRma + 1 &&
        intraRma.order.status === 'RETURNED' &&
        intraRma.order.paymentStatus === 'REFUNDED' &&
        intraRma.creditNote?.originalInvoiceNumber === intraOrder.invoiceNumber &&
        intraRma.creditNote?.taxableValue === 4200 &&
        intraRma.creditNote?.cgstAmount === 378 &&
        intraRma.creditNote?.sgstAmount === 378 &&
        intraRma.creditNote?.igstAmount === 0 &&
        intraRma.creditNote?.totalCreditAmount === 4956;

      // B. Inter-State (Delhi) Order -> Non-Restock Hardware Damage + IGST Credit Note
      const interOrder = await db.createOrderAsync({
        customerId: 'cust_rma_inter',
        customerName: 'Inter RMA Patron',
        customerEmail: 'inter.rma@example.com',
        customerPhone: '+91 98111 22222',
        status: 'PROCESSING',
        currency: 'INR',
        subtotal: 7600,
        discountAmount: 0,
        taxAmount: 1368,
        shippingFee: 0,
        totalAmount: 8968,
        paymentGateway: 'RAZORPAY',
        paymentId: 'pay_rma_inter',
        paymentStatus: 'PAID',
        items: [
          {
            id: 'item_rma_inter',
            orderId: '',
            productId: 'prod-m-wal-01',
            productName: 'The Bifold Heirloom Folio',
            sku: 'BVL-MEN-WAL-01',
            category: 'men',
            quantity: 2,
            unitPrice: 3800,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            hsnCode: '4202',
            gstRate: 0.18,
            taxAmount: 1368,
            lineTotal: 8968
          }
        ],
        shippingAddress: {
          id: 'addr_dl',
          customerId: 'cust_rma_inter',
          street: 'Connaught Place',
          city: 'New Delhi',
          state: 'Delhi',
          pincode: '110001',
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        },
        billingAddress: {
          id: 'addr_dl_b',
          customerId: 'cust_rma_inter',
          street: 'Connaught Place',
          city: 'New Delhi',
          state: 'Delhi',
          pincode: '110001',
          country: 'India',
          isDefault: true,
          addressType: 'BILLING'
        }
      });

      const walStockBefore = db.getInventory().find(i => i.sku === 'BVL-MEN-WAL-01')!;
      const walTotalBefore = walStockBefore.stockByLocation.punePrimaryHub + walStockBefore.stockByLocation.mumbaiWarehouse;

      const interRma = await erpSync.processRMA({
        orderId: interOrder.id,
        customerId: interOrder.customerId,
        reason: 'HARDWARE_DAMAGE',
        restockInWarehouse: false,
        actorEmail: 'sunilchain@gmail.com'
      });

      const walStockAfter = db.getInventory().find(i => i.sku === 'BVL-MEN-WAL-01')!;
      const walTotalAfter = walStockAfter.stockByLocation.punePrimaryHub + walStockAfter.stockByLocation.mumbaiWarehouse;

      const interMathOk =
        walTotalAfter === walTotalBefore &&
        interRma.creditNote?.taxableValue === 7600 &&
        interRma.creditNote?.cgstAmount === 0 &&
        interRma.creditNote?.sgstAmount === 0 &&
        interRma.creditNote?.igstAmount === 1368 &&
        interRma.creditNote?.totalCreditAmount === 8968;

      // C. Suspended GST module omits credit note generation cleanly
      db.updateGstInvoicing(false, 'sunilchain@gmail.com');
      const suspendedRma = await erpSync.processRMA({
        orderId: intraOrder.id,
        customerId: intraOrder.customerId,
        reason: 'INCORRECT_SIZE',
        restockInWarehouse: false,
        actorEmail: 'sunilchain@gmail.com'
      });

      if (intraMathOk && interMathOk && suspendedRma.creditNote === undefined) {
        results.push({
          test: 'RMA Restock & GST Credit-Note Math',
          status: 'PASS',
          message: 'Verified intra-state CGST/SGST split, inter-state IGST credit note math, restock hub routing, non-restock stock preservation, and GST toggle guard.'
        });
      } else {
        results.push({
          test: 'RMA Restock & GST Credit-Note Math',
          status: 'FAIL',
          message: `intra=${intraMathOk}, inter=${interMathOk}, suspendedCn=${Boolean(suspendedRma.creditNote)}`
        });
      }
    } finally {
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'RMA Restock & GST Credit-Note Math', status: 'FAIL', message: e.message });
  }

  // TEST 28: CatalogManager SKU Reconciliation (Create, Rename + BOM Sync, Duplicate Reject, Delete Orphan Cleanup)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preTestCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      const baseCatalog = structuredClone(db.getRawCatalog());

      // 1. Add a new catalog product with explicit hub initial stock
      const newProduct = {
        id: 'prod-sku-sync-test',
        category: 'men',
        productType: 'Wallets',
        name: 'The Atelier Card Sleeve',
        sku: 'BVL-MEN-CRD-99',
        price: 2900,
        currency: 'INR',
        description: 'Compact hand-stitched card sleeve.',
        features: ['Steerhide'],
        images: ['/assets/images/product_men_belt_wallet_1794461808951.jpg'],
        hsnCode: '4202',
        gstRate: 0.18,
        solutionEngine: 'EVERYDAY_CARRY',
        inStock: true,
        allowCustomization: true,
        careKitIncluded: true,
        initialPuneStock: 7,
        initialMumbaiStock: 3
      };

      const addRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          catalog: {
            categories: baseCatalog.categories,
            products: [...baseCatalog.products, newProduct]
          }
        })
      });
      const createdInv = db.getInventory().find(i => i.sku === 'BVL-MEN-CRD-99');
      const createdReconciled =
        addRes.status === 200 &&
        createdInv?.productId === 'prod-sku-sync-test' &&
        createdInv?.stockByLocation.punePrimaryHub === 7 &&
        createdInv?.stockByLocation.mumbaiWarehouse === 3;

      // 2. Rename an existing SKU that has linked BOM materials (BVL-TRV-BRF-01 -> BVL-TRV-BRF-V2)
      const renamedProducts = db.getRawCatalog().products.map((p: any) =>
        p.sku === 'BVL-TRV-BRF-01' ? { ...p, sku: 'BVL-TRV-BRF-V2', price: 29500 } : p
      );
      const renameRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          catalog: { categories: baseCatalog.categories, products: renamedProducts }
        })
      });
      const renamedInvMatches = db.getInventory().filter(i => i.productId === 'prod-t-brf-01');
      const bomSynced =
        db.getBillOfMaterials().filter(b => b.parentSku === 'BVL-TRV-BRF-V2').length === 3 &&
        db.getBillOfMaterials().filter(b => b.parentSku === 'BVL-TRV-BRF-01').length === 0;
      const renameReconciled =
        renameRes.status === 200 &&
        renamedInvMatches.length === 1 &&
        renamedInvMatches[0].sku === 'BVL-TRV-BRF-V2' &&
        renamedInvMatches[0].sellingPrice === 29500 &&
        bomSynced;

      // 3. Duplicate SKU (case-insensitive collision) rejected with HTTP 400
      const duplicateProducts = db.getRawCatalog().products.map((p: any) =>
        p.id === 'prod-sku-sync-test' ? { ...p, sku: 'bvl-men-blt-01' } : p
      );
      const dupRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          catalog: { categories: baseCatalog.categories, products: duplicateProducts }
        })
      });

      // 4. Delete added product -> removes orphan inventory record cleanly
      const cleanedProducts = db.getRawCatalog().products.filter((p: any) => p.id !== 'prod-sku-sync-test');
      const delRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          catalog: { categories: baseCatalog.categories, products: cleanedProducts }
        })
      });
      const orphanRemoved = !db.getInventory().some(i => i.productId === 'prod-sku-sync-test' || i.sku === 'BVL-MEN-CRD-99');

      if (createdReconciled && renameReconciled && dupRes.status === 400 && delRes.status === 200 && orphanRemoved) {
        results.push({
          test: 'CatalogManager SKU Reconciliation & Duplicate Guard',
          status: 'PASS',
          message: 'Seeded new SKU inventory, propagated SKU renames to inventory + BOM parentSku, blocked duplicate SKUs (400), and purged deleted SKU orphans.'
        });
      } else {
        results.push({
          test: 'CatalogManager SKU Reconciliation & Duplicate Guard',
          status: 'FAIL',
          message: `created=${createdReconciled}, renamed=${renameReconciled}, dupStatus=${dupRes.status}, delStatus=${delRes.status}, orphanRemoved=${orphanRemoved}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
      if (preTestCatalogRaw) {
        fs.writeFileSync(catalogFile, preTestCatalogRaw, 'utf-8');
        (db as any).catalogCache = JSON.parse(preTestCatalogRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'CatalogManager SKU Reconciliation & Duplicate Guard', status: 'FAIL', message: e.message });
  }

  // TEST 29: Mixed-Rate & Dynamic Store-Default Per-SKU GST Checkout (POST /api/checkout/place-order)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preTestCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      // 1. Set store default GST to 12%
      const rulesRes = await fetch(`http://127.0.0.1:${port}/api/store-management/operational-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ gstRatePercent: 12 })
      });

      // 2. Add a 5% explicit GST SKU alongside default SKUs (no gstRate set -> inherits 12%)
      const baseCatalog = structuredClone(db.getRawCatalog());
      const fivePctProd = {
        id: 'prod-gst-5-test',
        category: 'men',
        productType: 'Care',
        name: 'Pure Beeswax Heritage Balm',
        sku: 'BVL-GST-FIVE',
        price: 2000,
        currency: 'INR',
        description: 'Organic beeswax dressing at 5% GST slab.',
        features: ['Natural beeswax'],
        images: ['/assets/images/product_men_belt_wallet_1794461808951.jpg'],
        hsnCode: '3405',
        gstRate: 0.05,
        solutionEngine: 'LIFETIME_HEIRLOOM_CARE',
        inStock: true,
        allowCustomization: false,
        careKitIncluded: false,
        initialPuneStock: 10,
        initialMumbaiStock: 5
      };

      const catRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          catalog: {
            categories: baseCatalog.categories,
            products: [...baseCatalog.products, fivePctProd]
          }
        })
      });

      // 3. Place mixed cart checkout with HEIRLOOM10 promo (10%):
      // Belt (4200, inherits 12%) + Balm (2000, explicit 5%) = 6200 subtotal
      // Discount 10% = 620 -> Taxable = 5580 -> Proportional: Belt taxable 3780 * 12% = 454; Balm taxable 1800 * 5% = 90
      // Total tax = 544; Total = 6124
      const orderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Mixed GST Patron',
          customerEmail: 'mixed.gst@example.com',
          customerPhone: '+91 98201 55667',
          shippingAddress: {
            street: '77 Boat Club Road',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          },
          items: [
            { productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 1 },
            { productId: 'prod-gst-5-test', sku: 'BVL-GST-FIVE', quantity: 1 }
          ],
          discountCode: 'HEIRLOOM10'
        })
      });
      const orderData = await orderRes.json();
      const o = orderData.order;
      const inv = db.getInvoices().find(i => i.orderId === o?.id);

      const beltLine = o?.items?.find((it: any) => it.sku === 'BVL-MEN-BLT-01');
      const balmLine = o?.items?.find((it: any) => it.sku === 'BVL-GST-FIVE');

      const mathMatches =
        rulesRes.status === 200 &&
        catRes.status === 200 &&
        orderRes.status === 201 &&
        beltLine?.gstRate === 0.12 &&
        beltLine?.taxAmount === 454 &&
        balmLine?.gstRate === 0.05 &&
        balmLine?.taxAmount === 90 &&
        o?.subtotal === 6200 &&
        o?.discountAmount === 620 &&
        o?.taxAmount === 544 &&
        o?.totalAmount === 6124 &&
        inv?.taxableValue === 5580 &&
        inv?.totalInvoiceAmount === 6124;

      if (mathMatches) {
        results.push({
          test: 'Mixed Per-SKU GST & Store-Default Fallback Checkout',
          status: 'PASS',
          message: 'Verified mixed cart tax math (12% store default + 5% SKU override + HEIRLOOM10 promo = ₹544 tax, ₹6,124 total).'
        });
      } else {
        results.push({
          test: 'Mixed Per-SKU GST & Store-Default Fallback Checkout',
          status: 'FAIL',
          message: `status=${orderRes.status}, beltTax=${beltLine?.taxAmount} (${beltLine?.gstRate}), balmTax=${balmLine?.taxAmount} (${balmLine?.gstRate}), orderTax=${o?.taxAmount}, total=${o?.totalAmount}, invTotal=${inv?.totalInvoiceAmount}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
      if (preTestCatalogRaw) {
        fs.writeFileSync(catalogFile, preTestCatalogRaw, 'utf-8');
        (db as any).catalogCache = JSON.parse(preTestCatalogRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Mixed Per-SKU GST & Store-Default Fallback Checkout', status: 'FAIL', message: e.message });
  }

  // TEST 30: Corporate Kanban Push to ERP Sales Order & Duplicate Guard
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      const brfSku = 'BVL-TRV-BRF-01';
      const origPuneQty = db.getInventory().find(i => i.sku === brfSku)!.stockByLocation.punePrimaryHub;
      const targetBom = db.getBillOfMaterials().find(b => b.parentSku === brfSku)!;
      const origBomQty = targetBom.inventoryOnHand;

      // 1. Create B2B lead with SKU items
      const createLeadRes = await fetch(`http://127.0.0.1:${port}/api/crm/leads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          companyName: 'Sahyadri Hospitality Group',
          contactPerson: 'Neha Deshmukh',
          email: 'procurement@sahyadri.in',
          phone: '+91 98220 55441',
          dealValueInr: 28900,
          status: 'QUOTE_ISSUED',
          items: [{ sku: brfSku, quantity: 1 }]
        })
      });
      const leadId = (await createLeadRes.json()).lead?.id;

      // 2. Push lead to real ERP Sales Order via POST /api/erp/quotes/push-order
      const pushRes = await fetch(`http://127.0.0.1:${port}/api/erp/quotes/push-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          leadId,
          items: [{ sku: brfSku, quantity: 1 }],
          dealType: 'WHOLESALE_BULK'
        })
      });
      const pushData = await pushRes.json();

      const updatedPuneQty = db.getInventory().find(i => i.sku === brfSku)!.stockByLocation.punePrimaryHub;
      const updatedBomQty = db.getBillOfMaterials().find(b => b.id === targetBom.id)!.inventoryOnHand;
      const linkedInvoice = db.getInvoices().find(inv => inv.orderId === pushData.order?.id);

      // 3. Verify duplicate push is rejected with 409 both via quotes/push-order and PATCH /crm/leads/:id
      const dupPushRes = await fetch(`http://127.0.0.1:${port}/api/erp/quotes/push-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ leadId, items: [{ sku: brfSku, quantity: 1 }] })
      });
      const dupPatchRes = await fetch(`http://127.0.0.1:${port}/api/crm/leads/${leadId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ status: 'ORDER_CONFIRMED' })
      });

      const ok =
        createLeadRes.status === 201 &&
        pushRes.status === 201 &&
        Boolean(pushData.order?.orderNumber) &&
        Boolean(linkedInvoice?.invoiceNumber) &&
        pushData.lead?.status === 'ORDER_CONFIRMED' &&
        pushData.lead?.erpOrderId === pushData.order?.id &&
        pushData.lead?.erpOrderNumber === pushData.order?.orderNumber &&
        updatedPuneQty === origPuneQty - 1 &&
        updatedBomQty === Math.max(0, origBomQty - targetBom.quantityPerUnit) &&
        dupPushRes.status === 409 &&
        dupPatchRes.status === 409;

      if (ok) {
        results.push({
          test: 'Corporate Kanban Push to ERP Order & Duplicate Guard',
          status: 'PASS',
          message: `Pushed lead to ERP Order ${pushData.order.orderNumber}, issued invoice, deducted Pune stock + BOM, and blocked duplicate pushes (409).`
        });
      } else {
        results.push({
          test: 'Corporate Kanban Push to ERP Order & Duplicate Guard',
          status: 'FAIL',
          message: `push=${pushRes.status}, erpOrderId=${pushData.lead?.erpOrderId}, stock=${updatedPuneQty}/${origPuneQty - 1}, dupPush=${dupPushRes.status}, dupPatch=${dupPatchRes.status}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Corporate Kanban Push to ERP Order & Duplicate Guard', status: 'FAIL', message: e.message });
  }

  // TEST 31: Inbox Patron Phone Lookup Enrichment & WhatsApp Dispatch Validation
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      // Ensure cust_01_vip has a valid phone while linked raw ticket does not pre-store customerPhone
      const cust = db.getCustomerById('cust_01_vip')!;
      cust.phone = '+91 98201 12345';
      const rawTickets = (db as any).state.supportTickets as any[];
      const targetTicket = rawTickets.find(t => t.customerId === 'cust_01_vip') || rawTickets[0];
      delete targetTicket.customerPhone;

      // 1. GET /api/crm/tickets enriches customerPhone from customer record
      const ticketsRes = await fetch(`http://127.0.0.1:${port}/api/crm/tickets`, {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const ticketsData = await ticketsRes.json();
      const enrichedTicket = (ticketsData.tickets || []).find((t: any) => t.id === targetTicket.id);

      // 2. POST WhatsApp reply resolves patron phone (passes phone validation check)
      const replyWithPhoneRes = await fetch(`http://127.0.0.1:${port}/api/crm/tickets/${targetTicket.id}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ text: 'Your dispatch AWB is ready.', channel: 'WHATSAPP' })
      });
      const replyWithPhoneData = await replyWithPhoneRes.json();

      // 3. Clearing customer phone yields 'Valid patron phone number missing'
      cust.phone = '';
      delete targetTicket.customerPhone;
      const replyNoPhoneRes = await fetch(`http://127.0.0.1:${port}/api/crm/tickets/${targetTicket.id}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ text: 'Follow-up check.', channel: 'WHATSAPP' })
      });
      const replyNoPhoneData = await replyNoPhoneRes.json();

      const ok =
        ticketsRes.status === 200 &&
        enrichedTicket?.customerPhone === '+91 98201 12345' &&
        replyWithPhoneRes.status === 200 &&
        replyWithPhoneData.ticket?.customerPhone === '+91 98201 12345' &&
        replyWithPhoneData.delivery?.fallbackReason !== 'Valid patron phone number missing' &&
        replyNoPhoneRes.status === 200 &&
        replyNoPhoneData.delivery?.fallbackReason === 'Valid patron phone number missing';

      if (ok) {
        results.push({
          test: 'Inbox Patron Phone Lookup & WhatsApp Reply Validation',
          status: 'PASS',
          message: 'Enriched ticket customerPhone from customer profile and passed resolved toPhone into WhatsApp dispatcher.'
        });
      } else {
        results.push({
          test: 'Inbox Patron Phone Lookup & WhatsApp Reply Validation',
          status: 'FAIL',
          message: `enriched=${enrichedTicket?.customerPhone}, withPhoneReason=${replyWithPhoneData.delivery?.fallbackReason}, noPhoneReason=${replyNoPhoneData.delivery?.fallbackReason}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Inbox Patron Phone Lookup & WhatsApp Reply Validation', status: 'FAIL', message: e.message });
  }

  // TEST 32: Granular Staff RBAC Matrix (SUPPORT_AGENT vs LOGISTICS_COORDINATOR vs STORE_MANAGER)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const base = `http://127.0.0.1:${port}/api`;
      const masterJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      const supportEmail = 'agent.rbac.test@bharatvarshcrafts.com';
      const logisticsEmail = 'logistics.rbac.test@bharatvarshcrafts.com';

      const addSupport = await fetch(`${base}/store-management/permitted-managers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${masterJwt}` },
        body: JSON.stringify({
          email: supportEmail,
          displayName: 'Concierge Agent',
          password: 'AgentPass#2026',
          role: 'SUPPORT_AGENT'
        })
      });

      const addLogistics = await fetch(`${base}/store-management/permitted-managers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${masterJwt}` },
        body: JSON.stringify({
          email: logisticsEmail,
          displayName: 'Pune Logistics Hub Lead',
          password: 'LogisticsPass#2026',
          role: 'LOGISTICS_COORDINATOR'
        })
      });

      const loginSupportRes = await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: supportEmail, password: 'AgentPass#2026' })
      });
      const loginSupport = await loginSupportRes.json();

      const loginLogisticsRes = await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: logisticsEmail, password: 'LogisticsPass#2026' })
      });
      const loginLogistics = await loginLogisticsRes.json();

      const supportToken = loginSupport.token as string;
      const logisticsToken = loginLogistics.token as string;

      // Support Agent checks
      const [saCrm, saTickets, saKanban, saAnalytics, saErpInv, saErpPush, saAdminCfg] = await Promise.all([
        fetch(`${base}/crm/customers`, { headers: { Authorization: `Bearer ${supportToken}` } }),
        fetch(`${base}/crm/tickets`, { headers: { Authorization: `Bearer ${supportToken}` } }),
        fetch(`${base}/crm/kanban`, { headers: { Authorization: `Bearer ${supportToken}` } }),
        fetch(`${base}/analytics/dashboard`, { headers: { Authorization: `Bearer ${supportToken}` } }),
        fetch(`${base}/erp/inventory`, { headers: { Authorization: `Bearer ${supportToken}` } }),
        fetch(`${base}/erp/quotes/push-order`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${supportToken}` },
          body: JSON.stringify({ items: [{ sku: 'BVL-MEN-BLT-01', quantity: 1 }] })
        }),
        fetch(`${base}/store-management/config`, { headers: { Authorization: `Bearer ${supportToken}` } })
      ]);

      // Logistics Coordinator checks
      const [lcErpInv, lcErpOrders, lcErpInvDocs, lcAnalytics, lcCrmCust, lcPayLinks, lcAdminCfg] = await Promise.all([
        fetch(`${base}/erp/inventory`, { headers: { Authorization: `Bearer ${logisticsToken}` } }),
        fetch(`${base}/erp/orders`, { headers: { Authorization: `Bearer ${logisticsToken}` } }),
        fetch(`${base}/erp/invoices`, { headers: { Authorization: `Bearer ${logisticsToken}` } }),
        fetch(`${base}/analytics/dashboard`, { headers: { Authorization: `Bearer ${logisticsToken}` } }),
        fetch(`${base}/crm/customers`, { headers: { Authorization: `Bearer ${logisticsToken}` } }),
        fetch(`${base}/crm/payment-links`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${logisticsToken}` },
          body: JSON.stringify({ amountInr: 1000 })
        }),
        fetch(`${base}/store-management/config`, { headers: { Authorization: `Bearer ${logisticsToken}` } })
      ]);

      // Store Manager check
      const [smCrm, smErp, smAnalytics, smAdmin] = await Promise.all([
        fetch(`${base}/crm/customers`, { headers: { Authorization: `Bearer ${masterJwt}` } }),
        fetch(`${base}/erp/inventory`, { headers: { Authorization: `Bearer ${masterJwt}` } }),
        fetch(`${base}/analytics/dashboard`, { headers: { Authorization: `Bearer ${masterJwt}` } }),
        fetch(`${base}/store-management/config`, { headers: { Authorization: `Bearer ${masterJwt}` } })
      ]);

      const supportOk =
        loginSupport.user?.role === 'SUPPORT_AGENT' &&
        saCrm.status === 200 &&
        saTickets.status === 200 &&
        saKanban.status === 200 &&
        saAnalytics.status === 200 &&
        saErpInv.status === 403 &&
        saErpPush.status === 403 &&
        saAdminCfg.status === 403;

      const logisticsOk =
        loginLogistics.user?.role === 'LOGISTICS_COORDINATOR' &&
        lcErpInv.status === 200 &&
        lcErpOrders.status === 200 &&
        lcErpInvDocs.status === 200 &&
        lcAnalytics.status === 200 &&
        lcCrmCust.status === 403 &&
        lcPayLinks.status === 403 &&
        lcAdminCfg.status === 403;

      const managerOk =
        smCrm.status === 200 && smErp.status === 200 && smAnalytics.status === 200 && smAdmin.status === 200;

      if (addSupport.status === 200 && addLogistics.status === 200 && supportOk && logisticsOk && managerOk) {
        results.push({
          test: 'Granular Staff RBAC Matrix (CRM vs ERP vs Store Manager)',
          status: 'PASS',
          message: 'Enforced strict SUPPORT_AGENT (CRM+Analytics only), LOGISTICS_COORDINATOR (ERP+Analytics only), and STORE_MANAGER full access.'
        });
      } else {
        results.push({
          test: 'Granular Staff RBAC Matrix (CRM vs ERP vs Store Manager)',
          status: 'FAIL',
          message: `supportOk=${supportOk} (${saErpInv.status}/${saAdminCfg.status}), logisticsOk=${logisticsOk} (${lcCrmCust.status}/${lcAdminCfg.status}), managerOk=${managerOk}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Granular Staff RBAC Matrix (CRM vs ERP vs Store Manager)', status: 'FAIL', message: e.message });
  }

  // TEST 33: Code-to-MySQL Schema Parity (21 Tables, Columns, Nullable GST, & Strict ENUMs)
  try {
    const schemaSql = fs.readFileSync(path.resolve(process.cwd(), 'mysql-schema.sql'), 'utf-8');
    const adapterSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/mysqlAdapter.ts'), 'utf-8');
    const typesSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/types/index.ts'), 'utf-8');

    const missingInSchema = MYSQL_TABLE_NAMES.filter(t => !schemaSql.includes(`CREATE TABLE IF NOT EXISTS ${t}`));
    const missingInAdapter = MYSQL_TABLE_NAMES.filter(t => !adapterSrc.includes(`CREATE TABLE IF NOT EXISTS ${t}`));

    const expectedChecks = [
      "ENUM('PATRON', 'STORE_MANAGER', 'SUPPORT_AGENT', 'LOGISTICS_COORDINATOR')",
      "ENUM('PROCESSING', 'DISPATCHED', 'DELIVERED', 'CANCELLED', 'RETURNED')",
      "ENUM('RAZORPAY', 'STRIPE', 'CASH_ON_DELIVERY')",
      "ENUM('PAID', 'PENDING', 'REFUNDED', 'FAILED')",
      "ENUM('NEW_LEAD', 'SWATCH_DISPATCHED', 'QUOTE_ISSUED', 'ORDER_CONFIRMED', 'FULFILLED')",
      'gst_rate DECIMAL(5,4) NULL DEFAULT NULL',
      'customer_phone VARCHAR(32)',
      'erp_order_id VARCHAR(64)',
      'erp_order_number VARCHAR(64)',
      'ip_address VARCHAR(64)',
      'deleted_at DATETIME NULL',
      'is_active TINYINT(1) NOT NULL DEFAULT 1',
      'safety_stock INT NOT NULL DEFAULT 20',
      'recipient_name VARCHAR(191)',
      'fk_bvl_addr_customer FOREIGN KEY (customer_id) REFERENCES bvl_customers(id) ON DELETE CASCADE',
      'offer_price DECIMAL(12,2) NULL DEFAULT NULL',
      'video_url TEXT NULL',
      'allow_bio_cactus TINYINT(1) NOT NULL DEFAULT 1',
      'wishlist_json LONGTEXT NULL',
      'seo_json LONGTEXT NULL',
      'color_variants_json LONGTEXT NULL',
      'loyalty_points_redeemed INT NOT NULL DEFAULT 0',
      'remaining_points INT NOT NULL DEFAULT 0',
      'buyer_company_name VARCHAR(191) NULL',
      'buyer_gstin VARCHAR(32) NULL'
    ];
    const missingSchemaClauses = expectedChecks.filter(c => !schemaSql.includes(c));
    const missingAdapterClauses = expectedChecks.filter(c => !adapterSrc.includes(c));

    const expectedTypes = [
      'identityUid?: string;',
      'deletedAt?: string | null;',
      'items?: CorporateGiftingLeadItem[];',
      'erpOrderId?: string;',
      'erpOrderNumber?: string;',
      'customerPhone?: string;',
      'ipAddress?: string;',
      'safetyStock?: number;',
      'addresses?: CustomerAddress[];',
      'wishlist?: WishlistItem[];',
      'recipientName?: string;',
      'offerPrice?: number;',
      'videoUrl?: string;',
      'allowBioCactus?: boolean;',
      'seo?: SeoMetadata;',
      'colorVariants?: ProductColorVariant[];',
      'loyaltyPointsRedeemed?: number;',
      'loyaltyCreditStatus?: LoyaltyCreditStatus;',
      'buyerCompanyName?: string;',
      'buyerGstin?: string;'
    ];
    const missingTypeFields = expectedTypes.filter(f => !typesSrc.includes(f));

    if (
      MYSQL_TABLE_NAMES.length === 23 &&
      missingInSchema.length === 0 &&
      missingInAdapter.length === 0 &&
      missingSchemaClauses.length === 0 &&
      missingAdapterClauses.length === 0 &&
      missingTypeFields.length === 0
    ) {
      results.push({
        test: 'Code-to-MySQL Schema Parity Audit (23 Normalized Tables)',
        status: 'PASS',
        message: 'Verified 1:1 parity across src/types/index.ts, mysqlAdapter.ts, and mysql-schema.sql for all 23 tables, columns, and ENUMs.'
      });
    } else {
      results.push({
        test: 'Code-to-MySQL Schema Parity Audit (23 Normalized Tables)',
        status: 'FAIL',
        message: `tables=${MYSQL_TABLE_NAMES.length}, missingSchema=${missingInSchema.join(',')}, missingAdapter=${missingInAdapter.join(',')}, clauses=${missingSchemaClauses.join(',')}|${missingAdapterClauses.join(',')}, types=${missingTypeFields.join(',')}`
      });
    }
  } catch (e: any) {
    results.push({ test: 'Code-to-MySQL Schema Parity Audit (23 Normalized Tables)', status: 'FAIL', message: e.message });
  }

  // TEST 34: Idempotent ensureTables() Migration & Full 21-Table Round-Trip Sync/Hydration
  try {
    const adapterAny = mysqlAdapter as any;
    const prevPool = adapterAny.pool;
    const prevConnected = adapterAny.connected;
    const prevLastError = adapterAny.lastError;
    const prevLastSync = adapterAny.lastSyncAt;

    try {
      // 1. Verify ensureTables() INFORMATION_SCHEMA migration adds missing columns/indexes & updates ENUM
      const executedDdl: string[] = [];
      const mockMigrationConn: any = {
        query: async (sql: string, params?: any[]) => {
          const clean = sql.trim();
          executedDdl.push(clean);
          if (clean.includes('INFORMATION_SCHEMA.COLUMNS')) {
            const col = params?.[1];
            if (col === 'customer_phone' || col === 'erp_order_id' || col === 'ip_address') {
              return [[]];
            }
            if (params?.[0] === 'bvl_admin_users' && col === 'role') {
              return [[{ COLUMN_TYPE: 'varchar(32)', IS_NULLABLE: 'NO' }]];
            }
            return [[{ COLUMN_TYPE: "enum('PATRON','STORE_MANAGER','SUPPORT_AGENT','LOGISTICS_COORDINATOR')", IS_NULLABLE: 'YES' }]];
          }
          if (clean.includes('INFORMATION_SCHEMA.STATISTICS')) {
            const idx = params?.[1];
            return [[{ cnt: idx === 'idx_bvl_orders_customer' ? 0 : 1 }]];
          }
          return [[]];
        }
      };
      await mysqlAdapter.ensureTables(mockMigrationConn);

      const addedMissingCols =
        executedDdl.some(q => q.includes('ALTER TABLE `bvl_support_tickets` ADD COLUMN `customer_phone`')) &&
        executedDdl.some(q => q.includes('ALTER TABLE `bvl_corporate_leads` ADD COLUMN `erp_order_id`')) &&
        executedDdl.some(q => q.includes('ALTER TABLE `bvl_audit_logs` ADD COLUMN `ip_address`')) &&
        executedDdl.some(q => q.includes('ALTER TABLE `bvl_admin_users` MODIFY COLUMN `role` ENUM')) &&
        executedDdl.some(q => q.includes('CREATE INDEX `idx_bvl_orders_customer` ON `bvl_orders`'));

      // 2. Round-trip syncStateWithConnection + saveCatalogSnapshot -> loadStateSnapshot + loadCatalogSnapshot
      const sampleState = structuredClone(db.getFullStateSnapshot());
      const testPassHash = hashPassword('RoundTrip#2026');
      sampleState.config.adminCredentials.push({
        userId: 'roundtrip.support@bharatvarshcrafts.com',
        displayName: 'Roundtrip Agent',
        role: 'SUPPORT_AGENT',
        passwordHash: testPassHash,
        addedBy: 'sunilchain@gmail.com',
        addedAt: '2026-11-01T10:00:00.000Z',
        isMaster: false
      });
      sampleState.patronCredentials = {
        ...(sampleState.patronCredentials || {}),
        'roundtrip.patron@example.com': {
          email: 'roundtrip.patron@example.com',
          passwordHash: testPassHash,
          updatedAt: '2026-11-01T10:05:00.000Z'
        }
      };
      if (sampleState.customers[0]) {
        sampleState.customers[0].wishlist = [
          {
            productId: 'prod-t-brf-01',
            sku: 'BVL-TRV-BRF-01',
            productName: 'The Diplomat Double-Gusset Briefcase',
            addedAt: '2026-11-28T10:00:00.000Z'
          }
        ];
      }
      if (sampleState.customers[1]) {
        sampleState.customers[1].isActive = false;
        sampleState.customers[1].deletedAt = '2026-11-02T12:00:00.000Z';
      }
      sampleState.corporateGiftingLeads.push({
        id: 'corp_rt_01',
        companyName: 'Maratha Heritage Hotels',
        contactPerson: 'Kavita Kulkarni',
        email: 'kavita@marathahotels.in',
        phone: '+91 98220 99887',
        estimatedQuantity: 25,
        budgetRangeInr: '3,00,000',
        interestCategory: 'TRANSIT_FOLIOS',
        status: 'ORDER_CONFIRMED',
        swatchKitAwb: 'SRK-SWATCH-77',
        items: [{ sku: 'BVL-TRV-BRF-01', quantity: 2, unitPrice: 28900 }],
        erpOrderId: 'ord_rt_99',
        erpOrderNumber: 'BVL-2026-9999',
        notes: 'Custom brass clasp',
        dealValueInr: 57800,
        createdAt: '2026-11-01T09:00:00.000Z'
      });
      if (sampleState.supportTickets[0]) {
        sampleState.supportTickets[0].customerPhone = '+91 98201 77665';
      }
      sampleState.auditLogs.unshift({
        id: 'audit_rt_01',
        actorEmail: 'sunilchain@gmail.com',
        action: 'ROUNDTRIP_CHECK',
        category: 'STORE_MANAGEMENT',
        details: 'Verified full schema hydration',
        timestamp: '2026-11-01T11:00:00.000Z',
        ipAddress: '203.0.113.42'
      });

      const sampleCatalog = structuredClone(db.getRawCatalog());
      if (sampleCatalog.categories[0]) {
        sampleCatalog.categories[0].seo = {
          ogTitle: 'RoundTrip Category OG Title',
          ogDescription: 'RoundTrip custom category OpenGraph description.',
          keywords: 'roundtrip, category, seo'
        };
      }
      if (sampleCatalog.products[0]) {
        sampleCatalog.products[0].gstRate = 0.05;
        sampleCatalog.products[0].offerPrice = Math.max(1000, Math.round(sampleCatalog.products[0].price * 0.85));
        sampleCatalog.products[0].images = [
          '/assets/images/rt_slot1.jpg',
          '/assets/images/rt_slot2.jpg',
          '/assets/images/rt_slot3.jpg',
          '/assets/images/rt_slot4.jpg'
        ];
        sampleCatalog.products[0].image = '/assets/images/rt_slot1.jpg';
        sampleCatalog.products[0].videoUrl = '/assets/images/rt_showcase.mp4';
        sampleCatalog.products[0].seo = {
          ogTitle: 'RoundTrip Product OG Title',
          ogDescription: 'RoundTrip custom product OpenGraph description.',
          keywords: 'roundtrip product seo, leathercraft'
        };
        sampleCatalog.products[0].colorVariants = [
          {
            id: 'var-rt-01',
            variantSku: 'VAR-RT-01',
            colorName: 'RoundTrip Cognac',
            colorHex: '#8B4513',
            puneStock: 7,
            mumbaiStock: 11,
            isDefault: true
          }
        ];
      }
      if (sampleCatalog.products[1]) {
        delete sampleCatalog.products[1].gstRate;
        delete sampleCatalog.products[1].offerPrice;
        delete sampleCatalog.products[1].videoUrl;
        sampleCatalog.products[1].allowCustomization = false;
        sampleCatalog.products[1].allowBioCactus = false;
      }

      // In-memory MySQL table store captured from INSERT queries
      const tableStore = new Map<string, any[]>();
      const pushRow = (tbl: string, keyCol: string, rowObj: Record<string, any>) => {
        const list = tableStore.get(tbl) || [];
        const idx = list.findIndex(r => r[keyCol] === rowObj[keyCol]);
        if (idx >= 0) list[idx] = rowObj;
        else list.push(rowObj);
        tableStore.set(tbl, list);
      };

      const mockRoundTripConn: any = {
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        query: async (sql: string, params: any[] = []) => {
          const clean = sql.replace(/\s+/g, ' ').trim();
          if (clean.startsWith('INSERT INTO bvl_app_state')) {
            pushRow('bvl_app_state', 'state_key', { state_key: params[0], state_json: params[1] });
          } else if (clean.startsWith('INSERT INTO bvl_store_config')) {
            pushRow('bvl_store_config', 'id', {
              id: params[0],
              gst_invoicing_enabled: params[1],
              abandonment_threshold_minutes: params[2],
              primary_hub_city: params[3],
              supplier_gstin: params[4],
              gst_rate_percent: params[5],
              promo_codes_json: params[6],
              master_super_admins_json: params[7],
              permitted_store_managers_json: params[8],
              updated_at: params[9],
              last_updated_by: params[10]
            });
          } else if (clean.startsWith('INSERT INTO bvl_admin_users')) {
            pushRow('bvl_admin_users', 'user_id', {
              user_id: params[0],
              display_name: params[1],
              role: params[2],
              password_hash: params[3],
              is_master: params[4],
              added_by: params[5],
              added_at: params[6]
            });
          } else if (clean.startsWith('INSERT INTO bvl_patron_credentials')) {
            pushRow('bvl_patron_credentials', 'email', {
              email: params[0],
              password_hash: params[1],
              updated_at: params[2]
            });
          } else if (clean.startsWith('INSERT INTO bvl_customers')) {
            pushRow('bvl_customers', 'id', {
              id: params[0],
              identity_uid: params[1],
              email: params[2],
              phone: params[3],
              full_name: params[4],
              role: params[5],
              total_orders: params[6],
              lifetime_value: params[7],
              average_order_value: params[8],
              refund_rate: params[9],
              days_since_last_order: params[10],
              last_order_date: params[11],
              rfm_segment: params[12],
              rfm_score_json: params[13],
              discount_orders_count: params[14],
              loyalty_points: params[15],
              store_credit_balance: params[16],
              tags_json: params[17],
              utm_source: params[18],
              utm_medium: params[19],
              acquisition_cost: params[20],
              is_active: params[21],
              deleted_at: params[22],
              created_at: params[23],
              updated_at: params[24],
              wishlist_json: params[25]
            });
          } else if (clean.startsWith('INSERT INTO bvl_customer_addresses')) {
            pushRow('bvl_customer_addresses', 'id', {
              id: params[0],
              customer_id: params[1],
              recipient_name: params[2],
              phone: params[3],
              street: params[4],
              city: params[5],
              state: params[6],
              pincode: params[7],
              country: params[8],
              is_default: params[9],
              address_type: params[10],
              created_at: params[11],
              updated_at: params[12]
            });
          } else if (clean.startsWith('INSERT INTO bvl_corporate_leads')) {
            pushRow('bvl_corporate_leads', 'id', {
              id: params[0],
              company_name: params[1],
              contact_person: params[2],
              email: params[3],
              phone: params[4],
              estimated_quantity: params[5],
              budget_range_inr: params[6],
              interest_category: params[7],
              status: params[8],
              swatch_kit_awb: params[9],
              items_json: params[10],
              erp_order_id: params[11],
              erp_order_number: params[12],
              notes: params[13],
              deal_value_inr: params[14],
              created_at: params[15]
            });
          } else if (clean.startsWith('INSERT INTO bvl_support_tickets')) {
            pushRow('bvl_support_tickets', 'id', {
              id: params[0],
              ticket_number: params[1],
              customer_id: params[2],
              customer_name: params[3],
              customer_email: params[4],
              customer_phone: params[5],
              channel: params[6],
              subject: params[7],
              category: params[8],
              priority: params[9],
              status: params[10],
              assigned_to: params[11],
              sla_breach_hours: params[12],
              messages_json: params[13],
              created_at: params[14],
              updated_at: params[15]
            });
          } else if (clean.startsWith('INSERT IGNORE INTO bvl_audit_logs')) {
            pushRow('bvl_audit_logs', 'id', {
              id: params[0],
              actor_email: params[1],
              action: params[2],
              category: params[3],
              details: params[4],
              ip_address: params[5],
              created_at: params[6]
            });
          } else if (clean.startsWith('INSERT INTO bvl_catalog_categories')) {
            pushRow('bvl_catalog_categories', 'id', {
              id: params[0],
              name: params[1],
              slug: params[2],
              description: params[3],
              product_types_json: params[4],
              seo_json: params[5]
            });
          } else if (clean.startsWith('INSERT INTO bvl_catalog_products')) {
            pushRow('bvl_catalog_products', 'id', {
              id: params[0],
              category: params[1],
              product_type: params[2],
              name: params[3],
              sku: params[4],
              price: params[5],
              offer_price: params[6],
              currency: params[7],
              description: params[8],
              features_json: params[9],
              images_json: params[10],
              video_url: params[11],
              hsn_code: params[12],
              gst_rate: params[13],
              solution_engine: params[14],
              allow_customization: params[15],
              care_kit_included: params[16],
              allow_bio_cactus: params[17],
              warranty_option: params[18],
              seo_json: params[19],
              color_variants_json: params[20]
            });
          } else if (clean.startsWith('INSERT INTO bvl_loyalty_transactions')) {
            pushRow('bvl_loyalty_transactions', 'id', {
              id: params[0],
              customer_id: params[1],
              order_id: params[2],
              order_number: params[3],
              tx_type: params[4],
              points: params[5],
              remaining_points: params[6],
              description: params[7],
              earned_at: params[8],
              expires_at: params[9],
              created_at: params[10]
            });
          }
          return [[]];
        }
      };

      await mysqlAdapter.syncStateWithConnection(mockRoundTripConn, sampleState);
      await mysqlAdapter.saveCatalogSnapshot(sampleCatalog, mockRoundTripConn);

      adapterAny.pool = {
        getConnection: async () => mockRoundTripConn,
        query: async (sql: string) => {
          const match = sql.match(/FROM\s+([a-z0-9_]+)/i);
          const tbl = match?.[1] || '';
          return [tableStore.get(tbl) || []];
        }
      };
      adapterAny.connected = true;

      const hydratedState = await mysqlAdapter.loadStateSnapshot();
      const hydratedCatalog = await mysqlAdapter.loadCatalogSnapshot();

      const hydratedAgent = hydratedState?.config?.adminCredentials?.find(
        (a: any) => a.userId === 'roundtrip.support@bharatvarshcrafts.com'
      );
      const hydratedPatronCred = hydratedState?.patronCredentials?.['roundtrip.patron@example.com'];
      const hydratedSoftDeleted = hydratedState?.customers?.find(
        (c: any) => c.id === sampleState.customers[1]?.id
      );
      const hydratedLead = hydratedState?.corporateGiftingLeads?.find((l: any) => l.id === 'corp_rt_01');
      const hydratedTicket = hydratedState?.supportTickets?.find(
        (t: any) => t.id === sampleState.supportTickets[0]?.id
      );
      const hydratedAudit = hydratedState?.auditLogs?.find((l: any) => l.id === 'audit_rt_01');
      const hydratedProd0 = hydratedCatalog?.products?.find((p: any) => p.id === sampleCatalog.products[0]?.id);
      const hydratedProd1 = hydratedCatalog?.products?.find((p: any) => p.id === sampleCatalog.products[1]?.id);

      const hydratedAddr = hydratedState?.addresses?.find((a: any) => a.customerId === sampleState.customers[0]?.id);
      const hydratedCust0 = hydratedState?.customers?.find((c: any) => c.id === sampleState.customers[0]?.id);

      const roundTripOk =
        addedMissingCols &&
        hydratedAgent?.role === 'SUPPORT_AGENT' &&
        hydratedAgent?.passwordHash === testPassHash &&
        hydratedPatronCred?.passwordHash === testPassHash &&
        hydratedSoftDeleted?.isActive === false &&
        Boolean(hydratedSoftDeleted?.deletedAt) &&
        hydratedLead?.erpOrderId === 'ord_rt_99' &&
        hydratedLead?.erpOrderNumber === 'BVL-2026-9999' &&
        hydratedLead?.items?.[0]?.sku === 'BVL-TRV-BRF-01' &&
        hydratedTicket?.customerPhone === '+91 98201 77665' &&
        hydratedAudit?.ipAddress === '203.0.113.42' &&
        hydratedProd0?.gstRate === 0.05 &&
        hydratedProd0?.offerPrice === sampleCatalog.products[0]?.offerPrice &&
        hydratedProd0?.images?.length === 4 &&
        hydratedProd0?.image === hydratedProd0?.images?.[0] &&
        hydratedProd0?.videoUrl === '/assets/images/rt_showcase.mp4' &&
        hydratedProd0?.allowBioCactus === true &&
        hydratedProd1?.gstRate === undefined &&
        hydratedProd1?.offerPrice === undefined &&
        hydratedProd1?.allowCustomization === false &&
        hydratedProd1?.allowBioCactus === false &&
        Boolean(hydratedAddr?.street) &&
        Boolean(hydratedCust0?.addresses && hydratedCust0.addresses.length > 0) &&
        hydratedCust0?.wishlist?.[0]?.productId === 'prod-t-brf-01' &&
        hydratedCatalog?.categories?.[0]?.seo?.ogTitle === 'RoundTrip Category OG Title' &&
        hydratedProd0?.seo?.keywords === 'roundtrip product seo, leathercraft' &&
        hydratedProd0?.colorVariants?.[0]?.variantSku === 'VAR-RT-01' &&
        hydratedProd0?.colorVariants?.[0]?.puneStock === 7;

      if (roundTripOk) {
        results.push({
          test: 'MySQL ensureTables() Migrations & 21-Table Round-Trip Hydration',
          status: 'PASS',
          message: 'Validated INFORMATION_SCHEMA column/ENUM/index migrations and lossless round-trip hydration across RBAC, soft-delete, GST, offerPrice, 4-image+video catalog, corporate leads, tickets, and audit logs.'
        });
      } else {
        results.push({
          test: 'MySQL ensureTables() Migrations & 21-Table Round-Trip Hydration',
          status: 'FAIL',
          message: `ddl=${addedMissingCols}, agentRole=${hydratedAgent?.role}, patronCred=${Boolean(hydratedPatronCred)}, softDel=${hydratedSoftDeleted?.isActive}, lead=${hydratedLead?.erpOrderId}, ticketPhone=${hydratedTicket?.customerPhone}, gst=${hydratedProd0?.gstRate}/${hydratedProd1?.gstRate}, offer=${hydratedProd0?.offerPrice}, imgs=${hydratedProd0?.images?.length}, vid=${hydratedProd0?.videoUrl}`
        });
      }
    } finally {
      adapterAny.pool = prevPool;
      adapterAny.connected = prevConnected;
      adapterAny.lastError = prevLastError;
      adapterAny.lastSyncAt = prevLastSync;
    }
  } catch (e: any) {
    results.push({ test: 'MySQL ensureTables() Migrations & 21-Table Round-Trip Hydration', status: 'FAIL', message: e.message });
  }

  // TEST 35: Catalog+State & Customer Soft-Delete Rollback Integrity on Simulated MySQL Failure
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preTestCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;

    const adapterAny = mysqlAdapter as any;
    const prevPool = adapterAny.pool;
    const prevConnected = adapterAny.connected;
    const prevLastError = adapterAny.lastError;
    const prevLastSync = adapterAny.lastSyncAt;

    try {
      const origCatalog = structuredClone(db.getRawCatalog());
      const targetProd = origCatalog.products[0];
      const origPrice = targetProd.price;
      const targetCustomer = db.getCustomers().find(c => !db.isMasterAuthorized(c.email))!;

      let rollbackCount = 0;
      const failingConn: any = {
        beginTransaction: async () => {},
        query: async (sql: string) => {
          if (sql.includes('INSERT INTO bvl_app_state') || sql.includes('UPDATE bvl_customers')) {
            throw new Error('SIMULATED_MYSQL_LOCK_TIMEOUT');
          }
          return [[]];
        },
        commit: async () => {},
        rollback: async () => {
          rollbackCount += 1;
        },
        release: () => {}
      };

      adapterAny.pool = { getConnection: async () => failingConn };
      adapterAny.connected = true;

      let catalogRejected = false;
      try {
        const mutatedCatalog = structuredClone(origCatalog);
        mutatedCatalog.products[0].price = origPrice + 9999;
        await db.saveCatalogAsync(mutatedCatalog, 'sunilchain@gmail.com');
      } catch (err: any) {
        catalogRejected = err.message.includes('SIMULATED_MYSQL_LOCK_TIMEOUT');
      }

      let softDeleteRejected = false;
      try {
        await db.softDeleteCustomerAsync(targetCustomer.id, 'sunilchain@gmail.com');
      } catch (err: any) {
        softDeleteRejected = err.message.includes('SIMULATED_MYSQL_LOCK_TIMEOUT');
      }

      const catalogPricePreserved = db.getRawCatalog().products[0].price === origPrice;
      const diskCatalogPreserved = JSON.parse(fs.readFileSync(catalogFile, 'utf-8')).products[0].price === origPrice;
      const customerStillActive = db.getCustomerById(targetCustomer.id)?.isActive !== false;

      if (catalogRejected && softDeleteRejected && rollbackCount >= 2 && catalogPricePreserved && diskCatalogPreserved && customerStillActive) {
        results.push({
          test: 'Atomic Catalog & Customer Soft-Delete Rollback on MySQL Failure',
          status: 'PASS',
          message: 'Rolled back MySQL transactions, in-memory state, and disk JSON snapshots cleanly after simulated InnoDB failure.'
        });
      } else {
        results.push({
          test: 'Atomic Catalog & Customer Soft-Delete Rollback on MySQL Failure',
          status: 'FAIL',
          message: `catRej=${catalogRejected}, delRej=${softDeleteRejected}, rollbacks=${rollbackCount}, priceOk=${catalogPricePreserved}, diskOk=${diskCatalogPreserved}, activeOk=${customerStillActive}`
        });
      }
    } finally {
      adapterAny.pool = prevPool;
      adapterAny.connected = prevConnected;
      adapterAny.lastError = prevLastError;
      adapterAny.lastSyncAt = prevLastSync;
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
      if (preTestCatalogRaw) {
        fs.writeFileSync(catalogFile, preTestCatalogRaw, 'utf-8');
        (db as any).catalogCache = JSON.parse(preTestCatalogRaw);
      }
    }
  } catch (e: any) {
    results.push({ test: 'Atomic Catalog & Customer Soft-Delete Rollback on MySQL Failure', status: 'FAIL', message: e.message });
  }

  // TEST 36: Public Static Image Assets & Legacy Path Normalization
  try {
    const publicImagesDir = path.resolve(process.cwd(), 'public/assets/images');
    const expectedImages = [
      'custom_debossing_monogram_1794461810572.jpg',
      'hero_leathercraft_workshop_1794461808596.jpg',
      'product_men_belt_wallet_1794461808951.jpg',
      'product_travel_backpack_folio_1794461810700.jpg',
      'product_women_purse_bag_1794461810441.jpg'
    ];
    const allFilesPresent = expectedImages.every(f => fs.existsSync(path.join(publicImagesDir, f)));

    const catalogJsonSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/catalog.json'), 'utf-8');
    const storefrontSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Storefront.tsx'), 'utf-8');
    const catalogMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CatalogManager.tsx'), 'utf-8');
    const noLegacySourceRefs =
      !catalogJsonSrc.includes('/src/assets/images/') &&
      !storefrontSrc.includes('/src/assets/images/') &&
      !catalogMgrSrc.includes('/src/assets/images/');

    const legacyCatalog = {
      categories: [],
      products: [
        {
          id: 'p_legacy',
          images: ['/src/assets/images/hero_leathercraft_workshop_1794461808596.jpg']
        }
      ]
    };
    const { catalog: normalizedCat, changed } = (db as any).normalizeCatalogAssets(legacyCatalog);

    const legacyState = structuredClone(db.getFullStateSnapshot());
    legacyState.hotStampingVectors = [
      {
        id: 'hsv_legacy_test',
        customerId: 'cust_01_vip',
        productId: 'prod-t-brf-01',
        productName: 'Test Briefcase',
        monogramText: 'V.S',
        foilStyle: 'GOLD_FOIL',
        fontFamily: 'CINZEL',
        previewImageUrl: '/src/assets/images/custom_debossing_monogram_1794461810572.jpg',
        recordedAt: new Date().toISOString()
      }
    ];
    legacyState.carts = [
      {
        id: 'cart_legacy_test',
        email: 'legacy@test.in',
        items: [
          {
            productId: 'prod-t-bpk-01',
            productName: 'Test Rucksack',
            sku: 'BVL-TRV-BPK-01',
            unitPrice: 24800,
            quantity: 1,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            imageUrl: '/src/assets/images/product_travel_backpack_folio_1794461810700.jpg'
          }
        ],
        subtotal: 24800,
        currency: 'INR',
        isAbandoned: true,
        recoveryStage: 'DETECTED',
        recoveryAttempts: 0,
        checkoutUrl: '/checkout',
        lastActiveAt: new Date().toISOString()
      }
    ];
    legacyState.orders = [
      {
        id: 'ord_legacy_test',
        orderNumber: 'BVL-2026-0001',
        customerId: 'cust_01_vip',
        customerName: 'Legacy Test',
        customerEmail: 'legacy@test.in',
        customerPhone: '+91 98201 12345',
        status: 'PROCESSING',
        currency: 'INR',
        subtotal: 4200,
        discountAmount: 0,
        taxAmount: 756,
        shippingFee: 0,
        totalAmount: 4956,
        paymentGateway: 'RAZORPAY',
        paymentStatus: 'PAID',
        items: [
          {
            id: 'item_leg_1',
            orderId: 'ord_legacy_test',
            productId: 'prod-m-belt-01',
            productName: 'Test Belt',
            sku: 'BVL-MEN-BLT-01',
            category: 'men',
            quantity: 1,
            unitPrice: 4200,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            hsnCode: '4203',
            gstRate: 0.18,
            taxAmount: 756,
            lineTotal: 4956,
            imageUrl: '/src/assets/images/product_men_belt_wallet_1794461808951.jpg'
          } as any
        ],
        shippingAddress: {
          id: 'addr_leg',
          customerId: 'cust_01_vip',
          recipientName: 'Legacy Test',
          phone: '+91 98201 12345',
          street: '10 MG Road',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        },
        billingAddress: {
          id: 'addr_leg',
          customerId: 'cust_01_vip',
          recipientName: 'Legacy Test',
          phone: '+91 98201 12345',
          street: '10 MG Road',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          country: 'India',
          isDefault: true,
          addressType: 'BILLING'
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        isGstInvoiceGenerated: false
      }
    ];
    const migratedState = (db as any).migrateLegacyState(legacyState);

    const normalizedOk =
      changed &&
      normalizedCat.products[0].images[0] === '/assets/images/hero_leathercraft_workshop_1794461808596.jpg' &&
      migratedState.hotStampingVectors[0].previewImageUrl === '/assets/images/custom_debossing_monogram_1794461810572.jpg' &&
      migratedState.carts[0].items[0].imageUrl === '/assets/images/product_travel_backpack_folio_1794461810700.jpg' &&
      (migratedState.orders[0].items[0] as any).imageUrl === '/assets/images/product_men_belt_wallet_1794461808951.jpg';

    if (allFilesPresent && noLegacySourceRefs && normalizedOk) {
      results.push({
        test: 'Public Image Packaging & Legacy Asset Path Normalization',
        status: 'PASS',
        message: 'Verified all 5 images in public/assets/images, clean frontend/catalog references, and automatic legacy URL normalization.'
      });
    } else {
      results.push({
        test: 'Public Image Packaging & Legacy Asset Path Normalization',
        status: 'FAIL',
        message: `files=${allFilesPresent}, cleanRefs=${noLegacySourceRefs}, normalized=${normalizedOk}`
      });
    }
  } catch (e: any) {
    results.push({ test: 'Public Image Packaging & Legacy Asset Path Normalization', status: 'FAIL', message: e.message });
  }

  // TEST 37: Phase 1 — Strict Indian Validation, Address Persistence, Auto-Fill Overview & Branded GST Invoice/Credit Note
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      // 1. Strict Validation Rejections (Checkout, Registration, CRM Customer Create)
      const badPhoneOrderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Rohan Joshi',
          customerEmail: 'rohan.joshi@example.com',
          customerPhone: '9820112345', // missing +91
          shippingAddress: {
            street: '14 Baner Road, Balewadi',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411045',
            country: 'India'
          },
          items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 1 }]
        })
      });
      const badPhoneOrderData = await badPhoneOrderRes.json();

      const badPinCountryOrderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Rohan Joshi',
          customerEmail: 'rohan.joshi@example.com',
          customerPhone: '+91 98201 12345',
          shippingAddress: {
            street: '14 Baner Road, Balewadi',
            city: 'Pune',
            state: 'Californialand',
            pincode: '011001',
            country: 'USA'
          },
          items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 1 }]
        })
      });
      const badPinCountryData = await badPinCountryOrderRes.json();

      const badRegRes = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Meera Nair',
          email: 'meera.nair@example.com',
          password: 'StrongPassword#2026',
          phone: '+1 415 555 0100'
        })
      });

      const badCrmRes = await fetch(`http://127.0.0.1:${port}/api/crm/customers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          fullName: 'Karan Mehta',
          email: 'karan.mehta@example.com',
          phone: '12345'
        })
      });

      const rejectionsOk =
        badPhoneOrderRes.status === 400 &&
        Boolean(badPhoneOrderData.errors?.phone) &&
        badPinCountryOrderRes.status === 400 &&
        Boolean(badPinCountryData.errors?.pincode) &&
        Boolean(badPinCountryData.errors?.country) &&
        Boolean(badPinCountryData.errors?.state) &&
        badRegRes.status === 400 &&
        badCrmRes.status === 400;

      // 2. Register patron with valid +91 phone & checkout with Indian address -> saves into bvl_customer_addresses & Customer
      const regRes = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Meera Nair',
          email: 'meera.nair@example.com',
          password: 'StrongPassword#2026',
          phone: '+919820776655',
          street: '802 Sapphire Residences, Bandra West',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400050',
          country: 'India'
        })
      });
      const regData = await regRes.json();
      const patronJwt = regData.token;

      // Overview immediately auto-populates saved registration address & formatted phone
      const overviewRes1 = await fetch(`http://127.0.0.1:${port}/api/patron/overview`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const overview1 = await overviewRes1.json();

      // Update shipping address on checkout
      const orderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Meera Nair',
          customerEmail: 'meera.nair@example.com',
          customerPhone: '+91 98207 76655',
          shippingAddress: {
            street: 'NT2-904 Blue Ridge Township, Hinjewadi',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411057',
            country: 'India'
          },
          items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 1 }]
        })
      });
      const orderData = await orderRes.json();
      const createdOrder = orderData.order;

      const overviewRes2 = await fetch(`http://127.0.0.1:${port}/api/patron/overview`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const overview2 = await overviewRes2.json();

      // 3. Issue a partial return/credit note and verify both HTML & PDF invoices/credit-notes contain logo, Registered Office, GSTIN, and fallback patron address
      const retRes = await fetch(`http://127.0.0.1:${port}/api/erp/rma/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          orderId: createdOrder.id,
          customerId: createdOrder.customerId,
          reason: 'Sizing exchange to 34-inch strap',
          inspectionNotes: 'Unused buckle & leather strap',
          restockInWarehouse: true,
          restockLocation: 'punePrimaryHub'
        })
      });
      const retData = await retRes.json();
      const cnNum = retData.creditNote?.creditNoteNumber;

      // Clear snapshot shippingAddress in memory on order briefly to test Customer/bvl_customer_addresses fallback!
      createdOrder.shippingAddress = undefined;
      createdOrder.customerPhone = '';

      const invHtmlRes = await fetch(
        `http://127.0.0.1:${port}/api/erp/invoices/${encodeURIComponent(createdOrder.invoiceNumber)}?format=html`,
        { headers: { Authorization: `Bearer ${patronJwt}` } }
      );
      const invHtml = await invHtmlRes.text();

      const invPdfRes = await fetch(
        `http://127.0.0.1:${port}/api/erp/invoices/${encodeURIComponent(createdOrder.invoiceNumber)}?format=pdf`,
        { headers: { Authorization: `Bearer ${patronJwt}` } }
      );
      const invPdfStr = Buffer.from(await invPdfRes.arrayBuffer()).toString('latin1');

      const cnHtmlRes = await fetch(
        `http://127.0.0.1:${port}/api/erp/invoices/${encodeURIComponent(cnNum)}?format=html`,
        { headers: { Authorization: `Bearer ${patronJwt}` } }
      );
      const cnHtml = await cnHtmlRes.text();

      const cnPdfRes = await fetch(
        `http://127.0.0.1:${port}/api/erp/invoices/${encodeURIComponent(cnNum)}?format=pdf`,
        { headers: { Authorization: `Bearer ${patronJwt}` } }
      );
      const cnPdfStr = Buffer.from(await cnPdfRes.arrayBuffer()).toString('latin1');

      const expectedRegOffice = 'NT2-1703, The Crown Greens, Plot 7, Hinjewadi Phase 2, Pune, Maharashtra';
      const expectedGstin = db.getConfig().supplierGstin;

      const brandingAndFallbackOk =
        invHtmlRes.status === 200 &&
        invHtml.includes('data:image/png;base64,') &&
        invHtml.includes(expectedRegOffice) &&
        invHtml.includes(expectedGstin) &&
        invHtml.includes('NT2-904 Blue Ridge Township, Hinjewadi') &&
        invHtml.includes('+91 98207 76655') &&
        invPdfRes.status === 200 &&
        invPdfStr.startsWith('%PDF-1.4') &&
        invPdfStr.includes('/Subtype /Image') &&
        invPdfStr.includes('NT2-1703, The Crown Greens, Plot 7, Hinjewadi Phase 2, Pune, Maharashtra') &&
        invPdfStr.includes(expectedGstin) &&
        invPdfStr.includes('NT2-904 Blue Ridge Township, Hinjewadi') &&
        cnHtmlRes.status === 200 &&
        cnHtml.includes('data:image/png;base64,') &&
        cnHtml.includes(expectedRegOffice) &&
        cnHtml.includes(expectedGstin) &&
        cnHtml.includes('NT2-904 Blue Ridge Township, Hinjewadi') &&
        cnPdfRes.status === 200 &&
        cnPdfStr.startsWith('%PDF-1.4') &&
        cnPdfStr.includes('/Subtype /Image') &&
        cnPdfStr.includes(expectedGstin);

      const addressPersistenceOk =
        regRes.status === 201 &&
        overview1.defaultAddress?.pincode === '400050' &&
        overview1.patron?.phone === '+91 98207 76655' &&
        orderRes.status === 201 &&
        overview2.defaultAddress?.pincode === '411057' &&
        overview2.defaultAddress?.street === 'NT2-904 Blue Ridge Township, Hinjewadi';

      if (rejectionsOk && addressPersistenceOk && brandingAndFallbackOk) {
        results.push({
          test: 'Indian Validation, Patron Address Auto-Fill & Branded GST Invoice/Credit Note PDFs',
          status: 'PASS',
          message: 'Enforced strict +91/6-digit PIN/India-only validation, persisted patron addresses, and rendered LLP logo, Pune Registered Office & GSTIN across HTML and PDF documents.'
        });
      } else {
        results.push({
          test: 'Indian Validation, Patron Address Auto-Fill & Branded GST Invoice/Credit Note PDFs',
          status: 'FAIL',
          message: `rejections=${rejectionsOk}, addrPersist=${addressPersistenceOk} (pin1=${overview1.defaultAddress?.pincode}, pin2=${overview2.defaultAddress?.pincode}), branding=${brandingAndFallbackOk}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Indian Validation, Patron Address Auto-Fill & Branded GST Invoice/Credit Note PDFs',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 38: Phase 2 — Media Upload (/assets/images/), 4-Image + 1-Video Gallery & Authoritative Offer Pricing
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preTestCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;
    const uploadedDiskFiles: string[] = [];

    const app = express();
    app.use(express.json({ limit: '75mb' }));
    const { imagesDir: persistentImagesDir } = ensurePersistentUploadDirs(resolvePersistentUploadsDir());
    const publicImagesDir = path.resolve(process.cwd(), 'public', 'assets', 'images');
    fs.mkdirSync(publicImagesDir, { recursive: true });
    app.use('/assets/images', express.static(persistentImagesDir, { maxAge: '7d' }));
    app.use('/assets/images', express.static(publicImagesDir));
    app.use('/api', apiRouter);

    const server = await new Promise<any>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as any).port;

    try {
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const patronJwt = signSessionJwt({
        sub: 'uid_patron_media',
        email: 'patron.media@example.com',
        name: 'Patron Media',
        role: 'PATRON'
      });

      // 1. RBAC rejection for unauthenticated and PATRON users
      const unauthUploadRes = await fetch(`http://127.0.0.1:${port}/api/store-management/upload-media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'test.png', mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' })
      });
      const patronUploadRes = await fetch(`http://127.0.0.1:${port}/api/store-management/upload-media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ filename: 'test.png', mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' })
      });

      // 2. Reject unsupported file extensions (.svg)
      const invalidExtRes = await fetch(`http://127.0.0.1:${port}/api/store-management/upload-media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ filename: 'script.svg', mimeType: 'image/svg+xml', dataBase64: 'PHN2Zz48L3N2Zz4=' })
      });

      // 3. Multipart PNG upload saved to public/assets/images/ & served over HTTP
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWScAAAAASUVORK5CYII=',
        'base64'
      );
      const formData = new FormData();
      formData.append('file', new Blob([pngBytes], { type: 'image/png' }), 'Atelier Craft Shot.png');
      const pngUploadRes = await fetch(`http://127.0.0.1:${port}/api/store-management/upload-media`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminJwt}` },
        body: formData
      });
      const pngUploadJson = await pngUploadRes.json();
      if (pngUploadJson?.filename) {
        uploadedDiskFiles.push(path.join(persistentImagesDir, pngUploadJson.filename));
        uploadedDiskFiles.push(path.join(publicImagesDir, pngUploadJson.filename));
        const distImagesFile = path.resolve(process.cwd(), 'dist', 'assets', 'images', pngUploadJson.filename);
        if (fs.existsSync(distImagesFile)) uploadedDiskFiles.push(distImagesFile);
      }

      const servedImgRes = await fetch(`http://127.0.0.1:${port}${pngUploadJson.url}`);
      const servedImgBuf = Buffer.from(await servedImgRes.arrayBuffer());

      // 4. JSON/base64 MP4 video upload saved to /assets/images/
      const mp4Sample = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
      const vidUploadRes = await fetch(`http://127.0.0.1:${port}/api/store-management/upload-media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          filename: 'showcase_reel.mp4',
          mimeType: 'video/mp4',
          dataBase64: mp4Sample.toString('base64')
        })
      });
      const vidUploadJson = await vidUploadRes.json();
      if (vidUploadJson?.filename) {
        uploadedDiskFiles.push(path.join(persistentImagesDir, vidUploadJson.filename));
        uploadedDiskFiles.push(path.join(publicImagesDir, vidUploadJson.filename));
        const distVidFile = path.resolve(process.cwd(), 'dist', 'assets', 'images', vidUploadJson.filename);
        if (fs.existsSync(distVidFile)) uploadedDiskFiles.push(distVidFile);
      }

      // 5. Reject offerPrice > MRP and > 4 images on POST /api/store-management/catalog
      const currentCatalog = structuredClone(db.getRawCatalog());
      const baseProd = structuredClone(currentCatalog.products[0]);

      const badOfferCatalog = structuredClone(currentCatalog);
      badOfferCatalog.products[0] = {
        ...baseProd,
        price: 10000,
        offerPrice: 12500
      };
      const badOfferRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ catalog: badOfferCatalog })
      });

      const badImagesCatalog = structuredClone(currentCatalog);
      badImagesCatalog.products[0] = {
        ...baseProd,
        images: [
          pngUploadJson.url,
          '/assets/images/slot2.jpg',
          '/assets/images/slot3.jpg',
          '/assets/images/slot4.jpg',
          '/assets/images/slot5.jpg'
        ]
      };
      const badImagesRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ catalog: badImagesCatalog })
      });

      // 6. Save valid 4-image + 1-video + offerPrice catalog update
      const validCatalog = structuredClone(currentCatalog);
      validCatalog.products[0] = {
        ...baseProd,
        price: 12000,
        offerPrice: 9600,
        gstRate: 0.18,
        images: [
          pngUploadJson.url,
          '/assets/images/slot_2.jpg',
          '/assets/images/slot_3.jpg',
          '/assets/images/slot_4.jpg'
        ],
        videoUrl: vidUploadJson.url
      };
      delete (validCatalog.products[0] as any).image;

      const saveValidRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ catalog: validCatalog })
      });
      const saveValidJson = await saveValidRes.json();
      const savedProd0 = saveValidJson?.catalog?.products?.[0];

      // 7. Authoritative checkout calculation uses offerPrice (9600) despite tampered unitPrice
      const orderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Vikramaditya Joshi',
          customerEmail: 'vikram.offer@example.com',
          customerPhone: '+919823011223',
          paymentGateway: 'RAZORPAY',
          discountCode: 'HEIRLOOM10',
          shippingAddress: {
            street: 'Plot 14, Prabhat Road, Deccan Gymkhana',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411004',
            country: 'India'
          },
          items: [
            {
              productId: savedProd0.id,
              sku: savedProd0.sku,
              quantity: 1,
              unitPrice: 999999
            }
          ]
        })
      });
      const orderJson = await orderRes.json();
      const placedOrder = orderJson.order;
      // 9600 subtotal, 10% HEIRLOOM10 discount = 960 -> taxable 8640 -> 18% GST = 1555 -> total 10195
      const expectedDiscount = 960;
      const expectedTax = Math.round((9600 - 960) * 0.18);
      const expectedTotal = 9600 - expectedDiscount + expectedTax;

      const uploadChecksOk =
        unauthUploadRes.status === 401 &&
        patronUploadRes.status === 403 &&
        invalidExtRes.status === 400 &&
        pngUploadRes.status === 201 &&
        String(pngUploadJson.url).startsWith('/assets/images/') &&
        servedImgRes.status === 200 &&
        servedImgBuf.equals(pngBytes) &&
        vidUploadRes.status === 201 &&
        vidUploadJson.mediaType === 'video' &&
        String(vidUploadJson.url).startsWith('/assets/images/');

      const catalogAndPricingOk =
        badOfferRes.status === 400 &&
        badImagesRes.status === 400 &&
        saveValidRes.status === 200 &&
        savedProd0?.images?.length === 4 &&
        savedProd0?.image === pngUploadJson.url &&
        savedProd0?.videoUrl === vidUploadJson.url &&
        savedProd0?.offerPrice === 9600 &&
        orderRes.status === 201 &&
        placedOrder?.subtotal === 9600 &&
        placedOrder?.discountAmount === expectedDiscount &&
        placedOrder?.taxAmount === expectedTax &&
        placedOrder?.totalAmount === expectedTotal;

      if (uploadChecksOk && catalogAndPricingOk) {
        results.push({
          test: 'Phase 2: /assets/images/ Media Upload, 4-Image + 1-Video Gallery & Authoritative Offer Pricing',
          status: 'PASS',
          message: 'Verified RBAC-protected PNG/MP4 uploads to /assets/images/, 4-image + 1-video persistence, offerPrice <= MRP enforcement, and server-authoritative offerPrice checkout math.'
        });
      } else {
        results.push({
          test: 'Phase 2: /assets/images/ Media Upload, 4-Image + 1-Video Gallery & Authoritative Offer Pricing',
          status: 'FAIL',
          message: `uploadOk=${uploadChecksOk} (statuses=${unauthUploadRes.status}/${patronUploadRes.status}/${invalidExtRes.status}/${pngUploadRes.status}/${servedImgRes.status}/${vidUploadRes.status}), pricingOk=${catalogAndPricingOk} (badOffer=${badOfferRes.status}, badImgs=${badImagesRes.status}, save=${saveValidRes.status}, subtotal=${placedOrder?.subtotal}, total=${placedOrder?.totalAmount} vs ${expectedTotal})`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      for (const f of uploadedDiskFiles) {
        if (f && fs.existsSync(f)) {
          fs.unlinkSync(f);
        }
      }
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
      if (preTestCatalogRaw) {
        fs.writeFileSync(catalogFile, preTestCatalogRaw, 'utf-8');
        (db as any).catalogCache = JSON.parse(preTestCatalogRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Phase 2: /assets/images/ Media Upload, 4-Image + 1-Video Gallery & Authoritative Offer Pricing',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 39: Phase 3 — Cart Recovery Telemetry, Support Invoice Email & Daily Post-Midnight Excel Report
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const prevSmtpPass = process.env.SMTP_PASS;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);

    const server = await new Promise<any>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as any).port;

    try {
      // Force deterministic sandbox telemetry for SMTP verification
      delete process.env.SMTP_PASS;

      const masterJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const delegatedManagerJwt = signSessionJwt({
        sub: 'uid_delegated_mgr',
        email: 'delegated.manager@bharatvarshcrafts.com',
        name: 'Delegated Store Manager',
        role: 'STORE_MANAGER'
      });

      // 1. Seed a bad cart (no valid email) and a valid abandoned cart
      const badCartId = `cart_bad_email_${Date.now()}`;
      const goodCartId = `cart_phase3_${Date.now()}`;
      await db.runAtomicMutation(() => {
        db.saveCartState({
          id: badCartId,
          email: '',
          phone: '+919820012345',
          items: [
            {
              productId: 'prod-m-belt-01',
              productName: 'The Rajputana Bridle Belt',
              sku: 'BVL-MEN-BLT-01',
              quantity: 1,
              unitPrice: 3800,
              leatherType: 'VEGETABLE_TANNED_HERITAGE',
              imageUrl: '/assets/images/mens_collection_editorial_1794461810572.jpg'
            }
          ],
          subtotal: 3800,
          isAbandoned: true
        });
        db.saveCartState({
          id: goodCartId,
          email: 'aarav.phase3@example.com',
          phone: '+919820054321',
          items: [
            {
              productId: 'prod-m-belt-01',
              productName: 'The Rajputana Bridle Belt',
              sku: 'BVL-MEN-BLT-01',
              quantity: 1,
              unitPrice: 3800,
              leatherType: 'VEGETABLE_TANNED_HERITAGE',
              imageUrl: '/assets/images/mens_collection_editorial_1794461810572.jpg'
            }
          ],
          subtotal: 3800,
          isAbandoned: true
        });
      });

      // Missing email must return 400 and keep stage DETECTED
      const badTriggerRes = await fetch(`http://127.0.0.1:${port}/api/crm/cart-recovery/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${masterJwt}` },
        body: JSON.stringify({ cartId: badCartId, channel: 'EMAIL' })
      });
      const badCartAfter = db.getCarts().find(c => c.id === badCartId);

      // Valid abandoned cart triggers email dispatch + telemetry + /?resume= URL
      const goodTriggerRes = await fetch(`http://127.0.0.1:${port}/api/crm/cart-recovery/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${masterJwt}` },
        body: JSON.stringify({ cartId: goodCartId, channel: 'EMAIL' })
      });
      const goodTriggerJson = await goodTriggerRes.json();

      // Immediate second trigger must hit cooldown without duplicating
      const cooldownRes = await fetch(`http://127.0.0.1:${port}/api/crm/cart-recovery/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${masterJwt}` },
        body: JSON.stringify({ cartId: goodCartId, channel: 'EMAIL' })
      });
      const cooldownJson = await cooldownRes.json();

      // 2. Place a real checkout order -> triggers async Support invoice dispatch & lets us inspect IST Excel workbook
      const orderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Vikramaditya Joshi',
          customerEmail: 'vikram.phase3@example.com',
          customerPhone: '+919811122233',
          paymentGateway: 'RAZORPAY',
          shippingAddress: {
            street: '42 Koregaon Park Lane 6',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          },
          items: [
            {
              productId: 'prod-m-belt-01',
              sku: 'BVL-MEN-BLT-01',
              quantity: 1,
              unitPrice: 3800
            }
          ]
        })
      });
      const orderJson = await orderRes.json();
      const placedOrder = orderJson.order;

      // Wait briefly for non-blocking async dispatchOrderConfirmationAndCareGuide
      await new Promise(resolve => setTimeout(resolve, 150));
      const supportDirectResult = await dispatchOrderInvoiceEmailToSupport(placedOrder);
      const supportRecipient = getSupportOrderEmailRecipient();
      const auditLogsAfterOrder = db.getAuditLogs();
      const hasNotificationAudit = auditLogsAfterOrder.some(
        a =>
          a.action === 'ORDER_NOTIFICATION_DISPATCHED' &&
          a.details.includes(placedOrder.orderNumber) &&
          a.details.includes('SupportInvoice:')
      );

      // 3. Daily Excel Workbook (.xlsx) generation & SheetJS validation
      const istOffsetMs = 5.5 * 60 * 60 * 1000;
      const orderIstDateKey = new Date(new Date(placedOrder.createdAt).getTime() + istOffsetMs)
        .toISOString()
        .slice(0, 10);

      const workbookReport = generateDailyOrderWorkbook(orderIstDateKey);
      const parsedWb = XLSX.read(workbookReport.buffer, { type: 'buffer' });
      const ordersSheetRows = XLSX.utils.sheet_to_json<Record<string, any>>(parsedWb.Sheets['Orders']);
      const summarySheetRows = XLSX.utils.sheet_to_json<Record<string, any>>(parsedWb.Sheets['Summary']);
      const matchedExcelRow = ordersSheetRows.find(r => r['Order Number'] === placedOrder.orderNumber);
      const expectedHeadersPresent =
        matchedExcelRow &&
        'Order Date/Time (IST)' in matchedExcelRow &&
        'Invoice Number' in matchedExcelRow &&
        'Taxable Value (INR)' in matchedExcelRow &&
        'CGST (INR)' in matchedExcelRow &&
        'SGST (INR)' in matchedExcelRow &&
        'IGST (INR)' in matchedExcelRow &&
        'Total Amount (INR)' in matchedExcelRow &&
        'AWB Number' in matchedExcelRow;

      // 4. Master Admin RBAC on POST /api/admin/reports/send-daily-orders
      const unauthReportRes = await fetch(`http://127.0.0.1:${port}/api/admin/reports/send-daily-orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: orderIstDateKey })
      });
      const delegatedReportRes = await fetch(`http://127.0.0.1:${port}/api/admin/reports/send-daily-orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${delegatedManagerJwt}` },
        body: JSON.stringify({ date: orderIstDateKey })
      });
      const masterReportRes = await fetch(`http://127.0.0.1:${port}/api/admin/reports/send-daily-orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${masterJwt}` },
        body: JSON.stringify({ date: orderIstDateKey })
      });
      const masterReportJson = await masterReportRes.json();

      // 5. Duplicate-dispatch guard for scheduler (lastDailyReportDate)
      const yesterdayKey = getYesterdayIstDateKey();
      await db.runAtomicMutation(() => {
        db.setLastDailyReportDate(yesterdayKey);
      });
      const dupCheck = await sendDailyOrdersReport({ force: false, targetDateIst: yesterdayKey });
      await runScheduledDailyOrderReportIfDue();

      const recoveryOk =
        badTriggerRes.status === 400 &&
        badCartAfter?.recoveryStage === 'DETECTED' &&
        goodTriggerRes.status === 200 &&
        goodTriggerJson.success === true &&
        goodTriggerJson.deliveryMode === 'SANDBOX_FALLBACK' &&
        Boolean(goodTriggerJson.messageId) &&
        String(goodTriggerJson.fallbackReason || '').includes('SMTP_PASS') &&
        goodTriggerJson.cart?.recoveryStage === 'EMAIL_SENT' &&
        String(goodTriggerJson.cart?.checkoutUrl || '').startsWith(`/?resume=${goodCartId}&token=`) &&
        cooldownRes.status === 200 &&
        cooldownJson.success === false;

      const supportEmailOk =
        orderRes.status === 201 &&
        supportRecipient === 'Support@bharatvarshcrafts.com' &&
        supportDirectResult.channel === 'EMAIL' &&
        Boolean(supportDirectResult.messageId) &&
        hasNotificationAudit;

      const excelReportOk =
        parsedWb.SheetNames.includes('Orders') &&
        parsedWb.SheetNames.includes('Summary') &&
        workbookReport.filename === `Orders_${orderIstDateKey}.xlsx` &&
        Boolean(expectedHeadersPresent) &&
        summarySheetRows.some(r => r.Metric === 'Total Orders' && Number(r.Value) >= 1) &&
        unauthReportRes.status === 401 &&
        delegatedReportRes.status === 403 &&
        masterReportRes.status === 200 &&
        masterReportJson.success === true &&
        masterReportJson.skipped === false &&
        masterReportJson.filename === `Orders_${orderIstDateKey}.xlsx` &&
        dupCheck.skipped === true;

      if (recoveryOk && supportEmailOk && excelReportOk) {
        results.push({
          test: 'Phase 3: Cart Recovery SMTP Telemetry, Support Invoice Email & Daily IST Excel Report',
          status: 'PASS',
          message:
            'Verified abandoned cart recovery validation/telemetry & /?resume= links, non-blocking Support@bharatvarshcrafts.com PDF invoice email, SheetJS Orders+Summary .xlsx export, Master Admin RBAC, and lastDailyReportDate duplicate guard.'
        });
      } else {
        results.push({
          test: 'Phase 3: Cart Recovery SMTP Telemetry, Support Invoice Email & Daily IST Excel Report',
          status: 'FAIL',
          message: `recoveryOk=${recoveryOk} (bad=${badTriggerRes.status}, good=${goodTriggerRes.status}/${goodTriggerJson.deliveryMode}, url=${goodTriggerJson.cart?.checkoutUrl}), supportEmailOk=${supportEmailOk} (audit=${hasNotificationAudit}), excelReportOk=${excelReportOk} (rbac=${unauthReportRes.status}/${delegatedReportRes.status}/${masterReportRes.status}, dupSkipped=${dupCheck.skipped})`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (prevSmtpPass !== undefined) {
        process.env.SMTP_PASS = prevSmtpPass;
      } else {
        delete process.env.SMTP_PASS;
      }
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Phase 3: Cart Recovery SMTP Telemetry, Support Invoice Email & Daily IST Excel Report',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 40: Google reCAPTCHA Enterprise Deferred Loader, Client Action Execution & Server Assessment Verifier
  try {
    const htmlContent = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
    const recaptchaClientSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/recaptcha.ts'), 'utf-8');
    const hasDeferredLoader =
      !htmlContent.includes('recaptcha/enterprise.js') &&
      recaptchaClientSrc.includes('https://www.google.com/recaptcha/enterprise.js?render=') &&
      recaptchaClientSrc.includes('loadRecaptchaEnterpriseScript') &&
      recaptchaClientSrc.includes('6Le3mCcuAAAAAJCQBRIMvqTGd4RadX5JvnNubovL');

    const prevKey = process.env.RECAPTCHA_ENTERPRISE_API_KEY;
    const prevFetch = globalThis.fetch;
    const prevWindow = (globalThis as any).window;

    try {
      // 1. Client helper invokes grecaptcha.enterprise.ready + execute(siteKey, { action: 'LOGIN' })
      let capturedSiteKey = '';
      let capturedAction = '';
      (globalThis as any).window = {
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        grecaptcha: {
          enterprise: {
            ready: (cb: () => void) => cb(),
            execute: async (siteKey: string, opts: { action: string }) => {
              capturedSiteKey = siteKey;
              capturedAction = opts.action;
              return 'mock_enterprise_token_login_123';
            }
          }
        }
      };
      const clientToken = await executeRecaptchaEnterprise('LOGIN');

      // 2. Server pass-through when RECAPTCHA_ENTERPRISE_API_KEY is unset
      delete process.env.RECAPTCHA_ENTERPRISE_API_KEY;
      const passThrough = await verifyRecaptchaEnterpriseToken({
        token: undefined,
        expectedAction: 'LOGIN'
      });

      // 3. Server enforcement when RECAPTCHA_ENTERPRISE_API_KEY is configured
      process.env.RECAPTCHA_ENTERPRISE_API_KEY = 'AIzaTestEnterpriseServerKey12345';
      const missingRes = await verifyRecaptchaEnterpriseToken({
        token: '',
        expectedAction: 'CHECKOUT'
      });

      let requestedAssessmentUrl = '';
      (globalThis as any).fetch = async (url: string, init?: any) => {
        requestedAssessmentUrl = url;
        const parsedBody = JSON.parse(String(init?.body || '{}'));
        const tok = parsedBody?.event?.token;
        if (tok === 'good_checkout_tok') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              tokenProperties: { valid: true, action: 'CHECKOUT' },
              riskAnalysis: { score: 0.9 }
            })
          } as any;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tokenProperties: { valid: true, action: 'LOGIN' },
            riskAnalysis: { score: 0.1 }
          })
        } as any;
      };

      const mismatchRes = await verifyRecaptchaEnterpriseToken({
        token: 'wrong_action_tok',
        expectedAction: 'CHECKOUT'
      });
      const validRes = await verifyRecaptchaEnterpriseToken({
        token: 'good_checkout_tok',
        expectedAction: 'CHECKOUT'
      });

      const ok =
        hasDeferredLoader &&
        clientToken === 'mock_enterprise_token_login_123' &&
        capturedSiteKey === '6Le3mCcuAAAAAJCQBRIMvqTGd4RadX5JvnNubovL' &&
        capturedAction === 'LOGIN' &&
        passThrough.allowed === true &&
        passThrough.mode === 'CLIENT_ONLY_PASS' &&
        missingRes.allowed === false &&
        mismatchRes.allowed === false &&
        validRes.allowed === true &&
        validRes.mode === 'LIVE' &&
        validRes.score === 0.9 &&
        requestedAssessmentUrl.includes('recaptchaenterprise.googleapis.com/v1/projects/');

      if (ok) {
        results.push({
          test: 'Google reCAPTCHA Enterprise Deferred Loader, Action Execution & Assessment Verification',
          status: 'PASS',
          message:
            'Verified deferred on-demand reCAPTCHA Enterprise script loader (zero eager landing-page script), client grecaptcha.enterprise.execute({action: LOGIN}), client-only pass-through when unconfigured, and live Enterprise assessment scoring/action checks.'
        });
      } else {
        results.push({
          test: 'Google reCAPTCHA Enterprise Deferred Loader, Action Execution & Assessment Verification',
          status: 'FAIL',
          message: `hasDeferredLoader=${hasDeferredLoader}, clientToken=${clientToken}, siteKey=${capturedSiteKey}, action=${capturedAction}, missing=${missingRes.allowed}, mismatch=${mismatchRes.allowed}, valid=${validRes.allowed}`
        });
      }
    } finally {
      if (prevKey !== undefined) process.env.RECAPTCHA_ENTERPRISE_API_KEY = prevKey;
      else delete process.env.RECAPTCHA_ENTERPRISE_API_KEY;
      globalThis.fetch = prevFetch;
      if (prevWindow !== undefined) (globalThis as any).window = prevWindow;
      else delete (globalThis as any).window;
    }
  } catch (e: any) {
    results.push({
      test: 'Google reCAPTCHA Enterprise Script, Action Execution & Assessment Verification',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 41: Phase 4 & Firebase App Check — AppCheck Init Order, Hub-Neutral Copy, Knowledge Base Upload & Strict 10-Day Return Window
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const uploadedKbFilesToClean: string[] = [];

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    const { knowledgeBaseDir: persistentKbDir } = ensurePersistentUploadDirs(resolvePersistentUploadsDir());
    const publicKbDir = path.resolve(process.cwd(), 'public', 'assets', 'knowledge-base');
    fs.mkdirSync(publicKbDir, { recursive: true });
    app.use('/assets/knowledge-base', express.static(persistentKbDir));
    app.use('/assets/knowledge-base', express.static(publicKbDir));
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;

      // 1. Firebase App Check initialized before getAuth(app)
      const firebaseSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/firebase.ts'), 'utf-8');
      const idxInitApp = firebaseSrc.indexOf('initializeApp(');
      const idxInitAppCheck = firebaseSrc.indexOf('initializeAppCheck(');
      const idxGetAuth = firebaseSrc.indexOf('getAuth(app)');
      const appCheckOrderOk =
        firebaseSrc.includes('ReCaptchaEnterpriseProvider') &&
        idxInitApp > -1 &&
        idxInitAppCheck > idxInitApp &&
        idxGetAuth > idxInitAppCheck;

      // 2. Hub-neutral public copy (no Pune/Kanpur/Mumbai/Jaipur/Bengaluru in public storefront & Our Story)
      //    while ERP warehouse & DB preserve punePrimaryHub and mumbaiWarehouse
      const storefrontSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Storefront.tsx'), 'utf-8');
      const ourStorySrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/OurStoryView.tsx'), 'utf-8');
      const erpSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ERPWarehouseView.tsx'), 'utf-8');
      const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/db.ts'), 'utf-8');
      const cityRegex = /\b(pune|mumbai|kanpur|jaipur|bengaluru|pimpri)\b/i;
      const copySeparationOk =
        !cityRegex.test(storefrontSrc) &&
        !cityRegex.test(ourStorySrc) &&
        erpSrc.includes('punePrimaryHub') &&
        erpSrc.includes('mumbaiWarehouse') &&
        dbSrc.includes('punePrimaryHub') &&
        dbSrc.includes('mumbaiWarehouse');

      // 3. Knowledge Base public GET + Admin upload (.pdf & .pptx), update, static serve, and delete
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const patronJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });
      const otherPatronJwt = signSessionJwt({
        sub: 'uid_ananya',
        email: 'ananya.deshmukh@gmail.com',
        name: 'Ananya Deshmukh',
        role: 'PATRON'
      });

      const kbListRes = await fetch(`http://127.0.0.1:${port}/api/knowledge-base`);
      const kbListJson = await kbListRes.json();
      const seededKbOk =
        kbListRes.status === 200 &&
        Array.isArray(kbListJson.entries) &&
        kbListJson.entries.length >= 2;

      const kbUnauthRes = await fetch(`http://127.0.0.1:${port}/api/store-management/knowledge-base`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Unauthorized Deck' })
      });
      const kbPatronRes = await fetch(`http://127.0.0.1:${port}/api/store-management/knowledge-base`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ title: 'Patron Deck' })
      });
      const kbBadExtRes = await fetch(`http://127.0.0.1:${port}/api/store-management/knowledge-base`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          title: 'Malicious Script',
          filename: 'payload.exe',
          mimeType: 'application/octet-stream',
          dataBase64: Buffer.from('MZfake').toString('base64')
        })
      });

      const fakePdfBytes = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n', 'utf-8');
      const kbPdfUploadRes = await fetch(`http://127.0.0.1:${port}/api/store-management/knowledge-base`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          title: 'Full-Grain Vegetable Tanning Dossier',
          description: 'Atelier master guide to hide anatomy and wax-burnished patina.',
          category: 'LEATHER_GUIDE',
          filename: 'tanning_dossier.pdf',
          mimeType: 'application/pdf',
          dataBase64: fakePdfBytes.toString('base64')
        })
      });
      const kbPdfJson = await kbPdfUploadRes.json();
      const uploadedPdfUrl = String(kbPdfJson.entry?.fileUrl || '');
      if (uploadedPdfUrl.startsWith('/assets/knowledge-base/')) {
        uploadedKbFilesToClean.push(path.basename(uploadedPdfUrl));
      }

      const staticPdfRes = uploadedPdfUrl
        ? await fetch(`http://127.0.0.1:${port}${uploadedPdfUrl}`)
        : null;
      const staticPdfText = staticPdfRes ? await staticPdfRes.text() : '';

      // Upload PPTX
      const fakePptxBytes = Buffer.from('PK\x03\x04mock-pptx-archive-bytes', 'binary');
      const kbPptxUploadRes = await fetch(`http://127.0.0.1:${port}/api/store-management/knowledge-base`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          title: 'Saddle Stitching Presentation',
          description: 'Hand-stitching workshop slides.',
          category: 'CRAFT_DECK',
          filename: 'saddle_stitch.pptx',
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          dataBase64: fakePptxBytes.toString('base64')
        })
      });
      const kbPptxJson = await kbPptxUploadRes.json();
      const uploadedPptxUrl = String(kbPptxJson.entry?.fileUrl || '');
      if (uploadedPptxUrl.startsWith('/assets/knowledge-base/')) {
        uploadedKbFilesToClean.push(path.basename(uploadedPptxUrl));
      }

      // Update PDF entry title by id
      const kbUpdateRes = await fetch(`http://127.0.0.1:${port}/api/store-management/knowledge-base`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          id: kbPdfJson.entry?.id,
          title: 'Full-Grain Vegetable Tanning Dossier (Rev 2)',
          category: 'LEATHER_GUIDE'
        })
      });
      const kbUpdateJson = await kbUpdateRes.json();

      // Delete both uploaded entries and verify disk cleanup
      const kbDelPdfRes = await fetch(
        `http://127.0.0.1:${port}/api/store-management/knowledge-base/${kbPdfJson.entry?.id}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${adminJwt}` } }
      );
      const kbDelPptxRes = await fetch(
        `http://127.0.0.1:${port}/api/store-management/knowledge-base/${kbPptxJson.entry?.id}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${adminJwt}` } }
      );
      const pdfRemovedFromDisk =
        uploadedPdfUrl.startsWith('/assets/knowledge-base/') &&
        !fs.existsSync(path.join(persistentKbDir, path.basename(uploadedPdfUrl))) &&
        !fs.existsSync(path.join(publicKbDir, path.basename(uploadedPdfUrl)));

      const kbOk =
        seededKbOk &&
        kbUnauthRes.status === 401 &&
        kbPatronRes.status === 403 &&
        kbBadExtRes.status === 400 &&
        kbPdfUploadRes.status === 201 &&
        kbPdfJson.entry?.fileType === 'PDF' &&
        staticPdfRes?.status === 200 &&
        staticPdfText.startsWith('%PDF-1.4') &&
        kbPptxUploadRes.status === 201 &&
        kbPptxJson.entry?.fileType === 'PPTX' &&
        kbUpdateRes.status === 200 &&
        kbUpdateJson.entry?.title === 'Full-Grain Vegetable Tanning Dossier (Rev 2)' &&
        kbDelPdfRes.status === 200 &&
        kbDelPptxRes.status === 200 &&
        pdfRemovedFromDisk;

      // 4. Strict 10-Day Post-Delivery Patron Return Window
      const baseAddr = {
        id: 'addr_ret_test',
        customerId: 'cust_vikram',
        street: '10 Heritage Lane',
        city: 'New Delhi',
        state: 'Delhi',
        pincode: '110001',
        country: 'India',
        isDefault: true,
        addressType: 'SHIPPING' as const
      };
      const makeOrderPayload = (status: 'PROCESSING' | 'DELIVERED', paymentId: string) => ({
        customerId: 'cust_vikram',
        customerName: 'Vikramaditya Singhania',
        customerEmail: 'vikram.singhania@heritagecrafts.in',
        customerPhone: '+91 98201 11223',
        status,
        currency: 'INR' as const,
        subtotal: 4200,
        discountAmount: 0,
        taxAmount: 756,
        shippingFee: 0,
        totalAmount: 4956,
        paymentGateway: 'RAZORPAY' as const,
        paymentId,
        paymentStatus: 'PAID' as const,
        items: [
          {
            id: `item_${paymentId}`,
            orderId: '',
            productId: 'prod-m-belt-01',
            productName: 'The Rajputana Bridle Belt',
            sku: 'BVL-MEN-BLT-01',
            category: 'men' as const,
            quantity: 1,
            unitPrice: 4200,
            leatherType: 'VEGETABLE_TANNED_HERITAGE' as const,
            hsnCode: '4203',
            gstRate: 0.18,
            taxAmount: 756,
            lineTotal: 4956
          }
        ],
        shippingAddress: baseAddr,
        billingAddress: { ...baseAddr, id: 'addr_ret_bill', addressType: 'BILLING' as const }
      });

      const processingOrder = await db.createOrderAsync(makeOrderPayload('PROCESSING', 'pay_ret_proc'));
      const expiredOrder = await db.createOrderAsync(makeOrderPayload('DELIVERED', 'pay_ret_exp'));
      const eligibleOrder = await db.createOrderAsync(makeOrderPayload('DELIVERED', 'pay_ret_elig'));

      // Set deliveredAt timestamps: 12 days ago (expired) vs 3 days ago (eligible)
      const nowMs = Date.now();
      await db.runAtomicMutation(() => {
        const expRef = db.getOrders().find(o => o.id === expiredOrder.id)!;
        expRef.deliveredAt = new Date(nowMs - 12 * 24 * 60 * 60 * 1000).toISOString();
        const eligRef = db.getOrders().find(o => o.id === eligibleOrder.id)!;
        eligRef.deliveredAt = new Date(nowMs - 3 * 24 * 60 * 60 * 1000).toISOString();
      });

      // a) Unauthenticated -> 401
      const retUnauth = await fetch(`http://127.0.0.1:${port}/api/patron/orders/${eligibleOrder.id}/return-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'INCORRECT_SIZE' })
      });
      // b) Another patron -> 403
      const retWrongOwner = await fetch(`http://127.0.0.1:${port}/api/patron/orders/${eligibleOrder.id}/return-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherPatronJwt}` },
        body: JSON.stringify({ reason: 'INCORRECT_SIZE' })
      });
      // c) Not yet delivered -> 400
      const retNotDelivered = await fetch(
        `http://127.0.0.1:${port}/api/patron/orders/${processingOrder.id}/return-request`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
          body: JSON.stringify({ reason: 'INCORRECT_SIZE' })
        }
      );
      // d) Delivered 12 days ago -> 403 with exact 10-day policy message
      const retExpired = await fetch(`http://127.0.0.1:${port}/api/patron/orders/${expiredOrder.id}/return-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ reason: 'COLOR_MISMATCH', notes: 'Shade slightly darker than expected' })
      });
      const retExpiredJson = await retExpired.json();

      // e) Delivered 3 days ago -> 201 + REQUESTED + Support Ticket + PATRON_RETURN_REQUESTED audit log
      const ticketsBefore = db.getSupportTickets().length;
      const retEligible = await fetch(`http://127.0.0.1:${port}/api/patron/orders/${eligibleOrder.id}/return-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ reason: 'INCORRECT_SIZE', notes: 'Need next waist size up' })
      });
      const retEligibleJson = await retEligible.json();
      const ticketsAfter = db.getSupportTickets().length;
      const hasReturnAudit = db
        .getAuditLogs()
        .some(log => log.action === 'PATRON_RETURN_REQUESTED' && log.details.includes(eligibleOrder.orderNumber));

      // f) Duplicate return request -> 409
      const retDuplicate = await fetch(`http://127.0.0.1:${port}/api/patron/orders/${eligibleOrder.id}/return-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ reason: 'INCORRECT_SIZE' })
      });

      const returnWindowOk =
        retUnauth.status === 401 &&
        retWrongOwner.status === 403 &&
        retNotDelivered.status === 400 &&
        retExpired.status === 403 &&
        retExpiredJson.error ===
          'Return and exchange window (10 days from delivery) has expired. No returns or exchanges are permitted after 10 days.' &&
        retEligible.status === 201 &&
        retEligibleJson.order?.returnRequestStatus === 'REQUESTED' &&
        retEligibleJson.order?.returnReason === 'INCORRECT_SIZE' &&
        ticketsAfter === ticketsBefore + 1 &&
        hasReturnAudit &&
        retDuplicate.status === 409;

      if (appCheckOrderOk && copySeparationOk && kbOk && returnWindowOk) {
        results.push({
          test: 'Phase 4 & App Check: Init Order, Hub-Neutral Copy, Knowledge Base Upload & Strict 10-Day Return Window',
          status: 'PASS',
          message:
            'Verified Firebase App Check init before getAuth, hub-neutral public copy with ERP hubs preserved, Knowledge Base PDF/PPTX upload/serve/update/delete, and strict 10-day post-delivery patron return enforcement.'
        });
      } else {
        results.push({
          test: 'Phase 4 & App Check: Init Order, Hub-Neutral Copy, Knowledge Base Upload & Strict 10-Day Return Window',
          status: 'FAIL',
          message: `appCheck=${appCheckOrderOk}, copy=${copySeparationOk}, kb=${kbOk} (pdf=${kbPdfUploadRes.status}, pptx=${kbPptxUploadRes.status}, upd=${kbUpdateRes.status}, del=${kbDelPdfRes.status}/${pdfRemovedFromDisk}), returns=${returnWindowOk} (unauth=${retUnauth.status}, owner=${retWrongOwner.status}, proc=${retNotDelivered.status}, exp=${retExpired.status}, elig=${retEligible.status}, dup=${retDuplicate.status})`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      for (const fname of uploadedKbFilesToClean) {
        try {
          const p0 = path.join(persistentKbDir, fname);
          if (fs.existsSync(p0)) fs.unlinkSync(p0);
          const p1 = path.join(publicKbDir, fname);
          if (fs.existsSync(p1)) fs.unlinkSync(p1);
          const p2 = path.resolve(process.cwd(), 'dist', 'assets', 'knowledge-base', fname);
          if (fs.existsSync(p2)) fs.unlinkSync(p2);
        } catch {
          // ignore cleanup failure
        }
      }
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Phase 4 & App Check: Init Order, Hub-Neutral Copy, Knowledge Base Upload & Strict 10-Day Return Window',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 42: Hardened SMTP TLS Negotiation (465/587 Fallback), Optional Per-Order Bypass, Excel Download & Scheduler Backoff
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const prevDisablePerOrder = process.env.DISABLE_PER_ORDER_EMAILS;
    const prevSmtpHost = process.env.SMTP_HOST;
    const prevSmtpPort = process.env.SMTP_PORT;
    const prevSmtpSecure = process.env.SMTP_SECURE;
    const prevSmtpUser = process.env.SMTP_USER;
    const prevSmtpPass = process.env.SMTP_PASS;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;

      // 1. Port 465 ALWAYS enforces secure=true (even if SMTP_SECURE='"true"' or 'false') + 587 STARTTLS fallback
      const attempts465 = buildSmtpTransportAttempts({
        SMTP_HOST: '"smtpout.secureserver.net"',
        SMTP_PORT: '465',
        SMTP_SECURE: '"false"'
      } as any);
      const attempts587 = buildSmtpTransportAttempts({
        SMTP_HOST: 'smtpout.secureserver.net',
        SMTP_PORT: '587',
        SMTP_SECURE: 'true'
      } as any);

      const tlsNegotiationOk =
        attempts465.length === 2 &&
        attempts465[0].host === 'smtpout.secureserver.net' &&
        attempts465[0].port === 465 &&
        attempts465[0].secure === true &&
        attempts465[1].port === 587 &&
        attempts465[1].secure === false &&
        attempts465[1].requireTLS === true &&
        attempts587.length === 2 &&
        attempts587[0].port === 587 &&
        attempts587[0].secure === false &&
        attempts587[0].requireTLS === true &&
        attempts587[1].port === 465 &&
        attempts587[1].secure === true;

      // 2. DISABLE_PER_ORDER_EMAILS="true" skips per-order SMTP cleanly without error
      process.env.DISABLE_PER_ORDER_EMAILS = '"true"';
      const perOrderDisabledFlagOk = isPerOrderEmailDisabled();
      const sampleOrder = db.getOrders()[0];
      const skippedRes = await dispatchOrderConfirmationAndCareGuide(sampleOrder);
      const perOrderBypassOk =
        perOrderDisabledFlagOk &&
        skippedRes.emailDelivery.smtpConfigured === false &&
        skippedRes.supportEmailDelivery.smtpConfigured === false &&
        String(skippedRes.supportEmailDelivery.fallbackReason || '').includes('daily consolidated');

      // 3. Direct yesterday Excel workbook download endpoint + RBAC
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const patronJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });

      const dlUnauth = await fetch(`http://127.0.0.1:${port}/api/admin/reports/daily-orders-excel`);
      const dlPatron = await fetch(`http://127.0.0.1:${port}/api/admin/reports/daily-orders-excel`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const dlAdmin = await fetch(`http://127.0.0.1:${port}/api/admin/reports/daily-orders-excel`, {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const dlBytes = Buffer.from(await dlAdmin.arrayBuffer());
      const dlWb = XLSX.read(dlBytes, { type: 'buffer' });
      const excelDownloadOk =
        dlUnauth.status === 401 &&
        dlPatron.status === 403 &&
        dlAdmin.status === 200 &&
        String(dlAdmin.headers.get('content-disposition') || '').includes('.xlsx') &&
        dlWb.SheetNames.includes('Orders') &&
        dlWb.SheetNames.includes('Summary');

      // 4. Daily scheduler exponential backoff prevents minute-by-minute error log flood
      resetDailyReportSchedulerBackoff();
      await db.runAtomicMutation(() => {
        db.setLastDailyReportDate('2000-01-01');
      });
      // Point SMTP at an immediately refused local port to simulate live SMTP failure quickly
      process.env.SMTP_HOST = '127.0.0.1';
      process.env.SMTP_PORT = '1';
      process.env.SMTP_SECURE = 'false';
      process.env.SMTP_USER = 'Support@bharatvarshcrafts.com';
      process.env.SMTP_PASS = 'test-live-pass-for-backoff';

      const errCountBefore = db.getAuditLogs().filter(a => a.action === 'DAILY_ORDER_REPORT_ERROR').length;
      await runScheduledDailyOrderReportIfDue();
      const errCountAfterFirst = db.getAuditLogs().filter(a => a.action === 'DAILY_ORDER_REPORT_ERROR').length;
      // Second immediate scheduled tick must be skipped due to 15-minute backoff
      await runScheduledDailyOrderReportIfDue();
      const errCountAfterSecond = db.getAuditLogs().filter(a => a.action === 'DAILY_ORDER_REPORT_ERROR').length;
      const schedStatus = getDailyReportSchedulerStatus();
      const backoffOk =
        errCountAfterFirst === errCountBefore + 1 &&
        errCountAfterSecond === errCountAfterFirst &&
        schedStatus.consecutiveFailures === 1 &&
        Boolean(schedStatus.nextRetryAt);

      if (tlsNegotiationOk && perOrderBypassOk && excelDownloadOk && backoffOk) {
        results.push({
          test: 'SMTP 465/587 TLS Negotiation, Per-Order Bypass, Excel Download & Scheduler Backoff',
          status: 'PASS',
          message:
            'Verified canonical 465 SMTPS / 587 STARTTLS fallback & quote stripping, DISABLE_PER_ORDER_EMAILS bypass, direct .xlsx download RBAC, and 15m+ scheduler retry backoff.'
        });
      } else {
        results.push({
          test: 'SMTP 465/587 TLS Negotiation, Per-Order Bypass, Excel Download & Scheduler Backoff',
          status: 'FAIL',
          message: `tls=${tlsNegotiationOk}, perOrder=${perOrderBypassOk}, excel=${excelDownloadOk}, backoff=${backoffOk} (${errCountBefore}->${errCountAfterFirst}->${errCountAfterSecond})`
        });
      }
    } finally {
      resetDailyReportSchedulerBackoff();
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (prevDisablePerOrder !== undefined) process.env.DISABLE_PER_ORDER_EMAILS = prevDisablePerOrder;
      else delete process.env.DISABLE_PER_ORDER_EMAILS;
      if (prevSmtpHost !== undefined) process.env.SMTP_HOST = prevSmtpHost;
      else delete process.env.SMTP_HOST;
      if (prevSmtpPort !== undefined) process.env.SMTP_PORT = prevSmtpPort;
      else delete process.env.SMTP_PORT;
      if (prevSmtpSecure !== undefined) process.env.SMTP_SECURE = prevSmtpSecure;
      else delete process.env.SMTP_SECURE;
      if (prevSmtpUser !== undefined) process.env.SMTP_USER = prevSmtpUser;
      else delete process.env.SMTP_USER;
      if (prevSmtpPass !== undefined) process.env.SMTP_PASS = prevSmtpPass;
      else delete process.env.SMTP_PASS;
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'SMTP 465/587 TLS Negotiation, Per-Order Bypass, Excel Download & Scheduler Backoff',
      status: 'FAIL',
      message: e.message
    });
  }

  // Test 43: Knowledge Base Video Upload/Update, Editable Safety Stock & Abandoned Cart Card Removal
  try {
    const dbFile = path.resolve(process.cwd(), 'store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const app = express();
    const { knowledgeBaseDir: persistentKbDir } = ensurePersistentUploadDirs(resolvePersistentUploadsDir());
    app.use('/assets/knowledge-base', express.static(persistentKbDir));
    app.use('/assets', express.static(path.resolve(process.cwd(), 'public', 'assets')));
    app.use(express.json({ limit: '60mb' }));
    app.use('/api', apiRouter);
    const server = app.listen(0);
    const createdFilesToCleanup: string[] = [];

    try {
      const address = server.address() as any;
      const port = address.port;

      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const patronJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });

      // 1. Knowledge Base Video Upload, Update & Removal
      const dummyMp4Base64 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex').toString('base64');
      const kbCreateRes = await fetch(`http://127.0.0.1:${port}/api/store-management/knowledge-base`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminJwt}`
        },
        body: JSON.stringify({
          title: 'Saddle Stitching Atelier Film',
          description: 'Short craft video demonstrating dual-needle saddle stitching.',
          category: 'CRAFT_DECK',
          filename: 'saddle_stitching_demo.mp4',
          mimeType: 'video/mp4',
          dataBase64: dummyMp4Base64
        })
      });
      const kbCreateJson = (await kbCreateRes.json()) as any;
      const uploadedVideoUrl = String(kbCreateJson?.entry?.videoUrl || '');
      if (uploadedVideoUrl.startsWith('/assets/knowledge-base/')) {
        createdFilesToCleanup.push(path.join(persistentKbDir, path.basename(uploadedVideoUrl)));
        createdFilesToCleanup.push(path.resolve(process.cwd(), 'public', 'assets', 'knowledge-base', path.basename(uploadedVideoUrl)));
        createdFilesToCleanup.push(path.resolve(process.cwd(), 'dist', 'assets', 'knowledge-base', path.basename(uploadedVideoUrl)));
      }
      const servedVideoRes = uploadedVideoUrl
        ? await fetch(`http://127.0.0.1:${port}${uploadedVideoUrl}`)
        : null;

      // Update an existing seeded deck with an external YouTube video URL, then remove it
      const kbAttachUrlRes = await fetch(`http://127.0.0.1:${port}/api/store-management/knowledge-base`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminJwt}`
        },
        body: JSON.stringify({
          id: 'kb_hide_anatomy_01',
          videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
        })
      });
      const kbAttachUrlJson = (await kbAttachUrlRes.json()) as any;

      const kbRemoveVideoRes = await fetch(`http://127.0.0.1:${port}/api/store-management/knowledge-base`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminJwt}`
        },
        body: JSON.stringify({
          id: 'kb_hide_anatomy_01',
          removeVideo: true
        })
      });
      const kbRemoveVideoJson = (await kbRemoveVideoRes.json()) as any;

      // Delete the newly created video entry and verify file cleanup
      const kbDeleteRes = await fetch(
        `http://127.0.0.1:${port}/api/store-management/knowledge-base/${encodeURIComponent(kbCreateJson?.entry?.id || '')}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${adminJwt}` }
        }
      );
      const videoPersistentPath = uploadedVideoUrl
        ? path.join(persistentKbDir, path.basename(uploadedVideoUrl))
        : '';

      const kbVideoOk =
        kbCreateRes.status === 201 &&
        kbCreateJson?.entry?.fileType === 'VIDEO' &&
        uploadedVideoUrl.startsWith('/assets/knowledge-base/') &&
        servedVideoRes?.status === 200 &&
        kbAttachUrlRes.status === 200 &&
        kbAttachUrlJson?.entry?.videoUrl === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' &&
        kbRemoveVideoRes.status === 200 &&
        !kbRemoveVideoJson?.entry?.videoUrl &&
        kbDeleteRes.status === 200 &&
        Boolean(videoPersistentPath) &&
        !fs.existsSync(videoPersistentPath);

      // 2. Editable Safety Stock under Stock by Location (PATCH + POST adjust)
      const targetSku = db.getInventory()[0]?.sku || 'BVL-MEN-BLT-01';
      const safetyUnauth = await fetch(`http://127.0.0.1:${port}/api/erp/inventory/${encodeURIComponent(targetSku)}/safety-stock`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ safetyStock: 99 })
      });
      const safetyPatron = await fetch(`http://127.0.0.1:${port}/api/erp/inventory/${encodeURIComponent(targetSku)}/safety-stock`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${patronJwt}`
        },
        body: JSON.stringify({ safetyStock: 99 })
      });
      const safetyPatchRes = await fetch(`http://127.0.0.1:${port}/api/erp/inventory/${encodeURIComponent(targetSku)}/safety-stock`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminJwt}`
        },
        body: JSON.stringify({ safetyStock: 99 })
      });
      const safetyPatchJson = (await safetyPatchRes.json()) as any;
      const safetyAdjustRes = await fetch(`http://127.0.0.1:${port}/api/erp/inventory/adjust`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminJwt}`
        },
        body: JSON.stringify({
          sku: targetSku,
          location: 'punePrimaryHub',
          newQty: 24,
          safetyStock: 7
        })
      });
      const safetyAdjustJson = (await safetyAdjustRes.json()) as any;

      const safetyStockOk =
        safetyUnauth.status === 401 &&
        safetyPatron.status === 403 &&
        safetyPatchRes.status === 200 &&
        safetyPatchJson?.inventoryItem?.safetyStock === 99 &&
        Array.isArray(safetyPatchJson?.lowStockAlerts?.lowStockSkus) &&
        safetyPatchJson.lowStockAlerts.lowStockSkus.some((a: any) => a.sku === targetSku) &&
        safetyAdjustRes.status === 200 &&
        safetyAdjustJson?.inventoryItem?.stockByLocation?.punePrimaryHub === 24 &&
        safetyAdjustJson?.inventoryItem?.safetyStock === 7;

      // 3. Remove Card from Abandoned Checkout Recovery Board (Missing valid contact info)
      const testCartId = `cart_unrecoverable_test_${Date.now()}`;
      await db.runAtomicMutation(() => {
        const created = db.saveCartState({
          id: testCartId,
          email: '',
          phone: 'invalid-phone',
          items: [
            {
              productId: 'prod_bvl_test',
              sku: targetSku,
              productName: 'Heritage Test Piece',
              unitPrice: 4500,
              quantity: 1,
              leatherType: 'VEGETABLE_TANNED_HERITAGE',
              imageUrl: '/assets/images/heirloom_belt.png'
            }
          ],
          subtotal: 4500
        });
        created.isAbandoned = true;
        created.abandonedAt = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
        created.recoveryStage = 'DETECTED';
      });

      const delCartUnauth = await fetch(`http://127.0.0.1:${port}/api/crm/abandoned-carts/${encodeURIComponent(testCartId)}`, {
        method: 'DELETE'
      });
      const delCartPatron = await fetch(`http://127.0.0.1:${port}/api/crm/abandoned-carts/${encodeURIComponent(testCartId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const delCartAdmin = await fetch(`http://127.0.0.1:${port}/api/crm/abandoned-carts/${encodeURIComponent(testCartId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const delCartAdminJson = (await delCartAdmin.json()) as any;
      const delCartAgain = await fetch(`http://127.0.0.1:${port}/api/crm/abandoned-carts/${encodeURIComponent(testCartId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminJwt}` }
      });

      const kanbanAfterRes = await fetch(`http://127.0.0.1:${port}/api/crm/kanban`, {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const kanbanAfterJson = (await kanbanAfterRes.json()) as any;
      const stillInKanban = (kanbanAfterJson?.pipeline?.abandonedCarts || []).some((c: any) => c.id === testCartId);
      const auditLoggedRemove = db
        .getAuditLogs()
        .some(a => a.action === 'REMOVE_ABANDONED_CART' && a.details.includes(testCartId));

      const removeCartOk =
        delCartUnauth.status === 401 &&
        delCartPatron.status === 403 &&
        delCartAdmin.status === 200 &&
        delCartAdminJson?.removedCartId === testCartId &&
        delCartAgain.status === 404 &&
        !stillInKanban &&
        auditLoggedRemove;

      if (kbVideoOk && safetyStockOk && removeCartOk) {
        results.push({
          test: 'Knowledge Base Videos, Editable Safety Stock & Abandoned Cart Card Removal',
          status: 'PASS',
          message:
            'Verified KB video upload/attach/remove/cleanup, inline & modal ERP safety stock editing with RBAC, and abandoned cart card deletion with audit logging.'
        });
      } else {
        results.push({
          test: 'Knowledge Base Videos, Editable Safety Stock & Abandoned Cart Card Removal',
          status: 'FAIL',
          message: `kbVideo=${kbVideoOk}, safetyStock=${safetyStockOk}, removeCart=${removeCartOk}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      for (const filePath of createdFilesToCleanup) {
        try {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
          // ignore
        }
      }
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Knowledge Base Videos, Editable Safety Stock & Abandoned Cart Card Removal',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 44: Coupon Dismissal Fix & Tiered Idle Session Timeout (30m Patron / 15m Staff)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;

      // 1. Verify CartDrawer.tsx coupon dismissal/removal clears appliedDiscount & omits discount on checkout
      const cartDrawerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CartDrawer.tsx'), 'utf-8');
      const cartDrawerWiredOk =
        cartDrawerSrc.includes('const handleRemovePromo = () =>') &&
        cartDrawerSrc.includes('setAppliedDiscount(null)') &&
        cartDrawerSrc.includes("promoFeedback.type === 'success' ? handleRemovePromo") &&
        cartDrawerSrc.includes("promoFeedback.type === 'success' ? 'Remove Coupon' : 'Dismiss'") &&
        cartDrawerSrc.includes('discountCode: appliedDiscount ? appliedDiscount.code : undefined');

      const checkoutBase = {
        customerName: 'Coupon Dismiss Patron',
        customerEmail: 'coupon.dismiss@example.com',
        customerPhone: '+91 98201 66778',
        shippingAddress: {
          street: '14 Baner Road',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411045',
          country: 'India'
        },
        items: [{ productId: 'prod-m-belt-01', sku: 'BVL-MEN-BLT-01', quantity: 1 }]
      };

      const withPromoRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...checkoutBase, discountCode: 'HEIRLOOM10' })
      });
      const withPromoData = (await withPromoRes.json()) as any;

      const afterDismissRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...checkoutBase, discountAmount: 0 })
      });
      const afterDismissData = (await afterDismissRes.json()) as any;

      const couponDismissOk =
        cartDrawerWiredOk &&
        withPromoRes.status === 201 &&
        withPromoData?.order?.discountAmount === 420 &&
        afterDismissRes.status === 201 &&
        afterDismissData?.order?.discountAmount === 0 &&
        afterDismissData?.order?.totalAmount > withPromoData?.order?.totalAmount;

      // 2. Storefront config exposes default tiered idle timeouts (30m Patron / 15m Staff)
      const defaultCfgRes = await fetch(`http://127.0.0.1:${port}/api/storefront/config`);
      const defaultCfgData = (await defaultCfgRes.json()) as any;
      const defaultTimeoutsOk =
        defaultCfgRes.status === 200 &&
        defaultCfgData?.patronIdleTimeoutMinutes === 30 &&
        defaultCfgData?.staffIdleTimeoutMinutes === 15;

      // 3. Server-side tiered idle timeout enforcement + refresh-session + logout revocation
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const adminClaims = verifySessionJwt(adminJwt)!;

      const patronJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });
      const patronClaims = verifySessionJwt(patronJwt)!;

      // Fresh staff token passes & refresh-session issues a renewed token
      const refreshRes = await fetch(`http://127.0.0.1:${port}/api/auth/refresh-session`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const refreshData = (await refreshRes.json()) as any;
      const refreshOk =
        refreshRes.status === 200 &&
        refreshData?.success === true &&
        typeof refreshData?.token === 'string' &&
        refreshData?.idleTimeoutMinutes === 15;

      // Backdate staff session by 16 minutes (> 15m staff limit) -> must reject with 401 SESSION_IDLE_EXPIRED
      touchSessionActivity(adminClaims.sid!, Date.now() - 16 * 60 * 1000);
      const idleStaffRes = await fetch(`http://127.0.0.1:${port}/api/store-management/config`, {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const idleStaffData = (await idleStaffRes.json()) as any;

      // Backdate patron session by 20 minutes (< 30m patron limit) -> still valid (200)
      touchSessionActivity(patronClaims.sid!, Date.now() - 20 * 60 * 1000);
      const patronActiveRes = await fetch(`http://127.0.0.1:${port}/api/patron/overview`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });

      // Backdate patron session by 31 minutes (> 30m patron limit) -> rejected with 401 SESSION_IDLE_EXPIRED
      touchSessionActivity(patronClaims.sid!, Date.now() - 31 * 60 * 1000);
      const patronExpiredRes = await fetch(`http://127.0.0.1:${port}/api/patron/overview`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const patronExpiredData = (await patronExpiredRes.json()) as any;

      // Logout revokes a fresh session immediately
      const logoutJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });
      const logoutRes = await fetch(`http://127.0.0.1:${port}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${logoutJwt}` }
      });
      const afterLogoutRes = await fetch(`http://127.0.0.1:${port}/api/patron/overview`, {
        headers: { Authorization: `Bearer ${logoutJwt}` }
      });
      const afterLogoutData = (await afterLogoutRes.json()) as any;

      const idleEnforcementOk =
        refreshOk &&
        idleStaffRes.status === 401 &&
        idleStaffData?.error === 'SESSION_IDLE_EXPIRED' &&
        patronActiveRes.status === 200 &&
        patronExpiredRes.status === 401 &&
        patronExpiredData?.error === 'SESSION_IDLE_EXPIRED' &&
        logoutRes.status === 200 &&
        afterLogoutRes.status === 401 &&
        afterLogoutData?.error === 'SESSION_IDLE_EXPIRED';

      // 4. Configurable idle timeouts in Store Management Settings (RBAC + range validation + persistence)
      const freshAdminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const freshPatronJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });

      const patronUpdateBlocked = await fetch(`http://127.0.0.1:${port}/api/store-management/operational-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${freshPatronJwt}` },
        body: JSON.stringify({ patronIdleTimeoutMinutes: 45, staffIdleTimeoutMinutes: 20 })
      });

      const outOfRangeRes = await fetch(`http://127.0.0.1:${port}/api/store-management/operational-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${freshAdminJwt}` },
        body: JSON.stringify({ patronIdleTimeoutMinutes: 2, staffIdleTimeoutMinutes: 15 })
      });

      const validUpdateRes = await fetch(`http://127.0.0.1:${port}/api/store-management/operational-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${freshAdminJwt}` },
        body: JSON.stringify({ patronIdleTimeoutMinutes: 45, staffIdleTimeoutMinutes: 10 })
      });
      const updatedCfgRes = await fetch(`http://127.0.0.1:${port}/api/storefront/config`);
      const updatedCfgData = (await updatedCfgRes.json()) as any;

      const configPersistOk =
        patronUpdateBlocked.status === 403 &&
        outOfRangeRes.status === 400 &&
        validUpdateRes.status === 200 &&
        updatedCfgData?.patronIdleTimeoutMinutes === 45 &&
        updatedCfgData?.staffIdleTimeoutMinutes === 10;

      if (couponDismissOk && defaultTimeoutsOk && idleEnforcementOk && configPersistOk) {
        results.push({
          test: 'Coupon Dismissal Reset & Tiered Idle Session Timeout',
          status: 'PASS',
          message:
            'Verified coupon dismissal clears discount cleanly, storefront defaults (30m Patron / 15m Staff), Store Management timeout updates + range/RBAC guards, sliding refresh, logout revocation, and 401 SESSION_IDLE_EXPIRED enforcement.'
        });
      } else {
        results.push({
          test: 'Coupon Dismissal Reset & Tiered Idle Session Timeout',
          status: 'FAIL',
          message: `couponDismiss=${couponDismissOk}, defaults=${defaultTimeoutsOk}, idleEnforcement=${idleEnforcementOk}, configPersist=${configPersistOk}`
        });
      }
    } finally {
      resetSessionActivityForTests();
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Coupon Dismissal Reset & Tiered Idle Session Timeout',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 45: Patron Wishlist Persistence, Auth Isolation & User 360 CRM Live Sync
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const base = `http://127.0.0.1:${port}/api`;

      // 1. Unauthenticated guests blocked with 401
      const guestGet = await fetch(`${base}/patron/wishlist`);
      const guestPost = await fetch(`${base}/patron/wishlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId: 'prod-t-brf-01' })
      });
      const guestDel = await fetch(`${base}/patron/wishlist/prod-t-brf-01`, { method: 'DELETE' });
      const guestBlockedOk = guestGet.status === 401 && guestPost.status === 401 && guestDel.status === 401;

      // 2. Authenticated patrons + CRM admin tokens
      const patronJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });
      const otherPatronJwt = signSessionJwt({
        sub: 'uid_rohan_other',
        email: 'rohan.gupta92@yahoo.com',
        name: 'Rohan Gupta',
        role: 'PATRON'
      });
      const crmAdminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      // Invalid catalog product rejected cleanly with 404; blank rejected with 400
      const blankPost = await fetch(`${base}/patron/wishlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ productId: '   ' })
      });
      const missingProdPost = await fetch(`${base}/patron/wishlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ productId: 'prod-nonexistent-999' })
      });

      // 3. Save piece to wishlist (201) + idempotent repeat (200)
      const saveRes = await fetch(`${base}/patron/wishlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ productId: 'prod-t-brf-01' })
      });
      const saveJson = (await saveRes.json()) as any;

      const dupRes = await fetch(`${base}/patron/wishlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ productId: 'prod-t-brf-01' })
      });
      const dupJson = (await dupRes.json()) as any;

      // Cross-patron isolation: another patron's list doesn't contain it & cannot remove Vikram's saved item
      const otherGet = await fetch(`${base}/patron/wishlist`, {
        headers: { Authorization: `Bearer ${otherPatronJwt}` }
      });
      const otherGetJson = (await otherGet.json()) as any;
      const otherDel = await fetch(`${base}/patron/wishlist/prod-t-brf-01`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${otherPatronJwt}` }
      });
      const otherDelJson = (await otherDel.json()) as any;

      // 4. Patron overview includes synced wishlist
      const overviewRes = await fetch(`${base}/patron/overview`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const overviewJson = (await overviewRes.json()) as any;

      // 5. User 360 CRM profile & directory immediately reflect the saved wishlist item with live pricing/stock
      const crmListRes = await fetch(`${base}/crm/customers`, {
        headers: { Authorization: `Bearer ${crmAdminJwt}` }
      });
      const crmListJson = (await crmListRes.json()) as any;
      const vikramInList = (crmListJson?.customers || []).find(
        (c: any) => c.email === 'vikram.singhania@heritagecrafts.in'
      );

      const crmDetailRes = await fetch(`${base}/crm/customer/cust_01_vip`, {
        headers: { Authorization: `Bearer ${crmAdminJwt}` }
      });
      const crmDetailJson = (await crmDetailRes.json()) as any;
      const crmWishItem = (crmDetailJson?.wishlist || []).find((w: any) => w.productId === 'prod-t-brf-01');

      const saveWishItem = (saveJson?.wishlist || []).find((w: any) => w.productId === 'prod-t-brf-01');
      const overviewWishItem = (overviewJson?.wishlist || []).find((w: any) => w.productId === 'prod-t-brf-01');
      const patronWishlistOpaqueOk =
        Boolean(saveWishItem) &&
        Boolean(overviewWishItem) &&
        saveWishItem.stockCount === undefined &&
        saveWishItem.puneStock === undefined &&
        saveWishItem.mumbaiStock === undefined &&
        overviewWishItem.stockCount === undefined &&
        overviewWishItem.puneStock === undefined &&
        overviewWishItem.mumbaiStock === undefined;

      const saveAndSyncOk =
        blankPost.status === 400 &&
        missingProdPost.status === 404 &&
        saveRes.status === 201 &&
        saveJson?.added === true &&
        saveJson?.productIds?.includes('prod-t-brf-01') &&
        dupRes.status === 200 &&
        dupJson?.added === false &&
        dupJson?.wishlist?.length === saveJson?.wishlist?.length &&
        !(otherGetJson?.productIds || []).includes('prod-t-brf-01') &&
        otherDelJson?.removed === false &&
        patronWishlistOpaqueOk &&
        (vikramInList?.wishlistCount || 0) >= 1 &&
        Boolean(crmWishItem) &&
        typeof crmWishItem.effectivePrice === 'number' &&
        crmWishItem.effectivePrice > 0 &&
        typeof crmWishItem.stockCount === 'number' &&
        Boolean(crmWishItem.addedAt);

      // 6. Remove from wishlist -> immediately clears from Patron Wishlist & User 360 CRM
      const removeRes = await fetch(`${base}/patron/wishlist/prod-t-brf-01`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const removeJson = (await removeRes.json()) as any;

      const crmDetailAfterRes = await fetch(`${base}/crm/customer/cust_01_vip`, {
        headers: { Authorization: `Bearer ${crmAdminJwt}` }
      });
      const crmDetailAfterJson = (await crmDetailAfterRes.json()) as any;

      const storefrontSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Storefront.tsx'), 'utf-8');
      const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ProductDetailModal.tsx'), 'utf-8');
      const portalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PatronPortalView.tsx'), 'utf-8');
      const crmSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Customer360View.tsx'), 'utf-8');
      const uiWiredOk =
        storefrontSrc.includes('onToggleWishlist') &&
        modalSrc.includes('Save to Wishlist') &&
        portalSrc.includes("section === 'WISHLIST'") &&
        !portalSrc.includes('item.stockCount') &&
        !portalSrc.includes('item.puneStock') &&
        !portalSrc.includes('item.mumbaiStock') &&
        crmSrc.includes('Saved Wishlist (Storefront Synced)');

      const removeAndUiOk =
        removeRes.status === 200 &&
        removeJson?.removed === true &&
        !(removeJson?.productIds || []).includes('prod-t-brf-01') &&
        !(crmDetailAfterJson?.wishlist || []).some((w: any) => w.productId === 'prod-t-brf-01') &&
        uiWiredOk;

      if (guestBlockedOk && saveAndSyncOk && removeAndUiOk) {
        results.push({
          test: 'Patron Wishlist Persistence, Auth Isolation & User 360 CRM Live Sync',
          status: 'PASS',
          message:
            'Verified 401 guest guards, 404 catalog check, idempotent wishlist save/remove, cross-patron isolation, My Atelier sync, Customer 360 CRM live reflection, and UI wiring.'
        });
      } else {
        results.push({
          test: 'Patron Wishlist Persistence, Auth Isolation & User 360 CRM Live Sync',
          status: 'FAIL',
          message: `guestBlocked=${guestBlockedOk}, saveAndSync=${saveAndSyncOk}, removeAndUi=${removeAndUiOk}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Patron Wishlist Persistence, Auth Isolation & User 360 CRM Live Sync',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 46: Per-Product Optional Bio-Cactus Leather & Live Debossing Enforcement (CMS, API & Storefront UI)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preTestCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as any;
    const base = `http://127.0.0.1:${addr.port}/api`;

    try {
      const managerJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const currentCatalog = structuredClone(db.getRawCatalog());
      const testProd = currentCatalog.products.find((p: any) => p.id === 'prod-t-brf-01');
      if (!testProd) throw new Error('Expected prod-t-brf-01 in catalog');

      // 1. Disable Bio-Cactus & Live Debossing on prod-t-brf-01 via Store Manager API
      const disabledCatalog = structuredClone(currentCatalog);
      disabledCatalog.products = disabledCatalog.products.map((p: any) =>
        p.id === 'prod-t-brf-01'
          ? { ...p, allowCustomization: false, allowBioCactus: false }
          : p
      );

      const updateRes = await fetch(`${base}/store-management/catalog`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${managerJwt}`
        },
        body: JSON.stringify({ catalog: disabledCatalog })
      });
      const updateJson = (await updateRes.json()) as any;
      const updatedProd = updateJson?.catalog?.products?.find((p: any) => p.id === 'prod-t-brf-01');

      // Verify GET /api/catalog reflects both flags === false
      const getCatRes = await fetch(`${base}/catalog`);
      const getCatJson = (await getCatRes.json()) as any;
      const fetchedProd = getCatJson?.catalog?.products?.find((p: any) => p.id === 'prod-t-brf-01');
      const otherProd = getCatJson?.catalog?.products?.find((p: any) => p.id !== 'prod-t-brf-01');

      const cmsPersistedOk =
        updateRes.status === 200 &&
        updateJson?.success === true &&
        updatedProd?.allowCustomization === false &&
        updatedProd?.allowBioCactus === false &&
        fetchedProd?.allowCustomization === false &&
        fetchedProd?.allowBioCactus === false &&
        otherProd?.allowCustomization === true &&
        otherProd?.allowBioCactus === true;

      // 2. Live debossing vector endpoint must reject 400 when allowCustomization === false
      const blockedVecRes = await fetch(`${base}/personalization-vector`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_01_vip',
          productId: 'prod-t-brf-01',
          productName: testProd.name,
          monogramText: 'A.K.',
          foilStyle: 'GOLD_FOIL',
          fontFamily: 'CINZEL'
        })
      });
      const blockedVecJson = (await blockedVecRes.json()) as any;

      // 3. Checkout placement must force VEGETABLE_TANNED_HERITAGE & strip tampered monogram/foil
      const orderDisabledRes = await fetch(`${base}/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_01_vip',
          customerName: 'Vikramaditya Singhania',
          customerEmail: 'vikram.singhania@bharat.in',
          customerPhone: '+91 98201 55101',
          shippingAddress: {
            recipientName: 'Vikramaditya Singhania',
            phone: '+91 98201 55101',
            street: '14 Altamount Road',
            city: 'Mumbai',
            state: 'Maharashtra',
            pincode: '400026',
            country: 'India'
          },
          paymentGateway: 'RAZORPAY',
          items: [
            {
              productId: 'prod-t-brf-01',
              productName: testProd.name,
              sku: testProd.sku,
              unitPrice: testProd.offerPrice || testProd.price,
              quantity: 1,
              leatherType: 'BIO_SUBSTITUTE_CACTUS',
              monogram: 'HACK',
              foilStyle: 'GOLD_FOIL',
              imageUrl: testProd.image
            }
          ]
        })
      });
      const orderDisabledJson = (await orderDisabledRes.json()) as any;
      const placedDisabledItem = orderDisabledJson?.order?.items?.[0];

      const serverEnforcedDisabledOk =
        blockedVecRes.status === 400 &&
        String(blockedVecJson?.error || '').toLowerCase().includes('debossing') &&
        orderDisabledRes.status === 201 &&
        placedDisabledItem?.leatherType === 'VEGETABLE_TANNED_HERITAGE' &&
        placedDisabledItem?.customization === undefined;

      // 4. Re-enable both options and verify BIO_SUBSTITUTE_CACTUS + monogram work again
      const reenabledCatalog = structuredClone(currentCatalog);
      reenabledCatalog.products = reenabledCatalog.products.map((p: any) =>
        p.id === 'prod-t-brf-01'
          ? { ...p, allowCustomization: true, allowBioCactus: true }
          : p
      );
      await fetch(`${base}/store-management/catalog`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${managerJwt}`
        },
        body: JSON.stringify({ catalog: reenabledCatalog })
      });

      const allowedVecRes = await fetch(`${base}/personalization-vector`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_01_vip',
          productId: 'prod-t-brf-01',
          productName: testProd.name,
          monogramText: 'V.S',
          foilStyle: 'BLIND',
          fontFamily: 'CINZEL'
        })
      });
      const orderAllowedRes = await fetch(`${base}/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: 'cust_01_vip',
          customerName: 'Vikramaditya Singhania',
          customerEmail: 'vikram.singhania@bharat.in',
          customerPhone: '+91 98201 55101',
          shippingAddress: {
            recipientName: 'Vikramaditya Singhania',
            phone: '+91 98201 55101',
            street: '14 Altamount Road',
            city: 'Mumbai',
            state: 'Maharashtra',
            pincode: '400026',
            country: 'India'
          },
          paymentGateway: 'RAZORPAY',
          items: [
            {
              productId: 'prod-t-brf-01',
              productName: testProd.name,
              sku: testProd.sku,
              unitPrice: testProd.offerPrice || testProd.price,
              quantity: 1,
              leatherType: 'BIO_SUBSTITUTE_CACTUS',
              monogram: 'V.S',
              foilStyle: 'BLIND',
              imageUrl: testProd.image
            }
          ]
        })
      });
      const orderAllowedJson = (await orderAllowedRes.json()) as any;
      const placedAllowedItem = orderAllowedJson?.order?.items?.[0];

      const reenabledOk =
        allowedVecRes.status === 201 &&
        orderAllowedRes.status === 201 &&
        placedAllowedItem?.leatherType === 'BIO_SUBSTITUTE_CACTUS' &&
        placedAllowedItem?.customization?.monogramInitials === 'V.S' &&
        placedAllowedItem?.customization?.foilType === 'BLIND';

      // 5. Verify UI wiring in CatalogManager, ProductDetailModal, and Storefront
      const catalogMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CatalogManager.tsx'), 'utf-8');
      const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ProductDetailModal.tsx'), 'utf-8');
      const storefrontSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Storefront.tsx'), 'utf-8');
      const uiWiredOk =
        catalogMgrSrc.includes('Enable Bio-Cactus Leather Option') &&
        catalogMgrSrc.includes('Enable Live Debossing &amp; Hot Stamping') &&
        modalSrc.includes('supportsBioCactus') &&
        modalSrc.includes('supportsLiveDebossing') &&
        storefrontSrc.includes("product.allowCustomization !== false ? 'Personalize' : 'Details'");

      if (cmsPersistedOk && serverEnforcedDisabledOk && reenabledOk && uiWiredOk) {
        results.push({
          test: 'Per-Product Optional Bio-Cactus Leather & Live Debossing Toggle (CMS, API & UI)',
          status: 'PASS',
          message:
            'Verified independent per-product allowBioCactus/allowCustomization persistence, 400 personalization-vector block, checkout sanitization when disabled, full restoration when enabled, and UI conditional rendering.'
        });
      } else {
        results.push({
          test: 'Per-Product Optional Bio-Cactus Leather & Live Debossing Toggle (CMS, API & UI)',
          status: 'FAIL',
          message: `cms=${cmsPersistedOk} (update=${updateRes.status}, cat=${getCatRes.status}), disabledEnforced=${serverEnforcedDisabledOk} (vec=${blockedVecRes.status}, ord=${orderDisabledRes.status}:${orderDisabledJson?.error || ''}), reenabled=${reenabledOk} (vec=${allowedVecRes.status}, ord=${orderAllowedRes.status}:${orderAllowedJson?.error || ''}), uiWired=${uiWiredOk}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestCatalogRaw) {
        fs.writeFileSync(catalogFile, preTestCatalogRaw, 'utf-8');
        (db as any).catalogCache = JSON.parse(preTestCatalogRaw);
      }
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Per-Product Optional Bio-Cactus Leather & Live Debossing Toggle (CMS, API & UI)',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 47: Store Management SEO Metadata Manager (RBAC, Persistence, Preservation & Head/SSR OpenGraph Injection)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preTestCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as any;
    const base = `http://127.0.0.1:${addr.port}/api`;

    try {
      const managerJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const patronJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });
      const supportJwt = signSessionJwt({
        sub: 'uid_support',
        email: 'support.agent@bharatvarshcrafts.com',
        name: 'Support Agent',
        role: 'SUPPORT_AGENT'
      });

      const sampleCatSeo = {
        ogTitle: 'Mens Bridle Leather Belts & Wallets — Bharatvarsh',
        ogDescription:
          'Custom OpenGraph description for Mens Heritage collection featuring solid brass bridle belts and slim bifold wallets.',
        keywords: 'mens leather belts, vegetable tanned wallets, brass buckle belts India'
      };
      const sampleProdSeo = {
        ogTitle: 'Rajputana Full-Grain Bridle Belt — Solid Brass Edition',
        ogDescription:
          'Hand-cut 4mm single-bend steerhide belt with sand-cast solid brass buckle and custom 24k gold foil monogramming.',
        keywords: 'Rajputana Bridle Belt, BVL-MEN-BLT-01, solid brass leather belt'
      };

      // 1. RBAC enforcement: guest (401), patron (403), support agent (403)
      const unauthRes = await fetch(`${base}/store-management/seo-metadata`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categories: { men: sampleCatSeo }, products: {} })
      });
      const patronRes = await fetch(`${base}/store-management/seo-metadata`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ categories: { men: sampleCatSeo }, products: {} })
      });
      const supportRes = await fetch(`${base}/store-management/seo-metadata`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${supportJwt}` },
        body: JSON.stringify({ categories: { men: sampleCatSeo }, products: {} })
      });
      const rbacOk = unauthRes.status === 401 && patronRes.status === 403 && supportRes.status === 403;

      // 2. Store Manager saves custom SEO metadata for category & product
      const saveSeoRes = await fetch(`${base}/store-management/seo-metadata`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerJwt}` },
        body: JSON.stringify({
          categories: { men: sampleCatSeo },
          products: { 'prod-m-belt-01': sampleProdSeo }
        })
      });
      const saveSeoJson = (await saveSeoRes.json()) as any;
      const getCatRes = await fetch(`${base}/catalog`);
      const getCatJson = (await getCatRes.json()) as any;
      const liveCat = getCatJson?.catalog?.categories?.find((c: any) => c.id === 'men');
      const liveProd = getCatJson?.catalog?.products?.find((p: any) => p.id === 'prod-m-belt-01');
      const hasSeoAudit = db.getAuditLogs().some((a) => a.action === 'UPDATE_SEO_METADATA');

      const saveAndCatalogOk =
        saveSeoRes.status === 200 &&
        saveSeoJson?.success === true &&
        liveCat?.seo?.ogTitle === sampleCatSeo.ogTitle &&
        liveCat?.seo?.ogDescription === sampleCatSeo.ogDescription &&
        liveCat?.seo?.keywords === sampleCatSeo.keywords &&
        liveProd?.seo?.ogTitle === sampleProdSeo.ogTitle &&
        liveProd?.seo?.ogDescription === sampleProdSeo.ogDescription &&
        liveProd?.seo?.keywords === sampleProdSeo.keywords &&
        hasSeoAudit;

      // 3. Regular catalog update preserves existing seo metadata cleanly
      const catAfterRes = await fetch(`${base}/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerJwt}` },
        body: JSON.stringify({ catalog: getCatJson.catalog })
      });
      const catAfterJson = (await catAfterRes.json()) as any;
      const preservedCat = catAfterJson?.catalog?.categories?.find((c: any) => c.id === 'men');
      const preservedProd = catAfterJson?.catalog?.products?.find((p: any) => p.id === 'prod-m-belt-01');
      const preservedOk =
        catAfterRes.status === 200 &&
        preservedCat?.seo?.ogTitle === sampleCatSeo.ogTitle &&
        preservedProd?.seo?.ogTitle === sampleProdSeo.ogTitle;

      // 4. Client payload resolution + Server HTML OpenGraph & JSON-LD injection
      const clientCatPayload = buildSeoHeadPayload({
        catalog: catAfterJson.catalog,
        selectedCategoryId: 'men',
        selectedProduct: null,
        origin: 'https://bharatvarshcrafts.com',
        pathname: '/'
      });
      const clientProdPayload = buildSeoHeadPayload({
        catalog: catAfterJson.catalog,
        selectedCategoryId: 'men',
        selectedProduct: preservedProd,
        origin: 'https://bharatvarshcrafts.com',
        pathname: '/'
      });

      const baseIndexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
      const injectedCatHtml = injectSeoMetaIntoHtml(baseIndexHtml, {
        catalog: catAfterJson.catalog,
        categoryQuery: 'men',
        origin: 'https://bharatvarshcrafts.com'
      });
      const injectedProdHtml = injectSeoMetaIntoHtml(baseIndexHtml, {
        catalog: catAfterJson.catalog,
        productQuery: 'BVL-MEN-BLT-01',
        origin: 'https://bharatvarshcrafts.com'
      });

      const escHtml = (s: string) =>
        s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

      const seoResolutionAndSsrOk =
        clientCatPayload.title === sampleCatSeo.ogTitle &&
        clientCatPayload.ogType === 'website' &&
        clientCatPayload.canonicalUrl === 'https://bharatvarshcrafts.com/?category=men' &&
        clientProdPayload.title === sampleProdSeo.ogTitle &&
        clientProdPayload.ogType === 'product' &&
        clientProdPayload.canonicalUrl === 'https://bharatvarshcrafts.com/?product=BVL-MEN-BLT-01' &&
        injectedCatHtml.includes(`<title>${escHtml(sampleCatSeo.ogTitle)}</title>`) &&
        injectedCatHtml.includes(`property="og:title" content="${escHtml(sampleCatSeo.ogTitle)}"`) &&
        injectedCatHtml.includes(`name="keywords" content="${escHtml(sampleCatSeo.keywords)}"`) &&
        injectedProdHtml.includes(`<title>${escHtml(sampleProdSeo.ogTitle)}</title>`) &&
        injectedProdHtml.includes(`property="og:title" content="${escHtml(sampleProdSeo.ogTitle)}"`) &&
        injectedProdHtml.includes(`property="og:type" content="product"`) &&
        injectedProdHtml.includes(`name="keywords" content="${escHtml(sampleProdSeo.keywords)}"`);

      // 5. Verify UI wiring across StoreManagementSettings, SeoMetadataManager, AdminWorkspace, Storefront & App
      const smSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/StoreManagementSettings.tsx'), 'utf-8');
      const seoMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SeoMetadataManager.tsx'), 'utf-8');
      const adminWsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminWorkspace.tsx'), 'utf-8');
      const storefrontSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Storefront.tsx'), 'utf-8');
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
      const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ProductDetailModal.tsx'), 'utf-8');
      const uiWiredOk =
        smSrc.includes('<SeoMetadataManager') &&
        seoMgrSrc.includes('/api/store-management/seo-metadata') &&
        adminWsSrc.includes('catalog={catalog}') &&
        storefrontSrc.includes('onSelectCategory') &&
        appSrc.includes('applyDocumentSeo(') &&
        appSrc.includes('buildSeoHeadPayload(') &&
        modalSrc.includes('aria-label="Share this product"') &&
        modalSrc.includes('navigator.share') &&
        modalSrc.includes('https://wa.me/?text=') &&
        modalSrc.includes('https://twitter.com/intent/tweet') &&
        modalSrc.includes('https://www.facebook.com/sharer/sharer.php') &&
        modalSrc.includes('https://www.linkedin.com/sharing/share-offsite/');

      if (rbacOk && saveAndCatalogOk && preservedOk && seoResolutionAndSsrOk && uiWiredOk) {
        results.push({
          test: 'Store Management SEO Metadata Manager & OpenGraph Injection',
          status: 'PASS',
          message:
            'Verified RBAC guards, per-category/product OG title/description/keywords persistence, CatalogManager SEO preservation, client head sync, SSR HTML OpenGraph/JSON-LD injection, and UI wiring.'
        });
      } else {
        results.push({
          test: 'Store Management SEO Metadata Manager & OpenGraph Injection',
          status: 'FAIL',
          message: `rbac=${rbacOk}, save=${saveAndCatalogOk}, preserved=${preservedOk}, ssr=${seoResolutionAndSsrOk}, ui=${uiWiredOk}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestCatalogRaw) {
        fs.writeFileSync(catalogFile, preTestCatalogRaw, 'utf-8');
        (db as any).catalogCache = JSON.parse(preTestCatalogRaw);
      }
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Store Management SEO Metadata Manager & OpenGraph Injection',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 48: Order & GST Invoice 1:1 Parity, Monotonic Collision-Free Numbering, Reconciliation & ERP/Patron UI Consistency
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as any;
    const base = `http://127.0.0.1:${addr.port}/api`;

    try {
      const managerJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      // 1. Place two patron orders and verify immediate 1:1 parity across checkout, Patron Portal, ERP Orders & ERP Invoices
      const placeOrder = async (email: string, name: string) => {
        const res = await fetch(`${base}/checkout/place-order`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customerName: name,
            customerEmail: email,
            customerPhone: '+91 98230 11223',
            shippingAddress: {
              street: '14 Koregaon Park',
              city: 'Pune',
              state: 'Maharashtra',
              pincode: '411001',
              country: 'India'
            },
            paymentGateway: 'RAZORPAY',
            items: [
              {
                productId: 'prod-m-belt-01',
                productName: 'The Rajputana Bridle Belt',
                sku: 'BVL-MEN-BLT-01',
                unitPrice: 4200,
                quantity: 1,
                leatherType: 'VEGETABLE_TANNED_HERITAGE'
              }
            ]
          })
        });
        return { res, json: (await res.json()) as any };
      };

      const { res: r1, json: j1 } = await placeOrder('vinita.parity@example.com', 'Vinita Lalwani');
      const { res: r2, json: j2 } = await placeOrder('vinita.parity2@example.com', 'Rohan Parity');
      const ord1 = j1?.order;
      const ord2 = j2?.order;

      const patronJwt = signSessionJwt({
        sub: ord1?.customerId || 'uid_vinita',
        email: 'vinita.parity@example.com',
        name: 'Vinita Lalwani',
        role: 'PATRON'
      });

      const [patronOvRes, erpOrdRes, erpInvRes, invHtmlRes] = await Promise.all([
        fetch(`${base}/patron/overview`, { headers: { Authorization: `Bearer ${patronJwt}` } }),
        fetch(`${base}/erp/orders`, { headers: { Authorization: `Bearer ${managerJwt}` } }),
        fetch(`${base}/erp/invoices`, { headers: { Authorization: `Bearer ${managerJwt}` } }),
        fetch(`${base}/erp/invoices/${encodeURIComponent(ord1?.invoiceNumber || '')}?format=html`, {
          headers: { Authorization: `Bearer ${patronJwt}` }
        })
      ]);

      const patronOv = (await patronOvRes.json()) as any;
      const erpOrders = (await erpOrdRes.json()) as any;
      const erpInvoices = (await erpInvRes.json()) as any;
      const invHtml = await invHtmlRes.text();

      const pOrd = patronOv?.orders?.find((o: any) => o.id === ord1?.id);
      const pInv = patronOv?.invoices?.find((i: any) => i.orderId === ord1?.id);
      const eOrd = erpOrders?.orders?.find((o: any) => o.id === ord1?.id);
      const eInv = erpInvoices?.invoices?.find((i: any) => i.orderId === ord1?.id);

      const parityOk =
        r1.status === 201 &&
        r2.status === 201 &&
        Boolean(ord1?.orderNumber) &&
        Boolean(ord1?.invoiceNumber) &&
        Boolean(ord1?.awbNumber) &&
        ord1.invoiceNumber !== ord2.invoiceNumber &&
        pOrd?.invoiceNumber === ord1.invoiceNumber &&
        pInv?.invoiceNumber === ord1.invoiceNumber &&
        pInv?.orderNumber === ord1.orderNumber &&
        pInv?.awbNumber === ord1.awbNumber &&
        eOrd?.invoiceNumber === ord1.invoiceNumber &&
        eOrd?.awbNumber === ord1.awbNumber &&
        eInv?.invoiceNumber === ord1.invoiceNumber &&
        eInv?.orderNumber === ord1.orderNumber &&
        eInv?.awbNumber === ord1.awbNumber &&
        invHtmlRes.status === 200 &&
        invHtml.includes(ord1.invoiceNumber) &&
        invHtml.includes(ord1.orderNumber);

      // 2. Monotonic numbering: delete an older order & invoice to create a count gap, place 3rd order -> must NOT collide
      const snapshot = (db as any).state;
      const midIdx = Math.floor(snapshot.orders.length / 2);
      const removedOrd = snapshot.orders.splice(midIdx, 1)[0];
      if (removedOrd) {
        snapshot.gstInvoices = snapshot.gstInvoices.filter((i: any) => i.orderId !== removedOrd.id);
      }
      const { res: r3, json: j3 } = await placeOrder('vinita.parity3@example.com', 'After Gap Patron');
      const ord3 = j3?.order;
      const existingInvSet = new Set(snapshot.gstInvoices.filter((i: any) => i.orderId !== ord3?.id).map((i: any) => i.invoiceNumber));
      const existingOrdSet = new Set(snapshot.orders.filter((o: any) => o.id !== ord3?.id).map((o: any) => o.orderNumber));
      const monotonicOk =
        r3.status === 201 &&
        Boolean(ord3?.orderNumber) &&
        Boolean(ord3?.invoiceNumber) &&
        !existingInvSet.has(ord3.invoiceNumber) &&
        !existingOrdSet.has(ord3.orderNumber);

      // 3. Reconciliation self-healing test: inject invoice drift, duplicate invoiceNumber collision, & orphan row
      snapshot.gstInvoices.push({
        id: 'inv_orphan_999',
        invoiceNumber: 'BVL/INV/26-27/9999',
        orderId: 'ord_nonexistent_999',
        customerId: 'cust_nonexistent',
        supplierGstin: '27AABCB1234F1Z8',
        invoiceDate: new Date().toISOString(),
        supplyState: 'Maharashtra (Pune Primary Hub)',
        placeOfSupply: 'Maharashtra',
        isInterState: false,
        taxableValue: 1000,
        cgstAmount: 90,
        sgstAmount: 90,
        igstAmount: 0,
        totalInvoiceAmount: 1180,
        status: 'ISSUED'
      });
      // Drift ord1's GSTInvoice to a mismatched invoiceNumber & steal ord2's invoiceNumber onto ord3 in DB state
      const driftInv1 = snapshot.gstInvoices.find((i: any) => i.orderId === ord1.id);
      if (driftInv1) driftInv1.invoiceNumber = 'BVL/INV/26-27/8888';
      const ord3InDb = snapshot.orders.find((o: any) => o.id === ord3.id);
      if (ord3InDb) ord3InDb.invoiceNumber = ord2.invoiceNumber;

      const healed = db.reconcileOrdersAndInvoices();
      const postInvNums = snapshot.gstInvoices.map((i: any) => i.invoiceNumber);
      const postOrdNums = snapshot.orders.map((o: any) => o.orderNumber);
      const orphanGone = !snapshot.gstInvoices.some((i: any) => i.id === 'inv_orphan_999');
      const allMatched = snapshot.orders.every((o: any) => {
        if (!o.invoiceNumber && !o.isGstInvoiceGenerated) return true;
        const inv = snapshot.gstInvoices.find((i: any) => i.orderId === o.id);
        return Boolean(inv && inv.invoiceNumber === o.invoiceNumber);
      });
      const uniqueInvNumsOk = new Set(postInvNums).size === postInvNums.length;
      const uniqueOrdNumsOk = new Set(postOrdNums).size === postOrdNums.length;
      const driftedFixedOk = snapshot.gstInvoices.find((i: any) => i.orderId === ord1.id)?.invoiceNumber === ord1.invoiceNumber;
      const collisionFixedOk = Boolean(ord3InDb && ord3InDb.invoiceNumber !== ord2.invoiceNumber);
      const reconcileOk =
        healed &&
        orphanGone &&
        allMatched &&
        uniqueInvNumsOk &&
        uniqueOrdNumsOk &&
        driftedFixedOk &&
        collisionFixedOk;

      // 4. Verify UI & MySQL adapter fixes
      const cartSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CartDrawer.tsx'), 'utf-8');
      const portalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PatronPortalView.tsx'), 'utf-8');
      const erpSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ERPWarehouseView.tsx'), 'utf-8');
      const mysqlSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/mysqlAdapter.ts'), 'utf-8');
      const uiAndMysqlOk =
        cartSrc.includes('GST Invoice:') &&
        cartSrc.includes('Order No.:') &&
        portalSrc.includes('Order Ref / AWB') &&
        portalSrc.includes('ord.invoiceNumber') &&
        erpSrc.includes('Order / Invoice / Date') &&
        erpSrc.includes('Order Ref &amp; AWB') &&
        erpSrc.includes('displayInvoiceNum') &&
        mysqlSrc.includes('DELETE FROM bvl_gst_invoices WHERE id NOT IN') &&
        mysqlSrc.includes('invoice_number = VALUES(invoice_number)');

      if (parityOk && monotonicOk && reconcileOk && uiAndMysqlOk) {
        results.push({
          test: 'Order & GST Invoice 1:1 Parity, Monotonic Numbering & ERP/Patron UI Consistency',
          status: 'PASS',
          message:
            'Verified 1:1 order/invoice/AWB parity across checkout, Patron Portal & ERP APIs, monotonic gap-safe numbering, automatic orphan/drift/collision reconciliation, MySQL upsert cleanup, and UI cross-reference rendering.'
        });
      } else {
        results.push({
          test: 'Order & GST Invoice 1:1 Parity, Monotonic Numbering & ERP/Patron UI Consistency',
          status: 'FAIL',
          message: `parity=${parityOk}, monotonic=${monotonicOk}, reconcile=${reconcileOk} (healed=${healed}, orphanGone=${orphanGone}, allMatched=${allMatched}, uniqInv=${uniqueInvNumsOk}, uniqOrd=${uniqueOrdNumsOk}, driftedFixed=${driftedFixedOk}, collisionFixed=${collisionFixedOk}, ord2=${ord2?.invoiceNumber}, ord3=${ord3?.invoiceNumber}), uiAndMysql=${uiAndMysqlOk}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Order & GST Invoice 1:1 Parity, Monotonic Numbering & ERP/Patron UI Consistency',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 49: Multi-Colour Product Variants, Per-Colour Stock Deduction, Concurrent Depletion, RMA & ERP Adjustment
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preTestCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as any;
    const base = `http://127.0.0.1:${addr.port}/api`;

    try {
      const managerJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      const baseCatalog = structuredClone(db.getRawCatalog());

      // 1. Duplicate variantSku across products must return HTTP 400
      const dupCatalog = structuredClone(baseCatalog);
      dupCatalog.products.push({
        id: 'prod-var-dup-test',
        category: 'men',
        productType: 'Wallets',
        name: 'Duplicate Variant SKU Check',
        sku: 'BVL-VAR-DUP-99',
        price: 3500,
        currency: 'INR',
        description: 'Duplicate variant test product',
        features: ['Test'],
        images: ['/assets/images/product_men_belt_wallet_1794461808951.jpg'],
        hsnCode: '4202',
        solutionEngine: 'EVERYDAY_CARRY',
        allowCustomization: true,
        allowBioCactus: false,
        careKitIncluded: true,
        colorVariants: [
          {
            id: 'var-dup-1',
            variantSku: 'BVL-MEN-BLT-01-COG', // already used on prod-m-belt-01
            colorName: 'Cognac Clash',
            colorHex: '#8B4513',
            puneStock: 2,
            mumbaiStock: 3,
            isDefault: true
          }
        ]
      });
      const dupVarRes = await fetch(`${base}/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerJwt}` },
        body: JSON.stringify({ catalog: dupCatalog })
      });

      // 2. Save a valid multi-colour product and verify aggregate stock rollups
      const varProd = {
        id: 'prod-var-test-01',
        category: 'men',
        productType: 'Wallets',
        name: 'The Jodhpur Two-Tone Cardholder',
        sku: 'BVL-VAR-TST-01',
        price: 2900,
        currency: 'INR',
        description: 'Two-colour variant test wallet.',
        features: ['Full-grain bridle hide'],
        images: ['/assets/images/product_men_belt_wallet_1794461808951.jpg'],
        hsnCode: '4202',
        solutionEngine: 'EVERYDAY_CARRY',
        allowCustomization: true,
        allowBioCactus: true,
        careKitIncluded: true,
        colorVariants: [
          {
            id: 'var-tst-tan',
            variantSku: 'BVL-VAR-TST-01-TAN',
            colorName: 'Jaipur Tan',
            colorHex: '#A0522D',
            imageUrl: '/assets/images/product_men_belt_wallet_1794461808951.jpg',
            puneStock: 1,
            mumbaiStock: 1,
            isDefault: true
          },
          {
            id: 'var-tst-nav',
            variantSku: 'BVL-VAR-TST-01-NAV',
            colorName: 'Indigo Navy',
            colorHex: '#1F3A52',
            imageUrl: '/assets/images/custom_debossing_monogram_1794461810572.jpg',
            puneStock: 4,
            mumbaiStock: 5,
            isDefault: false
          }
        ]
      };
      const saveCatRes = await fetch(`${base}/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerJwt}` },
        body: JSON.stringify({
          catalog: { categories: baseCatalog.categories, products: [...baseCatalog.products, varProd] }
        })
      });
      const saveCatJson = (await saveCatRes.json()) as any;
      const savedProd = saveCatJson?.catalog?.products?.find((p: any) => p.id === 'prod-var-test-01');
      const savedInv = db.getInventory().find((i) => i.productId === 'prod-var-test-01');
      const saveAggregateOk =
        dupVarRes.status === 400 &&
        saveCatRes.status === 200 &&
        savedProd?.puneStock === 5 &&
        savedProd?.mumbaiStock === 6 &&
        savedProd?.stockCount === 11 &&
        savedInv?.stockByLocation.punePrimaryHub === 5 &&
        savedInv?.stockByLocation.mumbaiWarehouse === 6 &&
        savedInv?.colorVariants?.length === 2;

      // 3. Checkout ordering 2 pcs of Jaipur Tan depletes ONLY Jaipur Tan (1 Pune + 1 Mumbai -> 0), leaving Indigo Navy (4+5=9) intact
      const placeVariantOrder = async (variantSku: string, quantity: number, email: string) => {
        const res = await fetch(`${base}/checkout/place-order`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customerName: 'Variant Patron',
            customerEmail: email,
            customerPhone: '+91 98230 99887',
            shippingAddress: {
              street: '10 MG Road',
              city: 'Pune',
              state: 'Maharashtra',
              pincode: '411001',
              country: 'India'
            },
            paymentGateway: 'RAZORPAY',
            items: [
              {
                productId: 'prod-var-test-01',
                productName: 'The Jodhpur Two-Tone Cardholder',
                sku: 'BVL-VAR-TST-01',
                variantSku,
                quantity,
                leatherType: 'VEGETABLE_TANNED_HERITAGE'
              }
            ]
          })
        });
        return { res, json: (await res.json()) as any };
      };

      const { res: ordOkRes, json: ordOkJson } = await placeVariantOrder('BVL-VAR-TST-01-TAN', 2, 'variant.patron@example.com');
      const { res: ordDepletedRes } = await placeVariantOrder('BVL-VAR-TST-01-TAN', 1, 'variant.patron@example.com');
      const { res: siblingOrdRes, json: siblingOrdJson } = await placeVariantOrder('BVL-VAR-TST-01-NAV', 1, 'variant.patron@example.com');

      const liveCatAfterOrder = db.getCatalog().products.find((p: any) => p.id === 'prod-var-test-01');
      const tanAfter = liveCatAfterOrder?.colorVariants?.find((v: any) => v.variantSku === 'BVL-VAR-TST-01-TAN');
      const navAfter = liveCatAfterOrder?.colorVariants?.find((v: any) => v.variantSku === 'BVL-VAR-TST-01-NAV');
      const orderedItem = ordOkJson?.order?.items?.[0];

      const invHtmlRes = await fetch(
        `${base}/erp/invoices/${encodeURIComponent(ordOkJson?.order?.invoiceNumber || '')}?format=html`,
        { headers: { Authorization: `Bearer ${managerJwt}` } }
      );
      const invHtml = await invHtmlRes.text();

      const checkoutVariantOk =
        ordOkRes.status === 201 &&
        orderedItem?.variantSku === 'BVL-VAR-TST-01-TAN' &&
        orderedItem?.colorName === 'Jaipur Tan' &&
        orderedItem?.colorHex === '#A0522D' &&
        ordDepletedRes.status === 409 && // Jaipur Tan out of stock
        siblingOrdRes.status === 201 && // Indigo Navy still in stock!
        siblingOrdJson?.order?.items?.[0]?.colorName === 'Indigo Navy' &&
        tanAfter?.puneStock === 0 &&
        tanAfter?.mumbaiStock === 0 &&
        tanAfter?.inStock === false &&
        navAfter?.puneStock === 3 &&
        navAfter?.mumbaiStock === 5 &&
        liveCatAfterOrder?.stockCount === 8 &&
        invHtmlRes.status === 200 &&
        invHtml.includes('Jaipur Tan') &&
        invHtml.includes('BVL-VAR-TST-01-TAN');

      // 4. ERP per-colour inventory adjustment updates only targeted variant and recalculates parent totals
      const adjRes = await fetch(`${base}/erp/inventory/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerJwt}` },
        body: JSON.stringify({
          sku: 'BVL-VAR-TST-01',
          variantSku: 'BVL-VAR-TST-01-TAN',
          location: 'punePrimaryHub',
          newQty: 5
        })
      });
      const adjJson = (await adjRes.json()) as any;
      const tanRestocked = adjJson?.inventoryItem?.colorVariants?.find(
        (v: any) => v.variantSku === 'BVL-VAR-TST-01-TAN'
      );
      const navUntouched = adjJson?.inventoryItem?.colorVariants?.find(
        (v: any) => v.variantSku === 'BVL-VAR-TST-01-NAV'
      );

      const erpAdjustOk =
        adjRes.status === 200 &&
        tanRestocked?.puneStock === 5 &&
        navUntouched?.puneStock === 3 &&
        adjJson?.inventoryItem?.stockByLocation?.punePrimaryHub === 8 &&
        adjJson?.inventoryItem?.stockByLocation?.mumbaiWarehouse === 5;

      // 5. RMA return restocks back onto the purchased variant SKU
      await erpSync.processRMA({
        orderId: siblingOrdJson.order.id,
        customerId: siblingOrdJson.order.customerId,
        reason: 'COLOR_MISMATCH',
        restockInWarehouse: true,
        restockLocation: 'punePrimaryHub',
        actorEmail: 'sunilchain@gmail.com'
      });
      const navAfterRma = db
        .getCatalog()
        .products.find((p: any) => p.id === 'prod-var-test-01')
        ?.colorVariants?.find((v: any) => v.variantSku === 'BVL-VAR-TST-01-NAV');
      const rmaRestockOk = navAfterRma?.puneStock === 4 && navAfterRma?.mumbaiStock === 5;

      // 6. Patron Wishlist exposes sanitized colorVariants (no stock quantities/locations)
      const patronJwt = signSessionJwt({
        sub: ordOkJson.order.customerId,
        email: 'variant.patron@example.com',
        name: 'Variant Patron',
        role: 'PATRON'
      });
      await fetch(`${base}/patron/wishlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({ productId: 'prod-var-test-01' })
      });
      const wlRes = await fetch(`${base}/patron/wishlist`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const wlJson = (await wlRes.json()) as any;
      const wlItem = wlJson?.wishlist?.find((w: any) => w.productId === 'prod-var-test-01');
      const wlVar = wlItem?.colorVariants?.[0];
      const wishlistPrivacyOk =
        wlRes.status === 200 &&
        wlItem?.colorVariants?.length === 2 &&
        wlVar?.colorName === 'Jaipur Tan' &&
        typeof wlVar?.inStock === 'boolean' &&
        !('puneStock' in (wlVar || {})) &&
        !('mumbaiStock' in (wlVar || {})) &&
        !('stockCount' in (wlVar || {}));

      // 7. Verify frontend component wiring across CatalogManager, Storefront, Modal, CartDrawer, PatronPortal & ERP
      const catMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CatalogManager.tsx'), 'utf-8');
      const storefrontSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Storefront.tsx'), 'utf-8');
      const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ProductDetailModal.tsx'), 'utf-8');
      const cartSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CartDrawer.tsx'), 'utf-8');
      const erpSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ERPWarehouseView.tsx'), 'utf-8');
      const portalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PatronPortalView.tsx'), 'utf-8');
      const uiOk =
        catMgrSrc.includes('Colour Variants &amp; Per-Hub Stock') &&
        catMgrSrc.includes('Add Colour') &&
        storefrontSrc.includes('Select colour') &&
        modalSrc.includes('Select Colour:') &&
        cartSrc.includes('item.colorName') &&
        erpSrc.includes('Adjust Colour') &&
        erpSrc.includes('Target Colour Variant') &&
        portalSrc.includes('it.colorName');

      if (saveAggregateOk && checkoutVariantOk && erpAdjustOk && rmaRestockOk && wishlistPrivacyOk && uiOk) {
        results.push({
          test: 'Multi-Colour Variants & Per-Colour Warehouse Stock Tracking',
          status: 'PASS',
          message:
            'Verified unique variantSku guard, aggregate Pune/Mumbai stock rollups, per-colour checkout deduction & 409 isolation, ERP variant adjustment, RMA variant restock, wishlist privacy, and UI wiring.'
        });
      } else {
        results.push({
          test: 'Multi-Colour Variants & Per-Colour Warehouse Stock Tracking',
          status: 'FAIL',
          message: `saveAggregate=${saveAggregateOk} (dup=${dupVarRes.status}), checkout=${checkoutVariantOk} (ord=${ordOkRes.status}, dep=${ordDepletedRes.status}, sib=${siblingOrdRes.status}), erpAdj=${erpAdjustOk}, rma=${rmaRestockOk}, wlPrivacy=${wishlistPrivacyOk}, ui=${uiOk}`
        });
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (preTestCatalogRaw) {
        fs.writeFileSync(catalogFile, preTestCatalogRaw, 'utf-8');
        (db as any).catalogCache = JSON.parse(preTestCatalogRaw);
      }
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Multi-Colour Variants & Per-Colour Warehouse Stock Tracking',
      status: 'FAIL',
      message: e.message
    });
  }

  // ==========================================
  // TEST 50: Priority Category Order & Admin Extra Categories
  // ==========================================
  try {
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const dbFile = path.resolve(process.cwd(), 'src/server/db.json');
    const preTestCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : '';
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : '';

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    const { apiRouter } = await import('../server/api.ts');
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as any;
    const base = `http://127.0.0.1:${addr.port}/api`;

    try {
      // 1. Storefront helper unit verification
      const priorityConstOk =
        JSON.stringify(PRIORITY_CATEGORIES) === JSON.stringify(['All Pieces', 'Men', 'Women', 'Travel']);

      const unorderedFrontendCats: any[] = [
        { id: 'zardozi', name: 'Zardozi Folios', slug: 'zardozi', productTypes: [] },
        { id: 'all', name: 'All Pieces', slug: 'all', productTypes: [] },
        { id: 'travell', name: 'Travell', slug: 'travell', productTypes: [] },
        { id: 'accessories', name: 'Accessories', slug: 'accessories', productTypes: [] },
        { id: 'women', name: 'Women', slug: 'women', productTypes: [] },
        { id: 'men', name: 'Men', slug: 'men', productTypes: [] }
      ];
      const sortedFrontendNames = sortCategoriesWithPriority(unorderedFrontendCats).map((c) => c.name);
      const frontendSortOk =
        JSON.stringify(sortedFrontendNames) ===
        JSON.stringify(['Men', 'Women', 'Travell', 'Accessories', 'Zardozi Folios']);

      // Also verify exact "Travel" spelling matches priority slot 3
      const travelExactNames = sortCategoriesWithPriority([
        { id: 'belts', name: 'Belts', slug: 'belts', productTypes: [], description: 'Belts' },
        { id: 'travel', name: 'Travel', slug: 'travel', productTypes: [], description: 'Travel' },
        { id: 'women', name: 'Women', slug: 'women', productTypes: [], description: 'Women' },
        { id: 'men', name: 'Men', slug: 'men', productTypes: [], description: 'Men' }
      ]).map((c) => c.name);
      const travelSpellingOk =
        JSON.stringify(travelExactNames) === JSON.stringify(['Men', 'Women', 'Travel', 'Belts']);

      // 2. Backend /api/store-management/catalog & GET /api/catalog preserve priority + admin extras
      const managerJwt = signSessionJwt({
        sub: 'mgr-priority-cat',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      const baseCatalog = JSON.parse(JSON.stringify(db.getRawCatalog()));
      const shuffledCategories = [
        { id: 'cat-zardozi', name: 'Zardozi Folios', slug: 'zardozi-folios', productTypes: ['Sleeves'], description: 'Custom admin category' },
        ...(baseCatalog.categories || []).slice().reverse(),
        { id: 'cat-accessories', name: 'Accessories', slug: 'accessories', productTypes: ['Keychains'], description: 'Custom accessories' }
      ];

      const saveRes = await fetch(`${base}/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerJwt}` },
        body: JSON.stringify({
          catalog: { categories: shuffledCategories, products: baseCatalog.products }
        })
      });
      const saveJson = (await saveRes.json()) as any;
      const savedOrder = (saveJson?.catalog?.categories || []).map((c: any) => c.name);

      const getRes = await fetch(`${base}/catalog`);
      const getJson = (await getRes.json()) as any;
      const getOrder = (getJson?.catalog?.categories || []).map((c: any) => c.name);

      const expectedBackendOrder = ['Men', 'Women', 'Travell', 'Accessories', 'Zardozi Folios'];
      const backendSortOk =
        saveRes.status === 200 &&
        getRes.status === 200 &&
        JSON.stringify(savedOrder) === JSON.stringify(expectedBackendOrder) &&
        JSON.stringify(getOrder) === JSON.stringify(expectedBackendOrder);

      if (priorityConstOk && frontendSortOk && travelSpellingOk && backendSortOk) {
        results.push({
          test: 'Priority Category Order & Admin Extra Categories Preservation',
          status: 'PASS',
          message:
            'Verified PRIORITY_CATEGORIES (All Pieces -> Men -> Women -> Travel/Travell) and deterministic alphabetical placement of admin-created categories in Storefront and catalog APIs.'
        });
      } else {
        results.push({
          test: 'Priority Category Order & Admin Extra Categories Preservation',
          status: 'FAIL',
          message: `priorityConstOk=${priorityConstOk}, frontendSort=${JSON.stringify(sortedFrontendNames)}, travelSpellingOk=${travelSpellingOk}, savedOrder=${JSON.stringify(savedOrder)}, getOrder=${JSON.stringify(getOrder)}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (preTestCatalogRaw) {
        fs.writeFileSync(catalogFile, preTestCatalogRaw, 'utf-8');
        (db as any).catalogCache = JSON.parse(preTestCatalogRaw);
      }
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Priority Category Order & Admin Extra Categories Preservation',
      status: 'FAIL',
      message: e.message
    });
  }

  // ==========================================
  // TEST 51: mysql2 >= 3.26.5 & nodemailer >= 10.6.5 Security Patches & NO_BACKSLASH_ESCAPES Guard
  // ==========================================
  try {
    const semverAtLeast = (ver: string, minMaj: number, minMin: number, minPatch: number): boolean => {
      const [maj, min, patch] = String(ver || '0.0.0')
        .split('.')
        .map((n: string) => parseInt(n, 10) || 0);
      if (maj !== minMaj) return maj > minMaj;
      if (min !== minMin) return min > minMin;
      return patch >= minPatch;
    };

    const pkgRaw = fs.readFileSync(path.resolve(process.cwd(), 'node_modules/mysql2/package.json'), 'utf-8');
    const pkgVersion = String(JSON.parse(pkgRaw).version || '0.0.0');
    const versionPatched = semverAtLeast(pkgVersion, 3, 26, 5);

    const nmPkgRaw = fs.readFileSync(path.resolve(process.cwd(), 'node_modules/nodemailer/package.json'), 'utf-8');
    const nmPkgVersion = String(JSON.parse(nmPkgRaw).version || '0.0.0');
    const nmVersionPatched = semverAtLeast(nmPkgVersion, 10, 6, 5);

    const lockRaw = fs.readFileSync(path.resolve(process.cwd(), 'package-lock.json'), 'utf-8');
    const lockJson = JSON.parse(lockRaw);
    const lockVersion = String(lockJson?.packages?.['node_modules/mysql2']?.version || '0.0.0');
    const lockPatched = semverAtLeast(lockVersion, 3, 26, 5);
    const nmLockVersion = String(lockJson?.packages?.['node_modules/nodemailer']?.version || '0.0.0');
    const nmLockPatched = semverAtLeast(nmLockVersion, 10, 6, 5);

    const { createRequire } = await import('module');
    const req = createRequire(import.meta.url);
    const mysql2Callback = req('mysql2');
    const { PassThrough } = await import('stream');
    const dummyStream = new PassThrough();
    const conn: any = mysql2Callback.createConnection({ stream: dummyStream, database: 'd', user: 'u' });
    conn.on('error', () => {});
    conn.serverStatus = 512; // SERVER_STATUS_NO_BACKSLASH_ESCAPES
    const formatted = conn.format('SELECT * FROM bvl_customers WHERE email = ?', ["admin' OR '1'='1"]);
    conn.destroy();

    const escapingOk = formatted === "SELECT * FROM bvl_customers WHERE email = 'admin'' OR ''1''=''1'";

    if (versionPatched && lockPatched && nmVersionPatched && nmLockPatched && escapingOk) {
      results.push({
        test: 'mysql2 >= 3.26.5 & nodemailer >= 10.6.5 Security Patches & NO_BACKSLASH_ESCAPES Guard',
        status: 'PASS',
        message: `Verified mysql2@${pkgVersion} (lockfile ${lockVersion}) and nodemailer@${nmPkgVersion} (lockfile ${nmLockVersion}) are patched and mysql2 doubles quotes cleanly under SERVER_STATUS_NO_BACKSLASH_ESCAPES.`
      });
    } else {
      results.push({
        test: 'mysql2 >= 3.26.5 & nodemailer >= 10.6.5 Security Patches & NO_BACKSLASH_ESCAPES Guard',
        status: 'FAIL',
        message: `mysql2=${pkgVersion}/${lockVersion} (${versionPatched}/${lockPatched}), nodemailer=${nmPkgVersion}/${nmLockVersion} (${nmVersionPatched}/${nmLockPatched}), escapingOk=${escapingOk}`
      });
    }
  } catch (e: any) {
    results.push({
      test: 'mysql2 >= 3.26.5 & nodemailer >= 10.6.5 Security Patches & NO_BACKSLASH_ESCAPES Guard',
      status: 'FAIL',
      message: e.message
    });
  }

  // ==========================================
  // TEST 52: Persistent Uploads Resolution Outside Hostinger hbuilds/versions/ & Dual-Directory Serving
  // ==========================================
  try {
    const os = await import('os');
    const prevUploadsDir = process.env.UPLOADS_DIR;
    const prevUploadDir = process.env.UPLOAD_DIR;
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bvl-persistent-uploads-'));
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;

    try {
      // 1. Resolution priority order
      const envOverride = resolvePersistentUploadsDir({
        cwd: '/home/u123/domains/site.com/hbuilds/versions/v99/nodejs',
        dirname: '/home/u123/domains/site.com/hbuilds/versions/v99/nodejs',
        env: { UPLOADS_DIR: `  ${tempRoot}  ` }
      });
      const hostingerUnixFromCwd = resolvePersistentUploadsDir({
        cwd: '/home/u123/domains/epic-seashell-wallaby-78.hostingersite.com/hbuilds/versions/20261130/nodejs',
        dirname: '/app/other',
        env: {}
      });
      const hostingerUnixFromDirname = resolvePersistentUploadsDir({
        cwd: '/home/u123',
        dirname: '/home/u123/domains/epic-seashell-wallaby-78.hostingersite.com/hbuilds/versions/20261130/nodejs',
        env: {}
      });
      const hostingerWin = resolvePersistentUploadsDir({
        cwd: 'C:\\domains\\bharatvarsh.com\\hbuilds\\versions\\b42\\nodejs',
        dirname: 'C:\\other',
        env: {}
      });
      const localFallback = resolvePersistentUploadsDir({
        cwd: '/tmp/local-bvl-app',
        dirname: '/tmp/local-bvl-app/src/server',
        env: {}
      });

      const resolutionOk =
        envOverride === path.resolve(tempRoot) &&
        hostingerUnixFromCwd === '/home/u123/domains/epic-seashell-wallaby-78.hostingersite.com/persistent-uploads' &&
        hostingerUnixFromDirname === '/home/u123/domains/epic-seashell-wallaby-78.hostingersite.com/persistent-uploads' &&
        hostingerWin === 'C:\\domains\\bharatvarsh.com\\persistent-uploads' &&
        localFallback === path.resolve('/tmp/local-bvl-app', 'persistent-uploads');

      // 2. Ensure subdirectories are created
      const dirs = ensurePersistentUploadDirs(tempRoot);
      const dirsCreatedOk =
        fs.existsSync(dirs.imagesDir) &&
        fs.existsSync(dirs.videosDir) &&
        fs.existsSync(dirs.knowledgeBaseDir);

      // 3. Upload KB video + product image under UPLOADS_DIR = tempRoot
      process.env.UPLOADS_DIR = tempRoot;
      const app1 = express();
      app1.use(express.json({ limit: '10mb' }));
      app1.use('/api', apiRouter);
      const srv1 = await new Promise<http.Server>((resolve) => {
        const s = app1.listen(0, '127.0.0.1', () => resolve(s));
      });
      const port1 = (srv1.address() as any).port;

      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      const mp4Bytes = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
      let kbVideoUrl = '';
      let prodImgUrl = '';
      let kbEntryId = '';
      try {
        const kbUpRes = await fetch(`http://127.0.0.1:${port1}/api/store-management/knowledge-base`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
          body: JSON.stringify({
            title: 'Redeploy Persistent Video',
            category: 'CRAFT_DECK',
            filename: 'atelier_persist_test.mp4',
            mimeType: 'video/mp4',
            dataBase64: mp4Bytes.toString('base64')
          })
        });
        const kbUpJson = (await kbUpRes.json()) as any;
        kbVideoUrl = String(kbUpJson?.entry?.videoUrl || '');
        kbEntryId = String(kbUpJson?.entry?.id || '');

        const pngBytes = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWScAAAAASUVORK5CYII=',
          'base64'
        );
        const imgUpRes = await fetch(`http://127.0.0.1:${port1}/api/store-management/upload-media`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
          body: JSON.stringify({
            filename: 'persist_shot.png',
            mimeType: 'image/png',
            dataBase64: pngBytes.toString('base64')
          })
        });
        const imgUpJson = (await imgUpRes.json()) as any;
        prodImgUrl = String(imgUpJson?.url || '');
      } finally {
        await new Promise<void>((resolve) => srv1.close(() => resolve()));
      }

      const kbBasename = path.basename(kbVideoUrl);
      const imgBasename = path.basename(prodImgUrl);
      const storedOutsideBuildOk =
        kbVideoUrl.startsWith('/assets/knowledge-base/') &&
        prodImgUrl.startsWith('/assets/images/') &&
        fs.existsSync(path.join(dirs.knowledgeBaseDir, kbBasename)) &&
        fs.existsSync(path.join(dirs.imagesDir, imgBasename)) &&
        !fs.existsSync(path.resolve(process.cwd(), 'public', 'assets', 'knowledge-base', kbBasename)) &&
        !fs.existsSync(path.resolve(process.cwd(), 'public', 'assets', 'images', imgBasename));

      // 4. Simulate fresh Hostinger release build pointing to same PERSISTENT_UPLOADS_DIR + dual-directory fallback to public/assets
      const simulatedNewReleaseDir = path.join(tempRoot, 'hbuilds', 'versions', 'build_2', 'nodejs');
      fs.mkdirSync(path.join(simulatedNewReleaseDir, 'dist', 'assets', 'knowledge-base'), { recursive: true });
      const app2 = express();
      app2.use('/assets/images', express.static(dirs.imagesDir, { maxAge: '7d' }));
      app2.use('/assets/images', express.static(path.resolve(process.cwd(), 'public', 'assets', 'images')));
      app2.use('/assets/videos', express.static(dirs.videosDir, { maxAge: '7d' }));
      app2.use(
        '/assets/knowledge-base',
        express.static(dirs.knowledgeBaseDir),
        express.static(path.join(simulatedNewReleaseDir, 'dist', 'assets', 'knowledge-base')),
        express.static(path.resolve(process.cwd(), 'public', 'assets', 'knowledge-base'))
      );

      const srv2 = await new Promise<http.Server>((resolve) => {
        const s = app2.listen(0, '127.0.0.1', () => resolve(s));
      });
      const port2 = (srv2.address() as any).port;
      let dualServingOk = false;
      try {
        const persistedVidRes = await fetch(`http://127.0.0.1:${port2}${kbVideoUrl}`);
        const persistedImgRes = await fetch(`http://127.0.0.1:${port2}${prodImgUrl}`);
        const seedImgRes = await fetch(
          `http://127.0.0.1:${port2}/assets/images/hero_leathercraft_workshop_1794461808596.jpg`
        );
        dualServingOk =
          persistedVidRes.status === 200 &&
          persistedImgRes.status === 200 &&
          seedImgRes.status === 200;
      } finally {
        await new Promise<void>((resolve) => srv2.close(() => resolve()));
      }

      if (kbEntryId) {
        await db.runAtomicMutation(() => db.deleteKnowledgeBaseEntry(kbEntryId, 'sunilchain@gmail.com'));
      }

      if (resolutionOk && dirsCreatedOk && storedOutsideBuildOk && dualServingOk) {
        results.push({
          test: 'Persistent Uploads Outside Hostinger hbuilds/versions/ & Dual-Directory Serving',
          status: 'PASS',
          message:
            'Verified resolvePersistentUploadsDir() priority (UPLOADS_DIR -> above hbuilds/versions -> fallback), direct persistent writes, and post-redeploy serving + seed asset fallback.'
        });
      } else {
        results.push({
          test: 'Persistent Uploads Outside Hostinger hbuilds/versions/ & Dual-Directory Serving',
          status: 'FAIL',
          message: `resolutionOk=${resolutionOk}, dirsCreatedOk=${dirsCreatedOk}, storedOutsideBuildOk=${storedOutsideBuildOk}, dualServingOk=${dualServingOk}`
        });
      }
    } finally {
      if (prevUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = prevUploadsDir;
      if (prevUploadDir === undefined) delete process.env.UPLOAD_DIR;
      else process.env.UPLOAD_DIR = prevUploadDir;
      fs.rmSync(tempRoot, { recursive: true, force: true });
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Persistent Uploads Outside Hostinger hbuilds/versions/ & Dual-Directory Serving',
      status: 'FAIL',
      message: e.message
    });
  }

  // ==========================================
  // TEST 53: Granular Promo Code Targeting (All 5 Scopes, Guardrails, Per-Line GST & Usage Limits)
  // ==========================================
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preTestDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preTestCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;

    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as any).port;
      const base = `http://127.0.0.1:${port}/api`;
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      const checkoutBase = {
        customerName: 'Targeted Promo Patron',
        customerEmail: 'targeted.promo@example.com',
        customerPhone: '+91 98201 77889',
        shippingAddress: {
          street: '42 Boat Club Road',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          country: 'India'
        }
      };

      // Configure 5 targeting promo modes + guardrails via Admin Store Management API
      const rulesRes = await fetch(`${base}/store-management/operational-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          gstRatePercent: 18,
          promoCodes: [
            // Legacy global promo (backwards-compat check)
            { code: 'HEIRLOOM10', discountPercent: 10, active: true, description: 'Global 10%' },
            // Mode 1: All Storefront (PERCENTAGE with maxDiscountInr & minOrderAmountInr)
            {
              code: 'GLOBALCAP',
              discountType: 'PERCENTAGE',
              discountValue: 20,
              targetScope: 'ALL_STOREFRONT',
              minOrderAmountInr: 5000,
              maxDiscountInr: 1500,
              isActive: true
            },
            // Mode 2: Selected Multiple Products (FLAT_INR ₹1,000 off eligible subtotal)
            {
              code: 'DUO1000',
              discountType: 'FLAT_INR',
              discountValue: 1000,
              targetScope: 'SELECTED_PRODUCTS',
              targetProductIds: ['prod-m-belt-01', 'prod-m-wal-01'],
              isActive: true
            },
            // Mode 3: Single Specific Product (25% off Belt only)
            {
              code: 'BELT25',
              discountType: 'PERCENTAGE',
              discountValue: 25,
              targetScope: 'SELECTED_PRODUCTS',
              targetProductIds: ['prod-m-belt-01'],
              isActive: true
            },
            // Mode 4: Specific Colour Across All Products (20% off Cognac Tan only)
            {
              code: 'COGNAC20',
              discountType: 'PERCENTAGE',
              discountValue: 20,
              targetScope: 'SPECIFIC_COLOR_ALL',
              targetColorNames: ['Cognac Tan'],
              isActive: true
            },
            // Mode 5: Specific Product + Colour Variant (10% off Briefcase Cognac Tan only, max 1 usage)
            {
              code: 'BRFCOG10',
              discountType: 'PERCENTAGE',
              discountValue: 10,
              targetScope: 'SPECIFIC_PRODUCT_COLOR',
              targetProductVariants: [
                {
                  productId: 'prod-t-brf-01',
                  variantSku: 'BVL-TRV-BRF-01-COG',
                  colorName: 'Cognac Tan'
                }
              ],
              usageLimit: 1,
              isActive: true
            },
            // Expired promo
            {
              code: 'EXPIRED99',
              discountType: 'PERCENTAGE',
              discountValue: 15,
              targetScope: 'ALL_STOREFRONT',
              validUntil: '2020-01-01',
              isActive: true
            }
          ]
        })
      });

      // Mixed cart A: Cognac Tan Belt (4200) + Chestnut Brown Wallet (3800) => Subtotal 8000
      const mixedCartA = [
        {
          productId: 'prod-m-belt-01',
          sku: 'BVL-MEN-BLT-01',
          variantSku: 'BVL-MEN-BLT-01-COG',
          colorName: 'Cognac Tan',
          quantity: 1
        },
        {
          productId: 'prod-m-wal-01',
          sku: 'BVL-MEN-WAL-01',
          variantSku: 'BVL-MEN-WAL-01-CHS',
          colorName: 'Chestnut Brown',
          quantity: 1
        }
      ];

      // 1. Mode 1 cap & minOrderAmountInr check
      const belowMinRes = await fetch(`${base}/checkout/validate-promo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'GLOBALCAP',
          items: [mixedCartA[0]] // 4200 < 5000 min
        })
      });
      const globalCapRes = await fetch(`${base}/checkout/validate-promo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'GLOBALCAP',
          items: mixedCartA // 20% of 8000 = 1600, capped at 1500
        })
      });
      const globalCapJson = (await globalCapRes.json()) as any;
      const mode1Ok =
        rulesRes.status === 200 &&
        belowMinRes.status === 400 &&
        globalCapRes.status === 200 &&
        globalCapJson.discountAmount === 1500;

      // 2. Mode 2: SELECTED_PRODUCTS (2 products, FLAT_INR 1000) vs cart missing both products
      const nonQualifyingCart = [
        {
          productId: 'prod-t-brf-01',
          sku: 'BVL-TRV-BRF-01',
          variantSku: 'BVL-TRV-BRF-01-OBS',
          colorName: 'Obsidian Black',
          quantity: 1
        }
      ];
      const duoFailRes = await fetch(`${base}/checkout/validate-promo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'DUO1000', items: nonQualifyingCart })
      });
      const duoOkRes = await fetch(`${base}/checkout/validate-promo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'DUO1000', items: mixedCartA })
      });
      const duoOkJson = (await duoOkRes.json()) as any;
      const mode2Ok =
        duoFailRes.status === 400 &&
        duoOkRes.status === 200 &&
        duoOkJson.discountAmount === 1000 &&
        duoOkJson.eligibleSubtotal === 8000;

      // 3. Mode 3: Single Product (BELT25 -> 25% of 4200 = 1050; wallet stays un-discounted for GST!)
      // Belt taxable = 4200 - 1050 = 3150 -> 18% = 567
      // Wallet taxable = 3800 - 0 = 3800 -> 18% = 684
      // Total tax = 567 + 684 = 1251; Total = (8000 - 1050) + 1251 = 8201
      const beltOrderRes = await fetch(`${base}/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...checkoutBase, items: mixedCartA, discountCode: 'BELT25' })
      });
      const beltOrderJson = (await beltOrderRes.json()) as any;
      const mode3Ok =
        beltOrderRes.status === 201 &&
        beltOrderJson?.order?.discountAmount === 1050 &&
        beltOrderJson?.order?.taxAmount === 1251 &&
        beltOrderJson?.order?.totalAmount === 8201;

      // 4. Mode 4: SPECIFIC_COLOR_ALL ("Cognac Tan")
      // Mixed cart B: Belt in Espresso Obsidian (4200, NOT Cognac) + Belt in Cognac Tan (4200, Cognac) + Briefcase Cognac Tan (28900, Cognac)
      const mixedCartB = [
        {
          productId: 'prod-m-belt-01',
          sku: 'BVL-MEN-BLT-01',
          variantSku: 'BVL-MEN-BLT-01-OBS',
          colorName: 'Espresso Obsidian',
          quantity: 1
        },
        {
          productId: 'prod-m-belt-01',
          sku: 'BVL-MEN-BLT-01',
          variantSku: 'BVL-MEN-BLT-01-COG',
          colorName: 'Cognac Tan',
          quantity: 1
        },
        {
          productId: 'prod-t-brf-01',
          sku: 'BVL-TRV-BRF-01',
          variantSku: 'BVL-TRV-BRF-01-COG',
          colorName: 'Cognac Tan',
          quantity: 1
        }
      ];
      // Eligible = 4200 + 28900 = 33100; 20% = 6620
      const cognacValRes = await fetch(`${base}/checkout/validate-promo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'COGNAC20', items: mixedCartB })
      });
      const cognacValJson = (await cognacValRes.json()) as any;
      const cognacExclRes = await fetch(`${base}/checkout/validate-promo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'COGNAC20', items: [mixedCartB[0]] })
      });
      const mode4Ok =
        cognacExclRes.status === 400 &&
        cognacValRes.status === 200 &&
        cognacValJson.eligibleSubtotal === 33100 &&
        cognacValJson.discountAmount === 6620 &&
        Array.isArray(cognacValJson.matchedLineIndices) &&
        cognacValJson.matchedLineIndices.join(',') === '1,2';

      // 5. Mode 5: SPECIFIC_PRODUCT_COLOR (Briefcase + Cognac Tan ONLY) + Atomic Usage Limit (1)
      // Must reject Cognac Tan Belt (same colour, wrong product) & Obsidian Briefcase (same product, wrong colour)
      const wrongProdOrColorRes = await fetch(`${base}/checkout/validate-promo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'BRFCOG10',
          items: [mixedCartA[0], nonQualifyingCart[0]]
        })
      });
      // First order with mixedCartB: matches ONLY index 2 (Briefcase Cognac Tan = 28900 -> 10% = 2890)
      const brfOrder1Res = await fetch(`${base}/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...checkoutBase, items: mixedCartB, discountCode: 'BRFCOG10' })
      });
      const brfOrder1Json = (await brfOrder1Res.json()) as any;
      // Second attempt must fail because usageLimit === 1 is now exhausted
      const brfOrder2Res = await fetch(`${base}/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...checkoutBase, items: [mixedCartB[2]], discountCode: 'BRFCOG10' })
      });
      const expiredRes = await fetch(`${base}/checkout/validate-promo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'EXPIRED99', items: mixedCartA })
      });

      const mode5AndLimitsOk =
        wrongProdOrColorRes.status === 400 &&
        brfOrder1Res.status === 201 &&
        brfOrder1Json?.order?.discountAmount === 2890 &&
        brfOrder2Res.status === 400 &&
        expiredRes.status === 400;

      // 6. Legacy normalization + UI wiring checks
      const normalizedLegacy = normalizePromoCode({ code: 'old15', discountPercent: 15, active: true });
      const engineLegacyEval = evaluatePromoForCart(normalizedLegacy, [
        { productId: 'prod-m-belt-01', unitPrice: 4000, quantity: 1 }
      ]);
      const storeSettingsSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/StoreManagementSettings.tsx'),
        'utf-8'
      );
      const cartDrawerSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/CartDrawer.tsx'),
        'utf-8'
      );
      const uiWiredOk =
        normalizedLegacy.targetScope === 'ALL_STOREFRONT' &&
        normalizedLegacy.discountType === 'PERCENTAGE' &&
        engineLegacyEval.discountAmount === 600 &&
        storeSettingsSrc.includes('ALL_STOREFRONT') &&
        storeSettingsSrc.includes('SELECTED_PRODUCTS') &&
        storeSettingsSrc.includes('SINGLE_PRODUCT') &&
        storeSettingsSrc.includes('SPECIFIC_COLOR_ALL') &&
        storeSettingsSrc.includes('SPECIFIC_PRODUCT_COLOR') &&
        cartDrawerSrc.includes('evaluatePromoForCart') &&
        cartDrawerSrc.includes('matchedLineIndices');

      if (mode1Ok && mode2Ok && mode3Ok && mode4Ok && mode5AndLimitsOk && uiWiredOk) {
        results.push({
          test: 'Granular Promo Code Targeting (All 5 Scopes, Per-Line GST & Usage Limits)',
          status: 'PASS',
          message:
            'Verified all 5 targeting modes (All Storefront, Multi-Product, Single Product, Specific Colour All, Product+Colour Variant), FLAT_INR & max cap, per-line GST calculation, expired/min-order/usageLimit atomic guards, and Admin/Cart UI wiring.'
        });
      } else {
        results.push({
          test: 'Granular Promo Code Targeting (All 5 Scopes, Per-Line GST & Usage Limits)',
          status: 'FAIL',
          message: `mode1=${mode1Ok}, mode2=${mode2Ok}, mode3=${mode3Ok} (tax=${beltOrderJson?.order?.taxAmount}), mode4=${mode4Ok}, mode5=${mode5AndLimitsOk}, ui=${uiWiredOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (preTestDbRaw) {
        fs.writeFileSync(dbFile, preTestDbRaw, 'utf-8');
        (db as any).state = JSON.parse(preTestDbRaw);
      }
      if (preTestCatalogRaw) {
        fs.writeFileSync(catalogFile, preTestCatalogRaw, 'utf-8');
        (db as any).catalogCache = JSON.parse(preTestCatalogRaw);
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Granular Promo Code Targeting (All 5 Scopes, Per-Line GST & Usage Limits)',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 54: Hostinger Performance Optimizations (Production JSX Runtime, Lazy Firebase/Views, Responsive WebP, Public ETag Caching)
  try {
    const viteCfgSrc = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf-8');
    const appTsxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
    const indexHtmlSrc = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
    const serverTsSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf-8');
    const storefrontSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Storefront.tsx'), 'utf-8');

    const viteProdGuardOk =
      viteCfgSrc.includes("command === 'build'") &&
      viteCfgSrc.includes("process.env.NODE_ENV = 'production'") &&
      viteCfgSrc.includes("'firebase'") &&
      viteCfgSrc.includes("'OurStoryView'") &&
      viteCfgSrc.includes("'KnowledgeBaseView'");

    const lazyAppOk =
      !/^import\s+[^;]*['"]\.\/lib\/firebase(\.ts)?['"]/m.test(appTsxSrc) &&
      appTsxSrc.includes("import('./lib/firebase.ts')") &&
      appTsxSrc.includes("import('./components/OurStoryView.tsx')") &&
      appTsxSrc.includes("import('./components/KnowledgeBaseView.tsx')") &&
      appTsxSrc.includes("import('./components/LegalPoliciesModal.tsx')") &&
      appTsxSrc.includes("import('./components/IdleSessionWarningModal.tsx')");

    const responsiveImgStems = [
      'hero_leathercraft_workshop_1794461808596',
      'product_men_belt_wallet_1794461808951',
      'product_travel_backpack_folio_1794461810700',
      'product_women_purse_bag_1794461810441',
      'custom_debossing_monogram_1794461810572'
    ];
    const responsiveAssetsOk = responsiveImgStems.every(
      (stem) =>
        fs.existsSync(path.resolve(process.cwd(), 'public/assets/images', `${stem}-480w.webp`)) &&
        fs.existsSync(path.resolve(process.cwd(), 'public/assets/images', `${stem}-768w.webp`))
    );
    const aistudioFiles = fs.readdirSync(path.resolve(process.cwd(), 'public/assets/aistudio'));
    const noStrayScreenshots = !aistudioFiles.some((f) => /^image_[a-f0-9]+\.png$/i.test(f));
    const htmlAndStorefrontResponsiveOk =
      indexHtmlSrc.includes('imagesrcset=') &&
      indexHtmlSrc.includes('imagesizes=') &&
      !indexHtmlSrc.includes('recaptcha/enterprise.js') &&
      storefrontSrc.includes('resolveResponsiveWebpSrcSet') &&
      storefrontSrc.includes('-480w.webp');

    const serverProdCachingOk =
      serverTsSrc.includes("app.set('env', 'production')") &&
      serverTsSrc.includes('readProductionIndexHtml') &&
      serverTsSrc.includes("req.headers['if-none-match'] === etag");

    // Verify dist/ build artifacts when dist/assets exists: zero jsx-dev-runtime and zero jsxDEV calls
    let distProdOk = true;
    const distAssetsDir = path.resolve(process.cwd(), 'dist/assets');
    if (fs.existsSync(distAssetsDir)) {
      const distFiles = fs.readdirSync(distAssetsDir);
      const hasJsxDevChunk = distFiles.some((f) => f.includes('jsx-dev-runtime'));
      const mainJs = distFiles.find((f) => /^index-[A-Za-z0-9_-]+\.js$/.test(f));
      const mainJsContent = mainJs ? fs.readFileSync(path.join(distAssetsDir, mainJs), 'utf-8') : '';
      distProdOk = !hasJsxDevChunk && !mainJsContent.includes('jsxDEV');
    }

    // Verify live HTTP ETag + Cache-Control + 304 Not Modified on public storefront endpoints
    const perfApp = express();
    perfApp.use('/api', apiRouter);
    const perfServer = await new Promise<http.Server>((resolve) => {
      const s = perfApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = (perfServer.address() as any).port;
      const cat1 = await fetch(`http://127.0.0.1:${port}/api/catalog`);
      const catEtag = cat1.headers.get('etag') || '';
      const catCc = cat1.headers.get('cache-control') || '';
      const cat2 = await fetch(`http://127.0.0.1:${port}/api/catalog`, {
        headers: { 'If-None-Match': catEtag }
      });

      const cfg1 = await fetch(`http://127.0.0.1:${port}/api/storefront/config`);
      const cfgEtag = cfg1.headers.get('etag') || '';
      const cfgCc = cfg1.headers.get('cache-control') || '';
      const cfg2 = await fetch(`http://127.0.0.1:${port}/api/storefront/config`, {
        headers: { 'If-None-Match': cfgEtag }
      });

      const apiCachingOk =
        cat1.status === 200 &&
        catEtag.startsWith('W/"') &&
        catCc.includes('public') &&
        catCc.includes('max-age=30') &&
        cat2.status === 304 &&
        cfg1.status === 200 &&
        cfgEtag.startsWith('W/"') &&
        cfgCc.includes('public') &&
        cfgCc.includes('max-age=60') &&
        cfg2.status === 304;

      if (
        viteProdGuardOk &&
        lazyAppOk &&
        responsiveAssetsOk &&
        noStrayScreenshots &&
        htmlAndStorefrontResponsiveOk &&
        serverProdCachingOk &&
        distProdOk &&
        apiCachingOk
      ) {
        results.push({
          test: 'Hostinger Performance Optimizations (Production Runtime, Lazy Firebase/Views, Responsive WebP & ETag Caching)',
          status: 'PASS',
          message:
            'Verified production JSX runtime guard (zero jsxDEV), lazy Firebase & secondary views, deferred reCAPTCHA, 10 responsive WebP widths, unused screenshot cleanup, in-memory HTML template caching, and 304 ETag caching on /api/catalog & /api/storefront/config.'
        });
      } else {
        results.push({
          test: 'Hostinger Performance Optimizations (Production Runtime, Lazy Firebase/Views, Responsive WebP & ETag Caching)',
          status: 'FAIL',
          message: `viteProd=${viteProdGuardOk}, lazyApp=${lazyAppOk}, responsiveAssets=${responsiveAssetsOk}, cleanAistudio=${noStrayScreenshots}, htmlStorefront=${htmlAndStorefrontResponsiveOk}, serverCache=${serverProdCachingOk}, distProd=${distProdOk}, apiCache=${apiCachingOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => perfServer.close(() => resolve()));
    }
  } catch (e: any) {
    results.push({
      test: 'Hostinger Performance Optimizations (Production Runtime, Lazy Firebase/Views, Responsive WebP & ETag Caching)',
      status: 'FAIL',
      message: e.message
    });
  }

  // LOYALTY PROGRAMME E2E TEST: 5% ex-GST, 10-day post-delivery return window, 1 pt = ₹1, 1-year expiry, FIFO & auth-protected checkout
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preSnapshot = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preStateClone = structuredClone(db.getFullStateSnapshot());

    const loyaltyApp = express();
    loyaltyApp.use(express.json());
    loyaltyApp.use('/api', apiRouter);
    const loyaltyServer = await new Promise<import('http').Server>((resolve) => {
      const s = loyaltyApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (loyaltyServer.address() as any).port;

    try {
      const patronEmail = `loyalty.patron.${Date.now()}@example.com`;
      const { customer: patron } = db.findOrCreateCustomer({
        email: patronEmail,
        phone: '+91 98220 11223',
        fullName: 'Aarav Kulkarni'
      });

      const initialSummary = db.getPatronLoyaltySummary(patron.id);
      const signupOk = initialSummary.availablePoints === 100 && initialSummary.transactions.some(t => t.type === 'SIGNUP_BONUS');

      // 1. Place order for ₹10,000 ex-GST + ₹1,800 GST (no loyalty redeemed) -> expects 500 pts (5% of ₹10,000, NOT ₹11,800)
      const day0Ms = Date.now();
      const deliveredOrder = await db.createOrderAsync({
        customerId: patron.id,
        customerName: patron.fullName,
        customerEmail: patron.email,
        customerPhone: patron.phone,
        status: 'DELIVERED',
        deliveredAt: new Date(day0Ms).toISOString(),
        currency: 'INR',
        subtotal: 10000,
        discountAmount: 0,
        taxAmount: 1800,
        shippingFee: 0,
        totalAmount: 11800,
        paymentGateway: 'RAZORPAY',
        paymentId: 'pay_loy_01',
        paymentStatus: 'PAID',
        items: [],
        shippingAddress: {
          id: 'addr_loy_1',
          customerId: patron.id,
          recipientName: patron.fullName,
          phone: patron.phone,
          street: '14 Koregaon Park',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        },
        billingAddress: {
          id: 'addr_loy_1',
          customerId: patron.id,
          recipientName: patron.fullName,
          phone: patron.phone,
          street: '14 Koregaon Park',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          country: 'India',
          isDefault: true,
          addressType: 'BILLING'
        }
      }, { skipStockDeduction: true });

      // Day 9: still inside 10-day return window -> must stay PENDING (available still 100, pending 500)
      const day9Ms = day0Ms + 9 * 24 * 60 * 60 * 1000;
      const summaryDay9 = db.getPatronLoyaltySummary(patron.id, day9Ms);
      const pendingBefore10DaysOk =
        deliveredOrder.loyaltyPointsEarned === 500 &&
        summaryDay9.availablePoints === 100 &&
        summaryDay9.pendingPoints === 500;

      // Day 11: 10-day return period expired -> must credit 500 pts automatically (available = 600, pending = 0)
      const day11Ms = day0Ms + 11 * 24 * 60 * 60 * 1000;
      const summaryDay11 = db.getPatronLoyaltySummary(patron.id, day11Ms);
      const creditedAfter10DaysOk =
        summaryDay11.availablePoints === 600 &&
        summaryDay11.pendingPoints === 0 &&
        summaryDay11.transactions.some(t => t.type === 'EARN' && t.orderId === deliveredOrder.id && t.points === 500);

      // Security check: unauthenticated checkout trying to redeem patron's points must be rejected (401)
      const firstCatalogProduct = db.getCatalog().products[0];
      const unauthRedeemRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: patron.fullName,
          customerEmail: patron.email,
          customerPhone: patron.phone,
          items: [{ productId: firstCatalogProduct.id, sku: firstCatalogProduct.sku, productName: firstCatalogProduct.name, quantity: 1 }],
          useLoyaltyPoints: true,
          loyaltyPointsToRedeem: 200,
          shippingAddress: {
            street: '14 Koregaon Park',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          }
        })
      });
      const unauthBlockedOk = unauthRedeemRes.status === 401;

      // Security check: another signed-in patron trying to spoof checkout email must be rejected (403)
      const otherToken = signSessionJwt({
        sub: 'other_patron_uid',
        email: 'other.patron@example.com',
        name: 'Other Patron',
        role: 'PATRON'
      });
      const mismatchRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherToken}` },
        body: JSON.stringify({
          customerName: patron.fullName,
          customerEmail: patron.email,
          customerPhone: patron.phone,
          items: [{ productId: firstCatalogProduct.id, sku: firstCatalogProduct.sku, productName: firstCatalogProduct.name, quantity: 1 }],
          useLoyaltyPoints: true,
          loyaltyPointsToRedeem: 200,
          shippingAddress: {
            street: '14 Koregaon Park',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          }
        })
      });
      const mismatchBlockedOk = mismatchRes.status === 403;

      // FIFO redemption: redeem 150 pts -> consumes 100 pts from earlier SIGNUP_BONUS lot + 50 pts from EARN lot (leaving 450)
      db.redeemLoyaltyPointsInMemory(patron.id, 150, 'ord_redeem_fifo', 'BVL-FIFO-01', day11Ms);
      const summaryAfterRedeem = db.getPatronLoyaltySummary(patron.id, day11Ms);
      const signupLotAfter = summaryAfterRedeem.transactions.find(t => t.type === 'SIGNUP_BONUS');
      const earnLotAfter = summaryAfterRedeem.transactions.find(t => t.type === 'EARN' && t.orderId === deliveredOrder.id);
      const fifoOk =
        summaryAfterRedeem.availablePoints === 450 &&
        signupLotAfter?.remainingPoints === 0 &&
        earnLotAfter?.remainingPoints === 450;

      // Return/Cancel restoration: order with 50 redeemed pts gets CANCELLED -> restores 50 pts & voids pending earn
      const cancelOrder = await db.createOrderAsync({
        customerId: patron.id,
        customerName: patron.fullName,
        customerEmail: patron.email,
        customerPhone: patron.phone,
        status: 'PROCESSING',
        currency: 'INR',
        subtotal: 4000,
        discountAmount: 0,
        loyaltyPointsRedeemed: 50,
        loyaltyDiscountAmount: 50,
        taxAmount: 711,
        shippingFee: 0,
        totalAmount: 4661,
        paymentGateway: 'RAZORPAY',
        paymentId: 'pay_loy_cancel',
        paymentStatus: 'PAID',
        items: [],
        shippingAddress: deliveredOrder.shippingAddress,
        billingAddress: deliveredOrder.billingAddress
      }, { skipStockDeduction: true });
      const balAfterCancelOrder = db.getPatronLoyaltySummary(patron.id, day11Ms).availablePoints; // 400
      db.updateOrderStatus(cancelOrder.id, 'CANCELLED', 'sunilchain@gmail.com');
      const balAfterCancelled = db.getPatronLoyaltySummary(patron.id, day11Ms).availablePoints; // 450
      const cancelRestoreOk =
        balAfterCancelOrder === 400 &&
        balAfterCancelled === 450 &&
        cancelOrder.loyaltyCreditStatus === 'VOIDED';

      // 1-Year (365-day) expiry: fast-forward 380 days from day11 -> all unused points expire to 0 with EXPIRE ledger entries
      const after1YearMs = day11Ms + 380 * 24 * 60 * 60 * 1000;
      const summaryAfterExpiry = db.getPatronLoyaltySummary(patron.id, after1YearMs);
      const expiryOk =
        summaryAfterExpiry.availablePoints === 0 &&
        summaryAfterExpiry.lifetimeExpired >= 450 &&
        summaryAfterExpiry.transactions.some(t => t.type === 'EXPIRE');

      if (
        signupOk &&
        pendingBefore10DaysOk &&
        creditedAfter10DaysOk &&
        unauthBlockedOk &&
        mismatchBlockedOk &&
        fifoOk &&
        cancelRestoreOk &&
        expiryOk
      ) {
        results.push({
          test: 'Patron Loyalty Programme (5% Ex-GST, 10-Day Return Window, 1 pt = ₹1, 1-Year FIFO Expiry & Checkout Auth)',
          status: 'PASS',
          message:
            'Verified 5% ex-GST earn math, 10-day post-delivery unlock, cancel/return void & point restoration, FIFO lot redemption, 365-day auto-expiry, and 401/403 checkout ownership enforcement.'
        });
      } else {
        results.push({
          test: 'Patron Loyalty Programme (5% Ex-GST, 10-Day Return Window, 1 pt = ₹1, 1-Year FIFO Expiry & Checkout Auth)',
          status: 'FAIL',
          message: `signup=${signupOk}, pending9d=${pendingBefore10DaysOk}, credited11d=${creditedAfter10DaysOk}, unauth401=${unauthBlockedOk}, mismatch403=${mismatchBlockedOk}, fifo=${fifoOk}, cancelRestore=${cancelRestoreOk}, expiry=${expiryOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => loyaltyServer.close(() => resolve()));
      (db as any).state = preStateClone;
      if (preSnapshot !== null) {
        fs.writeFileSync(dbFile, preSnapshot, 'utf-8');
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Patron Loyalty Programme (5% Ex-GST, 10-Day Return Window, 1 pt = ₹1, 1-Year FIFO Expiry & Checkout Auth)',
      status: 'FAIL',
      message: e.message
    });
  }

  // PER-COLOUR 4-IMAGE + 1-VIDEO & COLOUR-SWITCHING FIXES TEST
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preDbSnapshot = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preCatalogSnapshot = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;
    const preStateClone = structuredClone(db.getFullStateSnapshot());
    const preCatalogClone = structuredClone(db.getRawCatalog());

    try {
      const testCatName = preCatalogClone.categories[0]?.name || 'Men';
      const testProdId = `prod_color_media_${Date.now()}`;
      const testSku = `BVL-CLRM-${Date.now().toString().slice(-4)}`;

      const updatedCatalog = structuredClone(preCatalogClone);
      updatedCatalog.products.push({
        id: testProdId,
        sku: testSku,
        name: 'Test Artisan Colour Gallery Satchel',
        category: testCatName,
        productType: 'Leather Satchel',
        hsnCode: '4202',
        description: 'Automated verification product for per-colour 4 images + 1 video.',
        price: 7999,
        image: '/assets/images/product_men_belt_wallet_1794461808951.webp',
        images: ['/assets/images/product_men_belt_wallet_1794461808951.webp'],
        videoUrl: '/uploads/parent-fallback.mp4',
        allowCustomization: true,
        allowBioCactus: true,
        careKitIncluded: true,
        colorVariants: [
          {
            id: `${testProdId}_cog`,
            variantSku: `${testSku}-COG`,
            colorName: 'Cognac Tan',
            colorHex: '#8B4513',
            puneStock: 5,
            mumbaiStock: 2,
            // Provide 6 entries (with a duplicate) to confirm deduplication & 4-image cap
            images: [
              '/assets/images/cognac_1.webp',
              '/assets/images/cognac_2.webp',
              '/assets/images/cognac_2.webp',
              '/assets/images/cognac_3.webp',
              '/assets/images/cognac_4.webp',
              '/assets/images/cognac_5_overflow.webp'
            ],
            videoUrl: '/uploads/cognac_showcase.mp4',
            isDefault: true
          },
          {
            id: `${testProdId}_blk`,
            variantSku: `${testSku}-BLK`,
            colorName: 'Obsidian Black',
            colorHex: '#1C1917',
            puneStock: 4,
            mumbaiStock: 1,
            // Legacy shape: imageUrl only, no images array, no videoUrl
            imageUrl: '/assets/images/obsidian_legacy_1.webp',
            isDefault: false
          }
        ]
      });

      const savedOk = db.saveCatalog(updatedCatalog, 'sunilchain@gmail.com');
      const liveCatalog = db.getCatalog();
      const loadedProd = liveCatalog.products.find((p: any) => p.id === testProdId);
      const cogVariant = loadedProd?.colorVariants?.find((v: any) => v.colorName === 'Cognac Tan');
      const blkVariant = loadedProd?.colorVariants?.find((v: any) => v.colorName === 'Obsidian Black');

      const fourImgAndVideoOk =
        savedOk &&
        !!cogVariant &&
        Array.isArray(cogVariant.images) &&
        cogVariant.images.length === 4 &&
        cogVariant.images[0] === '/assets/images/cognac_1.webp' &&
        cogVariant.images[3] === '/assets/images/cognac_4.webp' &&
        cogVariant.imageUrl === '/assets/images/cognac_1.webp' &&
        cogVariant.videoUrl === '/uploads/cognac_showcase.mp4';

      const legacyCompatOk =
        !!blkVariant &&
        blkVariant.imageUrl === '/assets/images/obsidian_legacy_1.webp' &&
        Array.isArray(blkVariant.images) &&
        blkVariant.images.length === 1 &&
        blkVariant.images[0] === '/assets/images/obsidian_legacy_1.webp' &&
        !blkVariant.videoUrl;

      // Static wiring verification across Storefront, App, ProductDetailModal, and CatalogManager
      const storefrontSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Storefront.tsx'), 'utf-8');
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
      const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ProductDetailModal.tsx'), 'utf-8');
      const catalogMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CatalogManager.tsx'), 'utf-8');

      const storefrontWiredOk =
        storefrontSrc.includes('<picture key={primaryImage}') &&
        storefrontSrc.includes('activeVariant?.images?.[0]') &&
        storefrontSrc.includes('onSelectProduct(product, activeVariant?.id)') &&
        storefrontSrc.includes('activeVariant?.videoUrl?.trim() || product.videoUrl?.trim()');

      const appWiredOk =
        appSrc.includes('selectedProductVariantId') &&
        appSrc.includes('initialVariantId={selectedProductVariantId}');

      const modalWiredOk =
        modalSrc.includes('resolveGalleryImagesForVariant') &&
        modalSrc.includes('resolveVideoUrlForVariant') &&
        modalSrc.includes('initialVariantId') &&
        modalSrc.includes("key={activeMedia.url || galleryImages[0] || 'main'}");

      const catalogMgrWiredOk =
        catalogMgrSrc.includes('function toFourVariantImages') &&
        catalogMgrSrc.includes('variant:${vIdx}:img:${imgIdx}') &&
        catalogMgrSrc.includes('variant:${vIdx}:video');

      if (
        fourImgAndVideoOk &&
        legacyCompatOk &&
        storefrontWiredOk &&
        appWiredOk &&
        modalWiredOk &&
        catalogMgrWiredOk
      ) {
        results.push({
          test: 'Per-Colour 4-Image + 1-Video Media & Storefront/Modal Colour Switching',
          status: 'PASS',
          message:
            'Verified 4-image deduplication/cap, imageUrl sync, per-colour videoUrl persistence, legacy imageUrl fallback, keyed <picture> switching, storefront-to-modal variant handoff, and Catalog Manager 4+1 media slots.'
        });
      } else {
        results.push({
          test: 'Per-Colour 4-Image + 1-Video Media & Storefront/Modal Colour Switching',
          status: 'FAIL',
          message: `fourImgAndVideo=${fourImgAndVideoOk}, legacyCompat=${legacyCompatOk}, storefront=${storefrontWiredOk}, app=${appWiredOk}, modal=${modalWiredOk}, catalogMgr=${catalogMgrWiredOk}`
        });
      }
    } finally {
      (db as any).state = preStateClone;
      (db as any).catalogCache = preCatalogClone;
      if (preDbSnapshot !== null) {
        fs.writeFileSync(dbFile, preDbSnapshot, 'utf-8');
      }
      if (preCatalogSnapshot !== null) {
        fs.writeFileSync(catalogFile, preCatalogSnapshot, 'utf-8');
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Per-Colour 4-Image + 1-Video Media & Storefront/Modal Colour Switching',
      status: 'FAIL',
      message: e.message
    });
  }

  // PIPELINE FOLLOW-UP COOLDOWN REACTIVATION & DRAG-AND-DROP STAGE PERSISTENCE TEST
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preSnapshot = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preStateClone = structuredClone(db.getFullStateSnapshot());

    const pipeApp = express();
    pipeApp.use(express.json());
    pipeApp.use('/api', apiRouter);
    const pipeServer = await new Promise<import('http').Server>((resolve) => {
      const s = pipeApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (pipeServer.address() as any).port;

    try {
      const managerToken = signSessionJwt({
        sub: 'mgr_pipeline_test',
        email: 'sunilchain@gmail.com',
        name: 'Store Manager',
        role: 'STORE_MANAGER'
      });
      const patronToken = signSessionJwt({
        sub: 'patron_pipeline_test',
        email: 'patron.pipeline@example.com',
        name: 'Regular Patron',
        role: 'PATRON'
      });

      const testCartId = `cart_pipe_dnd_${Date.now()}`;
      const testCart: any = {
        id: testCartId,
        email: 'ananya.desai@example.com',
        phone: '+91 98220 44556',
        items: [
          {
            productId: 'prod_1',
            sku: 'BVL-TEST-01',
            name: 'Artisan Leather Tote',
            price: 6500,
            quantity: 1
          }
        ],
        subtotal: 6500,
        lastActiveAt: new Date(Date.now() - 40 * 60 * 1000).toISOString(),
        isAbandoned: true,
        abandonedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        recoveryStage: 'DETECTED',
        recoveryAttempts: 0,
        checkoutUrl: `/?resume=${testCartId}`
      };
      (db as any).state.carts.push(testCart);

      // 1. Trigger Email from DETECTED -> moves to EMAIL_SENT, attempt #1
      const email1Res = await fetch(`http://127.0.0.1:${port}/api/crm/cart-recovery/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerToken}` },
        body: JSON.stringify({ cartId: testCartId, channel: 'EMAIL' })
      });
      const email1Json: any = await email1Res.json();
      const email1Ok =
        email1Res.status === 200 &&
        email1Json.success === true &&
        email1Json.cart?.recoveryStage === 'EMAIL_SENT' &&
        email1Json.cart?.recoveryAttempts === 1;

      // 2. Immediate WhatsApp follow-up during 2h cooldown -> must be gated with cooldown metadata
      const blockedCoolRes = await fetch(`http://127.0.0.1:${port}/api/crm/cart-recovery/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerToken}` },
        body: JSON.stringify({ cartId: testCartId, channel: 'WHATSAPP' })
      });
      const blockedCoolJson: any = await blockedCoolRes.json();
      const cooldownGatedOk =
        blockedCoolJson.success === false &&
        blockedCoolJson.fallbackReason === 'Cooldown window active' &&
        typeof blockedCoolJson.cooldownRemainingMs === 'number' &&
        blockedCoolJson.cooldownRemainingMs > 0;

      // 3. Fast-forward past 2h cool-off -> WhatsApp follow-up reactivates (attempt #2, WHATSAPP_SENT)
      const liveCartRef = db.getCartById(testCartId)!;
      liveCartRef.lastRecoveryTriggerAt = new Date(Date.now() - 125 * 60 * 1000).toISOString();
      const wa2Res = await fetch(`http://127.0.0.1:${port}/api/crm/cart-recovery/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerToken}` },
        body: JSON.stringify({ cartId: testCartId, channel: 'WHATSAPP' })
      });
      const wa2Json: any = await wa2Res.json();
      const waAfterCooldownOk =
        wa2Res.status === 200 &&
        wa2Json.success === true &&
        wa2Json.cart?.recoveryStage === 'WHATSAPP_SENT' &&
        wa2Json.cart?.recoveryAttempts === 2;

      // 4. Fast-forward past 2h cool-off again -> Email follow-up from Stage 3 reactivates (attempt #3, EMAIL_SENT)
      liveCartRef.lastRecoveryTriggerAt = new Date(Date.now() - 130 * 60 * 1000).toISOString();
      const email3Res = await fetch(`http://127.0.0.1:${port}/api/crm/cart-recovery/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerToken}` },
        body: JSON.stringify({ cartId: testCartId, channel: 'EMAIL' })
      });
      const email3Json: any = await email3Res.json();
      const emailFromStage3Ok =
        email3Res.status === 200 &&
        email3Json.success === true &&
        email3Json.cart?.recoveryStage === 'EMAIL_SENT' &&
        email3Json.cart?.recoveryAttempts === 3;

      // 5. Drag-and-drop PATCH endpoint RBAC & validation guards
      const unauthStageRes = await fetch(`http://127.0.0.1:${port}/api/crm/abandoned-carts/${testCartId}/stage`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recoveryStage: 'RECOVERED' })
      });
      const patronStageRes = await fetch(`http://127.0.0.1:${port}/api/crm/abandoned-carts/${testCartId}/stage`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronToken}` },
        body: JSON.stringify({ recoveryStage: 'RECOVERED' })
      });
      const badStageRes = await fetch(`http://127.0.0.1:${port}/api/crm/abandoned-carts/${testCartId}/stage`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerToken}` },
        body: JSON.stringify({ recoveryStage: 'BOGUS_STAGE' })
      });
      const stageGuardsOk =
        unauthStageRes.status === 401 &&
        patronStageRes.status === 403 &&
        badStageRes.status === 400;

      // 6. Drag card to RECOVERED -> persists stage & blocks further follow-ups even after cooldown
      const toRecoveredRes = await fetch(`http://127.0.0.1:${port}/api/crm/abandoned-carts/${testCartId}/stage`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerToken}` },
        body: JSON.stringify({ recoveryStage: 'RECOVERED' })
      });
      const toRecoveredJson: any = await toRecoveredRes.json();
      liveCartRef.lastRecoveryTriggerAt = new Date(Date.now() - 180 * 60 * 1000).toISOString();
      const blockedRecoveredTriggerRes = await fetch(`http://127.0.0.1:${port}/api/crm/cart-recovery/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerToken}` },
        body: JSON.stringify({ cartId: testCartId, channel: 'EMAIL' })
      });
      // Drag card back from RECOVERED to DETECTED -> allowed for recovery board corrections
      const backToDetectedRes = await fetch(`http://127.0.0.1:${port}/api/crm/abandoned-carts/${testCartId}/stage`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${managerToken}` },
        body: JSON.stringify({ recoveryStage: 'DETECTED' })
      });
      const backToDetectedJson: any = await backToDetectedRes.json();
      const dragStageOk =
        toRecoveredRes.status === 200 &&
        toRecoveredJson.cart?.recoveryStage === 'RECOVERED' &&
        blockedRecoveredTriggerRes.status === 400 &&
        backToDetectedRes.status === 200 &&
        backToDetectedJson.cart?.recoveryStage === 'DETECTED' &&
        db.getAuditLogs().some((a) => a.action === 'MOVE_ABANDONED_CART_STAGE' && a.details.includes(testCartId));

      // 7. Static UI wiring checks in SalesKanban.tsx
      const kanbanSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SalesKanban.tsx'), 'utf-8');
      const uiWiredOk =
        kanbanSrc.includes('setNowTick(Date.now())') &&
        kanbanSrc.includes('const followUpDisabled = isBusy || cooldown.active;') &&
        kanbanSrc.includes('handleDropCartOnStage') &&
        kanbanSrc.includes('handleDropLeadOnStage') &&
        kanbanSrc.includes('/api/crm/abandoned-carts/${encodeURIComponent(cartId)}/stage') &&
        kanbanSrc.includes('draggable={canDrag}');

      if (email1Ok && cooldownGatedOk && waAfterCooldownOk && emailFromStage3Ok && stageGuardsOk && dragStageOk && uiWiredOk) {
        results.push({
          test: 'Pipeline Follow-Up Cooldown Reactivation & Drag-and-Drop Stage Persistence',
          status: 'PASS',
          message:
            'Verified Email & WhatsApp follow-up buttons across stages 1-3, 2h cooldown gating & auto-reactivation, RECOVERED dispatch lock, RBAC-protected PATCH stage move, and SalesKanban drag-and-drop UI.'
        });
      } else {
        results.push({
          test: 'Pipeline Follow-Up Cooldown Reactivation & Drag-and-Drop Stage Persistence',
          status: 'FAIL',
          message: `email1=${email1Ok}, cooldownGate=${cooldownGatedOk}, waAfterCooldown=${waAfterCooldownOk}, emailFromStage3=${emailFromStage3Ok}, stageGuards=${stageGuardsOk}, dragStage=${dragStageOk}, uiWired=${uiWiredOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => pipeServer.close(() => resolve()));
      (db as any).state = preStateClone;
      if (preSnapshot !== null) {
        fs.writeFileSync(dbFile, preSnapshot, 'utf-8');
      }
    }
  } catch (e: any) {
    results.push({
      test: 'Pipeline Follow-Up Cooldown Reactivation & Drag-and-Drop Stage Persistence',
      status: 'FAIL',
      message: e.message
    });
  }

  // PRODUCT YOUTUBE / VIMEO / UPLOADED VIDEO EMBED RESOLVER & UI WIRING TEST
  try {
    const { resolveVideoEmbed } = await import('../utils/videoEmbed.ts');

    const ytWatch = resolveVideoEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s', { autoplay: true });
    const ytShort = resolveVideoEmbed('https://youtube.com/shorts/dQw4w9WgXcQ?feature=share');
    const ytShare = resolveVideoEmbed('https://youtu.be/dQw4w9WgXcQ?si=abc123');
    const ytLive = resolveVideoEmbed('https://www.youtube.com/live/dQw4w9WgXcQ');
    const vimeo = resolveVideoEmbed('https://vimeo.com/123456789');
    const localMp4 = resolveVideoEmbed('/assets/images/product_showcase.mp4');
    const unsafeJs = resolveVideoEmbed('javascript:alert(1)');
    const spoofedYt = resolveVideoEmbed('https://evil-youtube.com/watch?v=dQw4w9WgXcQ');

    const ytParseOk =
      ytWatch.kind === 'youtube' &&
      ytWatch.src.startsWith('https://www.youtube.com/embed/dQw4w9WgXcQ?') &&
      ytWatch.src.includes('autoplay=1') &&
      ytWatch.src.includes('start=90') &&
      ytShort.kind === 'youtube' &&
      ytShort.videoId === 'dQw4w9WgXcQ' &&
      ytShare.kind === 'youtube' &&
      ytShare.videoId === 'dQw4w9WgXcQ' &&
      ytLive.kind === 'youtube' &&
      ytLive.videoId === 'dQw4w9WgXcQ' &&
      vimeo.kind === 'vimeo' &&
      vimeo.src === 'https://player.vimeo.com/video/123456789' &&
      localMp4.kind === 'direct' &&
      localMp4.src === '/assets/images/product_showcase.mp4' &&
      unsafeJs.kind === 'invalid' &&
      spoofedYt.kind === 'direct';

    const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ProductDetailModal.tsx'), 'utf-8');
    const catalogMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CatalogManager.tsx'), 'utf-8');

    const uiEmbedWiredOk =
      modalSrc.includes('resolveVideoEmbed(activeMedia.url') &&
      modalSrc.includes('<iframe') &&
      catalogMgrSrc.includes('resolveVideoEmbed(prodVideoUrl') &&
      catalogMgrSrc.includes('resolveVideoEmbed(variant.videoUrl');

    if (ytParseOk && uiEmbedWiredOk) {
      results.push({
        test: 'Product Video YouTube/Vimeo Iframe Playback & Security Allowlist',
        status: 'PASS',
        message:
          'Verified YouTube (watch, shorts, youtu.be, live, timestamps), Vimeo, local MP4 playback, unsafe scheme rejection, and ProductDetailModal + CatalogManager iframe wiring.'
      });
    } else {
      results.push({
        test: 'Product Video YouTube/Vimeo Iframe Playback & Security Allowlist',
        status: 'FAIL',
        message: `ytParse=${ytParseOk}, uiEmbedWired=${uiEmbedWiredOk}`
      });
    }
  } catch (e: any) {
    results.push({
      test: 'Product Video YouTube/Vimeo Iframe Playback & Security Allowlist',
      status: 'FAIL',
      message: e.message
    });
  }

  // TABULAR GST INVOICE (HTML + PDF) & PER-PRODUCT CATALOGUE WARRANTY REGISTRATION TEST
  try {
    const { renderTaxInvoiceHtml, renderTaxInvoicePdf } = await import('../server/invoicePdf.ts');
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;
    const preStateClone = structuredClone((db as any).state);
    const preCatalogClone = structuredClone((db as any).catalogCache);

    const invApp = express();
    invApp.use(express.json({ limit: '10mb' }));
    invApp.use('/api', apiRouter);
    const invServer = await new Promise<http.Server>((resolve) => {
      const s = invApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (invServer.address() as any).port;
      const managerToken = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      // 1. Configure per-product warrantyOption in Catalog (5-Year Heirloom, No Warranty, Custom 3-Year)
      const currentCat = db.getCatalog();
      const updatedProducts = currentCat.products.map((p: any, idx: number) => {
        if (idx === 0) return { ...p, warrantyOption: '5-Year Heirloom Leather & Hardware Warranty' };
        if (idx === 1) return { ...p, warrantyOption: 'No Warranty' };
        if (idx === 2) return { ...p, warrantyOption: '3-Year Bespoke Stitch & Brass Warranty' };
        return p;
      });
      await db.saveCatalogAsync(
        { categories: currentCat.categories, products: updatedProducts },
        'sunilchain@gmail.com'
      );

      const reloadedCat = db.getCatalog();
      const p0 = reloadedCat.products[0];
      const p1 = reloadedCat.products[1];
      const p2 = reloadedCat.products[2];
      const catalogWarrantyOk =
        p0.warrantyOption === '5-Year Heirloom Leather & Hardware Warranty' &&
        p1.warrantyOption === 'No Warranty' &&
        p2.warrantyOption === '3-Year Bespoke Stitch & Brass Warranty' &&
        reloadedCat.products.every((p: any) => typeof p.warrantyOption === 'string' && p.warrantyOption.length > 0);

      // 2. Storefront checkout with 1 warranted product + 1 No Warranty product (Intra-state Maharashtra)
      const checkoutRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Aarav Deshmukh',
          customerEmail: 'aarav.deshmukh@example.com',
          customerPhone: '+91 98220 44556',
          shippingAddress: {
            street: '42 Koregaon Park',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          },
          items: [
            {
              productId: p0.id,
              sku: p0.sku,
              quantity: 1,
              customization: { monogramInitials: 'A.D', foilType: 'GOLD_FOIL', placement: 'Bottom Right' }
            },
            {
              productId: p1.id,
              sku: p1.sku,
              quantity: 1
            }
          ]
        })
      });
      const checkoutData: any = await checkoutRes.json();
      const placedOrder = checkoutData.order;
      const expectedRegId1 = `WRN-${placedOrder?.orderNumber}-01`;

      const warrantiesForOrder = db.getWarranties().filter((w) => w.orderId === placedOrder?.id);
      const checkoutWarrantyOk =
        checkoutRes.status === 201 &&
        placedOrder?.items?.[0]?.warrantyOption === '5-Year Heirloom Leather & Hardware Warranty' &&
        placedOrder?.items?.[0]?.warrantyRegId === expectedRegId1 &&
        placedOrder?.items?.[1]?.warrantyOption === 'No Warranty' &&
        placedOrder?.items?.[1]?.warrantyRegId === 'N/A' &&
        warrantiesForOrder.length === 1 &&
        warrantiesForOrder[0].warrantyRegId === expectedRegId1 &&
        warrantiesForOrder[0].warrantyOption === '5-Year Heirloom Leather & Hardware Warranty' &&
        warrantiesForOrder[0].warrantyPeriodYears === 5;

      // 3. ERP Quote Push Order with Custom 3-Year Warranty
      const erpPushRes = await fetch(`http://127.0.0.1:${port}/api/erp/quotes/push-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${managerToken}`
        },
        body: JSON.stringify({
          customerName: 'Deccan Holdings Pvt Ltd',
          customerEmail: 'procurement@deccanholdings.in',
          customerPhone: '+91 98230 11223',
          items: [{ productId: p2.id, sku: p2.sku, quantity: 2 }],
          dealType: 'WHOLESALE_BULK'
        })
      });
      const erpPushData: any = await erpPushRes.json();
      const erpOrder = erpPushData.order;
      const expectedErpRegId = `WRN-${erpOrder?.orderNumber}-01`;
      const erpWarranties = db.getWarranties().filter((w) => w.orderId === erpOrder?.id);
      const erpWarrantyOk =
        (erpPushRes.status === 200 || erpPushRes.status === 201) &&
        erpOrder?.items?.[0]?.warrantyOption === '3-Year Bespoke Stitch & Brass Warranty' &&
        erpOrder?.items?.[0]?.warrantyRegId === expectedErpRegId &&
        erpWarranties.length === 1 &&
        erpWarranties[0].warrantyRegId === expectedErpRegId &&
        erpWarranties[0].warrantyPeriodYears === 3;

      // 4. Render Intra-State (CGST + SGST) and Inter-State (IGST) HTML & PDF Invoices
      const invoiceRecord = db.getInvoices().find((i) => i.orderId === placedOrder?.id)!;
      const cfg = db.getConfig();
      const intraHtml = renderTaxInvoiceHtml(invoiceRecord, placedOrder, cfg);
      const intraPdfBuf = renderTaxInvoicePdf(invoiceRecord, placedOrder, cfg);
      const intraPdfText = intraPdfBuf.toString('latin1');

      const interInvoice = {
        ...invoiceRecord,
        placeOfSupply: 'Karnataka',
        isInterState: true,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: invoiceRecord.cgstAmount + invoiceRecord.sgstAmount
      };
      const interHtml = renderTaxInvoiceHtml(interInvoice, placedOrder, cfg);
      const interPdfText = renderTaxInvoicePdf(interInvoice, placedOrder, cfg).toString('latin1');

      const htmlInvoiceOk =
        intraHtml.includes('Particular &amp; Warranty Registration') &&
        intraHtml.includes('width:42%;') &&
        intraHtml.includes('width:8%;') &&
        intraHtml.includes('width:12%;') &&
        intraHtml.includes('width:13%;') &&
        intraHtml.includes('Amount / Taxable (&#8377;)') &&
        intraHtml.includes('Total Amount (&#8377;)') &&
        intraHtml.includes('5-Year Heirloom Leather &amp; Hardware Warranty') &&
        intraHtml.includes(expectedRegId1) &&
        intraHtml.includes('Warranty: No Warranty') &&
        intraHtml.includes('Taxation &amp; Value Summary') &&
        intraHtml.includes('CGST @ 9%') &&
        intraHtml.includes('SGST @ 9%') &&
        intraHtml.includes('TOTAL TAX INVOICE AMOUNT') &&
        !intraHtml.includes('Includes 2-Year Solid Brass Hardware Warranty') &&
        !intraHtml.includes('carries a 2-year structural warranty from invoice date') &&
        interHtml.includes('IGST @ 18%');

      const pdfInvoiceOk =
        intraPdfText.startsWith('%PDF-1.4') &&
        intraPdfText.includes('Particular & Warranty Registration') &&
        intraPdfText.includes('Amount /') &&
        intraPdfText.includes('Taxable \\(Rs.\\)') &&
        intraPdfText.includes('TAXATION & VALUE SUMMARY') &&
        intraPdfText.includes('CGST @ 9%') &&
        intraPdfText.includes('SGST @ 9%') &&
        intraPdfText.includes('TOTAL TAX INVOICE AMOUNT') &&
        intraPdfText.includes('5-Year Heirloom Leather & Hardware Warranty') &&
        intraPdfText.includes(expectedRegId1) &&
        intraPdfText.includes('Warranty: No Warranty') &&
        intraPdfText.includes('re S') &&
        intraPdfText.includes('l S') &&
        !intraPdfText.includes('Includes 2-Year Solid Brass Hardware Warranty') &&
        interPdfText.includes('IGST @ 18%');

      // 5. Static UI wiring checks
      const catMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CatalogManager.tsx'), 'utf-8');
      const portalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PatronPortalView.tsx'), 'utf-8');
      const uiWiredOk =
        catMgrSrc.includes('Warranty Registration Option') &&
        catMgrSrc.includes('WARRANTY_OPTION_PRESETS') &&
        catMgrSrc.includes('Custom Warranty') &&
        portalSrc.includes('w.warrantyRegId || w.hardwareSerial') &&
        portalSrc.includes('w.warrantyOption');

      if (catalogWarrantyOk && checkoutWarrantyOk && erpWarrantyOk && htmlInvoiceOk && pdfInvoiceOk && uiWiredOk) {
        results.push({
          test: 'Tabular GST Invoice (HTML + PDF) & Per-Product Catalogue Warranty Registration',
          status: 'PASS',
          message:
            'Verified catalog warrantyOption presets/custom persistence, checkout & ERP quote WRN registration snapshots, My Atelier auto-enrollment, 6-column bordered HTML & PDF GST invoices, CGST/SGST & IGST summary box, and removal of hardcoded warranty declaration.'
        });
      } else {
        results.push({
          test: 'Tabular GST Invoice (HTML + PDF) & Per-Product Catalogue Warranty Registration',
          status: 'FAIL',
          message: `catalogWarranty=${catalogWarrantyOk}, checkoutWarranty=${checkoutWarrantyOk}, erpWarranty=${erpWarrantyOk}, htmlInvoice=${htmlInvoiceOk}, pdfInvoice=${pdfInvoiceOk}, uiWired=${uiWiredOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => invServer.close(() => resolve()));
      (db as any).state = preStateClone;
      (db as any).catalogCache = preCatalogClone;
      if (preDbRaw !== null) fs.writeFileSync(dbFile, preDbRaw, 'utf-8');
      if (preCatalogRaw !== null) fs.writeFileSync(catalogFile, preCatalogRaw, 'utf-8');
    }
  } catch (e: any) {
    results.push({
      test: 'Tabular GST Invoice (HTML + PDF) & Per-Product Catalogue Warranty Registration',
      status: 'FAIL',
      message: e.message
    });
  }

  // PATRON STOCK PRIVACY (PUBLIC API + CHECKOUT ERRORS + UI COMPONENTS) TEST
  try {
    const privApp = express();
    privApp.use(express.json());
    privApp.use('/api', apiRouter);
    const privServer = await new Promise<http.Server>((resolve) => {
      const s = privApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (privServer.address() as any).port;
      const patronJwt = signSessionJwt({
        sub: 'uid_vikram',
        email: 'vikram.singhania@heritagecrafts.in',
        name: 'Vikramaditya Singhania',
        role: 'PATRON'
      });
      const staffJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });

      const guestCatRes = await fetch(`http://127.0.0.1:${port}/api/catalog`);
      const guestCatData: any = await guestCatRes.json();
      const patronCatRes = await fetch(`http://127.0.0.1:${port}/api/catalog`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const patronCatData: any = await patronCatRes.json();
      const staffCatRes = await fetch(`http://127.0.0.1:${port}/api/catalog`, {
        headers: { Authorization: `Bearer ${staffJwt}` }
      });
      const staffCatData: any = await staffCatRes.json();

      const hasNoNumericStock = (products: any[]) =>
        Array.isArray(products) &&
        products.length > 0 &&
        products.every((p: any) => {
          const prodClean =
            p.stockCount === undefined &&
            p.puneStock === undefined &&
            p.mumbaiStock === undefined &&
            typeof p.inStock === 'boolean';
          const variantsClean =
            !Array.isArray(p.colorVariants) ||
            p.colorVariants.every(
              (v: any) =>
                v.stockCount === undefined &&
                v.puneStock === undefined &&
                v.mumbaiStock === undefined &&
                typeof v.inStock === 'boolean'
            );
          return prodClean && variantsClean;
        });

      const guestStrippedOk = guestCatRes.status === 200 && hasNoNumericStock(guestCatData?.catalog?.products);
      const patronStrippedOk = patronCatRes.status === 200 && hasNoNumericStock(patronCatData?.catalog?.products);
      const staffFullOk =
        staffCatRes.status === 200 &&
        Array.isArray(staffCatData?.catalog?.products) &&
        staffCatData.catalog.products.some((p: any) => typeof p.stockCount === 'number' && typeof p.puneStock === 'number');

      // Checkout with excessive quantity returns 409 without exposing exact unit count
      const firstProd = staffCatData.catalog.products[0];
      const overOrderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Privacy Test Patron',
          customerEmail: 'privacy.test@example.com',
          customerPhone: '+91 98201 22334',
          shippingAddress: {
            street: '10 MG Road',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          },
          items: [{ productId: firstProd.id, sku: firstProd.sku, quantity: 99999 }]
        })
      });
      const overOrderData: any = await overOrderRes.json();
      const checkoutRedactedOk =
        overOrderRes.status === 409 &&
        typeof overOrderData?.error === 'string' &&
        !/Only\s+\d+\s+unit/i.test(overOrderData.error);

      // Static UI audit across patron-facing components
      const modalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ProductDetailModal.tsx'), 'utf-8');
      const storeSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Storefront.tsx'), 'utf-8');
      const cartSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CartDrawer.tsx'), 'utf-8');
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
      const uiCleanOk =
        !modalSrc.includes('Available Stock (') &&
        !modalSrc.includes('Available Warehouse Stock') &&
        !modalSrc.includes('available)`') &&
        !storeSrc.includes('left{inBagQty') &&
        !storeSrc.includes('left)`') &&
        !cartSrc.includes('pcs available)') &&
        !cartSrc.includes('Max available stock (') &&
        !appSrc.includes('available in warehouse stock');

      if (guestStrippedOk && patronStrippedOk && staffFullOk && checkoutRedactedOk && uiCleanOk) {
        results.push({
          test: 'Patron Stock Count Privacy (Public API, Checkout Errors & Storefront/Modal/Cart UI)',
          status: 'PASS',
          message:
            'Verified /api/catalog strips numeric stock counts for guests & patrons while preserving boolean inStock and full staff visibility, checkout 409 omits unit counts, and all patron UI views hide stock numbers.'
        });
      } else {
        results.push({
          test: 'Patron Stock Count Privacy (Public API, Checkout Errors & Storefront/Modal/Cart UI)',
          status: 'FAIL',
          message: `guestStripped=${guestStrippedOk}, patronStripped=${patronStrippedOk}, staffFull=${staffFullOk}, checkoutRedacted=${checkoutRedactedOk}, uiClean=${uiCleanOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => privServer.close(() => resolve()));
    }
  } catch (e: any) {
    results.push({
      test: 'Patron Stock Count Privacy (Public API, Checkout Errors & Storefront/Modal/Cart UI)',
      status: 'FAIL',
      message: e.message
    });
  }

  // GST-COMPLIANT LOYALTY CREDIT PRE-TAX DEDUCTION & INVOICE RECALCULATION TEST
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preStateClone = JSON.parse(JSON.stringify((db as any).state));

    const loyGstApp = express();
    loyGstApp.use(express.json());
    loyGstApp.use('/api', apiRouter);
    const loyGstServer = await new Promise<http.Server>((resolve) => {
      const s = loyGstApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (loyGstServer.address() as any).port;
      const testEmail = 'gst.loyalty.patron@heritagecrafts.in';
      const { customer: loyPatron } = db.findOrCreateCustomer({
        email: testEmail,
        phone: '+91 98201 77889',
        fullName: 'Aarav Kulkarni',
        identityUid: 'uid_gst_loy_patron',
        address: {
          street: '42 Koregaon Park',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          country: 'India'
        }
      });

      // Seed generous redeemable loyalty points (25,000 pts) directly into loyalty ledger
      const nowIso = new Date().toISOString();
      const expIso = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
      ((db as any).state.loyaltyTransactions as any[]).push({
        id: `loy_gst_seed_${Date.now()}`,
        customerId: loyPatron.id,
        type: 'ADJUSTMENT',
        points: 25000,
        remainingPoints: 25000,
        description: 'GST Compliance Test Credit Seed',
        createdAt: nowIso,
        expiresAt: expIso
      });

      const patronJwt = signSessionJwt({
        sub: 'uid_gst_loy_patron',
        email: testEmail,
        name: 'Aarav Kulkarni',
        role: 'PATRON'
      });

      const getEffectivePrice = (p: any) =>
        typeof p.offerPrice === 'number' && p.offerPrice > 0 && p.offerPrice < p.price
          ? Number(p.offerPrice)
          : Number(p.price);

      const allProducts = db.getCatalog().products || [];
      const inStockProducts = allProducts.filter((p: any) => {
        const inv = db.getInventory().find((i) => i.productId === p.id || i.sku === p.sku);
        const qty = inv
          ? (inv.stockByLocation?.punePrimaryHub || 0) + (inv.stockByLocation?.mumbaiWarehouse || 0)
          : Number(p.stockCount ?? 0);
        return qty >= 5 && getEffectivePrice(p) >= 500;
      });
      const primaryProd = inStockProducts[0];
      const secondaryProd =
        inStockProducts.find((p: any) => p.id !== primaryProd.id && p.gstRate !== primaryProd.gstRate) ||
        inStockProducts.find((p: any) => p.id !== primaryProd.id) ||
        primaryProd;

      // Scenario 1: Single-SKU checkout with 200 Loyalty Points redeemed
      const p1Price = getEffectivePrice(primaryProd);
      const p1Rate = typeof primaryProd.gstRate === 'number' ? primaryProd.gstRate : 0.18;
      const redeemPts1 = 200;
      const expectedTaxable1 = p1Price - redeemPts1;
      const expectedTax1 = Math.round(expectedTaxable1 * p1Rate);
      const expectedTotal1 = expectedTaxable1 + expectedTax1;
      const wrongPostTaxGst1 = Math.round(p1Price * p1Rate);

      const res1 = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${patronJwt}`
        },
        body: JSON.stringify({
          customerId: 'uid_gst_loy_patron',
          customerName: 'Aarav Kulkarni',
          customerEmail: testEmail,
          customerPhone: '+91 98201 77889',
          useLoyaltyPoints: true,
          loyaltyPointsToRedeem: redeemPts1,
          shippingAddress: {
            street: '42 Koregaon Park',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          },
          items: [{ productId: primaryProd.id, sku: primaryProd.sku, quantity: 1 }]
        })
      });
      const data1: any = await res1.json();
      const o1 = data1?.order;
      const inv1 = db.getInvoices().find((inv: any) => inv.orderId === o1?.id);
      const scenario1Ok =
        res1.status === 201 &&
        o1?.subtotal === p1Price &&
        o1?.loyaltyPointsRedeemed === redeemPts1 &&
        o1?.loyaltyDiscountAmount === redeemPts1 &&
        o1?.taxAmount === expectedTax1 &&
        o1?.taxAmount < wrongPostTaxGst1 &&
        o1?.totalAmount === expectedTotal1 &&
        o1?.items?.[0]?.taxAmount === expectedTax1 &&
        o1?.items?.[0]?.lineTotal === expectedTotal1 &&
        inv1?.taxableValue === expectedTaxable1 &&
        (inv1?.cgstAmount || 0) + (inv1?.sgstAmount || 0) === expectedTax1 &&
        inv1?.totalInvoiceAmount === expectedTotal1;

      // Scenario 2: Mixed-GST two-SKU cart with 350 Loyalty Points redeemed
      const p2Price = getEffectivePrice(secondaryProd);
      const p2Rate = typeof secondaryProd.gstRate === 'number' ? secondaryProd.gstRate : 0.18;
      const redeemPts2 = 350;
      const sub2 = p1Price + p2Price;
      const share0 = Math.round((redeemPts2 * p1Price) / sub2);
      const share1 = redeemPts2 - share0;
      const expTax2 =
        Math.round((p1Price - share0) * p1Rate) + Math.round((p2Price - share1) * p2Rate);
      const expTaxable2 = sub2 - redeemPts2;
      const expTotal2 = expTaxable2 + expTax2;

      const res2 = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${patronJwt}`
        },
        body: JSON.stringify({
          customerId: 'uid_gst_loy_patron',
          customerName: 'Aarav Kulkarni',
          customerEmail: testEmail,
          customerPhone: '+91 98201 77889',
          useLoyaltyPoints: true,
          loyaltyPointsToRedeem: redeemPts2,
          shippingAddress: {
            street: '42 Koregaon Park',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          },
          items: [
            { productId: primaryProd.id, sku: primaryProd.sku, quantity: 1 },
            { productId: secondaryProd.id, sku: secondaryProd.sku, quantity: 1 }
          ]
        })
      });
      const data2: any = await res2.json();
      const o2 = data2?.order;
      const inv2 = db.getInvoices().find((inv: any) => inv.orderId === o2?.id);
      const lineTotalSum2 = (o2?.items || []).reduce((s: number, it: any) => s + Number(it.lineTotal || 0), 0);
      const scenario2Ok =
        res2.status === 201 &&
        o2?.loyaltyDiscountAmount === redeemPts2 &&
        o2?.taxAmount === expTax2 &&
        o2?.totalAmount === expTotal2 &&
        lineTotalSum2 === expTotal2 &&
        inv2?.taxableValue === expTaxable2 &&
        inv2?.totalInvoiceAmount === expTotal2;

      // Scenario 3: 100% Loyalty Credit coverage caps at pre-GST taxable value -> GST = 0, Total = 0
      const res3 = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${patronJwt}`
        },
        body: JSON.stringify({
          customerId: 'uid_gst_loy_patron',
          customerName: 'Aarav Kulkarni',
          customerEmail: testEmail,
          customerPhone: '+91 98201 77889',
          useLoyaltyPoints: true,
          shippingAddress: {
            street: '42 Koregaon Park',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          },
          items: [{ productId: primaryProd.id, sku: primaryProd.sku, quantity: 1 }]
        })
      });
      const data3: any = await res3.json();
      const o3 = data3?.order;
      const inv3 = db.getInvoices().find((inv: any) => inv.orderId === o3?.id);
      const scenario3Ok =
        res3.status === 201 &&
        o3?.loyaltyPointsRedeemed === p1Price &&
        o3?.loyaltyDiscountAmount === p1Price &&
        o3?.taxAmount === 0 &&
        o3?.totalAmount === 0 &&
        o3?.items?.[0]?.lineTotal === 0 &&
        inv3?.taxableValue === 0 &&
        inv3?.cgstAmount === 0 &&
        inv3?.sgstAmount === 0 &&
        inv3?.totalInvoiceAmount === 0 &&
        data3?.gateway?.mode === 'LOYALTY_POINTS_FULL';

      // Scenario 4: HTML & PDF Tax Invoice render Loyalty Credit above Taxable Value & handle ₹0 fully-credited rows
      const { renderTaxInvoiceHtml, renderTaxInvoicePdf } = await import('../server/invoicePdf.ts');
      const cfg = db.getConfig();
      const html1 = inv1 ? renderTaxInvoiceHtml(inv1, o1, cfg) : '';
      const pdf1Str = inv1 ? renderTaxInvoicePdf(inv1, o1, cfg).toString('latin1') : '';
      const html3 = inv3 ? renderTaxInvoiceHtml(inv3, o3, cfg) : '';
      const loyaltyIdxHtml = html1.indexOf(`Loyalty Credit (${redeemPts1} pts)`);
      const taxableIdxHtml = html1.indexOf('Taxable Value');
      const invoiceRenderOk =
        loyaltyIdxHtml > -1 &&
        taxableIdxHtml > loyaltyIdxHtml &&
        pdf1Str.includes(`Loyalty Credit \\(${redeemPts1} pts\\)`) &&
        html3.includes(`Loyalty Credit (${p1Price} pts)`) &&
        html3.includes('&#8377;0');

      if (scenario1Ok && scenario2Ok && scenario3Ok && invoiceRenderOk) {
        results.push({
          test: 'GST-Compliant Loyalty Credit Pre-Tax Deduction & Invoice Recalculation',
          status: 'PASS',
          message: `Verified single-SKU (taxable ₹${expectedTaxable1}, GST ₹${expectedTax1} vs unadjusted ₹${wrongPostTaxGst1}), mixed-GST proportional allocation (total ₹${expTotal2}), 100% pre-GST loyalty cap (GST ₹0, Total ₹0), and HTML/PDF invoice presentation.`
        });
      } else {
        results.push({
          test: 'GST-Compliant Loyalty Credit Pre-Tax Deduction & Invoice Recalculation',
          status: 'FAIL',
          message: `scenario1=${scenario1Ok} (o1Tax=${o1?.taxAmount}/${expectedTax1}, inv1Taxable=${inv1?.taxableValue}/${expectedTaxable1}), scenario2=${scenario2Ok}, scenario3=${scenario3Ok}, invoiceRender=${invoiceRenderOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => loyGstServer.close(() => resolve()));
      (db as any).state = preStateClone;
      if (preDbRaw !== null) fs.writeFileSync(dbFile, preDbRaw, 'utf-8');
    }
  } catch (e: any) {
    results.push({
      test: 'GST-Compliant Loyalty Credit Pre-Tax Deduction & Invoice Recalculation',
      status: 'FAIL',
      message: e.message
    });
  }

  // FRESH DATABASE WISHLIST TOGGLE CRASH REGRESSION TEST (UNDEFINED ARRAYS & CUSTOMER.WISHLIST)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preStateClone = JSON.parse(JSON.stringify((db as any).state));

    const wlApp = express();
    wlApp.use(express.json());
    wlApp.use('/api', apiRouter);
    const wlServer = await new Promise<http.Server>((resolve) => {
      const s = wlApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (wlServer.address() as any).port;
      const firstProd = (db.getCatalog().products || [])[0];
      const migratedEmpty = (db as any).migrateLegacyState({
        customers: [
          {
            id: 'cust_bare_01',
            email: 'bare.patron@heritagecrafts.in',
            phone: '',
            fullName: 'Bare Profile Patron',
            role: 'PATRON'
            // wishlist intentionally missing
          }
        ]
        // auditLogs, loyaltyTransactions, orders, etc. intentionally missing
      });
      const migrationOk =
        Array.isArray(migratedEmpty.auditLogs) &&
        Array.isArray(migratedEmpty.customers) &&
        Array.isArray(migratedEmpty.customers[0].wishlist) &&
        Array.isArray(migratedEmpty.loyaltyTransactions) &&
        Array.isArray(migratedEmpty.orders);

      // Directly inject a raw partial state (simulating fresh DB hydration before normalization)
      (db as any).state = {
        ...migratedEmpty,
        auditLogs: undefined,
        loyaltyTransactions: undefined,
        customers: [
          {
            ...migratedEmpty.customers[0],
            wishlist: undefined
          }
        ]
      };

      const bareJwt = signSessionJwt({
        sub: 'uid_bare_01',
        email: 'bare.patron@heritagecrafts.in',
        name: 'Bare Profile Patron',
        role: 'PATRON'
      });
      const brandNewJwt = signSessionJwt({
        sub: 'uid_fresh_new_02',
        email: 'fresh.new.patron@heritagecrafts.in',
        name: 'Fresh Deployment Patron',
        role: 'PATRON'
      });

      // 1. Overview on patron with undefined wishlist returns normalized arrays
      const ovRes = await fetch(`http://127.0.0.1:${port}/api/patron/overview`, {
        headers: { Authorization: `Bearer ${bareJwt}` }
      });
      const ovData: any = await ovRes.json();
      const overviewOk =
        ovRes.status === 200 &&
        Array.isArray(ovData?.wishlist) &&
        Array.isArray(ovData?.patron?.wishlist);

      // 2. POST /api/patron/wishlist for existing patron with undefined wishlist + undefined auditLogs
      const addBareRes = await fetch(`http://127.0.0.1:${port}/api/patron/wishlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bareJwt}` },
        body: JSON.stringify({ productId: firstProd.id })
      });
      const addBareData: any = await addBareRes.json();
      const addBareOk =
        addBareRes.status === 201 &&
        addBareData?.success === true &&
        Array.isArray(addBareData?.wishlist) &&
        addBareData.wishlist.some((w: any) => w.productId === firstProd.id);

      // 3. POST /api/patron/wishlist for brand-new patron (triggers new customer + loyaltyTransactions.unshift + auditLogs.unshift)
      (db as any).state.auditLogs = undefined;
      (db as any).state.loyaltyTransactions = undefined;
      const addNewRes = await fetch(`http://127.0.0.1:${port}/api/patron/wishlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${brandNewJwt}` },
        body: JSON.stringify({ productId: firstProd.id })
      });
      const addNewData: any = await addNewRes.json();
      const addNewOk =
        addNewRes.status === 201 &&
        addNewData?.success === true &&
        Array.isArray(addNewData?.wishlist) &&
        addNewData.wishlist.length === 1;

      // 4. POST /api/patron/wishlist/toggle removes then re-adds cleanly
      const toggleOffRes = await fetch(`http://127.0.0.1:${port}/api/patron/wishlist/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${brandNewJwt}` },
        body: JSON.stringify({ productId: firstProd.id })
      });
      const toggleOffData: any = await toggleOffRes.json();
      const toggleOnRes = await fetch(`http://127.0.0.1:${port}/api/patron/wishlist/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${brandNewJwt}` },
        body: JSON.stringify({ productId: firstProd.id })
      });
      const toggleOnData: any = await toggleOnRes.json();
      const toggleOk =
        toggleOffRes.status === 200 &&
        toggleOffData?.wishlisted === false &&
        Array.isArray(toggleOffData?.wishlist) &&
        toggleOffData.wishlist.length === 0 &&
        toggleOnRes.status === 201 &&
        toggleOnData?.wishlisted === true &&
        Array.isArray(toggleOnData?.wishlist) &&
        toggleOnData.wishlist.length === 1;

      if (migrationOk && overviewOk && addBareOk && addNewOk && toggleOk) {
        results.push({
          test: 'Fresh-Database Wishlist Toggle & Undefined Array Resilience',
          status: 'PASS',
          message:
            'Verified migrateLegacyState array normalization, overview normalized wishlist arrays, POST /patron/wishlist on bare customer + fresh patron with undefined auditLogs/loyaltyTransactions, and POST /patron/wishlist/toggle.'
        });
      } else {
        results.push({
          test: 'Fresh-Database Wishlist Toggle & Undefined Array Resilience',
          status: 'FAIL',
          message: `migration=${migrationOk}, overview=${overviewOk}, addBare=${addBareOk} (${addBareRes.status}), addNew=${addNewOk} (${addNewRes.status}), toggle=${toggleOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => wlServer.close(() => resolve()));
      (db as any).state = preStateClone;
      if (preDbRaw !== null) fs.writeFileSync(dbFile, preDbRaw, 'utf-8');
    }
  } catch (e: any) {
    results.push({
      test: 'Fresh-Database Wishlist Toggle & Undefined Array Resilience',
      status: 'FAIL',
      message: e.message
    });
  }

  // ZERO DEMO TRANSACTIONAL SEEDS ON FRESH BOOT & MASTER ADMIN SANDBOX RESET TEST
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preStateClone = JSON.parse(JSON.stringify((db as any).state));

    const resetApp = express();
    resetApp.use(express.json());
    resetApp.use('/api', apiRouter);
    const resetServer = await new Promise<http.Server>((resolve) => {
      const s = resetApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    const origIsConnected = mysqlAdapter.isConnected.bind(mysqlAdapter);
    const origResetMysql = mysqlAdapter.resetTransactionalData.bind(mysqlAdapter);
    const executedSql: string[] = [];

    try {
      const port = (resetServer.address() as any).port;

      // 1. Fresh seed state has strictly empty transactional arrays and keeps config/admins/inventory intact
      const freshSeed = (db as any).initializeSeedState();
      const freshSeedCleanOk =
        Array.isArray(freshSeed.orders) &&
        freshSeed.orders.length === 0 &&
        Array.isArray(freshSeed.gstInvoices) &&
        freshSeed.gstInvoices.length === 0 &&
        Array.isArray(freshSeed.gstCreditNotes) &&
        freshSeed.gstCreditNotes.length === 0 &&
        Array.isArray(freshSeed.warranties) &&
        freshSeed.warranties.length === 0 &&
        Array.isArray(freshSeed.careKitDispatches) &&
        freshSeed.careKitDispatches.length === 0 &&
        Array.isArray(freshSeed.carts) &&
        freshSeed.carts.length === 0 &&
        Array.isArray(freshSeed.hotStampingVectors) &&
        freshSeed.hotStampingVectors.length === 0 &&
        Array.isArray(freshSeed.config?.masterSuperAdmins) &&
        freshSeed.config.masterSuperAdmins.length >= 2 &&
        Array.isArray(freshSeed.inventory) &&
        freshSeed.inventory.length > 0;

      // 2. Seed sample transactional records so we can verify full atomic reset + sequence reset to 0001
      const sampleOrder = await db.createOrderAsync({
        customerId: 'cust_01_vip',
        customerName: 'Vikramaditya Singhania',
        customerEmail: 'vikram.singhania@heritagecrafts.in',
        customerPhone: '+91 98201 12345',
        status: 'PROCESSING',
        currency: 'INR',
        subtotal: 4200,
        discountAmount: 0,
        taxAmount: 756,
        shippingFee: 0,
        totalAmount: 4956,
        paymentGateway: 'RAZORPAY',
        paymentId: 'pay_sandbox_reset',
        paymentStatus: 'PAID',
        items: [
          {
            id: 'item_sb_1',
            orderId: '',
            productId: 'prod-m-belt-01',
            productName: 'The Rajputana Bridle Belt',
            sku: 'BVL-MEN-BLT-01',
            category: 'men',
            quantity: 1,
            unitPrice: 4200,
            leatherType: 'VEGETABLE_TANNED_HERITAGE',
            customization: { monogramInitials: 'V.S', foilType: 'GOLD_FOIL', placement: 'Keeper' },
            hsnCode: '4203',
            gstRate: 0.18,
            taxAmount: 756,
            lineTotal: 4956
          }
        ],
        shippingAddress: {
          id: 'addr_sb_1',
          customerId: 'cust_01_vip',
          recipientName: 'Vikramaditya Singhania',
          phone: '+91 98201 12345',
          street: '42 Singhania Manor',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400026',
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        },
        billingAddress: {
          id: 'addr_sb_1',
          customerId: 'cust_01_vip',
          recipientName: 'Vikramaditya Singhania',
          phone: '+91 98201 12345',
          street: '42 Singhania Manor',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400026',
          country: 'India',
          isDefault: true,
          addressType: 'BILLING'
        }
      }, { skipStockDeduction: true });

      db.saveCartState({
        id: 'cart_sandbox_reset_1',
        email: 'sandbox@test.in',
        items: [],
        subtotal: 0,
        currency: 'INR',
        isAbandoned: true,
        recoveryStage: 'DETECTED',
        recoveryAttempts: 0,
        checkoutUrl: '/checkout',
        lastActiveAt: new Date().toISOString()
      });

      const hadBeforeReset =
        Boolean(sampleOrder.id) &&
        db.getOrders().length > 0 &&
        db.getInvoices().length > 0 &&
        db.getWarranties().length > 0 &&
        db.getCareKits().length > 0 &&
        db.getCarts().length > 0 &&
        db.getHotStampingVectors().length > 0;

      // 3. RBAC check: guest (401) and non-master patron/staff (403) blocked
      const guestResetRes = await fetch(`http://127.0.0.1:${port}/api/admin/reset-transactional-data`, {
        method: 'POST'
      });
      const nonMasterJwt = signSessionJwt({
        sub: 'uid_support_staff',
        email: 'agent.nonmaster@bharatvarshcrafts.com',
        name: 'Non-Master Staff',
        role: 'SUPPORT_AGENT'
      });
      const nonMasterRes = await fetch(`http://127.0.0.1:${port}/api/admin/reset-transactional-data`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${nonMasterJwt}` }
      });

      // Mock MySQL pool connection to verify all 7 DELETE statements + bvl_app_state upsert execute atomically
      (mysqlAdapter as any).isConnected = () => true;
      const origPool = (mysqlAdapter as any).pool;
      (mysqlAdapter as any).pool = {
        getConnection: async () => ({
          beginTransaction: async () => { executedSql.push('BEGIN'); },
          query: async (sql: string) => { executedSql.push(sql.trim()); return [[], []]; },
          commit: async () => { executedSql.push('COMMIT'); },
          rollback: async () => { executedSql.push('ROLLBACK'); },
          release: () => {}
        })
      };

      const masterJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const masterRes = await fetch(`http://127.0.0.1:${port}/api/admin/reset-transactional-data`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${masterJwt}` }
      });
      const masterData: any = await masterRes.json();
      (mysqlAdapter as any).pool = origPool;

      const year = new Date().getFullYear();
      const clearedStateOk =
        masterRes.status === 200 &&
        masterData?.success === true &&
        db.getOrders().length === 0 &&
        db.getInvoices().length === 0 &&
        db.getCreditNotes().length === 0 &&
        db.getWarranties().length === 0 &&
        db.getCareKits().length === 0 &&
        db.getCarts().length === 0 &&
        db.getHotStampingVectors().length === 0 &&
        masterData?.nextOrderNumber === `BVL-${year}-0001` &&
        masterData?.nextInvoiceNumber === 'BVL/INV/26-27/0001' &&
        masterData?.nextCreditNoteNumber === 'BVL/CN/26-27/0001' &&
        db.getCatalog().products.length > 0 &&
        db.getConfig().masterSuperAdmins.length >= 2;

      const mysqlTablesClearedOk = [
        'DELETE FROM bvl_gst_credit_notes',
        'DELETE FROM bvl_gst_invoices',
        'DELETE FROM bvl_warranties',
        'DELETE FROM bvl_care_kits',
        'DELETE FROM bvl_hot_stamping_vectors',
        'DELETE FROM bvl_carts',
        'DELETE FROM bvl_orders'
      ].every((stmt) => executedSql.includes(stmt)) &&
        executedSql.some((s) => s.includes('INSERT INTO bvl_app_state')) &&
        executedSql.includes('COMMIT');

      const settingsSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/StoreManagementSettings.tsx'),
        'utf-8'
      );
      const uiWiredOk =
        settingsSrc.includes('/api/admin/reset-transactional-data') &&
        settingsSrc.includes('Reset Sandbox Orders') &&
        settingsSrc.includes('Confirm Permanent Reset');

      if (
        freshSeedCleanOk &&
        hadBeforeReset &&
        guestResetRes.status === 401 &&
        nonMasterRes.status === 403 &&
        clearedStateOk &&
        mysqlTablesClearedOk &&
        uiWiredOk
      ) {
        results.push({
          test: 'Zero Demo Transactional Seeds on Fresh Boot & Master Admin Sandbox Reset',
          status: 'PASS',
          message: `Verified clean empty fresh-boot transactional arrays, 401/403 RBAC guards, atomic clearing across memory/disk/all 7 MySQL tables + bvl_app_state, sequence reset to ${masterData.nextOrderNumber} & ${masterData.nextInvoiceNumber}, and confirmation-guarded Store Management UI.`
        });
      } else {
        results.push({
          test: 'Zero Demo Transactional Seeds on Fresh Boot & Master Admin Sandbox Reset',
          status: 'FAIL',
          message: `freshSeed=${freshSeedCleanOk}, hadBefore=${hadBeforeReset}, guest=${guestResetRes.status}, nonMaster=${nonMasterRes.status}, cleared=${clearedStateOk}, mysql=${mysqlTablesClearedOk}, ui=${uiWiredOk}`
        });
      }
    } finally {
      (mysqlAdapter as any).isConnected = origIsConnected;
      (mysqlAdapter as any).resetTransactionalData = origResetMysql;
      await new Promise<void>((resolve) => resetServer.close(() => resolve()));
      (db as any).state = preStateClone;
      if (preDbRaw !== null) fs.writeFileSync(dbFile, preDbRaw, 'utf-8');
    }
  } catch (e: any) {
    results.push({
      test: 'Zero Demo Transactional Seeds on Fresh Boot & Master Admin Sandbox Reset',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST: Structured Sequential SKU Generation (Category + Product Type -> BVL-<CAT>-<TYPE>-<NN>)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;
    const preStateClone = structuredClone((db as any).state);
    const preCatalogClone = structuredClone((db as any).catalogCache);

    const skuApp = express();
    skuApp.use(express.json());
    skuApp.use('/api', apiRouter);
    const skuServer = await new Promise<any>((resolve) => {
      const s = skuApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (skuServer.address() as any).port;

    try {
      const existingProducts = db.getCatalog().products;

      // 1. Unit assertions for canonical Bharatvarsh Category + Product Type sequential SKUs
      const menBeltNext = generateSequentialSku('men', 'Leather Belts', existingProducts);
      const menWalNext = generateSequentialSku('men', 'Wallets', existingProducts);
      const womPurseNext = generateSequentialSku('women', 'Purses', existingProducts);
      const womToteFirst = generateSequentialSku('women', 'Tote Bags', existingProducts);
      const trvBackNext = generateSequentialSku('travell', 'Backpacks', existingProducts);
      const trvDuffleFirst = generateSequentialSku('travell', 'Duffle Bags', existingProducts);
      const customTypeFirst = generateSequentialSku('bespoke', 'Leather Cigar Cases', existingProducts);
      const skipReservedNext = generateSequentialSku('men', 'Wallets', existingProducts, {
        extraReservedSkus: ['BVL-MEN-WAL-02']
      });

      const unitCodesOk =
        getCategorySkuCode('travell') === 'TRV' &&
        getProductTypeSkuCode('Leather Belts') === 'BLT' &&
        menBeltNext === 'BVL-MEN-BLT-02' &&
        menWalNext === 'BVL-MEN-WAL-02' &&
        womPurseNext === 'BVL-WOM-PRS-02' &&
        womToteFirst === 'BVL-WOM-TOT-01' &&
        trvBackNext === 'BVL-TRV-BPK-02' &&
        trvDuffleFirst === 'BVL-TRV-DFL-01' &&
        customTypeFirst === 'BVL-BSP-CIG-01' &&
        skipReservedNext === 'BVL-MEN-WAL-03';

      // 2. Backend API auto-generates sequential SKU + colour variant prefix when sku is omitted
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const currentCatalog = structuredClone(db.getRawCatalog());
      currentCatalog.products.push({
        id: 'prod-auto-sku-test',
        category: 'men',
        productType: 'Wallets',
        name: 'The Deccan Slim Card Wallet',
        sku: '',
        price: 4900,
        currency: 'INR',
        description: 'Auto SKU test wallet',
        features: ['Full-grain leather'],
        images: ['/assets/images/product_men_belt_wallet_1794461808951.jpg'],
        image: '/assets/images/product_men_belt_wallet_1794461808951.jpg',
        hsnCode: '4202',
        solutionEngine: 'EVERYDAY_CARRY',
        inStock: true,
        colorVariants: [
          {
            id: 'var-auto-sku-cog',
            variantSku: '',
            colorName: 'Cognac Tan',
            colorHex: '#8B4513',
            puneStock: 5,
            mumbaiStock: 5,
            isDefault: true
          }
        ]
      });

      const saveRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ catalog: currentCatalog })
      });
      const saveJson: any = await saveRes.json();
      const createdProd = (saveJson?.catalog?.products || []).find((p: any) => p.id === 'prod-auto-sku-test');
      const backendAutoOk =
        saveRes.status === 200 &&
        createdProd?.sku === 'BVL-MEN-WAL-02' &&
        createdProd?.colorVariants?.[0]?.variantSku === 'BVL-MEN-WAL-02-COG';

      // 3. CatalogManager UI wiring check (no random BVL-NEW-, live auto-SKU wired)
      const catalogMgrSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/CatalogManager.tsx'),
        'utf-8'
      );
      const uiWiredOk =
        catalogMgrSrc.includes('generateSequentialSku') &&
        catalogMgrSrc.includes('syncAutoSku') &&
        catalogMgrSrc.includes('Auto-SKU') &&
        !catalogMgrSrc.includes('BVL-NEW-');

      if (unitCodesOk && backendAutoOk && uiWiredOk) {
        results.push({
          test: 'Structured Sequential SKU Generation (Category + Product Type)',
          status: 'PASS',
          message: `Verified BVL-<CAT>-<TYPE>-<NN> rules (${menBeltNext}, ${womToteFirst}, ${trvDuffleFirst}, ${customTypeFirst}), collision skipping (${skipReservedNext}), backend auto-SKU + variant sync (${createdProd.sku} / ${createdProd.colorVariants[0].variantSku}), and CatalogManager live UI wiring.`
        });
      } else {
        results.push({
          test: 'Structured Sequential SKU Generation (Category + Product Type)',
          status: 'FAIL',
          message: `unitCodesOk=${unitCodesOk} (${menBeltNext}/${menWalNext}/${womToteFirst}/${customTypeFirst}/${skipReservedNext}), backendAutoOk=${backendAutoOk} (${saveRes.status}/${createdProd?.sku}/${createdProd?.colorVariants?.[0]?.variantSku}), uiWiredOk=${uiWiredOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => skuServer.close(() => resolve()));
      (db as any).state = preStateClone;
      (db as any).catalogCache = preCatalogClone;
      if (preDbRaw !== null) fs.writeFileSync(dbFile, preDbRaw, 'utf-8');
      if (preCatalogRaw !== null) fs.writeFileSync(catalogFile, preCatalogRaw, 'utf-8');
    }
  } catch (e: any) {
    results.push({
      test: 'Structured Sequential SKU Generation (Category + Product Type)',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST: GST Compliance & Accounting (Buyer GSTIN Checksum, 6-Column Credit Note Parity, Monthly GSTR-1 Excel/CSV Export)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preStateClone = structuredClone((db as any).state);

    const gstApp = express();
    gstApp.use(express.json());
    gstApp.use('/api', apiRouter);
    const gstServer = await new Promise<any>((resolve) => {
      const s = gstApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (gstServer.address() as any).port;

    try {
      // 1. Unit verification of Mod-36 GSTIN checksum & Indian checkout fields validation
      const mhPrefix = '27AAACB1234F1Z';
      const mhValidGstin = `${mhPrefix}${computeGstinCheckDigit(mhPrefix)}`;
      const kaPrefix = '29AABCT1332L1Z';
      const kaValidGstin = `${kaPrefix}${computeGstinCheckDigit(kaPrefix)}`;
      const badChecksumGstin = `${mhPrefix}${mhValidGstin.endsWith('0') ? '1' : '0'}`;

      const validMhCheck = validateIndianGstin(mhValidGstin);
      const validKaCheck = validateIndianGstin(kaValidGstin);
      const badChecksumCheck = validateIndianGstin(badChecksumGstin);
      const badStateCheck = validateIndianGstin('99AAACB1234F1Z5');
      const missingCompanyValidation = validateIndianCheckoutFields({
        fullName: 'Vikram Deshmukh',
        email: 'vikram@deshmukh-holdings.in',
        phone: '+91 9822011223',
        street: '14 Koregaon Park Lane 5',
        city: 'Pune',
        state: 'Maharashtra',
        pincode: '411001',
        buyerGstin: mhValidGstin,
        buyerCompanyName: ''
      });

      const gstinValidationOk =
        validMhCheck.valid &&
        validMhCheck.stateCode === '27' &&
        validMhCheck.stateName === 'Maharashtra' &&
        validKaCheck.valid &&
        validKaCheck.stateCode === '29' &&
        validKaCheck.stateName === 'Karnataka' &&
        !badChecksumCheck.valid &&
        !badStateCheck.valid &&
        !missingCompanyValidation.valid &&
        Boolean(missingCompanyValidation.errors.buyerCompanyName);

      // 2. Reject invalid GSTIN checksum at POST /api/checkout/place-order (HTTP 400)
      const catalogProducts = db.getCatalog().products;
      const sampleProd = catalogProducts.find((p: any) => p.sku === 'BVL-MEN-BLT-01') || catalogProducts[0];

      const invalidGstinOrderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Vikram Deshmukh',
          customerEmail: 'vikram@deshmukh-holdings.in',
          customerPhone: '+91 9822011223',
          shippingAddress: {
            street: '14 Koregaon Park Lane 5',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          },
          buyerCompanyName: 'Deshmukh Holdings Pvt Ltd',
          buyerGstin: badChecksumGstin,
          paymentGateway: 'RAZORPAY',
          items: [
            {
              productId: sampleProd.id,
              productName: sampleProd.name,
              sku: sampleProd.sku,
              category: sampleProd.category,
              quantity: 1,
              unitPrice: sampleProd.price
            }
          ]
        })
      });
      const invalidGstinRejected = invalidGstinOrderRes.status === 400;

      // 3. Place a B2B intra-state (Maharashtra -> CGST+SGST) order with valid GSTIN
      const b2bOrderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Vikram Deshmukh',
          customerEmail: 'vikram@deshmukh-holdings.in',
          customerPhone: '+91 9822011223',
          shippingAddress: {
            street: '14 Koregaon Park Lane 5',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411001',
            country: 'India'
          },
          buyerCompanyName: 'Deshmukh Holdings Pvt Ltd',
          buyerGstin: mhValidGstin,
          paymentGateway: 'RAZORPAY',
          items: [
            {
              productId: sampleProd.id,
              productName: sampleProd.name,
              sku: sampleProd.sku,
              category: sampleProd.category,
              quantity: 2,
              unitPrice: sampleProd.price
            }
          ]
        })
      });
      const b2bOrderJson: any = await b2bOrderRes.json();
      const b2bOrder = b2bOrderJson?.order;
      const b2bInvoice = b2bOrder
        ? db.getInvoices().find((inv) => inv.orderId === b2bOrder.id)
        : undefined;

      // 4. Place a B2C inter-state (Karnataka -> IGST) order without GSTIN
      const b2cOrderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Ananya Rao',
          customerEmail: 'ananya.rao@example.in',
          customerPhone: '+91 9845011223',
          shippingAddress: {
            street: '22 Indiranagar 100ft Rd',
            city: 'Bengaluru',
            state: 'Karnataka',
            pincode: '560038',
            country: 'India'
          },
          paymentGateway: 'RAZORPAY',
          items: [
            {
              productId: sampleProd.id,
              productName: sampleProd.name,
              sku: sampleProd.sku,
              category: sampleProd.category,
              quantity: 1,
              unitPrice: sampleProd.price
            }
          ]
        })
      });
      const b2cOrderJson: any = await b2cOrderRes.json();
      const b2cOrder = b2cOrderJson?.order;
      const b2cInvoice = b2cOrder
        ? db.getInvoices().find((inv) => inv.orderId === b2cOrder.id)
        : undefined;

      // Verify Tax Invoice HTML & PDF render Buyer Company + GSTIN + ITC badge
      const storeCfg = db.getConfig();
      const taxHtml = b2bInvoice ? renderTaxInvoiceHtml(b2bInvoice, b2bOrder, storeCfg) : '';
      const taxPdfText = b2bInvoice ? renderTaxInvoicePdf(b2bInvoice, b2bOrder, storeCfg).toString('latin1') : '';
      const b2bInvoiceOk =
        b2bOrderRes.status === 201 &&
        b2cOrderRes.status === 201 &&
        b2bOrder?.buyerCompanyName === 'Deshmukh Holdings Pvt Ltd' &&
        b2bOrder?.buyerGstin === mhValidGstin &&
        b2bInvoice?.buyerCompanyName === 'Deshmukh Holdings Pvt Ltd' &&
        b2bInvoice?.customerGstin === mhValidGstin &&
        !b2cInvoice?.customerGstin &&
        (b2cInvoice?.igstAmount || 0) > 0 &&
        (b2bInvoice?.cgstAmount || 0) > 0 &&
        (b2bInvoice?.sgstAmount || 0) > 0 &&
        taxHtml.includes('Deshmukh Holdings Pvt Ltd') &&
        taxHtml.includes(mhValidGstin) &&
        taxHtml.includes('Input Tax Credit') &&
        taxPdfText.includes('%PDF-1.4') &&
        taxPdfText.includes(mhValidGstin) &&
        taxPdfText.includes('Deshmukh Holdings Pvt Ltd');

      // 5. Issue a Credit Note on the B2B invoice via RMA and verify 6-column tabular Credit Note HTML & PDF parity
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const rmaRes = await fetch(`http://127.0.0.1:${port}/api/erp/rma/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          orderId: b2bOrder.id,
          customerId: b2bOrder.customerId,
          reason: 'Corporate colour exchange return',
          restockInWarehouse: true
        })
      });
      const rmaJson: any = await rmaRes.json();
      const creditNote = rmaJson?.creditNote;

      const cnHtml = creditNote ? renderCreditNoteHtml(creditNote, b2bInvoice, b2bOrder, storeCfg) : '';
      const cnPdfBuf = creditNote ? renderCreditNotePdf(creditNote, b2bInvoice, b2bOrder, storeCfg) : Buffer.alloc(0);
      const cnPdfText = cnPdfBuf.toString('latin1');

      const creditNoteParityOk =
        rmaRes.status === 200 &&
        Boolean(creditNote?.creditNoteNumber) &&
        cnHtml.includes('Particular &amp; Original Supply Reference') &&
        cnHtml.includes('Qty') &&
        cnHtml.includes('Rate') &&
        cnHtml.includes('Taxable Reversed') &&
        cnHtml.includes('Tax Reversed') &&
        cnHtml.includes('Credit Total') &&
        cnHtml.includes('Deshmukh Holdings Pvt Ltd') &&
        cnHtml.includes(mhValidGstin) &&
        cnHtml.includes('Section 34') &&
        Boolean(b2bInvoice) &&
        cnHtml.includes(b2bInvoice!.invoiceNumber) &&
        cnPdfText.includes('%PDF-1.4') &&
        cnPdfText.includes(' re f') &&
        cnPdfText.includes(' re S') &&
        cnPdfText.includes('Particular & Original Supply Reference') &&
        cnPdfText.includes('Section 34') &&
        cnPdfText.includes(mhValidGstin);

      // 6. Verify Monthly GSTR-1 Summary, Multi-Sheet Excel (.xlsx), CSV Tally Register, and RBAC
      const period = getIstYearMonth(b2bInvoice?.invoiceDate);
      const unauthExportRes = await fetch(
        `http://127.0.0.1:${port}/api/admin/reports/gstr1-export?month=${period}&format=xlsx`
      );
      const summaryRes = await fetch(
        `http://127.0.0.1:${port}/api/admin/reports/gstr1-summary?month=${period}`,
        { headers: { Authorization: `Bearer ${adminJwt}` } }
      );
      const summaryJson: any = await summaryRes.json();

      const xlsxRes = await fetch(
        `http://127.0.0.1:${port}/api/admin/reports/gstr1-export?month=${period}&format=xlsx`,
        { headers: { Authorization: `Bearer ${adminJwt}` } }
      );
      const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
      const wb = XLSX.read(xlsxBuf, { type: 'buffer' });
      const expectedSheets = [
        'GSTR1_Summary',
        'B2B_Invoices',
        'B2C_Invoices',
        'B2CS_State_Summary',
        'Credit_Notes_CDNR_CDNUR',
        'HSN_Summary',
        'Tally_Sales_Register'
      ];
      const allSheetsPresent = expectedSheets.every((name) => wb.SheetNames.includes(name));
      const b2bRows: any[] = XLSX.utils.sheet_to_json(wb.Sheets['B2B_Invoices'] || {});
      const b2cRows: any[] = XLSX.utils.sheet_to_json(wb.Sheets['B2C_Invoices'] || {});
      const cnRows: any[] = XLSX.utils.sheet_to_json(wb.Sheets['Credit_Notes_CDNR_CDNUR'] || {});
      const hsnRows: any[] = XLSX.utils.sheet_to_json(wb.Sheets['HSN_Summary'] || {});
      const tallyRows: any[] = XLSX.utils.sheet_to_json(wb.Sheets['Tally_Sales_Register'] || {});

      const csvRes = await fetch(
        `http://127.0.0.1:${port}/api/admin/reports/gstr1-export?month=${period}&format=csv`,
        { headers: { Authorization: `Bearer ${adminJwt}` } }
      );
      const csvText = await csvRes.text();

      const gstr1ExportOk =
        unauthExportRes.status === 401 &&
        summaryRes.status === 200 &&
        summaryJson?.summary?.b2bCount >= 1 &&
        summaryJson?.summary?.b2cCount >= 1 &&
        summaryJson?.summary?.creditNoteCount >= 1 &&
        summaryJson?.summary?.cdnrCount >= 1 &&
        xlsxRes.status === 200 &&
        allSheetsPresent &&
        b2bRows.some((r) => r['GSTIN/UIN of Recipient'] === mhValidGstin) &&
        b2cRows.some((r) => r['Invoice Number'] === b2cInvoice?.invoiceNumber) &&
        cnRows.some(
          (r) =>
            r['Note Number'] === creditNote.creditNoteNumber &&
            r['Note Category'] === 'CDNR (B2B)'
        ) &&
        hsnRows.length >= 1 &&
        tallyRows.length >= 3 &&
        csvRes.status === 200 &&
        csvText.includes(mhValidGstin) &&
        csvText.includes(creditNote.creditNoteNumber) &&
        csvText.includes('Credit Note');

      if (gstinValidationOk && invalidGstinRejected && b2bInvoiceOk && creditNoteParityOk && gstr1ExportOk) {
        results.push({
          test: 'GST Compliance & Accounting (Buyer GSTIN Checksum, 6-Column Credit Note & GSTR-1 Export)',
          status: 'PASS',
          message: `Verified Mod-36 GSTIN validation (${mhValidGstin}), B2B checkout & Tax Invoice ITC rendering, 6-column tabular Credit Note HTML/PDF parity (${creditNote.creditNoteNumber}), and 7-sheet Monthly GSTR-1 Excel + Tally CSV export for ${period}.`
        });
      } else {
        results.push({
          test: 'GST Compliance & Accounting (Buyer GSTIN Checksum, 6-Column Credit Note & GSTR-1 Export)',
          status: 'FAIL',
          message: `gstinValidationOk=${gstinValidationOk}, invalidGstinRejected=${invalidGstinRejected}, b2bInvoiceOk=${b2bInvoiceOk}, creditNoteParityOk=${creditNoteParityOk}, gstr1ExportOk=${gstr1ExportOk} (sheets=${wb.SheetNames.join(',')}, rma=${rmaRes.status})`
        });
      }
    } finally {
      await new Promise<void>((resolve) => gstServer.close(() => resolve()));
      (db as any).state = preStateClone;
      if (preDbRaw !== null) fs.writeFileSync(dbFile, preDbRaw, 'utf-8');
    }
  } catch (e: any) {
    results.push({
      test: 'GST Compliance & Accounting (Buyer GSTIN Checksum, 6-Column Credit Note & GSTR-1 Export)',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST: Catalogue & Operations Efficiency (Bulk Excel/CSV Import-Export, Variant Low-Stock Alerts & Monogram Production Sheet)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/server/catalog.json');
    const preDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;
    const preStateClone = structuredClone((db as any).state);
    const preCatalogClone = structuredClone((db as any).catalogCache);
    resetLowStockAlertCooldownForTests();

    const opsApp = express();
    opsApp.use(express.json({ limit: '15mb' }));
    opsApp.use('/api', apiRouter);
    const opsServer = await new Promise<any>((resolve) => {
      const s = opsApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (opsServer.address() as any).port;

    try {
      const adminJwt = signSessionJwt({
        sub: 'uid_master_sunil',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Chainani',
        role: 'STORE_MANAGER'
      });
      const patronJwt = signSessionJwt({
        sub: 'uid_patron_ops_test',
        email: 'patron.ops@example.in',
        name: 'Patron Ops',
        role: 'PATRON'
      });

      // 1. RBAC + Bulk Catalogue Export (.xlsx & .csv)
      const unauthExport = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog/export?format=xlsx`);
      const patronExport = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog/export?format=xlsx`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const exportXlsxRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog/export?format=xlsx`, {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const exportXlsxBuf = Buffer.from(await exportXlsxRes.arrayBuffer());
      const wb = XLSX.read(exportXlsxBuf, { type: 'buffer' });
      const exportedRows: any[] = XLSX.utils.sheet_to_json(wb.Sheets['Catalogue_Inventory'] || {});

      const exportCsvRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog/export?format=csv`, {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const exportCsvText = await exportCsvRes.text();

      const bulkExportOk =
        unauthExport.status === 401 &&
        patronExport.status === 403 &&
        exportXlsxRes.status === 200 &&
        wb.SheetNames.includes('Catalogue_Inventory') &&
        wb.SheetNames.includes('Import_Instructions') &&
        exportedRows.length >= 1 &&
        exportCsvRes.status === 200 &&
        exportCsvText.includes('Warranty Option') &&
        exportCsvText.includes('Pune Stock');

      // 2. Bulk Catalogue Dry-Run + Commit Import (updates price, offer price, warranty, stock -> triggers low-stock variant)
      const targetRow = structuredClone(exportedRows[0]);
      const originalSku = String(targetRow['SKU']);
      const originalVariantSku = String(targetRow['Variant SKU'] || '');
      const nextPrice = Number(targetRow['MRP / Price (INR)']) + 500;
      const nextOffer = nextPrice - 300;
      targetRow['MRP / Price (INR)'] = nextPrice;
      targetRow['Offer Price (INR)'] = nextOffer;
      targetRow['Warranty Option'] = '5-Year Heirloom Leather & Hardware Warranty';
      targetRow['Pune Stock'] = 1;
      targetRow['Mumbai Stock'] = 0;
      targetRow['Safety Stock'] = 10;

      const importWb = XLSX.utils.book_new();
      const importWs = XLSX.utils.json_to_sheet([targetRow]);
      XLSX.utils.book_append_sheet(importWb, importWs, 'Catalogue_Inventory');
      const importBuf = XLSX.write(importWb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      const fileBase64 = importBuf.toString('base64');

      const dryRunRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ fileBase64, filename: 'bulk-update.xlsx', dryRun: true })
      });
      const dryRunJson: any = await dryRunRes.json();

      const commitRes = await fetch(`http://127.0.0.1:${port}/api/store-management/catalog/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ fileBase64, filename: 'bulk-update.xlsx', dryRun: false })
      });
      const commitJson: any = await commitRes.json();

      const updatedProd = db.getCatalog().products.find((p: any) => p.sku === originalSku);
      const updatedInv = db.getInventory().find((i) => i.sku === originalSku);
      const updatedVar = originalVariantSku
        ? updatedProd?.colorVariants?.find((v: any) => v.variantSku === originalVariantSku)
        : undefined;

      const bulkImportOk =
        dryRunRes.status === 200 &&
        dryRunJson?.result?.dryRun === true &&
        dryRunJson?.result?.productsUpdated === 1 &&
        commitRes.status === 200 &&
        commitJson?.result?.dryRun === false &&
        updatedProd?.price === nextPrice &&
        updatedProd?.offerPrice === nextOffer &&
        updatedProd?.warrantyOption === '5-Year Heirloom Leather & Hardware Warranty' &&
        updatedInv?.safetyStock === 10 &&
        (originalVariantSku ? updatedVar?.puneStock === 1 && updatedVar?.mumbaiStock === 0 : true);

      // 3. Variant-Level Low-Stock Alert Detection + Manual Store Manager Email Alert Dispatch
      const invRes = await fetch(`http://127.0.0.1:${port}/api/erp/inventory`, {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const invJson: any = await invRes.json();
      const lowVariants = invJson?.lowStockAlerts?.lowStockVariants || [];
      const variantFlagged = originalVariantSku
        ? lowVariants.some((v: any) => v.variantSku === originalVariantSku && v.totalStock === 1)
        : (invJson?.lowStockAlerts?.lowStockSkus || []).some((s: any) => s.sku === originalSku);

      const notifyRes = await fetch(`http://127.0.0.1:${port}/api/erp/inventory/notify-low-stock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` }
      });
      const notifyJson: any = await notifyRes.json();
      const lowStockAlertOk =
        invRes.status === 200 &&
        variantFlagged &&
        notifyRes.status === 200 &&
        notifyJson?.sent === true &&
        Array.isArray(notifyJson?.recipients) &&
        notifyJson.recipients.includes('sunilchain@gmail.com');

      // 4. Bespoke Monogram Production Sheet Export (JSON queue + HTML + Binary PDF + RBAC)
      const monogramProd = db.getCatalog().products[0];
      const monogramVar = monogramProd.colorVariants?.[0];
      const monoOrderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Aarav Kulkarni',
          customerEmail: 'aarav.kulkarni@example.in',
          customerPhone: '+91 9823011223',
          shippingAddress: {
            street: '7 Prabhat Road, Deccan',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411004',
            country: 'India'
          },
          paymentGateway: 'RAZORPAY',
          items: [
            {
              productId: monogramProd.id,
              productName: monogramProd.name,
              sku: monogramProd.sku,
              variantId: monogramVar?.id,
              variantSku: monogramVar?.variantSku,
              colorName: monogramVar?.colorName,
              colorHex: monogramVar?.colorHex,
              category: monogramProd.category,
              quantity: 1,
              unitPrice: monogramProd.price,
              customization: {
                monogramInitials: 'A.K.',
                foilType: 'GOLD_FOIL',
                placement: 'Lower Right Front'
              }
            }
          ]
        })
      });
      const monoOrderJson: any = await monoOrderRes.json();
      const monoOrderNum = monoOrderJson?.order?.orderNumber || '';

      const unauthSheet = await fetch(`http://127.0.0.1:${port}/api/erp/monograms/production-sheet?format=pdf`);
      const patronSheet = await fetch(`http://127.0.0.1:${port}/api/erp/monograms/production-sheet?format=pdf`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const monoQueueRes = await fetch(`http://127.0.0.1:${port}/api/erp/monograms?date=all&status=pending`, {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const monoQueueJson: any = await monoQueueRes.json();

      const monoHtmlRes = await fetch(
        `http://127.0.0.1:${port}/api/erp/monograms/production-sheet?date=all&status=pending&format=html`,
        { headers: { Authorization: `Bearer ${adminJwt}` } }
      );
      const monoHtml = await monoHtmlRes.text();

      const monoPdfRes = await fetch(
        `http://127.0.0.1:${port}/api/erp/monograms/production-sheet?date=all&status=pending&format=pdf`,
        { headers: { Authorization: `Bearer ${adminJwt}` } }
      );
      const monoPdfText = Buffer.from(await monoPdfRes.arrayBuffer()).toString('latin1');

      const monogramSheetOk =
        monoOrderRes.status === 201 &&
        unauthSheet.status === 401 &&
        patronSheet.status === 403 &&
        monoQueueRes.status === 200 &&
        monoQueueJson?.jobs?.some((j: any) => j.orderNumber === monoOrderNum && j.monogramText === 'A.K.' && j.foilStyle === 'GOLD_FOIL') &&
        monoHtmlRes.status === 200 &&
        monoHtml.includes('A.K.') &&
        monoHtml.includes('24K Gold Foil') &&
        monoHtml.includes('Lower Right Front') &&
        monoHtml.includes(monoOrderNum) &&
        monoPdfRes.status === 200 &&
        monoPdfText.includes('%PDF-1.4') &&
        monoPdfText.includes('BESPOKE MONOGRAM') &&
        monoPdfText.includes('A.K.') &&
        monoPdfText.includes(monoOrderNum);

      if (bulkExportOk && bulkImportOk && lowStockAlertOk && monogramSheetOk) {
        results.push({
          test: 'Catalogue & Operations Efficiency (Bulk Excel/CSV Sync, Variant Low-Stock Alerts & Monogram Sheet PDF)',
          status: 'PASS',
          message: `Verified Bulk Catalogue .xlsx/.csv export & dry-run/commit import (${originalSku}), variant low-stock detection & Store Manager email dispatch, and Bespoke Monogram Production Sheet PDF/HTML (${monoOrderNum}, A.K., 24K Gold Foil).`
        });
      } else {
        results.push({
          test: 'Catalogue & Operations Efficiency (Bulk Excel/CSV Sync, Variant Low-Stock Alerts & Monogram Sheet PDF)',
          status: 'FAIL',
          message: `bulkExportOk=${bulkExportOk}, bulkImportOk=${bulkImportOk}, lowStockAlertOk=${lowStockAlertOk}, monogramSheetOk=${monogramSheetOk} (monoOrder=${monoOrderRes.status})`
        });
      }
    } finally {
      await new Promise<void>((resolve) => opsServer.close(() => resolve()));
      (db as any).state = preStateClone;
      (db as any).catalogCache = preCatalogClone;
      if (preDbRaw !== null) fs.writeFileSync(dbFile, preDbRaw, 'utf-8');
      if (preCatalogRaw !== null) fs.writeFileSync(catalogFile, preCatalogRaw, 'utf-8');
      resetLowStockAlertCooldownForTests();
    }
  } catch (e: any) {
    results.push({
      test: 'Catalogue & Operations Efficiency (Bulk Excel/CSV Sync, Variant Low-Stock Alerts & Monogram Sheet PDF)',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 102: Storefront & Patron Conversion (Guest Order Tracking, Verified Reviews + Moderation & Back-in-Stock Alerts)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const catalogFile = path.resolve(process.cwd(), 'src/data/catalog.json');
    const preDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preCatalogRaw = fs.existsSync(catalogFile) ? fs.readFileSync(catalogFile, 'utf-8') : null;
    const preStateClone = JSON.parse(JSON.stringify((db as any).state));
    const preCatalogClone = JSON.parse(JSON.stringify((db as any).catalogCache));

    const convApp = express();
    convApp.use(express.json({ limit: '10mb' }));
    convApp.use('/api', apiRouter);
    const convServer = await new Promise<http.Server>((resolve) => {
      const s = convApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    const uploadedTestFiles: string[] = [];

    try {
      const port = (convServer.address() as any).port;
      const adminJwt = signSessionJwt({
        sub: 'admin_conv_test',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Master Admin',
        role: 'STORE_MANAGER'
      });
      const patronJwt = signSessionJwt({
        sub: 'patron_conv_test',
        email: 'meera.joshi@example.in',
        name: 'Meera Joshi',
        role: 'PATRON'
      });

      const testProd = db.getCatalog().products[0];
      const testVar = testProd.colorVariants?.[0];

      // 1. Place order & verify Guest Order Tracking (Email + Phone + Anti-Enumeration + PII Masking)
      const orderRes = await fetch(`http://127.0.0.1:${port}/api/checkout/place-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: 'Meera Joshi',
          customerEmail: 'meera.joshi@example.in',
          customerPhone: '+91 9823099887',
          shippingAddress: {
            street: '42 Secret Street Lane, Shivajinagar',
            city: 'Pune',
            state: 'Maharashtra',
            pincode: '411005',
            country: 'India'
          },
          paymentGateway: 'RAZORPAY',
          items: [
            {
              productId: testProd.id,
              productName: testProd.name,
              sku: testProd.sku,
              variantId: testVar?.id,
              variantSku: testVar?.variantSku,
              colorName: testVar?.colorName,
              colorHex: testVar?.colorHex,
              category: testProd.category,
              quantity: 1,
              unitPrice: testProd.price
            }
          ]
        })
      });
      const orderJson: any = await orderRes.json();
      const placedOrderId = orderJson?.order?.id;
      const placedOrderNum = orderJson?.order?.orderNumber;

      const trackEmailRes = await fetch(`http://127.0.0.1:${port}/api/orders/track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderNumber: placedOrderNum, contact: 'meera.joshi@example.in' })
      });
      const trackEmailRaw = await trackEmailRes.text();
      const trackEmailJson: any = JSON.parse(trackEmailRaw);

      const trackPhoneRes = await fetch(`http://127.0.0.1:${port}/api/orders/track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderNumber: placedOrderNum, contact: '9823099887' })
      });
      const trackWrongContactRes = await fetch(`http://127.0.0.1:${port}/api/orders/track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderNumber: placedOrderNum, contact: 'other@example.in' })
      });
      const trackWrongContactJson: any = await trackWrongContactRes.json();
      const trackUnknownOrderRes = await fetch(`http://127.0.0.1:${port}/api/orders/track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderNumber: 'BVL-9999-9999', contact: 'other@example.in' })
      });
      const trackUnknownOrderJson: any = await trackUnknownOrderRes.json();

      const guestTrackingOk =
        orderRes.status === 201 &&
        trackEmailRes.status === 200 &&
        trackEmailJson?.tracking?.orderNumber === placedOrderNum &&
        trackEmailJson?.tracking?.patronFirstName === 'Meera' &&
        trackEmailJson?.tracking?.destinationCity === 'Pune' &&
        trackEmailJson?.tracking?.milestones?.length === 4 &&
        !trackEmailRaw.includes('42 Secret Street Lane') &&
        trackPhoneRes.status === 200 &&
        trackWrongContactRes.status === 404 &&
        trackUnknownOrderRes.status === 404 &&
        trackWrongContactJson?.error === trackUnknownOrderJson?.error;

      // 2. Verified Patron Reviews, Patina Photo Upload & Staff Moderation
      const preDeliverEligRes = await fetch(
        `http://127.0.0.1:${port}/api/reviews/eligibility?productId=${encodeURIComponent(testProd.id)}`,
        { headers: { Authorization: `Bearer ${patronJwt}` } }
      );
      const preDeliverElig: any = await preDeliverEligRes.json();
      const preDeliverSubmitRes = await fetch(`http://127.0.0.1:${port}/api/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({
          productId: testProd.id,
          rating: 5,
          title: 'Early attempt',
          comment: 'Trying to submit before delivery should be blocked.'
        })
      });

      // Mark order DELIVERED via ERP endpoint
      const deliverRes = await fetch(
        `http://127.0.0.1:${port}/api/erp/orders/${encodeURIComponent(placedOrderId)}/status`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
          body: JSON.stringify({ status: 'DELIVERED' })
        }
      );

      const postDeliverEligRes = await fetch(
        `http://127.0.0.1:${port}/api/reviews/eligibility?productId=${encodeURIComponent(testProd.id)}`,
        { headers: { Authorization: `Bearer ${patronJwt}` } }
      );
      const postDeliverElig: any = await postDeliverEligRes.json();

      // Reject forged non-image bytes on patina upload; accept valid 1x1 PNG
      const forgedUploadRes = await fetch(`http://127.0.0.1:${port}/api/reviews/upload-photo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({
          dataUrl: `data:image/png;base64,${Buffer.from('not-a-real-png-payload').toString('base64')}`,
          filename: 'fake.png'
        })
      });
      const tinyPngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const validUploadRes = await fetch(`http://127.0.0.1:${port}/api/reviews/upload-photo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({
          dataUrl: `data:image/png;base64,${tinyPngBase64}`,
          filename: 'my-patina.png'
        })
      });
      const validUploadJson: any = await validUploadRes.json();
      if (validUploadJson?.url) {
        const fname = path.basename(validUploadJson.url);
        uploadedTestFiles.push(path.join(ensurePersistentUploadDirs(resolvePersistentUploadsDir()).imagesDir, fname));
      }

      const submitRevRes = await fetch(`http://127.0.0.1:${port}/api/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
        body: JSON.stringify({
          productId: testProd.id,
          rating: 5,
          title: 'Rich amber patina after daily carry',
          comment: 'The saddle stitching and solid brass hardware feel truly heirloom grade.',
          patinaAgeLabel: '6 Months Patina',
          photoUrls: validUploadJson?.url ? [validUploadJson.url] : []
        })
      });
      const submitRevJson: any = await submitRevRes.json();
      const reviewId = submitRevJson?.review?.id;

      // Pending review must NOT appear publicly yet
      const pubBeforeRes = await fetch(
        `http://127.0.0.1:${port}/api/reviews?productId=${encodeURIComponent(testProd.id)}`
      );
      const pubBeforeJson: any = await pubBeforeRes.json();

      // Patron cannot moderate (403)
      const patronModRes = await fetch(
        `http://127.0.0.1:${port}/api/admin/reviews/${encodeURIComponent(reviewId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patronJwt}` },
          body: JSON.stringify({ status: 'APPROVED' })
        }
      );

      // Staff approves review
      const staffModRes = await fetch(
        `http://127.0.0.1:${port}/api/admin/reviews/${encodeURIComponent(reviewId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
          body: JSON.stringify({ status: 'APPROVED', moderationNote: 'Verified patina photo' })
        }
      );

      const pubAfterRes = await fetch(
        `http://127.0.0.1:${port}/api/reviews?productId=${encodeURIComponent(testProd.id)}`
      );
      const pubAfterJson: any = await pubAfterRes.json();

      const reviewsOk =
        preDeliverElig?.eligible === false &&
        preDeliverSubmitRes.status === 400 &&
        deliverRes.status === 200 &&
        postDeliverElig?.eligible === true &&
        postDeliverElig?.qualifyingOrder?.orderNumber === placedOrderNum &&
        forgedUploadRes.status === 400 &&
        validUploadRes.status === 201 &&
        typeof validUploadJson?.url === 'string' &&
        validUploadJson.url.startsWith('/assets/images/') &&
        submitRevRes.status === 201 &&
        submitRevJson?.review?.status === 'PENDING' &&
        !(pubBeforeJson?.reviews || []).some((r: any) => r.id === reviewId) &&
        patronModRes.status === 403 &&
        staffModRes.status === 200 &&
        (pubAfterJson?.reviews || []).some((r: any) => r.id === reviewId && r.photoUrls?.length === 1) &&
        pubAfterJson?.summaries?.[testProd.id]?.count >= 1;

      // 3. Back-in-Stock Variant Alert & Automatic Replenishment Dispatch
      // Zero out variant stock in Pune & Mumbai first
      await fetch(`http://127.0.0.1:${port}/api/erp/inventory/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          sku: testProd.sku,
          variantSku: testVar?.variantSku,
          location: 'punePrimaryHub',
          newQty: 0
        })
      });
      await fetch(`http://127.0.0.1:${port}/api/erp/inventory/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          sku: testProd.sku,
          variantSku: testVar?.variantSku,
          location: 'mumbaiWarehouse',
          newQty: 0
        })
      });

      const subRes = await fetch(`http://127.0.0.1:${port}/api/back-in-stock/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: testProd.id,
          variantId: testVar?.id,
          variantSku: testVar?.variantSku,
          colorName: testVar?.colorName,
          email: 'waitlist.patron@example.in',
          whatsapp: '9823012345'
        })
      });
      const subJson: any = await subRes.json();
      const alertId = subJson?.alert?.id;

      // Replenish stock in Pune from 0 -> 5
      const restockRes = await fetch(`http://127.0.0.1:${port}/api/erp/inventory/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          sku: testProd.sku,
          variantSku: testVar?.variantSku,
          location: 'punePrimaryHub',
          newQty: 5
        })
      });
      const restockJson: any = await restockRes.json();

      const adminBisRes = await fetch(`http://127.0.0.1:${port}/api/admin/back-in-stock`, {
        headers: { Authorization: `Bearer ${adminJwt}` }
      });
      const adminBisJson: any = await adminBisRes.json();
      const notifiedAlert = (adminBisJson?.alerts || []).find((a: any) => a.id === alertId);

      const backInStockOk =
        subRes.status === 201 &&
        subJson?.alert?.status === 'WAITING' &&
        restockRes.status === 200 &&
        Number(restockJson?.backInStockNotified || 0) >= 1 &&
        adminBisRes.status === 200 &&
        notifiedAlert?.status === 'NOTIFIED' &&
        Boolean(notifiedAlert?.notifiedAt);

      if (guestTrackingOk && reviewsOk && backInStockOk) {
        results.push({
          test: 'Storefront & Patron Conversion (Guest Order Tracking, Verified Reviews + Moderation & Back-in-Stock Alerts)',
          status: 'PASS',
          message: `Verified Guest Order Tracking (${placedOrderNum}, masked PII, uniform 404), Verified Reviews + Patina Upload & Staff Moderation, and Back-in-Stock auto-notification on 0->5 replenishment.`
        });
      } else {
        results.push({
          test: 'Storefront & Patron Conversion (Guest Order Tracking, Verified Reviews + Moderation & Back-in-Stock Alerts)',
          status: 'FAIL',
          message: `guestTrackingOk=${guestTrackingOk}, reviewsOk=${reviewsOk}, backInStockOk=${backInStockOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => convServer.close(() => resolve()));
      for (const f of uploadedTestFiles) {
        try {
          if (fs.existsSync(f)) fs.unlinkSync(f);
        } catch {
          // ignore cleanup failure
        }
      }
      (db as any).state = preStateClone;
      (db as any).catalogCache = preCatalogClone;
      if (preDbRaw !== null) fs.writeFileSync(dbFile, preDbRaw, 'utf-8');
      if (preCatalogRaw !== null) fs.writeFileSync(catalogFile, preCatalogRaw, 'utf-8');
    }
  } catch (e: any) {
    results.push({
      test: 'Storefront & Patron Conversion (Guest Order Tracking, Verified Reviews + Moderation & Back-in-Stock Alerts)',
      status: 'FAIL',
      message: e.message
    });
  }

  // TEST 103: SEO, Discovery & Reliability (Dynamic sitemap.xml, robots.txt & Master Admin JSON/SQL Database Backups)
  try {
    const dbFile = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    const preDbRaw = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, 'utf-8') : null;
    const preStateClone = JSON.parse(JSON.stringify((db as any).state));

    const seoApp = express();
    seoApp.use(express.json());
    seoApp.use('/api', apiRouter);
    const seoServer = await new Promise<http.Server>((resolve) => {
      const s = seoApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (seoServer.address() as any).port;
      const masterAdminJwt = signSessionJwt({
        sub: 'master_backup_test',
        email: 'sunilchain@gmail.com',
        name: 'Sunil Master Admin',
        role: 'STORE_MANAGER'
      });
      const nonMasterManagerJwt = signSessionJwt({
        sub: 'regular_mgr_backup_test',
        email: 'store.mgr.nonmaster@example.in',
        name: 'Non Master Manager',
        role: 'STORE_MANAGER'
      });
      const patronJwt = signSessionJwt({
        sub: 'patron_backup_test',
        email: 'patron.backup@example.in',
        name: 'Patron User',
        role: 'PATRON'
      });

      // 1. Dynamic sitemap.xml & robots.txt verification (with XML escaping & crawler rules)
      const liveCatalog = db.getCatalog();
      const sitemap = buildSitemapXml({
        origin: 'https://bharatvarshcrafts.com',
        catalog: liveCatalog
      });
      const escapedSitemap = buildSitemapXml({
        origin: 'https://bharatvarshcrafts.com',
        catalog: {
          categories: liveCatalog.categories,
          products: [
            ...liveCatalog.products,
            {
              ...liveCatalog.products[0],
              id: 'prod-xml-escape-test',
              sku: 'BVL-XML-01',
              name: 'Heritage & <Brass> "Wallet"',
              seo: undefined
            }
          ]
        }
      });
      const robotsTxt = buildRobotsTxt('https://bharatvarshcrafts.com');
      const serverTsSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf-8');

      const firstProd = liveCatalog.products[0];
      const firstCat = liveCatalog.categories[0];

      const seoStatusUnauth = await fetch(`http://127.0.0.1:${port}/api/store-management/seo-discovery-status`);
      const seoStatusPatron = await fetch(`http://127.0.0.1:${port}/api/store-management/seo-discovery-status`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const seoStatusAdmin = await fetch(`http://127.0.0.1:${port}/api/store-management/seo-discovery-status`, {
        headers: { Authorization: `Bearer ${masterAdminJwt}` }
      });
      const seoStatusJson: any = await seoStatusAdmin.json();

      const seoDiscoveryOk =
        sitemap.xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>') &&
        sitemap.xml.includes('<loc>https://bharatvarshcrafts.com/</loc>') &&
        sitemap.xml.includes(`/?category=${encodeURIComponent(firstCat.slug || firstCat.id)}`) &&
        sitemap.xml.includes(`/?product=${encodeURIComponent(firstProd.sku || firstProd.id)}`) &&
        sitemap.xml.includes('<image:image>') &&
        !sitemap.xml.includes('/api/') &&
        escapedSitemap.xml.includes('Heritage &amp; &lt;Brass&gt; &quot;Wallet&quot;') &&
        robotsTxt.includes('Allow: /') &&
        robotsTxt.includes('Disallow: /api/') &&
        robotsTxt.includes('Disallow: /assets/knowledge-base/') &&
        robotsTxt.includes('Sitemap: https://bharatvarshcrafts.com/sitemap.xml') &&
        serverTsSrc.includes("app.get('/sitemap.xml'") &&
        serverTsSrc.includes("app.get('/robots.txt'") &&
        seoStatusUnauth.status === 401 &&
        seoStatusPatron.status === 403 &&
        seoStatusAdmin.status === 200 &&
        seoStatusJson?.urlCount === sitemap.urlCount;

      // 2. Master Super-Admin Database Backup Download (JSON + SQL + RBAC + Credential Redaction)
      const backupUnauth = await fetch(`http://127.0.0.1:${port}/api/admin/backup?format=json`);
      const backupPatron = await fetch(`http://127.0.0.1:${port}/api/admin/backup?format=json`, {
        headers: { Authorization: `Bearer ${patronJwt}` }
      });
      const backupNonMaster = await fetch(`http://127.0.0.1:${port}/api/admin/backup?format=json`, {
        headers: { Authorization: `Bearer ${nonMasterManagerJwt}` }
      });
      const backupBadFormat = await fetch(`http://127.0.0.1:${port}/api/admin/backup?format=xml`, {
        headers: { Authorization: `Bearer ${masterAdminJwt}` }
      });

      const backupJsonRes = await fetch(`http://127.0.0.1:${port}/api/admin/backup?format=json`, {
        headers: { Authorization: `Bearer ${masterAdminJwt}` }
      });
      const backupJsonDisp = backupJsonRes.headers.get('content-disposition') || '';
      const backupJsonCache = backupJsonRes.headers.get('cache-control') || '';
      const backupJsonText = await backupJsonRes.text();
      const backupJsonParsed: any = JSON.parse(backupJsonText);

      const backupSqlRes = await fetch(`http://127.0.0.1:${port}/api/admin/backup?format=sql`, {
        headers: { Authorization: `Bearer ${masterAdminJwt}` }
      });
      const backupSqlDisp = backupSqlRes.headers.get('content-disposition') || '';
      const backupSqlText = await backupSqlRes.text();

      const hasRedactedAdminHashes = (backupJsonParsed?.state?.config?.adminCredentials || []).every(
        (u: any) => !u.passwordHash || u.passwordHash === '[REDACTED]'
      );
      const backupAuditRecorded = db
        .getAuditLogs()
        .some((l) => l.action === 'DATABASE_BACKUP_EXPORT' && l.actorEmail === 'sunilchain@gmail.com');

      const backupOk =
        backupUnauth.status === 401 &&
        backupPatron.status === 403 &&
        backupNonMaster.status === 403 &&
        backupBadFormat.status === 400 &&
        backupJsonRes.status === 200 &&
        /bvl-backup-.*\.json/i.test(backupJsonDisp) &&
        backupJsonCache.includes('no-store') &&
        backupJsonParsed?.metadata?.app === 'Bharatvarsh Leathercrafts LLP' &&
        backupJsonParsed?.catalog?.products?.length === liveCatalog.products.length &&
        backupJsonParsed?.state?.patronCredentials === undefined &&
        hasRedactedAdminHashes &&
        backupSqlRes.status === 200 &&
        /bvl-backup-.*\.sql/i.test(backupSqlDisp) &&
        backupSqlText.includes('SET NAMES utf8mb4;') &&
        backupSqlText.includes('SET FOREIGN_KEY_CHECKS = 0;') &&
        backupSqlText.includes('REPLACE INTO bvl_app_state') &&
        backupSqlText.includes('REPLACE INTO bvl_catalog_categories') &&
        backupSqlText.includes('REPLACE INTO bvl_catalog_products') &&
        backupSqlText.includes('REPLACE INTO bvl_inventory') &&
        backupSqlText.includes('COMMIT;') &&
        backupSqlText.includes('SET FOREIGN_KEY_CHECKS = 1;') &&
        backupAuditRecorded;

      if (seoDiscoveryOk && backupOk) {
        results.push({
          test: 'SEO, Discovery & Reliability (Dynamic sitemap.xml, robots.txt & Master Admin JSON/SQL Backups)',
          status: 'PASS',
          message: `Verified live sitemap.xml (${sitemap.urlCount} URLs + image tags + XML escaping), robots.txt crawler rules, and Master Super-Admin JSON/MySQL .sql backup exports with RBAC & credential redaction.`
        });
      } else {
        results.push({
          test: 'SEO, Discovery & Reliability (Dynamic sitemap.xml, robots.txt & Master Admin JSON/SQL Backups)',
          status: 'FAIL',
          message: `seoDiscoveryOk=${seoDiscoveryOk}, backupOk=${backupOk}`
        });
      }
    } finally {
      await new Promise<void>((resolve) => seoServer.close(() => resolve()));
      (db as any).state = preStateClone;
      if (preDbRaw !== null) fs.writeFileSync(dbFile, preDbRaw, 'utf-8');
    }
  } catch (e: any) {
    results.push({
      test: 'SEO, Discovery & Reliability (Dynamic sitemap.xml, robots.txt & Master Admin JSON/SQL Backups)',
      status: 'FAIL',
      message: e.message
    });
  }

  const allPassed = results.every(r => r.status === 'PASS');
  console.log('CRITICAL PATH TEST SUMMARY:');
  results.forEach(r => console.log(`[${r.status}] ${r.test}: ${r.message}`));
  console.log(`\nOVERALL STATUS: ${allPassed ? 'ALL TESTS PASSED' : 'SOME TESTS FAILED'}\n`);

  return { passed: allPassed, results };
}

if (process.argv[1] && process.argv[1].includes('criticalPaths.test.ts')) {
  runCriticalPathTests();
}
