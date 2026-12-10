import React, { Suspense, useState, useEffect, useRef } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';
import { Navbar } from './components/Navbar.tsx';
import { BrandLogo } from './components/BrandLogo.tsx';
import { Storefront } from './components/Storefront.tsx';
import type { LegalPolicyTab } from './components/LegalPoliciesModal.tsx';
import { ChunkLoadErrorBoundary, WorkspaceSuspenseFallback } from './components/ChunkLoadBoundary.tsx';
import type { AdminTabId } from './components/AdminWorkspace.tsx';
import { CartItem, AuthUser, EnrichedWishlistItem, ProductReviewSummary } from './types/index.ts';
import { applyDocumentSeo, buildSeoHeadPayload } from './lib/seo.ts';

// Deferred interactive views, modals & drawers — never downloaded during initial storefront paint
const OurStoryView = React.lazy(() =>
  import('./components/OurStoryView.tsx').then((m) => ({ default: m.OurStoryView }))
);
const KnowledgeBaseView = React.lazy(() =>
  import('./components/KnowledgeBaseView.tsx').then((m) => ({ default: m.KnowledgeBaseView }))
);
const LegalPoliciesModal = React.lazy(() =>
  import('./components/LegalPoliciesModal.tsx').then((m) => ({ default: m.LegalPoliciesModal }))
);
const IdleSessionWarningModal = React.lazy(() =>
  import('./components/IdleSessionWarningModal.tsx').then((m) => ({ default: m.IdleSessionWarningModal }))
);
const ProductDetailModal = React.lazy(() =>
  import('./components/ProductDetailModal.tsx').then((m) => ({ default: m.ProductDetailModal }))
);
const CartDrawer = React.lazy(() =>
  import('./components/CartDrawer.tsx').then((m) => ({ default: m.CartDrawer }))
);
const PatronAuthModal = React.lazy(() =>
  import('./components/PatronAuthModal.tsx').then((m) => ({ default: m.PatronAuthModal }))
);
const OrderTrackingModal = React.lazy(() =>
  import('./components/OrderTrackingModal.tsx').then((m) => ({ default: m.OrderTrackingModal }))
);

// On-demand loader for Firebase Auth + App Check so anonymous storefront browsing pays zero Firebase bundle cost
let firebaseModulePromise: Promise<typeof import('./lib/firebase.ts')> | null = null;
const loadFirebaseModule = () => {
  if (!firebaseModulePromise) {
    firebaseModulePromise = import('./lib/firebase.ts');
  }
  return firebaseModulePromise;
};

const LAST_ACTIVITY_KEY = 'bvl_last_activity_at';
const LOGOUT_BROADCAST_KEY = 'bvl_session_logout_at';
const WARNING_LEAD_SECONDS = 120;
const ADMIN_TABS = new Set<AdminTabId>([
  'crm',
  'inbox',
  'erp',
  'kanban',
  'analytics',
  'store-management',
  'catalog-cms',
]);

export default function App() {
  const [currentTab, setCurrentTab] = useState<string>('storefront');
  const [isOrderTrackerOpen, setIsOrderTrackerOpen] = useState<boolean>(false);
  const [reviewSummaries, setReviewSummaries] = useState<Record<string, ProductReviewSummary>>({});
  const [catalog, setCatalog] = useState<{ categories: any[]; products: any[] }>({
    categories: [],
    products: []
  });

  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedProduct, setSelectedProduct] = useState<any | null>(null);
  const [selectedProductVariantId, setSelectedProductVariantId] = useState<string | undefined>(undefined);
  const [bootParamsResolved, setBootParamsResolved] = useState<boolean>(false);
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [wishlistItems, setWishlistItems] = useState<EnrichedWishlistItem[]>([]);
  const [wishlistBusyIds, setWishlistBusyIds] = useState<Record<string, boolean>>({});
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [activePolicyTab, setActivePolicyTab] = useState<LegalPolicyTab | null>(null);
  const [resumedCartContext, setResumedCartContext] = useState<{ cartId?: string; email?: string }>({});
  const [defaultGstRatePercent, setDefaultGstRatePercent] = useState<number>(18);
  const [patronIdleTimeoutMinutes, setPatronIdleTimeoutMinutes] = useState<number>(30);
  const [staffIdleTimeoutMinutes, setStaffIdleTimeoutMinutes] = useState<number>(15);
  const [showIdleWarning, setShowIdleWarning] = useState<boolean>(false);
  const [idleRemainingSeconds, setIdleRemainingSeconds] = useState<number>(WARNING_LEAD_SECONDS);
  const [isRefreshingSession, setIsRefreshingSession] = useState<boolean>(false);
  const [appNotice, setAppNotice] = useState<{ type: 'success' | 'warning' | 'error' | 'info'; message: string } | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const lastRefreshRef = useRef<number>(Date.now());
  const showIdleWarningRef = useRef<boolean>(false);
  const isHandlingIdleLogoutRef = useRef<boolean>(false);

  const showNotice = (type: 'success' | 'warning' | 'error' | 'info', message: string) => {
    setAppNotice({ type, message });
    if (noticeTimerRef.current) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setAppNotice(null);
    }, 5500);
  };

  // Authenticated User & Token State (defaults to signed-out customer view; never exposes admin options to patrons)
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => {
    try {
      const saved = localStorage.getItem('bvl_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [authToken, setAuthToken] = useState<string>(() => {
    try {
      return localStorage.getItem('bvl_token') || '';
    } catch {
      return '';
    }
  });

  const [adminRetryNonce, setAdminRetryNonce] = useState(0);
  const [patronRetryNonce, setPatronRetryNonce] = useState(0);

  const isSignedIn = Boolean(currentUser && authToken);
  const authUser = isSignedIn ? currentUser : null;
  const isAuthorizedStaff = Boolean(currentUser?.isStoreManagementAuthorized && authToken);
  const isAdmin = isAuthorizedStaff;
  const activeIdleTimeoutMinutes = isAuthorizedStaff ? staffIdleTimeoutMinutes : patronIdleTimeoutMinutes;
  const authTokenRef = useRef<string>(authToken);
  const currentUserRef = useRef<AuthUser | null>(currentUser);
  authTokenRef.current = authToken;
  currentUserRef.current = currentUser;
  showIdleWarningRef.current = showIdleWarning;
  const staffRole = currentUser?.role || 'PATRON';
  const canViewCrm = isAuthorizedStaff && (staffRole === 'STORE_MANAGER' || staffRole === 'SUPPORT_AGENT');
  const canViewErp = isAuthorizedStaff && (staffRole === 'STORE_MANAGER' || staffRole === 'LOGISTICS_COORDINATOR');
  const canViewAnalytics =
    isAuthorizedStaff &&
    (staffRole === 'STORE_MANAGER' || staffRole === 'SUPPORT_AGENT' || staffRole === 'LOGISTICS_COORDINATOR');
  const canViewAdminConsole = isAuthorizedStaff && staffRole === 'STORE_MANAGER';

  // Strict session-gated lazy boundaries: guests and regular PATRON sessions
  // never reference, preload, or download back-office admin chunks; guests never
  // download the authenticated PatronPortalView chunk.
  const AdminWorkspace = React.useMemo(
    () => (isAdmin ? React.lazy(() => import('./components/AdminWorkspace')) : null),
    [isAdmin, adminRetryNonce]
  );

  const isAuthenticatedPatronOrStaff = Boolean(authUser);
  const PatronPortalView = React.useMemo(
    () =>
      isAuthenticatedPatronOrStaff
        ? React.lazy(() =>
            import('./components/PatronPortalView').then((m) => {
              if (!m?.PatronPortalView) {
                throw new Error('PatronPortalView module export is unavailable.');
              }
              return { default: m.PatronPortalView };
            })
          )
        : null,
    [isAuthenticatedPatronOrStaff, patronRetryNonce]
  );

  const isAdminTab = ADMIN_TABS.has(currentTab as AdminTabId);

  const canAccessTab = (tab: string): boolean => {
    if (tab === 'storefront' || tab === 'our-story' || tab === 'knowledge-base') return true;
    if (tab === 'my-atelier') return isSignedIn;
    if (tab === 'crm' || tab === 'inbox' || tab === 'kanban') return canViewCrm;
    if (tab === 'erp') return canViewErp;
    if (tab === 'analytics') return canViewAnalytics;
    if (tab === 'store-management' || tab === 'catalog-cms') return canViewAdminConsole;
    return false;
  };

  // Guard: enforce strict tab permissions by signed-in RBAC role
  useEffect(() => {
    if (!canAccessTab(currentTab)) {
      setCurrentTab('storefront');
    }
  }, [isSignedIn, isAuthorizedStaff, staffRole, currentTab]);

  // Synchronize persistent Wishlist when authenticated patron/staff session changes
  useEffect(() => {
    if (!isSignedIn || !authToken) {
      setWishlistItems([]);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/patron/wishlist', {
          headers: { Authorization: `Bearer ${authToken}` }
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (!cancelled && data?.success) {
          setWishlistItems(Array.isArray(data.wishlist) ? data.wishlist : []);
        }
      } catch {
        // non-fatal background sync error
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isSignedIn, authToken]);

  const applyCatalogWithCartPriceSync = (nextCatalog: { categories: any[]; products: any[] }) => {
    setCatalog(nextCatalog);
    const liveProducts = nextCatalog.products || [];
    setSelectedProduct((prev: any | null) =>
      prev ? liveProducts.find((p: any) => p.id === prev.id || p.sku === prev.sku) || prev : null
    );
    setCartItems((prev) =>
      prev.map((item) => {
        const match = liveProducts.find((p: any) => p.id === item.productId || p.sku === item.sku);
        if (!match) return item;
        const effectivePrice =
          typeof match.offerPrice === 'number' && match.offerPrice > 0 && match.offerPrice <= match.price
            ? match.offerPrice
            : match.price;
        return effectivePrice !== item.unitPrice ? { ...item, unitPrice: effectivePrice } : item;
      })
    );
  };

  const bootInitStartedRef = useRef<boolean>(false);
  const configLoadedRef = useRef<boolean>(false);
  const catalogFetchInFlightRef = useRef<Promise<{ categories: any[]; products: any[] } | null> | null>(null);

  const fetchCatalog = async (
    options?: { includeConfig?: boolean; bypassCache?: boolean; tokenOverride?: string }
  ): Promise<{ categories: any[]; products: any[] } | null> => {
    if (catalogFetchInFlightRef.current && !options?.bypassCache) {
      return catalogFetchInFlightRef.current;
    }

    const shouldFetchConfig = Boolean(options?.includeConfig) || !configLoadedRef.current;
    const staffBearer =
      options?.tokenOverride !== undefined
        ? options.tokenOverride
        : currentUserRef.current?.isStoreManagementAuthorized
        ? authTokenRef.current
        : '';
    const catFetchInit: RequestInit | undefined =
      options?.bypassCache || staffBearer
        ? {
            ...(options?.bypassCache ? { cache: 'no-cache' as const } : {}),
            ...(staffBearer ? { headers: { Authorization: `Bearer ${staffBearer}` } } : {})
          }
        : undefined;
    const cfgFetchInit: RequestInit | undefined = options?.bypassCache ? { cache: 'no-cache' } : undefined;

    const requestPromise = (async () => {
      try {
        const catPromise = fetch('/api/catalog', catFetchInit);
        const cfgPromise = shouldFetchConfig ? fetch('/api/storefront/config', cfgFetchInit) : null;
        const revPromise = fetch('/api/reviews', cfgFetchInit).catch(() => null);

        const [catRes, cfgRes, revRes] = await Promise.all([catPromise, cfgPromise, revPromise]);

        if (revRes && revRes.ok) {
          const revData = await revRes.json().catch(() => null);
          if (revData?.success && revData.summaries && typeof revData.summaries === 'object') {
            setReviewSummaries(revData.summaries);
          }
        }

        if (cfgRes) {
          const cfgData = await cfgRes.json().catch(() => null);
          if (cfgData?.success) {
            configLoadedRef.current = true;
            if (typeof cfgData.gstRatePercent === 'number') {
              setDefaultGstRatePercent(cfgData.gstRatePercent);
            }
            if (typeof cfgData.patronIdleTimeoutMinutes === 'number') {
              setPatronIdleTimeoutMinutes(cfgData.patronIdleTimeoutMinutes);
            }
            if (typeof cfgData.staffIdleTimeoutMinutes === 'number') {
              setStaffIdleTimeoutMinutes(cfgData.staffIdleTimeoutMinutes);
            }
          }
        }

        const data = await catRes.json();
        if (data.success && data.catalog) {
          applyCatalogWithCartPriceSync(data.catalog);
          return data.catalog;
        }
      } catch (e) {
        console.warn('Failed to fetch catalog', e);
      } finally {
        catalogFetchInFlightRef.current = null;
      }
      return null;
    })();

    catalogFetchInFlightRef.current = requestPromise;
    return requestPromise;
  };

  useEffect(() => {
    // Deduplicate mount-time boot calls (guards against StrictMode double-effect & parallel boot fetches)
    if (bootInitStartedRef.current) {
      return;
    }
    bootInitStartedRef.current = true;

    const init = async () => {
      const loadedCatalog = await fetchCatalog({ includeConfig: true });

      const params = new URLSearchParams(window.location.search);
      const resumeId = params.get('resume');
      const resumeToken = params.get('token');

      if (resumeId) {
        try {
          const url = `/api/cart/${encodeURIComponent(resumeId)}${
            resumeToken ? `?token=${encodeURIComponent(resumeToken)}` : ''
          }`;
          const res = await fetch(url);
          const data = await res.json();

          if (!res.ok || !data.success || !data.cart) {
            showNotice('error', data.error || 'Could not restore your saved bag.');
          } else {
            const rawItems: CartItem[] = Array.isArray(data.cart.items) ? data.cart.items : [];
            const liveProducts = loadedCatalog?.products || [];
            const usedPerProduct: Record<string, number> = {};
            const hydrated: CartItem[] = [];
            let adjustedForStock = false;

            for (const item of rawItems) {
              const prod = liveProducts.find((p: any) => p.id === item.productId || p.sku === item.sku);
              const variants = Array.isArray(prod?.colorVariants) ? prod.colorVariants : [];
              const matchedVar = variants.find(
                (v: any) =>
                  (item.variantSku && v.variantSku === item.variantSku) ||
                  (item.variantId && v.id === item.variantId)
              ) || variants.find((v: any) => v.isDefault) || variants[0];

              if (prod && (prod.inStock === false || (matchedVar && matchedVar.inStock === false))) {
                adjustedForStock = true;
                continue;
              }
              const varMax = matchedVar
                ? typeof matchedVar.stockCount === 'number'
                  ? matchedVar.stockCount
                  : typeof matchedVar.puneStock === 'number' || typeof matchedVar.mumbaiStock === 'number'
                  ? (Number(matchedVar.puneStock) || 0) + (Number(matchedVar.mumbaiStock) || 0)
                  : undefined
                : undefined;
              const maxStock =
                typeof varMax === 'number'
                  ? varMax
                  : typeof prod?.stockCount === 'number'
                  ? prod.stockCount
                  : Infinity;
              const stockKey = matchedVar ? `${item.productId}::${matchedVar.variantSku}` : item.productId;
              const alreadyUsed = usedPerProduct[stockKey] || 0;
              const available = Math.max(0, maxStock - alreadyUsed);

              if (available <= 0) {
                adjustedForStock = true;
                continue;
              }

              const requestedQty = Math.max(1, item.quantity || 1);
              const clampedQty = Math.min(requestedQty, available);
              if (clampedQty < requestedQty) {
                adjustedForStock = true;
              }

              usedPerProduct[stockKey] = alreadyUsed + clampedQty;
              hydrated.push({
                ...item,
                ...(matchedVar && !item.variantSku
                  ? {
                      variantId: matchedVar.id,
                      variantSku: matchedVar.variantSku,
                      colorName: matchedVar.colorName,
                      colorHex: matchedVar.colorHex
                    }
                  : {}),
                quantity: clampedQty
              });
            }

            if (hydrated.length > 0) {
              setCartItems(hydrated);
              setResumedCartContext({
                cartId: data.cart.id,
                email: data.cart.email || ''
              });
              setIsCartOpen(true);
              showNotice(
                adjustedForStock ? 'warning' : 'success',
                adjustedForStock
                  ? 'Resumed your saved Atelier Bag (unavailable pieces were removed).'
                  : 'Resumed your saved Atelier Bag.'
              );
            } else {
              showNotice('warning', 'Items from your saved bag are currently out of stock.');
            }
          }
        } catch {
          showNotice('error', 'Failed to restore your saved bag.');
        } finally {
          window.history.replaceState({}, '', '/');
        }
      } else if (loadedCatalog) {
        const productParam = params.get('product')?.trim();
        const categoryParam = params.get('category')?.trim();
        if (productParam) {
          const matchedProd = (loadedCatalog.products || []).find(
            (p: any) =>
              p.id === productParam || p.sku?.toLowerCase() === productParam.toLowerCase()
          );
          if (matchedProd) {
            setSelectedProduct(matchedProd);
            const prodCat = (loadedCatalog.categories || []).find(
              (c: any) => c.id === matchedProd.category || c.slug === matchedProd.category
            );
            if (prodCat) setSelectedCategory(prodCat.id);
          }
        } else if (categoryParam) {
          const matchedCat = (loadedCatalog.categories || []).find(
            (c: any) =>
              c.id === categoryParam || c.slug?.toLowerCase() === categoryParam.toLowerCase()
          );
          if (matchedCat) {
            setSelectedCategory(matchedCat.id);
          }
        }
      }
      setBootParamsResolved(true);
    };

    init();
    return () => {
      if (noticeTimerRef.current) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // Dynamically update document title, meta description/keywords, OpenGraph tags, canonical URL & JSON-LD
  useEffect(() => {
    const payload = buildSeoHeadPayload({
      catalog,
      selectedCategoryId: currentTab === 'storefront' ? selectedCategory : 'all',
      selectedProduct,
      origin: window.location.origin,
      pathname: window.location.pathname
    });
    applyDocumentSeo(payload);

    if (!bootParamsResolved || currentTab !== 'storefront') return;
    const currentParams = new URLSearchParams(window.location.search);
    if (currentParams.has('resume')) return;

    let targetSearch = '';
    if (selectedProduct) {
      targetSearch = `?product=${encodeURIComponent(selectedProduct.sku || selectedProduct.id)}`;
    } else if (selectedCategory && selectedCategory !== 'all') {
      const cat = (catalog.categories || []).find(
        (c: any) => c.id === selectedCategory || c.slug?.toLowerCase() === selectedCategory.toLowerCase()
      );
      targetSearch = `?category=${encodeURIComponent(cat?.slug || selectedCategory)}`;
    }

    const nextUrl = `${window.location.pathname}${targetSearch}`;
    const currUrl = `${window.location.pathname}${window.location.search}`;
    if (nextUrl !== currUrl) {
      window.history.replaceState({}, '', nextUrl);
    }
  }, [catalog, selectedCategory, selectedProduct, currentTab, bootParamsResolved]);

  // Keep Google Firebase Authentication state and refreshed ID tokens synchronized with server RBAC,
  // loading the Firebase SDK lazily only when a Google/Firebase session is active.
  const isFirebaseSession =
    currentUser?.authProvider === 'GOOGLE' || currentUser?.authProvider === 'FIREBASE';

  useEffect(() => {
    if (!isFirebaseSession) return;

    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    loadFirebaseModule()
      .then(({ auth, onIdTokenChanged }) => {
        if (cancelled) return;
        unsubscribe = onIdTokenChanged(auth, async (fbUser) => {
          if (fbUser) {
            try {
              const idToken = await fbUser.getIdToken();
              const res = await fetch('/api/auth/firebase', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ idToken })
              });
              const data = await res.json();
              if (res.ok && data.success) {
                handleLoginSuccess(data.user, data.token);
              }
            } catch (err) {
              console.warn('Session refresh failed', err);
            }
          } else {
            setCurrentUser((prev) => {
              if (prev?.authProvider === 'GOOGLE' || prev?.authProvider === 'FIREBASE') {
                setAuthToken('');
                setCurrentTab('storefront');
                try {
                  localStorage.removeItem('bvl_user');
                  localStorage.removeItem('bvl_token');
                } catch {
                  // ignore storage errors
                }
                return null;
              }
              return prev;
            });
          }
        });
      })
      .catch(() => {
        // non-fatal lazy load error
      });

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [isFirebaseSession]);

  const handleSelectTab = (tab: string) => {
    if (tab === 'my-atelier') {
      if (!isSignedIn) {
        setIsAuthOpen(true);
        return;
      }
      setCurrentTab('my-atelier');
      return;
    }
    if (!canAccessTab(tab)) {
      setCurrentTab('storefront');
      return;
    }
    setCurrentTab(tab);
    if (tab === 'storefront') {
      fetchCatalog();
    }
  };

  const handleLoginSuccess = (user: AuthUser, token: string) => {
    const now = Date.now();
    lastActivityRef.current = now;
    lastRefreshRef.current = now;
    isHandlingIdleLogoutRef.current = false;
    setShowIdleWarning(false);
    setCurrentUser(user);
    setAuthToken(token);
    try {
      localStorage.setItem('bvl_user', JSON.stringify(user));
      localStorage.setItem('bvl_token', token);
      localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
    } catch {
      // ignore storage errors
    }
    if (user.isStoreManagementAuthorized) {
      fetchCatalog({ bypassCache: true, tokenOverride: token });
    }
  };

  const handleLogout = (
    reason: 'manual' | 'idle' = 'manual',
    options?: { broadcast?: boolean; revokeServer?: boolean }
  ) => {
    const activeToken = authTokenRef.current;
    const wasStaff = Boolean(currentUserRef.current?.isStoreManagementAuthorized);

    if (options?.revokeServer !== false && activeToken) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${activeToken}` }
      }).catch(() => {});
    }

    if (options?.broadcast !== false) {
      try {
        localStorage.setItem(LOGOUT_BROADCAST_KEY, JSON.stringify({ at: Date.now(), reason }));
      } catch {
        // ignore storage errors
      }
    }

    const wasFirebaseUser =
      currentUserRef.current?.authProvider === 'GOOGLE' ||
      currentUserRef.current?.authProvider === 'FIREBASE';
    if (wasFirebaseUser || firebaseModulePromise) {
      loadFirebaseModule()
        .then(({ signOutFirebase }) => signOutFirebase())
        .catch(() => {});
    }
    setShowIdleWarning(false);
    setWishlistItems([]);
    setCurrentUser(null);
    setAuthToken('');
    setCurrentTab('storefront');
    // Note: cartItems are intentionally preserved across idle or manual sign-out
    try {
      localStorage.removeItem('bvl_user');
      localStorage.removeItem('bvl_token');
    } catch {
      // ignore storage errors
    }
    if (wasStaff) {
      fetchCatalog({ bypassCache: true, tokenOverride: '' });
    }

    if (reason === 'idle') {
      showNotice(
        'info',
        wasStaff
          ? 'Staff session signed out after inactivity to protect store operations.'
          : 'You were signed out due to inactivity. Your Atelier Bag items have been preserved.'
      );
    }
  };

  const refreshActiveSession = async (isExplicitUserAction = false): Promise<boolean> => {
    const token = authTokenRef.current;
    const user = currentUserRef.current;
    if (!token || !user) return false;

    if (isExplicitUserAction) {
      setIsRefreshingSession(true);
    }
    try {
      let bearerToken = token;
      if (user.authProvider === 'GOOGLE' || user.authProvider === 'FIREBASE') {
        try {
          const { auth } = await loadFirebaseModule();
          if (auth.currentUser) {
            bearerToken = await auth.currentUser.getIdToken(true);
          }
        } catch {
          // fall back to current token
        }
      }

      const res = await fetch('/api/auth/refresh-session', {
        method: 'POST',
        headers: { Authorization: `Bearer ${bearerToken}` }
      });

      if (res.status === 401) {
        if (!isHandlingIdleLogoutRef.current) {
          isHandlingIdleLogoutRef.current = true;
          handleLogout('idle', { revokeServer: false });
        }
        return false;
      }

      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const nextToken = typeof data.token === 'string' && data.token ? data.token : bearerToken;
        if (nextToken !== authTokenRef.current) {
          setAuthToken(nextToken);
          try {
            localStorage.setItem('bvl_token', nextToken);
          } catch {
            // ignore storage errors
          }
        }
        const now = Date.now();
        lastActivityRef.current = now;
        lastRefreshRef.current = now;
        setShowIdleWarning(false);
        try {
          localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
        } catch {
          // ignore storage errors
        }
        return true;
      }
      return false;
    } catch {
      if (isExplicitUserAction) {
        const now = Date.now();
        lastActivityRef.current = now;
        setShowIdleWarning(false);
        try {
          localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
        } catch {
          // ignore storage errors
        }
      }
      return false;
    } finally {
      if (isExplicitUserAction) {
        setIsRefreshingSession(false);
      }
    }
  };

  // Tiered multi-tab idle session timeout monitor (30m Patrons / 15m Staff default, 2m countdown warning)
  useEffect(() => {
    if (!isSignedIn) {
      setShowIdleWarning(false);
      isHandlingIdleLogoutRef.current = false;
      return;
    }

    const timeoutMinutes = Math.max(5, activeIdleTimeoutMinutes);
    const timeoutMs = timeoutMinutes * 60 * 1000;
    const warningMs = Math.min(WARNING_LEAD_SECONDS * 1000, Math.floor(timeoutMs / 2));
    const slidingRefreshIntervalMs = Math.max(60_000, Math.floor(timeoutMs / 2));

    // Honor existing cross-tab last activity timestamp so reopening a stale tab respects elapsed idle time
    try {
      const storedRaw = localStorage.getItem(LAST_ACTIVITY_KEY);
      const storedAt = storedRaw ? Number(storedRaw) : NaN;
      if (Number.isFinite(storedAt) && storedAt > 0) {
        lastActivityRef.current = storedAt;
      } else {
        const now = Date.now();
        lastActivityRef.current = now;
        localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
      }
    } catch {
      lastActivityRef.current = Date.now();
    }

    let lastRecordedEventAt = 0;

    const readLatestActivity = (): number => {
      try {
        const storedRaw = localStorage.getItem(LAST_ACTIVITY_KEY);
        const storedAt = storedRaw ? Number(storedRaw) : NaN;
        if (Number.isFinite(storedAt) && storedAt > lastActivityRef.current) {
          lastActivityRef.current = storedAt;
        }
      } catch {
        // ignore storage errors
      }
      return lastActivityRef.current;
    };

    const evaluateIdleState = () => {
      const latestActivity = readLatestActivity();
      const elapsed = Date.now() - latestActivity;
      const remainingMs = timeoutMs - elapsed;

      if (remainingMs <= 0) {
        if (!isHandlingIdleLogoutRef.current) {
          isHandlingIdleLogoutRef.current = true;
          handleLogout('idle');
        }
        return;
      }

      if (remainingMs <= warningMs) {
        setShowIdleWarning(true);
        setIdleRemainingSeconds(Math.max(1, Math.ceil(remainingMs / 1000)));
      } else if (showIdleWarningRef.current) {
        setShowIdleWarning(false);
      }
    };

    const recordUserActivity = () => {
      // Once the 2-min countdown modal is displayed, require an explicit "Stay Signed In" click
      if (showIdleWarningRef.current) return;

      const now = Date.now();
      if (now - lastRecordedEventAt < 5000) return;
      lastRecordedEventAt = now;
      lastActivityRef.current = now;
      try {
        localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
      } catch {
        // ignore storage errors
      }

      if (now - lastRefreshRef.current >= slidingRefreshIntervalMs) {
        lastRefreshRef.current = now;
        refreshActiveSession(false);
      }
    };

    const handleStorageSync = (e: StorageEvent) => {
      if (e.key === LAST_ACTIVITY_KEY && e.newValue) {
        const parsed = Number(e.newValue);
        if (Number.isFinite(parsed) && parsed > lastActivityRef.current) {
          lastActivityRef.current = parsed;
          evaluateIdleState();
        }
      } else if (e.key === LOGOUT_BROADCAST_KEY && e.newValue) {
        let reason: 'manual' | 'idle' = 'manual';
        try {
          const payload = JSON.parse(e.newValue);
          if (payload?.reason === 'idle') reason = 'idle';
        } catch {
          // ignore
        }
        if (!isHandlingIdleLogoutRef.current) {
          isHandlingIdleLogoutRef.current = true;
          handleLogout(reason, { broadcast: false, revokeServer: false });
        }
      }
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        evaluateIdleState();
      }
    };

    evaluateIdleState();
    const intervalId = window.setInterval(evaluateIdleState, 1000);
    const activityEvents: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'scroll', 'touchstart', 'mousemove'];
    activityEvents.forEach((evt) => window.addEventListener(evt, recordUserActivity, { passive: true }));
    window.addEventListener('storage', handleStorageSync);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      window.clearInterval(intervalId);
      activityEvents.forEach((evt) => window.removeEventListener(evt, recordUserActivity));
      window.removeEventListener('storage', handleStorageSync);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [isSignedIn, activeIdleTimeoutMinutes]);

  const bagQtyByProductId = cartItems.reduce<Record<string, number>>((acc, it) => {
    acc[it.productId] = (acc[it.productId] || 0) + it.quantity;
    return acc;
  }, {});

  const safeWishlistItems = React.useMemo(
    () => (Array.isArray(wishlistItems) ? wishlistItems : []),
    [wishlistItems]
  );

  const wishlistedProductIds = React.useMemo(
    () => new Set(safeWishlistItems.map((item) => item?.productId).filter(Boolean) as string[]),
    [safeWishlistItems]
  );

  const handleToggleWishlist = async (productId: string) => {
    if (!productId) return;
    if (!isSignedIn || !authToken) {
      showNotice('info', 'Please sign in to save favorite leather pieces to your Atelier Wishlist.');
      setIsAuthOpen(true);
      return;
    }
    if (wishlistBusyIds[productId]) return;

    const previousSnapshot = Array.isArray(wishlistItems) ? wishlistItems : [];
    const alreadySaved = previousSnapshot.some((item) => item?.productId === productId);
    const matchedProd = (Array.isArray(catalog?.products) ? catalog.products : []).find(
      (p: any) => p.id === productId || p.sku === productId
    );

    // Optimistic immutable state update (defensive against undefined/non-array state, never calling .unshift)
    setWishlistItems((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      if (alreadySaved) {
        return list.filter((item) => item?.productId !== productId);
      }
      if (list.some((item) => item?.productId === productId)) {
        return list;
      }
      const price = Number(matchedProd?.price ?? 0);
      const offerPrice =
        typeof matchedProd?.offerPrice === 'number' &&
        matchedProd.offerPrice > 0 &&
        matchedProd.offerPrice <= price
          ? matchedProd.offerPrice
          : undefined;
      const optimisticEntry: EnrichedWishlistItem = {
        productId,
        sku: matchedProd?.sku || productId,
        productName: matchedProd?.name || 'Leather Piece',
        addedAt: new Date().toISOString(),
        category: matchedProd?.category,
        productType: matchedProd?.productType,
        price,
        ...(offerPrice !== undefined ? { offerPrice } : {}),
        effectivePrice: offerPrice ?? price,
        currency: matchedProd?.currency || 'INR',
        imageUrl: matchedProd?.imageUrl || '',
        inStock: Boolean(matchedProd?.inStock ?? true),
        allowCustomization: Boolean(matchedProd?.allowCustomization),
        isCatalogAvailable: Boolean(matchedProd)
      };
      return [optimisticEntry, ...list];
    });

    setWishlistBusyIds((prev) => ({ ...(prev || {}), [productId]: true }));
    try {
      const res = await fetch(
        alreadySaved
          ? `/api/patron/wishlist/${encodeURIComponent(productId)}`
          : '/api/patron/wishlist',
        {
          method: alreadySaved ? 'DELETE' : 'POST',
          headers: {
            ...(alreadySaved ? {} : { 'Content-Type': 'application/json' }),
            Authorization: `Bearer ${authToken}`
          },
          ...(alreadySaved ? {} : { body: JSON.stringify({ productId }) })
        }
      );

      if (res.status === 401) {
        setWishlistItems(previousSnapshot);
        showNotice('info', 'Your session expired. Please sign in to update your Atelier Wishlist.');
        setIsAuthOpen(true);
        return;
      }

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setWishlistItems(previousSnapshot);
        const fallbackMsg = `Could not update your wishlist (HTTP ${res.status}).`;
        showNotice('error', (typeof data?.error === 'string' && data.error.trim()) ? data.error : fallbackMsg);
        return;
      }

      setWishlistItems(Array.isArray(data.wishlist) ? data.wishlist : []);
      showNotice(
        'success',
        alreadySaved
          ? 'Removed piece from your Saved Wishlist.'
          : 'Saved piece to your Atelier Wishlist.'
      );
    } catch {
      setWishlistItems(previousSnapshot);
      showNotice('error', 'Network error updating your Atelier Wishlist. Please try again.');
    } finally {
      setWishlistBusyIds((prev) => ({ ...(prev || {}), [productId]: false }));
    }
  };

  const handleAddToCart = (newItem: CartItem) => {
    const liveProd = catalog.products.find((p: any) => p.id === newItem.productId || p.sku === newItem.sku);
    const variants = Array.isArray(liveProd?.colorVariants) ? liveProd.colorVariants : [];
    const isVarAvailable = (v: any): boolean => {
      if (typeof v.inStock === 'boolean') return v.inStock;
      if (typeof v.stockCount === 'number') return v.stockCount > 0;
      if (typeof v.puneStock === 'number' || typeof v.mumbaiStock === 'number') {
        return (Number(v.puneStock) || 0) + (Number(v.mumbaiStock) || 0) > 0;
      }
      return true;
    };
    const matchedVar =
      variants.length > 0
        ? variants.find(
            (v: any) =>
              (newItem.variantSku && v.variantSku === newItem.variantSku) ||
              (newItem.variantId && v.id === newItem.variantId)
          ) ||
          variants.find((v: any) => v.isDefault && isVarAvailable(v)) ||
          variants.find((v: any) => isVarAvailable(v)) ||
          variants.find((v: any) => v.isDefault) ||
          variants[0]
        : null;

    const effectiveItem: CartItem = matchedVar
      ? {
          ...newItem,
          variantId: matchedVar.id,
          variantSku: matchedVar.variantSku,
          colorName: matchedVar.colorName,
          colorHex: matchedVar.colorHex,
          imageUrl: newItem.imageUrl || matchedVar.imageUrl || liveProd?.image || ''
        }
      : newItem;

    const varStock = matchedVar
      ? typeof matchedVar.stockCount === 'number'
        ? matchedVar.stockCount
        : typeof matchedVar.puneStock === 'number' || typeof matchedVar.mumbaiStock === 'number'
        ? (Number(matchedVar.puneStock) || 0) + (Number(matchedVar.mumbaiStock) || 0)
        : undefined
      : undefined;
    const itemLabel = effectiveItem.colorName
      ? `${effectiveItem.productName} (${effectiveItem.colorName})`
      : effectiveItem.productName;

    if (
      liveProd &&
      (liveProd.inStock === false ||
        (matchedVar && !isVarAvailable(matchedVar)) ||
        (typeof varStock === 'number'
          ? varStock <= 0
          : typeof liveProd.stockCount === 'number' && liveProd.stockCount <= 0))
    ) {
      showNotice('error', `${itemLabel} is currently out of stock.`);
      return;
    }

    const maxStock =
      typeof varStock === 'number'
        ? varStock
        : typeof liveProd?.stockCount === 'number'
        ? liveProd.stockCount
        : Infinity;
    const currentInBag = matchedVar
      ? cartItems
          .filter(
            (it) =>
              it.productId === effectiveItem.productId &&
              (it.variantSku || '') === matchedVar.variantSku
          )
          .reduce((sum, it) => sum + it.quantity, 0)
      : bagQtyByProductId[effectiveItem.productId] || 0;
    const remaining = Math.max(0, maxStock - currentInBag);

    if (remaining <= 0) {
      showNotice('warning', `Maximum available quantity for ${itemLabel} is already in your bag.`);
      return;
    }

    const qtyToAdd = Math.min(effectiveItem.quantity, remaining);
    if (qtyToAdd < effectiveItem.quantity) {
      showNotice('warning', `Added ${qtyToAdd} unit(s) of ${itemLabel} — reached maximum available quantity.`);
    } else if (Number.isFinite(maxStock) && currentInBag + qtyToAdd >= maxStock) {
      showNotice('info', `Added maximum available quantity for ${itemLabel} to your bag.`);
    }

    setCartItems((prev) => {
      const existingIdx = prev.findIndex(
        (it) =>
          it.productId === effectiveItem.productId &&
          (it.variantSku || '') === (effectiveItem.variantSku || '') &&
          it.leatherType === effectiveItem.leatherType &&
          it.monogram === effectiveItem.monogram &&
          (it.foilStyle || '') === (effectiveItem.foilStyle || '')
      );
      if (existingIdx >= 0) {
        const copy = [...prev];
        copy[existingIdx] = { ...copy[existingIdx], quantity: copy[existingIdx].quantity + qtyToAdd };
        return copy;
      }
      return [...prev, { ...effectiveItem, quantity: qtyToAdd }];
    });
    setIsCartOpen(true);
  };

  const handleUpdateQty = (index: number, newQty: number) => {
    const targetItem = cartItems[index];
    if (!targetItem) return;

    const liveProd = catalog.products.find((p: any) => p.id === targetItem.productId || p.sku === targetItem.sku);
    const variants = Array.isArray(liveProd?.colorVariants) ? liveProd.colorVariants : [];
    const matchedVar =
      variants.length > 0
        ? variants.find(
            (v: any) =>
              (targetItem.variantSku && v.variantSku === targetItem.variantSku) ||
              (targetItem.variantId && v.id === targetItem.variantId)
          )
        : undefined;
    const varStock = matchedVar
      ? typeof matchedVar.stockCount === 'number'
        ? matchedVar.stockCount
        : typeof matchedVar.puneStock === 'number' || typeof matchedVar.mumbaiStock === 'number'
        ? (Number(matchedVar.puneStock) || 0) + (Number(matchedVar.mumbaiStock) || 0)
        : undefined
      : undefined;
    const maxStock =
      typeof varStock === 'number'
        ? varStock
        : typeof liveProd?.stockCount === 'number'
        ? liveProd.stockCount
        : Infinity;
    const otherQtyForProduct = cartItems.reduce((sum, it, i) => {
      if (i === index || it.productId !== targetItem.productId) return sum;
      if (matchedVar && (it.variantSku || '') !== (targetItem.variantSku || '')) return sum;
      return sum + it.quantity;
    }, 0);
    const maxLineQty = Math.max(1, maxStock - otherQtyForProduct);
    const clampedQty = Math.max(1, Math.min(newQty, maxLineQty));

    if (newQty > maxLineQty && Number.isFinite(maxStock)) {
      const label = targetItem.colorName
        ? `${targetItem.productName} (${targetItem.colorName})`
        : targetItem.productName;
      showNotice('warning', `Requested quantity exceeds currently available pieces for ${label}.`);
    }

    setCartItems((prev) => {
      const copy = [...prev];
      if (!copy[index]) return prev;
      copy[index] = { ...copy[index], quantity: clampedQty };
      return copy;
    });
  };

  const handleRemoveItem = (index: number) => {
    setCartItems((prev) => prev.filter((_, i) => i !== index));
  };

  const handleClearCart = () => {
    setCartItems([]);
    setResumedCartContext({});
    fetchCatalog({ bypassCache: true });
  };

  const totalCartCount = cartItems.reduce((sum, it) => sum + it.quantity, 0);

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#221C16] flex flex-col font-sans-body">
      {/* Inline Storefront / Session Notification Toast */}
      {appNotice && (
        <div className="fixed bottom-5 right-5 z-[60] max-w-sm w-full px-4 pointer-events-auto">
          <div
            className={`p-3.5 rounded-xl border shadow-xl text-xs font-medium flex items-start justify-between gap-2.5 ${
              appNotice.type === 'error'
                ? 'bg-red-50 border-red-300 text-red-900'
                : appNotice.type === 'warning'
                ? 'bg-amber-50 border-amber-300 text-amber-900'
                : appNotice.type === 'success'
                ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                : 'bg-[#16120E] border-[#C5A059]/40 text-[#FAF7F2]'
            }`}
          >
            <div className="flex items-start gap-2">
              {appNotice.type === 'error' || appNotice.type === 'warning' ? (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              ) : appNotice.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <Info className="w-4 h-4 text-[#C5A059] shrink-0 mt-0.5" />
              )}
              <span>{appNotice.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setAppNotice(null)}
              className="p-0.5 opacity-70 hover:opacity-100 shrink-0"
              aria-label="Dismiss notification"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* 3-Zone Top Bar Navigation */}
      <Navbar
        currentTab={currentTab}
        onSelectTab={handleSelectTab}
        cartCount={totalCartCount}
        onOpenCart={() => setIsCartOpen(true)}
        currentUser={currentUser}
        onOpenAuth={() => setIsAuthOpen(true)}
        onOpenOrderTracker={() => setIsOrderTrackerOpen(true)}
      />

      {/* Main View Router */}
      <main className="flex-1">
        {currentTab === 'storefront' && (
          <Storefront
            categories={catalog.categories}
            products={catalog.products}
            selectedCategory={selectedCategory}
            onSelectCategory={setSelectedCategory}
            cartItems={cartItems}
            bagQtyByProductId={bagQtyByProductId}
            wishlistedProductIds={wishlistedProductIds}
            wishlistBusyIds={wishlistBusyIds}
            reviewSummaries={reviewSummaries}
            onSelectProduct={(prod, varId) => {
              setSelectedProduct(prod);
              setSelectedProductVariantId(varId);
            }}
            onQuickAdd={handleAddToCart}
            onToggleWishlist={handleToggleWishlist}
          />
        )}

        {currentTab === 'our-story' && (
          <ChunkLoadErrorBoundary resetKey="our-story" sectionLabel="Our Story">
            <Suspense
              fallback={
                <WorkspaceSuspenseFallback
                  title="Opening Our Story"
                  subtitle="Loading Bharatvarsh Leathercrafts heritage & craft standards…"
                />
              }
            >
              <OurStoryView onNavigate={handleSelectTab} />
            </Suspense>
          </ChunkLoadErrorBoundary>
        )}

        {currentTab === 'knowledge-base' && (
          <ChunkLoadErrorBoundary resetKey="knowledge-base" sectionLabel="Knowledge Base">
            <Suspense
              fallback={
                <WorkspaceSuspenseFallback
                  title="Opening Knowledge Base"
                  subtitle="Loading interactive leathercraft guides & atelier films…"
                />
              }
            >
              <KnowledgeBaseView isAdmin={isAdmin} authToken={authToken} />
            </Suspense>
          </ChunkLoadErrorBoundary>
        )}

        {Boolean(authUser) && PatronPortalView && currentTab === 'my-atelier' && authUser && (
          <ChunkLoadErrorBoundary
            resetKey="my-atelier"
            sectionLabel="My Atelier"
            onRetry={() => setPatronRetryNonce((n) => n + 1)}
          >
            <Suspense
              fallback={
                <WorkspaceSuspenseFallback
                  title="Opening My Atelier"
                  subtitle="Loading your orders, bespoke history, and GST invoices…"
                />
              }
            >
              <PatronPortalView
                currentUser={authUser}
                authToken={authToken}
                wishlistItems={wishlistItems}
                wishlistBusyIds={wishlistBusyIds}
                onToggleWishlist={handleToggleWishlist}
                onAddToCart={handleAddToCart}
                onOpenProduct={(productId) => {
                  const found = catalog.products.find((p: any) => p.id === productId);
                  if (found) setSelectedProduct(found);
                }}
                onExploreStorefront={() => handleSelectTab('storefront')}
              />
            </Suspense>
          </ChunkLoadErrorBoundary>
        )}

        {isAdmin === true && AdminWorkspace && isAdminTab && (
          <ChunkLoadErrorBoundary
            resetKey={`admin-workspace:${currentTab}`}
            sectionLabel="Operations Workspace"
            onRetry={() => setAdminRetryNonce((n) => n + 1)}
          >
            <Suspense
              fallback={
                <WorkspaceSuspenseFallback
                  title="Preparing Operations Workspace"
                  subtitle="Initializing authorized staff workspace…"
                />
              }
            >
              <AdminWorkspace
                currentTab={currentTab as AdminTabId}
                onSelectTab={handleSelectTab}
                currentUser={currentUser}
                authToken={authToken}
                catalog={catalog}
                canViewCrm={canViewCrm}
                canViewErp={canViewErp}
                canViewAnalytics={canViewAnalytics}
                canViewAdminConsole={canViewAdminConsole}
                onInventoryChanged={() => fetchCatalog({ bypassCache: true })}
                onCatalogUpdated={applyCatalogWithCartPriceSync}
                onOperationalConfigUpdated={(cfg) => {
                  if (typeof cfg.gstRatePercent === 'number') setDefaultGstRatePercent(cfg.gstRatePercent);
                  if (typeof cfg.patronIdleTimeoutMinutes === 'number')
                    setPatronIdleTimeoutMinutes(cfg.patronIdleTimeoutMinutes);
                  if (typeof cfg.staffIdleTimeoutMinutes === 'number')
                    setStaffIdleTimeoutMinutes(cfg.staffIdleTimeoutMinutes);
                }}
              />
            </Suspense>
          </ChunkLoadErrorBoundary>
        )}
      </main>

      {/* Footer */}
      <footer className="bg-[#16120E] text-[#EBE4D5] border-t border-[#C5A059]/20 py-12 px-6 mt-16">
        <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-4 gap-8 text-xs leading-relaxed">
          <div className="space-y-3">
            <BrandLogo size="md" lightText />
            <p className="text-[#EBE4D5]/70">
              Heirloom saddlery, transit folios, and bespoke vegetable-tanned &amp; conscious leather goods. Built to carry your character for generations.
            </p>
            <div className="text-[11px] font-mono text-[#C5A059]">
              GSTIN: 27AABCB1234F1Z8
            </div>
          </div>

          <div className="space-y-2">
            <div className="font-bold text-[#FAF7F2] uppercase tracking-wider">Explore The Atelier</div>
            <div className="text-[#EBE4D5]/70 space-y-1.5 flex flex-col items-start">
              <button type="button" onClick={() => handleSelectTab('storefront')} className="hover:text-[#C5A059] transition-colors">
                Collections &amp; Everyday Carry
              </button>
              <button type="button" onClick={() => handleSelectTab('our-story')} className="hover:text-[#C5A059] transition-colors">
                Our Story &amp; Heritage
              </button>
              <button type="button" onClick={() => handleSelectTab('knowledge-base')} className="hover:text-[#C5A059] transition-colors">
                Leather Knowledge Base
              </button>
              <button type="button" onClick={() => setIsOrderTrackerOpen(true)} className="hover:text-[#C5A059] transition-colors">
                Track Your Order (Guest Lookup)
              </button>
              <button type="button" onClick={() => handleSelectTab('my-atelier')} className="hover:text-[#C5A059] transition-colors">
                My Atelier &amp; Warranties
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="font-bold text-[#FAF7F2] uppercase tracking-wider">Patron Policies</div>
            <div className="text-[#EBE4D5]/70 space-y-1.5 flex flex-col items-start">
              <button type="button" onClick={() => setActivePolicyTab('TERMS')} className="hover:text-[#C5A059] transition-colors">
                Terms &amp; Conditions
              </button>
              <button type="button" onClick={() => setActivePolicyTab('RETURNS')} className="hover:text-[#C5A059] transition-colors">
                Return &amp; Exchange Policy (10-Day)
              </button>
              <button type="button" onClick={() => setActivePolicyTab('SHIPPING')} className="hover:text-[#C5A059] transition-colors">
                Shipping &amp; Dispatch Policy
              </button>
              <button type="button" onClick={() => setActivePolicyTab('PRIVACY')} className="hover:text-[#C5A059] transition-colors">
                Privacy Policy
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="font-bold text-[#FAF7F2] uppercase tracking-wider">Quality &amp; Concierge</div>
            <div className="text-[#EBE4D5]/70 space-y-1">
              <div>GST Compliant Tax Invoicing</div>
              <div>2-Year Solid Brass Hardware Warranty</div>
              <div>Insured Express Pan-India Dispatch</div>
              <div>support@bharatvarshcrafts.com</div>
            </div>
          </div>
        </div>

        <div className="max-w-7xl mx-auto pt-8 mt-8 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between text-[11px] text-[#EBE4D5]/60 font-mono">
          <div>© {new Date().getFullYear()} Bharatvarsh Leathercrafts LLP. All rights reserved.</div>
          <div className="mt-2 sm:mt-0">Carry Your Character · Handcrafted Heirloom Leathergoods</div>
        </div>
      </footer>

      {/* Product Detail Modal (lazy-loaded on demand when a product is selected) */}
      {selectedProduct && (
        <ChunkLoadErrorBoundary resetKey={`product-modal:${selectedProduct.id}`} sectionLabel="Product Details">
          <Suspense fallback={null}>
            <ProductDetailModal
              key={`${selectedProduct.id}:${selectedProductVariantId || 'default'}`}
              product={selectedProduct}
              initialVariantId={selectedProductVariantId}
              cartItems={cartItems}
              bagQuantityForProduct={bagQtyByProductId[selectedProduct.id] || 0}
              defaultGstRatePercent={defaultGstRatePercent}
              isWishlisted={wishlistedProductIds.has(selectedProduct.id)}
              isWishlistBusy={Boolean(wishlistBusyIds[selectedProduct.id])}
              onToggleWishlist={handleToggleWishlist}
              onClose={() => {
                setSelectedProduct(null);
                setSelectedProductVariantId(undefined);
              }}
              onAddToCart={handleAddToCart}
              customerId={currentUser?.uid}
              authToken={authToken}
              userEmail={currentUser?.email}
              onOpenAuth={() => {
                setSelectedProduct(null);
                setIsAuthOpen(true);
              }}
              onReviewsUpdated={setReviewSummaries}
            />
          </Suspense>
        </ChunkLoadErrorBoundary>
      )}

      {/* Guest Order Tracking Modal */}
      {isOrderTrackerOpen && (
        <ChunkLoadErrorBoundary resetKey="order-tracker-modal" sectionLabel="Track Order">
          <Suspense fallback={null}>
            <OrderTrackingModal
              isOpen={isOrderTrackerOpen}
              onClose={() => setIsOrderTrackerOpen(false)}
              initialEmail={currentUser?.email}
            />
          </Suspense>
        </ChunkLoadErrorBoundary>
      )}

      {/* Cart & Checkout Drawer (lazy-loaded on demand when opened) */}
      {isCartOpen && (
        <ChunkLoadErrorBoundary resetKey="cart-drawer" sectionLabel="Atelier Bag">
          <Suspense fallback={null}>
            <CartDrawer
              isOpen={isCartOpen}
              onClose={() => setIsCartOpen(false)}
              items={cartItems}
              products={catalog.products}
              onUpdateQty={handleUpdateQty}
              onRemoveItem={handleRemoveItem}
              onClearCart={handleClearCart}
              patronEmail={currentUser?.email}
              patronName={currentUser?.name}
              authToken={authToken}
              resumedEmail={resumedCartContext.email}
              resumedCartId={resumedCartContext.cartId}
              onStockLimitNotice={(msg) => showNotice('warning', msg)}
              onOpenPolicy={(tab) => setActivePolicyTab(tab)}
            />
          </Suspense>
        </ChunkLoadErrorBoundary>
      )}

      {/* Legal Policies Modal (lazy-loaded on demand when opened) */}
      {activePolicyTab !== null && (
        <ChunkLoadErrorBoundary resetKey="legal-policies-modal" sectionLabel="Legal Policies">
          <Suspense fallback={null}>
            <LegalPoliciesModal
              activeTab={activePolicyTab}
              onChangeTab={setActivePolicyTab}
              onClose={() => setActivePolicyTab(null)}
            />
          </Suspense>
        </ChunkLoadErrorBoundary>
      )}

      {/* Account Sign In Modal (lazy-loaded on demand when opened) */}
      {isAuthOpen && (
        <ChunkLoadErrorBoundary resetKey="patron-auth-modal" sectionLabel="Account Sign In">
          <Suspense fallback={null}>
            <PatronAuthModal
              isOpen={isAuthOpen}
              onClose={() => setIsAuthOpen(false)}
              currentUser={currentUser}
              onLoginSuccess={handleLoginSuccess}
              onLogout={() => handleLogout('manual')}
            />
          </Suspense>
        </ChunkLoadErrorBoundary>
      )}

      {/* Tiered Idle Session Timeout Countdown Warning Modal (lazy-loaded only when warning fires) */}
      {isSignedIn && showIdleWarning && (
        <ChunkLoadErrorBoundary resetKey="idle-warning-modal" sectionLabel="Session Timeout">
          <Suspense fallback={null}>
            <IdleSessionWarningModal
              isOpen={isSignedIn && showIdleWarning}
              remainingSeconds={idleRemainingSeconds}
              isStaff={isAuthorizedStaff}
              timeoutMinutes={activeIdleTimeoutMinutes}
              isRefreshing={isRefreshingSession}
              onStaySignedIn={() => {
                refreshActiveSession(true);
              }}
              onSignOutNow={() => handleLogout('manual')}
            />
          </Suspense>
        </ChunkLoadErrorBoundary>
      )}
    </div>
  );
}
