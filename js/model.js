/**
 * Domain model for Mission Planner (BANTMIC): constants, plan sanitising,
 * validation, merge logic and human-readable summaries.
 */
import {
  formatLatLonPlain, formatMgrs, isValidLatLng, polygonAreaKm2, polygonCentroid,
} from './coords.js';
import { formatDistance, formatDuration, straightRoute } from './routing.js';

export const APP_NAME = 'Mission Planner (BANTMIC)';
export const PLAN_VERSION = 1;
export const DEFAULT_MAP = { center: [23.8103, 90.4125], zoom: 12, layer: 'street', hybrid: false };

export const RANKS = [
  {
    group: 'Officer',
    items: ['General', 'Lieutenant General', 'Major General', 'Brigadier', 'Colonel', 'Lieutenant Colonel', 'Major', 'Captain', 'Lieutenant'],
  },
  {
    group: 'JCO',
    items: ['Subedar Major', 'Subedar', 'Naib Subedar'],
  },
];

export const DRONE_MODELS = [
  { value: 'recon-quad', label: 'Recon Quadcopter' },
  { value: 'fixed-wing', label: 'Fixed-Wing Surveillance UAV' },
  { value: 'loitering', label: 'Loitering Munition' },
  { value: 'logistics', label: 'Logistics Hexacopter' },
  { value: 'custom', label: 'Other / custom model' },
];

export const EW_MODELS = [
  { value: 'comms-jammer', label: 'Tactical Comms Jammer (VHF/UHF)' },
  { value: 'drone-jammer', label: 'Drone Jammer (GNSS / Control Link)' },
  { value: 'sigint', label: 'SIGINT Receiver' },
  { value: 'ew-backpack', label: 'Portable EW Backpack' },
  { value: 'vehicle-ew', label: 'Vehicle-Mounted EW Suite' },
  { value: 'custom', label: 'Other / custom system' },
];

export const STRIP_SURFACES = ['Asphalt', 'Concrete', 'Gravel / unpaved', 'Grass / improvised', 'Helipad / paved pad'];

export const VEHICLE_TYPES = [
  { key: 'jeep', label: 'Jeep' },
  { key: 'pickup', label: 'Pickup' },
  { key: 'threeTon', label: '3 Ton' },
  { key: 'lav', label: 'LAV' },
];

export const TILE_LAYERS = {
  street: { label: 'Street / Road', short: 'Street' },
  satellite: { label: 'Satellite / Imagery', short: 'Satellite' },
  terrain: { label: 'Terrain', short: 'Terrain' },
};

export const BUILTIN_DEVICES = [
  { id: 'dev-vhf-handheld', name: 'VHF Handheld Radio', builtin: true },
  { id: 'dev-hf-manpack', name: 'HF Manpack Radio', builtin: true },
  { id: 'dev-tactical-radio', name: 'Tactical Trunked Radio', builtin: true },
  { id: 'dev-vehicle-vhf', name: 'Vehicle VHF Radio', builtin: true },
  { id: 'dev-satcom', name: 'SATCOM Terminal', builtin: true },
];

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */

export function deepClone(value) {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

export function uid(prefix = 'id') {
  const random = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${random}`;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function clampInt(value, min, max, fallback = min) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function builtInDevices() {
  return BUILTIN_DEVICES.map((d) => ({ ...d }));
}

export function createInitialState() {
  return {
    version: PLAN_VERSION,
    points: [],
    routes: [],
    areas: [],
    deviceLibrary: builtInDevices(),
    map: { ...DEFAULT_MAP, center: [...DEFAULT_MAP.center] },
    updatedAt: new Date().toISOString(),
  };
}

export function emptyCommander() {
  return { rank: '', name: '' };
}

export function emptyTroops() {
  return { officers: 0, jcos: 0, ors: 0, callsigns: '' };
}

export function emptyVehicles() {
  return { jeep: 0, pickup: 0, threeTon: 0, lav: 0 };
}

export function emptyPointDraft() {
  return {
    droneEnabled: false,
    droneModel: DRONE_MODELS[0].value,
    droneCustom: '',
    stripEnabled: true,
    stripName: '',
    stripLengthM: 450,
    stripHeadingDeg: 90,
    stripSurface: STRIP_SURFACES[0],
    ewEnabled: false,
    ewModel: EW_MODELS[0].value,
    ewCustom: '',
    coverageEnabled: true,
    coverageKm: 15,
    troops: emptyTroops(),
    vehicles: emptyVehicles(),
    comms: [],
  };
}

/* ------------------------------------------------------------------ */
/* IDs                                                                 */
/* ------------------------------------------------------------------ */

export function nextEntityId(state, prefix) {
  const pattern = new RegExp(`^${prefix}-(\\d+)$`);
  let max = 0;
  const collections = prefix === 'P' ? [state.points] : prefix === 'R' ? [state.routes] : [state.areas];
  for (const list of collections) {
    for (const item of list) {
      const match = pattern.exec(item.id || '');
      if (match) max = Math.max(max, Number(match[1]));
    }
  }
  return `${prefix}-${String(max + 1).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */
/* Labels                                                              */
/* ------------------------------------------------------------------ */

export function modelLabel(list, value, custom) {
  const found = list.find((m) => m.value === value);
  if (found?.value === 'custom') return (custom || '').trim() || 'Custom model';
  return found?.label || value || 'Unspecified';
}

export function deviceName(id, library) {
  return library.find((d) => d.id === id)?.name || 'Unknown device';
}

export function formatCommander(commander) {
  if (!commander || (!commander.rank && !commander.name)) return 'Not assigned';
  return [commander.rank, commander.name].filter(Boolean).join(' ');
}

export function commanderIsComplete(commander) {
  return Boolean(commander && commander.rank && String(commander.name || '').trim().length >= 2);
}

export function rankGroup(rank) {
  const group = RANKS.find((g) => g.items.includes(rank));
  return group ? group.group : '';
}

export function getPointType(point) {
  const parts = [];
  if (point.equipment.drone.enabled) parts.push('Drone');
  if (point.equipment.ew.enabled) parts.push('EW');
  if (point.equipment.camp?.enabled) parts.push('Camp');
  if (parts.length) return parts.join(' + ');
  const t = point.troops;
  if (t.officers + t.jcos + t.ors > 0) return 'Troops';
  if (VEHICLE_TYPES.some((v) => point.vehicles[v.key] > 0)) return 'Vehicles';
  if (point.comms?.length) return 'Comms node';
  return 'Deployment point';
}

export function getPointMarkerCategory(point) {
  if (point.equipment.drone.enabled && !point.equipment.ew.enabled && !point.equipment.camp?.enabled) return 'drone';
  if (point.equipment.ew.enabled && !point.equipment.drone.enabled && !point.equipment.camp?.enabled) return 'ew';
  if (point.equipment.camp?.enabled && !point.equipment.drone.enabled && !point.equipment.ew.enabled) return 'camp';
  if (point.equipment.drone.enabled && point.equipment.ew.enabled) return 'mixed';
  const troops = point.troops.officers + point.troops.jcos + point.troops.ors;
  if (troops > 0) return 'troops';
  if (VEHICLE_TYPES.some((v) => point.vehicles[v.key] > 0)) return 'vehicle';
  if (point.comms?.length) return 'comms';
  return 'point';
}

export function getPointLabel(point) {
  const callsign = String(point.troops.callsigns || '').trim();
  if (callsign) return callsign.length > 26 ? `${callsign.slice(0, 25)}…` : callsign;
  if (point.equipment.drone.enabled) return modelLabel(DRONE_MODELS, point.equipment.drone.model, point.equipment.drone.customModel);
  if (point.equipment.ew.enabled) return modelLabel(EW_MODELS, point.equipment.ew.model, point.equipment.ew.customModel);
  if (point.equipment.camp?.enabled) return point.equipment.camp.name || 'Camp';
  return getPointType(point);
}

export function troopTotal(troops) {
  return (troops.officers || 0) + (troops.jcos || 0) + (troops.ors || 0);
}

export function formatTroops(troops) {
  if (!troops || troopTotal(troops) === 0) return 'None';
  return `${troops.officers} Off · ${troops.jcos} JCO · ${troops.ors} OR`;
}

export function formatVehicles(vehicles) {
  const parts = VEHICLE_TYPES.filter((v) => vehicles?.[v.key] > 0).map((v) => `${v.label} ×${vehicles[v.key]}`);
  return parts.length ? parts.join(' · ') : 'None';
}

export function vehicleTotal(vehicles) {
  return VEHICLE_TYPES.reduce((sum, v) => sum + (vehicles?.[v.key] || 0), 0);
}

export function getEquipmentLines(point) {
  const lines = [];
  const { drone, ew, strip, camp } = point.equipment;
  if (drone.enabled) lines.push(`Drone — ${modelLabel(DRONE_MODELS, drone.model, drone.customModel)}`);
  if (strip && strip.enabled) {
    lines.push(`T/O strip — ${strip.name || 'Unnamed strip'} · ${strip.lengthM} m · ${String(strip.headingDeg).padStart(3, '0')}° · ${strip.surface}`);
  }
  if (ew.enabled) {
    const coverage = ew.coverageEnabled ? `coverage ${ew.coverageKm} km` : 'coverage ring off';
    lines.push(`EW — ${modelLabel(EW_MODELS, ew.model, ew.customModel)} · ${coverage}`);
  }
  if (camp?.enabled) {
    const cap = camp.capacity > 0 ? `capacity ${camp.capacity}` : '';
    const wep = camp.weapons ? `weapons ${camp.weapons}` : '';
    const note = camp.notes ? `notes: ${camp.notes}` : '';
    lines.push(`Camp — ${camp.name} · ${cap} · ${wep} · ${note}`);
  }
  return lines.length ? lines : ['None'];
}

export function getCommsText(point, library) {
  if (!point.comms?.length) return 'None';
  return point.comms.map((c) => `${deviceName(c.deviceId, library)} ×${c.qty}`).join(' · ');
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export function validateCommander(commander) {
  const errors = {};
  if (!commander?.rank) errors.commanderRank = 'Select the commander’s rank.';
  const name = String(commander?.name || '').trim();
  if (!name) errors.commanderName = 'Commander’s full name is required.';
  else if (name.length < 2) errors.commanderName = 'Enter the commander’s full name (at least 2 characters).';
  else if (!/\p{L}/u.test(name)) errors.commanderName = 'Name must include letters.';
  return errors;
}

/** Validate the point draft (without coordinates). Returns {field: message}. */
export function validatePointDraft(draft, options = {}) {
  const errors = {};
  if (options.requireCommander !== false) Object.assign(errors, validateCommander(draft.commander));

  const hasDrone = draft.droneEnabled;
  const hasEw = draft.ewEnabled;
  const hasCamp = draft.campEnabled;
  const hasTroops = troopTotal(draft.troops || {}) > 0;
  const hasVehicles = vehicleTotal(draft.vehicles || {}) > 0;
  const hasComms = Array.isArray(draft.comms) && draft.comms.length > 0;

  if (!hasDrone && !hasEw && !hasCamp && !hasTroops && !hasVehicles && !hasComms) {
    errors.assets = 'Add at least one asset: equipment, troops, vehicles, or a means of communication.';
  }
  if (hasCamp) {
    if (!String(draft.campName || '').trim()) {
      errors.campName = 'Specify the camp name.';
    }
  }
  if (hasDrone) {
    if (draft.droneModel === 'custom' && !String(draft.droneCustom || '').trim()) {
      errors.droneModel = 'Specify the drone model.';
    }
    if (draft.stripEnabled) {
      const len = Number(draft.stripLengthM);
      if (!Number.isFinite(len) || len < 10 || len > 6000) {
        errors.stripLengthM = 'Strip length must be between 10 and 6000 m.';
      }
      const heading = Number(draft.stripHeadingDeg);
      if (!Number.isFinite(heading) || heading < 0 || heading > 359) {
        errors.stripHeadingDeg = 'Heading must be between 000° and 359°.';
      }
    }
  }
  if (hasEw) {
    if (draft.ewModel === 'custom' && !String(draft.ewCustom || '').trim()) {
      errors.ewModel = 'Specify the EW system.';
    }
    if (draft.coverageEnabled) {
      const km = Number(draft.coverageKm);
      if (!Number.isFinite(km) || km < 0.1 || km > 300) {
        errors.coverageKm = 'Coverage radius must be between 0.1 and 300 km.';
      }
    }
  }
  if (draft.comms?.length) {
    const invalid = draft.comms.some((c) => !c.deviceId || !(Number(c.qty) >= 1));
    if (invalid) errors.comms = 'Each comms row needs a device and a quantity of at least 1.';
  }
  return errors;
}

export function firstError(errors) {
  const keys = Object.keys(errors);
  return keys.length ? { field: keys[0], message: errors[keys[0]] } : null;
}

/* ------------------------------------------------------------------ */
/* Sanitising / normalising plans                                      */
/* ------------------------------------------------------------------ */

function sanitizeCommander(raw) {
  return { rank: typeof raw?.rank === 'string' ? raw.rank : '', name: typeof raw?.name === 'string' ? raw.name.trim() : '' };
}

function sanitizeDevices(rawDevices) {
  const list = [];
  const seenIds = new Set();
  const seenNames = new Set();
  const source = Array.isArray(rawDevices) ? rawDevices : [];
  for (const item of source) {
    if (!item || typeof item.name !== 'string' || !item.name.trim()) continue;
    const name = item.name.trim().slice(0, 60);
    if (seenNames.has(name.toLowerCase())) continue;
    let id = typeof item.id === 'string' && item.id ? item.id : uid('dev');
    if (seenIds.has(id)) id = uid('dev');
    seenIds.add(id);
    seenNames.add(name.toLowerCase());
    list.push({ id, name, builtin: Boolean(item.builtin) });
  }
  for (const builtin of BUILTIN_DEVICES) {
    if (!seenNames.has(builtin.name.toLowerCase())) {
      list.push({ ...builtin });
      seenNames.add(builtin.name.toLowerCase());
      seenIds.add(builtin.id);
    }
  }
  return list;
}

function sanitizePoint(raw, fallbackId) {
  if (!raw || !isValidLatLng(Number(raw.lat), Number(raw.lng))) return null;
  const equip = raw.equipment || {};
  const drone = equip.drone || {};
  const ew = equip.ew || {};
  const strip = equip.strip || {};
  const camp = equip.camp || {};
  const troops = raw.troops || {};
  const vehicles = raw.vehicles || {};
  const comms = Array.isArray(raw.comms)
    ? raw.comms
      .filter((c) => c && typeof c.deviceId === 'string' && Number(c.qty) >= 1)
      .map((c) => ({ deviceId: c.deviceId, qty: clampInt(c.qty, 1, 9999, 1) }))
    : [];

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : fallbackId,
    lat: Number(raw.lat),
    lng: Number(raw.lng),
    commander: sanitizeCommander(raw.commander),
    equipment: {
      drone: {
        enabled: Boolean(drone.enabled),
        model: DRONE_MODELS.some((m) => m.value === drone.model) ? drone.model : DRONE_MODELS[0].value,
        customModel: typeof drone.customModel === 'string' ? drone.customModel.trim().slice(0, 80) : '',
      },
      strip: {
        enabled: Boolean(strip.enabled),
        name: typeof strip.name === 'string' ? strip.name.trim().slice(0, 60) : '',
        lengthM: clampNumber(strip.lengthM, 10, 6000, 450),
        headingDeg: clampNumber(strip.headingDeg, 0, 359, 90),
        surface: STRIP_SURFACES.includes(strip.surface) ? strip.surface : STRIP_SURFACES[0],
      },
      ew: {
        enabled: Boolean(ew.enabled),
        model: EW_MODELS.some((m) => m.value === ew.model) ? ew.model : EW_MODELS[0].value,
        customModel: typeof ew.customModel === 'string' ? ew.customModel.trim().slice(0, 80) : '',
        coverageEnabled: ew.coverageEnabled !== false,
        coverageKm: clampNumber(ew.coverageKm, 0.1, 300, 15),
      },
      camp: {
        enabled: Boolean(camp.enabled),
        name: typeof camp.name === 'string' ? camp.name.trim().slice(0, 60) : '',
        capacity: clampNumber(camp.capacity, 0, 99999, 0),
        weapons: typeof camp.weapons === 'string' ? camp.weapons.trim().slice(0, 120) : '',
        notes: typeof camp.notes === 'string' ? camp.notes.trim().slice(0, 160) : '',
      },
    },
    troops: {
      officers: clampInt(troops.officers, 0, 9999, 0),
      jcos: clampInt(troops.jcos, 0, 9999, 0),
      ors: clampInt(troops.ors, 0, 99999, 0),
      callsigns: typeof troops.callsigns === 'string' ? troops.callsigns.trim().slice(0, 120) : '',
    },
    vehicles: {
      jeep: clampInt(vehicles.jeep, 0, 9999, 0),
      pickup: clampInt(vehicles.pickup, 0, 9999, 0),
      threeTon: clampInt(vehicles.threeTon, 0, 9999, 0),
      lav: clampInt(vehicles.lav, 0, 9999, 0),
    },
    comms,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

function sanitizeRoute(raw, fallbackId) {
  if (!raw) return null;
  const rawWaypoints = Array.isArray(raw.waypoints) ? raw.waypoints : [];
  const waypoints = rawWaypoints
    .map((p) => ({ lat: Number(p?.lat), lng: Number(p?.lng) }))
    .filter((p) => isValidLatLng(p.lat, p.lng));
  if (waypoints.length < 2) return null;
  const rawGeometry = Array.isArray(raw.geometry) ? raw.geometry : [];
  let geometry = rawGeometry
    .map((p) => ({ lat: Number(p?.lat), lng: Number(p?.lng) }))
    .filter((p) => isValidLatLng(p.lat, p.lng));
  if (geometry.length < 2) geometry = waypoints.map((p) => ({ ...p }));
  const fallback = straightRoute(waypoints);
  const distanceKm = Number.isFinite(Number(raw.distanceKm)) && Number(raw.distanceKm) >= 0 ? Number(raw.distanceKm) : fallback.distanceKm;
  const durationMin = Number.isFinite(Number(raw.durationMin)) && Number(raw.durationMin) >= 0 ? Number(raw.durationMin) : fallback.durationMin;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : fallbackId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : 'Unnamed route',
    waypoints,
    geometry,
    distanceKm,
    durationMin,
    source: raw.source === 'osrm' ? 'osrm' : 'straight',
    speedKmh: raw.source === 'osrm' ? null : clampNumber(raw.speedKmh, 5, 120, 40),
    commander: sanitizeCommander(raw.commander),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
  };
}

function sanitizeArea(raw, fallbackId) {
  if (!raw) return null;
  const shape = ['polygon', 'freehand', 'circle'].includes(raw.shape) ? raw.shape : 'polygon';
  const area = {
    id: typeof raw.id === 'string' && raw.id ? raw.id : fallbackId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : 'Unnamed area',
    shape,
    commander: sanitizeCommander(raw.commander),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
  };
  if (shape === 'circle') {
    const center = { lat: Number(raw.center?.lat), lng: Number(raw.center?.lng) };
    const radiusM = Number(raw.radiusM);
    if (!isValidLatLng(center.lat, center.lng) || !Number.isFinite(radiusM) || radiusM <= 0) return null;
    area.center = center;
    area.radiusM = Math.min(radiusM, 2000000);
    area.latlngs = [];
  } else {
    const latlngs = (Array.isArray(raw.latlngs) ? raw.latlngs : [])
      .map((p) => ({ lat: Number(p?.lat), lng: Number(p?.lng) }))
      .filter((p) => isValidLatLng(p.lat, p.lng));
    if (latlngs.length < 3) return null;
    area.latlngs = latlngs;
    area.center = null;
    area.radiusM = 0;
  }
  return area;
}

/**
 * Validate and normalise an uploaded plan object. Throws a descriptive Error
 * when the file is not a usable Mission Planner plan.
 */
export function normalizePlan(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('This file does not contain a Mission Planner plan.');
  }
  const version = Number(raw.version ?? 1);
  if (!Number.isFinite(version) || version < 1) throw new Error('The plan has an invalid version number.');
  if (version > PLAN_VERSION) throw new Error(`This plan was saved by a newer version (v${version}). Update the app before loading it.`);
  if (!Array.isArray(raw.points) && !Array.isArray(raw.routes) && !Array.isArray(raw.areas)) {
    throw new Error('The JSON file has no points, routes, or areas. It is not a valid plan.');
  }

  const state = createInitialState();
  state.version = PLAN_VERSION;
  state.deviceLibrary = sanitizeDevices(raw.deviceLibrary);

  const usedIds = new Set();
  const claimId = (prefix, wanted) => {
    let id = typeof wanted === 'string' && wanted ? wanted : nextEntityId(state, prefix);
    if (usedIds.has(id)) id = nextEntityId(state, prefix);
    usedIds.add(id);
    return id;
  };

  // Pre-scan IDs so nextEntityId does not collide with later items.
  for (const p of raw.points || []) if (p?.id) usedIds.add(p.id);
  for (const r of raw.routes || []) if (r?.id) usedIds.add(r.id);
  for (const a of raw.areas || []) if (a?.id) usedIds.add(a.id);
  usedIds.clear();

  const points = [];
  const routeList = [];
  const areaList = [];

  for (const item of Array.isArray(raw.points) ? raw.points : []) {
    const point = sanitizePoint(item, nextEntityId(state, 'P'));
    if (!point) continue;
    point.id = claimId('P', item.id);
    // Remove comms that reference devices missing from the library.
    const deviceIds = new Set(state.deviceLibrary.map((d) => d.id));
    point.comms = point.comms.filter((c) => deviceIds.has(c.deviceId));
    points.push(point);
    state.points = points;
  }
  for (const item of Array.isArray(raw.routes) ? raw.routes : []) {
    const route = sanitizeRoute(item, nextEntityId(state, 'R'));
    if (!route) continue;
    route.id = claimId('R', item.id);
    routeList.push(route);
    state.routes = routeList;
  }
  for (const item of Array.isArray(raw.areas) ? raw.areas : []) {
    const area = sanitizeArea(item, nextEntityId(state, 'A'));
    if (!area) continue;
    area.id = claimId('A', item.id);
    areaList.push(area);
    state.areas = areaList;
  }

  const map = raw.map || {};
  const center = Array.isArray(map.center) ? map.center.map(Number) : null;
  if (center && center.length === 2 && isValidLatLng(center[0], center[1])) state.map.center = center;
  if (Number.isFinite(Number(map.zoom))) state.map.zoom = clampNumber(map.zoom, 2, 20, DEFAULT_MAP.zoom);
  if (map.layer && TILE_LAYERS[map.layer]) state.map.layer = map.layer;
  state.map.hybrid = Boolean(map.hybrid) && state.map.layer === 'satellite';
  state.updatedAt = new Date().toISOString();
  return state;
}

/** Build the versioned JSON object written by "Save plan". */
export function buildPlanObject(state) {
  return {
    app: APP_NAME,
    version: PLAN_VERSION,
    savedAt: new Date().toISOString(),
    map: {
      center: [Number(state.map.center[0]), Number(state.map.center[1])],
      zoom: Number(state.map.zoom),
      layer: state.map.layer,
      hybrid: Boolean(state.map.hybrid),
    },
    points: deepClone(state.points),
    routes: deepClone(state.routes),
    areas: deepClone(state.areas),
    deviceLibrary: deepClone(state.deviceLibrary),
  };
}

/**
 * Merge an uploaded plan into the current workspace. Every incoming entity
 * gets a fresh, non-colliding ID; comms device references are remapped.
 */
export function mergePlans(current, incoming) {
  const out = deepClone(current);
  const stats = { points: 0, routes: 0, areas: 0, devices: 0 };
  const deviceMap = new Map();
  const byName = new Map(out.deviceLibrary.map((d) => [d.name.toLowerCase(), d]));

  for (const rawDevice of incoming.deviceLibrary || []) {
    const name = String(rawDevice.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (byName.has(key)) {
      deviceMap.set(rawDevice.id, byName.get(key).id);
      continue;
    }
    let newId = rawDevice.id;
    if (!newId || out.deviceLibrary.some((d) => d.id === newId)) newId = uid('dev');
    const device = { id: newId, name, builtin: Boolean(rawDevice.builtin) };
    out.deviceLibrary.push(device);
    byName.set(key, device);
    deviceMap.set(rawDevice.id, newId);
    stats.devices++;
  }

  for (const p of incoming.points || []) {
    const copy = deepClone(p);
    copy.id = nextEntityId(out, 'P');
    copy.comms = (copy.comms || [])
      .map((c) => ({ deviceId: deviceMap.get(c.deviceId) || c.deviceId, qty: c.qty }))
      .filter((c) => out.deviceLibrary.some((d) => d.id === c.deviceId));
    copy.createdAt = new Date().toISOString();
    copy.updatedAt = copy.createdAt;
    out.points.push(copy);
    stats.points++;
  }
  for (const r of incoming.routes || []) {
    const copy = deepClone(r);
    copy.id = nextEntityId(out, 'R');
    copy.createdAt = new Date().toISOString();
    out.routes.push(copy);
    stats.routes++;
  }
  for (const a of incoming.areas || []) {
    const copy = deepClone(a);
    copy.id = nextEntityId(out, 'A');
    copy.createdAt = new Date().toISOString();
    out.areas.push(copy);
    stats.areas++;
  }
  out.updatedAt = new Date().toISOString();
  return { state: out, stats };
}

/* ------------------------------------------------------------------ */
/* Hover summaries & report helpers                                    */
/* ------------------------------------------------------------------ */

function coordinateRows(lat, lng, latLabel = 'Lat / Lon') {
  return [
    { label: latLabel, value: formatLatLonPlain(lat, lng) },
    { label: '8-digit grid', value: formatMgrs(lat, lng), mono: true },
  ];
}

/** Clean summary used by map hover cards, list cards and report footers. */
export function summarizeEntity(kind, entity, library) {
  if (kind === 'point') {
    const p = entity;
    const type = getPointType(p);
    const rows = [
      { label: 'Commander', value: formatCommander(p.commander) },
    ];
    if (p.troops.callsigns) rows.push({ label: 'Callsigns', value: p.troops.callsigns });
    rows.push({ label: 'Troops', value: formatTroops(p.troops) });
    rows.push({ label: 'Vehicles', value: formatVehicles(p.vehicles) });
    const equipment = getEquipmentLines(p);
    if (equipment[0] !== 'None') rows.push({ label: 'Equipment', value: equipment.join('\n') });
    rows.push({ label: 'Comms', value: getCommsText(p, library) });
    rows.push(...coordinateRows(p.lat, p.lng, 'Position'));
    return { kind, kicker: 'Deployment Point', title: `${type} · ${p.id}`, commander: formatCommander(p.commander), rows };
  }

  if (kind === 'strip') {
    const strip = entity.equipment.strip;
    return {
      kind,
      kicker: 'Take-off / Landing Strip',
      title: `${strip.name || 'Landing strip'} · ${entity.id}`,
      commander: formatCommander(entity.commander),
      rows: [
        { label: 'Commander', value: formatCommander(entity.commander) },
        { label: 'Parent asset', value: `${getPointType(entity)} · ${entity.id}` },
        { label: 'Heading', value: `${String(strip.headingDeg).padStart(3, '0')}°` },
        { label: 'Length', value: `${strip.lengthM} m` },
        { label: 'Surface', value: strip.surface },
        ...coordinateRows(entity.lat, entity.lng, 'Position'),
      ],
    };
  }

  if (kind === 'coverage') {
    const ew = entity.equipment.ew;
    return {
      kind,
      kicker: 'EW Coverage Radius',
      title: `${ew.coverageKm} km ring · ${entity.id}`,
      commander: formatCommander(entity.commander),
      rows: [
        { label: 'Commander', value: formatCommander(entity.commander) },
        { label: 'EW system', value: modelLabel(EW_MODELS, ew.model, ew.customModel) },
        { label: 'Radius', value: `${ew.coverageKm} km` },
        { label: 'Coverage area', value: `${(Math.PI * ew.coverageKm * ew.coverageKm).toFixed(1)} km²` },
        ...coordinateRows(entity.lat, entity.lng, 'Centre'),
      ],
    };
  }

  if (kind === 'route') {
    const r = entity;
    const start = r.waypoints[0];
    const end = r.waypoints[r.waypoints.length - 1];
    return {
      kind,
      kicker: 'Route',
      title: `${r.name} · ${r.id}`,
      commander: formatCommander(r.commander),
      rows: [
        { label: 'Commander', value: formatCommander(r.commander) },
        { label: 'Waypoints', value: `${r.waypoints.length} (start, ${Math.max(0, r.waypoints.length - 2)} stop${r.waypoints.length - 2 === 1 ? '' : 's'}, destination)` },
        { label: 'Distance', value: formatDistance(r.distanceKm), strong: true },
        { label: 'Est. travel time', value: formatDuration(r.durationMin), strong: true },
        { label: 'Routing', value: r.source === 'osrm' ? 'OSRM road route' : `Straight-line estimate (${r.speedKmh || 40} km/h)` },
        { label: 'Start', value: `${formatLatLonPlain(start.lat, start.lng)}\n${formatMgrs(start.lat, start.lng)}`, mono: true },
        { label: 'Destination', value: `${formatLatLonPlain(end.lat, end.lng)}\n${formatMgrs(end.lat, end.lng)}`, mono: true },
      ],
    };
  }

  // area
  const a = entity;
  const nameMap = { polygon: 'Polygon', freehand: 'Freehand shape', circle: 'Circle' };
  let centre;
  let geometry;
  if (a.shape === 'circle') {
    centre = a.center;
    geometry = `Radius ${formatDistance(a.radiusM / 1000)} · area ${(Math.PI * (a.radiusM / 1000) ** 2).toFixed(2)} km²`;
  } else {
    centre = polygonCentroid(a.latlngs);
    geometry = `${a.latlngs.length} vertices · area ${polygonAreaKm2(a.latlngs).toFixed(2)} km²`;
  }
  return {
    kind,
    kicker: 'Area of Operations',
    title: `${a.name} · ${a.id}`,
    commander: formatCommander(a.commander),
    rows: [
      { label: 'Commander', value: formatCommander(a.commander) },
      { label: 'Shape', value: nameMap[a.shape] },
      { label: 'Geometry', value: geometry },
      ...coordinateRows(centre.lat, centre.lng, a.shape === 'circle' ? 'Centre' : 'Centroid'),
    ],
  };
}

/** Aggregated workspace totals for the Plotted tab and report. */
export function workspaceTotals(state) {
  const totals = {
    points: state.points.length,
    routes: state.routes.length,
    areas: state.areas.length,
    officers: 0, jcos: 0, ors: 0, troops: 0,
    vehicles: { jeep: 0, pickup: 0, threeTon: 0, lav: 0 },
    drones: 0, ew: 0, strips: 0, camps: 0, routesKm: 0, routesMin: 0,
    comms: {},
  };
  for (const p of state.points) {
    totals.officers += p.troops.officers;
    totals.jcos += p.troops.jcos;
    totals.ors += p.troops.ors;
    for (const v of VEHICLE_TYPES) totals.vehicles[v.key] += p.vehicles[v.key];
    if (p.equipment.drone.enabled) totals.drones++;
    if (p.equipment.ew.enabled) totals.ew++;
    if (p.equipment.drone.enabled && p.equipment.strip.enabled) totals.strips++;
    if (p.equipment.camp?.enabled) totals.camps++;
    if (p.equipment.ew.enabled && p.equipment.ew.coverageEnabled) totals.totalsCoverage = (totals.totalsCoverage || 0) + p.equipment.ew.coverageKm;
    for (const c of p.comms) totals.comms[c.deviceId] = (totals.comms[c.deviceId] || 0) + c.qty;
  }
  totals.troops = totals.officers + totals.jcos + totals.ors;
  for (const r of state.routes) {
    totals.routesKm += r.distanceKm;
    totals.routesMin += r.durationMin;
  }
  totals.vehicleCount = vehicleTotal(totals.vehicles);
  totals.commsCount = Object.values(totals.comms).reduce((a, b) => a + b, 0);
  return totals;
}
