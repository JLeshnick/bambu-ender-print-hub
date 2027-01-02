/* Shared Spool Shelf visuals, rich hover tooltips, Swap Log, Spool Sheet,
 * Edit / K-Values modal, and Ender S1+ Vault/Moonraker spool sync.
 * Modeled 1:1 after the X2D golden model (cards/ams-graphic.js) so X2D solo,
 * S1+ solo, and All communal shelves are visually and functionally identical.
 */
import {
  assignSpoolToSlot,
  getFullSpools,
  loadPrintTimeline,
  loadSpoolmanHistory,
  loadSpoolmanInventory,
  triggerSpoolmanRefresh,
  unassignSpoolFromSlot,
  updateSpoolmanProperties,
  vaultFetch,
} from "./api.js";
import { shelfAdvice, spoolFamily, spoolHueKey } from "./color.js";
import {
  escHtml,
  mdiIcon,
  openCustomSelectMenu,
  showToast,
  stripNativeTitles,
} from "./util.js";
import { getEnderActiveSpoolId, getX2dTrayBySpool } from "./printer-filter.js";

import { SITE } from "./site-config.js";

export const ENDER_SPOOL_LOCATION = "Ender S1+ - Spool Holder";
export const DEFAULT_MOONRAKER_URL = SITE.moonrakerUrl;

const SLOT_FULL_LABELS = {
  tray_1: "AMS 1 - Slot 1",
  tray_2: "AMS 1 - Slot 2",
  tray_3: "AMS 1 - Slot 3",
  tray_4: "AMS 1 - Slot 4",
  external_2: "External (Right Aux)",
  external: "External (Left)",
};

export const SHELF_GROUP_LABELS = Object.freeze({
  material: "Material",
  color: "Color Family",
  vendor: "Brand",
  location: "Location",
  none: "No Grouping",
});

export const SHELF_SORT_LABELS = Object.freeze({
  last_used: "Last Used",
  weight_asc: "Lightest",
  weight_desc: "Heaviest",
  pct_asc: "Lowest %",
  name: "Name",
  hue: "Color Hue",
  price_desc: "Price",
  id_asc: "ID # ↑",
  id_desc: "ID # ↓",
});

export const SHARED_SPOOL_SHELF_CSS = `
.shelf-inner {
  width: 390px;
  max-width: 100vw;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  transform: translateX(-100%);
  opacity: 0.25;
  transition: transform 0.34s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.28s ease;
  will-change: transform, opacity;
}
.shelf-open .shelf-inner,
.is-open .shelf-inner {
  transform: translateX(0);
  opacity: 1;
}
.shelf-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 11px;
  background: var(--bh-surface-2);
  border-bottom: 1px solid var(--bh-border);
  flex-shrink: 0;
}
.shelf-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--bh-text);
}
.shelf-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  background: var(--bh-surface-2);
  border-bottom: 1px solid var(--bh-border);
  flex-shrink: 0;
}
.inv-search {
  background: var(--bh-surface-0);
  color: var(--bh-text);
  border: 1px solid var(--bh-border-strong);
  border-radius: 3px;
  padding: 5px 8px;
  font-size: var(--bh-fs-xs);
  width: 100%;
  box-sizing: border-box;
  outline: none;
  font-family: inherit;
}
.inv-search::placeholder { color: var(--bh-text-subtle); }
.inv-search:focus { border-color: var(--bh-info-bd); }
.shelf-search-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.shelf-search-row .inv-search { flex: 1 1 auto; min-width: 0; }
.inv-sort-btn {
  appearance: none;
  flex-shrink: 0;
  background: var(--bh-surface-0);
  color: var(--bh-text);
  border: 1px solid var(--bh-border-strong);
  border-radius: 3px;
  padding: 5px 7px;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
  white-space: nowrap;
}
.inv-sort-btn:hover { border-color: var(--bh-info-bd); }
.inv-sort-btn.active {
  border-color: var(--bh-info-bd);
  color: var(--bh-text);
}
.inv-filters {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.inv-mat-btn {
  background: var(--bh-surface-0);
  color: var(--bh-text-muted);
  border: 1px solid var(--bh-border);
  border-radius: 3px;
  padding: 2px 7px;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
}
.inv-mat-btn:hover { border-color: var(--bh-border-strong); color: var(--bh-text); }
.inv-mat-btn.active {
  background: var(--bh-info-bg);
  border-color: var(--bh-info-bd);
  color: var(--bh-info-fg);
}
.shelf-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 10px 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  overscroll-behavior: contain;
}
.shelf-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.shelf-group-lbl {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--bh-text-subtle);
  padding: 0 2px;
}
.shelf-rack {
  position: relative;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px 6px;
  padding: 4px 4px 10px;
  border-bottom: 1px solid var(--bh-border);
  background: transparent;
  box-shadow: none;
}
.spool-roll {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 5px 4px 4px;
  border-radius: 4px;
  border: 1px solid transparent;
  cursor: grab;
  user-select: none;
  position: relative;
  transition: transform 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}
.spool-roll:active { cursor: grabbing; }
@media (hover: hover) {
  .spool-roll:hover {
    transform: translateY(-3px);
    border-color: var(--bh-border-strong);
    background: var(--bh-surface-2);
  }
}
.spool-roll.dragging { opacity: 0.45; }
.spool-roll.loaded { opacity: 0.56; filter: saturate(0.45); }
@media (hover: hover) {
  .spool-roll.loaded:hover { opacity: 0.92; filter: saturate(0.95); }
}
.spool-roll.empty {
  opacity: 0.62;
  border-style: dashed;
  filter: grayscale(0.55);
  cursor: default;
}
.spool-roll.empty:hover { opacity: 0.85; }
.spool-roll.empty .spool-filament { display: none; }
.spool-roll-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 18px;
  gap: 4px;
  margin-bottom: 2px;
}
.spool-badges { display: inline-flex; align-items: center; gap: 3px; flex-wrap: nowrap; min-width: 0; }
.spool-tray-badge {
  padding: 1px 5px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 800;
  line-height: 1.25;
  letter-spacing: 0.02em;
  background: var(--bh-accent-bg, rgba(0, 200, 77, 0.16));
  border: 1px solid var(--bh-accent-bd, rgba(0, 200, 77, 0.5));
  color: var(--bh-accent-fg, #16a34a);
  pointer-events: none;
  white-space: nowrap;
  flex-shrink: 0;
}
.shelf-advice {
  margin: 0 10px 6px;
  padding: 5px 8px;
  border-radius: 4px;
  border: 1px solid var(--bh-border);
  background: var(--bh-surface-2);
  font-size: 10.5px;
  color: var(--bh-text-subtle);
}
.shelf-advice-hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  cursor: pointer;
  font-weight: 700;
  color: var(--bh-text-muted);
  user-select: none;
}
.shelf-advice-body {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 5px;
}
.shelf-advice-chip {
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid var(--bh-border);
  background: var(--bh-surface-1);
  color: var(--bh-text);
}
.shelf-advice-chip.low { border-color: var(--bh-warn-bd, rgba(245,158,11,0.45)); background: var(--bh-warn-bg, rgba(229,160,13,0.12)); color: var(--bh-warn-fg, #FBBF24); }
.shelf-advice-chip.gap { border-color: var(--bh-info-bd, rgba(59,130,246,0.38)); background: var(--bh-info-bg, rgba(59,130,246,0.12)); color: var(--bh-info-fg, #93C5FD); }
.spool-roll.armed { outline: 2px solid var(--bh-accent-fg, #00C84D); outline-offset: -1px; }
.spool-ender-badge {
  background: rgba(59, 130, 246, 0.22);
  border: 1px solid rgba(59, 130, 246, 0.55);
  color: #60a5fa;
  border-radius: 3px;
  padding: 0 4px;
  font-size: 9px;
  font-weight: 800;
  line-height: 1.4;
  white-space: nowrap;
  flex-shrink: 0;
}
.spool-id-badge {
  font-size: 9px;
  font-weight: 700;
  color: var(--bh-text-subtle);
  background: var(--bh-surface-0);
  border: 1px solid var(--bh-border);
  border-radius: 3px;
  padding: 0 4px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
.spool-info-btn {
  margin-left: auto;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1px solid var(--bh-border-strong);
  background: rgba(15, 20, 28, 0.82);
  color: #cbd5e1;
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
  opacity: 0.88;
}
.spool-info-btn:hover, .spool-info-btn:active {
  color: #fff;
  border-color: var(--bh-info-bd);
  background: rgba(30, 41, 59, 0.96);
}
.spool-cyl-wrap {
  width: 60px;
  height: 58px;
  display: flex;
  align-items: center;
  position: relative;
  background: transparent;
  border: none;
  box-shadow: none;
  flex-shrink: 0;
}
.spool-flange {
  width: 6px;
  height: 100%;
  border-radius: 2px;
  background: linear-gradient(180deg, #9ca3af 0%, #e5e7eb 35%, #6b7280 100%);
  border: 1px solid rgba(100, 116, 139, 0.42);
  box-sizing: border-box;
  flex-shrink: 0;
}
.spool-core { flex: 1; height: 100%; display: flex; align-items: center; justify-content: center; position: relative; background: transparent; }
.spool-filament {
  width: 100%;
  border-radius: 1px;
  position: relative;
  border-top: 1px solid rgba(100, 116, 139, 0.45);
  border-bottom: 1px solid rgba(100, 116, 139, 0.45);
  box-sizing: border-box;
  box-shadow: inset 0 8px 10px -6px rgba(255, 255, 255, 0.25), inset 0 -10px 12px -6px rgba(0, 0, 0, 0.45);
}
.spool-filament::after {
  content: "";
  position: absolute;
  inset: 0;
  background: repeating-linear-gradient(90deg, rgba(0,0,0,0.22) 0px, rgba(0,0,0,0.22) 1px, transparent 1px, transparent 3px);
  pointer-events: none;
}
.spool-pct-chip {
  position: absolute;
  font-size: 10px;
  font-weight: 800;
  color: #fff;
  background: rgba(0, 0, 0, 0.65);
  padding: 1px 4px;
  border-radius: 3px;
  font-variant-numeric: tabular-nums;
  z-index: 2;
}
.spool-pct-chip.low { color: #fbbf24; }
.spool-roll-name {
  font-size: 10px;
  font-weight: 600;
  color: var(--bh-text);
  text-align: center;
  line-height: 1.2;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  overflow: hidden;
  width: 100%;
  word-break: break-word;
}
.spool-roll-sub {
  font-size: 9.5px;
  color: var(--bh-text-subtle);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  width: 100%;
  text-align: center;
}
.spool-tooltip {
  position: fixed;
  z-index: 9999;
  pointer-events: none;
  background: var(--bh-tooltip-bg);
  border: 1px solid var(--bh-border-strong);
  border-radius: 4px;
  padding: 9px 11px;
  font-size: var(--bh-fs-xs);
  line-height: 1.45;
  color: var(--bh-text);
  min-width: 230px;
  max-width: 315px;
  box-shadow: var(--bh-tooltip-shadow);
  font-variant-numeric: tabular-nums;
  display: none;
}
.spool-tooltip.visible { display: block; }
.stt-hdr {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-weight: 700;
  font-size: var(--bh-fs-sm);
  color: var(--bh-text);
  border-bottom: 1px solid var(--bh-border);
  padding-bottom: 6px;
  margin-bottom: 6px;
}
.spool-swatch {
  width: 13px;
  height: 13px;
  margin-top: 2px;
  border-radius: 3px;
  flex-shrink: 0;
  border: 1px solid var(--bh-swatch-border);
}
.stt-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 1px 0;
}
.stt-lbl { color: var(--bh-text-subtle); font-weight: 600; flex-shrink: 0; }
.stt-val { color: var(--bh-text); font-weight: 600; text-align: right; word-break: break-word; }
.stt-val.warn { color: var(--bh-warn-fg); }
.stt-val.ok { color: var(--bh-accent-fg); }
.stt-sep { border-top: 1px solid var(--bh-border); margin: 5px 0; }
.stt-note { font-size: 11px; color: var(--bh-text-muted); font-style: italic; margin-top: 4px; }
`;

let _richCache = {
  spools: [],
  trays: {},
  lastPrints: { bySpool: new Map(), byFil: new Map(), byName: new Map() },
  loadedAt: 0,
  lastAttemptAt: 0,
  error: "",
  failCount: 0,
  seq: 0,
  inflight: null,
  pendingForce: false,
  pendingCallbacks: [],
};

export function inventoryBackoffMs(failCount) {
  const n = Math.max(0, Number(failCount) || 0);
  if (n <= 1) return 5000;
  if (n === 2) return 15000;
  return 60000;
}

export function getInventoryStore() {
  return _richCache;
}

export function resetInventoryStoreForTest() {
  _richCache = {
    spools: [],
    trays: {},
    lastPrints: { bySpool: new Map(), byFil: new Map(), byName: new Map() },
    loadedAt: 0,
    lastAttemptAt: 0,
    error: "",
    failCount: 0,
    seq: 0,
    inflight: null,
    pendingForce: false,
    pendingCallbacks: [],
  };
}

export function indexLastPrints(tlData) {
  const bySpool = new Map();
  const byFil = new Map();
  const byName = new Map();
  const prints = Array.isArray(tlData?.prints) ? tlData.prints : [];
  for (const p of prints) {
    const ts = Number(p.end_ms || p.start_ms || 0);
    const keep = (m, k) => {
      if (!k) return;
      const prev = m.get(k);
      if (!prev || ts >= Number(prev.end_ms || prev.start_ms || 0)) m.set(k, p);
    };
    const sRows = Array.isArray(p.spools) ? p.spools : [];
    for (const sr of sRows) {
      if (sr.spool_id != null && String(sr.spool_id).trim()) keep(bySpool, String(sr.spool_id).trim());
      if (sr.filament_id != null && String(sr.filament_id).trim()) keep(byFil, String(sr.filament_id).trim());
      if (sr.name) keep(byName, String(sr.name).trim().toLowerCase());
    }
    if (p.spool_id) {
      for (const tok of String(p.spool_id).split(",")) {
        const clean = tok.trim().replace(/^#/, "");
        if (clean) keep(bySpool, clean);
      }
    }
    if (p.filament_id) {
      for (const tok of String(p.filament_id).split(",")) {
        const clean = tok.trim();
        if (clean) keep(byFil, clean);
      }
    }
    if (p.filament) {
      for (const tok of String(p.filament).split(",")) {
        const clean = tok.trim().toLowerCase();
        if (clean) keep(byName, clean);
      }
    }
  }
  return { bySpool, byFil, byName };
}

export function getLastPrintForSpool(s, idx = _richCache.lastPrints) {
  if (!s || !idx) return null;
  const sid = s.id != null ? String(s.id).trim() : "";
  if (sid && idx.bySpool?.has(sid)) return { print: idx.bySpool.get(sid), legacy: false };
  const hasBeenUsed = Boolean(s.last_used) || ((Number(s.initial_g) || 0) - (Number(s.remaining_g) || 0) > 1);
  if (!hasBeenUsed) return null;
  if (s.filament_id && idx.byFil?.has(String(s.filament_id))) {
    return { print: idx.byFil.get(String(s.filament_id)), legacy: true };
  }
  const candidates = [String(s.label || "").trim().toLowerCase(), String(s.name || "").trim().toLowerCase()].filter(Boolean);
  for (const c of candidates) {
    if (idx.byName?.has(c)) return { print: idx.byName.get(c), legacy: true };
  }
  for (const [k, p] of (idx.byName?.entries() || [])) {
    if (candidates.some((c) => c.length >= 6 && (k.includes(c) || c.includes(k)))) {
      return { print: p, legacy: true };
    }
  }
  return null;
}

export function refreshInventoryStore(hass, { force = false, onReady = null } = {}) {
  const now = Date.now();
  if (_richCache.inflight) {
    if (force) _richCache.pendingForce = true;
    if (typeof onReady === "function" && !_richCache.pendingCallbacks.includes(onReady)) {
      _richCache.pendingCallbacks.push(onReady);
    }
    return _richCache.inflight;
  }
  if (!force) {
    if (_richCache.error && _richCache.lastAttemptAt > 0) {
      if (now - _richCache.lastAttemptAt < inventoryBackoffMs(_richCache.failCount)) {
        return Promise.resolve(_richCache);
      }
    } else if (_richCache.spools.length > 0 && now - _richCache.loadedAt <= 30000) {
      return Promise.resolve(_richCache);
    }
  }
  const mySeq = ++_richCache.seq;
  _richCache.lastAttemptAt = now;
  const callbacks = typeof onReady === "function" ? [onReady] : [];
  _richCache.inflight = Promise.all([
    loadSpoolmanInventory(hass),
    loadPrintTimeline(false).catch(() => null),
  ]).then(([inv, tl]) => {
    if (mySeq !== _richCache.seq) return _richCache;
    if (Array.isArray(inv?.spools)) {
      _richCache.spools = inv.spools;
    }
    if (inv?.trays && typeof inv.trays === "object") {
      _richCache.trays = inv.trays;
    }
    if (tl) _richCache.lastPrints = indexLastPrints(tl);
    _richCache.loadedAt = Date.now();
    _richCache.error = "";
    _richCache.failCount = 0;
    return _richCache;
  }).catch((err) => {
    if (mySeq !== _richCache.seq) return _richCache;
    _richCache.error = err?.message || "Failed loading Spoolman shelf";
    _richCache.failCount += 1;
    _richCache.lastAttemptAt = Date.now();
    return _richCache;
  }).finally(() => {
    const queuedForce = _richCache.pendingForce;
    const queuedCbs = _richCache.pendingCallbacks.splice(0);
    _richCache.pendingForce = false;
    _richCache.inflight = null;
    for (const cb of [...callbacks, ...queuedCbs]) {
      try { cb(_richCache); } catch (_) {}
    }
    if (queuedForce && hass) {
      refreshInventoryStore(hass, { force: true, onReady: queuedCbs[0] || null });
    }
  });
  return _richCache.inflight;
}

export function getRichShelfData(hass, onReady, force = false) {
  const now = Date.now();
  const inBackoff = !force && Boolean(_richCache.error) && (now - _richCache.lastAttemptAt < inventoryBackoffMs(_richCache.failCount));
  const stale = force || (!inBackoff && (!_richCache.spools.length || (now - _richCache.loadedAt > 30000)));
  if (hass && stale) {
    refreshInventoryStore(hass, { force, onReady });
  }
  const spools = _richCache.spools.length ? _richCache.spools : getFullSpools(hass, onReady);
  return { spools, trays: _richCache.trays, lastPrints: _richCache.lastPrints, error: _richCache.error, loadedAt: _richCache.loadedAt, failCount: _richCache.failCount };
}

export function updateRichSpoolCache(spools, trays = null) {
  _richCache.seq += 1;
  if (Array.isArray(spools)) {
    _richCache.spools = spools;
  }
  if (trays && typeof trays === "object") {
    _richCache.trays = trays;
  }
  _richCache.loadedAt = Date.now();
  _richCache.error = "";
  _richCache.failCount = 0;
}

function _spoolmanWebBase() {
  const host = window.location.hostname || "localhost";
  if (host.endsWith(".ts.net")) return `https://${host}:8444`;
  return `http://${host}:7912`;
}


function fmtDateTime(isoOrMs, compact = false) {
  if (!isoOrMs) return "Never";
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms) || ms <= 0) return "Never";
  try {
    const d = new Date(ms);
    return compact
      ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" })
      : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  } catch (_) {
    return "Never";
  }
}

function _fmtShortTs(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const mon = d.toLocaleString("en-US", { month: "short" });
  const day = d.getDate();
  const yr = String(d.getFullYear()).slice(-2);
  const time = d.toLocaleString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
  return `${mon} ${day} ${yr}, ${time}`;
}

function _isTouchDevice() {
  try { return Boolean(window.matchMedia && window.matchMedia("(hover: none), (pointer: coarse)").matches); } catch (_) { return false; }
}

export function isEmptySpool(s) {
  return Boolean(s && (s.archived || (Number(s.remaining_g) || 0) <= 0));
}

export function moveSpoolTooltip(shadowRoot, ev) {
  const tt = shadowRoot?.getElementById("spool-tt");
  if (!tt || !tt.classList.contains("visible")) return;
  const pad = 14;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const w = tt.offsetWidth || 260;
  const h = tt.offsetHeight || 180;
  let x = ev.clientX + pad;
  let y = ev.clientY + pad;
  if (x + w > vw - 8) x = Math.max(8, ev.clientX - w - pad);
  if (y + h > vh - 8) y = Math.max(8, ev.clientY - h - pad);
  tt.style.left = `${x}px`;
  tt.style.top = `${y}px`;
}

export function showSpoolTooltipHtml(shadowRoot, ev, html) {
  const tt = shadowRoot?.getElementById("spool-tt");
  if (!tt || !html || _isTouchDevice()) return;
  tt.innerHTML = html;
  tt.classList.add("visible");
  moveSpoolTooltip(shadowRoot, ev);
}

export function hideSpoolTooltip(shadowRoot) {
  const tt = shadowRoot?.getElementById("spool-tt");
  if (tt) tt.classList.remove("visible");
}

export function buildSpoolDetailHtml(spool, lastPrintIdx, hass) {
  const swatchBg = spool.colors && spool.colors.length > 1
    ? `linear-gradient(135deg, ${spool.colors.join(", ")})`
    : (spool.color || "#3B82F6");
  const lpMatch = getLastPrintForSpool(spool, lastPrintIdx);
  const lastPrint = lpMatch?.print || null;
  const lastPrintLegacy = Boolean(lpMatch?.legacy);
  const initG = Number(spool.initial_g) || 0;
  const remG = Number(spool.remaining_g) || 0;
  const pct = spool.pct != null ? Math.round(Number(spool.pct)) : (initG > 0 ? Math.round((remG / initG) * 100) : 0);
  const usedG = Math.max(0, Math.round((initG - remG) * 10) / 10);
  const perG = (spool.price != null && initG > 0) ? (spool.price / initG) : null;
  const spent = perG != null ? (usedG * perG) : null;
  const lpTs = Number(lastPrint?.end_ms || lastPrint?.start_ms || 0);
  const lastUsedVal = spool.last_used || (lpTs > 0 ? lpTs : null);
  const lastUsedStr = lastUsedVal ? fmtDateTime(lastUsedVal, false) : "Never";
  const tempParts = [];
  if (spool.extruder_temp) tempParts.push(`${spool.extruder_temp}°C noz`);
  if (spool.bed_temp) tempParts.push(`${spool.bed_temp}°C bed`);
  const kParts = [];
  if (spool.k_value_left != null) kParts.push(`L ${spool.k_value_left}`);
  if (spool.k_value_right != null) kParts.push(`R ${spool.k_value_right}`);
  if (spool.flow_rate_right != null) kParts.push(`F ${spool.flow_rate_right}`);
  const lpStatus = String(lastPrint?.status || "").toLowerCase();
  const lpCls = lpStatus === "success" ? "ok" : (lpStatus.includes("fail") || lpStatus.includes("cancel") ? "warn" : "");

  const enderSid = getEnderActiveSpoolId(hass);
  const onEnder = Boolean(enderSid && Number(spool.id) === enderSid);
  const locStr = spool.tray_key
    ? SLOT_FULL_LABELS[spool.tray_key] || spool.tray_key
    : (onEnder ? ENDER_SPOOL_LOCATION : (spool.location || "Shelf"));

  return `
    <div class="stt-hdr">
      <span class="spool-swatch" style="background:${swatchBg};margin-top:2px;"></span>
      <div style="min-width:0;flex:1;">
        <div style="word-break:break-word;line-height:1.25;">${escHtml(spool.label || spool.name || `Spool #${spool.id}`)}</div>
        <div style="font-size:10.5px;font-weight:600;color:var(--bh-text-subtle);margin-top:2px;">
          ${escHtml(spool.material || "—")}${spool.vendor ? ` · ${escHtml(spool.vendor)}` : ""} · #${spool.id}
        </div>
      </div>
    </div>
    <div class="stt-row"><span class="stt-lbl">Remaining</span><span class="stt-val ${pct < 18 ? "warn" : ""}">${Math.round(remG * 10) / 10}g / ${Math.round(initG)}g (${pct}%)</span></div>
    ${spool.price != null ? `<div class="stt-row"><span class="stt-lbl">Price</span><span class="stt-val">$${Number(spool.price).toFixed(2)}${perG != null ? ` ($${perG.toFixed(3)}/g)` : ""}</span></div>` : ""}
    ${spent != null ? `<div class="stt-row"><span class="stt-lbl">Spent so far</span><span class="stt-val">$${spent.toFixed(2)} (${usedG.toFixed(0)}g used)</span></div>` : ""}
    <div class="stt-row"><span class="stt-lbl">Location</span><span class="stt-val ${spool.tray_key || onEnder ? "ok" : ""}">${escHtml(locStr)}</span></div>
    <div class="stt-row"><span class="stt-lbl">Last Used</span><span class="stt-val">${escHtml(lastUsedStr)}</span></div>
    <div class="stt-sep"></div>
    ${lastPrint ? `
      <div class="stt-row"><span class="stt-lbl">${lastPrintLegacy ? "Last Print (profile)" : "Last Print"}</span><span class="stt-val">${escHtml(lastPrint.name || "Untitled")}</span></div>
      <div class="stt-row">
        <span class="stt-lbl">Result</span>
        <span class="stt-val ${lpCls}">${escHtml(lastPrint.status || "—")}${lastPrint.weight_g ? ` · ${lastPrint.weight_g}g` : ""}${lastPrint.end_ms ? ` · ${escHtml(fmtDateTime(lastPrint.end_ms, false))}` : ""}</span>
      </div>
    ` : `<div class="stt-row"><span class="stt-lbl">Last Print</span><span class="stt-val" style="color:var(--bh-text-subtle);font-weight:600;">No print recorded for #${spool.id}</span></div>`}
    ${(tempParts.length || kParts.length || spool.density || spool.spool_weight) ? `<div class="stt-sep"></div>` : ""}
    ${tempParts.length ? `<div class="stt-row"><span class="stt-lbl">Temps</span><span class="stt-val">${escHtml(tempParts.join(" · "))}</span></div>` : ""}
    ${(kParts.length || spool.pa_nozzle || spool.pa_calibrated_at) ? `<div class="stt-row"><span class="stt-lbl">Calibration</span><span class="stt-val">${escHtml([...(kParts.length ? [`K ${kParts.join(" · ")}`] : []), spool.pa_nozzle ? `${spool.pa_nozzle}mm` : "", spool.pa_calibrated_at || ""].filter(Boolean).join(" · "))}</span></div>` : ""}
    ${spool.density || spool.spool_weight ? `<div class="stt-row"><span class="stt-lbl">Specs</span><span class="stt-val">${spool.density ? `${spool.density} g/cm³` : ""}${spool.density && spool.spool_weight ? " · " : ""}${spool.spool_weight ? `${spool.spool_weight}g tare` : ""}</span></div>` : ""}
    ${spool.comment ? `<div class="stt-note">${escHtml(spool.comment)}</div>` : ""}
  `;
}

export function defaultShelfState() {
  let grp = "material", srt = "last_used", empty = false;
  try {
    grp = localStorage.getItem("bh_shelf_group_v1") || "material";
    srt = localStorage.getItem("bh_shelf_sort_v1") || "last_used";
    empty = localStorage.getItem("bh_shelf_show_empty_v1") === "1";
  } catch (_) {}
  return { group: grp, sort: srt, showEmpty: empty, mat: "ALL", search: "" };
}

function _persistShelfState(st) {
  try {
    localStorage.setItem("bh_shelf_group_v1", st.group);
    localStorage.setItem("bh_shelf_sort_v1", st.sort);
    localStorage.setItem("bh_shelf_show_empty_v1", st.showEmpty ? "1" : "0");
  } catch (_) {}
}

export function shortSpoolName(s) {
  const rawVendor = String(s.vendor || "").trim();
  const shortVendor = rawVendor.replace(/^Bambu Lab$/i, "Bambu");
  let dispName = String(s.label || s.name || "").trim();
  if (rawVendor && dispName.toLowerCase().startsWith(rawVendor.toLowerCase() + " ")) {
    dispName = dispName.slice(rawVendor.length).trim();
  }
  return { dispName: dispName || s.material || `Spool #${s.id}`, shortVendor };
}

export function buildSpoolRollHtml(s, hass) {
  const enderSid = getEnderActiveSpoolId(hass);
  const x2dMap = getX2dTrayBySpool(hass);
  const x2dTray = x2dMap.get(Number(s.id)) || "";
  const onEnder = Boolean(enderSid && Number(s.id) === enderSid);
  const pct = Math.max(0, Math.min(100, Math.round(Number(s.pct ?? (s.remaining_g / (s.initial_g || 1000)) * 100))));
  const filH = Math.max(24, Math.min(100, pct));
  const fillBg = s.colors && s.colors.length > 1
    ? `linear-gradient(135deg, ${s.colors.join(", ")})`
    : (s.color || "#3B82F6");
  const empty = isEmptySpool(s);
  const { dispName, shortVendor } = shortSpoolName(s);
  const sHay = `${s.id} #${s.id} ${s.label || ""} ${s.name || ""} ${s.vendor || ""} ${s.material || ""} ${s.location || ""} ${spoolFamily(s) || ""}`.toLowerCase();

  const badges = [];
  if (x2dTray) badges.push(`<span class="spool-tray-badge">${escHtml(x2dTray)} · #${escHtml(s.id)}</span>`);
  else badges.push(`<span class="spool-id-badge">#${escHtml(s.id)}</span>`);
  if (onEnder) badges.push(`<span class="spool-ender-badge">S1+</span>`);

  return `
    <div class="spool-roll ${x2dTray ? "loaded" : ""} ${empty ? "empty" : ""}"
         draggable="true" data-spool-id="${s.id}" data-search="${escHtml(sHay)}">
      <div class="spool-roll-top">
        <span class="spool-badges">${badges.join("")}</span>
        <button type="button" class="spool-info-btn" data-info-id="${s.id}" aria-label="Details for ${escHtml(dispName)}" data-tip="Spool details">i</button>
      </div>
      <div class="spool-cyl-wrap">
        <span class="spool-flange"></span>
        <span class="spool-core">
          <span class="spool-filament" style="height:${filH}%;background:${fillBg};"></span>
          <span class="spool-pct-chip ${empty ? "" : (pct < 18 ? "low" : "")}">${empty ? "EMPTY" : `${pct}%`}</span>
        </span>
        <span class="spool-flange"></span>
      </div>
      <div class="spool-roll-name">${escHtml(dispName)}</div>
      <div class="spool-roll-sub">${shortVendor ? `${escHtml(shortVendor)} · ` : ""}${Math.round(s.remaining_g || 0)}g</div>
    </div>
  `;
}

function _groupKeyForSpool(s, groupKey, hass) {
  if (groupKey === "none") return "All Rolls";
  if (groupKey === "vendor") return String(s.vendor || "Unknown Brand").trim() || "Unknown Brand";
  if (groupKey === "color") {
    try { return spoolFamily(s) || "Other"; } catch (_) { return "Other"; }
  }
  if (groupKey === "location") {
    const x2d = getX2dTrayBySpool(hass).get(Number(s.id));
    const onEnder = getEnderActiveSpoolId(hass) === Number(s.id);
    if (onEnder) return "Ender S1+";
    if (x2d) return "X2D";
    return String(s.location || "Shelf").trim() || "Shelf";
  }
  return String(s.material || "Other").trim().toUpperCase() || "Other";
}

function _sortSpools(list, sortKey) {
  const arr = [...list];
  arr.sort((a, b) => {
    if (sortKey === "weight_asc") return (Number(a.remaining_g) || 0) - (Number(b.remaining_g) || 0);
    if (sortKey === "weight_desc") return (Number(b.remaining_g) || 0) - (Number(a.remaining_g) || 0);
    if (sortKey === "pct_asc") return (Number(a.pct) || 0) - (Number(b.pct) || 0);
    if (sortKey === "name") return String(a.label || a.name || "").localeCompare(String(b.label || b.name || ""));
    if (sortKey === "hue") {
      try { return spoolHueKey(a) - spoolHueKey(b); } catch (_) { return 0; }
    }
    if (sortKey === "price_desc") return (Number(b.price) || 0) - (Number(a.price) || 0);
    if (sortKey === "id_asc") return (Number(a.id) || 0) - (Number(b.id) || 0);
    if (sortKey === "id_desc") return (Number(b.id) || 0) - (Number(a.id) || 0);
    const ta = new Date(a.last_used || 0).getTime() || 0;
    const tb = new Date(b.last_used || 0).getTime() || 0;
    return tb - ta || (Number(b.id) || 0) - (Number(a.id) || 0);
  });
  return arr;
}

export function shelfSignature(spools, state, hass, extra = "") {
  const enderSid = getEnderActiveSpoolId(hass);
  const x2dMap = getX2dTrayBySpool(hass);
  const spoolHash = (Array.isArray(spools) ? spools : [])
    .map((s) => `${s.id}:${Math.round(Number(s.remaining_g) || 0)}:${s.tray_key || ""}:${s.location || ""}:${s.color || ""}:${s.label || ""}:${s.k_value_left ?? ""}:${s.k_value_right ?? ""}:${s.flow_rate_left ?? ""}:${s.flow_rate_right ?? ""}:${s.pa_nozzle_left || ""}:${s.pa_nozzle_right || ""}:${s.comment || ""}:${s.last_used || ""}`)
    .join("|");
  return JSON.stringify([
    spoolHash,
    enderSid,
    [...x2dMap.entries()],
    state?.group,
    state?.sort,
    Boolean(state?.showEmpty),
    state?.mat,
    Boolean(state?.showAdvice),
    hass?.themes?.darkMode === false,
    extra,
  ]);
}

export function renderSharedShelfInnerHtml(allSpools, state, hass, titleText = "Spool Shelf", opts = {}) {
  const mats = ["ALL", ...Array.from(new Set(allSpools.map((s) => String(s.material || "").trim().toUpperCase()).filter(Boolean))).sort()];
  const gKey = SHELF_GROUP_LABELS[state.group] ? state.group : "material";
  const sKey = SHELF_SORT_LABELS[state.sort] ? state.sort : "last_used";
  const q = String(state.search || "").trim().toLowerCase();

  const pool = allSpools.filter((s) => {
    if (!state.showEmpty && isEmptySpool(s)) return false;
    if (state.mat !== "ALL" && String(s.material || "").trim().toUpperCase() !== state.mat) return false;
    return true;
  });

  const enderSid = getEnderActiveSpoolId(hass);
  const x2dMap = getX2dTrayBySpool(hass);
  const isActiveRoll = (s) => Boolean(s.tray_key || x2dMap.has(Number(s.id)) || (enderSid && Number(s.id) === enderSid));
  const groups = new Map();
  const activeLoaded = gKey === "material" ? pool.filter(isActiveRoll) : [];
  if (activeLoaded.length) groups.set("Active on Printer", activeLoaded);
  const restPool = activeLoaded.length ? pool.filter((s) => !isActiveRoll(s)) : pool;
  for (const s of restPool) {
    const gk = _groupKeyForSpool(s, gKey, hass);
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(s);
  }
  const printerRank = (k) => {
    if (k === "Active on Printer") return 0;
    if (k === "X2D") return 1;
    if (k === "Ender S1+") return 2;
    if (k === "Unassigned" || k === "Shelf") return 4;
    return 3;
  };
  const groupKeys = [...groups.keys()].sort((a, b) => {
    const ra = printerRank(a);
    const rb = printerRank(b);
    return ra !== rb ? ra - rb : a.localeCompare(b);
  });
  const armedId = opts.armedSpoolId ? Number(opts.armedSpoolId) : null;
  const advice = shelfAdvice(allSpools);
  const advCount = (advice.reorder?.length || 0) + (advice.gaps?.length || 0);
  const adviceHtml = advCount > 0 ? `
    <div class="shelf-advice">
      <div class="shelf-advice-hdr" data-sh-advice="1" role="button" tabindex="0">
        <span>Stock Advice · ${advice.reorder.length} low${advice.gaps.length ? ` · ${advice.gaps.length} staple gap${advice.gaps.length === 1 ? "" : "s"}` : ""}</span>
        <span>${state.showAdvice ? "▾" : "▸"}</span>
      </div>
      ${state.showAdvice ? `
        <div class="shelf-advice-body">
          ${advice.reorder.slice(0, 6).map((r) => `<span class="shelf-advice-chip low" data-tip="Usable stock: ${Math.round(r.usableG)}g">Low: ${escHtml(r.material)} ${escHtml(r.family)} (${Math.round(r.usableG)}g)</span>`).join("")}
          ${advice.gaps.slice(0, 6).map((g) => `<span class="shelf-advice-chip gap" data-tip="No usable ${escHtml(g.material)} ${escHtml(g.family)} in stock">Gap: ${escHtml(g.family)}</span>`).join("")}
        </div>
      ` : ""}
    </div>
  ` : "";

  let visibleCount = 0;
  const bodyHtml = groupKeys.length
    ? `<div id="inv-no-match" style="padding:20px;text-align:center;color:var(--bh-text-muted);font-size:var(--bh-fs-xs);display:none;">No matching spools on shelf</div>` +
      groupKeys.map((gk) => {
        const items = _sortSpools(groups.get(gk), sKey);
        const rollsHtml = items.map((sp) => {
          const hay = `${sp.id} #${sp.id} ${sp.label || ""} ${sp.name || ""} ${sp.vendor || ""} ${sp.material || ""} ${sp.location || ""} ${spoolFamily(sp) || ""}`.toLowerCase();
          const hide = q && !hay.includes(q);
          if (!hide) visibleCount++;
          let card = buildSpoolRollHtml(sp, hass);
          if (armedId && Number(sp.id) === armedId) {
            card = card.replace('<div class="spool-roll ', '<div class="spool-roll armed ');
          }
          return hide ? card.replace('<div class="spool-roll ', '<div style="display:none;" class="spool-roll ') : card;
        }).join("");
        const grpVis = items.filter((sp) => {
          if (!q) return true;
          const hay = `${sp.id} #${sp.id} ${sp.label || ""} ${sp.name || ""} ${sp.vendor || ""} ${sp.material || ""} ${sp.location || ""} ${spoolFamily(sp) || ""}`.toLowerCase();
          return hay.includes(q);
        }).length;
        return `
          <div class="shelf-group" style="${grpVis === 0 ? "display:none;" : ""}">
            <div class="shelf-group-lbl"><span>${escHtml(gk)}</span><span class="shelf-group-cnt">${grpVis} roll${grpVis === 1 ? "" : "s"}</span></div>
            <div class="shelf-rack">${rollsHtml}</div>
          </div>
        `;
      }).join("")
    : `<div style="padding:20px;text-align:center;color:var(--bh-text-muted);font-size:var(--bh-fs-xs);">No matching spools on shelf</div>`;

  return {
    visible: pool,
    html: `
      <div class="shelf-inner">
        <div class="shelf-hdr">
          <div class="shelf-title">${mdiIcon("mdi:bookshelf", 15)} <span>${escHtml(titleText)} (${visibleCount}/${allSpools.length})</span></div>
          <button type="button" data-sh-history="1" style="margin-left:auto;margin-right:2px;padding:3px 8px;border-radius:5px;border:1px solid var(--bh-border,rgba(255,255,255,0.16));background:transparent;color:var(--bh-text-muted,#9AA3B0);font:600 11px/1.2 inherit;cursor:pointer;">Swap Log</button>
        </div>
        <div class="shelf-bar">
          <div class="shelf-search-row">
            <input type="text" class="inv-search" data-sh-search="1" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Search filament rolls..." value="${escHtml(state.search)}" />
          </div>
          <div class="shelf-search-row">
            <button type="button" class="inv-sort-btn" data-sh-group="1" style="flex:1;" data-tip="Change shelf grouping">Group: ${escHtml(SHELF_GROUP_LABELS[gKey])} ▾</button>
            <button type="button" class="inv-sort-btn" data-sh-sort="1" style="flex:1;" data-tip="Change sort order within each group">Sort: ${escHtml(SHELF_SORT_LABELS[sKey])} ▾</button>
            <button type="button" class="inv-sort-btn ${state.showEmpty ? "active" : ""}" data-sh-empty="1" data-tip="Show or hide empty/archived rolls" aria-pressed="${state.showEmpty ? "true" : "false"}">${state.showEmpty ? "Empty: On" : "Empty: Off"}</button>
            <button type="button" class="inv-sort-btn" data-sh-reset="1" data-tip="Reset group, sort, filter, search, and empty toggle">Reset</button>
          </div>
          <div class="inv-filters">
            ${mats.map((m) => `<button type="button" class="inv-mat-btn ${state.mat === m ? "active" : ""}" data-sh-mat="${escHtml(m)}">${escHtml(m)}</button>`).join("")}
          </div>
        </div>
        ${adviceHtml}
        <div class="shelf-scroll" data-sh-grid="1">${opts.error && allSpools.length > 0 ? `<div data-sh-err-banner="1" style="margin:6px 8px 2px;padding:7px 10px;border:1px solid var(--bh-err-bd,rgba(239,68,68,0.45));border-radius:4px;background:var(--bh-err-bg,rgba(239,68,68,0.10));color:var(--bh-err-fg,#F87171);font-size:var(--bh-fs-xs);display:flex;align-items:center;justify-content:space-between;gap:8px;"><span>${escHtml(opts.error)}</span><button type="button" class="inv-mat-btn" data-sh-retry="1">Retry</button></div>` : ""}${opts.loading ? `<div style="padding:20px;text-align:center;color:var(--bh-text-muted);font-size:var(--bh-fs-xs);">Loading Spoolman shelf...</div>` : (opts.error && allSpools.length === 0 ? `<div style="padding:12px;color:var(--bh-err-fg);font-size:var(--bh-fs-xs);display:flex;align-items:center;justify-content:space-between;gap:8px;"><span>${escHtml(opts.error)}</span><button type="button" class="inv-mat-btn" data-sh-retry="1">Retry</button></div>` : bodyHtml)}</div>
      </div>
    `,
  };
}

export function attachSpoolDragImage(ev, cardEl) {
  try {
    ev.dataTransfer.setData("text/plain", String(cardEl.dataset.spoolId));
    ev.dataTransfer.effectAllowed = "move";
    const cyl = cardEl.querySelector(".spool-cyl-wrap");
    if (cyl && typeof ev.dataTransfer.setDragImage === "function") {
      const rect = cyl.getBoundingClientRect();
      const ghost = document.createElement("div");
      ghost.style.cssText = `position:fixed;left:-9999px;top:-9999px;width:${Math.max(1, Math.round(rect.width))}px;height:${Math.max(1, Math.round(rect.height))}px;display:flex;align-items:center;background:transparent;pointer-events:none;z-index:-1;`;
      const srcFil = cyl.querySelector(".spool-filament");
      const srcPct = cyl.querySelector(".spool-pct-chip");
      const fl = "width:6px;height:100%;border-radius:2px;background:linear-gradient(180deg,#9ca3af 0%,#e5e7eb 35%,#6b7280 100%);border:1px solid rgba(100,116,139,0.42);box-sizing:border-box;flex-shrink:0;";
      ghost.innerHTML = `<span style="${fl}"></span><span style="flex:1;height:100%;display:flex;align-items:center;justify-content:center;position:relative;background:transparent;"><span style="width:100%;height:${srcFil?.style.height || "100%"};background:${srcFil?.style.background || "#3B82F6"};border-radius:1px;border-top:1px solid rgba(100,116,139,0.45);border-bottom:1px solid rgba(100,116,139,0.45);box-sizing:border-box;box-shadow:inset 0 8px 10px -6px rgba(255,255,255,0.25),inset 0 -10px 12px -6px rgba(0,0,0,0.45);"></span>${srcPct ? `<span style="position:absolute;font-size:10px;font-weight:800;color:#fff;background:rgba(0,0,0,0.65);padding:1px 4px;border-radius:3px;">${escHtml(srcPct.textContent)}</span>` : ""}</span><span style="${fl}"></span>`;
      document.body.appendChild(ghost);
      ev.dataTransfer.setDragImage(ghost, rect.width / 2, rect.height / 2);
      setTimeout(() => ghost.remove(), 0);
    }
  } catch (_) {}
}

export async function openX2dSpoolHistoryModal(hass, filterSpool = null, onUpdated = null) {
  document.getElementById("bh-spool-hist-bg")?.remove();
  const light = hass?.themes?.darkMode === false;
  const bg = document.createElement("div");
  bg.id = "bh-spool-hist-bg";
  const border = light ? "#E2E8F0" : "#252B36";
  const muted = light ? "#64748B" : "#8B939F";
  const cardBg = light ? "#FFFFFF" : "#171B22";
  const textCol = light ? "#0F172A" : "#EEF2F6";
  const sbThumb = light ? "rgba(100,116,139,0.35)" : "rgba(148,163,184,0.28)";
  const sbHover = light ? "rgba(100,116,139,0.55)" : "rgba(148,163,184,0.48)";
  bg.style.cssText = `position:fixed;inset:0;z-index:9999;background:${light ? "rgba(15,23,42,0.45)" : "rgba(5,7,10,0.72)"};backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:max(10px,env(safe-area-inset-top,0px)) max(10px,env(safe-area-inset-right,0px)) max(14px,env(safe-area-inset-bottom,0px)) max(10px,env(safe-area-inset-left,0px));box-sizing:border-box;font-family:var(--paper-font-body1_-_font-family,system-ui,-apple-system,sans-serif);`;
  const title = filterSpool ? `Spool #${filterSpool.id} Swap History` : "Spool Swap Log";
  const sub = filterSpool
    ? `${escHtml(filterSpool.label || "")} · stored permanently in Bambu Hub`
    : "Full history backfilled from SpoolmanSync & auto-logged permanently";
  bg.innerHTML = `
    <style>
      #bh-spool-hist-bg .sh-card { position:relative;width:min(520px,100%);max-height:84dvh;display:flex;flex-direction:column;background:${cardBg};border:1px solid ${light ? "#CBD5E1" : "#3A4352"};border-radius:10px;padding:14px 16px;color:${textCol};box-shadow:0 18px 48px rgba(0,0,0,0.45);box-sizing:border-box; }
      #bh-spool-hist-bg #sh-body { overflow:hidden;flex:1; }
      #bh-spool-hist-bg #sh-body::-webkit-scrollbar { width:6px; }
      #bh-spool-hist-bg #sh-body::-webkit-scrollbar-track { background:transparent; }
      #bh-spool-hist-bg #sh-body::-webkit-scrollbar-thumb { background:${sbThumb};border-radius:999px; }
      #bh-spool-hist-bg #sh-body::-webkit-scrollbar-thumb:hover { background:${sbHover}; }
      #bh-spool-hist-bg .sh-row { padding:8px 2px;border-bottom:1px solid ${border};display:flex;flex-direction:column;gap:3px;font-size:12px; }
      #bh-spool-hist-bg .sh-row:last-child { border-bottom:none; }
      #bh-spool-hist-bg .sh-undo { padding:0 6px;height:16px;line-height:14px;border-radius:4px;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:transparent;color:${light ? "#0369A1" : "#60A5FA"};font:700 10px/14px inherit;cursor:pointer;box-sizing:border-box; }
      @media (max-width: 600px) {
        #bh-spool-hist-bg { align-items:flex-end;padding:max(8px,env(safe-area-inset-top,0px)) 8px max(10px,env(safe-area-inset-bottom,0px)) 8px; }
        #bh-spool-hist-bg .sh-card { width:100%;max-height:82dvh;padding:12px 14px; }
      }
    </style>
    <div class="sh-card" role="dialog" aria-modal="true" aria-label="${escHtml(title)}">
      <button type="button" id="sh-close" aria-label="Close" style="position:absolute;top:10px;right:12px;width:28px;height:28px;border-radius:6px;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:${light ? "#F1F5F9" : "#1E242E"};color:${light ? "#334155" : "#CBD5E1"};font-size:18px;font-weight:700;line-height:1;cursor:pointer;">&times;</button>
      <div style="font-size:14px;font-weight:700;margin-bottom:2px;padding-right:38px;">${escHtml(title)}</div>
      <div style="font-size:11px;color:${muted};margin-bottom:10px;padding-right:38px;line-height:1.35;">${sub}</div>
      <div id="sh-body"><div style="color:${muted};font-size:12px;padding:8px 0;">Loading…</div></div>
      <div id="sh-pager" style="display:none;margin-top:8px;padding-top:8px;border-top:1px solid ${border};justify-content:space-between;align-items:center;font-size:11px;color:${muted};">
        <button type="button" id="sh-prev" style="padding:4px 10px;border-radius:5px;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:transparent;color:inherit;font:700 11px/1.2 inherit;cursor:pointer;">← Prev</button>
        <span id="sh-page-lbl"></span>
        <button type="button" id="sh-next" style="padding:4px 10px;border-radius:5px;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:transparent;color:inherit;font:700 11px/1.2 inherit;cursor:pointer;">Next →</button>
      </div>
    </div>
  `;
  document.body.appendChild(bg);
  const close = () => { bg.remove(); window.removeEventListener("keydown", onEsc); };
  const onEsc = (ev) => { if (ev.key === "Escape") close(); };
  window.addEventListener("keydown", onEsc);
  bg.addEventListener("click", (ev) => { if (ev.target === bg) close(); });
  bg.querySelector("#sh-close")?.addEventListener("click", close);

  const body = bg.querySelector("#sh-body");
  const pager = bg.querySelector("#sh-pager");
  const pageLbl = bg.querySelector("#sh-page-lbl");
  const prevBtn = bg.querySelector("#sh-prev");
  const nextBtn = bg.querySelector("#sh-next");
  try {
    const allEvents = await loadSpoolmanHistory(hass);
    const events = filterSpool ? allEvents.filter((e) => Number(e.spool_id) === Number(filterSpool.id)) : allEvents;
    if (!events.length) {
      body.innerHTML = `<div style="color:${muted};font-size:12px;padding:8px 0;">${filterSpool ? `No swaps recorded for Spool #${filterSpool.id} yet.` : "No spool swaps logged yet."}</div>`;
      return;
    }
    const PAGE_SIZE = window.innerHeight < 760 ? 7 : 9;
    let page = 0;
    const totalPages = Math.max(1, Math.ceil(events.length / PAGE_SIZE));
    const renderPage = () => {
      const start = page * PAGE_SIZE;
      const slice = events.slice(start, start + PAGE_SIZE);
      const latestUndoIdx = events.findIndex((e) => (e.action === "loaded" || e.action === "unloaded") && e.spool_id && (e.action === "loaded" || e.slot_key));
      body.innerHTML = slice.map((ev, i) => {
        const globalIdx = start + i;
        const isAdj = ev.action === "adjusted";
        const isLoad = ev.action === "loaded";
        const badgeLabel = isAdj ? "Corrected" : (isLoad ? "Loaded" : "Unloaded");
        const badgeColor = isAdj
          ? (light ? "#1D4ED8" : "#60A5FA")
          : (isLoad ? (light ? "#15803D" : "#36E875") : (light ? "#B45309" : "#FBBF24"));
        const badgeBg = isAdj
          ? (light ? "rgba(29,78,216,0.10)" : "rgba(96,165,250,0.14)")
          : (isLoad
            ? (light ? "rgba(21,128,61,0.10)" : "rgba(54,232,117,0.12)")
            : (light ? "rgba(180,83,9,0.10)" : "rgba(251,191,36,0.12)"));
        const slot = ev.slot_label || "Unknown Tray";
        const move = isAdj
          ? (ev.detail || ev.slot_label || "Weight correction")
          : (isLoad ? `Shelf → ${slot}` : `${slot} → Shelf`);
        const usedTxt = !isAdj && !isLoad && Number(ev.used_g) > 0 ? ` · ${Number(ev.used_g).toFixed(1)}g used` : "";
        const canUndo = !filterSpool && globalIdx === latestUndoIdx;
        return `<div class="sh-row">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;height:18px;">
            <span style="display:inline-block;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;color:${badgeColor};background:${badgeBg};">${badgeLabel}</span>
            <div style="display:flex;align-items:center;gap:6px;">
              ${canUndo ? `<button type="button" class="sh-undo" data-ev-idx="${globalIdx}">Undo</button>` : ""}
              <span style="font-size:10.5px;color:${muted};font-variant-numeric:tabular-nums;">${escHtml(_fmtShortTs(ev.ts))}</span>
            </div>
          </div>
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline;">
            <span style="font-weight:600;min-width:0;overflow:visible;white-space:normal;overflow-wrap:anywhere;">${escHtml(ev.label || `Spool #${ev.spool_id}`)} <span style="font-weight:400;color:${muted};">#${ev.spool_id}</span></span>
            <span style="font-size:11px;color:${muted};white-space:nowrap;flex-shrink:0;">${escHtml(move + usedTxt)}</span>
          </div>
        </div>`;
      }).join("");
      body.scrollTop = 0;
      body.querySelectorAll(".sh-undo").forEach((undoBtn) => {
        undoBtn.addEventListener("click", async () => {
          const last = events[Number(undoBtn.dataset.evIdx)] || events[latestUndoIdx];
          if (!last) return;
          undoBtn.disabled = true;
          undoBtn.textContent = "…";
          try {
            let res = null;
            if (last.slot_key === "ender_spool") {
              await setEnderActiveSpool(
                hass,
                last.action === "loaded" ? null : last.spool_id,
                DEFAULT_MOONRAKER_URL,
                { allowEmpty: true, move: true }
              );
            } else {
              if (last.action === "loaded") {
                res = last.prev_spool_id
                  ? await assignSpoolToSlot(hass, last.prev_spool_id, last.slot_key, { allowEmpty: true, move: true })
                  : await unassignSpoolFromSlot(hass, last.spool_id);
              } else {
                res = await assignSpoolToSlot(hass, last.spool_id, last.slot_key, { allowEmpty: true, move: true });
              }
            }
            if (Array.isArray(res?.spools)) updateRichSpoolCache(res.spools);
            if (typeof onUpdated === "function") onUpdated();
            openX2dSpoolHistoryModal(hass, null, onUpdated);
          } catch (_) {
            undoBtn.disabled = false;
            undoBtn.textContent = "Failed";
          }
        });
      });
      if (totalPages > 1) {
        pager.style.display = "flex";
        pageLbl.textContent = `Page ${page + 1} of ${totalPages} · ${events.length} swaps`;
        prevBtn.disabled = page <= 0;
        nextBtn.disabled = page >= totalPages - 1;
        prevBtn.style.opacity = prevBtn.disabled ? "0.4" : "1";
        nextBtn.style.opacity = nextBtn.disabled ? "0.4" : "1";
      }
    };
    prevBtn?.addEventListener("click", () => { if (page > 0) { page--; renderPage(); } });
    nextBtn?.addEventListener("click", () => { if (page < totalPages - 1) { page++; renderPage(); } });
    renderPage();
  } catch (_) {
    body.innerHTML = `<div style="color:#F87171;font-size:12px;">Failed to load swap history.</div>`;
  }
}

export function buildChangedSpoolPayload(spoolId, initial, current) {
  const payload = { spool_id: Number(spoolId) };
  const keys = ["k_value_left", "k_value_right", "flow_rate_left", "flow_rate_right", "pa_nozzle_left", "pa_nozzle_right", "comment"];
  for (const k of keys) {
    const a = initial?.[k];
    const b = current?.[k];
    if (a !== b) payload[k] = b;
  }
  return payload;
}

export function openX2dSpoolEditModal(spool, hass, onSaved = null) {
  if (!spool) return;
  const fresh = _richCache.spools.find((s) => Number(s.id) === Number(spool.id));
  if (fresh) spool = fresh;
  document.getElementById("bh-spool-edit-bg")?.remove();
  const light = hass?.themes?.darkMode === false;
  const bg = document.createElement("div");
  bg.id = "bh-spool-edit-bg";
  bg.style.cssText = `position:fixed;inset:0;z-index:9998;background:${light ? "rgba(15,23,42,0.45)" : "rgba(5,7,10,0.72)"};backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box;font-family:var(--paper-font-body1_-_font-family,system-ui,-apple-system,sans-serif);`;
  const inpCss = `width:100%;box-sizing:border-box;padding:7px 9px;border-radius:6px;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:${light ? "#F8FAFC" : "#10141B"};color:${light ? "#0F172A" : "#EEF2F6"};font:12.5px/1.3 inherit;color-scheme:${light ? "light" : "dark"};`;
  const lblCss = `display:block;font-size:11px;font-weight:700;color:${light ? "#64748B" : "#9AA3B0"};margin-bottom:3px;`;
  const metaCss = `font-size:10px;color:${light ? "#64748B" : "#7F8B99"};margin-top:2px;min-height:13px;`;
  const linkCss = `color:${light ? "#0369A1" : "#60A5FA"};text-decoration:none;font-size:11.5px;font-weight:600;`;
  const smBase = _spoolmanWebBase();
  const filId = spool.filament_id ? String(spool.filament_id) : "";
  const filUrl = filId ? `${smBase}/filament/show/${encodeURIComponent(filId)}` : `${smBase}/filament`;
  const spoolUrl = `${smBase}/spool/show/${encodeURIComponent(spool.id)}`;
  const nozLabel = (v) => (v ? `${v} mm` : "—");
  const nozChoices = ["", "0.2", "0.4", "0.6", "0.8"].map((v) => ({ value: v, label: nozLabel(v) }));
  const nozL = spool.pa_nozzle_left || spool.pa_nozzle || "";
  const nozR = spool.pa_nozzle_right || spool.pa_nozzle || "";
  const meta = (spool.pa_updated_meta && typeof spool.pa_updated_meta === "object") ? spool.pa_updated_meta : {};
  const metaTxt = (k) => (meta[k] ? `Updated ${escHtml(_fmtShortTs(meta[k]))}` : "");

  bg.innerHTML = `
    <div role="dialog" aria-modal="true" aria-label="Edit Spool Properties" style="position:relative;width:min(440px,100%);max-height:90dvh;overflow-y:auto;background:${light ? "#FFFFFF" : "#171B22"};border:1px solid ${light ? "#CBD5E1" : "#3A4352"};border-radius:10px;padding:16px;color:${light ? "#0F172A" : "#EEF2F6"};box-shadow:0 18px 48px rgba(0,0,0,0.45);">
      <button type="button" id="se-close" aria-label="Close" style="position:absolute;top:10px;right:10px;width:28px;height:28px;border-radius:6px;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:${light ? "#F1F5F9" : "#1E242E"};color:${light ? "#334155" : "#CBD5E1"};font-size:18px;font-weight:700;line-height:1;cursor:pointer;">&times;</button>
      <div style="font-size:14px;font-weight:700;margin-bottom:2px;padding-right:32px;">${escHtml(spool.label || spool.name || `Spool #${spool.id}`)}</div>
      <div style="font-size:11px;color:${light ? "#64748B" : "#9AA3B0"};margin-bottom:10px;">
        ${escHtml(spool.material || "—")} · Spool #${spool.id}${filId ? ` · Filament #${escHtml(filId)}` : ""}
      </div>

      <div style="padding:10px;border-radius:8px;border:1px solid ${light ? "#E2E8F0" : "#2A313D"};background:${light ? "#F8FAFC" : "rgba(255,255,255,0.02)"};margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:6px;">
          <span style="font-size:11px;font-weight:800;letter-spacing:0.02em;text-transform:uppercase;color:${light ? "#475569" : "#CBD5E1"};">Shared Filament Calibration</span>
          <a href="${filUrl}" target="_blank" rel="noopener noreferrer" style="${linkCss}">Open Filament #${escHtml(filId || "?")} in Spoolman →</a>
        </div>
        <div style="font-size:11px;color:${light ? "#64748B" : "#9AA3B0"};margin-bottom:8px;">
          Applies to <strong>all rolls</strong> of this filament. Changes auto-timestamp on save.
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <div>
            <div style="font-size:10.5px;font-weight:700;color:${light ? "#475569" : "#9AA3B0"};margin-bottom:4px;">Left Extruder</div>
            <div style="display:flex;flex-direction:column;gap:6px;">
              <div><label style="${lblCss}" for="se-kl">K-Value</label><input id="se-kl" data-key="k_value_left" type="number" step="0.001" style="${inpCss}" value="${spool.k_value_left ?? ""}" placeholder="e.g. 0.025"><div id="meta-k_value_left" style="${metaCss}">${metaTxt("k_value_left")}</div></div>
              <div><label style="${lblCss}" for="se-fl">Flow Rate</label><input id="se-fl" data-key="flow_rate_left" type="number" step="0.001" style="${inpCss}" value="${spool.flow_rate_left ?? ""}" placeholder="e.g. 0.98"><div id="meta-flow_rate_left" style="${metaCss}">${metaTxt("flow_rate_left")}</div></div>
              <div><label style="${lblCss}" for="se-nozl">Nozzle</label><button type="button" id="se-nozl" data-key="pa_nozzle_left" data-val="${escHtml(nozL)}" style="${inpCss}text-align:left;cursor:pointer;display:flex;justify-content:space-between;align-items:center;"><span>${nozLabel(nozL)}</span><span style="opacity:0.6;">▾</span></button><div id="meta-pa_nozzle_left" style="${metaCss}">${metaTxt("pa_nozzle_left")}</div></div>
            </div>
          </div>
          <div>
            <div style="font-size:10.5px;font-weight:700;color:${light ? "#475569" : "#9AA3B0"};margin-bottom:4px;">Right / Aux Extruder</div>
            <div style="display:flex;flex-direction:column;gap:6px;">
              <div><label style="${lblCss}" for="se-kr">K-Value</label><input id="se-kr" data-key="k_value_right" type="number" step="0.001" style="${inpCss}" value="${spool.k_value_right ?? ""}" placeholder="e.g. 0.022"><div id="meta-k_value_right" style="${metaCss}">${metaTxt("k_value_right")}</div></div>
              <div><label style="${lblCss}" for="se-fr">Flow Rate</label><input id="se-fr" data-key="flow_rate_right" type="number" step="0.001" style="${inpCss}" value="${spool.flow_rate_right ?? ""}" placeholder="e.g. 0.98"><div id="meta-flow_rate_right" style="${metaCss}">${metaTxt("flow_rate_right")}</div></div>
              <div><label style="${lblCss}" for="se-nozr">Nozzle</label><button type="button" id="se-nozr" data-key="pa_nozzle_right" data-val="${escHtml(nozR)}" style="${inpCss}text-align:left;cursor:pointer;display:flex;justify-content:space-between;align-items:center;"><span>${nozLabel(nozR)}</span><span style="opacity:0.6;">▾</span></button><div id="meta-pa_nozzle_right" style="${metaCss}">${metaTxt("pa_nozzle_right")}</div></div>
            </div>
          </div>
        </div>
      </div>

      <div style="margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:4px;">
          <label style="${lblCss}margin-bottom:0;" for="se-note">Spool #${spool.id} Notes (this roll only)</label>
          <a href="${spoolUrl}" target="_blank" rel="noopener noreferrer" style="${linkCss}">Open Spool #${spool.id} in Spoolman →</a>
        </div>
        <textarea id="se-note" rows="3" style="${inpCss}resize:vertical;" placeholder="Dry time, calibration notes, issues…">${escHtml(spool.comment || "")}</textarea>
      </div>

      <div id="se-err" style="display:none;color:#F87171;font-size:12px;margin-bottom:8px;"></div>
      <div style="display:flex;gap:8px;justify-content:space-between;align-items:center;">
        <button type="button" id="se-history" style="padding:8px 12px;border-radius:6px;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:transparent;color:${light ? "#475569" : "#9AA3B0"};font-weight:700;cursor:pointer;font-family:inherit;font-size:12px;">Swap Log</button>
        <div style="display:flex;gap:8px;">
          <button type="button" id="se-cancel" style="padding:8px 14px;border-radius:6px;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:${light ? "#F1F5F9" : "#1E242E"};color:${light ? "#0F172A" : "#EEF2F6"};font-weight:700;cursor:pointer;font-family:inherit;">Cancel</button>
          <button type="button" id="se-save" style="padding:8px 16px;border-radius:6px;border:1px solid rgba(56,189,248,0.6);background:rgba(56,189,248,0.18);color:${light ? "#0369A1" : "#60A5FA"};font-weight:700;cursor:pointer;font-family:inherit;">Save</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(bg);
  const close = () => { bg.remove(); window.removeEventListener("keydown", onEsc); };
  const onEsc = (ev) => { if (ev.key === "Escape") close(); };
  window.addEventListener("keydown", onEsc);
  const markEdited = (key) => {
    const mEl = bg.querySelector(`#meta-${key}`);
    if (mEl) {
      mEl.textContent = `Updated ${_fmtShortTs(new Date().toISOString())}`;
      mEl.style.color = light ? "#0369A1" : "#60A5FA";
    }
  };
  bg.querySelectorAll("input[data-key]").forEach((inp) => inp.addEventListener("input", () => markEdited(inp.dataset.key)));
  for (const nid of ["#se-nozl", "#se-nozr"]) {
    const btn = bg.querySelector(nid);
    if (!btn) continue;
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openCustomSelectMenu(btn, nozChoices, btn.dataset.val || "", (next) => {
        if (next !== (btn.dataset.val || "")) {
          btn.dataset.val = next;
          const sp = btn.querySelector("span");
          if (sp) sp.textContent = nozLabel(next);
          markEdited(btn.dataset.key);
        }
      }, { light });
    });
  }
  bg.addEventListener("click", (ev) => { if (ev.target === bg) close(); });
  bg.querySelector("#se-close")?.addEventListener("click", close);
  bg.querySelector("#se-cancel")?.addEventListener("click", close);
  bg.querySelector("#se-history")?.addEventListener("click", () => openX2dSpoolHistoryModal(hass, spool, onSaved));
  const initialValues = {
    k_value_left: spool.k_value_left == null || spool.k_value_left === "" ? null : Number(spool.k_value_left),
    k_value_right: spool.k_value_right == null || spool.k_value_right === "" ? null : Number(spool.k_value_right),
    flow_rate_left: spool.flow_rate_left == null || spool.flow_rate_left === "" ? null : Number(spool.flow_rate_left),
    flow_rate_right: spool.flow_rate_right == null || spool.flow_rate_right === "" ? null : Number(spool.flow_rate_right),
    pa_nozzle_left: String(nozL || ""),
    pa_nozzle_right: String(nozR || ""),
    comment: String(spool.comment || ""),
  };
  bg.querySelector("#se-save")?.addEventListener("click", async () => {
    const saveBtn = bg.querySelector("#se-save");
    const errEl = bg.querySelector("#se-err");
    errEl.style.display = "none";
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";
    const val = (id) => { const el = bg.querySelector(id); return (el?.dataset?.val !== undefined ? el.dataset.val : (el?.value ?? "")).trim(); };
    const currentValues = {
      k_value_left: val("#se-kl") === "" ? null : Number(val("#se-kl")),
      k_value_right: val("#se-kr") === "" ? null : Number(val("#se-kr")),
      flow_rate_left: val("#se-fl") === "" ? null : Number(val("#se-fl")),
      flow_rate_right: val("#se-fr") === "" ? null : Number(val("#se-fr")),
      pa_nozzle_left: val("#se-nozl"),
      pa_nozzle_right: val("#se-nozr"),
      comment: bg.querySelector("#se-note")?.value ?? "",
    };
    const payload = buildChangedSpoolPayload(spool.id, initialValues, currentValues);
    if (Object.keys(payload).length <= 1) {
      close();
      return;
    }
    try {
      const res = await updateSpoolmanProperties(hass, payload);
      if (Array.isArray(res?.spools)) updateRichSpoolCache(res.spools);
      close();
      showToast(`Saved Spool #${spool.id}${filId ? ` & Filament #${filId}` : ""}`, { type: "success" });
      if (typeof onSaved === "function") onSaved();
    } catch (e) {
      errEl.textContent = e?.message || "Save failed";
      errEl.style.display = "block";
      saveBtn.disabled = false;
      saveBtn.textContent = "Save";
    }
  });
}

export function confirmCrossPrinterMove(hass, { spoolId, label, fromLabel, toLabel }) {
  return new Promise((resolve) => {
    document.getElementById("bh-move-confirm-bg")?.remove();
    const light = hass?.themes?.darkMode === false;
    const bg = document.createElement("div");
    bg.id = "bh-move-confirm-bg";
    bg.style.cssText = `position:fixed;inset:0;z-index:10010;background:${light ? "rgba(15,23,42,0.45)" : "rgba(5,7,10,0.72)"};backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box;font-family:var(--paper-font-body1_-_font-family,system-ui,-apple-system,sans-serif);`;
    bg.innerHTML = `
      <div style="width:min(380px,100%);background:${light ? "#FFFFFF" : "#171B22"};border:1px solid ${light ? "#CBD5E1" : "#3A4352"};border-radius:6px;padding:16px;color:${light ? "#0F172A" : "#EEF2F6"};box-shadow:0 18px 48px rgba(0,0,0,0.45);">
        <div style="font-size:14px;font-weight:700;margin-bottom:6px;">Move Spool Between Printers?</div>
        <div style="font-size:12.5px;line-height:1.45;color:${light ? "#475569" : "#9AA3B0"};margin-bottom:14px;">
          <strong>#${escHtml(spoolId)} ${escHtml(label || "")}</strong> is currently loaded on <strong>${escHtml(fromLabel)}</strong>.<br/>
          Unload it from ${escHtml(fromLabel)} and load it onto <strong>${escHtml(toLabel)}</strong>?
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" id="mc-cancel" style="padding:7px 12px;border-radius:4px;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:transparent;color:inherit;font:600 12px/1.2 inherit;cursor:pointer;">Cancel</button>
          <button type="button" id="mc-ok" style="padding:7px 14px;border-radius:4px;border:1px solid ${light ? "#0284C7" : "#38BDF8"};background:${light ? "rgba(2,132,199,0.14)" : "rgba(56,189,248,0.18)"};color:${light ? "#0369A1" : "#60A5FA"};font:700 12px/1.2 inherit;cursor:pointer;">Move Spool</button>
        </div>
      </div>
    `;
    const finish = (ok) => { bg.remove(); window.removeEventListener("keydown", onEsc); resolve(ok); };
    const onEsc = (ev) => { if (ev.key === "Escape") finish(false); };
    window.addEventListener("keydown", onEsc);
    bg.addEventListener("click", (ev) => { if (ev.target === bg) finish(false); });
    bg.querySelector("#mc-cancel")?.addEventListener("click", () => finish(false));
    bg.querySelector("#mc-ok")?.addEventListener("click", () => finish(true));
    document.body.appendChild(bg);
  });
}

export async function assignX2dSpoolWithMove(hass, spoolId, slotKey, { allowEmpty = false, label = "" } = {}) {
  try {
    const res = await assignSpoolToSlot(hass, spoolId, slotKey, { allowEmpty, move: false });
    if (Array.isArray(res?.spools)) updateRichSpoolCache(res.spools);
    triggerSpoolmanRefresh(hass, true);
    return res;
  } catch (err) {
    if (err?.status === 409 && err?.data?.can_move) {
      const ok = await confirmCrossPrinterMove(hass, {
        spoolId,
        label,
        fromLabel: err.data.current_holder_label || "Ender S1+",
        toLabel: SLOT_FULL_LABELS[slotKey] || slotKey,
      });
      if (!ok) return null;
      const res = await assignSpoolToSlot(hass, spoolId, slotKey, { allowEmpty, move: true });
      if (Array.isArray(res?.spools)) updateRichSpoolCache(res.spools);
      triggerSpoolmanRefresh(hass, true);
      return res;
    }
    throw err;
  }
}

export async function assignEnderSpoolWithMove(hass, spoolId, moonrakerUrl = DEFAULT_MOONRAKER_URL, { allowEmpty = false, label = "" } = {}) {
  try {
    return await setEnderActiveSpool(hass, spoolId, moonrakerUrl, { allowEmpty, move: false });
  } catch (err) {
    if (err?.status === 409 && err?.data?.can_move) {
      const ok = await confirmCrossPrinterMove(hass, {
        spoolId,
        label,
        fromLabel: err.data.current_holder_label || "X2D",
        toLabel: "Ender S1+",
      });
      if (!ok) return null;
      return await setEnderActiveSpool(hass, spoolId, moonrakerUrl, { allowEmpty, move: true });
    }
    throw err;
  }
}

export function openX2dSpoolSheet(spool, hass, lastPrintIdx, { onAssignEnder, onAssignX2d, onUnassignX2d, onSaved } = {}) {
  if (!spool) return;
  document.getElementById("bh-spool-sheet-bg")?.remove();
  const light = hass?.themes?.darkMode === false;
  const enderSid = getEnderActiveSpoolId(hass);
  const x2dMap = getX2dTrayBySpool(hass);
  const x2dSlot = spool.tray_key || x2dMap.get(Number(spool.id)) || "";
  const onEnder = Boolean(enderSid && Number(spool.id) === enderSid);
  const empty = isEmptySpool(spool);
  const x2dSlots = [
    ["tray_1", "T1"],
    ["tray_2", "T2"],
    ["tray_3", "T3"],
    ["tray_4", "T4"],
    ["external_2", "Ext 2"],
  ];

  const bg = document.createElement("div");
  bg.id = "bh-spool-sheet-bg";
  bg.style.cssText = `position:fixed;inset:0;z-index:9995;background:${light ? "rgba(15,23,42,0.42)" : "rgba(5,7,10,0.68)"};backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:14px;box-sizing:border-box;font-family:var(--paper-font-body1_-_font-family,system-ui,-apple-system,sans-serif);`;
  bg.innerHTML = `
    <style>
      #bh-spool-sheet-bg .bh-ss-card { position:relative;width:min(410px,100%);max-height:86dvh;overflow-y:auto;background:${light ? "#FFFFFF" : "#171B22"};border:1px solid ${light ? "#CBD5E1" : "#3A4352"};border-radius:8px;padding:14px 16px;color:${light ? "#0F172A" : "#EEF2F6"};box-shadow:0 18px 48px rgba(0,0,0,0.45);font-size:12.5px;line-height:1.45;font-variant-numeric:tabular-nums; }
      #bh-spool-sheet-bg .bh-ss-close { position:absolute;top:10px;right:10px;width:28px;height:28px;border-radius:4px;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:${light ? "#F1F5F9" : "#1E242E"};color:${light ? "#334155" : "#CBD5E1"};font-size:18px;font-weight:700;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center; }
      #bh-spool-sheet-bg .stt-hdr { display:flex;align-items:flex-start;gap:8px;font-weight:700;font-size:13.5px;border-bottom:1px solid ${light ? "#E2E8F0" : "#252B36"};padding:0 34px 8px 0;margin-bottom:8px; }
      #bh-spool-sheet-bg .spool-swatch { width:16px;height:16px;border-radius:3px;flex-shrink:0;border:1px solid rgba(128,128,128,0.4);display:inline-block; }
      #bh-spool-sheet-bg .stt-row { display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:2px 0; }
      #bh-spool-sheet-bg .stt-lbl { color:${light ? "#64748B" : "#8B939F"};font-weight:600;flex-shrink:0; }
      #bh-spool-sheet-bg .stt-val { font-weight:600;text-align:right;word-break:break-word; }
      #bh-spool-sheet-bg .stt-val.ok { color:${light ? "#15803D" : "#36E875"}; }
      #bh-spool-sheet-bg .stt-val.warn { color:${light ? "#B45309" : "#FBBF24"}; }
      #bh-spool-sheet-bg .stt-sep { border-top:1px solid ${light ? "#E2E8F0" : "#252B36"};margin:7px 0; }
      #bh-spool-sheet-bg .stt-note { font-size:11.5px;font-style:italic;margin-top:5px;color:${light ? "#475569" : "#9AA3B0"}; }
      #bh-spool-sheet-bg .bh-ss-tray-lbl { font-size:10.5px;font-weight:700;color:${light ? "#64748B" : "#8B939F"};text-transform:uppercase;letter-spacing:0.05em;margin:10px 0 5px; }
      #bh-spool-sheet-bg .bh-ss-trays { display:flex;gap:5px;flex-wrap:wrap; }
      #bh-spool-sheet-bg .bh-ss-trays button { flex:1 1 56px;padding:7px 6px;border-radius:4px;font-size:11.5px;font-weight:700;cursor:pointer;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:${light ? "#F1F5F9" : "#1E242E"};color:${light ? "#0F172A" : "#EEF2F6"};font-family:inherit; }
      #bh-spool-sheet-bg .bh-ss-trays button.active { background:${light ? "rgba(21,128,61,0.14)" : "rgba(54,232,117,0.16)"};border-color:${light ? "rgba(21,128,61,0.55)" : "rgba(54,232,117,0.55)"};color:${light ? "#15803D" : "#36E875"}; }
      #bh-spool-sheet-bg .bh-ss-actions { display:flex;gap:8px;margin-top:10px;flex-wrap:wrap; }
      #bh-spool-sheet-bg .bh-ss-actions button { flex:1;padding:8px 10px;border-radius:4px;font-size:12px;font-weight:700;cursor:pointer;border:1px solid ${light ? "#CBD5E1" : "#3A4352"};background:${light ? "#F1F5F9" : "#1E242E"};color:${light ? "#0F172A" : "#EEF2F6"};font-family:inherit; }
      #bh-spool-sheet-bg .bh-ss-actions button.danger { background:${light ? "rgba(220,38,38,0.10)" : "rgba(239,68,68,0.16)"};border-color:${light ? "rgba(220,38,38,0.5)" : "rgba(239,68,68,0.55)"};color:${light ? "#B91C1C" : "#F87171"}; }
      #bh-spool-sheet-bg .bh-ss-actions button.primary { background:${light ? "rgba(2,132,199,0.12)" : "rgba(56,189,248,0.16)"};border-color:${light ? "rgba(2,132,199,0.45)" : "rgba(56,189,248,0.5)"};color:${light ? "#0369A1" : "#60A5FA"}; }
    </style>
    <div class="bh-ss-card" role="dialog" aria-modal="true" aria-label="Spool Details">
      <button type="button" class="bh-ss-close" id="sheet-close" aria-label="Close spool details">&times;</button>
      ${buildSpoolDetailHtml(spool, lastPrintIdx, hass)}
      <div id="sheet-dest-wrap" style="${empty ? "display:none;" : ""}">
        <div class="bh-ss-tray-lbl">${onEnder ? "Move to X2D Tray" : "Load on X2D Tray"}</div>
        <div class="bh-ss-trays">
          ${x2dSlots.map(([k, lbl]) => `<button type="button" class="${x2dSlot === k ? "active" : ""}" data-sheet-x2d="${k}">${lbl}${x2dSlot === k ? " ✓" : ""}</button>`).join("")}
        </div>
      </div>
      <div class="bh-ss-actions">
        <button type="button" id="sheet-edit">Edit / K-Values</button>
        ${x2dSlot ? `<button type="button" class="danger" id="sheet-x2d-unload">Unload X2D</button>` : ""}
        <button type="button" class="${onEnder ? "danger" : "primary"}" id="sheet-ender" style="${empty && !onEnder ? "display:none;" : ""}">${onEnder ? "Unload from S1+" : (x2dSlot ? "Move to S1+" : "Load on Ender S1+")}</button>
        ${empty && !onEnder ? `<button type="button" class="danger" id="sheet-override" data-tip="Intentionally allow loading this empty roll">Override: allow loading</button>` : ""}
      </div>
    </div>
  `;
  document.body.appendChild(bg);
  let overrideUnlocked = !empty;
  const close = () => { bg.remove(); window.removeEventListener("keydown", onEsc); };
  const onEsc = (ev) => { if (ev.key === "Escape") close(); };
  window.addEventListener("keydown", onEsc);
  bg.addEventListener("click", (ev) => { if (ev.target === bg) close(); });
  bg.querySelector("#sheet-close")?.addEventListener("click", close);
  bg.querySelector("#sheet-edit")?.addEventListener("click", () => {
    close();
    openX2dSpoolEditModal(spool, hass, onSaved);
  });
  bg.querySelectorAll("[data-sheet-x2d]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const slotKey = btn.dataset.sheetX2d;
      const allowEmpty = empty && overrideUnlocked;
      close();
      if (typeof onAssignX2d === "function") {
        onAssignX2d(Number(spool.id), slotKey, allowEmpty);
        return;
      }
      try {
        const res = await assignX2dSpoolWithMove(hass, Number(spool.id), slotKey, { allowEmpty, label: spool.label || "" });
        if (res) {
          showToast(`Loaded #${spool.id} → ${SLOT_FULL_LABELS[slotKey] || slotKey}`, { type: "success" });
          if (typeof onSaved === "function") onSaved();
        }
      } catch (err) {
        showToast(err?.message || "Failed loading X2D tray", { type: "error" });
      }
    });
  });
  bg.querySelector("#sheet-x2d-unload")?.addEventListener("click", async () => {
    close();
    if (typeof onUnassignX2d === "function") {
      onUnassignX2d(Number(spool.id), x2dSlot);
      return;
    }
    try {
      const res = await unassignSpoolFromSlot(hass, Number(spool.id));
      if (Array.isArray(res?.spools)) updateRichSpoolCache(res.spools);
      triggerSpoolmanRefresh(hass, true);
      showToast(`Unloaded #${spool.id} from ${SLOT_FULL_LABELS[x2dSlot] || "X2D"}`, { type: "success" });
      if (typeof onSaved === "function") onSaved();
    } catch (err) {
      showToast(err?.message || "Failed unloading X2D tray", { type: "error" });
    }
  });
  bg.querySelector("#sheet-ender")?.addEventListener("click", async () => {
    const allowEmpty = empty && overrideUnlocked;
    close();
    const targetSid = onEnder ? null : Number(spool.id);
    if (typeof onAssignEnder === "function") {
      onAssignEnder(targetSid, allowEmpty);
      return;
    }
    try {
      const res = await assignEnderSpoolWithMove(hass, targetSid, DEFAULT_MOONRAKER_URL, { allowEmpty, label: spool.label || "" });
      if (res !== null && typeof onSaved === "function") onSaved();
    } catch (err) {
      showToast(err?.message || "Failed setting Ender spool", { type: "error" });
    }
  });
  const ovBtn = bg.querySelector("#sheet-override");
  if (ovBtn) {
    let confirmed = false;
    ovBtn.addEventListener("click", () => {
      if (!confirmed) {
        confirmed = true;
        ovBtn.textContent = "Tap again to confirm";
        ovBtn.style.fontWeight = "800";
        setTimeout(() => { if (ovBtn.isConnected && !overrideUnlocked) { confirmed = false; ovBtn.textContent = "Override: allow loading"; ovBtn.style.fontWeight = ""; } }, 4000);
        return;
      }
      overrideUnlocked = true;
      ovBtn.style.display = "none";
      const destWrap = bg.querySelector("#sheet-dest-wrap");
      if (destWrap) destWrap.style.display = "";
      const enderBtn = bg.querySelector("#sheet-ender");
      if (enderBtn) enderBtn.style.display = "";
      showToast(`Override unlocked for #${spool.id} — choose a destination tray`, { type: "info" });
    });
  }
}

export function isEnderPrintActive(hass, prefix = "ender_s1_plus") {
  const raw = String(hass?.states?.[`sensor.${prefix}_current_print_state`]?.state || "").trim().toLowerCase();
  return raw === "printing" || raw === "paused" || raw === "running";
}

export async function setEnderActiveSpool(hass, spoolId, moonrakerUrl = DEFAULT_MOONRAKER_URL, opts = false) {
  const allowEmpty = typeof opts === "object" && opts !== null ? Boolean(opts.allowEmpty || opts.force) : opts === true;
  const move = typeof opts === "object" && opts !== null ? Boolean(opts.move) : false;
  if (isEnderPrintActive(hass)) {
    throw new Error("Ender S1+ spool swaps are blocked while a print is active");
  }
  const prevSid = getEnderActiveSpoolId(hass);
  const nextSid = spoolId ? Number(spoolId) : null;

  let usedVault = false;
  let respData = {};
  const vRes = await vaultFetch(hass, "/api/ender/spool", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ spool_id: nextSid, allow_empty: allowEmpty, force: allowEmpty, move }),
  });
  respData = await vRes.json().catch(() => ({}));
  if (vRes.ok) {
    usedVault = true;
  } else {
    const errMsg = respData?.error || `Vault HTTP ${vRes.status}`;
    const isMissingRoute = vRes.status === 404 && /unknown/i.test(errMsg);
    if (!isMissingRoute) {
      const err = new Error(errMsg);
      err.status = vRes.status;
      err.data = respData;
      throw err;
    }
  }

  if (!usedVault) {
    // Only reached when previewing --dev against a pre-Ender master Vault returning 404 Unknown
    const mrBase = String(moonrakerUrl || DEFAULT_MOONRAKER_URL).replace(/\/+$/, "");
    const res = await fetch(`${mrBase}/server/spoolman/spool_id`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spool_id: nextSid }),
    });
    if (!res.ok) throw new Error(`Moonraker HTTP ${res.status}`);
    try {
      const x2dMap = getX2dTrayBySpool(hass);
      if (prevSid && prevSid !== nextSid && !x2dMap.has(prevSid)) {
        await vaultFetch(hass, "/api/spoolman/update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ spool_id: prevSid, location: "" }),
        });
      }
      if (nextSid) {
        await vaultFetch(hass, "/api/spoolman/update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ spool_id: nextSid, location: ENDER_SPOOL_LOCATION }),
        });
      }
    } catch (err) {
      console.warn("[ender-spool] Spoolman location update failed:", err);
    }
  }

  try {
    hass?.callService("homeassistant", "update_entity", {
      entity_id: ["sensor.ender_s1_plus_spool_id", "sensor.spoolman_inventory_stats"],
    });
  } catch (_) {}
  const warnTxt = Array.isArray(respData?.warnings) && respData.warnings.length ? ` (${respData.warnings[0]})` : "";
  showToast(
    (nextSid ? `Loaded #${nextSid} on Ender S1+` : "Cleared Ender S1+ spool") + warnTxt,
    { type: warnTxt ? "info" : "success" }
  );
  return respData;
}

export function bindSharedShelfControls(containerEl, visibleSpools, state, hass, callbacks) {
  const { onRerender, onAssignEnder, onAssignX2d, onUnassignX2d, onCardClick, onRetry, shadowRoot, lastPrints, totalCount } = callbacks;
  const light = hass?.themes?.darkMode === false;

  containerEl.querySelector("[data-sh-history]")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openX2dSpoolHistoryModal(hass, null, () => onRerender(false));
  });
  containerEl.querySelector("[data-sh-retry]")?.addEventListener("click", () => {
    if (typeof onRetry === "function") onRetry();
    else onRerender(false);
  });
  containerEl.querySelector("[data-sh-advice]")?.addEventListener("click", () => {
    state.showAdvice = !state.showAdvice;
    onRerender(false);
  });

  const searchEl = containerEl.querySelector("[data-sh-search]");
  searchEl?.addEventListener("input", () => {
    state.search = searchEl.value || "";
    const q = state.search.trim().toLowerCase();
    const grid = containerEl.querySelector("[data-sh-grid]");
    if (!grid) return;
    let visCount = 0;
    grid.querySelectorAll(".spool-roll").forEach((el) => {
      const match = !q || (el.dataset.search || "").includes(q);
      el.style.display = match ? "" : "none";
      if (match) visCount++;
    });
    grid.querySelectorAll(".shelf-group").forEach((grp) => {
      const visInGrp = Array.from(grp.querySelectorAll(".spool-roll")).filter((el) => el.style.display !== "none").length;
      grp.style.display = visInGrp > 0 ? "" : "none";
      const cntEl = grp.querySelector(".shelf-group-cnt");
      if (cntEl) cntEl.textContent = `${visInGrp} roll${visInGrp === 1 ? "" : "s"}`;
    });
    const noMatch = grid.querySelector("#inv-no-match");
    if (noMatch) noMatch.style.display = visCount === 0 ? "" : "none";
    const titleSpan = containerEl.querySelector(".shelf-title span");
    if (titleSpan) titleSpan.textContent = `Spool Shelf (${visCount}/${totalCount ?? visibleSpools.length})`;
  });

  const gridEl = containerEl.querySelector("[data-sh-grid]");
  gridEl?.addEventListener("scroll", () => hideSpoolTooltip(shadowRoot));

  containerEl.querySelector("[data-sh-group]")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const opts = Object.entries(SHELF_GROUP_LABELS).map(([value, label]) => ({ value, label }));
    openCustomSelectMenu(ev.currentTarget, opts, state.group, (val) => {
      state.group = val || "material";
      _persistShelfState(state);
      onRerender(false);
    }, { minWidth: 136, light });
  });
  containerEl.querySelector("[data-sh-sort]")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const opts = Object.entries(SHELF_SORT_LABELS).map(([value, label]) => ({ value, label }));
    openCustomSelectMenu(ev.currentTarget, opts, state.sort, (val) => {
      state.sort = val || "last_used";
      _persistShelfState(state);
      onRerender(false);
    }, { minWidth: 136, light });
  });
  containerEl.querySelector("[data-sh-empty]")?.addEventListener("click", () => {
    state.showEmpty = !state.showEmpty;
    _persistShelfState(state);
    onRerender(false);
  });
  containerEl.querySelector("[data-sh-reset]")?.addEventListener("click", () => {
    state.group = "material";
    state.sort = "last_used";
    state.showEmpty = false;
    state.mat = "ALL";
    state.search = "";
    try {
      localStorage.removeItem("bh_shelf_group_v1");
      localStorage.removeItem("bh_shelf_sort_v1");
      localStorage.removeItem("bh_shelf_show_empty_v1");
    } catch (_) {}
    onRerender(false);
  });
  containerEl.querySelectorAll("[data-sh-mat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.mat = btn.dataset.shMat || "ALL";
      onRerender(false);
    });
  });

  const byId = new Map(visibleSpools.map((s) => [Number(s.id), s]));
  containerEl.querySelectorAll(".spool-roll[data-spool-id]").forEach((card) => {
    const sid = Number(card.dataset.spoolId);
    const sp = byId.get(sid);
    if (!sp) return;
    stripNativeTitles(card);
    card.addEventListener("mouseenter", (ev) => showSpoolTooltipHtml(shadowRoot, ev, buildSpoolDetailHtml(sp, lastPrints, hass)));
    card.addEventListener("mousemove", (ev) => moveSpoolTooltip(shadowRoot, ev));
    card.addEventListener("mouseleave", () => hideSpoolTooltip(shadowRoot));
    card.addEventListener("dragstart", (ev) => {
      hideSpoolTooltip(shadowRoot);
      if (isEmptySpool(sp)) {
        ev.preventDefault();
        showToast(`Spool #${sid} is empty — open details (i) to override before loading`, { type: "error" });
        return;
      }
      card.classList.add("dragging");
      attachSpoolDragImage(ev, card);
    });
    card.addEventListener("dragend", () => card.classList.remove("dragging"));
    const openSheet = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      hideSpoolTooltip(shadowRoot);
      openX2dSpoolSheet(sp, hass, lastPrints, {
        onAssignEnder,
        onAssignX2d,
        onUnassignX2d,
        onSaved: () => onRerender(false),
      });
    };
    card.addEventListener("contextmenu", openSheet);
    card.querySelector(".spool-info-btn")?.addEventListener("click", openSheet);
    card.addEventListener("click", (ev) => {
      if (ev.target?.closest?.(".spool-info-btn")) return;
      if (typeof onCardClick === "function") {
        onCardClick(sp, ev);
      } else {
        openSheet(ev);
      }
    });
  });
}
