import { initializeApp, getApps, FirebaseApp } from 'firebase/app';
import { getAuth, Auth } from 'firebase/auth';

// Dedicated Firebase Web App Config for the Admin RTDB project (ub999-admin)
export const ADMIN_FIREBASE_CONFIG = {
  apiKey: import.meta.env?.VITE_ADMIN_FIREBASE_API_KEY || '',
  authDomain: import.meta.env?.VITE_ADMIN_FIREBASE_AUTH_DOMAIN || '',
  databaseURL:
    import.meta.env?.VITE_ADMIN_FIREBASE_DATABASE_URL ||
    'https://ub999-admin-default-rtdb.firebaseio.com',
  projectId: import.meta.env?.VITE_ADMIN_FIREBASE_PROJECT_ID || 'ub999-admin',
  appId: import.meta.env?.VITE_ADMIN_FIREBASE_APP_ID || ''
};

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

export async function getAdminIdToken(): Promise<string | null> {
  try {
    const auth = getAdminAuthInstance();
    if (!auth || !auth.currentUser) return null;
    return await auth.currentUser.getIdToken();
  } catch {
    return null;
  }
}

// =========================================================================
// HIDDEN ADMIN PASSKEY VERIFICATION (Salted SHA-256 — plain password is NEVER stored in code)
// =========================================================================

const PASS_SALT = 'ub999_sec_gate_v3:';
const PASS_DIGEST = 'ee7efa6af64371e93b935669d8b3e4a61abe63e73cb229d2299435341bdb2d78';
const SESSION_KEY = 'ub999_adm_sess_v3';

function sha256Fallback(ascii: string): string {
  const bytes = new TextEncoder().encode(ascii);
  const words: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    words[i >> 2] |= bytes[i] << (24 - (i % 4) * 8);
  }
  const bitLen = bytes.length * 8;
  words[bitLen >> 5] |= 0x80 << (24 - (bitLen % 32));
  words[(((bitLen + 64) >> 9) << 4) + 15] = bitLen;

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));
  const W = new Array<number>(64);

  for (let i = 0; i < words.length; i += 16) {
    for (let t = 0; t < 16; t++) W[t] = words[i + t] | 0;
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(7, W[t - 15]) ^ rotr(18, W[t - 15]) ^ (W[t - 15] >>> 3);
      const s1 = rotr(17, W[t - 2]) ^ rotr(19, W[t - 2]) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + W[t]) | 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + temp1) | 0;
      d = c; c = b; b = a; a = (temp1 + temp2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return H.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

async function computeSha256(text: string): Promise<string> {
  try {
    if (typeof window !== 'undefined' && window.crypto?.subtle) {
      const data = new TextEncoder().encode(text);
      const buf = await window.crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {}
  return sha256Fallback(text);
}

export async function verifyAdminPassword(rawInput: string): Promise<boolean> {
  const candidate = rawInput.trim();
  if (!candidate) return false;
  const digest = await computeSha256(PASS_SALT + candidate);
  return digest === PASS_DIGEST;
}

export function createAdminSession(): void {
  try {
    const exp = Date.now() + 12 * 3600 * 1000;
    const sig = sha256Fallback(`${PASS_DIGEST}:${exp}:ok`);
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ exp, sig }));
  } catch {}
}

export function hasValidAdminSession(): boolean {
  try {
    sessionStorage.removeItem('ub999_admin_auth');
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      sessionStorage.removeItem(SESSION_KEY);
      return false;
    }
    const expectedSig = sha256Fallback(`${PASS_DIGEST}:${parsed.exp}:ok`);
    return parsed.sig === expectedSig;
  } catch {
    return false;
  }
}

export function clearAdminSession(): void {
  try {
    sessionStorage.removeItem('ub999_admin_auth');
    sessionStorage.removeItem(SESSION_KEY);
  } catch {}
}
