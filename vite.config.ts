import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

const RESTRICTED_PRELOAD_PATTERNS = [
  'AdminWorkspace',
  'ERP',
  'CRM',
  'Analytics',
  'StoreManagement',
  'CatalogManager',
  'Customer360',
  'OmnichannelInbox',
  'SalesKanban',
  'PatronPortal',
  'InvoicePreview',
  'ProductDetailModal',
  'CartDrawer',
  'PatronAuthModal',
  'firebase',
  'OurStoryView',
  'KnowledgeBaseView',
  'LegalPoliciesModal',
  'IdleSessionWarningModal',
];

export default defineConfig(({ command }) => {
  // Always compile production builds with React's production JSX runtime (never jsxDEV)
  // even when the host/CI shell exports NODE_ENV=development.
  if (command === 'build') {
    process.env.NODE_ENV = 'production';
  }

  return {
    plugins: [react(), tailwindcss()],
    define:
      command === 'build'
        ? {
            'process.env.NODE_ENV': JSON.stringify('production'),
          }
        : undefined,
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      modulePreload: {
        resolveDependencies: (_filename, deps) =>
          deps.filter(
            (dep) => !RESTRICTED_PRELOAD_PATTERNS.some((pattern) => dep.includes(pattern))
          ),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
