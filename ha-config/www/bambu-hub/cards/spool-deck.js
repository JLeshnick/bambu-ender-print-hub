import { BambuBaseCard } from "../core/base-card.js";
import { getFullSpools, triggerSpoolmanRefresh } from "../core/api.js";
import { getEnderActiveSpoolId } from "../core/printer-filter.js";
import {
  PREFIX_DEFAULT,
  escHtml,
  getPrintColors,
  getTagPresets,
  navigateHaTab,
  syncThemeClass,
} from "../core/util.js";

const CARD_CSS = `
ha-card { width: calc(100% - 24px) !important; max-width: calc(100% - 24px) !important; margin: 12px 12px 20px !important; box-sizing: border-box; }
@media (max-width: 680px) { ha-card { width: calc(100% - 16px) !important; max-width: calc(100% - 16px) !important; margin: 12px 8px calc(18px + env(safe-area-inset-bottom, 0px)) !important; } }
.deck { padding: 12px 16px 14px; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(230px, 100%), 1fr)); gap: 10px; }
      .slot { padding: 9px 11px; background: var(--secondary-background-color, #111419); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); border-radius: 3px; }
      .slot-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; margin-bottom: 7px; }
      .swatch { width: 13px; height: 28px; border-radius: 2px; flex-shrink: 0; }
      .slot-id { font-size: var(--bh-fs-xs); color: var(--secondary-text-color, #8B939F); font-weight: 600; }
      .slot-name { font-size: var(--bh-fs-md); font-weight: 600; color: var(--primary-text-color, #EEF2F6); margin-top: 1px; word-break: break-word; }
      .slot-pct { font-size: var(--bh-fs-md); font-weight: 700; color: var(--primary-text-color, #EEF2F6); }
      .meter-track { height: 6px; background: var(--input-fill-color, rgba(255,255,255,0.08)); border-radius: 2px; overflow: hidden; }
      .meter-fill { height: 100%; border-radius: 2px; }
      .slot-meta { display: flex; justify-content: space-between; font-size: var(--bh-fs-sm); color: var(--secondary-text-color, #8B939F); margin-top: 5px; }
`;

/* =========================================================================
 * 5. <bambu-spools-v4> — Real-Color Loaded Spool Gauges + Active Feed Badge
 * ========================================================================= */
export class BambuSpoolDeck extends BambuBaseCard {
  constructor() { super();
    this.shadowRoot.addEventListener("click", (ev) => { const b = ev.target?.closest?.(".nav-ha-tab"); if (b?.dataset?.tab) navigateHaTab(b.dataset.tab); }); this._hass = null; this._lastSig = ""; }
  setConfig(config) { this._config = config || {}; getTagPresets(this._config); this._prefix = this._config.printer_prefix || PREFIX_DEFAULT; }
  getCardSize() { return 5; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 12 }; }
  connectedCallback() {
    const syncNow = () => { if (this._hass) triggerSpoolmanRefresh(this._hass, false); };
    this.listen(document, "visibilitychange", () => { if (!document.hidden) syncNow(); });
    this.listen(window, "location-changed", syncNow);
    syncNow();
  }
  set hass(hass) {
    this._hass = hass;
    this._render();
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), hass);
  }

  _render() {
    if (!this._hass) return;
    const spEntity = this._hass.states["sensor.spoolman_inventory_stats"];
    const isStale = spEntity?.attributes?.stale === true;
    const staleErr = String(spEntity?.attributes?.error || "");
    const allSpools = getFullSpools(this._hass, () => { this._lastSig = ""; this._render(); });
    const enderSid = getEnderActiveSpoolId(this._hass);
    const isLoaded = (s) => Boolean(s.assigned || (enderSid && Number(s.id) === enderSid));
    const storage = allSpools.filter((s) => !isLoaded(s));
    const loadedCnt = allSpools.length - storage.length;
    const totStorageG = storage.reduce((a, s) => a + (Number(s.remaining_g) || 0), 0);

    const sig = `${spEntity?.state}:${isStale}:${staleErr}:${JSON.stringify(storage)}`;
    if (sig === this._lastSig) return;
    this._lastSig = sig;

    const cardsHtml = storage.length ? storage.map((sl) => {
      const pc = getPrintColors({ colors: sl.colors, color: sl.color, filament: sl.label });
      const low = sl.remaining_g < 150;
      const kMeta = [sl.pa_nozzle ? `${sl.pa_nozzle}mm` : "", sl.pa_calibrated_at || ""].filter(Boolean).join(" ");
      const kStr = [sl.k_value_left != null ? `KL ${sl.k_value_left}` : "", sl.k_value_right != null ? `KR ${sl.k_value_right}` : "", kMeta].filter(Boolean).join(" · ");
      return `
        <div class="slot">
          <div class="slot-top">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;">
              <span class="swatch" style="background:${pc.bg};border:1px solid ${pc.borderColor};"></span>
              <div style="min-width:0;">
                <div class="slot-id">#${escHtml(sl.id)} ${sl.material ? `· <span style="color:var(--primary-text-color);">${escHtml(sl.material)}</span>` : ""}</div>
                <div class="slot-name">${escHtml(sl.label)}</div>
              </div>
            </div>
            <div style="text-align:right;flex-shrink:0;">
              ${low ? `<span class="badge warn">LOW</span>` : ""}
              <div class="slot-pct">${sl.pct}%</div>
            </div>
          </div>
          <div class="meter-track"><div class="meter-fill" style="width:${sl.pct}%;background:${low ? "#F59E0B" : pc.bg};"></div></div>
          <div class="slot-meta">
            <span>${sl.remaining_g} g / ${sl.initial_g} g</span>
            <span>${escHtml(kStr || (sl.location && sl.location !== "Unassigned" ? sl.location : "In Storage"))}</span>
          </div>
        </div>
      `;
    }).join("") : `<div style="padding:18px;text-align:center;color:${isStale ? "var(--bh-warn-fg,#FBBF24)" : "var(--secondary-text-color)"};font-size:var(--bh-fs-sm);">${allSpools.length === 0 ? (isStale ? `Spoolman unavailable${staleErr ? ` (${escHtml(staleErr)})` : ""} — could not load active spools.` : "Spoolman returned no active spools.") : "All active Spoolman spools are currently loaded in AMS / External feeds."}</div>`;

    this.syncTheme();
    this.applyStyles(CARD_CSS);
    this.shadowRoot.innerHTML = `
      
      <ha-card>
        <div class="hdr">
          <div class="hdr-title">
            <span>Filaments in Storage (Unloaded)</span>
            <span class="badge">${storage.length} IN STORAGE · ${(totStorageG / 1000).toFixed(2)} kg</span>
            <span class="badge info">${loadedCnt} LOADED</span>
            ${isStale ? `<span class="badge warn" data-tip="${escHtml(staleErr)}">STALE</span>` : ""}
          </div>
          <button type="button" class="pill-btn accent nav-ha-tab" data-tab="spoolman" style="cursor:pointer;">Open Spools →</button>
        </div>
        ${isStale ? `<div style="padding:6px 14px;background:rgba(245,158,11,0.14);border-bottom:1px solid rgba(245,158,11,0.45);color:var(--bh-warn-fg,#FBBF24);font-size:var(--bh-fs-xs);font-weight:600;">Showing cached spool data${staleErr ? ` (${escHtml(staleErr)})` : ""} — retrying on next poll.</div>` : ""}
        <div class="deck">${cardsHtml}</div>
      </ha-card>
    `;
  }
}

