/**
 * Mission Planner (BANTMIC) — application controller.
 * Wires the deployment panel, Leaflet map, drawing tools, persistence and exports.
 */
import {
  DRONE_MODELS, EW_MODELS, STRIP_SURFACES, TILE_LAYERS, VEHICLE_TYPES,
  normalizePlan, buildPlanObject, mergePlans, createInitialState, nextEntityId, uid,
  validatePointDraft, validateCommander, commanderIsComplete, firstError,
  getPointType, getPointMarkerCategory, summarizeEntity, workspaceTotals,
  formatCommander, troopTotal, vehicleTotal, clampInt, clampNumber, escapeHtml,
} from './model.js';
import {
  formatLatLonPlain, formatMgrs, destinationPoint, haversineKm, polygonCentroid, polygonAreaKm2,
} from './coords.js';
import { calculateRoute, straightRoute, formatDistance, formatDuration } from './routing.js';
import {
  loadAutosave, saveAutosave, loadPreferences, savePreferences,
  loadSavedDeviceLibrary, saveSavedDeviceLibrary, storageAvailable,
  hashPassword,
  getFailedAttempts, incrementFailedAttempts, resetFailedAttempts,
  isLockedOut, setLockoutExpiry, clearLockout, lockoutRemainingSeconds,
  getSecurityAttempts, incrementSecurityAttempts, resetSecurityAttempts,
  isSecurityLockedOut, setSecurityLockoutExpiry, clearSecurityLockout, securityLockoutRemainingSeconds,
} from './storage.js';
import { buildReport, renderPrintReportHtml, exportWordReport, downloadBlob, fileStamp } from './exporter.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* ------------------------------------------------------------------ */
/* Application state                                                   */
/* ------------------------------------------------------------------ */

let state = createInitialState();
let commander = { rank: '', name: '' };
let prefs = { coordFormat: 'latlon', panelCollapsed: false };
let coordFormat = 'latlon';

let map = null;
let entityLayer = null;
let tempLayer = null;
let geoLayer = null;
let activeTile = null;
let hybridLayer = null;
const tileLayers = {};

let interaction = null;      // { type: 'place', draft } | { type: 'route', waypoints, token, calculating } | { type: 'area', shape, ... }
let editingPointId = null;
let pendingPoint = null;     // GPS position reserved for the next point { lat, lng, accuracy }
let draftComms = [];         // [{ deviceId, qty }] in the point form
let routeCalcSeq = 0;
let geoWatchId = null;
let locateBusy = false;
let lastCursorLatLng = null;
let autosaveTimer = null;
let modalActions = [];
let selectedAreaShape = 'polygon';

/* Auth state */
// Fresh login gate: only the built-in credentials are accepted.

// Built-in default account (password is stored only as a SHA-256 hash).
const DEFAULT_AUTH_USER = 'BANTMIC';
const DEFAULT_AUTH_HASH = 'fe0537c24790de97896992a0ce602f71c86f64732b18a96d20871a34c953d91d';

/* ------------------------------------------------------------------ */
/* Small UI helpers                                                    */
/* ------------------------------------------------------------------ */

function showToast(message, type = 'info', timeout = 4200) {
  const host = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  const icon = type === 'error' || type === 'warn' ? 'i-alert' : type === 'success' ? 'i-check' : 'i-shield';
  el.innerHTML = `<svg class="icon"><use href="#${icon}"/></svg><span>${escapeHtml(message)}</span>`;
  host.appendChild(el);
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 240);
  }, timeout);
}

function showBanner(message, actions = [], tone = 'info') {
  const el = $('#mapBanner');
  el.hidden = false;
  el.dataset.tone = tone;
  $('#mapBannerText').textContent = message;
  const host = $('#mapBannerActions');
  host.innerHTML = '';
  for (const action of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `banner-btn${action.kind === 'ghost' ? ' banner-btn--ghost' : ''}`;
    btn.textContent = action.label;
    btn.addEventListener('click', () => action.onClick?.());
    host.appendChild(btn);
  }
}

function hideBanner() {
  $('#mapBanner').hidden = true;
  $('#mapBannerActions').innerHTML = '';
}

/* ----------------------------- Modals ----------------------------- */

function openModal({ title, body, actions = [], size = '' }) {
  const root = $('#modalRoot');
  modalActions = actions;
  root.innerHTML = `
    <div class="modal-backdrop" data-modal-close></div>
    <div class="modal${size ? ` modal--${size}` : ''}" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
      <div class="modal__head">
        <h2 id="modalTitle">${escapeHtml(title)}</h2>
        <button type="button" class="icon-btn" data-modal-close aria-label="Close dialog"><svg class="icon"><use href="#i-close"/></svg></button>
      </div>
      <div class="modal__body">${body}</div>
      ${actions.length ? `<div class="modal__foot">${actions.map((a, i) => `<button type="button" class="btn btn--${a.kind || 'secondary'}" data-modal-action="${i}">${escapeHtml(a.label)}</button>`).join('')}</div>` : ''}
    </div>`;
  root.hidden = false;
}

function closeModal() {
  const root = $('#modalRoot');
  root.hidden = true;
  root.innerHTML = '';
  modalActions = [];
}

async function runModalAction(action, btn) {
  if (btn) btn.disabled = true;
  try {
    const result = action.onClick ? await action.onClick() : undefined;
    if (result === false) { if (btn) btn.disabled = false; return; }
    closeModal();
  } catch (err) {
    showToast(err?.message || 'Something went wrong.', 'error');
    if (btn) btn.disabled = false;
  }
}

function switchGuideTab(name) {
  const m = $('#modalRoot');
  $$('[data-guide-tab]', m).forEach((b) => b.classList.toggle('is-active', b.dataset.guideTab === name));
  $$('[data-guide-pane]', m).forEach((p) => { p.hidden = p.dataset.guidePane !== name; });
  const c = $('#guideContent');
  if (c) c.scrollTop = 0;
}

function openUserGuidelines() {
  const navBtn = (id, num, label) =>
    '<button type="button" class="guide__nav-btn' + (id === 'overview' ? ' is-active' : '') + '" data-guide-tab="' + id + '"><span class="guide__nav-num">' + num + '</span>' + label + '</button>';
  const pane = (id, html) =>
    '<section class="guide-pane" data-guide-pane="' + id + '"' + (id === 'overview' ? '' : ' hidden') + '>' + html + '</section>';
  const figure = (src, caption) =>
    '<figure class="guide-figure"><img src="shots/' + src + '" alt="' + caption + '" loading="lazy"><figcaption>' + caption + '</figcaption></figure>';

  const body = '<div class="guide">'
    + '<nav class="guide__nav" aria-label="Guidelines contents">'
    + '<p class="guide__nav-title">Contents</p>'
    + navBtn('overview', '1', 'Overview')
    + navBtn('setup', '2', 'Set up a mission')
    + navBtn('point', '3', 'Plot a point')
    + navBtn('route', '4', 'Plan a route')
    + navBtn('area', '5', 'Draw an area')
    + navBtn('maps', '6', 'Map &amp; layers')
    + navBtn('saved', '7', 'Save &amp; export')
    + '</nav>'
    + '<div class="guide__content" id="guideContent">'
    + pane('overview',
        '<h3>Overview</h3>'
      + '<p class="guide-lead">The Mission Planner (BANTMIC) is a tactical deployment planning tool. Plot deployment points, routes and areas of operations on a map, then export the plan as a PDF or Word briefing.</p>'
      + figure('01-overview.png', 'Main workspace: top bar, deployment panel and map')
      + '<div class="guide-cards">'
      + '<div class="guide-card"><strong>Top bar</strong><span>Coordinate format, User Guidelines, Save plan, Load plan, Word and PDF export.</span></div>'
      + '<div class="guide-card"><strong>Deployment panel</strong><span>Commander details, the Point, Route and Area tools, and the Plotted tab.</span></div>'
      + '<div class="guide-card"><strong>Map</strong><span>Click to plot, drag markers to adjust them, and switch layers from the top right.</span></div>'
      + '</div>'
      + '<p class="guide-tip"><strong>Before you start:</strong> a commander (rank and full name) is required before you can plot anything. Your draft is saved automatically in this browser.</p>'
    )
    + pane('setup',
        '<h3>Set up a mission</h3>'
      + '<ol class="guide-steps">'
      + '<li>Open the <strong>Deploy</strong> tab in the Deployment Panel. It is open by default.</li>'
      + '<li>Select the commander&rsquo;s <strong>rank</strong> from the dropdown.</li>'
      + '<li>Type the commander&rsquo;s <strong>full name</strong>.</li>'
      + '</ol>'
      + '<p>Every point, route and area you plot gets this commander attached. You can change the commander at any time. New items use the new name.</p>'
      + figure('02-commander.png', 'Commander card at the top of the Deploy tab')
    )
    + pane('point',
        '<h3>Plot a deployment point</h3>'
      + '<ol class="guide-steps">'
      + '<li>Select the <strong>Point</strong> tool in the Deploy tab.</li>'
      + '<li>Turn on <strong>Drone</strong> and/or <strong>EW Equipment</strong>. Fill in the model, strip and coverage details that appear.</li>'
      + '<li>Add <strong>troops</strong>, <strong>vehicles</strong> and <strong>communication devices</strong>. These fields are optional.</li>'
      + '<li>Click <strong>Plot on map</strong>.</li>'
      + '<li>Click the map to place the point. Drag the marker to fine-tune its position.</li>'
      + '</ol>'
      + '<div class="guide-figures">'
      + figure('03-point-assets.png', 'Point tool: turn on Drone or EW Equipment and fill the asset settings')
      + figure('03-point-form.png', 'Troops, vehicles, communication devices and Plot on map')
      + figure('04-point-map.png', 'A plotted point on the map. Hover over it to see its details')
      + '</div>'
      + '<p class="guide-tip"><strong>Tip:</strong> use <strong>Use my current location</strong> to place the point at your GPS position. Use the Plotted tab to edit or delete the point later.</p>'
    )
    + pane('route',
        '<h3>Plan a route</h3>'
      + '<ol class="guide-steps">'
      + '<li>Select the <strong>Route</strong> tool and type a route name (optional).</li>'
      + '<li>Click <strong>Start plotting route</strong>.</li>'
      + '<li>Click the map to add a start point, intermediate stops and a destination. Use <strong>Undo</strong> to remove the last waypoint.</li>'
      + '<li>Click <strong>Calculate route</strong>. The distance and estimated travel time appear in the panel.</li>'
      + '</ol>'
      + '<p>Road routing uses the free OSRM service. If OSRM is offline or slow, the app uses a straight-line distance and an ETA at 40 km/h.</p>'
      + figure('05-route.png', 'Route tool: waypoints, calculated distance and ETA, and the route on the map')
    )
    + pane('area',
        '<h3>Draw an area</h3>'
      + '<ol class="guide-steps">'
      + '<li>Select the <strong>Area / AO</strong> tool and type an area name (optional).</li>'
      + '<li>Choose <strong>Polygon</strong>, <strong>Circle</strong> or <strong>Freehand</strong>.</li>'
      + '<li>Click <strong>Draw on map</strong>, then draw the shape on the map.</li>'
      + '<li>Click <strong>Finish shape</strong> to save the area.</li>'
      + '</ol>'
      + '<p>A polygon needs at least three vertices. A circle needs a centre click and a radius click. A freehand shape needs a click and drag.</p>'
      + figure('06-area.png', 'Area tool: a drawn polygon (AO NORTH) on the map')
    )
    + pane('maps',
        '<h3>Map &amp; layers</h3>'
      + '<ol class="guide-steps">'
      + '<li><strong>Map layer</strong> (top right): switch between <strong>Street / Road</strong>, <strong>Satellite / Imagery</strong> and <strong>Terrain</strong>. On Satellite you can turn on <strong>Hybrid labels</strong>.</li>'
      + '<li><strong>Lat / Lon</strong> or <strong>MGRS Grid</strong> (top bar): choose how coordinates are shown. The cursor position is shown at the top left of the map.</li>'
      + '<li><strong>Locate</strong> and <strong>Fit</strong> (right side of the map): jump to your position, or frame all plotted items.</li>'
      + '</ol>'
      + figure('07-layers.png', 'Layer menu open. The top bar shows the active coordinate format')
      + '<p>The legend at the bottom of the map shows the colours: Point, Route, Area / AO and EW coverage.</p>'
    )
    + pane('saved',
        '<h3>Save &amp; export</h3>'
      + '<ol class="guide-steps">'
      + '<li>Open the <strong>Plotted</strong> tab to see statistics and the full list of points, routes and areas. Use the edit and delete buttons on each card. <strong>Clear workspace</strong> removes everything.</li>'
      + '<li><strong>Save plan</strong> downloads the workspace as a .json file. <strong>Load plan</strong> opens a saved .json plan.</li>'
      + '<li><strong>Word</strong> downloads a formatted briefing (.docx). <strong>Export PDF</strong> opens the print dialog to save a PDF.</li>'
      + '</ol>'
      + '<p>For Word and PDF, enter the operation name when asked. The name appears only in the exported briefing.</p>'
      + '<div class="guide-figures">'
      + figure('08-plotted.png', 'Plotted tab: statistics and the list of plotted elements')
      + figure('09-export.png', 'Export dialog: enter the operation name for the briefing')
      + '</div>'
    )
    + '</div></div>';

  openModal({ title: 'User Guidelines', body, actions: [{ label: 'Close', kind: 'secondary' }], size: 'guide' });
}

function setInlineError(key, message) {
  const el = document.getElementById(`err-${key}`);
  if (!el) return;
  el.textContent = message;
  el.closest('.field')?.classList.add('is-invalid');
}

function clearError(key) {
  const el = document.getElementById(`err-${key}`);
  if (!el) return;
  el.textContent = '';
  el.closest('.field')?.classList.remove('is-invalid');
}

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

function scheduleAutosave() {
  if (!storageAvailable()) {
    $('#autosaveText').textContent = 'Autosave unavailable';
    return;
  }
  $('#autosaveText').textContent = 'Saving…';
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(doAutosave, 500);
}

function doAutosave() {
  const payload = { ...buildPlanObject(state), commander: { rank: commander.rank, name: commander.name } };
  const ok = saveAutosave(payload);
  $('#autosaveText').textContent = ok
    ? `Autosaved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : 'Autosave failed';
}

function currentCommander() {
  return { rank: $('#commanderRank').value, name: $('#commanderName').value.trim() };
}

function syncCommander() {
  commander = currentCommander();
  scheduleAutosave();
}

/* ------------------------------------------------------------------ */
/* Map initialisation, layers, coordinates                             */
/* ------------------------------------------------------------------ */

function setTileWarning(flag) {
  $('#tileWarning').hidden = !flag;
}

function initMap() {
  map = L.map('map', { zoomControl: false, minZoom: 2, maxZoom: 19, worldCopyJump: true });
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 140 }).addTo(map);

  const defs = {
    street: {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      options: { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' },
    },
    satellite: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      options: { maxZoom: 19, attribution: 'Imagery &copy; <a href="https://www.esri.com" target="_blank" rel="noopener">Esri</a>, Maxar, Earthstar Geographics' },
    },
    terrain: {
      url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
      options: { maxZoom: 19, maxNativeZoom: 17, subdomains: 'abc', attribution: 'Map data &copy; OpenStreetMap contributors, SRTM · Style &copy; <a href="https://opentopomap.org" target="_blank" rel="noopener">OpenTopoMap</a> (CC-BY-SA)' },
    },
  };
  for (const [key, def] of Object.entries(defs)) {
    const layer = L.tileLayer(def.url, def.options);
    layer.on('tileerror', () => { if (activeTile === layer) setTileWarning(true); });
    layer.on('tileload', () => { if (activeTile === layer) setTileWarning(false); });
    tileLayers[key] = layer;
  }
  hybridLayer = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 19, attribution: 'Labels &copy; Esri' },
  );

  entityLayer = L.layerGroup().addTo(map);
  tempLayer = L.layerGroup().addTo(map);
  geoLayer = L.layerGroup().addTo(map);

  map.on('click', handleMapClick);
  map.on('mousemove', handleMapMouseMove);
  map.on('mousedown', handleMapMouseDown);
  map.on('mouseout', hideHover);
  map.on('moveend zoomend', () => {
    if (!map) return;
    const c = map.getCenter();
    state.map.center = [c.lat, c.lng];
    state.map.zoom = map.getZoom();
    scheduleAutosave();
  });
}

function applyLayer(key, hybrid = false, silent = false) {
  const name = TILE_LAYERS[key] ? key : 'street';
  if (activeTile) map.removeLayer(activeTile);
  activeTile = tileLayers[name];
  activeTile.addTo(map);
  const wantHybrid = name === 'satellite' && Boolean(hybrid);
  if (wantHybrid) {
    if (!map.hasLayer(hybridLayer)) hybridLayer.addTo(map);
  } else if (map.hasLayer(hybridLayer)) {
    map.removeLayer(hybridLayer);
  }
  state.map.layer = name;
  state.map.hybrid = wantHybrid;
  $('#layerCurrent').textContent = TILE_LAYERS[name].label;
  $$('.layer-option').forEach((btn) => {
    const on = btn.dataset.layer === name;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $('#hybridToggleWrap').hidden = name !== 'satellite';
  $('#hybridToggle').checked = wantHybrid;
  setTileWarning(false);
  if (!silent) scheduleAutosave();
}

function closeLayerMenu() {
  $('#layerMenu').hidden = true;
  $('#layerToggle').setAttribute('aria-expanded', 'false');
  $('#layerControl').classList.remove('is-open');
}

function formatCursor(lat, lng) {
  return coordFormat === 'mgrs' ? formatMgrs(lat, lng) : formatLatLonPlain(lat, lng);
}

function updateCursorCoords() {
  $('#coordValue').textContent = lastCursorLatLng
    ? formatCursor(lastCursorLatLng.lat, lastCursorLatLng.lng)
    : 'Move cursor over the map';
}

function setCoordFormat(format, { silent = false } = {}) {
  coordFormat = format === 'mgrs' ? 'mgrs' : 'latlon';
  $$('.coord-toggle__btn').forEach((btn) => {
    const on = btn.dataset.format === coordFormat;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $('#coordLabel').textContent = coordFormat === 'mgrs' ? 'Cursor · MGRS Grid (8-digit)' : 'Cursor · Lat / Lon';
  updateCursorCoords();
  if (!silent) {
    prefs.coordFormat = coordFormat;
    savePreferences({ ...prefs });
  }
}

/* ------------------------- Hover discovery ------------------------ */

function positionHover(ev) {
  const el = $('#mapHover');
  if (el.hidden || !ev) return;
  const shell = $('#mapShell').getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let x = ev.clientX - shell.left + 18;
  let y = ev.clientY - shell.top + 18;
  if (x + w > shell.width - 10) x = ev.clientX - shell.left - w - 18;
  if (y + h > shell.height - 10) y = ev.clientY - shell.top - h - 18;
  x = Math.max(8, Math.min(x, shell.width - w - 8));
  y = Math.max(8, y);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}

function showHover(kind, entity, ev) {
  let summary;
  try {
    summary = summarizeEntity(kind, entity, state.deviceLibrary);
  } catch {
    return;
  }
  const rows = summary.rows.map((r) => `<div class="hover-row"><span>${escapeHtml(r.label)}</span><strong class="${r.mono ? 'mono' : ''}${r.strong ? ' is-strong' : ''}">${escapeHtml(r.value).replace(/\n/g, '<br>')}</strong></div>`).join('');
  const el = $('#mapHover');
  el.innerHTML = `<p class="hover-kicker">${escapeHtml(summary.kicker)}</p><p class="hover-title">${escapeHtml(summary.title)}</p><div class="hover-rows">${rows}</div>`;
  el.hidden = false;
  positionHover(ev);
}

function hideHover() {
  const el = $('#mapHover');
  el.hidden = true;
  el.innerHTML = '';
}

function attachHover(layer, kind, entity) {
  layer.on('mouseover', (e) => showHover(kind, entity, e.originalEvent));
  layer.on('mousemove', (e) => positionHover(e.originalEvent));
  layer.on('mouseout', hideHover);
}

/* ------------------------------------------------------------------ */
/* Geolocation                                                         */
/* ------------------------------------------------------------------ */

function drawUserLocation(lat, lng, accuracy) {
  geoLayer.clearLayers();
  if (accuracy > 0) {
    geoLayer.addLayer(L.circle([lat, lng], {
      radius: accuracy, color: '#2f9bff', weight: 1.5, opacity: 0.9,
      fillColor: '#2f9bff', fillOpacity: 0.14, interactive: false,
    }));
  }
  geoLayer.addLayer(L.marker([lat, lng], {
    icon: L.divIcon({ className: 'geo-icon', html: '<span class="geo-dot"><span class="geo-dot__pulse"></span></span>', iconSize: [22, 22], iconAnchor: [11, 11] }),
    interactive: false, keyboard: false, zIndexOffset: 800,
  }));
}

function startGeoWatch() {
  if (geoWatchId !== null || !navigator.geolocation) return;
  try {
    geoWatchId = navigator.geolocation.watchPosition(
      (pos) => drawUserLocation(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy || 0),
      () => {},
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 },
    );
  } catch {
    geoWatchId = null;
  }
}

function requestLocation({ forPoint = false } = {}) {
  const btn = forPoint ? $('#btnPointGps') : $('#btnLocate');
  if (locateBusy) return;
  const dismiss = [{ label: 'Dismiss', kind: 'ghost', onClick: hideBanner }];
  if (!('geolocation' in navigator)) {
    showBanner('This browser does not support geolocation. Click the map to set positions manually.', dismiss, 'warn');
    return;
  }
  locateBusy = true;
  btn.classList.add('is-busy');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      locateBusy = false;
      btn.classList.remove('is-busy');
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const acc = pos.coords.accuracy || 0;
      drawUserLocation(lat, lng, acc);
      map.flyTo([lat, lng], Math.max(map.getZoom(), 15), { duration: 0.8 });
      if (forPoint) {
        pendingPoint = { lat, lng, accuracy: acc };
        refreshTempLayer();
        showBanner(`Location saved for the new point (±${Math.round(acc)} m). Fill the form, then choose “Plot on map”.`, dismiss, 'ok');
      } else {
        showBanner(`You are here — accuracy ±${Math.round(acc)} m.`, dismiss, 'ok');
        startGeoWatch();
      }
    },
    (err) => {
      locateBusy = false;
      btn.classList.remove('is-busy');
      const messages = {
        1: 'Location permission was denied. Allow location access in this browser, or click the map to place positions manually.',
        2: 'Your location is not available right now. Check that GPS or network location is on, then try again.',
        3: 'The location request timed out. Move to an open area or try again.',
      };
      showBanner(messages[err?.code] || 'Could not get your location. Click the map to place positions manually.', dismiss, 'warn');
      showToast(err?.code === 1 ? 'Location permission denied.' : 'Location unavailable.', 'warn');
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 20000 },
  );
}

/* ------------------------------------------------------------------ */
/* Point form: assets, comms, drafts                                   */
/* ------------------------------------------------------------------ */

function setAssetToggle(btn, on) {
  btn.classList.toggle('is-active', on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
}

function syncConditionals() {
  const droneOn = $('#toggleDrone').getAttribute('aria-pressed') === 'true';
  const ewOn = $('#toggleEw').getAttribute('aria-pressed') === 'true';
  const campOn = $('#toggleCamp').getAttribute('aria-pressed') === 'true';
  $('#droneFields').hidden = !droneOn;
  $('#ewFields').hidden = !ewOn;
  $('#campFields').hidden = !campOn;
  $('#droneCustomWrap').hidden = $('#droneModel').value !== 'custom';
  $('#ewCustomWrap').hidden = $('#ewModel').value !== 'custom';
  $('#stripFields').hidden = !$('#stripEnabled').checked;
  $('#coverageFields').hidden = !$('#coverageEnabled').checked;
}

function updateTotals() {
  const troops = ['#troopOfficers', '#troopJcos', '#troopOrs'].reduce((sum, id) => sum + clampInt($(id).value, 0, 99999, 0), 0);
  const vehicles = ['#vehicleJeep', '#vehiclePickup', '#vehicleThreeTon', '#vehicleLav'].reduce((sum, id) => sum + clampInt($(id).value, 0, 9999, 0), 0);
  $('#troopTotal').textContent = `${troops} total`;
  $('#vehicleTotal').textContent = `${vehicles} total`;
}

function renderCommsRows() {
  const host = $('#commsRows');
  if (!draftComms.length) {
    host.innerHTML = '';
    $('#commsEmpty').hidden = false;
    return;
  }
  $('#commsEmpty').hidden = true;
  const lib = state.deviceLibrary;
  host.innerHTML = draftComms.map((row, i) => `
    <div class="comms-row" data-index="${i}">
      <div class="field comms-row__device">
        <select data-comms-field="deviceId" aria-label="Communication device ${i + 1}">
          ${lib.map((d) => `<option value="${escapeHtml(d.id)}"${d.id === row.deviceId ? ' selected' : ''}>${escapeHtml(d.name)}</option>`).join('')}
        </select>
      </div>
      <div class="field comms-row__qty">
        <input type="number" data-comms-field="qty" min="1" max="9999" step="1" inputmode="numeric" value="${clampInt(row.qty, 1, 9999, 1)}" aria-label="Quantity for device ${i + 1}">
      </div>
      <button type="button" class="icon-btn icon-btn--danger comms-row__remove" data-comms-remove="${i}" aria-label="Remove device row ${i + 1}" title="Remove"><svg class="icon"><use href="#i-trash"/></svg></button>
    </div>`).join('');
}

function countDeviceUsage(deviceId) {
  let used = state.points.reduce((sum, p) => sum + (p.comms || []).filter((c) => c.deviceId === deviceId).reduce((s, c) => s + c.qty, 0), 0);
  used += draftComms.filter((c) => c.deviceId === deviceId).reduce((s, c) => s + clampInt(c.qty, 1, 9999, 1), 0);
  return used;
}

function renderLibraryList() {
  const host = $('#libList');
  if (!host) return;
  host.innerHTML = state.deviceLibrary.map((d) => {
    const used = countDeviceUsage(d.id);
    return `<li class="lib-item">
      <span class="lib-item__name">${escapeHtml(d.name)}<em class="lib-tag${d.builtin ? '' : ' lib-tag--custom'}">${d.builtin ? 'Standard' : 'Custom'}</em></span>
      <span class="lib-item__meta">${used ? `Allotted ×${used}` : 'Not allotted'}</span>
      ${d.builtin ? '' : `<button type="button" class="icon-btn icon-btn--danger icon-btn--xs" data-lib-remove="${escapeHtml(d.id)}" aria-label="Remove ${escapeHtml(d.name)}" title="Remove custom device"><svg class="icon"><use href="#i-trash"/></svg></button>`}
    </li>`;
  }).join('');
}

function addDeviceFromInput() {
  const input = $('#newDeviceName');
  if (!input) return;
  const name = input.value.trim().replace(/\s+/g, ' ');
  clearError('newDeviceName');
  if (!name) { setInlineError('newDeviceName', 'Enter a device name.'); input.focus(); return; }
  if (name.length < 2) { setInlineError('newDeviceName', 'Use at least 2 characters.'); input.focus(); return; }
  if (state.deviceLibrary.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    setInlineError('newDeviceName', 'A device with this name already exists.');
    input.focus();
    return;
  }
  state.deviceLibrary.push({ id: uid('dev'), name: name.slice(0, 60), builtin: false });
  saveSavedDeviceLibrary(state.deviceLibrary);
  input.value = '';
  renderLibraryList();
  renderCommsRows();
  if (editingPointId) renderAll();
  scheduleAutosave();
  showToast(`“${name}” added to the library.`, 'success');
  input.focus();
}

function removeDevice(id) {
  const device = state.deviceLibrary.find((d) => d.id === id);
  if (!device || device.builtin) return;
  state.deviceLibrary = state.deviceLibrary.filter((d) => d.id !== id);
  for (const p of state.points) p.comms = p.comms.filter((c) => c.deviceId !== id);
  draftComms = draftComms.filter((c) => c.deviceId !== id);
  saveSavedDeviceLibrary(state.deviceLibrary);
  renderCommsRows();
  renderLibraryList();
  renderAll();
  showToast(`“${device.name}” removed from the library.`);
}

function openLibraryModal() {
  openModal({
    title: 'Communication device library',
    size: 'wide',
    body: `<p class="modal-text">Allot these devices to deployment points from the <strong>Means of communication</strong> section. Custom devices are saved in this browser.</p>
      <div class="lib-add">
        <div class="field">
          <label for="newDeviceName">Add a device</label>
          <input type="text" id="newDeviceName" maxlength="60" placeholder="e.g. Handheld Satellite Phone" autocomplete="off">
          <p class="field-error" id="err-newDeviceName" aria-live="polite"></p>
        </div>
        <button type="button" class="btn btn--primary" id="btnAddDevice"><svg class="icon"><use href="#i-plus"/></svg> Add device</button>
      </div>
      <ul class="lib-list" id="libList"></ul>`,
    actions: [{ label: 'Done', kind: 'primary' }],
  });
  renderLibraryList();
  const input = $('#newDeviceName');
  setTimeout(() => input?.focus(), 40);
  $('#btnAddDevice').addEventListener('click', addDeviceFromInput);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addDeviceFromInput(); }
  });
}

function numOrNaN(el) {
  const raw = String(el.value).trim();
  return raw === '' ? NaN : Number(raw);
}

function readDraft() {
  const droneEnabled = $('#toggleDrone').getAttribute('aria-pressed') === 'true';
  const ewEnabled = $('#toggleEw').getAttribute('aria-pressed') === 'true';
  const campEnabled = $('#toggleCamp').getAttribute('aria-pressed') === 'true';
  return {
    commander: { rank: $('#commanderRank').value, name: $('#commanderName').value.trim() },
    droneEnabled,
    droneModel: $('#droneModel').value,
    droneCustom: $('#droneCustom').value.trim(),
    stripEnabled: droneEnabled && $('#stripEnabled').checked,
    stripName: $('#stripName').value.trim(),
    stripLengthM: numOrNaN($('#stripLengthM')),
    stripHeadingDeg: numOrNaN($('#stripHeadingDeg')),
    stripSurface: $('#stripSurface').value,
    ewEnabled,
    ewModel: $('#ewModel').value,
    ewCustom: $('#ewCustom').value.trim(),
    coverageEnabled: ewEnabled && $('#coverageEnabled').checked,
    campEnabled,
    campName: $('#campName').value.trim(),
    campCapacity: numOrNaN($('#campCapacity')),
    campWeapons: $('#campWeapons').value.trim(),
    campNotes: $('#campNotes').value.trim(),
    coverageKm: numOrNaN($('#coverageKm')),
    troops: {
      officers: clampInt($('#troopOfficers').value, 0, 9999, 0),
      jcos: clampInt($('#troopJcos').value, 0, 9999, 0),
      ors: clampInt($('#troopOrs').value, 0, 99999, 0),
      callsigns: $('#troopCallsigns').value.trim().slice(0, 120),
    },
    vehicles: {
      jeep: clampInt($('#vehicleJeep').value, 0, 9999, 0),
      pickup: clampInt($('#vehiclePickup').value, 0, 9999, 0),
      threeTon: clampInt($('#vehicleThreeTon').value, 0, 9999, 0),
      lav: clampInt($('#vehicleLav').value, 0, 9999, 0),
    },
    comms: draftComms
      .filter((c) => c.deviceId)
      .map((c) => ({ deviceId: c.deviceId, qty: clampInt(c.qty, 1, 9999, 1) })),
  };
}

const POINT_ERROR_KEYS = ['commanderRank', 'commanderName', 'droneModel', 'stripLengthM', 'stripHeadingDeg', 'ewModel', 'coverageKm', 'campName', 'assets', 'comms'];
const FOCUSABLE_ERRORS = ['commanderRank', 'commanderName', 'droneModel', 'stripLengthM', 'stripHeadingDeg', 'ewModel', 'coverageKm', 'campName'];

function clearPointErrors() {
  POINT_ERROR_KEYS.forEach(clearError);
  $$('#pointForm .field.is-invalid').forEach((f) => f.classList.remove('is-invalid'));
}

function showPointErrors(errors) {
  for (const [key, message] of Object.entries(errors)) setInlineError(key, message);
  const first = firstError(errors);
  if (!first) return;
  const errEl = document.getElementById(`err-${first.field}`);
  errEl?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  if (FOCUSABLE_ERRORS.includes(first.field)) {
    setTimeout(() => document.getElementById(first.field)?.focus({ preventScroll: true }), 220);
  }
  showToast(first.message, 'error');
}

function resetPointAssets() {
  setAssetToggle($('#toggleDrone'), false);
  setAssetToggle($('#toggleEw'), false);
  setAssetToggle($('#toggleCamp'), false);
  $('#droneModel').value = DRONE_MODELS[0].value;
  $('#droneCustom').value = '';
  $('#stripEnabled').checked = true;
  $('#stripName').value = '';
  $('#stripLengthM').value = 450;
  $('#stripHeadingDeg').value = 90;
  $('#stripSurface').value = STRIP_SURFACES[0];
  $('#ewModel').value = EW_MODELS[0].value;
  $('#ewCustom').value = '';
  $('#coverageEnabled').checked = true;
  $('#coverageKm').value = 15;
  $('#campName').value = '';
  $('#campCapacity').value = 0;
  $('#campWeapons').value = '';
  $('#campNotes').value = '';
  ['#troopOfficers', '#troopJcos', '#troopOrs', '#troopCallsigns', '#vehicleJeep', '#vehiclePickup', '#vehicleThreeTon', '#vehicleLav']
    .forEach((id) => { $(id).value = id === '#troopCallsigns' ? '' : '0'; });
  draftComms = [];
  renderCommsRows();
  pendingPoint = null;
  syncConditionals();
  updateTotals();
  refreshTempLayer();
}

/* ------------------------------------------------------------------ */
/* Points: plot, edit, update                                          */
/* ------------------------------------------------------------------ */

function pointFromDraft(draft, base = {}) {
  const now = new Date().toISOString();
  return {
    id: base.id || nextEntityId(state, 'P'),
    lat: Number(base.lat),
    lng: Number(base.lng),
    commander: { rank: draft.commander.rank, name: draft.commander.name },
    equipment: {
      drone: {
        enabled: draft.droneEnabled,
        model: draft.droneModel,
        customModel: draft.droneEnabled ? draft.droneCustom : '',
      },
      strip: {
        enabled: Boolean(draft.droneEnabled && draft.stripEnabled),
        name: draft.stripEnabled ? draft.stripName : '',
        lengthM: clampNumber(draft.stripLengthM, 10, 6000, 450),
        headingDeg: Math.round(clampNumber(draft.stripHeadingDeg, 0, 359, 90)) % 360,
        surface: STRIP_SURFACES.includes(draft.stripSurface) ? draft.stripSurface : STRIP_SURFACES[0],
      },
      ew: {
        enabled: draft.ewEnabled,
        model: draft.ewModel,
        customModel: draft.ewEnabled ? draft.ewCustom : '',
        coverageEnabled: Boolean(draft.ewEnabled && draft.coverageEnabled),
        coverageKm: clampNumber(draft.coverageKm, 0.1, 300, 15),
      },
      camp: {
        enabled: draft.campEnabled,
        name: draft.campEnabled ? draft.campName : '',
        capacity: clampNumber(draft.campCapacity, 0, 99999, 0),
        weapons: draft.campWeapons || '',
        notes: draft.campNotes || '',
      },
    },
    troops: { ...draft.troops },
    vehicles: { ...draft.vehicles },
    comms: draft.comms.map((c) => ({ ...c })),
    createdAt: base.createdAt || now,
    updatedAt: now,
  };
}

function addPointAt(draft, lat, lng) {
  const point = pointFromDraft(draft, { lat, lng });
  state.points.push(point);
  resetPointAssets();
  renderAll();
  showToast(`${point.id} plotted at ${formatLatLonPlain(point.lat, point.lng)}.`, 'success');
}

function startPlacing(draft) {
  cancelInteraction(true);
  interaction = { type: 'place', draft };
  updateInteractionUi();
  showBanner('Click the map to place this deployment point. Drag the marker afterwards to adjust its position.', [
    { label: 'Cancel', kind: 'ghost', onClick: () => cancelInteraction() },
  ], 'action');
}

function placeDraftAt(latlng) {
  const { draft } = interaction;
  interaction = null;
  tempLayer.clearLayers();
  updateInteractionUi();
  hideBanner();
  addPointAt(draft, latlng.lat, latlng.lng);
}

function handlePointSubmit(e) {
  e.preventDefault();
  clearPointErrors();
  const draft = readDraft();
  const errors = validatePointDraft(draft);
  if (Object.keys(errors).length) {
    showPointErrors(errors);
    return;
  }
  if (editingPointId) {
    finishEditPoint(draft);
    return;
  }
  if (pendingPoint) {
    const { lat, lng } = pendingPoint;
    addPointAt(draft, lat, lng);
    return;
  }
  startPlacing(draft);
}

function startEditPoint(point) {
  cancelInteraction(true);
  clearPointErrors();
  editingPointId = point.id;
  pendingPoint = null;

  $('#commanderRank').value = point.commander.rank;
  $('#commanderName').value = point.commander.name;
  syncCommander();

  const { drone, strip, ew, camp } = point.equipment;
  setAssetToggle($('#toggleDrone'), drone.enabled);
  $('#droneModel').value = drone.model;
  $('#droneCustom').value = drone.customModel || '';
  $('#stripEnabled').checked = drone.enabled ? strip.enabled : true;
  $('#stripName').value = strip.name || '';
  $('#stripLengthM').value = strip.lengthM;
  $('#stripHeadingDeg').value = strip.headingDeg;
  $('#stripSurface').value = strip.surface;
  setAssetToggle($('#toggleEw'), ew.enabled);
  $('#ewModel').value = ew.model;
  $('#ewCustom').value = ew.customModel || '';
  $('#coverageEnabled').checked = ew.enabled ? ew.coverageEnabled : true;
  $('#coverageKm').value = ew.coverageKm;
  setAssetToggle($('#toggleCamp'), camp?.enabled || false);
  $('#campName').value = camp?.name || '';
  $('#campCapacity').value = camp?.capacity || 0;
  $('#campWeapons').value = camp?.weapons || '';
  $('#campNotes').value = camp?.notes || '';

  $('#troopOfficers').value = point.troops.officers;
  $('#troopJcos').value = point.troops.jcos;
  $('#troopOrs').value = point.troops.ors;
  $('#troopCallsigns').value = point.troops.callsigns || '';
  for (const { key } of VEHICLE_TYPES) $('#vehicle' + key[0].toUpperCase() + key.slice(1)).value = point.vehicles[key];

  draftComms = (point.comms || [])
    .filter((c) => state.deviceLibrary.some((d) => d.id === c.deviceId))
    .map((c) => ({ ...c }));
  renderCommsRows();
  syncConditionals();
  updateTotals();

  $('#editBannerText').textContent = `Editing point ${point.id} · drag its marker on the map to move it`;
  updateInteractionUi();
  refreshTempLayer();
  setPanelView('deploy');
  setTool('point', { keepEdit: true });
  $('#panelBody').scrollTo({ top: 0, behavior: 'smooth' });
}

function cancelEditPoint(silent = false) {
  if (!editingPointId) return;
  editingPointId = null;
  resetPointAssets();
  clearPointErrors();
  updateInteractionUi();
  if (!silent) showToast('Edit cancelled.');
}

function finishEditPoint(draft) {
  const point = state.points.find((p) => p.id === editingPointId);
  if (!point) {
    cancelEditPoint(true);
    return;
  }
  Object.assign(point, pointFromDraft(draft, { id: point.id, lat: point.lat, lng: point.lng, createdAt: point.createdAt }));
  editingPointId = null;
  clearPointErrors();
  resetPointAssets();
  updateInteractionUi();
  renderAll();
  showToast(`${point.id} updated.`, 'success');
}

/* ------------------------------------------------------------------ */
/* Interaction state & temporary layers                                */
/* ------------------------------------------------------------------ */

function wpLabel(i, count) {
  if (i === 0) return { text: 'S', cls: 'start' };
  if (i === count - 1) return { text: 'D', cls: 'end' };
  return { text: String(i), cls: 'mid' };
}

function refreshTempLayer() {
  if (!tempLayer) return;
  tempLayer.clearLayers();

  if (pendingPoint) {
    if (pendingPoint.accuracy > 0) {
      tempLayer.addLayer(L.circle([pendingPoint.lat, pendingPoint.lng], {
        radius: pendingPoint.accuracy, color: '#4aa8ff', weight: 1.2, opacity: 0.9,
        fillColor: '#4aa8ff', fillOpacity: 0.1, interactive: false,
      }));
    }
    tempLayer.addLayer(L.marker([pendingPoint.lat, pendingPoint.lng], {
      icon: L.divIcon({ className: 'pending-icon', html: '<div class="pending-pin"><svg class="icon"><use href="#i-pin"/></svg></div>', iconSize: [30, 30], iconAnchor: [15, 15] }),
      interactive: false, keyboard: false, zIndexOffset: 700,
    }));
  }

  if (interaction?.type === 'route' && interaction.waypoints.length) {
    const wps = interaction.waypoints;
    const ll = wps.map((p) => [p.lat, p.lng]);
    if (ll.length >= 2) {
      tempLayer.addLayer(L.polyline(ll, { color: '#2ee6c5', weight: 3, opacity: 0.95, dashArray: '6 8', interactive: false }));
    }
    wps.forEach((wp, i) => {
      const { text, cls } = wpLabel(i, wps.length);
      tempLayer.addLayer(L.marker([wp.lat, wp.lng], {
        icon: L.divIcon({ className: 'wp-icon', html: `<span class="route-wp route-wp--${cls}">${text}</span>`, iconSize: [24, 24], iconAnchor: [12, 12] }),
        interactive: false, keyboard: false,
      }));
    });
  }
  if (interaction?.type === 'area') {
    const a = interaction;
    const style = { color: '#ffb020', weight: 2, opacity: 0.95, dashArray: '6 6', fillColor: '#ffb020', fillOpacity: 0.1, interactive: false };
    if (a.shape === 'circle' && a.center) {
      tempLayer.addLayer(L.circle([a.center.lat, a.center.lng], { ...style, radius: Math.max(1, a.radiusM) }));
      tempLayer.addLayer(L.circleMarker([a.center.lat, a.center.lng], { radius: 5, color: '#06101d', weight: 2, fillColor: '#ffb020', fillOpacity: 1, interactive: false }));
    } else if (a.points.length) {
      const ll = a.points.map((p) => [p.lat, p.lng]);
      if (a.shape === 'polygon' && ll.length >= 3) tempLayer.addLayer(L.polygon(ll, style));
      if (ll.length >= 2) tempLayer.addLayer(L.polyline(ll, { ...style, fill: false }));
      ll.forEach((p, i) => {
        if (a.shape === 'polygon' || i === 0) {
          tempLayer.addLayer(L.circleMarker(p, { radius: 4, color: '#06101d', weight: 1.5, fillColor: '#ffb020', fillOpacity: 1, interactive: false }));
        }
      });
    }
  }
}

function updateInteractionUi() {
  const active = Boolean(interaction);
  const type = interaction?.type;
  $('#mapShell').classList.toggle('is-drawing', active);
  $('#btnPlotPointLabel').textContent = editingPointId ? 'Update point' : type === 'place' ? 'Click map to place…' : 'Plot on map';
  $('#btnPlotPoint').classList.toggle('is-armed', type === 'place');
  $('#editBanner').hidden = !editingPointId;
  $('#btnStartRoute').hidden = type === 'route';
  $('#routeActiveActions').hidden = type !== 'route';
  $('#btnStartArea').hidden = type === 'area';
  $('#areaActiveActions').hidden = type !== 'area';
  if (map) {
    if (active) map.doubleClickZoom.disable();
    else map.doubleClickZoom.enable();
    if (type === 'area' && interaction.shape === 'freehand') map.dragging.disable();
    else map.dragging.enable();
  }
}

function cancelInteraction(silent = false) {
  if (!interaction) return;
  const type = interaction.type;
  interaction = null;
  if (tempLayer) tempLayer.clearLayers();
  updateInteractionUi();
  hideBanner();
  if (type === 'route') {
    renderRouteDraftUi();
    $('#routeResult').hidden = true;
    $('#routeResult').innerHTML = '';
    clearError('route');
  }
  if (type === 'area') {
    renderAreaDraftUi();
    clearError('area');
  }
  if (type === 'place') clearPointErrors();
  if (!silent) hideHover();
  refreshTempLayer();
}

function handleMapClick(e) {
  if (interaction?.type === 'area') {
    handleAreaClick(e.latlng);
  } else if (interaction?.type === 'route') {
    interaction.waypoints.push({ lat: e.latlng.lat, lng: e.latlng.lng });
    clearError('route');
    refreshTempLayer();
    renderRouteDraftUi();
  } else if (interaction?.type === 'place') {
    placeDraftAt(e.latlng);
  }
}

function handleMapMouseMove(e) {
  lastCursorLatLng = { lat: e.latlng.lat, lng: e.latlng.lng };
  updateCursorCoords();
  if (interaction?.type !== 'area') return;
  if (interaction.shape === 'freehand' && interaction.freehanding) {
    const pts = interaction.points;
    const last = pts[pts.length - 1];
    if (!last) return;
    if (map.distance(L.latLng(last.lat, last.lng), e.latlng) >= 8 && pts.length < 700) {
      pts.push({ lat: e.latlng.lat, lng: e.latlng.lng });
      refreshTempLayer();
      renderAreaDraftUi();
    }
  } else if (interaction.shape === 'circle' && interaction.center) {
    interaction.radiusM = haversineKm(interaction.center, e.latlng) * 1000;
    refreshTempLayer();
    renderAreaDraftUi();
  }
}

function handleMapMouseDown(e) {
  if (interaction?.type !== 'area' || interaction.shape !== 'freehand') return;
  interaction.points = [{ lat: e.latlng.lat, lng: e.latlng.lng }];
  interaction.freehanding = true;
  const onUp = () => {
    window.removeEventListener('mouseup', onUp);
    if (interaction?.type === 'area' && interaction.shape === 'freehand') {
      interaction.freehanding = false;
      renderAreaDraftUi();
    }
  };
  window.addEventListener('mouseup', onUp);
  renderAreaDraftUi();
}

/* ------------------------------------------------------------------ */
/* Route planning                                                      */
/* ------------------------------------------------------------------ */

function routeResultHtml({ title, distanceKm, durationMin, note }) {
  return `<p class="route-result__head">${escapeHtml(title)}</p>
    <div class="route-result__stats">
      <div><span>Total distance</span><strong>${escapeHtml(formatDistance(distanceKm))}</strong></div>
      <div><span>Est. travel time</span><strong>${escapeHtml(formatDuration(durationMin))}</strong></div>
    </div>
    <p class="route-result__note">${escapeHtml(note)}</p>`;
}

function renderRouteDraftUi() {
  const active = interaction?.type === 'route';
  const wps = active ? interaction.waypoints : [];
  $('#routeWaypointCount').textContent = `${wps.length} waypoint${wps.length === 1 ? '' : 's'}`;
  $('#routeEmpty').hidden = wps.length > 0;
  $('#routeWaypointList').innerHTML = wps.map((wp, i) => {
    const role = i === 0 ? 'Start' : i === wps.length - 1 ? 'Destination' : `Stop ${i}`;
    const { text, cls } = wpLabel(i, wps.length);
    return `<li class="waypoint-item">
      <span class="waypoint-item__badge">${text}</span>
      <div class="waypoint-item__text"><strong>${role}</strong><small>${escapeHtml(formatLatLonPlain(wp.lat, wp.lng))}</small><small class="mono">${escapeHtml(formatMgrs(wp.lat, wp.lng))}</small></div>
      <button type="button" class="icon-btn icon-btn--danger icon-btn--xs" data-wp-remove="${i}" aria-label="Remove waypoint ${i + 1}" title="Remove waypoint"><svg class="icon"><use href="#i-close"/></svg></button>
    </li>`;
  }).join('');

  const resultEl = $('#routeResult');
  if (active) {
    if (wps.length >= 2) {
      const preview = straightRoute(wps);
      resultEl.hidden = false;
      resultEl.innerHTML = routeResultHtml({
        title: 'Preview · before calculation',
        distanceKm: preview.distanceKm,
        durationMin: preview.durationMin,
        note: `Straight-line preview at ${preview.speedKmh} km/h. Choose “Calculate route” for the OSRM road route.`,
      });
    } else {
      resultEl.hidden = true;
      resultEl.innerHTML = '';
    }
    $('#btnFinishRoute').disabled = wps.length < 2 || Boolean(interaction.calculating);
    $('#btnFinishRoute').innerHTML = interaction.calculating
      ? '<svg class="icon"><use href="#i-clock"/></svg> Calculating…'
      : '<svg class="icon"><use href="#i-check"/></svg> Calculate route';
    $('#btnUndoRoute').disabled = wps.length === 0 || Boolean(interaction.calculating);
    $('#btnCancelRoute').disabled = Boolean(interaction.calculating);
  } else {
    $('#btnUndoRoute').disabled = true;
  }
}

function startRoute() {
  cancelInteraction(true);
  hideHover();
  interaction = { type: 'route', waypoints: [], calculating: false, token: null };
  clearError('route');
  $('#routeResult').hidden = true;
  $('#routeResult').innerHTML = '';
  updateInteractionUi();
  refreshTempLayer();
  renderRouteDraftUi();
  showBanner('Route plotting: click the map to add a start point, intermediate stops, then the destination.', [
    { label: 'Finish', onClick: () => finishRoute() },
    { label: 'Cancel', kind: 'ghost', onClick: () => cancelInteraction() },
  ], 'action');
}

function undoRoute() {
  if (interaction?.type !== 'route' || interaction.calculating) return;
  interaction.waypoints.pop();
  clearError('route');
  refreshTempLayer();
  renderRouteDraftUi();
}

async function finishRoute() {
  if (interaction?.type !== 'route' || interaction.calculating) return;
  const wps = interaction.waypoints.map((p) => ({ ...p }));
  if (wps.length < 2) {
    setInlineError('route', 'Add at least a start point and a destination on the map.');
    return;
  }
  clearError('route');
  const name = $('#routeName').value.trim();
  const token = ++routeCalcSeq;
  interaction.calculating = true;
  interaction.token = token;
  renderRouteDraftUi();
  showBanner('Calculating the road route with OSRM…', [], 'info');

  const result = await calculateRoute(wps);
  if (!interaction || interaction.type !== 'route' || interaction.token !== token) return;

  const cmd = currentCommander();
  const route = {
    id: nextEntityId(state, 'R'),
    name: name || `Route ${String(state.routes.length + 1).padStart(2, '0')}`,
    waypoints: wps,
    geometry: result.geometry,
    distanceKm: result.distanceKm,
    durationMin: result.durationMin,
    source: result.source,
    speedKmh: result.source === 'osrm' ? null : result.speedKmh,
    commander: commanderIsComplete(cmd) ? cmd : { rank: '', name: '' },
    createdAt: new Date().toISOString(),
  };
  state.routes.push(route);
  interaction = null;
  tempLayer.clearLayers();
  updateInteractionUi();
  hideBanner();
  renderRouteDraftUi();
  $('#routeName').value = '';
  const straight = result.source !== 'osrm';
  $('#routeResult').hidden = false;
  $('#routeResult').innerHTML = routeResultHtml({
    title: `${route.name} · ${route.id}`,
    distanceKm: route.distanceKm,
    durationMin: route.durationMin,
    note: straight
      ? `Straight-line fallback: ${result.fallbackReason || 'OSRM unavailable'}. ETA is estimated at ${result.speedKmh || 40} km/h.`
      : 'OSRM road route calculated.',
  });
  renderAll();
  if (straight) showToast(`OSRM unavailable. Used a straight-line estimate for ${route.id}.`, 'warn', 5200);
  else showToast(`Route ${route.id} calculated: ${formatDistance(route.distanceKm)}, ${formatDuration(route.durationMin)}.`, 'success');
}

/* ------------------------------------------------------------------ */
/* Area / AO drawing                                                   */
/* ------------------------------------------------------------------ */

const AREA_GUIDES = {
  polygon: { icon: 'i-polygon', text: 'Click the map to add at least three vertices, then choose <strong>Finish shape</strong>.' },
  circle: { icon: 'i-circle', text: 'Click the map to set the circle centre, then click again to set the radius.' },
  freehand: { icon: 'i-freehand', text: 'Click and drag on the map to draw the outline, then choose <strong>Finish shape</strong>.' },
};

function setAreaGuide(shape, textOverride) {
  const guide = AREA_GUIDES[shape] || AREA_GUIDES.polygon;
  $('#areaGuide svg use').setAttribute('href', `#${guide.icon}`);
  $('#areaGuideText').innerHTML = textOverride || guide.text;
}

function areaCanFinish() {
  if (interaction?.type !== 'area') return false;
  if (interaction.shape === 'circle') return Boolean(interaction.center) && interaction.radiusM >= 10;
  return interaction.points.length >= 3;
}

function renderAreaDraftUi() {
  const active = interaction?.type === 'area';
  $('#btnFinishArea').disabled = !active || !areaCanFinish();
  $('#btnUndoArea').disabled = !active || (interaction.shape === 'circle' ? !interaction.center : interaction.points.length === 0);
}

function startArea() {
  cancelInteraction(true);
  hideHover();
  interaction = { type: 'area', shape: selectedAreaShape, points: [], center: null, radiusM: 0, freehanding: false };
  clearError('area');
  updateInteractionUi();
  refreshTempLayer();
  renderAreaDraftUi();
  const label = selectedAreaShape === 'freehand' ? 'freehand' : selectedAreaShape;
  const prompt = selectedAreaShape === 'polygon'
    ? 'click the map to add vertices, then choose Finish shape.'
    : selectedAreaShape === 'circle'
      ? 'click the map to set the centre, then click again to set the radius.'
      : 'click and drag on the map to draw the outline, then choose Finish shape.';
  showBanner(`Area drawing (${label}): ${prompt}`, [{ label: 'Cancel', kind: 'ghost', onClick: () => cancelInteraction() }], 'action');
}

function handleAreaClick(latlng) {
  if (interaction.shape === 'polygon') {
    interaction.points.push({ lat: latlng.lat, lng: latlng.lng });
  } else if (interaction.shape === 'circle') {
    if (!interaction.center) {
      interaction.center = { lat: latlng.lat, lng: latlng.lng };
      interaction.radiusM = 0;
    } else {
      interaction.radiusM = haversineKm(interaction.center, latlng) * 1000;
      if (interaction.radiusM < 10) {
        setInlineError('area', 'The circle radius is too small. Click farther from the centre.');
        return;
      }
      clearError('area');
      finishArea();
      return;
    }
  }
  clearError('area');
  refreshTempLayer();
  renderAreaDraftUi();
}

function undoArea() {
  if (interaction?.type !== 'area') return;
  if (interaction.shape === 'circle') {
    interaction.center = null;
    interaction.radiusM = 0;
  } else {
    interaction.points.pop();
  }
  clearError('area');
  refreshTempLayer();
  renderAreaDraftUi();
}

function finishArea() {
  if (interaction?.type !== 'area') return;
  const { shape } = interaction;
  let area;
  if (shape === 'circle') {
    if (!interaction.center || !(interaction.radiusM >= 10)) {
      setInlineError('area', 'Click the map to set the centre, then click again to set the radius.');
      return;
    }
    area = { shape: 'circle', center: { ...interaction.center }, radiusM: Math.min(interaction.radiusM, 2000000), latlngs: [] };
  } else {
    if (interaction.points.length < 3) {
      setInlineError('area', shape === 'polygon' ? 'Add at least three vertices to close the polygon.' : 'Draw a larger shape with at least three points.');
      return;
    }
    area = { shape, latlngs: interaction.points.map((p) => ({ ...p })), center: null, radiusM: 0 };
  }
  const cmd = currentCommander();
  const name = $('#areaName').value.trim().slice(0, 80) || `AO ${String(state.areas.length + 1).padStart(2, '0')}`;
  const created = {
    id: nextEntityId(state, 'A'),
    name,
    ...area,
    commander: commanderIsComplete(cmd) ? cmd : { rank: '', name: '' },
    createdAt: new Date().toISOString(),
  };
  state.areas.push(created);
  interaction = null;
  clearError('area');
  tempLayer.clearLayers();
  updateInteractionUi();
  hideBanner();
  $('#areaName').value = '';
  renderAreaDraftUi();
  renderAll();
  showToast(`Area ${created.id} (${created.name}) added.`, 'success');
}

/* ------------------------------------------------------------------ */
/* Rendering plotted entities on the map                               */
/* ------------------------------------------------------------------ */

function pinIconId(cat) {
  return { drone: 'i-drone', ew: 'i-ew', mixed: 'i-target', troops: 'i-troops', vehicle: 'i-vehicle', comms: 'i-comms', point: 'i-pin' }[cat] || 'i-pin';
}

function tagIcon(html) {
  return L.divIcon({ className: 'tag-icon', html, iconSize: [0, 0] });
}

function renderEntities() {
  entityLayer.clearLayers();
  hideHover();

  /* ---- Points, take-off/landing strips and EW coverage rings ---- */
  for (const point of state.points) {
    const ll = [point.lat, point.lng];
    const { drone, strip, ew } = point.equipment;

    if (ew.enabled && ew.coverageEnabled) {
      const ring = L.circle(ll, {
        radius: ew.coverageKm * 1000, color: '#ff6b5e', weight: 1.5, opacity: 0.9, dashArray: '5 7',
        fillColor: '#ff6b5e', fillOpacity: 0.07, interactive: true,
      });
      attachHover(ring, 'coverage', point);
      entityLayer.addLayer(ring);
      const edge = destinationPoint({ lat: point.lat, lng: point.lng }, 0, ew.coverageKm * 1000);
      const ringTag = L.marker([edge.lat, edge.lng], {
        icon: tagIcon(`<div class="map-tag map-tag--ew"><strong>EW coverage</strong><span>${escapeHtml(String(ew.coverageKm))} km radius</span></div>`),
        keyboard: false, interactive: true,
      });
      attachHover(ringTag, 'coverage', point);
      entityLayer.addLayer(ringTag);
    }

    if (drone.enabled && strip.enabled) {
      const half = strip.lengthM / 2;
      const a = destinationPoint({ lat: point.lat, lng: point.lng }, (strip.headingDeg + 180) % 360, half);
      const b = destinationPoint({ lat: point.lat, lng: point.lng }, strip.headingDeg, half);
      const path = [[a.lat, a.lng], ll, [b.lat, b.lng]];
      const casing = L.polyline(path, { color: '#06101d', weight: 10, opacity: 0.6, lineCap: 'butt', interactive: true });
      const core = L.polyline(path, { color: '#7cc4ff', weight: 5, opacity: 0.96, lineCap: 'butt', interactive: true });
      const endA = L.circleMarker([a.lat, a.lng], { radius: 5, color: '#06101d', weight: 2, fillColor: '#7cc4ff', fillOpacity: 1, interactive: true });
      const endB = L.circleMarker([b.lat, b.lng], { radius: 5, color: '#06101d', weight: 2, fillColor: '#7cc4ff', fillOpacity: 1, interactive: true });
      for (const layer of [casing, core, endA, endB]) {
        attachHover(layer, 'strip', point);
        entityLayer.addLayer(layer);
      }
      const stripName = strip.name || 'T/O strip';
      const stripTag = L.marker([b.lat, b.lng], {
        icon: tagIcon(`<div class="map-tag map-tag--strip"><strong>${escapeHtml(stripName)}</strong><span>${String(strip.headingDeg).padStart(3, '0')}° · ${strip.lengthM} m · ${escapeHtml(strip.surface)}</span></div>`),
        keyboard: false, interactive: true, zIndexOffset: 350,
      });
      attachHover(stripTag, 'strip', point);
      entityLayer.addLayer(stripTag);
    }

    const cat = getPointMarkerCategory(point);
    const marker = L.marker(ll, {
      icon: L.divIcon({
        className: 'pin-icon',
        html: `<div class="pin-wrap"><span class="pin pin--${cat}"><svg class="icon"><use href="#i-${pinIconId(cat)}"/></svg></span><span class="pin-id">${escapeHtml(point.id)}</span></div>`,
        iconSize: [40, 40], iconAnchor: [20, 20],
      }),
      draggable: true, keyboard: false, riseOnHover: true, zIndexOffset: 650,
    });
    attachHover(marker, 'point', point);
    marker.on('dragstart', hideHover);
    marker.on('dragend', (e) => {
      const p = e.target.getLatLng();
      point.lat = p.lat;
      point.lng = p.lng;
      point.updatedAt = new Date().toISOString();
      setTimeout(() => {
        renderAll();
        showToast(`${point.id} moved to ${formatLatLonPlain(point.lat, point.lng)}.`);
      }, 0);
    });
    entityLayer.addLayer(marker);
  }

  /* ------------------------------ Routes ------------------------------ */
  for (const route of state.routes) {
    const latlngs = route.geometry.map((p) => [p.lat, p.lng]);
    const straight = route.source !== 'osrm';
    const casing = L.polyline(latlngs, { color: '#041019', weight: 9, opacity: 0.55, interactive: true });
    const line = L.polyline(latlngs, { color: '#2ee6c5', weight: 4, opacity: 0.96, interactive: true, ...(straight ? { dashArray: '9 9' } : {}) });
    for (const layer of [casing, line]) {
      attachHover(layer, 'route', route);
      entityLayer.addLayer(layer);
    }
    route.waypoints.forEach((wp, i) => {
      const { text, cls } = wpLabel(i, route.waypoints.length);
      const wpMarker = L.marker([wp.lat, wp.lng], {
        icon: L.divIcon({ className: 'wp-icon', html: `<span class="route-wp route-wp--${cls}">${text}</span>`, iconSize: [24, 24], iconAnchor: [12, 12] }),
        keyboard: false, interactive: true, zIndexOffset: 420,
      });
      attachHover(wpMarker, 'route', route);
      entityLayer.addLayer(wpMarker);
    });
    const mid = latlngs[Math.floor(latlngs.length / 2)] || latlngs[0];
    if (mid) {
      const tag = L.marker(mid, {
        icon: tagIcon(`<div class="map-tag map-tag--route"><strong>${escapeHtml(route.name)}</strong><span>${escapeHtml(formatDistance(route.distanceKm))} · ${escapeHtml(formatDuration(route.durationMin))}${straight ? ' · straight-line est.' : ''}</span></div>`),
        keyboard: false, interactive: true, zIndexOffset: 360,
      });
      attachHover(tag, 'route', route);
      entityLayer.addLayer(tag);
    }
  }

  /* ------------------------------ Areas ------------------------------- */
  for (const area of state.areas) {
    const style = { color: '#ffb020', weight: 2.2, opacity: 0.95, fillColor: '#ffb020', fillOpacity: 0.13, interactive: true };
    let shapeLayer;
    let centre;
    if (area.shape === 'circle') {
      shapeLayer = L.circle([area.center.lat, area.center.lng], { ...style, radius: area.radiusM });
      centre = area.center;
    } else {
      shapeLayer = L.polygon(area.latlngs.map((p) => [p.lat, p.lng]), { ...style, ...(area.shape === 'freehand' ? { dashArray: '6 6' } : {}) });
      centre = polygonCentroid(area.latlngs);
    }
    attachHover(shapeLayer, 'area', area);
    entityLayer.addLayer(shapeLayer);
    if (centre) {
      const sub = area.shape === 'circle'
        ? `${formatDistance(area.radiusM / 1000)} radius`
        : `${area.shape === 'freehand' ? 'Freehand' : 'Polygon'} · ${polygonAreaKm2(area.latlngs).toFixed(2)} km²`;
      const tag = L.marker([centre.lat, centre.lng], {
        icon: tagIcon(`<div class="map-tag map-tag--area"><strong>${escapeHtml(area.name)}</strong><span>${escapeHtml(sub)}</span></div>`),
        keyboard: false, interactive: true, zIndexOffset: 320,
      });
      attachHover(tag, 'area', area);
      entityLayer.addLayer(tag);
    }
  }
}

function renderCounts() {
  const total = state.points.length + state.routes.length + state.areas.length;
  $('#totalChip').textContent = `${total} element${total === 1 ? '' : 's'}`;
  $('#plottedCount').textContent = String(total);
}

function renderAll() {
  if (!map) return;
  renderEntities();
  renderCounts();
  renderPlotted();
  $('#mapEmpty').hidden = state.points.length + state.routes.length + state.areas.length > 0;
  scheduleAutosave();
}

/* ------------------------------------------------------------------ */
/* Plotted tab                                                         */
/* ------------------------------------------------------------------ */

const EXCLUDED_COORD_ROWS = {
  point: new Set(['Position', '8-digit grid']),
  area: new Set(['Centre', 'Centroid', '8-digit grid']),
  route: new Set(),
};

function listCardHtml(kind, entity, title, subtitle, rows, coords) {
  const meta = rows.map((r) => `<div class="list-card__row"><dt>${escapeHtml(r.label)}</dt><dd>${escapeHtml(r.value).replace(/\n/g, '<br>')}</dd></div>`).join('');
  const coordHtml = coords.map((c) => `<span><em>${escapeHtml(c.label)}</em> ${escapeHtml(c.value).replace(/\n/g, ' · ')}</span>`).join('');
  const buttons = [
    `<button type="button" class="icon-btn" data-action="locate" title="Centre map" aria-label="Centre map on ${escapeHtml(entity.id)}"><svg class="icon"><use href="#i-target"/></svg></button>`,
  ];
  if (kind === 'point') buttons.push(`<button type="button" class="icon-btn" data-action="edit" title="Edit point" aria-label="Edit ${escapeHtml(entity.id)}"><svg class="icon"><use href="#i-edit"/></svg></button>`);
  else buttons.push(`<button type="button" class="icon-btn" data-action="rename" title="Rename" aria-label="Rename ${escapeHtml(entity.id)}"><svg class="icon"><use href="#i-edit"/></svg></button>`);
  buttons.push(`<button type="button" class="icon-btn icon-btn--danger" data-action="delete" title="Delete" aria-label="Delete ${escapeHtml(entity.id)}"><svg class="icon"><use href="#i-trash"/></svg></button>`);
  return `<article class="list-card" data-kind="${kind}" data-id="${escapeHtml(entity.id)}">
    <div class="list-card__head">
      <div class="list-card__title"><strong>${escapeHtml(title)}</strong><small>${escapeHtml(subtitle)}</small></div>
      <div class="list-card__actions">${buttons.join('')}</div>
    </div>
    ${meta ? `<dl class="list-card__rows">${meta}</dl>` : ''}
    ${coordHtml ? `<div class="list-card__coords">${coordHtml}</div>` : ''}
  </article>`;
}

function cardFromSummary(kind, entity, library) {
  const s = summarizeEntity(kind, entity, library);
  const excluded = EXCLUDED_COORD_ROWS[kind];
  const rows = s.rows.filter((r) => !excluded.has(r.label));
  const coords = s.rows
    .filter((r) => excluded.has(r.label))
    .map((r) => ({ label: ['Position', 'Centre', 'Centroid'].includes(r.label) ? 'Lat / Lon' : r.label, value: r.value }));
  let subtitle = s.commander || '';
  if (kind === 'point' && entity.troops.callsigns) subtitle = `${subtitle}${subtitle ? ' · ' : ''}${entity.troops.callsigns}`;
  return listCardHtml(kind, entity, s.title, subtitle, rows, coords);
}

function renderPlotted() {
  const lib = state.deviceLibrary;
  const totals = workspaceTotals(state);
  $('#statPoints').textContent = totals.points;
  $('#statRoutes').textContent = totals.routes;
  $('#statAreas').textContent = totals.areas;
  $('#statTroops').textContent = totals.troops;

  const sections = [];
  if (state.points.length) {
    sections.push(`<section class="plotted-group"><h3 class="plotted-group__title">Deployment points<span class="mini-chip">${state.points.length}</span></h3>${state.points.map((p) => cardFromSummary('point', p, lib)).join('')}</section>`);
  }
  if (state.routes.length) {
    sections.push(`<section class="plotted-group"><h3 class="plotted-group__title">Routes<span class="mini-chip">${state.routes.length}</span></h3>${state.routes.map((r) => cardFromSummary('route', r, lib)).join('')}</section>`);
  }
  if (state.areas.length) {
    sections.push(`<section class="plotted-group"><h3 class="plotted-group__title">Areas / AO<span class="mini-chip">${state.areas.length}</span></h3>${state.areas.map((a) => cardFromSummary('area', a, lib)).join('')}</section>`);
  }
  $('#plottedLists').innerHTML = sections.join('');
  $('#plottedEmpty').hidden = sections.length > 0;
}

function focusEntity(kind, id) {
  if (!map) return;
  if (kind === 'point') {
    const p = state.points.find((x) => x.id === id);
    if (p) map.setView([p.lat, p.lng], Math.max(map.getZoom(), 14));
    return;
  }
  if (kind === 'route') {
    const r = state.routes.find((x) => x.id === id);
    if (!r) return;
    const b = L.latLngBounds(r.geometry.map((p) => [p.lat, p.lng]));
    if (b.isValid()) map.fitBounds(b.pad(0.25));
    return;
  }
  const a = state.areas.find((x) => x.id === id);
  if (!a) return;
  if (a.shape === 'circle') map.fitBounds(L.latLng(a.center.lat, a.center.lng).toBounds(a.radiusM * 2).pad(0.15));
  else map.fitBounds(L.latLngBounds(a.latlngs.map((p) => [p.lat, p.lng])).pad(0.15));
}

function renameEntity(kind, id) {
  const list = kind === 'route' ? state.routes : state.areas;
  const entity = list.find((x) => x.id === id);
  if (!entity) return;
  openModal({
    title: kind === 'route' ? `Rename route ${id}` : `Rename area ${id}`,
    body: `<div class="field"><label for="renameInput">Name</label><input type="text" id="renameInput" maxlength="80" value="${escapeHtml(entity.name)}" autocomplete="off"><p class="field-error" id="err-renameInput" aria-live="polite"></p></div>`,
    actions: [
      { label: 'Cancel', kind: 'secondary' },
      { label: 'Save name', kind: 'primary', onClick: () => {
        const input = $('#renameInput');
        const value = input.value.trim().replace(/\s+/g, ' ');
        clearError('renameInput');
        if (!value) { setInlineError('renameInput', 'Enter a name.'); input.focus(); return false; }
        entity.name = value.slice(0, 80);
        renderAll();
        showToast(`Renamed to “${entity.name}”.`, 'success');
      } },
    ],
  });
  setTimeout(() => {
    const input = $('#renameInput');
    if (!input) return;
    input.focus();
    input.select();
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#modalRoot [data-modal-action="1"]')?.click(); } });
  }, 40);
}

function deleteEntity(kind, id) {
  const label = { point: 'deployment point', route: 'route', area: 'area' }[kind];
  openModal({
    title: `Delete ${label}?`,
    body: `<p class="modal-text">This removes <strong>${escapeHtml(id)}</strong> from the workspace. It cannot be undone.</p>`,
    actions: [
      { label: 'Cancel', kind: 'secondary' },
      { label: 'Delete', kind: 'danger', onClick: () => {
        if (kind === 'point') {
          state.points = state.points.filter((x) => x.id !== id);
          if (editingPointId === id) cancelEditPoint(true);
        } else if (kind === 'route') state.routes = state.routes.filter((x) => x.id !== id);
        else state.areas = state.areas.filter((x) => x.id !== id);
        renderAll();
        showToast(`${label[0].toUpperCase()}${label.slice(1)} ${id} deleted.`);
      } },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* Plan save / load / clear                                            */
/* ------------------------------------------------------------------ */

function savePlanJson() {
  const plan = buildPlanObject(state);
  const filename = `mission-plan-${fileStamp()}.json`;
  downloadBlob(new Blob([JSON.stringify(plan, null, 2)], { type: 'application/json' }), filename);
  showToast(`Plan saved as ${filename}.`, 'success');
}

function loadPlanOverwrite(incoming) {
  cancelInteraction(true);
  cancelEditPoint(true);
  state = incoming;
  draftComms = [];
  renderCommsRows();
  applyLayer(state.map.layer, state.map.hybrid, true);
  map.setView(state.map.center, state.map.zoom);
  saveSavedDeviceLibrary(state.deviceLibrary);
  renderAll();
  showToast('Workspace replaced with the uploaded plan.', 'success');
}

function loadPlanMerge(incoming) {
  cancelInteraction(true);
  cancelEditPoint(true);
  const { state: merged, stats } = mergePlans(state, incoming);
  state = merged;
  draftComms = draftComms.filter((c) => state.deviceLibrary.some((d) => d.id === c.deviceId));
  renderCommsRows();
  saveSavedDeviceLibrary(state.deviceLibrary);
  renderAll();
  const parts = [];
  if (stats.points) parts.push(`${stats.points} point${stats.points === 1 ? '' : 's'}`);
  if (stats.routes) parts.push(`${stats.routes} route${stats.routes === 1 ? '' : 's'}`);
  if (stats.areas) parts.push(`${stats.areas} area${stats.areas === 1 ? '' : 's'}`);
  if (stats.devices) parts.push(`${stats.devices} device${stats.devices === 1 ? '' : 's'}`);
  showToast(parts.length ? `Merged ${parts.join(', ')}.` : 'Plan merged. No new elements were added.', 'success', 5200);
}

function openLoadModal(incoming, filename) {
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const info = `${count(incoming.points.length, 'deployment point')}, ${count(incoming.routes.length, 'route')}, ${count(incoming.areas.length, 'area')} and ${count(incoming.deviceLibrary.length, 'comms device')}`;
  const current = `${count(state.points.length, 'point')}, ${count(state.routes.length, 'route')} and ${count(state.areas.length, 'area')}`;
  openModal({
    title: 'Load plan',
    body: `<p class="modal-text"><strong>${escapeHtml(filename)}</strong> contains ${escapeHtml(info)}.</p>
      <p class="modal-text">The current workspace has ${escapeHtml(current)}.</p>
      <div class="choice-grid">
        <div class="choice-card"><h3>Overwrite</h3><p>Clear the current workspace and replace it with the uploaded plan, including its map view and saved comms devices.</p></div>
        <div class="choice-card"><h3>Merge</h3><p>Keep the current workspace and add the uploaded points, routes, areas and devices. IDs are renumbered to avoid clashes.</p></div>
      </div>`,
    actions: [
      { label: 'Cancel', kind: 'secondary' },
      { label: 'Merge', kind: 'primary', onClick: () => loadPlanMerge(incoming) },
      { label: 'Overwrite workspace', kind: 'danger', onClick: () => loadPlanOverwrite(incoming) },
    ],
  });
}

function readPlanFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('The file could not be read.'));
    reader.readAsText(file);
  });
}

async function handlePlanFile(file) {
  try {
    const text = await readPlanFile(file);
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new Error('The file is not valid JSON.');
    }
    const incoming = normalizePlan(raw);
    openLoadModal(incoming, file.name);
  } catch (err) {
    openModal({
      title: 'Could not load plan',
      body: `<p class="modal-text">${escapeHtml(err?.message || 'The file could not be read.')}</p>
        <p class="modal-text modal-text--muted">Choose a .json plan file saved from Mission Planner (BANTMIC).</p>`,
      actions: [{ label: 'OK', kind: 'primary' }],
    });
  }
}

function clearWorkspace() {
  if (!state.points.length && !state.routes.length && !state.areas.length) {
    showToast('The workspace is already empty.', 'info');
    return;
  }
  openModal({
    title: 'Clear workspace?',
    body: '<p class="modal-text">This removes all plotted points, routes and areas. The commander, communication device library and map view are kept.</p>',
    actions: [
      { label: 'Cancel', kind: 'secondary' },
      { label: 'Clear workspace', kind: 'danger', onClick: () => {
        cancelInteraction(true);
        cancelEditPoint(true);
        state.points = [];
        state.routes = [];
        state.areas = [];
        renderAll();
        showToast('Workspace cleared.');
      } },
    ],
  });
}

/* ------------------------------------------------------------------ */
/* Briefing exports                                                    */
/* ------------------------------------------------------------------ */

function gatherViewInfo() {
  try {
    const b = map.getBounds();
    const sw = b.getSouthWest();
    const ne = b.getNorthEast();
    return { boundsText: `${formatLatLonPlain(sw.lat, sw.lng, 4)} → ${formatLatLonPlain(ne.lat, ne.lng, 4)}` };
  } catch {
    return { boundsText: '—' };
  }
}

function runPdfExport(operationName) {
  try {
    const data = buildReport(state, operationName, gatherViewInfo());
    const report = $('#printReport');
    report.innerHTML = renderPrintReportHtml(data);
    report.setAttribute('aria-hidden', 'false');
    const previousTitle = document.title;
    document.title = `Mission Plan - ${operationName}`;
    const restore = () => {
      window.removeEventListener('afterprint', restore);
      document.title = previousTitle;
      report.innerHTML = '';
      report.setAttribute('aria-hidden', 'true');
    };
    window.addEventListener('afterprint', restore);
    showToast('Print dialog opened. Choose “Save as PDF” to create the PDF.', 'info', 5200);
    setTimeout(() => window.print(), 60);
  } catch (err) {
    showToast(err?.message || 'Could not build the PDF briefing.', 'error');
  }
}

async function runWordExport(operationName) {
  try {
    const data = buildReport(state, operationName, gatherViewInfo());
    const result = await exportWordReport(data);
    if (result.kind === 'docx') showToast(`${result.filename} downloaded.`, 'success');
    else showToast(`Word library unavailable. Downloaded ${result.filename} — it opens in Word.`, 'warn', 5600);
  } catch (err) {
    showToast(err?.message || 'Could not create the Word document.', 'error');
  }
}

function promptOperationName(mode) {
  openModal({
    title: mode === 'pdf' ? 'Export PDF briefing' : 'Export Word briefing',
    body: `<p class="modal-text">Enter the name of the operation. It appears only in the exported briefing, not on the map.</p>
      <div class="field">
        <label for="operationNameInput">Name of operation <span class="req">*</span></label>
        <input type="text" id="operationNameInput" maxlength="90" placeholder="e.g. EXERCISE IRON RESOLVE" autocomplete="off">
        <p class="field-error" id="err-operationNameInput" aria-live="polite"></p>
      </div>`,
    actions: [
      { label: 'Cancel', kind: 'secondary' },
      { label: mode === 'pdf' ? 'Generate PDF' : 'Export Word', kind: 'primary', onClick: () => {
        const input = $('#operationNameInput');
        const name = input.value.trim().replace(/\s+/g, ' ');
        clearError('operationNameInput');
        if (name.length < 2) {
          setInlineError('operationNameInput', 'Enter the operation name (at least 2 characters).');
          input.focus();
          return false;
        }
        if (mode === 'pdf') runPdfExport(name);
        else runWordExport(name);
      } },
    ],
  });
  setTimeout(() => {
    const input = $('#operationNameInput');
    if (!input) return;
    input.focus();
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#modalRoot [data-modal-action="1"]')?.click(); } });
  }, 40);
}

/* ------------------------------------------------------------------ */
/* Panel, tools & misc controls                                        */
/* ------------------------------------------------------------------ */

function setPanelView(view) {
  const plotted = view === 'plotted';
  $('#deployView').hidden = plotted;
  $('#plottedView').hidden = !plotted;
  $('#viewDeployBtn').classList.toggle('is-active', !plotted);
  $('#viewPlottedBtn').classList.toggle('is-active', plotted);
  $('#viewDeployBtn').setAttribute('aria-selected', plotted ? 'false' : 'true');
  $('#viewPlottedBtn').setAttribute('aria-selected', plotted ? 'true' : 'false');
  if (plotted) renderPlotted();
}

function setTool(tool, { keepEdit = false } = {}) {
  if (!keepEdit) cancelInteraction();
  $$('.tool-tab').forEach((btn) => {
    const on = btn.dataset.tool === tool;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('#pointForm').hidden = tool !== 'point';
  $('#routePane').hidden = tool !== 'route';
  $('#areaPane').hidden = tool !== 'area';
  if (tool === 'point') clearError('route'); else clearError('area');
  if (tool !== 'point' && editingPointId) cancelEditPoint(true);
  setPanelView('deploy');
}

function setPanelCollapsed(collapsed, { persist = true } = {}) {
  prefs.panelCollapsed = Boolean(collapsed);
  $('#panel').classList.toggle('is-collapsed', prefs.panelCollapsed);
  const btn = $('#btnCollapsePanel');
  btn.setAttribute('aria-expanded', prefs.panelCollapsed ? 'false' : 'true');
  const label = prefs.panelCollapsed ? 'Expand deployment panel' : 'Collapse deployment panel';
  btn.setAttribute('aria-label', label);
  btn.title = prefs.panelCollapsed ? 'Expand panel' : 'Collapse panel';
  if (persist) savePreferences({ ...prefs });
  setTimeout(() => map?.invalidateSize(), 250);
}

function fitAll() {
  const pts = [];
  for (const p of state.points) pts.push([p.lat, p.lng]);
  for (const r of state.routes) for (const p of r.geometry) pts.push([p.lat, p.lng]);
  for (const a of state.areas) {
    if (a.shape === 'circle') {
      const b = L.latLng(a.center.lat, a.center.lng).toBounds(a.radiusM * 2);
      pts.push([b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]);
    } else {
      for (const p of a.latlngs) pts.push([p.lat, p.lng]);
    }
  }
  if (!pts.length) {
    showToast('Nothing is plotted yet. Add a point first.', 'info');
    return;
  }
  if (pts.length === 1) map.setView(pts[0], Math.max(map.getZoom(), 13));
  else map.fitBounds(L.latLngBounds(pts).pad(0.15));
}

/* ------------------------------------------------------------------ */
/* Event bindings                                                      */
/* ------------------------------------------------------------------ */

function bindEvents() {
  /* Topbar */
  $$('.coord-toggle__btn').forEach((btn) => btn.addEventListener('click', () => setCoordFormat(btn.dataset.format)));
  $('#btnUserGuidelines').addEventListener('click', openUserGuidelines);
  $('#btnSaveJson').addEventListener('click', savePlanJson);
  $('#btnLoadJson').addEventListener('click', () => $('#loadPlanInput').click());
  $('#loadPlanInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) handlePlanFile(file);
  });
  $('#btnExportPdf').addEventListener('click', () => promptOperationName('pdf'));
  $('#btnExportWord').addEventListener('click', () => promptOperationName('word'));

  /* Panel */
  $('#btnCollapsePanel').addEventListener('click', () => setPanelCollapsed(!prefs.panelCollapsed));
  $('#viewDeployBtn').addEventListener('click', () => setPanelView('deploy'));
  $('#viewPlottedBtn').addEventListener('click', () => setPanelView('plotted'));
  $('#btnGoDeploy').addEventListener('click', () => {
    setPanelView('deploy');
    setTool('point');
  });
  $('#btnClearAll').addEventListener('click', clearWorkspace);

  /* Commander */
  $('#commanderRank').addEventListener('change', () => { clearError('commanderRank'); syncCommander(); });
  $('#commanderName').addEventListener('input', () => { clearError('commanderName'); syncCommander(); });

  /* Tool tabs */
  $$('.tool-tab').forEach((btn) => btn.addEventListener('click', () => setTool(btn.dataset.tool)));

  /* Point form */
  $('#toggleDrone').addEventListener('click', () => {
    const on = $('#toggleDrone').getAttribute('aria-pressed') !== 'true';
    setAssetToggle($('#toggleDrone'), on);
    syncConditionals();
    clearError('droneModel'); clearError('stripLengthM'); clearError('stripHeadingDeg'); clearError('assets');
  });
  $('#toggleEw').addEventListener('click', () => {
    const on = $('#toggleEw').getAttribute('aria-pressed') !== 'true';
    setAssetToggle($('#toggleEw'), on);
    syncConditionals();
    clearError('ewModel'); clearError('coverageKm'); clearError('assets');
  });
  $('#toggleCamp').addEventListener('click', () => {
    const on = $('#toggleCamp').getAttribute('aria-pressed') !== 'true';
    setAssetToggle($('#toggleCamp'), on);
    syncConditionals();
    clearError('campName'); clearError('assets');
  });
  $('#droneModel').addEventListener('change', () => { syncConditionals(); clearError('droneModel'); });
  $('#ewModel').addEventListener('change', () => { syncConditionals(); clearError('ewModel'); });
  $('#stripEnabled').addEventListener('change', syncConditionals);
  $('#coverageEnabled').addEventListener('change', syncConditionals);
  $$('[data-coverage-preset]').forEach((chip) => chip.addEventListener('click', () => {
    $('#coverageKm').value = chip.dataset.coveragePreset;
    clearError('coverageKm');
  }));
  $('#pointForm').addEventListener('input', (e) => {
    const field = e.target.closest('[data-field]');
    if (field) { const key = field.dataset.field; if (key && $('#err-' + key)) clearError(key); }
    clearError('assets');
    updateTotals();
  });
  $('#pointForm').addEventListener('change', (e) => {
    const field = e.target.closest('[data-field]');
    if (field) { const key = field.dataset.field; if (key && $('#err-' + key)) clearError(key); }
  });
  $('#pointForm').addEventListener('submit', handlePointSubmit);
  $('#btnPointGps').addEventListener('click', () => requestLocation({ forPoint: true }));
  $('#btnCancelEdit').addEventListener('click', () => cancelEditPoint());

  /* Comms */
  $('#btnAddComms').addEventListener('click', () => {
    if (!state.deviceLibrary.length) { showToast('No devices in the library. Add one first.', 'warn'); return; }
    const used = new Set(draftComms.map((c) => c.deviceId));
    const next = state.deviceLibrary.find((d) => !used.has(d.id)) || state.deviceLibrary[0];
    draftComms.push({ deviceId: next.id, qty: 1 });
    clearError('comms');
    renderCommsRows();
    const rows = $$('.comms-row', $('#commsRows'));
    rows[rows.length - 1]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  $('#commsRows').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-comms-remove]');
    if (!btn) return;
    draftComms.splice(Number(btn.dataset.commsRemove), 1);
    clearError('comms');
    renderCommsRows();
  });
    $('#commsRows').addEventListener('input', (e) => {
    const row = e.target.closest('.comms-row');
    const field = e.target.dataset.commsField;
    if (!row || !field) return;
    const idx = Number(row.dataset.index);
    if (!draftComms[idx]) return;
    if (field === 'deviceId') draftComms[idx].deviceId = e.target.value;
    else draftComms[idx].qty = clampInt(e.target.value, 1, 9999, 1);
    clearError('comms');
  });
  $('#commsRows').addEventListener('change', (e) => {
    if (e.target.dataset.commsField === 'qty') e.target.value = clampInt(e.target.value, 1, 9999, 1);
  });
    $('#btnManageLibrary').addEventListener('click', openLibraryModal);

  /* Route pane */
  $('#btnStartRoute').addEventListener('click', startRoute);
  $('#btnFinishRoute').addEventListener('click', finishRoute);
  $('#btnUndoRoute').addEventListener('click', undoRoute);
  $('#btnCancelRoute').addEventListener('click', () => cancelInteraction());
  $('#routeWaypointList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-wp-remove]');
    if (!btn || interaction?.type !== 'route' || interaction.calculating) return;
    interaction.waypoints.splice(Number(btn.dataset.wpRemove), 1);
    clearError('route');
    refreshTempLayer();
    renderRouteDraftUi();
  });

  /* Area pane */
  $$('.shape-btn').forEach((btn) => btn.addEventListener('click', () => {
    selectedAreaShape = btn.dataset.shape;
    $$('.shape-btn').forEach((b) => {
      const on = b === btn;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (interaction?.type === 'area') cancelInteraction();
    setAreaGuide(selectedAreaShape);
    renderAreaDraftUi();
  }));
  $('#btnStartArea').addEventListener('click', startArea);
  $('#btnFinishArea').addEventListener('click', finishArea);
  $('#btnUndoArea').addEventListener('click', undoArea);
  $('#btnCancelArea').addEventListener('click', () => cancelInteraction());

  /* Plotted list */
  $('#plottedLists').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const card = btn.closest('.list-card');
    if (!card) return;
    const { kind, id } = card.dataset;
    const action = btn.dataset.action;
    if (action === 'locate') focusEntity(kind, id);
    else if (action === 'edit') { const p = state.points.find((x) => x.id === id); if (p) startEditPoint(p); }
    else if (action === 'rename') renameEntity(kind, id);
    else if (action === 'delete') deleteEntity(kind, id);
  });

  /* Map controls */
  $('#layerToggle').addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('#layerMenu');
    const open = menu.hidden;
    menu.hidden = !open;
    $('#layerToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    $('#layerControl').classList.toggle('is-open', open);
  });
  $$('.layer-option').forEach((btn) => btn.addEventListener('click', () => {
    applyLayer(btn.dataset.layer, state.map.layer === 'satellite' ? state.map.hybrid : false);
    closeLayerMenu();
  }));
  $('#hybridToggle').addEventListener('change', () => {
    applyLayer(state.map.layer, $('#hybridToggle').checked);
    closeLayerMenu();
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('#layerControl')) closeLayerMenu(); });
  $('#btnLocate').addEventListener('click', () => requestLocation({ forPoint: false }));
  $('#btnFit').addEventListener('click', fitAll);
  $('#btnRetryTiles').addEventListener('click', () => {
    setTileWarning(false);
    if (activeTile) activeTile.redraw();
    showToast('Reloading map tiles…');
  });

  /* Modal */
  const modalRoot = $('#modalRoot');
  modalRoot.addEventListener('click', (e) => {
    if (e.target.closest('[data-modal-close]')) { closeModal(); return; }
    const guideTab = e.target.closest('[data-guide-tab]');
    if (guideTab) { switchGuideTab(guideTab.dataset.guideTab); return; }
    const actionBtn = e.target.closest('[data-modal-action]');
    if (actionBtn) {
      const action = modalActions[Number(actionBtn.dataset.modalAction)];
      if (action) runModalAction(action, actionBtn);
      return;
    }
    const removeBtn = e.target.closest('[data-lib-remove]');
    if (removeBtn) removeDevice(removeBtn.dataset.libRemove);
  });

  /* Keyboard */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#modalRoot').hidden) { closeModal(); return; }
    if (!$('#layerMenu').hidden) { closeLayerMenu(); return; }
    if (interaction) cancelInteraction();
  });
}

/* ------------------------------------------------------------------ */
/* Auth / login                                                        */
/* ------------------------------------------------------------------ */

function showLoginScreen() {
  const screen = $('#loginScreen');
  if (screen) screen.style.display = 'flex';
  const app = $('#app');
  if (app) app.style.display = 'none';
}

function hideLoginScreen() {
  const screen = $('#loginScreen');
  if (screen) screen.style.display = 'none';
  const app = $('#app');
  if (app) app.style.display = 'flex';
}

function setLoginError(message) {
  const el = $('#loginError');
  if (!el) return;
  el.textContent = message;
  el.style.display = message ? 'block' : 'none';
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  setLoginError('');

  if (isSecurityLockedOut()) {
    showDeviceLockout();
    return;
  }

  if (isLockedOut()) {
    showLoginLockout();
    return;
  }

  const username = $('#loginUsername').value.trim();
  const password = $('#loginPassword').value;

  if (!username) { setLoginError('Enter your username.'); return; }
  if (!password) { setLoginError('Enter your password.'); return; }

  const hash = await hashPassword(password);

  if (username === DEFAULT_AUTH_USER && hash === DEFAULT_AUTH_HASH) {
    resetFailedAttempts();
    clearLockout();
    hideLoginScreen();
    showToast('Welcome, BANTMIC.', 'success');
    init();
    return;
  }

  const attempts = incrementFailedAttempts();
  const remaining = 5 - attempts;
  if (remaining <= 0) {
    setLockoutExpiry(Date.now() + 5 * 60 * 1000);
    showLoginLockout();
    setLoginError('Too many failed attempts. Login locked for 5 minutes.');
  } else {
    setLoginError(`Invalid credentials. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`);
  }
}

function showLoginLockout() {
  const el = $('#loginLockout');
  if (el) el.style.display = 'block';
  const timerEl = $('#lockoutTimer');
  const updateTimer = () => {
    const remaining = lockoutRemainingSeconds();
    if (timerEl) timerEl.textContent = Math.ceil(remaining / 60) || 1;
    if (remaining <= 0) {
      clearLockout();
      resetFailedAttempts();
      if (el) el.style.display = 'none';
      clearInterval(lockoutInterval);
    }
  };
  updateTimer();
  const lockoutInterval = setInterval(updateTimer, 1000);
}

function showDeviceLockout() {
  const el = $('#deviceLockout');
  if (el) el.style.display = 'block';
  const timerEl = $('#deviceLockoutTimer');
  const updateTimer = () => {
    const remaining = securityLockoutRemainingSeconds();
    if (timerEl) timerEl.textContent = Math.ceil(remaining / 60) || 1;
    if (remaining <= 0) {
      clearSecurityLockout();
      resetSecurityAttempts();
      if (el) el.style.display = 'none';
      clearInterval(lockoutInterval);
    }
  };
  updateTimer();
  const lockoutInterval = setInterval(updateTimer, 1000);
}

function handleForgotClick(e) {
  e.preventDefault();
  const section = $('#forgotSection');
  if (section) section.style.display = 'block';
  const err = $('#securityError');
  if (err) err.style.display = 'none';
  const reveal = $('#passwordReveal');
  if (reveal) reveal.style.display = 'none';
}

function handleSecurityBack() {
  const section = $('#forgotSection');
  if (section) section.style.display = 'none';
}

async function handleSecuritySubmit() {
  const errEl = $('#securityError');
  const answer = $('#securityAnswer').value.trim();
  if (!answer) {
    if (errEl) { errEl.textContent = 'Enter an answer.'; errEl.style.display = 'block'; }
    return;
  }

  if (isSecurityLockedOut()) {
    showDeviceLockout();
    return;
  }

  if (answer === '125') {
    resetSecurityAttempts();
    clearSecurityLockout();
    const reveal = $('#passwordReveal');
    if (reveal) reveal.style.display = 'block';
    const pwdEl = $('#revealedPassword');
    if (pwdEl) pwdEl.textContent = 'k9#R4m$vP2!xL7@nQ8*zW5&tY3';
    const mailto = $('#mailtoLink');
    if (mailto) {
      const subject = encodeURIComponent('Mission Planner password');
      const body = encodeURIComponent('Your Mission Planner password is: k9#R4m$vP2!xL7@nQ8*zW5&tY3');
      mailto.href = `mailto:?subject=${subject}&body=${body}`;
    }
    if (errEl) errEl.style.display = 'none';
  } else {
    const attempts = incrementSecurityAttempts();
    const remaining = 5 - attempts;
    if (remaining <= 0) {
      setSecurityLockoutExpiry(Date.now() + 60 * 60 * 1000);
      showDeviceLockout();
      if (errEl) { errEl.textContent = 'Too many wrong answers. Device locked for 1 hour.'; errEl.style.display = 'block'; }
    } else {
      if (errEl) { errEl.textContent = `Wrong answer. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`; errEl.style.display = 'block'; }
    }
  }
}

function bindLoginEvents() {
  const form = $('#loginForm');
  if (form) form.addEventListener('submit', handleLoginSubmit);
  const forgotLink = $('#lnkForgot');
  if (forgotLink) forgotLink.addEventListener('click', handleForgotClick);
  const securitySubmit = $('#btnSecuritySubmit');
  if (securitySubmit) securitySubmit.addEventListener('click', handleSecuritySubmit);
  const securityBack = $('#btnSecurityBack');
  if (securityBack) securityBack.addEventListener('click', handleSecurityBack);
}

function boot() {
  // Always show the login screen first.
  showLoginScreen();
  bindLoginEvents();
  if (isLockedOut()) showLoginLockout();
  if (isSecurityLockedOut()) showDeviceLockout();
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

function init() {
  prefs = loadPreferences();
  state = createInitialState();
  state.deviceLibrary = loadSavedDeviceLibrary();

  const auto = loadAutosave();
  if (auto) {
    const savedLib = state.deviceLibrary;
    state = auto;
    for (const device of savedLib) {
      if (!state.deviceLibrary.some((d) => d.name.toLowerCase() === device.name.toLowerCase())) state.deviceLibrary.push(device);
    }
    if (auto.commander) commander = { rank: auto.commander.rank || '', name: auto.commander.name || '' };
  }
  coordFormat = prefs.coordFormat === 'mgrs' ? 'mgrs' : 'latlon';

  initMap();
  bindEvents();

  /* Restore commander + comms rows */
  const rankOptions = $$('#commanderRank option').map((o) => o.value);
  $('#commanderRank').value = rankOptions.includes(commander.rank) ? commander.rank : '';
  $('#commanderName').value = commander.name;
  draftComms = [];
  renderCommsRows();
  syncConditionals();
  updateTotals();
  setAreaGuide('polygon');
  setCoordFormat(coordFormat, { silent: true });

  /* Map view + layer from restored state */
  if (!Array.isArray(state.map.center) || state.map.center.length !== 2) state.map.center = [...createInitialState().map.center];
  map.setView(state.map.center, state.map.zoom);
  applyLayer(state.map.layer, state.map.hybrid, true);

  /* Small screens start with the panel collapsed */
  const startCollapsed = window.innerWidth <= 900 ? true : Boolean(prefs.panelCollapsed);
  setPanelCollapsed(startCollapsed, { persist: false });

  /* Keep the map sized correctly on resize / orientation change */
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      map?.invalidateSize();
    }, 150);
  });
  renderAll();
  if (!storageAvailable()) $('#autosaveText').textContent = 'Autosave unavailable';
  else if (state.points.length || state.routes.length || state.areas.length) {
    showToast('Draft restored from this browser.', 'info');
    $('#autosaveText').textContent = 'Draft restored';
    } else {
    $('#autosaveText').textContent = 'Autosave ready';
    setTimeout(() => { $('#mapEmpty').hidden = true; }, 3000);
  }
  refreshTempLayer();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
