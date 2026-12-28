/**
 * Route calculation. Uses the public OSRM demo server when available and
 * falls back to a straight-line estimate so planning never dead-ends offline.
 */
import { haversineKm } from './coords.js';

const OSRM_BASE = 'https://router.project-osrm.org/route/v1/driving';
const DEFAULT_FALLBACK_SPEED_KMH = 40;

/** Straight-line route estimate with a configurable average speed. */
export function straightRoute(waypoints, speedKmh = DEFAULT_FALLBACK_SPEED_KMH) {
  let distance = 0;
  for (let i = 1; i < waypoints.length; i++) {
    distance += haversineKm(waypoints[i - 1], waypoints[i]);
  }
  const geometry = waypoints.map((p) => ({ lat: p.lat, lng: p.lng }));
  return {
    geometry,
    distanceKm: distance,
    durationMin: (distance / speedKmh) * 60,
    source: 'straight',
    speedKmh,
  };
}

/**
 * Fetch a road route from OSRM. Never rejects for network/API failures;
 * instead returns a straight-line result with `fallbackReason` set.
 */
export async function calculateRoute(waypoints, options = {}) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) {
    throw new Error('A route needs at least a start point and a destination.');
  }
  const timeoutMs = options.timeoutMs ?? 9000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const coordString = waypoints
    .map((p) => `${Number(p.lng).toFixed(6)},${Number(p.lat).toFixed(6)}`)
    .join(';');

  try {
    const url = `${OSRM_BASE}/${coordString}?overview=full&geometries=geojson&steps=false&alternatives=false`;
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`OSRM responded with HTTP ${response.status}`);
    const data = await response.json();
    if (data.code !== 'Ok' || !Array.isArray(data.routes) || !data.routes[0]) {
      throw new Error(data.message || 'No road route found');
    }
    const route = data.routes[0];
    const coordinates = route.geometry?.coordinates || [];
    if (coordinates.length < 2) throw new Error('OSRM returned an empty geometry');
    return {
      geometry: coordinates.map(([lng, lat]) => ({ lat, lng })),
      distanceKm: route.distance / 1000,
      durationMin: route.duration / 60,
      source: 'osrm',
      speedKmh: null,
      fallbackReason: null,
    };
  } catch (error) {
    const isAbort = error?.name === 'AbortError';
    const fallback = straightRoute(waypoints);
    fallback.fallbackReason = isAbort ? 'Routing service timed out' : (error?.message || 'Routing service unavailable');
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

/** Human-friendly travel time. */
export function formatDuration(minutes) {
  if (!Number.isFinite(minutes)) return '—';
  if (minutes < 1) return '< 1 min';
  const total = Math.round(minutes);
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Distance label: metres under 1 km, otherwise kilometres. */
export function formatDistance(km) {
  if (!Number.isFinite(km)) return '—';
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(km < 10 ? 2 : 1)} km`;
}
