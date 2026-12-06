/**
 * Zero-Dependency Server-Side PPTX Archive & Slide XML Parser
 *
 * Reads OpenXML .pptx ZIP archives using Node's built-in zlib module (no native binaries
 * or extra npm dependencies — 100% compatible with Hostinger shared hosting).
 *
 * Extracts ppt/slides/slide*.xml in numerical order into structured KnowledgeBaseSlide
 * items ({ title, subtitle, points }) for inline interactive presentation viewing.
 */

import zlib from 'zlib';
import { KnowledgeBaseSlide } from '../types/index.ts';

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CEN_SIGNATURE = 0x02014b50;
const ZIP_LOC_SIGNATURE = 0x04034b50;

interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function findEndOfCentralDirectory(buf: Buffer): number {
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) {
      return i;
    }
  }
  return -1;
}

function listZipEntries(buf: Buffer): ZipEntry[] {
  if (!buf || buf.length < 22) return [];
  const eocdOffset = findEndOfCentralDirectory(buf);
  if (eocdOffset < 0) return [];

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  if (centralDirOffset >= buf.length || centralDirOffset + centralDirSize > buf.length) {
    return [];
  }

  const entries: ZipEntry[] = [];
  let cursor = centralDirOffset;

  for (let idx = 0; idx < totalEntries && cursor + 46 <= buf.length; idx++) {
    if (buf.readUInt32LE(cursor) !== ZIP_CEN_SIGNATURE) break;
    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const fileNameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > buf.length) break;

    const name = buf.toString('utf8', nameStart, nameEnd);
    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset
    });

    cursor = nameEnd + extraLen + commentLen;
  }

  return entries;
}

function extractZipEntryBuffer(buf: Buffer, entry: ZipEntry): Buffer | null {
  const offset = entry.localHeaderOffset;
  if (offset < 0 || offset + 30 > buf.length) return null;
  if (buf.readUInt32LE(offset) !== ZIP_LOC_SIGNATURE) return null;

  const fileNameLen = buf.readUInt16LE(offset + 26);
  const extraLen = buf.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + fileNameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart > buf.length || dataEnd > buf.length) return null;

  const compressedSlice = buf.subarray(dataStart, dataEnd);
  if (entry.compressionMethod === 0) {
    return Buffer.from(compressedSlice);
  }
  if (entry.compressionMethod === 8) {
    try {
      return zlib.inflateRawSync(compressedSlice);
    } catch {
      return null;
    }
  }
  return null;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function normalizeWhitespace(text: string): string {
  return text.replace(/[\u00A0\s]+/g, ' ').trim();
}

function extractParagraphsFromXml(xmlFragment: string): string[] {
  const paragraphs: string[] = [];
  const pRegex = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi;
  let pMatch: RegExpExecArray | null;

  while ((pMatch = pRegex.exec(xmlFragment)) !== null) {
    const pContent = pMatch[1];
    const tokenRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>|<a:tab\b[^>]*\/>/gi;
    let tokMatch: RegExpExecArray | null;
    const parts: string[] = [];

    while ((tokMatch = tokenRegex.exec(pContent)) !== null) {
      if (tokMatch[1] !== undefined) {
        parts.push(decodeXmlEntities(tokMatch[1]));
      } else {
        parts.push(' ');
      }
    }

    const line = normalizeWhitespace(parts.join(''));
    if (line) {
      paragraphs.push(line);
    }
  }

  return paragraphs;
}

function parseSingleSlideXml(xml: string, slideNumber: number, fallbackDeckTitle: string): KnowledgeBaseSlide {
  let titleText = '';
  let subtitleText = '';
  const bodyPoints: string[] = [];
  const fallbackParagraphs: string[] = [];

  // 1. Parse text shapes (<p:sp>...</p:sp>) in document order
  const spRegex = /<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/gi;
  let spMatch: RegExpExecArray | null;

  while ((spMatch = spRegex.exec(xml)) !== null) {
    const spXml = spMatch[1];
    const phMatch = spXml.match(/<p:ph\b([^>]*)\/?>/i);
    const phTypeMatch = phMatch?.[1]?.match(/\btype="([^"]+)"/i);
    const phType = (phTypeMatch?.[1] || '').toLowerCase();

    // Skip slide number, footer, and date chrome placeholders
    if (phType === 'sldnum' || phType === 'ftr' || phType === 'dt') {
      continue;
    }

    const paragraphs = extractParagraphsFromXml(spXml);
    if (paragraphs.length === 0) continue;

    if (phType === 'title' || phType === 'ctrtitle') {
      if (!titleText) {
        titleText = paragraphs.join(' — ');
      } else {
        bodyPoints.push(...paragraphs);
      }
    } else if (phType === 'subtitle') {
      if (!subtitleText) {
        subtitleText = paragraphs.join(' · ');
      } else {
        bodyPoints.push(...paragraphs);
      }
    } else if (phType === 'body' || phType === 'obj') {
      bodyPoints.push(...paragraphs);
    } else {
      // Custom textbox without explicit placeholder type
      fallbackParagraphs.push(...paragraphs);
    }
  }

  // 2. Also capture table rows (<a:tr>...</a:tr>) inside graphicFrames (e.g. specs/comparison tables)
  const trRegex = /<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRegex.exec(xml)) !== null) {
    const rowXml = trMatch[1];
    const cellRegex = /<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/gi;
    const cellValues: string[] = [];
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowXml)) !== null) {
      const cellText = extractParagraphsFromXml(cellMatch[1]).join(' ');
      if (cellText) cellValues.push(cellText);
    }
    if (cellValues.length > 0) {
      bodyPoints.push(cellValues.join(' · '));
    }
  }

  // 3. Reconcile custom textboxes when explicit PowerPoint placeholders weren't used
  if (!titleText && fallbackParagraphs.length > 0) {
    titleText = fallbackParagraphs.shift()!;
  }
  if (!subtitleText && fallbackParagraphs.length >= 2 && bodyPoints.length === 0 && fallbackParagraphs[0].length <= 140) {
    subtitleText = fallbackParagraphs.shift()!;
  }
  if (fallbackParagraphs.length > 0) {
    bodyPoints.push(...fallbackParagraphs);
  }

  // 4. Fallback: if shape regex didn't match (e.g., SmartArt or grouped shapes), extract all paragraphs
  if (!titleText && bodyPoints.length === 0) {
    const allParagraphs = extractParagraphsFromXml(xml);
    if (allParagraphs.length > 0) {
      titleText = allParagraphs[0];
      bodyPoints.push(...allParagraphs.slice(1));
    }
  }

  // Deduplicate bullet points and strip duplicates matching title/subtitle
  const seen = new Set<string>();
  if (titleText) seen.add(titleText.toLowerCase());
  if (subtitleText) seen.add(subtitleText.toLowerCase());

  const cleanPoints: string[] = [];
  for (const pt of bodyPoints) {
    const trimmed = pt.replace(/^[•▪▸\-–—]\s*/, '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleanPoints.push(trimmed);
  }

  return {
    title: titleText || `${fallbackDeckTitle || 'Atelier Presentation'} — Slide ${slideNumber}`,
    ...(subtitleText ? { subtitle: subtitleText } : {}),
    points: cleanPoints
  };
}

/**
 * Extracts ordered interactive KnowledgeBaseSlide objects from a .pptx Buffer.
 * Returns an empty array if the buffer is not a valid .pptx archive or has no slide XML files.
 */
export function extractSlidesFromPptxBuffer(
  pptxBuffer: Buffer,
  fallbackDeckTitle: string = 'Atelier Presentation'
): KnowledgeBaseSlide[] {
  try {
    const entries = listZipEntries(pptxBuffer);
    if (entries.length === 0) return [];

    const slideEntries = entries
      .map((entry) => {
        const match = entry.name.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
        if (!match) return null;
        return { entry, slideNumber: parseInt(match[1], 10) };
      })
      .filter((item): item is { entry: ZipEntry; slideNumber: number } => item !== null)
      .sort((a, b) => a.slideNumber - b.slideNumber);

    if (slideEntries.length === 0) return [];

    const slides: KnowledgeBaseSlide[] = [];
    for (const { entry, slideNumber } of slideEntries) {
      const xmlBuf = extractZipEntryBuffer(pptxBuffer, entry);
      if (!xmlBuf || xmlBuf.length === 0) continue;
      const xml = xmlBuf.toString('utf8');
      slides.push(parseSingleSlideXml(xml, slideNumber, fallbackDeckTitle));
    }

    return slides;
  } catch {
    return [];
  }
}
