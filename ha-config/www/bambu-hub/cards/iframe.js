import { BambuBaseCard } from "../core/base-card.js";
import {
  IS_TS_HTTPS,
  PREFIX_DEFAULT,
  escHtml,
  evaluateStackAlerts,
  getServiceUrl,
  isLightTheme,
  navigateHaTab,
  renderAlertBannerHtml,
  syncThemeClass,
} from "../core/util.js";

const CARD_CSS = `
:host { display: flex; flex-direction: column; height: calc(100vh - 64px); min-height: 540px; }
        .if-wrap { display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 8px; padding: 8px 10px 10px; box-sizing: border-box; }
        .if-bar {
          display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
          padding: 7px 12px; border: 1px solid var(--bh-border);
          border-radius: 4px; background: var(--bh-surface-1);
        }
        .if-tabs { display: inline-flex; gap: 4px; align-items: center; }
        .if-tab-btn {
          appearance: none; padding: 4px 10px; border-radius: 4px; font-size: var(--bh-fs-sm); font-weight: 700;
          border: 1px solid var(--bh-border); background: transparent; color: var(--bh-text-muted); cursor: pointer; font-family: inherit;
        }
        .if-tab-btn.active {
          border-color: var(--bh-accent-bd, rgba(0,200,77,0.5));
          background: var(--bh-accent-bg, rgba(0,200,77,0.14));
          color: var(--bh-accent-fg, #36E875);
        }
        .if-frame {
          flex: 1; width: 100%; min-height: 460px; border: 1px solid var(--bh-border);
          border-radius: 4px; background: var(--bh-surface-0);
        }
        .if-card-slot {
          flex: 1; width: 100%; min-height: 0; overflow-y: auto;
        }
        @media (max-width: 680px) {
          :host { height: calc(100dvh - 56px); min-height: 440px; }
          .if-wrap { padding: 6px; gap: 6px; }
          .if-bar { padding: 6px 10px; }
          .if-url-code { display: none; }
          .if-frame { min-height: 360px; }
        }
`;

/* =========================================================================
 * 13. <bambu-iframe-v4> — Hybrid LAN / Tailscale HTTPS Service Embed
 * ========================================================================= */
export class BambuIframeCard extends BambuBaseCard {
  constructor() {
    super();
    this._hass = null;
    this._built = false;
    this._lastAlertSig = "";
    this._activeTabIdx = 0;
  }
  setConfig(config) {
    this._config = config || {};
    this._prefix = this._config.printer_prefix || PREFIX_DEFAULT;
    this._activeTabIdx = 0;
    this._built = false;
  }
  getCardSize() { return 10; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 12 }; }

  _getTabs() {
    if (Array.isArray(this._config?.tabs) && this._config.tabs.length) {
      return this._config.tabs;
    }
    return [{
      key: "primary",
      label: this._config?.title || "Service",
      title: this._config?.title || "Service",
      lan_port: Number(this._config?.lan_port || 7912),
      ts_port: Number(this._config?.ts_port || 8444),
    }];
  }

  _applyActiveTab() {
    const tabs = this._getTabs();
    const tab = tabs[this._activeTabIdx] || tabs[0];
    const isCardTab = Boolean(tab.card);
    const svcUrl = isCardTab ? "" : getServiceUrl(Number(tab.lan_port || 7912), Number(tab.ts_port || 8444));
    const titleEl = this.shadowRoot?.getElementById("if-title");
    const urlEl = this.shadowRoot?.getElementById("if-url");
    const badgeEl = this.shadowRoot?.getElementById("if-net-badge");
    const openEl = this.shadowRoot?.getElementById("if-open");
    const frameEl = this.shadowRoot?.getElementById("if-frame");
    const cardSlotEl = this.shadowRoot?.getElementById("if-card-slot");
    if (titleEl) titleEl.textContent = tab.title || tab.label || "Service";
    if (urlEl) {
      urlEl.textContent = svcUrl;
      urlEl.style.display = isCardTab ? "none" : "";
    }
    if (badgeEl) badgeEl.style.display = isCardTab ? "none" : "";
    if (openEl) {
      openEl.href = svcUrl || "#";
      openEl.style.display = isCardTab ? "none" : "";
    }
    if (frameEl) {
      frameEl.style.display = isCardTab ? "none" : "";
      if (!isCardTab && frameEl.src !== svcUrl) frameEl.src = svcUrl;
    }
    if (cardSlotEl) {
      cardSlotEl.style.display = isCardTab ? "block" : "none";
      if (isCardTab) {
        const suffix = window._bambuHubBoot?.suffix || "";
        const tag = `${tab.card}${suffix}`;
        let child = cardSlotEl.firstElementChild;
        if (!child || child.tagName.toLowerCase() !== tag.toLowerCase()) {
          cardSlotEl.innerHTML = "";
          child = document.createElement(tag);
          if (typeof child.setConfig === "function") child.setConfig(tab.card_config || {});
          cardSlotEl.appendChild(child);
        }
        if (this._hass) child.hass = this._hass;
      }
    }
    this.shadowRoot?.querySelectorAll(".if-tab-btn").forEach((b, idx) => {
      b.classList.toggle("active", idx === this._activeTabIdx);
      b.setAttribute("aria-pressed", idx === this._activeTabIdx ? "true" : "false");
    });
  }

  set hass(hass) {
    this._hass = hass;
    const tabs = this._getTabs();
    const cur = tabs[this._activeTabIdx] || tabs[0];
    const svcUrl = getServiceUrl(Number(cur.lan_port || 7912), Number(cur.ts_port || 8444));
    const alerts = evaluateStackAlerts(hass, this._prefix);
    const light = isLightTheme(hass);
    const alertSig = JSON.stringify({ alerts, light });

    if (!this._built) {
      this._built = true;
      this.applyStyles(CARD_CSS);
      const tabSwitchHtml = tabs.length > 1
        ? `<div class="if-tabs" role="tablist">${tabs.map((t, idx) => `<button type="button" class="if-tab-btn ${idx === this._activeTabIdx ? "active" : ""}" data-if-idx="${idx}" aria-pressed="${idx === this._activeTabIdx ? "true" : "false"}">${escHtml(t.label || t.title || `Tab ${idx + 1}`)}</button>`).join("")}</div>`
        : "";
      this.shadowRoot.innerHTML = `
        <div class="if-wrap">
          <div id="if-alerts"></div>
          <div class="if-bar">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              ${tabSwitchHtml}
              <b id="if-title" style="font-size:var(--bh-fs-md);color:var(--bh-text);">${escHtml(cur.title || cur.label || "Service")}</b>
              <span id="if-net-badge" class="badge ${IS_TS_HTTPS ? "info" : "live"}">${IS_TS_HTTPS ? "TAILSCALE HTTPS" : "HOME LAN"}</span>
              <code id="if-url" class="if-url-code" style="font-size:var(--bh-fs-sm);color:var(--bh-text-muted);">${escHtml(svcUrl)}</code>
            </div>
            <a id="if-open" class="pill-btn" href="${escHtml(svcUrl)}" target="_blank" rel="noopener" style="text-decoration:none;">Open in New Tab ↗</a>
          </div>
          <iframe id="if-frame" class="if-frame" src="${escHtml(svcUrl)}" allow="clipboard-read; clipboard-write"></iframe>
          <div id="if-card-slot" class="if-card-slot" style="display:none;"></div>
        </div>
      `;
      this.shadowRoot.querySelectorAll(".if-tab-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          this._activeTabIdx = Number(btn.dataset.ifIdx) || 0;
          this._applyActiveTab();
        });
      });
    }

    if (alertSig !== this._lastAlertSig) {
      this._lastAlertSig = alertSig;
      const alEl = this.shadowRoot.getElementById("if-alerts");
      if (alEl) {
        alEl.innerHTML = renderAlertBannerHtml(alerts, light);
        alEl.style.display = alerts.length ? "block" : "none";
        alEl.querySelectorAll(".bh-alert-nav").forEach((btn) => {
          btn.addEventListener("click", () => navigateHaTab(btn.dataset.nav));
        });
      }
    }
    this.syncTheme(hass);
    syncThemeClass(this.shadowRoot.querySelector(".if-wrap"), hass);
    const activeCard = this.shadowRoot.getElementById("if-card-slot")?.firstElementChild;
    if (activeCard && this.shadowRoot.getElementById("if-card-slot")?.style.display !== "none") {
      activeCard.hass = hass;
    }
  }
}
