import { SITE } from "../core/site-config.js";
import { BambuBaseCard } from "../core/base-card.js";
import {
  PRINTER_IDS,
  getPrinterFilter,
  onPrinterFilterChange,
  printerFilterPillsHtml,
  wirePrinterFilterPills,
} from "../core/printer-filter.js";
import { DEFAULT_MOONRAKER_URL } from "../core/spool-shelf-shared.js";
import { extractLiveEnderPrint, readEnderSnapshot } from "../core/ender-state.js";
import { readX2dSnapshot } from "../core/x2d-state.js";
import { PREFIX_DEFAULT, extractLivePrint, fmtFinishEta } from "../core/util.js";
import { updateCameraModal } from "../modal/camera-modal.js";
import { updatePrintModal } from "../modal/print-modal.js";
import { updateScreenModal } from "../modal/screen-modal.js";
import { updateEnderScreenModal } from "../modal/ender-screen-modal.js";

const HUB_CSS = `
  :host {
    display: block;
    width: 100%;
    position: relative;
    --bh-hub-card-h: calc(100dvh - 134px);
  }
  .ph-top-bar {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 6px 12px 0;
    box-sizing: border-box;
    min-height: 32px;
  }
  .ph-top-bar .bh-pf-group {
    background: var(--bh-surface-2, rgba(24,28,36,0.92));
  }
  .ph-shell { position: relative; display: flex; align-items: stretch; width: 100%; min-width: 0; }
  .ph-grid { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; width: 100%; }
  .ph-slot { min-width: 0; width: 100%; }
  .ph-slot[hidden] { display: none !important; }
`;

export class BambuPrinterHubCard extends BambuBaseCard {
  constructor() {
    super();
    this._config = {};
    this._hass = null;
    this._printerFilter = getPrinterFilter();
    this._unsubPf = null;
    this._built = false;
    this._x2dEl = null;
    this._enderEl = null;
    this._lastPillSig = "";
  }

  get _activePrinter() {
    return this._printerFilter === PRINTER_IDS.ENDER_S1_PLUS
      ? PRINTER_IDS.ENDER_S1_PLUS
      : PRINTER_IDS.X2D;
  }

  setConfig(config) {
    this._config = config || {};
    if (this._built) {
      this._x2dEl?.setConfig?.(this._config.x2d || {});
      this._enderEl?.setConfig?.(this._config.ender || { mainsail_url: SITE.mainsailUrl, moonraker_url: DEFAULT_MOONRAKER_URL });
    }
  }

  getCardSize() { return 10; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 12 }; }

  connectedCallback() {
    if (!this._built) this._build();
    this._syncFilter();
    this._unsubPf = onPrinterFilterChange((f) => { this._printerFilter = f; this._syncFilter(); });
  }

  disconnectedCallback() {
    if (typeof this._unsubPf === "function") { this._unsubPf(); this._unsubPf = null; }
    super.disconnectedCallback();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) this._build();
    const active = this._activePrinter;
    if (active === PRINTER_IDS.X2D) {
      if (this._x2dEl) this._x2dEl.hass = hass;
      if (document.querySelector(".bh-scr-modal-overlay")) updateEnderScreenModal(hass);
    } else {
      if (this._enderEl) this._enderEl.hass = hass;
      if (document.querySelector(".bh-cam-modal-overlay")) updateCameraModal(hass);
      if (document.querySelector(".bh-scr-modal-overlay")) updateScreenModal(hass);
    }
    if (document.getElementById("bambu-print-modal-host")) updatePrintModal(hass);
    const nextSig = this._pillSummarySig();
    if (nextSig !== this._lastPillSig) {
      this._lastPillSig = nextSig;
      this._syncFilter();
    }
    this.syncTheme(hass);
  }

  _pillLabels() {
    if (!this._hass) return {};
    const xPrefix = this._config?.x2d?.printer_prefix || PREFIX_DEFAULT;
    const ePrefix = this._config?.ender?.prefix || "ender_s1_plus";
    const xSnap = readX2dSnapshot(this._hass, xPrefix);
    const xLive = extractLivePrint(this._hass, xPrefix);
    const eSnap = readEnderSnapshot(this._hass, ePrefix);
    const eLive = extractLiveEnderPrint(this._hass, ePrefix);
    let xLbl = "X2D";
    if (xLive) {
      const eta = xLive.rem_ms > 0 ? ` · ${fmtFinishEta(xLive.eta_ms)}` : "";
      xLbl = xLive.isPaused ? `X2D · Paused` : `X2D · ${Math.round(xLive.progress)}%${eta}`;
    } else if (xSnap.present && xSnap.kind === "offline") {
      xLbl = "X2D · Offline";
    } else if (xSnap.kind === "failed") {
      xLbl = "X2D · Failed";
    } else if (xSnap.kind === "finished") {
      xLbl = "X2D · Done";
    }
    let eLbl = "S1+";
    if (eLive) {
      const eta = eLive.rem_ms > 0 && eLive.eta_ms ? ` · ${fmtFinishEta(eLive.eta_ms)}` : "";
      eLbl = eLive.isPaused ? `S1+ · Paused` : `S1+ · ${Math.round(eLive.progress)}%${eta}`;
    } else if (eSnap.online && eSnap.kind === "error") {
      eLbl = `S1+ · ${eSnap.stateLabel}`;
    } else if (eSnap.kind === "psu_off") {
      eLbl = "S1+ · PSU Off";
    } else if (!eSnap.online && this._hass.states?.[`sensor.${ePrefix}_current_print_state`]) {
      eLbl = "S1+ · Offline";
    }
    return {
      [PRINTER_IDS.X2D]: xLbl,
      [PRINTER_IDS.ENDER_S1_PLUS]: eLbl,
    };
  }

  _pillSummarySig() {
    const lbls = this._pillLabels();
    return `${this._activePrinter}|${lbls[PRINTER_IDS.X2D] || ""}|${lbls[PRINTER_IDS.ENDER_S1_PLUS] || ""}`;
  }

  _build() {
    this._built = true;
    this.applyStyles(HUB_CSS);
    this.shadowRoot.innerHTML = `
      <div class="ph-top-bar" id="ph-pf-slot"></div>
      <div class="ph-shell">
        <div class="ph-grid" id="ph-grid">
          <div class="ph-slot" id="ph-x2d-slot"></div>
          <div class="ph-slot" id="ph-ender-slot"></div>
        </div>
      </div>
    `;
    const tagSuffix = this.tagName.toLowerCase().endsWith("-dev") ? "-dev" : "";
    this._x2dEl = document.createElement(`bambu-ams-graphic-v4${tagSuffix}`);
    this._enderEl = document.createElement(`bambu-ender-card-v4${tagSuffix}`);
    this._x2dEl?.setConfig?.(this._config.x2d || {});
    this._enderEl?.setConfig?.(this._config.ender || { mainsail_url: SITE.mainsailUrl, moonraker_url: DEFAULT_MOONRAKER_URL });
    if (this._hass) { this._x2dEl.hass = this._hass; this._enderEl.hass = this._hass; }
    this.shadowRoot.getElementById("ph-x2d-slot")?.appendChild(this._x2dEl);
    this.shadowRoot.getElementById("ph-ender-slot")?.appendChild(this._enderEl);
    this._syncFilter();
  }

  _syncFilter() {
    const slot = this.shadowRoot?.getElementById("ph-pf-slot");
    if (slot) {
      const labels = this._pillLabels();
      slot.innerHTML = printerFilterPillsHtml(this._activePrinter, {
        ariaLabel: "Select printer view",
        includeAll: false,
        labels,
      });
      this._lastPillSig = `${this._activePrinter}|${labels[PRINTER_IDS.X2D] || ""}|${labels[PRINTER_IDS.ENDER_S1_PLUS] || ""}`;
      wirePrinterFilterPills(slot, (f) => { this._printerFilter = f; this._syncVisibility(); });
    }
    this._syncVisibility();
  }

  _syncVisibility() {
    const active = this._activePrinter;
    const xSlot = this.shadowRoot?.getElementById("ph-x2d-slot");
    const eSlot = this.shadowRoot?.getElementById("ph-ender-slot");
    if (xSlot) xSlot.hidden = active === PRINTER_IDS.ENDER_S1_PLUS;
    if (eSlot) eSlot.hidden = active !== PRINTER_IDS.ENDER_S1_PLUS;
    if (this._hass) {
      if (active === PRINTER_IDS.ENDER_S1_PLUS && this._enderEl) this._enderEl.hass = this._hass;
      else if (this._x2dEl) this._x2dEl.hass = this._hass;
    }
  }
}
