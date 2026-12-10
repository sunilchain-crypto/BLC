/**
 * Full-Stack Express Server Entry Point for Bharatvarsh Leathercrafts LLP
 * Runs Express API routes and mounts Vite dev server middleware on Port 3000.
 */

import express from 'express';
import compression from 'compression';
import crypto from 'crypto';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { apiRouter } from './src/server/api.ts';
import { requireStoreManagementAccess } from './src/server/authMiddleware.ts';
import { cartRecovery } from './src/server/cartRecovery.ts';
import { db } from './src/server/db.ts';
import {
  startDailyOrderReportScheduler,
  stopDailyOrderReportScheduler
} from './src/server/dailyOrderReport.ts';
import { injectSeoMetaIntoHtml } from './src/server/seoHtml.ts';
import { buildSitemapXml, buildRobotsTxt } from './src/server/seoDiscovery.ts';
import {
  resolvePersistentUploadsDir,
  ensurePersistentUploadDirs
} from './src/server/uploadsDir.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  const isBundledServer = path.basename(__filename) === 'server.js';
  const isProduction = process.env.NODE_ENV === 'production' || isBundledServer;
  if (isProduction) {
    app.set('env', 'production');
    if (!process.env.NODE_ENV) {
      process.env.NODE_ENV = 'production';
    }
  }
  const PORT = !isProduction ? 3000 : (process.env.PORT ? parseInt(process.env.PORT, 10) : 3000);

  // Enable gzip/deflate compression across all HTML, JS, CSS, and JSON API responses
  app.use(compression());

  // Initialize Hostinger MySQL in the background so port 3000 binds immediately
  const mysqlInitPromise = db.initializeMySQL().catch(err => {
    console.error('[DB] MySQL startup initialization failed, continuing with local disk persistence:', err);
  });

  app.use(
    express.json({
      limit: '75mb',
      verify: (req: any, _res, buf) => {
        req.rawBody = buf;
      }
    })
  );
  app.use(express.urlencoded({ extended: true, limit: '75mb' }));

  // Ensure persistent uploads directory outside Hostinger hbuilds/versions/ exists alongside seed asset directories
  const {
    baseDir: PERSISTENT_UPLOADS_DIR,
    imagesDir: persistentImagesDir,
    videosDir: persistentVideosDir,
    knowledgeBaseDir: persistentKnowledgeBaseDir
  } = ensurePersistentUploadDirs(resolvePersistentUploadsDir({ dirname: __dirname }));

  // Ensure built-in seed media directories exist in source (public/) and production (dist/ when present)
  const publicImagesDir = path.resolve(__dirname, 'public', 'assets', 'images');
  const publicVideosDir = path.resolve(__dirname, 'public', 'assets', 'videos');
  const publicKnowledgeBaseDir = path.resolve(__dirname, 'public', 'assets', 'knowledge-base');
  const distDir = path.resolve(__dirname, 'dist');
  const distImagesDir = path.resolve(distDir, 'assets', 'images');
  const distVideosDir = path.resolve(distDir, 'assets', 'videos');
  const distKnowledgeBaseDir = path.resolve(distDir, 'assets', 'knowledge-base');
  fs.mkdirSync(publicImagesDir, { recursive: true });
  fs.mkdirSync(publicKnowledgeBaseDir, { recursive: true });
  if (fs.existsSync(distDir)) {
    fs.mkdirSync(distImagesDir, { recursive: true });
    fs.mkdirSync(distKnowledgeBaseDir, { recursive: true });
  }
  console.log(`[Uploads] Persistent uploads directory: ${PERSISTENT_UPLOADS_DIR}`);

  // Health check endpoint responds immediately once HTTP server binds
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'healthy',
      app: 'Bharatvarsh Leathercrafts LLP',
      primaryHub: 'Pune, Maharashtra',
      timestamp: new Date().toISOString()
    });
  });

  // Dynamic Search Engine Discovery: Live sitemap.xml & robots.txt
  const resolveRequestOrigin = (req: express.Request): string => {
    const forwardedProto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim();
    const host = req.get('host');
    return process.env.APP_URL || (host ? `${forwardedProto || req.protocol}://${host}` : 'https://bharatvarshcrafts.com');
  };

  app.get('/robots.txt', (req, res) => {
    const robotsText = buildRobotsTxt(resolveRequestOrigin(req));
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.status(200).send(robotsText);
  });

  app.get('/sitemap.xml', async (req, res) => {
    await mysqlInitPromise;
    const { xml } = buildSitemapXml({
      origin: resolveRequestOrigin(req),
      catalog: db.getCatalog()
    });
    const etag = `W/"${crypto.createHash('sha1').update(xml).digest('hex').slice(0, 20)}"`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    return res.status(200).send(xml);
  });

  // Ensure API requests wait for MySQL hydration before reading/mutating state
  app.use('/api', async (_req, _res, next) => {
    await mysqlInitPromise;
    next();
  });

  // Mount API Router
  app.use('/api', apiRouter);

  // Serve dynamically uploaded & packaged product media cleanly with 24-hour browser caching
  const mediaStaticOptions: Parameters<typeof express.static>[1] = {
    maxAge: 86400 * 1000,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    }
  };
  const publicAistudioDir = path.resolve(__dirname, 'public', 'assets', 'aistudio');
  const distAistudioDir = path.resolve(distDir, 'assets', 'aistudio');

  // Protect Knowledge Base presentation downloads (.pdf, .pptx, .ppt, etc.) strictly for Admins,
  // while still allowing inline Atelier Craft Video streaming (.mp4, .webm, .mov) for patrons.
  const knowledgeBaseDownloadGuard: express.RequestHandler = async (req, res, next) => {
    const ext = path.extname(req.path || '').toLowerCase();
    const isPublicInlineVideo = ext === '.mp4' || ext === '.webm' || ext === '.mov';
    if (isPublicInlineVideo) {
      return next();
    }
    await mysqlInitPromise;
    return requireStoreManagementAccess(req as any, res, next);
  };

  const kbProtectedStaticOptions: Parameters<typeof express.static>[1] = {
    maxAge: 0,
    setHeaders: (res, filePath) => {
      const ext = path.extname(filePath || '').toLowerCase();
      if (ext === '.mp4' || ext === '.webm' || ext === '.mov') {
        res.setHeader('Cache-Control', 'public, max-age=86400');
      } else {
        res.setHeader('Cache-Control', 'private, no-store');
      }
    }
  };

  if (isProduction) {
    app.use('/assets/images', express.static(persistentImagesDir, { maxAge: '7d' }));
    app.use('/assets/images', express.static(distImagesDir, mediaStaticOptions));
    app.use('/assets/images', express.static(publicImagesDir, mediaStaticOptions));
    app.use('/assets/videos', express.static(persistentVideosDir, { maxAge: '7d' }));
    app.use('/assets/videos', express.static(distVideosDir, mediaStaticOptions));
    app.use('/assets/videos', express.static(publicVideosDir, mediaStaticOptions));
    app.use(
      '/assets/knowledge-base',
      knowledgeBaseDownloadGuard,
      express.static(persistentKnowledgeBaseDir, kbProtectedStaticOptions),
      express.static(distKnowledgeBaseDir, kbProtectedStaticOptions),
      express.static(publicKnowledgeBaseDir, kbProtectedStaticOptions),
      (_req, res) => res.status(404).json({ error: 'Knowledge Base asset not found.' })
    );
    app.use('/assets/aistudio', express.static(distAistudioDir, mediaStaticOptions));
    app.use('/assets/aistudio', express.static(publicAistudioDir, mediaStaticOptions));
    app.use('/src/assets/images', express.static(persistentImagesDir, { maxAge: '7d' }));
    app.use('/src/assets/images', express.static(distImagesDir, mediaStaticOptions));
    app.use('/src/assets/images', express.static(publicImagesDir, mediaStaticOptions));
  } else {
    app.use('/assets/images', express.static(persistentImagesDir, { maxAge: '7d' }));
    app.use('/assets/images', express.static(publicImagesDir, mediaStaticOptions));
    app.use('/assets/videos', express.static(persistentVideosDir, { maxAge: '7d' }));
    app.use('/assets/videos', express.static(publicVideosDir, mediaStaticOptions));
    app.use(
      '/assets/knowledge-base',
      knowledgeBaseDownloadGuard,
      express.static(persistentKnowledgeBaseDir, kbProtectedStaticOptions),
      express.static(publicKnowledgeBaseDir, kbProtectedStaticOptions),
      (_req, res) => res.status(404).json({ error: 'Knowledge Base asset not found.' })
    );
    app.use('/assets/aistudio', express.static(publicAistudioDir, mediaStaticOptions));
  }

  // Start background abandoned cart detection worker (every 60s)
  cartRecovery.startBackgroundWorker(60000);

  // Start daily post-midnight IST Excel order report scheduler & 15-minute loyalty maturity/expiry sweep
  let loyaltyReconcileTimer: ReturnType<typeof setInterval> | null = null;
  mysqlInitPromise.finally(() => {
    startDailyOrderReportScheduler(60000);
    try {
      db.reconcileLoyaltyLedger();
    } catch (err) {
      console.error('[Loyalty] Initial reconciliation failed:', err);
    }
    loyaltyReconcileTimer = setInterval(() => {
      try {
        db.reconcileLoyaltyLedger();
      } catch (err) {
        console.error('[Loyalty] Scheduled reconciliation failed:', err);
      }
    }, 15 * 60 * 1000);
    loyaltyReconcileTimer.unref?.();
  });

  let activeViteServer: { close: () => Promise<void> } | null = null;

  if (!isProduction) {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';

    // Mount Vite dev server middleware and attach HMR WS to httpServer (avoids port 24678 conflicts)
    const viteReadyPromise = import('vite')
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: {
            middlewareMode: true,
            hmr: hmrDisabled ? false : { server: httpServer },
            ws: hmrDisabled ? false : undefined
          },
          appType: 'spa',
        })
      )
      .then((vite) => {
        activeViteServer = vite;
        return vite;
      });

    // Prevent unhandled promise rejection if Vite initialization fails before the first request
    viteReadyPromise.catch((err) => {
      console.error('[Bharatvarsh Server] Vite middleware initialization error:', err);
    });

    if (hmrDisabled) {
      // Vite 8 still serves /@vite/client and tries to open ws://...:24678 even when hmr/ws=false;
      // stub out transport.connect while preserving CSS injection and module HMR helpers.
      app.get('/@vite/client', async (_req, res, next) => {
        try {
          const vite = await viteReadyPromise;
          const transformed = await vite.transformRequest('/@vite/client');
          if (transformed?.code) {
            const patched = transformed.code.replace(
              'transport.connect(createHMRHandler(handleMessage));',
              '/* HMR WebSocket connection disabled via DISABLE_HMR=true */'
            );
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
            return res.send(patched);
          }
        } catch {
          // Fall through to vite.middlewares
        }
        return next();
      });
    }

    app.get('/', async (req, res, next) => {
      try {
        await mysqlInitPromise;
        const vite = await viteReadyPromise;
        const templatePath = path.resolve(__dirname, 'index.html');
        const rawTemplate = fs.readFileSync(templatePath, 'utf-8');
        const transformedHtml = await vite.transformIndexHtml(req.originalUrl, rawTemplate);
        const forwardedProto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim();
        const requestOrigin = process.env.APP_URL || `${forwardedProto || req.protocol}://${req.get('host')}`;
        const injectedHtml = injectSeoMetaIntoHtml(transformedHtml, {
          catalog: db.getCatalog(),
          categoryQuery: typeof req.query.category === 'string' ? req.query.category : undefined,
          productQuery: typeof req.query.product === 'string' ? req.query.product : undefined,
          origin: requestOrigin,
          pathname: req.path || '/'
        });
        res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(injectedHtml);
      } catch (err) {
        next(err);
      }
    });

    app.use(async (req, res, next) => {
      try {
        const vite = await viteReadyPromise;
        return vite.middlewares(req, res, next);
      } catch (err) {
        return next(err);
      }
    });
  } else {
    // Production static file serving with tiered long-lived Cache-Control headers
    const distPath = path.resolve(__dirname, 'dist');
    const indexPath = path.resolve(distPath, 'index.html');
    let cachedIndexHtml: string | null = null;
    let cachedIndexMtimeMs = -1;

    const readProductionIndexHtml = (): string | null => {
      try {
        const stat = fs.statSync(indexPath);
        if (cachedIndexHtml === null || stat.mtimeMs !== cachedIndexMtimeMs) {
          cachedIndexHtml = fs.readFileSync(indexPath, 'utf-8');
          cachedIndexMtimeMs = stat.mtimeMs;
        }
        return cachedIndexHtml;
      } catch {
        return null;
      }
    };

    app.use(
      express.static(distPath, {
        index: false,
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          if (normalized.endsWith('/index.html')) {
            res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300, must-revalidate');
          } else if (
            normalized.includes('/assets/images/') ||
            normalized.includes('/assets/knowledge-base/') ||
            normalized.includes('/assets/aistudio/')
          ) {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          } else if (
            normalized.includes('/assets/') &&
            /\.(js|css|woff2?|ttf|otf|mjs)$/i.test(normalized)
          ) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          }
        }
      })
    );
    app.get('*', async (req, res) => {
      if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'API endpoint not found' });
      }
      if (req.path.startsWith('/assets/')) {
        return res.status(404).type('text/plain').send('Asset chunk not found');
      }
      const rawHtml = readProductionIndexHtml();
      if (!rawHtml) {
        return res.status(503).send('Production bundle missing. Please run npm run build.');
      }
      await mysqlInitPromise;
      const forwardedProto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim();
      const requestOrigin = process.env.APP_URL || `${forwardedProto || req.protocol}://${req.get('host')}`;
      const injectedHtml = injectSeoMetaIntoHtml(rawHtml, {
        catalog: db.getCatalog(),
        categoryQuery: typeof req.query.category === 'string' ? req.query.category : undefined,
        productQuery: typeof req.query.product === 'string' ? req.query.product : undefined,
        origin: requestOrigin,
        pathname: req.path || '/'
      });
      const etag = `W/"${crypto.createHash('sha1').update(injectedHtml).digest('hex').slice(0, 20)}"`;
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300, must-revalidate');
      res.setHeader('ETag', etag);
      res.setHeader('Vary', 'Accept-Encoding');
      if (req.headers['if-none-match'] === etag) {
        return res.status(304).end();
      }
      return res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(injectedHtml);
    });
  }

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`[Bharatvarsh Server] HTTP server error on port ${PORT}:`, err);
    process.exit(1);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Bharatvarsh Server] Received ${signal}, shutting down cleanly...`);
    cartRecovery.stopBackgroundWorker();
    stopDailyOrderReportScheduler();
    if (loyaltyReconcileTimer) {
      clearInterval(loyaltyReconcileTimer);
      loyaltyReconcileTimer = null;
    }
    const forceExitTimer = setTimeout(() => process.exit(0), 2000);
    forceExitTimer.unref();
    Promise.resolve(activeViteServer?.close())
      .catch(() => {})
      .finally(() => {
        httpServer.close(() => {
          process.exit(0);
        });
        httpServer.closeAllConnections?.();
      });
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[Bharatvarsh Server] Listening at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
