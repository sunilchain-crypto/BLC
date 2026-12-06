const rawEnvSiteKey = (import.meta as any).env?.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY;
export const RECAPTCHA_ENTERPRISE_SITE_KEY =
  (typeof rawEnvSiteKey === 'string' && rawEnvSiteKey.trim()
    ? rawEnvSiteKey.trim()
    : '') || '6Le3mCcuAAAAAJCQBRIMvqTGd4RadX5JvnNubovL';

export const RECAPTCHA_ENTERPRISE_SCRIPT_ID = 'bvl-recaptcha-enterprise-script';
export const RECAPTCHA_ENTERPRISE_SCRIPT_URL = `https://www.google.com/recaptcha/enterprise.js?render=${encodeURIComponent(
  RECAPTCHA_ENTERPRISE_SITE_KEY
)}`;

export function isRecaptchaEnterpriseReady(): boolean {
  return typeof window !== 'undefined' && Boolean(window.grecaptcha?.enterprise);
}

export type RecaptchaAction =
  | 'LOGIN'
  | 'SIGNUP'
  | 'PASSWORD_RESET'
  | 'GOOGLE_LOGIN'
  | 'CHECKOUT'
  | 'PROMO_VALIDATE';

interface GrecaptchaEnterprise {
  ready: (callback: () => void) => void;
  execute: (siteKey: string, options: { action: string }) => Promise<string>;
}

declare global {
  interface Window {
    grecaptcha?: {
      enterprise?: GrecaptchaEnterprise;
    };
  }
}

let recaptchaScriptPromise: Promise<boolean> | null = null;

/**
 * Dynamically injects Google reCAPTCHA Enterprise on demand (auth modal / checkout drawer / form focus)
 * so the public landing page pays zero render-blocking or network cost on initial load.
 */
export function loadRecaptchaEnterpriseScript(timeoutMs: number = 3500): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false);
  }

  if (window.grecaptcha?.enterprise) {
    return Promise.resolve(true);
  }

  if (recaptchaScriptPromise) {
    return recaptchaScriptPromise;
  }

  recaptchaScriptPromise = new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (!ok) {
        recaptchaScriptPromise = null;
      }
      resolve(ok);
    };

    const timer = window.setTimeout(() => {
      finish(Boolean(window.grecaptcha?.enterprise));
    }, timeoutMs);

    const existing =
      document.getElementById(RECAPTCHA_ENTERPRISE_SCRIPT_ID) ||
      document.querySelector<HTMLScriptElement>('script[src*="recaptcha/enterprise.js"]');

    if (existing) {
      if (window.grecaptcha?.enterprise) {
        finish(true);
        return;
      }
      existing.addEventListener('load', () => finish(Boolean(window.grecaptcha?.enterprise)), { once: true });
      existing.addEventListener('error', () => finish(false), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.id = RECAPTCHA_ENTERPRISE_SCRIPT_ID;
    script.src = RECAPTCHA_ENTERPRISE_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => finish(Boolean(window.grecaptcha?.enterprise));
    script.onerror = () => finish(false);
    document.head.appendChild(script);
  });

  return recaptchaScriptPromise;
}

export async function executeRecaptchaEnterprise(
  action: RecaptchaAction,
  timeoutMs: number = 2500
): Promise<string | null> {
  if (typeof window === 'undefined') {
    return null;
  }

  if (!window.grecaptcha?.enterprise) {
    await loadRecaptchaEnterpriseScript(timeoutMs);
  }

  const enterprise = window.grecaptcha?.enterprise;
  if (!enterprise) {
    return null;
  }

  return new Promise<string | null>((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    try {
      enterprise.ready(async () => {
        try {
          const token = await enterprise.execute(RECAPTCHA_ENTERPRISE_SITE_KEY, { action });
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve(token || null);
          }
        } catch {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve(null);
          }
        }
      });
    } catch {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      }
    }
  });
}
