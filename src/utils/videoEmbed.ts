/**
 * Safe video URL resolver supporting direct uploaded media (MP4/WEBM)
 * as well as YouTube (watch, youtu.be, shorts, live, embed) and Vimeo links.
 * Strictly allowlists hostnames and video IDs so untrusted schemes cannot enter iframe src.
 */

export interface ResolvedVideoSource {
  kind: 'youtube' | 'vimeo' | 'direct' | 'invalid';
  src: string;
  videoId?: string;
}

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com'
]);

const VIMEO_HOSTS = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID_RE = /^\d{5,15}$/;

function parseStartSeconds(raw?: string | null): number | null {
  if (!raw) return null;
  const clean = raw.trim().toLowerCase();
  if (/^\d+$/.test(clean)) {
    const secs = parseInt(clean, 10);
    return secs > 0 ? secs : null;
  }
  const hms = clean.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (hms) {
    const total =
      (hms[1] ? parseInt(hms[1], 10) * 3600 : 0) +
      (hms[2] ? parseInt(hms[2], 10) * 60 : 0) +
      (hms[3] ? parseInt(hms[3], 10) : 0);
    return total > 0 ? total : null;
  }
  return null;
}

export function extractYouTubeVideoId(rawUrl?: string): { videoId: string; startSeconds: number | null } | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    const withScheme = /^(https?:)?\/\//i.test(trimmed)
      ? trimmed.startsWith('//')
        ? `https:${trimmed}`
        : trimmed
      : /^(?:www\.|m\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(trimmed)
      ? `https://${trimmed}`
      : trimmed;
    parsed = new URL(withScheme);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  let candidateId = '';

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    candidateId = segments[0] || '';
  } else if (segments[0] === 'watch' || parsed.searchParams.has('v')) {
    candidateId = parsed.searchParams.get('v') || '';
  } else if (
    segments.length >= 2 &&
    ['embed', 'shorts', 'live', 'v'].includes(segments[0].toLowerCase())
  ) {
    candidateId = segments[1] || '';
  }

  if (!YOUTUBE_ID_RE.test(candidateId)) {
    return null;
  }

  const startSeconds = parseStartSeconds(parsed.searchParams.get('t') || parsed.searchParams.get('start'));
  return { videoId: candidateId, startSeconds };
}

export function resolveVideoEmbed(
  rawUrl?: string,
  options?: { autoplay?: boolean; muted?: boolean }
): ResolvedVideoSource {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { kind: 'invalid', src: '' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { kind: 'invalid', src: '' };
  }

  // Block unsafe URL schemes
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) {
    return { kind: 'invalid', src: '' };
  }

  const yt = extractYouTubeVideoId(trimmed);
  if (yt) {
    const params = new URLSearchParams({
      rel: '0',
      modestbranding: '1',
      playsinline: '1'
    });
    if (options?.autoplay) params.set('autoplay', '1');
    if (options?.muted) params.set('mute', '1');
    if (yt.startSeconds) params.set('start', String(yt.startSeconds));
    return {
      kind: 'youtube',
      videoId: yt.videoId,
      src: `https://www.youtube.com/embed/${yt.videoId}?${params.toString()}`
    };
  }

  // Allow relative local uploaded videos (e.g. /assets/images/..., /uploads/...)
  if (trimmed.startsWith('/')) {
    return { kind: 'direct', src: trimmed };
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { kind: 'invalid', src: '' };
    }
    const host = parsed.hostname.toLowerCase();
    if (VIMEO_HOSTS.has(host)) {
      const segments = parsed.pathname.split('/').filter(Boolean);
      const idSeg = segments[0] === 'video' ? segments[1] : segments[segments.length - 1];
      if (idSeg && VIMEO_ID_RE.test(idSeg)) {
        const params = new URLSearchParams();
        if (options?.autoplay) params.set('autoplay', '1');
        if (options?.muted) params.set('muted', '1');
        const qs = params.toString();
        return {
          kind: 'vimeo',
          videoId: idSeg,
          src: `https://player.vimeo.com/video/${idSeg}${qs ? `?${qs}` : ''}`
        };
      }
    }
    return { kind: 'direct', src: trimmed };
  } catch {
    return { kind: 'invalid', src: '' };
  }
}
