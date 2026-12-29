import { BambuBaseCard } from "../core/base-card.js";
import {
  PREFIX_DEFAULT,
  evaluateStackAlerts,
  isLightTheme,
  navigateHaTab,
  renderAlertBannerHtml,
} from "../core/util.js";

/* =========================================================================
 * 12. <bambu-alert-banner-v4> — Global Failure Banner Across All Views
 * ========================================================================= */
export class BambuAlertBannerCard extends BambuBaseCard {
  constructor() {
    super();
    this._hass = null;
    this._lastSig = "";
    this._prefix = PREFIX_DEFAULT;
  }
  setConfig(config) {
    this._config = config || {};
    this._prefix = this._config.printer_prefix || PREFIX_DEFAULT;
    this._syncVisibility(false);
  }
  connectedCallback() {
    this._syncVisibility(Boolean(this._hasAlerts));
  }
  getCardSize() { return 0; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }
  _syncVisibility(hasAlerts) {
    this._hasAlerts = Boolean(hasAlerts);
    this.style.display = hasAlerts ? "block" : "none";
    const huiCard = this.parentElement?.tagName === "HUI-CARD" ? this.parentElement : null;
    if (huiCard) huiCard.style.display = hasAlerts ? "" : "none";
    const secHost = huiCard?.getRootNode?.()?.host;
    if (secHost && secHost.tagName === "HUI-GRID-SECTION") {
      const cardCount = secHost.shadowRoot?.querySelectorAll("hui-card").length || 0;
      if (cardCount <= 1) {
        secHost.style.display = hasAlerts ? "" : "none";
        const huiSec = secHost.parentElement?.tagName === "HUI-SECTION"
          ? secHost.parentElement
          : secHost.closest?.("hui-section");
        if (huiSec) huiSec.style.display = hasAlerts ? "" : "none";
      }
    }
  }
  set hass(hass) {
    this._hass = hass;
    const alerts = evaluateStackAlerts(hass, this._prefix);
    const light = isLightTheme(hass);
    const sig = JSON.stringify({ alerts, light });
    this._syncVisibility(alerts.length > 0);
    if (sig === this._lastSig) return;
    this._lastSig = sig;
    if (!alerts.length) {
      this.applyStyles();
    this.shadowRoot.innerHTML = "";
      return;
    }
    this.applyStyles();
    this.shadowRoot.innerHTML = `${renderAlertBannerHtml(alerts, light)}`;
    this.shadowRoot.querySelectorAll(".bh-alert-nav").forEach((btn) => {
      btn.addEventListener("click", () => navigateHaTab(btn.dataset.nav));
    });
  }
}

