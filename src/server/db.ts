/**
 * Central Relational Store & Persistent Repository for Bharatvarsh Leathercrafts LLP
 * Persists permanently to Hostinger Local MySQL (via mysqlAdapter) and disk write-through storage.
 * Primary Hub: Pune, Maharashtra
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  Customer,
  CustomerAddress,
  Order,
  HotStampingVector,
  WarrantyRegistration,
  CareKitDispatch,
  CorporateGiftingLead,
  SupportTicket,
  CartRecord,
  ProductInventory,
  BillOfMaterialsItem,
  GSTInvoice,
  GSTCreditNote,
  AuditLogEntry,
  StoreManagementConfig,
  PromoCodeRule,
  UserRole,
  OrderStatus,
  AdminUserCredential,
  KnowledgeBaseEntry,
  DailyReportDispatchRecord,
  WishlistItem,
  EnrichedWishlistItem,
  SeoMetadata,
  ProductColorVariant,
  PromoCode,
  MarketingSpendChannel,
  MarketingSpendEntry,
  LoyaltyTransaction,
  LoyaltyCreditStatus,
  PendingLoyaltyOrder,
  PatronLoyaltySummary,
  DEFAULT_WARRANTY_OPTION,
  ProductReview,
  ProductReviewStatus,
  ProductReviewSummary,
  BackInStockAlert,
  Category,
  Product
} from '../types/index.ts';
import { mysqlAdapter } from './mysqlAdapter.ts';
import { generateSequentialSku } from '../utils/skuGenerator.ts';
import { hashPassword, verifyPassword } from './security.ts';
import {
  normalizePromoCode,
  evaluatePromoForCart,
  isPromoWithinScheduleAndQuota,
  PromoEvaluatableLine,
  PromoEvaluationResult
} from '../utils/promoEngine.ts';

export const MASTER_AUTHORIZED_ACCOUNTS = [
  'support@bharatvarshcrafts.com',
  'sunilchain@gmail.com'
];

export const LOYALTY_EARN_RATE = 0.05; // 5% excluding GST
export const LOYALTY_RETURN_WINDOW_DAYS = 10; // Credits after 10-day return period expires
export const LOYALTY_EXPIRY_DAYS = 365; // Unused points expire after 1 year
export const LOYALTY_POINT_VALUE_INR = 1; // 1 Loyalty Point = ₹1 INR

export interface PatronCredentialRecord {
  email: string;
  passwordHash: string;
  updatedAt: string;
}

interface DatabaseState {
  customers: Customer[];
  addresses: CustomerAddress[];
  orders: Order[];
  hotStampingVectors: HotStampingVector[];
  warranties: WarrantyRegistration[];
  careKitDispatches: CareKitDispatch[];
  corporateGiftingLeads: CorporateGiftingLead[];
  supportTickets: SupportTicket[];
  carts: CartRecord[];
  inventory: ProductInventory[];
  billOfMaterials: BillOfMaterialsItem[];
  gstInvoices: GSTInvoice[];
  gstCreditNotes: GSTCreditNote[];
  auditLogs: AuditLogEntry[];
  config: StoreManagementConfig;
  patronCredentials?: Record<string, PatronCredentialRecord>;
  processedWebhookIds: string[];
  lastDailyReportDate?: string;
  dailyReportDispatches?: Record<string, DailyReportDispatchRecord>;
  knowledgeBase?: KnowledgeBaseEntry[];
  marketingSpends: MarketingSpendEntry[];
  loyaltyTransactions: LoyaltyTransaction[];
  productReviews?: ProductReview[];
  backInStockAlerts?: BackInStockAlert[];
}

class RelationalDatabase {
  private state: DatabaseState;
  private catalogCache: any = null;
  private dataFilePath: string;
  private catalogFilePath: string;
  private mysqlInitialized: boolean = false;
  private writeLock: Promise<void> = Promise.resolve();
  private pendingPersistPromise: Promise<void> = Promise.resolve();
  private lastPersistError: string | null = null;
  private insideAtomicTransaction: boolean = false;

  constructor() {
    this.dataFilePath = path.resolve(process.cwd(), 'src/server/data/store_db.json');
    this.catalogFilePath = path.resolve(process.cwd(), 'src/server/catalog.json');
    this.loadCatalog();
    this.state = this.loadPersistedStateOrSeed();
    this.reconcileInventoryWithCatalog();
    this.reconcileCustomerAddresses();
    const ordersChanged = this.reconcileOrdersAndInvoices();
    const loyaltyChanged = this.reconcileLoyaltyLedgerInMemory();
    if (ordersChanged || loyaltyChanged) {
      this.persistToDiskOnly();
    }
  }

  /**
   * Serializes mutating write workflows to prevent local race conditions
   * alongside MySQL SELECT ... FOR UPDATE row locks.
   */
  public withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeLock.then(fn, fn);
    this.writeLock = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /**
   * Initializes Hostinger local MySQL connection on server startup
   */
  public async initializeMySQL() {
    if (this.mysqlInitialized) return;
    this.mysqlInitialized = true;
    const status = await mysqlAdapter.configureAndConnect();
    if (status.connected) {
      try {
        const remoteCatalog = await mysqlAdapter.loadCatalogSnapshot();
        if (remoteCatalog) {
          const { catalog: normalizedCatalog, changed } = this.normalizeCatalogAssets(remoteCatalog);
          this.catalogCache = normalizedCatalog;
          this.writeCatalogToDiskOnly(normalizedCatalog);
          if (changed) {
            await mysqlAdapter.saveCatalogSnapshot(normalizedCatalog);
          }
          console.log('[DB] Hydrated product catalog from Hostinger MySQL.');
        } else if (this.catalogCache) {
          await mysqlAdapter.saveCatalogSnapshot(this.catalogCache);
          console.log('[DB] Seeded initial product catalog into Hostinger MySQL.');
        }

        const remoteState = await mysqlAdapter.loadStateSnapshot();
        if (remoteState) {
          this.state = this.migrateLegacyState(remoteState);
          this.reconcileInventoryWithCatalog();
          this.reconcileCustomerAddresses();
          this.reconcileOrdersAndInvoices();
          this.reconcileLoyaltyLedgerInMemory();
          this.persistToDiskOnly();
          await mysqlAdapter.saveStateSnapshot(this.state);
          console.log('[DB] Hydrated permanent state from Hostinger MySQL.');
        } else {
          this.reconcileLoyaltyLedgerInMemory();
          await mysqlAdapter.saveStateSnapshot(this.state);
          console.log('[DB] Seeded initial state into Hostinger MySQL.');
        }
      } catch (err: any) {
        this.lastPersistError = err.message;
        console.error('[DB] Hostinger MySQL initialization sync error:', err.message);
      }
    }
  }

  private migrateLegacyState(raw: any): DatabaseState {
    if (!raw || typeof raw !== 'object') {
      return this.initializeSeedState();
    }
    // Guarantee every top-level state array is initialized even on fresh/partial MySQL or JSON snapshots
    const stateArrayKeys: Array<keyof DatabaseState> = [
      'customers',
      'addresses',
      'orders',
      'hotStampingVectors',
      'warranties',
      'careKitDispatches',
      'corporateGiftingLeads',
      'supportTickets',
      'carts',
      'inventory',
      'billOfMaterials',
      'gstInvoices',
      'gstCreditNotes',
      'auditLogs',
      'processedWebhookIds',
      'marketingSpends',
      'loyaltyTransactions'
    ];
    for (const key of stateArrayKeys) {
      if (!Array.isArray(raw[key])) {
        raw[key] = [];
      }
    }

    // Migrate legacy jaipurAtelier key -> punePrimaryHub if present in older snapshots
    raw.inventory = raw.inventory.map((inv: any) => {
      if (inv.stockByLocation && inv.stockByLocation.jaipurAtelier !== undefined && inv.stockByLocation.punePrimaryHub === undefined) {
        inv.stockByLocation = {
          punePrimaryHub: inv.stockByLocation.jaipurAtelier,
          mumbaiWarehouse: inv.stockByLocation.mumbaiWarehouse || 0
        };
      }
      return inv;
    });
    if (!raw.config || typeof raw.config !== 'object') {
      raw.config = {
        id: 'cfg_bharatvarsh_primary',
        gstInvoicingEnabled: true,
        masterSuperAdmins: [...MASTER_AUTHORIZED_ACCOUNTS],
        permittedStoreManagers: [...MASTER_AUTHORIZED_ACCOUNTS],
        abandonmentThresholdMinutes: 15,
        patronIdleTimeoutMinutes: 30,
        staffIdleTimeoutMinutes: 15,
        primaryHubCity: 'Pune',
        supplierGstin: process.env.BHARATVARSH_GSTIN || '27AABCB1234F1Z8',
        gstRatePercent: 18,
        updatedAt: new Date().toISOString(),
        lastUpdatedBy: 'system'
      };
    }
    if (raw.config) {
      raw.config.primaryHubCity = 'Pune';
      if (!raw.config.supplierGstin) {
        raw.config.supplierGstin = process.env.BHARATVARSH_GSTIN || '27AABCB1234F1Z8';
      }
      if (typeof raw.config.gstRatePercent !== 'number') {
        raw.config.gstRatePercent = 18;
      }
      if (typeof raw.config.patronIdleTimeoutMinutes !== 'number' || raw.config.patronIdleTimeoutMinutes < 5) {
        raw.config.patronIdleTimeoutMinutes = 30;
      }
      if (typeof raw.config.staffIdleTimeoutMinutes !== 'number' || raw.config.staffIdleTimeoutMinutes < 5) {
        raw.config.staffIdleTimeoutMinutes = 15;
      }
      if (!Array.isArray(raw.config.promoCodes)) {
        raw.config.promoCodes = [
          normalizePromoCode({
            id: 'promo_heirloom10',
            code: 'HEIRLOOM10',
            discountType: 'PERCENTAGE',
            discountValue: 10,
            targetScope: 'ALL_STOREFRONT',
            isActive: true,
            description: '10% bespoke atelier patron privilege'
          })
        ];
      } else {
        raw.config.promoCodes = raw.config.promoCodes.map((p: any) => normalizePromoCode(p));
      }
      if (!Array.isArray(raw.config.adminCredentials)) {
        raw.config.adminCredentials = MASTER_AUTHORIZED_ACCOUNTS.map(email => ({
          userId: email,
          displayName: email === 'sunilchain@gmail.com' ? 'Sunil Chainani' : 'Bharatvarsh Support Desk',
          role: 'STORE_MANAGER' as UserRole,
          passwordHash: '',
          addedBy: 'system',
          addedAt: new Date().toISOString(),
          isMaster: true
        }));
      } else {
        raw.config.adminCredentials = raw.config.adminCredentials.map((cred: any) => ({
          ...cred,
          role: cred.isMaster ? 'STORE_MANAGER' : cred.role || 'STORE_MANAGER'
        }));
      }
    }
    raw.billOfMaterials = raw.billOfMaterials.map((b: any) => ({
      ...b,
      safetyStock: typeof b.safetyStock === 'number' ? b.safetyStock : b.unit === 'PIECES' ? 20 : 100
    }));
    raw.customers = raw.customers.map((c: any) => ({
      ...c,
      wishlist: Array.isArray(c.wishlist) ? c.wishlist : [],
      tags: Array.isArray(c.tags) ? c.tags : [],
      isActive: c.isActive !== false,
      deletedAt: c.deletedAt ?? null
    }));
    if (!raw.patronCredentials || typeof raw.patronCredentials !== 'object') {
      raw.patronCredentials = {};
    }
    raw.hotStampingVectors = raw.hotStampingVectors.map((v: any) => ({
      ...v,
      ...(v.previewImageUrl ? { previewImageUrl: this.normalizeImageUrl(v.previewImageUrl) } : {})
    }));
    raw.carts = raw.carts.map((cart: any) => ({
      ...cart,
      items: Array.isArray(cart.items)
        ? cart.items.map((item: any) => ({
            ...item,
            ...(item.imageUrl ? { imageUrl: this.normalizeImageUrl(item.imageUrl) } : {})
          }))
        : []
    }));
    raw.orders = raw.orders.map((ord: any) => ({
      ...ord,
      items: Array.isArray(ord.items)
        ? ord.items.map((item: any) => ({
            ...item,
            ...(item.imageUrl ? { imageUrl: this.normalizeImageUrl(item.imageUrl) } : {})
          }))
        : []
    }));
    if (!Array.isArray(raw.knowledgeBase) || raw.knowledgeBase.length === 0) {
      raw.knowledgeBase = this.getDefaultKnowledgeBaseEntries();
    }
    return raw as DatabaseState;
  }

  private getDefaultKnowledgeBaseEntries(): KnowledgeBaseEntry[] {
    return [
      {
        id: 'kb_hide_anatomy_01',
        title: 'Full-Grain Vegetable-Tanned Leather & Hide Anatomy',
        description:
          'How to distinguish full-grain heirloom hides from corrected-grain and split leathers, why natural bark tannins age into rich amber patina, and how we select every cut.',
        category: 'LEATHER_GUIDE',
        fileType: 'DECK',
        uploadedBy: 'support@bharatvarshcrafts.com',
        uploadedAt: '2026-11-01T00:00:00Z',
        slides: [
          {
            title: '01 · Full-Grain vs Top-Grain vs Split Leather',
            subtitle: 'Why Bharatvarsh exclusively works with unbuffed full-grain hides and bio-substitutes',
            points: [
              'Full-Grain retains the outermost, tightest fiber layer of the hide — resisting stretching, tearing, and peeling for decades.',
              'Top-Grain (corrected) sands away the surface to hide blemishes, sacrificing breathability and natural patina development.',
              'Genuine / Split leather uses weaker lower layers bonded with polyurethane coatings that crack within 12–24 months.'
            ]
          },
          {
            title: '02 · The 45-Day Vegetable Tanning Ritual',
            subtitle: 'Slow botanical pit tanning using natural bark extracts (Mimosa, Myrobalan & Babul)',
            points: [
              'Zero chromium salts or harsh heavy-metal runoffs — gentle on skin and safe for the artisans crafting every piece.',
              'Rich natural oils stay locked inside the fiber network, creating a warm, earthy aroma unmistakable to connoisseurs.',
              'Sunlight, hand oils, and daily travel gradually deepen the tone into a one-of-a-kind burnished patina.'
            ]
          },
          {
            title: '03 · Conscious Cactus Bio-Substitute Craft',
            subtitle: 'Plant-derived structural leather for patrons seeking zero-animal luxury',
            points: [
              'Crafted from mature Nopal cactus leaves harvested sustainably without uprooting the plant.',
              'Engineered for high abrasion resistance, water repellency, and supple hand-feel across everyday carry silhouettes.',
              'Paired with the same solid cast-brass fittings and hand-waxed saddle stitching as our heritage leather line.'
            ]
          },
          {
            title: '04 · Hand Saddle-Stitching & Solid Brass Hardware',
            subtitle: 'Built to be repaired and passed down, never discarded',
            points: [
              'Twin-needle hand saddle stitches lock independently — if a single thread ever abrades, the seam will never unravel.',
              'Edges are bevelled, hand-dyed, and burnished with pure beeswax across multiple passes for a glass-smooth seal.',
              'Sand-cast solid brass buckles, push-locks, and D-rings never flake or rust, mellowing alongside the hide.'
            ]
          }
        ]
      },
      {
        id: 'kb_heirloom_care_02',
        title: 'Heirloom Conditioning, Monsoon Care & Patina Manual',
        description:
          'Step-by-step preservation ritual for vegetable-tanned hides, seasonal humidity protection, ink & water mark recovery, and long-term archival storage.',
        category: 'CARE_MANUAL',
        fileType: 'DECK',
        uploadedBy: 'support@bharatvarshcrafts.com',
        uploadedAt: '2026-11-05T00:00:00Z',
        slides: [
          {
            title: '01 · Everyday Dusting & Horsehair Brushing',
            subtitle: 'Two minutes once a fortnight keeps natural pores breathing',
            points: [
              'Sweep seams, gussets, and brass clasps with a soft horsehair brush or dry unbleached cotton cloth.',
              'Avoid wet wipes, alcohol sanitizers, or household detergents that strip natural vegetable tannins.',
              'Allow your piece to rest empty overnight occasionally so the structural temper rebounds naturally.'
            ]
          },
          {
            title: '02 · Conditioning with Organic Beeswax Balm',
            subtitle: 'Nourish every 4–6 months or after prolonged dry air-conditioning exposure',
            points: [
              'Warm a pea-sized dab of Bharatvarsh Organic Beeswax & Jojoba Balm between clean fingertips.',
              'Massage in light circular motions across stress bends (straps, fold creases, corners) and rest for 30 minutes.',
              'Buff gently with a dry lint-free cloth to restore satin lustre without clogging the grain.'
            ]
          },
          {
            title: '03 · Monsoon & Moisture Protocol',
            subtitle: 'How to rescue heirloom leather after unexpected rain',
            points: [
              'Blot moisture immediately with a clean absorbent cotton towel — never rub vigorously while wet.',
              'Stuff bags loosely with acid-free tissue paper to hold shape and dry naturally away from direct sunlight or hair dryers.',
              'Once completely dry (24–36 hours), apply a thin coat of beeswax balm to replenish displaced oils.'
            ]
          },
          {
            title: '04 · Archival Storage & Lifetime Atelier Support',
            subtitle: 'Preserving silhouette and brass finish between journeys',
            points: [
              'Always store inside your breathable unbleached cotton dust bag — never seal leather inside plastic covers.',
              'Keep silica sachets nearby during high-humidity months to prevent surface bloom.',
              'Every Bharatvarsh piece qualifies for complimentary artisan inspection and re-burnishing through My Atelier.'
            ]
          }
        ]
      }
    ];
  }

  private loadPersistedStateOrSeed(): DatabaseState {
    try {
      if (fs.existsSync(this.dataFilePath)) {
        const raw = fs.readFileSync(this.dataFilePath, 'utf-8');
        const parsed = JSON.parse(raw);
        return this.migrateLegacyState(parsed);
      }
    } catch (e) {
      console.warn('[DB] Failed to load local persistent store, initializing seed state:', e);
    }
    const seed = this.migrateLegacyState(this.initializeSeedState());
    this.persistToDiskOnly(seed);
    return seed;
  }

  private persistToDiskOnly(targetState?: DatabaseState) {
    const dir = path.dirname(this.dataFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.dataFilePath, JSON.stringify(targetState || this.state, null, 2), 'utf-8');
  }

  private writeCatalogToDiskOnly(catalogData: any) {
    fs.writeFileSync(this.catalogFilePath, JSON.stringify(catalogData, null, 2), 'utf-8');
  }

  public getRawCatalog(): { categories: any[]; products: any[] } {
    if (!this.catalogCache) {
      this.loadCatalog();
    }
    return this.catalogCache || { categories: [], products: [] };
  }

  public getFullStateSnapshot(): DatabaseState {
    return this.state;
  }

  public getLastPersistError(): string | null {
    return this.lastPersistError;
  }

  public getLastDailyReportDate(): string | undefined {
    return this.state.lastDailyReportDate;
  }

  public setLastDailyReportDate(dateKey: string): void {
    this.state.lastDailyReportDate = dateKey;
    this.persistState();
  }

  public getDailyReportDispatch(dateKey: string): DailyReportDispatchRecord | null {
    const map = this.state.dailyReportDispatches;
    if (!map || !map[dateKey]) return null;
    return { ...map[dateKey] };
  }

  public setDailyReportDispatch(record: DailyReportDispatchRecord): void {
    if (!this.state.dailyReportDispatches) {
      this.state.dailyReportDispatches = {};
    }
    this.state.dailyReportDispatches[record.reportDate] = { ...record };

    // Keep ledger compact (retain most recent 90 days)
    const keys = Object.keys(this.state.dailyReportDispatches).sort();
    while (keys.length > 90) {
      const oldest = keys.shift();
      if (oldest) delete this.state.dailyReportDispatches[oldest];
    }
    this.persistState();
  }

  public clearDailyReportDispatch(dateKey: string): void {
    if (this.state.dailyReportDispatches && this.state.dailyReportDispatches[dateKey]) {
      delete this.state.dailyReportDispatches[dateKey];
      this.persistState();
    }
  }

  /**
   * Queues durable persistence to local disk and Hostinger MySQL (if connected).
   * Callers performing API writes should await flushPersistence() or persistStateAsync()
   * so database write failures are surfaced to the caller rather than silently ignored.
   */
  public persistState() {
    if (this.insideAtomicTransaction) return;
    this.persistToDiskOnly();
    if (mysqlAdapter.isConnected()) {
      const snapshot = structuredClone(this.state);
      this.pendingPersistPromise = this.pendingPersistPromise
        .then(async () => {
          await mysqlAdapter.saveStateSnapshot(snapshot);
          this.lastPersistError = null;
        })
        .catch((err: any) => {
          this.lastPersistError = err.message;
          console.error('[DB] MySQL write-through failed:', err.message);
        });
    }
  }

  public async persistStateAsync(rollbackSnapshot?: DatabaseState): Promise<void> {
    this.persistToDiskOnly();
    if (mysqlAdapter.isConnected()) {
      try {
        await mysqlAdapter.saveStateSnapshot(this.state);
        this.lastPersistError = null;
      } catch (err: any) {
        this.lastPersistError = err.message;
        if (rollbackSnapshot) {
          this.state = rollbackSnapshot;
          this.persistToDiskOnly();
        }
        throw err;
      }
    }
  }

  public async runAtomicMutation<T>(fn: () => T): Promise<T> {
    return this.withWriteLock(async () => {
      const prevState = structuredClone(this.state);
      this.insideAtomicTransaction = true;
      let result: T;
      try {
        result = fn();
      } catch (err) {
        this.insideAtomicTransaction = false;
        this.state = prevState;
        throw err;
      }
      this.insideAtomicTransaction = false;

      try {
        if (mysqlAdapter.isConnected()) {
          await mysqlAdapter.saveStateSnapshot(this.state);
        }
        this.persistToDiskOnly();
        this.lastPersistError = null;
        return result;
      } catch (err: any) {
        this.state = prevState;
        this.persistToDiskOnly();
        this.lastPersistError = err.message;
        throw err;
      }
    });
  }

  public async flushPersistence(): Promise<void> {
    await this.pendingPersistPromise;
    if (this.lastPersistError) {
      const errMsg = this.lastPersistError;
      this.lastPersistError = null;
      throw new Error(errMsg);
    }
  }

  private normalizeImageUrl(url?: string): string {
    if (!url || typeof url !== 'string') return '';
    return url.trim().replace(/^\/?src\/assets\/images\//, '/assets/images/');
  }

  private normalizeHexColor(hex?: string): string {
    if (typeof hex !== 'string') return '#8B4513';
    const trimmed = hex.trim();
    if (/^#[0-9A-Fa-f]{6}$/.test(trimmed)) return trimmed.toUpperCase();
    if (/^#[0-9A-Fa-f]{3}$/.test(trimmed)) {
      const r = trimmed[1];
      const g = trimmed[2];
      const b = trimmed[3];
      return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
    }
    return '#8B4513';
  }

  private normalizeColorVariants(
    rawVariants: any,
    productSku: string,
    prodName: string,
    options?: { strict?: boolean; seenGlobalVariantSkus?: Set<string> }
  ): ProductColorVariant[] | undefined {
    if (!Array.isArray(rawVariants) || rawVariants.length === 0) {
      return undefined;
    }

    const strict = Boolean(options?.strict);
    const localVariantSkus = new Set<string>();
    const cleaned: ProductColorVariant[] = [];

    for (let idx = 0; idx < rawVariants.length; idx++) {
      const raw = rawVariants[idx] || {};
      const colorName = typeof raw.colorName === 'string' ? raw.colorName.trim() : '';
      if (strict && !colorName) {
        throw new Error(`Colour name cannot be empty for variant #${idx + 1} on "${prodName}".`);
      }
      const safeColorName = colorName || `Colour ${idx + 1}`;
      const suffix =
        safeColorName
          .replace(/[^A-Za-z0-9]/g, '')
          .slice(0, 3)
          .toUpperCase() || String(idx + 1);
      const rawVariantSku =
        typeof raw.variantSku === 'string' && raw.variantSku.trim()
          ? raw.variantSku.trim().toUpperCase()
          : `${productSku.toUpperCase()}-${suffix}`;

      if (localVariantSkus.has(rawVariantSku) || options?.seenGlobalVariantSkus?.has(rawVariantSku)) {
        if (strict) {
          throw new Error(`Duplicate variant SKU detected: "${rawVariantSku}" on "${prodName}".`);
        }
        continue;
      }
      localVariantSkus.add(rawVariantSku);
      options?.seenGlobalVariantSkus?.add(rawVariantSku);

      const puneStock = Math.max(0, Math.floor(Number(raw.puneStock) || 0));
      const mumbaiStock = Math.max(0, Math.floor(Number(raw.mumbaiStock) || 0));
      if (strict && (Number(raw.puneStock) < 0 || Number(raw.mumbaiStock) < 0)) {
        throw new Error(`Stock quantities cannot be negative for colour "${safeColorName}" on "${prodName}".`);
      }

      const rawVariantImages: string[] = [];
      if (Array.isArray(raw.images)) {
        for (const item of raw.images) {
          if (typeof item === 'string') {
            const norm = this.normalizeImageUrl(item);
            if (norm && !rawVariantImages.includes(norm)) {
              rawVariantImages.push(norm);
            }
          }
        }
      }
      const legacyImageUrl = typeof raw.imageUrl === 'string' ? this.normalizeImageUrl(raw.imageUrl) : '';
      if (legacyImageUrl && !rawVariantImages.includes(legacyImageUrl)) {
        rawVariantImages.unshift(legacyImageUrl);
      }
      const variantImages = rawVariantImages.slice(0, 4);
      const imageUrl = variantImages[0] || '';
      const variantVideoUrl = typeof raw.videoUrl === 'string' ? this.normalizeImageUrl(raw.videoUrl) : '';
      const id =
        typeof raw.id === 'string' && raw.id.trim()
          ? raw.id.trim()
          : `var_${productSku.toLowerCase().replace(/[^a-z0-9]/g, '')}_${idx + 1}_${suffix.toLowerCase()}`;

      cleaned.push({
        id,
        variantSku: rawVariantSku,
        colorName: safeColorName,
        colorHex: this.normalizeHexColor(raw.colorHex),
        ...(imageUrl ? { imageUrl } : {}),
        ...(variantImages.length > 0 ? { images: variantImages } : {}),
        ...(variantVideoUrl ? { videoUrl: variantVideoUrl } : {}),
        puneStock,
        mumbaiStock,
        ...(raw.isDefault ? { isDefault: true } : {})
      });
    }

    if (cleaned.length === 0) return undefined;

    let defaultSeen = false;
    for (const v of cleaned) {
      if (v.isDefault) {
        if (!defaultSeen) defaultSeen = true;
        else delete v.isDefault;
      }
    }
    if (!defaultSeen) {
      cleaned[0].isDefault = true;
    }
    return cleaned;
  }

  private rebalanceVariantArrayForLocation(
    variants: ProductColorVariant[],
    location: 'punePrimaryHub' | 'mumbaiWarehouse',
    targetTotal: number
  ): void {
    if (!Array.isArray(variants) || variants.length === 0) return;
    const field: 'puneStock' | 'mumbaiStock' = location === 'punePrimaryHub' ? 'puneStock' : 'mumbaiStock';
    const sanitizedTarget = Math.max(0, Math.floor(Number(targetTotal) || 0));

    if (sanitizedTarget === 0) {
      for (const v of variants) {
        v[field] = 0;
      }
      return;
    }

    const currentSum = variants.reduce((sum, v) => sum + Math.max(0, Math.floor(Number(v[field]) || 0)), 0);
    const foundDefaultIdx = variants.findIndex(v => v.isDefault);
    const defIdx = foundDefaultIdx >= 0 ? foundDefaultIdx : 0;

    if (sanitizedTarget >= currentSum) {
      variants[defIdx][field] = Math.max(0, Math.floor(Number(variants[defIdx][field]) || 0)) + (sanitizedTarget - currentSum);
      return;
    }

    let toRemove = currentSum - sanitizedTarget;
    for (let i = variants.length - 1; i >= 0 && toRemove > 0; i--) {
      if (i === defIdx) continue;
      const avail = Math.max(0, Math.floor(Number(variants[i][field]) || 0));
      const take = Math.min(avail, toRemove);
      variants[i][field] = avail - take;
      toRemove -= take;
    }
    if (toRemove > 0) {
      const defAvail = Math.max(0, Math.floor(Number(variants[defIdx][field]) || 0));
      variants[defIdx][field] = Math.max(0, defAvail - toRemove);
    }
  }

  public resolveProductVariant(
    prod: any,
    criteria?: { variantId?: string; variantSku?: string; colorName?: string }
  ): ProductColorVariant | null {
    const variants: ProductColorVariant[] = Array.isArray(prod?.colorVariants) ? prod.colorVariants : [];
    if (variants.length === 0) return null;

    const reqId = typeof criteria?.variantId === 'string' ? criteria.variantId.trim() : '';
    const reqSku = typeof criteria?.variantSku === 'string' ? criteria.variantSku.trim().toUpperCase() : '';
    const reqColor = typeof criteria?.colorName === 'string' ? criteria.colorName.trim().toLowerCase() : '';

    if (reqId || reqSku || reqColor) {
      const matched = variants.find(
        v =>
          (reqSku && v.variantSku.toUpperCase() === reqSku) ||
          (reqId && v.id === reqId) ||
          (reqColor && v.colorName.toLowerCase() === reqColor)
      );
      if (!matched) {
        throw new Error(
          `Selected colour variant (${criteria?.colorName || criteria?.variantSku || criteria?.variantId}) not found for ${prod.name}.`
        );
      }
      return matched;
    }

    const defVariant = variants.find(v => v.isDefault) || variants[0];
    if ((defVariant.puneStock + defVariant.mumbaiStock) > 0) {
      return defVariant;
    }
    return variants.find(v => (v.puneStock + v.mumbaiStock) > 0) || defVariant;
  }

  private syncCatalogAndInventoryVariants(): void {
    if (!this.catalogCache || !Array.isArray(this.catalogCache.products) || !Array.isArray(this.state?.inventory)) {
      return;
    }

    for (const prod of this.catalogCache.products) {
      const inv = this.state.inventory.find(
        i => i.productId === prod.id || i.sku.toLowerCase() === String(prod.sku || '').toLowerCase()
      );
      if (!inv) continue;

      if (Array.isArray(prod.colorVariants) && prod.colorVariants.length > 0) {
        const prodPuneSum = prod.colorVariants.reduce(
          (s: number, v: ProductColorVariant) => s + Math.max(0, Math.floor(Number(v.puneStock) || 0)),
          0
        );
        const prodMumbaiSum = prod.colorVariants.reduce(
          (s: number, v: ProductColorVariant) => s + Math.max(0, Math.floor(Number(v.mumbaiStock) || 0)),
          0
        );

        const invPune = Math.max(0, Math.floor(Number(inv.stockByLocation?.punePrimaryHub) || 0));
        const invMumbai = Math.max(0, Math.floor(Number(inv.stockByLocation?.mumbaiWarehouse) || 0));

        if (prodPuneSum !== invPune || prodMumbaiSum !== invMumbai) {
          // If inv carries a matching colorVariants mirror (e.g. after test snapshot restore), restore prod.colorVariants
          if (Array.isArray(inv.colorVariants) && inv.colorVariants.length > 0) {
            const invVarPune = inv.colorVariants.reduce(
              (s, v) => s + Math.max(0, Math.floor(Number(v.puneStock) || 0)),
              0
            );
            const invVarMumbai = inv.colorVariants.reduce(
              (s, v) => s + Math.max(0, Math.floor(Number(v.mumbaiStock) || 0)),
              0
            );
            if (invVarPune === invPune && invVarMumbai === invMumbai) {
              prod.colorVariants = structuredClone(inv.colorVariants);
            } else {
              this.rebalanceVariantArrayForLocation(prod.colorVariants, 'punePrimaryHub', invPune);
              this.rebalanceVariantArrayForLocation(prod.colorVariants, 'mumbaiWarehouse', invMumbai);
            }
          } else {
            this.rebalanceVariantArrayForLocation(prod.colorVariants, 'punePrimaryHub', invPune);
            this.rebalanceVariantArrayForLocation(prod.colorVariants, 'mumbaiWarehouse', invMumbai);
          }
        }
        inv.colorVariants = structuredClone(prod.colorVariants);
      } else if (inv.colorVariants) {
        delete inv.colorVariants;
      }
    }
  }

  public normalizeWarrantyOption(raw?: unknown): string {
    if (typeof raw !== 'string') return DEFAULT_WARRANTY_OPTION;
    const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (!cleaned) return DEFAULT_WARRANTY_OPTION;
    return cleaned.slice(0, 200);
  }

  public parseWarrantyYears(warrantyOption: string): number {
    const lower = (warrantyOption || '').trim().toLowerCase();
    if (!lower || lower === 'no warranty' || lower === 'none') return 0;
    const match = lower.match(/(\d+)\s*[-]?\s*year/);
    if (match) {
      const parsed = parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.min(25, parsed);
      }
    }
    if (lower.includes('lifetime')) return 25;
    return 2;
  }

  private normalizeCatalogAssets(catalog: any): { catalog: any; changed: boolean } {
    if (!catalog || !Array.isArray(catalog.products)) {
      return { catalog, changed: false };
    }
    let changed = false;
    const products = catalog.products.map((prod: any) => {
      const sourceImages = Array.isArray(prod.images)
        ? prod.images
        : typeof prod.image === 'string' && prod.image.trim()
        ? [prod.image]
        : [];
      const nextImages = sourceImages
        .map((img: any) => this.normalizeImageUrl(img))
        .filter(Boolean)
        .slice(0, 4);
      const nextPrimaryImage = nextImages[0] || '';
      const nextVideoUrl = typeof prod.videoUrl === 'string' ? this.normalizeImageUrl(prod.videoUrl) : '';
      const nextWarrantyOption = this.normalizeWarrantyOption(prod.warrantyOption);

      let variantChanged = false;
      let nextVariants = prod.colorVariants;
      if (Array.isArray(prod.colorVariants) && prod.colorVariants.length > 0) {
        const normalizedVariants = this.normalizeColorVariants(
          prod.colorVariants,
          String(prod.sku || prod.id || 'SKU'),
          String(prod.name || 'Product'),
          { strict: false }
        );
        if (JSON.stringify(normalizedVariants || []) !== JSON.stringify(prod.colorVariants)) {
          variantChanged = true;
        }
        nextVariants = normalizedVariants;
      }

      const imagesChanged =
        !Array.isArray(prod.images) ||
        prod.images.length !== nextImages.length ||
        nextImages.some((img: string, idx: number) => img !== prod.images[idx]);
      const primaryChanged = prod.image !== nextPrimaryImage;
      const videoChanged = Boolean(prod.videoUrl) && nextVideoUrl !== prod.videoUrl;
      const warrantyChanged = prod.warrantyOption !== nextWarrantyOption;

      if (!imagesChanged && !primaryChanged && !videoChanged && !variantChanged && !warrantyChanged) {
        return prod;
      }
      changed = true;
      const updated = {
        ...prod,
        warrantyOption: nextWarrantyOption,
        images: nextImages,
        image: nextPrimaryImage
      };
      if (nextVideoUrl) {
        updated.videoUrl = nextVideoUrl;
      } else {
        delete updated.videoUrl;
      }
      if (Array.isArray(nextVariants) && nextVariants.length > 0) {
        updated.colorVariants = nextVariants;
      } else {
        delete updated.colorVariants;
      }
      return updated;
    });
    return {
      catalog: changed ? { ...catalog, products } : catalog,
      changed
    };
  }

  private loadCatalog() {
    try {
      if (fs.existsSync(this.catalogFilePath)) {
        const raw = fs.readFileSync(this.catalogFilePath, 'utf-8');
        const parsed = JSON.parse(raw);
        this.catalogCache = this.normalizeCatalogAssets(parsed).catalog;
      }
    } catch (e) {
      console.warn('Could not read catalog.json directly, using fallback', e);
    }
  }

  /**
   * Ensures every product in catalog.json has a matching inventory record
   */
  private reconcileInventoryWithCatalog() {
    if (!this.catalogCache || !Array.isArray(this.catalogCache.products)) return;
    let changed = false;
    for (const prod of this.catalogCache.products) {
      const hasVariants = Array.isArray(prod.colorVariants) && prod.colorVariants.length > 0;
      const variantPuneSum = hasVariants
        ? prod.colorVariants.reduce(
            (s: number, v: ProductColorVariant) => s + Math.max(0, Math.floor(Number(v.puneStock) || 0)),
            0
          )
        : 18;
      const variantMumbaiSum = hasVariants
        ? prod.colorVariants.reduce(
            (s: number, v: ProductColorVariant) => s + Math.max(0, Math.floor(Number(v.mumbaiStock) || 0)),
            0
          )
        : 25;

      const exists = this.state.inventory.find(i => i.productId === prod.id || i.sku === prod.sku);
      if (!exists) {
        this.state.inventory.push({
          id: `inv_${prod.sku.toLowerCase()}`,
          productId: prod.id,
          sku: prod.sku,
          name: prod.name,
          category: prod.category,
          stockByLocation: {
            punePrimaryHub: variantPuneSum,
            mumbaiWarehouse: variantMumbaiSum
          },
          safetyStock: 5,
          reorderPoint: 10,
          unitCost: Math.round(prod.price * 0.38),
          sellingPrice: prod.price,
          batchLotNumber: `LOT-2026-${prod.sku.slice(-4)}`,
          leadTimeDays: 10,
          ...(hasVariants ? { colorVariants: structuredClone(prod.colorVariants) } : {})
        });
        changed = true;
      } else if (hasVariants && !Array.isArray(exists.colorVariants)) {
        if (
          exists.stockByLocation.punePrimaryHub !== variantPuneSum ||
          exists.stockByLocation.mumbaiWarehouse !== variantMumbaiSum
        ) {
          this.rebalanceVariantArrayForLocation(prod.colorVariants, 'punePrimaryHub', exists.stockByLocation.punePrimaryHub);
          this.rebalanceVariantArrayForLocation(prod.colorVariants, 'mumbaiWarehouse', exists.stockByLocation.mumbaiWarehouse);
        }
        exists.colorVariants = structuredClone(prod.colorVariants);
        changed = true;
      }
    }
    this.syncCatalogAndInventoryVariants();
    if (changed) {
      this.persistState();
    }
  }

  /**
   * Returns catalog enriched with live inventory counts and active/out-of-stock status.
   * When total inventory == 0, product is deactivated (inStock: false, isActive: false).
   */
  public getCatalog() {
    if (!this.catalogCache) {
      this.loadCatalog();
    }
    if (!this.catalogCache) return { categories: [], products: [] };
    this.syncCatalogAndInventoryVariants();

    const enrichedProducts = (this.catalogCache.products || []).map((prod: any) => {
      const inv = this.state.inventory.find(i => i.productId === prod.id || i.sku === prod.sku);
      const hasVariants = Array.isArray(prod.colorVariants) && prod.colorVariants.length > 0;
      const enrichedVariants = hasVariants
        ? prod.colorVariants.map((v: ProductColorVariant) => {
            const vPune = Math.max(0, Math.floor(Number(v.puneStock) || 0));
            const vMumbai = Math.max(0, Math.floor(Number(v.mumbaiStock) || 0));
            const vTotal = vPune + vMumbai;
            const vImages = (
              Array.isArray(v.images) && v.images.length > 0
                ? v.images
                : v.imageUrl
                ? [v.imageUrl]
                : []
            ).slice(0, 4);
            const primaryVarImg = vImages[0] || v.imageUrl || '';
            return {
              ...v,
              ...(primaryVarImg ? { imageUrl: primaryVarImg } : {}),
              ...(vImages.length > 0 ? { images: vImages } : {}),
              ...(v.videoUrl ? { videoUrl: v.videoUrl } : {}),
              puneStock: vPune,
              mumbaiStock: vMumbai,
              stockCount: vTotal,
              inStock: vTotal > 0
            };
          })
        : undefined;

      const puneStock = hasVariants
        ? enrichedVariants!.reduce((s: number, v: ProductColorVariant) => s + v.puneStock, 0)
        : inv
        ? inv.stockByLocation.punePrimaryHub
        : 0;
      const mumbaiStock = hasVariants
        ? enrichedVariants!.reduce((s: number, v: ProductColorVariant) => s + v.mumbaiStock, 0)
        : inv
        ? inv.stockByLocation.mumbaiWarehouse
        : 0;
      const totalStock = puneStock + mumbaiStock;
      const isAvailable = totalStock > 0;
      const images = (
        Array.isArray(prod.images)
          ? prod.images
          : typeof prod.image === 'string' && prod.image.trim()
          ? [prod.image.trim()]
          : []
      ).slice(0, 4);

      return {
        ...prod,
        images,
        image: images[0] || '',
        stockCount: totalStock,
        puneStock,
        mumbaiStock,
        inStock: isAvailable,
        isActive: isAvailable,
        allowCustomization: prod.allowCustomization !== false,
        allowBioCactus: prod.allowBioCactus !== false,
        warrantyOption: this.normalizeWarrantyOption(prod.warrantyOption),
        ...(enrichedVariants ? { colorVariants: enrichedVariants } : {})
      };
    });

    return {
      ...this.catalogCache,
      products: enrichedProducts
    };
  }

  private applyCatalogUpdateInMemory(catalogData: any, actorEmail: string) {
    const rawProducts = Array.isArray(catalogData.products) ? catalogData.products : [];
    const seenSkus = new Set<string>();
    const seenGlobalVariantSkus = new Set<string>();
    const cleanProducts: any[] = [];

    for (const rawProd of rawProducts) {
      let rawSkuStr = typeof rawProd?.sku === 'string' ? rawProd.sku.trim() : '';
      if (!rawSkuStr) {
        rawSkuStr = generateSequentialSku(
          String(rawProd?.category || ''),
          String(rawProd?.productType || ''),
          rawProducts,
          { excludeProductId: rawProd?.id, extraReservedSkus: seenSkus }
        );
      }
      const normalizedSku = rawSkuStr.toUpperCase();
      if (seenSkus.has(normalizedSku)) {
        throw new Error(`Duplicate SKU detected: "${rawSkuStr}". Every catalog piece must have a unique SKU.`);
      }
      seenSkus.add(normalizedSku);

      const numPrice = Number(rawProd.price);
      if (!Number.isFinite(numPrice) || numPrice < 0) {
        throw new Error(`MRP price must be a valid non-negative number for "${rawProd.name || normalizedSku}".`);
      }

      let cleanOfferPrice: number | undefined;
      if (rawProd.offerPrice !== undefined && rawProd.offerPrice !== null && String(rawProd.offerPrice).trim() !== '') {
        const parsedOffer = Number(rawProd.offerPrice);
        if (!Number.isFinite(parsedOffer) || parsedOffer < 0) {
          throw new Error(`Offer price must be a valid non-negative number for "${rawProd.name || normalizedSku}".`);
        }
        if (parsedOffer > 0) {
          if (parsedOffer > numPrice) {
            throw new Error(
              `Offer price (₹${parsedOffer}) cannot exceed MRP price (₹${numPrice}) for "${rawProd.name || normalizedSku}".`
            );
          }
          cleanOfferPrice = parsedOffer;
        }
      }

      const rawImageList = Array.isArray(rawProd.images)
        ? rawProd.images
        : typeof rawProd.image === 'string' && rawProd.image.trim()
        ? [rawProd.image]
        : [];
      const normalizedImages = rawImageList.map((img: any) => this.normalizeImageUrl(img)).filter(Boolean);
      if (normalizedImages.length > 4) {
        throw new Error(`Maximum 4 product images allowed for "${rawProd.name || normalizedSku}".`);
      }

      const cleanVideoUrl =
        typeof rawProd.videoUrl === 'string' ? this.normalizeImageUrl(rawProd.videoUrl) : '';

      const cleanColorVariants = this.normalizeColorVariants(
        rawProd.colorVariants,
        rawSkuStr,
        String(rawProd.name || normalizedSku),
        { strict: true, seenGlobalVariantSkus }
      );

      const cleanSeo = this.sanitizeSeoMetadata(rawProd.seo);
      const {
        stockCount: _stockCount,
        puneStock: _puneStock,
        mumbaiStock: _mumbaiStock,
        isActive: _isActive,
        initialPuneStock: _initialPuneStock,
        initialMumbaiStock: _initialMumbaiStock,
        offerPrice: _ignoredOffer,
        videoUrl: _ignoredVideo,
        image: _ignoredImage,
        images: _ignoredImages,
        seo: _ignoredSeo,
        colorVariants: _ignoredVariants,
        warrantyOption: _ignoredWarranty,
        ...rest
      } = rawProd;

      const cleanedProduct: any = {
        ...rest,
        sku: rawSkuStr,
        price: numPrice,
        allowCustomization: rawProd.allowCustomization !== false,
        allowBioCactus: rawProd.allowBioCactus !== false,
        careKitIncluded: rawProd.careKitIncluded !== false,
        warrantyOption: this.normalizeWarrantyOption(rawProd.warrantyOption),
        images: normalizedImages,
        image: normalizedImages[0] || ''
      };
      if (cleanOfferPrice !== undefined) {
        cleanedProduct.offerPrice = cleanOfferPrice;
      }
      if (cleanVideoUrl) {
        cleanedProduct.videoUrl = cleanVideoUrl;
      }
      if (cleanSeo) {
        cleanedProduct.seo = cleanSeo;
      }
      if (cleanColorVariants && cleanColorVariants.length > 0) {
        cleanedProduct.colorVariants = cleanColorVariants;
      }
      cleanProducts.push(cleanedProduct);
    }

    const cleanCategories = (Array.isArray(catalogData.categories) ? catalogData.categories : []).map((cat: any) => {
      const cleanCatSeo = this.sanitizeSeoMetadata(cat?.seo);
      const { seo: _ignoredCatSeo, ...restCat } = cat || {};
      return {
        ...restCat,
        ...(cleanCatSeo ? { seo: cleanCatSeo } : {})
      };
    });

    const cleanCatalog = {
      categories: cleanCategories,
      products: cleanProducts
    };

    this.catalogCache = cleanCatalog;

    // Reconcile newly added & renamed products into inventory and BOM (deriving stocks from colorVariants when present)
    for (let idx = 0; idx < cleanProducts.length; idx++) {
      const prod = cleanProducts[idx];
      const rawProd = rawProducts[idx] || {};
      const cleanSku = String(prod.sku).trim();
      const hasVariants = Array.isArray(prod.colorVariants) && prod.colorVariants.length > 0;
      const variantPuneSum = hasVariants
        ? prod.colorVariants.reduce((s: number, v: ProductColorVariant) => s + v.puneStock, 0)
        : 0;
      const variantMumbaiSum = hasVariants
        ? prod.colorVariants.reduce((s: number, v: ProductColorVariant) => s + v.mumbaiStock, 0)
        : 0;

      const existingInv = this.state.inventory.find(
        i => i.productId === prod.id || i.sku.toLowerCase() === cleanSku.toLowerCase()
      );
      if (!existingInv) {
        this.state.inventory.push({
          id: `inv_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
          productId: prod.id,
          sku: cleanSku,
          name: prod.name,
          category: prod.category,
          stockByLocation: {
            punePrimaryHub: hasVariants
              ? variantPuneSum
              : typeof rawProd.initialPuneStock === 'number'
              ? rawProd.initialPuneStock
              : 15,
            mumbaiWarehouse: hasVariants
              ? variantMumbaiSum
              : typeof rawProd.initialMumbaiStock === 'number'
              ? rawProd.initialMumbaiStock
              : 10
          },
          safetyStock: 5,
          reorderPoint: 10,
          unitCost: Math.round(prod.price * 0.38),
          sellingPrice: prod.price,
          batchLotNumber: `LOT-2026-${cleanSku.slice(-4)}`,
          leadTimeDays: 10,
          ...(hasVariants ? { colorVariants: structuredClone(prod.colorVariants) } : {})
        });
      } else {
        const previousSku = existingInv.sku;
        existingInv.productId = prod.id;
        existingInv.sku = cleanSku;
        existingInv.name = prod.name;
        existingInv.sellingPrice = prod.price;
        existingInv.category = prod.category;
        if (hasVariants) {
          existingInv.stockByLocation.punePrimaryHub = variantPuneSum;
          existingInv.stockByLocation.mumbaiWarehouse = variantMumbaiSum;
          existingInv.colorVariants = structuredClone(prod.colorVariants);
        } else {
          delete existingInv.colorVariants;
        }
        if (previousSku && previousSku !== cleanSku) {
          for (const bom of this.state.billOfMaterials) {
            if (bom.parentSku === previousSku) {
              bom.parentSku = cleanSku;
            }
          }
        }
      }
    }

    // Remove inventory rows for deleted catalog products so bvl_inventory stays orphan-free
    const activeProdIds = new Set(cleanProducts.map((p: any) => p.id));
    const activeSkus = new Set(cleanProducts.map((p: any) => p.sku.toLowerCase()));
    this.state.inventory = this.state.inventory.filter(
      inv => activeProdIds.has(inv.productId) || activeSkus.has(inv.sku.toLowerCase())
    );

    this.appendAuditEntry(actorEmail, 'UPDATE_CATALOG', 'STORE_MANAGEMENT', 'Updated categories and product catalog');
    return cleanCatalog;
  }

  public saveCatalog(catalogData: any, actorEmail: string): boolean {
    try {
      const cleanCatalog = this.applyCatalogUpdateInMemory(catalogData, actorEmail);
      this.writeCatalogToDiskOnly(cleanCatalog);
      this.persistState();
      if (mysqlAdapter.isConnected()) {
        this.pendingPersistPromise = this.pendingPersistPromise
          .then(() => mysqlAdapter.saveCatalogSnapshot(cleanCatalog))
          .catch((err: any) => {
            this.lastPersistError = err.message;
          });
      }
      return true;
    } catch (e) {
      console.error('Failed to save catalog.json', e);
      return false;
    }
  }

  private sanitizeSeoMetadata(raw: any): SeoMetadata | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const ogTitle = typeof raw.ogTitle === 'string' ? raw.ogTitle.trim().slice(0, 160) : '';
    const ogDescription = typeof raw.ogDescription === 'string' ? raw.ogDescription.trim().slice(0, 320) : '';
    const keywords = typeof raw.keywords === 'string'
      ? raw.keywords
          .split(',')
          .map((k: string) => k.trim())
          .filter(Boolean)
          .join(', ')
          .slice(0, 500)
      : '';
    if (!ogTitle && !ogDescription && !keywords) return undefined;
    return {
      ...(ogTitle ? { ogTitle } : {}),
      ...(ogDescription ? { ogDescription } : {}),
      ...(keywords ? { keywords } : {})
    };
  }

  public async saveSeoMetadataAsync(
    payload: {
      categories?: Record<string, SeoMetadata>;
      products?: Record<string, SeoMetadata>;
    },
    actorEmail: string
  ): Promise<any> {
    return this.withWriteLock(async () => {
      const prevState = structuredClone(this.state);
      const prevCatalog = structuredClone(this.getRawCatalog());

      const nextCatalog = structuredClone(prevCatalog);
      const catUpdates = payload.categories || {};
      const prodUpdates = payload.products || {};

      let updatedCount = 0;

      nextCatalog.categories = (nextCatalog.categories || []).map((cat: any) => {
        const key = Object.prototype.hasOwnProperty.call(catUpdates, cat.id)
          ? cat.id
          : Object.prototype.hasOwnProperty.call(catUpdates, cat.slug)
          ? cat.slug
          : null;
        if (!key) return cat;
        updatedCount += 1;
        const cleanSeo = this.sanitizeSeoMetadata(catUpdates[key]);
        const { seo: _prev, ...rest } = cat;
        return cleanSeo ? { ...rest, seo: cleanSeo } : rest;
      });

      nextCatalog.products = (nextCatalog.products || []).map((prod: any) => {
        const key = Object.prototype.hasOwnProperty.call(prodUpdates, prod.id)
          ? prod.id
          : Object.prototype.hasOwnProperty.call(prodUpdates, prod.sku)
          ? prod.sku
          : null;
        if (!key) return prod;
        updatedCount += 1;
        const cleanSeo = this.sanitizeSeoMetadata(prodUpdates[key]);
        const { seo: _prev, ...rest } = prod;
        return cleanSeo ? { ...rest, seo: cleanSeo } : rest;
      });

      this.insideAtomicTransaction = true;
      let cleanCatalog: any;
      try {
        this.catalogCache = nextCatalog;
        this.appendAuditEntry(
          actorEmail,
          'UPDATE_SEO_METADATA',
          'STORE_MANAGEMENT',
          `Updated OpenGraph & SEO metadata across ${updatedCount} category/product entries`
        );
        cleanCatalog = nextCatalog;
      } finally {
        this.insideAtomicTransaction = false;
      }

      try {
        await mysqlAdapter.saveCatalogAndStateAtomic(cleanCatalog, this.state);
        this.writeCatalogToDiskOnly(cleanCatalog);
        this.persistToDiskOnly();
        this.lastPersistError = null;
        return this.getCatalog();
      } catch (err: any) {
        this.state = prevState;
        this.catalogCache = prevCatalog;
        this.writeCatalogToDiskOnly(prevCatalog);
        this.persistToDiskOnly();
        this.lastPersistError = err.message;
        throw err;
      }
    });
  }

  public async saveCatalogAsync(catalogData: any, actorEmail: string): Promise<any> {
    return this.withWriteLock(async () => {
      const prevState = structuredClone(this.state);
      const prevCatalog = structuredClone(this.getRawCatalog());

      this.insideAtomicTransaction = true;
      let cleanCatalog: any;
      try {
        cleanCatalog = this.applyCatalogUpdateInMemory(catalogData, actorEmail);
      } finally {
        this.insideAtomicTransaction = false;
      }

      try {
        await mysqlAdapter.saveCatalogAndStateAtomic(cleanCatalog, this.state);
        this.writeCatalogToDiskOnly(cleanCatalog);
        this.persistToDiskOnly();
        this.lastPersistError = null;
        return this.getCatalog();
      } catch (err: any) {
        this.state = prevState;
        this.catalogCache = prevCatalog;
        this.writeCatalogToDiskOnly(prevCatalog);
        this.persistToDiskOnly();
        this.lastPersistError = err.message;
        throw err;
      }
    });
  }

  private initializeSeedState(): DatabaseState {
    const adminCredentials: AdminUserCredential[] = MASTER_AUTHORIZED_ACCOUNTS.map(email => ({
      userId: email,
      displayName: email === 'sunilchain@gmail.com' ? 'Sunil Chainani (Founding Partner)' : 'Bharatvarsh Support Desk',
      role: 'STORE_MANAGER',
      passwordHash: '',
      addedBy: 'system',
      addedAt: new Date().toISOString(),
      isMaster: true
    }));

    const config: StoreManagementConfig = {
      id: 'cfg_bvl_01',
      gstInvoicingEnabled: true,
      masterSuperAdmins: [...MASTER_AUTHORIZED_ACCOUNTS],
      permittedStoreManagers: [...MASTER_AUTHORIZED_ACCOUNTS],
      adminCredentials,
      abandonmentThresholdMinutes: 15,
      patronIdleTimeoutMinutes: 30,
      staffIdleTimeoutMinutes: 15,
      primaryHubCity: 'Pune',
      supplierGstin: process.env.BHARATVARSH_GSTIN || '27AABCB1234F1Z8',
      gstRatePercent: 18,
      promoCodes: [
        normalizePromoCode({
          id: 'promo_heirloom10',
          code: 'HEIRLOOM10',
          discountType: 'PERCENTAGE',
          discountValue: 10,
          targetScope: 'ALL_STOREFRONT',
          isActive: true,
          description: '10% bespoke atelier patron privilege'
        })
      ],
      updatedAt: new Date().toISOString(),
      lastUpdatedBy: 'system'
    };

    const customers: Customer[] = [
      {
        id: 'cust_01_vip',
        identityUid: 'uid_patron_01',
        fullName: 'Vikramaditya Singhania',
        email: 'vikram.singhania@heritagecrafts.in',
        phone: '+91 98201 12345',
        role: 'PATRON',
        createdAt: '2025-06-14T10:00:00Z',
        updatedAt: '2026-10-20T14:30:00Z',
        totalOrders: 6,
        lifetimeValue: 124600,
        averageOrderValue: 20766,
        refundRate: 0,
        daysSinceLastOrder: 12,
        lastOrderDate: '2026-10-30T11:00:00Z',
        rfmSegment: 'Champions/VIPs',
        rfmScore: { recency: 5, frequency: 5, monetary: 5 },
        discountOrdersCount: 0,
        loyaltyPoints: 3450,
        storeCreditBalance: 5000,
        tags: ['VIP Patron', 'Custom Debossing Patron', 'Transit Collector'],
        utmSource: 'ArchitecturalDigest_Editorial',
        utmMedium: 'Affiliate',
        acquisitionCost: 1850
      },
      {
        id: 'cust_02_recent',
        identityUid: 'uid_patron_02',
        fullName: 'Ananya Deshmukh',
        email: 'ananya.deshmukh@gmail.com',
        phone: '+91 99887 65432',
        role: 'PATRON',
        createdAt: '2026-10-02T12:00:00Z',
        updatedAt: '2026-10-02T12:00:00Z',
        totalOrders: 1,
        lifetimeValue: 14500,
        averageOrderValue: 14500,
        refundRate: 0,
        daysSinceLastOrder: 40,
        lastOrderDate: '2026-10-02T12:00:00Z',
        rfmSegment: 'Promising/Recent',
        rfmScore: { recency: 4, frequency: 2, monetary: 3 },
        discountOrdersCount: 0,
        loyaltyPoints: 300,
        storeCreditBalance: 0,
        tags: ['First Time Buyer', 'Women Luxury Collection'],
        utmSource: 'Instagram_Organics',
        utmMedium: 'Social',
        acquisitionCost: 920
      },
      {
        id: 'cust_03_atrisk',
        identityUid: 'uid_patron_03',
        fullName: 'Karan Mehra',
        email: 'karan.mehra@apextech.co',
        phone: '+91 97112 34567',
        role: 'PATRON',
        createdAt: '2025-01-10T09:30:00Z',
        updatedAt: '2025-11-04T15:00:00Z',
        totalOrders: 2,
        lifetimeValue: 32700,
        averageOrderValue: 16350,
        refundRate: 0,
        daysSinceLastOrder: 142,
        lastOrderDate: '2026-06-22T08:00:00Z',
        rfmSegment: 'At-Risk/Churning',
        rfmScore: { recency: 1, frequency: 3, monetary: 4 },
        discountOrdersCount: 0,
        loyaltyPoints: 850,
        storeCreditBalance: 1200,
        tags: ['Dormant High Value', 'Transit Folio Owner'],
        utmSource: 'Google_Search',
        utmMedium: 'CPC',
        acquisitionCost: 2400
      },
      {
        id: 'cust_04_bargain',
        identityUid: 'uid_patron_04',
        fullName: 'Rohan Gupta',
        email: 'rohan.gupta92@yahoo.com',
        phone: '+91 96543 21098',
        role: 'PATRON',
        createdAt: '2025-11-20T16:00:00Z',
        updatedAt: '2026-09-15T18:00:00Z',
        totalOrders: 3,
        lifetimeValue: 11400,
        averageOrderValue: 3800,
        refundRate: 33.3,
        daysSinceLastOrder: 57,
        lastOrderDate: '2026-09-15T18:00:00Z',
        rfmSegment: 'Bargain Hunters',
        rfmScore: { recency: 3, frequency: 3, monetary: 1 },
        discountOrdersCount: 3,
        loyaltyPoints: 120,
        storeCreditBalance: 0,
        tags: ['Discount Sensitive', 'Belt Collector'],
        utmSource: 'Newsletter_Flash',
        utmMedium: 'Email',
        acquisitionCost: 450
      },
      {
        id: 'cust_00_sunil',
        identityUid: 'uid_admin_sunil',
        fullName: 'Sunil Chainani (Founding Partner)',
        email: 'sunilchain@gmail.com',
        phone: '+91 98200 00001',
        role: 'STORE_MANAGER',
        createdAt: '2025-01-01T00:00:00Z',
        updatedAt: '2026-11-11T00:00:00Z',
        totalOrders: 0,
        lifetimeValue: 0,
        averageOrderValue: 0,
        refundRate: 0,
        daysSinceLastOrder: 999,
        rfmSegment: 'Promising/Recent',
        rfmScore: { recency: 1, frequency: 1, monetary: 1 },
        discountOrdersCount: 0,
        loyaltyPoints: 0,
        storeCreditBalance: 0,
        tags: ['Master Store Manager', 'Executive'],
        acquisitionCost: 0
      }
    ];

    const addresses: CustomerAddress[] = [
      {
        id: 'addr_01',
        customerId: 'cust_01_vip',
        recipientName: 'Vikramaditya Singhania',
        phone: '+91 98201 12345',
        street: '42 Singhania Manor, Altamount Road',
        city: 'Mumbai',
        state: 'Maharashtra',
        pincode: '400026',
        country: 'India',
        isDefault: true,
        addressType: 'SHIPPING',
        createdAt: '2025-05-14T10:00:00Z',
        updatedAt: '2026-10-30T11:00:00Z'
      },
      {
        id: 'addr_02',
        customerId: 'cust_02_recent',
        recipientName: 'Ananya Deshmukh',
        phone: '+91 99887 65432',
        street: 'Penthouse 12B, Koregaon Park Plaza',
        city: 'Pune',
        state: 'Maharashtra',
        pincode: '411001',
        country: 'India',
        isDefault: true,
        addressType: 'SHIPPING',
        createdAt: '2026-10-02T12:00:00Z',
        updatedAt: '2026-11-08T14:20:00Z'
      }
    ];

    // Fresh deployments start strictly clean with zero demo transactional records
    const orders: Order[] = [];
    const hotStampingVectors: HotStampingVector[] = [];
    const warranties: WarrantyRegistration[] = [];
    const careKitDispatches: CareKitDispatch[] = [];

    const corporateGiftingLeads: CorporateGiftingLead[] = [
      {
        id: 'corp_01',
        companyName: 'Kotak Wealth Management Private Client Group',
        contactPerson: 'Meera Nair (Head of Private Gifting)',
        email: 'meera.nair@kotakwealth.in',
        phone: '+91 98190 55432',
        estimatedQuantity: 120,
        budgetRangeInr: '₹15,00,000 - ₹20,00,000',
        interestCategory: 'TRANSIT_FOLIOS',
        status: 'SWATCH_DISPATCHED',
        swatchKitAwb: 'SR-SWATCH-99120',
        notes: 'Requested vegetable-tanned bridle leather folios in London Tan with custom debossed corporate crest in antique gold foil.',
        dealValueInr: 1850000,
        createdAt: '2026-11-05T11:00:00Z'
      },
      {
        id: 'corp_02',
        companyName: 'McKinsey & Co. Mumbai Practice',
        contactPerson: 'Aditya Birla (Alumni Relations)',
        email: 'aditya_birla@mckinsey.com',
        phone: '+91 99200 44321',
        estimatedQuantity: 65,
        budgetRangeInr: '₹6,00,000 - ₹8,00,000',
        interestCategory: 'EVERYDAY_CARRY',
        status: 'QUOTE_ISSUED',
        dealValueInr: 740000,
        notes: 'Selected Bifold Heirloom Folios with personalized individual partner monograms.',
        createdAt: '2026-11-07T14:30:00Z'
      }
    ];

    const supportTickets: SupportTicket[] = [
      {
        id: 'tkt_01',
        ticketNumber: 'TKT-2026-881',
        customerId: 'cust_01_vip',
        customerName: 'Vikramaditya Singhania',
        customerEmail: 'vikram.singhania@heritagecrafts.in',
        channel: 'WHATSAPP',
        subject: 'Bespoke Folio Care & Heirloom Patina Advice',
        category: 'MONOGRAM_REQUEST',
        priority: 'VIP_URGENT',
        status: 'IN_PROGRESS',
        assignedTo: 'support@bharatvarshcrafts.com',
        slaBreachHours: 2,
        createdAt: '2026-11-10T09:15:00Z',
        updatedAt: '2026-11-11T14:00:00Z',
        messages: [
          {
            id: 'm1',
            sender: 'PATRON',
            text: 'Good morning. The Diplomat Briefcase arrived in splendid condition. I wish to know if your master artisan recommends applying the organic beeswax balm before my journey to Geneva next Tuesday?',
            timestamp: '2026-11-10T09:15:00Z',
            channel: 'WHATSAPP'
          },
          {
            id: 'm2',
            sender: 'AGENT',
            text: 'Greetings Mr. Singhania. We are thrilled to hear! For your Geneva trip, our master leathercraftsman recommends a light buff with horsehair brush first. The initial factory coat of beeswax balm will shield against mountain moisture.',
            timestamp: '2026-11-10T09:40:00Z',
            channel: 'WHATSAPP'
          }
        ]
      },
      {
        id: 'tkt_02',
        ticketNumber: 'TKT-2026-882',
        customerId: 'cust_04_bargain',
        customerName: 'Rohan Gupta',
        customerEmail: 'rohan.gupta92@yahoo.com',
        channel: 'EMAIL',
        subject: 'Belt Size Exchange Request (Size 34 to 36)',
        category: 'SIZE_EXCHANGE',
        priority: 'MEDIUM',
        status: 'OPEN',
        assignedTo: 'support@bharatvarshcrafts.com',
        slaBreachHours: 24,
        createdAt: '2026-11-11T08:00:00Z',
        updatedAt: '2026-11-11T08:00:00Z',
        messages: [
          {
            id: 'm3',
            sender: 'PATRON',
            text: 'I ordered the Rajputana Bridle Belt in 34 inch but require a 36 inch waist fit. Please arrange reverse pickup.',
            timestamp: '2026-11-11T08:00:00Z',
            channel: 'EMAIL'
          }
        ]
      }
    ];

    const carts: CartRecord[] = [];

    const inventory: ProductInventory[] = [
      {
        id: 'inv_01',
        productId: 'prod-m-belt-01',
        sku: 'BVL-MEN-BLT-01',
        name: 'The Rajputana Bridle Belt',
        category: 'men',
        stockByLocation: { punePrimaryHub: 24, mumbaiWarehouse: 48 },
        safetyStock: 15,
        reorderPoint: 20,
        unitCost: 1450,
        sellingPrice: 4200,
        batchLotNumber: 'LOT-2026-BLT-04',
        leadTimeDays: 7
      },
      {
        id: 'inv_02',
        productId: 'prod-m-wal-01',
        sku: 'BVL-MEN-WAL-01',
        name: 'The Bifold Heirloom Folio',
        category: 'men',
        stockByLocation: { punePrimaryHub: 32, mumbaiWarehouse: 65 },
        safetyStock: 20,
        reorderPoint: 25,
        unitCost: 1150,
        sellingPrice: 3800,
        batchLotNumber: 'LOT-2026-WAL-02',
        leadTimeDays: 5
      },
      {
        id: 'inv_03',
        productId: 'prod-w-purse-01',
        sku: 'BVL-WOM-PRS-01',
        name: 'The Meera Structured Flap Purse',
        category: 'women',
        stockByLocation: { punePrimaryHub: 8, mumbaiWarehouse: 14 },
        safetyStock: 6,
        reorderPoint: 10,
        unitCost: 5200,
        sellingPrice: 14500,
        batchLotNumber: 'LOT-2026-PRS-09',
        leadTimeDays: 14
      },
      {
        id: 'inv_04',
        productId: 'prod-w-wal-01',
        sku: 'BVL-WOM-WAL-01',
        name: 'The Devika Zip-Around Continental',
        category: 'women',
        stockByLocation: { punePrimaryHub: 14, mumbaiWarehouse: 18 },
        safetyStock: 8,
        reorderPoint: 12,
        unitCost: 2300,
        sellingPrice: 6200,
        batchLotNumber: 'LOT-2026-WWAL-07',
        leadTimeDays: 7
      },
      {
        id: 'inv_05',
        productId: 'prod-w-blt-01',
        sku: 'BVL-WOM-BLT-01',
        name: 'The Padmavati Cinch Belt',
        category: 'women',
        stockByLocation: { punePrimaryHub: 19, mumbaiWarehouse: 22 },
        safetyStock: 8,
        reorderPoint: 12,
        unitCost: 1350,
        sellingPrice: 3600,
        batchLotNumber: 'LOT-2026-WBLT-05',
        leadTimeDays: 6
      },
      {
        id: 'inv_06',
        productId: 'prod-t-bpk-01',
        sku: 'BVL-TRV-BPK-01',
        name: 'The Himalayan Transit Rucksack',
        category: 'travell',
        stockByLocation: { punePrimaryHub: 5, mumbaiWarehouse: 9 },
        safetyStock: 4,
        reorderPoint: 8,
        unitCost: 8900,
        sellingPrice: 24800,
        batchLotNumber: 'LOT-2026-BPK-03',
        leadTimeDays: 18
      },
      {
        id: 'inv_07',
        productId: 'prod-t-brf-01',
        sku: 'BVL-TRV-BRF-01',
        name: 'The Viceroy Diplomat Briefcase',
        category: 'travell',
        stockByLocation: { punePrimaryHub: 4, mumbaiWarehouse: 6 },
        safetyStock: 3,
        reorderPoint: 5,
        unitCost: 10800,
        sellingPrice: 28900,
        batchLotNumber: 'LOT-2026-BRF-01',
        leadTimeDays: 21
      }
    ];

    const billOfMaterials: BillOfMaterialsItem[] = [
      {
        id: 'bom_01',
        parentSku: 'BVL-TRV-BRF-01',
        materialName: 'A-Grade Full Grain Veg-Tanned Steerhide (Kanpur)',
        quantityPerUnit: 18,
        unit: 'SQ_FT',
        inventoryOnHand: 450,
        safetyStock: 100,
        vendorName: 'Ganga Heritage Tanneries Ltd'
      },
      {
        id: 'bom_02',
        parentSku: 'BVL-TRV-BRF-01',
        materialName: 'Sand-Cast Solid Antique Brass Push Locks & Rivets',
        quantityPerUnit: 2,
        unit: 'PIECES',
        inventoryOnHand: 84,
        safetyStock: 20,
        vendorName: 'Aligarh Precision Hardware Guild'
      },
      {
        id: 'bom_03',
        parentSku: 'BVL-TRV-BRF-01',
        materialName: 'Bonded Heavy Nylon Thread (Fil-Au-Chinois match)',
        quantityPerUnit: 45,
        unit: 'METERS',
        inventoryOnHand: 1800,
        safetyStock: 300,
        vendorName: 'Vardhman Specialty Yarns'
      },
      {
        id: 'bom_04',
        parentSku: 'BVL-ALL',
        materialName: 'Organic Beeswax & Jojoba Conditioning Balm (50g jar)',
        quantityPerUnit: 1,
        unit: 'GRAMS',
        inventoryOnHand: 320,
        safetyStock: 50,
        vendorName: 'Himalayan Organic Apiaries'
      }
    ];

    const gstInvoices: GSTInvoice[] = [];

    const gstCreditNotes: GSTCreditNote[] = [];

    const auditLogs: AuditLogEntry[] = [
      {
        id: 'audit_01',
        actorEmail: 'sunilchain@gmail.com',
        action: 'INITIALIZE_SYSTEM',
        category: 'STORE_MANAGEMENT',
        details: 'Bharatvarsh Leathercrafts LLP CRM & ERP engine bootstrapped with Pune Primary Hub',
        timestamp: '2026-11-01T00:00:00Z'
      },
      {
        id: 'audit_02',
        actorEmail: 'support@bharatvarshcrafts.com',
        action: 'ENABLE_GST_INVOICING',
        category: 'GST_INVOICING',
        details: 'GST Invoicing module active with Maharashtra GSTIN 27AABCB1234F1Z8 (Pune Primary Hub)',
        timestamp: '2026-11-01T00:05:00Z'
      }
    ];

    return {
      customers,
      addresses,
      orders,
      hotStampingVectors,
      warranties,
      careKitDispatches,
      corporateGiftingLeads,
      supportTickets,
      carts,
      inventory,
      billOfMaterials,
      gstInvoices,
      gstCreditNotes,
      auditLogs,
      config,
      patronCredentials: {},
      processedWebhookIds: [],
      knowledgeBase: this.getDefaultKnowledgeBaseEntries(),
      marketingSpends: [],
      loyaltyTransactions: []
    };
  }

  // --- Audit Logging (Append-Only) ---
  private appendAuditEntry(
    actorEmail: string,
    action: string,
    category: AuditLogEntry['category'],
    details: string,
    ipAddress?: string
  ): AuditLogEntry {
    const entry: AuditLogEntry = {
      id: `audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      actorEmail,
      action,
      category,
      details,
      timestamp: new Date().toISOString(),
      ipAddress
    };
    if (!Array.isArray(this.state.auditLogs)) {
      this.state.auditLogs = [];
    }
    this.state.auditLogs.unshift(entry);
    return entry;
  }

  public logAudit(
    actorEmail: string,
    action: string,
    category: AuditLogEntry['category'],
    details: string,
    ipAddress?: string
  ): AuditLogEntry {
    const entry = this.appendAuditEntry(actorEmail, action, category, details, ipAddress);
    this.persistState();
    return entry;
  }

  public getAuditLogs(): AuditLogEntry[] {
    return this.state.auditLogs;
  }

  // --- Store Management & Access Control ---
  public getConfig(): StoreManagementConfig {
    return {
      ...this.state.config,
      // Never leak password hashes to UI
      adminCredentials: (this.state.config.adminCredentials || []).map(a => ({
        ...a,
        passwordHash: undefined
      }))
    };
  }

  public updateGstInvoicing(enabled: boolean, actorEmail: string): boolean {
    if (!this.isMasterAuthorized(actorEmail)) {
      throw new Error(`Unauthorized: ${actorEmail} does not hold Master Super-Admin privileges to update GST settings.`);
    }
    this.state.config.gstInvoicingEnabled = enabled;
    this.state.config.updatedAt = new Date().toISOString();
    this.state.config.lastUpdatedBy = actorEmail;

    this.logAudit(
      actorEmail,
      enabled ? 'ENABLE_GST_INVOICING' : 'DISABLE_GST_INVOICING',
      'GST_INVOICING',
      `GST Invoicing was ${enabled ? 'enabled' : 'suspended'}. Invoice & credit note issuance ${enabled ? 'active' : 'halted'}.`
    );
    this.persistState();
    return true;
  }

  public getPromoByCode(rawCode?: string): PromoCode | null {
    if (!rawCode || typeof rawCode !== 'string') return null;
    const normalized = rawCode.trim().toUpperCase();
    if (!normalized) return null;
    const rules = this.state.config.promoCodes || [];
    const match = rules.find(r => r.code.trim().toUpperCase() === normalized);
    return match ? normalizePromoCode(match) : null;
  }

  public validatePromoCode(rawCode?: string): PromoCodeRule | null {
    const promo = this.getPromoByCode(rawCode);
    if (!promo) return null;
    const sched = isPromoWithinScheduleAndQuota(promo);
    if (!sched.ok) return null;
    return promo;
  }

  public evaluatePromoCode(
    rawCode: string,
    lines: PromoEvaluatableLine[],
    fallbackSubtotal?: number
  ): PromoEvaluationResult | null {
    const promo = this.getPromoByCode(rawCode);
    if (!promo) return null;
    return evaluatePromoForCart(promo, lines, {
      fallbackSubtotal,
      products: this.getRawCatalog().products || []
    });
  }

  public updateOperationalSettings(
    updates: {
      abandonmentThresholdMinutes?: number;
      patronIdleTimeoutMinutes?: number;
      staffIdleTimeoutMinutes?: number;
      supplierGstin?: string;
      gstRatePercent?: number;
      promoCodes?: Array<Partial<PromoCodeRule> & { code: string }>;
    },
    actorEmail: string
  ): StoreManagementConfig {
    if (!this.isStoreManagementAuthorized(actorEmail)) {
      throw new Error(`Access Denied: ${actorEmail} is not authorized to update store operational rules.`);
    }

    if (updates.abandonmentThresholdMinutes !== undefined) {
      const mins = Math.floor(Number(updates.abandonmentThresholdMinutes));
      if (!Number.isFinite(mins) || mins < 1 || mins > 1440) {
        throw new Error('Abandonment threshold must be between 1 and 1440 minutes.');
      }
      this.state.config.abandonmentThresholdMinutes = mins;
    }

    if (updates.patronIdleTimeoutMinutes !== undefined) {
      const mins = Math.floor(Number(updates.patronIdleTimeoutMinutes));
      if (!Number.isFinite(mins) || mins < 5 || mins > 240) {
        throw new Error('Patron idle session timeout must be between 5 and 240 minutes.');
      }
      this.state.config.patronIdleTimeoutMinutes = mins;
    }

    if (updates.staffIdleTimeoutMinutes !== undefined) {
      const mins = Math.floor(Number(updates.staffIdleTimeoutMinutes));
      if (!Number.isFinite(mins) || mins < 5 || mins > 120) {
        throw new Error('Staff & Admin idle session timeout must be between 5 and 120 minutes.');
      }
      this.state.config.staffIdleTimeoutMinutes = mins;
    }

    if (updates.supplierGstin !== undefined) {
      const cleanGstin = String(updates.supplierGstin).trim().toUpperCase();
      if (cleanGstin.length < 10 || cleanGstin.length > 15) {
        throw new Error('Supplier GSTIN must be a valid 15-character GSTIN identifier.');
      }
      this.state.config.supplierGstin = cleanGstin;
    }

    if (updates.gstRatePercent !== undefined) {
      const rate = Number(updates.gstRatePercent);
      if (!Number.isFinite(rate) || rate < 0 || rate > 28) {
        throw new Error('GST rate percentage must be between 0% and 28%.');
      }
      this.state.config.gstRatePercent = Number(rate.toFixed(2));
    }

    if (Array.isArray(updates.promoCodes)) {
      const existingByCode = new Map(
        (this.state.config.promoCodes || []).map(existing => [
          existing.code.trim().toUpperCase(),
          normalizePromoCode(existing)
        ])
      );
      const seen = new Set<string>();
      const cleaned: PromoCodeRule[] = [];
      for (const rawRule of updates.promoCodes) {
        const existing = rawRule?.code ? existingByCode.get(String(rawRule.code).trim().toUpperCase()) : undefined;
        const normalizedRule = normalizePromoCode({
          ...rawRule,
          ...(rawRule?.usedCount === undefined && existing?.usedCount !== undefined
            ? { usedCount: existing.usedCount }
            : {})
        });

        if (!normalizedRule.code) {
          throw new Error('Promo rule code cannot be empty.');
        }

        if (normalizedRule.discountType === 'PERCENTAGE') {
          if (
            !Number.isFinite(normalizedRule.discountValue) ||
            normalizedRule.discountValue <= 0 ||
            normalizedRule.discountValue > 90
          ) {
            throw new Error(
              `Invalid promo rule "${normalizedRule.code}" (percentage discount must be between 1% and 90%).`
            );
          }
        } else {
          if (
            !Number.isFinite(normalizedRule.discountValue) ||
            normalizedRule.discountValue <= 0 ||
            normalizedRule.discountValue > 500000
          ) {
            throw new Error(
              `Invalid promo rule "${normalizedRule.code}" (flat INR discount must be between ₹1 and ₹5,00,000).`
            );
          }
        }

        if (normalizedRule.targetScope === 'SELECTED_PRODUCTS' && (!normalizedRule.targetProductIds || normalizedRule.targetProductIds.length === 0)) {
          throw new Error(`Promo rule "${normalizedRule.code}" requires at least one selected product.`);
        }
        if (normalizedRule.targetScope === 'SPECIFIC_COLOR_ALL' && (!normalizedRule.targetColorNames || normalizedRule.targetColorNames.length === 0)) {
          throw new Error(`Promo rule "${normalizedRule.code}" requires at least one colour target.`);
        }
        if (
          normalizedRule.targetScope === 'SPECIFIC_PRODUCT_COLOR' &&
          (!normalizedRule.targetProductVariants || normalizedRule.targetProductVariants.length === 0)
        ) {
          throw new Error(
            `Promo rule "${normalizedRule.code}" requires at least one Product + Colour combination.`
          );
        }

        if (normalizedRule.validFrom && normalizedRule.validUntil) {
          const fromMs = Date.parse(normalizedRule.validFrom);
          const untilMs = Date.parse(normalizedRule.validUntil);
          if (!Number.isNaN(fromMs) && !Number.isNaN(untilMs) && fromMs > untilMs) {
            throw new Error(`Promo rule "${normalizedRule.code}" has Valid From later than Valid Until.`);
          }
        }

        if (seen.has(normalizedRule.code)) continue;
        seen.add(normalizedRule.code);
        cleaned.push(normalizedRule);
      }
      this.state.config.promoCodes = cleaned;
    }

    this.state.config.updatedAt = new Date().toISOString();
    this.state.config.lastUpdatedBy = actorEmail;

    this.appendAuditEntry(
      actorEmail,
      'UPDATE_OPERATIONAL_RULES',
      'STORE_MANAGEMENT',
      `Updated operational rules (Abandonment SLA: ${this.state.config.abandonmentThresholdMinutes}m, Idle Timeouts: Patron ${this.state.config.patronIdleTimeoutMinutes ?? 30}m / Staff ${this.state.config.staffIdleTimeoutMinutes ?? 15}m, GST: ${this.state.config.gstRatePercent}%, GSTIN: ${this.state.config.supplierGstin}, Active Promos: ${
        this.state.config.promoCodes
          .filter(p => p.isActive ?? p.active)
          .map(p => `${p.code}:${p.discountType === 'FLAT_INR' ? `₹${p.discountValue}` : `${p.discountValue}%`}[${p.targetScope}]`)
          .join(', ') || 'None'
      })`
    );
    this.persistState();
    return this.getConfig();
  }

  public isMasterAuthorized(email: string): boolean {
    if (!email) return false;
    const cleanEmail = email.trim().toLowerCase();
    return MASTER_AUTHORIZED_ACCOUNTS.map(e => e.toLowerCase()).includes(cleanEmail);
  }

  public isStoreManagementAuthorized(email: string): boolean {
    if (!email) return false;
    const cleanEmail = email.trim().toLowerCase();
    if (this.isMasterAuthorized(cleanEmail)) return true;
    return this.state.config.permittedStoreManagers.map(e => e.toLowerCase()).includes(cleanEmail);
  }

  public getStaffRole(email: string): UserRole {
    if (!email) return 'PATRON';
    const cleanEmail = email.trim().toLowerCase();
    if (this.isMasterAuthorized(cleanEmail)) return 'STORE_MANAGER';
    if (!this.isStoreManagementAuthorized(cleanEmail)) return 'PATRON';
    const cred = (this.state.config.adminCredentials || []).find(c => c.userId.toLowerCase() === cleanEmail);
    const role = cred?.role;
    if (role === 'STORE_MANAGER' || role === 'SUPPORT_AGENT' || role === 'LOGISTICS_COORDINATOR') {
      return role;
    }
    return 'STORE_MANAGER';
  }

  public getStoreManagerAlertEmails(): string[] {
    const emails = new Set<string>();
    for (const acc of MASTER_AUTHORIZED_ACCOUNTS) {
      if (acc && acc.includes('@')) emails.add(acc.trim().toLowerCase());
    }
    for (const email of this.state.config.permittedStoreManagers || []) {
      const clean = String(email || '').trim().toLowerCase();
      if (clean && clean.includes('@') && this.getStaffRole(clean) === 'STORE_MANAGER') {
        emails.add(clean);
      }
    }
    return Array.from(emails);
  }

  public verifyAdminLogin(userId: string, password?: string): { valid: boolean; reason?: string } {
    const clean = userId.trim().toLowerCase();
    if (!this.isStoreManagementAuthorized(clean)) {
      return { valid: false, reason: 'Not an authorized admin account' };
    }
    const cred = (this.state.config.adminCredentials || []).find(c => c.userId.toLowerCase() === clean);
    if (!cred || !cred.passwordHash || cred.passwordHash.length === 0) {
      return {
        valid: false,
        reason: 'Password login is disabled for this admin account until a password is set. Please continue with Google Sign-In.'
      };
    }
    if (!password) {
      return { valid: false, reason: 'Admin password is required' };
    }

    const check = verifyPassword(password, cred.passwordHash);
    if (!check.valid) {
      return { valid: false, reason: 'Invalid admin credentials' };
    }

    if (check.needsRehash) {
      cred.passwordHash = hashPassword(password);
      this.persistState();
    }

    return { valid: true };
  }

  public verifyPatronLogin(email: string, password?: string): { valid: boolean; reason?: string } {
    const clean = email.trim().toLowerCase();
    if (!clean) {
      return { valid: false, reason: 'Email address is required' };
    }
    if (!password) {
      return { valid: false, reason: 'Password is required' };
    }

    const credsMap = this.state.patronCredentials || {};
    const cred = credsMap[clean];
    if (!cred || !cred.passwordHash) {
      return {
        valid: false,
        reason: 'No password is configured for this account. Please sign in with Google or create a new account.'
      };
    }

    const check = verifyPassword(password, cred.passwordHash);
    if (!check.valid) {
      return { valid: false, reason: 'Invalid email or password' };
    }

    if (check.needsRehash) {
      cred.passwordHash = hashPassword(password);
      cred.updatedAt = new Date().toISOString();
      this.persistState();
    }

    return { valid: true };
  }

  public registerPatronWithPassword(data: {
    email: string;
    password: string;
    fullName: string;
    phone?: string;
    address?: {
      street?: string;
      city?: string;
      state?: string;
      pincode?: string;
      country?: string;
    };
  }): { customer: Customer } {
    const cleanEmail = (data.email || '').trim().toLowerCase();
    const cleanName = (data.fullName || '').trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new Error('A valid email address is required.');
    }
    if (!cleanName) {
      throw new Error('Full name is required.');
    }
    if (!data.password || data.password.length < 8) {
      throw new Error('Password must be at least 8 characters long.');
    }
    if (this.isStoreManagementAuthorized(cleanEmail)) {
      throw new Error('Authorized admin User IDs cannot self-register. Please sign in with Google or contact a Master Admin.');
    }

    if (!this.state.patronCredentials) {
      this.state.patronCredentials = {};
    }

    const existingCred = this.state.patronCredentials[cleanEmail];
    const existingCustomer = this.state.customers.find(c => c.email.toLowerCase() === cleanEmail);
    if (existingCred || existingCustomer) {
      throw new Error('ACCOUNT_EXISTS: An account with this email already exists. Please sign in or continue with Google.');
    }

    const hasAddress =
      data.address &&
      data.address.street &&
      data.address.city &&
      data.address.state &&
      data.address.pincode;

    const { customer } = this.findOrCreateCustomer({
      email: cleanEmail,
      phone: data.phone,
      fullName: cleanName,
      role: 'PATRON',
      address: hasAddress
        ? {
            street: data.address!.street!,
            city: data.address!.city!,
            state: data.address!.state!,
            pincode: data.address!.pincode!,
            country: data.address!.country || 'India'
          }
        : undefined
    });

    this.state.patronCredentials[cleanEmail] = {
      email: cleanEmail,
      passwordHash: hashPassword(data.password),
      updatedAt: new Date().toISOString()
    };

    this.logAudit(cleanEmail, 'PATRON_REGISTERED', 'AUTH_PERMISSION', `Registered new patron account for ${cleanEmail}`);
    this.persistState();
    return { customer };
  }

  public addPermittedManager(
    newUserId: string,
    actorEmail: string,
    displayName?: string,
    password?: string,
    role?: UserRole
  ): boolean {
    if (!this.isMasterAuthorized(actorEmail)) {
      throw new Error(`Access Denied: ${actorEmail} does not hold Master Super-Admin privileges to add admin User IDs.`);
    }
    const clean = newUserId.trim().toLowerCase();
    if (!clean) throw new Error('User ID / Email cannot be empty');

    const isTargetMaster = this.isMasterAuthorized(clean);
    const allowedStaffRoles: UserRole[] = ['STORE_MANAGER', 'SUPPORT_AGENT', 'LOGISTICS_COORDINATOR'];
    const normalizedRole: UserRole = isTargetMaster
      ? 'STORE_MANAGER'
      : role && allowedStaffRoles.includes(role)
      ? role
      : 'STORE_MANAGER';

    if (!this.state.config.permittedStoreManagers.map(e => e.toLowerCase()).includes(clean)) {
      this.state.config.permittedStoreManagers.push(clean);
    }

    const existingCredIdx = (this.state.config.adminCredentials || []).findIndex(c => c.userId.toLowerCase() === clean);
    const credEntry: AdminUserCredential = {
      userId: clean,
      displayName: displayName?.trim() || clean.split('@')[0],
      role: normalizedRole,
      passwordHash: password ? hashPassword(password) : '',
      addedBy: actorEmail,
      addedAt: new Date().toISOString(),
      isMaster: isTargetMaster
    };

    if (!this.state.config.adminCredentials) {
      this.state.config.adminCredentials = [];
    }

    if (existingCredIdx >= 0) {
      const prevCred = this.state.config.adminCredentials[existingCredIdx];
      this.state.config.adminCredentials[existingCredIdx] = {
        ...prevCred,
        displayName: displayName?.trim() ? displayName.trim() : prevCred.displayName,
        role: isTargetMaster ? 'STORE_MANAGER' : role && allowedStaffRoles.includes(role) ? role : prevCred.role || 'STORE_MANAGER',
        ...(password ? { passwordHash: credEntry.passwordHash } : {})
      };
    } else {
      this.state.config.adminCredentials.push(credEntry);
    }

    this.state.config.updatedAt = new Date().toISOString();
    this.state.config.lastUpdatedBy = actorEmail;

    this.logAudit(
      actorEmail,
      'ADD_PERMITTED_MANAGER',
      'AUTH_PERMISSION',
      `Added/updated staff User ID "${clean}" with role ${normalizedRole}`
    );
    this.persistState();
    return true;
  }

  public removePermittedManager(targetEmail: string, actorEmail: string): boolean {
    if (!this.isMasterAuthorized(actorEmail)) {
      throw new Error(`Access Denied: ${actorEmail} does not hold Master Super-Admin privileges to revoke admin User IDs.`);
    }
    const clean = targetEmail.trim().toLowerCase();
    if (MASTER_AUTHORIZED_ACCOUNTS.map(e => e.toLowerCase()).includes(clean)) {
      throw new Error(`Cannot revoke founding master super-admin access for ${clean}`);
    }
    this.state.config.permittedStoreManagers = this.state.config.permittedStoreManagers.filter(
      e => e.toLowerCase() !== clean
    );
    this.state.config.adminCredentials = (this.state.config.adminCredentials || []).filter(
      c => c.userId.toLowerCase() !== clean
    );
    this.state.config.updatedAt = new Date().toISOString();
    this.state.config.lastUpdatedBy = actorEmail;
    this.logAudit(
      actorEmail,
      'REMOVE_PERMITTED_MANAGER',
      'AUTH_PERMISSION',
      `Removed User ID "${clean}" from authorized Admin access list`
    );
    this.persistState();
    return true;
  }

  public async deleteAdminUserAsync(targetEmail: string, actorEmail: string): Promise<boolean> {
    return this.withWriteLock(async () => {
      if (!this.isMasterAuthorized(actorEmail)) {
        throw new Error(`Access Denied: ${actorEmail} does not hold Master Super-Admin privileges to revoke admin User IDs.`);
      }
      const clean = targetEmail.trim().toLowerCase();
      if (!clean) throw new Error('User ID or Email is required');
      if (MASTER_AUTHORIZED_ACCOUNTS.map(e => e.toLowerCase()).includes(clean)) {
        throw new Error(`Cannot revoke founding master super-admin access for ${clean}`);
      }

      const prevState = structuredClone(this.state);
      this.insideAtomicTransaction = true;
      try {
        this.state.config.permittedStoreManagers = this.state.config.permittedStoreManagers.filter(
          e => e.toLowerCase() !== clean
        );
        this.state.config.adminCredentials = (this.state.config.adminCredentials || []).filter(
          c => c.userId.toLowerCase() !== clean
        );
        this.state.config.updatedAt = new Date().toISOString();
        this.state.config.lastUpdatedBy = actorEmail;
        this.appendAuditEntry(
          actorEmail,
          'REMOVE_PERMITTED_MANAGER',
          'AUTH_PERMISSION',
          `Removed User ID "${clean}" from authorized Admin access list`
        );
        this.insideAtomicTransaction = false;

        await mysqlAdapter.deleteAdminUser(clean, this.state);
        this.persistToDiskOnly();
        this.lastPersistError = null;
        return true;
      } catch (err: any) {
        this.insideAtomicTransaction = false;
        this.state = prevState;
        this.persistToDiskOnly();
        this.lastPersistError = err.message;
        throw err;
      }
    });
  }

  // --- Customers & Deduplication ---
  public getCustomers(options?: { includeArchived?: boolean }): Customer[] {
    if (options?.includeArchived) {
      return this.state.customers;
    }
    return this.state.customers.filter(c => c.isActive !== false);
  }

  public getCustomerById(id: string): Customer | undefined {
    return this.state.customers.find(c => c.id === id || c.identityUid === id || c.email.toLowerCase() === id.toLowerCase());
  }

  public enrichWishlistItems(rawWishlist: WishlistItem[] = []): EnrichedWishlistItem[] {
    if (!Array.isArray(rawWishlist) || rawWishlist.length === 0) return [];
    const liveCatalog = this.getCatalog();
    const products: any[] = Array.isArray(liveCatalog?.products) ? liveCatalog.products : [];
    const sorted = [...rawWishlist].sort((a, b) =>
      String(b.addedAt || '').localeCompare(String(a.addedAt || ''))
    );

    return sorted.map((entry) => {
      const prod = products.find(p => p.id === entry.productId || p.sku === entry.sku);
      if (!prod) {
        return {
          productId: entry.productId,
          sku: entry.sku,
          productName: entry.productName,
          addedAt: entry.addedAt,
          price: 0,
          effectivePrice: 0,
          currency: 'INR',
          imageUrl: '/assets/images/product_men_belt_wallet_1794461808951.jpg',
          inStock: false,
          stockCount: 0,
          puneStock: 0,
          mumbaiStock: 0,
          allowCustomization: false,
          isCatalogAvailable: false
        };
      }

      const effectivePrice =
        typeof prod.offerPrice === 'number' && prod.offerPrice > 0 && prod.offerPrice <= prod.price
          ? prod.offerPrice
          : prod.price;
      const primaryImage =
        (Array.isArray(prod.images) && prod.images[0]) ||
        prod.image ||
        '/assets/images/product_men_belt_wallet_1794461808951.jpg';
      const stockCount = typeof prod.stockCount === 'number' ? prod.stockCount : 0;

      return {
        productId: prod.id,
        sku: prod.sku,
        productName: prod.name || entry.productName,
        addedAt: entry.addedAt,
        category: prod.category,
        productType: prod.productType,
        price: prod.price,
        ...(typeof prod.offerPrice === 'number' && prod.offerPrice > 0 && prod.offerPrice < prod.price
          ? { offerPrice: prod.offerPrice }
          : {}),
        effectivePrice,
        currency: prod.currency || 'INR',
        imageUrl: primaryImage,
        inStock: prod.inStock !== false && stockCount > 0,
        stockCount,
        puneStock: typeof prod.puneStock === 'number' ? prod.puneStock : 0,
        mumbaiStock: typeof prod.mumbaiStock === 'number' ? prod.mumbaiStock : 0,
        allowCustomization: Boolean(prod.allowCustomization),
        isCatalogAvailable: true,
        ...(Array.isArray(prod.colorVariants) && prod.colorVariants.length > 0
          ? {
              colorVariants: prod.colorVariants.map((v: ProductColorVariant) => ({
                id: v.id,
                variantSku: v.variantSku,
                colorName: v.colorName,
                colorHex: v.colorHex,
                ...(v.imageUrl || v.images?.[0] ? { imageUrl: v.imageUrl || v.images?.[0] } : {}),
                ...(Array.isArray(v.images) && v.images.length > 0 ? { images: v.images.slice(0, 4) } : {}),
                ...(v.videoUrl ? { videoUrl: v.videoUrl } : {}),
                inStock: Boolean(v.inStock ?? ((v.puneStock || 0) + (v.mumbaiStock || 0) > 0)),
                ...(v.isDefault ? { isDefault: true } : {})
              }))
            }
          : {})
      };
    });
  }

  public getCustomerWishlist(customerIdOrEmail: string): EnrichedWishlistItem[] {
    if (!customerIdOrEmail) return [];
    const customer = this.getCustomerById(customerIdOrEmail);
    if (!customer) return [];
    return this.enrichWishlistItems(Array.isArray(customer.wishlist) ? customer.wishlist : []);
  }

  public addToCustomerWishlist(
    caller: { email: string; uid?: string; name?: string },
    productId: string
  ): { customer: Customer; wishlist: EnrichedWishlistItem[]; added: boolean } {
    const cleanId = String(productId || '').trim();
    const liveCatalog = this.getCatalog();
    const products: any[] = Array.isArray(liveCatalog?.products) ? liveCatalog.products : [];
    const prod = products.find(p => p.id === cleanId || p.sku === cleanId);
    if (!prod) {
      throw new Error(`PRODUCT_NOT_FOUND: Product "${cleanId}" not found in catalog.`);
    }

    const { customer } = this.findOrCreateCustomer({
      email: caller.email,
      fullName: caller.name?.trim() || 'Valued Patron',
      identityUid: caller.uid
    });

    if (!Array.isArray(customer.wishlist)) {
      customer.wishlist = [];
    }

    const alreadyExists = customer.wishlist.some(
      w => w.productId === prod.id || w.sku === prod.sku
    );

    if (!alreadyExists) {
      const nowIso = new Date().toISOString();
      customer.wishlist.unshift({
        productId: prod.id,
        sku: prod.sku,
        productName: prod.name,
        addedAt: nowIso
      });
      customer.updatedAt = nowIso;
      this.appendAuditEntry(
        caller.email,
        'WISHLIST_ADD',
        'STORE_MANAGEMENT',
        `Added "${prod.name}" (${prod.sku}) to patron wishlist for ${customer.email}`
      );
      this.persistState();
    }

    return {
      customer,
      wishlist: this.enrichWishlistItems(customer.wishlist),
      added: !alreadyExists
    };
  }

  public removeFromCustomerWishlist(
    caller: { email: string; uid?: string },
    productId: string
  ): { customer: Customer | undefined; wishlist: EnrichedWishlistItem[]; removed: boolean } {
    const cleanId = String(productId || '').trim();
    const cleanEmail = String(caller.email || '').trim().toLowerCase();
    const customer =
      (cleanEmail ? this.getCustomerById(cleanEmail) : undefined) ||
      (caller.uid ? this.getCustomerById(caller.uid) : undefined);

    if (!customer) {
      return { customer: undefined, wishlist: [], removed: false };
    }

    if (!Array.isArray(customer.wishlist)) {
      customer.wishlist = [];
    }
    const prev = customer.wishlist;
    const next = prev.filter(w => w.productId !== cleanId && w.sku !== cleanId);
    const removed = next.length < prev.length;

    if (removed) {
      customer.wishlist = next;
      customer.updatedAt = new Date().toISOString();
      this.appendAuditEntry(
        caller.email,
        'WISHLIST_REMOVE',
        'STORE_MANAGEMENT',
        `Removed product "${cleanId}" from patron wishlist for ${customer.email}`
      );
      this.persistState();
    }

    return {
      customer,
      wishlist: this.enrichWishlistItems(Array.isArray(customer.wishlist) ? customer.wishlist : []),
      removed
    };
  }

  public toggleCustomerWishlist(
    caller: { email: string; uid?: string; name?: string },
    productId: string
  ): { customer: Customer; wishlist: EnrichedWishlistItem[]; added: boolean; removed: boolean; wishlisted: boolean } {
    const cleanId = String(productId || '').trim();
    const cleanEmail = String(caller.email || '').trim().toLowerCase();
    const existingCustomer =
      (cleanEmail ? this.getCustomerById(cleanEmail) : undefined) ||
      (caller.uid ? this.getCustomerById(caller.uid) : undefined);

    if (existingCustomer) {
      if (!Array.isArray(existingCustomer.wishlist)) {
        existingCustomer.wishlist = [];
      }
      const alreadySaved = existingCustomer.wishlist.some(
        w => w.productId === cleanId || w.sku === cleanId
      );
      if (alreadySaved) {
        const res = this.removeFromCustomerWishlist(caller, cleanId);
        return {
          customer: res.customer || existingCustomer,
          wishlist: res.wishlist,
          added: false,
          removed: res.removed,
          wishlisted: false
        };
      }
    }

    const res = this.addToCustomerWishlist(caller, cleanId);
    return {
      customer: res.customer,
      wishlist: res.wishlist,
      added: res.added,
      removed: false,
      wishlisted: true
    };
  }

  public async softDeleteCustomerAsync(customerId: string, actorEmail: string): Promise<Customer> {
    return this.withWriteLock(async () => {
      if (!this.isStoreManagementAuthorized(actorEmail)) {
        throw new Error(`Access Denied: ${actorEmail} is not authorized to archive customer records.`);
      }
      const customer = this.state.customers.find(c => c.id === customerId);
      if (!customer) {
        throw new Error(`Customer ${customerId} not found`);
      }
      if (this.isMasterAuthorized(customer.email)) {
        throw new Error(`Cannot archive founding master super-admin identity (${customer.email})`);
      }

      const prevState = structuredClone(this.state);
      this.insideAtomicTransaction = true;
      try {
        const nowIso = new Date().toISOString();
        customer.isActive = false;
        customer.deletedAt = nowIso;
        customer.updatedAt = nowIso;

        this.appendAuditEntry(
          actorEmail,
          'SOFT_DELETE_CUSTOMER',
          'STORE_MANAGEMENT',
          `Archived customer ${customer.fullName} (${customer.email}, ID: ${customer.id}); preserved linked order & audit history.`
        );
        this.insideAtomicTransaction = false;

        await mysqlAdapter.softDeleteCustomer(customer.id, this.state);
        this.persistToDiskOnly();
        this.lastPersistError = null;
        return customer;
      } catch (err: any) {
        this.insideAtomicTransaction = false;
        this.state = prevState;
        this.persistToDiskOnly();
        this.lastPersistError = err.message;
        throw err;
      }
    });
  }

  public getCustomerAddresses(customerId: string): CustomerAddress[] {
    if (!Array.isArray(this.state.addresses)) {
      this.state.addresses = [];
    }
    return this.state.addresses.filter(a => a.customerId === customerId);
  }

  public getDefaultCustomerAddress(customerId: string): CustomerAddress | undefined {
    const list = this.getCustomerAddresses(customerId);
    return list.find(a => a.isDefault) || list[0];
  }

  private reconcileCustomerAddresses(): void {
    if (!Array.isArray(this.state.addresses)) {
      this.state.addresses = [];
    }
    for (const cust of this.state.customers) {
      const custAddrs = this.state.addresses.filter(a => a.customerId === cust.id);
      if (custAddrs.length > 0) {
        const def = custAddrs.find(a => a.isDefault) || custAddrs[0];
        cust.addresses = custAddrs;
        cust.address = def.street;
        cust.city = def.city;
        cust.state = def.state;
        cust.pincode = def.pincode;
        if (!cust.phone && def.phone) {
          cust.phone = def.phone;
        }
      } else if (cust.address && cust.city && cust.state && cust.pincode) {
        this.upsertCustomerAddressInMemory(cust.id, {
          recipientName: cust.fullName,
          phone: cust.phone,
          street: cust.address,
          city: cust.city,
          state: cust.state,
          pincode: cust.pincode,
          country: 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        });
      }
    }
  }

  private upsertCustomerAddressInMemory(
    customerId: string,
    input: {
      recipientName?: string;
      phone?: string;
      street: string;
      city: string;
      state: string;
      pincode: string;
      country?: string;
      addressType?: 'SHIPPING' | 'BILLING';
      isDefault?: boolean;
    }
  ): CustomerAddress {
    if (!Array.isArray(this.state.addresses)) {
      this.state.addresses = [];
    }
    const cleanStreet = String(input.street || '').trim();
    const cleanCity = String(input.city || '').trim();
    const cleanState = String(input.state || '').trim();
    const cleanPincode = String(input.pincode || '').trim();
    const cleanCountry = String(input.country || 'India').trim() || 'India';
    const customer = this.state.customers.find(c => c.id === customerId);
    const cleanRecipient = String(input.recipientName || customer?.fullName || '').trim();
    const cleanPhone = String(input.phone || customer?.phone || '').trim();
    const nowIso = new Date().toISOString();
    const makeDefault = input.isDefault !== false;

    const existing = this.state.addresses.find(
      a =>
        a.customerId === customerId &&
        a.street.trim().toLowerCase() === cleanStreet.toLowerCase() &&
        a.city.trim().toLowerCase() === cleanCity.toLowerCase() &&
        a.state.trim().toLowerCase() === cleanState.toLowerCase() &&
        a.pincode.trim() === cleanPincode
    );

    if (makeDefault) {
      for (const a of this.state.addresses) {
        if (a.customerId === customerId) {
          a.isDefault = false;
        }
      }
    }

    let saved: CustomerAddress;
    if (existing) {
      existing.recipientName = cleanRecipient || existing.recipientName;
      existing.phone = cleanPhone || existing.phone;
      existing.country = cleanCountry;
      existing.isDefault = makeDefault ? true : existing.isDefault;
      existing.updatedAt = nowIso;
      if (!existing.createdAt) existing.createdAt = nowIso;
      saved = existing;
    } else {
      saved = {
        id: `addr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        customerId,
        recipientName: cleanRecipient,
        phone: cleanPhone,
        street: cleanStreet,
        city: cleanCity,
        state: cleanState,
        pincode: cleanPincode,
        country: cleanCountry,
        isDefault: makeDefault,
        addressType: input.addressType === 'BILLING' ? 'BILLING' : 'SHIPPING',
        createdAt: nowIso,
        updatedAt: nowIso
      };
      this.state.addresses.push(saved);
    }

    if (customer) {
      if (cleanPhone) customer.phone = cleanPhone;
      if (saved.isDefault || !customer.address) {
        customer.address = saved.street;
        customer.city = saved.city;
        customer.state = saved.state;
        customer.pincode = saved.pincode;
      }
      customer.addresses = this.state.addresses.filter(a => a.customerId === customer.id);
      customer.updatedAt = nowIso;
    }

    return saved;
  }

  public upsertCustomerAddress(
    customerId: string,
    input: {
      recipientName?: string;
      phone?: string;
      street: string;
      city: string;
      state: string;
      pincode: string;
      country?: string;
      addressType?: 'SHIPPING' | 'BILLING';
      isDefault?: boolean;
    }
  ): CustomerAddress {
    const saved = this.upsertCustomerAddressInMemory(customerId, input);
    this.persistState();
    return saved;
  }

  public findOrCreateCustomer(data: {
    email: string;
    phone?: string;
    fullName: string;
    identityUid?: string;
    role?: UserRole;
    utmSource?: string;
    utmMedium?: string;
    updatePhone?: boolean;
    updateFullName?: boolean;
    address?: {
      street: string;
      city: string;
      state: string;
      pincode: string;
      country?: string;
    };
  }): { customer: Customer; isNew: boolean } {
    const cleanEmail = data.email.trim().toLowerCase();
    const cleanPhone = (data.phone || '').replace(/\s+/g, '');

    if (!Array.isArray(this.state.customers)) {
      this.state.customers = [];
    }
    let existing = this.state.customers.find(c => {
      if (c.email.toLowerCase() === cleanEmail) return true;
      if (data.identityUid && c.identityUid === data.identityUid) return true;
      if (cleanPhone && c.phone && c.phone.replace(/\s+/g, '') === cleanPhone) return true;
      return false;
    });

    if (existing) {
      if (data.identityUid && !existing.identityUid) existing.identityUid = data.identityUid;
      if (!Array.isArray(existing.wishlist)) existing.wishlist = [];
      if (data.phone && (data.updatePhone || !existing.phone)) existing.phone = data.phone;
      if (
        data.fullName &&
        (data.updateFullName || !existing.fullName || existing.fullName === 'Valued Patron')
      ) {
        existing.fullName = data.fullName;
      }
      if (this.isStoreManagementAuthorized(cleanEmail)) {
        existing.role = this.getStaffRole(cleanEmail);
      }
      if (existing.isActive === false) {
        existing.isActive = true;
        existing.deletedAt = null;
      }
      if (data.address?.street && data.address?.city && data.address?.state && data.address?.pincode) {
        this.upsertCustomerAddressInMemory(existing.id, {
          recipientName: existing.fullName,
          phone: data.phone || existing.phone,
          street: data.address.street,
          city: data.address.city,
          state: data.address.state,
          pincode: data.address.pincode,
          country: data.address.country || 'India',
          isDefault: true,
          addressType: 'SHIPPING'
        });
      }
      existing.updatedAt = new Date().toISOString();
      this.persistState();
      return { customer: existing, isNew: false };
    }

    const newCustomer: Customer = {
      id: `cust_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      identityUid: data.identityUid,
      email: cleanEmail,
      phone: data.phone || '',
      fullName: data.fullName,
      wishlist: [],
      role: this.isStoreManagementAuthorized(cleanEmail) ? this.getStaffRole(cleanEmail) : (data.role || 'PATRON'),
      isActive: true,
      deletedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      totalOrders: 0,
      lifetimeValue: 0,
      averageOrderValue: 0,
      refundRate: 0,
      daysSinceLastOrder: 0,
      rfmSegment: 'Promising/Recent',
      rfmScore: { recency: 5, frequency: 1, monetary: 1 },
      discountOrdersCount: 0,
      loyaltyPoints: 100,
      storeCreditBalance: 0,
      tags: ['Storefront Registered'],
      utmSource: data.utmSource,
      utmMedium: data.utmMedium,
      acquisitionCost: 500
    };

    this.state.customers.push(newCustomer);
    if (!Array.isArray(this.state.loyaltyTransactions)) {
      this.state.loyaltyTransactions = [];
    }
    const signupNowMs = Date.now();
    const signupNowIso = new Date(signupNowMs).toISOString();
    const signupExpiresIso = new Date(signupNowMs + LOYALTY_EXPIRY_DAYS * 24 * 60 * 60 * 1000).toISOString();
    this.state.loyaltyTransactions.unshift({
      id: `loy_signup_${signupNowMs}_${Math.random().toString(36).substring(2, 6)}`,
      customerId: newCustomer.id,
      type: 'SIGNUP_BONUS',
      points: 100,
      remainingPoints: 100,
      description: 'Welcome privilege points upon joining Bharatvarsh Atelier (valid 1 year)',
      earnedAt: signupNowIso,
      expiresAt: signupExpiresIso,
      createdAt: signupNowIso
    });
    if (data.address?.street && data.address?.city && data.address?.state && data.address?.pincode) {
      this.upsertCustomerAddressInMemory(newCustomer.id, {
        recipientName: newCustomer.fullName,
        phone: newCustomer.phone,
        street: data.address.street,
        city: data.address.city,
        state: data.address.state,
        pincode: data.address.pincode,
        country: data.address.country || 'India',
        isDefault: true,
        addressType: 'SHIPPING'
      });
    }
    this.logAudit('system', 'CUSTOMER_CREATED', 'STORE_MANAGEMENT', `New customer ${newCustomer.email} registered`);
    this.persistState();
    return { customer: newCustomer, isNew: true };
  }

  // --- Orders & ERP Sales Order Push ---
  public getOrders(): Order[] {
    return this.state.orders;
  }

  public getOrderById(id: string): Order | undefined {
    return this.state.orders.find(o => o.id === id || o.orderNumber === id);
  }

  private parseSequenceDigits(val: string | undefined, pattern: RegExp): number {
    if (!val || typeof val !== 'string') return 0;
    const match = val.trim().match(pattern);
    if (!match) return 0;
    const parsed = parseInt(match[match.length - 1], 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  public generateNextOrderNumber(year: number = new Date().getFullYear(), excludeOrderId?: string): string {
    const orders = Array.isArray(this.state.orders) ? this.state.orders : [];
    const used = new Set(
      orders
        .filter(o => !excludeOrderId || o.id !== excludeOrderId)
        .map(o => String(o.orderNumber || '').trim().toUpperCase())
        .filter(Boolean)
    );
    let maxSeq = 0;
    const exactYearRegex = new RegExp(`^BVL-${year}-(\\d+)$`, 'i');
    for (const o of orders) {
      const seq =
        this.parseSequenceDigits(o.orderNumber, exactYearRegex) ||
        this.parseSequenceDigits(o.orderNumber, /^BVL-\d{4}-(\d+)$/i);
      if (seq > maxSeq) maxSeq = seq;
    }
    let nextSeq = maxSeq + 1;
    let candidate = `BVL-${year}-${String(nextSeq).padStart(4, '0')}`;
    while (used.has(candidate.toUpperCase())) {
      nextSeq += 1;
      candidate = `BVL-${year}-${String(nextSeq).padStart(4, '0')}`;
    }
    return candidate;
  }

  public generateNextInvoiceNumber(excludeOrderId?: string): string {
    const invoices = Array.isArray(this.state.gstInvoices) ? this.state.gstInvoices : [];
    const orders = Array.isArray(this.state.orders) ? this.state.orders : [];
    const used = new Set<string>();
    let maxSeq = 0;

    for (const inv of invoices) {
      if (excludeOrderId && inv.orderId === excludeOrderId) continue;
      if (inv.invoiceNumber) {
        used.add(inv.invoiceNumber.trim().toUpperCase());
      }
      const seq = this.parseSequenceDigits(inv.invoiceNumber, /BVL\/INV\/[^/]+\/(\d+)$/i);
      if (seq > maxSeq) maxSeq = seq;
    }

    for (const ord of orders) {
      if (excludeOrderId && ord.id === excludeOrderId) continue;
      if (ord.invoiceNumber) {
        used.add(ord.invoiceNumber.trim().toUpperCase());
      }
      const seq = this.parseSequenceDigits(ord.invoiceNumber, /BVL\/INV\/[^/]+\/(\d+)$/i);
      if (seq > maxSeq) maxSeq = seq;
    }

    let nextSeq = maxSeq + 1;
    let candidate = `BVL/INV/26-27/${nextSeq.toString().padStart(4, '0')}`;
    while (used.has(candidate.toUpperCase())) {
      nextSeq += 1;
      candidate = `BVL/INV/26-27/${nextSeq.toString().padStart(4, '0')}`;
    }
    return candidate;
  }

  public generateNextCreditNoteNumber(): string {
    const creditNotes = Array.isArray(this.state.gstCreditNotes) ? this.state.gstCreditNotes : [];
    const used = new Set(
      creditNotes
        .map(cn => String(cn.creditNoteNumber || '').trim().toUpperCase())
        .filter(Boolean)
    );
    let maxSeq = 0;
    for (const cn of creditNotes) {
      const seq = this.parseSequenceDigits(cn.creditNoteNumber, /BVL\/CN\/[^/]+\/(\d+)$/i);
      if (seq > maxSeq) maxSeq = seq;
    }
    let nextSeq = maxSeq + 1;
    let candidate = `BVL/CN/26-27/${nextSeq.toString().padStart(4, '0')}`;
    while (used.has(candidate.toUpperCase())) {
      nextSeq += 1;
      candidate = `BVL/CN/26-27/${nextSeq.toString().padStart(4, '0')}`;
    }
    return candidate;
  }

  /**
   * Master Super-Admin Sandbox Reset:
   * Atomically clears all transactional orders, GST invoices, credit notes, warranties,
   * care kits, carts, and personalization vectors across memory, store_db.json, and all
   * normalized MySQL tables while keeping catalog, admin accounts, and operational settings intact.
   */
  public async resetTransactionalDataAsync(actorEmail: string): Promise<{
    cleared: {
      orders: number;
      invoices: number;
      creditNotes: number;
      warranties: number;
      careKits: number;
      carts: number;
      personalizationVectors: number;
    };
    nextOrderNumber: string;
    nextInvoiceNumber: string;
    nextCreditNoteNumber: string;
  }> {
    return this.withWriteLock(async () => {
      if (!this.isMasterAuthorized(actorEmail)) {
        throw new Error(
          `Access Denied: ${actorEmail} is not a Master Super-Admin authorized to reset transactional data.`
        );
      }

      const prevState = structuredClone(this.state);
      const cleared = {
        orders: Array.isArray(this.state.orders) ? this.state.orders.length : 0,
        invoices: Array.isArray(this.state.gstInvoices) ? this.state.gstInvoices.length : 0,
        creditNotes: Array.isArray(this.state.gstCreditNotes) ? this.state.gstCreditNotes.length : 0,
        warranties: Array.isArray(this.state.warranties) ? this.state.warranties.length : 0,
        careKits: Array.isArray(this.state.careKitDispatches) ? this.state.careKitDispatches.length : 0,
        carts: Array.isArray(this.state.carts) ? this.state.carts.length : 0,
        personalizationVectors: Array.isArray(this.state.hotStampingVectors)
          ? this.state.hotStampingVectors.length
          : 0
      };

      this.insideAtomicTransaction = true;
      try {
        this.state.orders = [];
        this.state.gstInvoices = [];
        this.state.gstCreditNotes = [];
        this.state.warranties = [];
        this.state.careKitDispatches = [];
        this.state.carts = [];
        this.state.hotStampingVectors = [];

        this.appendAuditEntry(
          actorEmail,
          'RESET_TRANSACTIONAL_DATA',
          'STORE_MANAGEMENT',
          `Master Admin sandbox reset cleared ${cleared.orders} orders, ${cleared.invoices} GST invoices, ${cleared.creditNotes} credit notes, ${cleared.warranties} warranties, ${cleared.careKits} care kits, ${cleared.carts} carts, and ${cleared.personalizationVectors} personalization vectors. Sequence counters reset to 0001.`
        );

        if (mysqlAdapter.isConnected()) {
          await mysqlAdapter.resetTransactionalData(this.state);
        }
        this.persistToDiskOnly();
        this.lastPersistError = null;
      } catch (err: any) {
        this.state = prevState;
        this.persistToDiskOnly();
        this.lastPersistError = err?.message || 'Transactional data reset failed';
        throw err;
      } finally {
        this.insideAtomicTransaction = false;
      }

      return {
        cleared,
        nextOrderNumber: this.generateNextOrderNumber(),
        nextInvoiceNumber: this.generateNextInvoiceNumber(),
        nextCreditNoteNumber: this.generateNextCreditNoteNumber()
      };
    });
  }

  private buildInvoiceRecordFromOrder(order: Order, invoiceNumber: string): GSTInvoice {
    const shipState = order.shippingAddress?.state || order.billingAddress?.state || 'Maharashtra';
    const isInterState = shipState.trim().toLowerCase() !== 'maharashtra';
    const taxable = Math.max(
      0,
      Number(order.subtotal || 0) -
        Number(order.discountAmount || 0) -
        Number(order.loyaltyDiscountAmount || 0)
    );
    const fallbackTaxRate = (this.state.config?.gstRatePercent || 18) / 100;
    const taxAmt =
      typeof order.taxAmount === 'number' ? order.taxAmount : Math.round(taxable * fallbackTaxRate);
    const cgst = isInterState ? 0 : Math.round(taxAmt / 2);
    const sgst = isInterState ? 0 : taxAmt - cgst;
    const supplierGstin = this.state.config?.supplierGstin || '27AABCB1234F1Z8';

    return {
      id: `inv_${order.id.replace(/^ord_/, '')}`,
      invoiceNumber,
      orderId: order.id,
      customerId: order.customerId,
      ...(order.buyerCompanyName ? { buyerCompanyName: order.buyerCompanyName } : {}),
      ...(order.buyerGstin ? { customerGstin: order.buyerGstin } : {}),
      supplierGstin,
      invoiceDate: order.createdAt || new Date().toISOString(),
      supplyState: 'Maharashtra (Pune Primary Hub)',
      placeOfSupply: shipState,
      isInterState,
      taxableValue: taxable,
      cgstAmount: cgst,
      sgstAmount: sgst,
      igstAmount: isInterState ? taxAmt : 0,
      totalInvoiceAmount: taxable + taxAmt + Number(order.shippingFee || 0),
      status: 'ISSUED',
      pdfUrl: `/api/erp/invoices/${invoiceNumber.replace(/\//g, '-')}.pdf`
    };
  }

  /**
   * Guarantees strict 1:1 parity between Orders and GST Invoices:
   *  - Deduplicates colliding orderNumbers or invoiceNumbers
   *  - Removes orphaned invoice rows referencing nonexistent orders
   *  - Aligns order.invoiceNumber === gstInvoice.invoiceNumber & synthesizes any missing invoice row
   */
  public reconcileOrdersAndInvoices(): boolean {
    if (!Array.isArray(this.state.orders)) this.state.orders = [];
    if (!Array.isArray(this.state.gstInvoices)) this.state.gstInvoices = [];
    if (!Array.isArray(this.state.gstCreditNotes)) this.state.gstCreditNotes = [];

    let changed = false;
    const orderById = new Map<string, Order>();
    for (const o of this.state.orders) {
      if (o && o.id) orderById.set(o.id, o);
    }

    // 1. Ensure unique orderNumber across all orders (oldest first keep original)
    const chronologicalOrders = [...this.state.orders].sort(
      (a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()
    );
    const usedOrderNumbers = new Set<string>();
    for (const ord of chronologicalOrders) {
      const cleanOrdNum = String(ord.orderNumber || '').trim();
      if (!cleanOrdNum || usedOrderNumbers.has(cleanOrdNum.toUpperCase())) {
        ord.orderNumber = this.generateNextOrderNumber(
          new Date(ord.createdAt || Date.now()).getFullYear() || new Date().getFullYear(),
          ord.id
        );
        changed = true;
      }
      usedOrderNumbers.add(ord.orderNumber.toUpperCase());
    }

    // 2. Deduplicate GST invoices by orderId, pruning orphaned rows when orders exist
    const invoiceByOrderId = new Map<string, GSTInvoice>();
    const originalInvCount = this.state.gstInvoices.length;
    for (const inv of this.state.gstInvoices) {
      if (!inv || !inv.orderId) {
        changed = true;
        continue;
      }
      const linkedOrder = orderById.get(inv.orderId);
      if (!linkedOrder) {
        if (orderById.size > 0) {
          changed = true;
          continue;
        }
        invoiceByOrderId.set(inv.orderId, inv);
        continue;
      }
      const existing = invoiceByOrderId.get(inv.orderId);
      if (!existing) {
        invoiceByOrderId.set(inv.orderId, inv);
      } else {
        changed = true;
        if (linkedOrder.invoiceNumber && inv.invoiceNumber === linkedOrder.invoiceNumber) {
          invoiceByOrderId.set(inv.orderId, inv);
        }
      }
    }

    // 3. Enforce exact 1:1 invoiceNumber parity per order & unique invoiceNumbers globally
    const usedInvoiceNumbers = new Set<string>();
    for (const ord of chronologicalOrders) {
      let inv = invoiceByOrderId.get(ord.id);
      const ordInv = String(ord.invoiceNumber || '').trim();
      const recInv = String(inv?.invoiceNumber || '').trim();

      if (!inv && !ordInv && !ord.isGstInvoiceGenerated) {
        continue;
      }

      let resolvedInvNum = '';
      if (ordInv && !usedInvoiceNumbers.has(ordInv.toUpperCase())) {
        resolvedInvNum = ordInv;
      } else if (recInv && !usedInvoiceNumbers.has(recInv.toUpperCase())) {
        resolvedInvNum = recInv;
      } else {
        resolvedInvNum = this.generateNextInvoiceNumber(ord.id);
      }

      // Guard if generated/picked collides with previously claimed set
      if (usedInvoiceNumbers.has(resolvedInvNum.toUpperCase())) {
        resolvedInvNum = this.generateNextInvoiceNumber(ord.id);
      }
      usedInvoiceNumbers.add(resolvedInvNum.toUpperCase());

      if (ord.invoiceNumber !== resolvedInvNum) {
        ord.invoiceNumber = resolvedInvNum;
        changed = true;
      }
      if (!ord.isGstInvoiceGenerated) {
        ord.isGstInvoiceGenerated = true;
        changed = true;
      }

      const expectedPdfUrl = `/api/erp/invoices/${resolvedInvNum.replace(/\//g, '-')}.pdf`;
      if (inv) {
        if (inv.invoiceNumber !== resolvedInvNum) {
          const oldNum = inv.invoiceNumber;
          for (const cn of this.state.gstCreditNotes) {
            if (cn.orderId === ord.id || cn.originalInvoiceNumber === oldNum) {
              cn.originalInvoiceNumber = resolvedInvNum;
            }
          }
          inv.invoiceNumber = resolvedInvNum;
          changed = true;
        }
        if (inv.customerId !== ord.customerId) {
          inv.customerId = ord.customerId;
          changed = true;
        }
        if (ord.buyerCompanyName && inv.buyerCompanyName !== ord.buyerCompanyName) {
          inv.buyerCompanyName = ord.buyerCompanyName;
          changed = true;
        }
        if (ord.buyerGstin && inv.customerGstin !== ord.buyerGstin) {
          inv.customerGstin = ord.buyerGstin;
          changed = true;
        }
        if (inv.pdfUrl !== expectedPdfUrl) {
          inv.pdfUrl = expectedPdfUrl;
          changed = true;
        }
      } else {
        inv = this.buildInvoiceRecordFromOrder(ord, resolvedInvNum);
        invoiceByOrderId.set(ord.id, inv);
        changed = true;
      }
    }

    const reconciledInvoices = Array.from(invoiceByOrderId.values());
    if (reconciledInvoices.length !== originalInvCount) {
      changed = true;
    }
    this.state.gstInvoices = reconciledInvoices;
    return changed;
  }

  private buildAndCommitOrderInMemory(
    orderData: Omit<Order, 'id' | 'orderNumber' | 'createdAt' | 'updatedAt' | 'isGstInvoiceGenerated'>,
    options?: { skipStockDeduction?: boolean }
  ): Order {
    this.syncCatalogAndInventoryVariants();

    // Validate stock availability before accepting order (per-colour variant when configured)
    if (!options?.skipStockDeduction) {
      for (const item of orderData.items) {
        const prod = (this.catalogCache?.products || []).find(
          (p: any) => p.id === item.productId || p.sku === item.sku
        );
        const variant = prod ? this.resolveProductVariant(prod, item) : null;
        if (variant) {
          item.variantId = variant.id;
          item.variantSku = variant.variantSku;
          item.colorName = variant.colorName;
          item.colorHex = variant.colorHex;
          const variantAvailable =
            Math.max(0, Math.floor(Number(variant.puneStock) || 0)) +
            Math.max(0, Math.floor(Number(variant.mumbaiStock) || 0));
          if (variantAvailable <= 0) {
            throw new Error(`${item.productName} (${variant.colorName}) is currently out of stock.`);
          }
          if (variantAvailable < item.quantity) {
            throw new Error(
              `Insufficient stock for ${item.productName} (${variant.colorName}). Only ${variantAvailable} unit(s) available.`
            );
          }
          continue;
        }

        const inv = this.state.inventory.find(i => i.productId === item.productId || i.sku === item.sku);
        if (inv) {
          const totalAvailable = inv.stockByLocation.punePrimaryHub + inv.stockByLocation.mumbaiWarehouse;
          if (totalAvailable <= 0) {
            throw new Error(`${item.productName} is currently out of stock.`);
          }
          if (totalAvailable < item.quantity) {
            throw new Error(`Insufficient stock for ${item.productName}. Only ${totalAvailable} unit(s) available.`);
          }
        }
      }
    }

    // Atomically validate promo schedule/usageLimit and increment usedCount inside locked order creation
    if (orderData.discountCode) {
      const normCode = String(orderData.discountCode).trim().toUpperCase();
      const promoIdx = (this.state.config.promoCodes || []).findIndex(
        (p) => p.code.trim().toUpperCase() === normCode
      );
      if (promoIdx >= 0) {
        const promo = normalizePromoCode(this.state.config.promoCodes[promoIdx]);
        const sched = isPromoWithinScheduleAndQuota(promo);
        if (!sched.ok) {
          throw new Error(sched.reason || `Promo code ${normCode} is no longer valid.`);
        }
        promo.usedCount = (promo.usedCount || 0) + 1;
        promo.updatedAt = new Date().toISOString();
        this.state.config.promoCodes[promoIdx] = promo;
      }
    }

    const orderNumber = this.generateNextOrderNumber();
    const newOrder: Order = {
      ...orderData,
      id: `ord_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
      orderNumber,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      isGstInvoiceGenerated: false
    };

    const requestedLoyaltyRedeem = Math.max(0, Math.floor(Number(newOrder.loyaltyPointsRedeemed) || 0));
    if (requestedLoyaltyRedeem > 0) {
      this.redeemLoyaltyPointsInMemory(
        newOrder.customerId,
        requestedLoyaltyRedeem,
        newOrder.id,
        newOrder.orderNumber
      );
      newOrder.loyaltyPointsRedeemed = requestedLoyaltyRedeem;
      newOrder.loyaltyDiscountAmount = requestedLoyaltyRedeem * LOYALTY_POINT_VALUE_INR;
    } else {
      newOrder.loyaltyPointsRedeemed = 0;
      newOrder.loyaltyDiscountAmount = 0;
    }

    newOrder.loyaltyPointsEarned = this.calculateOrderLoyaltyPoints(newOrder);
    newOrder.loyaltyCreditStatus =
      newOrder.status === 'CANCELLED' || newOrder.status === 'RETURNED'
        ? 'VOIDED'
        : 'PENDING';
    newOrder.loyaltyPointsCreditedAt = null;

    // Deduct finished stock permanently from Pune Primary Hub first, then Mumbai Warehouse,
    // keeping colour-variant stock + parent ProductInventory totals 100% synchronized.
    if (!options?.skipStockDeduction) {
      for (const item of newOrder.items) {
        const prod = (this.catalogCache?.products || []).find(
          (p: any) => p.id === item.productId || p.sku === item.sku
        );
        const inv = this.state.inventory.find(i => i.productId === item.productId || i.sku === item.sku);
        const variant = prod ? this.resolveProductVariant(prod, item) : null;

        if (variant && prod) {
          if (variant.puneStock >= item.quantity) {
            variant.puneStock -= item.quantity;
          } else {
            const remaining = item.quantity - variant.puneStock;
            variant.puneStock = 0;
            variant.mumbaiStock = Math.max(0, variant.mumbaiStock - remaining);
          }

          if (inv) {
            inv.stockByLocation.punePrimaryHub = prod.colorVariants.reduce(
              (s: number, v: ProductColorVariant) => s + Math.max(0, Math.floor(Number(v.puneStock) || 0)),
              0
            );
            inv.stockByLocation.mumbaiWarehouse = prod.colorVariants.reduce(
              (s: number, v: ProductColorVariant) => s + Math.max(0, Math.floor(Number(v.mumbaiStock) || 0)),
              0
            );
            inv.colorVariants = structuredClone(prod.colorVariants);

            const totalLeft = inv.stockByLocation.punePrimaryHub + inv.stockByLocation.mumbaiWarehouse;
            const variantLeft = variant.puneStock + variant.mumbaiStock;
            if (totalLeft <= inv.safetyStock || variantLeft === 0) {
              this.appendAuditEntry(
                'system',
                'SKU_LOW_STOCK_ALERT',
                'INVENTORY_ADJUSTMENT',
                `Reorder alert: ${inv.name} [${variant.colorName} / ${variant.variantSku}] dropped to ${variantLeft} pcs (SKU total: ${totalLeft} pcs, safety: ${inv.safetyStock} pcs).`
              );
            }
          }
        } else if (inv) {
          if (inv.stockByLocation.punePrimaryHub >= item.quantity) {
            inv.stockByLocation.punePrimaryHub -= item.quantity;
          } else {
            const remaining = item.quantity - inv.stockByLocation.punePrimaryHub;
            inv.stockByLocation.punePrimaryHub = 0;
            inv.stockByLocation.mumbaiWarehouse = Math.max(0, inv.stockByLocation.mumbaiWarehouse - remaining);
          }

          const totalLeft = inv.stockByLocation.punePrimaryHub + inv.stockByLocation.mumbaiWarehouse;
          if (totalLeft <= inv.safetyStock) {
            this.appendAuditEntry(
              'system',
              'SKU_LOW_STOCK_ALERT',
              'INVENTORY_ADJUSTMENT',
              `Reorder alert: ${inv.name} (${inv.sku}) dropped to ${totalLeft} pcs (safety threshold: ${inv.safetyStock} pcs).`
            );
          }
        }

        // BOM Raw Material Consumption for SKU & global BVL-ALL kits
        const matchingBoms = this.state.billOfMaterials.filter(
          b => b.parentSku === item.sku || b.parentSku === 'BVL-ALL'
        );
        for (const bom of matchingBoms) {
          const consumed = bom.quantityPerUnit * item.quantity;
          const prevHand = bom.inventoryOnHand;
          bom.inventoryOnHand = Math.max(0, prevHand - consumed);
          const safety = bom.safetyStock ?? (bom.unit === 'PIECES' ? 20 : 100);
          if (bom.inventoryOnHand <= safety && prevHand > safety) {
            this.appendAuditEntry(
              'system',
              'BOM_LOW_STOCK_ALERT',
              'INVENTORY_ADJUSTMENT',
              `Raw material low-stock alert: ${bom.materialName} (${bom.parentSku}) fell to ${bom.inventoryOnHand} ${bom.unit} (safety threshold: ${safety} ${bom.unit}).`
            );
          }
        }
      }
    }

    const catalogProducts = Array.isArray(this.catalogCache?.products) ? this.catalogCache.products : [];
    for (let idx = 0; idx < newOrder.items.length; idx++) {
      const item = newOrder.items[idx];
      if (item.customization && item.customization.monogramInitials) {
        if (!Array.isArray(this.state.hotStampingVectors)) this.state.hotStampingVectors = [];
        this.state.hotStampingVectors.unshift({
          id: `hsv_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          customerId: newOrder.customerId,
          orderId: newOrder.id,
          productId: item.productId,
          productName: item.productName,
          monogramText: item.customization.monogramInitials,
          foilStyle: item.customization.foilType,
          fontFamily: 'CINZEL',
          recordedAt: new Date().toISOString()
        });
      }

      const matchedCatalogProd = catalogProducts.find(
        (p: any) => p.id === item.productId || (p.sku && item.sku && String(p.sku).toUpperCase() === String(item.sku).toUpperCase())
      );
      const resolvedWarrantyOption = this.normalizeWarrantyOption(
        item.warrantyOption || matchedCatalogProd?.warrantyOption
      );
      const isNoWarranty = resolvedWarrantyOption.trim().toLowerCase() === 'no warranty';
      const warrantyRegId = isNoWarranty
        ? 'N/A'
        : item.warrantyRegId && item.warrantyRegId.trim()
        ? item.warrantyRegId.trim()
        : `WRN-${newOrder.orderNumber}-${String(idx + 1).padStart(2, '0')}`;

      item.warrantyOption = resolvedWarrantyOption;
      item.warrantyRegId = warrantyRegId;

      if (!isNoWarranty) {
        const warrantyYears = Math.max(1, this.parseWarrantyYears(resolvedWarrantyOption));
        const nowIso = new Date().toISOString();
        this.state.warranties.push({
          id: `war_${Date.now()}_${idx}_${Math.random().toString(36).substring(2, 5)}`,
          customerId: newOrder.customerId,
          customerName: newOrder.customerName,
          orderId: newOrder.id,
          productId: item.productId,
          productName: item.productName,
          hardwareSerial: warrantyRegId,
          warrantyRegId,
          warrantyOption: resolvedWarrantyOption,
          warrantyPeriodYears: warrantyYears,
          startDate: nowIso,
          expiryDate: new Date(Date.now() + warrantyYears * 365 * 24 * 60 * 60 * 1000).toISOString(),
          status: 'ACTIVE',
          claimCount: 0,
          createdAt: nowIso
        });
      }
    }

    // Automated Care Kit Dispatch from Pune Primary Hub
    this.state.careKitDispatches.push({
      id: `ck_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
      customerId: newOrder.customerId,
      orderId: newOrder.id,
      kitType: 'ORGANIC_BEESWAX_BALM_BRUSH',
      dispatchDate: new Date().toISOString(),
      awbNumber: `SR-PNQ-CARE-${Math.floor(100000 + Math.random() * 900000)}`,
      courier: 'SHIPROCKET',
      status: 'DISPATCHED',
      digitalGuideSent: true
    });

    // GST-Compliant Invoicing (Primary Hub: Pune, Maharashtra)
    if (this.state.config.gstInvoicingEnabled) {
      const invNum = this.generateNextInvoiceNumber(newOrder.id);
      const isInterState = newOrder.shippingAddress?.state?.toLowerCase() !== 'maharashtra';
      const taxable = Math.max(
        0,
        newOrder.subtotal - (newOrder.discountAmount || 0) - (newOrder.loyaltyDiscountAmount || 0)
      );
      const fallbackTaxRate = (this.state.config.gstRatePercent || 18) / 100;
      const taxAmt = typeof newOrder.taxAmount === 'number' ? newOrder.taxAmount : Math.round(taxable * fallbackTaxRate);
      const cgst = isInterState ? 0 : Math.round(taxAmt / 2);
      const sgst = isInterState ? 0 : taxAmt - cgst;
      const supplierGstin = this.state.config.supplierGstin || '27AABCB1234F1Z8';

      const invoice: GSTInvoice = {
        id: `inv_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
        invoiceNumber: invNum,
        orderId: newOrder.id,
        customerId: newOrder.customerId,
        supplierGstin,
        ...(newOrder.buyerGstin ? { customerGstin: newOrder.buyerGstin } : {}),
        ...(newOrder.buyerCompanyName ? { buyerCompanyName: newOrder.buyerCompanyName } : {}),
        invoiceDate: newOrder.createdAt,
        supplyState: 'Maharashtra (Pune Primary Hub)',
        placeOfSupply: newOrder.shippingAddress?.state || 'Maharashtra',
        isInterState,
        taxableValue: taxable,
        cgstAmount: cgst,
        sgstAmount: sgst,
        igstAmount: isInterState ? taxAmt : 0,
        totalInvoiceAmount: taxable + taxAmt + newOrder.shippingFee,
        status: 'ISSUED',
        pdfUrl: `/api/erp/invoices/${invNum.replace(/\//g, '-')}.pdf`
      };
      this.state.gstInvoices.push(invoice);
      newOrder.invoiceNumber = invNum;
      newOrder.isGstInvoiceGenerated = true;
    }

    newOrder.awbNumber = orderData.awbNumber || `SR-PNQ-${Math.floor(10000000 + Math.random() * 90000000)}`;
    newOrder.courierPartner = orderData.courierPartner || 'SHIPROCKET';
    newOrder.courierStatus = orderData.courierStatus || 'IN_TRANSIT';

    if (!Array.isArray(this.state.orders)) this.state.orders = [];
    this.state.orders.unshift(newOrder);
    if (
      newOrder.shippingAddress?.street &&
      newOrder.shippingAddress?.city &&
      newOrder.shippingAddress?.state &&
      newOrder.shippingAddress?.pincode
    ) {
      this.upsertCustomerAddressInMemory(newOrder.customerId, {
        recipientName: newOrder.customerName,
        phone: newOrder.customerPhone,
        street: newOrder.shippingAddress.street,
        city: newOrder.shippingAddress.city,
        state: newOrder.shippingAddress.state,
        pincode: newOrder.shippingAddress.pincode,
        country: newOrder.shippingAddress.country || 'India',
        isDefault: true,
        addressType: 'SHIPPING'
      });
    }
    this.recalculateCustomerMetrics(newOrder.customerId);

    const openCart = this.state.carts.find(c => c.email.toLowerCase() === newOrder.customerEmail.toLowerCase() && c.isAbandoned);
    if (openCart) {
      openCart.recoveryStage = 'RECOVERED';
      openCart.isAbandoned = false;
    }

    this.appendAuditEntry('system', 'ORDER_CREATED', 'STORE_MANAGEMENT', `Sales order ${newOrder.orderNumber} placed for ₹${newOrder.totalAmount}`);
    return newOrder;
  }

  public createOrder(
    orderData: Omit<Order, 'id' | 'orderNumber' | 'createdAt' | 'updatedAt' | 'isGstInvoiceGenerated'>,
    options?: { skipStockDeduction?: boolean }
  ): Order {
    const newOrder = this.buildAndCommitOrderInMemory(orderData, options);
    this.persistState();
    return newOrder;
  }

  /**
   * Atomic, row-locked checkout & order creation (SELECT ... FOR UPDATE in MySQL).
   * Rolls back both MySQL and in-memory/disk state+catalog if stock fails or MySQL write errors.
   */
  public async createOrderAsync(
    orderData: Omit<Order, 'id' | 'orderNumber' | 'createdAt' | 'updatedAt' | 'isGstInvoiceGenerated'>,
    options?: { skipStockDeduction?: boolean }
  ): Promise<Order> {
    return this.withWriteLock(async () => {
      const prevState = structuredClone(this.state);
      const prevCatalog = structuredClone(this.getRawCatalog());
      this.insideAtomicTransaction = true;
      try {
        const order = await mysqlAdapter.runLockedStockTransaction(
          orderData.items.map(i => ({
            sku: i.sku,
            productId: i.productId,
            productName: i.productName,
            quantity: i.quantity
          })),
          async ({ lockedRows }) => {
            // Sync authoritative locked MySQL counts (and color variants when present) before validating & deducting
            for (const row of lockedRows) {
              const inv = this.state.inventory.find(i => i.sku === row.sku || i.productId === row.productId);
              if (inv) {
                inv.stockByLocation.punePrimaryHub = row.punePrimaryHub;
                inv.stockByLocation.mumbaiWarehouse = row.mumbaiWarehouse;
                if (Array.isArray(row.colorVariants) && row.colorVariants.length > 0) {
                  inv.colorVariants = structuredClone(row.colorVariants);
                  const prod = (this.catalogCache?.products || []).find(
                    (p: any) => p.id === row.productId || p.sku === row.sku
                  );
                  if (prod) {
                    prod.colorVariants = structuredClone(row.colorVariants);
                  }
                }
              }
            }
            const created = this.buildAndCommitOrderInMemory(orderData, options);
            return { result: created, nextState: this.state, nextCatalog: this.getRawCatalog() };
          }
        );

        this.persistToDiskOnly();
        this.writeCatalogToDiskOnly(this.getRawCatalog());
        this.lastPersistError = null;
        return order;
      } catch (err: any) {
        this.state = prevState;
        this.catalogCache = prevCatalog;
        this.persistToDiskOnly();
        this.writeCatalogToDiskOnly(prevCatalog);
        this.lastPersistError = err.message;
        throw err;
      } finally {
        this.insideAtomicTransaction = false;
      }
    });
  }

  /**
   * Restocks an inspected RMA item into both the matching colour variant (if configured)
   * and parent warehouse inventory totals.
   */
  public restockOrderItemInMemory(
    item: { productId: string; sku: string; quantity: number; variantSku?: string; variantId?: string; colorName?: string },
    location: 'punePrimaryHub' | 'mumbaiWarehouse',
    actorEmail: string
  ): void {
    this.syncCatalogAndInventoryVariants();
    const inv = this.state.inventory.find(i => i.productId === item.productId || i.sku === item.sku);
    if (!inv) return;

    const prod = (this.catalogCache?.products || []).find(
      (p: any) => p.id === item.productId || p.sku === item.sku
    );
    const locationLabel = location === 'punePrimaryHub' ? 'Pune Primary Hub' : 'Mumbai Warehouse';
    const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
    if (qty <= 0) return;

    const variant = prod ? this.resolveProductVariant(prod, item) : null;
    if (variant && prod) {
      if (location === 'punePrimaryHub') {
        variant.puneStock += qty;
      } else {
        variant.mumbaiStock += qty;
      }
      inv.stockByLocation.punePrimaryHub = prod.colorVariants.reduce(
        (s: number, v: ProductColorVariant) => s + Math.max(0, Math.floor(Number(v.puneStock) || 0)),
        0
      );
      inv.stockByLocation.mumbaiWarehouse = prod.colorVariants.reduce(
        (s: number, v: ProductColorVariant) => s + Math.max(0, Math.floor(Number(v.mumbaiStock) || 0)),
        0
      );
      inv.colorVariants = structuredClone(prod.colorVariants);
      this.appendAuditEntry(
        actorEmail,
        'RESTOCK_INVENTORY',
        'INVENTORY_ADJUSTMENT',
        `Restocked ${qty} units of ${inv.sku} [${variant.colorName} / ${variant.variantSku}] to ${locationLabel} after RMA inspection.`
      );
    } else {
      inv.stockByLocation[location] += qty;
      this.appendAuditEntry(
        actorEmail,
        'RESTOCK_INVENTORY',
        'INVENTORY_ADJUSTMENT',
        `Restocked ${qty} units of ${inv.sku} to ${locationLabel} after RMA inspection.`
      );
    }
  }

  /**
   * Executes a stock-touching mutation (e.g., RMA restock) under an atomic MySQL row lock
   * and rolls back both memory and disk if persistence fails.
   */
  public async runLockedStockMutation<T>(
    items: Array<{ sku?: string; productId?: string; productName?: string; quantity: number }>,
    mutator: () => T
  ): Promise<T> {
    return this.withWriteLock(async () => {
      const prevState = structuredClone(this.state);
      const prevCatalog = structuredClone(this.getRawCatalog());
      this.insideAtomicTransaction = true;
      try {
        const result = await mysqlAdapter.runLockedStockTransaction(items, async ({ lockedRows }) => {
          for (const row of lockedRows) {
            const inv = this.state.inventory.find(i => i.sku === row.sku || i.productId === row.productId);
            if (inv) {
              inv.stockByLocation.punePrimaryHub = row.punePrimaryHub;
              inv.stockByLocation.mumbaiWarehouse = row.mumbaiWarehouse;
              if (Array.isArray(row.colorVariants) && row.colorVariants.length > 0) {
                inv.colorVariants = structuredClone(row.colorVariants);
                const prod = (this.catalogCache?.products || []).find(
                  (p: any) => p.id === row.productId || p.sku === row.sku
                );
                if (prod) {
                  prod.colorVariants = structuredClone(row.colorVariants);
                }
              }
            }
          }
          const res = mutator();
          return { result: res, nextState: this.state, nextCatalog: this.getRawCatalog() };
        });

        this.persistToDiskOnly();
        this.writeCatalogToDiskOnly(this.getRawCatalog());
        this.lastPersistError = null;
        return result;
      } catch (err: any) {
        this.state = prevState;
        this.catalogCache = prevCatalog;
        this.persistToDiskOnly();
        this.writeCatalogToDiskOnly(prevCatalog);
        this.lastPersistError = err.message;
        throw err;
      } finally {
        this.insideAtomicTransaction = false;
      }
    });
  }

  public updateOrderStatus(orderId: string, status: OrderStatus, actorEmail: string): Order {
    const order = this.state.orders.find(o => o.id === orderId || o.orderNumber === orderId);
    if (!order) throw new Error(`Order ${orderId} not found`);

    const prev = order.status;
    order.status = status;
    order.updatedAt = new Date().toISOString();

    if (status === 'DELIVERED') {
      order.courierStatus = 'DELIVERED';
      if (!order.deliveredAt) {
        order.deliveredAt = new Date().toISOString();
      }
    } else if (status === 'DISPATCHED') {
      order.courierStatus = 'IN_TRANSIT';
    }

    this.reconcileLoyaltyLedgerInMemory(Date.now(), order.customerId);

    this.logAudit(
      actorEmail,
      'UPDATE_ORDER_STATUS',
      'STORE_MANAGEMENT',
      `Order ${order.orderNumber} status changed from ${prev} to ${status}`
    );
    this.persistState();
    return order;
  }

  // --- Knowledge Base Presentations ---
  public getKnowledgeBase(): KnowledgeBaseEntry[] {
    if (!Array.isArray(this.state.knowledgeBase)) {
      this.state.knowledgeBase = this.getDefaultKnowledgeBaseEntries();
    }
    return this.state.knowledgeBase;
  }

  public upsertKnowledgeBaseEntry(
    entry: Omit<KnowledgeBaseEntry, 'id' | 'uploadedAt'> & { id?: string; uploadedAt?: string },
    actorEmail: string
  ): KnowledgeBaseEntry {
    if (!Array.isArray(this.state.knowledgeBase)) {
      this.state.knowledgeBase = this.getDefaultKnowledgeBaseEntries();
    }
    const nowIso = new Date().toISOString();
    const existingIdx = entry.id ? this.state.knowledgeBase.findIndex(k => k.id === entry.id) : -1;

    if (existingIdx >= 0) {
      const prev = this.state.knowledgeBase[existingIdx];
      const updated: KnowledgeBaseEntry = {
        ...prev,
        ...entry,
        id: prev.id,
        uploadedBy: actorEmail,
        uploadedAt: entry.uploadedAt || nowIso
      };
      this.state.knowledgeBase[existingIdx] = updated;
      this.appendAuditEntry(
        actorEmail,
        'UPDATE_KNOWLEDGE_BASE',
        'STORE_MANAGEMENT',
        `Updated Knowledge Base presentation "${updated.title}" (${updated.fileType})`
      );
      this.persistState();
      return updated;
    }

    const created: KnowledgeBaseEntry = {
      ...entry,
      id: entry.id || `kb_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      uploadedBy: actorEmail,
      uploadedAt: entry.uploadedAt || nowIso
    };
    if (!Array.isArray(this.state.knowledgeBase)) this.state.knowledgeBase = [];
    this.state.knowledgeBase.unshift(created);
    this.appendAuditEntry(
      actorEmail,
      'UPLOAD_KNOWLEDGE_BASE',
      'STORE_MANAGEMENT',
      `Published Knowledge Base presentation "${created.title}" (${created.fileType})`
    );
    this.persistState();
    return created;
  }

  public deleteKnowledgeBaseEntry(id: string, actorEmail: string): KnowledgeBaseEntry | null {
    if (!Array.isArray(this.state.knowledgeBase)) {
      return null;
    }
    const idx = this.state.knowledgeBase.findIndex(k => k.id === id);
    if (idx === -1) return null;
    const [removed] = this.state.knowledgeBase.splice(idx, 1);
    this.appendAuditEntry(
      actorEmail,
      'DELETE_KNOWLEDGE_BASE',
      'STORE_MANAGEMENT',
      `Removed Knowledge Base presentation "${removed.title}" (${removed.id})`
    );
    this.persistState();
    return removed;
  }

  // --- Patron 10-Day Return / Exchange Requests ---
  public requestOrderReturn(params: {
    orderId: string;
    customerEmail: string;
    customerUid?: string;
    reason: 'COLOR_MISMATCH' | 'TEXTURE_DEFECT' | 'HARDWARE_DAMAGE' | 'INCORRECT_SIZE';
    notes?: string;
  }): {
    ok: boolean;
    code?: 'NOT_FOUND' | 'FORBIDDEN' | 'NOT_DELIVERED' | 'CONFLICT' | 'WINDOW_EXPIRED';
    error?: string;
    order?: Order;
    ticket?: SupportTicket;
    elapsedDays?: number;
  } {
    const order = this.state.orders.find(o => o.id === params.orderId || o.orderNumber === params.orderId);
    if (!order) {
      return { ok: false, code: 'NOT_FOUND', error: `Order ${params.orderId} not found.` };
    }

    const cleanEmail = params.customerEmail.trim().toLowerCase();
    const matchedCustomer = this.getCustomerById(cleanEmail) || (params.customerUid ? this.getCustomerById(params.customerUid) : undefined);
    const ownsOrder =
      order.customerEmail.trim().toLowerCase() === cleanEmail ||
      (matchedCustomer && order.customerId === matchedCustomer.id) ||
      (params.customerUid && order.customerId === params.customerUid);

    if (!ownsOrder) {
      return { ok: false, code: 'FORBIDDEN', error: 'You do not have permission to request a return for this order.' };
    }

    if (order.status === 'RETURNED' || order.returnRequestStatus === 'REQUESTED' || order.returnRequestStatus === 'APPROVED' || order.returnRequestStatus === 'PROCESSED') {
      return {
        ok: false,
        code: 'CONFLICT',
        error: `A return or exchange request is already recorded for order ${order.orderNumber} (status: ${order.returnRequestStatus || order.status}).`
      };
    }

    if (order.status !== 'DELIVERED' && order.courierStatus !== 'DELIVERED') {
      return {
        ok: false,
        code: 'NOT_DELIVERED',
        error: 'Returns and exchanges can only be requested after the order has been delivered.'
      };
    }

    const referenceTimestamp = order.deliveredAt || order.updatedAt || order.createdAt;
    const deliveredMs = new Date(referenceTimestamp).getTime();
    const elapsedDays = Number.isFinite(deliveredMs)
      ? Math.max(0, (Date.now() - deliveredMs) / (1000 * 60 * 60 * 24))
      : 999;

    if (elapsedDays > 10) {
      return {
        ok: false,
        code: 'WINDOW_EXPIRED',
        elapsedDays: Math.floor(elapsedDays),
        error: 'Return and exchange window (10 days from delivery) has expired. No returns or exchanges are permitted after 10 days.'
      };
    }

    const nowIso = new Date().toISOString();
    const cleanNotes = typeof params.notes === 'string' ? params.notes.trim().slice(0, 800) : '';
    const reasonLabelMap: Record<typeof params.reason, string> = {
      COLOR_MISMATCH: 'Color / Patina Tone Mismatch',
      TEXTURE_DEFECT: 'Leather Grain / Stitching Defect',
      HARDWARE_DAMAGE: 'Brass Hardware Damage',
      INCORRECT_SIZE: 'Incorrect Size / Fit Exchange'
    };

    const ticket = this.createSupportTicket({
      customerId: order.customerId,
      customerName: order.customerName,
      customerEmail: order.customerEmail,
      customerPhone: order.customerPhone,
      channel: 'EMAIL',
      subject: `Return / Exchange Request — ${order.orderNumber} (${reasonLabelMap[params.reason]})`,
      category: params.reason === 'INCORRECT_SIZE' ? 'SIZE_EXCHANGE' : 'DAMAGED_GOODS',
      priority: 'HIGH',
      initialMessage: `Patron submitted a 10-day return/exchange request for Order ${order.orderNumber} (${order.items
        .map(it => `${it.productName} x${it.quantity}`)
        .join(', ')}). Reason: ${reasonLabelMap[params.reason]}.${cleanNotes ? ` Patron notes: "${cleanNotes}"` : ''}`
    });

    order.returnRequestStatus = 'REQUESTED';
    order.returnReason = params.reason;
    order.returnNotes = cleanNotes || undefined;
    order.returnRequestedAt = nowIso;
    order.returnTicketId = ticket.id;
    order.updatedAt = nowIso;

    this.reconcileLoyaltyLedgerInMemory(Date.now(), order.customerId);

    this.appendAuditEntry(
      cleanEmail,
      'PATRON_RETURN_REQUESTED',
      'STORE_MANAGEMENT',
      `Patron requested return/exchange for ${order.orderNumber} within ${elapsedDays.toFixed(1)} days of delivery (Reason: ${params.reason}, Ticket: ${ticket.ticketNumber})`
    );
    this.persistState();

    return { ok: true, order, ticket, elapsedDays: Number(elapsedDays.toFixed(2)) };
  }

  public recalculateCustomerMetrics(customerId: string) {
    const cust = this.state.customers.find(c => c.id === customerId);
    if (!cust) return;

    const custOrders = this.state.orders.filter(o => o.customerId === customerId && o.paymentStatus === 'PAID');
    cust.totalOrders = custOrders.length;
    cust.lifetimeValue = custOrders.reduce((acc, o) => acc + o.totalAmount, 0);
    cust.averageOrderValue = cust.totalOrders > 0 ? Math.round(cust.lifetimeValue / cust.totalOrders) : 0;

    if (custOrders.length > 0) {
      const sorted = [...custOrders].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      cust.lastOrderDate = sorted[0].createdAt;
      const days = Math.floor((Date.now() - new Date(sorted[0].createdAt).getTime()) / (1000 * 60 * 60 * 24));
      cust.daysSinceLastOrder = days;
    }

    if (cust.totalOrders >= 4 || cust.lifetimeValue >= 50000) {
      cust.rfmSegment = 'Champions/VIPs';
      cust.rfmScore = { recency: 5, frequency: 5, monetary: 5 };
    } else if (cust.daysSinceLastOrder > 90) {
      cust.rfmSegment = 'At-Risk/Churning';
      cust.rfmScore = { recency: 1, frequency: 2, monetary: 3 };
    } else if (cust.discountOrdersCount >= 2 && cust.discountOrdersCount === cust.totalOrders) {
      cust.rfmSegment = 'Bargain Hunters';
      cust.rfmScore = { recency: 3, frequency: 2, monetary: 1 };
    } else {
      cust.rfmSegment = 'Promising/Recent';
      cust.rfmScore = { recency: 4, frequency: 2, monetary: 3 };
    }
  }

  // --- Interaction Logs ---
  public addHotStampingVector(vector: Omit<HotStampingVector, 'id'>): HotStampingVector {
    const item: HotStampingVector = {
      ...vector,
      id: `hsv_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`
    };
    if (!Array.isArray(this.state.hotStampingVectors)) this.state.hotStampingVectors = [];
    this.state.hotStampingVectors.unshift(item);
    this.persistState();
    return item;
  }

  public getHotStampingVectors(customerId?: string): HotStampingVector[] {
    if (customerId) {
      return this.state.hotStampingVectors.filter(h => h.customerId === customerId);
    }
    return this.state.hotStampingVectors;
  }

  public getWarranties(customerId?: string): WarrantyRegistration[] {
    if (customerId) {
      return this.state.warranties.filter(w => w.customerId === customerId);
    }
    return this.state.warranties;
  }

  public getCareKits(customerId?: string): CareKitDispatch[] {
    if (customerId) {
      return this.state.careKitDispatches.filter(c => c.customerId === customerId);
    }
    return this.state.careKitDispatches;
  }

  public getCorporateGiftingLeads(): CorporateGiftingLead[] {
    return this.state.corporateGiftingLeads;
  }

  public addCorporateGiftingLead(lead: Omit<CorporateGiftingLead, 'id' | 'createdAt'>): CorporateGiftingLead {
    const newLead: CorporateGiftingLead = {
      ...lead,
      id: `corp_${Date.now()}`,
      createdAt: new Date().toISOString()
    };
    if (!Array.isArray(this.state.corporateGiftingLeads)) this.state.corporateGiftingLeads = [];
    this.state.corporateGiftingLeads.unshift(newLead);
    this.logAudit('sales', 'ADD_CORP_LEAD', 'STORE_MANAGEMENT', `New corporate gifting lead from ${newLead.companyName}`);
    this.persistState();
    return newLead;
  }

  public updateCorporateLeadStatus(
    leadId: string,
    status: CorporateGiftingLead['status'],
    swatchAwb?: string,
    extra?: {
      erpOrderId?: string;
      erpOrderNumber?: string;
      items?: CorporateGiftingLead['items'];
      dealValueInr?: number;
    }
  ): CorporateGiftingLead {
    const lead = this.state.corporateGiftingLeads.find(l => l.id === leadId);
    if (!lead) throw new Error(`Lead ${leadId} not found`);
    lead.status = status;
    if (swatchAwb) lead.swatchKitAwb = swatchAwb;
    if (extra?.erpOrderId) lead.erpOrderId = extra.erpOrderId;
    if (extra?.erpOrderNumber) lead.erpOrderNumber = extra.erpOrderNumber;
    if (Array.isArray(extra?.items) && extra.items.length > 0) {
      lead.items = extra.items;
    }
    if (typeof extra?.dealValueInr === 'number' && extra.dealValueInr > 0) {
      lead.dealValueInr = extra.dealValueInr;
    }
    this.persistState();
    return lead;
  }

  // --- Support Tickets ---
  public getSupportTickets(): SupportTicket[] {
    return this.state.supportTickets.map(ticket => {
      if (ticket.customerPhone) return ticket;
      const matched = this.getCustomerById(ticket.customerId) || this.getCustomerById(ticket.customerEmail);
      return matched?.phone ? { ...ticket, customerPhone: matched.phone } : ticket;
    });
  }

  public getTicketsByCustomer(customerId: string): SupportTicket[] {
    return this.getSupportTickets().filter(t => t.customerId === customerId);
  }

  public createSupportTicket(payload: {
    customerId: string;
    customerName: string;
    customerEmail: string;
    customerPhone?: string;
    channel?: 'WHATSAPP' | 'EMAIL' | 'LIVE_CHAT';
    subject: string;
    category: SupportTicket['category'];
    priority?: SupportTicket['priority'];
    initialMessage: string;
  }): SupportTicket {
    const nowIso = new Date().toISOString();
    const ticketNum = `TKT-${new Date().getFullYear()}-${881 + this.state.supportTickets.length}`;
    const ticket: SupportTicket = {
      id: `tkt_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
      ticketNumber: ticketNum,
      customerId: payload.customerId,
      customerName: payload.customerName,
      customerEmail: payload.customerEmail,
      customerPhone: payload.customerPhone,
      channel: payload.channel || 'EMAIL',
      subject: payload.subject,
      category: payload.category,
      priority: payload.priority || 'HIGH',
      status: 'OPEN',
      assignedTo: 'support@bharatvarshcrafts.com',
      slaBreachHours: 12,
      createdAt: nowIso,
      updatedAt: nowIso,
      messages: [
        {
          id: `msg_${Date.now()}`,
          sender: 'PATRON',
          text: payload.initialMessage,
          timestamp: nowIso,
          channel: payload.channel || 'EMAIL'
        }
      ]
    };
    if (!Array.isArray(this.state.supportTickets)) this.state.supportTickets = [];
    this.state.supportTickets.unshift(ticket);
    this.persistState();
    return ticket;
  }

  public addSupportMessage(ticketId: string, text: string, sender: 'PATRON' | 'AGENT' | 'SYSTEM', channel: 'WHATSAPP' | 'EMAIL' | 'LIVE_CHAT') {
    const ticket = this.state.supportTickets.find(t => t.id === ticketId);
    if (!ticket) throw new Error(`Ticket ${ticketId} not found`);
    ticket.messages.push({
      id: `msg_${Date.now()}`,
      sender,
      text,
      timestamp: new Date().toISOString(),
      channel
    });
    ticket.updatedAt = new Date().toISOString();
    this.persistState();
    return ticket;
  }

  // --- Carts & Abandonment State ---
  public getCarts(): CartRecord[] {
    return this.state.carts;
  }

  public getCartById(cartId: string): CartRecord | undefined {
    return this.state.carts.find(c => c.id === cartId);
  }

  public saveCartState(cart: Partial<CartRecord> & { email: string; items: any[]; subtotal: number }): CartRecord {
    const cleanEmail = cart.email.trim().toLowerCase();
    let existing = cart.id ? this.state.carts.find(c => c.id === cart.id) : undefined;
    if (!existing) {
      existing = this.state.carts.find(c => c.email.toLowerCase() === cleanEmail && !c.isAbandoned);
    }

    if (existing) {
      existing.items = cart.items;
      existing.subtotal = cart.subtotal;
      existing.phone = cart.phone || existing.phone;
      existing.lastActiveAt = new Date().toISOString();
      if (!existing.checkoutUrl || existing.checkoutUrl.includes('resume=new')) {
        existing.checkoutUrl = `/?resume=${encodeURIComponent(existing.id)}`;
      }
      this.persistState();
      return existing;
    }

    const resolvedId = cart.id || `cart_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const newCart: CartRecord = {
      id: resolvedId,
      customerId: cart.customerId,
      email: cleanEmail,
      phone: cart.phone,
      items: cart.items,
      subtotal: cart.subtotal,
      currency: 'INR',
      isAbandoned: false,
      recoveryStage: 'DETECTED',
      recoveryAttempts: 0,
      checkoutUrl: `/?resume=${encodeURIComponent(resolvedId)}`,
      lastActiveAt: new Date().toISOString()
    };
    this.state.carts.push(newCart);
    this.persistState();
    return newCart;
  }

  public detectAbandonedCarts(thresholdMinutes: number = 15): CartRecord[] {
    const now = Date.now();
    const thresholdMs = thresholdMinutes * 60 * 1000;
    const abandoned: CartRecord[] = [];

    for (const cart of this.state.carts) {
      if (!cart.isAbandoned && cart.items.length > 0 && cart.recoveryStage !== 'RECOVERED') {
        const lastActive = new Date(cart.lastActiveAt).getTime();
        if (now - lastActive >= thresholdMs) {
          cart.isAbandoned = true;
          cart.abandonedAt = new Date().toISOString();
          cart.recoveryStage = 'DETECTED';
          abandoned.push(cart);

          this.logAudit('system', 'CHECKOUT_ABANDONED', 'WEBHOOK_EVENT', `Abandoned checkout detected for ${cart.email} (₹${cart.subtotal})`);
        }
      }
    }
    if (abandoned.length > 0) {
      this.persistState();
    }
    return abandoned;
  }

  public triggerCartRecovery(cartId: string, channel: 'EMAIL' | 'WHATSAPP'): { success: boolean; message: string; cart: CartRecord } {
    const cart = this.state.carts.find(c => c.id === cartId);
    if (!cart) throw new Error(`Cart ${cartId} not found`);

    if (cart.recoveryStage === 'RECOVERED') {
      throw new Error('This checkout is already marked Recovered; follow-up dispatches are disabled.');
    }

    if (!cart.email && cart.customerId) {
      const cust = this.getCustomerById(cart.customerId);
      if (cust?.email) cart.email = cust.email;
      if (!cart.phone && cust?.phone) cart.phone = cust.phone;
    }

    if (channel === 'EMAIL' && (!cart.email || !cart.email.includes('@'))) {
      throw new Error(`Patron email address is missing or invalid for cart ${cartId}.`);
    }

    const twoHoursMs = 2 * 60 * 60 * 1000;
    if (cart.lastRecoveryTriggerAt && Date.now() - new Date(cart.lastRecoveryTriggerAt).getTime() < twoHoursMs) {
      return {
        success: false,
        message: `Recovery message already dispatched to ${cart.email} within the cooldown window.`,
        cart
      };
    }

    cart.recoveryAttempts += 1;
    cart.lastRecoveryTriggerAt = new Date().toISOString();
    cart.recoveryStage = channel === 'EMAIL' ? 'EMAIL_SENT' : 'WHATSAPP_SENT';

    this.logAudit(
      'marketing_agent',
      'TRIGGER_CART_RECOVERY',
      'STORE_MANAGEMENT',
      `Sent ${channel} cart recovery with 10% bespoke incentive to ${cart.email} (Attempt #${cart.recoveryAttempts})`
    );
    this.persistState();

    return {
      success: true,
      message: `Recovery link successfully dispatched via ${channel} to ${cart.email}.`,
      cart
    };
  }

  public updateCartRecoveryStage(
    cartId: string,
    nextStage: 'DETECTED' | 'EMAIL_SENT' | 'WHATSAPP_SENT' | 'RECOVERED',
    actorEmail: string
  ): CartRecord {
    const allowedStages: Array<'DETECTED' | 'EMAIL_SENT' | 'WHATSAPP_SENT' | 'RECOVERED'> = [
      'DETECTED',
      'EMAIL_SENT',
      'WHATSAPP_SENT',
      'RECOVERED'
    ];
    if (!allowedStages.includes(nextStage)) {
      throw new Error(`INVALID_STAGE: Unsupported recovery stage "${nextStage}".`);
    }
    const cart = this.state.carts.find(c => c.id === cartId && c.isAbandoned);
    if (!cart) {
      throw new Error(`NOT_FOUND: Abandoned checkout card ${cartId} not found.`);
    }

    const prevStage = cart.recoveryStage;
    cart.recoveryStage = nextStage;

    this.appendAuditEntry(
      actorEmail,
      'MOVE_ABANDONED_CART_STAGE',
      'STORE_MANAGEMENT',
      `Moved abandoned checkout card ${cart.id} (${cart.email || cart.phone || 'guest'}) from ${prevStage} to ${nextStage}`
    );
    this.persistState();
    return cart;
  }

  public async deleteCartAsync(cartId: string, actorEmail: string): Promise<CartRecord | null> {
    return this.withWriteLock(async () => {
      const idx = this.state.carts.findIndex(c => c.id === cartId);
      if (idx === -1) return null;

      const prevState = structuredClone(this.state);
      this.insideAtomicTransaction = true;
      try {
        const [removed] = this.state.carts.splice(idx, 1);
        this.appendAuditEntry(
          actorEmail,
          'REMOVE_ABANDONED_CART',
          'STORE_MANAGEMENT',
          `Removed abandoned checkout card ${removed.id} (${removed.email || 'no email'}, ${removed.phone || 'no phone'}, ₹${removed.subtotal}) from recovery board`
        );
        await mysqlAdapter.deleteAbandonedCart(cartId, this.state);
        this.persistToDiskOnly();
        this.lastPersistError = null;
        return removed;
      } catch (err: any) {
        this.state = prevState;
        this.persistToDiskOnly();
        this.lastPersistError = err.message;
        throw err;
      } finally {
        this.insideAtomicTransaction = false;
      }
    });
  }

  // --- ERP Sync Layer (Permanent Inventory Persistence) ---
  public getInventory(): ProductInventory[] {
    this.syncCatalogAndInventoryVariants();
    return this.state.inventory;
  }

  private applyInventoryAdjustmentInMemory(
    sku: string,
    location: 'punePrimaryHub' | 'mumbaiWarehouse',
    newQty: number,
    actorEmail: string,
    safetyStock?: number,
    variantSku?: string
  ): ProductInventory {
    if (!this.isStoreManagementAuthorized(actorEmail)) {
      throw new Error(`Access Denied: Only authorized admin accounts can modify inventory.`);
    }
    this.syncCatalogAndInventoryVariants();
    const item = this.state.inventory.find(i => i.sku === sku);
    if (!item) throw new Error(`SKU ${sku} not found`);

    const sanitizedQty = Math.max(0, Math.floor(newQty));
    const prod = (this.catalogCache?.products || []).find(
      (p: any) => p.id === item.productId || p.sku === item.sku
    );
    const cleanVariantSku = typeof variantSku === 'string' ? variantSku.trim() : '';

    let prev = item.stockByLocation[location];
    let variantLabel = '';

    if (cleanVariantSku) {
      const variants: ProductColorVariant[] = Array.isArray(prod?.colorVariants) ? prod.colorVariants : [];
      const matchedVariant = variants.find(
        v =>
          v.variantSku.toUpperCase() === cleanVariantSku.toUpperCase() ||
          v.id === cleanVariantSku
      );
      if (!matchedVariant) {
        throw new Error(`Colour variant "${cleanVariantSku}" not found for SKU ${sku}.`);
      }
      const field: 'puneStock' | 'mumbaiStock' = location === 'punePrimaryHub' ? 'puneStock' : 'mumbaiStock';
      prev = matchedVariant[field];
      matchedVariant[field] = sanitizedQty;

      item.stockByLocation.punePrimaryHub = variants.reduce(
        (s, v) => s + Math.max(0, Math.floor(Number(v.puneStock) || 0)),
        0
      );
      item.stockByLocation.mumbaiWarehouse = variants.reduce(
        (s, v) => s + Math.max(0, Math.floor(Number(v.mumbaiStock) || 0)),
        0
      );
      item.colorVariants = structuredClone(variants);
      variantLabel = ` [${matchedVariant.colorName} / ${matchedVariant.variantSku}]`;
    } else {
      item.stockByLocation[location] = sanitizedQty;
      if (prod && Array.isArray(prod.colorVariants) && prod.colorVariants.length > 0) {
        this.rebalanceVariantArrayForLocation(prod.colorVariants, location, sanitizedQty);
        item.colorVariants = structuredClone(prod.colorVariants);
      }
    }

    let safetyNote = '';
    if (typeof safetyStock === 'number' && Number.isFinite(safetyStock)) {
      const prevSafety = item.safetyStock;
      const sanitizedSafety = Math.max(0, Math.floor(safetyStock));
      item.safetyStock = sanitizedSafety;
      if (prevSafety !== sanitizedSafety) {
        safetyNote = ` | Safety Stock: ${prevSafety} -> ${sanitizedSafety}`;
      }
    }

    const totalNow = item.stockByLocation.punePrimaryHub + item.stockByLocation.mumbaiWarehouse;

    this.appendAuditEntry(
      actorEmail,
      'ADJUST_INVENTORY',
      'INVENTORY_ADJUSTMENT',
      `Adjusted ${item.name} (${sku})${variantLabel} at ${location}: ${prev} -> ${sanitizedQty} (Total: ${totalNow}${totalNow === 0 ? ' - PRODUCT DEACTIVATED / OUT OF STOCK' : ''})${safetyNote}`
    );
    return item;
  }

  public updateInventoryStock(
    sku: string,
    location: 'punePrimaryHub' | 'mumbaiWarehouse',
    newQty: number,
    actorEmail: string,
    safetyStock?: number,
    variantSku?: string
  ): ProductInventory {
    const item = this.applyInventoryAdjustmentInMemory(sku, location, newQty, actorEmail, safetyStock, variantSku);
    this.persistState();
    return item;
  }

  /**
   * Atomic, row-locked inventory stock & safety stock adjustment (SELECT ... FOR UPDATE in MySQL).
   * Rolls back both in-memory/disk state+catalog and MySQL if persistence fails.
   */
  public async updateInventoryStockAsync(
    sku: string,
    location: 'punePrimaryHub' | 'mumbaiWarehouse',
    newQty: number,
    actorEmail: string,
    safetyStock?: number,
    variantSku?: string
  ): Promise<ProductInventory> {
    return this.withWriteLock(async () => {
      if (!this.isStoreManagementAuthorized(actorEmail)) {
        throw new Error(`Access Denied: Only authorized admin accounts can modify inventory.`);
      }
      const prevState = structuredClone(this.state);
      const prevCatalog = structuredClone(this.getRawCatalog());
      this.insideAtomicTransaction = true;
      try {
        const updated = await mysqlAdapter.runLockedInventoryAdjustment(sku, async ({ lockedRow }) => {
          if (lockedRow) {
            const inv = this.state.inventory.find(i => i.sku === lockedRow.sku);
            if (inv) {
              inv.stockByLocation.punePrimaryHub = lockedRow.punePrimaryHub;
              inv.stockByLocation.mumbaiWarehouse = lockedRow.mumbaiWarehouse;
              if (Array.isArray(lockedRow.colorVariants) && lockedRow.colorVariants.length > 0) {
                inv.colorVariants = structuredClone(lockedRow.colorVariants);
                const prod = (this.catalogCache?.products || []).find(
                  (p: any) => p.id === lockedRow.productId || p.sku === lockedRow.sku
                );
                if (prod) {
                  prod.colorVariants = structuredClone(lockedRow.colorVariants);
                }
              }
            }
          }
          const item = this.applyInventoryAdjustmentInMemory(
            sku,
            location,
            newQty,
            actorEmail,
            safetyStock,
            variantSku
          );
          return { result: item, nextState: this.state, nextCatalog: this.getRawCatalog() };
        });

        this.persistToDiskOnly();
        this.writeCatalogToDiskOnly(this.getRawCatalog());
        this.lastPersistError = null;
        return updated;
      } catch (err: any) {
        this.state = prevState;
        this.catalogCache = prevCatalog;
        this.persistToDiskOnly();
        this.writeCatalogToDiskOnly(prevCatalog);
        this.lastPersistError = err.message;
        throw err;
      } finally {
        this.insideAtomicTransaction = false;
      }
    });
  }

  public async updateInventorySafetyStockAsync(
    sku: string,
    safetyStock: number,
    actorEmail: string
  ): Promise<ProductInventory> {
    return this.runAtomicMutation(() => {
      if (!this.isStoreManagementAuthorized(actorEmail)) {
        throw new Error(`Access Denied: Only authorized admin accounts can modify safety stock.`);
      }
      const item = this.state.inventory.find(i => i.sku === sku);
      if (!item) throw new Error(`SKU ${sku} not found`);
      const sanitizedSafety = Math.max(0, Math.floor(Number(safetyStock)));
      if (!Number.isFinite(sanitizedSafety)) {
        throw new Error('Safety stock must be a valid non-negative integer.');
      }
      const prevSafety = item.safetyStock;
      item.safetyStock = sanitizedSafety;
      this.appendAuditEntry(
        actorEmail,
        'UPDATE_SAFETY_STOCK',
        'INVENTORY_ADJUSTMENT',
        `Updated safety stock threshold for ${item.name} (${sku}): ${prevSafety} -> ${sanitizedSafety} pcs`
      );
      return item;
    });
  }

  public getBillOfMaterials(): BillOfMaterialsItem[] {
    return this.state.billOfMaterials;
  }

  public addBillOfMaterialsItem(item: Omit<BillOfMaterialsItem, 'id'>, actorEmail: string): BillOfMaterialsItem {
    const newItem: BillOfMaterialsItem = {
      ...item,
      safetyStock: typeof item.safetyStock === 'number' ? item.safetyStock : item.unit === 'PIECES' ? 20 : 50,
      id: `bom_${Date.now()}`
    };
    this.state.billOfMaterials.push(newItem);
    this.logAudit(actorEmail, 'ADD_BOM_ITEM', 'INVENTORY_ADJUSTMENT', `Added raw material ${item.materialName} for ${item.parentSku}`);
    this.persistState();
    return newItem;
  }

  public updateBomItemStock(
    bomId: string,
    inventoryOnHand: number,
    safetyStock: number | undefined,
    actorEmail: string
  ): BillOfMaterialsItem {
    const item = this.state.billOfMaterials.find(b => b.id === bomId);
    if (!item) throw new Error(`BOM material ${bomId} not found`);
    const prev = item.inventoryOnHand;
    item.inventoryOnHand = Math.max(0, Math.floor(Number(inventoryOnHand)));
    if (typeof safetyStock === 'number' && Number.isFinite(safetyStock)) {
      item.safetyStock = Math.max(0, Math.floor(safetyStock));
    }
    this.logAudit(
      actorEmail,
      'ADJUST_BOM_STOCK',
      'INVENTORY_ADJUSTMENT',
      `Adjusted BOM material ${item.materialName} (${item.parentSku}): ${prev} -> ${item.inventoryOnHand} ${item.unit}`
    );
    this.persistState();
    return item;
  }

  public getLowStockAlerts(): {
    lowStockSkus: Array<ProductInventory & { totalStock: number; isOut: boolean }>;
    lowStockVariants: Array<{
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
    }>;
    lowStockBom: Array<BillOfMaterialsItem & { effectiveSafetyStock: number }>;
  } {
    const lowStockSkus = this.state.inventory
      .map(inv => {
        const totalStock = inv.stockByLocation.punePrimaryHub + inv.stockByLocation.mumbaiWarehouse;
        return { ...inv, totalStock, isOut: totalStock <= 0 };
      })
      .filter(inv => inv.totalStock <= inv.safetyStock);

    const lowStockVariants: Array<{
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
    }> = [];

    for (const inv of this.state.inventory) {
      const variants = Array.isArray(inv.colorVariants) ? inv.colorVariants : [];
      if (variants.length === 0) continue;
      const perVariantThreshold = Math.max(1, Math.ceil((inv.safetyStock || 5) / variants.length));
      for (const v of variants) {
        const puneStock = Math.max(0, Math.floor(Number(v.puneStock) || 0));
        const mumbaiStock = Math.max(0, Math.floor(Number(v.mumbaiStock) || 0));
        const totalStock = puneStock + mumbaiStock;
        if (totalStock <= perVariantThreshold) {
          lowStockVariants.push({
            sku: inv.sku,
            variantSku: v.variantSku,
            productName: inv.name,
            colorName: v.colorName,
            colorHex: v.colorHex || '#8B4513',
            puneStock,
            mumbaiStock,
            totalStock,
            safetyThreshold: perVariantThreshold,
            parentSafetyStock: inv.safetyStock,
            isOut: totalStock <= 0
          });
        }
      }
    }

    const lowStockBom = this.state.billOfMaterials
      .map(b => ({
        ...b,
        effectiveSafetyStock: typeof b.safetyStock === 'number' ? b.safetyStock : b.unit === 'PIECES' ? 20 : 100
      }))
      .filter(b => b.inventoryOnHand <= b.effectiveSafetyStock);

    return { lowStockSkus, lowStockVariants, lowStockBom };
  }

  public getInvoices(): GSTInvoice[] {
    return this.state.gstInvoices;
  }

  public findInvoiceByNumberOrSlug(numOrSlug: string): GSTInvoice | undefined {
    const clean = numOrSlug.replace(/\.pdf$/i, '').trim().toLowerCase();
    const direct = this.state.gstInvoices.find(
      inv =>
        inv.invoiceNumber.toLowerCase() === clean ||
        inv.invoiceNumber.replace(/\//g, '-').toLowerCase() === clean ||
        inv.id.toLowerCase() === clean
    );
    if (direct) return direct;

    // Self-heal if an order holds this invoice number without a materialized GSTInvoice record
    const matchingOrder = this.state.orders.find(
      ord =>
        ord.invoiceNumber &&
        (ord.invoiceNumber.toLowerCase() === clean ||
          ord.invoiceNumber.replace(/\//g, '-').toLowerCase() === clean)
    );
    if (matchingOrder) {
      this.reconcileOrdersAndInvoices();
      return this.state.gstInvoices.find(inv => inv.orderId === matchingOrder.id);
    }
    return undefined;
  }

  public getCreditNotes(): GSTCreditNote[] {
    return this.state.gstCreditNotes;
  }

  public findCreditNoteByNumberOrSlug(numOrSlug: string): GSTCreditNote | undefined {
    const clean = numOrSlug.replace(/\.pdf$/i, '').trim().toLowerCase();
    return this.state.gstCreditNotes.find(
      cn =>
        cn.creditNoteNumber.toLowerCase() === clean ||
        cn.creditNoteNumber.replace(/\//g, '-').toLowerCase() === clean ||
        cn.id.toLowerCase() === clean
    );
  }

  public issueCreditNote(invoiceNumber: string, reason: GSTCreditNote['reason'], actorEmail: string): GSTCreditNote {
    if (!this.state.config.gstInvoicingEnabled) {
      throw new Error('GST Invoicing & Credit Note module is currently suspended by Store Management.');
    }
    const inv = this.state.gstInvoices.find(i => i.invoiceNumber === invoiceNumber);
    if (!inv) throw new Error(`Invoice ${invoiceNumber} not found`);

    const cnNumber = this.generateNextCreditNoteNumber();
    const creditNote: GSTCreditNote = {
      id: `cn_${Date.now()}`,
      creditNoteNumber: cnNumber,
      originalInvoiceNumber: invoiceNumber,
      orderId: inv.orderId,
      reason,
      taxableValue: inv.taxableValue,
      cgstAmount: inv.cgstAmount,
      sgstAmount: inv.sgstAmount,
      igstAmount: inv.igstAmount,
      totalCreditAmount: inv.totalInvoiceAmount,
      issuedAt: new Date().toISOString()
    };
    this.state.gstCreditNotes.push(creditNote);

    this.logAudit(
      actorEmail,
      'ISSUE_CREDIT_NOTE',
      'GST_INVOICING',
      `Issued GST Credit Note ${cnNumber} for Invoice ${invoiceNumber} (₹${creditNote.totalCreditAmount})`
    );
    this.persistState();
    return creditNote;
  }

  // --- Webhook Ingestion & Idempotency ---
  public isWebhookProcessed(eventId: string): boolean {
    return this.state.processedWebhookIds.includes(eventId);
  }

  public markWebhookProcessed(eventId: string) {
    if (!this.state.processedWebhookIds.includes(eventId)) {
      this.state.processedWebhookIds.push(eventId);
      this.persistState();
    }
  }

  // --- Month-on-Month Marketing & Ad Spend Ledger ---
  public getMarketingSpends(): MarketingSpendEntry[] {
    if (!Array.isArray(this.state.marketingSpends)) {
      this.state.marketingSpends = [];
    }
    return [...this.state.marketingSpends].sort((a, b) => {
      if (b.month !== a.month) return b.month.localeCompare(a.month);
      return (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt);
    });
  }

  public createMarketingSpend(
    input: {
      month: string;
      channel: MarketingSpendChannel;
      campaignName?: string;
      amount: number;
      notes?: string;
    },
    actorEmail: string
  ): MarketingSpendEntry {
    if (!Array.isArray(this.state.marketingSpends)) {
      this.state.marketingSpends = [];
    }
    const now = new Date().toISOString();
    const entry: MarketingSpendEntry = {
      id: `adspend_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      month: input.month,
      channel: input.channel,
      ...(input.campaignName?.trim() ? { campaignName: input.campaignName.trim() } : {}),
      amount: Math.round(input.amount * 100) / 100,
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
      recordedBy: actorEmail,
      createdAt: now,
      updatedAt: now
    };
    if (!Array.isArray(this.state.marketingSpends)) this.state.marketingSpends = [];
    this.state.marketingSpends.unshift(entry);
    this.logAudit(
      actorEmail,
      'AD_SPEND_RECORDED',
      'STORE_MANAGEMENT',
      `Recorded ₹${entry.amount.toLocaleString('en-IN')} ad spend for ${entry.month} (${entry.channel}${entry.campaignName ? ` · ${entry.campaignName}` : ''})`
    );
    this.persistState();
    return entry;
  }

  public updateMarketingSpend(
    spendId: string,
    updates: {
      month?: string;
      channel?: MarketingSpendChannel;
      campaignName?: string;
      amount?: number;
      notes?: string;
    },
    actorEmail: string
  ): MarketingSpendEntry {
    if (!Array.isArray(this.state.marketingSpends)) {
      this.state.marketingSpends = [];
    }
    const idx = this.state.marketingSpends.findIndex(sp => sp.id === spendId);
    if (idx === -1) {
      throw new Error('Marketing spend entry not found.');
    }
    const current = this.state.marketingSpends[idx];
    const nextCampaign =
      updates.campaignName !== undefined ? updates.campaignName.trim() : current.campaignName;
    const nextNotes = updates.notes !== undefined ? updates.notes.trim() : current.notes;

    const updated: MarketingSpendEntry = {
      ...current,
      month: updates.month ?? current.month,
      channel: updates.channel ?? current.channel,
      amount: updates.amount !== undefined ? Math.round(updates.amount * 100) / 100 : current.amount,
      recordedBy: actorEmail,
      updatedAt: new Date().toISOString()
    };
    if (nextCampaign) {
      updated.campaignName = nextCampaign;
    } else {
      delete updated.campaignName;
    }
    if (nextNotes) {
      updated.notes = nextNotes;
    } else {
      delete updated.notes;
    }

    this.state.marketingSpends[idx] = updated;
    this.logAudit(
      actorEmail,
      'AD_SPEND_UPDATED',
      'STORE_MANAGEMENT',
      `Updated ad spend ${updated.id} for ${updated.month} (${updated.channel}) to ₹${updated.amount.toLocaleString('en-IN')}`
    );
    this.persistState();
    return updated;
  }

  public async deleteMarketingSpend(spendId: string, actorEmail: string): Promise<MarketingSpendEntry> {
    return this.withWriteLock(async () => {
      if (!Array.isArray(this.state.marketingSpends)) {
        this.state.marketingSpends = [];
      }
      const idx = this.state.marketingSpends.findIndex(sp => sp.id === spendId);
      if (idx === -1) {
        throw new Error('Marketing spend entry not found.');
      }
      const prevState = JSON.parse(JSON.stringify(this.state)) as DatabaseState;
      this.insideAtomicTransaction = true;
      try {
        const [removed] = this.state.marketingSpends.splice(idx, 1);
        this.logAudit(
          actorEmail,
          'AD_SPEND_DELETED',
          'STORE_MANAGEMENT',
          `Deleted ad spend ${removed.id} for ${removed.month} (${removed.channel}, ₹${removed.amount.toLocaleString('en-IN')})`
        );
        await mysqlAdapter.deleteMarketingSpend(spendId, this.state);
        this.persistToDiskOnly();
        this.lastPersistError = null;
        return removed;
      } catch (err: any) {
        this.state = prevState;
        this.persistToDiskOnly();
        this.lastPersistError = err.message;
        throw err;
      } finally {
        this.insideAtomicTransaction = false;
      }
    });
  }

  // =========================================================================
  // PATRON LOYALTY PROGRAMME ENGINE
  // Rules:
  //   - Earn 5% of net ex-GST purchase value (excluding GST, shipping, promo & redeemed points)
  //   - Points credit automatically after the 10-day post-delivery return period expires
  //   - 1 Loyalty Point = ₹1 INR redeemable by patron choice at checkout
  //   - Unused points expire 1 year (365 days) after credit date (FIFO expiry & FIFO redemption)
  // =========================================================================

  public calculateOrderLoyaltyPoints(order: {
    subtotal?: number;
    discountAmount?: number;
    loyaltyDiscountAmount?: number;
  }): number {
    const subtotal = Math.max(0, Number(order.subtotal) || 0);
    const promoDiscount = Math.max(0, Number(order.discountAmount) || 0);
    const loyaltyDiscount = Math.max(0, Number(order.loyaltyDiscountAmount) || 0);
    const eligibleExGstBase = Math.max(0, subtotal - promoDiscount - loyaltyDiscount);
    return Math.round(eligibleExGstBase * LOYALTY_EARN_RATE);
  }

  private isLoyaltyCreditLotType(type: LoyaltyTransaction['type']): boolean {
    return type === 'EARN' || type === 'SIGNUP_BONUS' || type === 'ADJUSTMENT' || type === 'REFUND_RESTORE';
  }

  private getCustomerOrders(customer: Customer): Order[] {
    const cleanEmail = customer.email.trim().toLowerCase();
    return this.state.orders.filter(
      o => o.customerId === customer.id || o.customerEmail.trim().toLowerCase() === cleanEmail
    );
  }

  public reconcileLoyaltyLedgerInMemory(nowMs: number = Date.now(), targetCustomerId?: string): boolean {
    if (!Array.isArray(this.state.loyaltyTransactions)) {
      this.state.loyaltyTransactions = [];
    }
    const nowIso = new Date(nowMs).toISOString();
    const returnWindowMs = LOYALTY_RETURN_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    const expiryWindowMs = LOYALTY_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
    let changed = false;

    const customersToProcess = targetCustomerId
      ? this.state.customers.filter(c => c.id === targetCustomerId || c.email.toLowerCase() === targetCustomerId.toLowerCase())
      : this.state.customers;

    for (const customer of customersToProcess) {
      const custTxs = this.state.loyaltyTransactions.filter(t => t.customerId === customer.id);

      // 1. Migrate legacy positive loyaltyPoints balance into an explicit 1-year credit lot
      if (custTxs.length === 0 && (Number(customer.loyaltyPoints) || 0) > 0) {
        const openingPts = Math.floor(Number(customer.loyaltyPoints));
        const isWelcome = openingPts === 100 && (customer.totalOrders || 0) === 0;
        const lot: LoyaltyTransaction = {
          id: `loy_open_${customer.id}_${nowMs}`,
          customerId: customer.id,
          type: isWelcome ? 'SIGNUP_BONUS' : 'ADJUSTMENT',
          points: openingPts,
          remainingPoints: openingPts,
          description: isWelcome
            ? 'Welcome privilege points upon joining Bharatvarsh Atelier (valid 1 year)'
            : 'Opening atelier loyalty balance migrated to 1-year ledger',
          earnedAt: nowIso,
          expiresAt: new Date(nowMs + expiryWindowMs).toISOString(),
          createdAt: nowIso
        };
        this.state.loyaltyTransactions.unshift(lot);
        custTxs.push(lot);
        changed = true;
      }

      // 2. Evaluate orders for 10-day post-delivery maturity, voiding, and refund restoration
      const orders = this.getCustomerOrders(customer);
      for (const order of orders) {
        const computedEarn = this.calculateOrderLoyaltyPoints(order);
        if (order.loyaltyPointsEarned === undefined) {
          order.loyaltyPointsEarned = computedEarn;
          changed = true;
        }

        const isCancelledOrReturned =
          order.status === 'CANCELLED' ||
          order.status === 'RETURNED' ||
          order.paymentStatus === 'REFUNDED';
        const hasActiveReturnRequest =
          order.returnRequestStatus === 'REQUESTED' ||
          order.returnRequestStatus === 'APPROVED' ||
          order.returnRequestStatus === 'PROCESSED';

        const existingEarnTx = this.state.loyaltyTransactions.find(
          t => t.customerId === customer.id && t.orderId === order.id && t.type === 'EARN'
        );

        if (isCancelledOrReturned || hasActiveReturnRequest) {
          if (!existingEarnTx && order.loyaltyCreditStatus !== 'VOIDED') {
            order.loyaltyCreditStatus = 'VOIDED';
            changed = true;
          }

          // Restore redeemed loyalty points once if order is cancelled/returned/refunded
          const redeemedPts = Math.max(0, Math.floor(Number(order.loyaltyPointsRedeemed) || 0));
          if (isCancelledOrReturned && redeemedPts > 0) {
            const alreadyRestored = this.state.loyaltyTransactions.some(
              t => t.customerId === customer.id && t.orderId === order.id && t.type === 'REFUND_RESTORE'
            );
            if (!alreadyRestored) {
              const restoreTx: LoyaltyTransaction = {
                id: `loy_restore_${order.id}_${nowMs}`,
                customerId: customer.id,
                orderId: order.id,
                orderNumber: order.orderNumber,
                type: 'REFUND_RESTORE',
                points: redeemedPts,
                remainingPoints: redeemedPts,
                description: `Restored ${redeemedPts} pts redeemed on ${order.status.toLowerCase()} order ${order.orderNumber} (valid 1 year)`,
                earnedAt: nowIso,
                expiresAt: new Date(nowMs + expiryWindowMs).toISOString(),
                createdAt: nowIso
              };
              this.state.loyaltyTransactions.unshift(restoreTx);
              changed = true;
            }
          }
          continue;
        }

        const isDelivered = order.status === 'DELIVERED' || order.courierStatus === 'DELIVERED';
        if (order.paymentStatus === 'PAID' && isDelivered) {
          const deliveredIso = order.deliveredAt || order.updatedAt || order.createdAt;
          const deliveredMs = new Date(deliveredIso).getTime();
          if (Number.isFinite(deliveredMs)) {
            const unlockMs = deliveredMs + returnWindowMs;
            if (nowMs >= unlockMs) {
              if (!existingEarnTx) {
                const unlockIso = new Date(unlockMs).toISOString();
                const expiresIso = new Date(unlockMs + expiryWindowMs).toISOString();
                if (computedEarn > 0) {
                  const earnTx: LoyaltyTransaction = {
                    id: `loy_earn_${order.id}`,
                    customerId: customer.id,
                    orderId: order.id,
                    orderNumber: order.orderNumber,
                    type: 'EARN',
                    points: computedEarn,
                    remainingPoints: computedEarn,
                    description: `5% ex-GST loyalty reward credited after 10-day return window for ${order.orderNumber}`,
                    earnedAt: unlockIso,
                    expiresAt: expiresIso,
                    createdAt: nowIso
                  };
                  this.state.loyaltyTransactions.unshift(earnTx);
                }
                order.loyaltyPointsEarned = computedEarn;
                order.loyaltyPointsCreditedAt = unlockIso;
                order.loyaltyCreditStatus = 'CREDITED';
                changed = true;
              } else if (order.loyaltyCreditStatus !== 'CREDITED') {
                order.loyaltyCreditStatus = 'CREDITED';
                order.loyaltyPointsCreditedAt = order.loyaltyPointsCreditedAt || existingEarnTx.earnedAt || nowIso;
                changed = true;
              }
            } else if (!order.loyaltyCreditStatus) {
              order.loyaltyCreditStatus = 'PENDING';
              changed = true;
            }
          }
        } else if (!order.loyaltyCreditStatus) {
          order.loyaltyCreditStatus = 'PENDING';
          changed = true;
        }
      }

      // 3. Expire unused credit lots past their 1-year expiry date
      const allCustomerTxs = this.state.loyaltyTransactions.filter(t => t.customerId === customer.id);
      for (const lot of allCustomerTxs) {
        if (!this.isLoyaltyCreditLotType(lot.type)) continue;
        const remaining = Math.max(0, Math.floor(Number(lot.remainingPoints) || 0));
        if (remaining <= 0 || !lot.expiresAt) continue;
        const expMs = new Date(lot.expiresAt).getTime();
        if (Number.isFinite(expMs) && expMs <= nowMs) {
          lot.remainingPoints = 0;
          const expireTx: LoyaltyTransaction = {
            id: `loy_exp_${lot.id}_${nowMs}`,
            customerId: customer.id,
            orderId: lot.orderId,
            orderNumber: lot.orderNumber,
            type: 'EXPIRE',
            points: -remaining,
            remainingPoints: 0,
            description: `Expired ${remaining} unused pts after 1-year validity (${lot.orderNumber ? `Order ${lot.orderNumber}` : lot.type.replace(/_/g, ' ')})`,
            earnedAt: lot.expiresAt,
            expiresAt: lot.expiresAt,
            createdAt: nowIso
          };
          this.state.loyaltyTransactions.unshift(expireTx);
          changed = true;
        }
      }

      // 4. Sync authoritative customer.loyaltyPoints from active credit lots
      const activeBalance = this.state.loyaltyTransactions
        .filter(t => t.customerId === customer.id && this.isLoyaltyCreditLotType(t.type) && (t.remainingPoints || 0) > 0)
        .reduce((sum, lot) => sum + Math.max(0, Math.floor(Number(lot.remainingPoints) || 0)), 0);

      if (customer.loyaltyPoints !== activeBalance) {
        customer.loyaltyPoints = activeBalance;
        changed = true;
      }
    }

    return changed;
  }

  public reconcileLoyaltyLedger(nowMs: number = Date.now(), targetCustomerId?: string): boolean {
    const changed = this.reconcileLoyaltyLedgerInMemory(nowMs, targetCustomerId);
    if (changed) {
      this.persistState();
    }
    return changed;
  }

  public redeemLoyaltyPointsInMemory(
    customerId: string,
    pointsRequested: number,
    orderId: string,
    orderNumber: string,
    nowMs: number = Date.now()
  ): number {
    const pts = Math.floor(Number(pointsRequested));
    if (!Number.isFinite(pts) || pts <= 0) {
      throw new Error('Loyalty points to redeem must be a positive whole number.');
    }

    const customer = this.state.customers.find(c => c.id === customerId);
    if (!customer) {
      throw new Error('Patron account not found for loyalty point redemption.');
    }

    this.reconcileLoyaltyLedgerInMemory(nowMs, customer.id);

    const activeLots = this.state.loyaltyTransactions
      .filter(t => t.customerId === customer.id && this.isLoyaltyCreditLotType(t.type) && (t.remainingPoints || 0) > 0)
      .sort((a, b) => {
        const expA = a.expiresAt ? new Date(a.expiresAt).getTime() : Number.MAX_SAFE_INTEGER;
        const expB = b.expiresAt ? new Date(b.expiresAt).getTime() : Number.MAX_SAFE_INTEGER;
        if (expA !== expB) return expA - expB;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });

    const totalAvailable = activeLots.reduce((sum, lot) => sum + Math.floor(Number(lot.remainingPoints) || 0), 0);
    if (pts > totalAvailable) {
      throw new Error(
        `Insufficient loyalty points. Requested ${pts} pts, but only ${totalAvailable} pts are currently available.`
      );
    }

    let remainingToDeduct = pts;
    for (const lot of activeLots) {
      if (remainingToDeduct <= 0) break;
      const take = Math.min(Math.floor(Number(lot.remainingPoints) || 0), remainingToDeduct);
      lot.remainingPoints = Math.max(0, Math.floor(Number(lot.remainingPoints) || 0) - take);
      remainingToDeduct -= take;
    }

    const nowIso = new Date(nowMs).toISOString();
    const redeemTx: LoyaltyTransaction = {
      id: `loy_redeem_${orderId}_${nowMs}`,
      customerId: customer.id,
      orderId,
      orderNumber,
      type: 'REDEEM',
      points: -pts,
      remainingPoints: 0,
      description: `Redeemed ${pts} pts (₹${(pts * LOYALTY_POINT_VALUE_INR).toLocaleString('en-IN')}) toward Order ${orderNumber}`,
      earnedAt: nowIso,
      createdAt: nowIso
    };
    if (!Array.isArray(this.state.loyaltyTransactions)) this.state.loyaltyTransactions = [];
    this.state.loyaltyTransactions.unshift(redeemTx);
    customer.loyaltyPoints = Math.max(0, totalAvailable - pts);
    return pts;
  }

  public getPatronLoyaltySummary(customerIdOrEmail: string, nowMs: number = Date.now()): PatronLoyaltySummary {
    const customer = this.getCustomerById(customerIdOrEmail);
    if (!customer) {
      return {
        customerId: customerIdOrEmail,
        availablePoints: 0,
        availableValueInr: 0,
        pendingPoints: 0,
        lifetimeEarned: 0,
        lifetimeRedeemed: 0,
        lifetimeExpired: 0,
        expiringSoonPoints: 0,
        nextExpiryDate: null,
        pointValueInr: LOYALTY_POINT_VALUE_INR,
        earnRatePercent: Math.round(LOYALTY_EARN_RATE * 100),
        returnWindowDays: LOYALTY_RETURN_WINDOW_DAYS,
        expiryDays: LOYALTY_EXPIRY_DAYS,
        pendingOrders: [],
        transactions: []
      };
    }

    // Reconcile this patron on read (persists asynchronously if matured/expired)
    if (this.reconcileLoyaltyLedgerInMemory(nowMs, customer.id) && !this.insideAtomicTransaction) {
      this.persistState();
    }

    const transactions = this.state.loyaltyTransactions
      .filter(t => t.customerId === customer.id)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const activeLots = transactions
      .filter(t => this.isLoyaltyCreditLotType(t.type) && (t.remainingPoints || 0) > 0)
      .sort((a, b) => {
        const expA = a.expiresAt ? new Date(a.expiresAt).getTime() : Number.MAX_SAFE_INTEGER;
        const expB = b.expiresAt ? new Date(b.expiresAt).getTime() : Number.MAX_SAFE_INTEGER;
        return expA - expB;
      });

    const availablePoints = activeLots.reduce((sum, lot) => sum + Math.max(0, Math.floor(Number(lot.remainingPoints) || 0)), 0);
    const soonThresholdMs = nowMs + 30 * 24 * 60 * 60 * 1000;
    const expiringSoonPoints = activeLots
      .filter(lot => lot.expiresAt && new Date(lot.expiresAt).getTime() <= soonThresholdMs)
      .reduce((sum, lot) => sum + Math.max(0, Math.floor(Number(lot.remainingPoints) || 0)), 0);
    const nextExpiryDate = activeLots.find(lot => lot.expiresAt)?.expiresAt || null;

    const lifetimeEarned = transactions
      .filter(t => this.isLoyaltyCreditLotType(t.type) && t.points > 0)
      .reduce((sum, t) => sum + t.points, 0);
    const lifetimeRedeemed = transactions
      .filter(t => t.type === 'REDEEM')
      .reduce((sum, t) => sum + Math.abs(t.points), 0);
    const lifetimeExpired = transactions
      .filter(t => t.type === 'EXPIRE')
      .reduce((sum, t) => sum + Math.abs(t.points), 0);

    const returnWindowMs = LOYALTY_RETURN_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    const pendingOrders: PendingLoyaltyOrder[] = [];
    for (const order of this.getCustomerOrders(customer)) {
      if (order.paymentStatus !== 'PAID') continue;
      if (order.status === 'CANCELLED' || order.status === 'RETURNED') continue;
      if (
        order.returnRequestStatus === 'REQUESTED' ||
        order.returnRequestStatus === 'APPROVED' ||
        order.returnRequestStatus === 'PROCESSED'
      ) {
        continue;
      }
      if (order.loyaltyCreditStatus === 'CREDITED' || order.loyaltyCreditStatus === 'VOIDED') continue;

      const pts = this.calculateOrderLoyaltyPoints(order);
      if (pts <= 0) continue;

      const isDelivered = order.status === 'DELIVERED' || order.courierStatus === 'DELIVERED';
      const deliveredIso = isDelivered ? (order.deliveredAt || order.updatedAt || order.createdAt) : null;
      const deliveredMs = deliveredIso ? new Date(deliveredIso).getTime() : NaN;
      const unlockMs = Number.isFinite(deliveredMs) ? deliveredMs + returnWindowMs : NaN;
      const daysRemaining = Number.isFinite(unlockMs)
        ? Math.max(0, Math.ceil((unlockMs - nowMs) / (24 * 60 * 60 * 1000)))
        : null;

      pendingOrders.push({
        orderId: order.id,
        orderNumber: order.orderNumber,
        orderDate: order.createdAt,
        orderStatus: order.status,
        deliveredAt: deliveredIso,
        unlocksAt: Number.isFinite(unlockMs) ? new Date(unlockMs).toISOString() : null,
        daysRemaining,
        exGstEligibleAmount: Math.max(
          0,
          (order.subtotal || 0) - (order.discountAmount || 0) - (order.loyaltyDiscountAmount || 0)
        ),
        pointsPending: pts
      });
    }

    const pendingPoints = pendingOrders.reduce((sum, p) => sum + p.pointsPending, 0);

    return {
      customerId: customer.id,
      availablePoints,
      availableValueInr: availablePoints * LOYALTY_POINT_VALUE_INR,
      pendingPoints,
      lifetimeEarned,
      lifetimeRedeemed,
      lifetimeExpired,
      expiringSoonPoints,
      nextExpiryDate,
      pointValueInr: LOYALTY_POINT_VALUE_INR,
      earnRatePercent: Math.round(LOYALTY_EARN_RATE * 100),
      returnWindowDays: LOYALTY_RETURN_WINDOW_DAYS,
      expiryDays: LOYALTY_EXPIRY_DAYS,
      pendingOrders,
      transactions
    };
  }

  // ==========================================
  // VERIFIED PATRON REVIEWS & PATINA PHOTOS
  // ==========================================

  private ensureReviewsArray(): ProductReview[] {
    if (!Array.isArray(this.state.productReviews)) {
      this.state.productReviews = [];
    }
    return this.state.productReviews;
  }

  public getApprovedReviews(productId?: string): ProductReview[] {
    const list = this.ensureReviewsArray().filter((r) => r.status === 'APPROVED');
    const filtered = productId ? list.filter((r) => r.productId === productId) : list;
    return filtered.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public getReviewSummariesByProduct(): Record<string, ProductReviewSummary> {
    const approved = this.ensureReviewsArray().filter((r) => r.status === 'APPROVED');
    const grouped = new Map<string, { sum: number; count: number }>();
    for (const r of approved) {
      const cur = grouped.get(r.productId) || { sum: 0, count: 0 };
      cur.sum += Math.min(5, Math.max(1, Number(r.rating) || 5));
      cur.count += 1;
      grouped.set(r.productId, cur);
    }
    const out: Record<string, ProductReviewSummary> = {};
    for (const [productId, agg] of grouped.entries()) {
      out[productId] = {
        productId,
        count: agg.count,
        averageRating: Number((agg.sum / agg.count).toFixed(1))
      };
    }
    return out;
  }

  public getAllReviewsForModeration(status?: ProductReviewStatus | 'ALL'): ProductReview[] {
    const list = [...this.ensureReviewsArray()];
    const filtered = status && status !== 'ALL' ? list.filter((r) => r.status === status) : list;
    return filtered.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public getPatronReviewEligibility(
    customerEmail: string,
    customerId: string,
    productId: string
  ): {
    eligible: boolean;
    alreadyReviewed: boolean;
    reason?: string;
    qualifyingOrder?: { orderId: string; orderNumber: string; colorName?: string; deliveredAt?: string };
  } {
    const cleanEmail = (customerEmail || '').trim().toLowerCase();
    const customer = this.getCustomerById(cleanEmail) || this.getCustomerById(customerId);
    const matchingOrders = this.state.orders.filter((o) => {
      const owns =
        (cleanEmail && (o.customerEmail || '').trim().toLowerCase() === cleanEmail) ||
        (customer && o.customerId === customer.id) ||
        (customerId && o.customerId === customerId);
      if (!owns) return false;
      const isDelivered = o.status === 'DELIVERED' || o.courierStatus === 'DELIVERED';
      if (!isDelivered) return false;
      return (o.items || []).some((it) => it.productId === productId);
    });

    if (matchingOrders.length === 0) {
      return {
        eligible: false,
        alreadyReviewed: false,
        reason: 'Only patrons with a delivered order of this piece can submit a verified review.'
      };
    }

    const reviews = this.ensureReviewsArray();
    for (const ord of matchingOrders) {
      const existing = reviews.find(
        (r) => r.orderId === ord.id && r.productId === productId && r.status !== 'REJECTED'
      );
      if (!existing) {
        const matchedItem = (ord.items || []).find((it) => it.productId === productId);
        return {
          eligible: true,
          alreadyReviewed: false,
          qualifyingOrder: {
            orderId: ord.id,
            orderNumber: ord.orderNumber,
            colorName: matchedItem?.colorName,
            deliveredAt: ord.deliveredAt || ord.updatedAt
          }
        };
      }
    }

    return {
      eligible: false,
      alreadyReviewed: true,
      reason: 'You have already submitted a verified review for your delivered order of this piece.'
    };
  }

  public createVerifiedReview(params: {
    customerEmail: string;
    customerId: string;
    customerName: string;
    productId: string;
    rating: number;
    title: string;
    comment: string;
    patinaAgeLabel?: string;
    photoUrls?: string[];
  }): ProductReview {
    const eligibility = this.getPatronReviewEligibility(
      params.customerEmail,
      params.customerId,
      params.productId
    );
    if (!eligibility.eligible || !eligibility.qualifyingOrder) {
      throw new Error(eligibility.reason || 'Not eligible to review this piece.');
    }

    const catalogProducts = Array.isArray(this.catalogCache?.products) ? this.catalogCache.products : [];
    const prod = catalogProducts.find((p: any) => p.id === params.productId);
    const rating = Math.round(Number(params.rating));
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      throw new Error('Rating must be between 1 and 5 stars.');
    }

    const title = String(params.title || '').trim().slice(0, 140);
    const comment = String(params.comment || '').trim().slice(0, 2000);
    if (title.length < 3 || comment.length < 10) {
      throw new Error('Please provide a headline (min 3 characters) and review (min 10 characters).');
    }

    const safePhotos = (Array.isArray(params.photoUrls) ? params.photoUrls : [])
      .map((u) => String(u || '').trim())
      .filter((u) => u.startsWith('/assets/images/') || u.startsWith('/uploads/images/'))
      .slice(0, 3);

    const customer = this.getCustomerById(params.customerEmail) || this.getCustomerById(params.customerId);
    const review: ProductReview = {
      id: `rev_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      productId: params.productId,
      productName: prod?.name || 'Bharatvarsh Leather Piece',
      sku: prod?.sku || params.productId,
      orderId: eligibility.qualifyingOrder.orderId,
      orderNumber: eligibility.qualifyingOrder.orderNumber,
      customerId: customer?.id || params.customerId,
      customerName: customer?.fullName || params.customerName || 'Verified Patron',
      colorName: eligibility.qualifyingOrder.colorName,
      rating,
      title,
      comment,
      patinaAgeLabel: params.patinaAgeLabel ? String(params.patinaAgeLabel).trim().slice(0, 48) : undefined,
      photoUrls: safePhotos,
      verifiedPurchase: true,
      status: 'PENDING',
      createdAt: new Date().toISOString()
    };

    const reviews = this.ensureReviewsArray();
    reviews.unshift(review);
    this.appendAuditEntry(
      params.customerEmail,
      'REVIEW_SUBMITTED',
      'STORE_MANAGEMENT',
      `Verified patron review submitted for ${review.productName} (${review.orderNumber}, ${review.rating}★, ${safePhotos.length} patina photo(s)) — awaiting moderation.`
    );
    return review;
  }

  public moderateReview(
    reviewId: string,
    status: 'APPROVED' | 'REJECTED',
    actorEmail: string,
    moderationNote?: string
  ): ProductReview {
    const reviews = this.ensureReviewsArray();
    const rev = reviews.find((r) => r.id === reviewId);
    if (!rev) {
      throw new Error('Review not found.');
    }
    rev.status = status;
    rev.moderatedBy = actorEmail;
    rev.moderatedAt = new Date().toISOString();
    if (moderationNote !== undefined) {
      rev.moderationNote = String(moderationNote).trim().slice(0, 300);
    }
    this.appendAuditEntry(
      actorEmail,
      `REVIEW_${status}`,
      'STORE_MANAGEMENT',
      `${status} verified patron review ${rev.id} for ${rev.productName} (${rev.orderNumber}).`
    );
    return rev;
  }

  // ==========================================
  // BACK-IN-STOCK ALERTS (VARIANT REPLENISHMENT)
  // ==========================================

  private ensureBackInStockArray(): BackInStockAlert[] {
    if (!Array.isArray(this.state.backInStockAlerts)) {
      this.state.backInStockAlerts = [];
    }
    return this.state.backInStockAlerts;
  }

  public subscribeBackInStockAlert(params: {
    productId: string;
    variantId?: string;
    variantSku?: string;
    colorName?: string;
    email?: string;
    whatsapp?: string;
  }): { alert: BackInStockAlert; alreadySubscribed: boolean } {
    const catalogProducts = Array.isArray(this.catalogCache?.products) ? this.catalogCache.products : [];
    const prod = catalogProducts.find((p: any) => p.id === params.productId || p.sku === params.productId);
    if (!prod) {
      throw new Error('Product not found in catalogue.');
    }

    const cleanEmail = typeof params.email === 'string' ? params.email.trim().toLowerCase() : '';
    const cleanPhoneRaw = typeof params.whatsapp === 'string' ? params.whatsapp.trim() : '';
    const phoneDigits = cleanPhoneRaw.replace(/\D/g, '');
    const normalizedWhatsapp =
      phoneDigits.length === 10
        ? `+91${phoneDigits}`
        : phoneDigits.length === 12 && phoneDigits.startsWith('91')
        ? `+${phoneDigits}`
        : '';

    if (!cleanEmail && !normalizedWhatsapp) {
      throw new Error('Please enter a valid email address or 10-digit Indian WhatsApp mobile number.');
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid email address.');
    }
    if (cleanPhoneRaw && !normalizedWhatsapp) {
      throw new Error('Please enter a valid 10-digit Indian mobile number for WhatsApp alerts.');
    }

    const variants = Array.isArray(prod.colorVariants) ? prod.colorVariants : [];
    const matchedVar = variants.find(
      (v: ProductColorVariant) =>
        (params.variantId && v.id === params.variantId) ||
        (params.variantSku && String(v.variantSku).toUpperCase() === String(params.variantSku).toUpperCase())
    );

    const resolvedVariantSku = matchedVar?.variantSku || (params.variantSku ? String(params.variantSku).trim().toUpperCase() : undefined);
    const resolvedColorName = matchedVar?.colorName || (params.colorName ? String(params.colorName).trim() : undefined);

    const alerts = this.ensureBackInStockArray();
    const duplicate = alerts.find(
      (a) =>
        a.status === 'WAITING' &&
        a.productId === prod.id &&
        (a.variantSku || '') === (resolvedVariantSku || '') &&
        ((cleanEmail && a.email === cleanEmail) || (normalizedWhatsapp && a.whatsapp === normalizedWhatsapp))
    );
    if (duplicate) {
      if (cleanEmail && !duplicate.email) duplicate.email = cleanEmail;
      if (normalizedWhatsapp && !duplicate.whatsapp) duplicate.whatsapp = normalizedWhatsapp;
      return { alert: duplicate, alreadySubscribed: true };
    }

    const alert: BackInStockAlert = {
      id: `bis_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      productId: prod.id,
      productName: prod.name,
      sku: prod.sku,
      variantId: matchedVar?.id || params.variantId,
      variantSku: resolvedVariantSku,
      colorName: resolvedColorName,
      email: cleanEmail || undefined,
      whatsapp: normalizedWhatsapp || undefined,
      status: 'WAITING',
      createdAt: new Date().toISOString()
    };
    alerts.unshift(alert);
    this.appendAuditEntry(
      cleanEmail || normalizedWhatsapp,
      'BACK_IN_STOCK_SUBSCRIBED',
      'STORE_MANAGEMENT',
      `Patron registered back-in-stock alert for ${prod.name}${resolvedColorName ? ` [${resolvedColorName}]` : ''} (${resolvedVariantSku || prod.sku}).`
    );
    return { alert, alreadySubscribed: false };
  }

  public getWaitingBackInStockAlerts(sku: string, variantSku?: string): BackInStockAlert[] {
    const cleanSku = String(sku || '').trim().toUpperCase();
    const cleanVarSku = variantSku ? String(variantSku).trim().toUpperCase() : '';
    return this.ensureBackInStockArray().filter((a) => {
      if (a.status !== 'WAITING') return false;
      if (String(a.sku || '').trim().toUpperCase() !== cleanSku) return false;
      if (cleanVarSku) {
        return !a.variantSku || String(a.variantSku).trim().toUpperCase() === cleanVarSku;
      }
      return true;
    });
  }

  public markBackInStockAlertsNotified(alertIds: string[]): number {
    if (!alertIds.length) return 0;
    const idSet = new Set(alertIds);
    const nowIso = new Date().toISOString();
    let count = 0;
    for (const a of this.ensureBackInStockArray()) {
      if (idSet.has(a.id) && a.status === 'WAITING') {
        a.status = 'NOTIFIED';
        a.notifiedAt = nowIso;
        count++;
      }
    }
    return count;
  }

  public getAllBackInStockAlerts(): BackInStockAlert[] {
    return [...this.ensureBackInStockArray()].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  // ==========================================
  // GUEST ORDER TRACKING LOOKUP
  // ==========================================

  public findOrderForGuestTracking(orderNumber: string, contact: string): Order | undefined {
    const cleanOrderNum = String(orderNumber || '').trim().toUpperCase();
    const cleanContact = String(contact || '').trim().toLowerCase();
    const contactDigits = cleanContact.replace(/\D/g, '').slice(-10);
    if (!cleanOrderNum || !cleanContact) return undefined;

    return this.state.orders.find((o) => {
      if (String(o.orderNumber || '').trim().toUpperCase() !== cleanOrderNum) return false;
      const emailMatch =
        cleanContact.includes('@') &&
        String(o.customerEmail || '').trim().toLowerCase() === cleanContact;
      const orderDigits = String(o.customerPhone || '').replace(/\D/g, '').slice(-10);
      const phoneMatch = contactDigits.length === 10 && orderDigits === contactDigits;
      return emailMatch || phoneMatch;
    });
  }

  // ==========================================
  // MASTER ADMIN SANITIZED BACKUP SNAPSHOT
  // ==========================================

  public getSanitizedBackupSnapshot(): {
    catalog: { categories: Category[]; products: Product[] };
    state: Omit<DatabaseState, 'patronCredentials'>;
    mysqlStatus: ReturnType<typeof mysqlAdapter.getStatus>;
    redactedFields: string[];
  } {
    const rawCatalog = this.getCatalog();
    const catalogClone = structuredClone({
      categories: Array.isArray(rawCatalog?.categories) ? rawCatalog.categories : [],
      products: Array.isArray(rawCatalog?.products) ? rawCatalog.products : []
    });

    const stateClone = structuredClone(this.state);
    delete (stateClone as any).patronCredentials;

    if (stateClone.config && Array.isArray(stateClone.config.adminCredentials)) {
      stateClone.config.adminCredentials = stateClone.config.adminCredentials.map((u: AdminUserCredential) => ({
        ...u,
        passwordHash: u.passwordHash ? '[REDACTED]' : ''
      }));
    }

    return {
      catalog: catalogClone,
      state: stateClone,
      mysqlStatus: mysqlAdapter.getStatus(),
      redactedFields: [
        'state.patronCredentials (password hashes)',
        'state.config.adminCredentials[].passwordHash',
        'server environment secrets & gateway keys (.env)'
      ]
    };
  }
}

export const db = new RelationalDatabase();
