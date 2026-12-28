/**
 * Briefing exports: report data collection, print-ready PDF layout and
 * Word (.docx via docx.js, with a styled HTML-to-Word .doc fallback).
 */
import {
  TILE_LAYERS, VEHICLE_TYPES, escapeHtml, getPointType, formatCommander, formatTroops,
  formatVehicles, getEquipmentLines, getCommsText, deviceName, workspaceTotals,
  modelLabel, DRONE_MODELS, EW_MODELS,
} from './model.js';
import { formatLatLonPlain, formatMgrs, polygonAreaKm2, polygonCentroid } from './coords.js';
import { formatDistance, formatDuration } from './routing.js';

const SHAPE_LABEL = { polygon: 'Polygon', freehand: 'Freehand shape', circle: 'Circle' };

export function formatStamp(date = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(date).replace(',', ' ·');
  } catch {
    return date.toISOString();
  }
}

export function slugify(text) {
  return String(text || 'plan').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'plan';
}

export function fileStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ------------------------------------------------------------------ */
/* Report data                                                         */
/* ------------------------------------------------------------------ */

export function buildReport(state, operationName, viewInfo = {}) {
  const generatedAt = new Date();
  const totals = workspaceTotals(state);
  const lib = state.deviceLibrary;
  const map = state.map || {};
  const center = Array.isArray(map.center) ? map.center : [0, 0];
  const layerLabel = TILE_LAYERS[map.layer]?.label || 'Street / Road';

  const points = state.points.map((p) => ({
    id: p.id,
    type: getPointType(p),
    callsigns: p.troops.callsigns || '',
    commander: formatCommander(p.commander),
    latLon: formatLatLonPlain(p.lat, p.lng),
    grid: formatMgrs(p.lat, p.lng),
    troops: formatTroops(p.troops),
    vehicles: formatVehicles(p.vehicles),
    equipment: getEquipmentLines(p).join('\n'),
    comms: getCommsText(p, lib),
  }));

  const routes = state.routes.map((r) => {
    const start = r.waypoints[0];
    const end = r.waypoints[r.waypoints.length - 1];
    const stops = Math.max(0, r.waypoints.length - 2);
    return {
      id: r.id,
      name: r.name,
      commander: formatCommander(r.commander),
      waypointCount: `${r.waypoints.length} (start + ${stops} stop${stops === 1 ? '' : 's'} + destination)`,
      start: `${formatLatLonPlain(start.lat, start.lng)}\n${formatMgrs(start.lat, start.lng)}`,
      end: `${formatLatLonPlain(end.lat, end.lng)}\n${formatMgrs(end.lat, end.lng)}`,
      distance: formatDistance(r.distanceKm),
      eta: formatDuration(r.durationMin),
      routing: r.source === 'osrm' ? 'OSRM road route' : `Straight-line est. (${r.speedKmh || 40} km/h)`,
    };
  });

  const areas = state.areas.map((a) => {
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
      id: a.id,
      name: a.name,
      shape: SHAPE_LABEL[a.shape] || 'Area',
      commander: formatCommander(a.commander),
      custom: a.shape === 'freehand' ? 'Custom / freehand' : 'No',
      centreLatLon: formatLatLonPlain(centre.lat, centre.lng),
      centreGrid: formatMgrs(centre.lat, centre.lng),
      geometry,
    };
  });

  const commsByDevice = new Map();
  for (const p of state.points) {
    for (const c of p.comms || []) {
      const entry = commsByDevice.get(c.deviceId) || {
        name: deviceName(c.deviceId, lib),
        qty: 0,
        points: [],
      };
      entry.qty += c.qty;
      entry.points.push(`${p.id} ×${c.qty}`);
      commsByDevice.set(c.deviceId, entry);
    }
  }
  const comms = Array.from(commsByDevice.values()).map((c) => ({
    name: c.name,
    qty: c.qty,
    points: c.points.join(', '),
  }));

  const equipmentLines = [];
  for (const p of state.points) {
    const { drone, ew, strip } = p.equipment;
    if (drone.enabled) equipmentLines.push(`${p.id} · Drone — ${modelLabel(DRONE_MODELS, drone.model, drone.customModel)}`);
    if (drone.enabled && strip.enabled) {
      equipmentLines.push(`${p.id} · T/O strip — ${strip.name || 'Unnamed strip'} · ${strip.lengthM} m · ${String(strip.headingDeg).padStart(3, '0')}° · ${strip.surface}`);
    }
    if (ew.enabled) {
      const cov = ew.coverageEnabled ? `coverage radius ${ew.coverageKm} km` : 'coverage ring off';
      equipmentLines.push(`${p.id} · EW — ${modelLabel(EW_MODELS, ew.model, ew.customModel)} · ${cov}`);
    }
  }

  return {
    operationName: operationName || 'Untitled Operation',
    generatedAt,
    generatedAtText: formatStamp(generatedAt),
    map: {
      layerLabel: `${layerLabel}${map.hybrid ? ' + hybrid labels' : ''}`,
      zoom: Number.isFinite(Number(map.zoom)) ? Number(map.zoom) : '—',
      centerLatLon: formatLatLonPlain(Number(center[0]), Number(center[1]), 4),
      centerGrid: formatMgrs(Number(center[0]), Number(center[1])),
      bounds: viewInfo.boundsText || '—',
    },
    totals,
    points,
    routes,
    areas,
    comms,
    equipmentLines,
  };
}

/* ------------------------------------------------------------------ */
/* Print / PDF layout                                                  */
/* ------------------------------------------------------------------ */

function printTable(headers, rows, widths, extra = {}) {
  const head = `<thead><tr>${headers.map((h, i) => `<th style="width:${widths[i]}%">${escapeHtml(h)}</th>`).join('')}</tr></thead>`;
  let body;
  if (!rows.length) {
    body = `<tbody><tr><td colspan="${headers.length}" class="print-empty">${escapeHtml(extra.empty || 'No entries.')}</td></tr></tbody>`;
  } else {
    body = `<tbody>${rows.map((r) => `<tr>${r.map((cell, i) => {
      const cls = [extra.monoCols?.includes(i) ? 'mono' : '', extra.centerCols?.includes(i) ? 'center' : ''].filter(Boolean).join(' ');
      return `<td${cls ? ` class="${cls}"` : ''}>${escapeHtml(cell ?? '').replace(/\n/g, '<br>')}</td>`;
    }).join('')}</tr>`).join('')}</tbody>`;
  }
  return `<table class="print-table"><colgroup>${widths.map((w) => `<col style="width:${w}%">`).join('')}</colgroup>${head}${body}</table>`;
}

export function renderPrintReportHtml(data) {
  const t = data.totals;
  const overview = [
    ['Troops', `Officers ${t.officers} · JCOs ${t.jcos} · ORs ${t.ors} · Total ${t.troops}`],
    ['Vehicles', `${VEHICLE_TYPES.map((v) => `${v.label} ${t.vehicles[v.key]}`).join(' · ')} · Total ${t.vehicleCount}`],
    ['Equipment', `Drones ${t.drones} · EW assets ${t.ew} · Take-off/landing strips ${t.strips}`],
    ['Means of communication', `${data.comms.length ? data.comms.map((c) => `${c.name} ×${c.qty}`).join(' · ') : 'None allotted'}${data.comms.length ? ` · Total ${t.commsCount}` : ''}`],
    ['Plotted elements', `Deployment points ${t.points} · Routes ${t.routes} · Areas ${t.areas}${t.routes ? ` · Total route distance ${formatDistance(t.routesKm)} / ${formatDuration(t.routesMin)}` : ''}`],
  ];
  const overviewHtml = `<table class="print-table print-kv">${overview.map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`).join('')}</table>`;

  const pointRows = data.points.map((p) => [
    p.id, p.type, p.commander, p.latLon, p.grid,
    `${p.troops}${p.callsigns ? `\nCallsigns: ${p.callsigns}` : ''}`,
    p.vehicles, p.equipment, p.comms,
  ]);
  const routeRows = data.routes.map((r) => [r.id, r.name, r.commander, r.waypointCount, r.start, r.end, r.distance, r.eta, r.routing]);
  const areaRows = data.areas.map((a) => [a.id, a.name, a.shape, a.commander, a.centreLatLon, a.centreGrid, a.geometry]);
  const commsRows = data.comms.map((c) => [c.name, String(c.qty), c.points]);
  const equipmentRows = data.equipmentLines.map((line) => {
    const [id, ...rest] = line.split(' · ');
    return [id, rest.join(' · ')];
  });

  return `
  <header class="print-head">
    <p class="print-brand">MISSION PLANNER (BANTMIC) · DEPLOYMENT BRIEF</p>
    <h1>Operation ${escapeHtml(data.operationName)}</h1>
    <p class="print-sub">Mission Deployment Plan &amp; Briefing</p>
    <div class="print-meta">
      <span><b>Date / time:</b> ${escapeHtml(data.generatedAtText)}</span>
      <span><b>Map view:</b> ${escapeHtml(data.map.layerLabel)} · Zoom ${escapeHtml(String(data.map.zoom))} · Centre ${escapeHtml(data.map.centerLatLon)}</span>
      <span><b>Centre grid:</b> ${escapeHtml(data.map.centerGrid)}</span>
      <span><b>View bounds:</b> ${escapeHtml(data.map.bounds)}</span>
    </div>
  </header>

  <section class="print-section">
    <h2>1. Deployment Overview</h2>
    ${overviewHtml}
  </section>

  <section class="print-section">
    <h2>2. Deployment Points</h2>
    ${printTable(['ID', 'Type', 'Commander', 'Lat / Lon', '8-digit Grid', 'Troops / Callsigns', 'Vehicles', 'Equipment', 'Comms'],
      pointRows, [5, 8, 13, 11, 12, 12, 11, 16, 12], { empty: 'No deployment points plotted.', monoCols: [4] })}
  </section>

  <section class="print-section">
    <h2>3. Routes</h2>
    ${printTable(['ID', 'Name', 'Commander', 'Waypoints', 'Start (Lat / Lon & Grid)', 'Destination (Lat / Lon & Grid)', 'Distance', 'Est. Time', 'Routing'],
      routeRows, [5, 11, 12, 11, 14, 14, 8, 8, 17], { empty: 'No routes planned.', monoCols: [4, 5] })}
  </section>

  <section class="print-section">
    <h2>4. Areas of Operations</h2>
    ${printTable(['ID', 'Name', 'Shape', 'Commander', 'Centre / Centroid', '8-digit Grid', 'Geometry'],
      areaRows, [6, 14, 11, 16, 13, 13, 27], { empty: 'No areas drawn.', monoCols: [5] })}
  </section>

  <section class="print-section">
    <h2>5. Means of Communication — Allotment</h2>
    ${printTable(['Communication device', 'Total qty', 'Allotted to (point × qty)'], commsRows, [40, 12, 48], { empty: 'No communication devices allotted.', centerCols: [1] })}
  </section>

  <section class="print-section">
    <h2>6. Equipment Detail</h2>
    ${printTable(['Point', 'Equipment'], equipmentRows, [10, 90], { empty: 'No equipment plotted.' })}
  </section>

  <footer class="print-foot">
    Generated by Mission Planner (BANTMIC) · ${escapeHtml(data.generatedAtText)} · Operation ${escapeHtml(data.operationName)}
  </footer>`;
}

/* ------------------------------------------------------------------ */
/* Word export (.docx via docx.js, HTML fallback .doc)                 */
/* ------------------------------------------------------------------ */

const FONT = 'Segoe UI';

function docxTable(d, headers, widths, rows, opts = {}) {
  const { Table, TableRow, TableCell, Paragraph, TextRun, WidthType, AlignmentType, BorderStyle, ShadingType, VerticalAlign } = d;
  const BORDER = { style: BorderStyle.SINGLE, size: 4, color: '9FB0C6' };
  const borders = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER };

  const cell = (text, o = {}) => {
    const align = o.center ? AlignmentType.CENTER : AlignmentType.LEFT;
    const lines = String(text ?? '').split('\n');
    const children = lines.map((line) => new Paragraph({
      alignment: align,
      spacing: { before: 0, after: 0, line: 230 },
      children: [new TextRun({
        text: line || ' ',
        bold: Boolean(o.header || o.bold),
        size: o.header ? 15 : 16,
        color: o.header ? 'FFFFFF' : '152238',
        font: o.mono ? 'Consolas' : FONT,
      })],
    }));
    const options = {
      borders, verticalAlign: VerticalAlign.CENTER,
      margins: { top: 50, bottom: 50, left: 80, right: 80 },
      children,
    };
    if (o.width) options.width = { size: o.width, type: WidthType.PERCENTAGE };
    if (o.header) options.shading = { type: ShadingType.CLEAR, color: 'auto', fill: '0F2137' };
    else if (o.fill) options.shading = { type: ShadingType.CLEAR, color: 'auto', fill: o.fill };
    return new TableCell(options);
  };

  const headerRow = new TableRow({
    tableHeader: true,
    children: headers.map((h, i) => cell(h, { header: true, width: widths[i], center: opts.centerCols?.includes(i) })),
  });
  const bodyRows = rows.length
    ? rows.map((r, ri) => new TableRow({
      children: r.map((c, i) => cell(c, {
        width: widths[i],
        center: opts.centerCols?.includes(i),
        mono: opts.monoCols?.includes(i),
        fill: ri % 2 ? 'F2F5F9' : undefined,
      })),
    }))
    : [new TableRow({ children: [cell(opts.empty || 'No entries.', { width: 100, fill: 'F7F9FC' })] })];

  return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [headerRow, ...bodyRows] });
}

function buildDocx(data) {
  const d = window.docx;
  const { Document, Paragraph, TextRun, Table, TableRow, TableCell, Footer, AlignmentType, BorderStyle, WidthType, ShadingType, PageOrientation, VerticalAlign } = d;
  const t = data.totals;

  const sectionTitle = (text) => new Paragraph({
    spacing: { before: 260, after: 110 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: 'C98A12', space: 3 } },
    children: [new TextRun({ text: text.toUpperCase(), bold: true, size: 21, color: '0F2137', font: FONT })],
  });
  const spacer = (after = 70) => new Paragraph({ spacing: { after }, children: [] });
  const kv = (label, value) => new Paragraph({
    spacing: { after: 40 },
    children: [
      new TextRun({ text: `${label}: `, bold: true, size: 18, color: '334155', font: FONT }),
      new TextRun({ text: String(value), size: 18, color: '152238', font: FONT }),
    ],
  });

  const overviewRows = [
    ['Troops', `Officers ${t.officers} · JCOs ${t.jcos} · ORs ${t.ors} · Total ${t.troops}`],
    ['Vehicles', `${VEHICLE_TYPES.map((v) => `${v.label} ${t.vehicles[v.key]}`).join(' · ')} · Total ${t.vehicleCount}`],
    ['Equipment', `Drones ${t.drones} · EW assets ${t.ew} · Take-off/landing strips ${t.strips}`],
    ['Means of communication', `${data.comms.length ? data.comms.map((c) => `${c.name} ×${c.qty}`).join(' · ') : 'None allotted'}${data.comms.length ? ` · Total ${t.commsCount}` : ''}`],
    ['Plotted elements', `Deployment points ${t.points} · Routes ${t.routes} · Areas ${t.areas}`],
  ];
  const kvTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: overviewRows.map(([k, v], i) => new TableRow({
      children: [
        new TableCell({
          width: { size: 24, type: WidthType.PERCENTAGE },
          borders: (() => { const b = { style: BorderStyle.SINGLE, size: 4, color: '9FB0C6' }; return { top: b, bottom: b, left: b, right: b }; })(),
          shading: { type: ShadingType.CLEAR, color: 'auto', fill: i % 2 ? 'F2F5F9' : 'E8EEF6' },
          margins: { top: 50, bottom: 50, left: 80, right: 80 },
          children: [new Paragraph({ spacing: { after: 0 }, children: [new TextRun({ text: k, bold: true, size: 17, color: '0F2137', font: FONT })] })],
        }),
        new TableCell({
          width: { size: 76, type: WidthType.PERCENTAGE },
          borders: (() => { const b = { style: BorderStyle.SINGLE, size: 4, color: '9FB0C6' }; return { top: b, bottom: b, left: b, right: b }; })(),
          shading: { type: ShadingType.CLEAR, color: 'auto', fill: i % 2 ? 'F2F5F9' : undefined },
          margins: { top: 50, bottom: 50, left: 80, right: 80 },
          children: [new Paragraph({ spacing: { after: 0 }, children: [new TextRun({ text: v, size: 17, color: '152238', font: FONT })] })],
        }),
      ],
    })),
  });

  const children = [
    new Paragraph({
      spacing: { after: 40 },
      children: [new TextRun({ text: 'MISSION PLANNER (BANTMIC) · DEPLOYMENT BRIEF', bold: true, size: 16, color: 'B36B00', font: FONT })],
    }),
    new Paragraph({
      spacing: { after: 50 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: '0F2137', space: 6 } },
      children: [new TextRun({ text: `Operation ${data.operationName}`, bold: true, size: 40, color: '0F2137', font: FONT })],
    }),
    new Paragraph({
      spacing: { after: 90 },
      children: [new TextRun({ text: 'Mission Deployment Plan & Briefing', size: 20, color: '475569', font: FONT })],
    }),
    kv('Date / time', data.generatedAtText),
    kv('Map view', `${data.map.layerLabel} · Zoom ${data.map.zoom}`),
    kv('Map centre', `${data.map.centerLatLon}  |  Grid ${data.map.centerGrid}`),
    kv('View bounds', data.map.bounds),
    spacer(40),

    sectionTitle('1. Deployment Overview'),
    kvTable,
    spacer(40),

    sectionTitle('2. Deployment Points'),
    docxTable(d,
      ['ID', 'Type', 'Commander', 'Lat / Lon', '8-digit Grid', 'Troops / Callsigns', 'Vehicles', 'Equipment', 'Comms'],
      [5, 8, 13, 11, 12, 12, 11, 16, 12],
      data.points.map((p) => [p.id, p.type, p.commander, p.latLon, p.grid, `${p.troops}${p.callsigns ? `\nCallsigns: ${p.callsigns}` : ''}`, p.vehicles, p.equipment, p.comms]),
      { empty: 'No deployment points plotted.', monoCols: [4] }),
    spacer(40),

    sectionTitle('3. Routes'),
    docxTable(d,
      ['ID', 'Name', 'Commander', 'Waypoints', 'Start (Lat / Lon & Grid)', 'Destination (Lat / Lon & Grid)', 'Distance', 'Est. Time', 'Routing'],
      [5, 11, 12, 11, 14, 14, 8, 8, 17],
      data.routes.map((r) => [r.id, r.name, r.commander, r.waypointCount, r.start, r.end, r.distance, r.eta, r.routing]),
      { empty: 'No routes planned.', monoCols: [4, 5] }),
    spacer(40),

    sectionTitle('4. Areas of Operations'),
    docxTable(d,
      ['ID', 'Name', 'Shape', 'Commander', 'Centre / Centroid', '8-digit Grid', 'Geometry'],
      [6, 14, 11, 16, 13, 13, 27],
      data.areas.map((a) => [a.id, a.name, a.shape, a.commander, a.centreLatLon, a.centreGrid, a.geometry]),
      { empty: 'No areas drawn.', monoCols: [5] }),
    spacer(40),

    sectionTitle('5. Means of Communication — Allotment'),
    docxTable(d,
      ['Communication device', 'Total qty', 'Allotted to (point × qty)'],
      [40, 12, 48],
      data.comms.map((c) => [c.name, String(c.qty), c.points]),
      { empty: 'No communication devices allotted.', centerCols: [1] }),
    spacer(40),

    sectionTitle('6. Equipment Detail'),
    docxTable(d,
      ['Point', 'Equipment'],
      [10, 90],
      data.equipmentLines.map((line) => { const [id, ...rest] = line.split(' · '); return [id, rest.join(' · ')]; }),
      { empty: 'No equipment plotted.' }),
  ];

  const footer = new Footer({
    children: [new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({
        text: `Mission Planner (BANTMIC) · Operation ${data.operationName} · ${data.generatedAtText}`,
        size: 14, color: '64748B', font: FONT,
      })],
    })],
  });

  return new Document({
    creator: 'Mission Planner (BANTMIC)',
    title: `Operation ${data.operationName} — Mission Plan`,
    description: 'Generated by Mission Planner (BANTMIC)',
    styles: { default: { document: { run: { font: FONT, size: 18, color: '152238' } } } },
    sections: [{
      properties: {
        page: {
          size: { width: 16838, height: 11906, orientation: PageOrientation.LANDSCAPE },
          margin: { top: 720, bottom: 720, left: 720, right: 720 },
        },
      },
      footers: { default: footer },
      children,
    }],
  });
}

function buildWordFallbackHtml(data) {
  const esc = (v) => escapeHtml(v).replace(/\n/g, '<br>');
  const table = (headers, rows, widths, empty, centerCols = []) => {
    const head = `<tr>${headers.map((h, i) => `<th width="${widths[i]}%" style="width:${widths[i]}%;background:#0f2137;color:#ffffff;border:1px solid #9fb0c6;padding:5px 6px;font:bold 9pt 'Segoe UI',Arial,sans-serif;text-align:left;">${escapeHtml(h)}</th>`).join('')}</tr>`;
    const body = rows.length
      ? rows.map((r, ri) => `<tr>${r.map((c, i) => `<td width="${widths[i]}%" style="width:${widths[i]}%;border:1px solid #9fb0c6;padding:5px 6px;font:9pt 'Segoe UI',Arial,sans-serif;color:#152238;vertical-align:top;${ri % 2 ? 'background:#f2f5f9;' : ''}${centerCols.includes(i) ? 'text-align:center;' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')
      : `<tr><td colspan="${headers.length}" style="border:1px solid #9fb0c6;padding:6px;font:9pt 'Segoe UI',Arial,sans-serif;color:#5b6b80;">${escapeHtml(empty)}</td></tr>`;
    return `<table width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;">${head}${body}</table>`;
  };
  const section = (title) => `<h2 style="font:bold 12pt 'Segoe UI',Arial,sans-serif;color:#0f2137;border-bottom:2px solid #c98a12;padding-bottom:3px;margin:18px 0 8px 0;">${escapeHtml(title)}</h2>`;
  const t = data.totals;

  return `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8"><title>Operation ${escapeHtml(data.operationName)} — Mission Plan</title>
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom></w:WordDocument></xml><![endif]-->
<style>@page WordSection1 { size: 29.7cm 21.0cm; mso-page-orientation: landscape; margin: 1.27cm 1.27cm 1.27cm 1.27cm; } div.WordSection1 { page: WordSection1; } body { font-family: 'Segoe UI', Arial, sans-serif; color: #152238; }</style>
</head><body><div class="WordSection1">
<p style="font:bold 8.5pt 'Segoe UI',Arial,sans-serif;color:#b36b00;letter-spacing:1px;margin:0 0 4px 0;">MISSION PLANNER (BANTMIC) · DEPLOYMENT BRIEF</p>
<h1 style="font:bold 22pt 'Segoe UI',Arial,sans-serif;color:#0f2137;margin:0 0 2px 0;border-bottom:3px solid #0f2137;padding-bottom:6px;">Operation ${escapeHtml(data.operationName)}</h1>
<p style="font:11pt 'Segoe UI',Arial,sans-serif;color:#475569;margin:4px 0 10px 0;">Mission Deployment Plan &amp; Briefing</p>
<p style="font:9pt 'Segoe UI',Arial,sans-serif;margin:2px 0;"><b>Date / time:</b> ${escapeHtml(data.generatedAtText)}</p>
<p style="font:9pt 'Segoe UI',Arial,sans-serif;margin:2px 0;"><b>Map view:</b> ${escapeHtml(data.map.layerLabel)} · Zoom ${escapeHtml(String(data.map.zoom))}</p>
<p style="font:9pt 'Segoe UI',Arial,sans-serif;margin:2px 0;"><b>Map centre:</b> ${escapeHtml(data.map.centerLatLon)} | Grid ${escapeHtml(data.map.centerGrid)}</p>
<p style="font:9pt 'Segoe UI',Arial,sans-serif;margin:2px 0;"><b>View bounds:</b> ${escapeHtml(data.map.bounds)}</p>

${section('1. Deployment Overview')}
<table width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
<tr><td width="24%" style="border:1px solid #9fb0c6;background:#e8eef6;padding:5px 6px;font:bold 9pt 'Segoe UI',Arial,sans-serif;"><b>Troops</b></td><td width="76%" style="border:1px solid #9fb0c6;padding:5px 6px;font:9pt 'Segoe UI',Arial,sans-serif;">Officers ${t.officers} · JCOs ${t.jcos} · ORs ${t.ors} · Total ${t.troops}</td></tr>
<tr><td style="border:1px solid #9fb0c6;background:#e8eef6;padding:5px 6px;font:bold 9pt 'Segoe UI',Arial,sans-serif;"><b>Vehicles</b></td><td style="border:1px solid #9fb0c6;padding:5px 6px;font:9pt 'Segoe UI',Arial,sans-serif;">${VEHICLE_TYPES.map((v) => `${v.label} ${t.vehicles[v.key]}`).join(' · ')} · Total ${t.vehicleCount}</td></tr>
<tr><td style="border:1px solid #9fb0c6;background:#e8eef6;padding:5px 6px;font:bold 9pt 'Segoe UI',Arial,sans-serif;"><b>Equipment</b></td><td style="border:1px solid #9fb0c6;padding:5px 6px;font:9pt 'Segoe UI',Arial,sans-serif;">Drones ${t.drones} · EW assets ${t.ew} · Take-off/landing strips ${t.strips}</td></tr>
<tr><td style="border:1px solid #9fb0c6;background:#e8eef6;padding:5px 6px;font:bold 9pt 'Segoe UI',Arial,sans-serif;"><b>Means of communication</b></td><td style="border:1px solid #9fb0c6;padding:5px 6px;font:9pt 'Segoe UI',Arial,sans-serif;">${escapeHtml(data.comms.length ? data.comms.map((c) => `${c.name} ×${c.qty}`).join(' · ') : 'None allotted')}</td></tr>
<tr><td style="border:1px solid #9fb0c6;background:#e8eef6;padding:5px 6px;font:bold 9pt 'Segoe UI',Arial,sans-serif;"><b>Plotted elements</b></td><td style="border:1px solid #9fb0c6;padding:5px 6px;font:9pt 'Segoe UI',Arial,sans-serif;">Deployment points ${t.points} · Routes ${t.routes} · Areas ${t.areas}</td></tr>
</table>

${section('2. Deployment Points')}
${table(['ID', 'Type', 'Commander', 'Lat / Lon', '8-digit Grid', 'Troops / Callsigns', 'Vehicles', 'Equipment', 'Comms'],
  data.points.map((p) => [p.id, p.type, p.commander, p.latLon, p.grid, `${p.troops}${p.callsigns ? `\nCallsigns: ${p.callsigns}` : ''}`, p.vehicles, p.equipment, p.comms]),
  [5, 8, 13, 11, 12, 12, 11, 16, 12], 'No deployment points plotted.')}

${section('3. Routes')}
${table(['ID', 'Name', 'Commander', 'Waypoints', 'Start', 'Destination', 'Distance', 'Est. Time', 'Routing'],
  data.routes.map((r) => [r.id, r.name, r.commander, r.waypointCount, r.start, r.end, r.distance, r.eta, r.routing]),
  [5, 11, 12, 11, 14, 14, 8, 8, 17], 'No routes planned.')}

${section('4. Areas of Operations')}
${table(['ID', 'Name', 'Shape', 'Commander', 'Centre / Centroid', '8-digit Grid', 'Geometry'],
  data.areas.map((a) => [a.id, a.name, a.shape, a.commander, a.centreLatLon, a.centreGrid, a.geometry]),
  [6, 14, 11, 16, 13, 13, 27], 'No areas drawn.')}

${section('5. Means of Communication — Allotment')}
${table(['Communication device', 'Total qty', 'Allotted to (point × qty)'],
  data.comms.map((c) => [c.name, String(c.qty), c.points]), [40, 12, 48], 'No communication devices allotted.', [1])}

${section('6. Equipment Detail')}
${table(['Point', 'Equipment'],
  data.equipmentLines.map((line) => { const [id, ...rest] = line.split(' · '); return [id, rest.join(' · ')]; }), [10, 90], 'No equipment plotted.')}

<p style="font:8pt 'Segoe UI',Arial,sans-serif;color:#64748b;margin-top:18px;text-align:center;">Generated by Mission Planner (BANTMIC) · ${escapeHtml(data.generatedAtText)} · Operation ${escapeHtml(data.operationName)}</p>
</div></body></html>`;
}

export async function exportWordReport(data) {
  const base = `mission-plan-${slugify(data.operationName)}-${fileStamp()}`;
  if (typeof window !== 'undefined' && window.docx && window.docx.Document) {
    const doc = buildDocx(data);
    const blob = await window.docx.Packer.toBlob(doc);
    downloadBlob(blob, `${base}.docx`);
    return { filename: `${base}.docx`, kind: 'docx' };
  }
  const html = buildWordFallbackHtml(data);
  downloadBlob(new Blob(['\ufeff', html], { type: 'application/msword' }), `${base}.doc`);
  return { filename: `${base}.doc`, kind: 'doc-fallback' };
}
