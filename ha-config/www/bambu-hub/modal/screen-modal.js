import { TEMP_UNIT } from "../core/site-config.js";
import {
  PREFIX_DEFAULT,
  escHtml,
  extractLivePrint,
  fmtDurMs,
  fmtFinishEta,
  formatBedType,
  getLiveBedType,
  isLightTheme,
  mdiIcon,
  openCustomSelectMenu,
  showToast,
} from "../core/util.js";
import { installHardwareSlot, loadHardwareInventory } from "../core/api.js";
import {
  buildPlateIconSvg,
  checkHardwareMismatch,
  formatHardwareTooltip,
  isPrinterActiveForHardware,
  nozzleIconSvg,
} from "../core/hardware-icons.js";
import { installDataTips } from "../core/tip.js";
import { openPrintModal } from "./print-modal.js";
import { readX2dSnapshot } from "../core/x2d-state.js";
import { mountModalShell } from "../core/modal-shell.js";

let _activeScreenModal = null;
let _activeScreenShell = null;

function resolveTelemetryTag() {
  try {
    const urlStr = import.meta.url || "";
    if (urlStr.includes("bambu-hub-dev/") && customElements.get("bambu-telemetry-v4-dev")) {
      return "bambu-telemetry-v4-dev";
    }
    const u = new URL(urlStr);
    const sfx = u.searchParams.get("suffix") || window._bambuHubBoot?.suffix || "";
    const candidate = `bambu-telemetry-v4${sfx}`;
    if (customElements.get(candidate)) return candidate;
  } catch (_) {}
  if (customElements.get("bambu-telemetry-v4-dev")) return "bambu-telemetry-v4-dev";
  return "bambu-telemetry-v4";
}

export function closeScreenModal() {
  const shell = _activeScreenShell;
  _activeScreenShell = null;
  if (_activeScreenModal) {
    try {
      const tel = _activeScreenModal.querySelector("#sm-telemetry-slot > *");
      if (tel) tel.hass = null;
    } catch (_) {}
    _activeScreenModal.remove();
    _activeScreenModal = null;
  }
  if (shell) shell.unmount();
}

export function updateScreenModal(hass) {
  if (!_activeScreenModal || !hass) return;
  if (typeof _activeScreenModal._bhUpdate === "function") {
    _activeScreenModal._bhUpdate(hass);
  }
}

export function openScreenModal(hass, prefix = PREFIX_DEFAULT) {
  closeScreenModal();
  if (!hass) return;

  const p = prefix || PREFIX_DEFAULT;
  const light = isLightTheme(hass);

  const overlay = document.createElement("div");
  overlay.className = `bh-scr-modal-overlay${light ? " bh-light" : ""}`;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "X2D Status and Live Thermals");

  overlay.innerHTML = `
    <style>
      .bh-scr-modal-overlay {
        --sm-bg: #111419;
        --sm-surface: #171B22;
        --sm-surface-2: #1E242E;
        --sm-border: #2A313D;
        --sm-border-strong: #3A4352;
        --sm-text: #EEF2F6;
        --sm-muted: #9AA3B0;
        --sm-subtle: #6E7887;
        --sm-accent-bg: rgba(0, 200, 77, 0.14);
        --sm-accent-bd: rgba(0, 200, 77, 0.48);
        --sm-accent-fg: #36E875;
        --sm-warn-bg: rgba(245, 158, 11, 0.14);
        --sm-warn-bd: rgba(245, 158, 11, 0.48);
        --sm-warn-fg: #FBBF24;
        --sm-info-bg: rgba(56, 189, 248, 0.14);
        --sm-info-bd: rgba(56, 189, 248, 0.45);
        --sm-info-fg: #60A5FA;
        position: fixed;
        inset: 0;
        z-index: 9985;
        background: rgba(5, 7, 10, 0.80);
        backdrop-filter: blur(6px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: max(14px, env(safe-area-inset-top, 0px)) max(14px, env(safe-area-inset-right, 0px)) max(14px, env(safe-area-inset-bottom, 0px)) max(14px, env(safe-area-inset-left, 0px));
        box-sizing: border-box;
        font-family: var(--paper-font-body1_-_font-family, system-ui, -apple-system, sans-serif);
        color: var(--sm-text);
      }
      .bh-scr-modal-overlay.bh-light {
        --sm-bg: #FFFFFF;
        --sm-surface: #F8FAFC;
        --sm-surface-2: #F1F5F9;
        --sm-border: #E2E8F0;
        --sm-border-strong: #CBD5E1;
        --sm-text: #0F172A;
        --sm-muted: #475569;
        --sm-subtle: #64748B;
        --sm-accent-bg: rgba(22, 163, 74, 0.12);
        --sm-accent-bd: rgba(22, 163, 74, 0.42);
        --sm-accent-fg: #15803D;
        --sm-warn-bg: rgba(217, 119, 6, 0.12);
        --sm-warn-bd: rgba(217, 119, 6, 0.42);
        --sm-warn-fg: #B45309;
        --sm-info-bg: rgba(2, 132, 199, 0.12);
        --sm-info-bd: rgba(2, 132, 199, 0.4);
        --sm-info-fg: #0369A1;
        background: rgba(15, 23, 42, 0.56);
      }
      .bh-scr-dialog {
        width: min(1340px, 96vw);
        height: auto;
        max-height: min(92dvh, 960px);
        display: flex;
        flex-direction: column;
        background: var(--sm-bg);
        border: 1px solid var(--sm-border-strong);
        border-radius: 6px;
        overflow: hidden;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.58);
      }
      .bh-sm-hero {
        display: flex;
        align-items: baseline;
        gap: 14px;
        flex-wrap: wrap;
        width: 100%;
      }
      .bh-sm-hero-pct {
        font-size: 24px;
        font-weight: 800;
        color: var(--sm-accent-fg);
        font-variant-numeric: tabular-nums;
        line-height: 1;
      }
      .bh-sm-hero-rem {
        font-size: 18px;
        font-weight: 700;
        color: var(--sm-text);
        font-variant-numeric: tabular-nums;
        line-height: 1.1;
      }
      .bh-sm-hero-sub {
        font-size: 11.5px;
        color: var(--sm-muted);
        white-space: nowrap;
      }
      .bh-scr-hdr {
        flex-shrink: 0;
        position: sticky;
        top: 0;
        z-index: 5;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 9px 14px;
        background: var(--sm-surface-2);
        border-bottom: 1px solid var(--sm-border);
        flex-shrink: 0;
      }
      .bh-scr-title {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 14px;
        font-weight: 700;
        color: var(--sm-text);
      }
      .bh-scr-close {
        appearance: none;
        background: var(--sm-surface);
        border: 1px solid var(--sm-border-strong);
        color: var(--sm-text);
        border-radius: 4px;
        width: 30px;
        height: 30px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .bh-scr-close:hover { border-color: var(--sm-text); }
      .bh-scr-body {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px 14px 14px;
        overflow-y: auto;
        flex: 1 1 auto;
        min-height: 0;
      }
      .bh-scr-stats {
        background: var(--sm-surface);
        border: 1px solid var(--sm-border);
        border-radius: 5px;
        overflow: hidden;
        flex-shrink: 0;
      }
      .bh-scr-top-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 8px 12px;
        background: var(--sm-surface-2);
        border-bottom: 1px solid var(--sm-border);
      }
      .bh-sm-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 7px;
        border-radius: 3px;
        font-size: 11px;
        font-weight: 700;
        border: 1px solid var(--sm-border-strong);
        background: var(--sm-surface);
        color: var(--sm-muted);
      }
      .bh-sm-badge.live { background: var(--sm-accent-bg); border-color: var(--sm-accent-bd); color: var(--sm-accent-fg); }
      .bh-sm-badge.warn { background: var(--sm-warn-bg); border-color: var(--sm-warn-bd); color: var(--sm-warn-fg); }
      .bh-sm-btn {
        appearance: none;
        background: var(--sm-bg);
        border: 1px solid var(--sm-border-strong);
        border-radius: 4px;
        color: var(--sm-text);
        padding: 5px 10px;
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        font-family: inherit;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
      }
      .bh-sm-btn:hover { border-color: var(--sm-text); }
      .bh-sm-btn.on { background: var(--sm-accent-bg); border-color: var(--sm-accent-bd); color: var(--sm-accent-fg); }
      .bh-sm-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        align-items: stretch;
      }
      .bh-sm-hw-row {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        border-top: 1px solid var(--sm-border);
        align-items: stretch;
      }
      .bh-sm-hw-row .bh-sm-cell { border-bottom: none; }
      .bh-sm-hw-row .bh-sm-cell:last-child { border-right: none; }
      .bh-sm-pick-inner {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1;
      }
      .bh-sm-cell {
        padding: 8px 10px;
        border-right: 1px solid var(--sm-border);
        display: flex;
        flex-direction: column;
        justify-content: center;
        gap: 2px;
        min-width: 0;
      }
      .bh-sm-cell:last-child { border-right: none; }
      .bh-sm-lbl { font-size: 10px; font-weight: 700; color: var(--sm-subtle); text-transform: uppercase; letter-spacing: 0.04em; }
      .bh-sm-val { font-size: 15px; font-weight: 700; color: var(--sm-text); font-variant-numeric: tabular-nums; white-space: nowrap; }
      .bh-sm-pick {
        appearance: none;
        width: 100%;
        background: var(--sm-bg);
        border: 1px solid var(--sm-border-strong);
        border-radius: 4px;
        color: var(--sm-text);
        padding: 4px 8px;
        font-size: 11.5px;
        font-weight: 600;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 5px;
        cursor: pointer;
        text-align: left;
      }
      .bh-sm-pick-lbl { white-space: normal; overflow-wrap: anywhere; min-width: 0; line-height: 1.25; }
      .bh-sm-meta {
        display: flex;
        align-items: center;
        gap: 16px;
        flex-wrap: wrap;
        padding: 6px 12px;
        border-top: 1px solid var(--sm-border);
        font-size: 11.5px;
        color: var(--sm-muted);
      }
      .bh-sm-meta b { color: var(--sm-text); }
      #sm-telemetry-slot {
        flex: 0 1 auto;
        min-height: 0;
        width: 100%;
        display: flex;
        flex-direction: column;
      }
      #sm-telemetry-slot > * {
        flex: 0 1 auto;
        width: 100%;
      }
      @media (max-width: 980px) {
        .bh-scr-modal-overlay { padding: 8px; }
        .bh-scr-dialog { height: auto; max-height: 94dvh; width: 98vw; }
        .bh-sm-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .bh-sm-cell { border-bottom: 1px solid var(--sm-border); }
        #sm-telemetry-slot { min-height: 0; }
      }
      @media (max-width: 680px) {
        .bh-scr-modal-overlay {
          padding: max(10px, env(safe-area-inset-top, 0px)) max(8px, env(safe-area-inset-right, 0px)) max(14px, env(safe-area-inset-bottom, 0px)) max(8px, env(safe-area-inset-left, 0px));
          align-items: flex-start;
        }
        .bh-scr-dialog {
          height: auto;
          max-height: calc(100dvh - max(10px, env(safe-area-inset-top, 0px)) - max(14px, env(safe-area-inset-bottom, 0px)));
          width: 100%;
          border-radius: 10px;
          margin: auto 0;
        }
        .bh-sm-hero-pct { font-size: 22px; }
        .bh-sm-hero-rem { font-size: 16px; }
        .bh-scr-hdr { padding: 7px 10px; gap: 6px; }
        .bh-scr-title { font-size: 12.5px; gap: 6px; min-width: 0; overflow: hidden; }
        .bh-scr-title-txt { white-space: normal; overflow-wrap: break-word; }
        .bh-scr-body { padding: 8px; gap: 8px; }
        .bh-scr-top-row { padding: 6px 8px; gap: 6px; }
        .bh-sm-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
        .bh-sm-hw-row { grid-template-columns: 1fr; }
        .bh-sm-hw-row .bh-sm-cell { border-right: none; border-bottom: 1px solid var(--sm-border); }
        .bh-sm-hw-row .bh-sm-cell:last-child { border-bottom: none; }
        .bh-sm-cell { padding: 5px 6px; border-bottom: 1px solid var(--sm-border); }
        .bh-sm-cell:nth-child(4) { border-right: none; }
        .bh-sm-lbl { font-size: 9px; letter-spacing: 0.02em; }
        .bh-sm-val { font-size: 13px; }
        .bh-sm-pick { padding: 3px 6px; font-size: 10.5px; }
        .bh-sm-meta { padding: 4px 8px; gap: 4px 10px; font-size: 10.5px; }
        #sm-telemetry-slot { min-height: 210px; flex: 0 1 auto; }
      }
    </style>
    <div class="bh-scr-dialog">
      <div class="bh-scr-hdr">
        <div class="bh-scr-title">
          ${mdiIcon("mdi:monitor-dashboard", 18)}
          <span class="bh-scr-title-txt">X2D Thermals &amp; Status</span>
          <span class="bh-sm-badge" id="sm-hdr-badge">IDLE</span>
        </div>
        <button type="button" class="bh-scr-close" id="sm-close" aria-label="Close status modal">${mdiIcon("mdi:close", 16)}</button>
      </div>
      <div class="bh-scr-body">
        <div class="bh-scr-stats">
          <div class="bh-scr-top-row">
            <div id="sm-banner" style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;flex-wrap:wrap;"></div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
              <button type="button" class="bh-sm-btn" id="sm-btn-light"></button>
              <button type="button" class="bh-sm-btn" id="sm-btn-3d" style="display:none;">${mdiIcon("mdi:cube-outline", 14)} <span>3D / G-Code</span></button>
            </div>
          </div>
          <div class="bh-sm-grid">
            <div class="bh-sm-cell"><div class="bh-sm-lbl">Left</div><div class="bh-sm-val" id="sm-t-l">—</div></div>
            <div class="bh-sm-cell"><div class="bh-sm-lbl">Right</div><div class="bh-sm-val" id="sm-t-r">—</div></div>
            <div class="bh-sm-cell"><div class="bh-sm-lbl">Bed</div><div class="bh-sm-val" id="sm-t-b">—</div></div>
            <div class="bh-sm-cell"><div class="bh-sm-lbl">Chamber</div><div class="bh-sm-val" id="sm-t-c">—</div></div>
          </div>
          <div class="bh-sm-hw-row">
            <div class="bh-sm-cell">
              <div class="bh-sm-lbl">Build Plate</div>
              <button type="button" class="bh-sm-pick" id="sm-sel-plate"><span class="bh-sm-pick-inner"><span id="sm-sel-plate-ic"></span><span class="bh-sm-pick-lbl" id="sm-sel-plate-lbl">—</span></span>${mdiIcon("mdi:chevron-down", 13)}</button>
            </div>
            <div class="bh-sm-cell">
              <div class="bh-sm-lbl">Left Nozzle</div>
              <button type="button" class="bh-sm-pick" id="sm-sel-left"><span class="bh-sm-pick-inner"><span id="sm-sel-left-ic"></span><span class="bh-sm-pick-lbl" id="sm-sel-left-lbl">—</span></span>${mdiIcon("mdi:chevron-down", 13)}</button>
            </div>
            <div class="bh-sm-cell">
              <div class="bh-sm-lbl">Right Nozzle</div>
              <button type="button" class="bh-sm-pick" id="sm-sel-right"><span class="bh-sm-pick-inner"><span id="sm-sel-right-ic"></span><span class="bh-sm-pick-lbl" id="sm-sel-right-lbl">—</span></span>${mdiIcon("mdi:chevron-down", 13)}</button>
            </div>
          </div>
          <div id="sm-hw-mismatch" style="display:none;padding:5px 10px;border-top:1px solid rgba(229,160,13,0.4);background:rgba(229,160,13,0.12);color:var(--sm-warn-fg,#FBBF24);font-size:11px;font-weight:700;align-items:center;gap:6px;"></div>
          <div class="bh-sm-meta">
            <span>AMS: <b id="sm-ams-stat">—</b></span>
            <span>AMS Hum: <b id="sm-ams-hum">—</b></span>
            <span>AMS Temp: <b id="sm-ams-temp">—</b></span>
            <span>Door: <b id="sm-door">—</b></span>
            <span>Nozzle: <b id="sm-noz">—</b></span>
            <span>Plate: <b id="sm-bed">—</b></span>
            <span>Airduct: <b id="sm-air">—</b></span>
            <span id="sm-origin-wrap" style="display:none;">Origin: <b id="sm-origin">—</b></span>
          </div>
        </div>
        <div id="sm-telemetry-slot"></div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  _activeScreenModal = overlay;

  const telSlot = overlay.querySelector("#sm-telemetry-slot");
  let telCard = null;
  if (telSlot) {
    const tag = resolveTelemetryTag();
    telCard = document.createElement(tag);
    if (typeof telCard.setConfig === "function") {
      telCard.setConfig({
        mode: "full",
        compact_controls: true,
        default_range: "4h",
        presets: [["1h", "1H"], ["4h", "4H"], ["12h", "12H"], ["24h", "24H"]],
        show_fans: false,
        merge_ams_humidity: true,
        chart_height: window.innerWidth <= 680 ? 215 : 410,
        title: "Live Thermals & AMS Humidity",
        fixed_printer: "x2d",
        printer_prefix: p,
      });
    }
    telSlot.appendChild(telCard);
  }

  let curHass = hass;
  const applyUpdate = (nextHass) => {
    curHass = nextHass;
    const st = (id) => curHass.states[id];
    overlay.classList.toggle("bh-light", isLightTheme(curHass));

    if (telCard) {
      try { telCard.hass = curHass; } catch (_) {}
    }

    const lightOn = st(`light.${p}_chamber_light`)?.state === "on";
    const lTemp = parseFloat(st(`sensor.${p}_left_nozzle_temperature`)?.state ?? "");
    const rTemp = parseFloat(st(`sensor.${p}_right_nozzle_temperature`)?.state ?? "");
    const bTemp = parseFloat(st(`sensor.${p}_bed_temperature`)?.state ?? "");
    const cTemp = parseFloat(st(`sensor.${p}_chamber_temperature`)?.state ?? "");
    const actNoz = st(`sensor.${p}_active_nozzle`)?.state || "—";
    const bedType = formatBedType(getLiveBedType(curHass, p)) || "—";
    const airduct = st(`sensor.${p}_airduct_mode`)?.state || "—";
    const spdRaw = st(`sensor.${p}_speed_profile`)?.state || "";
    const lNozObj = st("input_select.x2d_left_nozzle");
    const rNozObj = st("input_select.x2d_right_nozzle");
    const mismatch = st("binary_sensor.x2d_nozzle_size_mismatch")?.state === "on";
    const x2dSnap = readX2dSnapshot(curHass, p);
    const live = extractLivePrint(curHass, p);

    const hdrBadge = overlay.querySelector("#sm-hdr-badge");
    if (hdrBadge) {
      if (live) {
        hdrBadge.className = `bh-sm-badge ${live.isPaused ? "warn" : "live"}`;
        hdrBadge.textContent = `${live.status.toUpperCase()} · ${live.progress}%`;
      } else if (x2dSnap.kind === "offline") {
        hdrBadge.className = "bh-sm-badge";
        hdrBadge.style.color = "#94A3B8";
        hdrBadge.textContent = "OFFLINE";
      } else if (x2dSnap.kind === "failed") {
        hdrBadge.className = "bh-sm-badge err";
        hdrBadge.style.color = "";
        hdrBadge.textContent = "FAILED";
      } else if (x2dSnap.kind === "finished") {
        hdrBadge.className = "bh-sm-badge live";
        hdrBadge.style.color = "";
        hdrBadge.textContent = "DONE · REMOVE PART";
      } else {
        hdrBadge.className = "bh-sm-badge";
        hdrBadge.style.color = "";
        hdrBadge.textContent = "IDLE · READY";
      }
    }

    const banner = overlay.querySelector("#sm-banner");
    if (banner) {
      const spdProf = (spdRaw || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      const remLabel = live && live.rem_ms > 0 ? `${fmtDurMs(live.rem_ms)} left` : "";
      const etaLabel = live && live.rem_ms > 0 ? fmtFinishEta(live.eta_ms, { prefix: "Est. " }) : "";
      banner.innerHTML = live ? `
        <div class="bh-sm-hero">
          <span class="bh-sm-hero-pct" style="${live.isPaused ? "color:var(--sm-warn-fg);" : ""}">${live.progress}%</span>
          ${remLabel ? `<span class="bh-sm-hero-rem">${escHtml(remLabel)}</span>` : ""}
          ${etaLabel ? `<span class="bh-sm-hero-sub" style="color:var(--sm-text);font-weight:600;">${escHtml(etaLabel)}</span>` : ""}
          <span class="bh-sm-hero-sub">${live.totLayer > 0 ? `L ${live.curLayer}/${live.totLayer}` : escHtml(live.stage)}${spdProf && spdProf !== "Unknown" ? ` · ${escHtml(spdProf)}` : ""}</span>
        </div>
        <b style="font-size:12px;overflow:visible;white-space:normal;overflow-wrap:anywhere;max-width:100%;">${escHtml(live.name)}</b>
      ` : (x2dSnap.kind === "offline"
        ? `<span style="font-size:11.5px;color:var(--sm-muted);">Offline · ${escHtml(x2dSnap.faultDetail || "Waiting for MQTT")}</span>`
        : (x2dSnap.kind === "failed"
          ? `<span style="font-size:11.5px;color:#F87171;font-weight:700;">Failed · Check printer bed &amp; HMS</span>`
          : (x2dSnap.kind === "finished"
            ? `<span style="font-size:11.5px;color:var(--sm-accent-fg);font-weight:700;">Done · Remove finished part before next print</span>`
            : `<span style="font-size:11.5px;color:var(--sm-subtle);">Standby · Monitoring MQTT</span>`)));
    }

    const btn3d = overlay.querySelector("#sm-btn-3d");
    if (btn3d) btn3d.style.display = live ? "inline-flex" : "none";

    const btnLight = overlay.querySelector("#sm-btn-light");
    if (btnLight) {
      btnLight.classList.toggle("on", lightOn);
      btnLight.innerHTML = `${mdiIcon(lightOn ? "mdi:lightbulb-on-outline" : "mdi:lightbulb-outline", 14)} <span>Light: ${lightOn ? "ON" : "OFF"}</span>`;
    }

    const fT = (v) => (Number.isFinite(v) ? `${Math.round(v)}${TEMP_UNIT}` : "—");
    overlay.querySelector("#sm-t-l").textContent = fT(lTemp);
    overlay.querySelector("#sm-t-l").style.color = lTemp > 140 ? "#FF6B35" : "";
    overlay.querySelector("#sm-t-r").textContent = fT(rTemp);
    overlay.querySelector("#sm-t-r").style.color = rTemp > 140 ? "#38BDF8" : "";
    overlay.querySelector("#sm-t-b").textContent = fT(bTemp);
    overlay.querySelector("#sm-t-b").style.color = bTemp > 105 ? "#F59E0B" : "";
    overlay.querySelector("#sm-t-c").textContent = fT(cTemp);

    const doorEl = overlay.querySelector("#sm-door");
    doorEl.textContent = x2dSnap.doorState === "open" ? "Open" : (x2dSnap.doorState === "closed" ? "Closed" : "—");
    doorEl.style.color = x2dSnap.doorState === "open" ? "var(--sm-warn-fg)" : (x2dSnap.doorState === "closed" ? "var(--sm-accent-fg)" : "var(--sm-subtle)");
    const amsStatus = (st(`sensor.${p}_ams_1_status`)?.state || "idle").replace(/_/g, " ");
    const amsDrying = st(`binary_sensor.${p}_ams_1_drying`)?.state === "on";
    const amsDryRem = parseFloat(st(`sensor.${p}_ams_1_remaining_drying_time`)?.state || "0");
    const amsHum = x2dSnap.amsHumidity;
    const amsHumIdx = x2dSnap.amsHumidityIndex;
    const amsTempVal = parseFloat(st(`sensor.${p}_ams_1_ams_temperature`)?.state ?? st(`sensor.${p}_ams_1_temperature`)?.state ?? "");
    const amsTemp = Number.isFinite(amsTempVal) ? `${amsTempVal.toFixed(1)}${TEMP_UNIT}` : "—";
    const amsStatEl = overlay.querySelector("#sm-ams-stat");
    if (amsStatEl) {
      amsStatEl.textContent = amsDrying ? `DRY${amsDryRem > 0 ? ` ${amsDryRem.toFixed(1)}h` : ""}` : amsStatus.toUpperCase();
      amsStatEl.style.color = amsDrying ? "var(--sm-warn-fg)" : "";
    }
    const amsHumEl = overlay.querySelector("#sm-ams-hum");
    if (amsHumEl) {
      const idxMap = { "1": "Very Dry", "2": "Dry", "3": "OK", "4": "Damp", "5": "Wet" };
      const idxTxt = idxMap[String(amsHumIdx)] ? ` (${idxMap[String(amsHumIdx)]} ${amsHumIdx}/5)` : (amsHumIdx ? ` (lvl ${amsHumIdx}/5)` : "");
      amsHumEl.textContent = amsHum != null ? `${Math.round(amsHum)}%${idxTxt}` : "—";
    }
    const amsTempEl = overlay.querySelector("#sm-ams-temp");
    if (amsTempEl) amsTempEl.textContent = amsTemp;

    overlay.querySelector("#sm-noz").textContent = actNoz;
    overlay.querySelector("#sm-bed").textContent = bedType;
    overlay.querySelector("#sm-air").textContent = airduct;
    const origWrap = overlay.querySelector("#sm-origin-wrap");
    const origEl = overlay.querySelector("#sm-origin");
    if (origWrap && origEl) {
      if (live && live.origin_label) {
        origEl.textContent = live.origin_label;
        origWrap.style.display = "";
      } else {
        origWrap.style.display = "none";
      }
    }

    const hwInst = overlay._hwData?.installed || {};
    const curPlate = hwInst["x2d:plate"] || null;
    const curLNoz = hwInst["x2d:left"] || null;
    const curRNoz = hwInst["x2d:right"] || null;

    const plateLbl = curPlate ? curPlate.name : (bedType !== "—" ? bedType : "—");
    const plateEl = overlay.querySelector("#sm-sel-plate-lbl");
    if (plateEl) plateEl.textContent = plateLbl;
    const plateIc = overlay.querySelector("#sm-sel-plate-ic");
    if (plateIc) {
      plateIc.innerHTML = buildPlateIconSvg(curPlate?.visual_style || "", {
        size: 16,
        name: plateLbl,
        printerId: "x2d",
        accentColor: curPlate?.accent_color || "",
      });
    }

    const hwMm = checkHardwareMismatch(curHass, hwInst, p);
    const plateBtn = overlay.querySelector("#sm-sel-plate");
    if (plateBtn) {
      plateBtn.dataset.tip = curPlate ? formatHardwareTooltip(curPlate) : "Build Plate";
      plateBtn.style.borderColor = hwMm.plateMismatch ? "#E5A00D" : "";
    }

    const lName = curLNoz ? curLNoz.name : (lNozObj?.state || "—");
    const rName = curRNoz ? curRNoz.name : (rNozObj?.state || "—");
    overlay.querySelector("#sm-sel-left-lbl").textContent = lName;
    overlay.querySelector("#sm-sel-right-lbl").textContent = rName;
    const lIc = overlay.querySelector("#sm-sel-left-ic");
    if (lIc) lIc.innerHTML = nozzleIconSvg(curLNoz?.visual_style || "", { size: 14, name: lName, printerId: "x2d" });
    const rIc = overlay.querySelector("#sm-sel-right-ic");
    if (rIc) rIc.innerHTML = nozzleIconSvg(curRNoz?.visual_style || "", { size: 14, name: rName, printerId: "x2d" });
    const lBtn = overlay.querySelector("#sm-sel-left");
    const rBtn = overlay.querySelector("#sm-sel-right");
    lBtn.style.borderColor = (mismatch || hwMm.leftNozzleMismatch) ? "#E5A00D" : "";
    rBtn.style.borderColor = (mismatch || hwMm.rightNozzleMismatch) ? "#E5A00D" : "";
    if (curLNoz) lBtn.dataset.tip = formatHardwareTooltip(curLNoz);
    if (curRNoz) rBtn.dataset.tip = formatHardwareTooltip(curRNoz);
    const mmBar = overlay.querySelector("#sm-hw-mismatch");
    if (mmBar) {
      const msgs = hwMm.messages.slice();
      if (mismatch && !hwMm.leftNozzleMismatch && !hwMm.rightNozzleMismatch) {
        const det = st("binary_sensor.x2d_nozzle_size_mismatch")?.attributes?.detail;
        msgs.push(det ? `Nozzle mismatch: ${det}` : "Nozzle size mismatch detected");
      }
      if (msgs.length) {
        mmBar.style.display = "flex";
        mmBar.innerHTML = `${mdiIcon("mdi:alert-outline", 14)}<span>${escHtml(msgs.join(" · "))}</span>`;
      } else {
        mmBar.style.display = "none";
      }
    }
    overlay._lOpts = lNozObj?.attributes?.options || [];
    overlay._rOpts = rNozObj?.attributes?.options || [];
    overlay._lState = lNozObj?.state || "";
    overlay._rState = rNozObj?.state || "";
  };

  const refreshHw = async (force = false) => {
    try {
      const data = await loadHardwareInventory(curHass, force);
      if (data && !data.unsupported) {
        overlay._hwData = data;
        applyUpdate(curHass);
      }
    } catch (_) {}
  };

  overlay._bhUpdate = applyUpdate;
  applyUpdate(hass);
  refreshHw(false);
  installDataTips({ shadowRoot: overlay });

  overlay.querySelector("#sm-close")?.addEventListener("click", closeScreenModal);
  overlay.querySelector("#sm-btn-light")?.addEventListener("click", () => {
    curHass.callService("light", "toggle", { entity_id: `light.${p}_chamber_light` });
  });
  overlay.querySelector("#sm-btn-3d")?.addEventListener("click", () => {
    const curLive = extractLivePrint(curHass, p);
    if (curLive) {
      closeScreenModal();
      openPrintModal(curHass, p, curLive, "model3d");
    }
  });
  overlay.querySelector("#sm-sel-plate")?.addEventListener("click", (ev) => {
    const act = isPrinterActiveForHardware(curHass, "x2d", p);
    if (act.active) {
      showToast(`Cannot swap X2D build plate while a print is ${act.status || "active"}`, { type: "error" });
      return;
    }
    const btn = ev.currentTarget;
    const hwItems = (overlay._hwData?.items || []).filter((it) => it.kind === "plate" && it.printer_id === "x2d" && it.status !== "retired");
    if (!hwItems.length) {
      showToast("Hardware inventory not available yet", { type: "info" });
      return;
    }
    const cur = overlay._hwData?.installed?.["x2d:plate"];
    const opts = hwItems.map((it) => ({
      value: String(it.id),
      label: it.name,
      sublabel: [it.brand, it.spec].filter(Boolean).join(" · "),
      iconHtml: buildPlateIconSvg(it.visual_style, { size: 18, name: it.name, printerId: "x2d", accentColor: it.accent_color }),
    }));
    openCustomSelectMenu(btn, opts, cur ? String(cur.id) : "", async (val) => {
      try {
        await installHardwareSlot(curHass, "x2d:plate", Number(val));
        await refreshHw(true);
        const picked = hwItems.find((x) => String(x.id) === String(val));
        showToast(`Active X2D plate: ${picked?.name || "Updated"}`, { type: "success" });
      } catch (err) {
        showToast(`Plate update failed: ${err?.message || err}`, { type: "error" });
      }
    }, { minWidth: btn.getBoundingClientRect().width, light: isLightTheme(curHass) });
  });
  overlay.querySelector("#sm-sel-left")?.addEventListener("click", (ev) => {
    const act = isPrinterActiveForHardware(curHass, "x2d", p);
    if (act.active) {
      showToast(`Cannot swap X2D nozzle while a print is ${act.status || "active"}`, { type: "error" });
      return;
    }
    const btn = ev.currentTarget;
    const hwNoz = (overlay._hwData?.items || []).filter((it) => it.kind === "nozzle" && it.printer_id === "x2d" && it.status !== "retired");
    if (hwNoz.length) {
      const cur = overlay._hwData?.installed?.["x2d:left"];
      const opts = [
        { value: "", label: "None / Empty" },
        ...hwNoz.map((it) => ({
          value: String(it.id),
          label: it.name,
          sublabel: [it.brand, it.spec].filter(Boolean).join(" · "),
          iconHtml: nozzleIconSvg(it.visual_style, { size: 15, name: it.name, printerId: "x2d" }),
        })),
      ];
      openCustomSelectMenu(btn, opts, cur ? String(cur.id) : "", async (val) => {
        try {
          await installHardwareSlot(curHass, "x2d:left", val ? Number(val) : null);
          await refreshHw(true);
        } catch (err) {
          showToast(`Left nozzle update failed: ${err?.message || err}`, { type: "error" });
        }
      }, { minWidth: btn.getBoundingClientRect().width, light: isLightTheme(curHass) });
      return;
    }
    openCustomSelectMenu(btn, overlay._lOpts, overlay._lState, (opt) => {
      curHass.callService("input_select", "select_option", { entity_id: "input_select.x2d_left_nozzle", option: opt });
    }, { minWidth: btn.getBoundingClientRect().width, light: isLightTheme(curHass) });
  });
  overlay.querySelector("#sm-sel-right")?.addEventListener("click", (ev) => {
    const act = isPrinterActiveForHardware(curHass, "x2d", p);
    if (act.active) {
      showToast(`Cannot swap X2D nozzle while a print is ${act.status || "active"}`, { type: "error" });
      return;
    }
    const btn = ev.currentTarget;
    const hwNoz = (overlay._hwData?.items || []).filter((it) => it.kind === "nozzle" && it.printer_id === "x2d" && it.status !== "retired");
    if (hwNoz.length) {
      const cur = overlay._hwData?.installed?.["x2d:right"];
      const opts = [
        { value: "", label: "None / Empty" },
        ...hwNoz.map((it) => ({
          value: String(it.id),
          label: it.name,
          sublabel: [it.brand, it.spec].filter(Boolean).join(" · "),
          iconHtml: nozzleIconSvg(it.visual_style, { size: 15, name: it.name, printerId: "x2d" }),
        })),
      ];
      openCustomSelectMenu(btn, opts, cur ? String(cur.id) : "", async (val) => {
        try {
          await installHardwareSlot(curHass, "x2d:right", val ? Number(val) : null);
          await refreshHw(true);
        } catch (err) {
          showToast(`Right nozzle update failed: ${err?.message || err}`, { type: "error" });
        }
      }, { minWidth: btn.getBoundingClientRect().width, light: isLightTheme(curHass) });
      return;
    }
    openCustomSelectMenu(btn, overlay._rOpts, overlay._rState, (opt) => {
      curHass.callService("input_select", "select_option", { entity_id: "input_select.x2d_right_nozzle", option: opt });
    }, { minWidth: btn.getBoundingClientRect().width, light: isLightTheme(curHass) });
  });

  _activeScreenShell = mountModalShell({
    key: "x2d-screen",
    hostEl: overlay,
    backdropEl: overlay,
    focusEl: overlay.querySelector("#sm-close"),
    onRequestClose: () => closeScreenModal(),
  });
}
