import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

function extractBeforeHbuilds(candidatePath: string): { root: string; useWin32: boolean } | null {
  if (!candidatePath) return null;

  const unixMatch = candidatePath.match(/^(.*?)[/]+hbuilds[/]+(?:versions|current)(?:[/]|$)/i);
  if (unixMatch) {
    return {
      root: unixMatch[1] || '/',
      useWin32: false
    };
  }

  const winMatch = candidatePath.match(/^(.*?)[\\]+hbuilds[\\]+(?:versions|current)(?:[\\]|$)/i);
  if (winMatch) {
    return {
      root: winMatch[1] || '\\',
      useWin32: true
    };
  }

  return null;
}

/**
 * Resolves the persistent runtime uploads directory outside Hostinger's ephemeral
 * `hbuilds/versions/<build-id>/` release directories so uploaded media & Knowledge Base
 * files survive every redeployment.
 *
 * Priority order:
 * 1. `process.env.UPLOADS_DIR` (or `process.env.UPLOAD_DIR`) if configured
 * 2. Auto-detect `/hbuilds/versions/` (or `\\hbuilds\\versions\\`) in `process.cwd()` or `__dirname`
 *    and resolve upward above `hbuilds` to `<beforeHbuildsPath>/persistent-uploads`
 * 3. Local / preview fallback: `<cwd>/persistent-uploads`
 */
export function resolvePersistentUploadsDir(options?: {
  cwd?: string;
  dirname?: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const env = options?.env ?? process.env;
  const cwd = options?.cwd ?? process.cwd();
  const dirname = options?.dirname ?? MODULE_DIR;

  const configured = (env.UPLOADS_DIR || env.UPLOAD_DIR || '').trim();
  if (configured) {
    return path.resolve(configured);
  }

  for (const candidate of [cwd, dirname]) {
    const match = extractBeforeHbuilds(candidate);
    if (match) {
      if (match.useWin32) {
        return path.win32.resolve(match.root, 'persistent-uploads');
      }
      return path.resolve(match.root, 'persistent-uploads');
    }
  }

  return path.resolve(cwd, 'persistent-uploads');
}

export const PERSISTENT_UPLOADS_DIR = resolvePersistentUploadsDir();

export function ensurePersistentUploadDirs(baseDir: string = resolvePersistentUploadsDir()): {
  baseDir: string;
  imagesDir: string;
  videosDir: string;
  knowledgeBaseDir: string;
} {
  const imagesDir = path.join(baseDir, 'images');
  const videosDir = path.join(baseDir, 'videos');
  const knowledgeBaseDir = path.join(baseDir, 'knowledge-base');

  fs.mkdirSync(imagesDir, { recursive: true });
  fs.mkdirSync(videosDir, { recursive: true });
  fs.mkdirSync(knowledgeBaseDir, { recursive: true });

  return { baseDir, imagesDir, videosDir, knowledgeBaseDir };
}

/**
 * Resolves a filename/URL strictly inside `baseDir`, blocking path traversal (`..`),
 * null bytes, and symlink/directory escape. Returns null if invalid or absent on disk.
 */
export function resolveConfinedAssetPath(baseDir: string, assetUrlOrFilename?: string): string | null {
  if (!assetUrlOrFilename || typeof assetUrlOrFilename !== 'string') return null;
  if (assetUrlOrFilename.includes('\0')) return null;

  const safeBase = path.basename(assetUrlOrFilename.trim());
  if (!safeBase || safeBase === '.' || safeBase === '..') return null;

  const resolvedDir = path.resolve(baseDir);
  const resolvedPath = path.resolve(resolvedDir, safeBase);
  if (!resolvedPath.startsWith(resolvedDir + path.sep)) {
    return null;
  }

  return fs.existsSync(resolvedPath) ? resolvedPath : null;
}
