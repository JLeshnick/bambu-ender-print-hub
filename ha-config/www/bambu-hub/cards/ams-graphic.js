import { TEMP_UNIT } from "../core/site-config.js";
import { BambuBaseCard } from "../core/base-card.js";
import {
  assignSpoolToSlot,
  loadPrintTimeline,
  loadSpoolmanHistory,
  triggerSpoolmanRefresh,
  unassignSpoolFromSlot,
  updateSpoolmanProperties,
} from "../core/api.js";
import {
  PREFIX_DEFAULT,
  escHtml,
  extractLivePrint,
  fmtDurMs,
  fmtFinishEta,
  formatBedType,
  getLiveBedType,
  getTagPresets,
  mdiIcon,
  navigateHaTab,
  normHex,
  openCustomSelectMenu,
  showToast,
  syncThemeClass,
  stripNativeTitles,
} from "../core/util.js";
import { openCameraModal, updateCameraModal } from "../modal/camera-modal.js";
import { openScreenModal, updateScreenModal } from "../modal/screen-modal.js";
import { updatePrintModal } from "../modal/print-modal.js";
import { getLiveChamber3DPreview, getLiveChamber3DMeta, projectChamberBedSvgY } from "../core/chamber-live-3d.js";
import { spoolFamily, spoolHueKey } from "../core/color.js";
import { BED_OCCUPIED_ENTITY } from "../core/preflight.js";
import { getEnderActiveSpoolId } from "../core/printer-filter.js";
import { readX2dSnapshot } from "../core/x2d-state.js";
import {
  DEFAULT_MOONRAKER_URL,
  SHARED_SPOOL_SHELF_CSS,
  assignEnderSpoolWithMove,
  assignX2dSpoolWithMove,
  bindSharedShelfControls,
  buildSpoolDetailHtml,
  defaultShelfState,
  getInventoryStore,
  getLastPrintForSpool,
  hideSpoolTooltip,
  indexLastPrints,
  inventoryBackoffMs,
  moveSpoolTooltip,
  refreshInventoryStore,
  showSpoolTooltipHtml,
  openX2dSpoolEditModal,
  openX2dSpoolHistoryModal,
  openX2dSpoolSheet,
  renderSharedShelfInnerHtml,
  updateRichSpoolCache,
} from "../core/spool-shelf-shared.js";

const X2D_ART_WEBP = {
  closed: new URL("../assets/x2d-ams-closed.webp", import.meta.url).href,
  open: new URL("../assets/x2d-ams-open.webp", import.meta.url).href,
  chamberEmpty: new URL("../assets/chamber-empty.webp", import.meta.url).href,
  chamberHead: new URL("../assets/chamber-toolhead.webp", import.meta.url).href,
  chamberZ: [0, 1, 2, 3, 4, 5].map(
    (i) => new URL(`../assets/chamber-z-${i}.webp`, import.meta.url).href
  ),
};
const X2D_ART_SVG = {
  closed: new URL("../assets/x2d-ams-closed.svg", import.meta.url).href,
  open: new URL("../assets/x2d-ams-open.svg", import.meta.url).href,
  chamberEmpty: new URL("../assets/chamber-empty.svg", import.meta.url).href,
  chamberHead: new URL("../assets/chamber-toolhead.svg", import.meta.url).href,
  chamberZ: [0, 1, 2, 3, 4, 5].map(
    (i) => new URL(`../assets/chamber-z-${i}.svg`, import.meta.url).href
  ),
};
const IS_DEV_BUNDLE = import.meta.url.includes("/bambu-hub-dev/");
try {
  const _p1 = new Image(); _p1.src = X2D_ART_WEBP.closed;
  const _p2 = new Image(); _p2.src = X2D_ART_WEBP.open;
  const _pe = new Image(); _pe.src = X2D_ART_WEBP.chamberEmpty;
  const _ph = new Image(); _ph.src = X2D_ART_WEBP.chamberHead;
  X2D_ART_WEBP.chamberZ.forEach((u) => { const _pz = new Image(); _pz.src = u; });
} catch (_) {}

const CARD_CSS = `
ha-card { width: calc(100% - 24px) !important; max-width: calc(100% - 24px) !important; margin: 8px 12px 14px !important; box-sizing: border-box; }
@media (max-width: 680px) { ha-card { width: calc(100% - 16px) !important; max-width: calc(100% - 16px) !important; margin: 6px 8px calc(18px + env(safe-area-inset-bottom, 0px)) !important; } }

ha-card {
  height: var(--bh-hub-card-h, calc(100dvh - 100px));
  max-height: var(--bh-hub-card-h, calc(100dvh - 100px));
  min-height: 480px;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}
.hdr-stats-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.hdr-kv {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding-right: 8px;
  border-right: 1px solid var(--bh-border);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.hdr-kv-lbl {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--bh-text-subtle);
}
.hdr-kv-val {
  font-size: var(--bh-fs-xs);
  font-weight: 700;
  color: var(--bh-text);
}
.hdr-kv-val.info { color: var(--bh-info-fg); }
.hdr-kv-val.warn { color: var(--bh-warn-fg); }
.hdr-kv-val.ok { color: var(--bh-accent-fg); }

.hero-layout {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: stretch;
  gap: 0;
  background: var(--bh-surface-0);
  position: relative;
  overflow: hidden;
}
.shelf-rail-btn {
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  z-index: 6;
  width: 24px;
  height: auto;
  padding: 12px 0;
  appearance: none;
  background: var(--bh-surface-2);
  border: 1px solid var(--bh-border-strong);
  border-left: none;
  border-radius: 0 8px 8px 0;
  color: var(--bh-text-subtle);
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 1px 0 4px rgba(0, 0, 0, 0.06);
  transition: left 0.34s cubic-bezier(0.22, 1, 0.36, 1), width 0.14s ease, background 0.14s ease, color 0.14s ease;
  will-change: left;
}
.shelf-rail-btn:hover {
  width: 28px;
  background: var(--bh-surface-1);
  color: var(--bh-accent-fg);
}
.shelf-rail-lbl {
  writing-mode: vertical-rl;
  transform: rotate(180deg);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  white-space: nowrap;
  line-height: 1;
}
.hero-layout.shelf-open .shelf-rail-btn {
  left: 390px;
}
.shelf-drawer {
  flex: 0 0 0px;
  width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--bh-surface-1);
  border-right: 0 solid transparent;
  transition: flex-basis 0.34s cubic-bezier(0.22, 1, 0.36, 1), width 0.34s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.25s ease;
  will-change: flex-basis, width;
  pointer-events: none;
}
.hero-layout.shelf-open .shelf-drawer {
  flex: 0 0 390px;
  width: 390px;
  max-width: 46%;
  border-right: 1px solid var(--bh-border);
  pointer-events: auto;
}
${SHARED_SPOOL_SHELF_CSS}

.x2d-stage-col {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 12px;
  position: relative;
  overflow: hidden;
}
.x2d-svg-wrap {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 0;
}
svg.x2d-hero-svg {
  display: block;
  width: auto;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  transform-origin: 50% 50%;
  transform: scale(1);
  transition: transform 0.34s cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}
:host([data-side-by-side]) ha-card {
  width: calc(100% - 12px) !important;
  max-width: calc(100% - 12px) !important;
  margin: 6px 6px 12px !important;
}
:host([data-hub-shelf="shared"]) .shelf-rail-btn,
:host([data-hub-shelf="shared"]) .shelf-drawer,
:host([data-hub-shelf="shared"]) #btn-toggle-shelf { display: none !important; }
.hero-layout.shared-shelf-open #x2d-img-closed { opacity: 0; }
.hero-layout.shared-shelf-open #x2d-img-open { opacity: 1; }
.hero-layout.shared-shelf-open .hw-inline { visibility: visible; opacity: 1; }
.hero-layout.shared-shelf-open #x2d-lid-chips { opacity: 0; pointer-events: none; }
.hero-layout.shared-shelf-open .bay-drop-zone .bay-open-only { opacity: 1; }
.hero-layout.shared-shelf-open svg.x2d-hero-svg,
.hero-layout.shelf-open svg.x2d-hero-svg {
  transform: scale(1);
}
#x2d-img-closed, #x2d-img-open {
  transition: opacity 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}
#x2d-img-closed { opacity: 1; }
#x2d-img-open { opacity: 0; }
.hero-layout.shelf-open #x2d-img-closed { opacity: 0; }
.hero-layout.shelf-open #x2d-img-open { opacity: 1; }

/* Animated X2D printhead sweep & live Z-progress chamber composite */
@keyframes x2d-head-sweep {
  0%   { transform: translateX(-104px); }
  20%  { transform: translateX(86px); }
  38%  { transform: translateX(-42px); }
  55%  { transform: translateX(64px); }
  76%  { transform: translateX(-86px); }
  90%  { transform: translateX(-18px); }
  100% { transform: translateX(-104px); }
}
.x2d-head-runner {
  animation: x2d-head-sweep 8s ease-in-out infinite;
  will-change: transform;
}
.x2d-head-runner.paused {
  animation-play-state: paused;
}
@media (prefers-reduced-motion: reduce) {
  .x2d-head-runner { animation: none; transform: translateX(0); }
}
.hero-layout.shelf-open .hw-inline { visibility: visible; opacity: 1; }
#x2d-lid-chips {
  opacity: 0;
  visibility: hidden;
  display: none;
  transition: opacity 0.24s ease 0.06s;
}
.hero-layout.shelf-open #x2d-lid-chips {
  opacity: 1;
  visibility: visible;
  display: block;
}

/* Sleek non-container X2D vs Spoolman indicator above each slot */
.hw-inline {
  visibility: hidden;
  opacity: 0;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-family: system-ui, -apple-system, sans-serif;
  color: #F8FAFC;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.9), 0 0 10px rgba(0, 0, 0, 0.65);
  white-space: nowrap;
  overflow: hidden;
}
.hw-inline-dot {
  width: 13px;
  height: 13px;
  border-radius: 3px;
  flex-shrink: 0;
  border: 1.5px solid rgba(255, 255, 255, 0.7);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.7);
}
.hw-inline-dot.empty { background: transparent; border-style: dashed; }
.hw-inline-lbl {
  font-size: 16px;
  font-weight: 800;
  letter-spacing: 0.02em;
}
.hw-inline-mark {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.85));
}
.hw-inline-mark.match { color: #36E875; }
.hw-inline-mark.conflict { color: #FBBF24; }

.chamber-hit { cursor: pointer; }
.chamber-hit .chamber-outline {
  fill: transparent;
  stroke: rgba(56, 189, 248, 0);
  stroke-width: 3;
  transition: stroke 0.16s ease, fill 0.16s ease;
}
.chamber-hit .chamber-pill {
  opacity: 0.8;
  transition: opacity 0.16s ease;
}
@media (hover: hover) {
  .chamber-hit:hover .chamber-outline {
    fill: rgba(56, 189, 248, 0.06);
    stroke: rgba(56, 189, 248, 0.78);
  }
  .chamber-hit:hover .chamber-pill { opacity: 1; }
}

.screen-hit { cursor: pointer; }
.screen-hit .screen-border {
  fill: rgba(9, 13, 20, 0.76);
  stroke: rgba(148, 163, 184, 0.48);
  stroke-width: 2;
  transition: stroke 0.15s ease;
}
@media (hover: hover) {
  .screen-hit:hover .screen-border {
    stroke: rgba(56, 189, 248, 0.94);
    stroke-width: 3;
  }
}

.lid-hit { cursor: pointer; }
.lid-hit .lid-hover-rect {
  fill: transparent;
  stroke: transparent;
  stroke-width: 2.5;
  stroke-dasharray: 10 6;
  transition: stroke 0.15s ease, fill 0.15s ease;
}
@media (hover: hover) {
  .lid-hit:hover .lid-hover-rect {
    stroke: rgba(255, 255, 255, 0.45);
    fill: rgba(255, 255, 255, 0.04);
  }
}

.bay-drop-zone { cursor: pointer; }
.bay-drop-zone rect.drop-outline {
  transition: stroke-opacity 0.28s cubic-bezier(0.22, 1, 0.36, 1), fill-opacity 0.28s cubic-bezier(0.22, 1, 0.36, 1), stroke 0.2s ease, fill 0.28s ease;
}
.bay-drop-zone .bay-open-only {
  opacity: 0;
  transition: opacity 0.24s ease 0.04s;
}
.hero-layout.shelf-open .bay-drop-zone .bay-open-only {
  opacity: 1;
}
.bay-drop-zone.drop-over rect.drop-outline {
  stroke: #00E055 !important;
  stroke-width: 5 !important;
  fill: rgba(0, 224, 85, 0.18) !important;
  stroke-opacity: 1 !important;
}
.open-unassign-btn rect {
  fill: var(--bh-surface-1);
  stroke: var(--bh-border-strong);
  stroke-width: 1.5;
}
.open-unassign-btn text { fill: var(--bh-text-muted); }
@media (hover: hover) {
  .open-unassign-btn:hover rect { fill: var(--bh-err-bg); stroke: var(--bh-err-bd); }
  .open-unassign-btn:hover text { fill: var(--bh-err-fg); }
}

.ams-foot-strip {
  flex-shrink: 0;
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  padding: 6px 12px; background: var(--bh-surface-2); border-top: 1px solid var(--bh-border);
  font-size: var(--bh-fs-xs); color: var(--bh-text-muted); min-height: 32px; box-sizing: border-box;
}
.ams-foot-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ams-foot-total { white-space: nowrap; font-variant-numeric: tabular-nums; }
.ams-foot-hint { color: var(--bh-text-subtle); }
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

@media (max-width: 920px) {
  ha-card {
    height: calc(100dvh - 120px - env(safe-area-inset-bottom, 0px));
    max-height: calc(100dvh - 120px - env(safe-area-inset-bottom, 0px));
    min-height: 0;
    overflow: hidden;
    overscroll-behavior: auto;
    touch-action: manipulation;
  }
  ha-card.shelf-open-card {
    height: auto;
    max-height: none;
    overflow: visible;
  }
  .hero-layout { flex-direction: column-reverse; overflow: hidden; }
  .hero-layout.shelf-open { overflow: visible; }
  .hero-layout.shelf-open .shelf-drawer {
    flex: 0 0 auto;
    width: 100%;
    max-width: 100%;
    border-right: none;
    border-top: 1px solid var(--bh-border);
  }
  .shelf-rail-btn { display: none; }
  .shelf-inner { width: 100%; transform: none; opacity: 1; }
  .shelf-scroll { max-height: 360px; touch-action: pan-y; -webkit-overflow-scrolling: touch; }
  .x2d-svg-wrap { touch-action: pan-y; }
  ha-card.shelf-open-card { touch-action: pan-y; }
  .hero-layout.shelf-open .x2d-svg-wrap { touch-action: pan-y; }
  svg.x2d-hero-svg {
    width: 100%;
    height: 100%;
    max-width: 100%;
    max-height: 100%;
    transform-origin: 50% 50%;
    transform: scale(1);
  }
  .hero-layout.shelf-open svg.x2d-hero-svg {
    height: auto;
    max-height: 62dvh;
    transform: scale(1);
  }
}
@media (max-width: 680px) {
  .hdr { padding: 5px 10px; gap: 6px; flex-wrap: nowrap; min-height: 36px; }
  .hdr-title { font-size: 13px; white-space: nowrap; min-width: 0; }
  .hdr-stats-inline { gap: 6px; flex-wrap: nowrap; flex-shrink: 0; }
  .x2d-stage-col { padding: 4px 4px; }
  .shelf-rack { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .spool-roll-name { font-size: 10px;
line-height: 1.18; }
  .ams-foot-strip { padding: 5px 10px; flex-wrap: nowrap; gap: 6px; min-height: 30px; }
  .ams-foot-hint { display: none; }
  .ams-foot-actions { flex-wrap: nowrap; gap: 5px; }
}
`;

const SLOT_SHORT_LABELS = {
  tray_1: "T1",
  tray_2: "T2",
  tray_3: "T3",
  tray_4: "T4",
  external_2: "EXT",
};

const SLOT_FULL_LABELS = {
  tray_1: "Tray 1",
  tray_2: "Tray 2",
  tray_3: "Tray 3",
  tray_4: "Tray 4",
  external_2: "Right Aux",
};

function fmtDateTime(isoOrMs, compact = false) {
  if (!isoOrMs) return "Never";
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms) || ms <= 0) return "Never";
  try {
    const d = new Date(ms);
    if (compact) {
      return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    }
    return d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  } catch (_) {
    return "";
  }
}

export class BambuAmsGraphicCard extends BambuBaseCard {
  constructor() {
    super();
    this.shadowRoot.addEventListener("click", (ev) => {
      const b = ev.target?.closest?.(".nav-ha-tab");
      if (b?.dataset?.tab) navigateHaTab(b.dataset.tab);
    });
    this._hass = null;
    this._selectedSlot = null;
    this._shelfOpen = false;
    this._overrideSpoolId = null;
    this._invSpools = [];
    this._invTrays = {};
    this._invLoadedAt = 0;
    this._invFailCount = 0;
    this._invRetryTimer = null;
    this._invLoading = false;
    this._invError = "";
    this._lastSensorTraySig = "";
    this._sensorTrayChangedAt = 0;
    this._shelfState = defaultShelfState();
    this._lastShelfSig = "";
    this._lastPrints = { bySpool: new Map(), byFilId: new Map(), byName: new Map() };
    this._draggingSpoolId = null;
    this._armedSpoolId = null;
    this._busy = false;
    this._progressToast = null;
    this._lastSig = "";
    this._lastHwTraySig = "";
    this._preloadedInv = false;
    this._shelfScrollTop = 0;
    this._shelfAnim = "";
  }

  get _lidOpen() { return Boolean(this._shelfOpen || this._sharedShelfOpen); }

  setConfig(config) {
    this._config = config || {};
    getTagPresets(this._config);
    this._prefix = this._config.printer_prefix || PREFIX_DEFAULT;
  }

  getCardSize() { return 10; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }

  connectedCallback() {
    const syncNow = () => {
      if (!this._hass) return;
      triggerSpoolmanRefresh(this._hass, false);
      if (this._invError) this._ensureInventory(true, { silent: true });
    };
    this.listen(document, "visibilitychange", () => { if (!document.hidden) syncNow(); });
    this.listen(window, "focus", syncNow);
    this.listen(window, "location-changed", syncNow);
    this.listen(window, "keydown", (ev) => {
      if (ev.key === "Escape" && this._armedSpoolId != null) {
        this._armedSpoolId = null;
        this._lastSig = "";
        this._render();
      }
    });
    syncNow();
    if (this._hass && !this._preloadedInv) {
      this._preloadedInv = true;
      this._ensureInventory(false);
    }
  }

  disconnectedCallback() {
    if (this._invRetryTimer) {
      clearTimeout(this._invRetryTimer);
      this._invRetryTimer = null;
    }
    super.disconnectedCallback();
  }

  set hass(hass) {
    this._hass = hass;
    updateCameraModal(hass);
    updateScreenModal(hass);
    updatePrintModal(hass);
    if (!this._preloadedInv && hass) {
      this._preloadedInv = true;
      this._ensureInventory(false);
    }
    this._render();
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), hass);
  }

  _clearProgressToast() {
    if (this._progressToast) {
      try { this._progressToast.dismiss(); } catch (_) {}
      this._progressToast = null;
    }
  }

  _setToast(kind, msg, ttlMs = 4000) {
    this._clearProgressToast();
    if (!msg) return null;
    const type = kind === "ok" ? "success" : (kind === "err" ? "err" : (kind === "warn" ? "warn" : "info"));
    const handle = showToast(msg, { type, duration: ttlMs });
    if (ttlMs === 0) this._progressToast = handle;
    return handle;
  }

  _syncFromSharedStore() {
    const st = getInventoryStore();
    if (Array.isArray(st?.spools) && st.spools.length > 0) {
      this._invSpools = st.spools;
      if (st.trays && typeof st.trays === "object") this._invTrays = st.trays;
      this._invLoadedAt = Number(st.loadedAt) || Date.now();
    }
  }

  _indexLastPrints(tlData) {
    this._lastPrints = indexLastPrints(tlData);
  }

  _getLastPrintForSpool(s) {
    return getLastPrintForSpool(s, this._lastPrints);
  }

  async _ensureInventory(force = false, { silent = false } = {}) {
    if (this._invLoading) {
      if (force) {
        this._invPendingForce = true;
        this._invPendingSilent = this._invPendingSilent !== false && silent;
      }
      return;
    }
    if (!force && this._invSpools.length > 0) return;
    if (this._invRetryTimer) {
      clearTimeout(this._invRetryTimer);
      this._invRetryTimer = null;
    }
    const isSilent = silent || this._invSpools.length > 0;
    this._invLoading = true;
    this._invError = "";
    if (!isSilent && !this._shelfAnimTimer) {
      this._lastSig = "";
      this._render();
    }
    try {
      const store = await refreshInventoryStore(this._hass, { force: true });
      if (store?.error) throw new Error(store.error);
      this._invSpools = Array.isArray(store?.spools) ? store.spools : [];
      this._invTrays = store?.trays && typeof store.trays === "object" ? store.trays : {};
      this._invLoadedAt = Number(store?.loadedAt) || Date.now();
      this._invFailCount = 0;
      if (store?.lastPrints) this._lastPrints = store.lastPrints;
    } catch (err) {
      this._invError = err?.message || "Failed loading Spoolman shelf";
      this._invFailCount += 1;
      const delay = inventoryBackoffMs(this._invFailCount);
      if (this._invRetryTimer) clearTimeout(this._invRetryTimer);
      this._invRetryTimer = setTimeout(() => {
        this._invRetryTimer = null;
        if (this._hass && this._invError) this._ensureInventory(true, { silent: true });
      }, delay);
    } finally {
      this._invLoading = false;
      const queuedForce = Boolean(this._invPendingForce);
      const queuedSilent = this._invPendingSilent !== false;
      this._invPendingForce = false;
      this._invPendingSilent = true;
      // Never interrupt an active 360ms drawer/lid CSS transition; the timer callback renders once settled
      if (!this._shelfAnimTimer) {
        this._lastSig = "";
        this._render();
      }
      if (queuedForce && this._hass) {
        this._ensureInventory(true, { silent: queuedSilent });
      }
    }
  }

  _hideTooltip() {
    hideSpoolTooltip(this.shadowRoot);
  }

  _showTooltipHtml(ev, html) {
    showSpoolTooltipHtml(this.shadowRoot, ev, html);
  }

  _isTouchDevice() {
    return typeof window !== "undefined" && (window.matchMedia?.("(pointer: coarse)")?.matches || "ontouchstart" in window);
  }

  _buildSpoolDetailHtml(spool) {
    return buildSpoolDetailHtml(spool, this._lastPrints, this._hass);
  }

  _openSpoolHistoryModal(filterSpool = null) {
    return openX2dSpoolHistoryModal(this._hass, filterSpool, () => {
      this._syncFromSharedStore();
      this._lastSig = "";
      this._lastShelfSig = "";
      this._render();
      this._ensureInventory(true, { silent: true });
    });
  }

  _openSpoolEditModal(spool) {
    return openX2dSpoolEditModal(spool, this._hass, () => {
      this._syncFromSharedStore();
      this._lastSig = "";
      this._lastShelfSig = "";
      this._render();
      this._ensureInventory(true, { silent: true });
    });
  }

  _openSpoolSheet(spool) {
    return openX2dSpoolSheet(spool, this._hass, this._lastPrints, {
      onAssignX2d: (sid, slotKey, allowEmpty) => {
        if (allowEmpty) this._overrideSpoolId = sid;
        this._handleAssign(sid, slotKey);
      },
      onUnassignX2d: (sid, slotKey) => this._handleUnassign(sid, slotKey),
      onAssignEnder: async (sid, allowEmpty) => {
        try {
          await assignEnderSpoolWithMove(this._hass, sid, DEFAULT_MOONRAKER_URL, { allowEmpty: Boolean(allowEmpty), label: spool?.label || "" });
          this._ensureInventory(true, { silent: true });
        } catch (err) {
          this._setToast("err", err?.message || "Failed updating Ender S1+ spool", 5000);
        }
      },
      onSaved: () => {
        this._syncFromSharedStore();
        this._lastSig = "";
        this._lastShelfSig = "";
        this._render();
        this._ensureInventory(true, { silent: true });
      },
    });
  }

  _showTooltip(ev, spool) {
    if (!spool || this._isTouchDevice()) return;
    this._showTooltipHtml(ev, this._buildSpoolDetailHtml(spool));
  }

  _showBayTooltip(ev, bay) {
    if (!bay) return;
    const invSpool = bay.spoolId
      ? this._invSpools.find((s) => Number(s.id) === Number(bay.spoolId))
      : this._invSpools.find((s) => s.tray_key === bay.key);
    if (invSpool) {
      let html = this._buildSpoolDetailHtml(invSpool);
      if (bay.syncConflict) {
        html += `<div class="stt-sep"></div><div class="stt-note" style="color:var(--bh-warn-fg);font-style:normal;font-weight:700;">${mdiIcon("mdi:alert-outline", 12)} ${escHtml(bay.syncConflict)}</div>`;
      } else if (bay.syncStale) {
        html += `<div class="stt-sep"></div><div class="stt-note" style="color:var(--bh-text-subtle);font-style:normal;">${escHtml(bay.syncStale)}</div>`;
      }
      this._showTooltipHtml(ev, html);
      return;
    }
    const swatchBg = bay.colors && bay.colors.length > 1
      ? `linear-gradient(135deg, ${bay.colors.join(", ")})`
      : (bay.primaryCol || "#3B82F6");
    this._showTooltipHtml(ev, `
      <div class="stt-hdr">
        <span class="spool-swatch" style="background:${bay.empty ? "var(--bh-surface-2)" : swatchBg};margin-top:2px;"></span>
        <div style="min-width:0;flex:1;">
          <div style="word-break:break-word;line-height:1.25;">${escHtml(bay.empty ? `${bay.title} — Empty` : bay.label)}</div>
          <div style="font-size:10.5px;font-weight:600;color:var(--bh-text-subtle);margin-top:2px;">
            ${escHtml(bay.title)}${bay.mat && bay.mat !== "—" ? ` · ${escHtml(bay.mat)}` : ""} · Click to open Spool Shelf
          </div>
        </div>
      </div>
      <div class="stt-row"><span class="stt-lbl">Remaining</span><span class="stt-val">${bay.pct !== null ? `${bay.pct}%${bay.remG !== null ? ` (${bay.remG}g)` : ""}` : (bay.empty ? "Empty" : "—")}</span></div>
      <div class="stt-row"><span class="stt-lbl">X2D Hardware</span><span class="stt-val">${bay.syncStale ? "Unavailable / Offline" : (bay.hwEmpty ? "Empty" : escHtml(`${bay.hwMat || "Loaded"}${bay.hwColor ? ` (${bay.hwColor})` : ""}`))}</span></div>
      ${bay.syncConflict ? `<div class="stt-note" style="color:var(--bh-warn-fg);font-style:normal;font-weight:700;">${mdiIcon("mdi:alert-outline", 12)} ${escHtml(bay.syncConflict)}</div>` : ""}
      ${bay.syncStale ? `<div class="stt-note" style="color:var(--bh-text-subtle);font-style:normal;">${escHtml(bay.syncStale)}</div>` : ""}
    `);
  }

  _showScreenTooltip(ev, ps) {
    const fT = (v) => (Number.isFinite(v) ? `${Math.round(v)}${TEMP_UNIT}` : "—");
    const remEta = ps.live && ps.live.rem_ms > 0 ? fmtFinishEta(ps.live.eta_ms) : "";
    const remLabel = ps.live && ps.live.rem_ms > 0 ? `${fmtDurMs(ps.live.rem_ms)}${remEta ? ` (est. ${remEta})` : ""}` : "—";
    this._showTooltipHtml(ev, `
      <div class="stt-hdr">
        <div style="min-width:0;flex:1;">
          <div>Bambu Lab X2D Touchscreen</div>
          <div style="font-size:10.5px;font-weight:600;color:var(--bh-text-subtle);margin-top:2px;">
            ${ps.live ? `${escHtml(ps.live.status)} · ${ps.live.progress}%` : (ps.snap?.kind === "offline" ? "OFFLINE" : (ps.snap?.kind === "failed" ? "FAILED" : (ps.snap?.kind === "finished" ? "DONE · REMOVE PART" : "IDLE · STANDBY")))} · Click for thermals &amp; nozzles
          </div>
        </div>
      </div>
      ${ps.live ? `
        <div class="stt-row"><span class="stt-lbl">Job</span><span class="stt-val">${escHtml(ps.live.name)}</span></div>
        <div class="stt-row"><span class="stt-lbl">Layer / ETA</span><span class="stt-val">${ps.live.totLayer > 0 ? `${ps.live.curLayer}/${ps.live.totLayer}` : escHtml(ps.live.stage)} · ${escHtml(remLabel)}</span></div>
        <div class="stt-sep"></div>
      ` : ""}
      <div class="stt-row"><span class="stt-lbl">Nozzles (L / R)</span><span class="stt-val">${fT(ps.lTemp)} / ${fT(ps.rTemp)}</span></div>
      <div class="stt-row"><span class="stt-lbl">Bed / Chamber</span><span class="stt-val">${fT(ps.bTemp)} / ${fT(ps.cTemp)}</span></div>
      <div class="stt-sep"></div>
      <div class="stt-row"><span class="stt-lbl">Light / Camera</span><span class="stt-val ${ps.camOn ? "ok" : ""}">${ps.lightOn ? "Light ON" : "Light OFF"} · ${ps.camOn ? "Cam ON" : "Cam OFF"}</span></div>
      <div class="stt-row"><span class="stt-lbl">Door / Active</span><span class="stt-val ${ps.doorState === "open" ? "warn" : (ps.doorState === "closed" ? "ok" : "")}">${ps.doorState === "open" ? "Open" : (ps.doorState === "closed" ? "Closed" : "—")} · ${escHtml(ps.actNoz)}</span></div>
      <div class="stt-row"><span class="stt-lbl">Build Plate</span><span class="stt-val">${escHtml(ps.bedType)}</span></div>
      <div class="stt-row"><span class="stt-lbl">Airduct</span><span class="stt-val">${escHtml(ps.airduct)}</span></div>
    `);
  }

  _moveTooltip(ev) {
    moveSpoolTooltip(this.shadowRoot, ev);
  }

  _stopDemo() {
    if (this._demoTimer) { clearInterval(this._demoTimer); this._demoTimer = null; }
    this._demoPrint = null;
    this._lastSig = "";
    if (this._hass) this._render();
  }

  _startDemoPlayback(totalLayers) {
    if (!this._demoPrint) return;
    if (this._demoTimer) { clearInterval(this._demoTimer); this._demoTimer = null; }
    const tot = Math.max(1, Number(totalLayers) || 100);
    // ~10s smooth replay regardless of layer count (~60 steps @ 160ms)
    const step = Math.max(1, Math.ceil(tot / 60));
    this._demoPrint = { ...this._demoPrint, phase: "playing", totalLayers: tot, layer: 1, progress: 1 };
    this._lastSig = "";
    if (this._hass) this._render();
    this._demoTimer = setInterval(() => {
      if (!this._demoPrint || this._demoPrint.phase !== "playing") {
        clearInterval(this._demoTimer);
        this._demoTimer = null;
        return;
      }
      const nextL = this._demoPrint.layer + step;
      if (nextL >= tot) {
        this._demoPrint = { ...this._demoPrint, phase: "finished", layer: tot, progress: 100 };
        clearInterval(this._demoTimer);
        this._demoTimer = null;
      } else {
        this._demoPrint = { ...this._demoPrint, layer: nextL, progress: Math.round((nextL / tot) * 100) };
      }
      this._lastSig = "";
      if (this._hass) this._render();
    }, 160);
  }

  setSharedShelfOpen(open) {
    const next = Boolean(open);
    if (next === Boolean(this._sharedShelfOpen)) return;
    this._sharedShelfOpen = next;
    this._draggingSpoolId = null;
    this._hideTooltip();
    if (!next) {
      this._armedSpoolId = null;
      this._selectedSlot = null;
    }
    const openNow = this._lidOpen;
    const svgEl = this.shadowRoot?.querySelector("svg.x2d-hero-svg");
    if (svgEl) svgEl.setAttribute("viewBox", openNow ? "190 6 835 1364" : "206 238 802 1132");
    const layout = this.shadowRoot?.querySelector(".hero-layout");
    if (layout) layout.classList.toggle("shared-shelf-open", next);
    this.shadowRoot?.querySelectorAll(".bay-drop-zone rect.drop-outline").forEach((r) => {
      r.setAttribute("fill-opacity", openNow ? "1" : "0");
      r.setAttribute("stroke-opacity", openNow ? "1" : "0");
    });
    if (next) this._ensureInventory(true, { silent: true });
    if (this._shelfAnimTimer) clearTimeout(this._shelfAnimTimer);
    this._shelfAnimTimer = setTimeout(() => {
      this._shelfAnimTimer = null;
      this._lastSig = "";
      this._render();
    }, 360);
  }

  _toggleShelf(forceState = null) {
    if (this.getAttribute("data-hub-shelf") === "shared") {
      this.dispatchEvent(new CustomEvent("bambu-toggle-shared-shelf", {
        bubbles: true,
        composed: true,
        detail: { force: forceState },
      }));
      return;
    }
    const next = forceState === null ? !this._shelfOpen : Boolean(forceState);
    if (next === this._shelfOpen) return;
    this._shelfOpen = next;
    this._draggingSpoolId = null;
    this._hideTooltip();
    if (!next) {
      this._armedSpoolId = null;
      this._selectedSlot = null;
    }

    const cardEl = this.shadowRoot?.querySelector("ha-card");
    if (cardEl) cardEl.classList.toggle("shelf-open-card", next);
    const svgEl = this.shadowRoot?.querySelector("svg.x2d-hero-svg");
    if (svgEl) svgEl.setAttribute("viewBox", next ? "190 6 835 1364" : "206 238 802 1132");
    const layout = this.shadowRoot?.querySelector(".hero-layout");
    if (layout) {
      // Animate directly on the live DOM so spools visibly glide in/out and the printer shifts smoothly
      layout.classList.toggle("shelf-open", next);
      const rail = this.shadowRoot.getElementById("btn-shelf-rail");
      if (rail) {
        rail.setAttribute("aria-label", next ? "Close Spool Shelf" : "Open Spool Shelf");
        rail.innerHTML = `<span class="shelf-rail-lbl">${next ? "Close Spool Shelf" : "Open Spool Shelf"}</span>`;
      }
      const hdrBtn = this.shadowRoot.getElementById("btn-toggle-shelf");
      if (hdrBtn) {
        hdrBtn.classList.toggle("accent", next);
        const span = hdrBtn.querySelector("span");
        if (span) span.textContent = next ? "Close Shelf" : "Spool Shelf";
      }
      this.shadowRoot.querySelectorAll(".bay-drop-zone rect.drop-outline").forEach((r) => {
        r.setAttribute("fill-opacity", next ? "1" : "0");
        r.setAttribute("stroke-opacity", next ? "1" : "0");
      });
      // Refresh background inventory silently without interrupting the 360ms slide/fade transition
      if (next) this._ensureInventory(true, { silent: true });
      if (this._shelfAnimTimer) clearTimeout(this._shelfAnimTimer);
      this._shelfAnimTimer = setTimeout(() => {
        this._shelfAnimTimer = null;
        this._lastSig = "";
        this._render();
      }, 360);
      return;
    }

    this._lastSig = "";
    this._render();
    if (next) this._ensureInventory(true);
  }

  _isEmptySpool(s) {
    return Boolean(s && (s.archived || (Number(s.remaining_g) || 0) <= 0));
  }

  _canLoadSpool(s) {
    return Boolean(s) && (!this._isEmptySpool(s) || this._overrideSpoolId === s.id);
  }

  _isPrintActive() {
    const prefix = this._config?.entity_prefix || PREFIX_DEFAULT;
    const pStat = String(this._hass?.states?.[`sensor.${prefix}_print_status`]?.state || "").toLowerCase();
    // Allow spool swaps while paused (e.g. mid-print filament runout); block while actively running/preparing
    return ["running", "prepare", "slicing", "init"].includes(pStat);
  }

  async _handleAssign(spoolId, slotKey) {
    if (this._isPrintActive()) {
      this._armedSpoolId = null;
      this._setToast("err", "Tray swaps are blocked while a print is active", 4000);
      this._lastSig = "";
      this._render();
      return;
    }
    const sid = Number(spoolId);
    if (!Number.isFinite(sid) || sid <= 0 || !slotKey || this._busy) return;
    const sp = this._invSpools.find((x) => x.id === sid);
    const slotLabel = SLOT_FULL_LABELS[slotKey] || slotKey;
    const forceEmpty = this._isEmptySpool(sp);
    if (forceEmpty && this._overrideSpoolId !== sid) {
      this._armedSpoolId = null;
      this._setToast("err", `Spool #${sid} is empty - open its details (i) to override`, 4000);
      return;
    }
    if (sp && sp.tray_key === slotKey) {
      this._armedSpoolId = null;
      this._setToast("info", `${sp.label} is already in ${slotLabel}`, 2500);
      return;
    }
    this._busy = true;
    this._hideTooltip();
    this._setToast("info", `Loading ${sp?.label || `Spool #${sid}`} → ${slotLabel}...`, 0);
    try {
      const res = await assignX2dSpoolWithMove(this._hass, sid, slotKey, { allowEmpty: forceEmpty, label: sp?.label || "" });
      if (!res) {
        this._clearProgressToast();
        this._armedSpoolId = null;
        return;
      }
      this._overrideSpoolId = null;
      this._invSpools = Array.isArray(res?.spools) ? res.spools : this._invSpools;
      this._invTrays = res?.trays && typeof res.trays === "object" ? res.trays : this._invTrays;
      this._invLoadedAt = Date.now();
      this._invError = "";
      this._invFailCount = 0;
      updateRichSpoolCache(this._invSpools, this._invTrays);
      this._armedSpoolId = null;
      this._selectedSlot = null;
      triggerSpoolmanRefresh(this._hass, true);
      this._setToast("ok", `Loaded ${sp?.label || `Spool #${sid}`} → ${slotLabel}`);
    } catch (err) {
      this._setToast("err", err?.message || "Failed to assign spool", 6000);
    } finally {
      this._clearProgressToast();
      this._busy = false;
      this._lastSig = "";
      this._render();
    }
  }

  async _handleUnassign(spoolId, slotKey) {
    if (this._isPrintActive()) {
      this._setToast("err", "Tray swaps are blocked while a print is active", 4000);
      return;
    }
    const sid = Number(spoolId);
    if (!Number.isFinite(sid) || sid <= 0 || this._busy) return;
    const sp = this._invSpools.find((x) => x.id === sid);
    const slotLabel = SLOT_FULL_LABELS[slotKey] || slotKey || "tray";
    this._busy = true;
    this._hideTooltip();
    this._setToast("info", `Unassigning ${sp?.label || `Spool #${sid}`} from ${slotLabel}...`, 0);
    try {
      const res = await unassignSpoolFromSlot(this._hass, sid);
      this._invSpools = Array.isArray(res?.spools) ? res.spools : this._invSpools;
      this._invTrays = res?.trays && typeof res.trays === "object" ? res.trays : this._invTrays;
      this._invLoadedAt = Date.now();
      this._invError = "";
      this._invFailCount = 0;
      updateRichSpoolCache(this._invSpools, this._invTrays);
      triggerSpoolmanRefresh(this._hass, true);
      this._setToast("ok", `Cleared ${slotLabel}`);
    } catch (err) {
      this._setToast("err", err?.message || "Failed to unassign spool", 6000);
    } finally {
      this._clearProgressToast();
      this._busy = false;
      this._lastSig = "";
      this._render();
    }
  }

  _buildSlotMap() {
    const spEntity = this._hass.states["sensor.spoolman_inventory_stats"];
    const rawTraySlots = spEntity?.attributes?.tray_slots;
    const traySlots = Array.isArray(rawTraySlots) ? rawTraySlots : [];
    const slotMap = Object.fromEntries(traySlots.filter((s) => s && s.key).map((s) => [s.key, s]));
    const sensorUpdatedMs = spEntity?.last_updated ? (Date.parse(spEntity.last_updated) || 0) : 0;
    const sensorIsNewer = Boolean(
      this._invLoadedAt > 0 && ((sensorUpdatedMs > this._invLoadedAt) || (this._sensorTrayChangedAt > this._invLoadedAt))
    );
    if (this._invSpools.length > 0 && !sensorIsNewer) {
      for (const skey of ["tray_1", "tray_2", "tray_3", "tray_4", "external_2"]) {
        const match = this._invSpools.find((s) => s.tray_key === skey);
        if (match) {
          slotMap[skey] = {
            key: skey,
            slot: SLOT_FULL_LABELS[skey],
            empty: false,
            spool_id: match.id,
            label: match.label,
            material: match.material,
            remaining_g: match.remaining_g,
            initial_g: match.initial_g,
            pct: match.pct,
            color: match.color,
            colors: match.colors,
            k_value_left: match.k_value_left,
            k_value_right: match.k_value_right,
            flow_rate_right: match.flow_rate_right,
          };
        } else if (this._invTrays[skey] && !this._invTrays[skey].assigned_spool_id) {
          slotMap[skey] = { key: skey, slot: SLOT_FULL_LABELS[skey], empty: true, spool_id: null };
        }
      }
    }
    return slotMap;
  }

  _render() {
    if (!this._hass || this._shelfAnimTimer) return;
    const p = this._prefix;
    const st = (suf) => this._hass.states[`sensor.${p}_${suf}`];
    const hwTraySig = ["ams_1_tray_1", "ams_1_tray_2", "ams_1_tray_3", "ams_1_tray_4", "externalspool2_external_spool"]
      .map((s) => {
        const a = st(s)?.attributes || {};
        return `${Boolean(a.empty)}:${a.color || ""}:${a.type || ""}:${a.remain ?? ""}:${a.tag_uid || ""}`;
      }).join("|");
    // Record the new signature BEFORE triggering the refresh: a synchronous hass update
    // from callService (dev harness, or any future sync dispatch) re-enters _render and
    // must see the already-updated sig, or it recurses until "Maximum call stack size".
    const prevHwTraySig = this._lastHwTraySig;
    this._lastHwTraySig = hwTraySig;
    if (prevHwTraySig && hwTraySig !== prevHwTraySig) {
      triggerSpoolmanRefresh(this._hass, true);
    }
    const spEnt = this._hass.states["sensor.spoolman_inventory_stats"];
    const rawSensorTrays = Array.isArray(spEnt?.attributes?.tray_slots) ? spEnt.attributes.tray_slots : [];
    const sensorTraySig = rawSensorTrays
      .map((s) => `${s?.key || ""}:${s?.spool_id ?? ""}:${Boolean(s?.empty)}:${Math.round(Number(s?.remaining_g) || 0)}:${s?.pct ?? ""}:${s?.color || ""}:${s?.label || ""}`)
      .join("|");
    const prevSensorTraySig = this._lastSensorTraySig;
    this._lastSensorTraySig = sensorTraySig;
    if (prevSensorTraySig && sensorTraySig !== prevSensorTraySig) {
      this._sensorTrayChangedAt = Date.now();
      this._ensureInventory(true, { silent: true });
    }
    const slotMap = this._buildSlotMap();

    const actTrayAttrs = st("active_tray")?.attributes || {};
    const actNoz = st("active_nozzle")?.state || "—";
    const pStat = (st("print_status")?.state || "").toLowerCase();
    const isPrinting = ["running", "prepare", "slicing", "init"].includes(pStat);
    const live = extractLivePrint(this._hass, p);
    const x2dSnap = readX2dSnapshot(this._hass, p);
    const doorOpen = x2dSnap.doorOpen;

    // Track finished print sitting on the build plate until door opens then closes
    const PLATE_STORAGE_NAME = "bh_plate_occupied_v1";
    const DOOR_OPENED_STORAGE_NAME = "bh_plate_door_opened_v1";
    const CLEARED_STORAGE_NAME = "bh_plate_cleared_v1";
    let plateOccupied = false;
    let doorWasOpened = false;
    let plateCleared = false;
    try {
      plateOccupied = localStorage.getItem(PLATE_STORAGE_NAME) === "1";
      doorWasOpened = localStorage.getItem(DOOR_OPENED_STORAGE_NAME) === "1";
      plateCleared = localStorage.getItem(CLEARED_STORAGE_NAME) === "1";
    } catch (_) {}
    if (live) {
      plateOccupied = true;
      doorWasOpened = false;
      plateCleared = false;
    } else if (this._prevPrintStatus && ["running", "pause", "paused", "prepare"].includes(this._prevPrintStatus) && pStat === "finish") {
      plateOccupied = true;
      doorWasOpened = false;
      plateCleared = false;
    } else if (pStat === "finish" && !this._doorCycleInitialized && !plateCleared) {
      // On first load after a finished print (before any door cycle clears it), keep plate occupied
      plateOccupied = true;
    }
    this._doorCycleInitialized = true;
    this._prevPrintStatus = pStat;
    if (plateOccupied && !live) {
      if (doorOpen) {
        doorWasOpened = true;
      } else if (doorWasOpened) {
        // Door was opened after print finished and is now closed -> print has been removed!
        plateOccupied = false;
        doorWasOpened = false;
        plateCleared = true;
      }
    }
    const writeIfChanged = (key, val) => {
      try {
        if (localStorage.getItem(key) !== val) localStorage.setItem(key, val);
      } catch (_) {}
    };
    writeIfChanged(PLATE_STORAGE_NAME, plateOccupied ? "1" : "0");
    writeIfChanged(DOOR_OPENED_STORAGE_NAME, doorWasOpened ? "1" : "0");
    writeIfChanged(CLEARED_STORAGE_NAME, plateCleared ? "1" : "0");
    this._prevDoorOpen = doorOpen;
    // 11E.2: prefer the server-persisted HA helper so a phone opened hours later (or a
    // second browser) sees the same bed state; the localStorage tracker above stays as
    // the fallback for --dev previews against an HA config that predates the helper.
    const bedEnt = this._hass.states[BED_OCCUPIED_ENTITY];
    const bedEntOk = bedEnt && !["unavailable", "unknown", ""].includes(String(bedEnt.state || "").toLowerCase());
    this._bedFromServer = Boolean(bedEntOk);
    this._browserPlateOccupied = plateOccupied;
    this._plateOccupied = bedEntOk ? (bedEnt.state === "on" || Boolean(live)) : plateOccupied;
    try { this._chamber3dBeta = localStorage.getItem("bh_chamber_3d_beta_v1") === "1"; } catch (_) { this._chamber3dBeta = false; }
    try { this._x2dVectorArt = localStorage.getItem("bh_x2d_vector_art_v1") === "1"; } catch (_) { this._x2dVectorArt = false; }
    const LAST_TASK_KEY = "bh_last_task_info_v1";
    const curTaskName = st("task_name")?.state || "";
    const curGcodeFile = st("gcode_filename")?.state || "";
    const curTrayColor = normHex(actTrayAttrs?.color) || "";
    const prevTask = this._lastTaskInfo || (() => {
      try { return JSON.parse(localStorage.getItem(LAST_TASK_KEY) || "null") || null; } catch (_) { return null; }
    })();
    if (live && (curTaskName || curGcodeFile)) {
      const sameTask = prevTask && prevTask.taskName && prevTask.taskName === curTaskName;
      const keptCols = curTrayColor
        ? [curTrayColor]
        : (sameTask && Array.isArray(prevTask.filamentColors) && prevTask.filamentColors.length ? prevTask.filamentColors : []);
      const nextTask = {
        taskName: curTaskName,
        gcodeFile: curGcodeFile,
        filamentColors: keptCols,
      };
      const nextJson = JSON.stringify(nextTask);
      this._lastTaskInfo = nextTask;
      if (this._lastTaskJson !== nextJson) {
        this._lastTaskJson = nextJson;
        writeIfChanged(LAST_TASK_KEY, nextJson);
      }
    } else if (!this._lastTaskInfo) {
      if (prevTask && (prevTask.taskName || prevTask.gcodeFile)) this._lastTaskInfo = prevTask;
      if (!this._lastTaskInfo && (curTaskName || curGcodeFile)) {
        this._lastTaskInfo = {
          taskName: curTaskName,
          gcodeFile: curGcodeFile,
          filamentColors: curTrayColor ? [curTrayColor] : [],
        };
      }
    }

    const printerState = {
      live,
      snap: x2dSnap,
      lightOn: this._hass.states[`light.${p}_chamber_light`]?.state === "on",
      camOn: this._hass.states[`switch.${p}_camera`]?.state === "on",
      doorOpen,
      doorState: x2dSnap.doorState,
      lTemp: parseFloat(st("left_nozzle_temperature")?.state ?? ""),
      rTemp: parseFloat(st("right_nozzle_temperature")?.state ?? ""),
      bTemp: parseFloat(st("bed_temperature")?.state ?? ""),
      cTemp: parseFloat(st("chamber_temperature")?.state ?? ""),
      actNoz,
      bedType: formatBedType(getLiveBedType(this._hass, p)) || "—",
      airduct: st("airduct_mode")?.state || "—",
    };

    let feedingKey = null;
    if (isPrinting) {
      if (actNoz.toLowerCase() === "right") feedingKey = "external_2";
      else if (actTrayAttrs.tray_index !== undefined && Number(actTrayAttrs.ams_index ?? 0) < 16) {
        feedingKey = `tray_${Number(actTrayAttrs.tray_index) + 1}`;
      }
    }

    const bayDefs = [
      { key: "tray_1", title: "Tray 1", eid: `sensor.${p}_ams_1_tray_1`, side: "L" },
      { key: "tray_2", title: "Tray 2", eid: `sensor.${p}_ams_1_tray_2`, side: "L" },
      { key: "tray_3", title: "Tray 3", eid: `sensor.${p}_ams_1_tray_3`, side: "L" },
      { key: "tray_4", title: "Tray 4", eid: `sensor.${p}_ams_1_tray_4`, side: "L" },
      { key: "external_2", title: "Right Aux", eid: `sensor.${p}_externalspool2_external_spool`, side: "R" },
    ];

    const spSensor = this._hass.states["sensor.spoolman_inventory_stats"];
    const spSensorUnavailable = !spSensor || ["unavailable", "unknown"].includes(String(spSensor.state || "").trim().toLowerCase());
    const spInventoryStale = spSensorUnavailable && this._invSpools.length === 0;

    const bays = bayDefs.map((bd) => {
      const hw = this._hass.states[bd.eid];
      const hwStateRaw = String(hw?.state ?? "").trim().toLowerCase();
      const hwUnavailable = !hw || hwStateRaw === "unavailable" || hwStateRaw === "unknown";
      const ha = hw?.attributes || {};
      const sp = slotMap[bd.key];
      const hwEmpty = hwUnavailable ? false : (Boolean(ha.empty) || hwStateRaw === "empty");
      const hwColor = hwUnavailable ? "" : normHex(ha.color);
      const spColor = normHex(sp?.color);

      const hwMat = hwUnavailable ? "" : (ha.type || "").trim().toLowerCase();
      const spMat = (sp?.material || "").trim().toLowerCase();
      const matMismatch = Boolean(!hwUnavailable && hwMat && spMat && hwMat !== spMat && !spMat.includes(hwMat) && !hwMat.includes(spMat));
      const hexDist = (a, b) => {
        const pa = [parseInt(a.slice(1, 3), 16), parseInt(a.slice(3, 5), 16), parseInt(a.slice(5, 7), 16)];
        const pb = [parseInt(b.slice(1, 3), 16), parseInt(b.slice(3, 5), 16), parseInt(b.slice(5, 7), 16)];
        return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
      };
      const spAllCols = sp?.colors?.length ? sp.colors : (spColor ? [spColor] : []);
      // Match check_filament_mismatch.py threshold (> 120 Euclidean RGB distance)
      const colMismatch = Boolean(!hwUnavailable && hwColor && spAllCols.length && spAllCols.every((c) => hexDist(hwColor, c) > 120));
      const syncStale = hwUnavailable
        ? `${bd.title}: Printer tray telemetry is ${hwStateRaw || "unavailable"}`
        : (spInventoryStale ? `${bd.title}: Spoolman inventory is unreachable / stale` : "");
      const useSpoolman = Boolean(!syncStale && sp && !sp.empty && !hwEmpty && !matMismatch && !colMismatch);

      const colors = (sp && !sp.empty && (this._lidOpen || useSpoolman || hwUnavailable))
        ? (sp.colors?.length ? sp.colors : (spColor ? [spColor] : (hwColor ? [hwColor] : [])))
        : (hwColor ? [hwColor] : []);
      const primaryCol = colors[0] || "#3B82F6";

      let syncConflict = "";
      let syncSummary = "";
      if (!syncStale) {
        if (hwEmpty && sp && !sp.empty) {
          syncConflict = `Printer reports Empty · SpoolmanSync has #${sp.spool_id} "${sp.label}" (${sp.pct}%)`;
          syncSummary = `X2D Empty ≠ #${sp.spool_id} ${sp.material || ""}`.trim();
        } else if (!hwEmpty && (!sp || sp.empty)) {
          // Right external spool has no RFID reader when idle/empty; only flag if hw reports loaded
          syncConflict = `Printer has ${ha.type || "spool"} (${hwColor || "no color"}) · Unassigned in SpoolmanSync`;
          syncSummary = `X2D ${ha.type || "Loaded"}${hwColor ? ` ${hwColor}` : ""} · No Spool #`;
        } else if (!hwEmpty && (matMismatch || colMismatch)) {
          syncConflict = `Printer reports ${ha.type || "spool"} (${hwColor || "?"}) · SpoolmanSync has #${sp.spool_id} "${sp.label}" (${sp.material}, ${sp.color}, ${sp.pct}%)`;
          syncSummary = `X2D ${ha.type || "?"}${hwColor ? ` ${hwColor}` : ""} ≠ #${sp.spool_id} ${sp.material || ""}${spColor ? ` ${spColor}` : ""}`;
        }
      }

      let pct = null;
      if (useSpoolman || (this._lidOpen && sp && !sp.empty)) {
        pct = sp.pct;
      } else if (!hwUnavailable && !hwEmpty && typeof ha.remain === "number" && ha.remain >= 0) {
        pct = Math.min(100, Math.max(0, Math.round(ha.remain)));
      }

      const label = (sp && !sp.empty && (this._lidOpen || useSpoolman || hwUnavailable)) ? sp.label : (hwUnavailable ? "Telemetry Stale" : (hwEmpty ? "Empty" : (ha.name || hw?.state || "Loaded")));
      const mat = (sp && !sp.empty && (this._lidOpen || useSpoolman || hwUnavailable)) ? sp.material : (hwEmpty || hwUnavailable ? "—" : (ha.type || "—"));
      const remG = (sp && !sp.empty && (this._lidOpen || useSpoolman || hwUnavailable)) ? sp.remaining_g : null;
      const isFeeding = feedingKey === bd.key;
      return {
        ...bd,
        empty: this._lidOpen ? !(sp && !sp.empty) : (hwUnavailable ? !(sp && !sp.empty) : hwEmpty),
        hwEmpty,
        hwUnavailable,
        hwColor,
        spColor,
        hwMat: hwUnavailable ? "" : (ha.type || "").trim(),
        hwName: hwUnavailable ? "" : (ha.name || "").trim(),
        colors,
        primaryCol,
        pct,
        remG,
        label,
        mat,
        isFeeding,
        syncConflict,
        syncSummary,
        syncStale,
        spoolId: sp?.spool_id || null,
      };
    });

    const structSig = JSON.stringify({
      feedingKey,
      shelfOpen: this._shelfOpen,
      lightOn: printerState.lightOn,
      camOn: printerState.camOn,
      doorOpen: printerState.doorOpen,
      doorState: printerState.doorState,
      x2dKind: x2dSnap.kind,
      liveStruct: live ? [live.name, live.status, live.isPaused] : null,
      invLoading: this._invLoading && this._invSpools.length === 0,
      invErr: this._invError,
      invCount: this._invSpools.length,
      invSig: this._invSpools.map((s) => `${s.id}:${s.tray_key || ""}:${s.remaining_g}`).join(","),
      invMat: this._shelfState.mat,
      invGroup: this._shelfState.group,
      invSort: this._shelfState.sort,
      invShowEmpty: this._shelfState.showEmpty,
      armed: this._armedSpoolId,
      busy: this._busy,
      bays: bays.map((b) => [b.label, b.pct, b.remG, b.primaryCol, b.isFeeding, b.syncConflict, b.syncStale, b.spoolId]),
      sel: this._selectedSlot,
      plate: [this._plateOccupied, this._bedFromServer],
      zGaugeMode: this._zGaugeMode || "mm",
      // Redraw as the print grows: every layer for live 3D, every stage for the Benchy spritesheet
      chamber: [this._chamberGen || 0, this._chamber3dBeta, this._x2dVectorArt, live ? (this._chamber3dBeta ? live.curLayer : Math.floor((live.progress / 100) * 6)) : null],
    });
    const sig = JSON.stringify({
      structSig,
      temps: [printerState.lTemp, printerState.rTemp, printerState.bTemp, printerState.cTemp].map((v) => Number.isFinite(v) ? Math.round(v) : ""),
      live: live ? [live.progress, live.curLayer] : null,
    });
    if (sig === this._lastSig) return;
    this._lastSig = sig;

    const screenMiniEta = live && live.rem_ms > 0 ? fmtFinishEta(live.eta_ms) : "";
    const screenMiniRem = live && live.rem_ms > 0 ? `${fmtDurMs(live.rem_ms)}${screenMiniEta ? ` · ${screenMiniEta}` : ""}` : "";
    const screenMiniStatus = live
      ? `${live.isPaused ? "PAUSED" : "PRINT"} ${live.progress}%`
      : (x2dSnap.kind === "offline"
        ? "OFFLINE"
        : (x2dSnap.kind === "failed"
          ? "FAILED"
          : (x2dSnap.kind === "finished" ? "DONE" : "IDLE")));
    const screenMiniColor = live
      ? (live.isPaused ? "#FBBF24" : "#36E875")
      : (x2dSnap.kind === "offline"
        ? "#64748B"
        : (x2dSnap.kind === "failed"
          ? "#F87171"
          : (x2dSnap.kind === "finished" ? "#36E875" : "#94A3B8")));
    const fTShort = (v) => (Number.isFinite(v) ? `${Math.round(v)}°` : "—");

    const patchScreenText = () => {
      const stTxt = this.shadowRoot?.getElementById("x2d-scr-status");
      const stDot = this.shadowRoot?.getElementById("x2d-scr-dot");
      const stRem = this.shadowRoot?.getElementById("x2d-scr-rem");
      const stT1 = this.shadowRoot?.getElementById("x2d-scr-t1");
      const stT2 = this.shadowRoot?.getElementById("x2d-scr-t2");
      if (stDot) stDot.setAttribute("fill", screenMiniColor);
      if (stTxt) stTxt.textContent = screenMiniStatus;
      if (stRem) {
        stRem.setAttribute("font-size", screenMiniRem ? "12.5" : "13.5");
        stRem.setAttribute("font-weight", screenMiniRem ? "800" : "700");
        stRem.setAttribute("fill", screenMiniRem ? "#36E875" : "#E2E8F0");
        stRem.textContent = screenMiniRem ? screenMiniRem : `L ${fTShort(printerState.lTemp)}  R ${fTShort(printerState.rTemp)}`;
      }
      if (stT1) stT1.textContent = screenMiniRem ? `L ${fTShort(printerState.lTemp)}  R ${fTShort(printerState.rTemp)}` : `Bed ${fTShort(printerState.bTemp)}  Ch ${fTShort(printerState.cTemp)}`;
      if (stT2) stT2.textContent = screenMiniRem ? `Bed ${fTShort(printerState.bTemp)}  Ch ${fTShort(printerState.cTemp)}` : "";
    };

    const shelfSig = JSON.stringify({
      chamberGen: this._chamberGen || 0,
      shelfOpen: this._shelfOpen,
      invLoading: this._invLoading && this._invSpools.length === 0,
      invErr: this._invError,
      invMat: this._shelfState.mat,
      invGroup: this._shelfState.group,
      invSort: this._shelfState.sort,
      invShowEmpty: this._shelfState.showEmpty,
      armed: this._armedSpoolId,
      selected: this._selectedSlot,
      invCount: this._invSpools.length,
      invIds: this._invSpools.map((s) => `${s.id}:${s.remaining_g}:${s.tray_key || ""}:${s.last_used || ""}`),
      bays: bays.map((b) => [b.label, b.pct, b.remG, b.primaryCol, b.isFeeding, b.syncConflict, b.spoolId]),
    });
    const canPatchScreenOnly = Boolean(
      this.shadowRoot?.querySelector("svg.x2d-hero-svg") &&
      ((structSig === this._lastStructSig) || (this._shelfOpen && shelfSig === this._lastShelfSig && this.shadowRoot?.querySelector("[data-sh-grid]")))
    );
    if (canPatchScreenOnly) {
      patchScreenText();
      return;
    }
    this._lastStructSig = structSig;
    this._lastShelfSig = shelfSig;

    const amsBays = bays.slice(0, 4);
    const auxBay = bays[4];

    // Clean spool cylinder rendering (shading ONLY on filament coil + subtle bevel on flanges)
    const bayCenters = [325, 455, 590, 720];
    const renderSpoolCylinder = (b, cx, cy, w, h, gid, hatchId) => {
      if (b.empty) return "";
      const y0 = cy - h / 2;
      const xL = cx - w / 2;
      const fW = Math.max(5, w * 0.085);
      const bodyX = xL + fW;
      const bodyW = w - 2 * fW;
      const pctVal = b.pct !== null ? b.pct : 100;
      const heightFrac = Math.min(0.94, (28 + (pctVal / 100) * 66) / 100);
      const gH = Math.max(24, h * heightFrac);
      const gY = cy - gH / 2;

      let fillAttr = b.primaryCol;
      let gradDef = "";
      if (b.colors.length > 1) {
        const stops = b.colors.map((c, ci) => `<stop offset="${Math.round((ci / (b.colors.length - 1)) * 100)}%" stop-color="${c}"/>`).join("");
        gradDef = `<linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">${stops}</linearGradient>`;
        fillAttr = `url(#${gid})`;
      }
      const pctBadge = b.pct !== null ? `${Math.round(b.pct)}%` : (b.syncConflict ? "SYNC" : "");
      const remBadge = b.remG !== null && Number.isFinite(b.remG) ? `${Math.round(b.remG)}g` : "";
      const hasTwo = Boolean(pctBadge && remBadge);
      const pctChipW = Math.max(54, Math.max(pctBadge.length * 12, remBadge.length * 9) + 16);
      const pctChipH = hasTwo ? 46 : 30;
      return `
        ${gradDef}
        <g style="pointer-events:none;">
          <rect x="${xL.toFixed(1)}" y="${y0.toFixed(1)}" width="${fW.toFixed(1)}" height="${h}" rx="2" fill="url(#x2d-flange-metal)"/>
          <rect x="${(xL + w - fW).toFixed(1)}" y="${y0.toFixed(1)}" width="${fW.toFixed(1)}" height="${h}" rx="2" fill="url(#x2d-flange-metal)"/>
          <rect x="${bodyX.toFixed(1)}" y="${gY.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${gH.toFixed(1)}" fill="${fillAttr}"/>
          <rect x="${bodyX.toFixed(1)}" y="${gY.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${gH.toFixed(1)}" fill="url(#${hatchId})"/>
          <rect x="${bodyX.toFixed(1)}" y="${gY.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${gH.toFixed(1)}" fill="url(#x2d-cyl-shade)"/>
          ${pctBadge ? `
            <rect x="${(cx - pctChipW / 2).toFixed(1)}" y="${(cy - pctChipH / 2).toFixed(1)}" width="${pctChipW}" height="${pctChipH}" rx="6" fill="rgba(0,0,0,0.74)"/>
            <text x="${cx}" y="${hasTwo ? (cy - 9) : cy}" font-size="${hasTwo ? 17 : 18}" font-weight="800" fill="${(b.pct === null || b.pct < 18) ? "#FBBF24" : "#ffffff"}" text-anchor="middle" dominant-baseline="central">${pctBadge}</text>
            ${hasTwo ? `<text x="${cx}" y="${cy + 12}" font-size="13" font-weight="700" fill="#E2E8F0" text-anchor="middle" dominant-baseline="central">${remBadge}</text>` : ""}
          ` : ""}
        </g>
      `;
    };

    const renderHwBadgeFo = (b, tagLbl, x, y, w, h) => {
      const stateCls = b.syncStale ? "stale" : (b.syncConflict ? "conflict" : ((!b.hwEmpty && !b.empty) ? "match" : ""));
      const matTxt = b.syncStale ? "Stale" : (b.hwEmpty ? "Empty" : (b.hwMat || "Loaded"));
      const tip = b.syncStale || b.syncConflict || `${tagLbl} X2D: ${b.hwEmpty ? "Empty" : `${matTxt} ${b.hwName || b.hwColor || ""}`}`;
      const cy = y + h / 2;
      const dotSize = 13;
      const gap = 6;
      const textW = Math.max(26, matTxt.length * 9.8);
      const hasMark = stateCls === "conflict" || stateCls === "match" || stateCls === "stale";
      const markW = hasMark ? 16 : 0;
      const totalW = dotSize + gap + textW + (hasMark ? gap + markW : 0);
      const startX = x + (w - totalW) / 2;
      const dotX = startX;
      const textX = dotX + dotSize + gap;
      const markX = textX + textW + gap;
      const dotFill = (!b.syncStale && !b.hwEmpty && b.hwColor) ? b.hwColor : "none";
      const dotDash = (b.syncStale || b.hwEmpty || !b.hwColor) ? "3 2" : "none";
      const markSvg = stateCls === "match"
        ? `<path d="M${(markX + 2).toFixed(1)} ${(cy + 0.5).toFixed(1)} L${(markX + 6).toFixed(1)} ${(cy + 4.5).toFixed(1)} L${(markX + 13.5).toFixed(1)} ${(cy - 4.5).toFixed(1)}" fill="none" stroke="#36E875" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`
        : (stateCls === "conflict"
          ? `<path d="M${(markX + 3).toFixed(1)} ${(cy - 4.5).toFixed(1)} L${(markX + 12.5).toFixed(1)} ${(cy + 4.5).toFixed(1)} M${(markX + 12.5).toFixed(1)} ${(cy - 4.5).toFixed(1)} L${(markX + 3).toFixed(1)} ${(cy + 4.5).toFixed(1)}" fill="none" stroke="#FBBF24" stroke-width="2.6" stroke-linecap="round"/>`
          : (stateCls === "stale"
            ? `<text x="${(markX + 7.5).toFixed(1)}" y="${cy.toFixed(1)}" font-size="14" font-weight="800" fill="#94A3B8" text-anchor="middle" dominant-baseline="central">?</text>`
            : ""));
      return `
        <g class="hw-inline-svg" style="pointer-events:none;" data-tip="${escHtml(tip)}">
          <rect x="${dotX.toFixed(1)}" y="${(cy - dotSize / 2).toFixed(1)}" width="${dotSize}" height="${dotSize}" rx="3" fill="${dotFill}" stroke="rgba(255,255,255,0.75)" stroke-width="1.5" stroke-dasharray="${dotDash}"/>
          <text x="${textX.toFixed(1)}" y="${cy.toFixed(1)}" font-size="16" font-weight="800" fill="${stateCls === "stale" ? "#CBD5E1" : "#F8FAFC"}" dominant-baseline="central" style="paint-order:stroke fill;stroke:rgba(0,0,0,0.85);stroke-width:3.5px;stroke-linejoin:round;letter-spacing:0.02em;">${escHtml(matTxt)}</text>
          ${markSvg}
        </g>
      `;
    };

    const isArmed = Boolean(this._armedSpoolId);
    const amsBaySvg = amsBays.map((b, idx) => {
      const cx = bayCenters[idx];
      const zx = cx - 56;
      // Full-height AMS bays reaching almost to the very top of the lid (y=264..552)
      const zy = 264;
      const zh = 288;
      const isSel = this._selectedSlot === b.key;
      const outlineStroke = b.syncConflict
        ? "#F59E0B"
        : (b.syncStale ? "#64748B" : (b.isFeeding ? "#00E055" : ((isArmed || isSel) ? "#38BDF8" : "rgba(148,163,184,0.45)")));
      const sidSuffix = b.spoolId ? ` #${b.spoolId}` : "";
      const lbl = b.syncConflict
        ? `! T${idx + 1}${sidSuffix || " · SYNC"}`
        : (b.syncStale ? `? T${idx + 1}${sidSuffix}` : (b.empty ? `T${idx + 1}` : `T${idx + 1} · ${b.mat}${sidSuffix}`));
      const hasSplitDots = Boolean(b.syncConflict && b.hwColor && b.spColor);
      const lw = Math.min(124, Math.max(46, lbl.length * 8.6 + (hasSplitDots ? 34 : 16)));
      const pillX = cx - lw / 2;
      return `
        <g class="bay-drop-zone" data-slot="${b.key}" data-key="${b.key}" style="cursor:pointer;">
          <rect class="drop-outline" x="${zx}" y="${zy}" width="112" height="${zh}" rx="8"
                pointer-events="all"
                fill="${b.empty ? "rgba(12,16,24,0.46)" : "rgba(12,16,24,0.12)"}"
                fill-opacity="${this._lidOpen ? 1 : 0}"
                stroke="${outlineStroke}"
                stroke-width="${b.syncConflict || b.isFeeding || isSel || isArmed ? 3 : 2}"
                stroke-opacity="${(this._lidOpen || b.syncConflict || b.syncStale || b.isFeeding || isSel || isArmed) ? 1 : 0}"
                stroke-dasharray="${b.empty || isArmed || b.syncStale ? "8 5" : "none"}"/>
          ${b.empty
            ? (this._lidOpen
              ? `<text x="${cx}" y="${zy + 128}" font-size="15" font-weight="700" fill="rgba(226,232,240,0.9)" text-anchor="middle" dominant-baseline="central" style="pointer-events:none;">BAY ${idx + 1}</text>
                 <text x="${cx}" y="${zy + 154}" font-size="11.5" font-weight="600" fill="rgba(203,213,225,0.85)" text-anchor="middle" dominant-baseline="central" style="pointer-events:none;">${isArmed ? "Click to Load" : "Drop Roll"}</text>`
              : "")
            : renderSpoolCylinder(b, cx, zy + zh / 2, 96, zh - 16, `x2d-ams-g-${idx}`, "x2d-hatch")}
          <rect x="${pillX.toFixed(1)}" y="556" width="${lw.toFixed(1)}" height="24" rx="5" fill="rgba(10,13,18,0.88)" stroke="${b.syncConflict ? "#F59E0B" : (b.syncStale ? "#64748B" : (b.isFeeding ? "#00E055" : "rgba(255,255,255,0.22)"))}" stroke-width="1.5" stroke-dasharray="${b.syncStale ? "4 3" : "none"}" style="pointer-events:none;"/>
          ${hasSplitDots ? `
            <rect x="${(pillX + 6).toFixed(1)}" y="562.5" width="8" height="11" rx="1.5" fill="${b.hwColor}" stroke="rgba(255,255,255,0.55)" stroke-width="0.8" style="pointer-events:none;"/>
            <rect x="${(pillX + 15).toFixed(1)}" y="562.5" width="8" height="11" rx="1.5" fill="${b.spColor}" stroke="rgba(255,255,255,0.55)" stroke-width="0.8" style="pointer-events:none;"/>
          ` : ""}
          <text x="${(hasSplitDots ? cx + 9 : cx).toFixed(1)}" y="568" font-size="12.2" font-weight="700" fill="${b.syncConflict ? "#FDE68A" : (b.syncStale ? "#CBD5E1" : "#ffffff")}" text-anchor="middle" dominant-baseline="central" style="pointer-events:none;">${escHtml(lbl)}</text>
          ${this._lidOpen && !b.empty && b.spoolId ? `
            <g class="open-unassign-btn bay-open-only" data-spool-id="${b.spoolId}" data-slot="${b.key}" style="cursor:pointer;" role="button" aria-label="Remove from ${escHtml(b.title)}">
              <rect x="${zx + 82}" y="${zy + 6}" width="24" height="24" rx="4"/>
              <text x="${zx + 94}" y="${zy + 18.5}" font-size="16" font-weight="700" text-anchor="middle" dominant-baseline="central">×</text>
            </g>
          ` : ""}
        </g>
      `;
    }).join("");

    // X2D live hardware status cards tucked right inside the open lid space above each bay!
    const lidHwBadges = `<g id="x2d-lid-chips" style="pointer-events:none;">${
      amsBays.map((b, idx) => renderHwBadgeFo(b, `T${idx + 1}`, bayCenters[idx] - 60, 224, 120, 34)).join("")
      + renderHwBadgeFo(auxBay, "EXT", 844, 534, 144, 34)
    }</g>`;

    // Right External Spool mounted on the holder rod (cx=916, cy=710)
    const extSid = auxBay.spoolId ? ` #${auxBay.spoolId}` : "";
    const extLbl = auxBay.syncConflict
      ? `! EXT${extSid || " · SYNC"}`
      : (auxBay.syncStale ? `? EXT${extSid}` : (auxBay.empty ? "EXT · EMPTY" : `EXT · ${auxBay.mat}${extSid}`));
    const extLw = Math.min(148, Math.max(92, extLbl.length * 8.6 + 18));
    const extIsSel = this._selectedSlot === auxBay.key;
    const extOutline = auxBay.syncConflict
      ? "#F59E0B"
      : (auxBay.syncStale ? "#64748B" : (auxBay.isFeeding ? "#00E055" : ((isArmed || extIsSel) ? "#38BDF8" : "rgba(148,163,184,0.45)")));
    const extSvg = `
      <g class="bay-drop-zone" data-slot="${auxBay.key}" data-key="${auxBay.key}" style="cursor:pointer;">
        <rect class="drop-outline" x="844" y="576" width="144" height="270" rx="10"
              pointer-events="all"
              fill="${auxBay.empty ? "rgba(12,16,24,0.34)" : "rgba(0,0,0,0.001)"}"
              fill-opacity="${this._lidOpen ? 1 : 0}"
              stroke="${extOutline}"
              stroke-width="${auxBay.syncConflict || auxBay.isFeeding || extIsSel || isArmed ? 3 : 2}"
              stroke-opacity="${(this._lidOpen || auxBay.syncConflict || auxBay.syncStale || auxBay.isFeeding || extIsSel || isArmed) ? 1 : 0}"
              stroke-dasharray="${auxBay.empty || isArmed || auxBay.syncStale ? "9 6" : "none"}"/>
        ${auxBay.empty
          ? (this._lidOpen ? `<text x="916" y="766" font-size="13" font-weight="700" fill="rgba(226,232,240,0.9)" text-anchor="middle" dominant-baseline="central" style="pointer-events:none;">${isArmed ? "Click to Load" : "Drop Right Aux"}</text>` : "")
          : renderSpoolCylinder(auxBay, 916, 710, 114, 240, "x2d-ext-g", "x2d-hatch")}
        <rect x="${(916 - extLw / 2).toFixed(1)}" y="852" width="${extLw.toFixed(1)}" height="26" rx="5" fill="rgba(10,13,18,0.88)" stroke="${auxBay.syncConflict ? "#F59E0B" : (auxBay.syncStale ? "#64748B" : (auxBay.isFeeding ? "#00E055" : "rgba(255,255,255,0.22)"))}" stroke-width="1.5" stroke-dasharray="${auxBay.syncStale ? "4 3" : "none"}" style="pointer-events:none;"/>
        <text x="916" y="865" font-size="12.5" font-weight="700" fill="${auxBay.syncConflict ? "#FDE68A" : (auxBay.syncStale ? "#CBD5E1" : "#ffffff")}" text-anchor="middle" dominant-baseline="central" style="pointer-events:none;">${escHtml(extLbl)}</text>
        ${this._lidOpen && !auxBay.empty && auxBay.spoolId ? `
          <g class="open-unassign-btn bay-open-only" data-spool-id="${auxBay.spoolId}" data-slot="${auxBay.key}" style="cursor:pointer;" role="button" aria-label="Remove from Right Aux">
            <rect x="958" y="584" width="24" height="24" rx="4"/>
            <text x="970" y="596.5" font-size="16" font-weight="700" text-anchor="middle" dominant-baseline="central">×</text>
          </g>
        ` : ""}
      </g>
    `;

    const { visible: shelfVisibleSpools, html: sharedShelfHtml } = renderSharedShelfInnerHtml(
      this._invSpools,
      this._shelfState,
      this._hass,
      "Spool Shelf",
      { armedSpoolId: this._armedSpoolId, loading: this._invLoading && this._invSpools.length === 0, error: this._invError }
    );
    const armedSpool = this._armedSpoolId ? this._invSpools.find((s) => s.id === this._armedSpoolId) : null;
    const conflictBays = bays.filter((b) => b.syncConflict);
    const staleBays = bays.filter((b) => b.syncStale);
    const syncConflicts = conflictBays.length;

    const zStageIdx = live ? Math.min(5, Math.max(0, Math.floor((Math.min(100, Math.max(0, Number(live.progress) || 0)) / 100) * 6))) : 0;
    const sweepPeriodMs = 8000;
    const sweepPhaseSec = ((Date.now() % sweepPeriodMs) / 1000).toFixed(3);
    const demo = this._demoPrint || null;
    const effLive = demo && demo.phase === "playing"
      ? { progress: demo.progress, isPaused: false, curLayer: demo.layer, totLayer: demo.totalLayers || 100, name: demo.name || `#${demo.id}` }
      : live;
    const showFinishedPlate = demo ? (demo.phase === "finished") : (!live && this._plateOccupied);
    let live3dUrl = null;
    let live3dHoldEmpty = false;
    if (demo) {
      live3dHoldEmpty = demo.phase !== "error";
      live3dUrl = getLiveChamber3DPreview({
        hass: this._hass,
        printId: String(demo.id),
        taskName: demo.name || "",
        gcodeFile: "",
        currentLayer: demo.phase === "loading" ? 1 : demo.layer,
        totalLayers: demo.totalLayers || 100,
        progress: demo.phase === "loading" ? 1 : demo.progress,
        filamentColors: demo.colors && demo.colors.length ? demo.colors : [],
        isFinished: demo.phase === "finished",
        onReady: (info) => {
          if (!this._demoPrint || String(this._demoPrint.id) !== String(demo.id)) return;
          if (info && info.ok) {
            this._startDemoPlayback(info.totalLayers || 100);
          } else {
            this._demoPrint.phase = "error";
            this._demoPrint.err = info?.error || "No G-code";
            this._lastSig = "";
            if (this._hass) this._render();
          }
        },
      });
      if (demo.phase === "loading") {
        const meta = getLiveChamber3DMeta(String(demo.id), demo.name || "", "");
        if (meta.loaded && !this._demoStarting) {
          this._demoStarting = true;
          setTimeout(() => { this._demoStarting = false; this._startDemoPlayback(meta.totalLayers || 100); }, 0);
        }
      }
    } else if (this._chamber3dBeta && (live || showFinishedPlate)) {
      const ti = this._lastTaskInfo || {};
      // While a job is actively running, never fall back to localStorage's previous print name
      // before sensor.task_name hydrates (prevents briefly flashing the previous print's 3D model).
      const liveTaskName = live
        ? ((live.name && live.name !== "Active Print") ? live.name : "")
        : (ti.taskName || "");
      const activeCols = [];
      if (live?.trayColor) activeCols.push(live.trayColor);
      else if (Array.isArray(ti.filamentColors)) activeCols.push(...ti.filamentColors);
      live3dUrl = liveTaskName ? getLiveChamber3DPreview({
        hass: this._hass,
        printId: "live",
        taskName: liveTaskName,
        gcodeFile: live ? (ti.taskName === liveTaskName ? (ti.gcodeFile || "") : "") : (ti.gcodeFile || ""),
        currentLayer: live?.curLayer || 0,
        totalLayers: live?.totLayer || 0,
        progress: live?.progress || 0,
        filamentColors: activeCols,
        isFinished: Boolean(showFinishedPlate),
        onReady: () => {
          this._chamberGen = (this._chamberGen || 0) + 1;
          this._lastSig = "";
          if (this._hass) this._render();
        },
      }) : null;
      if (!live3dUrl) {
        // Never flash the Benchy spritesheet while 3D mode is enabled unless a fetch actually failed
        const meta = liveTaskName ? getLiveChamber3DMeta("live", liveTaskName, ti.gcodeFile || "") : { failed: false };
        live3dHoldEmpty = !meta.failed;
      }
    }
    const x2dArt = this._x2dVectorArt ? X2D_ART_SVG : X2D_ART_WEBP;
    const live3dW = this._x2dVectorArt ? 442 : 470;
    const chamberBgLayer = live3dUrl
      ? `<image href="${x2dArt.chamberEmpty}" x="290" y="708" width="${live3dW}" height="588" preserveAspectRatio="none"/>
                  <image id="x2d-anim-3d" href="${live3dUrl}" x="290" y="708" width="${live3dW}" height="588" preserveAspectRatio="none"/>`
      : (live3dHoldEmpty
        ? `<image href="${x2dArt.chamberEmpty}" x="290" y="708" width="${live3dW}" height="588" preserveAspectRatio="none"/>`
        : `<image id="x2d-anim-z" href="${x2dArt.chamberZ[showFinishedPlate ? 5 : zStageIdx]}" x="290" y="708" width="442" height="588" preserveAspectRatio="none"/>`);
    // Build sleek, boxless etched Z-height / Layer gauge strictly inside the X2D's left frame pillar (x=220..266).
    // Both mm and LYR modes share the EXACT same physical 0..256mm chamber bar, bed arrow, and target cap
    // so toggling only swaps the labels/readouts and the arrow always stays aligned with the real build plate.
    let zGaugeSvg = "";
    if (effLive || showFinishedPlate) {
      if (!this._zGaugeMode) {
        try { this._zGaugeMode = localStorage.getItem("bh_z_gauge_mode_v1") === "layer" ? "layer" : "mm"; } catch (_) { this._zGaugeMode = "mm"; }
      }
      const zMode = this._zGaugeMode;
      const tiForMeta = this._lastTaskInfo || {};
      const gPid = demo ? String(demo.id) : "live";
      const gTask = demo ? (demo.name || "") : (effLive ? ((effLive.name && effLive.name !== "Active Print") ? effLive.name : "") : (tiForMeta.taskName || ""));
      const gFile = demo ? "" : (effLive ? (tiForMeta.taskName === gTask ? (tiForMeta.gcodeFile || "") : "") : (tiForMeta.gcodeFile || ""));
      const meta = gTask ? getLiveChamber3DMeta(gPid, gTask, gFile) : { loaded: false };
      const hasRealZ = Boolean(meta.loaded && Number(meta.maxZ) > 0);
      const useMm = zMode === "mm" && hasRealZ;
      const isPausedGauge = Boolean(effLive?.isPaused);
      const accentCol = showFinishedPlate ? "#36E875" : (isPausedGauge ? "#FBBF24" : "#36E875");
      const yTop = projectChamberBedSvgY(0);      // ~887 (nozzle tip plane)
      const yBot = projectChamberBedSvgY(256);    // ~1217 (256mm chamber floor)
      const railX = 247;
      const railW = 5;
      const pctVal = showFinishedPlate ? 100 : Math.min(100, Math.max(0, Math.round(Number(effLive?.progress) || 0)));
      const totL = Number(effLive?.totLayer) || Number(meta.totalLayers) || 0;
      const curL = showFinishedPlate ? totL : Math.min(totL || 999999, Math.max(0, Number(effLive?.curLayer) || Math.round((totL * pctVal) / 100)));
      const halo = `paint-order="stroke" stroke="rgba(12,15,20,0.78)" stroke-width="2.6" stroke-linejoin="round"`;
      const fontStack = `system-ui, -apple-system, sans-serif`;

      if (hasRealZ) {
        const maxZ = Math.min(256, Math.max(0.2, Number(meta.maxZ)));
        // Use exact G-code Z when live-loaded; otherwise interpolate linearly from current layer so cached stale curZ never jumps.
        const curZ = showFinishedPlate
          ? maxZ
          : Math.min(maxZ, Math.max(0,
              (meta.loaded && !meta.cached && Number(meta.curZ) > 0)
                ? Number(meta.curZ)
                : (totL > 0 ? maxZ * (curL / totL) : maxZ * (pctVal / 100))
            ));
        const yCur = projectChamberBedSvgY(curZ);
        const yMax = projectChamberBedSvgY(maxZ);
        const fillH = Math.max(3, yCur - yTop);
        const targetH = Math.max(3, yMax - yTop);
        const isShort = maxZ < 36;
        const fmtZ = (v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
        const showMaxLbl = useMm
          ? ((yMax - yTop) > 22 && (yBot - yMax) > 20)
          : (yMax - yTop) > 16;
        const topPrimary = useMm ? `${fmtZ(curZ)}mm` : (totL > 0 ? `L${curL}` : `${pctVal}%`);
        const topSecondary = useMm ? `of ${fmtZ(maxZ)}` : (totL > 0 ? `of ${totL}` : "");
        // Keep text strictly inside the 46px matte left frame pillar (x=220..266) with margin on both sides.
        const topFontSize = topPrimary.length >= 6 ? 11.5 : (topPrimary.length === 5 ? 12.5 : (topPrimary.length === 4 ? 13.5 : 14));
        const capLbl = useMm ? fmtZ(maxZ) : (totL > 0 ? String(totL) : fmtZ(maxZ));
        const shortBar = isShort ? `
          <rect x="225" y="${(yTop - 13).toFixed(1)}" width="36" height="3.5" rx="1.5" fill="rgba(255,255,255,0.20)" pointer-events="none"/>
          <rect x="225" y="${(yTop - 13).toFixed(1)}" width="${Math.max(2, (36 * pctVal) / 100).toFixed(1)}" height="3.5" rx="1.5" fill="${accentCol}" pointer-events="none"/>
        ` : "";
        const tipText = useMm
          ? `${showFinishedPlate ? "Finished" : "Live"} Height · ${curZ.toFixed(1)} of ${maxZ.toFixed(1)} mm (${pctVal}%)\nScale: 0 mm (nozzle) to 256 mm (full bed)\n${totL > 0 ? `Layer ${curL} / ${totL}\n` : ""}Click to switch to Layer labels`
          : `${showFinishedPlate ? "Finished" : "Live"} Layer · ${curL} of ${totL} (${pctVal}%)\nBar matches real build height (${curZ.toFixed(1)} / ${maxZ.toFixed(1)} mm)\nClick to switch to Height (mm) labels`;
        zGaugeSvg = `
                <g id="x2d-z-gauge" role="button" tabindex="0" aria-label="Toggle height or layer gauge" data-tip="${escHtml(tipText)}" style="cursor:pointer;pointer-events:all;opacity:${showFinishedPlate ? 0.80 : 1};font-variant-numeric:tabular-nums;" font-family="${fontStack}">
                  <rect x="220" y="${(yTop - 48).toFixed(1)}" width="46" height="${(yBot - yTop + 60).toFixed(1)}" fill="rgba(0,0,0,0.001)" pointer-events="all"/>
                  <text x="243" y="${(yTop - (isShort ? 31 : 27)).toFixed(1)}" font-size="${topFontSize}" font-weight="800" fill="#F8FAFC" text-anchor="middle" pointer-events="none" ${halo}>${escHtml(topPrimary)}</text>
                  ${topSecondary ? `<text x="243" y="${(yTop - (isShort ? 18 : 13)).toFixed(1)}" font-size="10.5" font-weight="700" fill="#CBD5E1" text-anchor="middle" pointer-events="none" ${halo}>${escHtml(topSecondary)}</text>` : ""}
                  ${shortBar}
                  <text x="243" y="${(yTop + 4).toFixed(1)}" font-size="10.5" font-weight="700" fill="#CBD5E1" text-anchor="end" pointer-events="none" ${halo}>0</text>
                  ${showMaxLbl ? `<text x="243" y="${(yMax + 4).toFixed(1)}" font-size="10.5" font-weight="700" fill="#F1F5F9" text-anchor="end" pointer-events="none" ${halo}>${escHtml(capLbl)}</text>` : ""}
                  ${useMm ? `<text x="243" y="${(yBot + 4).toFixed(1)}" font-size="10" font-weight="700" fill="#94A3B8" text-anchor="end" pointer-events="none" ${halo}>256</text>` : ""}
                  <rect x="${railX}" y="${yTop.toFixed(1)}" width="${railW}" height="${(yBot - yTop).toFixed(1)}" rx="2" fill="rgba(255,255,255,0.16)" pointer-events="none"/>
                  <rect x="${railX}" y="${yTop.toFixed(1)}" width="${railW}" height="${targetH.toFixed(1)}" rx="2" fill="rgba(226,232,240,0.22)" stroke="rgba(226,232,240,0.56)" stroke-width="0.9" stroke-dasharray="2 2" pointer-events="none"/>
                  <line x1="244" y1="${yMax.toFixed(1)}" x2="256" y2="${yMax.toFixed(1)}" stroke="rgba(226,232,240,0.88)" stroke-width="1.5" pointer-events="none"/>
                  <rect x="${railX}" y="${yTop.toFixed(1)}" width="${railW}" height="${fillH.toFixed(1)}" rx="2" fill="${accentCol}" pointer-events="none"/>
                  <polygon points="253,${yCur.toFixed(1)} 262,${(yCur - 5).toFixed(1)} 262,${(yCur + 5).toFixed(1)}" fill="${accentCol}" pointer-events="none"/>
                </g>`;
      } else {
        // Fallback before G-code loads: clear full-rail layer readout until real Z bounds arrive
        const fillH = Math.max(3, ((yBot - yTop) * pctVal) / 100);
        const yCur = yTop + fillH;
        const topMain = totL > 0 ? `L${curL}` : `${pctVal}%`;
        const topSub = totL > 0 ? `of ${totL}` : "";
        const topFontSize = topMain.length >= 6 ? 11.5 : (topMain.length === 5 ? 12.5 : (topMain.length === 4 ? 13.5 : 14));
        const tipText = `${showFinishedPlate ? "Finished" : "Live"} Layer Progress · ${pctVal}%${totL > 0 ? `\nLayer ${curL} of ${totL}` : ""}\nHeight (mm) unlocks once 3D G-code finishes loading`;
        zGaugeSvg = `
                <g id="x2d-z-gauge" role="button" tabindex="0" aria-label="Toggle height or layer gauge" data-tip="${escHtml(tipText)}" style="cursor:pointer;pointer-events:all;opacity:${showFinishedPlate ? 0.80 : 1};font-variant-numeric:tabular-nums;" font-family="${fontStack}">
                  <rect x="220" y="${(yTop - 48).toFixed(1)}" width="46" height="${(yBot - yTop + 60).toFixed(1)}" fill="rgba(0,0,0,0.001)" pointer-events="all"/>
                  <text x="243" y="${(yTop - (topSub ? 27 : 15)).toFixed(1)}" font-size="${topFontSize}" font-weight="800" fill="#F8FAFC" text-anchor="middle" pointer-events="none" ${halo}>${escHtml(topMain)}</text>
                  ${topSub ? `<text x="243" y="${(yTop - 13).toFixed(1)}" font-size="10.5" font-weight="700" fill="#CBD5E1" text-anchor="middle" pointer-events="none" ${halo}>${escHtml(topSub)}</text>` : ""}
                  <text x="243" y="${(yTop + 4).toFixed(1)}" font-size="10.5" font-weight="700" fill="#CBD5E1" text-anchor="end" pointer-events="none" ${halo}>0</text>
                  <text x="243" y="${(yBot + 4).toFixed(1)}" font-size="10" font-weight="700" fill="#94A3B8" text-anchor="end" pointer-events="none" ${halo}>${totL > 0 ? totL : "100"}</text>
                  <rect x="${railX}" y="${yTop.toFixed(1)}" width="${railW}" height="${(yBot - yTop).toFixed(1)}" rx="2" fill="rgba(255,255,255,0.16)" pointer-events="none"/>
                  <rect x="${railX}" y="${yTop.toFixed(1)}" width="${railW}" height="${fillH.toFixed(1)}" rx="2" fill="${accentCol}" pointer-events="none"/>
                  <polygon points="253,${yCur.toFixed(1)} 262,${(yCur - 5).toFixed(1)} 262,${(yCur + 5).toFixed(1)}" fill="${accentCol}" pointer-events="none"/>
                </g>`;
      }
    }
    const animChamberSvg = effLive ? `
                <!-- Live real-layer 3D model (or Benchy fallback) + animated XY printhead -->
                <g id="x2d-anim-chamber" clip-path="url(#x2d-chamber-clip)" style="pointer-events:none;">
                  ${chamberBgLayer}
                  <g class="x2d-head-runner${effLive.isPaused ? " paused" : ""}" style="animation-delay:-${sweepPhaseSec}s;">
                    <image href="${x2dArt.chamberHead}" x="464" y="716" width="106" height="171" preserveAspectRatio="none"/>
                  </g>
                </g>
                ${zGaugeSvg}` : (showFinishedPlate ? `
                <!-- Finished print resting on lowered build plate until door opens and closes -->
                <g id="x2d-anim-chamber" clip-path="url(#x2d-chamber-clip)" style="pointer-events:none;">
                  ${chamberBgLayer}
                  <g style="transform:translateX(-104px);">
                    <image href="${x2dArt.chamberHead}" x="464" y="716" width="106" height="171" preserveAspectRatio="none"/>
                  </g>
                </g>
                ${zGaugeSvg}` : "");

    const camDotColor = printerState.camOn ? "#36E875" : "#64748B";

    const prevGrid = this.shadowRoot?.querySelector("[data-sh-grid]");
    if (prevGrid) this._shelfScrollTop = prevGrid.scrollTop;
    const prevWinX = window.scrollX || 0;
    const prevWinY = window.scrollY || 0;
    const prevActive = this.shadowRoot?.activeElement;
    const wasSearchFocused = Boolean(prevActive?.matches?.("[data-sh-search]"));
    const prevSelStart = wasSearchFocused ? prevActive.selectionStart : null;
    const prevSelEnd = wasSearchFocused ? prevActive.selectionEnd : null;
    const prevCard = this.shadowRoot?.querySelector("ha-card");
    const prevCardH = prevCard ? prevCard.getBoundingClientRect().height : 0;
    if (prevCardH > 0) this.style.minHeight = `${Math.ceil(prevCardH)}px`;
    this.shadowRoot.innerHTML = `
      <ha-card class="${this._shelfOpen ? "shelf-open-card" : ""}">
        <div class="hdr">
          <div class="hdr-title">
            <span>Bambu Lab X2D &amp; AMS 2 Pro</span>
            ${syncConflicts ? `<span class="badge warn">${mdiIcon("mdi:alert-outline", 13)} ${syncConflicts} Mismatch${syncConflicts > 1 ? "es" : ""}</span>` : ""}
            ${!syncConflicts && staleBays.length ? `<span class="badge" style="color:var(--bh-text-subtle);border-color:var(--bh-border-strong);">Telemetry Stale</span>` : ""}
          </div>
          <div class="hdr-stats-inline">
            <button type="button" class="pill-btn ${this._shelfOpen ? "accent" : ""}" id="btn-toggle-shelf" style="height:22px;padding:0 8px;font-size:11px;cursor:pointer;white-space:nowrap;">
              ${mdiIcon("mdi:bookshelf", 13)} <span>${this._shelfOpen ? "Close Shelf" : "Spool Shelf"}</span>
            </button>
          </div>
        </div>
        ${(conflictBays.length || staleBays.length) ? `
          <div class="ams-mismatch-strip" style="display:flex;flex-direction:column;gap:4px;padding:6px 12px;border-bottom:1px solid var(--bh-border);background:var(--bh-surface-2);font-size:var(--bh-fs-xs);">
            ${conflictBays.map((b) => `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;color:var(--bh-warn-fg);font-weight:700;">
                  ${b.hwColor && b.spColor ? `<span style="display:inline-flex;border:1px solid rgba(128,128,128,0.5);border-radius:3px;overflow:hidden;flex-shrink:0;" data-tip="Left: X2D (${escHtml(b.hwColor)}) · Right: Spoolman (${escHtml(b.spColor)})"><span style="width:8px;height:12px;background:${b.hwColor};"></span><span style="width:8px;height:12px;background:${b.spColor};"></span></span>` : ""}
                  <span style="overflow:hidden;white-space:normal;overflow-wrap:anywhere;">${mdiIcon("mdi:alert-outline", 13)} <b>${escHtml(b.title)}:</b> ${escHtml(b.syncConflict)}</span>
                </span>
                <button type="button" class="pill-btn btn-fix-slot" data-fix-slot="${escHtml(b.key)}" style="height:21px;padding:0 8px;font-size:10.5px;cursor:pointer;flex-shrink:0;">Fix ${escHtml(b.title)}</button>
              </div>
            `).join("")}
            ${staleBays.length ? `
              <div style="color:var(--bh-text-subtle);font-weight:600;">
                ${staleBays.length === bays.length ? "Printer / Spoolman tray telemetry is currently unavailable — mismatch check paused." : escHtml(staleBays.map((b) => b.syncStale).join(" · "))}
              </div>
            ` : ""}
          </div>
        ` : ""}

        ${armedSpool ? `
          <div id="x2d-armed-bar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px;border-bottom:1px solid var(--bh-info-bd,rgba(56,189,248,0.45));background:var(--bh-info-bg,rgba(56,189,248,0.12));color:var(--bh-info-fg,#93C5FD);font-size:var(--bh-fs-xs);font-weight:700;">
            <span>Spool #${escHtml(armedSpool.id)} (${escHtml(armedSpool.label || armedSpool.material || "Roll")}) selected — click a tray to load (Esc to cancel)</span>
            <button type="button" class="pill-btn" id="btn-cancel-arm" style="height:21px;padding:0 8px;font-size:10.5px;cursor:pointer;flex-shrink:0;">Cancel</button>
          </div>
        ` : ""}
        <div class="hero-layout ${this._shelfOpen ? "shelf-open" : ""} ${this._sharedShelfOpen ? "shared-shelf-open" : ""}">
          <button type="button" class="shelf-rail-btn" id="btn-shelf-rail" data-tip="${this._shelfOpen ? "Close Spool Shelf &amp; AMS Lid" : "Open Spool Shelf &amp; AMS Lid"}" aria-label="${this._shelfOpen ? "Close Spool Shelf" : "Open Spool Shelf"}">
            <span class="shelf-rail-lbl">${this._shelfOpen ? "Close Spool Shelf" : "Open Spool Shelf"}</span>
          </button>
          <aside class="shelf-drawer" id="ams-shelf-drawer" aria-label="Spool Shelf">
            ${sharedShelfHtml}
          </aside>

          <div class="x2d-stage-col">
            <div class="x2d-svg-wrap">
              <svg class="x2d-hero-svg" viewBox="${this._lidOpen ? "190 6 835 1364" : "206 238 802 1132"}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Bambu Lab X2D with AMS 2 Pro">
                <defs>
                  <pattern id="x2d-hatch" width="4" height="4" patternUnits="userSpaceOnUse">
                    <rect width="2" height="4" fill="#000000" fill-opacity="0.38"/>
                  </pattern>
                  <linearGradient id="x2d-cyl-shade" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#000000" stop-opacity="0.46"/>
                    <stop offset="20%" stop-color="#000000" stop-opacity="0.04"/>
                    <stop offset="44%" stop-color="#ffffff" stop-opacity="0.16"/>
                    <stop offset="76%" stop-color="#000000" stop-opacity="0.12"/>
                    <stop offset="100%" stop-color="#000000" stop-opacity="0.50"/>
                  </linearGradient>
                  <clipPath id="x2d-chamber-clip">
                    <rect x="290" y="708" width="${this._x2dVectorArt ? 442 : 470}" height="588" rx="4"/>
                  </clipPath>
                  <linearGradient id="x2d-flange-metal" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#8b95a5"/>
                    <stop offset="32%" stop-color="#e5e7eb"/>
                    <stop offset="72%" stop-color="#9ca3af"/>
                    <stop offset="100%" stop-color="#525b68"/>
                  </linearGradient>
                </defs>
                <image id="x2d-img-closed" href="${x2dArt.closed}" x="0" y="0" width="1050" height="1400" preserveAspectRatio="none" style="pointer-events:none;"/>
                <image id="x2d-img-open" href="${x2dArt.open}" x="0" y="0" width="1050" height="1400" preserveAspectRatio="none" style="pointer-events:none;"/>
                ${animChamberSvg}

                <!-- AMS 2 Pro Lid Toggle Hotspot (toggles Spool Shelf + Lid together) -->
                <g class="lid-hit" id="x2d-lid-trigger" role="button" aria-label="${this._lidOpen ? "Close Spool Shelf and Lid" : "Open Spool Shelf and Lid"}">
                  <rect class="lid-hover-rect" x="255" y="${this._lidOpen ? 56 : 244}" width="535" height="${this._lidOpen ? 64 : 24}" rx="10" pointer-events="all"/>
                </g>

                <!-- Inner Chamber Live Camera Hitbox -->
                <g class="chamber-hit" id="x2d-chamber-trigger" role="button" aria-label="Open Live Chamber Camera">
                  <rect class="chamber-outline" x="272" y="712" width="504" height="596" rx="10" pointer-events="all"/>
                  <g class="chamber-pill" style="pointer-events:none;">
                    <rect x="424" y="1248" width="200" height="36" rx="18" fill="rgba(10,13,18,0.84)" stroke="rgba(148,163,184,0.45)" stroke-width="1.5"/>
                    <circle cx="448" cy="1266" r="5" fill="${camDotColor}"/>
                    <text x="532" y="1266" font-size="14" font-weight="700" fill="#F8FAFC" text-anchor="middle" dominant-baseline="central">View Live Camera</text>
                  </g>
                </g>

                <!-- Touchscreen Live Mini-Overlay (Hover: Tooltip, Click: Thermals & Nozzles Modal) -->
                <g class="screen-hit" id="x2d-screen-trigger" role="button" aria-label="X2D Touchscreen Status and Live Thermals">
                  <rect class="screen-border" x="292" y="584" width="182" height="110" rx="8" pointer-events="all"/>
                  <circle id="x2d-scr-dot" cx="310" cy="606" r="5.5" fill="${screenMiniColor}" style="pointer-events:none;"/>
                  <text id="x2d-scr-status" x="323" y="606" font-size="15.5" font-weight="800" fill="#F8FAFC" dominant-baseline="central" style="pointer-events:none;">${escHtml(screenMiniStatus)}</text>
                  <text id="x2d-scr-rem" x="306" y="632" font-size="${screenMiniRem ? 12.5 : 13.5}" font-weight="${screenMiniRem ? 800 : 700}" fill="${screenMiniRem ? "#36E875" : "#E2E8F0"}" dominant-baseline="central" style="pointer-events:none;">${screenMiniRem ? escHtml(screenMiniRem) : `L ${fTShort(printerState.lTemp)}  R ${fTShort(printerState.rTemp)}`}</text>
                  <text id="x2d-scr-t1" x="306" y="657" font-size="13" font-weight="700" fill="#CBD5E1" dominant-baseline="central" style="pointer-events:none;">${screenMiniRem ? `L ${fTShort(printerState.lTemp)}  R ${fTShort(printerState.rTemp)}` : `Bed ${fTShort(printerState.bTemp)}  Ch ${fTShort(printerState.cTemp)}`}</text>
                  <text id="x2d-scr-t2" x="306" y="679" font-size="12.5" font-weight="700" fill="#94A3B8" dominant-baseline="central" style="pointer-events:none;">${screenMiniRem ? `Bed ${fTShort(printerState.bTemp)}  Ch ${fTShort(printerState.cTemp)}` : ""}</text>
                </g>

                <!-- X2D live hardware status cards tucked right inside the open lid & above Right Aux -->
                ${lidHwBadges}

                <!-- AMS 2 Pro Bays T1-T4 -->
                ${amsBaySvg}

                <!-- Right External Spool Holder -->
                ${extSvg}
              </svg>
            </div>
          </div>
        </div>


        <div class="spool-tooltip" id="spool-tt"></div>
      </ha-card>
    `;

    this.applyStyles(CARD_CSS);
    this.syncTheme();
    syncThemeClass(this.shadowRoot.querySelector("ha-card"), this._hass);
    const newGrid = this.shadowRoot?.querySelector("[data-sh-grid]");
    if (newGrid && this._shelfScrollTop > 0) newGrid.scrollTop = this._shelfScrollTop;
    if (Math.abs((window.scrollY || 0) - prevWinY) > 2) {
      window.scrollTo(prevWinX, prevWinY);
    }
    if (wasSearchFocused) {
      const nextSearch = this.shadowRoot?.querySelector("[data-sh-search]");
      if (nextSearch) {
        nextSearch.focus({ preventScroll: true });
        if (prevSelStart != null && prevSelEnd != null) {
          try { nextSearch.setSelectionRange(prevSelStart, prevSelEnd); } catch (_) {}
        }
      }
    }
    this.style.minHeight = "";

    this.shadowRoot.getElementById("btn-shelf-rail")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this._toggleShelf();
    });
    this.shadowRoot.getElementById("btn-toggle-shelf")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this._toggleShelf();
    });
    this.shadowRoot.querySelectorAll(".btn-fix-slot[data-fix-slot]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const sk = btn.dataset.fixSlot || "";
        if (!sk) return;
        this._selectedSlot = sk;
        this._armedSpoolId = null;
        if (!this._shelfOpen) {
          this._toggleShelf(true);
        } else {
          this._lastSig = "";
          this._lastShelfSig = "";
          this._render();
        }
      });
    });
    this.shadowRoot.getElementById("btn-demo-stop")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this._stopDemo();
    });
    this.shadowRoot.getElementById("btn-demo-pick")?.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const btn = ev.currentTarget;
      let opts = [{ value: "84", label: "#84 · Freedom Chopsticks", meta: { id: "84", name: "Freedom Chopsticks", colors: ["#F98C36"] } }];
      try {
        const tl = await loadPrintTimeline();
        const prints = (tl?.prints || []).slice().reverse().slice(0, 20);
        if (prints.length) {
          opts = prints.map((pr) => ({
            value: String(pr.id),
            label: `#${pr.id} · ${pr.name || "Print"}`,
            meta: { id: String(pr.id), name: pr.name || "", colors: pr.color ? [pr.color] : [] },
          }));
        }
      } catch (_) {}
      openCustomSelectMenu(btn, opts, this._demoPrint ? String(this._demoPrint.id) : "", (val) => {
        const picked = opts.find((o) => o.value === val)?.meta || { id: val, name: "", colors: [] };
        if (this._demoTimer) { clearInterval(this._demoTimer); this._demoTimer = null; }
        this._demoPrint = { id: picked.id, name: picked.name, colors: picked.colors, phase: "loading", layer: 1, totalLayers: 100, progress: 0 };
        this._lastSig = "";
        if (this._hass) this._render();
      });
    });
    this.shadowRoot.getElementById("btn-close-shelf")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this._toggleShelf(false);
    });
    this.shadowRoot.getElementById("x2d-lid-trigger")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this._toggleShelf();
    });
    this.shadowRoot.getElementById("x2d-chamber-trigger")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this._hideTooltip();
      openCameraModal(this._hass, p);
    });
    const zGaugeEl = this.shadowRoot.getElementById("x2d-z-gauge");
    if (zGaugeEl) {
      const toggleZGauge = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const cur = this._zGaugeMode === "layer" ? "layer" : "mm";
        this._zGaugeMode = cur === "mm" ? "layer" : "mm";
        try { localStorage.setItem("bh_z_gauge_mode_v1", this._zGaugeMode); } catch (_) {}
        this._lastSig = "";
        if (this._hass) this._render();
      };
      zGaugeEl.addEventListener("click", toggleZGauge);
      zGaugeEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          toggleZGauge(ev);
        }
      });
    }

    const screenEl = this.shadowRoot.getElementById("x2d-screen-trigger");
    if (screenEl) {
      screenEl.addEventListener("mouseenter", (ev) => this._showScreenTooltip(ev, printerState));
      screenEl.addEventListener("mousemove", (ev) => this._moveTooltip(ev));
      screenEl.addEventListener("mouseleave", () => this._hideTooltip());
      screenEl.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this._hideTooltip();
        openScreenModal(this._hass, p);
      });
    }

    this.shadowRoot.getElementById("btn-ams-sync")?.addEventListener("click", () => {
      triggerSpoolmanRefresh(this._hass, true);
      this._ensureInventory(true);
    });

    const shelfDrawerEl = this.shadowRoot.getElementById("ams-shelf-drawer");
    if (shelfDrawerEl) {
      const invGridEl = shelfDrawerEl.querySelector("[data-sh-grid]");
      if (invGridEl) {
        const savedTop = this._shelfScrollTop || 0;
        if (savedTop > 0) {
          invGridEl.scrollTop = savedTop;
          requestAnimationFrame(() => {
            const cur = this.shadowRoot?.querySelector("#ams-shelf-drawer [data-sh-grid]");
            if (cur && Math.abs(cur.scrollTop - savedTop) > 2) cur.scrollTop = savedTop;
          });
        }
        invGridEl.addEventListener("scroll", () => { this._shelfScrollTop = invGridEl.scrollTop; });
      }
      bindSharedShelfControls(shelfDrawerEl, shelfVisibleSpools, this._shelfState, this._hass, {
        shadowRoot: this.shadowRoot,
        lastPrints: this._lastPrints,
        totalCount: this._invSpools.length,
        onRerender: (rf) => {
          this._syncFromSharedStore();
          this._lastSig = "";
          this._lastStructSig = "";
          this._lastShelfSig = "";
          this._render();
          if (rf) {
            const inp = this.shadowRoot?.querySelector("#ams-shelf-drawer [data-sh-search]");
            if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
          }
        },
        onRetry: () => this._ensureInventory(true),
        onAssignX2d: (sid, slotKey, allowEmpty) => {
          if (allowEmpty) this._overrideSpoolId = sid;
          this._handleAssign(sid, slotKey);
        },
        onUnassignX2d: (sid, slotKey) => this._handleUnassign(sid, slotKey),
        onAssignEnder: async (sid, allowEmpty) => {
          try {
            await assignEnderSpoolWithMove(this._hass, sid, DEFAULT_MOONRAKER_URL, { allowEmpty: Boolean(allowEmpty) });
            this._ensureInventory(true);
          } catch (err) {
            this._setToast("err", err?.message || "Failed updating Ender S1+ spool", 5000);
          }
        },
        onCardClick: (spoolObj) => {
          this._hideTooltip();
          const sid = Number(spoolObj.id);
          if (this._isTouchDevice()) {
            this._openSpoolSheet(spoolObj);
            return;
          }
          if (this._isPrintActive()) {
            this._setToast("err", "Tray swaps are blocked while a print is active", 4000);
            return;
          }
          if (!this._canLoadSpool(spoolObj)) {
            this._setToast("info", `Spool #${sid} is empty - open details (i) to override`, 3000);
            return;
          }
          if (this._selectedSlot && this._armedSpoolId === null) {
            this._handleAssign(sid, this._selectedSlot);
            return;
          }
          this._armedSpoolId = this._armedSpoolId === sid ? null : sid;
          this._lastSig = "";
          this._render();
        },
      });
    }
    this.shadowRoot.getElementById("btn-cancel-arm")?.addEventListener("click", () => {
      this._armedSpoolId = null;
      this._lastSig = "";
      this._render();
    });
    this.shadowRoot.querySelectorAll(".open-unassign-btn").forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this._handleUnassign(el.dataset.spoolId, el.dataset.slot);
      });
    });

    // Always attach drag/drop, hover tooltip, and click handlers on ALL 5 bay zones
    this.shadowRoot.querySelectorAll(".bay-drop-zone").forEach((target) => {
      const slotKey = target.dataset.slot;
      const bayObj = bays.find((b) => b.key === slotKey);

      target.addEventListener("mouseenter", (ev) => {
        if (!this._draggingSpoolId && !this._isTouchDevice()) this._showBayTooltip(ev, bayObj);
      });
      target.addEventListener("mousemove", (ev) => this._moveTooltip(ev));
      target.addEventListener("mouseleave", () => this._hideTooltip());

      target.addEventListener("dragenter", (ev) => {
        ev.preventDefault();
        target.classList.add("drop-over");
      });
      target.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        try { ev.dataTransfer.dropEffect = "move"; } catch (_) {}
        target.classList.add("drop-over");
      });
      target.addEventListener("dragleave", (ev) => {
        if (!target.contains(ev.relatedTarget)) {
          target.classList.remove("drop-over");
        }
      });
      target.addEventListener("drop", (ev) => {
        ev.preventDefault();
        target.classList.remove("drop-over");
        if (this._isPrintActive()) {
          this._setToast("err", "Tray swaps are blocked while a print is active", 4000);
          return;
        }
        let raw = "";
        try { raw = ev.dataTransfer.getData("text/plain"); } catch (_) {}
        const sid = Number(raw || this._draggingSpoolId);
        if (sid > 0 && slotKey) {
          this._handleAssign(sid, slotKey);
        }
      });

      target.addEventListener("click", (ev) => {
        if (ev.target?.closest?.(".open-unassign-btn")) return;
        ev.stopPropagation();
        this._hideTooltip();
        if (this._armedSpoolId) {
          this._handleAssign(this._armedSpoolId, slotKey);
          return;
        }
        this._selectedSlot = this._selectedSlot === slotKey ? null : slotKey;
        if (!this._lidOpen) {
          this._toggleShelf(true);
          return;
        }
        this._lastSig = "";
        this._render();
      });
    });
  }
}
