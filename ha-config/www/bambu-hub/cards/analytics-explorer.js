import { BambuBaseCard } from "../core/base-card.js";
import { loadPrintTimeline } from "../core/api.js";
import {
  getPrinterFilter,
  matchesPrinterFilter,
  onPrinterFilterChange,
  printerFilterPillsHtml,
  sliceDailyHistory,
  wirePrinterFilterPills,
} from "../core/printer-filter.js";
import {
  getAnalyticsSpan,
  onAnalyticsSpanChange,
  setAnalyticsSpan,
  splitPrintHoursByDay,
} from "../core/analytics-span.js";
import {
  PREFIX_DEFAULT,
  attachChartTouchScrub,
  escHtml,
  extractLivePrint,
  syncThemeClass,
} from "../core/util.js";

const CARD_CSS = `
ha-card { width: calc(100% - 24px) !important; max-width: calc(100% - 24px) !important; margin: 8px 12px 0px !important; box-sizing: border-box; }
@media (max-width: 680px) { ha-card { width: calc(100% - 16px) !important; max-width: calc(100% - 16px) !important; margin: 6px 8px 0px !important; } }
.split-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); }
      .split-grid .pane { border-bottom: none; border-right: 1px solid var(--bh-border); }
      .split-grid .pane:last-child { border-right: none; }
      @media (max-width: 680px) {
        .split-grid .pane { border-right: none; border-bottom: 1px solid var(--bh-border); }
        .split-grid .pane:last-child { border-bottom: none; }
        #st-cum { height: 210px !important; }
        #st-daily, #st-rel { height: 190px !important; }
      }
`;

/* =========================================================================
 * 4. <bambu-analytics-v4> — Pure SVG Full-Width Production Suite
 * ========================================================================= */
export class BambuAnalyticsExplorer extends BambuBaseCard {
  constructor() {
    super();
    const savedSpan = getAnalyticsSpan();
    this._hass = null;
    this._rangeDays = savedSpan.rangeDays;
    this._dateFrom = savedSpan.dateFrom;
    this._dateTo = savedSpan.dateTo;
    this._hoverIdx = null;
    this._hoverChart = null;
    this._hoverIsTouch = false;
    this._lastSig = "";
    this._lastObservedW = 0;
    this._chartMeta = {};
    this._rafHover = null;
    this._ro = null;
    this._printerFilter = getPrinterFilter();
    this._unsubPf = null;
    this._unsubSpan = null;
    this._allPrints = [];
    this._printsLoaded = false;
  }

  setConfig(config) {
    this._config = config || {};
    this._prefix = this._config.printer_prefix || PREFIX_DEFAULT;
    this._buildDOM();
  }

  getCardSize() { return 9; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 12 }; }

  _refreshTimeline(force = false) {
    loadPrintTimeline(force).then((d) => {
      this._allPrints = Array.isArray(d?.prints) ? d.prints : [];
      this._printsLoaded = true;
      this._renderCharts(true);
    }).catch(() => {});
  }

  connectedCallback() {
    this._attachResizeObserver();
    this._unsubPf = onPrinterFilterChange((f) => {
      this._printerFilter = f;
      this._syncPfPills();
      this._renderCharts(true);
    });
    this._unsubSpan = onAnalyticsSpanChange((s) => {
      if (s.rangeDays === this._rangeDays && s.dateFrom === this._dateFrom && s.dateTo === this._dateTo) return;
      this._rangeDays = s.rangeDays;
      this._dateFrom = s.dateFrom;
      this._dateTo = s.dateTo;
      this._syncSpanControls();
      this._renderCharts(true);
    });
    const saved = getAnalyticsSpan();
    if (saved.rangeDays !== this._rangeDays || saved.dateFrom !== this._dateFrom || saved.dateTo !== this._dateTo) {
      this._rangeDays = saved.rangeDays;
      this._dateFrom = saved.dateFrom;
      this._dateTo = saved.dateTo;
      this._syncSpanControls();
    }
    this.listen(document, "visibilitychange", () => { if (!document.hidden) this._refreshTimeline(false); });
    this.listen(window, "location-changed", () => this._refreshTimeline(false));
    this.listen(window, "bambu-print-updated", () => this._refreshTimeline(true));
    this._refreshTimeline(false);
  }
  disconnectedCallback() {
    if (typeof this._unsubPf === 'function') { this._unsubPf(); this._unsubPf = null; }
    if (typeof this._unsubSpan === 'function') { this._unsubSpan(); this._unsubSpan = null; }
    super.disconnectedCallback();
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    if (this._rafHover) { cancelAnimationFrame(this._rafHover); this._rafHover = null; }
  }

  _attachResizeObserver() {
    if (!this._root || this._ro) return;
    this._ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || 0);
      if (w > 200 && Math.abs(w - this._lastObservedW) >= 4) { this._lastObservedW = w; this._renderCharts(true); }
    });
    this._ro.observe(this._root);
  }

  set hass(hass) {
    const prevLogSt = this._hass?.states?.["sensor.x2d_print_log_stats"]?.state;
    const nextLogSt = hass?.states?.["sensor.x2d_print_log_stats"]?.state;
    this._hass = hass;
    if (!this._root) this._buildDOM();
    if (prevLogSt !== undefined && nextLogSt !== undefined && prevLogSt !== nextLogSt) {
      this._refreshTimeline(true);
    }
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), hass);
    this._renderCharts(false);
  }

  _buildDOM() {
    this.applyStyles(CARD_CSS);
    this.shadowRoot.innerHTML = `
      
      <ha-card id="root">
        <div class="hdr">
          <div class="hdr-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>Production, Spend & Reliability</span>
            <span id="an-pf-slot"></span>
            <span class="badge" id="span-badge">ALL TIME</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <div class="btn-group">
              <button class="tb-btn" data-d="7">7D</button>
              <button class="tb-btn" data-d="14">14D</button>
              <button class="tb-btn" data-d="30">30D</button>
              <button class="tb-btn" data-d="90">90D</button>
              <button class="tb-btn active" data-d="0">ALL TIME</button>
              <button class="tb-btn" data-d="-1">Span</button>
            </div>
            <button type="button" class="pill-btn" id="an-reset" style="display:none;border-color:rgba(245,158,11,0.65);background:rgba(245,158,11,0.18);color:var(--bh-warn-fg);font-weight:700;cursor:pointer;">↺ Reset</button>
          </div>
        </div>
        <div class="toolbar" id="an-span" style="display:none;gap:8px;align-items:center;">
          <span style="font-size:var(--bh-fs-sm);font-weight:600;color:var(--secondary-text-color);">DATE SPAN:</span>
          <input type="date" class="tb-date" id="an-from">
          <span style="font-size:var(--bh-fs-sm);color:var(--secondary-text-color);">to</span>
          <input type="date" class="tb-date" id="an-to">
        </div>
        <div class="pane">
          <div class="scrub-bar" id="sb-cum"></div>
          <div class="pane-hdr">
            <span class="pane-title">Cumulative Print Hours (h), Filament (g) & Spend ($)</span>
            <div class="legend-row" id="leg-cum"></div>
          </div>
          <div class="svg-stage" id="st-cum" style="height:230px;" data-h="230">
            <svg class="chart-svg" id="svg-cum"></svg>
            <div class="tooltip" id="tt-cum"></div>
          </div>
        </div>
        <div class="split-grid">
          <div class="pane">
            <div class="scrub-bar" id="sb-daily"></div>
            <div class="pane-hdr">
              <span class="pane-title">Daily Filament (g) & Print Hours (h)</span>
              <div class="legend-row" id="leg-daily"></div>
            </div>
            <div class="svg-stage" id="st-daily" style="height:215px;" data-h="215">
              <svg class="chart-svg" id="svg-daily"></svg>
              <div class="tooltip" id="tt-daily"></div>
            </div>
          </div>
          <div class="pane">
            <div class="scrub-bar" id="sb-rel"></div>
            <div class="pane-hdr">
              <span class="pane-title">Daily Outcomes & Reliability (%)</span>
              <div class="legend-row" id="leg-rel"></div>
            </div>
            <div class="svg-stage" id="st-rel" style="height:215px;" data-h="215">
              <svg class="chart-svg" id="svg-rel"></svg>
              <div class="tooltip" id="tt-rel"></div>
            </div>
          </div>
        </div>
      </ha-card>
    `;
    this._root = this.shadowRoot.getElementById("root");
    this._lastSig = "";
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    this._attachResizeObserver();

    const updateAnBadge = () => {
      this._syncSpanControls();
      setAnalyticsSpan({ rangeDays: this._rangeDays, dateFrom: this._dateFrom, dateTo: this._dateTo });
    };
    this._syncSpanControls();
    this._syncPfPills();
    this.shadowRoot.querySelectorAll("[data-d]").forEach((b) => {
      b.addEventListener("click", () => {
        this._rangeDays = parseInt(b.dataset.d, 10);
        updateAnBadge();
        this._renderCharts(true);
      });
    });
    this.shadowRoot.getElementById("an-from")?.addEventListener("change", (ev) => { this._dateFrom = ev.target.value; updateAnBadge(); this._renderCharts(true); });
    this.shadowRoot.getElementById("an-to")?.addEventListener("change", (ev) => { this._dateTo = ev.target.value; updateAnBadge(); this._renderCharts(true); });
    this.shadowRoot.getElementById("an-reset")?.addEventListener("click", () => {
      this._rangeDays = 0; this._dateFrom = ""; this._dateTo = "";
      updateAnBadge();
      this._renderCharts(true);
    });

    ["cum", "daily", "rel"].forEach((cid) => {
      const svg = this.shadowRoot.getElementById(`svg-${cid}`);
      if (!svg) return;
      const pickIdx = (clientX, clamp = false) => {
        const m = this._chartMeta[cid];
        if (!m || !m.count) return null;
        const r = svg.getBoundingClientRect();
        if (!r.width) return null;
        const x = ((clientX - r.left) / r.width) * m.W;
        let idx = m.useCenters
          ? Math.floor(((x - m.padL) / Math.max(1, m.plotW)) * m.count)
          : Math.round(((x - m.padL) / Math.max(1, m.plotW)) * Math.max(1, m.count - 1));
        if (clamp) idx = Math.max(0, Math.min(m.count - 1, idx));
        return (idx >= 0 && idx < m.count) ? idx : null;
      };
      attachChartTouchScrub(svg, {
        onMove: (clientX) => {
          const idx = pickIdx(clientX, true);
          if (idx !== null) { this._hoverIdx = idx; this._hoverChart = cid; this._hoverIsTouch = true; }
          this._scheduleHover();
        },
        onEnd: () => {
          this._hoverIdx = null; this._hoverChart = null; this._hoverIsTouch = false;
          this._scheduleHover();
        },
      });
      svg.addEventListener("mousemove", (ev) => {
        this._hoverIsTouch = false;
        const idx = pickIdx(ev.clientX, false);
        if (idx !== null) { this._hoverIdx = idx; this._hoverChart = cid; }
        else this._hoverIdx = null;
        this._scheduleHover();
      });
      svg.addEventListener("mouseleave", () => { this._hoverIdx = null; this._hoverChart = null; this._hoverIsTouch = false; this._scheduleHover(); });
    });
  }

  _syncSpanControls() {
    if (!this.shadowRoot) return;
    this.shadowRoot.querySelectorAll("[data-d]").forEach((x) => {
      x.classList.toggle("active", parseInt(x.dataset.d, 10) === this._rangeDays);
    });
    const sp = this.shadowRoot.getElementById("an-span");
    if (sp) sp.style.display = this._rangeDays === -1 ? "flex" : "none";
    const fromEl = this.shadowRoot.getElementById("an-from");
    if (fromEl && fromEl.value !== this._dateFrom) fromEl.value = this._dateFrom;
    const toEl = this.shadowRoot.getElementById("an-to");
    if (toEl && toEl.value !== this._dateTo) toEl.value = this._dateTo;
    const sb = this.shadowRoot.getElementById("span-badge");
    const rb = this.shadowRoot.getElementById("an-reset");
    if (rb) rb.style.display = this._rangeDays !== 0 ? "inline-flex" : "none";
    if (sb) {
      if (this._rangeDays === -1) sb.textContent = `${this._dateFrom || "…"} → ${this._dateTo || "…"}`;
      else sb.textContent = this._rangeDays === 0 ? "ALL TIME" : `LAST ${this._rangeDays}D`;
    }
  }

  _syncPfPills() {
    const slot = this.shadowRoot?.getElementById("an-pf-slot");
    if (!slot) return;
    slot.innerHTML = printerFilterPillsHtml(this._printerFilter, { ariaLabel: "Filter analytics by printer" });
    wirePrinterFilterPills(slot, (f) => {
      this._printerFilter = f;
      this._renderCharts(true);
    });
  }

  _buildHistoryFromPrints(prints) {
    const filtered = (prints || []).filter((p) => matchesPrinterFilter(p.printer_id, this._printerFilter));
    if (!filtered.length) return [];
    const byDay = new Map();
    for (const p of filtered) {
      const ts = Number(p.start_ms || p.end_ms || 0);
      if (!ts) continue;
      const dt = new Date(ts);
      const dk = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
      const b = byDay.get(dk) || { d: dk, date: dk, ts: new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 12, 0).getTime(), grams: 0, hours: 0, cost: 0, ok: 0, fail: 0, canc: 0 };
      b.grams += Number(p.weight_g || 0);
      b.cost += Number(p.cost || 0);
      if (p.status === "Success") b.ok += 1;
      else if (p.status === "Cancelled") b.canc += 1;
      else b.fail += 1;
      byDay.set(dk, b);
      const endTs = Number(p.end_ms || 0);
      if (endTs > ts) {
        for (const seg of splitPrintHoursByDay(ts, endTs)) {
          const hb = byDay.get(seg.d) || { d: seg.d, date: seg.d, ts: seg.ts, grams: 0, hours: 0, cost: 0, ok: 0, fail: 0, canc: 0 };
          hb.hours += seg.hours;
          byDay.set(seg.d, hb);
        }
      } else {
        b.hours += Number(p.duration_mins || 0) / 60;
      }
    }
    const keys = [...byDay.keys()].sort();
    if (!keys.length) return [];
    const [sy, sm, sd] = keys[0].split("-").map(Number);
    const cur = new Date(sy, sm - 1, sd, 12, 0, 0, 0);
    const nowLocal = new Date();
    const todayNoon = new Date(nowLocal.getFullYear(), nowLocal.getMonth(), nowLocal.getDate(), 12, 0, 0, 0);
    const [ey, em, ed] = keys[keys.length - 1].split("-").map(Number);
    const lastPrintNoon = new Date(ey, em - 1, ed, 12, 0, 0, 0);
    const endNoon = todayNoon > lastPrintNoon ? todayNoon : lastPrintNoon;
    const allDays = [];
    while (cur <= endNoon) {
      const dk = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`;
      allDays.push(byDay.get(dk) || { d: dk, date: dk, ts: cur.getTime(), grams: 0, hours: 0, cost: 0, ok: 0, fail: 0, canc: 0 });
      cur.setDate(cur.getDate() + 1);
    }
    let cg = 0, ch = 0, cc = 0, cok = 0, ctot = 0;
    return allDays.map((b) => {
      cg += b.grams; ch += b.hours; cc += b.cost; cok += b.ok; ctot += b.ok + b.fail;
      return {
        ...b,
        grams: Math.round(b.grams * 10) / 10,
        hours: Math.round(b.hours * 100) / 100,
        cost: Math.round(b.cost * 100) / 100,
        cum_grams: Math.round(cg * 10) / 10,
        cum_hours: Math.round(ch * 10) / 10,
        cum_cost: Math.round(cc * 100) / 100,
        cum_rate: ctot ? Math.round((1000 * cok) / ctot) / 10 : null,
      };
    });
  }

  _getSlicedHistory() {
    const full = (this._printerFilter !== "all" && this._printsLoaded) ? this._buildHistoryFromPrints(this._allPrints) : (this._hass?.states["sensor.x2d_print_log_stats"]?.attributes?.daily_history || []);
    return sliceDailyHistory(full, this._rangeDays, this._dateFrom, this._dateTo);
  }

  _renderCharts(force = false) {
    if (!this._root || !this._hass) return;
    const rows = this._getSlicedHistory();
    if (!rows.length) {
      ["cum", "daily", "rel"].forEach((cid) => {
        const el = this.shadowRoot?.getElementById(`svg-${cid}`);
        if (el) el.innerHTML = `<text x="50%" y="50%" text-anchor="middle" fill="var(--bh-text-muted,#8B939F)" font-size="13">No prints logged yet for ${escHtml(this._printerFilter === "ender_s1_plus" ? "Ender S1+" : "this view")}</text>`;
      });
      const lc = this.shadowRoot?.getElementById("leg-cum");
      if (lc) lc.innerHTML = `<span class="leg-item"><span class="leg-val">0 prints</span></span>`;
      const ld = this.shadowRoot?.getElementById("leg-daily");
      if (ld) ld.innerHTML = "";
      const lr = this.shadowRoot?.getElementById("leg-rel");
      if (lr) lr.innerHTML = "";
      this._lastSig = `empty:${this._printerFilter}:${this._rangeDays}`;
      return;
    }
    const live = matchesPrinterFilter("x2d", this._printerFilter) ? extractLivePrint(this._hass, this._prefix) : null;
    const last = rows[rows.length - 1];
    const sig = `${this._printerFilter}:${this._rangeDays}:${rows.length}:${last.d}:${last.cum_grams}:${last.cum_hours}:${last.ok}:${last.fail}:${live ? `${live.name}:${live.progress}` : "idle"}`;
    if (!force && sig === this._lastSig) return;
    this._lastSig = sig;

    const liveG = live && !live.isSysCalib ? live.weight_g : 0;
    const liveH = live ? Math.max(0.05, ((live.eta_ms || live.end_ms) - live.start_ms) / 3600000) : 0;
    const liveCost = liveG * 0.0185;

    const isFiltered = this._rangeDays !== 0;
    const spanHours = rows.reduce((a, r) => a + Number(r.hours || 0), 0);
    const spanGrams = rows.reduce((a, r) => a + Number(r.grams || 0), 0);
    const spanCost = rows.reduce((a, r) => a + Number(r.cost || 0), 0);
    const spanOk = rows.reduce((a, r) => a + Number(r.ok || 0), 0);
    const spanFail = rows.reduce((a, r) => a + Number(r.fail || 0), 0);
    const spanRate = (spanOk + spanFail) > 0 ? Math.round((spanOk / (spanOk + spanFail)) * 1000) / 10 : null;
    const fmtRate = (v) => (v == null ? "—" : `${v}%`);
    const mutedSub = (txt) => `<span style="font-size:0.86em;font-weight:500;color:var(--bh-text-muted,#8B939F);margin-left:3px;">(${escHtml(txt)})</span>`;

    // Precompute span-running totals for tooltips when filtered
    let runH = 0, runG = 0, runC = 0, runOk = 0, runFail = 0;
    rows.forEach((r) => {
      runH += Number(r.hours || 0);
      runG += Number(r.grams || 0);
      runC += Number(r.cost || 0);
      runOk += Number(r.ok || 0);
      runFail += Number(r.fail || 0);
      r._span_hours = Math.round(runH * 10) / 10;
      r._span_grams = Math.round(runG);
      r._span_cost = Math.round(runC * 100) / 100;
      r._span_rate = (runOk + runFail) > 0 ? Math.round((runOk / (runOk + runFail)) * 1000) / 10 : null;
    });

    this.shadowRoot.getElementById("leg-cum").innerHTML = `
      <span class="leg-item"><span class="leg-swatch" style="background:#00C84D;"></span>Hours <span class="leg-val">${isFiltered ? `${spanHours.toFixed(1)}h${mutedSub(`${last.cum_hours}h all`)}` : `${last.cum_hours}h`}${live ? ` (+${liveH.toFixed(1)}h)` : ""}</span></span>
      <span class="leg-item"><span class="leg-swatch" style="background:#38BDF8;"></span>Filament <span class="leg-val">${isFiltered ? `${Math.round(spanGrams)}g${mutedSub(`${last.cum_grams}g all`)}` : `${last.cum_grams}g`}</span></span>
      <span class="leg-item"><span class="leg-swatch" style="background:#F59E0B;"></span>Spend <span class="leg-val">${isFiltered ? `$${spanCost.toFixed(2)}${mutedSub(`$${Number(last.cum_cost).toFixed(2)} all`)}` : `$${Number(last.cum_cost).toFixed(2)}`}</span></span>
    `;
    const nowD = new Date();
    const todayKey = `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, "0")}-${String(nowD.getDate()).padStart(2, "0")}`;
    const dayLabel = (this._rangeDays === -1 && last.d !== todayKey) ? escHtml(last.d) : "today";
    this.shadowRoot.getElementById("leg-daily").innerHTML = `
      <span class="leg-item"><span class="leg-swatch" style="background:#3B82F6;"></span>Grams <span class="leg-val">${last.grams}g ${dayLabel}</span></span>
      <span class="leg-item"><span class="leg-swatch" style="background:#00C84D;"></span>Hours <span class="leg-val">${last.hours}h ${dayLabel}</span></span>
    `;
    this.shadowRoot.getElementById("leg-rel").innerHTML = `
      <span class="leg-item"><span class="leg-swatch" style="background:#00AE42;"></span>Ok</span>
      <span class="leg-item"><span class="leg-swatch" style="background:#E05252;"></span>Fail</span>
      <span class="leg-item"><span class="leg-swatch" style="background:#E5A00D;"></span>Canc</span>
      <span class="leg-item"><span class="leg-swatch" style="background:#A855F7;"></span>Reliability <span class="leg-val">${isFiltered ? `${fmtRate(spanRate)}${mutedSub(`${fmtRate(last.cum_rate)} all`)}` : fmtRate(last.cum_rate)}</span></span>
    `;

    this._chartMeta = {};
    this._renderCumSvg(rows, live, liveH, liveG, liveCost, isFiltered);
    this._renderDailySvg(rows, live, liveH, liveG);
    this._renderRelSvg(rows, isFiltered);
    this._updateHover();
  }

  _buildAxesSvg(rows, padL, padT, plotW, plotH, leftMax, leftUnit, rightMax, rightUnit, xFn) {
    const p = [];
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      p.push(`<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="var(--bh-grid-line, rgba(255,255,255,0.06))" stroke-width="1"/>`);
      const lv = leftMax * (1 - i / 4);
      p.push(`<text x="${padL - 5}" y="${(y + 3.5).toFixed(1)}" fill="var(--bh-text-muted, #8B939F)" font-size="10.5" text-anchor="end">${lv >= 100 ? Math.round(lv) : lv.toFixed(lv < 10 ? 1 : 0)}${escHtml(leftUnit)}</text>`);
      if (rightMax !== null) {
        const rv = rightMax * (1 - i / 4);
        p.push(`<text x="${padL + plotW + 5}" y="${(y + 3.5).toFixed(1)}" fill="var(--bh-text-muted, #9AA3B0)" font-size="10.5" text-anchor="start">${rv >= 100 ? Math.round(rv) : rv.toFixed(rv < 10 ? 1 : 0)}${escHtml(rightUnit)}</text>`);
      }
    }
    const n = rows.length, step = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(plotW / 76))));
    for (let i = 0; i < n; i += step) {
      const x = xFn(i), dt = new Date(rows[i].ts).toLocaleDateString([], { month: "short", day: "numeric" });
      p.push(`<text x="${x.toFixed(1)}" y="${padT + plotH + 15}" fill="var(--bh-text-muted, #8B939F)" font-size="10.5" text-anchor="middle">${escHtml(dt)}</text>`);
    }
    return p.join("");
  }

  _renderCumSvg(rows, live, liveH, liveG, liveCost, isFiltered = false) {
    const stage = this.shadowRoot.getElementById("st-cum"), svg = this.shadowRoot.getElementById("svg-cum");
    const rawH = Math.round(stage.clientHeight || stage.getBoundingClientRect().height || 0);
    const W = Math.max(280, Math.floor(stage.clientWidth || stage.getBoundingClientRect().width || 800)), H = rawH > 60 ? rawH : parseInt(stage.dataset.h || "230", 10);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const isNarrow = W < 540;
    const padL = isNarrow ? 34 : 48, padR = isNarrow ? 38 : 54, padT = 10, padB = isNarrow ? 20 : 24, plotW = Math.max(80, W - padL - padR), plotH = Math.max(50, H - padT - padB);
    const n = rows.length, xOf = (i) => (n === 1 ? padL + plotW / 2 : padL + (plotW * i) / (n - 1));
    const maxH = Math.max(5, (rows[n - 1].cum_hours + liveH) * 1.1), maxG = Math.max(50, (rows[n - 1].cum_grams + liveG) * 1.1), maxC = Math.max(5, (rows[n - 1].cum_cost + liveCost) * 1.1);
    const yOf = (v, mx) => padT + plotH - (v / Math.max(1e-6, mx)) * plotH;
    const hrsLine = rows.map((r, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(r.cum_hours, maxH).toFixed(1)}`).join("");
    const hrsArea = `${hrsLine}L${xOf(n - 1).toFixed(1)},${(padT + plotH).toFixed(1)}L${xOf(0).toFixed(1)},${(padT + plotH).toFixed(1)}Z`;
    const gLine = rows.map((r, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(r.cum_grams, maxG).toFixed(1)}`).join("");
    const cLine = rows.map((r, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(r.cum_cost, maxC).toFixed(1)}`).join("");

    svg.innerHTML = `<defs><linearGradient id="cum-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#00C84D" stop-opacity="0.28"/><stop offset="100%" stop-color="#00C84D" stop-opacity="0.01"/></linearGradient></defs>${this._buildAxesSvg(rows, padL, padT, plotW, plotH, maxH, "h", maxG, "g", xOf)}<path d="${hrsArea}" fill="url(#cum-grad)"/><path d="${hrsLine}" fill="none" stroke="#00C84D" stroke-width="2.15"/><path d="${gLine}" fill="none" stroke="#38BDF8" stroke-width="2.1"/><path d="${cLine}" fill="none" stroke="#F59E0B" stroke-width="2.1"/>${live ? `<circle cx="${xOf(n - 1).toFixed(1)}" cy="${yOf(rows[n - 1].cum_hours + liveH, maxH).toFixed(1)}" r="4" fill="#36E875"/>` : ""}<line id="axh-cum" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="var(--bh-lane-border, rgba(255,255,255,0.45))" stroke-width="1" visibility="hidden"/>`;

    this._chartMeta.cum = {
      rows, W, H, padL, padT, plotW, plotH, count: n, useCenters: false, xFn: xOf,
      scrubFn: (r) => isFiltered
        ? `<span class="scrub-kv"><span class="leg-swatch" style="background:#00C84D;"></span><b>${r._span_hours}h</b> <small style="color:var(--bh-text-muted);">(${r.cum_hours}h)</small></span><span class="scrub-kv"><span class="leg-swatch" style="background:#38BDF8;"></span><b>${r._span_grams}g</b> <small style="color:var(--bh-text-muted);">(${r.cum_grams}g)</small></span><span class="scrub-kv"><span class="leg-swatch" style="background:#F59E0B;"></span><b>$${Number(r._span_cost).toFixed(2)}</b> <small style="color:var(--bh-text-muted);">($${Number(r.cum_cost).toFixed(2)})</small></span>`
        : `<span class="scrub-kv"><span class="leg-swatch" style="background:#00C84D;"></span><b>${r.cum_hours}h</b></span><span class="scrub-kv"><span class="leg-swatch" style="background:#38BDF8;"></span><b>${r.cum_grams}g</b></span><span class="scrub-kv"><span class="leg-swatch" style="background:#F59E0B;"></span><b>$${Number(r.cum_cost).toFixed(2)}</b></span>`,
      htmlFn: (r) => isFiltered
        ? `<div class="tt-row"><span>Span Hours</span><b style="color:var(--bh-accent-fg, #00C84D);">${r._span_hours} h <small style="color:var(--bh-text-muted);font-weight:500;">(${r.cum_hours} h all)</small></b></div><div class="tt-row"><span>Span Filament</span><b style="color:var(--bh-info-fg, #38BDF8);">${r._span_grams} g <small style="color:var(--bh-text-muted);font-weight:500;">(${r.cum_grams} g all)</small></b></div><div class="tt-row"><span>Span Spend</span><b style="color:var(--bh-warn-fg, #F59E0B);">$${Number(r._span_cost).toFixed(2)} <small style="color:var(--bh-text-muted);font-weight:500;">($${Number(r.cum_cost).toFixed(2)} all)</small></b></div><div class="tt-row"><span>Spend This Day</span><b style="color:var(--bh-warn-fg, #F59E0B);">$${Number(r.cost || 0).toFixed(2)}</b></div>`
        : `<div class="tt-row"><span>Cum. Print Time</span><b style="color:var(--bh-accent-fg, #00C84D);">${r.cum_hours} h</b></div><div class="tt-row"><span>Cum. Filament</span><b style="color:var(--bh-info-fg, #38BDF8);">${r.cum_grams} g (${(r.cum_grams / 453.592).toFixed(2)} lb)</b></div><div class="tt-row"><span>Cum. Spend</span><b style="color:var(--bh-warn-fg, #F59E0B);">$${Number(r.cum_cost).toFixed(2)}</b></div><div class="tt-row"><span>Spend This Day</span><b style="color:var(--bh-warn-fg, #F59E0B);">$${Number(r.cost || 0).toFixed(2)}</b></div>`,
    };
  }

  _renderDailySvg(rows, live, liveH, liveG) {
    const stage = this.shadowRoot.getElementById("st-daily"), svg = this.shadowRoot.getElementById("svg-daily");
    const rawH = Math.round(stage.clientHeight || stage.getBoundingClientRect().height || 0);
    const W = Math.max(280, Math.floor(stage.clientWidth || stage.getBoundingClientRect().width || 480)), H = rawH > 60 ? rawH : parseInt(stage.dataset.h || "215", 10);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const isNarrow = W < 540;
    const padL = isNarrow ? 34 : 46, padR = isNarrow ? 32 : 44, padT = 10, padB = isNarrow ? 20 : 24, plotW = Math.max(60, W - padL - padR), plotH = Math.max(50, H - padT - padB);
    const n = rows.length, slotW = plotW / Math.max(1, n), barW = Math.max(5, Math.min(34, slotW * 0.54)), xCenter = (i) => padL + slotW * (i + 0.5);
    const maxG = Math.max(30, Math.max(...rows.map((r, i) => r.grams + (i === n - 1 ? liveG : 0))) * 1.15);
    const maxH = Math.max(2, Math.max(...rows.map((r, i) => r.hours + (i === n - 1 ? liveH : 0))) * 1.15);
    const yOf = (v, mx) => padT + plotH - (v / Math.max(1e-6, mx)) * plotH;

    const bars = rows.map((r, i) => {
      const xc = xCenter(i), bh = (r.grams / maxG) * plotH;
      let s = `<rect x="${(xc - barW / 2).toFixed(1)}" y="${(padT + plotH - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5" fill="rgba(59,130,246,0.78)"/>`;
      if (live && i === n - 1 && liveG > 0) {
        const lh = (liveG / maxG) * plotH;
        s += `<rect x="${(xc - barW / 2).toFixed(1)}" y="${(padT + plotH - bh - lh).toFixed(1)}" width="${barW.toFixed(1)}" height="${lh.toFixed(1)}" rx="1.5" fill="rgba(0,200,77,0.35)" stroke="#36E875" stroke-width="1"/>`;
      }
      return s;
    }).join("");
    const hLine = rows.map((r, i) => `${i === 0 ? "M" : "L"}${xCenter(i).toFixed(1)},${yOf(r.hours, maxH).toFixed(1)}`).join("");
    svg.innerHTML = `${this._buildAxesSvg(rows, padL, padT, plotW, plotH, maxG, "g", maxH, "h", xCenter)}${bars}<path d="${hLine}" fill="none" stroke="#00C84D" stroke-width="2.15"/><line id="axh-daily" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="var(--bh-lane-border, rgba(255,255,255,0.45))" stroke-width="1" visibility="hidden"/>`;

    this._chartMeta.daily = {
      rows, W, H, padL, padT, plotW, plotH, count: n, useCenters: true, xFn: xCenter,
      scrubFn: (r) => `<span class="scrub-kv"><span class="leg-swatch" style="background:#3B82F6;"></span><b>${r.grams}g</b></span><span class="scrub-kv"><span class="leg-swatch" style="background:#00C84D;"></span><b>${r.hours}h</b></span><span class="scrub-kv"><span style="color:var(--bh-text-muted);">Jobs</span><b>${r.ok} ok${r.fail ? ` / ${r.fail} fail` : ""}${r.canc ? ` / ${r.canc} canc` : ""}</b></span>`,
      htmlFn: (r, idx) => `<div class="tt-row"><span>Filament Used</span><b style="color:var(--bh-info-fg, #60A5FA);">${r.grams} g</b></div><div class="tt-row"><span>Print Hours</span><b style="color:var(--bh-accent-fg, #00C84D);">${r.hours} h</b></div><div class="tt-row"><span>Jobs</span><b>${r.ok} ok / ${r.fail} fail${r.canc ? ` / ${r.canc} canc` : ""}</b></div>${live && idx === n - 1 ? `<div class="tt-print"><b>● Live Job:</b> +${liveG.toFixed(1)}g · +${liveH.toFixed(1)}h</div>` : ""}`,
    };
  }

  _renderRelSvg(rows, isFiltered = false) {
    const stage = this.shadowRoot.getElementById("st-rel"), svg = this.shadowRoot.getElementById("svg-rel");
    const rawH = Math.round(stage.clientHeight || stage.getBoundingClientRect().height || 0);
    const W = Math.max(280, Math.floor(stage.clientWidth || stage.getBoundingClientRect().width || 480)), H = rawH > 60 ? rawH : parseInt(stage.dataset.h || "215", 10);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const isNarrow = W < 540;
    const padL = isNarrow ? 26 : 40, padR = isNarrow ? 34 : 44, padT = 10, padB = isNarrow ? 20 : 24, plotW = Math.max(60, W - padL - padR), plotH = Math.max(50, H - padT - padB);
    const n = rows.length, slotW = plotW / Math.max(1, n), barW = Math.max(5, Math.min(34, slotW * 0.52)), xCenter = (i) => padL + slotW * (i + 0.5);
    const maxCnt = Math.max(3, Math.max(...rows.map((r) => r.ok + r.fail + (r.canc || 0))) + 1);
    const yOf = (v, mx) => padT + plotH - (v / Math.max(1e-6, mx)) * plotH;

    const bars = rows.map((r, i) => {
      const xc = xCenter(i), canc = r.canc || 0, hOk = (r.ok / maxCnt) * plotH, hFail = (r.fail / maxCnt) * plotH, hCanc = (canc / maxCnt) * plotH;
      let s = "";
      if (hOk > 0) s += `<rect x="${(xc - barW / 2).toFixed(1)}" y="${(padT + plotH - hOk).toFixed(1)}" width="${barW.toFixed(1)}" height="${hOk.toFixed(1)}" rx="1.5" fill="rgba(0,174,66,0.82)"/>`;
      if (hFail > 0) s += `<rect x="${(xc - barW / 2).toFixed(1)}" y="${(padT + plotH - hOk - hFail).toFixed(1)}" width="${barW.toFixed(1)}" height="${hFail.toFixed(1)}" rx="1.5" fill="rgba(224,82,82,0.85)"/>`;
      if (hCanc > 0) s += `<rect x="${(xc - barW / 2).toFixed(1)}" y="${(padT + plotH - hOk - hFail - hCanc).toFixed(1)}" width="${barW.toFixed(1)}" height="${hCanc.toFixed(1)}" rx="1.5" fill="rgba(229,160,13,0.85)"/>`;
      return s;
    }).join("");
    const fmtRel = (v) => (v == null ? "—" : `${v}%`);
    let rLine = "";
    let rOpen = false;
    rows.forEach((r, i) => {
      if (r.cum_rate == null || !Number.isFinite(Number(r.cum_rate))) { rOpen = false; return; }
      rLine += `${rOpen ? "L" : "M"}${xCenter(i).toFixed(1)},${yOf(Number(r.cum_rate), 100).toFixed(1)}`;
      rOpen = true;
    });
    svg.innerHTML = `${this._buildAxesSvg(rows, padL, padT, plotW, plotH, maxCnt, "", 100, "%", xCenter)}${bars}${rLine ? `<path d="${rLine}" fill="none" stroke="#A855F7" stroke-width="2.1"/>` : ""}<line id="axh-rel" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="var(--bh-lane-border, rgba(255,255,255,0.45))" stroke-width="1" visibility="hidden"/>`;

    this._chartMeta.rel = {
      rows, W, H, padL, padT, plotW, plotH, count: n, useCenters: true, xFn: xCenter,
      scrubFn: (r) => `<span class="scrub-kv"><span class="leg-swatch" style="background:#00AE42;"></span><b>${r.ok} ok</b></span><span class="scrub-kv"><span class="leg-swatch" style="background:#E05252;"></span><b>${r.fail} fail</b></span>${r.canc ? `<span class="scrub-kv"><span class="leg-swatch" style="background:#E5A00D;"></span><b>${r.canc} canc</b></span>` : ""}<span class="scrub-kv"><span class="leg-swatch" style="background:#A855F7;"></span><b>${isFiltered ? fmtRel(r._span_rate) : fmtRel(r.cum_rate)}</b>${isFiltered ? ` <small style="color:var(--bh-text-muted);">(${fmtRel(r.cum_rate)})</small>` : ""}</span><span class="scrub-kv"><span style="color:var(--bh-warn-fg);">$${Number(r.cost).toFixed(2)}</span></span>`,
      htmlFn: (r) => `<div class="tt-row"><span>Successful</span><b style="color:var(--bh-accent-fg, #00C84D);">${r.ok}</b></div><div class="tt-row"><span>Failed</span><b style="color:var(--bh-err-fg, #E05252);">${r.fail}</b></div><div class="tt-row"><span>Cancelled</span><b style="color:var(--bh-warn-fg, #E5A00D);">${r.canc || 0}</b></div><div class="tt-row"><span>Daily Spend</span><b style="color:var(--bh-warn-fg, #F59E0B);">$${Number(r.cost).toFixed(2)}</b></div><div class="tt-row"><span>${isFiltered ? "Span Reliability" : "Cum. Reliability"}</span><b style="color:#C084FC;">${isFiltered ? `${fmtRel(r._span_rate)} <small style="color:var(--bh-text-muted);font-weight:500;">(${fmtRel(r.cum_rate)} all)</small>` : fmtRel(r.cum_rate)}</b></div>`,
    };
  }

  _scheduleHover() {
    if (this._rafHover) return;
    this._rafHover = requestAnimationFrame(() => { this._rafHover = null; this._updateHover(); });
  }

  _updateHover() {
    for (const cid of ["cum", "daily", "rel"]) {
      const xh = this.shadowRoot.getElementById(`axh-${cid}`), tt = this.shadowRoot.getElementById(`tt-${cid}`), sb = this.shadowRoot.getElementById(`sb-${cid}`), m = this._chartMeta[cid];
      if (!xh || !m) continue;
      if (this._hoverIdx !== null && m.rows[this._hoverIdx]) {
        const hx = m.xFn(this._hoverIdx);
        xh.setAttribute("x1", hx.toFixed(1)); xh.setAttribute("x2", hx.toFixed(1)); xh.setAttribute("visibility", "visible");
        const useDocked = this._hoverIsTouch || m.W < 540;
        if (this._hoverChart === cid) {
          const r = m.rows[this._hoverIdx];
          if (useDocked && sb && m.scrubFn) {
            if (tt) tt.style.display = "none";
            sb.innerHTML = `<div class="scrub-top"><span>${escHtml(r.d)}</span><span style="color:var(--bh-text-muted);">${r.ok + r.fail} prints</span></div><div class="scrub-vals">${m.scrubFn(r, this._hoverIdx)}</div>`;
            sb.classList.add("visible");
          } else if (tt) {
            if (sb) sb.classList.remove("visible");
            tt.innerHTML = `<div class="tt-time"><span>${escHtml(r.d)}</span><span>${r.ok + r.fail} prints</span></div>` + m.htmlFn(r, this._hoverIdx);
            tt.style.display = "block";
            tt.style.left = `${hx > m.W * 0.56 ? Math.max(8, hx - 225) : Math.min(m.W - 205, hx + 14)}px`;
            tt.style.top = `${m.padT + 4}px`;
          }
        } else {
          if (tt) tt.style.display = "none";
          if (sb) sb.classList.remove("visible");
        }
      } else {
        xh.setAttribute("visibility", "hidden");
        if (tt) tt.style.display = "none";
        if (sb) sb.classList.remove("visible");
      }
    }
  }
}

