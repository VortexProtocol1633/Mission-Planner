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
  };
}

export function savePreferences(prefs) {
  writeJson(KEYS.preferences, prefs);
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
