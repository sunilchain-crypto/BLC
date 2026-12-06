/**
 * Robust Cross-Browser Client-Side Image Optimizer & WebP Converter
 *
 * Uses native browser APIs (createImageBitmap / FileReader + Image + HTMLCanvasElement)
 * with zero native server-side dependencies for Hostinger shared-hosting reliability.
 *
 * Strategy:
 *  1. Decode via createImageBitmap(file) with FileReader + HTMLImageElement fallback.
 *  2. Pass through already-WebP files untouched when within maxDimension (1600px).
 *  3. Scale oversized images down proportionally (never upscaling) with high smoothing.
 *  4. Encode WebP via canvas.toBlob('image/webp', 0.85), retrying with canvas.toDataURL('image/webp', 0.85)
 *     for Safari/macOS builds where toBlob drops the WebP MIME type.
 *  5. If the browser engine genuinely lacks WebP encoding, cleanly encode resized output as
 *     optimized JPEG (0.85) for opaque images or PNG when alpha transparency is present.
 */

export type ConvertedImageFormat = 'webp' | 'jpeg' | 'png';

export interface ConvertedImageResult {
  file: File;
  format: ConvertedImageFormat;
}

export function replaceFileExtension(originalName: string, ext: 'webp' | 'jpg' | 'png'): string {
  const trimmed = (originalName || '').trim();
  if (!trimmed) return `product-image.${ext}`;
  const lastDot = trimmed.lastIndexOf('.');
  const base = lastDot > 0 ? trimmed.slice(0, lastDot) : trimmed;
  const cleanBase = base.trim() || 'product-image';
  return `${cleanBase}.${ext}`;
}

export function toWebpFilename(originalName: string): string {
  return replaceFileExtension(originalName, 'webp');
}

export function isWebpImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  const mime = (file.type || '').toLowerCase().trim();
  const name = (file.name || '').toLowerCase().trim();
  return mime === 'image/webp' || name.endsWith('.webp');
}

function isPotentiallyTransparentFile(file: Pick<File, 'name' | 'type'>): boolean {
  const mime = (file.type || '').toLowerCase().trim();
  const name = (file.name || '').toLowerCase().trim();
  return mime === 'image/png' || mime === 'image/webp' || name.endsWith('.png') || name.endsWith('.webp');
}

function detectFormatFromFile(file: Pick<File, 'name' | 'type'>): ConvertedImageFormat {
  const mime = (file.type || '').toLowerCase().trim();
  const name = (file.name || '').toLowerCase().trim();
  if (mime === 'image/webp' || name.endsWith('.webp')) return 'webp';
  if (mime === 'image/png' || name.endsWith('.png')) return 'png';
  return 'jpeg';
}

interface DecodedImageSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

function loadViaFileReaderImage(file: File): Promise<DecodedImageSource> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => {
      reject(new Error(`Unable to read image "${file.name || 'selected file'}".`));
    };
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        reject(new Error(`Unable to read image "${file.name || 'selected file'}".`));
        return;
      }
      const img = new Image();
      img.onload = () => {
        resolve({
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          cleanup: () => {}
        });
      };
      img.onerror = () => {
        reject(
          new Error(
            `Unable to decode image "${file.name || 'selected file'}". Please select a valid JPG, PNG, or WebP image.`
          )
        );
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

async function decodeImageFile(file: File): Promise<DecodedImageSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => {
            try {
              bitmap.close();
            } catch {
              // Ignore close errors
            }
          }
        };
      }
      bitmap.close();
    } catch {
      // Fall back to FileReader + HTMLImageElement (e.g., older Safari or non-standard image)
    }
  }
  return loadViaFileReaderImage(file);
}

function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== 'function') {
      resolve(null);
      return;
    }
    try {
      canvas.toBlob(
        (blob) => {
          resolve(blob);
        },
        mimeType,
        quality
      );
    } catch {
      resolve(null);
    }
  });
}

export function dataUrlToBlob(dataUrl: string, expectedMime: string): Blob | null {
  try {
    const prefix = `data:${expectedMime}`;
    if (!dataUrl || !dataUrl.toLowerCase().startsWith(prefix.toLowerCase())) {
      return null;
    }
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return null;
    const base64 = dataUrl.slice(commaIdx + 1);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: expectedMime });
  } catch {
    return null;
  }
}

async function encodeCanvasWithDataUrlRetry(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number
): Promise<Blob | null> {
  const blob = await canvasToBlobAsync(canvas, mimeType, quality);
  if (blob && blob.size > 0 && blob.type.toLowerCase() === mimeType.toLowerCase()) {
    return blob;
  }

  // Fallback for Safari/macOS builds where canvas.toBlob returns null or drops image/webp
  try {
    if (typeof canvas.toDataURL === 'function') {
      const dataUrl = canvas.toDataURL(mimeType, quality);
      const fromDataUrl = dataUrlToBlob(dataUrl, mimeType);
      if (fromDataUrl && fromDataUrl.size > 0) {
        return fromDataUrl;
      }
    }
  } catch {
    // Ignore dataURL failures
  }

  return null;
}

function canvasHasTransparency(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  try {
    const imageData = ctx.getImageData(0, 0, width, height).data;
    // Sample every pixel alpha channel; exits immediately on first translucent pixel
    for (let i = 3; i < imageData.length; i += 4) {
      if (imageData[i] < 250) {
        return true;
      }
    }
    return false;
  } catch {
    // If pixel read is blocked, assume PNG may have transparency
    return true;
  }
}

/**
 * Resizes (max 1600px) and converts an uploaded image File to WebP across modern browsers,
 * with Safari toDataURL retry and seamless JPEG/PNG optimization fallback when WebP encoding
 * is genuinely unavailable in the browser engine.
 */
export async function convertImageFileToWebp(
  file: File,
  maxDimension: number = 1600,
  quality: number = 0.85
): Promise<ConvertedImageResult> {
  const safeMaxDim = Number.isFinite(maxDimension) && maxDimension > 0 ? Math.round(maxDimension) : 1600;
  const safeQuality = Number.isFinite(quality) ? Math.min(1, Math.max(0.1, quality)) : 0.85;

  // Non-browser environment guard
  if (typeof document === 'undefined') {
    return {
      file,
      format: detectFormatFromFile(file)
    };
  }

  const decoded = await decodeImageFile(file);
  try {
    const { source, width: originalWidth, height: originalHeight } = decoded;
    if (!originalWidth || !originalHeight) {
      throw new Error('Selected image has invalid dimensions.');
    }

    const alreadyWebp = isWebpImageFile(file);
    const needsResize = originalWidth > safeMaxDim || originalHeight > safeMaxDim;

    // Pass through already-WebP files untouched when already within maxDimension
    if (alreadyWebp && !needsResize) {
      const normalizedFile =
        file.name.toLowerCase().endsWith('.webp') && file.type.toLowerCase() === 'image/webp'
          ? file
          : new File([file], toWebpFilename(file.name), {
              type: 'image/webp',
              lastModified: file.lastModified || Date.now()
            });
      return {
        file: normalizedFile,
        format: 'webp'
      };
    }

    // Proportionally downscale oversized images without upscaling smaller ones
    let outputWidth = originalWidth;
    let outputHeight = originalHeight;
    if (needsResize) {
      const scale = Math.min(safeMaxDim / originalWidth, safeMaxDim / originalHeight);
      outputWidth = Math.max(1, Math.round(originalWidth * scale));
      outputHeight = Math.max(1, Math.round(originalHeight * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = outputWidth;
    canvas.height = outputHeight;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
      return {
        file,
        format: detectFormatFromFile(file)
      };
    }

    ctx.clearRect(0, 0, outputWidth, outputHeight);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, outputWidth, outputHeight);

    // 1. Attempt WebP encoding (toBlob first, then toDataURL retry for Safari/macOS)
    const webpBlob = await encodeCanvasWithDataUrlRetry(canvas, 'image/webp', safeQuality);
    if (webpBlob) {
      return {
        file: new File([webpBlob], replaceFileExtension(file.name, 'webp'), {
          type: 'image/webp',
          lastModified: Date.now()
        }),
        format: 'webp'
      };
    }

    // 2. Engine genuinely cannot encode WebP -> optimize & resize as PNG (if transparent) or JPEG (0.85)
    const hasAlpha = isPotentiallyTransparentFile(file) && canvasHasTransparency(ctx, outputWidth, outputHeight);

    if (hasAlpha) {
      const pngBlob = await encodeCanvasWithDataUrlRetry(canvas, 'image/png');
      if (pngBlob) {
        return {
          file: new File([pngBlob], replaceFileExtension(file.name, 'png'), {
            type: 'image/png',
            lastModified: Date.now()
          }),
          format: 'png'
        };
      }
    } else {
      // Composite on crisp light surface before JPEG encoding to prevent black transparency artifacts
      const jpegCanvas = document.createElement('canvas');
      jpegCanvas.width = outputWidth;
      jpegCanvas.height = outputHeight;
      const jpegCtx = jpegCanvas.getContext('2d', { alpha: false });
      if (jpegCtx) {
        jpegCtx.fillStyle = '#FFFFFF';
        jpegCtx.fillRect(0, 0, outputWidth, outputHeight);
        jpegCtx.imageSmoothingEnabled = true;
        jpegCtx.imageSmoothingQuality = 'high';
        jpegCtx.drawImage(canvas, 0, 0);
        const jpegBlob = await encodeCanvasWithDataUrlRetry(jpegCanvas, 'image/jpeg', safeQuality);
        if (jpegBlob) {
          return {
            file: new File([jpegBlob], replaceFileExtension(file.name, 'jpg'), {
              type: 'image/jpeg',
              lastModified: Date.now()
            }),
            format: 'jpeg'
          };
        }
      }
    }

    return {
      file,
      format: detectFormatFromFile(file)
    };
  } finally {
    decoded.cleanup();
  }
}
