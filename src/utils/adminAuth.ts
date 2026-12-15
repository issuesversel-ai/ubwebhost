import { initializeApp, getApps, FirebaseApp } from 'firebase/app';
import {
  getAuth,
  Auth,
  User,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from 'firebase/auth';

// Public Firebase Web App Config for the Admin RTDB project (ub999-admin)
export const ADMIN_FIREBASE_CONFIG = {
  apiKey:
    import.meta.env?.VITE_ADMIN_FIREBASE_API_KEY ||
    'AIzaSyCH9uiuk7yfR8xmWm6qqAbkkdclNWlypIM',
  authDomain:
    import.meta.env?.VITE_ADMIN_FIREBASE_AUTH_DOMAIN ||
    'ub999-admin.firebaseapp.com',
  databaseURL:
    import.meta.env?.VITE_ADMIN_FIREBASE_DATABASE_URL ||
    'https://ub999-admin-default-rtdb.firebaseio.com',
  projectId:
    import.meta.env?.VITE_ADMIN_FIREBASE_PROJECT_ID || 'ub999-admin',
  storageBucket: 'ub999-admin.firebasestorage.app',
  messagingSenderId: '586760484962',
  appId:
    import.meta.env?.VITE_ADMIN_FIREBASE_APP_ID ||
    '1:586760484962:web:17adf34fb9d077d271f93b'
};

// Only this Firebase Auth UID is authorized to access Admin Panel & write protected RTDB settings
export const ADMIN_ALLOWED_UID = 'j6YIgKjpgrSQmpNexCtZW9S8CJq2';

export function isAdminAuthConfigured(): boolean {
  return Boolean(
    ADMIN_FIREBASE_CONFIG.apiKey &&
      ADMIN_FIREBASE_CONFIG.apiKey.trim().length > 10 &&
      ADMIN_FIREBASE_CONFIG.authDomain &&
      ADMIN_FIREBASE_CONFIG.authDomain.trim().length > 5
  );
}

let cachedAdminApp: FirebaseApp | null = null;
let cachedAdminAuth: Auth | null = null;

function getAdminAuthInstance(): Auth | null {
  if (!isAdminAuthConfigured()) return null;
  if (cachedAdminAuth) return cachedAdminAuth;

  const existing = getApps().find((a) => a.name === 'ub999-admin-auth');
  cachedAdminApp = existing || initializeApp(ADMIN_FIREBASE_CONFIG, 'ub999-admin-auth');
  cachedAdminAuth = getAuth(cachedAdminApp);
  return cachedAdminAuth;
}

function clearLegacyAdminSessions(): void {
  try {
    sessionStorage.removeItem('ub999_admin_auth');
    sessionStorage.removeItem('ub999_adm_sess_v3');
  } catch {}
}

export async function getAdminIdToken(forceRefresh = false): Promise<string | null> {
  try {
    const auth = getAdminAuthInstance();
    if (!auth) return null;
    await auth.authStateReady();
    if (!auth.currentUser || auth.currentUser.uid !== ADMIN_ALLOWED_UID) {
      return null;
    }
    return await auth.currentUser.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function signInAdminWithEmailPassword(
  email: string,
  password: string
): Promise<User> {
  const auth = getAdminAuthInstance();
  if (!auth) {
    throw new Error('auth/not-configured');
  }
  const cleanEmail = email.trim();
  const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
  if (cred.user.uid !== ADMIN_ALLOWED_UID) {
    await signOut(auth).catch(() => {});
    throw new Error('auth/unauthorized-admin');
  }
  clearLegacyAdminSessions();
  return cred.user;
}

export function subscribeToAdminAuth(
  callback: (isAuthed: boolean, userEmail: string | null) => void
): () => void {
  clearLegacyAdminSessions();
  const auth = getAdminAuthInstance();
  if (!auth) {
    callback(false, null);
    return () => {};
  }

  return onAuthStateChanged(auth, (user) => {
    if (user && user.uid === ADMIN_ALLOWED_UID) {
      callback(true, user.email || null);
    } else {
      if (user) {
        signOut(auth).catch(() => {});
      }
      callback(false, null);
    }
  });
}

export async function signOutAdmin(): Promise<void> {
  clearLegacyAdminSessions();
  try {
    const auth = getAdminAuthInstance();
    if (auth) {
      await signOut(auth);
    }
  } catch {}
}
