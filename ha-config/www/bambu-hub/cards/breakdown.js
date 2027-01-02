import { activityHeatmap, reliabilityMatrix, costSummary, spoolUsage, colorWaffle } from "../core/charts.js";
import { colorFamily } from "../core/color.js";
import { buildPlateIconSvg } from "../core/hardware-icons.js";
import { BambuBaseCard } from "../core/base-card.js";
import {
  detectMaterial,
  escHtml,
  getPrintColors,
  getTagPalette,
  getTagPresets,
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
:host { display: block; height: 100%; }
      ha-card { height: 100%; display: flex; flex-direction: column; box-sizing: border-box; }
      .bd-grid { flex: 1; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); }
      .bd-col { padding: 12px 16px 14px; border-right: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.06)); }
      .bd-col:last-child { border-right: none; }
      @media (max-width: 680px) { .bd-col { padding: 10px 12px 12px; border-right: none; border-bottom: 1px solid var(--bh-border); } .bd-col:last-child { border-bottom: none; } }
      .col-t { font-size: var(--bh-fs-sm); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--secondary-text-color, #9AA3B0); margin-bottom: 10px; }
      .bar-item { margin-bottom: 9px; }
      .bar-item:last-child { margin-bottom: 0; }
      .bar-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: var(--bh-fs-sm); margin-bottom: 4px; }
      .bar-track { height: 6px; background: var(--input-fill-color, rgba(255,255,255,0.08)); border-radius: 2px; overflow: hidden; }
      .bar-fill { height: 100%; border-radius: 2px; }
      .mat-seg-bar { display: flex; height: 12px; border-radius: 2px; overflow: hidden; background: var(--input-fill-color, rgba(255,255,255,0.06)); margin-bottom: 10px; }
      .mat-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
`;

/* =========================================================================
 * 10. <bambu-breakdown-v4> — Clean Industrial Filaments, Materials, Duration
 *     & Nozzle Lifetime Bars (replaces ugly markdown tables)
 * ========================================================================= */
/** Aggregate X2D Left vs Right extruder totals from left_g/right_g only (STAT-4). */
export function computeX2dNozzleSides(prints) {
  const left = { nozzle: "Left", prints: 0, grams: 0, hours: 0 };
  const right = { nozzle: "Right", prints: 0, grams: 0, hours: 0 };
  for (const pr of Array.isArray(prints) ? prints : []) {
    if (normalizePrinterId(pr?.printer_id) !== "x2d") continue;
    const lg = Math.max(0, Number(pr?.left_g || 0));
    const rg = Math.max(0, Number(pr?.right_g || 0));
    const tot = lg + rg;
    if (tot <= 0) continue;
    const h = Math.max(0, Number(pr?.duration_mins || 0)) / 60;
    if (lg > 0) {
      left.prints += 1;
      left.grams += lg;
      left.hours += h * (lg / tot);
    }
    if (rg > 0) {
      right.prints += 1;
      right.grams += rg;
      right.hours += h * (rg / tot);
    }
  }
  return {
    left: { ...left, grams: Math.round(left.grams * 10) / 10, hours: Math.round(left.hours * 10) / 10 },
    right: { ...right, grams: Math.round(right.grams * 10) / 10, hours: Math.round(right.hours * 10) / 10 },
  };
}

/** 11E.4: summarize timeline `prints[].pauses` (schema v5) for the Interruptions panel. */
export function summarizePauses(prints) {
  const list = Array.isArray(prints) ? prints : [];
  const tracked = list.some((p) => Array.isArray(p?.pauses));
  const all = [];
  let pausedPrints = 0;
  for (const p of list) {
    const ps = Array.isArray(p?.pauses) ? p.pauses : [];
    if (ps.length) pausedPrints++;
    all.push(...ps);
  }
  const buckets = new Array(10).fill(0);
  const reasons = new Map();
  let lostS = 0;
  for (const z of all) {
    lostS += Number(z?.s) || 0;
    let pct = z?.pct;
    if ((pct === null || pct === undefined || pct === "") && z?.layer != null && z?.layers) pct = (100 * Number(z.layer)) / Number(z.layers);
    if (pct !== null && pct !== undefined && pct !== "" && Number.isFinite(Number(pct))) buckets[Math.min(9, Math.max(0, Math.floor(Number(pct) / 10)))]++;
    const key = String(z?.reason || z?.hms || z?.err || "unlabeled").trim() || "unlabeled";
    reasons.set(key, (reasons.get(key) || 0) + 1);
  }
  return {
    tracked,
    prints: list.length,
    pausedPrints,
    count: all.length,
    lostMin: lostS / 60,
    buckets,
    reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([reason, count]) => ({ reason, count })),
  };
}

export class BambuBreakdownCard extends BambuBaseCard {
  constructor() {
    super();
    const savedSpan = getAnalyticsSpan();
    this._tipTitles = true;
    this._hass = null;
    this._lastSig = "";
    this._allPrints = [];
    this._printsLoaded = false;
    this._tlVersion = 0;
    this._lastStatsUpd = "";
    this._lastStatsCost = "";
    this._rangeDays = savedSpan.rangeDays;
    this._dateFrom = savedSpan.dateFrom;
    this._dateTo = savedSpan.dateTo;
    this._printerFilter = getPrinterFilter();
    this._unsubPf = null;
    this._unsubSpan = null;
  }
  setConfig(config) { this._config = config || {}; getTagPresets(this._config); }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }
  connectedCallback() {
    this._unsubPf = onPrinterFilterChange((f) => {
      this._printerFilter = f;
      this._lastSig = "";
      this._render();
    });
    if (this.parentElement?.tagName === "HUI-CARD") this.parentElement.style.height = "100%";
    this._onTagsUpdated = () => this._refreshLiveTags(true);
    this._onPrintUpdated = () => this._refreshLiveTags(true);
    this._unsubSpan = onAnalyticsSpanChange((d) => {
      this._rangeDays = d.rangeDays;
      this._dateFrom = d.dateFrom;
      this._dateTo = d.dateTo;
      this._lastSig = "";
      this._render();
    });
    const saved = getAnalyticsSpan();
    this._rangeDays = saved.rangeDays;
    this._dateFrom = saved.dateFrom;
    this._dateTo = saved.dateTo;
    this.listen(window, "bambu-tags-updated", this._onTagsUpdated);
    this.listen(window, "bambu-print-updated", this._onPrintUpdated);
    this._refreshLiveTags(false);
  }
  disconnectedCallback() {
    if (typeof this._unsubPf === "function") { this._unsubPf(); this._unsubPf = null; }
    if (typeof this._unsubSpan === "function") { this._unsubSpan(); this._unsubSpan = null; }
    super.disconnectedCallback();
  }
  _computeStatsFromPrints(prints) {
    const tagMap = {}, filMap = {}, matMap = {}, nozMap = {}, plateMap = {};
    const durBuckets = [
      { label: "< 30m", prints: 0 },
      { label: "30m – 2h", prints: 0 },
      { label: "2h – 6h", prints: 0 },
      { label: "6h+", prints: 0 },
    ];
    let totG = 0;
    const detectMat = detectMaterial;
    for (const pr of prints) {
      const stL = String(pr.status || "").toLowerCase();
      const ok = stL === "success";
      const isCanc = stL === "cancelled";
      const g = Number(pr.weight_g || 0);
      const c = Number(pr.cost || 0);
      const mins = Number(pr.duration_mins || 0);
      const h = mins / 60.0;
      totG += g;

      const tgs = Array.isArray(pr.tags) && pr.tags.length ? pr.tags : ["Untagged"];
      for (const tg of tgs) {
        const e = tagMap[tg] || (tagMap[tg] = { tag: tg, prints: 0, ok: 0, fail: 0, grams: 0, cost: 0, hours: 0 });
        e.prints += 1; if (ok) e.ok += 1; else if (!isCanc) e.fail += 1; e.grams += g; e.cost += c; e.hours += h;
      }

      const spRows = Array.isArray(pr.spools) && pr.spools.length ? pr.spools : null;
      if (spRows) {
        const totPsG = spRows.reduce((acc, sr) => acc + Number(sr.grams || 0), 0);
        const scalePs = totPsG > 0 ? (g / totPsG) : (1 / spRows.length);
        const seenM = new Set();
        const seenFil = new Set();
        for (const sr of spRows) {
          const sg = totPsG > 0 ? (Number(sr.grams || 0) * scalePs) : (g * scalePs);
          const fName = String(sr.name || pr.filament || "").trim() || "Unknown";
          const mRaw = String(sr.material || "").trim().toUpperCase();
          const mName = mRaw || detectMat(fName);
          const me = matMap[mName] || (matMap[mName] = { material: mName, prints: 0, grams: 0 });
          if (!seenM.has(mName)) { me.prints += 1; seenM.add(mName); }
          me.grams += sg;
          const fe = filMap[fName] || (filMap[fName] = { filament: fName, color: sr.color || pr.color || "#00AE42", prints: 0, ok: 0, fail: 0, grams: 0 });
          if (!seenFil.has(fName)) {
            fe.prints += 1;
            if (ok) fe.ok += 1; else if (!isCanc) fe.fail += 1;
            seenFil.add(fName);
          }
          fe.grams += sg;
        }
      } else {
        const fName = pr.filament || "Unknown";
        const fe = filMap[fName] || (filMap[fName] = { filament: fName, color: pr.color || "#00AE42", prints: 0, ok: 0, fail: 0, grams: 0 });
        fe.prints += 1; if (ok) fe.ok += 1; else if (!isCanc) fe.fail += 1; fe.grams += g;

        const mName = detectMat(fName);
        const me = matMap[mName] || (matMap[mName] = { material: mName, prints: 0, grams: 0 });
        me.prints += 1; me.grams += g;
      }

      if (mins < 30) durBuckets[0].prints += 1;
      else if (mins < 120) durBuckets[1].prints += 1;
      else if (mins < 360) durBuckets[2].prints += 1;
      else durBuckets[3].prints += 1;

      const lg = Number(pr.left_g || 0), rg = Number(pr.right_g || 0);
      const ln = pr.left_nozzle || "";
      const rn = pr.right_nozzle || "";
      if (lg > 0 || (ln && rg <= 0)) {
        const k = ln || "Left Nozzle";
        const ne = nozMap[k] || (nozMap[k] = { nozzle: k, prints: 0, grams: 0, hours: 0 });
        ne.prints += 1; ne.grams += (lg > 0 ? lg : g); ne.hours += h;
      }
      if (rg > 0 || (rn && lg <= 0)) {
        const k = rn || "Right Nozzle";
        const ne = nozMap[k] || (nozMap[k] = { nozzle: k, prints: 0, grams: 0, hours: 0 });
        ne.prints += 1; ne.grams += (rg > 0 ? rg : (lg > 0 ? 0 : g)); ne.hours += h;
      }
      const bedName = String(pr.bed || "").trim();
      if (bedName) {
        const pk = pr.plate_id != null ? `id:${pr.plate_id}` : `nm:${bedName.toLowerCase()}`;
        const pe = plateMap[pk] || (plateMap[pk] = {
          name: bedName,
          style: pr.plate_style || "",
          color: pr.plate_color || "",
          printer_id: pr.printer_id || "x2d",
          prints: 0, ok: 0, fail: 0, cancel: 0, hours: 0,
        });
        pe.prints += 1;
        if (ok) pe.ok += 1;
        else if (isCanc) pe.cancel += 1;
        else pe.fail += 1;
        pe.hours += h;
      }
    }
    const plates = Object.values(plateMap).map((v) => ({
      name: v.name,
      style: v.style,
      color: v.color,
      printer_id: v.printer_id,
      prints: v.prints,
      ok: v.ok,
      fail: v.fail,
      cancel: v.cancel,
      hours: Math.round(v.hours * 10) / 10,
      rate: (v.ok + v.fail) ? Math.round((1000 * v.ok) / (v.ok + v.fail)) / 10 : null,
    })).sort((a, b) => (b.prints - a.prints) || (b.hours - a.hours));
    const tagStats = Object.values(tagMap).map((v) => ({
      tag: v.tag, prints: v.prints,
      success_rate: (v.ok + v.fail) ? Math.round((1000 * v.ok) / (v.ok + v.fail)) / 10 : null,
      grams: Math.round(v.grams * 10) / 10,
      cost: Math.round(v.cost * 100) / 100,
      hours: Math.round(v.hours * 10) / 10,
      avg_cost: v.prints ? Math.round((v.cost * 100) / v.prints) / 100 : 0,
    })).sort((a, b) => (b.prints - a.prints) || (b.grams - a.grams));
    const fils = Object.values(filMap).map((v) => ({
      filament: v.filament, color: v.color, prints: v.prints,
      grams: Math.round(v.grams * 10) / 10,
      success_rate: (v.ok + v.fail) ? Math.round((1000 * v.ok) / (v.ok + v.fail)) / 10 : null,
    })).sort((a, b) => b.grams - a.grams);
    const mats = Object.values(matMap).map((v) => ({
      material: v.material, prints: v.prints, grams: Math.round(v.grams * 10) / 10,
    })).sort((a, b) => b.grams - a.grams);
    const nozs = Object.values(nozMap).map((v) => ({
      nozzle: v.nozzle, prints: v.prints, grams: Math.round(v.grams * 10) / 10, hours: Math.round(v.hours * 10) / 10,
    })).sort((a, b) => b.grams - a.grams);
    return { tagStats, fils, mats, durs: durBuckets, nozs, plates, totG: Math.round(totG * 10) / 10, totP: prints.length };
  }
  async _refreshLiveTags(force = false) {
    try {
      const data = await loadPrintTimeline(force);
      this._allPrints = Array.isArray(data.prints) ? data.prints : [];
      this._printsLoaded = true;
      this._tlVersion = Number(data.generated_ms || 0) || (this._tlVersion + 1);
      this._liveTagStats = this._computeStatsFromPrints(this._allPrints).tagStats;
      this._lastSig = "";
      this._render();
    } catch (e) {}
  }
  set hass(hass) {
    const s = hass?.states?.["sensor.x2d_print_log_stats"];
    const nextUpd = s?.last_updated || "";
    const nextCost = String(s?.attributes?.total_cost ?? "");
    const changed = Boolean((nextUpd && nextUpd !== this._lastStatsUpd && this._lastStatsUpd !== "") || (nextCost !== this._lastStatsCost && this._lastStatsCost !== ""));
    if (nextUpd) this._lastStatsUpd = nextUpd;
    if (nextCost) this._lastStatsCost = nextCost;
    this._hass = hass;
    if (changed) this._refreshLiveTags(true);
    this._render();
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), hass);
  }

  _render() {
    if (!this._hass) return;
    const s = this._hass.states["sensor.x2d_print_log_stats"];
    if (!s) return;
    const a = s.attributes || {};
    const usePrints = this._printsLoaded || this._allPrints.length > 0;
    let fils = a.filament_stats || [];
    let mats = a.material_stats || [];
    let durs = a.duration_buckets || [];
    let nozs = a.nozzle_usage || [];
    let plates = [];
    let tagStats = (this._liveTagStats && this._liveTagStats.length) ? this._liveTagStats : (a.tag_stats || []);
    let dispPrints = Number(s.state || 0);
    let dispGrams = Number(a.total_grams || 0);
    let dispCost = Number(a.total_cost || 0);
    const rangeLabel = formatSpanLabel(this._rangeDays, this._dateFrom, this._dateTo, this._printerFilter);

    let pausePrints = this._allPrints;
    if (usePrints) {
      const win = resolveWindow(this._rangeDays, this._dateFrom, this._dateTo);
      const fPrints = this._allPrints.filter((pr) => {
        if (!matchesPrinterFilter(pr.printer_id, this._printerFilter)) return false;
        if (this._rangeDays === 0) return true;
        return isInWindow(pr.start_ms || pr.end_ms || 0, win);
      });
      pausePrints = fPrints;
      const comp = this._computeStatsFromPrints(fPrints);
      fils = comp.fils;
      mats = comp.mats;
      durs = comp.durs;
      nozs = comp.nozs;
      plates = comp.plates || [];
      tagStats = comp.tagStats;
      dispPrints = comp.totP;
      dispGrams = comp.totG;
      dispCost = Math.round(fPrints.reduce((acc, pr) => acc + (Number(pr.cost) || 0), 0) * 100) / 100;
    }
    const presets = getTagPresets(this._config);
    const pA = presets[0] || { name: "Preset 1", color: "#C084FC" };
    const pB = presets[1] || { name: "Preset 2", color: "#FDBA74" };
    const palA = getTagPalette(pA.name, presets);
    const palB = getTagPalette(pB.name, presets);
    const statA = tagStats.find((t) => t.tag.toLowerCase() === pA.name.toLowerCase()) || { tag: pA.name, prints: 0, cost: 0, grams: 0, hours: 0, avg_cost: 0, success_rate: null };
    const statB = tagStats.find((t) => t.tag.toLowerCase() === pB.name.toLowerCase()) || { tag: pB.name, prints: 0, cost: 0, grams: 0, hours: 0, avg_cost: 0, success_rate: null };

    const splitRow = (label, gv, pv, fmt, totOverride = null, showShare = true) => {
      const tot = (gv || 0) + (pv || 0);
      const gp = tot > 0 ? Math.round((gv / tot) * 100) : 0;
      const pp = tot > 0 ? (100 - gp) : 0;
      const totDisp = totOverride !== null ? fmt(totOverride) : fmt(tot);
      const gShare = showShare ? ` <span style="opacity:0.75;font-weight:600;font-size:var(--bh-fs-xs);">(${tot > 0 ? `${gp}%` : "—"})</span>` : "";
      const pShare = showShare ? ` <span style="opacity:0.75;font-weight:600;font-size:var(--bh-fs-xs);">(${tot > 0 ? `${pp}%` : "—"})</span>` : "";
      return `
        <div style="margin-bottom:8px;">
          <div style="display:flex;justify-content:space-between;font-size:var(--bh-fs-sm);margin-bottom:3px;">
            <span style="color:${pA.color};font-weight:700;">${fmt(gv)}${gShare}</span>
            <span style="color:var(--secondary-text-color,#9AA3B0);font-size:var(--bh-fs-xs);text-transform:uppercase;letter-spacing:0.05em;">${label} <b style="color:var(--bh-text);margin-left:3px;">${totDisp}</b></span>
            <span style="color:${pB.color};font-weight:700;">${fmt(pv)}${pShare}</span>
          </div>
          <div style="display:flex;height:7px;border-radius:4px;overflow:hidden;background:var(--bh-grid-line,rgba(128,128,128,0.16));gap:1px;">
            <div style="width:${gp}%;background:${pA.color};"></div>
            <div style="width:${pp}%;background:${pB.color};"></div>
          </div>
        </div>`;
    };

    const axes = [
      { k: "prints", lbl: "Prints" },
      { k: "cost", lbl: "Spend $" },
      { k: "grams", lbl: "Weight g" },
      { k: "hours", lbl: "Hours" },
      { k: "avg_cost", lbl: "Avg $" },
    ];
    const cx = 130, cy = 110, rad = 72;
    const radarPts = (obj) => axes.map((ax, i) => {
      const mx = Math.max(statA[ax.k] || 0, statB[ax.k] || 0, 1);
      const val = (obj[ax.k] || 0) / mx;
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length;
      return `${(cx + rad * val * Math.cos(ang)).toFixed(1)},${(cy + rad * val * Math.sin(ang)).toFixed(1)}`;
    }).join(" ");
    const radarGrid = [0.33, 0.66, 1.0].map((f) => {
      const pts = axes.map((_, i) => {
        const ang = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length;
        return `${(cx + rad * f * Math.cos(ang)).toFixed(1)},${(cy + rad * f * Math.sin(ang)).toFixed(1)}`;
      }).join(" ");
      return `<polygon points="${pts}" fill="none" stroke="var(--bh-grid-line,rgba(128,128,128,0.22))" stroke-width="1"/>`;
    }).join("");
    const fmtAx = (k, v) => k === "cost" || k === "avg_cost" ? "$" + Number(v || 0).toFixed(2) : k === "grams" ? Number(v || 0).toFixed(1) + " g" : k === "hours" ? Number(v || 0).toFixed(1) + " h" : String(v || 0);
    const radarAxes = axes.map((ax, i) => {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length;
      const x2 = cx + rad * Math.cos(ang), y2 = cy + rad * Math.sin(ang);
      const lx = cx + (rad + 24) * Math.cos(ang), ly = cy + (rad + 17) * Math.sin(ang);
      const mx = Math.max(statA[ax.k] || 0, statB[ax.k] || 0, 1);
      const gx = cx + rad * ((statA[ax.k] || 0) / mx) * Math.cos(ang), gy = cy + rad * ((statA[ax.k] || 0) / mx) * Math.sin(ang);
      const px = cx + rad * ((statB[ax.k] || 0) / mx) * Math.cos(ang), py = cy + rad * ((statB[ax.k] || 0) / mx) * Math.sin(ang);
      return `<line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--bh-grid-line,rgba(128,128,128,0.24))" stroke-width="1"/>
              <text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" fill="var(--bh-text-muted,#9AA3B0)" font-size="9.5" font-weight="600">${ax.lbl}</text>
              <circle cx="${gx.toFixed(1)}" cy="${gy.toFixed(1)}" r="3" fill="${pA.color}"/>
              <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3" fill="${pB.color}"/>
              <line class="radar-hit" data-ax="${ax.lbl}" data-gv="${escHtml(fmtAx(ax.k, statA[ax.k]))}" data-pv="${escHtml(fmtAx(ax.k, statB[ax.k]))}" data-tv="${escHtml(ax.k === "avg_cost" ? fmtAx(ax.k, (statA.prints + statB.prints) > 0 ? (statA.cost + statB.cost) / (statA.prints + statB.prints) : 0) : fmtAx(ax.k, (statA[ax.k] || 0) + (statB[ax.k] || 0)))}" x1="${cx}" y1="${cy}" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="transparent" stroke-width="22" style="cursor:crosshair;"/>`;
    }).join("");
    const radarSvg = `
      <div id="radar-wrap" style="position:relative;display:flex;justify-content:center;align-items:center;flex:1;">
        <svg viewBox="0 0 260 220" style="width:100%;max-width:310px;height:auto;display:block;margin:0 auto;">
          ${radarGrid}
          <polygon points="${radarPts(statA)}" fill="${palA.bg}" stroke="${pA.color}" stroke-width="1.8"/>
          <polygon points="${radarPts(statB)}" fill="${palB.bg}" stroke="${pB.color}" stroke-width="1.8"/>
          ${radarAxes}
        </svg>
        <div id="radar-tt" style="display:none;position:absolute;pointer-events:none;z-index:20;background:var(--bh-tooltip-bg,rgba(17,20,25,0.96));color:var(--bh-text,#EEF2F6);border:1px solid var(--bh-border-strong,rgba(255,255,255,0.18));border-radius:4px;padding:6px 9px;font-size:var(--bh-fs-sm);box-shadow:var(--bh-tooltip-shadow,0 8px 24px rgba(0,0,0,0.65));min-width:130px;"></div>
      </div>`;
    const totG = Math.max(1, Number(dispGrams || 0));
    const totP = Math.max(1, Number(dispPrints || 0));

    const sig = `${this._printerFilter}:${this._rangeDays}:${this._dateFrom}:${this._dateTo}:${this._tlVersion}:${dispPrints}:${dispGrams}:${dispCost}:${fils.length}:${nozs.length}:${JSON.stringify(tagStats)}`;
    if (sig === this._lastSig) return;
    this._lastSig = sig;

    const maxFilG = Math.max(1, ...fils.map((f) => f.grams || 0));
    const maxDurP = Math.max(1, ...durs.map((d) => d.prints || 0));
    const maxNozG = Math.max(1, ...nozs.map((n) => n.grams || 0));
    const matColors = { PLA: "#00C84D", "PLA-CF": "#16A34A", PETG: "#38BDF8", "PETG-CF": "#0EA5E9", TPU: "#A855F7", ABS: "#F59E0B", ASA: "#FB7185", PA: "#CBD5E1", "PA-CF": "#94A3B8", PC: "#60A5FA" };

    this.syncTheme();
    this.applyStyles(CARD_CSS);
    this.shadowRoot.innerHTML = `
      
      <ha-card>
        <div class="hdr">
          <div class="hdr-title">Filament, Material, Duration, Nozzle &amp; Head-to-Head</div>
          <span class="badge">${escHtml(rangeLabel)} · ${dispPrints} PRINTS · ${dispGrams} g</span>
        </div>
        <div class="bd-grid">
          <div class="bd-col">
            <div class="col-t">Filament Usage & Reliability</div>
            ${(() => {
              const filSpoolIds = new Map();
              for (const pr of pausePrints) {
                const srws = Array.isArray(pr?.spools) ? pr.spools : [];
                if (srws.length) {
                  for (const s of srws) {
                    const nm = String(s?.name || "").trim();
                    const sid = s?.spool_id != null && String(s.spool_id).trim() !== "" ? String(s.spool_id).trim() : "";
                    if (nm && sid) {
                      if (!filSpoolIds.has(nm)) filSpoolIds.set(nm, new Set());
                      filSpoolIds.get(nm).add(sid);
                    }
                  }
                } else {
                  const nms = String(pr?.filament || "").split(",").map((x) => x.trim()).filter(Boolean);
                  const sids = String(pr?.spool_id || "").split(",").map((x) => x.trim()).filter(Boolean);
                  if (nms.length === sids.length) {
                    nms.forEach((nm, i) => {
                      if (!filSpoolIds.has(nm)) filSpoolIds.set(nm, new Set());
                      filSpoolIds.get(nm).add(sids[i]);
                    });
                  }
                }
              }
              return fils.map((f) => {
                const pc = getPrintColors({ color: f.color, filament: f.filament });
                const pctTot = ((f.grams / totG) * 100).toFixed(1);
                const w = Math.round((f.grams / maxFilG) * 100);
                const sidArr = [...(filSpoolIds.get(String(f.filament || "").trim()) || [])].sort((a, b) => Number(a) - Number(b));
                const sidTag = sidArr.length ? sidArr.map((x) => `#${x}`).join(", ") : "";
                const tipHead = sidTag ? `${f.filament} (${sidTag})` : f.filament;
                const rateStr = f.success_rate == null ? "n/a" : `${f.success_rate}%`;
                return `
                <div class="bar-item" data-tip="${escHtml(tipHead)}\n${f.grams} g (${pctTot}% of total)\n${f.prints ?? "?"} prints · ${rateStr} success">
                  <div class="bar-top">
                    <span style="display:flex;align-items:center;gap:6px;min-width:0;overflow:visible;white-space:normal;overflow-wrap:break-word;">
                      <span class="leg-swatch" style="background:${pc.bg};border:1px solid ${pc.borderColor};"></span>
                      <b>${escHtml(f.filament)}${sidTag ? ` <span style="font-weight:500;opacity:0.75;">(${escHtml(sidTag)})</span>` : ""}</b>
                    </span>
                    <span style="color:var(--secondary-text-color, #8B939F);white-space:nowrap;">${f.grams}g (${pctTot}%) · ${rateStr}</span>
                  </div>
                  <div class="bar-track" style="background:rgba(128,128,128,0.16);"><div class="bar-fill" style="width:${w}%;background:${pc.bg};border:1px solid ${pc.borderColor};box-sizing:border-box;"></div></div>
                </div>
              `;
              }).join("");
            })()}
          </div>

          <div class="bd-col">
            <div class="col-t">Material Share</div>
            <div class="mat-seg-bar">
              ${mats.map((m) => `<div style="width:${((m.grams / totG) * 100).toFixed(1)}%;background:${matColors[m.material] || "#60A5FA"};" data-tip="${escHtml(m.material)}\n${escHtml(m.grams)} g · ${m.prints} prints"></div>`).join("")}
            </div>
            <div class="mat-chips">
              ${mats.map((m) => `
                <span class="leg-item" style="cursor:default;">
                  <span class="leg-swatch" style="background:${matColors[m.material] || "#60A5FA"};"></span>
                  <b>${escHtml(m.material)}</b>
                  <span class="leg-val">${m.grams}g (${((m.grams / totG) * 100).toFixed(1)}%) · ${m.prints}p</span>
                </span>
              `).join("")}
            </div>

            <div class="col-t" style="margin-top:8px;">Print Duration Mix</div>
            ${durs.map((d) => {
              const pct = Math.round((d.prints / totP) * 100);
              const w = Math.round((d.prints / maxDurP) * 100);
              return `
                <div class="bar-item" data-tip="${escHtml(d.label)}\n${d.prints} of ${dispPrints} prints (${pct}%)">
                  <div class="bar-top">
                    <b>${escHtml(d.label)}</b>
                    <span style="color:var(--secondary-text-color, #8B939F);">${d.prints} prints (${pct}%)</span>
                  </div>
                  <div class="bar-track"><div class="bar-fill" style="width:${w}%;background:#00AE42;"></div></div>
                </div>
              `;
            }).join("")}
            ${(() => {
              // A.1: true cost (filament spend; electricity is not metered)
              const cs = costSummary(pausePrints);
              if (!cs.total) return "";
              const $ = (v) => "$" + v.toFixed(2);
              return `<div class="col-t" style="margin-top:8px;">Cost &amp; Waste</div>
                <div class="bar-top" style="font-size:var(--bh-fs-sm);" data-tip="Filament spend\n${cs.prints} prints in range\nElectricity is not metered"><b>${$(cs.total)} spent</b><span style="color:var(--secondary-text-color, #8B939F);">${cs.prints} prints</span></div>
                <div class="bar-top" style="font-size:var(--bh-fs-sm);" data-tip="Cost of failed and cancelled prints\n${cs.wastePct.toFixed(0)}% of total spend"><b>${$(cs.wasted)} wasted</b><span style="color:var(--secondary-text-color, #8B939F);">${cs.wastePct.toFixed(0)}%</span></div>
                <div class="bar-top" style="font-size:var(--bh-fs-sm);" data-tip="Failure-adjusted\nTotal spend ÷ successful prints"><b>${cs.perGood === null ? "n/a" : $(cs.perGood)} per good print</b><span style="color:var(--secondary-text-color, #8B939F);">${cs.ok} ok</span></div>`;
            })()}
            ${(() => {
              // A.4: color waffle by grams printed
              const cw = colorWaffle(pausePrints, colorFamily);
              if (!cw.list.length) return "";
              const cells = cw.list.flatMap((r) => { const pc = getPrintColors({ color: r.hex, filament: "" }); return Array.from({ length: r.cells }, () => ({ ...r, pc })); });
              return `<div class="col-t" style="margin-top:8px;">Color Mix (by grams)</div>
                <div style="display:grid;grid-template-columns:repeat(20,1fr);gap:1px;">
                  ${cells.map((r) => `<span data-tip="${escHtml(r.family)}\n${r.grams.toFixed(0)} g · ${r.prints} print${r.prints === 1 ? "" : "s"}\n${((r.grams / cw.total) * 100).toFixed(0)}% of grams" style="aspect-ratio:1;border-radius:1px;box-sizing:border-box;background:${r.pc.bg};border:1px solid ${r.pc.borderColor};"></span>`).join("")}
                </div>`;
            })()}
          </div>

          <div class="bd-col">
            <div class="col-t">Nozzle Lifetime Wear</div>
            ${nozs.map((n) => {
              const w = Math.round((n.grams / maxNozG) * 100);
              return `
                <div class="bar-item" data-tip="${escHtml(n.nozzle)}\n${n.grams} g · ${n.hours} h\n${n.prints} prints">
                  <div class="bar-top">
                    <b style="overflow:visible;white-space:normal;overflow-wrap:anywhere;">${escHtml(n.nozzle)}</b>
                    <span style="color:var(--secondary-text-color, #8B939F);white-space:nowrap;">${n.grams}g · ${n.hours}h · ${n.prints}p</span>
                  </div>
                  <div class="bar-track"><div class="bar-fill" style="width:${w}%;background:#FDBA74;"></div></div>
                </div>
              `;
            }).join("")}

            ${(() => {
              if (!plates.length) return "";
              const maxP = Math.max(1, ...plates.map((pl) => pl.prints));
              return `<div class="col-t" style="margin-top:8px;">Build Plate Usage &amp; Reliability</div>
                ${plates.map((pl) => {
                  const w = Math.round((pl.prints / maxP) * 100);
                  const rateTxt = pl.rate === null ? "n/a" : `${pl.rate}% ok`;
                  return `<div class="bar-item" data-tip="${escHtml(pl.name)}\n${pl.prints} prints · ${pl.hours} h\n${pl.ok} ok · ${pl.fail} failed · ${pl.cancel} cancelled">
                    <div class="bar-top">
                      <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;">${buildPlateIconSvg(pl.style, { size: 16, name: pl.name, printerId: pl.printer_id, accentColor: pl.color })}<b style="overflow:visible;white-space:normal;overflow-wrap:anywhere;">${escHtml(pl.name)}</b></span>
                      <span style="color:var(--secondary-text-color, #8B939F);white-space:nowrap;">${pl.prints}p · ${pl.hours}h · ${escHtml(rateTxt)}</span>
                    </div>
                    <div class="bar-track"><div class="bar-fill" style="width:${w}%;background:#38BDF8;"></div></div>
                  </div>`;
                }).join("")}`;
            })()}

            ${(() => {
              // A.2: reliability by material (success rate excludes cancels)
              const rm = reliabilityMatrix(pausePrints, detectMaterial);
              if (!rm.length) return "";
              return `<div class="col-t" style="margin-top:8px;">Reliability by Material</div>
                ${rm.slice(0, 8).map((r) => `<div class="bar-top" style="font-size:var(--bh-fs-sm);" data-tip="${escHtml(r.material)}\n${r.ok} ok · ${r.fail} failed · ${r.cancel} cancelled\n${r.paused} with pauses · ${r.prints} total">
                  <b>${escHtml(r.material)}</b>
                  <span style="color:var(--secondary-text-color, #8B939F);white-space:nowrap;">${r.rate === null ? "n/a" : r.rate + "%"} · ${r.ok}/${r.fail}/${r.cancel} · ${r.prints} prints</span></div>`).join("")}
                <div style="font-size:10px;color:var(--bh-text-subtle);">ok / failed / cancelled</div>`;
            })()}
            ${(() => {
              // A.3: per-spool consumption (grams used and average per print)
              const su = spoolUsage(pausePrints);
              if (!su.length) return "";
              const mx = Math.max(1, ...su.map((r) => r.grams));
              return `<div class="col-t" style="margin-top:8px;">Spool Consumption</div>
                ${su.map((r) => {
                  const pc = getPrintColors({ color: r.color, filament: r.filament });
                  const nm = r.filament || `Spool #${r.id}`;
                  const tipHead = `${nm} (#${r.id})`;
                  return `<div class="bar-item" data-tip="${escHtml(tipHead)}\n${r.grams.toFixed(0)} g over ${r.prints} print${r.prints === 1 ? "" : "s"}\n${r.avgG.toFixed(0)} g average per print">
                  <div class="bar-top"><span style="display:flex;align-items:center;gap:6px;min-width:0;overflow:visible;white-space:normal;overflow-wrap:break-word;"><span class="leg-swatch" style="background:${pc.bg};border:1px solid ${pc.borderColor};"></span><b>${escHtml(nm)} <span style="font-weight:500;opacity:0.75;">(#${escHtml(r.id)})</span></b></span><span style="color:var(--secondary-text-color, #8B939F);white-space:nowrap;">${r.grams.toFixed(0)}g · ${r.prints}p</span></div>
                  <div class="bar-track" style="background:rgba(128,128,128,0.16);"><div class="bar-fill" style="width:${Math.round((r.grams / mx) * 100)}%;background:${pc.bg};border:1px solid ${pc.borderColor};box-sizing:border-box;"></div></div></div>`;
                }).join("")}`;
            })()}
          </div>
                  </div>
        <div class="bd-grid" style="border-top:1px solid var(--ha-card-border-color,rgba(255,255,255,0.08));">
          <div class="bd-col">
            ${(() => {
              // A.5: day-of-week x hour activity heatmap
              const hm = activityHeatmap(pausePrints);
              if (!hm.total) return "";
              const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
              return `<div class="col-t" style="margin-top:8px;">Print Activity (day × hour)</div>
                <div style="display:grid;grid-template-columns:28px repeat(24,1fr);gap:1px;font-size:9px;color:var(--bh-text-subtle);">
                  ${hm.grid.map((row, d) => `<span style="line-height:10px;">${days[d]}</span>` + row.map((v, h) => `<span data-tip="${days[d]} ${h}:00\n${v} print${v === 1 ? "" : "s"} started" style="height:10px;border-radius:1px;background:${v ? `rgba(0,174,66,${(0.2 + 0.8 * v / hm.max).toFixed(2)})` : "var(--bh-grid-line, rgba(128,128,128,0.16))"};"></span>`).join("")).join("")}
                </div>
                <div style="display:flex;justify-content:space-between;font-size:10px;color:var(--bh-text-subtle);margin-left:28px;"><span>0h</span><span>12h</span><span>23h</span></div>`;
            })()}
          </div>
          <div class="bd-col">
            ${(() => {
              // 11E.4: interruptions are tracked separately from terminal failures (A.2 / A.6)
              const ps = summarizePauses(pausePrints);
              if (!ps.tracked) {
                return `<div class="col-t" style="margin-top:8px;">Interruptions</div>
                  <div style="font-size:var(--bh-fs-xs);color:var(--bh-text-subtle);">Pause tracking starts after the 11E deploy (schema v5).</div>`;
              }
              const maxB = Math.max(1, ...ps.buckets);
              return `
                <div class="col-t" style="margin-top:8px;">Interruptions (Pauses)</div>
                <div class="bar-top" style="font-size:var(--bh-fs-sm);">
                  <b>${ps.count} pause${ps.count === 1 ? "" : "s"} · ${ps.lostMin.toFixed(0)} min lost</b>
                  <span style="color:var(--secondary-text-color, #8B939F);white-space:nowrap;">${ps.pausedPrints}/${ps.prints} prints (${ps.prints ? Math.round((ps.pausedPrints / ps.prints) * 100) : 0}%)</span>
                </div>
                <div data-tip="Pauses by job progress\nEach bar is a 10% slice of the print" style="display:flex;align-items:flex-end;gap:2px;height:26px;margin:4px 0 2px;">
                  ${ps.buckets.map((b, i) => `<div data-tip="${i * 10}–${i * 10 + 10}% of print\n${b} pause${b === 1 ? "" : "s"}" style="flex:1;height:${Math.max(2, Math.round((b / maxB) * 26))}px;background:${b ? "#FBBF24" : "var(--bh-grid-line, rgba(128,128,128,0.16))"};border-radius:1px;"></div>`).join("")}
                </div>
                <div style="display:flex;justify-content:space-between;font-size:10px;color:var(--bh-text-subtle);"><span>0%</span><span>layer progress</span><span>100%</span></div>
                ${ps.reasons.length ? `<div class="mat-chips" style="margin-top:4px;">${ps.reasons.map((r) => `<span class="leg-item" style="cursor:default;"><b>${escHtml(r.reason)}</b><span class="leg-val">${r.count}×</span></span>`).join("")}</div>` : ""}
              `;
            })()}
          </div>
        </div>
        <div class="bd-grid" style="border-top:1px solid var(--ha-card-border-color,rgba(255,255,255,0.08));">
          <div class="bd-col" style="display:flex;flex-direction:column;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <span style="font-size:var(--bh-fs-sm);font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:${pA.color};">● ${escHtml(pA.name)}</span>
              <span style="font-size:var(--bh-fs-xs);font-weight:700;color:var(--secondary-text-color,#9AA3B0);">HEAD-TO-HEAD</span>
              <span style="font-size:var(--bh-fs-sm);font-weight:700;color:${pB.color};">${escHtml(pB.name)} ●</span>
            </div>
            <div style="flex:1;display:flex;flex-direction:column;justify-content:space-evenly;gap:4px;">
              ${splitRow("Prints", statA.prints, statB.prints, (v) => v)}
              ${splitRow("Total Spend", statA.cost, statB.cost, (v) => "$" + Number(v || 0).toFixed(2))}
              ${splitRow("Filament", statA.grams, statB.grams, (v) => Number(v || 0).toFixed(0) + "g")}
              ${splitRow("Print Time", statA.hours, statB.hours, (v) => Number(v || 0).toFixed(1) + "h")}
              ${splitRow("Avg Cost / Print", statA.avg_cost, statB.avg_cost, (v) => "$" + Number(v || 0).toFixed(2), (statA.prints + statB.prints) > 0 ? (statA.cost + statB.cost) / (statA.prints + statB.prints) : 0, false)}
            </div>
          </div>
          <div class="bd-col" style="display:flex;flex-direction:column;justify-content:space-between;">
            <div style="font-size:var(--bh-fs-sm);font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--secondary-text-color,#9AA3B0);margin-bottom:4px;">5-Axis Profile Radar</div>
            ${radarSvg}
          </div>
          ${this._printerFilter === "ender_s1_plus" ? "" : `<div class="bd-col" style="display:flex;flex-direction:column;justify-content:space-between;">
            <div style="font-size:var(--bh-fs-sm);font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--secondary-text-color,#9AA3B0);margin-bottom:4px;">X2D Nozzle Side (Left vs Right)</div>
            ${(() => {
              const sides = computeX2dNozzleSides(pausePrints);
              const lN = sides.left;
              const rN = sides.right;
              const nAxes = [
                { k: "prints", lbl: "Prints" },
                { k: "grams", lbl: "Weight g" },
                { k: "hours", lbl: "Hours" },
              ];
              const pts = (obj) => nAxes.map((ax, i) => {
                const mx = Math.max(lN[ax.k] || 0, rN[ax.k] || 0, 1);
                const val = (obj[ax.k] || 0) / mx;
                const ang = -Math.PI / 2 + (i * 2 * Math.PI) / nAxes.length;
                return `${(110 + 58 * val * Math.cos(ang)).toFixed(1)},${(92 + 58 * val * Math.sin(ang)).toFixed(1)}`;
              }).join(" ");
              const grid = [0.5, 1.0].map((f) => `<polygon points="${nAxes.map((_, i) => { const a = -Math.PI/2 + (i*2*Math.PI)/nAxes.length; return `${(110+58*f*Math.cos(a)).toFixed(1)},${(92+58*f*Math.sin(a)).toFixed(1)}`; }).join(" ")}" fill="none" stroke="var(--bh-grid-line,rgba(128,128,128,0.22))" stroke-width="1"/>`).join("");
              const fmtN = (k, v) => k === "grams" ? Number(v || 0).toFixed(1) + " g" : k === "hours" ? Number(v || 0).toFixed(1) + " h" : String(v || 0);
              const axSvg = nAxes.map((ax, i) => {
                const a = -Math.PI/2 + (i*2*Math.PI)/nAxes.length;
                const lx = 110+74*Math.cos(a), ly = 92+70*Math.sin(a);
                return `<line x1="110" y1="92" x2="${(110+58*Math.cos(a)).toFixed(1)}" y2="${(92+58*Math.sin(a)).toFixed(1)}" stroke="var(--bh-grid-line,rgba(128,128,128,0.24))"/><text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" fill="var(--bh-text-muted,#9AA3B0)" font-size="9.5" font-weight="600">${ax.lbl}</text><line class="mini-hit" data-wrap="noz-wrap" data-tt="noz-tt" data-ax="${ax.lbl}" data-l1="Left" data-c1="#38BDF8" data-v1="${escHtml(fmtN(ax.k, lN[ax.k]))}" data-l2="Right" data-c2="#F59E0B" data-v2="${escHtml(fmtN(ax.k, rN[ax.k]))}" data-tv="${escHtml(fmtN(ax.k, (lN[ax.k]||0)+(rN[ax.k]||0)))}" x1="110" y1="92" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="transparent" stroke-width="24" style="cursor:crosshair;"/>`;
              }).join("");
              return `<div id="noz-wrap" style="position:relative;display:flex;justify-content:center;"><svg viewBox="0 0 220 176" style="width:100%;max-width:240px;height:auto;display:block;margin:0 auto;">${grid}<polygon points="${pts(lN)}" fill="rgba(56,189,248,0.22)" stroke="#38BDF8" stroke-width="1.8"/><polygon points="${pts(rN)}" fill="rgba(245,158,11,0.22)" stroke="#F59E0B" stroke-width="1.8"/>${axSvg}</svg><div id="noz-tt" style="display:none;position:absolute;pointer-events:none;z-index:20;background:var(--bh-tooltip-bg,rgba(17,20,25,0.96));color:var(--bh-text,#EEF2F6);border:1px solid var(--bh-border-strong,rgba(255,255,255,0.18));border-radius:4px;padding:6px 9px;font-size:var(--bh-fs-sm);box-shadow:var(--bh-tooltip-shadow,0 8px 24px rgba(0,0,0,0.65));min-width:125px;"></div></div>
              <div style="display:flex;justify-content:center;gap:12px;font-size:var(--bh-fs-xs);font-weight:700;margin-top:4px;"><span style="color:#38BDF8;">● Left (${lN.prints || 0})</span><span style="color:#F59E0B;">● Right (${rN.prints || 0})</span></div>`;
            })()}
          </div>`}
          <div class="bd-col" style="display:flex;flex-direction:column;justify-content:space-between;">
            <div style="font-size:var(--bh-fs-sm);font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--secondary-text-color,#9AA3B0);margin-bottom:4px;">Top Materials (${escHtml(mats[0]?.material || "—")} vs ${escHtml(mats[1]?.material || "—")})</div>
            ${(() => {
              const m1 = mats[0] || { material: "Mat 1", prints: 0, grams: 0 };
              const m2 = mats[1] || { material: "Mat 2", prints: 0, grams: 0 };
              const mAxes = [
                { k: "prints", lbl: "Prints" },
                { k: "grams", lbl: "Weight g" },
                { k: "share", lbl: "Share %" },
              ];
              const addShare = (m) => ({ ...m, share: totG > 0 ? Math.round((100 * (m.grams || 0)) / totG) : 0 });
              const o1 = addShare(m1), o2 = addShare(m2);
              const pts = (obj) => mAxes.map((ax, i) => {
                const mx = Math.max(o1[ax.k] || 0, o2[ax.k] || 0, 1);
                const val = (obj[ax.k] || 0) / mx;
                const ang = -Math.PI / 2 + (i * 2 * Math.PI) / mAxes.length;
                return `${(110 + 58 * val * Math.cos(ang)).toFixed(1)},${(92 + 58 * val * Math.sin(ang)).toFixed(1)}`;
              }).join(" ");
              const grid = [0.5, 1.0].map((f) => `<polygon points="${mAxes.map((_, i) => { const a = -Math.PI/2 + (i*2*Math.PI)/mAxes.length; return `${(110+58*f*Math.cos(a)).toFixed(1)},${(92+58*f*Math.sin(a)).toFixed(1)}`; }).join(" ")}" fill="none" stroke="var(--bh-grid-line,rgba(128,128,128,0.22))" stroke-width="1"/>`).join("");
              const fmtM = (k, v) => k === "grams" ? Number(v || 0).toFixed(1) + " g" : k === "share" ? (v || 0) + "%" : String(v || 0);
              const axSvg = mAxes.map((ax, i) => {
                const a = -Math.PI/2 + (i*2*Math.PI)/mAxes.length;
                const lx = 110+74*Math.cos(a), ly = 92+70*Math.sin(a);
                return `<line x1="110" y1="92" x2="${(110+58*Math.cos(a)).toFixed(1)}" y2="${(92+58*Math.sin(a)).toFixed(1)}" stroke="var(--bh-grid-line,rgba(128,128,128,0.24))"/><text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" fill="var(--bh-text-muted,#9AA3B0)" font-size="9.5" font-weight="600">${ax.lbl}</text><line class="mini-hit" data-wrap="mat-wrap" data-tt="mat-tt" data-ax="${ax.lbl}" data-l1="${escHtml(m1.material)}" data-c1="#00C84D" data-v1="${escHtml(fmtM(ax.k, o1[ax.k]))}" data-l2="${escHtml(m2.material)}" data-c2="#A78BFA" data-v2="${escHtml(fmtM(ax.k, o2[ax.k]))}" data-tv="${escHtml(fmtM(ax.k, (o1[ax.k]||0)+(o2[ax.k]||0)))}" x1="110" y1="92" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="transparent" stroke-width="24" style="cursor:crosshair;"/>`;
              }).join("");
              return `<div id="mat-wrap" style="position:relative;display:flex;justify-content:center;"><svg viewBox="0 0 220 176" style="width:100%;max-width:240px;height:auto;display:block;margin:0 auto;">${grid}<polygon points="${pts(o1)}" fill="rgba(0,200,77,0.22)" stroke="#00C84D" stroke-width="1.8"/><polygon points="${pts(o2)}" fill="rgba(167,139,250,0.22)" stroke="#A78BFA" stroke-width="1.8"/>${axSvg}</svg><div id="mat-tt" style="display:none;position:absolute;pointer-events:none;z-index:20;background:var(--bh-tooltip-bg,rgba(17,20,25,0.96));color:var(--bh-text,#EEF2F6);border:1px solid var(--bh-border-strong,rgba(255,255,255,0.18));border-radius:4px;padding:6px 9px;font-size:var(--bh-fs-sm);box-shadow:var(--bh-tooltip-shadow,0 8px 24px rgba(0,0,0,0.65));min-width:125px;"></div></div>
              <div style="display:flex;justify-content:center;gap:12px;font-size:var(--bh-fs-xs);font-weight:700;margin-top:4px;"><span style="color:#00C84D;">● ${escHtml(m1.material)} (${m1.prints || 0})</span><span style="color:#A78BFA;">● ${escHtml(m2.material)} (${m2.prints || 0})</span></div>`;
            })()}
          </div></div>
      </ha-card>
    `;
    const rWrap = this.shadowRoot.getElementById("radar-wrap");
    const rTt = this.shadowRoot.getElementById("radar-tt");
    if (rWrap && rTt) {
      rWrap.querySelectorAll(".radar-hit").forEach((el) => {
        el.addEventListener("mousemove", (ev) => {
          const rect = rWrap.getBoundingClientRect();
          rTt.innerHTML = `<div style="font-weight:700;color:var(--bh-text);margin-bottom:3px;border-bottom:1px solid var(--bh-border);padding-bottom:2px;">${escHtml(el.dataset.ax)}</div>` +
            `<div style="display:flex;justify-content:space-between;gap:10px;"><span style="color:${pA.color};">● ${escHtml(pA.name)}</span><b>${escHtml(el.dataset.gv)}</b></div>` +
            `<div style="display:flex;justify-content:space-between;gap:10px;"><span style="color:${pB.color};">● ${escHtml(pB.name)}</span><b>${escHtml(el.dataset.pv)}</b></div>` +
            `<div style="display:flex;justify-content:space-between;gap:10px;margin-top:3px;padding-top:2px;border-top:1px solid rgba(255,255,255,0.10);color:var(--bh-text);"><span>Total</span><b>${escHtml(el.dataset.tv || "")}</b></div>`;
          rTt.style.display = "block";
          rTt.style.left = Math.min(rect.width - 140, Math.max(4, ev.clientX - rect.left + 10)) + "px";
          rTt.style.top = Math.max(4, ev.clientY - rect.top - 48) + "px";
        });
        el.addEventListener("mouseleave", () => { rTt.style.display = "none"; });
      });
    }
    this.shadowRoot.querySelectorAll(".mini-hit").forEach((el) => {
      const wrap = this.shadowRoot.getElementById(el.dataset.wrap);
      const tt = this.shadowRoot.getElementById(el.dataset.tt);
      if (!wrap || !tt) return;
      el.addEventListener("mousemove", (ev) => {
        const rect = wrap.getBoundingClientRect();
        tt.innerHTML = `<div style="font-weight:700;color:var(--bh-text);margin-bottom:3px;border-bottom:1px solid var(--bh-border);padding-bottom:2px;">${escHtml(el.dataset.ax)}</div>` +
          `<div style="display:flex;justify-content:space-between;gap:10px;"><span style="color:${el.dataset.c1};">● ${escHtml(el.dataset.l1)}</span><b>${escHtml(el.dataset.v1)}</b></div>` +
          `<div style="display:flex;justify-content:space-between;gap:10px;"><span style="color:${el.dataset.c2};">● ${escHtml(el.dataset.l2)}</span><b>${escHtml(el.dataset.v2)}</b></div>` +
          `<div style="display:flex;justify-content:space-between;gap:10px;margin-top:3px;padding-top:2px;border-top:1px solid rgba(255,255,255,0.10);color:var(--bh-text);"><span>Total</span><b>${escHtml(el.dataset.tv)}</b></div>`;
        tt.style.display = "block";
        tt.style.left = Math.min(rect.width - 135, Math.max(4, ev.clientX - rect.left + 10)) + "px";
        tt.style.top = Math.max(4, ev.clientY - rect.top - 48) + "px";
      });
      el.addEventListener("mouseleave", () => { tt.style.display = "none"; });
    });
  }
}

