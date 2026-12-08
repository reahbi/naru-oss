'use strict';
// naru deck (docs/specs/deck-universal.md §1, §3.2): single source of truth for
// device geometry resolution, bundled Elgato profile mapping, and host detection.

const fs = require('fs');
const path = require('path');

let CATALOG = { version: 1, devices: [] };
try {
  CATALOG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'device-catalog.json'), 'utf8'));
} catch { /* catalog optional */ }

const BY_ID = new Map(CATALOG.devices.map((d) => [d.id, d]));

function catalog() {
  return CATALOG.devices;
}

function deviceById(id) {
  return BY_ID.get(id) || null;
}

/**
 * Resolves a DeviceGeometry from Elgato/OpenDeck device metadata:
 * { id?, name?, type?, size?: { columns, rows } }.
 * Falls back to a synthesized geometry when an unknown model connects.
 */
function resolveDeviceGeometry(info) {
  if (!info || typeof info !== 'object') return deviceById('mirabox-n4pro');
  if (typeof info.catalogId === 'string' && BY_ID.has(info.catalogId)) return BY_ID.get(info.catalogId);

  const name = String(info.name || '').toLowerCase();
  const type = Number.isInteger(info.type) ? info.type : null;
  const cols = Number(info.size?.columns) || 0;
  const rows = Number(info.size?.rows) || 0;

  // Name hints take precedence for Mirabox / Ulanzi models that share Elgato DeviceTypes or run on OpenDeck.
  if (/ulanzi|d200x/i.test(name)) return deviceById(/d200x/i.test(name) ? 'ulanzi-d200x' : 'ulanzi-d200');
  if (/n4\s*pro|akp05|mirabox/i.test(name)) {
    if (/n3|akp03/i.test(name)) return deviceById('mirabox-n3');
    if (/hsv293/i.test(name)) return deviceById('mirabox-hsv293');
    if (/m18/i.test(name)) return deviceById('mirabox-m18');
    return deviceById(/n4\s*pro/i.test(name) ? 'mirabox-n4pro' : 'mirabox-n4');
  }
  if (/studio/i.test(name)) return deviceById('elgato-studio');
  if (/\+\s*xl|plus\s*xl/i.test(name)) return deviceById('elgato-plus-xl');
  if (/neo/i.test(name)) return deviceById('elgato-neo');
  if (/mini/i.test(name)) return deviceById('elgato-mini');
  if (/xl/i.test(name)) return deviceById('elgato-xl');
  if (/mk\.?2|original/i.test(name)) return deviceById('elgato-mk2');

  // Elgato SDK DeviceType mapping:
  // 0 = Stream Deck / MK.2 (5x3), 1 = Mini (3x2), 2 = XL (8x4), 7 = Plus / Mirabox N4 Pro, 9 = Neo (4x2), 10 = Studio
  if (type === 7) {
    if (cols >= 5) return deviceById('mirabox-n4pro');
    return deviceById('elgato-plus');
  }
  if (type === 0) return deviceById('elgato-mk2');
  if (type === 1) return deviceById('elgato-mini');
  if (type === 2) return deviceById('elgato-xl');
  if (type === 9) return deviceById('elgato-neo');
  if (type === 10) return deviceById('elgato-studio');

  // Size-based matching when DeviceType is absent or unrecognized.
  if (cols > 0 && rows > 0) {
    if (cols === 5 && rows === 2) return deviceById('mirabox-n4pro');
    if (cols === 4 && rows === 2) return deviceById('elgato-plus');
    if (cols === 3 && rows === 2) return deviceById('elgato-mini');
    if (cols === 5 && rows === 3) return deviceById('elgato-mk2');
    if (cols === 8 && rows === 4) return deviceById('elgato-xl');
    return synthesizeGeometry(cols, rows, name, type);
  }

  return deviceById('mirabox-n4pro');
}

function synthesizeGeometry(cols, rows, name = '', type = null) {
  const total = cols * rows;
  const compact = total <= 6;
  const hasRows = rows >= 3;
  return {
    id: `generic-${cols}x${rows}`,
    tier: 2,
    verified: 'unverified',
    brand: 'generic',
    displayName: name || `Deck (${cols}x${rows})`,
    ...(Number.isInteger(type) ? { elgatoDeviceType: type } : {}),
    profile: hasRows ? (cols >= 8 ? 'profiles/naru-xl' : 'profiles/naru-mk2') : (compact ? 'profiles/naru-mini' : 'profiles/naru'),
    grid: { cols, rows, keyPx: compact ? 72 : 112, bezelGapRatio: 0.18 },
    encoders: 0,
    extraPhysicalButtons: 0,
    transport: 'per-key',
    density: compact ? 'compact' : 'standard',
    defaultSummaryMode: hasRows ? 'virtual-strip' : 'full-overlay',
  };
}

/** Returns the bundled Elgato profile name for a device geometry. */
function profileForDevice(geometry) {
  if (!geometry) return 'profiles/naru';
  if (typeof geometry.profile === 'string' && geometry.profile) return geometry.profile;
  if (geometry.elgatoDeviceType === 0) return 'profiles/naru-mk2';
  if (geometry.elgatoDeviceType === 1) return 'profiles/naru-mini';
  if (geometry.elgatoDeviceType === 2) return 'profiles/naru-xl';
  if (geometry.elgatoDeviceType === 9) return 'profiles/naru-neo';
  return 'profiles/naru';
}

/**
 * D0-1 confirmed host check: OpenDeck passes a pluginUUID ending with '.sdPlugin'
 * (or application name 'OpenDeck') and restricts switchToProfile to starterpack.
 */
function isOpenDeckHost(pluginUUID, info) {
  if (typeof pluginUUID === 'string' && pluginUUID.endsWith('.sdPlugin')) return true;
  const appName = String(info?.application?.name || '');
  return /opendeck/i.test(appName);
}

/**
 * Computes a stable row-major index (0..N-1) for every visible seat key on one device.
 * Works identically to `row * 4 + col` on 4x2 decks while never colliding on 5-col MK.2,
 * 8-col XL, 3-col Mini, or arbitrary user-placed layouts.
 * @param {Map<string, { col: number, row: number }>} seatCoords
 * @returns {Map<string, number>}
 */
function seatIndexMap(seatCoords) {
  const ordered = [...seatCoords.entries()].sort((a, b) => {
    const dr = (a[1]?.row ?? 0) - (b[1]?.row ?? 0);
    if (dr !== 0) return dr;
    const dc = (a[1]?.col ?? 0) - (b[1]?.col ?? 0);
    if (dc !== 0) return dc;
    return String(a[0]).localeCompare(String(b[0]));
  });
  const out = new Map();
  ordered.forEach(([context], idx) => out.set(context, idx));
  return out;
}

module.exports = {
  catalog,
  deviceById,
  resolveDeviceGeometry,
  synthesizeGeometry,
  profileForDevice,
  isOpenDeckHost,
  seatIndexMap,
};
