import React, { Suspense, useMemo, useState } from 'react';
import { AuthUser } from '../types/index.ts';
import { ChunkLoadErrorBoundary, WorkspaceSuspenseFallback } from './ChunkLoadBoundary.tsx';

export type AdminTabId =
  | 'crm'
  | 'inbox'
  | 'erp'
  | 'kanban'
  | 'analytics'
  | 'store-management'
  | 'catalog-cms';

export interface AdminWorkspaceProps {
  currentTab: AdminTabId;
  onSelectTab: (tab: string) => void;
  currentUser: AuthUser | null;
  authToken: string;
  catalog: { categories: any[]; products: any[] };
  canViewCrm: boolean;
  canViewErp: boolean;
  canViewAnalytics: boolean;
  canViewAdminConsole: boolean;
  onInventoryChanged: () => void | Promise<unknown>;
  onCatalogUpdated: (nextCatalog: { categories: any[]; products: any[] }) => void;
  onOperationalConfigUpdated: (cfg: {
    gstRatePercent?: number;
    patronIdleTimeoutMinutes?: number;
    staffIdleTimeoutMinutes?: number;
  }) => void;
}

const TAB_LOADING_LABELS: Record<AdminTabId, { title: string; subtitle: string }> = {
  crm: {
    title: 'Loading Customer 360',
    subtitle: 'Fetching patron profiles, loyalty records, and CRM ledger…',
  },
  inbox: {
    title: 'Loading Omnichannel Inbox',
    subtitle: 'Connecting concierge threads and patron messaging channels…',
  },
  kanban: {
    title: 'Loading Sales Pipeline',
    subtitle: 'Preparing bespoke orders and deal workflow columns…',
  },
  erp: {
    title: 'Loading ERP & Warehouse',
    subtitle: 'Synchronizing live hub stock, bills of materials, and dispatches…',
  },
  analytics: {
    title: 'Loading Operations Analytics',
    subtitle: 'Assembling revenue telemetry and fulfillment metrics…',
  },
  'store-management': {
    title: 'Loading Admin Console',
    subtitle: 'Verifying store governance, integrations, and access controls…',
  },
  'catalog-cms': {
    title: 'Loading Catalogue Content CMS',
    subtitle: 'Opening product catalog, pricing, and media editor…',
  },
};

export const AdminWorkspace: React.FC<AdminWorkspaceProps> = ({
  currentTab,
  onSelectTab,
  currentUser,
  authToken,
  catalog,
  canViewCrm,
  canViewErp,
  canViewAnalytics,
  canViewAdminConsole,
  onInventoryChanged,
  onCatalogUpdated,
  onOperationalConfigUpdated,
}) => {
  const [tabRetryNonce, setTabRetryNonce] = useState(0);
  const [showAdminReviews, setShowAdminReviews] = useState(false);

  // Per-tab lazy chunks gated behind fine-grained RBAC flags so each staff role
  // only downloads the operational modules it is authorized to open.
  const Customer360View = useMemo(
    () =>
      canViewCrm
        ? React.lazy(() =>
            import('./Customer360View.tsx').then((m) => ({ default: m.Customer360View }))
          )
        : null,
    [canViewCrm, tabRetryNonce]
  );

  const OmnichannelInbox = useMemo(
    () =>
      canViewCrm
        ? React.lazy(() =>
            import('./OmnichannelInbox.tsx').then((m) => ({ default: m.OmnichannelInbox }))
          )
        : null,
    [canViewCrm, tabRetryNonce]
  );

  const SalesKanban = useMemo(
    () =>
      canViewCrm
        ? React.lazy(() =>
            import('./SalesKanban.tsx').then((m) => ({ default: m.SalesKanban }))
          )
        : null,
    [canViewCrm, tabRetryNonce]
  );

  const ERPWarehouseView = useMemo(
    () =>
      canViewErp
        ? React.lazy(() =>
            import('./ERPWarehouseView.tsx').then((m) => ({ default: m.ERPWarehouseView }))
          )
        : null,
    [canViewErp, tabRetryNonce]
  );

  const AnalyticsDashboard = useMemo(
    () =>
      canViewAnalytics
        ? React.lazy(() =>
            import('./AnalyticsDashboard.tsx').then((m) => ({ default: m.AnalyticsDashboard }))
          )
        : null,
    [canViewAnalytics, tabRetryNonce]
  );

  const StoreManagementSettings = useMemo(
    () =>
      canViewAdminConsole
        ? React.lazy(() =>
            import('./StoreManagementSettings.tsx').then((m) => ({
              default: m.StoreManagementSettings,
            }))
          )
        : null,
    [canViewAdminConsole, tabRetryNonce]
  );

  const CatalogManager = useMemo(
    () =>
      canViewAdminConsole
        ? React.lazy(() =>
            import('./CatalogManager.tsx').then((m) => ({ default: m.CatalogManager }))
          )
        : null,
    [canViewAdminConsole, tabRetryNonce]
  );

  const ReviewModerationPanel = useMemo(
    () =>
      canViewAdminConsole
        ? React.lazy(() =>
            import('./ReviewModerationPanel.tsx').then((m) => ({
              default: m.ReviewModerationPanel,
            }))
          )
        : null,
    [canViewAdminConsole, tabRetryNonce]
  );

  const loadingCopy = TAB_LOADING_LABELS[currentTab] || {
    title: 'Loading Operations Module',
    subtitle: 'Preparing authorized workspace view…',
  };

  return (
    <ChunkLoadErrorBoundary
      resetKey={currentTab}
      sectionLabel={loadingCopy.title.replace(/^Loading\s+/i, '')}
      onRetry={() => setTabRetryNonce((n) => n + 1)}
    >
      <Suspense
        fallback={
          <WorkspaceSuspenseFallback
            title={loadingCopy.title}
            subtitle={loadingCopy.subtitle}
          />
        }
      >
        {canViewCrm && currentTab === 'crm' && Customer360View && (
          <Customer360View authToken={authToken} />
        )}

        {canViewCrm && currentTab === 'inbox' && OmnichannelInbox && (
          <OmnichannelInbox authToken={authToken} />
        )}

        {canViewErp && currentTab === 'erp' && ERPWarehouseView && (
          <ERPWarehouseView authToken={authToken} onInventoryChanged={onInventoryChanged} />
        )}

        {canViewCrm && currentTab === 'kanban' && SalesKanban && (
          <SalesKanban authToken={authToken} canPushToErp={canViewErp} />
        )}

        {canViewAnalytics && currentTab === 'analytics' && AnalyticsDashboard && (
          <AnalyticsDashboard authToken={authToken} canManageAdSpends={canViewAdminConsole} />
        )}

        {canViewAdminConsole && currentTab === 'store-management' && StoreManagementSettings && (
          <div className="space-y-6">
            <div className="max-w-7xl mx-auto px-6 pt-6 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAdminReviews((prev) => !prev)}
                className={`px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wider border rounded transition-colors ${
                  showAdminReviews
                    ? 'bg-[#221C16] text-[#FAF7F2] border-[#221C16]'
                    : 'text-[#16120E] border-[#221C16]/20 hover:bg-white'
                }`}
              >
                {showAdminReviews ? 'Back to Store Settings' : 'Moderate Patron Reviews'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAdminReviews(false);
                  onSelectTab('catalog-cms');
                }}
                className="px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wider text-[#16120E] border border-[#221C16]/20 rounded hover:bg-white"
              >
                Switch to Catalogue Content CMS
              </button>
            </div>
            {showAdminReviews && ReviewModerationPanel ? (
              <div className="max-w-7xl mx-auto px-6 pb-12">
                <ReviewModerationPanel authToken={authToken} />
              </div>
            ) : (
              <StoreManagementSettings
                currentUser={currentUser}
                authToken={authToken}
                catalog={catalog}
                onCatalogUpdated={onCatalogUpdated}
                onOperationalConfigUpdated={onOperationalConfigUpdated}
              />
            )}
          </div>
        )}

        {canViewAdminConsole && currentTab === 'catalog-cms' && CatalogManager && (
          <div className="space-y-6">
            <div className="max-w-7xl mx-auto px-6 pt-6 flex justify-end">
              <button
                type="button"
                onClick={() => onSelectTab('store-management')}
                className="px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wider text-[#16120E] border border-[#221C16]/20 rounded hover:bg-white"
              >
                Back to Admin Console
              </button>
            </div>
            <CatalogManager
              catalog={catalog}
              authToken={authToken}
              onCatalogUpdated={onCatalogUpdated}
            />
          </div>
        )}
      </Suspense>
    </ChunkLoadErrorBoundary>
  );
};

export default AdminWorkspace;
