import { SITE } from "../core/site-config.js";
import { enderActionPermissions, extractLiveEnderPrint, readEnderSnapshot, sendEnderFirmwareRestart } from "../core/ender-state.js";
import { BambuBaseCard } from "../core/base-card.js";
import { getFullSpools } from "../core/api.js";
import { escHtml, fmtDurMs, fmtFinishEta, mdiIcon, openCustomSelectMenu, showToast } from "../core/util.js";
import {
  ENDER_ASSETS,
  ENDER_BED_MM,
  enderAssetUrl,
  enderXyFrameIndex,
  enderZFrameIndex,
} from "../core/ender-assets.js";
import { getX2dTrayBySpool } from "../core/printer-filter.js";
import {
  DEFAULT_MOONRAKER_URL,
  SHARED_SPOOL_SHELF_CSS,
  assignEnderSpoolWithMove,
  bindSharedShelfControls,
  defaultShelfState,
  getRichShelfData,
  hideSpoolTooltip,
  isEnderPrintActive,
  moveSpoolTooltip,
  renderSharedShelfInnerHtml,
  setEnderActiveSpool,
  shelfSignature,
  showSpoolTooltipHtml,
} from "../core/spool-shelf-shared.js";
import {
  openEnderScreenModal,
  updateEnderScreenModal,
} from "../modal/ender-screen-modal.js";

const ASSETS_BASE = new URL("../assets/", import.meta.url).href;
const TOOLHEAD_URL = enderAssetUrl(ENDER_ASSETS.toolhead.file, ASSETS_BASE);

try {
  [
    ENDER_ASSETS.empty.file,
    ENDER_ASSETS.toolhead.file,
    ...ENDER_ASSETS.xy.frames,
    ...ENDER_ASSETS.z.frames,
  ].forEach((f) => {
    const im = new Image();
    im.src = enderAssetUrl(f, ASSETS_BASE);
  });
} catch (_) {}

const ENDER_CSS = `
ha-card {
  width: calc(100% - 24px) !important;
  max-width: calc(100% - 24px) !important;
  margin: 6px 12px 12px !important;
  box-sizing: border-box;
  height: var(--bh-hub-card-h, calc(100dvh - 100px));
  max-height: var(--bh-hub-card-h, calc(100dvh - 100px));
  min-height: 480px;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}
:host([data-side-by-side]) ha-card {
  width: calc(100% - 12px) !important;
  max-width: calc(100% - 12px) !important;
  margin: 6px 6px 12px !important;
}
:host([data-hub-shelf="shared"]) .shelf-rail-btn,
:host([data-hub-shelf="shared"]) .shelf-drawer,
:host([data-hub-shelf="shared"]) #btn-es-shelf { display: none !important; }


.hdr-stats-inline { display: flex; align-items: center; gap: 8px; flex-wrap: nowrap; }
.hero-layout {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: stretch;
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
.shelf-rail-btn:hover { width: 28px; background: var(--bh-surface-1); color: var(--bh-accent-fg); }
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
.hero-layout.shelf-open .shelf-rail-btn { left: min(390px, 46%); }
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

.stage-pane {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}
.stage-center {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 10px 16px 6px;
  position: relative;
}
.ender-hero {
  position: relative;
  height: 100%;
  max-height: 100%;
  aspect-ratio: 420 / 588;
  display: flex;
  align-items: center;
  justify-content: center;
}
.ender-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  user-select: none;
  filter: drop-shadow(0 16px 32px rgba(0,0,0,0.42));
}
.ender-toolhead {
  position: absolute;
  top: 38.5%;
  width: 17%;
  height: auto;
  pointer-events: none;
  z-index: 3;
  filter: drop-shadow(0 6px 10px rgba(0,0,0,0.45));
  transition: left 0.45s cubic-bezier(0.22, 1, 0.36, 1);
}
.spool-drop-zone {
  position: absolute;
  top: 0.5%;
  left: 47%;
  width: 22%;
  height: 19%;
  border-radius: 10px;
  border: 2px dashed transparent;
  background: transparent;
  cursor: pointer;
  z-index: 5;
  transition: border-color 0.2s ease, background 0.2s ease, box-shadow 0.2s ease;
}
.spool-drop-zone:hover,
.spool-drop-zone.is-shared-open,
.hero-layout.shelf-open .spool-drop-zone {
  border-color: rgba(96, 165, 250, 0.72);
  background: rgba(59, 130, 246, 0.10);
}
.spool-drop-zone.is-over {
  border-style: solid;
  border-color: #00e055;
  background: rgba(0, 224, 85, 0.18);
  box-shadow: 0 0 18px rgba(0, 224, 85, 0.35);
}
.spool-chip {
  position: absolute;
  top: 6%;
  left: 71%;
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 4px;
  background: rgba(10, 13, 18, 0.86);
  border: 1px solid rgba(255, 255, 255, 0.22);
  color: #f8fafc;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(0,0,0,0.3);
}
.spool-chip:hover { border-color: #60a5fa; }
.spool-chip.has-spool { border-color: rgba(59, 130, 246, 0.65); }
.spool-chip-dot { width: 8px; height: 8px; border-radius: 50%; border: 1px solid rgba(255,255,255,0.35); flex-shrink: 0; }

/* Interactive Ender touchscreen matching X2D screen-hit mini-overlay */
.screen-hotspot {
  position: absolute;
  left: 72%;
  top: 76%;
  width: 24%;
  height: 19%;
  border-radius: 6px;
  border: 1.5px solid rgba(148, 163, 184, 0.32);
  background: rgba(10, 14, 20, 0.84);
  color: #F8FAFC;
  cursor: pointer;
  z-index: 5;
  padding: 5px 6px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
  gap: 2px;
  text-align: left;
  box-sizing: border-box;
  font-family: inherit;
  transition: border-color 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;
}
.screen-hotspot:hover {
  border-color: rgba(56, 189, 248, 0.9);
  background: rgba(12, 18, 28, 0.94);
  box-shadow: 0 0 14px rgba(56, 189, 248, 0.32);
}
.scr-mini-top { display: flex; align-items: center; gap: 4px; font-size: 10px; font-weight: 800; line-height: 1.1; width: 100%; }
.scr-mini-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
.scr-mini-line { font-size: 9px; font-weight: 700; color: #CBD5E1; font-variant-numeric: tabular-nums; line-height: 1.15; white-space: nowrap; }

.ender-foot {
  flex-shrink: 0;
  border-top: 1px solid var(--bh-border);
  background: var(--bh-surface-2);
  padding: 7px 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.ef-kpis { display: flex; align-items: center; gap: 10px; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--bh-text-muted); }
.ef-kpi b { color: var(--bh-text); font-weight: 700; }
.ef-prog { flex: 1 1 180px; min-width: 120px; display: flex; flex-direction: column; gap: 3px; }
.ef-prog-top { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; color: var(--bh-text); font-weight: 600; }
.ef-bar { height: 6px; border-radius: 999px; background: rgba(148,163,184,0.2); overflow: hidden; }
.ef-bar-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #3b82f6, #00ae42); transition: width 300ms ease; }
.ef-acts { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; flex: 0 1 auto; }
.ef-acts .ec-cancel-btn { margin-left: 12px; }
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
    touch-action: pan-y;
  }
  .hero-layout {
    flex-direction: column-reverse;
    overflow: hidden;
  }
  .hero-layout.shelf-open {
    overflow: visible;
  }
  .hero-layout:not(.shelf-open) .shelf-drawer {
    flex: 0 0 0px;
    height: 0;
    width: 100%;
    max-width: 100%;
  }
  .hero-layout.shelf-open .shelf-drawer {
    flex: 0 0 auto;
    width: 100%;
    max-width: 100%;
    border-right: none;
    border-top: 1px solid var(--bh-border);
  }
  .shelf-rail-btn { display: none; }
  .shelf-inner { width: 100%; max-width: 100%; transform: none; opacity: 1; }
  .shelf-scroll { max-height: 360px; touch-action: pan-y; -webkit-overflow-scrolling: touch; }
  .stage-pane { touch-action: pan-y; }
  .hero-layout.shelf-open .stage-pane { flex: 0 0 auto; touch-action: pan-y; }
  .hero-layout.shelf-open .ender-hero { height: min(56dvh, 420px); max-height: 56dvh; width: auto; max-width: 100%; }
}
@media (max-width: 680px) {
  ha-card {
    width: calc(100% - 16px) !important;
    max-width: calc(100% - 16px) !important;
    margin: 6px 8px calc(18px + env(safe-area-inset-bottom, 0px)) !important;
  }
  .hdr { padding: 5px 10px; gap: 6px; flex-wrap: nowrap; min-height: 36px; }
  .hdr-title { font-size: 13px; white-space: nowrap; min-width: 0; }
  .hdr-stats-inline { gap: 6px; flex-wrap: nowrap; flex-shrink: 0; }
  .shelf-rack { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .spool-roll-name { font-size: 10px; line-height: 1.18; }
  .ef-acts { width: 100%; justify-content: flex-start; gap: 8px; }
  .ef-acts .pill-btn { min-height: 44px; padding: 0 12px; font-size: 12px; }
  .ef-acts .ec-cancel-btn { margin-left: auto; }
}
@media (pointer: coarse) {
  .ef-acts .pill-btn { min-height: 44px; padding: 0 12px; }
  .ef-acts .ec-cancel-btn { margin-left: 12px; }
}
`;

function _num(st, fallback = null) {
  if (!st || st.state === "unknown" || st.state === "unavailable") return fallback;
  const n = Number(st.state);
  return Number.isFinite(n) ? n : fallback;
}
function _str(st, fallback = "") {
  if (!st || st.state === "unknown" || st.state === "unavailable") return fallback;
  return String(st.state).trim() || fallback;
}

export class BambuEnderCard extends BambuBaseCard {
  constructor() {
    super();
    this._config = {
      prefix: "ender_s1_plus",
      title: "Ender 3 S1 Plus · Klipper",
      mainsail_url: SITE.mainsailUrl,
      moonraker_url: DEFAULT_MOONRAKER_URL,
    };
    this._built = false;
    this._shelfOpen = false;
    this._sharedShelfOpen = false;
    this._shelfState = defaultShelfState();
    this._lastSig = "";
    this._lastActsSig = "";
    this._lastShelfSig = "";
    this._viewMode = "auto";
    this._confirmCancel = false;
    this._cancelTimer = null;
  }

  disconnectedCallback() {
    this._disarmCancel();
    super.disconnectedCallback();
  }

  setSharedShelfOpen(open) {
    this._sharedShelfOpen = Boolean(open);
    this.shadowRoot?.getElementById("ec-spool-drop")?.classList.toggle("is-shared-open", this._sharedShelfOpen);
  }

  setConfig(cfg = {}) {
    this._config = {
      prefix: String(cfg.prefix || "ender_s1_plus").trim(),
      title: String(cfg.title || "Ender 3 S1 Plus · Klipper").trim(),
      mainsail_url: String(cfg.mainsail_url || SITE.mainsailUrl).trim(),
      moonraker_url: String(cfg.moonraker_url || DEFAULT_MOONRAKER_URL).trim().replace(/\/+$/, ""),
    };
    this._lastSig = "";
    if (this._built) {
      const titleEl = this.shadowRoot?.getElementById("ec-title-txt");
      if (titleEl) titleEl.textContent = this._config.title;
      const msFoot = this.shadowRoot?.getElementById("ec-mainsail-foot");
      if (msFoot) msFoot.href = this._config.mainsail_url;
    }
    if (this._hass) this._render();
  }

  getCardSize() { return 10; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) this._buildShell();
    this.syncTheme(hass);
    updateEnderScreenModal(hass);
    const snap = this._readSnapshot();
    const spools = getFullSpools(hass, () => { this._lastSig = ""; this._lastShelfSig = ""; this._render(); });
    const sig = JSON.stringify([
      snap.kind,
      snap.klipperState,
      snap.state,
      Math.round(snap.pct * 10),
      snap.layer,
      snap.totalLayers,
      snap.nozzle != null ? Math.round(snap.nozzle) : null,
      snap.nozzleTarget != null ? Math.round(snap.nozzleTarget) : null,
      snap.bed != null ? Math.round(snap.bed) : null,
      snap.bedTarget != null ? Math.round(snap.bedTarget) : null,
      snap.filename,
      snap.xPos != null ? Math.round(snap.xPos) : null,
      snap.yPos != null ? Math.round(snap.yPos) : null,
      snap.zPos != null ? Math.round(snap.zPos * 10) : null,
      snap.spoolId,
      snap.spoolShort,
      snap.runout,
      spools.length,
      this._viewMode,
      hass?.themes?.darkMode === false,
    ]);
    if (sig !== this._lastSig) {
      this._lastSig = sig;
      this._render(snap, spools);
    }
  }

  _entity(eid) { return this._hass?.states?.[eid] || null; }

  _readSnapshot() {
    const snap = readEnderSnapshot(this._hass, this._config.prefix);
    let spoolShort = snap.spoolId ? `#${snap.spoolId}` : "Drop Spool";
    let spoolColor = "";
    const inv = getFullSpools(this._hass);
    if (snap.spoolId && Array.isArray(inv)) {
      const hit = inv.find((s) => Number(s.id) === snap.spoolId);
      if (hit) {
        spoolShort = `#${snap.spoolId} · ${hit.material || "PLA"}`;
        spoolColor = hit.color || "";
      }
    }
    return { ...snap, spoolShort, spoolColor };
  }

  _pickSprite(snap) {
    if (this._viewMode === "idle") return { file: ENDER_ASSETS.empty.file, showHead: true };
    if (this._viewMode === "xy") {
      const x = snap.xPos != null ? snap.xPos : Math.round((snap.pct / 100) * ENDER_BED_MM.x);
      return { file: ENDER_ASSETS.xy.frames[enderXyFrameIndex(x)], showHead: false };
    }
    if (this._viewMode === "z") {
      return { file: ENDER_ASSETS.z.frames[enderZFrameIndex(snap.pct || 50)], showHead: false };
    }
    if (snap.kind === "printing" || snap.kind === "paused") {
      return { file: ENDER_ASSETS.z.frames[enderZFrameIndex(snap.pct)], showHead: false };
    }
    if (snap.online && snap.state.includes("home")) {
      return { file: ENDER_ASSETS.xy.frames[enderXyFrameIndex(snap.xPos ?? 150)], showHead: false };
    }
    return { file: ENDER_ASSETS.empty.file, showHead: true };
  }

  _buildScreenTooltipHtml(snap) {
    const fT = (v, u) => (v != null ? `${Math.round(v)}${u}` : "—");
    const layerTxt = snap.totalLayers ? `${snap.layer ?? 0}/${snap.totalLayers}` : (snap.layer != null ? `${snap.layer}` : "—");
    return `
      <div class="stt-hdr">
        <div style="min-width:0;flex:1;">
          <div>Ender 3 S1 Plus Touchscreen</div>
          <div style="font-size:10.5px;font-weight:600;color:var(--bh-text-subtle);margin-top:2px;">
            ${snap.kind === "printing" || snap.kind === "paused" ? `${escHtml(snap.stateLabel)} · ${snap.pct.toFixed(0)}%` : (snap.kind === "psu_off" ? "PSU OFF · MCU STANDBY" : (snap.kind === "error" ? `FAULT · ${escHtml(snap.stateLabel.toUpperCase())}` : (snap.online ? "IDLE · READY" : "PI OFFLINE")))} · Click for thermals &amp; controls
          </div>
        </div>
      </div>
      ${snap.kind === "printing" || snap.kind === "paused" ? (() => {
        const liveE = extractLiveEnderPrint(this._hass, this._config.prefix);
        const remTxt = liveE && liveE.rem_ms > 0 && liveE.eta_ms
          ? `${fmtDurMs(liveE.rem_ms)} left (est. ${fmtFinishEta(liveE.eta_ms)})`
          : "—";
        return `
        <div class="stt-row"><span class="stt-lbl">Job</span><span class="stt-val">${escHtml(snap.filename || "Active Print")}</span></div>
        <div class="stt-row"><span class="stt-lbl">Layer / ETA</span><span class="stt-val">${escHtml(layerTxt)} · ${escHtml(remTxt)}</span></div>
        <div class="stt-sep"></div>
      `;
      })() : ""}
      <div class="stt-row"><span class="stt-lbl">Nozzle / Bed</span><span class="stt-val">${fT(snap.nozzle, snap.nozzleUnit)} / ${fT(snap.bed, snap.bedUnit)}</span></div>
      <div class="stt-row"><span class="stt-lbl">X / Y / Z</span><span class="stt-val">${snap.xPos != null ? `${Math.round(snap.xPos)} / ${Math.round(snap.yPos ?? 0)} / ${(snap.zPos ?? 0).toFixed(1)} mm` : "—"}</span></div>
      <div class="stt-sep"></div>
      <div class="stt-row"><span class="stt-lbl">MCU / RAM</span><span class="stt-val">${snap.mcuLoad != null ? `${snap.mcuLoad}%` : "—"} · ${snap.memPct != null ? `${snap.memPct.toFixed(0)}%` : "—"}</span></div>
      <div class="stt-row"><span class="stt-lbl">Filament Sensor</span><span class="stt-val ${snap.runout === "on" ? "ok" : snap.runout === "off" ? "warn" : ""}">${snap.runout === "on" ? "Loaded" : snap.runout === "off" ? "Empty" : "—"}</span></div>
    `;
  }

  async _assignSpool(spoolId, force = false) {
    if (!force && isEnderPrintActive(this._hass, this._config.prefix)) {
      showToast("Ender S1+ spool swaps are blocked while a print is active", { type: "error" });
      return;
    }
    try {
      await assignEnderSpoolWithMove(this._hass, spoolId, this._config.moonraker_url, { allowEmpty: force === true });
      this.addTimeout(() => { this._lastSig = ""; this._lastShelfSig = ""; this._render(); }, 500);
    } catch (err) {
      showToast(`Failed setting Ender spool (${err.message || "error"})`, { type: "error" });
    }
  }

  _disarmCancel() {
    this._confirmCancel = false;
    if (this._cancelTimer) {
      clearTimeout(this._cancelTimer);
      this._cancelTimer = null;
    }
    this._syncCancelButton();
  }

  _syncCancelButton() {
    const btn = this.shadowRoot?.getElementById("ec-cancel-btn");
    if (!btn) return;
    btn.classList.toggle("danger", this._confirmCancel);
    btn.textContent = this._confirmCancel ? "Tap again to cancel" : "Cancel";
    btn.setAttribute("aria-label", this._confirmCancel ? "Tap again to cancel Ender print" : "Cancel Ender print");
  }

  async _pressButton(suffix, okMsg = "") {
    const eid = `button.${this._config.prefix}_${suffix}`;
    if (!this._hass?.states?.[eid]) {
      showToast(`Button unavailable: ${suffix}`, { type: "error" });
      return;
    }
    try {
      await this._hass.callService("button", "press", { entity_id: eid });
      if (okMsg) showToast(okMsg, { type: "info" });
    } catch (err) {
      showToast(`Command failed (${err?.message || suffix})`, { type: "error" });
    }
  }

  _openSpoolPicker(anchorEl, snap, spools) {
    if (snap.kind === "printing" || snap.kind === "paused") {
      showToast("Ender S1+ spool swaps are blocked while a print is active", { type: "error" });
      return;
    }
    const opts = [
      { value: "", label: "Clear / Unload Spool", sublabel: "Clears Moonraker & Spoolman location" },
      ...spools.map((sp) => ({
        value: String(sp.id),
        label: `#${sp.id} · ${sp.label || sp.name || sp.material || "Spool"}`,
        sublabel: `${Math.round(sp.remaining_g || 0)}g · ${sp.material || "PLA"}`,
        color: sp.color || "#3B82F6",
      })),
    ];
    openCustomSelectMenu(anchorEl, opts, snap.spoolId ? String(snap.spoolId) : "", (val) => {
      this._assignSpool(val ? Number(val) : null);
    }, { light: this._hass?.themes?.darkMode === false });
  }

  _toggleShelf(force) {
    const next = typeof force === "boolean" ? force : !this._shelfOpen;
    this._shelfOpen = next;
    hideSpoolTooltip(this.shadowRoot);
    const cardEl = this.shadowRoot?.querySelector("ha-card");
    if (cardEl) cardEl.classList.toggle("shelf-open-card", next);
    const layout = this.shadowRoot?.querySelector(".hero-layout");
    if (layout) layout.classList.toggle("shelf-open", next);
    const rail = this.shadowRoot?.getElementById("btn-es-rail");
    if (rail) {
      rail.setAttribute("aria-label", next ? "Close Spool Shelf" : "Open Spool Shelf");
      rail.innerHTML = `<span class="shelf-rail-lbl">${next ? "Close Spool Shelf" : "Open Spool Shelf"}</span>`;
    }
    const hdrBtn = this.shadowRoot?.getElementById("btn-es-shelf");
    if (hdrBtn) {
      hdrBtn.classList.toggle("accent", next);
      const sp = hdrBtn.querySelector("span");
      if (sp) sp.textContent = next ? "Close Shelf" : "Spool Shelf";
    }
    if (next) this._renderShelfContents(false, true);
  }

  _renderShelfContents(restoreFocus = false, force = false, forceFetch = false) {
    const drawer = this.shadowRoot?.getElementById("es-shelf-drawer");
    if (!drawer || !this._hass) return;
    if (!this._shelfOpen && !force) return;
    const { spools, lastPrints, error } = getRichShelfData(
      this._hass,
      () => { if (this._shelfOpen) this._renderShelfContents(false, false); },
      forceFetch,
    );
    const sig = shelfSignature(spools, this._shelfState, this._hass, error || "");
    if (!force && sig === this._lastShelfSig) return;
    this._lastShelfSig = sig;
    const prevGrid = drawer.querySelector("[data-sh-grid]");
    const prevScrollTop = prevGrid ? prevGrid.scrollTop : 0;
    const prevActive = this.shadowRoot?.activeElement;
    const wasSearchFocused = Boolean(restoreFocus || prevActive?.matches?.("[data-sh-search]"));
    const prevSelStart = (!restoreFocus && prevActive?.matches?.("[data-sh-search]")) ? prevActive.selectionStart : null;
    const prevSelEnd = (!restoreFocus && prevActive?.matches?.("[data-sh-search]")) ? prevActive.selectionEnd : null;
    const { visible, html } = renderSharedShelfInnerHtml(spools, this._shelfState, this._hass, "Spool Shelf", { error });
    drawer.innerHTML = html;
    bindSharedShelfControls(drawer, visible, this._shelfState, this._hass, {
      shadowRoot: this.shadowRoot,
      lastPrints,
      totalCount: spools.length,
      onRerender: (rf) => this._renderShelfContents(rf, true),
      onRetry: () => this._renderShelfContents(false, true, true),
      onAssignEnder: (sid, f) => this._assignSpool(sid, f),
    });
    const nextGrid = drawer.querySelector("[data-sh-grid]");
    if (nextGrid && prevScrollTop > 0) nextGrid.scrollTop = prevScrollTop;
    if (wasSearchFocused) {
      const inp = drawer.querySelector("[data-sh-search]");
      if (inp) {
        inp.focus({ preventScroll: true });
        const s = prevSelStart != null ? prevSelStart : inp.value.length;
        const e = prevSelEnd != null ? prevSelEnd : inp.value.length;
        try { inp.setSelectionRange(s, e); } catch (_) {}
      }
    }
  }

  _buildShell() {
    this._built = true;
    this.applyStyles(ENDER_CSS);
    this.shadowRoot.innerHTML = `
      <ha-card>
        <div class="hdr">
          <div class="hdr-title">
            <span id="ec-title-txt">${escHtml(this._config.title)}</span>
            <span class="badge" id="ec-state-badge">Offline</span>
          </div>
          <div class="hdr-stats-inline">
            <button type="button" class="pill-btn" id="btn-es-shelf" style="height:22px;padding:0 8px;font-size:11px;cursor:pointer;white-space:nowrap;">
              ${mdiIcon("mdi:bookshelf", 13)} <span>Spool Shelf</span>
            </button>
          </div>
        </div>

        <div class="hero-layout">
          <button type="button" class="shelf-rail-btn" id="btn-es-rail" aria-label="Open Spool Shelf">
            <span class="shelf-rail-lbl">Open Spool Shelf</span>
          </button>
          <aside class="shelf-drawer" id="es-shelf-drawer" aria-label="Spool Shelf"></aside>

          <div class="stage-pane">
            <div class="stage-center">
              <div class="ender-hero">
                <img class="ender-img" id="ec-hero-img" src="${escHtml(enderAssetUrl(ENDER_ASSETS.empty.file, ASSETS_BASE))}" alt="Ender 3 S1 Plus" draggable="false" />
                <img class="ender-toolhead" id="ec-toolhead" src="${escHtml(TOOLHEAD_URL)}" style="left:38.5%;" alt="Sprite Toolhead" draggable="false" />
                <div class="spool-drop-zone" id="ec-spool-drop" data-tip="Drag a spool onto the holder or click to load/clear"></div>
                <button type="button" class="spool-chip" id="ec-spool-chip" data-tip="Click to change or clear active Ender spool">
                  <span>Drop Spool</span>
                </button>
                <button type="button" class="screen-hotspot" id="ec-screen-hit" aria-label="Ender Touchscreen Status and Live Thermals">
                  <div class="scr-mini-top"><span class="scr-mini-dot" id="ec-scr-dot" style="background:#64748B;"></span><span id="ec-scr-st">OFFLINE</span></div>
                  <div class="scr-mini-line" id="ec-scr-t1">Noz —</div>
                  <div class="scr-mini-line" id="ec-scr-t2">Bed —</div>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="ender-foot">
          <div class="ef-kpis" id="ec-kpis"></div>
          <div class="ef-prog">
            <div class="ef-prog-top">
              <span id="ec-prog-name" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Offline</span>
              <span id="ec-prog-meta" style="font-variant-numeric:tabular-nums;">—</span>
            </div>
            <div class="ef-bar"><div class="ef-bar-fill" id="ec-bar-fill" style="width:0%"></div></div>
          </div>
          <div class="ef-acts" id="ec-acts"></div>
        </div>
        <div class="spool-tooltip" id="spool-tt"></div>
      </ha-card>
    `;

    this.shadowRoot.getElementById("btn-es-shelf")?.addEventListener("click", () => this._toggleShelf());
    this.shadowRoot.getElementById("btn-es-rail")?.addEventListener("click", () => this._toggleShelf());

    const dz = this.shadowRoot.getElementById("ec-spool-drop");
    const chip = this.shadowRoot.getElementById("ec-spool-chip");
    const bindDrop = (el) => {
      if (!el) return;
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this._openSpoolPicker(el, this._readSnapshot(), getFullSpools(this._hass));
      });
      el.addEventListener("dragover", (ev) => { ev.preventDefault(); dz?.classList.add("is-over"); });
      el.addEventListener("dragleave", () => dz?.classList.remove("is-over"));
      el.addEventListener("drop", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        dz?.classList.remove("is-over");
        const raw = ev.dataTransfer?.getData("text/plain");
        if (raw && /^\d+$/.test(raw.trim())) this._assignSpool(Number(raw.trim()));
      });
    };
    bindDrop(dz);
    bindDrop(chip);

    const scrEl = this.shadowRoot.getElementById("ec-screen-hit");
    if (scrEl) {
      scrEl.addEventListener("mouseenter", (ev) => showSpoolTooltipHtml(this.shadowRoot, ev, this._buildScreenTooltipHtml(this._readSnapshot())));
      scrEl.addEventListener("mousemove", (ev) => moveSpoolTooltip(this.shadowRoot, ev));
      scrEl.addEventListener("mouseleave", () => hideSpoolTooltip(this.shadowRoot));
      scrEl.addEventListener("click", (ev) => {
        ev.stopPropagation();
        hideSpoolTooltip(this.shadowRoot);
        openEnderScreenModal(this._hass, {
          prefix: this._config.prefix,
          mainsail_url: this._config.mainsail_url,
          moonraker_url: this._config.moonraker_url,
          getViewMode: () => this._viewMode,
          setViewMode: (m) => { this._viewMode = m || "auto"; this._lastSig = ""; this._render(); },
        });
      });
    }
    this.syncTheme(this._hass);
  }

  _render(snap = this._readSnapshot(), spools = getFullSpools(this._hass)) {
    if (!this._built) this._buildShell();
    const sprite = this._pickSprite(snap);
    const imgUrl = enderAssetUrl(sprite.file, ASSETS_BASE);
    const xPct = Math.max(0, Math.min(1, (snap.xPos ?? 150) / ENDER_BED_MM.x));
    const headLeftPct = (17 + xPct * 43).toFixed(1);

    const nOff = snap.nozzleTarget == null || snap.nozzleTarget <= (snap.nozzleUnit.includes("F") ? 32.5 : 0.5);
    const bOff = snap.bedTarget == null || snap.bedTarget <= (snap.bedUnit.includes("F") ? 32.5 : 0.5);
    const nozzleTxt = snap.nozzle != null ? `${snap.nozzle.toFixed(0)}${snap.nozzleUnit}` : "—";
    const bedTxt = snap.bed != null ? `${snap.bed.toFixed(0)}${snap.bedUnit}` : "—";
    const layerTxt = snap.totalLayers ? `${snap.layer ?? 0}/${snap.totalLayers}` : snap.layer != null ? `${snap.layer}` : "—";
    const stateBadgeCls = snap.kind === "printing" ? "live" : snap.kind === "paused" ? "warn" : snap.kind === "error" ? "err" : snap.kind === "idle" ? "info" : "";

    const perms = enderActionPermissions(snap);
    const { canPause, canResume, canCancel, canHome: canHomeSafe, canFwRestart } = perms;

    const badge = this.shadowRoot.getElementById("ec-state-badge");
    if (badge) { badge.className = `badge ${stateBadgeCls}`; badge.textContent = snap.stateLabel; }
    const img = this.shadowRoot.getElementById("ec-hero-img");
    if (img && img.src !== imgUrl) img.src = imgUrl;
    const head = this.shadowRoot.getElementById("ec-toolhead");
    if (head) { head.style.display = sprite.showHead ? "" : "none"; head.style.left = `${headLeftPct}%`; }
    const dz = this.shadowRoot.getElementById("ec-spool-drop");
    if (dz) dz.classList.toggle("is-shared-open", this._sharedShelfOpen);
    const chip = this.shadowRoot.getElementById("ec-spool-chip");
    if (chip) {
      chip.classList.toggle("has-spool", Boolean(snap.spoolId));
      chip.innerHTML = `${snap.spoolColor ? `<span class="spool-chip-dot" style="background:${escHtml(snap.spoolColor)}"></span>` : ""}<span>${escHtml(snap.spoolShort)}</span>`;
    }

    const dotCol = snap.kind === "printing" ? "#36E875" : snap.kind === "paused" ? "#FBBF24" : snap.kind === "error" ? "#F87171" : snap.kind === "idle" ? "#38BDF8" : "#64748B";
    const sDot = this.shadowRoot.getElementById("ec-scr-dot");
    if (sDot) sDot.style.background = dotCol;
    const sSt = this.shadowRoot.getElementById("ec-scr-st");
    if (sSt) sSt.textContent = snap.kind === "printing" ? `${snap.pct.toFixed(0)}%` : snap.stateLabel.toUpperCase();
    const sT1 = this.shadowRoot.getElementById("ec-scr-t1");
    if (sT1) sT1.textContent = `Noz ${nozzleTxt}`;
    const sT2 = this.shadowRoot.getElementById("ec-scr-t2");
    if (sT2) sT2.textContent = `Bed ${bedTxt}`;

    const kpis = this.shadowRoot.getElementById("ec-kpis");
    if (kpis) {
      kpis.innerHTML = `
        <span class="ef-kpi">NOZ <b>${escHtml(nozzleTxt)}</b> <span style="opacity:0.65">${nOff ? "Off" : `→${snap.nozzleTarget.toFixed(0)}`}</span></span>
        <span class="ef-kpi">BED <b>${escHtml(bedTxt)}</b> <span style="opacity:0.65">${bOff ? "Off" : `→${snap.bedTarget.toFixed(0)}`}</span></span>
      `;
    }
    const isActiveJob = snap.kind === "printing" || snap.kind === "paused";
    const pName = this.shadowRoot.getElementById("ec-prog-name");
    if (pName) {
      if (isActiveJob) {
        pName.textContent = snap.filename || "Active Print";
      } else if (snap.kind === "psu_off") {
        pName.textContent = "Printer PSU Off · MCU Standby";
      } else if (snap.kind === "error") {
        pName.textContent = snap.faultDetail ? `Fault · ${snap.faultDetail}` : "Klipper Fault";
      } else if (snap.kind === "idle") {
        pName.textContent = snap.state === "complete" && snap.filename ? `Last: ${snap.filename}` : "Idle · Ready to print";
      } else {
        pName.textContent = "Pi Offline · Moonraker unreachable";
      }
    }
    const pMeta = this.shadowRoot.getElementById("ec-prog-meta");
    if (pMeta) {
      if (isActiveJob) {
        const liveE = extractLiveEnderPrint(this._hass, this._config.prefix);
        const etaPart = liveE && liveE.rem_ms > 0 && liveE.eta_ms
          ? ` · ${fmtDurMs(liveE.rem_ms)} left · Done ${fmtFinishEta(liveE.eta_ms)}`
          : " · ETA —";
        pMeta.textContent = `${snap.pct.toFixed(0)}% · L${layerTxt}${etaPart}`;
      } else if (snap.kind === "psu_off") {
        pMeta.textContent = "PSU Off";
      } else if (snap.kind === "error") {
        pMeta.textContent = "Fault";
      } else if (snap.kind === "idle") {
        pMeta.textContent = snap.state === "complete" ? "Complete" : "Ready";
      } else {
        pMeta.textContent = "—";
      }
    }
    const fill = this.shadowRoot.getElementById("ec-bar-fill");
    if (fill) fill.style.width = `${isActiveJob ? snap.pct.toFixed(1) : 0}%`;

    const acts = this.shadowRoot.getElementById("ec-acts");
    const actsSig = JSON.stringify([snap.kind, canPause, canResume, canCancel, canHomeSafe, canFwRestart, this._config.mainsail_url, this._config.prefix]);
    if (acts && actsSig !== this._lastActsSig) {
      this._lastActsSig = actsSig;
      this._disarmCancel();
      acts.innerHTML = `
        ${canFwRestart
          ? `<button type="button" class="pill-btn accent" id="ec-fw-restart" title="Reconnect Klipper MCU after powering Ender back on">FW Restart</button>`
          : (snap.kind === "paused"
            ? `<button type="button" class="pill-btn accent" data-ec-btn="resume_print" ${canResume ? "" : "disabled"}>Resume</button>`
            : `<button type="button" class="pill-btn" data-ec-btn="pause_print" ${canPause ? "" : "disabled"}>Pause</button>`)}
        <button type="button" class="pill-btn" data-ec-btn="home_all_axes" ${canHomeSafe ? "" : "disabled"}>Home</button>
        <a class="pill-btn" id="ec-mainsail-foot" href="${escHtml(this._config.mainsail_url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:var(--bh-info-fg,#60A5FA);border-color:var(--bh-info-bd,rgba(59,130,246,0.4));">Mainsail ↗</a>
        <button type="button" class="pill-btn ec-cancel-btn" id="ec-cancel-btn" data-ec-btn="cancel_print" ${canCancel ? "" : "disabled"}>Cancel</button>
      `;
      acts.querySelectorAll("[data-ec-btn]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const cmd = btn.dataset.ecBtn;
          const liveSnap = this._readSnapshot();
          const livePerms = enderActionPermissions(liveSnap);
          if (cmd === "cancel_print") {
            if (!livePerms.canCancel) {
              this._disarmCancel();
              showToast("No active Ender print to cancel", { type: "info" });
              return;
            }
            if (!this._confirmCancel) {
              this._confirmCancel = true;
              this._syncCancelButton();
              if (this._cancelTimer) clearTimeout(this._cancelTimer);
              this._cancelTimer = setTimeout(() => this._disarmCancel(), 4000);
              return;
            }
            this._disarmCancel();
            this._pressButton("cancel_print", "Cancel sent to Ender S1+");
            return;
          }
          if (cmd === "home_all_axes") {
            if (!livePerms.canHome) {
              showToast("Homing is blocked unless the Ender S1+ is idle", { type: "error" });
              return;
            }
            this._pressButton("home_all_axes", "Homing Ender S1+");
            return;
          }
          if (cmd === "pause_print") {
            if (!livePerms.canPause) return;
            this._pressButton("pause_print", "Pause sent to Ender S1+");
            return;
          }
          if (cmd === "resume_print") {
            if (!livePerms.canResume) return;
            this._pressButton("resume_print", "Resume sent to Ender S1+");
            return;
          }
          this._pressButton(cmd);
        });
      });
      acts.querySelector("#ec-fw-restart")?.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const res = await sendEnderFirmwareRestart(this._hass, this._config.prefix, this._config.moonraker_url);
        showToast(res.message, { type: res.ok ? (res.via === "moonraker" ? "success" : "info") : "error" });
      });
    }

    if (this._shelfOpen) {
      this._renderShelfContents(false, false);
    }
  }
}
