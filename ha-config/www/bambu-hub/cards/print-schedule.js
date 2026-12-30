import { extractLiveEnderPrint } from "../core/ender-state.js";
import { BambuBaseCard } from "../core/base-card.js";
import { openPrintModal } from "../modal/print-modal.js";
import {
  PREFIX_DEFAULT,
  escHtml,
  extractLivePrint,
  fmtClock,
  getPrintColors,
  isTouchDevice,
  syncThemeClass,
} from "../core/util.js";
import {
  loadPrintTimeline,
} from "../core/api.js";
import {
  formatSpanLabel,
  getAnalyticsSpan,
  isInWindow,
  onAnalyticsSpanChange,
  resolveWindow,
} from "../core/analytics-span.js";
import {
  getPrinterFilter,
  matchesPrinterFilter,
  normalizePrinterId,
  onPrinterFilterChange,
} from "../core/printer-filter.js";

const CARD_CSS = `
ha-card { width: calc(100% - 24px) !important; max-width: calc(100% - 24px) !important; margin: 12px 12px 0px !important; box-sizing: border-box; }
@media (max-width: 680px) { ha-card { width: calc(100% - 16px) !important; max-width: calc(100% - 16px) !important; margin: 12px 8px 0px !important; } }
.kpi-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); background: var(--secondary-background-color, #13161B); }
      .kpi { padding: 10px 16px; border-right: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.05)); }
      .kpi:last-child { border-right: none; }
      .kpi-lbl { font-size: var(--bh-fs-sm); color: var(--secondary-text-color, #8B939F); }
      .kpi-val { font-size: var(--bh-fs-lg); font-weight: 700; color: var(--primary-text-color, #EEF2F6); margin-top: 3px; }
      .swim-wrap { padding: 12px 16px 14px; }
      .hour-axis { display: grid; grid-template-columns: 96px 1fr 52px; font-size: var(--bh-fs-xs); color: #7D8592; margin-bottom: 6px; }
      .hour-ticks { display: flex; justify-content: space-between; padding: 0 2px; }
      .swim-row { display: grid; grid-template-columns: 96px 1fr 52px; align-items: center; gap: 10px; margin-bottom: 5px; }
      .day-lbl { font-size: var(--bh-fs-sm); color: var(--primary-text-color, #BFC7D1); font-weight: 500; white-space: nowrap; }
      .day-lbl.today { color: var(--bh-accent-fg, #36E875); font-weight: 700; }
      .lane { position: relative; height: 22px; background: var(--bh-lane-bg, rgba(255,255,255,0.035)); border: 1px solid var(--bh-lane-border, rgba(255,255,255,0.16)); border-radius: 2px; overflow: hidden; }
      .lane-grid { position: absolute; inset: 0; background-image: linear-gradient(to right, var(--bh-grid-line, rgba(255,255,255,0.05)) 1px, transparent 1px); background-size: 12.5% 100%; pointer-events: none; }
      .p-block {
        position: absolute; top: 1px; bottom: 1px; border-radius: 2px; cursor: pointer; min-width: 5px;
        box-sizing: border-box; overflow: hidden; font-size: var(--bh-fs-xs); font-weight: 700; line-height: 18px;
        padding: 0 6px; white-space: nowrap; transition: filter 0.12s;
      }
      @media (hover: hover) { .p-block:hover { filter: brightness(1.18); z-index: 5; } }
      .p-eta { position: absolute; top: 2px; bottom: 2px; border: 1px dashed rgba(0, 224, 85, 0.7); background: rgba(0, 200, 77, 0.10); border-radius: 2px; pointer-events: none; }
      .now-line { position: absolute; top: 0; bottom: 0; width: 1.5px; background: #00E055; box-shadow: 0 0 5px #00E055; pointer-events: none; z-index: 4; }
      .day-hrs { text-align: right; font-size: var(--bh-fs-sm); color: var(--secondary-text-color, #8B939F); }
      .inspector {
        margin: 4px 16px 14px; padding: 10px 14px; background: var(--primary-background-color, #101317);
        border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.10)); border-radius: 3px;
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; font-size: var(--bh-fs-sm);
      }
      .hm-grid { display: flex; flex-wrap: wrap; gap: 6px; padding: 14px 16px; }
      .hm-cell { width: 48px; height: 40px; border-radius: 3px; border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); display: flex; flex-direction: column; align-items: center; justify-content: center; font-size: var(--bh-fs-xs); }
      @media (max-width: 680px) {
        .sched-hint-badge { display: none; }
        .kpi-strip { grid-template-columns: repeat(4, minmax(0, 1fr)); }
        .kpi { padding: 5px 4px; text-align: center; border-bottom: none; min-width: 0; }
        .kpi-lbl { font-size: 9.5px; white-space: nowrap; }
        .kpi-val { font-size: 13px; margin-top: 1px; white-space: nowrap; }
        .swim-wrap { padding: 8px 8px 10px; }
        .hour-axis { grid-template-columns: 1fr; margin-bottom: 6px; padding: 0 2px; }
        .hour-axis > div:first-child, .hour-axis > div:last-child { display: none; }
        .hour-ticks span:nth-child(even) { display: none; }
        .swim-row {
          grid-template-columns: 1fr auto;
          row-gap: 3px;
          column-gap: 8px;
          margin-bottom: 8px;
          padding-bottom: 6px;
          border-bottom: 1px solid var(--bh-row-border, rgba(255,255,255,0.05));
        }
        .swim-row:last-child { border-bottom: none; margin-bottom: 0; padding-bottom: 0; }
        .day-lbl { grid-column: 1; grid-row: 1; font-size: var(--bh-fs-xs); }
        .day-hrs { grid-column: 2; grid-row: 1; font-size: var(--bh-fs-xs); font-weight: 600; }
        .lane { grid-column: 1 / -1; grid-row: 2; height: 28px; }
        .p-block { line-height: 24px; font-size: 11px; padding: 0 5px; }
        .inspector { margin: 4px 8px 10px; padding: 8px 10px; }
        .hm-grid { padding: 8px; gap: 4px; }
        .hm-cell { width: 42px; height: 36px; }
      }
`;

/** DST-safe local calendar day span count (inclusive). */
export function calendarDaySpanCount(startDayMs, endDayMs) {
  return Math.max(1, Math.min(365, Math.round((endDayMs - startDayMs) / 86400000) + 1));
}

/** Fleet/per-printer duty cycle metrics (STAT-8): never adds two printers over 1x span. */
export function computeDutyMetrics(prints, winStart, now, printerFilter = "all") {
  let activeMs = 0;
  let x2dMs = 0;
  let enderMs = 0;
  for (const p of Array.isArray(prints) ? prints : []) {
    if (!matchesPrinterFilter(p?.printer_id, printerFilter)) continue;
    const s = Math.max(winStart, Number(p?.start_ms || 0));
    const e = Math.min(now, Number(p?.end_ms || 0));
    if (e <= s) continue;
    const dur = e - s;
    activeMs += dur;
    if (normalizePrinterId(p?.printer_id) === "ender_s1_plus") enderMs += dur;
    else x2dMs += dur;
  }
  const spanRealMs = Math.max(3600000, now - winStart);
  const printerCount = printerFilter === "all" ? 2 : 1;
  const utilPct = Math.min(100, (activeMs / (spanRealMs * printerCount)) * 100).toFixed(1);
  const avgHrsDay = (activeMs / 3600000 / Math.max(1, spanRealMs / 86400000)).toFixed(1);
  return {
    activeMs,
    spanRealMs,
    printerCount,
    utilPct,
    avgHrsDay,
    byPrinter: {
      x2dPct: Math.min(100, (x2dMs / spanRealMs) * 100).toFixed(1),
      enderPct: Math.min(100, (enderMs / spanRealMs) * 100).toFixed(1),
    },
  };
}

/* =========================================================================
 * 3. <bambu-schedule-v4> — Real-Color 24h Swimlane Matrix + Click Popup Modal
 * ========================================================================= */
export class BambuPrintSchedule extends BambuBaseCard {
  constructor() {
    super();
    const savedSpan = getAnalyticsSpan();
    this._hass = null;
    this._days = 14;
    this._rangeDays = savedSpan.rangeDays;
    this._dateFrom = savedSpan.dateFrom;
    this._dateTo = savedSpan.dateTo;
    this._view = "swimlane";
    this._prints = [];
    this._tlVersion = 0;
    this._lastStatsUpd = "";
    this._selectedPrint = null;
    this._lastLoad = 0;
    this._lastRenderSig = "";
    this._printerFilter = getPrinterFilter();
    this._unsubPf = null;
    this._unsubSpan = null;
  }

  setConfig(config) {
    this._config = config || {};
    this._prefix = this._config.printer_prefix || PREFIX_DEFAULT;
    this._days = this._config.days || 14;
    this._buildDOM();
  }

  getCardSize() { return 8; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 12 }; }

  connectedCallback() {
    const bump = () => {
      if (!this._hass) return;
      this._lastLoad = Date.now();
      loadPrintTimeline(true).then((tl) => {
        this._prints = tl.prints || [];
        this._tlVersion = Number(tl.generated_ms || 0) || (this._tlVersion + 1);
        this._render(true);
      });
    };
    this.listen(document, "visibilitychange", () => { if (!document.hidden) bump(); });
    this.listen(window, "location-changed", bump);
    this.listen(window, "bambu-print-updated", bump);
    this._unsubSpan = onAnalyticsSpanChange((d) => this._applySpan(d));
    this._unsubPf = onPrinterFilterChange((f) => {
      this._printerFilter = f;
      this._syncSpanBadge();
      this._render(true);
    });
    this._applySpan(getAnalyticsSpan());
  }
  disconnectedCallback() {
    if (typeof this._unsubPf === "function") { this._unsubPf(); this._unsubPf = null; }
    if (typeof this._unsubSpan === "function") { this._unsubSpan(); this._unsubSpan = null; }
    super.disconnectedCallback();
  }

  _syncSpanBadge() {
    const sb = this.shadowRoot?.getElementById("sched-span-badge");
    if (sb) sb.textContent = formatSpanLabel(this._rangeDays, this._dateFrom, this._dateTo, this._printerFilter);
  }

  _applySpan(d) {
    this._rangeDays = Number.isFinite(d.rangeDays) ? d.rangeDays : 0;
    this._dateFrom = this._rangeDays === -1 ? (d.dateFrom || "") : "";
    this._dateTo = this._rangeDays === -1 ? (d.dateTo || "") : "";
    this._syncSpanBadge();
    this._syncBtns();
    this._render(true);
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._root) this._buildDOM();
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), hass);
    const now = Date.now();
    const statsUpd = hass?.states?.["sensor.x2d_print_log_stats"]?.last_updated || "";
    const statsChanged = Boolean(statsUpd && this._lastStatsUpd && statsUpd !== this._lastStatsUpd);
    if (statsUpd) this._lastStatsUpd = statsUpd;
    if (statsChanged || now - this._lastLoad > 8000) {
      this._lastLoad = now;
      loadPrintTimeline(statsChanged).then((tl) => {
        this._prints = tl.prints || [];
        this._tlVersion = Number(tl.generated_ms || 0) || (this._tlVersion + 1);
        this._render(statsChanged);
      });
    } else this._render(false);
  }

  _buildDOM() {
    this.applyStyles(CARD_CSS);
    this.shadowRoot.innerHTML = `
      
      <ha-card id="root">
        <div class="hdr">
          <div class="hdr-title">
            <span>24-Hour Print Schedule Matrix & Utilization</span>
            <span class="badge sched-hint-badge">Click any print for details, preview & timelapse</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <span class="badge" id="sched-span-badge">ALL TIME</span>
            <div class="btn-group">
              <button class="tb-btn active" data-view="swimlane">SWIMLANES</button>
              <button class="tb-btn" data-view="heatmap">ALL-TIME MAP</button>
            </div>
          </div>
        </div>
        <div class="kpi-strip" id="kpis"></div>
        <div id="body" style="position:relative;"></div>
        <div id="inspector-slot"></div>
      </ha-card>
    `;
    this._root = this.shadowRoot.getElementById("root");
    if (!Number.isFinite(this._rangeDays)) this._rangeDays = 0;
    this._lastRenderSig = "";
    this.shadowRoot.querySelector("[data-view='swimlane']")?.addEventListener("click", () => {
      this._view = "swimlane"; this._syncBtns(); this._render(true);
    });
    this.shadowRoot.querySelector("[data-view='heatmap']")?.addEventListener("click", () => {
      this._view = "heatmap"; this._syncBtns(); this._render(true);
    });
    this._applySpan(getAnalyticsSpan());
  }

  _syncBtns() {
    this.shadowRoot.querySelector("[data-view='swimlane']")?.classList.toggle("active", this._view === "swimlane");
    this.shadowRoot.querySelector("[data-view='heatmap']")?.classList.toggle("active", this._view === "heatmap");
  }

  _render(force = false) {
    if (!this._root) return;
    const liveX2d = this._printerFilter !== "ender_s1_plus" ? extractLivePrint(this._hass, this._prefix) : null;
    const liveEnder = this._printerFilter !== "x2d" ? extractLiveEnderPrint(this._hass) : null;
    const liveJobs = [liveX2d, liveEnder].filter((j) => j && matchesPrinterFilter(j.printer_id || (j.id === "LIVE_ENDER" ? "ender_s1_plus" : "x2d"), this._printerFilter));
    const histLen = (this._hass?.states["sensor.x2d_print_log_stats"]?.attributes?.daily_history || []).length;
    const sig = `${this._printerFilter}:${this._view}:${this._rangeDays || 0}:${this._dateFrom || ""}:${this._dateTo || ""}:${this._tlVersion}:${this._prints.length}:${this._prints[0]?.id || ""}:${histLen}:${liveJobs.length ? liveJobs.map((l) => `${l.id}:${l.name}:${l.progress}`).join("|") + ":" + Math.floor(Date.now() / 60000) : `idle:${Math.floor(Date.now() / 300000)}`}`;
    if (!force && sig === this._lastRenderSig) return;
    this._lastRenderSig = sig;

    const _fPrints = (this._prints || []).filter((p) => matchesPrinterFilter(p.printer_id, this._printerFilter));
    const allPrints = liveJobs.length ? [...liveJobs, ..._fPrints] : _fPrints;
    const validStarts = allPrints.map((p) => Number(p.start_ms || 0)).filter((t) => t > 0);
    const earliestPrintMs = validStarts.length ? Math.min(...validStarts) : (Date.now() - 86400000);
    const win = resolveWindow(this._rangeDays, this._dateFrom, this._dateTo);
    const now = this._rangeDays === -1 && this._dateTo ? Math.min(Date.now(), win.endMs) : Date.now();
    const rawWinStart = this._rangeDays === 0 ? earliestPrintMs : win.startMs;
    const winStart = Math.max(rawWinStart, earliestPrintMs);

    let winCount = 0;
    for (const p of allPrints) {
      const s = Math.max(winStart, p.start_ms), e = Math.min(now, p.end_ms);
      if (this._rangeDays === 0 ? (e > s) : isInWindow(p.start_ms || p.end_ms || 0, win)) winCount++;
    }
    const duty = computeDutyMetrics(allPrints, winStart, now, this._printerFilter);
    const { activeMs, utilPct, avgHrsDay } = duty;

    const kpiEl = this.shadowRoot.getElementById("kpis");
    if (kpiEl) {
      const totHrsWin = (activeMs / 3600000).toFixed(1);
      const dutySub = this._printerFilter === "all"
        ? ` <span style="font-size:var(--bh-fs-xs);font-weight:500;color:var(--secondary-text-color,#8B939F);">X2D ${duty.byPrinter.x2dPct}% · S1+ ${duty.byPrinter.enderPct}%</span>`
        : "";
      kpiEl.innerHTML = `
        <div class="kpi"><div class="kpi-lbl">Duty Cycle${this._printerFilter === "all" ? " (Avg)" : ""}</div><div class="kpi-val" style="color:var(--bh-accent-fg, #00C84D);">${utilPct}%${dutySub}</div></div>
        <div class="kpi"><div class="kpi-lbl">Total Active Hrs</div><div class="kpi-val">${totHrsWin} h</div></div>
        <div class="kpi"><div class="kpi-lbl">Avg Print Hrs / Day</div><div class="kpi-val">${avgHrsDay} h</div></div>
        <div class="kpi"><div class="kpi-lbl">Jobs in Window</div><div class="kpi-val">${winCount}</div></div>
      `;
    }

    const body = this.shadowRoot.getElementById("body");
    if (!body) return;

    if (this._view === "heatmap") {
      const hist = this._printerFilter === "all"
        ? (this._hass?.states["sensor.x2d_print_log_stats"]?.attributes?.daily_history || [])
        : (() => {
            const byD = new Map();
            for (const p of allPrints) {
              if (p.isLive) continue;
              const dt = new Date(p.start_ms || p.end_ms || 0);
              const k = `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,"0")}-${String(dt.getDate()).padStart(2,"0")}`;
              const b = byD.get(k) || { d: k, hours: 0, grams: 0, ok: 0, fail: 0, canc: 0 };
              b.hours += Number(p.duration_mins || 0) / 60;
              b.grams += Number(p.weight_g || 0);
              if (p.status === "Success") b.ok++; else if (p.status === "Cancelled") b.canc++; else b.fail++;
              byD.set(k, b);
            }
            return [...byD.values()].sort((a, b) => a.d.localeCompare(b.d));
          })();
      const maxH = Math.max(1, ...hist.map((d) => d.hours || 0));
      body.innerHTML = `
        <div class="hm-grid">
          ${hist.map((d) => {
            const alpha = d.hours > 0 ? (0.18 + 0.72 * Math.min(1, d.hours / maxH)).toFixed(2) : "0.03";
            const bg = d.hours > 0 ? `rgba(0, 174, 66, ${alpha})` : "rgba(255,255,255,0.03)";
            return `<div class="hm-cell" style="background:${bg};" data-tip="${d.d}: ${d.hours}h · ${d.grams}g · ${d.ok} ok / ${d.fail} fail${d.canc ? ` / ${d.canc} canc` : ""}"><span style="font-weight:700;color:var(--primary-text-color, #EEF2F6);">${escHtml(d.d.slice(5))}</span><span style="color:var(--secondary-text-color, #BFC7D1);">${d.hours > 0 ? `${d.hours.toFixed(1)}h` : "—"}</span></div>`;
          }).join("")}
        </div>
      `;
    } else {
      const rows = [];
      const todayMidnight = new Date();
      todayMidnight.setHours(0, 0, 0, 0);
      const endDay = this._dateTo ? new Date(this._dateTo + "T00:00:00") : new Date(todayMidnight);
      endDay.setHours(0, 0, 0, 0);
      const endDayMs = Math.min(todayMidnight.getTime(), endDay.getTime());
      const earliestDay = new Date(earliestPrintMs);
      earliestDay.setHours(0, 0, 0, 0);
      const endDayObj = new Date(endDayMs);
      let startDayMs = earliestDay.getTime();
      if (this._rangeDays === -1 && this._dateFrom) {
        startDayMs = Math.max(earliestDay.getTime(), new Date(this._dateFrom + "T00:00:00").getTime());
      } else if (this._rangeDays > 0) {
        const rdStart = new Date(endDayObj.getFullYear(), endDayObj.getMonth(), endDayObj.getDate() - (this._rangeDays - 1), 0, 0, 0, 0).getTime();
        startDayMs = Math.max(earliestDay.getTime(), rdStart);
      }
      const dayCount = calendarDaySpanCount(startDayMs, endDayMs);

      for (let i = 0; i < dayCount; i++) {
        const dayStart = new Date(endDayObj.getFullYear(), endDayObj.getMonth(), endDayObj.getDate() - i, 0, 0, 0, 0);
        const nextDayStart = new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1, 0, 0, 0, 0);
        const sMs = dayStart.getTime(), eMs = nextDayStart.getTime();
        const daySpanMs = Math.max(1, eMs - sMs);
        const isToday = sMs === todayMidnight.getTime();
        const lbl = isToday ? "Today" : dayStart.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });

        let dayActiveMs = 0;
        const blocks = [];
        for (const p of allPrints) {
          const ps = Math.max(sMs, p.start_ms), pe = Math.min(eMs, p.end_ms);
          if (pe > ps) {
            dayActiveMs += pe - ps;
            const leftPct = ((ps - sMs) / daySpanMs) * 100;
            const widthPct = Math.max(0.45, ((pe - ps) / daySpanMs) * 100);
            const pc = getPrintColors(p);
            const failEdge = p.status === "Failed" ? "border-left:3px solid #E05252;" : (p.status === "Cancelled" ? "border-left:3px solid #E5A00D;" : "");
            blocks.push(`
              <div class="p-block" data-pid="${escHtml(p.id)}"
                   style="left:${leftPct.toFixed(2)}%;width:${widthPct.toFixed(2)}%;background:${pc.bg};border:1px solid ${pc.borderColor};${failEdge}color:${pc.textColor};text-shadow:${pc.textShadow};">
                ${widthPct >= 5 ? `${p.status === "Failed" ? "[!] " : ""}${escHtml(p.name)}` : ""}
              </div>
            `);
          }
          if (p.isLive && p.eta_ms > p.end_ms) {
            const gs = Math.max(sMs, p.end_ms), ge = Math.min(eMs, p.eta_ms);
            if (ge > gs) blocks.push(`<div class="p-eta" style="left:${(((gs - sMs) / daySpanMs) * 100).toFixed(2)}%;width:${(((ge - gs) / daySpanMs) * 100).toFixed(2)}%;"></div>`);
          }
        }
        const nowMarker = isToday ? `<div class="now-line" style="left:${(((now - sMs) / daySpanMs) * 100).toFixed(2)}%;"></div>` : "";
        const hrsTxt = dayActiveMs > 0 ? `${(dayActiveMs / 3600000).toFixed(1)}h` : "—";
        rows.push(`<div class="swim-row"><div class="day-lbl ${isToday ? "today" : ""}">${escHtml(lbl)}</div><div class="lane"><div class="lane-grid"></div>${blocks.join("")}${nowMarker}</div><div class="day-hrs">${hrsTxt}</div></div>`);
      }

      body.innerHTML = `<div class="swim-wrap"><div class="hour-axis"><div></div><div class="hour-ticks"><span>12a</span><span>3a</span><span>6a</span><span>9a</span><span>12p</span><span>3p</span><span>6p</span><span>9p</span><span>12a</span></div><div style="text-align:right;">RUN</div></div>${rows.join("")}</div><div class="tooltip" id="sched-tt"></div>`;

      const schedTt = body.querySelector("#sched-tt");
      const posTt = (ev) => {
        if (!schedTt || schedTt.style.display !== "block") return;
        const r = body.getBoundingClientRect();
        const px = ev.clientX - r.left;
        const py = ev.clientY - r.top;
        const ttW = schedTt.offsetWidth || 235;
        const ttH = schedTt.offsetHeight || 135;
        const left = px > r.width * 0.56
          ? Math.max(8, px - ttW - 12)
          : Math.min(Math.max(8, r.width - ttW - 8), px + 12);
        const fitsBelow = py + 14 + ttH <= r.height - 6;
        const top = fitsBelow
          ? Math.max(6, py + 14)
          : Math.max(6, Math.min(r.height - ttH - 6, py - ttH - 12));
        schedTt.style.left = `${left}px`;
        schedTt.style.top = `${top}px`;
      };
      body.querySelectorAll(".p-block").forEach((el) => {
        el.addEventListener("mouseenter", (ev) => {
          if (isTouchDevice()) return;
          const pid = el.dataset.pid;
          const found = allPrints.find((x) => String(x.id) === String(pid));
          if (!found || !schedTt) return;
          const pc = getPrintColors(found);
          const stCls = found.status === "Success" ? "live" : (found.status === "Failed" ? "err" : "warn");
          schedTt.innerHTML = `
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
            <div class="tt-row"><span>Duration · Wt</span><span>${escHtml(found.duration)} · ${found.weight_g || 0}g</span></div>
            <div style="margin-top:4px;font-size:var(--bh-fs-xs);color:var(--secondary-text-color);">Click for details &amp; media</div>
          `;
          schedTt.style.display = "block";
          posTt(ev);
        });
        el.addEventListener("mousemove", posTt);
        el.addEventListener("mouseleave", () => { if (schedTt) schedTt.style.display = "none"; });
        el.addEventListener("click", () => {
          const pid = el.dataset.pid;
          const found = allPrints.find((x) => String(x.id) === String(pid));
          if (found) {
            this._selectedPrint = found;
            this._renderInspector();
            openPrintModal(this._hass, this._prefix, found);
          }
        });
      });
    }

    if (this._selectedPrint) this._renderInspector();
    else { const sl = this.shadowRoot.getElementById("inspector-slot"); if (sl) sl.innerHTML = ""; }
  }

  _renderInspector() {
    const slot = this.shadowRoot.getElementById("inspector-slot");
    if (!slot) return;
    const p = this._selectedPrint;
    if (!p) { slot.innerHTML = ""; return; }
    const pc = getPrintColors(p);
    slot.innerHTML = `
      <div class="inspector">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="leg-swatch" style="width:11px;height:11px;background:${pc.bg};border:1px solid ${pc.borderColor};"></span>
          <b>${p.isLive ? `● LIVE: ${escHtml(p.name)}` : `#${escHtml(p.id)} · ${escHtml(p.name)}`}</b>
          <span class="badge ${p.status === "Failed" ? "err" : (p.status === "Cancelled" ? "warn" : (p.isLive ? "live" : ""))}">${escHtml(p.status)}</span>
          <span style="color:var(--secondary-text-color, #9AA3B0);">
            ${fmtClock(p.start_ms, true)} → ${fmtClock(p.end_ms, false)}${p.duration ? ` (${escHtml(p.duration)})` : ""}${p.weight_g != null ? ` · <b style="color:var(--primary-text-color, #D8DFE8);">${p.weight_g}g</b>` : ""}${p.cost ? ` · $${Number(p.cost).toFixed(2)}` : ""}${p.filament ? ` · ${escHtml(p.filament)}` : ""}
          </span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="pill-btn info" id="btn-open-modal">Media & Slicer Details</button>
          <button class="pill-btn accent" id="btn-open-telem">Inspect Thermal Curve ↗</button>
        </div>
      </div>
    `;
    this.shadowRoot.getElementById("btn-open-modal")?.addEventListener("click", () => openPrintModal(this._hass, this._prefix, p));
    this.shadowRoot.getElementById("btn-open-telem")?.addEventListener("click", () => {
      try { window.localStorage.setItem("bambu_focus_print_id", String(p.id)); } catch (_) {}
      window.dispatchEvent(new CustomEvent("bambu-focus-print", { detail: { printId: p.id } }));
      const curPath = window.location.pathname;
      const baseDash = curPath.split("/").slice(0, -1).join("/") || "/3d-printing";
      if (!curPath.endsWith("/telemetry")) {
        window.history.pushState(null, "", `${baseDash}/telemetry`);
        window.dispatchEvent(new CustomEvent("location-changed"));
      }
    });
  }
}

