import { db } from './firebase';
import {
  doc,
  setDoc,
  updateDoc,
  collection,
  query,
  orderBy,
  limit,
  onSnapshot,
  getDoc,
  getDocs,
  disableNetwork
} from 'firebase/firestore';

import { getAdminIdToken } from './adminAuth';

export let isFirestoreQuotaExhausted = true;

// Dedicated Firebase Realtime Database for Admin Panel & Website System Connection
export const ADMIN_RTDB_BASE_URL = 'https://ub999-admin-default-rtdb.firebaseio.com';

let settingsMutationEpoch = 0;

export interface PollOptions {
  intervalMs?: number;
}

const isTabVisible = () =>
  typeof document === 'undefined' || document.visibilityState !== 'hidden';

let lastSettingsFetchAt = 0;
let inFlightSettingsFetch: Promise<void> | null = null;
let lastDepositsFetchAt = 0;
let inFlightDepositsFetch: Promise<void> | null = null;
let lastWithdrawalsFetchAt = 0;
let inFlightWithdrawalsFetch: Promise<void> | null = null;

async function withAdminAuthUrl(url: string, forceRefresh = false): Promise<string> {
  const token = await getAdminIdToken(forceRefresh);
  if (!token) return url;
  return `${url}${url.includes('?') ? '&' : '?'}auth=${encodeURIComponent(token)}`;
}

// Immediately disable Firestore network to prevent overloaded retries and backoff delay errors
try {
  disableNetwork(db).catch(() => {});
} catch {}

export const setQuotaExhausted = () => {
  isFirestoreQuotaExhausted = true;
  try {
    disableNetwork(db).catch(() => {});
  } catch {}
};

// Helper to disable network if explicitly needed
const disableFirebaseNetwork = () => {
  try {
    disableNetwork(db).catch(() => {});
  } catch {}
};

// Fire and forget
const firestoreWrite = async (op: () => Promise<void>) => {
  if (isFirestoreQuotaExhausted) return;
  try {
    await op();
  } catch (err) {
    handleFirestoreError(err);
  }
};

export function handleFirestoreError(err: any, unsubFn?: () => void) {
  const errMsg = err instanceof Error ? err.message : String(err);
  if (errMsg.includes('Quota') || errMsg.includes('resource-exhausted') || errMsg.includes('quota')) {
    setQuotaExhausted();
    if (unsubFn) {
      try {
        unsubFn();
      } catch {}
    }
    return;
  }
  console.warn('Firestore notice:', err);
}


export interface UserRecord {
  id: string;
  phone: string;
  username: string;
  balance: number;
  status: 'active' | 'banned';
  createdAt: string;
  lastLogin: string;
  referredBy?: string;
}

export interface DepositRecord {
  id: string;
  userId: string;
  phone: string;
  method: 'bkash' | 'nagad' | 'rocket';
  amount: number;
  trxId: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
}

export interface WithdrawRecord {
  id: string;
  userId: string;
  phone: string;
  method: 'bkash' | 'nagad' | 'rocket';
  amount: number;
  accountNumber: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
}

export interface SystemSettings {
  bkashNumber: string;
  nagadNumber: string;
  rocketNumber?: string;
  bkashNumbers?: string[];
  nagadNumbers?: string[];
  activeBkashIndex?: number;
  activeNagadIndex?: number;
  marqueeNotice?: string;
  winRate?: number;
  aviatorNextTarget?: number;
  aviatorRigMode?: 'auto' | 'high' | 'crash_early' | 'exact';
  updatedAt?: number;
}

export interface LiveSignalData {
  isEnabled: boolean;
  nextCrashMultiplier: number;
  currentRoundId: string;
  updatedAt: string;
  aviator?: {
    multiplier: number;
    accuracy?: number;
    period?: string;
    updatedAt?: string;
    isCustom?: boolean;
  };
}

const DEFAULT_SETTINGS: SystemSettings = {
  bkashNumber: '',
  nagadNumber: '',
  rocketNumber: '',
  bkashNumbers: Array(10).fill(''),
  nagadNumbers: Array(10).fill(''),
  activeBkashIndex: 0,
  activeNagadIndex: 0,
  marqueeNotice: '🎉 UB999 অফিশিয়াল প্ল্যাটফর্মে স্বাগতম! প্রথম ডিপোজিটে ১০০% ওয়েলকাম বোনাস!',
  winRate: 65,
  aviatorNextTarget: 2.85,
  aviatorRigMode: 'auto',
  updatedAt: 0
};

const DEFAULT_SIGNALS: LiveSignalData = {
  isEnabled: true,
  nextCrashMultiplier: 2.85,
  currentRoundId: '#948251',
  updatedAt: new Date().toLocaleTimeString('bn-BD')
};

export const INITIAL_SEED_DEPOSITS: DepositRecord[] = [];

export const INITIAL_SEED_WITHDRAWALS: WithdrawRecord[] = [];

export const INITIAL_SEED_USERS: UserRecord[] = [
  {
    id: '01711223344',
    phone: '01711223344',
    username: 'ub_0171122',
    balance: 1450,
    status: 'active',
    createdAt: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
    lastLogin: new Date().toISOString()
  },
  {
    id: '01955667788',
    phone: '01955667788',
    username: 'ub_0195566',
    balance: 3200,
    status: 'active',
    createdAt: new Date(Date.now() - 48 * 3600 * 1000).toISOString(),
    lastLogin: new Date().toISOString()
  },
  {
    id: '01799887766',
    phone: '01799887766',
    username: 'ub_0179988',
    balance: 580,
    status: 'active',
    createdAt: new Date(Date.now() - 72 * 3600 * 1000).toISOString(),
    lastLogin: new Date().toISOString()
  }
];

// Helper to detect dummy placeholder numbers
export const isDummyNumber = (str?: string) => {
  if (!str) return true;
  const clean = str.replace(/[^0-9]/g, '');
  if (!clean || clean.length < 5) return true;
  return clean === '01700000000' || clean === '01800000000' || clean === '01900000000' || clean === '01700006560';
};

// Helper to get local settings safely (never resurrects old/hardcoded numbers when empty)
export function getLocalSettings(): SystemSettings {
  try {
    const raw = localStorage.getItem('ub999_system_settings');
    if (raw) {
      const parsed = JSON.parse(raw);
      const bkList = Array(10).fill('');
      if (Array.isArray(parsed.bkashNumbers)) {
        for (let i = 0; i < 10; i++) {
          const v = parsed.bkashNumbers[i];
          bkList[i] = v && typeof v === 'string' && !isDummyNumber(v) ? v.trim() : '';
        }
      }
      const ngList = Array(10).fill('');
      if (Array.isArray(parsed.nagadNumbers)) {
        for (let i = 0; i < 10; i++) {
          const v = parsed.nagadNumbers[i];
          ngList[i] = v && typeof v === 'string' && !isDummyNumber(v) ? v.trim() : '';
        }
      }
      const bkSingle =
        parsed.bkashNumber && !isDummyNumber(parsed.bkashNumber)
          ? String(parsed.bkashNumber).trim()
          : bkList.find((n) => Boolean(n)) || '';
      const ngSingle =
        parsed.nagadNumber && !isDummyNumber(parsed.nagadNumber)
          ? String(parsed.nagadNumber).trim()
          : ngList.find((n) => Boolean(n)) || '';

      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        bkashNumber: bkSingle,
        nagadNumber: ngSingle,
        bkashNumbers: bkList,
        nagadNumbers: ngList
      };
    }

    const settings: SystemSettings = { ...DEFAULT_SETTINGS };
    const rawBkashList = localStorage.getItem('ub999_bkash_numbers');
    if (rawBkashList) {
      try {
        const arr = JSON.parse(rawBkashList);
        if (Array.isArray(arr)) {
          settings.bkashNumbers = Array.from({ length: 10 }, (_, i) =>
            arr[i] && typeof arr[i] === 'string' && !isDummyNumber(arr[i]) ? arr[i].trim() : ''
          );
          settings.bkashNumber = settings.bkashNumbers.find((n) => Boolean(n)) || '';
        }
      } catch {}
    }

    const rawNagadList = localStorage.getItem('ub999_nagad_numbers');
    if (rawNagadList) {
      try {
        const arr = JSON.parse(rawNagadList);
        if (Array.isArray(arr)) {
          settings.nagadNumbers = Array.from({ length: 10 }, (_, i) =>
            arr[i] && typeof arr[i] === 'string' && !isDummyNumber(arr[i]) ? arr[i].trim() : ''
          );
          settings.nagadNumber = settings.nagadNumbers.find((n) => Boolean(n)) || '';
        }
      } catch {}
    }

    return settings;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeSettingsToLocalStorage(settings: SystemSettings) {
  try {
    const bkList = Array.from({ length: 10 }, (_, i) =>
      settings.bkashNumbers?.[i] && !isDummyNumber(settings.bkashNumbers[i])
        ? settings.bkashNumbers[i].trim()
        : ''
    );
    const ngList = Array.from({ length: 10 }, (_, i) =>
      settings.nagadNumbers?.[i] && !isDummyNumber(settings.nagadNumbers[i])
        ? settings.nagadNumbers[i].trim()
        : ''
    );
    const activeBkash =
      settings.bkashNumber && !isDummyNumber(settings.bkashNumber)
        ? settings.bkashNumber.trim()
        : bkList.find((n) => Boolean(n)) || '';
    const activeNagad =
      settings.nagadNumber && !isDummyNumber(settings.nagadNumber)
        ? settings.nagadNumber.trim()
        : ngList.find((n) => Boolean(n)) || '';

    const normalized: SystemSettings = {
      ...DEFAULT_SETTINGS,
      ...settings,
      bkashNumber: activeBkash,
      nagadNumber: activeNagad,
      bkashNumbers: bkList,
      nagadNumbers: ngList
    };

    localStorage.setItem('ub999_system_settings', JSON.stringify(normalized));
    localStorage.setItem('ub999_admin_bkash_number', activeBkash);
    localStorage.setItem('ub999_bkash_number', activeBkash);
    localStorage.setItem('ub999_admin_nagad_number', activeNagad);
    localStorage.setItem('ub999_nagad_number', activeNagad);
    localStorage.setItem('ub999_bkash_numbers', JSON.stringify(bkList));
    localStorage.setItem('ub999_nagad_numbers', JSON.stringify(ngList));
    if (normalized.marqueeNotice) {
      localStorage.setItem('ub999_marquee_text', normalized.marqueeNotice);
    }
  } catch {}
}

// =========================================================================
// SYSTEM SETTINGS (Authoritative Cloud Sync + Anti-Revert Race Protection)
// =========================================================================

async function fetchSettingsFromRTDBShared(force = false): Promise<void> {
  if (!force) {
    if (inFlightSettingsFetch) return inFlightSettingsFetch;
    if (Date.now() - lastSettingsFetchAt < 4000) return;
  }

  const run = (async () => {
    const startEpoch = settingsMutationEpoch;
    try {
      const res = await fetch(`${ADMIN_RTDB_BASE_URL}/settings.json?t=${Date.now()}`, {
        cache: 'no-store'
      });
      if (res.ok) {
        lastSettingsFetchAt = Date.now();
        if (startEpoch !== settingsMutationEpoch) return;

        const cloudData = await res.json();

        if (cloudData === null) {
          const emptySettings: SystemSettings = {
            ...DEFAULT_SETTINGS,
            updatedAt: Date.now()
          };
          writeSettingsToLocalStorage(emptySettings);
          window.dispatchEvent(new Event('ub999_admin_config_updated'));
          return;
        }

        if (cloudData && typeof cloudData === 'object') {
          const mergedBkashList = Array(10).fill('');
          if (Array.isArray(cloudData.bkashNumbers)) {
            for (let i = 0; i < 10; i++) {
              const sNum = cloudData.bkashNumbers[i];
              mergedBkashList[i] =
                sNum && typeof sNum === 'string' && !isDummyNumber(sNum) ? sNum.trim() : '';
            }
          } else if (
            cloudData.bkashNumber &&
            typeof cloudData.bkashNumber === 'string' &&
            !isDummyNumber(cloudData.bkashNumber)
          ) {
            mergedBkashList[0] = cloudData.bkashNumber.trim();
          }

          const mergedNagadList = Array(10).fill('');
          if (Array.isArray(cloudData.nagadNumbers)) {
            for (let i = 0; i < 10; i++) {
              const sNum = cloudData.nagadNumbers[i];
              mergedNagadList[i] =
                sNum && typeof sNum === 'string' && !isDummyNumber(sNum) ? sNum.trim() : '';
            }
          } else if (
            cloudData.nagadNumber &&
            typeof cloudData.nagadNumber === 'string' &&
            !isDummyNumber(cloudData.nagadNumber)
          ) {
            mergedNagadList[0] = cloudData.nagadNumber.trim();
          }

          const activeBkash =
            mergedBkashList.find((n) => Boolean(n)) ||
            (cloudData.bkashNumber && !isDummyNumber(cloudData.bkashNumber)
              ? String(cloudData.bkashNumber).trim()
              : '');

          const activeNagad =
            mergedNagadList.find((n) => Boolean(n)) ||
            (cloudData.nagadNumber && !isDummyNumber(cloudData.nagadNumber)
              ? String(cloudData.nagadNumber).trim()
              : '');

          const merged: SystemSettings = {
            ...DEFAULT_SETTINGS,
            ...cloudData,
            bkashNumber: activeBkash,
            nagadNumber: activeNagad,
            bkashNumbers: mergedBkashList,
            nagadNumbers: mergedNagadList,
            updatedAt: cloudData.updatedAt || Date.now()
          };

          writeSettingsToLocalStorage(merged);
          window.dispatchEvent(new Event('ub999_admin_config_updated'));
          return;
        }
      }
    } catch {}

    // Offline fallback ONLY if RTDB request failed completely
    if (startEpoch !== settingsMutationEpoch) return;
    try {
      const apiRes = await fetch('/api/settings');
      if (apiRes.ok) {
        const serverData = await apiRes.json();
        if (serverData && typeof serverData === 'object') {
          writeSettingsToLocalStorage({ ...getLocalSettings(), ...serverData });
          window.dispatchEvent(new Event('ub999_admin_config_updated'));
        }
      }
    } catch {}
  })();

  inFlightSettingsFetch = run;
  try {
    await run;
  } finally {
    if (inFlightSettingsFetch === run) {
      inFlightSettingsFetch = null;
    }
  }
}

export async function refreshSettingsNow(): Promise<void> {
  await fetchSettingsFromRTDBShared(true);
}

export function subscribeToSettings(
  callback: (settings: SystemSettings) => void,
  options?: PollOptions
) {
  const intervalMs = options?.intervalMs ?? 30000;

  // 1. Return local settings immediately
  callback(getLocalSettings());

  // 2. Fetch authoritative settings from Firebase Realtime Database (deduplicated)
  const triggerFetch = (force = false) => {
    fetchSettingsFromRTDBShared(force).catch(() => {});
  };

  triggerFetch(false);
  const pollTimer = setInterval(() => {
    if (isTabVisible()) {
      triggerFetch(false);
    }
  }, intervalMs);

  const onVisibility = () => {
    if (isTabVisible() && Date.now() - lastSettingsFetchAt > 10000) {
      triggerFetch(false);
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  // 3. Listen to local storage & cross-tab / shared fetch events
  const onLocalChange = () => {
    callback(getLocalSettings());
  };
  window.addEventListener('storage', onLocalChange);
  window.addEventListener('ub999_admin_config_updated', onLocalChange);

  return () => {
    clearInterval(pollTimer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    window.removeEventListener('storage', onLocalChange);
    window.removeEventListener('ub999_admin_config_updated', onLocalChange);
  };
}

export async function updateSystemSettings(newSettings: Partial<SystemSettings>) {
  settingsMutationEpoch += 1;
  const now = newSettings.updatedAt || Date.now();
  const current = getLocalSettings();

  const nextBkashList = Array.from({ length: 10 }, (_, i) => {
    const val = (newSettings.bkashNumbers ?? current.bkashNumbers)?.[i];
    return val && typeof val === 'string' ? val.trim() : '';
  });
  const nextNagadList = Array.from({ length: 10 }, (_, i) => {
    const val = (newSettings.nagadNumbers ?? current.nagadNumbers)?.[i];
    return val && typeof val === 'string' ? val.trim() : '';
  });

  const activeBkash =
    newSettings.bkashNumber !== undefined
      ? newSettings.bkashNumber.trim()
      : nextBkashList.find((n) => Boolean(n) && n.length >= 10) || '';
  const activeNagad =
    newSettings.nagadNumber !== undefined
      ? newSettings.nagadNumber.trim()
      : nextNagadList.find((n) => Boolean(n) && n.length >= 10) || '';

  const settingsWithTime: SystemSettings = {
    ...current,
    ...newSettings,
    bkashNumber: activeBkash,
    nagadNumber: activeNagad,
    bkashNumbers: nextBkashList,
    nagadNumbers: nextNagadList,
    updatedAt: now
  };

  // 1. Direct Sync to Firebase Realtime Database FIRST (with Admin Auth token if logged in)
  let targetUrl = await withAdminAuthUrl(`${ADMIN_RTDB_BASE_URL}/settings.json`);
  let res = await fetch(targetUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settingsWithTime)
  });

  if (res.status === 401) {
    targetUrl = await withAdminAuthUrl(`${ADMIN_RTDB_BASE_URL}/settings.json`, true);
    res = await fetch(targetUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settingsWithTime)
    });
  }

  if (!res.ok) {
    let errText = `HTTP ${res.status}`;
    try {
      const errJson = await res.json();
      if (errJson?.error) errText = String(errJson.error);
    } catch {}
    throw new Error(errText);
  }

  // 2. Persist locally & broadcast update only after Cloud save succeeded
  writeSettingsToLocalStorage(settingsWithTime);
  window.dispatchEvent(new Event('ub999_admin_config_updated'));
  window.dispatchEvent(new Event('storage'));

  // 3. Dev server sync (best effort)
  try {
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settingsWithTime)
    });
  } catch {}
}

// =========================================================================
// LIVE SIGNALS (Server + Local + Cloud Sync)
// =========================================================================

export function subscribeToLiveSignals(callback: (signals: LiveSignalData) => void) {
  const getLocalSignals = (): LiveSignalData => {
    try {
      const saved = localStorage.getItem('ub999_live_signals');
      return saved ? JSON.parse(saved) : DEFAULT_SIGNALS;
    } catch {
      return DEFAULT_SIGNALS;
    }
  };

  callback(getLocalSignals());

  const fetchSignals = async () => {
    try {
      const res = await fetch('/api/signals');
      if (res.ok) {
        const sig = await res.json();
        if (sig && typeof sig.isEnabled === 'boolean') {
          localStorage.setItem('ub999_live_signals', JSON.stringify(sig));
          callback(sig);
        }
      }
    } catch {}
  };

  fetchSignals();
  const pollTimer = setInterval(fetchSignals, 3000);

  const onLocal = () => callback(getLocalSignals());
  window.addEventListener('storage', onLocal);
  window.addEventListener('ub999_signals_updated', onLocal);

  let unsub = () => {};
  if (!isFirestoreQuotaExhausted) {
    try {
      const signalsDoc = doc(db, 'signals', 'live');
      unsub = onSnapshot(signalsDoc, (snapshot) => {
        if (snapshot.exists()) {
          const merged = { ...DEFAULT_SIGNALS, ...snapshot.data() } as LiveSignalData;
          try {
            localStorage.setItem('ub999_live_signals', JSON.stringify(merged));
          } catch {}
          callback(merged);
        }
      }, (error) => {
        handleFirestoreError(error, unsub);
        callback(getLocalSignals());
      });
    } catch (err) {
      handleFirestoreError(err);
      callback(getLocalSignals());
    }
  }

  return () => {
    clearInterval(pollTimer);
    window.removeEventListener('storage', onLocal);
    window.removeEventListener('ub999_signals_updated', onLocal);
    unsub();
  };
}

export async function updateLiveSignals(newSignals: Partial<LiveSignalData>) {
  try {
    const saved = localStorage.getItem('ub999_live_signals');
    const cur = saved ? JSON.parse(saved) : DEFAULT_SIGNALS;
    const updated = { ...cur, ...newSignals };
    localStorage.setItem('ub999_live_signals', JSON.stringify(updated));
    window.dispatchEvent(new Event('ub999_signals_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  try {
    await fetch('/api/signals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newSignals)
    });
  } catch {}

  // Sync to Firestore using official SDK (only if quota is available)
  if (!isFirestoreQuotaExhausted) {
    try {
      const signalsDoc = doc(db, 'signals', 'live');
      const multiplier = typeof newSignals.nextCrashMultiplier === 'number' && newSignals.nextCrashMultiplier > 0
        ? newSignals.nextCrashMultiplier
        : (newSignals.aviator?.multiplier || 2.50);
      const roundId = newSignals.currentRoundId || newSignals.aviator?.period || `#${Math.floor(100000 + Math.random() * 900000)}`;

      await setDoc(signalsDoc, {
        ...newSignals,
        nextCrashMultiplier: multiplier,
        currentRoundId: roundId,
        updatedAt: newSignals.updatedAt || new Date().toLocaleTimeString('bn-BD'),
        timestamp: Date.now(),
        aviator: {
          multiplier,
          period: roundId,
          accuracy: 99,
          isCustom: Boolean(newSignals.aviator?.isCustom)
        }
      }, { merge: true });
    } catch (err) {
      handleFirestoreError(err);
    }
  }
}

// =========================================================================
// =========================================================================
// DEPOSITS (Authoritative Server Sync + Local + Cloud Sync)
// =========================================================================

/**
 * Checks whether a given ISO timestamp belongs to the current calendar day (resets after midnight 12:00 AM)
 */
export function isRecordFromToday(createdAt?: string): boolean {
  if (!createdAt) return false;
  try {
    const recDate = new Date(createdAt);
    if (isNaN(recDate.getTime())) return false;
    const now = new Date();
    return (
      recDate.getFullYear() === now.getFullYear() &&
      recDate.getMonth() === now.getMonth() &&
      recDate.getDate() === now.getDate()
    );
  } catch {
    return false;
  }
}

/**
 * Validates whether a Transaction ID (TrxID) has already been submitted
 */
export async function isTransactionIdAlreadyUsed(rawTrxId: string): Promise<boolean> {
  const cleanTrx = (rawTrxId || '').trim().toUpperCase();
  if (!cleanTrx) return false;

  // 1. Check local storage index
  try {
    const saved = localStorage.getItem('ub999_used_trx_ids');
    if (saved) {
      const list: string[] = JSON.parse(saved);
      if (Array.isArray(list) && list.includes(cleanTrx)) {
        return true;
      }
    }
  } catch {}

  // 2. Check local deposits
  const localDeps = getLocalDeposits();
  if (localDeps.some(d => (d.trxId || '').trim().toUpperCase() === cleanTrx)) {
    return true;
  }

  // 3. Check Realtime Database index
  try {
    const res = await fetch(`${ADMIN_RTDB_BASE_URL}/used_trx_ids/${encodeURIComponent(cleanTrx)}.json?t=${Date.now()}`);
    if (res.ok) {
      const val = await res.json();
      if (val === true) return true;
    }
  } catch {}

  return false;
}

/**
 * Registers a Transaction ID so it cannot be reused
 */
export async function registerUsedTransactionId(rawTrxId: string) {
  const cleanTrx = (rawTrxId || '').trim().toUpperCase();
  if (!cleanTrx) return;

  try {
    const saved = localStorage.getItem('ub999_used_trx_ids');
    const list: string[] = saved ? JSON.parse(saved) : [];
    if (!list.includes(cleanTrx)) {
      list.push(cleanTrx);
      localStorage.setItem('ub999_used_trx_ids', JSON.stringify(list));
    }
  } catch {}

  try {
    await fetch(`${ADMIN_RTDB_BASE_URL}/used_trx_ids/${encodeURIComponent(cleanTrx)}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(true)
    });
  } catch {}
}

function getLocalDeposits(): DepositRecord[] {
  try {
    const rawAll = localStorage.getItem('ub999_all_deposits');
    if (rawAll) {
      const parsed = JSON.parse(rawAll);
      if (Array.isArray(parsed) && parsed.length > 0) {
        // Enforce midnight auto-cleanup: discard any record before today's 00:00:00
        const todayOnly = parsed.filter((item: any) => isRecordFromToday(item.createdAt));
        if (todayOnly.length !== parsed.length) {
          localStorage.setItem('ub999_all_deposits', JSON.stringify(todayOnly));
        }
        return todayOnly;
      }
    }
    const rawApp = localStorage.getItem('ub999_deposit_records');
    if (rawApp) {
      const parsed = JSON.parse(rawApp);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const mapped: DepositRecord[] = parsed
          .filter((item: any) => isRecordFromToday(item.createdAt))
          .map((item: any) => ({
            id: item.id || 'DEP_' + Date.now(),
            userId: item.userId || item.phone || '01712345678',
            phone: item.phone || '01712345678',
            method: ((item.method && item.method.toLowerCase().includes('nagad')) ? 'nagad' : 'bkash') as DepositRecord['method'],
            amount: Number(item.amount) || 500,
            trxId: item.trxId || 'TRX_' + Date.now(),
            status: (item.status === 'সফল' || item.status === 'approved' ? 'approved' : item.status === 'বাতিল' ? 'rejected' : 'pending') as DepositRecord['status'],
            createdAt: item.createdAt || new Date().toISOString()
          }));
        return mapped;
      }
    }
    return INITIAL_SEED_DEPOSITS;
  } catch {
    return INITIAL_SEED_DEPOSITS;
  }
}

async function fetchDepositsFromRTDBShared(force = false): Promise<void> {
  if (!force) {
    if (inFlightDepositsFetch) return inFlightDepositsFetch;
    if (Date.now() - lastDepositsFetchAt < 3000) return;
  }

  const run = (async () => {
    try {
      const res = await fetch(`${ADMIN_RTDB_BASE_URL}/deposits.json?t=${Date.now()}`);
      if (res.ok) {
        lastDepositsFetchAt = Date.now();
        const cloudData = await res.json();
        if (cloudData === null) {
          localStorage.removeItem('ub999_all_deposits');
          window.dispatchEvent(new Event('ub999_deposit_records_updated'));
          return;
        } else if (cloudData && typeof cloudData === 'object') {
          const cloudDeps: DepositRecord[] = Object.values(cloudData);

          // Auto midnight cleanup: filter to keep ONLY today's deposits
          const todayDeps = cloudDeps.filter(d => isRecordFromToday(d.createdAt));

          // In background, delete any expired/yesterday deposits from RTDB
          const expiredDeps = cloudDeps.filter(d => !isRecordFromToday(d.createdAt));
          expiredDeps.forEach(d => {
            fetch(`${ADMIN_RTDB_BASE_URL}/deposits/${d.id}.json`, { method: 'DELETE' }).catch(() => {});
          });

          const combined = todayDeps.sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
          localStorage.setItem('ub999_all_deposits', JSON.stringify(combined));
          window.dispatchEvent(new Event('ub999_deposit_records_updated'));
          return;
        }
      }
    } catch {}

    // Fallback ONLY if RTDB request failed
    try {
      const apiRes = await fetch('/api/deposits');
      if (apiRes.ok) {
        const serverDeps = await apiRes.json();
        if (Array.isArray(serverDeps) && serverDeps.length > 0) {
          const local = getLocalDeposits();
          const map = new Map<string, DepositRecord>();
          local.forEach(d => map.set(d.id, d));
          serverDeps.forEach((d: DepositRecord) => {
            if (isRecordFromToday(d.createdAt)) {
              map.set(d.id, d);
            }
          });
          const combined = Array.from(map.values()).sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
          localStorage.setItem('ub999_all_deposits', JSON.stringify(combined));
          window.dispatchEvent(new Event('ub999_deposit_records_updated'));
        }
      }
    } catch {}
  })();

  inFlightDepositsFetch = run;
  try {
    await run;
  } finally {
    if (inFlightDepositsFetch === run) {
      inFlightDepositsFetch = null;
    }
  }
}

export function subscribeToDeposits(
  callback: (deposits: DepositRecord[]) => void,
  options?: PollOptions
) {
  const intervalMs = options?.intervalMs ?? 30000;

  // 1. Immediately return local deposits (filtered to today)
  callback(getLocalDeposits());

  // 2. Fetch from Firebase Realtime Database (visibility-aware & deduplicated)
  const triggerFetch = () => {
    fetchDepositsFromRTDBShared(false).catch(() => {});
  };

  triggerFetch();
  const pollTimer = setInterval(() => {
    if (isTabVisible()) {
      triggerFetch();
    }
  }, intervalMs);

  const onVisibility = () => {
    if (isTabVisible() && Date.now() - lastDepositsFetchAt > 10000) {
      triggerFetch();
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  // 3. Local events
  const onLocal = () => callback(getLocalDeposits());
  window.addEventListener('storage', onLocal);
  window.addEventListener('ub999_deposit_records_updated', onLocal);

  return () => {
    clearInterval(pollTimer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    window.removeEventListener('storage', onLocal);
    window.removeEventListener('ub999_deposit_records_updated', onLocal);
  };
}

export async function submitDepositRequest(req: Omit<DepositRecord, 'id' | 'status' | 'createdAt'>) {
  const id = 'DEP_' + Date.now();
  const data: DepositRecord = {
    ...req,
    id,
    status: 'pending',
    createdAt: new Date().toISOString()
  };

  const cleanTrx = (req.trxId || '').trim().toUpperCase();

  // Silent Drop Duplicate Protection:
  // If this TrxID has already been received, pretend to succeed for the player,
  // but DO NOT send it to the Admin Panel or Realtime Database again.
  if (cleanTrx) {
    const alreadyUsed = await isTransactionIdAlreadyUsed(cleanTrx);
    if (alreadyUsed) {
      // Return success data so the player's UI sees "Success", but Admin Panel gets NO duplicate
      return data;
    }
    // Register this TrxID so all subsequent submissions are dropped from Admin Panel
    await registerUsedTransactionId(cleanTrx);
  }

  // 1. Save local (for Admin Panel)
  try {
    const current = getLocalDeposits();
    const updated = [data, ...current];
    localStorage.setItem('ub999_all_deposits', JSON.stringify(updated));
    window.dispatchEvent(new Event('ub999_deposit_records_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  // 2. Direct Sync to user's Firebase Realtime Database (for Admin Panel)
  try {
    await fetch(`${ADMIN_RTDB_BASE_URL}/deposits/${id}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
  } catch (cloudErr) {
    console.warn('Firebase RTDB deposit submit notice:', cloudErr);
  }

  // 3. Dev server sync
  try {
    await fetch('/api/deposits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
  } catch {}

  return data;
}

export async function updateDepositStatus(depositId: string, status: 'approved' | 'rejected') {
  let updatedRecord: DepositRecord | null = null;
  // 1. Update local
  try {
    const current = getLocalDeposits();
    const updated = current.map(d => {
      if (d.id === depositId) {
        updatedRecord = { ...d, status };
        return updatedRecord;
      }
      return d;
    });
    localStorage.setItem('ub999_all_deposits', JSON.stringify(updated));
    window.dispatchEvent(new Event('ub999_deposit_records_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  // 2. Direct Sync to user's Firebase Realtime Database
  try {
    const url = await withAdminAuthUrl(`${ADMIN_RTDB_BASE_URL}/deposits/${depositId}.json`);
    await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
  } catch (cloudErr) {
    console.warn('Firebase RTDB deposit update notice:', cloudErr);
  }

  // 3. Dev server sync
  try {
    await fetch(`/api/deposits/${depositId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
  } catch {}
}

/**
 * Permanently removes a deposit record from active database and local state (used when approved/rejected)
 */
export async function deleteDepositRecord(depositId: string) {
  try {
    const current = getLocalDeposits();
    const updated = current.filter(d => d.id !== depositId);
    localStorage.setItem('ub999_all_deposits', JSON.stringify(updated));
    window.dispatchEvent(new Event('ub999_deposit_records_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  try {
    const url = await withAdminAuthUrl(`${ADMIN_RTDB_BASE_URL}/deposits/${depositId}.json`);
    await fetch(url, {
      method: 'DELETE'
    });
  } catch {}

  try {
    await fetch(`/api/deposits/${depositId}`, {
      method: 'DELETE'
    });
  } catch {}
}

// =========================================================================
// WITHDRAWALS (Authoritative Server Sync + Local + Cloud Sync)
// =========================================================================

function getLocalWithdrawals(): WithdrawRecord[] {
  try {
    const rawAll = localStorage.getItem('ub999_all_withdrawals');
    if (rawAll) {
      const parsed = JSON.parse(rawAll);
      if (Array.isArray(parsed) && parsed.length > 0) {
        // Enforce midnight auto-cleanup: discard any record before today's 00:00:00
        const todayOnly = parsed.filter((item: any) => isRecordFromToday(item.createdAt));
        if (todayOnly.length !== parsed.length) {
          localStorage.setItem('ub999_all_withdrawals', JSON.stringify(todayOnly));
        }
        return todayOnly;
      }
    }
    const rawApp = localStorage.getItem('ub999_withdraw_records');
    if (rawApp) {
      const parsed = JSON.parse(rawApp);
        const mapped: WithdrawRecord[] = parsed
          .filter((item: any) => isRecordFromToday(item.createdAt))
          .map((item: any) => ({
            id: item.id || 'WTH_' + Date.now(),
            userId: item.userId || item.phone || '01712345678',
            phone: item.phone || item.accountNumber || '01712345678',
            method: ((item.method && item.method.toLowerCase().includes('nagad')) ? 'nagad' : 'bkash') as WithdrawRecord['method'],
            amount: Number(item.amount) || 500,
            accountNumber: item.accountNumber || item.phone || '01712345678',
            status: (item.status === 'সফল' || item.status === 'approved' ? 'approved' : item.status === 'বাতিল' ? 'rejected' : 'pending') as WithdrawRecord['status'],
            createdAt: item.createdAt || new Date().toISOString()
          }));
        return mapped;
    }
    return INITIAL_SEED_WITHDRAWALS;
  } catch {
    return INITIAL_SEED_WITHDRAWALS;
  }
}

async function fetchWithdrawalsFromRTDBShared(force = false): Promise<void> {
  if (!force) {
    if (inFlightWithdrawalsFetch) return inFlightWithdrawalsFetch;
    if (Date.now() - lastWithdrawalsFetchAt < 3000) return;
  }

  const run = (async () => {
    try {
      const res = await fetch(`${ADMIN_RTDB_BASE_URL}/withdrawals.json?t=${Date.now()}`);
      if (res.ok) {
        lastWithdrawalsFetchAt = Date.now();
        const cloudData = await res.json();
        if (cloudData === null) {
          localStorage.removeItem('ub999_all_withdrawals');
          window.dispatchEvent(new Event('ub999_withdraw_records_updated'));
          return;
        } else if (cloudData && typeof cloudData === 'object') {
          const cloudWths: WithdrawRecord[] = Object.values(cloudData);

          // Auto midnight cleanup: filter to keep ONLY today's withdrawals
          const todayWths = cloudWths.filter(w => isRecordFromToday(w.createdAt));

          // In background, delete any expired/yesterday withdrawals from RTDB
          const expiredWths = cloudWths.filter(w => !isRecordFromToday(w.createdAt));
          expiredWths.forEach(w => {
            fetch(`${ADMIN_RTDB_BASE_URL}/withdrawals/${w.id}.json`, { method: 'DELETE' }).catch(() => {});
          });

          const combined = todayWths.sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
          localStorage.setItem('ub999_all_withdrawals', JSON.stringify(combined));
          window.dispatchEvent(new Event('ub999_withdraw_records_updated'));
          return;
        }
      }
    } catch {}

    // Fallback ONLY if RTDB request failed
    try {
      const apiRes = await fetch('/api/withdrawals');
      if (apiRes.ok) {
        const serverWths = await apiRes.json();
        if (Array.isArray(serverWths) && serverWths.length > 0) {
          const local = getLocalWithdrawals();
          const map = new Map<string, WithdrawRecord>();
          local.forEach(w => map.set(w.id, w));
          serverWths.forEach((w: WithdrawRecord) => {
            if (isRecordFromToday(w.createdAt)) {
              map.set(w.id, w);
            }
          });
          const combined = Array.from(map.values()).sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
          localStorage.setItem('ub999_all_withdrawals', JSON.stringify(combined));
          window.dispatchEvent(new Event('ub999_withdraw_records_updated'));
        }
      }
    } catch {}
  })();

  inFlightWithdrawalsFetch = run;
  try {
    await run;
  } finally {
    if (inFlightWithdrawalsFetch === run) {
      inFlightWithdrawalsFetch = null;
    }
  }
}

export function subscribeToWithdrawals(
  callback: (withdrawals: WithdrawRecord[]) => void,
  options?: PollOptions
) {
  const intervalMs = options?.intervalMs ?? 30000;
  callback(getLocalWithdrawals());

  const triggerFetch = () => {
    fetchWithdrawalsFromRTDBShared(false).catch(() => {});
  };

  triggerFetch();
  const pollTimer = setInterval(() => {
    if (isTabVisible()) {
      triggerFetch();
    }
  }, intervalMs);

  const onVisibility = () => {
    if (isTabVisible() && Date.now() - lastWithdrawalsFetchAt > 10000) {
      triggerFetch();
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  const onLocal = () => callback(getLocalWithdrawals());
  window.addEventListener('storage', onLocal);
  window.addEventListener('ub999_withdraw_records_updated', onLocal);

  return () => {
    clearInterval(pollTimer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    window.removeEventListener('storage', onLocal);
    window.removeEventListener('ub999_withdraw_records_updated', onLocal);
  };
}

export async function submitWithdrawRequest(req: Omit<WithdrawRecord, 'id' | 'status' | 'createdAt'>) {
  const id = 'WTH_' + Date.now();
  const data: WithdrawRecord = {
    ...req,
    id,
    status: 'pending',
    createdAt: new Date().toISOString()
  };

  try {
    const current = getLocalWithdrawals();
    const updated = [data, ...current];
    localStorage.setItem('ub999_all_withdrawals', JSON.stringify(updated));
    window.dispatchEvent(new Event('ub999_withdraw_records_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  // Direct Sync to user's Firebase Realtime Database
  try {
    await fetch(`${ADMIN_RTDB_BASE_URL}/withdrawals/${id}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
  } catch (cloudErr) {
    console.warn('Firebase RTDB withdraw submit notice:', cloudErr);
  }

  // Dev server sync
  try {
    await fetch('/api/withdrawals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
  } catch {}

  return data;
}

export async function updateWithdrawStatus(withdrawId: string, status: 'approved' | 'rejected') {
  let updatedRecord: WithdrawRecord | null = null;
  try {
    const current = getLocalWithdrawals();
    const updated = current.map(w => {
      if (w.id === withdrawId) {
        updatedRecord = { ...w, status };
        return updatedRecord;
      }
      return w;
    });
    localStorage.setItem('ub999_all_withdrawals', JSON.stringify(updated));
    window.dispatchEvent(new Event('ub999_withdraw_records_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  // Direct Sync to user's Firebase Realtime Database
  try {
    const url = await withAdminAuthUrl(`${ADMIN_RTDB_BASE_URL}/withdrawals/${withdrawId}.json`);
    await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
  } catch (cloudErr) {
    console.warn('Firebase RTDB withdraw update notice:', cloudErr);
  }

  // Dev server sync
  try {
    await fetch(`/api/withdrawals/${withdrawId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
  } catch {}
}

/**
 * Permanently removes a withdrawal record from active database and local state (used when confirmed/rejected)
 */
export async function deleteWithdrawRecord(withdrawId: string) {
  try {
    const current = getLocalWithdrawals();
    const updated = current.filter(w => w.id !== withdrawId);
    localStorage.setItem('ub999_all_withdrawals', JSON.stringify(updated));
    window.dispatchEvent(new Event('ub999_withdraw_records_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  try {
    const url = await withAdminAuthUrl(`${ADMIN_RTDB_BASE_URL}/withdrawals/${withdrawId}.json`);
    await fetch(url, {
      method: 'DELETE'
    });
  } catch {}

  try {
    await fetch(`/api/withdrawals/${withdrawId}`, {
      method: 'DELETE'
    });
  } catch {}
}

/**
 * Clears all deposits and withdrawals instantly (for a completely clean fresh admin start)
 */
export async function clearAllDepositsAndWithdrawals() {
  try {
    localStorage.removeItem('ub999_all_deposits');
    localStorage.removeItem('ub999_deposit_records');
    localStorage.removeItem('ub999_all_withdrawals');
    localStorage.removeItem('ub999_withdraw_records');
    window.dispatchEvent(new Event('ub999_deposit_records_updated'));
    window.dispatchEvent(new Event('ub999_withdraw_records_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  try {
    const depUrl = await withAdminAuthUrl(`${ADMIN_RTDB_BASE_URL}/deposits.json`);
    const wthUrl = await withAdminAuthUrl(`${ADMIN_RTDB_BASE_URL}/withdrawals.json`);
    await fetch(depUrl, { method: 'DELETE' });
    await fetch(wthUrl, { method: 'DELETE' });
  } catch {}
}

// =========================================================================
// USERS (Server + Local + Cloud Sync)
// =========================================================================

function getLocalUsers(): UserRecord[] {
  try {
    const rawAll = localStorage.getItem('ub999_registered_users');
    if (rawAll) {
      const parsed = JSON.parse(rawAll);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    return INITIAL_SEED_USERS;
  } catch {
    return INITIAL_SEED_USERS;
  }
}

export function subscribeToSingleUser(
  userIdOrPhone: string,
  callback: (user: UserRecord | null) => void,
  options?: PollOptions
) {
  const cleanId = String(userIdOrPhone || '').replace(/[^0-9a-zA-Z_]/g, '');
  if (!cleanId) return () => {};

  const intervalMs = options?.intervalMs ?? 30000;
  let lastFetchAt = 0;

  const emitLocal = () => {
    const local = getLocalUsers();
    const match = local.find(
      (u) => u.id === userIdOrPhone || u.phone === userIdOrPhone || u.id === cleanId || u.phone === cleanId
    );
    if (match) callback(match);
  };
  emitLocal();

  const fetchSingleUser = async () => {
    try {
      const res = await fetch(`${ADMIN_RTDB_BASE_URL}/users/${cleanId}.json?t=${Date.now()}`);
      if (res.ok) {
        lastFetchAt = Date.now();
        const cloudUser = await res.json();
        if (cloudUser && typeof cloudUser === 'object') {
          callback(cloudUser as UserRecord);
        }
      }
    } catch {}
  };

  fetchSingleUser();
  const pollTimer = setInterval(() => {
    if (isTabVisible()) {
      fetchSingleUser();
    }
  }, intervalMs);

  const onVisibility = () => {
    if (isTabVisible() && Date.now() - lastFetchAt > 10000) {
      fetchSingleUser();
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  window.addEventListener('storage', emitLocal);
  window.addEventListener('ub999_users_updated', emitLocal);

  return () => {
    clearInterval(pollTimer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    window.removeEventListener('storage', emitLocal);
    window.removeEventListener('ub999_users_updated', emitLocal);
  };
}

export function subscribeToUsers(
  callback: (users: UserRecord[]) => void,
  options?: PollOptions
) {
  const intervalMs = options?.intervalMs ?? 15000;
  let lastFetchAt = 0;
  callback(getLocalUsers());

  const fetchFromRTDB = async () => {
    try {
      const res = await fetch(`${ADMIN_RTDB_BASE_URL}/users.json?t=${Date.now()}`);
      if (res.ok) {
        lastFetchAt = Date.now();
        const cloudData = await res.json();
        if (cloudData && typeof cloudData === 'object') {
          const cloudUsers: UserRecord[] = Object.values(cloudData);
          if (cloudUsers.length > 0) {
            const local = getLocalUsers();
            const map = new Map<string, UserRecord>();
            local.forEach(u => map.set(u.id, u));
            cloudUsers.forEach(u => map.set(u.id, u));
            const combined = Array.from(map.values());
            localStorage.setItem('ub999_registered_users', JSON.stringify(combined));
            callback(combined);
          }
        }
        return;
      }
    } catch {}

    // Fallback ONLY if RTDB request failed
    try {
      const apiRes = await fetch('/api/users');
      if (apiRes.ok) {
        const serverUsers = await apiRes.json();
        if (Array.isArray(serverUsers) && serverUsers.length > 0) {
          const local = getLocalUsers();
          const map = new Map<string, UserRecord>();
          local.forEach(u => map.set(u.id, u));
          serverUsers.forEach((u: UserRecord) => map.set(u.id, u));
          const combined = Array.from(map.values());
          localStorage.setItem('ub999_registered_users', JSON.stringify(combined));
          callback(combined);
        }
      }
    } catch {}
  };

  fetchFromRTDB();
  const pollTimer = setInterval(() => {
    if (isTabVisible()) {
      fetchFromRTDB();
    }
  }, intervalMs);

  const onVisibility = () => {
    if (isTabVisible() && Date.now() - lastFetchAt > 10000) {
      fetchFromRTDB();
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  const onLocal = () => callback(getLocalUsers());
  window.addEventListener('storage', onLocal);
  window.addEventListener('ub999_users_updated', onLocal);

  return () => {
    clearInterval(pollTimer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    window.removeEventListener('storage', onLocal);
    window.removeEventListener('ub999_users_updated', onLocal);
  };
}

export async function saveOrUpdateUser(user: UserRecord) {
  try {
    const local = getLocalUsers();
    const idx = local.findIndex(u => u.id === user.id || u.phone === user.phone);
    if (idx >= 0) {
      local[idx] = { ...local[idx], ...user };
    } else {
      local.unshift(user);
    }
    localStorage.setItem('ub999_registered_users', JSON.stringify(local));
    window.dispatchEvent(new Event('ub999_users_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  const cleanId = String(user.phone || user.id).replace(/[^0-9a-zA-Z_]/g, '');
  try {
    await fetch(`${ADMIN_RTDB_BASE_URL}/users/${cleanId}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(user)
    });
  } catch (cloudErr) {
    console.warn('Firebase RTDB user save notice:', cloudErr);
  }

  // Dev server sync
  try {
    await fetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(user)
    });
  } catch {}
}

export async function updateUserBalance(userId: string, newBalance: number) {
  try {
    const local = getLocalUsers();
    const updated = local.map(u => (u.id === userId || u.phone === userId) ? { ...u, balance: newBalance } : u);
    localStorage.setItem('ub999_registered_users', JSON.stringify(updated));
    window.dispatchEvent(new Event('ub999_users_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  const cleanId = String(userId).replace(/[^0-9a-zA-Z_]/g, '');
  try {
    await fetch(`${ADMIN_RTDB_BASE_URL}/users/${cleanId}.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ balance: newBalance })
    });
  } catch (cloudErr) {
    console.warn('Firebase RTDB user balance update notice:', cloudErr);
  }

  // Dev server sync
  try {
    await fetch(`/api/users/${userId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ balance: newBalance })
    });
  } catch {}
}

export async function updateUserStatus(userId: string, status: 'active' | 'blocked') {
  try {
    const local = getLocalUsers();
    const updated = local.map(u => (u.id === userId || u.phone === userId) ? { ...u, status } : u);
    localStorage.setItem('ub999_registered_users', JSON.stringify(updated));
    window.dispatchEvent(new Event('ub999_users_updated'));
    window.dispatchEvent(new Event('storage'));
  } catch {}

  const cleanId = String(userId).replace(/[^0-9a-zA-Z_]/g, '');
  try {
    await fetch(`${ADMIN_RTDB_BASE_URL}/users/${cleanId}.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
  } catch (cloudErr) {
    console.warn('Firebase RTDB user status update notice:', cloudErr);
  }

  // Dev server sync
  try {
    await fetch(`/api/users/${userId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
  } catch {}
}
