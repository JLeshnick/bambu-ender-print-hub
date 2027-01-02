import { TEMP_UNIT, IS_CELSIUS } from "../core/site-config.js";
import { extractLiveEnderPrint } from "../core/ender-state.js";
import { BambuBaseCard } from "../core/base-card.js";
import { openPrintModal } from "../modal/print-modal.js";
import {
  PREFIX_DEFAULT,
  attachChartTouchScrub,
  detectMaterial,
  computeTelemetryBounds,
  escHtml,
  extractLivePrint,
  fmtAxisTick,
  fmtClock,
  fmtFinishEta,
  fmtDateInput,
  fmtDurMs,
  getPrintColors,
  getTagPresets,
  getTelemetrySeriesDefs,
  getEnderTelemetrySeriesDefs,
  getCombinedTelemetrySeriesDefs,
  hexToRgba,
  isTouchDevice,
  isVeryDark,
  openCustomSelectMenu,
  sampleAt,
  syncThemeClass,
  mdiIcon,
} from "../core/util.js";
import {
  fetchTelemetryHistory,
  loadPrintTimeline,
} from "../core/api.js";
import {
  getPrinterFilter,
  matchesPrinterFilter,
  normalizePrinterFilter,
  onPrinterFilterChange,
  printerFilterPillsHtml,
  wirePrinterFilterPills,
} from "../core/printer-filter.js";

/* =========================================================================
 * 2. <bambu-telemetry-v4> — Pure SVG All-Time & Date-Selectable Thermals,
 *    AMS Humidity/Temp, Cooling Fans + Real-Color Clickable Print Bars
 * ========================================================================= */
export class BambuTelemetryExplorer extends BambuBaseCard {
  constructor() {
    super();
    this._hass = null;
    this._config = {};
    this._rangeKey = "24h";
    this._pickedDate = fmtDateInput(new Date());
    this._customZoom = null;
    this._showTargets = false;
    this._showFans = false;
    this._tQuery = "";
    this._tStatus = "All";
    this._tTag = "All";
    this._tMat = "All";
    this._tFil = "All";
    this._hidden = new Set();
    this._seriesData = {};
    this._dryingSpans = [];
    this._prints = [];
    this._allPrints = [];
    this._firstPrintMs = Date.now() - 8 * 86400 * 1000;
    this._resolutionLabel = "RAW HIGH-RES";
    this._loading = false;
    this._lastFetchKey = "";
    this._lastFetchAt = 0;
    this._lastBannerSig = "";
    this._lastDropdownSig = "";
    this._printFocusOpts = [];
    this._selectedPrintFocus = "";
    this._lastObservedW = 0;
    this._paneMeta = {};
    this._hoverTs = null;
    this._hoverPane = null;
    this._hoverIsTouch = false;
    this._dragStartX = null;
    this._dragCurX = null;
    this._dragPane = null;
    this._rafHover = null;
    this._ro = null;
    this._printerFilter = getPrinterFilter();
    this._unsubPf = null;
  }

  setConfig(config) {
    this._config = config || {};
    this._prefix = this._config.printer_prefix || PREFIX_DEFAULT;
    this._compact = this._config.mode === "compact";
    this._rangeKey = this._config.default_range || (this._compact ? "4h" : "24h");
    this._showFans = Boolean(this._config.show_fans);
    this._showTargets = Boolean(this._config.show_targets);
    this._mergeAms = Boolean(this._config.merge_ams_humidity);
    this._fixedPrinter = this._config.fixed_printer ? normalizePrinterFilter(this._config.fixed_printer) : null;
    if (this._fixedPrinter) this._printerFilter = this._fixedPrinter;
    this._buildDOM();
  }

  getCardSize() { return this._compact ? 6 : 12; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 12 }; }

  connectedCallback() {
    this._onFocusPrint = (ev) => { if (ev?.detail?.printId) this._focusPrintById(ev.detail.printId); };
    this.listen(window, "bambu-focus-print", this._onFocusPrint);
    this._attachResizeObserver();
    this._checkStoredFocusPrint();
    this.listen(document, "visibilitychange", () => { if (!document.hidden && this._hass) this._fetchData(false); });
    this.listen(window, "location-changed", () => { if (this._hass) this._fetchData(false); });
    this._unsubPf = onPrinterFilterChange((f) => {
      if (this._fixedPrinter) return;
      this._printerFilter = f;
      this._applyPrinterFilterToPrints();
      this._syncPfPills();
      this._lastFetchKey = "";
      if (this._hass) this._fetchData(true);
    });
  }

  disconnectedCallback() {
    if (typeof this._unsubPf === "function") { this._unsubPf(); this._unsubPf = null; }
    super.disconnectedCallback();
    window.removeEventListener("bambu-focus-print", this._onFocusPrint);
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    if (this._rafHover) { cancelAnimationFrame(this._rafHover); this._rafHover = null; }
  }

  _attachResizeObserver() {
    if (!this._root || this._ro) return;
    this._ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || 0);
      if (w > 200 && Math.abs(w - this._lastObservedW) >= 4) {
        this._lastObservedW = w;
        this._renderAllPanes();
      }
    });
    this._ro.observe(this._root);
  }

  _buildFetchKey(sMs, eMs) {
    return `${sMs}_${Math.floor(eMs / 30000)}_${this._showTargets}_${this._showFans}_${this._printerFilter || "all"}`;
  }

  _isLiveWindow(sMs, eMs, now = Date.now()) {
    // Treat preset ranges AND date-picker "Today" (which contains `now`) as live;
    // windows that have already ended (past dates, zoomed old prints) never refetch.
    if (this._customZoom) return eMs >= now - 60000;
    return sMs <= now && eMs >= now - 60000;
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (!this._root) this._buildDOM();
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), hass);
    this._updateLiveBanner();
    const [sMs, eMs] = this._getWindowBounds();
    const key = this._buildFetchKey(sMs, eMs);
    const now = Date.now();
    const isLiveWindow = this._isLiveWindow(sMs, eMs, now);
    if (first || (key !== this._lastFetchKey && !isLiveWindow) || (now - this._lastFetchAt > 15000 && isLiveWindow)) {
      this._fetchData();
    }
  }

  _syncPfPills() {
    const slot = this.shadowRoot?.getElementById("tel-pf-slot");
    if (!slot) return;
    slot.innerHTML = printerFilterPillsHtml(this._printerFilter, { ariaLabel: "Filter telemetry by printer" });
    wirePrinterFilterPills(slot, (f) => {
      this._printerFilter = f;
      this._applyPrinterFilterToPrints();
      this._lastFetchKey = "";
      if (this._hass) this._fetchData(true);
    });
  }

  _applyPrinterFilterToPrints() {
    this._prints = (this._allPrints || []).filter((p) => matchesPrinterFilter(p.printer_id, this._printerFilter));
  }

  _getSeriesDefs() {
    const f = this._printerFilter || "all";
    const d = f === "ender_s1_plus"
      ? getEnderTelemetrySeriesDefs("ender_s1_plus")
      : f === "x2d"
      ? getTelemetrySeriesDefs(this._prefix)
      : getCombinedTelemetrySeriesDefs(this._prefix, "ender_s1_plus");
    if (this._mergeAms) {
      const hum = d.ams.find((s) => s.id.endsWith("_ams_1_humidity"));
      d.thermals = d.thermals.map((s) => ({ ...s, axis: "left" }));
      if (hum) d.thermals.push({ ...hum, axis: "right" });
    }
    return d;
  }

  _getWindowBounds() {
    if (this._customZoom) return [this._customZoom.startMs, this._customZoom.endMs];
    const now = Date.now();
    if (this._rangeKey === "date" && this._pickedDate) {
      const [y, m, d] = this._pickedDate.split("-").map(Number);
      const start = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
      const endOfDay = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
      return [start, Math.max(start + 3600000, endOfDay)];
    }
    const mapH = { "1h": 1, "4h": 4, "12h": 12, "24h": 24, "3d": 72, "7d": 168, "30d": 720, "90d": 2160 };
    if (mapH[this._rangeKey]) return [now - mapH[this._rangeKey] * 3600 * 1000, now];
    if (this._rangeKey === "all") return [Math.min(this._firstPrintMs - 2 * 3600 * 1000, now - 24 * 3600 * 1000), now];
    return [now - 24 * 3600 * 1000, now];
  }

  _buildDOM() {
    const title = this._config.title || (this._compact ? `Live Thermals & Active Print Timeline (${TEMP_UNIT})` : `Environment, Thermals & Print History Explorer (${TEMP_UNIT})`);
    const compactControls = Boolean(this._compact || this._config.compact_controls);
    const presets = Array.isArray(this._config.presets) && this._config.presets.length
      ? this._config.presets
      : (compactControls
        ? [["1h", "1H"], ["4h", "4H"], ["12h", "12H"], ["24h", "24H"]]
        : [["4h", "4H"], ["12h", "12H"], ["24h", "24H"], ["3d", "3D"], ["7d", "7D"], ["30d", "30D"], ["90d", "90D"], ["all", "ALL"]]);

    const hTherm = Number(this._config.chart_height) > 120 ? Number(this._config.chart_height) : (this._compact ? 235 : 275);
    const hAms = 215;
    const hFans = 175;

    const TEL_CSS = `${compactControls ? "" : "ha-card { width: calc(100% - 24px) !important; max-width: calc(100% - 24px) !important; margin: 8px 12px 20px !important; height: auto !important; min-height: 0 !important; box-sizing: border-box; } @media (max-width: 680px) { ha-card { width: calc(100% - 16px) !important; max-width: calc(100% - 16px) !important; margin: 6px 8px 18px !important; } }"}

      .tel-mob-only { display: none; }
      @media (max-width: 680px) {
        .tel-mob-only { display: inline-flex; }
        .tel-filters-wrap.mob-collapsed { display: none !important; }
        .tel-filter-btn { width: auto !important; flex: 1 1 46%; min-width: 110px; }
        #tf-q { width: 100% !important; flex: 1 1 100% !important; }
        #print-select-btn { width: 100% !important; max-width: 100% !important; }
        .tb-group-wrap { width: 100%; }
        .hdr { padding: 6px 8px; gap: 6px; }
        .hdr-title { font-size: 12.5px; }
        .pane-hdr { padding: 4px 8px; min-height: 0; }
        .pane-title { font-size: 11px; }
        .legend-row { display: none !important; }
        #btn-targets, #btn-fans { display: none !important; }
        #st-thermals { height: 215px !important; }
        #st-ams { height: 195px !important; }
        #st-fans { height: 170px !important; }
      }
    `;
    this.applyStyles(TEL_CSS);
    this.shadowRoot.innerHTML = `
      
      <ha-card id="root">
        <div class="hdr">
          <div class="hdr-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>${escHtml(title)}</span>
            ${!this._compact && !this._fixedPrinter ? `<span id="tel-pf-slot"></span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <div class="btn-group" id="preset-btns">
              ${presets.map(([k, lbl]) => `<button class="tb-btn ${this._rangeKey === k ? "active" : ""}" data-range="${k}">${lbl}</button>`).join("")}
            </div>
            <button class="pill-btn ${this._showTargets ? "active" : ""}" id="btn-targets">Targets</button>
            ${!this._compact ? `<button class="pill-btn ${this._showFans ? "active" : ""}" id="btn-fans">Fans</button>` : ""}
            <button class="pill-btn" id="btn-reset" style="display:none;border-color:rgba(245,158,11,0.65);background:rgba(245,158,11,0.18);color:var(--bh-warn-fg);font-weight:700;">↺ Reset Zoom</button>

          </div>
        </div>

        ${!compactControls ? `
        <div class="toolbar">
          <div class="tb-group-wrap">
            <span style="font-size:var(--bh-fs-sm);color:var(--bh-text-muted);font-weight:600;">DATE:</span>
            <div class="btn-group">
              <button class="tb-btn" id="day-prev">◀</button>
              <button class="tb-btn" id="day-today">Today</button>
              <button class="tb-btn" id="day-next">▶</button>
            </div>
            <input type="date" class="tb-date" id="date-input" value="${this._pickedDate}">
            <button type="button" class="pill-btn tel-mob-only" id="tel-filter-toggle">Filters</button>
          </div>
          <div class="spacer"></div>
          <div class="tb-group-wrap">
            <span style="font-size:var(--bh-fs-sm);color:var(--bh-text-muted);font-weight:600;">PRINT FOCUS:</span>
            <button type="button" class="tb-select" id="print-select-btn" style="min-width:210px;">
              <span id="print-select-lbl" style="white-space:nowrap;">Jump to any print…</span>
              <span style="opacity:0.65;font-size:var(--bh-fs-xs);flex-shrink:0;">▼</span>
            </button>
          </div>
        </div>
        <div class="toolbar tel-filters-wrap mob-collapsed" id="tel-filter-bar" style="gap:6px;align-items:center;flex-wrap:wrap;">
          <input type="text" class="tb-input" id="tf-q" placeholder="Filter print swimlanes…" style="width:175px;flex-shrink:0;">
          <div class="btn-group">
            ${["All", "Success", "Failed", "Cancelled"].map((s) => `<button class="tb-btn ${s === "All" ? "active" : ""}" data-tst="${s}">${s}</button>`).join("")}
          </div>
          <button type="button" class="tb-btn tel-filter-btn" id="tf-tag-btn" style="width:94px;justify-content:space-between;gap:4px;overflow:hidden;"><span id="tf-tag-lbl" style="white-space:nowrap;">All Tags</span><span style="opacity:0.6;font-size:var(--bh-fs-xs);flex-shrink:0;">▼</span></button>
          <button type="button" class="tb-btn tel-filter-btn" id="tf-mat-btn" style="width:118px;justify-content:space-between;gap:4px;overflow:hidden;"><span id="tf-mat-lbl" style="white-space:nowrap;">All Materials</span><span style="opacity:0.6;font-size:var(--bh-fs-xs);flex-shrink:0;">▼</span></button>
          <button type="button" class="tb-btn tel-filter-btn" id="tf-fil-btn" style="width:148px;justify-content:space-between;gap:4px;overflow:hidden;"><span id="tf-fil-lbl" style="white-space:nowrap;">All Filaments</span><span style="opacity:0.6;font-size:var(--bh-fs-xs);flex-shrink:0;">▼</span></button>
          <button type="button" class="pill-btn" id="tf-reset" style="display:none;margin-left:auto;border-color:rgba(245,158,11,0.65);background:rgba(245,158,11,0.18);color:var(--bh-warn-fg);font-weight:700;cursor:pointer;">↺ Reset Filters</button>
        </div>
        ` : ""}

        <div id="live-slot"></div>

        <div class="pane" id="pane-thermals">
          <div class="scrub-bar" id="sb-thermals"></div>
          <div class="pane-hdr">
            <span class="pane-title">${this._mergeAms ? `Dual Extruders, Build Plate, Chamber (${TEMP_UNIT}) &amp; AMS Humidity (%)` : `Dual Extruders, Build Plate &amp; Chamber (${TEMP_UNIT})`}</span>
            <div class="legend-row" id="leg-thermals"></div>
          </div>
          <div class="svg-stage" id="st-thermals" style="height:${hTherm}px;" data-h="${hTherm}">
            <svg class="chart-svg" id="svg-thermals"></svg>
            <div class="tooltip" id="tt-thermals"></div>
          </div>
        </div>

        ${!this._compact ? `
        ${!this._mergeAms ? `
        <div class="pane" id="pane-ams">
          <div class="scrub-bar" id="sb-ams"></div>
          <div class="pane-hdr">
            <span class="pane-title">AMS 2 Pro Humidity (%) & Temperature (${TEMP_UNIT})</span>
            <div class="legend-row" id="leg-ams"></div>
          </div>
          <div class="svg-stage" id="st-ams" style="height:${hAms}px;" data-h="${hAms}">
            <svg class="chart-svg" id="svg-ams"></svg>
            <div class="tooltip" id="tt-ams"></div>
          </div>
        </div>

        ` : ""}
        <div class="pane" id="pane-fans" style="${this._showFans ? "" : "display:none;"}">
          <div class="scrub-bar" id="sb-fans"></div>
          <div class="pane-hdr">
            <span class="pane-title">Cooling & Chamber Airflow (%)</span>
            <div class="legend-row" id="leg-fans"></div>
          </div>
          <div class="svg-stage" id="st-fans" style="height:${hFans}px;" data-h="${hFans}">
            <svg class="chart-svg" id="svg-fans"></svg>
            <div class="tooltip" id="tt-fans"></div>
          </div>
        </div>
        ` : ""}

        <div class="hint-bar">
          <span id="window-label">Loading history…</span>
          <span class="hint-desktop">Drag across chart to zoom · Click any top print bar to focus · Shift+Click bar for media popup</span>
        </div>
      </ha-card>
    `;

    this._root = this.shadowRoot.getElementById("root");
    this._lastBannerSig = "";
    this._lastDropdownSig = "";
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    this._attachResizeObserver();

    this.shadowRoot.querySelectorAll("[data-range]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._rangeKey = btn.dataset.range;
        this._customZoom = null;
        this._syncToolbarUI();
        this._fetchData(true);
      });
    });

    this._syncPfPills();
    this.shadowRoot.getElementById("btn-targets")?.addEventListener("click", () => {
      this._showTargets = !this._showTargets;
      this._syncToolbarUI();
      this._fetchData(true);
    });

    this.shadowRoot.getElementById("btn-fans")?.addEventListener("click", () => {
      this._showFans = !this._showFans;
      const pf = this.shadowRoot.getElementById("pane-fans");
      if (pf) pf.style.display = this._showFans ? "" : "none";
      this._syncToolbarUI();
      this._fetchData(true);
    });

    const updateTelResetBtn = () => {
      const b = this.shadowRoot.getElementById("tf-reset");
      if (b) b.style.display = (this._tQuery || this._tStatus !== "All" || this._tTag !== "All" || this._tMat !== "All" || this._tFil !== "All") ? "inline-flex" : "none";
    };
    this.shadowRoot.getElementById("tf-q")?.addEventListener("input", (ev) => { this._tQuery = ev.target.value.toLowerCase(); updateTelResetBtn(); this._renderAllPanes(); });
    this.shadowRoot.querySelectorAll("[data-tst]").forEach((b) => {
      b.addEventListener("click", () => {
        this._tStatus = b.dataset.tst;
        this.shadowRoot.querySelectorAll("[data-tst]").forEach((x) => x.classList.toggle("active", x === b));
        updateTelResetBtn();
        this._renderAllPanes();
      });
    });
    this.shadowRoot.getElementById("tf-tag-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const presets = getTagPresets(this._config);
      const customTags = [];
      const seen = new Set(presets.map((t) => String(t.name || "").toLowerCase()));
      for (const pr of (this._prints || [])) {
        for (const tg of (Array.isArray(pr?.tags) ? pr.tags : [])) {
          const clean = String(tg || "").trim();
          const low = clean.toLowerCase();
          if (clean && !seen.has(low)) {
            seen.add(low);
            customTags.push(clean);
          }
        }
      }
      customTags.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
      const tagOpts = [
        { value: "All", label: "All Tags", color: "#D8DFE8" },
        ...presets.map((t) => ({ value: t.name, label: t.name, color: t.color })),
        ...customTags.map((t) => ({ value: t, label: t, color: "#00C84D" })),
        { value: "Untagged", label: "Untagged", color: "#9AA3B0" },
      ];
      openCustomSelectMenu(ev.currentTarget, tagOpts, this._tTag, (val) => {
        this._tTag = val;
        const l = this.shadowRoot.getElementById("tf-tag-lbl"); if (l) l.textContent = val === "All" ? "All Tags" : val;
        updateTelResetBtn(); this._renderAllPanes();
      });
    });
    this.shadowRoot.getElementById("tf-mat-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const mats = new Set();
      (this._prints || []).forEach((pr) => String(pr.filament || "").split(",").forEach((s) => {
        const m = detectMaterial(s);
        if (m !== "Other") mats.add(m);
      }));
      openCustomSelectMenu(ev.currentTarget, [
        { value: "All", label: "All Materials" },
        { value: "MULTI_MAT", label: "Multi-Material (2+ Types)", color: "#38BDF8" },
        { value: "MULTI_COL", label: "Multi-Color (2+ Filaments)", color: "#C084FC" },
        ...Array.from(mats).sort().map((m) => ({ value: m, label: m })),
      ], this._tMat, (val) => {
        this._tMat = val;
        const l = this.shadowRoot.getElementById("tf-mat-lbl"); if (l) l.textContent = val === "All" ? "All Materials" : (val === "MULTI_MAT" ? "Multi-Material" : (val === "MULTI_COL" ? "Multi-Color" : val));
        updateTelResetBtn(); this._renderAllPanes();
      });
    });
    this.shadowRoot.getElementById("tf-fil-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const filMap = new Map();
      (this._prints || []).forEach((pr) => {
        const pc = getPrintColors(pr);
        String(pr.filament || "").split(",").map((x) => x.trim()).filter(Boolean).forEach((name, idx) => {
          if (!filMap.has(name)) filMap.set(name, (pc.cols && pc.cols[idx]) || (pc.cols && pc.cols[0]) || "#9AA3B0");
        });
      });
      openCustomSelectMenu(ev.currentTarget, [
        { value: "All", label: "All Filaments", color: "#D8DFE8" },
        ...Array.from(filMap.entries()).sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: "base" })).map(([name, color]) => ({ value: name, label: name, color })),
      ], this._tFil, (val) => {
        this._tFil = val;
        const l = this.shadowRoot.getElementById("tf-fil-lbl"); if (l) l.textContent = val === "All" ? "All Filaments" : val;
        updateTelResetBtn(); this._renderAllPanes();
      });
    });
    this.shadowRoot.getElementById("tf-reset")?.addEventListener("click", () => {
      this._tQuery = ""; this._tStatus = "All"; this._tTag = "All"; this._tMat = "All"; this._tFil = "All";
      const qi = this.shadowRoot.getElementById("tf-q"); if (qi) qi.value = "";
      this.shadowRoot.querySelectorAll("[data-tst]").forEach((x) => x.classList.toggle("active", x.dataset.tst === "All"));
      const st = (id, t) => { const e = this.shadowRoot.getElementById(id); if (e) e.textContent = t; };
      st("tf-tag-lbl", "All Tags"); st("tf-mat-lbl", "All Materials"); st("tf-fil-lbl", "All Filaments");
      updateTelResetBtn(); this._renderAllPanes();
    });
    this.shadowRoot.getElementById("btn-reset")?.addEventListener("click", () => {
      this._customZoom = null;
      this._selectedPrintFocus = "";
      const psl = this.shadowRoot.getElementById("print-select-lbl");
      if (psl) psl.textContent = "Jump to any print…";
      this._syncToolbarUI();
      this._fetchData(true);
    });



    const dateInp = this.shadowRoot.getElementById("date-input");
    if (dateInp) {
      dateInp.addEventListener("change", () => {
        if (!dateInp.value) return;
        this._pickedDate = dateInp.value;
        this._rangeKey = "date";
        this._customZoom = null;
        this._syncToolbarUI();
        this._fetchData(true);
      });
    }

    const shiftDay = (delta) => {
      const base = this._pickedDate ? new Date(this._pickedDate + "T12:00:00") : new Date();
      base.setDate(base.getDate() + delta);
      this._pickedDate = fmtDateInput(base);
      if (dateInp) dateInp.value = this._pickedDate;
      this._rangeKey = "date";
      this._customZoom = null;
      this._syncToolbarUI();
      this._fetchData(true);
    };
    this.shadowRoot.getElementById("day-prev")?.addEventListener("click", () => shiftDay(-1));
    this.shadowRoot.getElementById("day-next")?.addEventListener("click", () => shiftDay(1));
    this.shadowRoot.getElementById("day-today")?.addEventListener("click", () => {
      this._pickedDate = fmtDateInput(new Date());
      if (dateInp) dateInp.value = this._pickedDate;
      this._rangeKey = "date";
      this._customZoom = null;
      this._syncToolbarUI();
      this._fetchData(true);
    });

    this.shadowRoot.getElementById("tel-filter-toggle")?.addEventListener("click", () => {
      const fb = this.shadowRoot.getElementById("tel-filter-bar");
      const btn = this.shadowRoot.getElementById("tel-filter-toggle");
      if (fb) {
        const collapsed = fb.classList.toggle("mob-collapsed");
        btn?.classList.toggle("active", !collapsed);
      }
    });
    const pSelBtn = this.shadowRoot.getElementById("print-select-btn");
    if (pSelBtn) {
      pSelBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const opts = this._printFocusOpts?.length ? this._printFocusOpts : [{ value: "", label: "Jump to any print…" }];
        openCustomSelectMenu(pSelBtn, opts, this._selectedPrintFocus || "", (val) => {
          this._selectedPrintFocus = val;
          const hit = opts.find((o) => String(o.value) === String(val));
          const lbl = this.shadowRoot.getElementById("print-select-lbl");
          if (lbl) lbl.textContent = hit ? hit.label : "Jump to any print…";
          if (!val) { this._customZoom = null; this._syncToolbarUI(); this._fetchData(true); }
          else this._focusPrintById(val);
        });
      });
    }

    ["thermals", "ams", "fans"].forEach((pane) => {
      const svg = this.shadowRoot.getElementById(`svg-${pane}`);
      if (svg) this._bindSvgEvents(svg, pane);
    });
  }

  _checkStoredFocusPrint() {
    try {
      const pid = window.localStorage.getItem("bambu_focus_print_id");
      if (pid && !this._compact) {
        window.localStorage.removeItem("bambu_focus_print_id");
        loadPrintTimeline().then((tl) => {
          this._allPrints = tl.prints || []; this._applyPrinterFilterToPrints();
          this._focusPrintById(pid);
        });
      }
    } catch (_) {}
  }

  _getLiveJobs() {
    const liveX2d = this._printerFilter !== "ender_s1_plus" ? extractLivePrint(this._hass, this._prefix) : null;
    const liveEnder = this._printerFilter !== "x2d" ? extractLiveEnderPrint(this._hass) : null;
    return [liveX2d, liveEnder].filter(Boolean);
  }

  _focusPrintById(pid) {
    const liveJobs = this._getLiveJobs();
    const target = liveJobs.find((j) => String(j.id) === String(pid)) || (this._prints || []).find((p) => String(p.id) === String(pid));
    if (!target) return;
    const pad = Math.max(10 * 60000, Math.round(((target.eta_ms || target.end_ms) - target.start_ms) * 0.08));
    this._customZoom = {
      startMs: target.start_ms - pad,
      endMs: (target.isLive ? Math.max(Date.now(), target.eta_ms || Date.now()) : target.end_ms) + pad,
      label: target.name,
    };
    this._selectedPrintFocus = String(pid);
    const psHit = (this._printFocusOpts || []).find((o) => String(o.value) === String(pid));
    const psl = this.shadowRoot.getElementById("print-select-lbl");
    if (psl && psHit) psl.textContent = psHit.label;
    this._syncToolbarUI();
    this._fetchData(true);
  }

  _syncToolbarUI() {
    this.shadowRoot.querySelectorAll("[data-range]").forEach((btn) => {
      btn.classList.toggle("active", !this._customZoom && btn.dataset.range === this._rangeKey);
    });
    this.shadowRoot.getElementById("btn-targets")?.classList.toggle("active", this._showTargets);
    this.shadowRoot.getElementById("btn-fans")?.classList.toggle("active", this._showFans);
    const rst = this.shadowRoot.getElementById("btn-reset");
    if (rst) rst.style.display = this._customZoom ? "" : "none";
  }

  _updateLiveBanner() {
    const slot = this.shadowRoot.getElementById("live-slot");
    if (!slot || !this._hass) return;
    const liveJobs = this._getLiveJobs();
    const drying = this._hass.states[`binary_sensor.${this._prefix}_ams_1_drying`]?.state === "on";
    const dryRem = parseFloat(this._hass.states[`sensor.${this._prefix}_ams_1_remaining_drying_time`]?.state || "0");
    const stats = this._hass.states["sensor.x2d_print_log_stats"];
    const lastP = stats?.attributes?.last_print || "None";
    const lastD = stats?.attributes?.last_date || "";

    const sig = liveJobs.length
      ? `L:${liveJobs.map((live) => `${live.id}:${live.name}:${live.status}:${live.progress}:${live.curLayer}:${live.totLayer}:${live.stage}:${live.duration || ""}:${live.rem_ms || 0}`).join("|")}`
      : `I:${drying}:${dryRem.toFixed(1)}:${lastP}:${lastD}:${(this._prints || []).length}`;
    if (sig === this._lastBannerSig) return;
    this._lastBannerSig = sig;

    if (liveJobs.length) {
      slot.innerHTML = liveJobs.map((live) => {
        const etaStr = live.rem_ms > 0 && live.eta_ms ? fmtFinishEta(live.eta_ms) : "—";
        const lyrStr = live.totLayer > 0 ? `Layer ${live.curLayer}/${live.totLayer}` : live.stage;
        const nozPart = live.activeNozzle ? ` · Noz ${escHtml(live.activeNozzle)}` : "";
        const timeParts = [live.duration ? escHtml(live.duration) : "", `ETA ${etaStr}`].filter(Boolean).join(" · ");
        const printerTag = liveJobs.length > 1 ? ` · ${live.id === "LIVE_ENDER" ? "S1+" : "X2D"}` : "";
        return `
        <div class="live-banner ${live.isPaused ? "paused" : ""}" style="${liveJobs.length > 1 ? "margin-bottom:6px;" : ""}">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge ${live.isPaused ? "warn" : "live"}"><span class="dot-pulse"></span>${escHtml(live.status)}${printerTag}</span>
            <b style="color:var(--primary-text-color);">${escHtml(live.name)}</b>
            <span style="color:var(--secondary-text-color, #9AA3B0);">· ${escHtml(lyrStr)}${nozPart}${live.filament ? ` · ${escHtml(live.filament)}` : ""}</span>
          </div>
          <div class="prog-wrap">
            <div class="prog-track"><div class="prog-fill" style="width:${live.progress}%;${live.isPaused ? "background:#F59E0B;" : ""}"></div></div>
            <b style="color:var(--primary-text-color, #EEF2F6);">${live.progress}%</b>
            <span style="color:var(--secondary-text-color, #9AA3B0);">(${timeParts})</span>
            <div class="live-actions">
              <button class="pill-btn accent btn-zoom-live" data-live-id="${escHtml(live.id)}" style="padding:3px 8px;font-size:var(--bh-fs-sm);">Focus Live</button>
              <button class="pill-btn info btn-inspect-live" data-live-id="${escHtml(live.id)}" style="padding:3px 8px;font-size:var(--bh-fs-sm);">Live 3D &amp; G-Code ↗</button>
            </div>
          </div>
        </div>
      `;
      }).join("");
      slot.querySelectorAll(".btn-zoom-live").forEach((btn) => {
        btn.addEventListener("click", () => this._focusPrintById(btn.dataset.liveId));
      });
      slot.querySelectorAll(".btn-inspect-live").forEach((btn) => {
        btn.addEventListener("click", () => {
          const lid = btn.dataset.liveId;
          const curLive = this._getLiveJobs().find((j) => String(j.id) === String(lid));
          if (curLive) openPrintModal(this._hass, this._prefix, curLive, "model3d");
        });
      });
    } else {
      const dryHtml = drying
        ? `<span class="badge warn">AMS DRYING ACTIVE${dryRem > 0 ? ` · ${dryRem.toFixed(1)}h left` : ""}</span>`
        : "";
      slot.innerHTML = `
        <div class="live-banner idle-strip">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${dryHtml}
            <span>Last logged job: <b style="color:var(--primary-text-color, #D8DFE8);">${escHtml(lastP)}</b>${lastD && lastD !== "-" ? ` (${escHtml(lastD)})` : ""}</span>
          </div>
          <span>${(this._prints || []).length} all-time prints indexed</span>
        </div>
      `;
    }
  }

  _populatePrintDropdown() {
    const pBtn = this.shadowRoot.getElementById("print-select-btn");
    if (!pBtn) return;
    const liveJobs = this._getLiveJobs();
    const sig = `${this._prints.length}:${this._prints[0]?.id || ""}:${liveJobs.map((l) => l.id + l.name + l.progress).join("|")}`;
    if (sig === this._lastDropdownSig) return;
    this._lastDropdownSig = sig;

    const opts = [{ value: "", label: `Jump to any print (${this._prints.length})…` }];
    for (const live of liveJobs) {
      const pTag = live.id === "LIVE_ENDER" ? "S1+" : "X2D";
      opts.push({ value: String(live.id), label: `● LIVE ${pTag}: ${live.name} (${live.progress}%)`, color: "#00C84D" });
    }
    for (const p of this._prints.slice(0, 200)) {
      const dt = new Date(p.start_ms).toLocaleDateString([], { month: "short", day: "numeric" });
      const flag = p.status === "Success" ? "" : ` [${p.status.toUpperCase()}]`;
      const pc = getPrintColors(p);
      opts.push({
        value: String(p.id),
        label: `#${p.id} · ${String(p.name || "Untitled")}${flag}`,
        sublabel: `${dt} · ${p.duration} · ${p.weight_g}g`,
        swatch: pc.primary,
        color: p.status === "Failed" ? "#E05252" : (p.status === "Cancelled" ? "#E5A00D" : ""),
      });
    }
    this._printFocusOpts = opts;
    const lbl = this.shadowRoot.getElementById("print-select-lbl");
    if (lbl && !this._selectedPrintFocus) lbl.textContent = opts[0].label;
  }

  async _fetchData(force = false) {
    if (!this._hass || (this._loading && !force)) return;
    this._loading = true;
    try {
      const tl = await loadPrintTimeline(force);
      this._allPrints = tl.prints || []; this._applyPrinterFilterToPrints();
      if (tl.first_print_ms) this._firstPrintMs = tl.first_print_ms;
      this._populatePrintDropdown();
      this._checkStoredFocusPrint();

      const [startMs, endMs] = this._getWindowBounds();
      const queryEndMs = Math.min(endMs, Date.now());
      const spanMs = Math.max(60000, queryEndMs - startMs);
      this._lastFetchKey = this._buildFetchKey(startMs, endMs);
      this._lastFetchAt = Date.now();

      const defs = this._getSeriesDefs();
      const activeDefs = [...defs.thermals];
      if (!this._compact && !this._mergeAms) activeDefs.push(...defs.ams);
      if (!this._compact && this._showFans) activeDefs.push(...defs.fans);

      const entityIds = [];
      activeDefs.forEach((d) => {
        entityIds.push(d.id);
        if (this._showTargets && d.targetId) entityIds.push(d.targetId);
      });
      const telRes = await fetchTelemetryHistory(this._hass, this._prefix, startMs, endMs, entityIds, {
        includeDrying: true,
        maxBuckets: 560,
      });
      this._dryingSpans = telRes.dryingSpans;
      this._resolutionLabel = telRes.resolutionLabel;
      this._seriesData = telRes.seriesData;

      this._updateLiveBanner();
      this._renderLegends();
      this._renderAllPanes();
    } finally {
      this._loading = false;
    }
  }

  _renderLegends() {
    const defs = this._getSeriesDefs();
    const buildLeg = (elId, list) => {
      const el = this.shadowRoot.getElementById(elId);
      if (!el) return;
      el.innerHTML = list.map((s) => {
        const pts = this._seriesData[s.id] || [];
        const curState = parseFloat(this._hass?.states[s.id]?.state ?? "");
        let statTxt = Number.isFinite(curState) ? `${curState.toFixed(1)}${s.unit}` : "—";
        if (pts.length) {
          let mx = -Infinity;
          for (const p of pts) { const hi = p.max !== undefined ? p.max : p.v; if (hi > mx) mx = hi; }
          if (Number.isFinite(mx)) statTxt += ` · pk ${mx.toFixed(0)}${s.unit}`;
        }
        const off = this._hidden.has(s.id) ? "off" : "";
        return `
          <span class="leg-item ${off}" data-eid="${s.id}">
            <span class="leg-swatch" style="background:${s.color};"></span>
            <span>${escHtml(s.name)}</span>
            <span class="leg-val">${statTxt}</span>
          </span>
        `;
      }).join("");
      el.querySelectorAll(".leg-item").forEach((item) => {
        item.addEventListener("click", () => {
          const eid = item.dataset.eid;
          if (this._hidden.has(eid)) this._hidden.delete(eid);
          else this._hidden.add(eid);
          this._renderLegends();
          this._renderAllPanes();
        });
      });
    };
    buildLeg("leg-thermals", defs.thermals);
    if (!this._compact) {
      if (!this._mergeAms) buildLeg("leg-ams", defs.ams);
      if (this._showFans) buildLeg("leg-fans", defs.fans);
    }
  }

  _getVisiblePrints(startMs, endMs) {
    const list = [];
    for (const live of this._getLiveJobs()) {
      if ((live.eta_ms || live.end_ms) >= startMs && live.start_ms <= endMs) list.push(live);
    }
    for (const p of this._prints || []) {
      if (!(p.end_ms >= startMs && p.start_ms <= endMs)) continue;
      if (!this._compact) {
        if (this._tStatus !== "All" && p.status !== this._tStatus) continue;
        const pt = Array.isArray(p.tags) ? p.tags : [];
        if (this._tTag === "Untagged" && pt.length > 0) continue;
        if (this._tTag !== "All" && this._tTag !== "Untagged" && !pt.some((tg) => tg.toLowerCase() === this._tTag.toLowerCase())) continue;
        if (this._tMat !== "All") {
          const fp = String(p.filament || "").split(",").map((x) => x.trim()).filter(Boolean);
          if (this._tMat === "MULTI_COL" && fp.length < 2) continue;
          if (this._tMat === "MULTI_MAT") {
            const ms = new Set(fp.map((s) => detectMaterial(s)));
            if (ms.size < 2) continue;
          } else if (this._tMat !== "MULTI_COL" && !String(p.filament || "").toUpperCase().includes(this._tMat)) continue;
        }
        if (this._tFil !== "All") {
          const fp = String(p.filament || "").split(",").map((x) => x.trim().toLowerCase());
          if (!fp.includes(this._tFil.toLowerCase())) continue;
        }
        if (this._tQuery && !`${p.name} ${p.filament} #${p.id}`.toLowerCase().includes(this._tQuery)) continue;
      }
      list.push(p);
    }
    return list;
  }

  _renderAllPanes() {
    if (!this._root) return;
    const [startMs, endMs] = this._getWindowBounds();
    const wLbl = this.shadowRoot.getElementById("window-label");
    if (wLbl) {
      const prefix = this._customZoom ? `Focused: ${this._customZoom.label} · ` : "";
      wLbl.textContent = `${prefix}${fmtClock(startMs, true)}  →  ${fmtClock(endMs, true)} (${fmtDurMs(endMs - startMs)})`;
    }
    const defs = this._getSeriesDefs();
    this._paneMeta = {};
    this._renderSvgPane("thermals", defs.thermals, startMs, endMs, { dualAxis: this._mergeAms, showPrintTrack: true, fixedMin: IS_CELSIUS ? 10 : 50, leftMin: IS_CELSIUS ? 10 : 50, rightMin: 0, rightMax: 60, leftUnit: TEMP_UNIT, rightUnit: "%", rightColor: "#22D3EE" });
    if (!this._compact) {
      if (!this._mergeAms) this._renderSvgPane("ams", defs.ams, startMs, endMs, { dualAxis: true, showPrintTrack: true, showDrying: true, leftMin: 0, leftMax: 50, rightMin: 60, rightMax: 130 });
      if (this._showFans) this._renderSvgPane("fans", defs.fans, startMs, endMs, { dualAxis: false, showPrintTrack: false, fixedMin: 0, fixedMax: 100 });
    }
    this._updateHoverElements();
  }

  _renderSvgPane(paneName, seriesList, startMs, endMs, opts = {}) {
    const stage = this.shadowRoot.getElementById(`st-${paneName}`);
    const svg = this.shadowRoot.getElementById(`svg-${paneName}`);
    if (!stage || !svg) return;

    const rawW = stage.clientWidth || stage.getBoundingClientRect().width || 800;
    const rawH = Math.round(stage.clientHeight || stage.getBoundingClientRect().height || 0);
    const W = Math.max(280, Math.floor(rawW));
    const H = rawH > 60 ? rawH : parseInt(stage.dataset.h || "240", 10);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

    const isNarrow = W < 540;
    const trackH = opts.showPrintTrack ? (isNarrow ? 20 : 24) : 4;
    const padL = isNarrow ? 40 : 48;
    const padR = isNarrow ? (opts.dualAxis ? 38 : 16) : (opts.dualAxis ? 48 : 16);
    const padT = trackH + (isNarrow ? 6 : 8);
    const padB = isNarrow ? 28 : 24;
    const plotW = Math.max(80, W - padL - padR);
    const plotH = Math.max(50, H - padT - padB);
    const spanMs = Math.max(1000, endMs - startMs);
    const xOf = (ts) => padL + ((ts - startMs) / spanMs) * plotW;

    const computeBounds = (defs, fMin, fMax) =>
      computeTelemetryBounds(defs, this._seriesData, this._hidden, startMs, endMs, fMin, fMax, this._showTargets);

    let leftBounds, rightBounds;
    if (opts.dualAxis) {
      leftBounds = computeBounds(seriesList.filter((s) => s.axis !== "right"), opts.leftMin, opts.leftMax);
      rightBounds = computeBounds(seriesList.filter((s) => s.axis === "right"), opts.rightMin, opts.rightMax);
    } else {
      leftBounds = computeBounds(seriesList, opts.fixedMin, opts.fixedMax);
    }

    const yOf = (val, bounds) => {
      const [mn, mx] = bounds;
      const ratio = (val - mn) / Math.max(1e-6, mx - mn);
      return padT + plotH - Math.max(0, Math.min(1, ratio)) * plotH;
    };

    const defsParts = [];
    const parts = [];
    const clipId = `clip-${paneName}`;
    defsParts.push(`<clipPath id="${clipId}"><rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}"/></clipPath>`);

    if (opts.showPrintTrack) {
      parts.push(`<rect x="${padL}" y="2" width="${plotW}" height="19" rx="2" fill="var(--bh-lane-bg, rgba(255,255,255,0.03))" stroke="var(--bh-lane-border, rgba(255,255,255,0.16))" stroke-width="1"/>`);
    }

    const visPrints = this._getVisiblePrints(startMs, endMs);
    visPrints.forEach((p, idx) => {
      const x1 = Math.max(padL, xOf(p.start_ms));
      const x2 = Math.min(padL + plotW, xOf(p.end_ms));
      const barW = Math.max(4, x2 - x1);
      const pc = getPrintColors(p);
      let barFill = pc.primary;
      if (pc.dispCols.length > 1) {
        const gid = `pgrad-${paneName}-${idx}`;
        const stops = pc.dispCols.map((c, ci) => `<stop offset="${Math.round((ci / (pc.dispCols.length - 1)) * 100)}%" stop-color="${c}"/>`).join("");
        defsParts.push(`<linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="0">${stops}</linearGradient>`);
        barFill = `url(#${gid})`;
      }

      const bandCol = isVeryDark(pc.cols[0]) ? "#64748B" : pc.cols[0];
      parts.push(`<rect x="${x1.toFixed(1)}" y="${padT}" width="${barW.toFixed(1)}" height="${plotH}" fill="${hexToRgba(bandCol, p.isLive ? 0.12 : 0.07)}"/>`);
      parts.push(`<line x1="${x1.toFixed(1)}" y1="${padT}" x2="${x1.toFixed(1)}" y2="${padT + plotH}" stroke="${hexToRgba(bandCol, 0.30)}" stroke-width="1"/>`);

      if (p.isLive && p.eta_ms > p.end_ms) {
        const xEta = Math.min(padL + plotW, xOf(p.eta_ms));
        if (xEta > x2 + 2) {
          const ew = xEta - x2;
          parts.push(`<rect x="${x2.toFixed(1)}" y="${padT}" width="${ew.toFixed(1)}" height="${plotH}" fill="rgba(0,200,77,0.05)"/>`);
          parts.push(`<line x1="${xEta.toFixed(1)}" y1="2" x2="${xEta.toFixed(1)}" y2="${padT + plotH}" stroke="rgba(0,224,85,0.55)" stroke-width="1" stroke-dasharray="4 3"/>`);
          if (opts.showPrintTrack) parts.push(`<rect x="${x2.toFixed(1)}" y="4" width="${ew.toFixed(1)}" height="15" rx="2" fill="none" stroke="rgba(0,224,85,0.55)" stroke-dasharray="4 3"/>`);
        }
      }

      if (opts.showPrintTrack) {
        const labelClip = `pclip-${paneName}-${idx}`;
        const prefix = p.isLive ? "● LIVE: " : (p.status !== "Success" ? "[!] " : "");
        const accentStrip = p.status === "Failed" ? "#E05252" : (p.status === "Cancelled" ? "#E5A00D" : "");
        parts.push(`
          <g class="pbar-hit" data-pid="${escHtml(p.id)}">
            <rect class="pbar-fill" x="${x1.toFixed(1)}" y="3" width="${barW.toFixed(1)}" height="17" rx="2" fill="${barFill}" fill-opacity="0.88" stroke="${pc.borderColor}" stroke-width="1"/>
            ${accentStrip ? `<rect x="${x1.toFixed(1)}" y="3" width="3" height="17" fill="${accentStrip}"/>` : ""}
            ${barW >= 46 ? `
              <clipPath id="${labelClip}"><rect x="${(x1 + 5).toFixed(1)}" y="3" width="${Math.max(1, barW - 9).toFixed(1)}" height="17"/></clipPath>
              <text x="${(x1 + 6).toFixed(1)}" y="15" fill="${pc.textColor}" font-size="10.5" font-weight="700" clip-path="url(#${labelClip})">${escHtml(prefix + p.name)}</text>
            ` : ""}
          </g>
        `);
      }
    });

    if (opts.showDrying && this._dryingSpans.length) {
      for (const [ds, de] of this._dryingSpans) {
        if (de < startMs || ds > endMs) continue;
        const x1 = Math.max(padL, xOf(ds));
        const x2 = Math.min(padL + plotW, xOf(de));
        const dw = Math.max(2, x2 - x1);
        parts.push(`<rect x="${x1.toFixed(1)}" y="${padT}" width="${dw.toFixed(1)}" height="${plotH}" fill="rgba(251,191,36,0.08)"/>`);
        parts.push(`<rect x="${x1.toFixed(1)}" y="${padT}" width="${dw.toFixed(1)}" height="2" fill="#FBBF24"/>`);
      }
    }

    const ySteps = 4;
    for (let i = 0; i <= ySteps; i++) {
      const y = padT + (plotH * i) / ySteps;
      parts.push(`<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="var(--bh-grid-line, rgba(255,255,255,0.06))" stroke-width="1"/>`);
      const lVal = leftBounds[1] - ((leftBounds[1] - leftBounds[0]) * i) / ySteps;
      const unitStr = opts.leftUnit || (opts.dualAxis ? "%" : (seriesList[0]?.unit || ""));
      parts.push(`<text x="${padL - 7}" y="${(y + 4).toFixed(1)}" fill="var(--secondary-text-color, #8B939F)" font-size="11" text-anchor="end">${Math.round(lVal)}${escHtml(unitStr)}</text>`);
      if (opts.dualAxis && rightBounds) {
        const rVal = rightBounds[1] - ((rightBounds[1] - rightBounds[0]) * i) / ySteps;
        parts.push(`<text x="${padL + plotW + 7}" y="${(y + 4).toFixed(1)}" fill="${opts.rightColor || "var(--bh-warn-fg, #D4A74A)"}" font-size="11" text-anchor="start">${Math.round(rVal)}${escHtml(opts.rightUnit || "°")}</text>`);
      }
    }

    const xTicks = isNarrow
      ? Math.max(2, Math.min(4, Math.floor(plotW / 92)))
      : Math.max(4, Math.min(9, Math.floor(plotW / 115)));
    for (let i = 0; i <= xTicks; i++) {
      const ts = startMs + (spanMs * i) / xTicks;
      const x = padL + (plotW * i) / xTicks;
      parts.push(`<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" stroke="var(--bh-axis-line, rgba(255,255,255,0.04))" stroke-width="1"/>`);
      const anchor = i === 0 ? "start" : (i === xTicks ? "end" : "middle");
      parts.push(`<text x="${x.toFixed(1)}" y="${padT + plotH + (isNarrow ? 18 : 17)}" fill="#8B939F" font-size="${isNarrow ? 10 : 11}" text-anchor="${anchor}">${escHtml(fmtAxisTick(ts, spanMs))}</text>`);
    }

    const now = Date.now();
    if (now >= startMs && now <= endMs - 30000) {
      const xn = xOf(now);
      parts.push(`<line x1="${xn.toFixed(1)}" y1="${padT}" x2="${xn.toFixed(1)}" y2="${padT + plotH}" stroke="rgba(255,255,255,0.35)" stroke-width="1" stroke-dasharray="3 3"/>`);
    }

    parts.push(`<g clip-path="url(#${clipId})">`);
    for (const s of seriesList) {
      if (this._hidden.has(s.id)) continue;
      const bounds = opts.dualAxis && s.axis === "right" ? rightBounds : leftBounds;
      const pts = this._seriesData[s.id] || [];
      if (this._showTargets && s.targetId && this._seriesData[s.targetId]?.length) {
        const tpts = this._seriesData[s.targetId];
        // Step-after (zero-order hold) shelves only while heater target is active (> 35°F / > 2°C)
        const segs = [];
        for (let i = 0; i < tpts.length; i++) {
          const cur = tpts[i];
          if (!(cur.v > 35)) continue;
          const x1 = xOf(cur.ts);
          const x2 = (i + 1 < tpts.length) ? xOf(tpts[i + 1].ts) : xOf(endMs);
          if (x2 <= x1 + 0.5) continue;
          const y = yOf(cur.v, bounds);
          segs.push(`M${x1.toFixed(1)},${y.toFixed(1)}H${x2.toFixed(1)}`);
          if (i + 1 < tpts.length && tpts[i + 1].v > 35 && Math.abs(tpts[i + 1].v - cur.v) > 0.5) {
            segs.push(`V${yOf(tpts[i + 1].v, bounds).toFixed(1)}`);
          }
        }
        if (segs.length) {
          parts.push(`<path d="${segs.join("")}" fill="none" stroke="${hexToRgba(s.color, 0.58)}" stroke-width="1.35" stroke-dasharray="4 3"/>`);
        }
      }
      if (!pts.length) continue;
      if (pts[0].min !== undefined && pts[0].max !== undefined) {
        const topD = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(pt.ts).toFixed(1)},${yOf(pt.max, bounds).toFixed(1)}`).join("");
        const botD = pts.slice().reverse().map((pt) => `L${xOf(pt.ts).toFixed(1)},${yOf(pt.min, bounds).toFixed(1)}`).join("");
        parts.push(`<path d="${topD}${botD}Z" fill="${hexToRgba(s.color, 0.16)}" stroke="none"/>`);
      }
      const pathD = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(pt.ts).toFixed(1)},${yOf(pt.v, bounds).toFixed(1)}`).join("");
      parts.push(`<path d="${pathD}" fill="none" stroke="${s.color}" stroke-width="1.95" stroke-linejoin="round" stroke-linecap="round"/>`);
    }
    parts.push(`</g>`);

    parts.push(`<rect id="zbox-${paneName}" x="0" y="${padT}" width="0" height="${plotH}" fill="rgba(59,130,246,0.20)" stroke="#60A5FA" stroke-width="1" visibility="hidden"/>`);
    parts.push(`<line id="xh-${paneName}" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="rgba(255,255,255,0.5)" stroke-width="1" visibility="hidden" pointer-events="none"/>`);
    seriesList.forEach((s, idx) => {
      parts.push(`<circle id="dot-${paneName}-${idx}" cx="0" cy="0" r="3.6" fill="${s.color}" stroke="#0E1013" stroke-width="1.2" visibility="hidden" pointer-events="none"/>`);
    });

    svg.innerHTML = `<defs>${defsParts.join("")}</defs>` + parts.join("");

    svg.querySelectorAll(".pbar-hit").forEach((gEl) => {
      gEl.addEventListener("mousedown", (ev) => ev.stopPropagation());
      gEl.addEventListener("mouseenter", (ev) => {
        if (isTouchDevice()) return;
        const pid = gEl.dataset.pid;
        this._hoverPrintPid = pid;
        const liveJobs = this._getLiveJobs();
        const found = liveJobs.find((j) => String(j.id) === String(pid)) || (this._prints || []).find((x) => String(x.id) === String(pid));
        const tt = this.shadowRoot.getElementById(`tt-${paneName}`);
        if (!found || !tt) return;
        const pc = getPrintColors(found);
        const stCls = found.status === "Success" ? "live" : (found.status === "Failed" ? "err" : "warn");
        tt.innerHTML = `
          <div class="tt-time">
            <span>${found.isLive ? "● LIVE" : `#${escHtml(found.id)}`}</span>
            <span class="badge ${stCls}" style="font-size:var(--bh-fs-xs);padding:1px 5px;">${escHtml(found.status)}</span>
          </div>
          <div style="font-weight:700;margin-bottom:4px;word-break:break-word;">${escHtml(found.name)}</div>
          <div class="tt-row"><span>Filament</span><span style="display:inline-flex;align-items:center;gap:4px;"><span class="leg-swatch" style="background:${pc.bg};border:1px solid ${pc.borderColor};"></span>${escHtml((found.filament || "—").slice(0, 28))}</span></div>
          <div class="tt-row"><span>Started</span><span>${fmtClock(found.start_ms, true, true)}</span></div>
          <div class="tt-row"><span>${found.isLive ? "ETA" : "Finished"}</span><span>${(() => {
            const fin = found.isLive ? (found.eta_ms || found.end_ms) : found.end_ms;
            if (!fin) return "—";
            const sameDay = found.start_ms && new Date(found.start_ms).toDateString() === new Date(fin).toDateString();
            return fmtClock(fin, !sameDay, true);
          })()}</span></div>
          <div class="tt-row"><span>Duration · Wt</span><span>${escHtml([found.duration || "", found.weight_g != null ? `${found.weight_g}g` : ""].filter(Boolean).join(" · ") || "—")}</span></div>
          <div style="margin-top:4px;font-size:var(--bh-fs-xs);color:var(--secondary-text-color);">Click to zoom &amp; open details</div>
        `;
        tt.style.display = "block";
        const stg = svg.closest(".svg-stage");
        if (stg) {
          const r = stg.getBoundingClientRect();
          const px = ev.clientX - r.left;
          tt.style.left = `${px > r.width * 0.58 ? Math.max(8, px - 245) : Math.min(r.width - 235, px + 12)}px`;
          tt.style.top = "24px";
        }
      });
      gEl.addEventListener("mousemove", (ev) => {
        ev.stopPropagation();
        const tt = this.shadowRoot.getElementById(`tt-${paneName}`);
        const stg = svg.closest(".svg-stage");
        if (!tt || !stg || tt.style.display !== "block") return;
        const r = stg.getBoundingClientRect();
        const px = ev.clientX - r.left;
        tt.style.left = `${px > r.width * 0.58 ? Math.max(8, px - 245) : Math.min(r.width - 235, px + 12)}px`;
      });
      gEl.addEventListener("mouseleave", () => {
        this._hoverPrintPid = null;
        const tt = this.shadowRoot.getElementById(`tt-${paneName}`);
        if (tt) tt.style.display = "none";
      });
      gEl.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const pid = gEl.dataset.pid;
        this._focusPrintById(pid);
        const liveJobs = this._getLiveJobs();
        const found = liveJobs.find((j) => String(j.id) === String(pid)) || (this._prints || []).find((x) => String(x.id) === String(pid));
        if (found) openPrintModal(this._hass, this._prefix, found);
      });
    });

    this._paneMeta[paneName] = {
      W, H, padL, padT, plotW, plotH,
      startMs, endMs, spanMs, leftBounds, rightBounds,
      dualAxis: Boolean(opts.dualAxis), seriesList, visPrints,
    };
  }

  _scheduleHover() {
    if (this._rafHover) return;
    this._rafHover = requestAnimationFrame(() => { this._rafHover = null; this._updateHoverElements(); });
  }

  _updateHoverElements() {
    for (const paneName of ["thermals", "ams", "fans"]) {
      const m = this._paneMeta[paneName];
      const xh = this.shadowRoot.getElementById(`xh-${paneName}`);
      const zbox = this.shadowRoot.getElementById(`zbox-${paneName}`);
      const tt = this.shadowRoot.getElementById(`tt-${paneName}`);
      if (!m || !xh) continue;

      const xOf = (ts) => m.padL + ((ts - m.startMs) / m.spanMs) * m.plotW;
      const yOf = (val, bounds) => {
        const [mn, mx] = bounds;
        const ratio = (val - mn) / Math.max(1e-6, mx - mn);
        return m.padT + m.plotH - Math.max(0, Math.min(1, ratio)) * m.plotH;
      };

      if (zbox) {
        if (this._dragPane === paneName && this._dragStartX !== null && this._dragCurX !== null) {
          const sx = Math.max(m.padL, Math.min(m.padL + m.plotW, Math.min(this._dragStartX, this._dragCurX)));
          const ex = Math.max(m.padL, Math.min(m.padL + m.plotW, Math.max(this._dragStartX, this._dragCurX)));
          zbox.setAttribute("x", sx.toFixed(1));
          zbox.setAttribute("width", Math.max(1, ex - sx).toFixed(1));
          zbox.setAttribute("visibility", "visible");
        } else zbox.setAttribute("visibility", "hidden");
      }

      if (this._hoverTs !== null && this._hoverTs >= m.startMs && this._hoverTs <= m.endMs) {
        const hx = xOf(this._hoverTs);
        xh.setAttribute("x1", hx.toFixed(1));
        xh.setAttribute("x2", hx.toFixed(1));
        xh.setAttribute("visibility", "visible");

        const rowsHtml = [];
        const scrubKvs = [];
        m.seriesList.forEach((s, idx) => {
          const dot = this.shadowRoot.getElementById(`dot-${paneName}-${idx}`);
          if (this._hidden.has(s.id)) { dot?.setAttribute("visibility", "hidden"); return; }
          const pt = sampleAt(this._seriesData[s.id], this._hoverTs);
          if (!pt) { dot?.setAttribute("visibility", "hidden"); return; }
          const bounds = m.dualAxis && s.axis === "right" ? m.rightBounds : m.leftBounds;
          const py = yOf(pt.v, bounds);
          if (dot) { dot.setAttribute("cx", hx.toFixed(1)); dot.setAttribute("cy", py.toFixed(1)); dot.setAttribute("visibility", "visible"); }
          const extra = pt.max !== undefined && Math.abs(pt.max - pt.min) > 1.5 ? ` <span style="color:var(--secondary-text-color, #8B939F);">(${pt.min.toFixed(0)}–${pt.max.toFixed(0)})</span>` : "";
          let tgtHtml = "";
          let tgtScrub = "";
          if (this._showTargets && s.targetId && this._seriesData[s.targetId]?.length) {
            const tpt = sampleAt(this._seriesData[s.targetId], this._hoverTs);
            if (tpt && tpt.v > 35) {
              tgtHtml = ` <span style="color:var(--secondary-text-color, #8B939F);font-weight:500;">/ ${tpt.v.toFixed(0)}°</span>`;
              tgtScrub = `<span style="color:var(--bh-text-muted);font-weight:500;">/${tpt.v.toFixed(0)}°</span>`;
            }
          }
          rowsHtml.push(`<div class="tt-row"><span><span class="leg-swatch" style="background:${s.color};margin-right:5px;"></span>${escHtml(s.name)}</span><b>${pt.v.toFixed(1)}${escHtml(s.unit)}${tgtHtml}${extra}</b></div>`);
          const shortName = s.name.replace("Left Nozzle", "L").replace("Right Nozzle", "R").replace("Build Plate", "Bed").replace("Chamber", "Ch").replace("AMS Humidity", "Hum").replace("AMS Temp", "Temp").replace(" Fan", "");
          scrubKvs.push(`<span class="scrub-kv"><span class="leg-swatch" style="background:${s.color};"></span><span style="color:var(--bh-text-muted);">${escHtml(shortName)}</span><b>${pt.v.toFixed(0)}${escHtml(s.unit)}${tgtScrub}</b></span>`);
        });

        const sb = this.shadowRoot.getElementById(`sb-${paneName}`);
        const useDocked = this._hoverIsTouch || m.W < 540;
        if (!this._hoverPrintPid && this._hoverPane === paneName && rowsHtml.length) {
          const activeP = m.visPrints.find((p) => this._hoverTs >= p.start_ms && this._hoverTs <= (p.eta_ms && p.isLive ? p.eta_ms : p.end_ms));
          if (useDocked && sb) {
            if (tt) tt.style.display = "none";
            const pTag = activeP ? `<span style="color:var(--bh-accent-fg);overflow:hidden;white-space:normal;overflow-wrap:anywhere;">${escHtml(activeP.name)}</span>` : `<span style="color:var(--bh-text-muted);">Idle</span>`;
            sb.innerHTML = `<div class="scrub-top"><span>${fmtClock(this._hoverTs, true, true)}</span>${pTag}</div><div class="scrub-vals">${scrubKvs.join("")}</div>`;
            sb.classList.add("visible");
          } else if (tt) {
            if (sb) sb.classList.remove("visible");
            let pHtml = "";
            if (activeP) {
              const into = fmtDurMs(Math.max(0, this._hoverTs - activeP.start_ms));
              const isEta = activeP.isLive && this._hoverTs > activeP.end_ms;
              pHtml = `
                <div class="tt-print ${activeP.status === "Failed" ? "failed" : ""}">
                  <b>${activeP.isLive ? (isEta ? "◌ ETA PROJECTION: " : "● LIVE: ") : `${mdiIcon("mdi:printer-3d", 13)} `}${escHtml(activeP.name)}</b><br>
                  <span style="color:var(--primary-text-color, #BFC7D1);">T+${into} / ${escHtml(activeP.duration)} · ${activeP.weight_g}g${activeP.filament ? ` · ${escHtml(activeP.filament.slice(0, 32))}` : ""}</span>
                </div>
              `;
            }
            tt.innerHTML = `<div class="tt-time"><span>${fmtClock(this._hoverTs, true, true)}</span><span style="color:var(--secondary-text-color, #8B939F);">${activeP ? escHtml(activeP.status) : "Idle"}</span></div>${pHtml}${rowsHtml.join("")}`;
            tt.style.display = "block";
            const leftPos = hx > m.W * 0.56 ? Math.max(8, hx - 250) : Math.min(m.W - 220, hx + 14);
            tt.style.left = `${leftPos}px`;
            tt.style.top = `${m.padT + 4}px`;
          }
        } else {
          if (tt) tt.style.display = "none";
          if (sb) sb.classList.remove("visible");
        }
      } else {
        xh.setAttribute("visibility", "hidden");
        m.seriesList.forEach((_, idx) => this.shadowRoot.getElementById(`dot-${paneName}-${idx}`)?.setAttribute("visibility", "hidden"));
        if (tt) tt.style.display = "none";
        const sb = this.shadowRoot.getElementById(`sb-${paneName}`);
        if (sb) sb.classList.remove("visible");
      }
    }
  }

  _bindSvgEvents(svg, paneName) {
    const getXClient = (clientX) => {
      const r = svg.getBoundingClientRect(), m = this._paneMeta[paneName];
      return !m || !r.width ? 0 : ((clientX - r.left) / r.width) * m.W;
    };
    const getX = (ev) => getXClient(ev.clientX);
    attachChartTouchScrub(svg, {
      onMove: (clientX) => {
        const m = this._paneMeta[paneName];
        if (!m) return;
        const ratio = Math.max(0, Math.min(1, (getXClient(clientX) - m.padL) / Math.max(1, m.plotW)));
        this._hoverTs = m.startMs + ratio * m.spanMs;
        this._hoverPane = paneName;
        this._hoverIsTouch = true;
        this._scheduleHover();
      },
      onEnd: () => {
        this._hoverTs = null;
        this._hoverPane = null;
        this._hoverIsTouch = false;
        this._scheduleHover();
      },
    });
    svg.addEventListener("mousemove", (ev) => {
      const m = this._paneMeta[paneName];
      if (!m) return;
      this._hoverIsTouch = false;
      const x = getX(ev);
      if (this._dragPane === paneName && this._dragStartX !== null) this._dragCurX = x;
      const ratio = (x - m.padL) / Math.max(1, m.plotW);
      if (ratio >= 0 && ratio <= 1) { this._hoverTs = m.startMs + ratio * m.spanMs; this._hoverPane = paneName; }
      else { this._hoverTs = null; this._hoverPane = null; }
      this._scheduleHover();
    });
    svg.addEventListener("mouseleave", () => {
      this._hoverTs = null; this._hoverPane = null;
      if (this._dragPane === paneName) { this._dragStartX = null; this._dragCurX = null; this._dragPane = null; }
      this._scheduleHover();
    });
    svg.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      const x = getX(ev);
      this._dragPane = paneName; this._dragStartX = x; this._dragCurX = x;
    });
    svg.addEventListener("mouseup", (ev) => {
      const m = this._paneMeta[paneName];
      if (this._dragPane === paneName && this._dragStartX !== null && m) {
        const x2 = getX(ev);
        if (Math.abs(x2 - this._dragStartX) >= 16) {
          const r1 = Math.max(0, Math.min(1, (Math.min(this._dragStartX, x2) - m.padL) / m.plotW));
          const r2 = Math.max(0, Math.min(1, (Math.max(this._dragStartX, x2) - m.padL) / m.plotW));
          const sMs = m.startMs + r1 * m.spanMs, eMs = m.startMs + r2 * m.spanMs;
          if (eMs - sMs >= 5 * 60000) {
            this._customZoom = { startMs: Math.round(sMs), endMs: Math.round(eMs), label: "Custom Selection" };
            this._dragStartX = null; this._dragCurX = null; this._dragPane = null;
            this._syncToolbarUI(); this._fetchData(true); return;
          }
        }
      }
      this._dragStartX = null; this._dragCurX = null; this._dragPane = null;
      this._scheduleHover();
    });
    svg.addEventListener("dblclick", () => {
      if (this._customZoom) { this._customZoom = null; this._syncToolbarUI(); this._fetchData(true); }
    });
  }
}

