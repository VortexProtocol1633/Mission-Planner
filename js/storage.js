/**
 * Local persistence: autosaved draft, preferences and the comms device library.
 * Every localStorage access is guarded so private-mode or quota failures never
 * break planning.
 */
import { BUILTIN_DEVICES, PLAN_VERSION, builtInDevices, normalizePlan } from './model.js';

const KEYS = {
  autosave: 'bantmic.autosave.v1',
  preferences: 'bantmic.preferences.v1',
  devices: 'bantmic.deviceLibrary.v1',
  auth: 'bantmic.auth.user.v1',
  authAttempts: 'bantmic.auth.attempts.v1',
  authLockout: 'bantmic.auth.lockout.v1',
  securityAttempts: 'bantmic.security.attempts.v1',
  securityLockout: 'bantmic.security.lockout.v1',
};

function readJson(key) {
  try {
    const text = localStorage.getItem(key);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function storageAvailable() {
  try {
    const probe = '__bantmic_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/* ---------------------------- Autosave ---------------------------- */

export function loadAutosave() {
  const raw = readJson(KEYS.autosave);
  if (!raw) return null;
  try {
    const state = normalizePlan(raw);
    state.map = { ...raw.map, center: [...raw.map.center] };
    if (raw.commander && typeof raw.commander === 'object') {
      state.commander = {
        rank: typeof raw.commander.rank === 'string' ? raw.commander.rank : '',
        name: typeof raw.commander.name === 'string' ? raw.commander.name : '',
      };
    }
    return state;
  } catch {
    return null;
  }
}

export function saveAutosave(planObject) {
  return writeJson(KEYS.autosave, planObject);
}

export function clearAutosave() {
  try {
    localStorage.removeItem(KEYS.autosave);
  } catch {
    /* ignore */
  }
}

/* --------------------------- Preferences -------------------------- */

export function loadPreferences() {
  const raw = readJson(KEYS.preferences);
  return {
    coordFormat: raw?.coordFormat === 'mgrs' ? 'mgrs' : 'latlon',
    panelCollapsed: Boolean(raw?.panelCollapsed),
    mobileCompact: raw?.mobileCompact === true,
    mobileLargeText: raw?.mobileLargeText === true,
    mobilePanelSide: raw?.mobilePanelSide || 'left',
  };
}

export function savePreferences(prefs) {
  const data = {
    coordFormat: prefs.coordFormat,
    panelCollapsed: prefs.panelCollapsed,
    mobileCompact: prefs.mobileCompact,
    mobileLargeText: prefs.mobileLargeText,
    mobilePanelSide: prefs.mobilePanelSide,
  };
  writeJson(KEYS.preferences, data);
}

/* ---------------------- Comms device library ---------------------- */

/** Merge built-ins with locally saved devices, de-duplicating by name. */
export function loadSavedDeviceLibrary() {
  const raw = readJson(KEYS.devices);
  const list = builtInDevices();
  const seen = new Set(list.map((d) => d.name.toLowerCase()));
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item.name !== 'string') continue;
      const name = item.name.trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      list.push({
        id: typeof item.id === 'string' && item.id ? item.id : `dev-${Date.now()}-${list.length}`,
        name,
        builtin: false,
      });
    }
  }
  return list;
}

/** Persist only custom devices; built-ins always ship with the app. */
export function saveSavedDeviceLibrary(library) {
  const custom = library.filter((d) => !BUILTIN_DEVICES.some((b) => b.name.toLowerCase() === d.name.toLowerCase()));
  // Persist the names of built-ins too so locally removed/reordered state can be understood if needed.
  return writeJson(KEYS.devices, custom.map((d) => ({ id: d.id, name: d.name })));
}

export function planVersion() {
  return PLAN_VERSION;
}

/* ---------------------------- Auth ---------------------------- */

/** Load the stored auth user (username + password hash). */
export function loadAuthUser() {
  return readJson(KEYS.auth);
}

/** Save the auth user (username + password hash). */
export function saveAuthUser(user) {
  return writeJson(KEYS.auth, user);
}

/** Clear the stored auth user (logout). */
export function clearAuthUser() {
  try { localStorage.removeItem(KEYS.auth); } catch { /* ignore */ }
}

/** Hash a password using Web Crypto SHA-256. Falls back to a simple hash. */
export async function hashPassword(password) {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const encoder = new TextEncoder();
      const data = encoder.encode(password);
      const hashBuffer = await crypto.subtle.digest('SHA-256', data);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      /* fall through to simple hash */
    }
  }
  // Fallback: simple hash (not cryptographically secure, but better than plaintext)
  let hash = 0;
  for (let i = 0; i < password.length; i++) {
    const char = password.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return 'fallback_' + Math.abs(hash).toString(16);
}

/** Get current failed attempt count. */
export function getFailedAttempts() {
  try {
    const val = localStorage.getItem(KEYS.authAttempts);
    return val ? parseInt(val, 10) || 0 : 0;
  } catch {
    return 0;
  }
}

/** Increment failed attempt count. */
export function incrementFailedAttempts() {
  try {
    const current = getFailedAttempts();
    localStorage.setItem(KEYS.authAttempts, String(current + 1));
    return current + 1;
  } catch {
    return 0;
  }
}

/** Reset failed attempt count. */
export function resetFailedAttempts() {
  try { localStorage.removeItem(KEYS.authAttempts); } catch { /* ignore */ }
}

/** Get lockout expiry timestamp (ms) or 0 if not locked. */
export function getLockoutExpiry() {
  try {
    const val = localStorage.getItem(KEYS.authLockout);
    return val ? parseInt(val, 10) || 0 : 0;
  } catch {
    return 0;
  }
}

/** Set lockout expiry timestamp (ms). */
export function setLockoutExpiry(ms) {
  try {
    localStorage.setItem(KEYS.authLockout, String(ms));
  } catch { /* ignore */ }
}

/** Clear lockout. */
export function clearLockout() {
  try { localStorage.removeItem(KEYS.authLockout); } catch { /* ignore */ }
}

/** Check if currently locked out. */
export function isLockedOut() {
  const expiry = getLockoutExpiry();
  if (expiry === 0) return false;
  if (Date.now() >= expiry) {
    clearLockout();
    resetFailedAttempts();
    return false;
  }
  return true;
}

/** Get remaining lockout time in seconds. */
export function lockoutRemainingSeconds() {
  const expiry = getLockoutExpiry();
  if (expiry === 0) return 0;
  const remaining = Math.ceil((expiry - Date.now()) / 1000);
  return remaining > 0 ? remaining : 0;
}

/** Get current security-question wrong attempt count. */
export function getSecurityAttempts() {
  try {
    const val = localStorage.getItem(KEYS.securityAttempts);
    return val ? parseInt(val, 10) || 0 : 0;
  } catch {
    return 0;
  }
}

/** Increment security-question wrong attempt count. */
export function incrementSecurityAttempts() {
  try {
    const current = getSecurityAttempts();
    localStorage.setItem(KEYS.securityAttempts, String(current + 1));
    return current + 1;
  } catch {
    return 0;
  }
}

/** Reset security-question wrong attempt count. */
export function resetSecurityAttempts() {
  try { localStorage.removeItem(KEYS.securityAttempts); } catch { /* ignore */ }
}

/** Get security lockout expiry timestamp (ms) or 0 if not locked. */
export function getSecurityLockoutExpiry() {
  try {
    const val = localStorage.getItem(KEYS.securityLockout);
    return val ? parseInt(val, 10) || 0 : 0;
  } catch {
    return 0;
  }
}

/** Set security lockout expiry timestamp (ms). */
export function setSecurityLockoutExpiry(ms) {
  try {
    localStorage.setItem(KEYS.securityLockout, String(ms));
  } catch { /* ignore */ }
}

/** Clear security lockout. */
export function clearSecurityLockout() {
  try { localStorage.removeItem(KEYS.securityLockout); } catch { /* ignore */ }
}

/** Check if currently security-locked out. */
export function isSecurityLockedOut() {
  const expiry = getSecurityLockoutExpiry();
  if (expiry === 0) return false;
  if (Date.now() >= expiry) {
    clearSecurityLockout();
    resetSecurityAttempts();
    return false;
  }
  return true;
}

/** Get remaining security lockout time in seconds. */
export function securityLockoutRemainingSeconds() {
  const expiry = getSecurityLockoutExpiry();
  if (expiry === 0) return 0;
  const remaining = Math.ceil((expiry - Date.now()) / 1000);
  return remaining > 0 ? remaining : 0;
}
