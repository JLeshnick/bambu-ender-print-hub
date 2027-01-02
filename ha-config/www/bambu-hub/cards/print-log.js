import { BambuBaseCard } from "../core/base-card.js";
import { openPrintModal } from "../modal/print-modal.js";
import { openVaultBrowserModal } from "../modal/vault-browser.js";
import { isInWindow, resolveWindow } from "../core/analytics-span.js";
import {
  getPrinterFilter,
  matchesPrinterFilter,
  normalizePrinterId,
  onPrinterFilterChange,
  printerFilterLabel,
  printerFilterPillsHtml,
  wirePrinterFilterPills,
} from "../core/printer-filter.js";
import {
  PREFIX_DEFAULT,
  detectMaterial,
  escHtml,
  filamentIdTagHtml,
  filamentPairs,
  fmtClock,
  getPrintColors,
  getTagPalette,
  getTagPresets,
  isLightTheme,
  isTouchDevice,
  mdiIcon,
  mergeRowTagSelection,
  openCustomSelectMenu,
  showToast,
  stripNativeTitles,
  syncThemeClass,
} from "../core/util.js";
import {
  downloadVaultExport,
  loadPrintTimeline,
  savePrintTags,
  uploadProjectFile,
} from "../core/api.js";
import { buildPlateIconSvg } from "../core/hardware-icons.js";

const CARD_CSS = `
ha-card { width: calc(100% - 24px) !important; max-width: calc(100% - 24px) !important; margin: 8px 12px 20px !important; height: auto !important; min-height: 0 !important; box-sizing: border-box; }
.hint-bar { background: transparent !important; border-bottom: none !important; }
@media (max-width: 680px) { ha-card { width: calc(100% - 16px) !important; max-width: calc(100% - 16px) !important; margin: 6px 8px 18px !important; } }

.kpi-strip {
        display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); background: var(--secondary-background-color, #13161B);
      }
      .kpi { padding: 10px 16px; border-right: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.05)); }
      .kpi:last-child { border-right: none; }
      .kpi-lbl { font-size: var(--bh-fs-sm); color: var(--secondary-text-color, #8B939F); font-weight: 600; }
      .kpi-val { font-size: var(--bh-fs-lg); font-weight: 700; color: var(--primary-text-color, #EEF2F6); margin-top: 2px; }
      .kpi-sub { font-size: var(--bh-fs-xs); color: var(--secondary-text-color, #8B939F); margin-top: 1px; }
      .tbl-wrap { overflow-x: auto; }
      table { width: 100%; border-collapse: collapse; font-size: var(--bh-fs-sm); }
      th {
        text-align: left; font-size: var(--bh-fs-xs); text-transform: uppercase; letter-spacing: 0.04em;
        color: var(--secondary-text-color, #8B939F); padding: 8px 12px; border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.09)); background: var(--secondary-background-color, #13161B);
      }
      td { padding: 8px 12px; border-bottom: 1px solid var(--bh-row-border, rgba(255,255,255,0.06)); color: var(--primary-text-color, #E2E7EE); vertical-align: middle; }
      .tbl-wrap { touch-action: pan-y; }
      tr.click-row { cursor: pointer; transition: background 0.1s; touch-action: pan-y; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
      tr.click-row * { user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
      @media (hover: hover) { tr.click-row:hover td { background: var(--bh-hover-bg, rgba(255,255,255,0.04)); } }
      tr.click-row.drop-over td { background: rgba(0,174,66,0.16) !important; box-shadow: inset 0 1px 0 #36E875, inset 0 -1px 0 #36E875; }
      .thumb { width: 32px; height: 32px; border-radius: 3px; object-fit: cover; border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.12)); background: var(--primary-background-color, #0E1013); display: block; }
      .dt-stack { display: flex; flex-direction: column; line-height: 1.28; font-variant-numeric: tabular-nums; }
      .dt-fin { font-size: var(--bh-fs-xs); color: var(--bh-text-muted, #8B939F); opacity: 0.85; }
      .pl-mob-only { display: none; }
      .pl-text-link {
        appearance: none;
        background: transparent;
        border: none;
        padding: 2px 6px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        font-family: inherit;
        border-radius: 4px;
        line-height: 1.2;
        transition: opacity 0.12s ease, background 0.12s ease;
        white-space: nowrap;
      }
      .pl-text-link.info { color: var(--bh-info-fg); }
      .pl-text-link.accent { color: var(--bh-accent-fg); }
      .pl-text-link:hover { text-decoration: underline; opacity: 0.85; background: rgba(128, 128, 128, 0.08); }
      .pl-name-cell {
        font-weight: 700;
        overflow: visible;
        overflow-wrap: anywhere;
        white-space: normal;
        line-height: 1.25;
      }
      .pl-note-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        margin-left: 6px;
        padding: 1px 6px;
        height: 18px;
        border-radius: 4px;
        font-size: 10.5px;
        font-weight: 700;
        font-family: inherit;
        line-height: 1;
        cursor: pointer;
        vertical-align: 1px;
        white-space: nowrap;
        border: 1px solid var(--bh-info-bd, rgba(59,130,246,0.38));
        background: var(--bh-info-bg, rgba(59,130,246,0.14));
        color: var(--bh-info-fg, #93C5FD);
        transition: filter 0.12s ease, transform 0.1s ease;
      }
      .pl-note-btn.is-warn {
        border-color: var(--bh-warn-bd, rgba(229,160,13,0.38));
        background: var(--bh-warn-bg, rgba(229,160,13,0.14));
        color: var(--bh-warn-fg, #FBBF24);
      }
      .pl-note-btn ha-icon { flex-shrink: 0; color: currentColor; }
      .pl-note-btn:hover { filter: brightness(1.12); }
      .pl-note-btn:active { transform: translateY(0.5px); }
      .pl-refill-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        margin-left: 6px;
        padding: 1px 6px;
        height: 18px;
        border-radius: 4px;
        font-size: 10.5px;
        font-weight: 700;
        font-family: inherit;
        line-height: 1;
        cursor: pointer;
        vertical-align: 1px;
        white-space: nowrap;
        border: 1px solid var(--bh-warn-bd, rgba(229,160,13,0.42));
        background: var(--bh-warn-bg, rgba(229,160,13,0.16));
        color: var(--bh-warn-fg, #FBBF24);
        transition: filter 0.12s ease, transform 0.1s ease;
      }
      .pl-refill-btn ha-icon { flex-shrink: 0; color: currentColor; }
      .pl-refill-btn:hover { filter: brightness(1.12); }
      .pl-refill-btn:active { transform: translateY(0.5px); }
      .pl-status-stack {
        display: inline-flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 3px;
      }
      .pl-status-stack .pl-note-btn,
      .pl-status-stack .pl-refill-btn {
        margin-left: 0;
        font-size: 10px;
        padding: 1px 5px;
        gap: 3px;
        line-height: 1.25;
      }
      #cnt-badge {
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        height: 28px !important;
        min-height: 28px !important;
        padding: 0 10px !important;
        box-sizing: border-box !important;
        line-height: 1 !important;
        min-width: 0 !important;
        white-space: nowrap !important;
      }
      .pl-filter-btn > span:first-child {
        line-height: 1.4 !important;
        padding-bottom: 1px !important;
      }
      #btn-reset-filters {
        align-items: center !important;
        justify-content: center !important;
        height: 28px !important;
        min-height: 28px !important;
        padding: 0 10px !important;
        box-sizing: border-box !important;
        line-height: 1 !important;
        font-size: 11px !important;
      }
      @media (max-width: 680px) {
        .pl-mob-only { display: inline-flex; }
        .hdr { flex-wrap: wrap; padding: 7px 10px; gap: 6px; }
        .hdr-title { min-width: 0; flex: 1 1 auto; gap: 5px; font-size: 13px; flex-wrap: nowrap; }
        .hdr-title > span:first-child { white-space: nowrap; }
        .pl-hdr-search { flex: 1 1 100% !important; flex-wrap: wrap; gap: 6px !important; }
        #cnt-badge { min-width: 0 !important; flex-shrink: 0; }
        .pl-hdr-acts { flex: 1 1 100%; flex-wrap: wrap !important; gap: 4px !important; }
        .pl-hdr-acts .pill-btn { padding: 0 7px !important; font-size: 11px !important; height: 26px !important; min-height: 26px !important; }
        .kpi-strip { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        .kpi { padding: 5px 7px; border-bottom: 1px solid var(--bh-border); min-width: 0; }
        .kpi:nth-child(3n) { border-right: none; }
        .kpi:nth-last-child(-n+3) { border-bottom: none; }
        .kpi-lbl { font-size: 10px; white-space: nowrap; }
        .kpi-val { font-size: 13.5px; margin-top: 1px; white-space: nowrap; }
        .kpi-sub { font-size: 9.5px; margin-top: 0; white-space: nowrap; }
        .pl-filters-wrap.mob-collapsed { display: none !important; }
        .pl-filter-btn { width: auto !important; flex: 1 1 46%; min-width: 110px; }
        #q-search { width: auto !important; flex: 1 1 120px !important; min-width: 80px; }
        .tbl-wrap { overflow-x: visible; }
        table, tbody { display: block; width: 100%; }
        thead { display: none; }
        tr.click-row {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 5px 8px;
          padding: 10px 12px;
          border-bottom: 1px solid var(--bh-row-border);
          box-sizing: border-box;
          width: 100%;
          overflow: hidden;
        }
        tr.click-row td {
          display: block;
          padding: 0;
          border: none;
          max-width: none !important;
          text-align: left !important;
          box-sizing: border-box;
        }
        /* Hard line breaks so metadata and filament never collide with Row 1 */
        tr.click-row::before { content: ""; order: 4; flex: 0 0 100%; height: 0; }
        tr.click-row::after  { content: ""; order: 6; flex: 0 0 100%; height: 0; }
        /* Row 1: Thumb + Print Name + Status pill */
        tr.click-row td:nth-child(1) { order: 1; flex: 0 0 38px; }
        tr.click-row td:nth-child(1) .thumb { width: 38px; height: 38px; }
        tr.click-row td:nth-child(4) { order: 2; flex: 1 1 0; min-width: 0; overflow: hidden; }
        tr.click-row td:nth-child(7),
        tr.click-row td.pl-status-td { order: 3; flex: 0 0 auto; width: auto !important; margin-left: 4px; }
        tr.click-row td:nth-child(7) .badge { display: inline-flex; position: static; }
        /* Row 2: Compact inline metadata (#ID · Date · Duration · Weight · Cost) */
        tr.click-row td:nth-child(2),
        tr.click-row td:nth-child(3),
        tr.click-row td:nth-child(8),
        tr.click-row td:nth-child(9),
        tr.click-row td:nth-child(10) {
          order: 5;
          flex: 0 0 auto;
          font-size: var(--bh-fs-xs);
          line-height: 1.35;
          color: var(--bh-text-muted);
          white-space: nowrap;
        }
        tr.click-row td:nth-child(3)::before,
        tr.click-row td:nth-child(8)::before,
        tr.click-row td:nth-child(9)::before,
        tr.click-row td:nth-child(10)::before {
          content: "·";
          margin-right: 5px;
          opacity: 0.5;
        }
        tr.click-row td:nth-child(3) { white-space: normal; }
        /* Row 3: Filament + Tag inline on the same row */
        tr.click-row td:nth-child(6) { order: 7; flex: 1 1 0; min-width: 0; font-size: var(--bh-fs-sm); overflow: hidden; white-space: normal; overflow-wrap: anywhere; }
        tr.click-row td:nth-child(5) { order: 8; flex: 0 0 auto; margin-top: 0; margin-left: auto; }
        .dt-stack { display: inline-flex; flex-direction: row; flex-wrap: wrap; gap: 3px 4px; align-items: baseline; }
        tr.click-row, tr.click-row * { -webkit-user-select: none !important; user-select: none !important; -webkit-touch-callout: none !important; }
      }
`;

/* =========================================================================
 * 6. <bambu-print-log-v4> — Integrated KPI Strip + Media Links + Searchable
 *    Print History Log (Click any row -> Print Detail Modal)
 * ========================================================================= */
function classifyPrintNote(notes) {
  const txt = String(notes || "").trim();
  if (!txt) return null;
  if (/\b(skipped|excluded)\b/i.test(txt)) {
    return {
      warn: true,
      icon: "mdi:alert-outline",
      label: "Skipped",
      hint: "Click Skipped badge to adjust weight & credit Spoolman",
    };
  }
  if (/hardware mismatch:/i.test(txt)) {
    return {
      warn: true,
      icon: "mdi:alert-outline",
      label: "HW Mismatch",
      hint: "Click to edit build plate or nozzle for this print",
    };
  }
  if (/needs review:/i.test(txt)) {
    return {
      warn: true,
      icon: "mdi:alert-circle-outline",
      label: "Needs review",
      hint: "Click Needs review badge to inspect or fix",
    };
  }
  if (/recovered|auto-deducted|\b0g\b|credit|failed at|cancelled at|\u26a0/i.test(txt)) {
    return {
      warn: true,
      icon: "mdi:alert-circle-outline",
      label: "Note",
      hint: "Click Note badge to review or edit weight",
    };
  }
  return {
    warn: false,
    icon: "mdi:note-text-outline",
    label: "Note",
    hint: "Click Note badge to edit note",
  };
}

export class BambuPrintLogTable extends BambuBaseCard {
  constructor() {
    super();
    this._hass = null;
    this._prints = [];
    this._loadStale = false;
    this._loadError = "";
    this._deepLinkHandled = false;
    this._filter = "";
    this._printerFilter = getPrinterFilter();
    this._unsubPf = null;
    this._statusFilter = "All";
    this._tagFilter = "All";
    this._sortKey = "date";
    this._sortDir = "desc";
    this._matFilter = "All";
    this._filFilter = "All";
    this._colorFilter = "All";
    this._dateRange = "all";
    this._dateFrom = "";
    this._dateTo = "";
    this._limit = 25;
    this._lastLoad = 0;
    this._lastKpiSig = "";
  }

  setConfig(config) {
    this._config = config || {};
    this._prefix = this._config.printer_prefix || PREFIX_DEFAULT;
    this._buildDOM();
  }

  getCardSize() { return 10; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 12 }; }

  _applyTimelineResult(tl) {
    this._loadStale = Boolean(tl?.stale);
    this._loadError = String(tl?.error || "");
    if (!tl?.stale || (this._prints.length === 0 && Array.isArray(tl?.prints) && tl.prints.length > 0)) {
      if (Array.isArray(tl?.prints)) this._prints = tl.prints;
    }
    this._renderStaleBanner();
    this._renderRows();
    this._checkDeepLink();
  }

  _renderStaleBanner() {
    const el = this.shadowRoot?.getElementById("pl-stale-banner");
    if (!el) return;
    if (!this._loadStale) { el.style.display = "none"; el.textContent = ""; return; }
    el.style.display = "block";
    el.textContent = this._loadError || "Could not refresh print history — retrying";
  }

  connectedCallback() {
    const bump = () => {
      if (!this._hass) return;
      this._lastLoad = Date.now();
      loadPrintTimeline(true).then((tl) => this._applyTimelineResult(tl));
    };
    this.listen(document, "visibilitychange", () => { if (!document.hidden) bump(); });
    this.listen(window, "location-changed", bump);
    this.listen(window, "bambu-tags-updated", () => this._renderRows());
    this.listen(window, "bambu-print-updated", () => this._renderRows());
    this._unsubPf = onPrinterFilterChange((f) => {
      this._printerFilter = f;
      this._syncPfPills();
      this._renderRows();
    });
  }

  disconnectedCallback() {
    if (typeof this._unsubPf === "function") { this._unsubPf(); this._unsubPf = null; }
    super.disconnectedCallback();
  }

  _syncPfPills() {
    const slot = this.shadowRoot?.getElementById("pl-pf-slot");
    if (!slot) return;
    slot.innerHTML = printerFilterPillsHtml(this._printerFilter, { ariaLabel: "Filter print log by printer" });
    wirePrinterFilterPills(slot, (f) => {
      this._printerFilter = f;
      this._renderRows();
    });
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._root) this._buildDOM();
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), hass);
    this._renderKpis();
    const now = Date.now();
    const statsUpd = hass?.states?.["sensor.x2d_print_log_stats"]?.last_updated || "";
    const statsChanged = Boolean(statsUpd && statsUpd !== this._lastStatsUpd);
    if (!this._lastLoad || statsChanged || (now - this._lastLoad > 60000)) {
      this._lastLoad = now;
      this._lastStatsUpd = statsUpd;
      loadPrintTimeline(statsChanged).then((tl) => this._applyTimelineResult(tl));
    }
  }

  _buildDOM() {
    this.applyStyles(CARD_CSS);
    this.shadowRoot.innerHTML = `
      
      <ha-card id="root">
        <div class="hdr" style="gap:8px;flex-wrap:wrap;">
          <div class="hdr-title" style="flex-shrink:0;margin-right:4px;display:flex;align-items:center;gap:8px;"><span>Print Log</span><span id="pl-pf-slot"></span></div>
          <div class="pl-hdr-search" style="display:flex;align-items:center;gap:8px;flex:1 1 220px;min-width:0;">
            <input type="text" class="tb-input" id="q-search" placeholder="Search print, ID, or filament…" style="flex:1 1 180px;max-width:300px;min-width:130px;">
            <span class="badge" id="cnt-badge" style="flex-shrink:0;">0 PRINTS</span>
            <button type="button" class="pill-btn" id="btn-reset-filters" style="display:none;border-color:rgba(245,158,11,0.55);background:rgba(245,158,11,0.14);color:var(--bh-warn-fg);font-weight:700;cursor:pointer;flex-shrink:0;">↺ Reset</button>
          </div>
          <div class="pl-hdr-acts" style="display:flex;gap:8px;flex-wrap:nowrap;align-items:center;flex-shrink:0;">
            <button type="button" class="pill-btn pl-mob-only" id="pl-filter-toggle">Filters</button>
            <button type="button" class="pl-text-link info" id="btn-vault">3MF Vault</button>
            <button type="button" class="pl-text-link accent" id="btn-export-csv">Export CSV ↓</button>
          </div>
        </div>
        <div class="toolbar" style="gap:6px;align-items:center;flex-wrap:wrap;">
          <div class="pl-filters-wrap mob-collapsed" id="pl-filters-wrap" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;flex:1 1 auto;">
            <div class="btn-group" id="date-btns">
              ${[["all", "All"], ["7d", "7D"], ["30d", "30D"], ["90d", "90D"], ["custom", "Span"]].map(([k, lbl]) => `<button class="tb-btn ${k === "all" ? "active" : ""}" data-dr="${k}">${lbl}</button>`).join("")}
            </div>
            <div class="btn-group">
              ${["All", "Success", "Failed", "Cancelled"].map((s) => `<button class="tb-btn ${s === "All" ? "active" : ""}" data-st="${s}">${s}</button>`).join("")}
            </div>
            <button type="button" class="tb-btn pl-filter-btn" id="f-tag-btn" style="width:96px;justify-content:space-between;gap:4px;overflow:hidden;">
              <span id="f-tag-lbl" style="white-space:nowrap;">All Tags</span><span style="opacity:0.6;font-size:var(--bh-fs-xs);flex-shrink:0;">▼</span>
            </button>
            <button type="button" class="tb-btn pl-filter-btn" id="f-mat-btn" style="width:118px;justify-content:space-between;gap:4px;overflow:hidden;">
              <span id="f-mat-lbl" style="white-space:nowrap;">All Materials</span><span style="opacity:0.6;font-size:var(--bh-fs-xs);flex-shrink:0;">▼</span>
            </button>
            <button type="button" class="tb-btn pl-filter-btn" id="f-col-btn" style="width:100px;justify-content:space-between;gap:4px;overflow:hidden;">
              <span id="f-col-lbl" style="white-space:nowrap;">All Colors</span><span style="opacity:0.6;font-size:var(--bh-fs-xs);flex-shrink:0;">▼</span>
            </button>
            <button type="button" class="tb-btn pl-filter-btn" id="f-fil-btn" style="width:154px;justify-content:space-between;gap:4px;overflow:hidden;">
              <span id="f-fil-lbl" style="white-space:nowrap;">All Filaments</span><span style="opacity:0.6;font-size:var(--bh-fs-xs);flex-shrink:0;">▼</span>
            </button>
            <button type="button" class="tb-btn pl-filter-btn" id="f-sort-btn" style="width:118px;justify-content:space-between;gap:4px;overflow:hidden;">
              <span id="f-sort-lbl" style="white-space:nowrap;">Sort: Newest</span><span style="opacity:0.6;font-size:var(--bh-fs-xs);flex-shrink:0;">▼</span>
            </button>
          </div>
        </div>
        <div class="toolbar" id="custom-span" style="display:none;gap:8px;align-items:center;">
          <span style="font-size:var(--bh-fs-sm);font-weight:600;color:var(--secondary-text-color);">DATE SPAN:</span>
          <input type="date" class="tb-date" id="dt-from">
          <span style="font-size:var(--bh-fs-sm);color:var(--secondary-text-color);">to</span>
          <input type="date" class="tb-date" id="dt-to">
        </div>
        <div id="pl-stale-banner" style="display:none;padding:6px 14px;background:rgba(245,158,11,0.14);border-bottom:1px solid rgba(245,158,11,0.45);color:var(--bh-warn-fg,#FBBF24);font-size:var(--bh-fs-xs);font-weight:600;"></div>
        <div class="kpi-strip" id="kpis"></div>
        <div class="tbl-wrap">
          <table>
            <thead>
              <tr><th></th><th class="sort-th" data-sk="id" style="cursor:pointer;">ID</th><th class="sort-th" data-sk="date" style="cursor:pointer;">Date ▼</th><th class="sort-th" data-sk="name" style="cursor:pointer;">Print</th><th>Tags</th><th class="sort-th" data-sk="filament" style="cursor:pointer;">Filament</th><th class="sort-th" data-sk="status" style="cursor:pointer;width:1%;white-space:nowrap;">Status</th><th class="sort-th" data-sk="duration" style="text-align:right;cursor:pointer;">Duration</th><th class="sort-th" data-sk="weight" style="text-align:right;cursor:pointer;">Weight</th><th class="sort-th" data-sk="cost" style="text-align:right;cursor:pointer;">Cost</th></tr>
            </thead>
            <tbody id="tbody"><tr><td colspan="10" style="padding:8px 10px;"><div class="bh-skel" style="height:22px;width:100%;"></div></td></tr><tr><td colspan="10" style="padding:8px 10px;"><div class="bh-skel" style="height:22px;width:100%;"></div></td></tr><tr><td colspan="10" style="padding:8px 10px;"><div class="bh-skel" style="height:22px;width:100%;"></div></td></tr><tr><td colspan="10" style="padding:8px 10px;"><div class="bh-skel" style="height:22px;width:100%;"></div></td></tr><tr><td colspan="10" style="padding:8px 10px;"><div class="bh-skel" style="height:22px;width:100%;"></div></td></tr></tbody>
          </table>
        </div>
        <div class="hint-bar">
          <span class="hint-desktop">Click any print row for telemetry, media &amp; structured slicer inspector · Drop editable .3mf project files onto any row</span>
          <button class="pill-btn" id="btn-more" style="display:none;padding:3px 9px;">Show All</button>
        </div>
      </ha-card>
    `;
    this._root = this.shadowRoot.getElementById("root");
    this._lastKpiSig = "";
    this._syncPfPills();
    this.shadowRoot.getElementById("q-search")?.addEventListener("input", (ev) => {
      const nextQ = ev.target.value.toLowerCase();
      if (this._searchTimer) clearTimeout(this._searchTimer);
      this._searchTimer = setTimeout(() => {
        this._filter = nextQ;
        this._renderRows();
      }, 150);
    });
    this.shadowRoot.getElementById("pl-filter-toggle")?.addEventListener("click", () => {
      const wrap = this.shadowRoot.getElementById("pl-filters-wrap");
      const btn = this.shadowRoot.getElementById("pl-filter-toggle");
      if (wrap) {
        const collapsed = wrap.classList.toggle("mob-collapsed");
        btn?.classList.toggle("active", !collapsed);
      }
    });
    this.shadowRoot.querySelectorAll("[data-dr]").forEach((b) => {
      b.addEventListener("click", () => {
        this._dateRange = b.dataset.dr;
        this.shadowRoot.querySelectorAll("[data-dr]").forEach((x) => x.classList.toggle("active", x === b));
        const cs = this.shadowRoot.getElementById("custom-span");
        if (cs) cs.style.display = this._dateRange === "custom" ? "flex" : "none";
        this._renderRows();
      });
    });
    this.shadowRoot.getElementById("dt-from")?.addEventListener("change", (ev) => { this._dateFrom = ev.target.value; this._renderRows(); });
    this.shadowRoot.getElementById("dt-to")?.addEventListener("change", (ev) => { this._dateTo = ev.target.value; this._renderRows(); });
    this.shadowRoot.querySelectorAll("[data-st]").forEach((b) => {
      b.addEventListener("click", () => {
        this._statusFilter = b.dataset.st;
        this.shadowRoot.querySelectorAll("[data-st]").forEach((x) => x.classList.toggle("active", x === b));
        this._renderRows();
      });
    });
    const SORT_OPTS = [
      { value: "date:desc", label: "Newest First" },
      { value: "date:asc", label: "Oldest First" },
      { value: "duration:desc", label: "Duration (Longest)" },
      { value: "duration:asc", label: "Duration (Shortest)" },
      { value: "weight:desc", label: "Weight (Heaviest)" },
      { value: "weight:asc", label: "Weight (Lightest)" },
      { value: "cost:desc", label: "Cost (Highest)" },
      { value: "cost:asc", label: "Cost (Lowest)" },
      { value: "name:asc", label: "Name (A → Z)" },
      { value: "name:desc", label: "Name (Z → A)" },
      { value: "status:asc", label: "Status" },
    ];
    const updateSortUI = () => {
      const cur = `${this._sortKey}:${this._sortDir}`;
      const hit = SORT_OPTS.find((o) => o.value === cur);
      const slbl = this.shadowRoot.getElementById("f-sort-lbl");
      if (slbl) slbl.textContent = `Sort: ${hit ? hit.label.split(" ")[0] : this._sortKey}`;
      const labels = { id: "ID", date: "Date", name: "Print", filament: "Filament", status: "Status", duration: "Duration", weight: "Weight", cost: "Cost" };
      this.shadowRoot.querySelectorAll(".sort-th").forEach((th) => {
        const sk = th.dataset.sk;
        const arrow = sk === this._sortKey ? (this._sortDir === "asc" ? " ▲" : " ▼") : "";
        th.textContent = `${labels[sk] || sk}${arrow}`;
      });
    };
    const detectMat = detectMaterial;
    this.shadowRoot.getElementById("f-mat-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const mats = new Set();
      (this._prints || []).forEach((pr) => {
        String(pr.filament || "").split(",").forEach((part) => {
          const s = part.trim();
          if (s) mats.add(detectMat(s));
        });
      });
      const opts = [
        { value: "All", label: "All Materials" },
        { value: "MULTI_MAT", label: "Multi-Material (2+ Types)", color: "#38BDF8" },
        { value: "MULTI_COL", label: "Multi-Color (2+ Filaments)", color: "#C084FC" },
        ...Array.from(mats).sort().map((m) => ({ value: m, label: m })),
      ];
      openCustomSelectMenu(ev.currentTarget, opts, this._matFilter, (val) => {
        this._matFilter = val;
        const lbl = this.shadowRoot.getElementById("f-mat-lbl");
        if (lbl) lbl.textContent = val === "All" ? "All Materials" : (val === "MULTI_MAT" ? "Multi-Material" : (val === "MULTI_COL" ? "Multi-Color" : val));
        this._renderRows();
      });
    });
    const hexToColorFamily = (hex) => {
      const m = String(hex || "").trim().match(/^#?([0-9a-f]{6})$/i);
      if (!m) return "Other";
      const n = parseInt(m[1], 16);
      const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      const l = (max + min) / 2;
      const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
      if (l >= 0.86) return "White";
      if (l <= 0.16) return "Black";
      if (s < 0.14) return "Gray";
      let h = 0;
      if (d !== 0) {
        if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
        else if (max === g) h = ((b - r) / d + 2) * 60;
        else h = ((r - g) / d + 4) * 60;
      }
      if (h < 14 || h >= 345) return "Red";
      if (h < 42) return l < 0.38 ? "Brown" : "Orange";
      if (h < 68) return "Yellow";
      if (h < 165) return "Green";
      if (h < 252) return "Blue";
      if (h < 305) return "Purple";
      return "Pink";
    };
    this._hexToColorFamily = hexToColorFamily;
    const COLOR_SWATCH = {
      Red: "#EF4444", Orange: "#F97316", Yellow: "#EAB308", Green: "#22C55E",
      Blue: "#3B82F6", Purple: "#A855F7", Pink: "#EC4899", Brown: "#92400E",
      White: "#F8FAFC", Gray: "#94A3B8", Black: "#1E293B",
    };
    this.shadowRoot.getElementById("f-col-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const fams = new Set();
      (this._prints || []).forEach((pr) => {
        const pc = getPrintColors(pr);
        (pc.cols || []).forEach((hx) => {
          const fam = hexToColorFamily(hx);
          if (fam !== "Other") fams.add(fam);
        });
      });
      const order = ["Red", "Orange", "Yellow", "Green", "Blue", "Purple", "Pink", "Brown", "White", "Gray", "Black"];
      const opts = [
        { value: "All", label: "All Colors", color: "#D8DFE8" },
        ...order.filter((f) => fams.has(f)).map((f) => ({ value: f, label: f, color: COLOR_SWATCH[f] || "#D8DFE8" })),
      ];
      openCustomSelectMenu(ev.currentTarget, opts, this._colorFilter, (val) => {
        this._colorFilter = val;
        const lbl = this.shadowRoot.getElementById("f-col-lbl");
        if (lbl) lbl.textContent = val === "All" ? "All Colors" : val;
        this._renderRows();
      });
    });
    this.shadowRoot.getElementById("f-fil-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const filMap = new Map();
      (this._prints || []).forEach((pr) => {
        const pc = getPrintColors(pr);
        const parts = String(pr.filament || "").split(",").map((x) => x.trim()).filter(Boolean);
        parts.forEach((name, idx) => {
          if (!filMap.has(name)) filMap.set(name, (pc.cols && pc.cols[idx]) || (pc.cols && pc.cols[0]) || "#9AA3B0");
        });
      });
      const opts = [
        { value: "All", label: "All Filaments", color: "#D8DFE8" },
        ...Array.from(filMap.entries())
          .sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: "base" }))
          .map(([name, color]) => ({ value: name, label: name, color })),
      ];
      openCustomSelectMenu(ev.currentTarget, opts, this._filFilter, (val) => {
        this._filFilter = val;
        const lbl = this.shadowRoot.getElementById("f-fil-lbl");
        if (lbl) lbl.textContent = val === "All" ? "All Filaments" : val;
        this._renderRows();
      });
    });
    this.shadowRoot.getElementById("f-sort-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openCustomSelectMenu(ev.currentTarget, SORT_OPTS, `${this._sortKey}:${this._sortDir}`, (val) => {
        const [k, d] = val.split(":");
        this._sortKey = k;
        this._sortDir = d || "desc";
        updateSortUI();
        this._renderRows();
      });
    });
    this.shadowRoot.querySelectorAll(".sort-th").forEach((th) => {
      th.addEventListener("click", () => {
        const sk = th.dataset.sk;
        if (this._sortKey === sk) {
          this._sortDir = this._sortDir === "desc" ? "asc" : "desc";
        } else {
          this._sortKey = sk;
          this._sortDir = (sk === "name" || sk === "filament" || sk === "status") ? "asc" : "desc";
        }
        updateSortUI();
        this._renderRows();
      });
    });
    this.shadowRoot.getElementById("f-tag-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const btn = ev.currentTarget;
      const lbl = this.shadowRoot.getElementById("f-tag-lbl");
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
      openCustomSelectMenu(btn, [
        { value: "All", label: "All Tags", color: "#D8DFE8" },
        ...presets.map((t) => ({ value: t.name, label: t.name, color: t.color })),
        ...customTags.map((t) => ({ value: t, label: t, color: "#00C84D" })),
        { value: "Untagged", label: "Untagged", color: "#9AA3B0" },
      ], this._tagFilter, (val) => {
        this._tagFilter = val;
        if (lbl) {
          lbl.textContent = val === "All" ? "All Tags" : val;
          const m = presets.find((t) => t.name.toLowerCase() === val.toLowerCase());
          lbl.style.color = m ? m.color : "";
        }
        this._renderRows();
      });
    });
    if (this._onTagsUpd) window.removeEventListener("bambu-tags-updated", this._onTagsUpd);
    this._onTagsUpd = (ev) => {
      const d = ev?.detail;
      if (d && d.id !== undefined && Array.isArray(d.tags)) {
        const hit = (this._prints || []).find((x) => String(x.id) === String(d.id));
        if (hit) hit.tags = d.tags;
      }
      this._renderRows();
    };
    this.listen(window, "bambu-tags-updated", this._onTagsUpd);
    this.shadowRoot.getElementById("btn-more")?.addEventListener("click", () => { this._limit = (this._limit || 25) + 50; this._renderRows(); });
    const navMedia = (sub) => {
      window.history.pushState(null, "", `/media-browser/browser/app%2Cmedia-source%3A%2F%2Fmedia_source%2F${sub}%2F.`);
      window.dispatchEvent(new CustomEvent("location-changed"));
    };
    this.shadowRoot.getElementById("btn-vault")?.addEventListener("click", () => openVaultBrowserModal(this._hass, this._prefix, this._prints));
    this.shadowRoot.getElementById("btn-export-csv")?.addEventListener("click", (ev) => downloadVaultExport(this._hass, "csv", ev.currentTarget));
    this.shadowRoot.getElementById("btn-reset-filters")?.addEventListener("click", () => {
      this._filter = "";
      this._dateRange = "all";
      this._dateFrom = "";
      this._dateTo = "";
      this._statusFilter = "All";
      this._tagFilter = "All";
      this._matFilter = "All";
      this._filFilter = "All";
      this._colorFilter = "All";
      this._sortKey = "date";
      this._sortDir = "desc";
      this._limit = 25;
      if (this._searchTimer) { clearTimeout(this._searchTimer); this._searchTimer = null; }
      const qIn = this.shadowRoot.getElementById("q-search");
      if (qIn) qIn.value = "";
      const cs = this.shadowRoot.getElementById("custom-span");
      if (cs) cs.style.display = "none";
      this.shadowRoot.querySelectorAll("[data-dr]").forEach((x) => x.classList.toggle("active", x.dataset.dr === "all"));
      this.shadowRoot.querySelectorAll("[data-st]").forEach((x) => x.classList.toggle("active", x.dataset.st === "All"));
      const setTxt = (id, txt) => { const el = this.shadowRoot.getElementById(id); if (el) { el.textContent = txt; el.style.color = ""; } };
      setTxt("f-tag-lbl", "All Tags");
      setTxt("f-mat-lbl", "All Materials");
      setTxt("f-col-lbl", "All Colors");
      setTxt("f-fil-lbl", "All Filaments");
      setTxt("f-sort-lbl", "Sort: Newest");
      this._renderRows();
    });

  }

  _renderKpis() {
    if (this._prints.length) return;
    const kpiEl = this.shadowRoot.getElementById("kpis");
    if (!kpiEl || !this._hass) return;
    const s = this._hass.states["sensor.x2d_print_log_stats"];
    if (!s) return;
    const a = s.attributes || {};
    const sig = `${s.state}:${a.total_grams}:${a.total_hours}:${a.total_cost}:${a.success_rate}`;
    if (sig === this._lastKpiSig) return;
    this._lastKpiSig = sig;
    kpiEl.innerHTML = `
      <div class="kpi"><div class="kpi-lbl">Total Prints</div><div class="kpi-val">${s.state}</div><div class="kpi-sub">${a.prints_7d ?? 0} in last 7d</div></div>
      <div class="kpi"><div class="kpi-lbl">Success Rate</div><div class="kpi-val" style="color:${a.success_rate != null ? "var(--bh-accent-fg, #00C84D)" : "var(--bh-text-subtle, #8B939F)"};">${a.success_rate != null ? `${a.success_rate}%` : "—"}</div><div class="kpi-sub">${a.success_count ?? 0} ok · ${a.failed_count ?? 0} fail · ${a.cancelled_count ?? 0} canc</div></div>
      <div class="kpi"><div class="kpi-lbl">Filament Used</div><div class="kpi-val">${a.total_grams ?? 0} g</div><div class="kpi-sub">${a.total_lbs ?? 0} lb logged</div></div>
      <div class="kpi"><div class="kpi-lbl">Print Time</div><div class="kpi-val">${a.total_hours ?? 0} h</div><div class="kpi-sub">Avg ${a.avg_duration || "-"} · Max ${a.longest_duration || "-"}</div></div>
      <div class="kpi"><div class="kpi-lbl">Total Spend</div><div class="kpi-val" style="color:var(--bh-warn-fg, #F59E0B);">$${Number(a.total_cost || 0).toFixed(2)}</div><div class="kpi-sub">$${Number(a.avg_cost || 0).toFixed(2)} avg / print</div></div>
    `;
  }

  _renderKpisFiltered(filtered) {
    const kpiEl = this.shadowRoot.getElementById("kpis");
    if (!kpiEl) return;
    const list = filtered || [];
    const tot = list.length;
    const okCnt = list.filter((p) => p.status === "Success").length;
    const failCnt = list.filter((p) => p.status === "Failed").length;
    const cancelCnt = list.filter((p) => p.status === "Cancelled").length;
    const totG = list.reduce((a, p) => a + (Number(p.weight_g) || 0), 0);
    const totHrs = list.reduce((a, p) => a + (Number(p.duration_mins) || 0), 0) / 60;
    const totCost = list.reduce((a, p) => a + (Number(p.cost) || 0), 0);
    const denom = okCnt + failCnt;
    const rateTxt = denom ? `${((okCnt / denom) * 100).toFixed(1)}%` : "—";
    const rateColor = denom ? "var(--bh-accent-fg, #36E875)" : "var(--bh-text-subtle, #8B939F)";
    const avgG = tot ? (totG / tot).toFixed(1) : "0.0";
    const avgCost = tot ? (totCost / tot).toFixed(2) : "0.00";
    const spanLbl = this._dateRange === "all" ? "All-time" : (this._dateRange === "custom" ? `${this._dateFrom || "…"} → ${this._dateTo || "…"}` : `Last ${this._dateRange.toUpperCase()}`);
    kpiEl.innerHTML = `
      <div class="kpi"><div class="kpi-lbl">Total Prints</div><div class="kpi-val">${tot}</div><div class="kpi-sub">${escHtml(spanLbl)}</div></div>
      <div class="kpi"><div class="kpi-lbl">Filament Used</div><div class="kpi-val">${totG.toFixed(0)} g</div><div class="kpi-sub">${(totG / 1000).toFixed(2)} kg</div></div>
      <div class="kpi"><div class="kpi-lbl">Print Hours</div><div class="kpi-val">${totHrs.toFixed(1)} h</div><div class="kpi-sub">${tot ? `${((totHrs * 60) / tot).toFixed(0)}m avg` : "—"}</div></div>
      <div class="kpi"><div class="kpi-lbl">Est. Cost</div><div class="kpi-val">$${totCost.toFixed(2)}</div><div class="kpi-sub">$${avgCost} / print</div></div>
      <div class="kpi"><div class="kpi-lbl">Success Rate</div><div class="kpi-val" style="color:${rateColor};">${rateTxt}</div><div class="kpi-sub">${okCnt} ok · ${failCnt} fail · ${cancelCnt} cancel</div></div>
      <div class="kpi"><div class="kpi-lbl">Avg / Print</div><div class="kpi-val">${avgG} g</div><div class="kpi-sub">${escHtml(spanLbl)}</div></div>
    `;
  }


  _checkDeepLink() {
    if (!this._prints.length) return;
    try {
      const pid = new URLSearchParams(window.location.search).get("print");
      if (!pid) {
        this._deepLinkHandledId = "";
        return;
      }
      if (this._deepLinkHandledId === String(pid)) return;
      const found = this._prints.find((p) => String(p.id) === String(pid));
      if (found) {
        this._deepLinkHandledId = String(pid);
        openPrintModal(this._hass, this._prefix, found, null, this._lastFiltered || this._prints);
      }
    } catch (_) {}
  }

  _renderRows() {
    const tbody = this.shadowRoot.getElementById("tbody");
    if (!tbody) return;
    const dateWin = this._dateRange === "7d"
      ? resolveWindow(7)
      : this._dateRange === "30d"
        ? resolveWindow(30)
        : this._dateRange === "90d"
          ? resolveWindow(90)
          : this._dateRange === "custom"
            ? resolveWindow(-1, this._dateFrom, this._dateTo)
            : resolveWindow(0);
    const hasMixedPrinters = new Set((this._prints || []).map((x) => normalizePrinterId(x.printer_id))).size > 1;
    const filtered = (this._prints || []).filter((p) => {
      if (!matchesPrinterFilter(p.printer_id, this._printerFilter)) return false;
      if (this._dateRange !== "all" && !isInWindow(p.start_ms || p.end_ms || 0, dateWin)) return false;
      if (this._statusFilter !== "All" && p.status !== this._statusFilter) return false;
      const pTags = Array.isArray(p.tags) ? p.tags : [];
      if (this._tagFilter === "Untagged" && pTags.length > 0) return false;
      if (this._tagFilter !== "All" && this._tagFilter !== "Untagged" && !pTags.some((tg) => tg.toLowerCase() === this._tagFilter.toLowerCase())) return false;
      if (this._matFilter !== "All") {
        const srows = Array.isArray(p.spools) ? p.spools.filter(Boolean) : [];
        const parts = String(p.filament || "").split(",").map((x) => x.trim()).filter(Boolean);
        const mats = srows.length
          ? new Set(srows.map((s) => String(s?.material || "").trim().toUpperCase() || detectMaterial(s?.name || "")))
          : new Set(parts.map((s) => detectMaterial(s)));
        if (this._matFilter === "MULTI_COL") {
          if (parts.length < 2 && srows.length < 2) return false;
        } else if (this._matFilter === "MULTI_MAT") {
          if (mats.size < 2) return false;
        } else {
          if (!mats.has(this._matFilter)) return false;
        }
      }
      if (this._colorFilter !== "All" && this._hexToColorFamily) {
        const pc = getPrintColors(p);
        const fams = (pc.cols || []).map((hx) => this._hexToColorFamily(hx));
        if (!fams.includes(this._colorFilter)) return false;
      }
      if (this._filFilter !== "All") {
        const fParts = String(p.filament || "").split(",").map((x) => x.trim().toLowerCase());
        if (!fParts.includes(this._filFilter.toLowerCase())) return false;
      }
      if (this._filter) {
        const tagTxt = pTags.join(" ");
        const hay = `${p.name} ${p.filament} ${p.bed} ${p.notes || ""} ${tagTxt} #${p.id} ${p.id} ${String(p.spool_id || "").split(",").map((x) => `#${x.trim()} ${x.trim()}`).join(" ")}`.toLowerCase();
        if (!hay.includes(this._filter)) return false;
      }
      return true;
    });
    const sk = this._sortKey || "date";
    const dir = this._sortDir === "asc" ? 1 : -1;
    filtered.sort((a, b) => {
      let va, vb;
      if (sk === "id") { va = Number(a.id) || 0; vb = Number(b.id) || 0; }
      else if (sk === "duration") { va = Number(a.duration_mins) || 0; vb = Number(b.duration_mins) || 0; }
      else if (sk === "weight") { va = Number(a.weight_g) || 0; vb = Number(b.weight_g) || 0; }
      else if (sk === "cost") { va = Number(a.cost) || 0; vb = Number(b.cost) || 0; }
      else if (sk === "name") { return dir * String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base" }); }
      else if (sk === "filament") { return dir * String(a.filament || "").localeCompare(String(b.filament || ""), undefined, { sensitivity: "base" }); }
      else if (sk === "status") { return dir * String(a.status || "").localeCompare(String(b.status || "")); }
      else { va = Number(a.start_ms) || 0; vb = Number(b.start_ms) || 0; }
      return (va - vb) * dir;
    });
    this._lastFiltered = filtered;
    this._renderKpisFiltered(filtered);
    this.shadowRoot.getElementById("cnt-badge").textContent = `${filtered.length} PRINTS`;
    const vBtn = this.shadowRoot.getElementById("btn-vault");
    if (vBtn) {
      const tot3mf = (this._prints || []).reduce((a, p) => a + (p.project_files?.length || 0), 0);
      vBtn.textContent = tot3mf ? `3MF Vault (${tot3mf})` : "3MF Vault";
    }
    const showList = filtered.slice(0, this._limit);
    const moreBtn = this.shadowRoot.getElementById("btn-more");
    if (moreBtn) {
      const rem = filtered.length - this._limit;
      moreBtn.style.display = rem > 0 ? "" : "none";
      if (rem > 0) moreBtn.textContent = rem > 50 ? `Show 50 More (${rem} left)` : `Show Remaining ${rem}`;
    }
    const activeFilterCount = [
      this._dateRange !== "all",
      this._statusFilter !== "All",
      this._tagFilter !== "All",
      this._matFilter !== "All",
      this._colorFilter !== "All",
      this._filFilter !== "All",
      this._sortKey !== "date" || this._sortDir !== "desc",
    ].filter(Boolean).length;
    const ftBtn = this.shadowRoot.getElementById("pl-filter-toggle");
    if (ftBtn) ftBtn.textContent = activeFilterCount ? `Filters (${activeFilterCount})` : "Filters";
    const rfBtn = this.shadowRoot.getElementById("btn-reset-filters");
    if (rfBtn) {
      const hasAnyFilter = Boolean(this._filter || activeFilterCount > 0);
      rfBtn.style.display = hasAnyFilter ? "inline-flex" : "none";
    }

    tbody.innerHTML = showList.length ? showList.map((p) => {
      const pc = getPrintColors(p);
      const pTags = Array.isArray(p.tags) ? p.tags : [];
      const stCls = p.status === "Success" ? "live" : (p.status === "Failed" ? "err" : "warn");
      const pfCnt = (p.project_files || []).length;
      const hasEditable = (p.project_files || []).some((x) => x.editable);
      const mediaTags = [
        p.snapshot_url ? `<span class="badge">IMG</span>` : "",
        p.timelapse_file ? `<span class="badge info">MP4</span>` : "",
        pfCnt
          ? `<button class="badge ${hasEditable ? "live" : ""} btn-3mf" data-pid="${escHtml(p.id)}" data-tip="${pfCnt} .3mf file(s) (${hasEditable ? "Editable project attached" : "Auto-captured .gcode.3mf"}) — click to view/download">3MF${pfCnt > 1 ? ` ×${pfCnt}` : ""}</button>`
          : `<button class="btn-3mf-add" data-pid="${escHtml(p.id)}" data-tip="Click or drag &amp; drop editable .3mf project onto this row">+3MF</button>`,
      ].filter(Boolean).join(" ");
      return `
        <tr class="click-row" data-pid="${escHtml(p.id)}">
          <td>${p.cover_url ? `<img class="thumb" src="${escHtml(p.cover_url)}" loading="lazy">` : `<span class="leg-swatch" style="width:14px;height:14px;background:${pc.bg};border:1px solid ${pc.borderColor};"></span>`}</td>
          <td style="white-space:nowrap;color:var(--secondary-text-color, #8B939F);font-weight:600;">#${escHtml(p.id)}</td>
          <td style="white-space:nowrap;color:var(--secondary-text-color, #9AA3B0);">${(() => {
            const stStr = fmtClock(p.start_ms, true);
            const finMs = p.isLive ? (p.eta_ms || p.end_ms) : p.end_ms;
            if (!finMs) return `<div class="dt-stack"><span>${stStr}</span></div>`;
            const sameDay = p.start_ms && new Date(p.start_ms).toDateString() === new Date(finMs).toDateString();
            const finStr = fmtClock(finMs, !sameDay);
            return `<div class="dt-stack"><span>${stStr}</span><span class="dt-fin">→ ${finStr}</span></div>`;
          })()}</td>
          <td style="max-width:280px;"><div class="pl-name-cell">${hasMixedPrinters && this._printerFilter === "all" ? `<span class="bh-printer-tag ${normalizePrinterId(p.printer_id) === "ender_s1_plus" ? "is-ender" : "is-x2d"}">${escHtml(printerFilterLabel(p.printer_id))}</span>` : ""}${escHtml(p.name)}</div></td>
          <td style="white-space:nowrap;">
            ${(() => {
              const cur = pTags[0] || "";
              const extraCnt = Math.max(0, pTags.length - 1);
              const pal = cur ? getTagPalette(cur, getTagPresets(this._config), isLightTheme(this._hass)) : null;
              const col = pal ? `color:${pal.fg};border-color:${pal.bd};background:${pal.bg};` : "color:var(--secondary-text-color,#9AA3B0);";
              const allLbl = pTags.length ? pTags.join(", ") : "Untagged";
              return `<button type="button" class="row-tag-btn tb-btn" data-pid="${escHtml(p.id)}" data-cur="${escHtml(cur)}" aria-label="${escHtml(`Tags: ${allLbl}`)}" data-tip="${escHtml(allLbl)}" style="padding:2px 7px;font-size:var(--bh-fs-sm);font-weight:700;display:inline-flex;align-items:center;gap:4px;${col}"><span>${cur ? escHtml(cur) : "—"}</span>${extraCnt > 0 ? `<span style="font-size:var(--bh-fs-xs);opacity:0.85;">+${extraCnt}</span>` : ""}<span style="opacity:0.55;font-size:var(--bh-fs-xs);">▼</span></button>`;
            })()}
          </td>
          <td style="max-width:290px;">
            ${(() => {
              const fList = String(p.filament || "").split(",").map((x) => x.trim()).filter(Boolean);
              const fPairs = filamentPairs(p);
              if (!fList.length) return `<span style="color:var(--secondary-text-color,#8B939F);">—</span>`;
              const shown = fList.slice(0, 2);
              const extra = fList.length - shown.length;
              return `
                <div data-tip="${escHtml(fList.join(" · "))}" style="display:flex;flex-direction:column;gap:3px;">
                  ${shown.map((fn, idx) => {
                    const sw = (pc.cols && pc.cols[idx]) || pc.bg;
                    return `<span style="display:inline-flex;align-items:center;gap:5px;line-height:1.25;">
                      <span class="leg-swatch" style="width:9px;height:9px;flex-shrink:0;background:${sw};border:1px solid rgba(128,128,128,0.5);"></span>
                      <span style="white-space:normal;word-break:break-word;font-size:var(--bh-fs-sm);">${escHtml(fn)}${filamentIdTagHtml(fPairs[idx], false)}</span>
                    </span>`;
                  }).join("")}
                  ${extra > 0 ? `<span style="font-size:var(--bh-fs-xs);font-weight:700;color:var(--bh-info-fg,#93C5FD);padding-left:14px;">+${extra} more filament${extra > 1 ? "s" : ""}</span>` : ""}
                </div>
              `;
            })()}
          </td>
          <td class="pl-status-td" style="white-space:nowrap;">
            <div class="pl-status-stack">
              <span class="badge ${stCls}">${escHtml(p.status)}</span>
              ${(() => {
                const refills = (Array.isArray(p.events) ? p.events : []).filter((e) => e && e.type === "ams_auto_refill");
                if (!refills.length) return "";
                const lbl = refills.length > 1 ? `Refill ×${refills.length}` : "Auto-Refill";
                const summary = refills.map((e) => e.summary).filter(Boolean).join("; ");
                return `<button type="button" class="pl-refill-btn" data-pid="${escHtml(p.id)}" aria-label="${escHtml(summary || lbl)}">${mdiIcon("mdi:swap-horizontal", 11)}<span>${escHtml(lbl)}</span></button>`;
              })()}
              ${(() => {
                const nm = classifyPrintNote(p.notes);
                if (!nm) return "";
                return `<button type="button" class="pl-note-btn${nm.warn ? " is-warn" : ""}" data-pid="${escHtml(p.id)}" aria-label="${escHtml(nm.label)}: ${escHtml(p.notes)}">${mdiIcon(nm.icon, 11)}<span>${escHtml(nm.label)}</span></button>`;
              })()}
            </div>
          </td>
          <td style="text-align:right;white-space:nowrap;">${escHtml(p.duration)}</td>
          <td style="text-align:right;white-space:nowrap;">${p.weight_g} g</td>
          <td style="text-align:right;white-space:nowrap;">$${Number(p.cost || 0).toFixed(2)}</td>
        </tr>
      `;
    }).join("") : (this._prints.length === 0 && this._loadStale
      ? `<tr><td colspan="10" style="padding:20px;text-align:center;color:var(--bh-warn-fg,#FBBF24);font-size:var(--bh-fs-sm);">${escHtml(this._loadError || "Could not load print history — retrying…")}</td></tr>`
      : `<tr><td colspan="10" style="padding:20px;text-align:center;color:var(--secondary-text-color,#8B939F);font-size:var(--bh-fs-sm);">No prints match these filters · <button type="button" id="pl-empty-reset" class="pill-btn" style="margin-left:4px;padding:2px 8px;cursor:pointer;">Reset</button></td></tr>`);
    tbody.querySelector("#pl-empty-reset")?.addEventListener("click", () => {
      this.shadowRoot.getElementById("btn-reset-filters")?.click();
    });

    tbody.querySelectorAll(".row-tag-btn").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const rt = document.getElementById("bambu-pl-hover-tip");
        if (rt) rt.style.display = "none";
        const pid = btn.dataset.pid;
        const cur = btn.dataset.cur || "";
        const pr0 = (this._prints || []).find((x) => String(x.id) === String(pid));
        const curList = Array.isArray(pr0?.tags) ? pr0.tags : (cur ? [cur] : []);
        const opts = [
          { value: "", label: cur && curList.length > 1 ? `— Remove "${cur}"` : "— (Untagged)", color: "#9AA3B0" },
          ...getTagPresets(this._config).map((t) => ({ value: t.name, label: t.name, color: t.color })),
        ];
        if (cur && !opts.some((o) => o.value.toLowerCase() === cur.toLowerCase())) {
          opts.push({ value: cur, label: cur, color: "#00C84D" });
        }
        openCustomSelectMenu(btn, opts, cur, async (val) => {
          const pr = (this._prints || []).find((x) => String(x.id) === String(pid));
          const merged = mergeRowTagSelection(pr?.tags || curList, cur, val);
          btn.disabled = true;
          try {
            const next = await savePrintTags(this._hass, pid, merged);
            if (pr) pr.tags = next;
            this._renderRows();
            window.dispatchEvent(new CustomEvent("bambu-tags-updated", { detail: { id: pid, tags: next } }));
          } catch (e) {
            btn.style.borderColor = "#E05252";
            showToast(`Tag save failed: ${e?.message || e}`, { type: "error" });
          } finally {
            btn.disabled = false;
          }
        });
      });
    });
    let rowTip = document.getElementById("bambu-pl-hover-tip");
    if (!rowTip) {
      rowTip = document.createElement("div");
      rowTip.id = "bambu-pl-hover-tip";
      document.body.appendChild(rowTip);
    }
    rowTip.style.display = "none";
    stripNativeTitles(tbody);
    tbody.querySelectorAll(".pl-note-btn").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        rowTip.style.display = "none";
        const found = this._prints.find((x) => String(x.id) === String(btn.dataset.pid));
        if (found) openPrintModal(this._hass, this._prefix, found, null, this._lastFiltered, { openEdit: true });
      });
    });
    tbody.querySelectorAll(".pl-refill-btn").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        rowTip.style.display = "none";
        const found = this._prints.find((x) => String(x.id) === String(btn.dataset.pid));
        if (found) openPrintModal(this._hass, this._prefix, found, "raw", this._lastFiltered);
      });
    });
    tbody.querySelectorAll("tr.click-row").forEach((tr) => {
      const pObj = showList.find((x) => String(x.id) === tr.dataset.pid);
      if (pObj) {
        tr.addEventListener("mouseenter", () => {
          if (isTouchDevice()) return;
          const light = isLightTheme(this._hass);
          const ttBg = light ? "rgba(255,255,255,0.98)" : "rgba(14,16,19,0.96)";
          const ttFg = light ? "#0F172A" : "#EEF2F6";
          const ttMuted = light ? "#475569" : "#9AA3B0";
          const ttBd = light ? "rgba(15,23,42,0.22)" : "rgba(255,255,255,0.16)";
          const ttDiv = light ? "rgba(15,23,42,0.12)" : "rgba(255,255,255,0.08)";
          const ttSwBd = light ? "rgba(15,23,42,0.25)" : "rgba(255,255,255,0.30)";
          const ttWarn = light ? "#92400E" : "#FBBF24";
          const ttWarnBg = light ? "rgba(217,119,6,0.10)" : "rgba(245,158,11,0.12)";
          const ttWarnBd = light ? "rgba(217,119,6,0.45)" : "rgba(251,191,36,0.45)";
          const ttInfo = light ? "#1E40AF" : "#93C5FD";
          const ttInfoBg = light ? "rgba(37,99,235,0.08)" : "rgba(59,130,246,0.12)";
          const ttInfoBd = light ? "rgba(37,99,235,0.40)" : "rgba(96,165,250,0.40)";
          const ttSh = light ? "0 10px 26px rgba(15,23,42,0.18)" : "0 10px 26px rgba(0,0,0,0.70)";
          rowTip.style.cssText = `position:fixed;display:block;pointer-events:none;z-index:99998;background:${ttBg};color:${ttFg};border:1px solid ${ttBd};border-radius:4px;padding:8px 11px;font-size:var(--bh-fs-sm,12px);max-width:340px;box-shadow:${ttSh};font-family:-apple-system,BlinkMacSystemFont,sans-serif;line-height:1.4;`;
          const pc = getPrintColors(pObj);
          const fList = String(pObj.filament || "").split(",").map((x) => x.trim()).filter(Boolean);
          const noz = [pObj.left_nozzle ? `L: ${pObj.left_nozzle}${pObj.left_g ? ` (${pObj.left_g}g)` : ""}` : "", pObj.right_nozzle ? `R: ${pObj.right_nozzle}${pObj.right_g ? ` (${pObj.right_g}g)` : ""}` : ""].filter(Boolean).join(" · ");
          const nm = classifyPrintNote(pObj.notes);
          const refills = (Array.isArray(pObj.events) ? pObj.events : []).filter((e) => e && e.type === "ams_auto_refill");
          const refillHtml = refills.length
            ? `<div style="margin-top:6px;padding:5px 7px;border-radius:3px;border-left:2px solid ${ttWarnBd};background:${ttWarnBg};color:${ttWarn};font-size:11.5px;line-height:1.35;">
                <div style="font-weight:700;margin-bottom:2px;">AMS Auto-Refill</div>
                ${refills.map((e) => `<div style="color:${ttFg};white-space:normal;overflow-wrap:anywhere;">${escHtml(e.summary || `${e.from_slot} → ${e.to_slot}`)}</div>`).join("")}
                <div style="font-size:10.5px;color:${ttMuted};margin-top:3px;">Click Auto-Refill badge to inspect HA Event Timeline</div>
              </div>`
            : "";
          const noteHtml = nm
            ? `<div style="margin-top:6px;padding:5px 7px;border-radius:3px;border-left:2px solid ${nm.warn ? ttWarnBd : ttInfoBd};background:${nm.warn ? ttWarnBg : ttInfoBg};color:${nm.warn ? ttWarn : ttInfo};font-size:11.5px;line-height:1.35;">
                <div style="font-weight:700;margin-bottom:2px;">${escHtml(nm.label === "Skipped" ? "Skipped Objects" : "Print Note")}</div>
                <div style="color:${ttFg};white-space:normal;overflow-wrap:anywhere;">${escHtml(pObj.notes)}</div>
                <div style="font-size:10.5px;color:${ttMuted};margin-top:3px;">${escHtml(nm.hint)}</div>
              </div>`
            : "";
          const fpPairs = filamentPairs(pObj);
          const showSpoolG = fpPairs.length > 1 && fpPairs.some((x) => Number(x.grams) > 0);
          rowTip.innerHTML = `
            <div style="font-weight:700;margin-bottom:4px;color:${ttFg};">#${escHtml(pObj.id)} · ${escHtml(pObj.name)}</div>
            <div style="display:flex;flex-direction:column;gap:2px;margin-bottom:5px;">
              ${fList.length ? fList.map((fn, i) => `<div style="display:flex;align-items:center;gap:6px;"><span style="width:8px;height:8px;border-radius:2px;background:${(pc.cols && pc.cols[i]) || pc.bg};border:1px solid ${ttSwBd};flex-shrink:0;"></span><span>${escHtml(fn)}${filamentIdTagHtml(fpPairs[i], false)}${showSpoolG && fpPairs[i]?.grams ? ` <span style="color:${ttMuted};">· ${Number(fpPairs[i].grams).toFixed(1)}g</span>` : ""}</span></div>`).join("") : `<span style="color:${ttMuted};">No filament logged</span>`}
            </div>
            <div style="font-size:var(--bh-fs-xs,11px);color:${ttMuted};border-top:1px solid ${ttDiv};padding-top:4px;">
              ${fmtClock(pObj.start_ms, true, true)} · ${escHtml(pObj.duration)} · ${pObj.weight_g}g · $${Number(pObj.cost || 0).toFixed(2)}${pObj.bed ? `<div style="display:inline-flex;align-items:center;gap:4px;margin-top:2px;">${buildPlateIconSvg(pObj.plate_style || "", { size: 13, name: pObj.bed, printerId: pObj.printer_id, accentColor: pObj.plate_color || "" })}<span>${escHtml(pObj.bed)}</span></div>` : ""}${noz ? `<br>${escHtml(noz)}` : ""}
            </div>
            ${refillHtml}
            ${noteHtml}
          `;
        });
        tr.addEventListener("mousemove", (ev) => {
          const tipW = rowTip.offsetWidth || 340;
          const tipH = rowTip.offsetHeight || 170;
          const x = Math.min(window.innerWidth - tipW - 10, ev.clientX + 14);
          const y = ev.clientY + tipH + 20 > window.innerHeight
            ? Math.max(8, ev.clientY - tipH - 12)
            : ev.clientY + 14;
          rowTip.style.left = `${Math.max(8, x)}px`;
          rowTip.style.top = `${Math.max(8, y)}px`;
        });
        tr.addEventListener("mouseleave", () => { rowTip.style.display = "none"; });
        tr.addEventListener("click", () => { rowTip.style.display = "none"; });
      }
      tr.addEventListener("click", () => {
        const found = this._prints.find((x) => String(x.id) === String(tr.dataset.pid));
        if (found) openPrintModal(this._hass, this._prefix, found, null, this._lastFiltered);
      });
      tr.addEventListener("dragover", (ev) => {
        if (ev.dataTransfer?.types?.includes("Files")) {
          ev.preventDefault();
          tr.classList.add("drop-over");
        }
      });
      tr.addEventListener("dragleave", () => tr.classList.remove("drop-over"));
      tr.addEventListener("drop", async (ev) => {
        ev.preventDefault();
        tr.classList.remove("drop-over");
        const files = Array.from(ev.dataTransfer?.files || []).filter((f) => f.name.toLowerCase().endsWith(".3mf"));
        if (!files.length) return;
        const pid = tr.dataset.pid;
        showToast(`Uploading ${files.length} .3mf file${files.length > 1 ? "s" : ""} to #${pid}…`, "info");
        try {
          for (const f of files) await uploadProjectFile(this._hass, pid, f);
          showToast(`Attached .3mf to print #${pid}`, "ok");
        } catch (err) {
          showToast(`3MF upload failed: ${err?.message || err}`, "err");
          console.error("3MF upload failed:", err);
        }
      });
    });
  }
}

