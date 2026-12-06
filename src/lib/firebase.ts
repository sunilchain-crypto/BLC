/**
 * Client-Side Google Firebase Authentication SDK Initialization
 * Supports Google Sign-In, Firebase Email/Password Registration & Sign-In,
 * Password Reset Emails, Sign-In Method inspection, and integrated
 * Google reCAPTCHA Enterprise verification before /api/auth/firebase exchange.
 */

import { initializeApp, getApps, getApp } from '@firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, AppCheck } from '@firebase/app-check';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
  fetchSignInMethodsForEmail,
  signOut,
  onAuthStateChanged,
  onIdTokenChanged,
  User
} from '@firebase/auth';
import defaultFirebaseConfig from '../../firebase-applet-config.json';
import {
  RECAPTCHA_ENTERPRISE_SITE_KEY,
  RecaptchaAction,
  executeRecaptchaEnterprise,
  loadRecaptchaEnterpriseScript,
  isRecaptchaEnterpriseReady
} from './recaptcha.ts';

const viteEnv = (import.meta as any).env || {};
const firebaseConfig = {
  ...defaultFirebaseConfig,
  ...(viteEnv.VITE_FIREBASE_API_KEY ? { apiKey: String(viteEnv.VITE_FIREBASE_API_KEY).trim() } : {}),
  ...(viteEnv.VITE_FIREBASE_AUTH_DOMAIN ? { authDomain: String(viteEnv.VITE_FIREBASE_AUTH_DOMAIN).trim() } : {}),
  ...(viteEnv.VITE_FIREBASE_PROJECT_ID ? { projectId: String(viteEnv.VITE_FIREBASE_PROJECT_ID).trim() } : {}),
  ...(viteEnv.VITE_FIREBASE_APP_ID ? { appId: String(viteEnv.VITE_FIREBASE_APP_ID).trim() } : {}),
  ...(viteEnv.VITE_FIREBASE_MESSAGING_SENDER_ID
    ? { messagingSenderId: String(viteEnv.VITE_FIREBASE_MESSAGING_SENDER_ID).trim() }
    : {})
};

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

// Initialize Firebase App Check & ensure Google reCAPTCHA Enterprise script is active in browser
export let appCheck: AppCheck | null = null;
if (typeof window !== 'undefined') {
  loadRecaptchaEnterpriseScript().catch(() => {});
  try {
    appCheck = initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_ENTERPRISE_SITE_KEY),
      isTokenAutoRefreshEnabled: true
    });
  } catch (err) {
    console.warn('[Firebase AppCheck] Initialization skipped or already active:', err);
  }
}

export const auth = getAuth(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account'
});

/**
 * Triggers Google reCAPTCHA Enterprise verification using VITE_RECAPTCHA_ENTERPRISE_SITE_KEY
 * before protected Firebase authentication & token exchange calls.
 */
export async function triggerRecaptchaEnterprise(
  action: RecaptchaAction = 'LOGIN'
): Promise<string | null> {
  return executeRecaptchaEnterprise(action);
}

/**
 * Wrapper around POST /api/auth/firebase that executes the Google reCAPTCHA Enterprise
 * verification flow (with site key from .env) before exchanging the Firebase ID token.
 */
export async function exchangeFirebaseTokenWithRecaptcha(params: {
  idToken: string;
  recaptchaAction: 'LOGIN' | 'SIGNUP' | 'GOOGLE_LOGIN';
  extraPayload?: Record<string, any>;
}): Promise<{ ok: boolean; status: number; data: any; recaptchaToken: string | null }> {
  const recaptchaToken = await triggerRecaptchaEnterprise(params.recaptchaAction);
  const res = await fetch('/api/auth/firebase', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(params.extraPayload || {}),
      idToken: params.idToken,
      recaptchaToken,
      recaptchaAction: params.recaptchaAction
    })
  });
  const data = await res.json().catch(() => ({}));
  return {
    ok: res.ok,
    status: res.status,
    data,
    recaptchaToken
  };
}

export async function signInWithGoogle(): Promise<{ user: User; idToken: string }> {
  loadRecaptchaEnterpriseScript().catch(() => {});
  const result = await signInWithPopup(auth, googleProvider);
  const idToken = await result.user.getIdToken();
  return { user: result.user, idToken };
}

export async function registerWithFirebaseEmail(
  email: string,
  password: string,
  displayName: string
): Promise<{ user: User; idToken: string }> {
  loadRecaptchaEnterpriseScript().catch(() => {});
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim() }).catch(() => {});
  }
  const idToken = await cred.user.getIdToken(true);
  return { user: cred.user, idToken };
}

export async function signInWithFirebaseEmail(
  email: string,
  password: string
): Promise<{ user: User; idToken: string }> {
  loadRecaptchaEnterpriseScript().catch(() => {});
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  const idToken = await cred.user.getIdToken();
  return { user: cred.user, idToken };
}

export async function requestFirebasePasswordReset(email: string): Promise<void> {
  await triggerRecaptchaEnterprise('PASSWORD_RESET');
  await sendPasswordResetEmail(auth, email.trim());
}

export async function getFirebaseSignInMethods(email: string): Promise<string[]> {
  try {
    return await fetchSignInMethodsForEmail(auth, email.trim());
  } catch {
    return [];
  }
}

export async function signOutFirebase(): Promise<void> {
  if (auth.currentUser) {
    await signOut(auth);
  }
}

export {
  onAuthStateChanged,
  onIdTokenChanged,
  isRecaptchaEnterpriseReady,
  RECAPTCHA_ENTERPRISE_SITE_KEY
};
export type { User as FirebaseAuthUser };
