/**
 * Coordinate & geometry helpers for Mission Planner (BANTMIC).
 *
 * MGRS / UTM conversion is adapted from the MIT-licensed `mgrs` package
 * (proj4js/mgrs). WGS84 is used throughout. The app's "8-digit grid" is an
 * MGRS reference with 4 easting digits + 4 northing digits (10 m precision),
 * for example: 46Q JL 2340 0648.
 */

const NUM_100K_SETS = 6;
const SET_ORIGIN_COLUMN_LETTERS = 'AJSAJS';
const SET_ORIGIN_ROW_LETTERS = 'AFAFAF';
const CHAR_A = 65;
const CHAR_I = 73;
const CHAR_O = 79;
const CHAR_V = 86;
const CHAR_Z = 90;

const MIN_NORTHING = {
  C: 1100000, D: 2000000, E: 2800000, F: 3700000, G: 4600000, H: 5500000,
  J: 6400000, K: 7300000, L: 8200000, M: 9100000, N: 0, P: 800000,
  Q: 1700000, R: 2600000, S: 3500000, T: 4400000, U: 5300000, V: 6200000,
  W: 7000000, X: 7900000,
};

const toRad = (deg) => (deg * Math.PI) / 180;
const toDeg = (rad) => (rad * 180) / Math.PI;

/* ------------------------------------------------------------------ */
/* Validation and formatting                                           */
/* ------------------------------------------------------------------ */

export function isValidLatLng(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

export function formatLatLon(lat, lng, decimals = 5) {
  if (!isValidLatLng(lat, lng)) return '—';
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(decimals)}° ${ns}, ${Math.abs(lng).toFixed(decimals)}° ${ew}`;
}

export function formatLatLonPlain(lat, lng, decimals = 5) {
  if (!isValidLatLng(lat, lng)) return '—';
  return `${lat.toFixed(decimals)}, ${lng.toFixed(decimals)}`;
}

/* ------------------------------------------------------------------ */
/* UTM / MGRS                                                          */
/* ------------------------------------------------------------------ */

function letterDesignator(lat) {
  if (lat > 84 || lat < -80) return 'Z';
  if (lat >= 72) return 'X';
  const bands = 'CDEFGHJKLMNPQRSTUVWXX';
  return bands[Math.floor((lat + 80) / 8)];
}

function latLonToUtm(lat, lng) {
  const a = 6378137.0;
  // WGS84 eccentricity squared (rounded value matches the reference mgrs lib)
  const eccSquared = 0.00669438;
  const k0 = 0.9996;
  const latRad = toRad(lat);
  let zone = Math.floor((lng + 180) / 6) + 1;
  if (lng === 180) zone = 60;

  // Norway exception
  if (lat >= 56 && lat < 64 && lng >= 3 && lng < 12) zone = 32;
  // Svalbard exceptions
  if (lat >= 72 && lat < 84) {
    if (lng >= 0 && lng < 9) zone = 31;
    else if (lng >= 9 && lng < 21) zone = 33;
    else if (lng >= 21 && lng < 33) zone = 35;
    else if (lng >= 33 && lng < 42) zone = 37;
  }

  const longOriginRad = toRad((zone - 1) * 6 - 180 + 3);
  const lonRad = toRad(lng);
  const eccPrimeSquared = eccSquared / (1 - eccSquared);
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const tanLat = Math.tan(latRad);
  const N = a / Math.sqrt(1 - eccSquared * sinLat * sinLat);
  const T = tanLat * tanLat;
  const C = eccPrimeSquared * cosLat * cosLat;
  const A = cosLat * (lonRad - longOriginRad);

  const e2 = eccSquared;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const M = a * (
    (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * latRad
    - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * latRad)
    + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * latRad)
    - (35 * e6 / 3072) * Math.sin(6 * latRad)
  );

  let easting = k0 * N * (
    A + ((1 - T + C) * A ** 3) / 6
    + ((5 - 18 * T + T * T + 72 * C - 58 * eccPrimeSquared) * A ** 5) / 120
  ) + 500000;

  let northing = k0 * (
    M + N * tanLat * (
      A ** 2 / 2
      + ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24
      + ((61 - 58 * T + T * T + 600 * C - 330 * eccPrimeSquared) * A ** 6) / 720
    )
  );
  if (lat < 0) northing += 10000000;

  return {
    easting: Math.round(easting),
    northing: Math.round(northing),
    zoneNumber: zone,
    zoneLetter: letterDesignator(lat),
  };
}

function get100kSetForZone(zone) {
  const set = zone % NUM_100K_SETS;
  return set === 0 ? NUM_100K_SETS : set;
}

function get100kLetters(easting, northing, zone) {
  const set = get100kSetForZone(zone);
  const index = set - 1;
  const colOrigin = SET_ORIGIN_COLUMN_LETTERS.charCodeAt(index);
  const rowOrigin = SET_ORIGIN_ROW_LETTERS.charCodeAt(index);
  const column = Math.floor(easting / 100000);
  const row = Math.floor(northing / 100000) % 20;

  let colInt = colOrigin + column - 1;
  let rowInt = rowOrigin + row;
  let rollover = false;

  if (colInt > CHAR_Z) {
    colInt = colInt - CHAR_Z + CHAR_A - 1;
    rollover = true;
  }
  if (colInt === CHAR_I || (colOrigin < CHAR_I && colInt > CHAR_I) || ((colInt > CHAR_I || colOrigin < CHAR_I) && rollover)) colInt++;
  if (colInt === CHAR_O || (colOrigin < CHAR_O && colInt > CHAR_O) || ((colInt > CHAR_O || colOrigin < CHAR_O) && rollover)) {
    colInt++;
    if (colInt === CHAR_I) colInt++;
  }
  if (colInt > CHAR_Z) colInt = colInt - CHAR_Z + CHAR_A - 1;

  if (rowInt > CHAR_V) {
    rowInt = rowInt - CHAR_V + CHAR_A - 1;
    rollover = true;
  } else {
    rollover = false;
  }
  if ((rowInt === CHAR_I || (rowOrigin < CHAR_I && rowInt > CHAR_I)) || ((rowInt > CHAR_I || rowOrigin < CHAR_I) && rollover)) rowInt++;
  if ((rowInt === CHAR_O || (rowOrigin < CHAR_O && rowInt > CHAR_O)) || ((rowInt > CHAR_O || rowOrigin < CHAR_O) && rollover)) {
    rowInt++;
    if (rowInt === CHAR_I) rowInt++;
  }
  if (rowInt > CHAR_V) rowInt = rowInt - CHAR_V + CHAR_A - 1;

  return String.fromCharCode(colInt) + String.fromCharCode(rowInt);
}

/** Return compact MGRS, e.g. 46QJL23400648 (digits = precision per axis). */
export function latLngToMgrs(lat, lng, digits = 4) {
  if (!isValidLatLng(lat, lng) || lat < -80 || lat > 84) return '—';
  const utm = latLonToUtm(lat, lng);
  const se = String(utm.easting).padStart(6, '0');
  const sn = String(utm.northing).padStart(7, '0');
  const east = se.substring(se.length - 5, se.length - 5 + digits);
  const north = sn.substring(sn.length - 5, sn.length - 5 + digits);
  return `${utm.zoneNumber}${utm.zoneLetter}${get100kLetters(utm.easting, utm.northing, utm.zoneNumber)}${east}${north}`;
}

/** Return readable 8-digit grid reference, e.g. "46Q JL 2340 0648". */
export function formatMgrs(lat, lng, digits = 4) {
  const compact = latLngToMgrs(lat, lng, digits);
  if (compact === '—') return '—';
  const match = compact.match(/^(\d{1,2}[C-X])([A-Z]{2})(\d+)$/);
  if (!match) return compact;
  const body = match[3];
  const half = body.length / 2;
  return `${match[1]} ${match[2]} ${body.slice(0, half)} ${body.slice(half)}`;
}

function eastingFromChar(letter, set) {
  let cur = SET_ORIGIN_COLUMN_LETTERS.charCodeAt(set - 1);
  let value = 100000;
  let rewound = false;
  const target = letter.charCodeAt(0);
  while (cur !== target) {
    cur++;
    if (cur === CHAR_I) cur++;
    if (cur === CHAR_O) cur++;
    if (cur > CHAR_Z) {
      if (rewound) throw new Error('Invalid MGRS column letter');
      cur = CHAR_A;
      rewound = true;
    }
    value += 100000;
    if (value > 900000) throw new Error('Invalid MGRS column letter');
  }
  return value;
}

function northingFromChar(letter, set) {
  if (letter > 'V') throw new Error('Invalid MGRS row letter');
  let cur = SET_ORIGIN_ROW_LETTERS.charCodeAt(set - 1);
  let value = 0;
  let rewound = false;
  const target = letter.charCodeAt(0);
  while (cur !== target) {
    cur++;
    if (cur === CHAR_I) cur++;
    if (cur === CHAR_O) cur++;
    if (cur > CHAR_V) {
      if (rewound) throw new Error('Invalid MGRS row letter');
      cur = CHAR_A;
      rewound = true;
    }
    value += 100000;
    if (value > 2000000) throw new Error('Invalid MGRS row letter');
  }
  return value;
}

function utmToLatLon(utm) {
  const a = 6378137.0;
  const eccSquared = 0.00669438;
  const k0 = 0.9996;
  const zoneNumber = utm.zoneNumber;
  const zoneLetter = utm.zoneLetter;
  if (zoneNumber < 1 || zoneNumber > 60) throw new Error('Invalid UTM zone');

  const x = utm.easting - 500000;
  let y = utm.northing;
  if (zoneLetter < 'N') y -= 10000000;

  const longOrigin = (zoneNumber - 1) * 6 - 180 + 3;
  const eccPrimeSquared = eccSquared / (1 - eccSquared);
  const e1 = (1 - Math.sqrt(1 - eccSquared)) / (1 + Math.sqrt(1 - eccSquared));
  const e4 = eccSquared * eccSquared;
  const e6 = e4 * eccSquared;

  const M = y / k0;
  const mu = M / (a * (1 - eccSquared / 4 - 3 * e4 / 64 - 5 * e6 / 256));
  const phi1 = mu
    + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
    + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu)
    + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);

  const sinPhi = Math.sin(phi1);
  const cosPhi = Math.cos(phi1);
  const tanPhi = Math.tan(phi1);
  const N1 = a / Math.sqrt(1 - eccSquared * sinPhi * sinPhi);
  const T1 = tanPhi * tanPhi;
  const C1 = eccPrimeSquared * cosPhi * cosPhi;
  const R1 = (a * (1 - eccSquared)) / (1 - eccSquared * sinPhi * sinPhi) ** 1.5;
  const D = x / (N1 * k0);
  const D2 = D * D;
  const D3 = D2 * D;
  const D4 = D2 * D2;
  const D5 = D4 * D;
  const D6 = D4 * D2;

  const lat = phi1 - (N1 * tanPhi / R1) * (
    D2 / 2
    - ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * eccPrimeSquared) * D4) / 24
    + ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * eccPrimeSquared - 3 * C1 * C1) * D6) / 720
  );
  const lon = toRad(longOrigin) + (
    D - ((1 + 2 * T1 + C1) * D3) / 6
    + ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * eccPrimeSquared + 24 * T1 * T1) * D5) / 120
  ) / cosPhi;

  return { lat: toDeg(lat), lng: toDeg(lon) };
}

/**
 * Parse an MGRS reference. Accepts the 8-digit (10 m) references produced by
 * this app and other standard MGRS precisions (1-5 digits per axis).
 */
export function parseMgrs(input) {
  if (typeof input !== 'string') return null;
  const compact = input.toUpperCase().replace(/[\s-]+/g, '');
  const match = compact.match(/^(\d{1,2})([C-X])([A-Z]{2})(\d*)$/);
  if (!match) return null;
  const zoneNumber = Number(match[1]);
  const zoneLetter = match[2];
  const letters = match[3];
  const body = match[4];
  if (zoneNumber < 1 || zoneNumber > 60) return null;
  if (zoneLetter === 'I' || zoneLetter === 'O' || !MIN_NORTHING[zoneLetter] && MIN_NORTHING[zoneLetter] !== 0) return null;
  if (body.length % 2 !== 0) return null;
  const half = body.length / 2;
  if (letters[0] === 'I' || letters[0] === 'O' || letters[1] === 'I' || letters[1] === 'O') return null;

  try {
    const set = get100kSetForZone(zoneNumber);
    const east100k = eastingFromChar(letters[0], set);
    let north100k = northingFromChar(letters[1], set);
    const minNorthing = MIN_NORTHING[zoneLetter];
    while (north100k < minNorthing) north100k += 2000000;

    const unit = 100000 / 10 ** half;
    const easting = east100k + (half ? Number(body.slice(0, half)) * unit : 0);
    const northing = north100k + (half ? Number(body.slice(half)) * unit : 0);
    const latlng = utmToLatLon({ easting, northing, zoneNumber, zoneLetter });
    return isValidLatLng(latlng.lat, latlng.lng) ? latlng : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Free-form coordinate input                                          */
/* ------------------------------------------------------------------ */

export function parseLatLon(input) {
  if (typeof input !== 'string') return null;
  let text = input.trim().toUpperCase().replace(/°/g, ' ');
  // Support "23.81 N, 90.41 E" and "23.81, 90.41"
  let m = text.match(/^(-?\d+(?:\.\d+)?)\s*([NS])?\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*([EW])?$/);
  if (m) {
    let lat = Number(m[1]);
    let lng = Number(m[3]);
    if (m[2] === 'S') lat = -Math.abs(lat);
    if (m[4] === 'W') lng = -Math.abs(lng);
    return isValidLatLng(lat, lng) ? { lat, lng } : null;
  }
  // Support "N 23.81 E 90.41"
  m = text.match(/^([NS])\s*(\d+(?:\.\d+)?)\s*[, ]\s*([EW])\s*(\d+(?:\.\d+)?)$/);
  if (m) {
    const lat = (m[1] === 'S' ? -1 : 1) * Number(m[2]);
    const lng = (m[3] === 'W' ? -1 : 1) * Number(m[4]);
    return isValidLatLng(lat, lng) ? { lat, lng } : null;
  }
  return null;
}

/** Parse either Lat/Lon or MGRS; returns { lat, lng, format } or null. */
export function parseCoordinateInput(input) {
  const latlng = parseLatLon(input);
  if (latlng) return { ...latlng, format: 'latlon' };
  // Only try MGRS when the string starts with a zone number.
  if (/^\s*\d/.test(input || '')) {
    const mgrs = parseMgrs(input);
    if (mgrs) return { ...mgrs, format: 'mgrs' };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Distance, bearing & area helpers                                    */
/* ------------------------------------------------------------------ */

export function haversineKm(a, b) {
  const R = 6371.0088;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Destination point from origin given initial bearing (degrees) and distance (m). */
export function destinationPoint(origin, bearingDeg, distanceM) {
  const R = 6371008.8;
  const d = distanceM / R;
  const brng = toRad(bearingDeg);
  const lat1 = toRad(origin.lat);
  const lng1 = toRad(origin.lng);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng));
  const lng2 = lng1 + Math.atan2(Math.sin(brng) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  // Normalise longitude to [-180, 180]
  let lng = toDeg(lng2);
  lng = ((((lng + 180) % 360) + 360) % 360) - 180;
  return { lat: toDeg(lat2), lng };
}

function localProject(points) {
  const ref = points[0];
  const lat0 = toRad(ref.lat);
  const R = 6378137;
  return {
    xy: points.map((p) => ({
      x: toRad(p.lng - ref.lng) * R * Math.cos(lat0),
      y: toRad(p.lat - ref.lat) * R,
    })),
    ref,
  };
}

/** Approximate planar area in km² for a small tactical polygon. */
export function polygonAreaKm2(points) {
  if (!Array.isArray(points) || points.length < 3) return 0;
  const { xy } = localProject(points);
  let sum = 0;
  for (let i = 0; i < xy.length; i++) {
    const a = xy[i];
    const b = xy[(i + 1) % xy.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2 / 1e6;
}

/** Label point for a polygon; area-weighted when possible, otherwise vertex mean. */
export function polygonCentroid(points) {
  if (!Array.isArray(points) || !points.length) return null;
  if (points.length < 3) {
    return {
      lat: points.reduce((s, p) => s + p.lat, 0) / points.length,
      lng: points.reduce((s, p) => s + p.lng, 0) / points.length,
    };
  }
  const { xy, ref } = localProject(points);
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < xy.length; i++) {
    const a = xy[i];
    const b = xy[(i + 1) % xy.length];
    const f = a.x * b.y - b.x * a.y;
    twiceArea += f;
    cx += (a.x + b.x) * f;
    cy += (a.y + b.y) * f;
  }
  if (Math.abs(twiceArea) < 1e-6) {
    return {
      lat: points.reduce((s, p) => s + p.lat, 0) / points.length,
      lng: points.reduce((s, p) => s + p.lng, 0) / points.length,
    };
  }
  cx /= 3 * twiceArea;
  cy /= 3 * twiceArea;
  const lat = ref.lat + toDeg(cy / 6378137);
  const lng = ref.lng + toDeg(cx / (6378137 * Math.cos(toRad(ref.lat))));
  return { lat, lng };
}
