import { buildModalTelemetryView } from "./print-modal-telemetry.js";
import {
  archivedSeriesToTelemetry,
  buildHaEventLogView,
  formatSlotLabel,
  formatSlotShort,
  parseHaEventArchive,
} from "./print-modal-events.js";
import { installDataTips } from "../core/tip.js";
import { buildPlateIconSvg, checkHardwareMismatch, nozzleIconSvg } from "../core/hardware-icons.js";
import { mountModalShell } from "../core/modal-shell.js";
import {
  attachChartTouchScrub,
  computeRequeueEstimate,
  computeTelemetryBounds,
  copyTextToClipboard,
  escHtml,
  extractLivePrint,
  filamentIdTagHtml,
  filamentPairs,
  fmtAxisTick,
  fmtBytes,
  fmtClock,
  fmtDurMs,
  formatBedType,
  getPrintColors,
  getTagPalette,
  getTagPresets,
  detectMaterial,
  getEnderTelemetrySeriesDefs,
  getTelemetrySeriesDefs,
  hexToRgba,
  isLightTheme,
  isSafeMakerWorldUrl,
  isVeryDark,
  openCustomSelectMenu,
  showToast,
  renderRawDetailsHtml,
  renderSlicerSettingsHtml,
  sampleAt,
  mdiIcon,
} from "../core/util.js";
import {
  callQueueAction,
  loadHardwareInventory,
  loadSpoolmanInventory,
  deleteProjectFile,
  downloadProjectFile,
  ensureHaToken,
  fetchTelemetryHistory,
  getHaToken,
  getTimelineCache,
  loadPrintDetails,
  getVaultBase,
  linkMasterFile,
  savePauseReason,
  savePrintTags,
  updatePrintRecord,
  uploadProjectFile,
  vaultFetch,
} from "../core/api.js";
import {
  getPrinterFilter,
  matchesPrinterFilter,
  normalizePrinterId,
  setPrinterFilter,
} from "../core/printer-filter.js";

let _activeModal = null;
let _active3dCleanup = null;
let _activeModalDispose = null;
export function stopModal3D() {
  if (_active3dCleanup) {
    try { _active3dCleanup(); } catch (_) {}
    _active3dCleanup = null;
  }
}
let _savedThemeMeta = null;
export function syncModalThemeColor(light) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  if (_savedThemeMeta === null) _savedThemeMeta = meta.getAttribute("content") ?? "";
  let hdrCol = "";
  try {
    hdrCol = getComputedStyle(document.documentElement).getPropertyValue("--app-header-background-color").trim();
  } catch (_) {}
  meta.setAttribute("content", hdrCol || (light ? "#F8FAFC" : "#0E1013"));
}
function _restoreModalThemeColor() {
  if (_savedThemeMeta === null) return;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", _savedThemeMeta);
  _savedThemeMeta = null;
}

export function closePrintModal() {
  if (_activeModalDispose) {
    try { _activeModalDispose(); } catch (_) {}
    _activeModalDispose = null;
  }
  if (window._bambuModalEscHandler) {
    window.removeEventListener("keydown", window._bambuModalEscHandler);
    window._bambuModalEscHandler = null;
  }
  stopModal3D();
  _restoreModalThemeColor();
  if (_activeModal) {
    const el = _activeModal;
    _activeModal = null;
    if (typeof el._onModalCleanup === "function") {
      try { el._onModalCleanup(); } catch (_) {}
    }
    el.remove();
    // FEL-29: remove ?print= from URL on close so refreshing does not reopen a closed print.
    try {
      const u = new URL(window.location.href);
      if (u.searchParams.has("print")) {
        u.searchParams.delete("print");
        window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
      }
    } catch (_) {}
  }
}


export function setActiveModal(el) { _activeModal = el; }

export function updatePrintModal(hass) {
  if (!_activeModal || !hass || typeof _activeModal._bhUpdateLive !== "function") return;
  try { _activeModal._bhUpdateLive(hass); } catch (_) {}
}

export function openPrintModal(hass, prefix, printObj, initialTab = null, navList = null, opts = null) {
  closePrintModal();
  if (!printObj) return;
  const p = printObj;
  const pc = getPrintColors(p);
  let projFiles = Array.isArray(p.project_files) ? p.project_files : [];
  let modalDisposed = false;
  _activeModalDispose = () => { modalDisposed = true; };

  let navItems = [];
  if (!p.isLive && p.id != null) {
    if (Array.isArray(navList) && navList.length) {
      navItems = navList.filter((x) => x && !x.isLive && x.id != null);
    } else {
      const cached = getTimelineCache()?.data?.prints;
      if (Array.isArray(cached) && cached.length) {
        navItems = cached.slice().sort((a, b) => (Number(b.start_ms) || 0) - (Number(a.start_ms) || 0));
      }
    }
  }
  const navIdx = navItems.findIndex((x) => String(x.id) === String(p.id));
  const hasNav = navIdx >= 0 && navItems.length > 1;

  const tabs = [];
  if (p.snapshot_url) tabs.push({ key: "snap", label: "Chamber Result" });
  if (p.cover_url) tabs.push({ key: "cover", label: "Preview" });
  if (p.isLive) {
    tabs.push({ key: "model3d", label: "Live 3D (Layer)" });
    tabs.push({ key: "livegcode", label: "Live G-Code" });
  } else if (projFiles.length) {
    tabs.push({ key: "model3d", label: "3D Model" });
  }
  if (Number.isFinite(p.start_ms) && Number.isFinite(p.end_ms)) {
    tabs.push({ key: "telemetry", label: "Telemetry Curves" });
  }
  if (p.timelapse_file) tabs.push({ key: "tl", label: "Timelapse Video" });
  if (p.slicer_settings || p.has_slicer) tabs.push({ key: "slicer", label: "Slicer Settings" });
  const isEnderPrint = p.printer_id === "ender_s1_plus";
  if (!p.isLive && !isEnderPrint && p.id) {
    tabs.push({ key: "projects", label: projFiles.length ? `Project (.3mf) · ${projFiles.length}` : "Project (.3mf)" });
  }
  if (!p.isLive) tabs.push({ key: "raw", label: "Raw & HA Log" });
  if (!tabs.length) tabs.push({ key: "slicer", label: "Job Details" });

  syncModalThemeColor(isLightTheme(hass));
  const host = document.createElement("div");
  host.id = "bambu-print-modal-host";
  const sr = host.attachShadow({ mode: "open" });
  installDataTips({ shadowRoot: sr });

  const swatches = pc.dispCols
    .map((c) => `<span style="display:inline-block;width:11px;height:11px;border-radius:2px;background:${c};border:1px solid var(--ha-card-border-color, rgba(255,255,255,0.3));"></span>`)
    .join("");

  const _fmtCalTs = (ts) => {
    if (!ts) return "";
    const s = String(ts).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) return s;
    return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  };

  const _buildCalibrationHtml = () => {
    const mode = String(p.flow_cal_mode || p.raw?.["Flow Cal Mode"] || "").toLowerCase();
    const spools = Array.isArray(p.spools) ? p.spools : [];
    const calRows = spools.filter((s) => s && (s.k_value || s.flow_rate || s.pa_nozzle || s.pa_calibrated_at || (s.cal_meta && Object.keys(s.cal_meta).length)));
    const modeBadge = mode === "auto"
      ? `<span style="margin-left:6px;padding:1px 6px;border-radius:3px;font-size:10px;font-weight:700;text-transform:none;letter-spacing:0;background:rgba(251,191,36,0.16);color:#FBBF24;border:1px solid rgba(251,191,36,0.35);">Auto Flow Cal</span>`
      : "";
    const autoNote = mode === "auto"
      ? `<div style="font-size:11px;font-weight:400;color:var(--bh-text-muted);line-height:1.35;margin-top:3px;">Auto flow calibration was detected for this print (main nozzle auto-calibrated; aux nozzle typically uses default unless auto calibration is turned off).</div>`
      : "";
    if (calRows.length) {
      const items = calRows.map((s, idx) => {
        const sw = s.color || (pc.cols && pc.cols[idx]) || pc.bg || "#3B82F6";
        const sideLbl = s.extruder === "right" ? "Right" : (s.extruder === "left" ? "Left" : "");
        const slotLbl = s.slot ? s.slot.replace("external_2", "Ext 2").replace("external_1", "Ext 1").replace(/^tray_(\d+)$/, "T$1") : "";
        const where = [sideLbl, slotLbl].filter(Boolean).join(" · ");
        const meta = s.cal_meta && typeof s.cal_meta === "object" ? s.cal_meta : {};
        const fallbackAt = s.pa_calibrated_at || "";
        const bits = [];
        if (s.k_value !== "" && s.k_value != null) {
          const ts = _fmtCalTs(meta.k_value || fallbackAt);
          bits.push(`<span>K <strong>${escHtml(s.k_value)}</strong>${ts ? ` <span style="opacity:0.7;font-weight:400;">(${escHtml(ts)})</span>` : ""}</span>`);
        }
        if (s.flow_rate !== "" && s.flow_rate != null) {
          const ts = _fmtCalTs(meta.flow_rate || fallbackAt);
          bits.push(`<span>Flow <strong>${escHtml(s.flow_rate)}</strong>${ts ? ` <span style="opacity:0.7;font-weight:400;">(${escHtml(ts)})</span>` : ""}</span>`);
        }
        if (s.pa_nozzle) {
          bits.push(`<span>${escHtml(s.pa_nozzle)}mm</span>`);
        }
        if (!bits.length && fallbackAt) {
          bits.push(`<span style="opacity:0.8;">Calibrated ${escHtml(_fmtCalTs(fallbackAt))}</span>`);
        }
        const label = s.name || (s.spool_id != null ? `Spool #${s.spool_id}` : "Filament");
        return `<div style="display:flex;flex-direction:column;gap:2px;padding:4px 0;border-top:1px solid rgba(255,255,255,0.06);">
          <div style="display:flex;align-items:center;gap:6px;line-height:1.25;">
            <span style="width:9px;height:9px;border-radius:2px;flex-shrink:0;background:${escHtml(sw)};border:1px solid rgba(128,128,128,0.5);"></span>
            <span style="font-size:12px;font-weight:600;">${escHtml(label)}</span>
            ${where ? `<span style="font-size:10px;color:var(--bh-text-muted);">${escHtml(where)}</span>` : ""}
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11px;font-weight:500;padding-left:15px;">${bits.join("")}</div>
        </div>`;
      }).join("");
      return `<div class="spec" id="spec-calibration">
        <div class="spec-lbl">Calibration Values${modeBadge}</div>
        ${autoNote}
        <div class="spec-val" style="margin-top:4px;font-weight:500;">${items}</div>
      </div>`;
    }
    const lf = p.left_flow ?? p.raw?.["Left Flow Rate"];
    const rf = p.right_flow ?? p.raw?.["Right Flow Rate"];
    const paAt = p.pa_calibrated_at || p.raw?.["PA Calibrated"] || "";
    const parts = [];
    if (p.left_k != null) parts.push(`L K: ${p.left_k}`);
    if (p.right_k != null) parts.push(`R K: ${p.right_k}`);
    if (lf != null && lf !== "") parts.push(`L Flow: ${lf}`);
    if (rf != null && rf !== "") parts.push(`R Flow: ${rf}`);
    const valStr = parts.join(" · ") || "—";
    return `<div class="spec" id="spec-calibration">
      <div class="spec-lbl">Calibration Values${modeBadge}</div>
      ${autoNote}
      <div class="spec-val">${escHtml(valStr)}${paAt ? `<div style="font-size:11px;font-weight:400;color:var(--bh-text-muted);margin-top:2px;">Calibrated ${escHtml(_fmtCalTs(paAt))}</div>` : ""}</div>
    </div>`;
  };

  const nozStr = isEnderPrint
    ? (p.left_nozzle ? `${escHtml(p.left_nozzle)}${p.weight_g ? ` (${escHtml(p.weight_g)}g)` : ""}` : "0.4mm")
    : ([
        p.left_nozzle ? `L: ${escHtml(p.left_nozzle)}${p.left_g ? ` (${escHtml(p.left_g)}g)` : ""}` : "",
        p.right_nozzle ? `R: ${escHtml(p.right_nozzle)}${p.right_g ? ` (${escHtml(p.right_g)}g)` : ""}` : "",
      ].filter(Boolean).join("<br>") || "—");

  sr.innerHTML = `
    <style>
      .backdrop {
        --bh-fs-xs: 11px; --bh-fs-sm: 12px; --bh-fs-md: 14px; --bh-fs-lg: 16px; --bh-fs-xl: 20px;
        --bh-surface-0: #0E1013;
        --bh-surface-1: #15181D;
        --bh-surface-2: #111419;
        --bh-border: rgba(255,255,255,0.10);
        --bh-border-strong: rgba(255,255,255,0.20);
        --bh-text: #EEF2F6;
        --bh-text-muted: #9AA3B0;
        --bh-accent-fg: #36E875;
        --bh-info-fg: #93C5FD;
        --bh-warn-fg: #FBBF24;
        --bh-err-fg: #F87171;
        --bh-tooltip-bg: rgba(17, 20, 25, 0.96);
        --bh-tooltip-shadow: 0 8px 20px rgba(0,0,0,0.6);
        --bh-grid-line: rgba(255,255,255,0.06);
        --bh-axis-line: rgba(255,255,255,0.12);
        position: fixed; inset: 0; z-index: 9999;
        background: rgba(8, 10, 13, 0.82);
        backdrop-filter: blur(4px);
        display: flex; align-items: center; justify-content: center;
        padding: 18px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-variant-numeric: tabular-nums;
        color: var(--bh-text);
      }
      .backdrop.light-theme {
        --bh-surface-0: #EEF2F6;
        --bh-surface-1: #FFFFFF;
        --bh-surface-2: #F8FAFC;
        --bh-border: rgba(15, 23, 42, 0.14);
        --bh-border-strong: rgba(15, 23, 42, 0.26);
        --bh-text: #0F172A;
        --bh-text-muted: #475569;
        --bh-accent-fg: #065F26;
        --bh-info-fg: #1E40AF;
        --bh-warn-fg: #92400E;
        --bh-err-fg: #991B1B;
        --bh-tooltip-bg: rgba(255, 255, 255, 0.98);
        --bh-tooltip-shadow: 0 8px 22px rgba(15, 23, 42, 0.18);
        --bh-grid-line: rgba(15, 23, 42, 0.10);
        --bh-axis-line: rgba(15, 23, 42, 0.16);
        background: rgba(15, 23, 42, 0.55);
      }
      .backdrop.light-theme .modal {
        background: var(--bh-surface-1);
        border-color: var(--bh-border-strong);
        box-shadow: 0 24px 60px rgba(15, 23, 42, 0.24);
      }
      .backdrop.light-theme .m-hdr,
      .backdrop.light-theme .m-foot,
      .backdrop.light-theme .m-tags-box,
      .backdrop.light-theme .prj-item {
        background: var(--bh-surface-2);
        border-color: var(--bh-border);
      }
      .backdrop.light-theme .m-media,
      .backdrop.light-theme .m-stage,
      .backdrop.light-theme .m-3d-wrap,
      .backdrop.light-theme .m-3d-hud-top,
      .backdrop.light-theme .m-3d-hud-bot,
      .backdrop.light-theme .prj-drop {
        background: var(--bh-surface-0);
        border-color: var(--bh-border);
      }
      .backdrop.light-theme .m-close,
      .backdrop.light-theme .m-tab,
      .backdrop.light-theme .m-subtab,
      .backdrop.light-theme .m-leg-item,
      .backdrop.light-theme .btn,
      .backdrop.light-theme #tag-custom-in {
        background: var(--bh-surface-1);
        border-color: var(--bh-border-strong);
        color: var(--bh-text);
      }
      .backdrop.light-theme .m-tab.active,
      .backdrop.light-theme .btn.accent {
        background: #008A34;
        border-color: #007A2E;
        color: #FFFFFF;
      }
      .backdrop.light-theme .m-subtab.active,
      .backdrop.light-theme .btn.info {
        background: #1D4ED8;
        border-color: #1E40AF;
        color: #FFFFFF;
      }
      .backdrop.light-theme .badge { background: rgba(0, 138, 52, 0.14); color: #065F26; border-color: rgba(0, 138, 52, 0.42); }
      .backdrop.light-theme .badge.failed { background: rgba(185, 28, 28, 0.14); color: #991B1B; border-color: rgba(185, 28, 28, 0.42); }
      .backdrop.light-theme .badge.cancelled { background: rgba(180, 83, 9, 0.14); color: #92400E; border-color: rgba(180, 83, 9, 0.42); }
      .backdrop.light-theme .sl-pill { background: var(--bh-surface-0); color: var(--bh-text); border: 1px solid var(--bh-border); }
      .backdrop.light-theme .sl-pill.ok { background: rgba(0, 138, 52, 0.14); color: #065F26; border-color: rgba(0, 138, 52, 0.42); }
      .backdrop.light-theme .sl-pill.warn { background: rgba(180, 83, 9, 0.14); color: #92400E; border-color: rgba(180, 83, 9, 0.40); }
      .backdrop.light-theme .sl-fil { background: var(--bh-surface-2); border-color: var(--bh-border); }
      .backdrop.light-theme .spec,
      .backdrop.light-theme .sl-sec,
      .backdrop.light-theme .sl-kv { border-color: var(--bh-border); }
      .backdrop.light-theme .spec-val,
      .backdrop.light-theme .sl-v,
      .backdrop.light-theme .m-title { color: var(--bh-text); }
      .backdrop.light-theme .spec-lbl,
      .backdrop.light-theme .sl-k,
      .backdrop.light-theme .sl-sec-hdr { color: var(--bh-text-muted); }
      .backdrop.light-theme select,
      .backdrop.light-theme input { color-scheme: light; }
      .modal {
        width: min(1440px, 97vw);
        height: min(900px, 94vh);
        max-height: 95vh;
        display: flex;
        flex-direction: column;
        background: var(--ha-card-background, var(--card-background-color, #15181D));
        border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.16));
        border-radius: 4px;
        box-shadow: 0 24px 60px rgba(0,0,0,0.75);
        overflow: hidden;
      }
      .m-hdr {
        display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-shrink: 0;
        min-height: 48px; box-sizing: border-box;
        padding: 0 14px; background: var(--secondary-background-color, #111419); border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08));
      }
      .m-title { font-size: 14px; font-weight: 700; display: flex; align-items: center; gap: 8px; flex-wrap: nowrap; flex: 1; min-width: 0; }
      .m-close {
        appearance: none; flex-shrink: 0; background: var(--input-fill-color, #1E232B); color: var(--primary-text-color, #D8DFE8); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.14));
        border-radius: 4px; width: 30px; height: 30px; display: inline-flex; align-items: center; justify-content: center; font-size: var(--bh-fs-lg); cursor: pointer;
      }
      .m-seg {
        display: inline-flex; align-items: center; padding: 2px; gap: 2px;
        border-radius: 4px; background: var(--bh-surface-0, #111419); border: 1px solid var(--bh-border-strong, rgba(255,255,255,0.18));
      }
      .m-seg-btn {
        appearance: none; background: transparent; border: 1px solid transparent; border-radius: 3px;
        color: var(--bh-text-muted, #9AA3B0); height: 24px; padding: 0 9px; font-size: 11.5px; font-weight: 700;
        font-family: inherit; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap;
      }
      .m-seg-btn:hover:not(:disabled) { color: var(--bh-text, #EEF2F6); }
      .m-seg-btn.active { background: rgba(0,200,77,0.14); border-color: rgba(0,200,77,0.48); color: var(--bh-accent-fg, #36E875); cursor: default; }
      @media (hover: hover) { .m-close:hover { background: rgba(224,82,82,0.22); color: var(--primary-text-color); } }
      .m-body {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: minmax(400px, 1.38fr) minmax(250px, 0.62fr);
        overflow: hidden;
      }

      .m-media {
        height: 100%; min-height: 0; overflow: hidden;
        padding: 14px 16px; border-right: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08));
        display: flex; flex-direction: column; gap: 10px; background: var(--primary-background-color, #0E1014); box-sizing: border-box;
      }
      .m-tabs { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; flex-shrink: 0; }
      .m-tab {
        appearance: none; display: inline-flex; align-items: center; justify-content: center;
        height: 28px; line-height: 1; white-space: nowrap; box-sizing: border-box;
        background: var(--input-fill-color, #191D24); color: var(--secondary-text-color, #9AA3B0); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.10));
        border-radius: 3px; padding: 0 10px; font-size: var(--bh-fs-sm); font-weight: 600; cursor: pointer;
      }
      .m-tab.active { background: rgba(0,174,66,0.18); border-color: rgba(0,174,66,0.45); color: var(--bh-accent-fg, #36E875); }
      .m-tab.m-tab-mob { display: none; }
      .m-stage {
        flex: 1; min-height: 0; height: 100%;
        background: var(--primary-background-color, #080A0D); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); border-radius: 3px;
        display: flex; align-items: center; justify-content: center;
        overflow: hidden; position: relative;
      }
      .m-stage img, .m-stage video { width: 100%; height: 100%; max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
      .iz-wrap { position: relative; width: 100%; height: 100%; overflow: hidden; display: flex; align-items: center; justify-content: center; touch-action: none; cursor: zoom-in; user-select: none; }
      .iz-wrap.zoomed { cursor: grab; }
      .iz-wrap.dragging { cursor: grabbing; }
      .iz-wrap img { max-width: 100%; max-height: 100%; object-fit: contain; transform-origin: 0 0; will-change: transform; pointer-events: none; -webkit-user-drag: none; }
      .iz-hud {
        position: absolute; right: 10px; bottom: 10px; z-index: 6; display: inline-flex; align-items: center; gap: 3px;
        background: var(--bh-tooltip-bg, rgba(14,16,20,0.88)); border: 1px solid var(--bh-border-strong, rgba(255,255,255,0.16)); border-radius: 4px; padding: 3px;
        color: var(--bh-text, #EEF2F6); box-shadow: var(--bh-tooltip-shadow, 0 4px 14px rgba(0,0,0,0.45));
        backdrop-filter: blur(4px);
      }
      .iz-btn {
        appearance: none; background: transparent; color: var(--bh-text, #EEF2F6); border: 1px solid transparent; border-radius: 3px;
        min-width: 26px; height: 24px; padding: 0 6px; font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums;
        cursor: pointer; display: inline-flex; align-items: center; justify-content: center; font-family: inherit;
      }
      @media (hover: hover) { .iz-btn:hover { background: var(--bh-surface-2, rgba(255,255,255,0.12)); border-color: var(--bh-border-strong, rgba(255,255,255,0.18)); } }
      .iz-lightbox {
        position: fixed; inset: 0; z-index: 100001; background: rgba(6,8,11,0.95);
        display: flex; align-items: center; justify-content: center; padding: 14px; box-sizing: border-box;
      }
      .iz-lb-close {
        position: fixed; top: max(14px, env(safe-area-inset-top, 14px)); right: max(14px, env(safe-area-inset-right, 14px));
        z-index: 100002; appearance: none; background: rgba(25,29,36,0.92); color: #EEF2F6;
        border: 1px solid rgba(255,255,255,0.22); border-radius: 4px; width: 34px; height: 34px;
        display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
      }
      .m-tel-wrap {
        width: 100%; height: 100%; display: flex; flex-direction: column; padding: 12px 14px; box-sizing: border-box; gap: 8px;
      }
      .m-3d-wrap {
        width: 100%; height: 100%; display: flex; flex-direction: column; background: var(--primary-background-color, #080A0D);
      }
      .m-3d-hud-top {
        display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
        padding: 8px 10px; background: var(--primary-background-color, #101318); border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.06));
      }
      .m-3d-cvwrap { flex: 1; min-height: 0; position: relative; }
      #m-3d-cv { width: 100%; height: 100%; display: block; cursor: grab; }
      #m-3d-cv:active { cursor: grabbing; }
      .m-3d-hud-bot {
        display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
        padding: 7px 12px; background: var(--primary-background-color, #101318); border-top: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.06));
      }
      .m-tel-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
      }
      .m-subtabs { display: flex; gap: 4px; flex-wrap: wrap; }
      .m-subtab {
        appearance: none; background: var(--secondary-background-color, #14181F); color: var(--secondary-text-color, #9AA3B0); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.10));
        border-radius: 3px; padding: 3px 9px; font-size: var(--bh-fs-sm); font-weight: 600; cursor: pointer;
      }
      .m-subtab.active { background: rgba(251,146,60,0.18); border-color: rgba(251,146,60,0.45); color: #7DD3FC; }
      .m-res-badge {
        font-size: var(--bh-fs-xs); font-weight: 700; letter-spacing: 0.04em; color: var(--secondary-text-color, #8B939F);
        background: var(--secondary-background-color, #12151A); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); border-radius: 3px; padding: 2px 7px;
      }
      .m-tel-leg { display: flex; gap: 6px; flex-wrap: wrap; }
      .m-leg-item {
        display: inline-flex; align-items: center; gap: 5px; padding: 2px 7px; border-radius: 3px;
        background: var(--secondary-background-color, #12151A); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); font-size: var(--bh-fs-xs); color: var(--primary-text-color, #CBD5E1); cursor: pointer;
        user-select: none;
      }
      .m-leg-item.off { opacity: 0.42; }
      .m-leg-sw { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
      .m-tel-svgbox { position: relative; width: 100%; flex: 1; min-height: 220px; }
      .m-tel-svg { width: 100%; height: 100%; display: block; }
      .m-tel-tt {
        position: absolute; display: none; pointer-events: none; z-index: 5;
        background: var(--bh-tooltip-bg, rgba(17, 20, 25, 0.96));
        border: 1px solid var(--bh-border-strong, rgba(255,255,255,0.16));
        color: var(--bh-text, #EEF2F6);
        border-radius: 4px; padding: 6px 9px; font-size: var(--bh-fs-sm); min-width: 170px; max-width: min(280px, calc(100% - 12px));
        box-shadow: var(--bh-tooltip-shadow, 0 8px 20px rgba(0,0,0,0.6));
      }
      .m-tt-h { display: flex; justify-content: space-between; gap: 10px; font-weight: 700; color: var(--bh-text, #E2E7EE); margin-bottom: 4px; border-bottom: 1px solid var(--bh-border, rgba(255,255,255,0.08)); padding-bottom: 3px; }
      .m-tt-r { display: flex; justify-content: space-between; gap: 12px; color: var(--bh-text, #BFC7D1); line-height: 1.45; }
      .sl-wrap, .prj-wrap {
        width: 100%; height: 100%; overflow-y: auto; padding: 12px 14px; box-sizing: border-box;
        display: flex; flex-direction: column; gap: 10px; align-self: stretch;
      }
      .sl-sec {
        background: transparent; border: none; border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); border-radius: 0; padding: 4px 2px 10px;
      }
      .sl-sec-hdr {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        font-size: var(--bh-fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
        color: var(--secondary-text-color, #9AA3B0); margin-bottom: 7px; padding-bottom: 4px; border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.05));
      }
      .sl-pill {
        font-size: var(--bh-fs-xs); padding: 1px 6px; border-radius: 3px; background: var(--input-fill-color, rgba(255,255,255,0.06)); color: var(--primary-text-color, #CBD5E1);
      }
      .sl-pill.warn { background: rgba(245,158,11,0.16); color: var(--bh-warn-fg); border: 1px solid rgba(245,158,11,0.35); }
      .sl-pill.ok { background: rgba(0,174,66,0.16); color: var(--bh-accent-fg, #36E875); border: 1px solid rgba(0,174,66,0.4); }
      .sl-fil-list { display: flex; flex-direction: column; gap: 6px; margin-bottom: 8px; }
      .sl-fil {
        display: flex; align-items: center; gap: 9px; padding: 6px 8px;
        background: var(--secondary-background-color, #151921); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.06)); border-radius: 3px;
      }
      .sl-fil-dot {
        width: 12px; height: 12px; border-radius: 2px; border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.35)); flex-shrink: 0;
      }
      .sl-grid {
        display: grid; grid-template-columns: repeat(auto-fill, minmax(135px, 1fr)); gap: 6px;
      }
      .sl-kv {
        background: transparent; border: none; border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.05)); border-radius: 0; padding: 4px 2px;
      }
      .sl-k { font-size: var(--bh-fs-xs); color: var(--secondary-text-color, #8B939F); }
      .sl-v { font-size: var(--bh-fs-sm); font-weight: 600; color: var(--primary-text-color, #EEF2F6); margin-top: 2px; word-break: break-word; }
      .prj-drop {
        border: 1.5px dashed rgba(255,255,255,0.22); border-radius: 4px; background: var(--primary-background-color, #10141A);
        padding: 18px 14px; text-align: center; cursor: pointer; transition: border-color 0.12s, background 0.12s;
      }
      .prj-drop.drag { border-color: var(--bh-accent-fg); background: rgba(0,174,66,0.12); }
      .prj-item {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
        background: var(--secondary-background-color, #11151C); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); border-radius: 3px; padding: 8px 10px;
      }
      .m-info { padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; height: 100%; min-height: 0; overflow-y: auto; box-sizing: border-box; }
      .spec-grid {
        display: grid; grid-template-columns: 1fr 1fr; gap: 6px 14px;
      }
      .spec {
        background: transparent; border: none; border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.07)); border-radius: 0; padding: 5px 2px;
      }
      .spec-lbl { font-size: var(--bh-fs-xs); text-transform: uppercase; letter-spacing: 0.04em; color: var(--secondary-text-color, #8B939F); }
      .spec-val { font-size: var(--bh-fs-md); font-weight: 600; color: var(--primary-text-color, #EEF2F6); margin-top: 2px; }
      .m-foot {
        flex-shrink: 0; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
        padding: 10px 16px; background: var(--secondary-background-color, #111419); border-top: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08));
      }
      .btn {
        appearance: none; background: var(--input-fill-color, #1B1F26); color: var(--primary-text-color, #D8DFE8); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.14));
        display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 30px; line-height: 1; white-space: nowrap; box-sizing: border-box;
        border-radius: 3px; padding: 0 11px; font-size: var(--bh-fs-sm); font-weight: 600; cursor: pointer; text-decoration: none;
      }
      @media (hover: hover) { .btn:hover { border-color: var(--primary-text-color, rgba(255,255,255,0.28)); color: var(--primary-text-color, #FFF); } }
      .btn.accent { background: rgba(0,174,66,0.18); border-color: rgba(0,174,66,0.48); color: var(--bh-accent-fg, #36E875); }
      .btn.info { background: rgba(59,130,246,0.16); border-color: rgba(59,130,246,0.45); color: var(--bh-info-fg, #93C5FD); }
      .badge {
        padding: 2px 7px; font-size: var(--bh-fs-xs); font-weight: 700; border-radius: 3px; text-transform: uppercase;
        background: rgba(0,174,66,0.14); color: var(--bh-accent-fg, #2EE56D); border: 1px solid rgba(0,174,66,0.4);
      }
      #hdr-status-badge { display: inline-flex; align-items: center; box-sizing: border-box; height: 28px; padding: 0 9px; }
      .badge.failed { background: rgba(224,82,82,0.14); color: var(--bh-err-fg, #F87171); border-color: rgba(224,82,82,0.4); }
      .badge.cancelled { background: rgba(229,160,13,0.14); color: var(--bh-warn-fg, #FBBF24); border-color: rgba(229,160,13,0.4); }
      .m-hdr-actions { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }
      .m-nav-grp {
        display: inline-flex; align-items: center; gap: 2px;
        background: var(--bh-surface-1); border: 1px solid var(--bh-border-strong); border-radius: 4px; padding: 2px;
      }
      .m-nav-btn {
        appearance: none; background: transparent; border: none; color: var(--bh-text);
        width: 24px; height: 22px; border-radius: 3px; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center; padding: 0;
      }
      .m-nav-btn:disabled { opacity: 0.32; cursor: default; }
      @media (hover: hover) { .m-nav-btn:not(:disabled):hover { background: var(--bh-surface-2); } }
      .m-nav-pos {
        font-size: var(--bh-fs-xs); font-weight: 700; color: var(--bh-text-muted);
        padding: 0 5px; font-variant-numeric: tabular-nums; white-space: nowrap;
      }
      .m-edit-box {
        padding: 9px 10px; border: 1px solid var(--bh-border-strong); border-radius: 4px;
        background: var(--bh-surface-2); display: none; flex-direction: column; gap: 7px;
      }
      .m-edit-box.open { display: flex; }
      .m-edit-lbl { font-size: var(--bh-fs-xs); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--bh-text-muted); margin-bottom: 2px; }
      .m-edit-in, .m-edit-ta {
        width: 100%; box-sizing: border-box; background: var(--bh-surface-1); color: var(--bh-text);
        border: 1px solid var(--bh-border-strong); border-radius: 3px; padding: 5px 7px; font-size: var(--bh-fs-sm); font-family: inherit;
      }
      .m-edit-ta { resize: vertical; min-height: 46px; line-height: 1.35; }
      .st-pill {
        flex: 1; appearance: none; background: var(--bh-surface-1); color: var(--bh-text-muted);
        border: 1px solid var(--bh-border-strong); border-radius: 3px; padding: 4px 6px;
        font-size: var(--bh-fs-xs); font-weight: 700; cursor: pointer; font-family: inherit;
      }
      .st-pill.active[data-st="Success"] { background: rgba(0,174,66,0.16); border-color: rgba(0,174,66,0.5); color: var(--bh-accent-fg, #36E875); }
      .st-pill.active[data-st="Failed"] { background: rgba(224,82,82,0.16); border-color: rgba(224,82,82,0.5); color: var(--bh-err-fg, #F87171); }
      .st-pill.active[data-st="Cancelled"] { background: rgba(229,160,13,0.16); border-color: rgba(229,160,13,0.5); color: var(--bh-warn-fg, #FBBF24); }
      @media (max-width: 780px) {
        .backdrop {
          padding: 0;
          background: var(--app-header-background-color, var(--bh-surface-2));
          backdrop-filter: none;
        }
        .modal {
          width: 100%; max-width: 100%; height: 100%; max-height: 100%;
          border-radius: 0; border: none; box-shadow: none; box-sizing: border-box;
        }
        .m-hdr, .backdrop.light-theme .m-hdr {
          background: var(--app-header-background-color, var(--bh-surface-2));
          padding: calc(10px + env(safe-area-inset-top, 0px)) max(12px, env(safe-area-inset-right, 12px)) 10px max(12px, env(safe-area-inset-left, 12px));
          gap: 8px;
        }
        .m-title { font-size: var(--bh-fs-md); gap: 6px; }
        .m-nav-btn { width: 28px; height: 26px; }
        .m-foot, .backdrop.light-theme .m-foot {
          background: var(--app-header-background-color, var(--bh-surface-2));
          padding: 8px max(12px, env(safe-area-inset-right, 12px)) calc(10px + env(safe-area-inset-bottom, 0px)) max(12px, env(safe-area-inset-left, 12px));
          gap: 6px;
        }
        .m-body { display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: hidden; }
        .m-tab.m-tab-mob { display: inline-flex; }
        .m-media { flex: 1; min-height: 0; height: auto; max-height: none; border-right: none; border-bottom: none; padding: 10px 12px; }
        .m-stage { flex: 1; min-height: 0; height: auto; }
        .m-info { display: none; height: auto; }
        .m-body.show-mob-info .m-media { flex: 0 0 auto; height: auto; min-height: 0; padding: 8px 12px; border-bottom: 1px solid var(--bh-border); }
        .m-body.show-mob-info .m-stage { display: none; }
        .m-body.show-mob-info .m-info { display: flex; flex: 1; min-height: 0; height: auto; overflow-y: auto; -webkit-overflow-scrolling: touch; padding: 12px; }
        .m-tel-wrap { padding: 8px 10px; }
        .m-tabs { flex-wrap: nowrap; overflow-x: auto; -webkit-overflow-scrolling: touch; }
      }
      @media (pointer: coarse), (hover: none) {
        *, *::before, *::after {
          -webkit-user-select: none !important;
          user-select: none !important;
          -webkit-touch-callout: none !important;
          -webkit-tap-highlight-color: transparent !important;
        }
        input, textarea, pre, code {
          -webkit-user-select: text !important;
          user-select: text !important;
        }
        .m-tab, .m-subtab, .tag-tog { min-height: 30px; padding: 4px 9px; font-size: var(--bh-fs-xs); }
        .m-foot { padding: 8px 12px; gap: 6px; }
        .m-foot .btn { min-height: 28px; height: 28px; padding: 0 9px; font-size: var(--bh-fs-xs); }
        .m-close { min-width: 40px; min-height: 40px; }
      }
    </style>
    <div class="backdrop ${isLightTheme(hass) ? "light-theme" : ""}" id="bd">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="m-hdr">
          <div class="m-title">
            <span style="display:inline-flex;align-items:center;gap:3px;flex-shrink:0;">${swatches}</span>
            <span id="hdr-print-title" style="flex:1 1 auto;min-width:0;overflow:visible;white-space:normal;overflow-wrap:anywhere;">${p.isLive ? escHtml(p.name) : `#${escHtml(p.id)} · ${escHtml(p.name)}`}</span>
            ${p.isLive ? "" : `<span id="hdr-status-badge" class="badge ${p.status === "Failed" ? "failed" : p.status === "Cancelled" ? "cancelled" : ""}" style="flex-shrink:0;">${escHtml(p.status)}</span>`}
          </div>
          <div class="m-hdr-actions" style="gap:8px;">
            ${p.isLive && !isEnderPrint ? `
              <div class="m-seg" role="tablist" aria-label="Chamber view mode">
                <button type="button" class="m-seg-btn" role="tab" aria-selected="false" id="btn-live-to-cam" data-tip="Switch to live chamber camera">${mdiIcon("mdi:cctv", 14)}<span>Live Camera</span></button>
                <button type="button" class="m-seg-btn active" role="tab" aria-selected="true" disabled data-tip="Viewing live 3D model and layer G-code">${mdiIcon("mdi:cube-scan", 14)}<span>Live 3D</span></button>
              </div>
            ` : ""}
            ${hasNav ? `
              <div class="m-nav-grp">
                <button type="button" class="m-nav-btn" id="btn-prev-p" ${navIdx <= 0 ? "disabled" : ""} aria-label="Previous print" data-tip="Previous print (←)">${mdiIcon("mdi:chevron-left", 16)}</button>
                <span class="m-nav-pos">${navIdx + 1}/${navItems.length}</span>
                <button type="button" class="m-nav-btn" id="btn-next-p" ${navIdx >= navItems.length - 1 ? "disabled" : ""} aria-label="Next print" data-tip="Next print (→)">${mdiIcon("mdi:chevron-right", 16)}</button>
              </div>
            ` : ""}
            <button class="m-close" id="btn-x" data-tip="Close (Esc)">${mdiIcon("mdi:close", 16)}</button>
          </div>
        </div>
        <div class="m-body">
          <div class="m-media">
            <div class="m-tabs" id="m-tabs">
              ${tabs.map((t, i) => `<button class="m-tab ${i === 0 ? "active" : ""}" data-tab="${t.key}">${t.label}</button>`).join("")}<button class="m-tab m-tab-mob" data-tab="mobinfo">Info &amp; Tags</button>
            </div>
            <div class="m-stage" id="m-stage"></div>
          </div>
          <div class="m-info">
            ${p.isLive ? `
              <div class="spec" id="live-prog-strip" style="padding:7px 2px 9px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:var(--bh-fs-xs);margin-bottom:5px;">
                  <span id="live-stage-txt" style="font-weight:700;color:var(--bh-accent-fg,#36E875);text-transform:uppercase;letter-spacing:0.04em;">${escHtml(p.stage || p.status || "Printing")}</span>
                  <span id="live-layer-txt" style="font-weight:700;color:var(--bh-text);">${p.totLayer > 0 ? `L ${p.curLayer}/${p.totLayer}` : ""}${p.totLayer > 0 ? " · " : ""}${Math.round(Number(p.progress) || 0)}%</span>
                </div>
                <div style="height:5px;border-radius:3px;background:var(--bh-border,rgba(255,255,255,0.12));overflow:hidden;">
                  <div id="live-prog-fill" style="height:100%;width:${Math.min(100, Math.max(0, Math.round(Number(p.progress) || 0)))}%;background:${p.isPaused ? "var(--bh-warn-fg,#FBBF24)" : "var(--bh-accent-fg,#36E875)"};transition:width 0.35s ease;"></div>
                </div>
              </div>
            ` : ""}
            ${!p.isLive && p.id != null ? `
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="font-size:var(--bh-fs-xs);font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--bh-text-muted);">Print Record</span>
                <button type="button" class="btn" id="btn-edit-print" style="height:24px;padding:0 8px;font-size:var(--bh-fs-xs);">${mdiIcon("mdi:pencil-outline", 13)} Edit</button>
              </div>
              <div class="m-edit-box" id="edit-print-box">
                <div>
                  <div class="m-edit-lbl">Status</div>
                  <div style="display:flex;gap:4px;" id="edit-st-pills">
                    ${["Success", "Failed", "Cancelled"].map((st) => `<button type="button" class="st-pill ${p.status === st ? "active" : ""}" data-st="${st}">${st}</button>`).join("")}
                  </div>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
                  <div>
                    <div class="m-edit-lbl">Weight (g)</div>
                    <input type="number" step="0.1" min="0" class="m-edit-in" id="edit-weight" value="${Number(p.weight_g || 0)}" />
                  </div>
                  <div>
                    <div class="m-edit-lbl">Est. Cost ($)</div>
                    <input type="number" step="0.01" min="0" class="m-edit-in" id="edit-cost" value="${Number(p.cost || 0).toFixed(2)}" />
                  </div>
                </div>
                <div>
                  <div class="m-edit-lbl" style="display:flex;justify-content:space-between;align-items:center;">
                    <span>Filament / Physical Spool(s)</span>
                    <button type="button" class="btn" id="btn-edit-add-spool" style="height:20px;padding:0 6px;font-size:10px;display:none;">+ Add</button>
                  </div>
                  <div id="edit-spool-pickers" style="display:flex;flex-direction:column;gap:4px;"></div>
                  <input type="text" class="m-edit-in" id="edit-spool-id" placeholder="e.g. 24 or 19, 24" value="${escHtml(p.spool_id || "")}" style="margin-top:4px;" />
                  <div style="font-size:10px;color:var(--bh-text-muted);margin-top:2px;">Changing spools or weight updates Spoolman inventory, cost &amp; analytics (with confirmation before saving).</div>
                </div>
                <div style="display:flex;flex-direction:column;gap:6px;">
                  <div>
                    <div class="m-edit-lbl">Build Plate</div>
                    <button type="button" class="btn" id="edit-plate-sel" style="width:100%;max-width:100%;box-sizing:border-box;height:auto;min-height:28px;padding:4px 8px;justify-content:space-between;gap:6px;text-align:left;">
                      <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1;overflow:hidden;"><span id="edit-plate-ic" style="flex-shrink:0;"></span><span id="edit-plate-lbl" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(p.bed || "— Select build plate —")}</span></span>
                      <span style="opacity:0.6;font-size:10px;flex-shrink:0;">▼</span>
                    </button>
                  </div>
                  <div>
                    <div class="m-edit-lbl">${isEnderPrint ? "Installed Nozzle" : "Left Nozzle"}</div>
                    <button type="button" class="btn" id="edit-lnoz-sel" style="width:100%;max-width:100%;box-sizing:border-box;height:auto;min-height:28px;padding:4px 8px;justify-content:space-between;gap:6px;text-align:left;">
                      <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1;overflow:hidden;"><span id="edit-lnoz-ic" style="flex-shrink:0;"></span><span id="edit-lnoz-lbl" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(p.left_nozzle || "— None —")}</span></span>
                      <span style="opacity:0.6;font-size:10px;flex-shrink:0;">▼</span>
                    </button>
                  </div>
                  ${isEnderPrint ? "" : `
                    <div>
                      <div class="m-edit-lbl">Right Nozzle</div>
                      <button type="button" class="btn" id="edit-rnoz-sel" style="width:100%;max-width:100%;box-sizing:border-box;height:auto;min-height:28px;padding:4px 8px;justify-content:space-between;gap:6px;text-align:left;">
                        <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1;overflow:hidden;"><span id="edit-rnoz-ic" style="flex-shrink:0;"></span><span id="edit-rnoz-lbl" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(p.right_nozzle || "— None —")}</span></span>
                        <span style="opacity:0.6;font-size:10px;flex-shrink:0;">▼</span>
                      </button>
                    </div>
                  `}
                  <label style="display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--bh-text-muted);cursor:pointer;user-select:none;margin-top:2px;">
                    <input type="checkbox" id="edit-also-install" style="margin:0;accent-color:#00AE42;" />
                    <span>Also set as currently installed on printer</span>
                  </label>
                </div>
                <div>
                  <div class="m-edit-lbl">Notes</div>
                  <textarea class="m-edit-ta" id="edit-notes" placeholder="Failure reason, filament behavior, settings note…">${escHtml(p.notes || "")}</textarea>
                </div>
                <div id="edit-discard-box" style="display:none;padding:8px 9px;border-radius:4px;border:1px solid rgba(248,113,113,0.45);background:rgba(224,82,82,0.10);font-size:11px;line-height:1.4;color:var(--bh-text);">
                  <div style="font-weight:700;color:var(--bh-err-fg,#F87171);margin-bottom:5px;">Discard unsaved edits?</div>
                  <div style="display:flex;justify-content:flex-end;gap:5px;">
                    <button type="button" class="btn" id="btn-discard-keep" style="height:25px;padding:0 9px;font-size:var(--bh-fs-xs);">Keep editing</button>
                    <button type="button" class="btn" id="btn-discard-yes" style="height:25px;padding:0 9px;font-size:var(--bh-fs-xs);color:var(--bh-err-fg,#F87171);border-color:rgba(248,113,113,0.5);">Discard</button>
                  </div>
                </div>
                <div id="edit-confirm-box" style="display:none;padding:8px 9px;border-radius:4px;border:1px solid rgba(251,191,36,0.45);background:rgba(251,191,36,0.10);font-size:11px;line-height:1.4;color:var(--bh-text);">
                  <div style="font-weight:700;color:#FBBF24;margin-bottom:4px;">Confirm Spoolman &amp; Record Changes</div>
                  <div id="edit-confirm-body" style="display:flex;flex-direction:column;gap:3px;"></div>
                  <div style="display:flex;justify-content:flex-end;flex-wrap:wrap;gap:5px;margin-top:7px;">
                    <button type="button" class="btn" id="btn-edit-confirm-cancel" style="height:25px;padding:0 8px;font-size:var(--bh-fs-xs);">Back</button>
                    <button type="button" class="btn" id="btn-edit-confirm-record" style="height:25px;padding:0 9px;font-size:var(--bh-fs-xs);">Record Only</button>
                    <button type="button" class="btn accent" id="btn-edit-confirm-yes" style="height:25px;padding:0 10px;font-size:var(--bh-fs-xs);">Confirm &amp; Save</button>
                  </div>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                  <span id="edit-save-msg" style="font-size:var(--bh-fs-xs);color:var(--bh-text-muted);"></span>
                  <div style="display:flex;gap:5px;">
                    <button type="button" class="btn" id="btn-edit-cancel" style="height:26px;padding:0 8px;font-size:var(--bh-fs-xs);">Cancel</button>
                    <button type="button" class="btn accent" id="btn-edit-save" style="height:26px;padding:0 10px;font-size:var(--bh-fs-xs);">Save</button>
                  </div>
                </div>
              </div>
            ` : ""}
            <div class="spec-grid">
              <div class="spec"><div class="spec-lbl">Started</div><div class="spec-val" id="spec-started-val">${fmtClock(p.start_ms, true)}</div></div>
              <div class="spec"><div class="spec-lbl" id="spec-eta-lbl">${p.isLive ? "ETA" : "Finished"}</div><div class="spec-val" id="spec-eta-val">${(p.isLive ? p.eta_ms : p.end_ms) ? fmtClock(p.isLive ? p.eta_ms : p.end_ms, true) : "—"}</div></div>
              <div class="spec"><div class="spec-lbl">Duration</div><div class="spec-val" id="spec-dur-val">${escHtml(p.duration)}</div></div>
              <div class="spec"><div class="spec-lbl" id="spec-weight-lbl">${p.isLive ? "Filament (Est.)" : "Filament Used"}</div><div class="spec-val" id="spec-weight-val">${p.weight_g} g</div></div>
              <div class="spec"><div class="spec-lbl" id="spec-cost-lbl">${p.isLive ? "Cost (Est.)" : "Est. Cost"}</div><div class="spec-val" id="spec-cost-val" ${p.isLive ? `data-tip="Estimated from live print progress × total slicer weight × Spoolman $/g"` : ""}>${p.isLive && !Number(p.cost) ? "—" : `$${Number(p.cost || 0).toFixed(2)}`}</div></div>
              <div class="spec"><div class="spec-lbl">Build Plate</div><div class="spec-val" id="spec-bed-val">${escHtml(p.bed || "—")}</div></div>
            </div>
            ${_buildCalibrationHtml()}
            <div class="spec">
              <div class="spec-lbl">Filament(s) <span style="text-transform:none;letter-spacing:0;font-weight:600;opacity:0.7;">· S spool / F filament</span></div>
              <div class="spec-val" id="spec-filaments-val" style="display:flex;flex-direction:column;gap:4px;margin-top:4px;">
                ${(() => {
                  const pairs = filamentPairs(p);
                  if (!pairs.length) return "<span>—</span>";
                  const spoolsArr = Array.isArray(p.spools) ? p.spools : [];
                  const multiSpool = pairs.length > 1;
                  return pairs.map((f, idx) => {
                    const sw = (pc.cols && pc.cols[idx]) || pc.bg || "#3B82F6";
                    const spObj = spoolsArr[idx];
                    const slotBit = spObj?.slot ? formatSlotShort(spObj.slot) : "";
                    const gramBit = multiSpool && Number(f.grams || spObj?.grams) > 0
                      ? `${Number(f.grams || spObj?.grams).toFixed(1)}g`
                      : "";
                    const metaBits = [slotBit, gramBit].filter(Boolean).join(" · ");
                    return `<div style="display:flex;align-items:center;gap:7px;line-height:1.3;">
                      <span style="width:10px;height:10px;border-radius:2px;flex-shrink:0;background:${sw};border:1px solid rgba(128,128,128,0.5);"></span>
                      <span>${escHtml(f.name)}${filamentIdTagHtml(f, true)}${metaBits ? ` <span style="font-size:var(--bh-fs-xs);font-weight:500;color:var(--bh-text-muted);">(${escHtml(metaBits)})</span>` : ""}</span>
                    </div>`;
                  }).join("");
                })()}
              </div>
            </div>
            <div class="spec">
              <div class="spec-lbl">Extruder / Nozzle Breakdown</div>
              <div class="spec-val" id="spec-noz-val">${nozStr}</div>
            </div>
            ${(() => {
              const evs = Array.isArray(p.events) ? p.events : [];
              const refills = evs.filter((e) => e && e.type === "ams_auto_refill");
              const hmsEvs = evs.filter((e) => e && e.type === "hms_error");
              const blocks = [];
              if (refills.length) {
                blocks.push(`
                  <div class="spec" id="spec-refills">
                    <div class="spec-lbl" style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                      <span style="color:var(--bh-warn-fg,#FBBF24);">AMS Auto-Refill · ${refills.length}</span>
                      ${p.isLive ? "" : `<button type="button" class="btn btn-jump-ha-log" style="height:20px;padding:0 7px;font-size:10px;">Inspect HA Log</button>`}
                    </div>
                    <div class="spec-val" style="display:flex;flex-direction:column;gap:4px;margin-top:4px;">
                      ${refills.map((e) => {
                        const fromL = `${formatSlotLabel(e.from_slot)}${e.from_spool_id != null ? ` (#${e.from_spool_id})` : ""}`;
                        const toL = `${formatSlotLabel(e.to_slot)}${e.to_spool_id != null ? ` (#${e.to_spool_id})` : ""}`;
                        const atStr = e.at ? fmtClock(Date.parse(e.at), false) : "";
                        const posStr = [e.pct != null ? `${Math.round(Number(e.pct))}%` : "", e.layer ? `L${e.layer}` : ""].filter(Boolean).join(" · ");
                        return `<div style="font-size:var(--bh-fs-xs);line-height:1.35;">
                          <div style="font-weight:700;color:var(--bh-warn-fg,#FBBF24);">${escHtml(fromL)} → ${escHtml(toL)}</div>
                          <div style="color:var(--bh-text-muted);font-weight:500;">${[atStr, posStr, e.hms ? `HMS ${e.hms}` : ""].filter(Boolean).map(escHtml).join(" · ")}</div>
                        </div>`;
                      }).join("")}
                    </div>
                  </div>
                `);
              }
              if (hmsEvs.length) {
                blocks.push(`
                  <div class="spec" id="spec-hms-events">
                    <div class="spec-lbl" style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                      <span style="color:var(--bh-err-fg,#F87171);">HMS Alerts · ${hmsEvs.length}</span>
                      ${p.isLive ? "" : `<button type="button" class="btn btn-jump-ha-log" style="height:20px;padding:0 7px;font-size:10px;">Inspect HA Log</button>`}
                    </div>
                    <div class="spec-val" style="display:flex;flex-direction:column;gap:4px;margin-top:4px;">
                      ${hmsEvs.slice(0, 4).map((e) => {
                        const atStr = e.at ? fmtClock(Date.parse(e.at), false) : "";
                        const posStr = [e.pct != null ? `${Math.round(Number(e.pct))}%` : "", e.layer ? `L${e.layer}` : ""].filter(Boolean).join(" · ");
                        return `<div style="font-size:var(--bh-fs-xs);line-height:1.35;">
                          <div style="font-weight:600;color:var(--bh-err-fg,#F87171);">${escHtml(e.summary || `HMS ${e.hms}`)}</div>
                          <div style="color:var(--bh-text-muted);font-weight:500;">${[atStr, posStr].filter(Boolean).map(escHtml).join(" · ")}</div>
                        </div>`;
                      }).join("")}
                    </div>
                  </div>
                `);
              }
              return blocks.join("");
            })()}
            ${Array.isArray(p.pauses) && p.pauses.length ? `
              <div class="spec" id="spec-pauses">
                <div class="spec-lbl">Pauses · ${p.pauses.length} · ${Math.round(p.pauses.reduce((a, z) => a + (Number(z.s) || 0), 0) / 60)} min lost</div>
                <div class="spec-val" style="display:flex;flex-direction:column;gap:4px;margin-top:4px;">
                  ${p.pauses.map((z) => `
                    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:6px;font-size:var(--bh-fs-xs);">
                      <span style="min-width:0;overflow:visible;white-space:normal;overflow-wrap:anywhere;">
                        ${z.at ? escHtml(fmtClock(Date.parse(z.at), false)) : "—"}
                        · ${z.pct != null ? `${Math.round(Number(z.pct))}%` : (z.layer != null ? `L${escHtml(z.layer)}` : "—")}
                        · ${fmtDurMs((Number(z.s) || 0) * 1000) || "0m"}${z.end === "ended_paused" ? " · ended paused" : (z.end === "open" ? " · open" : "")}
                        ${z.hms ? ` · <span>${escHtml(z.hms)}</span>` : ""}
                      </span>
                      ${p.isLive ? "" : `<button type="button" class="btn pause-reason-btn" data-pause-id="${escHtml(z.id)}" style="height:22px;padding:0 7px;font-size:var(--bh-fs-xs);flex-shrink:0;">${escHtml(z.reason || "Set reason")}</button>`}
                    </div>
                  `).join("")}
                </div>
              </div>
            ` : ""}
            <div class="spec" id="spec-notes-wrap" style="${p.notes ? "" : "display:none;"}"><div class="spec-lbl">Notes</div><div class="spec-val" id="spec-notes-val" style="color:var(--bh-warn-fg);white-space:pre-wrap;">${escHtml(p.notes || "")}</div></div>
            ${(!p.isLive && p.id != null && /^\d+$/.test(String(p.id))) ? `
            <div class="m-tags-box" style="margin-top:4px;padding:8px 10px;border:1px solid var(--ha-card-border-color, rgba(255,255,255,0.10));border-radius:4px;background:var(--secondary-background-color, #111419);">
              <div style="font-size:var(--bh-fs-xs);font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--secondary-text-color,#9AA3B0);margin-bottom:6px;display:flex;justify-content:space-between;align-items:center;">
                <span>Tags</span>
                <span id="tag-save-status" style="font-weight:600;text-transform:none;letter-spacing:0;font-size:var(--bh-fs-xs);"></span>
              </div>
              <div id="tag-pills" style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px;"></div>
              <div style="display:flex;gap:5px;align-items:center;">
                <input id="tag-custom-in" type="text" placeholder="Add tag..." style="flex:1;min-width:0;height:28px;box-sizing:border-box;background:var(--bh-surface-1);color:var(--bh-text);border:1px solid var(--bh-border-strong);border-radius:3px;padding:0 7px;font-size:var(--bh-fs-sm);" />
                <button id="tag-add-btn" class="btn" style="height:28px;padding:0 9px;font-size:var(--bh-fs-sm);">+ Add</button>
              </div>
            </div>
            ` : ""}
          </div>
        </div>
        <div class="m-foot">
          <div style="display:flex;gap:7px;flex-wrap:wrap;align-items:center;">
            <button class="btn accent" id="btn-curve">Full Telemetry Explorer →</button>
            ${isSafeMakerWorldUrl(p.makerworld_url) ? `<a class="btn info" href="${escHtml(p.makerworld_url)}" target="_blank" rel="noopener">MakerWorld ↗</a>` : ""}
            ${!p.isLive ? `<button class="btn" id="btn-requeue">+ Re-Queue Print</button>` : ""}
          </div>
          <span id="rq-status" style="font-size:var(--bh-fs-sm);color:var(--bh-accent-fg);"></span>
        </div>
      </div>
    </div>
  `;

  const stage = sr.getElementById("m-stage");
  let telCache = null;
  let cache3d = null;
  let telGroup = "thermals";
  const telHidden = new Set();

  const renderPrintTelemetry = () => {
    if (!telCache) return;
    const { winStart, winEnd, seriesData } = telCache;
    const {
      hasAnyPts, html, W, padL, plotW, spanMs, printEndMs, leftBounds, rightBounds, groupList, isAms, xOf, yOf,
    } = buildModalTelemetryView({ hass, p, pc, isEnderPrint, telCache, telGroup, telHidden, stage });
    stage.innerHTML = html;

    stage.querySelectorAll(".m-subtab").forEach((b) => {
      b.addEventListener("click", () => { telGroup = b.dataset.tg; renderPrintTelemetry(); });
    });
    stage.querySelectorAll(".m-leg-item").forEach((item) => {
      item.addEventListener("click", () => {
        const eid = item.dataset.eid;
        if (telHidden.has(eid)) telHidden.delete(eid);
        else telHidden.add(eid);
        renderPrintTelemetry();
      });
    });

    const svg = stage.querySelector("#m-tel-svg");
    const xh = stage.querySelector("#m-xh");
    const tt = stage.querySelector("#m-tel-tt");
    if (svg && xh && tt) {
      const handleInspect = (clientX) => {
        const r = svg.getBoundingClientRect();
        if (!r.width) return;
        const x = ((clientX - r.left) / r.width) * W;
        const ratio = (x - padL) / Math.max(1, plotW);
        if (ratio < 0 || ratio > 1) {
          xh.setAttribute("visibility", "hidden");
          groupList.forEach((_, idx) => stage.querySelector(`#m-dot-${idx}`)?.setAttribute("visibility", "hidden"));
          tt.style.display = "none";
          return;
        }
        const ts = winStart + ratio * spanMs;
        const hx = xOf(ts);
        xh.setAttribute("x1", hx.toFixed(1));
        xh.setAttribute("x2", hx.toFixed(1));
        xh.setAttribute("visibility", "visible");

        const rows = [];
        groupList.forEach((s, idx) => {
          const dot = stage.querySelector(`#m-dot-${idx}`);
          if (telHidden.has(s.id)) { dot?.setAttribute("visibility", "hidden"); return; }
          const pt = sampleAt(seriesData[s.id], ts);
          if (!pt) { dot?.setAttribute("visibility", "hidden"); return; }
          const b = isAms && s.axis === "right" ? rightBounds : leftBounds;
          if (dot) {
            dot.setAttribute("cx", hx.toFixed(1));
            dot.setAttribute("cy", yOf(pt.v, b).toFixed(1));
            dot.setAttribute("visibility", "visible");
          }
          rows.push(`<div class="m-tt-r"><span><span class="m-leg-sw" style="background:${s.color};margin-right:5px;"></span>${escHtml(s.name)}</span><b>${pt.v.toFixed(1)}${escHtml(s.unit)}</b></div>`);
        });

        const rel = ts >= p.start_ms && ts <= printEndMs ? `T+${fmtDurMs(ts - p.start_ms)}` : (ts < p.start_ms ? "Preheat" : "Cooldown");
        tt.innerHTML = `<div class="m-tt-h"><span>${fmtClock(ts, false, true)}</span><span style="color:var(--bh-text-muted);">${rel}</span></div>${rows.join("")}`;
        tt.style.display = "block";
        const pxLeft = (hx / W) * r.width;
        const ttW = tt.offsetWidth || 185;
        tt.style.left = `${pxLeft > r.width * 0.55 ? Math.max(6, pxLeft - ttW - 10) : Math.min(Math.max(6, r.width - ttW - 6), pxLeft + 10)}px`;
        tt.style.top = "8px";
      };
      const hideInspect = () => {
        xh.setAttribute("visibility", "hidden");
        groupList.forEach((_, idx) => stage.querySelector(`#m-dot-${idx}`)?.setAttribute("visibility", "hidden"));
        tt.style.display = "none";
      };
      svg.addEventListener("mousemove", (ev) => handleInspect(ev.clientX));
      svg.addEventListener("mouseleave", hideInspect);
      attachChartTouchScrub(svg, {
        onMove: (clientX) => handleInspect(clientX),
        onEnd: hideInspect,
      });
    }
  };

  let activeLightbox = null;
  const closeLightbox = () => {
    if (activeLightbox) {
      activeLightbox.remove();
      activeLightbox = null;
      return true;
    }
    return false;
  };

  const mountZoomableImage = (container, src, alt, isLightbox = false) => {
    container.innerHTML = `
      <div class="iz-wrap" id="iz-wrap">
        <img src="${escHtml(src)}" alt="${escHtml(alt)}" draggable="false">
        <div class="iz-hud">
          <button type="button" class="iz-btn" data-iz="out" data-tip="Zoom out">−</button>
          <button type="button" class="iz-btn" data-iz="reset" data-tip="Reset zoom">100%</button>
          <button type="button" class="iz-btn" data-iz="in" data-tip="Zoom in">+</button>
          ${isLightbox ? "" : `<button type="button" class="iz-btn" data-iz="full" data-tip="Fullscreen lightbox">⤢</button>`}
        </div>
      </div>
    `;
    const wrap = container.querySelector(".iz-wrap");
    const img = wrap.querySelector("img");
    const resetBtn = wrap.querySelector('[data-iz="reset"]');
    let scale = 1, tx = 0, ty = 0;
    const pointers = new Map();
    let pinchStartDist = 0, pinchStartScale = 1;
    let dragStart = null, lastTap = 0;

    const clamp = () => {
      const rw = wrap.clientWidth || 1, rh = wrap.clientHeight || 1;
      if (scale <= 1.001) { scale = 1; tx = 0; ty = 0; return; }
      const maxX = (rw * (scale - 1)) / 2 + rw * 0.25;
      const maxY = (rh * (scale - 1)) / 2 + rh * 0.25;
      const minX = rw - rw * scale - rw * 0.25;
      const minY = rh - rh * scale - rh * 0.25;
      tx = Math.max(minX, Math.min(maxX, tx));
      ty = Math.max(minY, Math.min(maxY, ty));
    };
    const apply = () => {
      clamp();
      img.style.transform = scale === 1 ? "" : `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
      wrap.classList.toggle("zoomed", scale > 1.01);
      if (resetBtn) resetBtn.textContent = `${Math.round(scale * 100)}%`;
    };
    const zoomAt = (nextScale, clientX, clientY) => {
      const r = wrap.getBoundingClientRect();
      const clampedNext = Math.max(1, Math.min(6, nextScale));
      if (clampedNext <= 1.01) { scale = 1; tx = 0; ty = 0; apply(); return; }
      const cx = clientX - r.left, cy = clientY - r.top;
      const ratio = clampedNext / scale;
      tx = cx - (cx - tx) * ratio;
      ty = cy - (cy - ty) * ratio;
      scale = clampedNext;
      apply();
    };

    wrap.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      const dy = ev.deltaMode === 1 ? ev.deltaY * 16 : (ev.deltaMode === 2 ? ev.deltaY * 120 : ev.deltaY);
      const clamped = Math.max(-120, Math.min(120, dy));
      const factor = Math.exp(-clamped * 0.0028);
      zoomAt(scale * factor, ev.clientX, ev.clientY);
    }, { passive: false });

    wrap.addEventListener("dblclick", (ev) => {
      if (ev.target.closest(".iz-hud")) return;
      ev.preventDefault();
      zoomAt(scale > 1.15 ? 1 : 2.5, ev.clientX, ev.clientY);
    });

    wrap.addEventListener("pointerdown", (ev) => {
      if (ev.target.closest(".iz-hud")) return;
      wrap.setPointerCapture(ev.pointerId);
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pointers.size === 1) {
        const now = Date.now();
        if (ev.pointerType === "touch" && now - lastTap < 300) {
          zoomAt(scale > 1.15 ? 1 : 2.5, ev.clientX, ev.clientY);
          lastTap = 0;
          return;
        }
        lastTap = now;
        if (scale > 1.01) {
          dragStart = { x: ev.clientX, y: ev.clientY, tx, ty };
          wrap.classList.add("dragging");
        }
      } else if (pointers.size === 2) {
        dragStart = null;
        wrap.classList.remove("dragging");
        const pts = Array.from(pointers.values());
        pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        pinchStartScale = scale;
      }
    });

    wrap.addEventListener("pointermove", (ev) => {
      if (!pointers.has(ev.pointerId)) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pointers.size === 2 && pinchStartDist > 0) {
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        zoomAt(pinchStartScale * (dist / pinchStartDist), mid.x, mid.y);
      } else if (pointers.size === 1 && dragStart && scale > 1.01) {
        tx = dragStart.tx + (ev.clientX - dragStart.x);
        ty = dragStart.ty + (ev.clientY - dragStart.y);
        apply();
      }
    });

    const endPtr = (ev) => {
      pointers.delete(ev.pointerId);
      if (pointers.size < 2) pinchStartDist = 0;
      if (pointers.size === 0) { dragStart = null; wrap.classList.remove("dragging"); }
    };
    wrap.addEventListener("pointerup", endPtr);
    wrap.addEventListener("pointercancel", endPtr);

    wrap.querySelectorAll(".iz-btn").forEach((b) => {
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const act = b.dataset.iz;
        const r = wrap.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        if (act === "in") zoomAt(scale * 1.25, cx, cy);
        else if (act === "out") zoomAt(scale / 1.25, cx, cy);
        else if (act === "reset") zoomAt(1, cx, cy);
        else if (act === "full" && !isLightbox) {
          closeLightbox();
          const lb = document.createElement("div");
          lb.className = "iz-lightbox";
          const lbStage = document.createElement("div");
          lbStage.style.cssText = "width:100%;height:100%;position:relative;";
          const lbClose = document.createElement("button");
          lbClose.className = "iz-lb-close";
          lbClose.setAttribute("data-tip", "Close (Esc)");
          lbClose.innerHTML = mdiIcon("mdi:close", 18);
          lbClose.addEventListener("click", closeLightbox);
          lb.addEventListener("click", (e) => { if (e.target === lb) closeLightbox(); });
          lb.appendChild(lbStage);
          lb.appendChild(lbClose);
          sr.appendChild(lb);
          activeLightbox = lb;
          mountZoomableImage(lbStage, src, alt, true);
        }
      });
    });
  };

  let scrubbedLayerInfo = null;
  let refreshLiveSpecsFn = null;
  let tabSeq = 0;
  const showTab = async (key) => {
    if (key !== "model3d" && scrubbedLayerInfo) {
      scrubbedLayerInfo = null;
      refreshLiveSpecsFn?.();
    }
    const myTabSeq = ++tabSeq;
    const isStale = () => modalDisposed || myTabSeq !== tabSeq;
    stopModal3D();
    sr.querySelectorAll(".m-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === key));
    const mBody = sr.querySelector(".m-body");
    if (mBody) mBody.classList.toggle("show-mob-info", key === "mobinfo");
    if (key === "mobinfo") return;
    if (key === "snap") {
      mountZoomableImage(stage, p.snapshot_url, "Chamber Result");
    } else if (key === "cover") {
      mountZoomableImage(stage, p.cover_url, "Plate Preview");
    } else if (key === "slicer" || key === "raw") {
      let detailsErr = null;
      if (p.id && !p.isLive && !p._detailsLoaded && (p.slicer_settings === undefined || p.raw_telemetry === undefined || p.ha_event_log === undefined)) {
        stage.innerHTML = `<span style="color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm);">Loading print details…</span>`;
        try {
          const det = await loadPrintDetails(hass, p.id);
          p.slicer_settings = det.slicer_settings || "";
          p.raw_telemetry = det.raw_telemetry || "";
          p.ha_event_log = det.ha_event_log || "";
          if (Array.isArray(det.events) && det.events.length && (!Array.isArray(p.events) || !p.events.length)) {
            p.events = det.events;
          }
          p._detailsLoaded = true;
        } catch (err) {
          detailsErr = err;
          console.warn("[bambu-hub] Failed to load print details:", err);
        }
      }
      if (detailsErr) {
        if (isStale()) return;
        stage.innerHTML = `<div style="padding:18px;font-size:var(--bh-fs-sm);color:var(--bh-err-fg, #F87171);">Failed to load print details from Project Vault (${escHtml(detailsErr.message || String(detailsErr))}).</div>`;
        return;
      }
      if (isStale()) return;
      if (key === "slicer") {
        stage.innerHTML = renderSlicerSettingsHtml(p.slicer_settings || "");
        const copyBtn = stage.querySelector("#btn-copy-slicer");
        if (copyBtn) {
          copyBtn.addEventListener("click", async () => {
            const ok = await copyTextToClipboard(p.slicer_settings || "");
            if (ok) {
              copyBtn.innerHTML = `${mdiIcon("mdi:check", 13)} Copied`;
              showToast("Copied slicer settings", { type: "success" });
              setTimeout(() => { copyBtn.textContent = "Copy Raw"; }, 1800);
            } else {
              showToast("Copy failed on this browser", { type: "error" });
            }
          });
        }
      } else {
        const archive = parseHaEventArchive(p.ha_event_log);
        const evCnt = Array.isArray(archive?.events) ? archive.events.length : 0;
        let rawSub = (evCnt > 0 || (Array.isArray(p.events) && p.events.length > 0)) ? "timeline" : "snapshot";
        let evFilter = "all";
        let evQuery = "";

        const renderRawTab = (preserveFocus = false) => {
          const prevSel = preserveFocus ? stage.querySelector("#ha-ev-search")?.selectionStart : null;
          stage.innerHTML = `
            <div class="sl-wrap">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-bottom:6px;border-bottom:1px solid var(--bh-border);">
                <div class="m-subtabs">
                  <button type="button" class="m-subtab ${rawSub === "timeline" ? "active" : ""}" data-rawsub="timeline">HA Event Timeline${evCnt ? ` (${evCnt})` : ""}</button>
                  <button type="button" class="m-subtab ${rawSub === "snapshot" ? "active" : ""}" data-rawsub="snapshot">End-of-Print Snapshot</button>
                </div>
              </div>
              <div id="raw-sub-body" style="flex:1;min-height:0;">
                ${rawSub === "timeline"
                  ? buildHaEventLogView({ p, archive, filter: evFilter, query: evQuery })
                  : renderRawDetailsHtml(p)}
              </div>
            </div>
          `;
          stage.querySelectorAll("[data-rawsub]").forEach((b) => {
            b.addEventListener("click", () => {
              rawSub = b.dataset.rawsub;
              renderRawTab(false);
            });
          });
          if (rawSub === "timeline") {
            stage.querySelectorAll("[data-evf]").forEach((b) => {
              b.addEventListener("click", () => {
                evFilter = b.dataset.evf;
                renderRawTab(false);
              });
            });
            const qIn = stage.querySelector("#ha-ev-search");
            if (qIn) {
              if (preserveFocus) {
                qIn.focus();
                if (prevSel != null) qIn.setSelectionRange(prevSel, prevSel);
              }
              qIn.addEventListener("input", () => {
                evQuery = qIn.value;
                renderRawTab(true);
              });
            }
            const copyLogBtn = stage.querySelector("#btn-copy-ha-log");
            if (copyLogBtn) {
              copyLogBtn.addEventListener("click", async () => {
                const txt = typeof p.ha_event_log === "string" && p.ha_event_log
                  ? p.ha_event_log
                  : JSON.stringify(archive || {}, null, 2);
                const ok = await copyTextToClipboard(txt);
                if (ok) {
                  copyLogBtn.innerHTML = `${mdiIcon("mdi:check", 13)} Copied`;
                  showToast("Copied HA event JSON", { type: "success" });
                  setTimeout(() => { copyLogBtn.textContent = "Copy JSON"; }, 1800);
                } else {
                  showToast("Copy failed on this browser", { type: "error" });
                }
              });
            }
          } else {
            const copyRawBtn = stage.querySelector("#btn-copy-raw");
            if (copyRawBtn) {
              copyRawBtn.addEventListener("click", async () => {
                const rawText = p.raw_telemetry || p.slicer_settings || "";
                const ok = await copyTextToClipboard(rawText);
                if (ok) {
                  copyRawBtn.innerHTML = `${mdiIcon("mdi:check", 13)} Copied`;
                  showToast("Copied raw telemetry JSON", { type: "success" });
                  setTimeout(() => { copyRawBtn.textContent = "Copy Raw JSON"; }, 1800);
                } else {
                  showToast("Copy failed on this browser", { type: "error" });
                }
              });
            }
          }
        };
        renderRawTab(false);
      }
    } else if (key === "projects") {
      let masterSortMode = "newest";
      let selectedMasterLink = "";
      let fetchedFreshProjects = false;
      const syncModel3dTab = () => {
        if (p.isLive || !projFiles.length) return;
        const tabBar = sr.querySelector("#m-tabs");
        if (!tabBar || tabBar.querySelector('.m-tab[data-tab="model3d"]')) return;
        const btn = document.createElement("button");
        btn.className = "m-tab";
        btn.dataset.tab = "model3d";
        btn.textContent = "3D Model";
        btn.addEventListener("click", () => showTab("model3d"));
        const anchor = tabBar.querySelector('.m-tab[data-tab="cover"]') || tabBar.querySelector('.m-tab[data-tab="snap"]');
        if (anchor && anchor.nextSibling) tabBar.insertBefore(btn, anchor.nextSibling);
        else tabBar.insertBefore(btn, tabBar.firstChild);
      };
      const renderProjectsTab = (statusMsg = "", statusErr = false) => {
        const tabBtn = sr.querySelector('.m-tab[data-tab="projects"]');
        if (tabBtn) tabBtn.textContent = projFiles.length ? `Project (.3mf) · ${projFiles.length}` : "Project (.3mf)";
        syncModel3dTab();
        const masters = Array.isArray(getTimelineCache().data?.master_files) ? getTimelineCache().data.master_files : [];
        const attachedNames = new Set(projFiles.map((x) => x.name));
        const linkable = masters.filter((m) => !attachedNames.has(m.name));
        const listHtml = projFiles.length ? projFiles.map((f, idx) => {
          const isArch = f.source === "archive";
          const badgeCls = f.editable ? "ok" : (isArch ? "" : "warn");
          const badgeLbl = f.editable ? (f.link_type === "auto" ? "AUTO-LINKED MASTER" : "LINKED MASTER") : (isArch ? "AUTO .GCODE.3MF" : "MASTER SLICED");
          return `
            <div class="prj-item">
              <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <b style="font-size:var(--bh-fs-sm);color:var(--primary-text-color, #EEF2F6);word-break:break-all;">${escHtml(f.name)}</b>
                  <span class="sl-pill ${badgeCls}">${badgeLbl}</span>
                </div>
                <div style="font-size:var(--bh-fs-xs);color:var(--secondary-text-color, #8B939F);margin-top:3px;">
                  ${fmtBytes(f.size_bytes)} · ${f.plate_count || 1} plate${(f.plate_count || 1) > 1 ? "s" : ""}${(f.objects && f.objects.length) ? ` · Objects: ${escHtml(f.objects.join(", "))}` : ""}
                </div>
              </div>
              <div style="display:flex;gap:6px;">
                <button class="btn accent" data-dl="${idx}" style="padding:4px 9px;font-size:var(--bh-fs-sm);">↓ Download</button>
                ${!isArch ? `<button class="btn" data-del="${idx}" style="padding:4px 8px;font-size:var(--bh-fs-sm);color:var(--bh-err-fg);" data-tip="Unlink shortcut from this print (keeps Master file)">Unlink</button>` : ""}
              </div>
            </div>
          `;
        }).join("") : `<div style="color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm);text-align:center;padding:8px 0;">No Bambu Studio project files linked to Print #${escHtml(p.id)} yet.</div>`;

        stage.innerHTML = `
          <div class="prj-wrap">
            <div class="prj-drop" id="prj-drop">
              <div style="font-size:var(--bh-fs-md);font-weight:700;color:var(--primary-text-color, #EEF2F6);">Drop editable Bambu Studio .3mf project here</div>
              <div style="font-size:var(--bh-fs-sm);color:var(--secondary-text-color, #8B939F);margin-top:3px;">Saves once in Master Projects Library &amp; shortcuts to Print #${escHtml(p.id)}</div>
              <input type="file" id="prj-file" accept=".3mf" multiple style="display:none;">
            </div>
            ${linkable.length ? `
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                <button type="button" class="btn" id="btn-master-pick" style="flex:1;min-width:180px;justify-content:space-between;gap:8px;overflow:hidden;white-space:normal;overflow-wrap:anywhere;">
                  <span id="lbl-master-pick" style="overflow:visible;white-space:normal;overflow-wrap:anywhere;">${selectedMasterLink ? escHtml(selectedMasterLink) : "Link an existing Master Project…"}</span>
                  <span style="opacity:0.65;font-size:var(--bh-fs-xs);flex-shrink:0;">▼</span>
                </button>
                <button type="button" class="btn" id="btn-master-sort" style="padding:0 9px;font-size:var(--bh-fs-sm);">Sort: ${masterSortMode === "newest" ? "Newest" : masterSortMode === "size" ? "Size" : "A–Z"}</button>
                <button type="button" class="btn info" id="btn-master-link" style="padding:0 12px;font-size:var(--bh-fs-sm);">Link</button>
              </div>
            ` : ""}
            ${statusMsg ? `<div style="font-size:var(--bh-fs-sm);font-weight:600;color:${statusErr ? "#F87171" : "#36E875"};text-align:center;">${escHtml(statusMsg)}</div>` : ""}
            ${listHtml}
          </div>
        `;

        const drop = stage.querySelector("#prj-drop");
        const inp = stage.querySelector("#prj-file");
        const handleFiles = async (fileList) => {
          const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith(".3mf"));
          if (!files.length) { renderProjectsTab("Please select a .3mf file.", true); return; }
          for (const f of files) {
            renderProjectsTab(`Uploading ${f.name} (${fmtBytes(f.size)})…`, false);
            try {
              const res = await uploadProjectFile(hass, p.id, f);
              projFiles = res.items || [];
              p.project_files = projFiles;
              cache3d = null;
              renderProjectsTab(`Attached ${f.name}`, false);
            } catch (err) {
              renderProjectsTab(`Upload error: ${err?.message || err}`, true);
              return;
            }
          }
        };
        drop?.addEventListener("click", () => inp?.click());
        inp?.addEventListener("change", () => handleFiles(inp.files));
        drop?.addEventListener("dragover", (ev) => { ev.preventDefault(); drop.classList.add("drag"); });
        drop?.addEventListener("dragleave", () => drop.classList.remove("drag"));
        drop?.addEventListener("drop", (ev) => {
          ev.preventDefault();
          drop.classList.remove("drag");
          handleFiles(ev.dataTransfer?.files);
        });
        stage.querySelectorAll("[data-dl]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const item = projFiles[parseInt(btn.dataset.dl, 10)];
            if (!item) return;
            btn.textContent = "Downloading…";
            try { await downloadProjectFile(hass, item); }
            catch (err) { renderProjectsTab(`Download error: ${err?.message || err}`, true); return; }
            btn.textContent = "↓ Download";
          });
        });
        stage.querySelector("#btn-master-sort")?.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const order = ["newest", "az", "size"];
          masterSortMode = order[(order.indexOf(masterSortMode) + 1) % order.length];
          renderProjectsTab(statusMsg, statusErr);
        });
        stage.querySelector("#btn-master-pick")?.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const sorted = [...linkable].sort((a, b) => {
            if (masterSortMode === "size") return (Number(b.size_bytes) || 0) - (Number(a.size_bytes) || 0);
            if (masterSortMode === "az") return String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base" });
            return (Number(b.mtime) || 0) - (Number(a.mtime) || 0);
          });
          const opts = sorted.map((m) => {
            const dt = m.mtime ? new Date(m.mtime * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
            return { value: m.name, label: `${m.name} (${fmtBytes(m.size_bytes)}${dt ? ` · ${dt}` : ""})` };
          });
          openCustomSelectMenu(ev.currentTarget, opts, selectedMasterLink, (val) => {
            selectedMasterLink = val;
            const lbl = stage.querySelector("#lbl-master-pick");
            if (lbl) lbl.textContent = val;
          });
        });
        stage.querySelector("#btn-master-link")?.addEventListener("click", async () => {
          const mname = selectedMasterLink;
          if (!mname) { renderProjectsTab("Select a Master Project first.", true); return; }
          try {
            const res = await linkMasterFile(hass, p.id, mname);
            projFiles = res.items || [];
            p.project_files = projFiles;
            selectedMasterLink = "";
            cache3d = null;
            renderProjectsTab(`Linked shortcut to ${mname}`, false);
          } catch (err) {
            renderProjectsTab(`Link error: ${err?.message || err}`, true);
          }
        });
        stage.querySelectorAll("[data-del]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const item = projFiles[parseInt(btn.dataset.del, 10)];
            if (!item) return;
            try {
              const res = await deleteProjectFile(hass, p.id, item.name);
              projFiles = res.items || [];
              p.project_files = projFiles;
              renderProjectsTab(`Unlinked ${item.name}`, false);
              if (item.source === "master") {
                showToast(`Unlinked ${item.name} from #${p.id}`, {
                  type: "info",
                  undoLabel: "Undo",
                  onUndo: async () => {
                    const r2 = await linkMasterFile(hass, p.id, item.name);
                    projFiles = r2.items || [];
                    p.project_files = projFiles;
                    renderProjectsTab(`Restored link to ${item.name}`, false);
                  },
                });
              }
            } catch (err) {
              renderProjectsTab(`Delete error: ${err?.message || err}`, true);
            }
          });
        });
      };
      renderProjectsTab();
      if (!projFiles.length && p.id && !fetchedFreshProjects) {
        fetchedFreshProjects = true;
        vaultFetch(hass, "/api/projects").then((r) => r.ok ? r.json() : null).then((idx) => {
          if (isStale()) return;
          const fresh = idx?.projects?.[String(p.id)];
          if (Array.isArray(fresh) && fresh.length) {
            projFiles = fresh;
            p.project_files = fresh;
            renderProjectsTab();
          }
        }).catch(() => {});
      }
    } else if (key === "model3d") {
      stage.innerHTML = `<span style="color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm);">Loading WebGL 3D &amp; G-Code viewer…</span>`;
      try {
        const tok = await ensureHaToken(hass);
        if (isStale()) return;
        const _selfUrl = new URL(import.meta.url);
        const _isDevBundle = _selfUrl.pathname.includes("/bambu-hub-dev/");
        const _distMatch = _selfUrl.pathname.match(/\/bambu-hub-(?:dist|dev)\/(v\d+)\//);
        const _vTag = _distMatch ? _distMatch[1] : "v90";
        const _viewerUrl = _isDevBundle
            ? new URL(`../bambu-3d-viewer.js?${_vTag}`, _selfUrl).href
            : new URL(`bambu-3d-viewer.js?${_vTag}`, _selfUrl.pathname.includes("/bambu-hub-dist/") ? new URL("../../../", _selfUrl) : new URL("../../", _selfUrl)).href;
          const mod = await import(_viewerUrl);
        if (isStale()) return;
        if (_active3dCleanup) { try { _active3dCleanup(); } catch (_) {} _active3dCleanup = null; }
        const cleanup3d = mod.mountBambu3DViewer(stage, {
          vaultBase: getVaultBase(),
          token: tok,
          printId: p.id,
          isLive: !!p.isLive,
          taskHint: p.name || "",
          gcodeHint: p.gcode_file || "",
          defaultColorHex: pc.cols[0] || "#00AE42",
          filamentColors: pc.cols || [],
          light: Boolean(hass?.themes?.darkMode === false),
          currentLayer: p.isLive ? (Number(p.curLayer) || 0) : 0,
          openSelectMenu: openCustomSelectMenu,
          onLayerChange: p.isLive ? (info) => {
            scrubbedLayerInfo = info && !info.isLiveLayer ? info : null;
            refreshLiveSpecsFn?.();
          } : null,
        });
        if (isStale()) {
          try { cleanup3d?.(); } catch (_) {}
          return;
        }
        _active3dCleanup = cleanup3d;
      } catch (err) {
        if (isStale()) return;
        stage.innerHTML = `<span style="color:var(--bh-err-fg);font-size:var(--bh-fs-sm);">3D WebGL viewer failed to load: ${escHtml(err?.message || err)}</span>`;
      }
    } else if (key === "livegcode") {
      let viewLayer = Math.max(1, p.curLayer || 1);
      const loadLayerGcode = async (lyr) => {
        stage.innerHTML = `<span style="color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm);">Loading G-code for Layer ${lyr}…</span>`;
        try {
          let tok = await ensureHaToken(hass);
          if (isStale()) return;
          const url = `${getVaultBase()}/api/live-gcode?task=${encodeURIComponent(p.name || "")}&gcode=${encodeURIComponent(p.gcode_file || "")}&layer=${lyr}`;
          let res = await fetch(url, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
          if (res.status === 401 && typeof hass?.auth?.refreshAccessToken === "function") {
            await hass.auth.refreshAccessToken();
            tok = getHaToken(hass);
            res = await fetch(url, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
          }
          const dg = await res.json().catch(() => ({}));
          if (isStale()) return;
          if (!res.ok || dg.error) throw new Error(dg.error || `HTTP ${res.status}`);
          const liveNow = extractLivePrint(hass, prefix);
          const liveCur = liveNow?.curLayer || p.curLayer || lyr;
          stage.innerHTML = `
            <div class="sl-wrap">
              <div class="sl-sec">
                <div class="sl-sec-hdr" style="flex-wrap:wrap;gap:6px;">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span class="sl-pill ok">LAYER ${dg.layer} / ${dg.total_layers}</span>
                    ${dg.z_height ? `<span class="sl-pill">Z ${escHtml(dg.z_height)} mm</span>` : ""}
                    <span class="sl-pill">${dg.total_layer_lines} cmds${dg.truncated ? " (showing first 280)" : ""}</span>
                  </div>
                  <div style="display:flex;align-items:center;gap:4px;">
                    <button class="btn" id="gc-prev" style="padding:2px 8px;font-size:var(--bh-fs-sm);">−1</button>
                    <button class="btn accent" id="gc-sync" style="padding:2px 8px;font-size:var(--bh-fs-sm);">Sync Live (L${liveCur})</button>
                    <button class="btn" id="gc-next" style="padding:2px 8px;font-size:var(--bh-fs-sm);">+1</button>
                  </div>
                </div>
                <pre style="margin:0;padding:10px;background:var(--secondary-background-color, #0E1013);border:1px solid var(--ha-card-border-color, rgba(255,255,255,0.08));border-radius:3px;font-size:var(--bh-fs-sm);line-height:1.45;overflow:auto;max-height:460px;color:var(--primary-text-color, #D8DFE8);">${escHtml((dg.lines || []).join("\n"))}</pre>
              </div>
            </div>
          `;
          stage.querySelector("#gc-prev")?.addEventListener("click", () => { if (viewLayer > 1) { viewLayer -= 1; loadLayerGcode(viewLayer); } });
          stage.querySelector("#gc-next")?.addEventListener("click", () => { if (viewLayer < (dg.total_layers || 9999)) { viewLayer += 1; loadLayerGcode(viewLayer); } });
          stage.querySelector("#gc-sync")?.addEventListener("click", () => {
            const ln = extractLivePrint(hass, prefix);
            viewLayer = Math.max(1, ln?.curLayer || p.curLayer || 1);
            loadLayerGcode(viewLayer);
          });
        } catch (err) {
          if (isStale()) return;
          stage.innerHTML = `<span style="color:var(--bh-err-fg);font-size:var(--bh-fs-sm);">Live G-code unavailable: ${escHtml(err?.message || err)}</span>`;
        }
      };
      loadLayerGcode(viewLayer);
    } else if (key === "telemetry") {
      if (!telCache) {
        stage.innerHTML = `<span style="color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm);">Loading print telemetry history…</span>`;
        const sMs = p.start_ms;
        const eMs = p.isLive ? Date.now() : (p.end_ms || sMs + 3600000);
        const span = Math.max(60000, eMs - sMs);
        const padMs = Math.min(240000, Math.max(60000, Math.round(span * 0.04)));
        const winStart = sMs - padMs;
        const winEnd = Math.min(Date.now(), eMs + padMs);
        const defs = isEnderPrint ? getEnderTelemetrySeriesDefs("ender_s1_plus") : getTelemetrySeriesDefs(prefix);
        const allEids = [...defs.thermals, ...defs.fans, ...defs.ams].map((s) => s.id);
        const res = await fetchTelemetryHistory(hass, prefix, winStart, winEnd, allEids, { maxBuckets: 360 });
        if (isStale()) return;
        let seriesData = res.seriesData || {};
        let resolutionLabel = res.resolutionLabel;
        const hasLivePts = Object.values(seriesData).some((arr) => Array.isArray(arr) && arr.length >= 2);
        if (!hasLivePts && p.id && !p.isLive) {
          try {
            if (!p._detailsLoaded && p.ha_event_log === undefined) {
              const det = await loadPrintDetails(hass, p.id);
              if (isStale()) return;
              p.slicer_settings = det.slicer_settings || "";
              p.raw_telemetry = det.raw_telemetry || "";
              p.ha_event_log = det.ha_event_log || "";
              if (Array.isArray(det.events) && det.events.length && (!Array.isArray(p.events) || !p.events.length)) {
                p.events = det.events;
              }
              p._detailsLoaded = true;
            }
            const archSeries = archivedSeriesToTelemetry(parseHaEventArchive(p.ha_event_log), prefix);
            if (archSeries) {
              seriesData = archSeries;
              resolutionLabel = "Archived HA Snapshot";
            }
          } catch (_) {}
        }
        telCache = { winStart, winEnd, defs, seriesData, resolutionLabel };
      }
      if (isStale()) return;
      renderPrintTelemetry();
    } else if (key === "tl") {
      stage.innerHTML = `<span style="color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm);">Resolving timelapse stream…</span>`;
      try {
        const res = await hass.callWS({
          type: "media_source/resolve_media",
          media_content_id: `media-source://media_source/timelapses/${p.timelapse_file}`,
        });
        if (isStale()) return;
        if (res?.url) {
          stage.innerHTML = `<video controls autoplay loop muted playsinline src="${escHtml(res.url)}"></video>`;
        } else {
          stage.innerHTML = `<span style="color:var(--bh-err-fg);font-size:var(--bh-fs-sm);">Could not resolve timelapse URL.</span>`;
        }
      } catch (err) {
        if (isStale()) return;
        stage.innerHTML = `<span style="color:var(--bh-err-fg);font-size:var(--bh-fs-sm);">Timelapse error: ${escHtml(err?.message || err)}</span>`;
      }
    }
  };

  const narrowLayout = typeof window !== "undefined" && window.innerWidth <= 780;
  let activeTabKey = (opts?.openEdit && narrowLayout)
    ? "mobinfo"
    : (initialTab && tabs.some((t) => t.key === initialTab) ? initialTab : (initialTab === "mobinfo" ? "mobinfo" : tabs[0].key));
  const selectTab = (k) => {
    activeTabKey = k;
    showTab(k);
  };
  sr.querySelectorAll(".m-tab").forEach((b) => b.addEventListener("click", () => selectTab(b.dataset.tab)));
  sr.querySelectorAll(".btn-jump-ha-log").forEach((b) => b.addEventListener("click", () => selectTab("raw")));
  selectTab(activeTabKey);

  let isEditDirtyFn = () => false;
  let requestCloseFn = () => {
    window.removeEventListener("keydown", onKey);
    window._bambuModalEscHandler = null;
    closePrintModal();
  };
  let requestActionIfClean = (_fn) => _fn();
  let isEditingOpen = () => Boolean(sr.getElementById("edit-print-box")?.classList.contains("open"));

  const stepPrint = (delta) => {
    if (!hasNav || isEditingOpen()) return;
    const nextIdx = navIdx + delta;
    if (nextIdx < 0 || nextIdx >= navItems.length) return;
    const target = navItems[nextIdx];
    if (!target) return;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("print")) {
        url.searchParams.set("print", String(target.id));
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      }
    } catch (_) {}
    openPrintModal(hass, prefix, target, activeTabKey, navItems, { pushHistory: false });
  };
  sr.getElementById("btn-prev-p")?.addEventListener("click", () => stepPrint(-1));
  sr.getElementById("btn-next-p")?.addEventListener("click", () => stepPrint(1));

  if (window._bambuModalEscHandler) {
    window.removeEventListener("keydown", window._bambuModalEscHandler);
  }
  const isTypingTarget = (ev) => {
    const path = typeof ev.composedPath === "function" ? ev.composedPath() : [ev.target];
    return path.some((el) => el && el.tagName && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable));
  };
  const onKey = (ev) => {
    if (hasNav && !activeLightbox && !isEditingOpen() && !ev.altKey && !ev.ctrlKey && !ev.metaKey && !isTypingTarget(ev)) {
      if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        stepPrint(-1);
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        stepPrint(1);
      }
    }
  };
  window._bambuModalEscHandler = onKey;
  window.addEventListener("keydown", onKey);

  // Inline Print Record Editor (11C.1)
  const editBox = sr.getElementById("edit-print-box");
  const editBtn = sr.getElementById("btn-edit-print");
  if (editBox && editBtn) {
    let draftStatus = p.status || "Success";
    let draftPlateId = p.plate_id != null ? String(p.plate_id) : "";
    let draftLeftNozId = p.left_nozzle_id != null ? String(p.left_nozzle_id) : "";
    let draftRightNozId = p.right_nozzle_id != null ? String(p.right_nozzle_id) : "";
    let hwInvCache = null;
    let pendingEdit = null;
    let editBase = null;
    const confirmBox = sr.getElementById("edit-confirm-box");
    const confirmBody = sr.getElementById("edit-confirm-body");
    const hideConfirm = () => {
      pendingEdit = null;
      if (confirmBox) confirmBox.style.display = "none";
    };
    const renderHwEditButtons = () => {
      const prKey = isEnderPrint ? "ender_s1_plus" : "x2d";
      const items = Array.isArray(hwInvCache?.items) ? hwInvCache.items : [];
      const findById = (id) => (id ? items.find((x) => String(x.id) === String(id)) : null);
      const pl = findById(draftPlateId);
      const ln = findById(draftLeftNozId);
      const rn = findById(draftRightNozId);
      const pLbl = sr.getElementById("edit-plate-lbl");
      const pIc = sr.getElementById("edit-plate-ic");
      const plName = pl ? pl.name : (draftPlateId === "" && editBase && editBase.plate_id !== "" ? "— None —" : (p.bed || "— Select build plate —"));
      if (pLbl) pLbl.textContent = plName;
      if (pIc) pIc.innerHTML = buildPlateIconSvg(pl?.visual_style || p.plate_style || "", { size: 16, name: plName, printerId: prKey, accentColor: pl?.accent_color || p.plate_color || "" });
      const lLbl = sr.getElementById("edit-lnoz-lbl");
      const lIc = sr.getElementById("edit-lnoz-ic");
      const lName = ln ? ln.name : (draftLeftNozId === "" && editBase && editBase.left_nozzle_id !== "" ? "— None —" : (p.left_nozzle || "— None —"));
      if (lLbl) lLbl.textContent = lName;
      if (lIc) lIc.innerHTML = nozzleIconSvg(ln?.visual_style || "", { size: 14, name: lName, printerId: prKey });
      const rLbl = sr.getElementById("edit-rnoz-lbl");
      const rIc = sr.getElementById("edit-rnoz-ic");
      if (rLbl) {
        const rName = rn ? rn.name : (draftRightNozId === "" && editBase && editBase.right_nozzle_id !== "" ? "— None —" : (p.right_nozzle || "— None —"));
        rLbl.textContent = rName;
        if (rIc) rIc.innerHTML = nozzleIconSvg(rn?.visual_style || "", { size: 14, name: rName, printerId: prKey });
      }
    };
    const ensureHwInv = async () => {
      if (hwInvCache !== null) return;
      try {
        const data = await loadHardwareInventory(hass, false);
        hwInvCache = data && !data.unsupported ? data : { items: [] };
      } catch (_) {
        hwInvCache = { items: [] };
      }
      renderHwEditButtons();
    };
    const syncEditFields = () => {
      draftStatus = p.status || "Success";
      draftPlateId = p.plate_id != null ? String(p.plate_id) : "";
      draftLeftNozId = p.left_nozzle_id != null ? String(p.left_nozzle_id) : "";
      draftRightNozId = p.right_nozzle_id != null ? String(p.right_nozzle_id) : "";
      editBox.querySelectorAll(".st-pill").forEach((b) => b.classList.toggle("active", b.dataset.st === draftStatus));
      const wIn = sr.getElementById("edit-weight");
      const cIn = sr.getElementById("edit-cost");
      const sIn = sr.getElementById("edit-spool-id");
      const nIn = sr.getElementById("edit-notes");
      const aiIn = sr.getElementById("edit-also-install");
      const msg = sr.getElementById("edit-save-msg");
      if (wIn) wIn.value = String(Number(p.weight_g || 0));
      if (cIn) cIn.value = Number(p.cost || 0).toFixed(2);
      if (sIn) sIn.value = p.spool_id || "";
      if (nIn) nIn.value = p.notes || "";
      if (aiIn) aiIn.checked = false;
      if (msg) msg.textContent = "";
      editBase = {
        status: p.status || "Success",
        weight_g: Number(p.weight_g || 0),
        cost: Number(p.cost || 0),
        spool_id: String(p.spool_id || "").trim(),
        notes: String(p.notes || "").trim(),
        plate_id: draftPlateId,
        left_nozzle_id: draftLeftNozId,
        right_nozzle_id: draftRightNozId,
      };
      draftSpoolSlots = null;
      hideConfirm();
      renderSpoolPickers();
      renderHwEditButtons();
    };
    let spoolInvCache = null;
    let draftSpoolSlots = null;
    const parseSpoolIds = (raw) => String(raw || "").split(",").map((x) => x.trim()).filter(Boolean);
    const syncDraftSlotsFromInput = (sIn) => {
      const ids = parseSpoolIds(sIn.value);
      draftSpoolSlots = ids.length ? ids.slice() : [""];
    };
    const writeDraftSlots = (sIn) => {
      sIn.value = (draftSpoolSlots || []).map((x) => String(x || "").trim()).filter(Boolean).join(", ");
    };
    const renderSpoolPickers = () => {
      const wrap = sr.getElementById("edit-spool-pickers");
      const addBtn = sr.getElementById("btn-edit-add-spool");
      const sIn = sr.getElementById("edit-spool-id");
      if (!wrap || !sIn) return;
      if (!Array.isArray(spoolInvCache) || !spoolInvCache.length) {
        wrap.innerHTML = "";
        if (addBtn) addBtn.style.display = "none";
        sIn.style.display = "";
        return;
      }
      if (addBtn) addBtn.style.display = "";
      sIn.style.display = "none";
      if (!Array.isArray(draftSpoolSlots)) syncDraftSlotsFromInput(sIn);
      const list = draftSpoolSlots.length ? draftSpoolSlots : [""];
      const fmtSpoolLbl = (sp) => {
        const rem = sp.remaining_g != null ? ` · ${Math.round(Number(sp.remaining_g))}g` : "";
        const mat = sp.material ? ` (${sp.material}${rem})` : (rem ? ` (${rem.slice(3)})` : "");
        return `#${sp.id} · ${sp.label || sp.filament_name || "Spool"}${mat}${sp.archived ? " [archived]" : ""}`;
      };
      wrap.innerHTML = list.map((curId, idx) => {
        const match = spoolInvCache.find((sp) => String(sp.id) === String(curId));
        const lbl = match ? fmtSpoolLbl(match) : (curId ? `Spool #${curId}` : "— Select spool —");
        const sw = match?.color ? `<span style="width:9px;height:9px;border-radius:2px;flex-shrink:0;background:${escHtml(match.color)};border:1px solid rgba(128,128,128,0.5);"></span>` : "";
        return `<div style="display:flex;gap:4px;align-items:center;">
          <button type="button" class="btn edit-spool-sel" data-idx="${idx}" data-val="${escHtml(curId)}" style="flex:1;min-width:0;height:auto;min-height:28px;padding:4px 8px;justify-content:space-between;gap:6px;text-align:left;white-space:normal;overflow-wrap:anywhere;">
            <span style="display:flex;align-items:center;gap:6px;min-width:0;white-space:normal;overflow-wrap:anywhere;">${sw}<span>${escHtml(lbl)}</span></span>
            <span style="opacity:0.6;font-size:10px;flex-shrink:0;">▼</span>
          </button>
          ${list.length > 1 ? `<button type="button" class="btn edit-spool-rm" data-idx="${idx}" style="height:28px;width:28px;padding:0;flex-shrink:0;" aria-label="Remove spool">×</button>` : ""}
        </div>`;
      }).join("");
      wrap.querySelectorAll(".edit-spool-sel").forEach((btn) => btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const idx = Number(btn.dataset.idx);
        const curVal = btn.dataset.val || "";
        const items = [{ value: "", label: "— None —" }].concat(
          spoolInvCache.map((sp) => ({ value: String(sp.id), label: fmtSpoolLbl(sp) }))
        );
        openCustomSelectMenu(btn, items, curVal, (val) => {
          if (!Array.isArray(draftSpoolSlots)) syncDraftSlotsFromInput(sIn);
          while (draftSpoolSlots.length <= idx) draftSpoolSlots.push("");
          draftSpoolSlots[idx] = val;
          writeDraftSlots(sIn);
          hideConfirm();
          renderSpoolPickers();
        }, { minWidth: 220, light: isLightTheme(hass) });
      }));
      wrap.querySelectorAll(".edit-spool-rm").forEach((el) => el.addEventListener("click", () => {
        if (!Array.isArray(draftSpoolSlots)) syncDraftSlotsFromInput(sIn);
        draftSpoolSlots.splice(Number(el.dataset.idx), 1);
        if (!draftSpoolSlots.length) draftSpoolSlots = [""];
        writeDraftSlots(sIn);
        hideConfirm();
        renderSpoolPickers();
      }));
    };
    sr.getElementById("btn-edit-add-spool")?.addEventListener("click", () => {
      const sIn = sr.getElementById("edit-spool-id");
      if (!sIn) return;
      if (!Array.isArray(draftSpoolSlots)) syncDraftSlotsFromInput(sIn);
      draftSpoolSlots.push("");
      writeDraftSlots(sIn);
      hideConfirm();
      renderSpoolPickers();
    });
    const ensureSpoolInv = async () => {
      if (spoolInvCache !== null) return;
      try {
        const inv = await loadSpoolmanInventory(hass);
        spoolInvCache = Array.isArray(inv?.spools) ? inv.spools : [];
      } catch (_) {
        spoolInvCache = [];
      }
      renderSpoolPickers();
    };
    const editBtnHtml = `${mdiIcon("mdi:pencil-outline", 13)} Edit`;
    const discardBox = sr.getElementById("edit-discard-box");
    let pendingDiscardAction = null;
    const hideDiscard = () => {
      pendingDiscardAction = null;
      if (discardBox) discardBox.style.display = "none";
    };
    const showDiscard = (onDiscard) => {
      pendingDiscardAction = onDiscard;
      if (discardBox) {
        discardBox.style.display = "block";
        discardBox.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
        sr.getElementById("btn-discard-keep")?.focus?.();
      }
    };
    sr.getElementById("btn-discard-keep")?.addEventListener("click", hideDiscard);
    sr.getElementById("btn-discard-yes")?.addEventListener("click", () => {
      const fn = pendingDiscardAction;
      hideDiscard();
      if (typeof fn === "function") fn();
    });
    isEditDirtyFn = () => {
      if (!editBox.classList.contains("open") || !editBase) return false;
      const wVal = parseFloat(sr.getElementById("edit-weight")?.value ?? "0");
      const cVal = parseFloat(sr.getElementById("edit-cost")?.value ?? "0");
      const sVal = (sr.getElementById("edit-spool-id")?.value || "").trim();
      const nVal = (sr.getElementById("edit-notes")?.value || "").trim();
      const oldSids = parseSpoolIds(editBase.spool_id).join(", ");
      const newSids = parseSpoolIds(sVal).join(", ");
      return draftStatus !== editBase.status
        || nVal !== editBase.notes
        || newSids !== oldSids
        || draftPlateId !== editBase.plate_id
        || draftLeftNozId !== editBase.left_nozzle_id
        || draftRightNozId !== editBase.right_nozzle_id
        || (Number.isFinite(wVal) && Math.abs(wVal - editBase.weight_g) > 0.05)
        || (Number.isFinite(cVal) && Math.abs(cVal - editBase.cost) >= 0.01);
    };
    requestActionIfClean = (fn) => {
      if (isEditDirtyFn()) {
        showDiscard(fn);
        return false;
      }
      fn();
      return true;
    };
    requestCloseFn = () => requestActionIfClean(() => {
      window.removeEventListener("keydown", onKey);
      window._bambuModalEscHandler = null;
      closePrintModal();
    });
    editBtn.addEventListener("click", () => {
      const opening = !editBox.classList.contains("open");
      if (opening) {
        hideDiscard();
        syncEditFields();
        ensureSpoolInv();
        ensureHwInv();
        editBox.classList.add("open");
        editBtn.innerHTML = "Close";
        return;
      }
      requestActionIfClean(() => {
        hideConfirm();
        hideDiscard();
        editBox.classList.remove("open");
        editBtn.innerHTML = editBtnHtml;
      });
    });
    if (opts?.openEdit && !editBox.classList.contains("open")) {
      syncEditFields();
      ensureSpoolInv();
      ensureHwInv();
      editBox.classList.add("open");
      editBtn.innerHTML = "Close";
      requestAnimationFrame(() => {
        editBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
        const wIn = sr.getElementById("edit-weight");
        if (wIn) {
          wIn.focus();
          wIn.select?.();
        }
      });
    }
    ["edit-weight", "edit-cost", "edit-spool-id", "edit-notes"].forEach((id) => {
      const el = sr.getElementById(id);
      if (el) {
        el.addEventListener("input", hideConfirm);
        el.addEventListener("change", hideConfirm);
      }
    });
    const _openHwPicker = (btn, kind, curVal, onPick) => {
      const prKey = isEnderPrint ? "ender_s1_plus" : "x2d";
      const all = (hwInvCache?.items || []).filter((it) => it.kind === kind && it.printer_id === prKey);
      if (!all.length) {
        showToast("Hardware inventory not loaded yet", { type: "info" });
        return;
      }
      const opts = [
        { value: "", label: "— None —" },
        ...all.map((it) => ({
          value: String(it.id),
          label: `${it.name}${it.status === "retired" ? " [retired]" : ""}`,
          sublabel: [it.brand, it.spec].filter(Boolean).join(" · "),
          iconHtml: kind === "plate"
            ? buildPlateIconSvg(it.visual_style, { size: 18, name: it.name, printerId: prKey, accentColor: it.accent_color })
            : nozzleIconSvg(it.visual_style, { size: 15, name: it.name, printerId: prKey }),
        })),
      ];
      openCustomSelectMenu(btn, opts, curVal, (val) => {
        onPick(val);
        hideConfirm();
        renderHwEditButtons();
      }, { minWidth: 220, light: isLightTheme(hass) });
    };
    sr.getElementById("edit-plate-sel")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      _openHwPicker(ev.currentTarget, "plate", draftPlateId, (val) => { draftPlateId = val; });
    });
    sr.getElementById("edit-lnoz-sel")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      _openHwPicker(ev.currentTarget, "nozzle", draftLeftNozId, (val) => { draftLeftNozId = val; });
    });
    sr.getElementById("edit-rnoz-sel")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      _openHwPicker(ev.currentTarget, "nozzle", draftRightNozId, (val) => { draftRightNozId = val; });
    });
    sr.getElementById("btn-edit-cancel")?.addEventListener("click", () => {
      requestActionIfClean(() => {
        hideConfirm();
        hideDiscard();
        editBox.classList.remove("open");
        editBtn.innerHTML = editBtnHtml;
      });
    });
    editBox.querySelectorAll(".st-pill").forEach((b) => {
      b.addEventListener("click", () => {
        draftStatus = b.dataset.st;
        hideConfirm();
        editBox.querySelectorAll(".st-pill").forEach((x) => x.classList.toggle("active", x.dataset.st === draftStatus));
      });
    });
    sr.getElementById("btn-edit-confirm-cancel")?.addEventListener("click", hideConfirm);

    const _renderDryRunPreview = (preview) => {
      const lines = [];
      for (const w of preview.warnings || []) {
        lines.push(`<div style="color:#FBBF24;">${mdiIcon("mdi:alert-outline", 12)} ${escHtml(w)}</div>`);
      }
      if (preview.had_no_spool) {
        lines.push(`<div style="opacity:0.9;">This print had no spool recorded. Use <b>Record Only</b> if Spoolman already deducted it.</div>`);
      }
      for (const d of preview.deltas || []) {
        const dv = Number(d.delta_g || 0);
        const lbl = `#${d.spool_id} · ${d.label || "Spool"}`;
        const remTxt = (d.remaining_before_g != null && d.remaining_after_g != null)
          ? ` (${Number(d.remaining_before_g).toFixed(0)}g → ${Number(d.remaining_after_g).toFixed(0)}g)`
          : "";
        if (dv < 0) {
          lines.push(`<div>• <b style="color:#36E875;">Refund +${Math.abs(dv).toFixed(1)}g</b> to ${escHtml(lbl)}${escHtml(remTxt)}</div>`);
        } else {
          lines.push(`<div>• <b style="color:#F87171;">Deduct −${dv.toFixed(1)}g</b> from ${escHtml(lbl)}${escHtml(remTxt)}</div>`);
        }
      }
      const oldCost = Number(preview.old_cost || 0);
      const finalCost = Number(preview.final_cost || 0);
      if (Math.abs(finalCost - oldCost) >= 0.01) {
        lines.push(`<div>• <b>Est. Cost:</b> $${oldCost.toFixed(2)} → $${finalCost.toFixed(2)}</div>`);
      }
      lines.push(`<div style="opacity:0.85;">• Updates filament name, color, material, <i>Last Print</i>, and analytics records.</div>`);
      return lines.join("");
    };

    const _commitEdit = async (reconcileSpoolman, snap) => {
      const saveBtn = sr.getElementById("btn-edit-save");
      const yesBtn = sr.getElementById("btn-edit-confirm-yes");
      const recBtn = sr.getElementById("btn-edit-confirm-record");
      const msg = sr.getElementById("edit-save-msg");
      const payload = { ...snap.fields, reconcile_spoolman: Boolean(reconcileSpoolman) };
      if (reconcileSpoolman && snap.recalc_cost) payload.recalc_cost = true;
      if ("weight_g" in payload) payload.expected_weight_g = snap.expected_weight_g;
      if ("spool_id" in payload) payload.expected_spool_id = snap.expected_spool_id;
      if (saveBtn) saveBtn.disabled = true;
      if (yesBtn) yesBtn.disabled = true;
      if (recBtn) recBtn.disabled = true;
      if (msg) { msg.style.color = "var(--bh-text-muted)"; msg.textContent = reconcileSpoolman ? "Updating Spoolman & record…" : "Saving…"; }
      try {
        const upd = await updatePrintRecord(hass, p.id, payload);
        hideConfirm();
        Object.assign(p, upd);
        const hdrBadge = sr.getElementById("hdr-status-badge");
        if (hdrBadge) {
          hdrBadge.textContent = p.status;
          hdrBadge.className = `badge ${p.status === "Failed" ? "failed" : p.status === "Cancelled" ? "cancelled" : ""}`;
        }
        const wSpec = sr.getElementById("spec-weight-val");
        if (wSpec) wSpec.textContent = `${p.weight_g} g`;
        const cSpec = sr.getElementById("spec-cost-val");
        if (cSpec) cSpec.textContent = `$${Number(p.cost || 0).toFixed(2)}`;
        const fSpec = sr.getElementById("spec-filaments-val");
        if (fSpec) {
          const pairs = filamentPairs(p);
          const curPc = getPrintColors(p);
          fSpec.innerHTML = pairs.length ? pairs.map((f, idx) => {
            const sw = (curPc.cols && curPc.cols[idx]) || curPc.bg || "#3B82F6";
            return `<div style="display:flex;align-items:center;gap:7px;line-height:1.3;">
              <span style="width:10px;height:10px;border-radius:2px;flex-shrink:0;background:${sw};border:1px solid rgba(128,128,128,0.5);"></span>
              <span>${escHtml(f.name)}${filamentIdTagHtml(f, true)}</span>
            </div>`;
          }).join("") : "<span>—</span>";
        }
        const nWrap = sr.getElementById("spec-notes-wrap");
        const nVal = sr.getElementById("spec-notes-val");
        if (nWrap && nVal) {
          nVal.textContent = p.notes || "";
          nWrap.style.display = p.notes ? "" : "none";
        }
        const bedSpec = sr.getElementById("spec-bed-val");
        if (bedSpec) {
          bedSpec.textContent = p.bed || "—";
        }
        const nozSpec = sr.getElementById("spec-noz-val");
        if (nozSpec) {
          nozSpec.innerHTML = isEnderPrint
            ? (p.left_nozzle ? `${escHtml(p.left_nozzle)}${p.weight_g ? ` (${escHtml(p.weight_g)}g)` : ""}` : "0.4mm")
            : ([
                p.left_nozzle ? `L: ${escHtml(p.left_nozzle)}${p.left_g ? ` (${escHtml(p.left_g)}g)` : ""}` : "",
                p.right_nozzle ? `R: ${escHtml(p.right_nozzle)}${p.right_g ? ` (${escHtml(p.right_g)}g)` : ""}` : "",
              ].filter(Boolean).join("<br>") || "—");
        }
        if (payload.also_install) {
          try { window.dispatchEvent(new CustomEvent("bambu-hardware-updated", { detail: { fromPrintId: p.id } })); } catch (_) {}
        }
        editBox.classList.remove("open");
        editBtn.innerHTML = editBtnHtml;
        showToast(`Updated Print #${p.id}`, { type: "success" });
      } catch (err) {
        if (msg) { msg.style.color = "var(--bh-err-fg)"; msg.textContent = err?.message || "Save failed"; }
      } finally {
        if (saveBtn) saveBtn.disabled = false;
        if (yesBtn) yesBtn.disabled = false;
        if (recBtn) recBtn.disabled = false;
      }
    };
    const _buildChangedSnapshot = () => {
      const base = editBase || {
        status: p.status || "Success",
        weight_g: Number(p.weight_g || 0),
        cost: Number(p.cost || 0),
        spool_id: String(p.spool_id || "").trim(),
        notes: String(p.notes || "").trim(),
      };
      const weightVal = parseFloat(sr.getElementById("edit-weight")?.value ?? "0");
      const costVal = parseFloat(sr.getElementById("edit-cost")?.value ?? "0");
      const spoolVal = (sr.getElementById("edit-spool-id")?.value || "").trim();
      const notesVal = (sr.getElementById("edit-notes")?.value || "").trim();
      if (!Number.isFinite(weightVal) || weightVal < 0) return { error: "Invalid weight" };
      if (!Number.isFinite(costVal) || costVal < 0) return { error: "Invalid cost" };
      const fields = {};
      if (draftStatus !== base.status) fields.status = draftStatus;
      if (notesVal !== base.notes) fields.notes = notesVal;
      const oldSids = parseSpoolIds(base.spool_id).join(", ");
      const newSids = parseSpoolIds(spoolVal).join(", ");
      const spoolChanged = newSids !== oldSids;
      const weightChanged = Math.abs(weightVal - base.weight_g) > 0.05;
      const costChanged = Math.abs(costVal - base.cost) >= 0.01;
      if (spoolChanged) fields.spool_id = spoolVal;
      if (weightChanged) fields.weight_g = weightVal;
      if (costChanged) fields.cost = costVal;
      if (draftPlateId !== base.plate_id) fields.plate_id = draftPlateId ? Number(draftPlateId) : null;
      if (draftLeftNozId !== base.left_nozzle_id) fields.left_nozzle_id = draftLeftNozId ? Number(draftLeftNozId) : null;
      if (!isEnderPrint && draftRightNozId !== base.right_nozzle_id) fields.right_nozzle_id = draftRightNozId ? Number(draftRightNozId) : null;
      if (sr.getElementById("edit-also-install")?.checked && (fields.plate_id !== undefined || fields.left_nozzle_id !== undefined || fields.right_nozzle_id !== undefined)) {
        fields.also_install = true;
      }
      return {
        fields,
        spoolChanged,
        weightChanged,
        recalc_cost: !costChanged,
        expected_weight_g: base.weight_g,
        expected_spool_id: base.spool_id,
      };
    };
    sr.getElementById("btn-edit-confirm-yes")?.addEventListener("click", () => {
      if (!pendingEdit) return;
      _commitEdit(true, pendingEdit);
    });
    sr.getElementById("btn-edit-confirm-record")?.addEventListener("click", () => {
      if (!pendingEdit) return;
      _commitEdit(false, pendingEdit);
    });
    sr.getElementById("btn-edit-save")?.addEventListener("click", async () => {
      const msg = sr.getElementById("edit-save-msg");
      const saveBtn = sr.getElementById("btn-edit-save");
      const snap = _buildChangedSnapshot();
      if (snap.error) {
        if (msg) { msg.style.color = "var(--bh-err-fg)"; msg.textContent = snap.error; }
        return;
      }
      if (!Object.keys(snap.fields).length) {
        editBox.classList.remove("open");
        editBtn.innerHTML = editBtnHtml;
        return;
      }
      if ((snap.spoolChanged || snap.weightChanged) && confirmBox && confirmBody) {
        if (saveBtn) saveBtn.disabled = true;
        if (msg) { msg.style.color = "var(--bh-text-muted)"; msg.textContent = "Calculating Spoolman preview…"; }
        try {
          const res = await vaultFetch(hass, `/api/print/${encodeURIComponent(p.id)}/preview`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...snap.fields,
              reconcile_spoolman: true,
              recalc_cost: snap.recalc_cost,
            }),
          });
          const data = await res.json().catch(() => null);
          if (res.status === 404 && !/print not found/i.test(String(data?.error || ""))) {
            // Safe --dev fallback against master Vault (which lacks /preview — never calls /update here).
            pendingEdit = snap;
            const hadNoSpool = !parseSpoolIds(editBase?.spool_id || p.spool_id || "").length;
            confirmBody.innerHTML =
              `<div style="opacity:0.9;">Exact Spoolman delta preview requires the merged Vault backend (running on <b>--dev</b>).</div>` +
              (hadNoSpool ? `<div style="opacity:0.9;">This print had no spool recorded — use <b>Record Only</b> if Spoolman already deducted it.</div>` : "") +
              `<div style="opacity:0.85;">• Choose <b>Record Only</b> to update Print Log metadata without touching Spoolman.</div>`;
            const recBtn = sr.getElementById("btn-edit-confirm-record");
            const yesBtn = sr.getElementById("btn-edit-confirm-yes");
            if (recBtn && yesBtn) {
              recBtn.classList.toggle("accent", hadNoSpool);
              yesBtn.classList.toggle("accent", !hadNoSpool);
            }
            confirmBox.style.display = "block";
            if (msg) msg.textContent = "";
            return;
          }
          if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
          pendingEdit = snap;
          confirmBody.innerHTML = _renderDryRunPreview(data);
          const recBtn = sr.getElementById("btn-edit-confirm-record");
          const yesBtn = sr.getElementById("btn-edit-confirm-yes");
          if (recBtn && yesBtn) {
            recBtn.classList.toggle("accent", Boolean(data.had_no_spool));
            yesBtn.classList.toggle("accent", !data.had_no_spool);
          }
          confirmBox.style.display = "block";
          if (msg) msg.textContent = "";
        } catch (err) {
          if (msg) { msg.style.color = "var(--bh-err-fg)"; msg.textContent = err?.message || "Preview failed"; }
        } finally {
          if (saveBtn) saveBtn.disabled = false;
        }
        return;
      }
      _commitEdit(false, snap);
    });
  }

  // 11E.4: editable pause reason via openCustomSelectMenu (AGENTS.md §6: no native dropdowns)
  const PAUSE_REASONS = [
    "Spool tangle / jam", "Filament runout", "AMS feed issue", "Spaghetti / detach",
    "Clog / under-extrusion", "Manual check", "Color / spool swap", "Other",
  ];
  sr.querySelectorAll(".pause-reason-btn[data-pause-id]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const pid = btn.dataset.pauseId;
      const cur = (p.pauses || []).find((z) => String(z.id) === String(pid))?.reason || "";
      const opts = [...PAUSE_REASONS.map((r) => ({ value: r, label: r })), { value: "", label: "Clear reason" }];
      openCustomSelectMenu(btn, opts, cur, async (val) => {
        const prev = btn.textContent;
        btn.disabled = true;
        btn.textContent = "Saving…";
        try {
          const res = await savePauseReason(hass, pid, val);
          for (const z of p.pauses || []) if (String(z.id) === String(pid)) z.reason = res.reason;
          btn.textContent = res.reason || "Set reason";
        } catch (err) {
          btn.textContent = prev;
          showToast(err?.message || "Could not save pause reason", { type: "warn" });
        } finally {
          btn.disabled = false;
        }
      }, { minWidth: 170, light: hass?.themes?.darkMode === false });
    });
  });

  const tagPillsEl = sr.getElementById("tag-pills");
  const tagStatusEl = sr.getElementById("tag-save-status");
  const tagInEl = sr.getElementById("tag-custom-in");
  const tagAddBtn = sr.getElementById("tag-add-btn");
  let currentTags = Array.isArray(p.tags) ? [...p.tags] : [];
  let tagSaveChain = Promise.resolve();
  const tagPresets = getTagPresets();
  const PRESETS = tagPresets.map((t) => t.name);
  const tagColor = (t) => getTagPalette(t, tagPresets, isLightTheme(hass));
  const mutateTag = (tagName, mode) => {
    const tg = String(tagName || "").trim();
    if (!tg) return;
    const prevSnapshot = [...currentTags];
    const apply = (arr) => {
      const has = arr.some((x) => x.toLowerCase() === tg.toLowerCase());
      if (mode === "add") return has ? arr : [...arr, tg];
      if (mode === "remove") return arr.filter((x) => x.toLowerCase() !== tg.toLowerCase());
      return has ? arr.filter((x) => x.toLowerCase() !== tg.toLowerCase()) : [...arr, tg];
    };
    currentTags = apply(currentTags);
    p.tags = [...currentTags];
    renderTagPills();
    if (tagStatusEl) { tagStatusEl.textContent = "Saving..."; tagStatusEl.style.color = "#9AA3B0"; }
    tagSaveChain = tagSaveChain.then(async () => {
      const desired = [...currentTags];
      try {
        const saved = await savePrintTags(hass, p.id, desired);
        // Only adopt server reply if no newer optimistic edit is queued behind us
        if (JSON.stringify(currentTags) === JSON.stringify(desired)) {
          currentTags = saved;
          p.tags = saved;
          renderTagPills();
        }
        if (tagStatusEl) { tagStatusEl.textContent = "Saved"; tagStatusEl.style.color = "#00C84D"; }
        window.dispatchEvent(new CustomEvent("bambu-tags-updated", { detail: { id: p.id, tags: currentTags } }));
      } catch (_e) {
        currentTags = prevSnapshot;
        p.tags = prevSnapshot;
        renderTagPills();
        if (tagStatusEl) { tagStatusEl.textContent = "Error"; tagStatusEl.style.color = "#E05252"; }
      }
    });
  };
  const renderTagPills = () => {
    if (!tagPillsEl) return;
    const allShown = [...PRESETS];
    for (const t of currentTags) {
      if (!allShown.some((x) => x.toLowerCase() === t.toLowerCase())) allShown.push(t);
    }
    tagPillsEl.innerHTML = allShown.map((t) => {
      const active = currentTags.some((x) => x.toLowerCase() === t.toLowerCase());
      const c = tagColor(t);
      const st = active
        ? `background:${c.bg};border:1px solid ${c.bd};color:${c.fg};`
        : `background:var(--input-fill-color,#191D24);border:1px solid var(--ha-card-border-color,rgba(255,255,255,0.12));color:var(--secondary-text-color,#9AA3B0);opacity:0.78;`;
      return `<button type="button" class="tag-tog" data-tag="${escHtml(t)}" style="appearance:none;border-radius:3px;padding:3px 8px;font-size:var(--bh-fs-sm);font-weight:700;cursor:pointer;${st}">${active ? `${mdiIcon("mdi:check", 13)} ` : "+ "}${escHtml(t)}</button>`;
    }).join("");
    tagPillsEl.querySelectorAll(".tag-tog").forEach((btn) => {
      btn.addEventListener("click", () => mutateTag(btn.dataset.tag, "toggle"));
    });
  };
  renderTagPills();
  const addCustomTag = () => {
    const val = (tagInEl?.value || "").trim();
    if (!val) return;
    mutateTag(val, "add");
    tagInEl.value = "";
  };
  tagAddBtn?.addEventListener("click", addCustomTag);
  tagInEl?.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); addCustomTag(); } });

  sr.getElementById("btn-x").addEventListener("click", () => requestCloseFn());

  sr.getElementById("btn-curve").addEventListener("click", () => {
    closePrintModal();
    const pPid = normalizePrinterId(p.printer_id);
    if (!matchesPrinterFilter(pPid, getPrinterFilter())) {
      setPrinterFilter(pPid);
    }
    try { window.localStorage.setItem("bambu_focus_print_id", String(p.id)); } catch (_) {}
    window.dispatchEvent(new CustomEvent("bambu-focus-print", { detail: { printId: p.id } }));
    const curPath = window.location.pathname;
    const baseDash = curPath.split("/").slice(0, -1).join("/") || "/3d-printing";
    if (!curPath.endsWith("/telemetry")) {
      window.history.pushState(null, "", `${baseDash}/telemetry`);
      window.dispatchEvent(new CustomEvent("location-changed"));
    }
  });

  const requeueBtn = sr.getElementById("btn-requeue");
  requeueBtn?.addEventListener("click", async () => {
    if (requeueBtn.disabled) return;
    requeueBtn.disabled = true;
    const stEl = sr.getElementById("rq-status");
    stEl.style.color = "";
    stEl.textContent = "Adding to queue…";
    try {
      if (p.id && !p.isLive && !p._detailsLoaded && p.has_slicer && !p.slicer_settings) {
        try {
          const det = await loadPrintDetails(hass, p.id);
          p.slicer_settings = det.slicer_settings || "";
          p.raw_telemetry = det.raw_telemetry || "";
          p._detailsLoaded = true;
        } catch (_) {}
      }
      const matMatch = String(p.slicer_settings || "").match(/Filament(?:\s+\d+)?:\s*([A-Za-z0-9+_-]+)/);
      const nozMatch = String(p.left_nozzle || p.right_nozzle || "").match(/(\d\.\d+)\s*mm/);
      const spoolMat = Array.isArray(p.spools) && p.spools[0]?.material ? String(p.spools[0].material).trim().toUpperCase() : "";
      const filMat = detectMaterial(p.filament || "");
      const reqMat = spoolMat || (filMat !== "Other" ? filMat : "") || (matMatch ? matMatch[1].toUpperCase() : "PLA");
      const rawSid = String(p.spool_id || "").trim();
      const singleSid = /^\d+$/.test(rawSid)
        ? Number(rawSid)
        : (Array.isArray(p.spools) && p.spools.length === 1 && p.spools[0]?.spool_id != null ? Number(p.spools[0].spool_id) : null);
      const rqEst = computeRequeueEstimate(p);
      await callQueueAction(hass, "add", {
        printer_id: normalizePrinterId(p.printer_id),
        name: p.name,
        priority: "Normal",
        material: reqMat,
        filament: p.filament || "",
        spool_id: Number.isFinite(singleSid) ? singleSid : null,
        color: pc.cols[0] || "#00AE42",
        nozzle: nozMatch ? `${nozMatch[1]}mm` : "0.4mm",
        est_grams: rqEst.est_grams,
        est_duration: rqEst.est_duration,
        cover_url: p.cover_url || "",
        source_print_id: p.id,
        notes: rqEst.notes,
      });
      stEl.textContent = "Added to Print Queue";
    } catch (err) {
      stEl.style.color = "#F87171";
      stEl.textContent = `Queue error: ${err?.message || err}`;
    } finally {
      requeueBtn.disabled = false;
    }
  });

  if (p.isLive) {
    let curHass = hass;
    let liveSpools = null;
    let liveHw = null;

    const matchActiveSpool = (slotKey) => {
      if (!Array.isArray(liveSpools) || !liveSpools.length || !slotKey) return null;
      const byTray = liveSpools.find((s) => s && !s.archived && String(s.tray_key || "").toLowerCase() === slotKey);
      if (byTray) return byTray;
      const locNeedle = slotKey.startsWith("tray_")
        ? `tray ${slotKey.split("_")[1]}`
        : (slotKey === "external_2" ? "external 2" : (slotKey === "external_1" ? "external 1" : ""));
      if (!locNeedle) return null;
      return liveSpools.find((s) => s && !s.archived && String(s.location || "").toLowerCase().includes(locNeedle)) || null;
    };

    const renderLiveSpecs = (liveNow) => {
      if (modalDisposed || !liveNow) return;
      const isScrub = Boolean(scrubbedLayerInfo && !scrubbedLayerInfo.isLiveLayer);
      const stageEl = sr.getElementById("live-stage-txt");
      const layerEl = sr.getElementById("live-layer-txt");
      const fillEl = sr.getElementById("live-prog-fill");
      const livePct = Math.min(100, Math.max(0, Math.round(Number(liveNow.progress) || 0)));
      const pct = isScrub ? Math.min(100, Math.max(0, Number(scrubbedLayerInfo.pct) || 0)) : livePct;
      const accent = isScrub ? "var(--bh-info-fg,#60A5FA)" : (liveNow.isPaused ? "var(--bh-warn-fg,#FBBF24)" : "var(--bh-accent-fg,#36E875)");
      const scrubTag = isScrub ? `at L${scrubbedLayerInfo.layer}` : "so far";

      if (stageEl) {
        if (isScrub) {
          stageEl.innerHTML = `PREVIEW · Z ${Number(scrubbedLayerInfo.zMm || 0).toFixed(1)}mm <button type="button" id="btn-scrub-reset" style="appearance:none;background:none;border:none;color:var(--bh-accent-fg,#36E875);font:inherit;font-size:10px;font-weight:700;cursor:pointer;padding:0 0 0 6px;text-decoration:underline;text-transform:none;" data-tip="Jump back to current live layer (L${scrubbedLayerInfo.liveLayer})">Back to L${scrubbedLayerInfo.liveLayer}</button>`;
          stageEl.style.color = accent;
          stageEl.querySelector("#btn-scrub-reset")?.addEventListener("click", () => {
            _active3dCleanup?.jumpToLive?.();
          });
        } else {
          stageEl.textContent = liveNow.isPaused ? "Paused" : (liveNow.stage || liveNow.status || "Printing");
          stageEl.style.color = accent;
        }
      }
      if (layerEl) {
        layerEl.textContent = isScrub
          ? `L ${scrubbedLayerInfo.layer}/${scrubbedLayerInfo.totalLayers} · ${pct}%`
          : `${liveNow.totLayer > 0 ? `L ${liveNow.curLayer}/${liveNow.totLayer} · ` : ""}${pct}%`;
      }
      if (fillEl) {
        fillEl.style.width = `${pct}%`;
        fillEl.style.background = accent;
      }

      const startEl = sr.getElementById("spec-started-val");
      const etaValEl = sr.getElementById("spec-eta-val");
      const etaLblEl = sr.getElementById("spec-eta-lbl");
      const durValEl = sr.getElementById("spec-dur-val");
      const wValEl = sr.getElementById("spec-weight-val");
      const frac = Math.min(1, Math.max(0, pct / 100));
      const totalDurMs = (Number(liveNow.start_ms) > 0 && Number(liveNow.eta_ms) > Number(liveNow.start_ms))
        ? (Number(liveNow.eta_ms) - Number(liveNow.start_ms))
        : 0;
      if (startEl && liveNow.start_ms) startEl.textContent = fmtClock(liveNow.start_ms, true);
      if (etaLblEl) etaLblEl.textContent = isScrub ? `Est. at L${scrubbedLayerInfo.layer}` : "ETA";
      if (etaValEl) {
        if (isScrub && totalDurMs > 0 && liveNow.start_ms) {
          etaValEl.textContent = fmtClock(Number(liveNow.start_ms) + totalDurMs * frac, true);
          etaValEl.setAttribute("data-tip", `Estimated wall-clock time when reaching Layer ${scrubbedLayerInfo.layer} (${pct}%)`);
        } else if (liveNow.eta_ms) {
          etaValEl.textContent = fmtClock(liveNow.eta_ms, true);
          etaValEl.removeAttribute("data-tip");
        }
      }
      if (durValEl) {
        if (isScrub && totalDurMs > 0) {
          durValEl.innerHTML = `~${escHtml(fmtDurMs(totalDurMs * frac))} <span style="font-size:var(--bh-fs-xs);font-weight:500;color:var(--bh-text-muted);">${scrubTag}</span>`;
        } else if (liveNow.duration) {
          durValEl.textContent = liveNow.duration;
        }
      }

      const totalW = Number(liveNow.weight_g) || 0;
      const estUsedSoFar = totalW * frac;
      if (wValEl) {
        if (liveNow.isSysCalib || totalW <= 0) {
          wValEl.textContent = `${totalW} g`;
        } else {
          wValEl.innerHTML = `~${estUsedSoFar.toFixed(1)} g <span style="font-size:var(--bh-fs-xs);font-weight:500;color:var(--bh-text-muted);">${scrubTag}</span><div style="font-size:var(--bh-fs-xs);font-weight:500;color:var(--bh-text-muted);margin-top:2px;">Est. total: ${totalW.toFixed(1)} g</div>`;
          wValEl.setAttribute("data-tip", `Estimated ${estUsedSoFar.toFixed(1)}g ${scrubTag} (${pct}% of ${totalW.toFixed(1)}g slicer total)`);
        }
      }

      // Build plate: prefer installed hardware item + subtle slicer subtext & mismatch alert
      const bedEl = sr.getElementById("spec-bed-val");
      if (bedEl) {
        const slicerBed = formatBedType(liveNow.bed_raw) || (liveNow.bed && liveNow.bed !== "—" ? liveNow.bed : "");
        const instPlate = liveHw?.installed?.["x2d:plate"] || null;
        if (instPlate?.name) {
          const mm = checkHardwareMismatch(curHass, liveHw.installed, prefix);
          const sub = slicerBed
            ? `<div style="font-size:var(--bh-fs-xs);font-weight:500;color:${mm.plateMismatch ? "var(--bh-warn-fg,#FBBF24)" : "var(--bh-text-muted)"};margin-top:2px;">Slicer: ${escHtml(slicerBed)}${mm.plateMismatch ? " · mismatch" : ""}</div>`
            : "";
          bedEl.innerHTML = `${escHtml(instPlate.name)}${sub}`;
        } else {
          bedEl.textContent = slicerBed || "—";
        }
      }

      // Resolve active trays -> Spoolman spools, live Est. Cost, Filament(s), Calibration
      const rawTrays = Array.isArray(liveNow.liveTrays) ? liveNow.liveTrays : [];
      const traySum = rawTrays.reduce((a, t) => a + (Number(t.grams) || 0), 0);
      const matched = rawTrays.map((t) => {
        const sp = matchActiveSpool(t.slot_key);
        let g = Number(t.grams) || 0;
        if (g <= 0 && rawTrays.length === 1 && totalW > 0) g = totalW;
        else if (g <= 0 && traySum <= 0 && rawTrays.length > 0 && totalW > 0) g = totalW / rawTrays.length;
        return { tray: t, sp, grams: g };
      });

      let estFinalCost = 0;
      let hasPrice = false;
      for (const m of matched) {
        const price = Number(m.sp?.price);
        const initG = Number(m.sp?.initial_g) > 0 ? Number(m.sp.initial_g) : 1000;
        if (Number.isFinite(price) && price > 0 && m.grams > 0) {
          estFinalCost += (price / initG) * m.grams;
          hasPrice = true;
        }
      }
      const costEl = sr.getElementById("spec-cost-val");
      if (costEl) {
        if (hasPrice) {
          const estSoFarCost = estFinalCost * frac;
          costEl.innerHTML = `~$${estSoFarCost.toFixed(2)} <span style="font-size:var(--bh-fs-xs);font-weight:500;color:var(--bh-text-muted);">${scrubTag}</span><div style="font-size:var(--bh-fs-xs);font-weight:500;color:var(--bh-text-muted);margin-top:2px;">Est. final: $${estFinalCost.toFixed(2)}</div>`;
          costEl.setAttribute("data-tip", `Estimated $${estSoFarCost.toFixed(2)} ${scrubTag} (${pct}% of $${estFinalCost.toFixed(2)} projected final cost from Spoolman $/g)`);
        } else {
          costEl.textContent = (totalW === 0 && liveNow.isSysCalib) ? "$0.00" : "—";
        }
      }

      const filEl = sr.getElementById("spec-filaments-val");
      if (filEl) {
        if (matched.length) {
          const multi = matched.length > 1;
          filEl.innerHTML = matched.map((m) => {
            const sp = m.sp;
            const sw = escHtml(sp?.color || m.tray.color || pc.cols[0] || "#3B82F6");
            const name = sp?.label || sp?.name || m.tray.name || "Filament";
            const tag = sp ? filamentIdTagHtml({ spool_id: sp.id, filament_id: sp.filament_id }, true) : "";
            const slotBit = formatSlotShort(m.tray.slot_key);
            const gBit = multi && m.grams > 0 ? `${m.grams.toFixed(1)}g est. total` : "";
            const metaBits = [slotBit, gBit].filter(Boolean).join(" · ");
            return `<div style="display:flex;align-items:center;gap:7px;line-height:1.3;">
              <span style="width:10px;height:10px;border-radius:2px;flex-shrink:0;background:${sw};border:1px solid rgba(128,128,128,0.5);"></span>
              <span>${escHtml(name)}${tag}${metaBits ? ` <span style="font-size:var(--bh-fs-xs);font-weight:500;color:var(--bh-text-muted);">(${escHtml(metaBits)})</span>` : ""}</span>
            </div>`;
          }).join("");
        } else {
          const fallbackName = liveNow.filament || "—";
          filEl.innerHTML = fallbackName === "—" ? "<span>—</span>" : `<div style="display:flex;align-items:center;gap:7px;line-height:1.3;"><span style="width:10px;height:10px;border-radius:2px;flex-shrink:0;background:${escHtml(liveNow.color || "#3B82F6")};border:1px solid rgba(128,128,128,0.5);"></span><span>${escHtml(fallbackName)}</span></div>`;
        }
      }

      const nozEl = sr.getElementById("spec-noz-val");
      if (nozEl) {
        const lHw = liveHw?.installed?.["x2d:left"]?.name || "";
        const rHw = liveHw?.installed?.["x2d:right"]?.name || "";
        const lLbl = lHw || liveNow.left_nozzle || "";
        const rLbl = rHw || liveNow.right_nozzle || "";
        const act = String(liveNow.activeNozzle || "").toUpperCase();
        const lG = Number(liveNow.left_g) || 0;
        const rG = Number(liveNow.right_g) || 0;
        const rows = [];
        if (lLbl) {
          rows.push(`<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span>L: ${escHtml(lLbl)}${lG > 0 ? ` (${lG.toFixed(1)}g est. total)` : ""}</span>${act !== "RIGHT" ? `<span style="font-size:10px;font-weight:700;padding:0 5px;border-radius:2px;background:rgba(0,174,66,0.16);color:var(--bh-accent-fg,#36E875);border:1px solid rgba(0,174,66,0.38);">ACTIVE</span>` : ""}</div>`);
        }
        if (rLbl) {
          rows.push(`<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><span>R: ${escHtml(rLbl)}${rG > 0 ? ` (${rG.toFixed(1)}g est. total)` : ""}</span>${act === "RIGHT" ? `<span style="font-size:10px;font-weight:700;padding:0 5px;border-radius:2px;background:rgba(56,189,248,0.16);color:var(--bh-info-fg,#93C5FD);border:1px solid rgba(56,189,248,0.38);">ACTIVE</span>` : ""}</div>`);
        }
        nozEl.innerHTML = rows.join("") || "—";
      }

      const calEl = sr.getElementById("spec-calibration");
      if (calEl) {
        const calItems = matched.filter((m) => {
          const sp = m.sp;
          if (!sp) return false;
          const isR = m.tray.extruder === "right";
          const kVal = isR ? sp.k_value_right : sp.k_value_left;
          const fVal = isR ? sp.flow_rate_right : sp.flow_rate_left;
          return kVal != null && kVal !== "" || fVal != null && fVal !== "" || Boolean(sp.pa_calibrated_at);
        });
        if (calItems.length) {
          const rowsHtml = calItems.map((m) => {
            const sp = m.sp;
            const isR = m.tray.extruder === "right";
            const kVal = isR ? sp.k_value_right : sp.k_value_left;
            const fVal = isR ? sp.flow_rate_right : sp.flow_rate_left;
            const nozSz = isR ? sp.pa_nozzle_right : sp.pa_nozzle_left;
            const bits = [];
            if (kVal != null && kVal !== "") bits.push(`<span>K <strong>${escHtml(kVal)}</strong></span>`);
            if (fVal != null && fVal !== "") bits.push(`<span>Flow <strong>${escHtml(fVal)}</strong></span>`);
            if (nozSz) bits.push(`<span>${escHtml(nozSz)}mm</span>`);
            if (!bits.length && sp.pa_calibrated_at) bits.push(`<span style="opacity:0.8;">Calibrated ${escHtml(_fmtCalTs(sp.pa_calibrated_at))}</span>`);
            return `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:3px 0;">
              <span style="width:9px;height:9px;border-radius:2px;flex-shrink:0;background:${escHtml(sp.color || m.tray.color || "#3B82F6")};border:1px solid rgba(128,128,128,0.5);"></span>
              <span style="font-size:12px;font-weight:600;">${escHtml(sp.label || sp.name)}</span>
              <span style="font-size:11px;display:inline-flex;gap:8px;color:var(--bh-text-muted);">${bits.join("")}</span>
            </div>`;
          }).join("");
          calEl.innerHTML = `<div class="spec-lbl">Calibration Values</div><div class="spec-val" style="margin-top:4px;font-weight:500;">${rowsHtml}</div>`;
        } else {
          calEl.innerHTML = `<div class="spec-lbl">Calibration Values</div><div class="spec-val">—</div>`;
        }
      }
    };

    const loadLiveEnrichment = (force = false) => {
      Promise.allSettled([
        loadSpoolmanInventory(curHass),
        loadHardwareInventory(curHass, force),
      ]).then(([spRes, hwRes]) => {
        if (modalDisposed) return;
        if (spRes.status === "fulfilled" && Array.isArray(spRes.value?.spools)) {
          liveSpools = spRes.value.spools;
        }
        if (hwRes.status === "fulfilled" && hwRes.value && !hwRes.value.unsupported) {
          liveHw = hwRes.value;
        }
        const curLive = extractLivePrint(curHass, prefix) || p;
        renderLiveSpecs(curLive);
      });
    };

    const onHwEvt = () => loadLiveEnrichment(true);
    window.addEventListener("bambu-hardware-updated", onHwEvt);
    const prevDispose = _activeModalDispose;
    _activeModalDispose = () => {
      window.removeEventListener("bambu-hardware-updated", onHwEvt);
      if (typeof prevDispose === "function") prevDispose();
    };

    refreshLiveSpecsFn = () => {
      if (modalDisposed) return;
      renderLiveSpecs(extractLivePrint(curHass, prefix) || p);
    };
    renderLiveSpecs(p);
    loadLiveEnrichment(false);

    sr.getElementById("btn-live-to-cam")?.addEventListener("click", () => {
      const h = curHass;
      import("./camera-modal.js").then((m) => {
        // Mount Camera modal before closing Print modal so backdrop never flashes.
        m.openCameraModal(h, prefix, { pushHistory: false });
        closePrintModal();
      }).catch(() => {});
    });

    host._bhUpdateLive = (nextHass) => {
      if (modalDisposed || !nextHass) return;
      curHass = nextHass;
      const liveNow = extractLivePrint(nextHass, prefix);
      const titleEl = sr.getElementById("hdr-print-title");
      const etaLblEl = sr.getElementById("spec-eta-lbl");
      if (!liveNow) {
        const rawSt = String(nextHass?.states?.[`sensor.${prefix}_print_status`]?.state || "finish").toLowerCase();
        const finLabel = rawSt === "failed" ? "Failed" : (rawSt === "cancelled" ? "Cancelled" : "Finished");
        if (titleEl) titleEl.textContent = `${finLabel}: ${p.name}`;
        if (etaLblEl) etaLblEl.textContent = "Finished";
        const stageEl = sr.getElementById("live-stage-txt");
        if (stageEl) stageEl.textContent = finLabel;
        return;
      }
      Object.assign(p, liveNow);
      if (titleEl) titleEl.textContent = liveNow.name || p.name;
      if (typeof _active3dCleanup?.setLiveLayer === "function") {
        _active3dCleanup.setLiveLayer(Number(liveNow.curLayer) || 0);
      }
      renderLiveSpecs(liveNow);
    };
  }
  document.body.appendChild(host);
  const modalShell = mountModalShell({
    key: "print",
    hostEl: host,
    backdropEl: sr.getElementById("bd"),
    focusEl: sr.getElementById("btn-x"),
    pushHistory: opts?.pushHistory !== false,
    onEscape: () => Boolean(closeLightbox()),
    onRequestClose: (reason) => {
      if (reason === "popstate" || reason === "navigation") {
        closePrintModal();
        return;
      }
      requestCloseFn();
    },
  });
  host._onModalCleanup = () => modalShell.unmount();
  _activeModal = host;
}

