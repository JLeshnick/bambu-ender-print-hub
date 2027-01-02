import { setApiHass } from "./api.js";
import { applySharedStyles } from "./styles.js";
import { syncThemeClass } from "./util.js";
import { installDataTips } from "./tip.js";

export class BambuBaseCard extends HTMLElement {
  constructor() {
    super();
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._hass = null;
    this._bhListeners = [];
    this._bhIntervals = [];
    this._bhTimeouts = [];
    installDataTips(this);
  }

  getGridOptions() {
    return { columns: "full", rows: "auto", min_columns: 6 };
  }

  applyStyles(extraCss = "") {
    applySharedStyles(this.shadowRoot, extraCss);
    this.syncTheme();
  }

  syncTheme(hass = this._hass) {
    const h = hass || this._hass || document.querySelector("home-assistant")?.hass;
    if (h?.auth) setApiHass(h);
    syncThemeClass(this.shadowRoot?.querySelector("ha-card") || this, h);
  }

  listen(target, type, fn, opts) {
    if (!target || typeof target.addEventListener !== "function") return fn;
    target.addEventListener(type, fn, opts);
    this._bhListeners.push([target, type, fn, opts]);
    return fn;
  }

  addInterval(fn, ms) {
    const id = setInterval(fn, ms);
    this._bhIntervals.push(id);
    return id;
  }

  addTimeout(fn, ms) {
    const id = setTimeout(fn, ms);
    this._bhTimeouts.push(id);
    return id;
  }

  clearTrackedTimers() {
    while (this._bhIntervals.length) clearInterval(this._bhIntervals.pop());
    while (this._bhTimeouts.length) clearTimeout(this._bhTimeouts.pop());
  }

  disconnectedCallback() {
    while (this._bhListeners.length) {
      const [target, type, fn, opts] = this._bhListeners.pop();
      try { target.removeEventListener(type, fn, opts); } catch (_) {}
    }
    this.clearTrackedTimers();
  }
}
