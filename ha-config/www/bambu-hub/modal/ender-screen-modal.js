import { SITE } from "../core/site-config.js";
import {
  escHtml,
  fmtDurMs,
  fmtFinishEta,
  isLightTheme,
  mdiIcon,
  openCustomSelectMenu,
  showToast,
} from "../core/util.js";
import { getFullSpools, installHardwareSlot, loadHardwareInventory } from "../core/api.js";
import { buildPlateIconSvg, formatHardwareTooltip, isPrinterActiveForHardware, nozzleIconSvg } from "../core/hardware-icons.js";
import { installDataTips } from "../core/tip.js";
import {
  enderActionPermissions,
  extractLiveEnderPrint,
  readEnderSnapshot,
  sendEnderEmergencyStop,
  sendEnderFirmwareRestart,
} from "../core/ender-state.js";
import {
  DEFAULT_MOONRAKER_URL,
  isEnderPrintActive,
  setEnderActiveSpool,
} from "../core/spool-shelf-shared.js";
import { mountModalShell } from "../core/modal-shell.js";

let _activeEnderScreenModal = null;
let _activeEnderScreenShell = null;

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

function _num(st, fallback = null) {
  if (!st || st.state === "unknown" || st.state === "unavailable") return fallback;
  const n = Number(st.state);
  return Number.isFinite(n) ? n : fallback;
}
function _str(st, fallback = "") {
  if (!st || st.state === "unknown" || st.state === "unavailable") return fallback;
  return String(st.state).trim() || fallback;
}

export function closeEnderScreenModal() {
  if (_activeEnderScreenModal && typeof _activeEnderScreenModal._bhCleanup === "function") {
    try { _activeEnderScreenModal._bhCleanup(); } catch (_) {}
  }
  const shell = _activeEnderScreenShell;
  _activeEnderScreenShell = null;
  if (_activeEnderScreenModal) {
    try {
      const tel = _activeEnderScreenModal.querySelector("#esm-telemetry-slot > *");
      if (tel) tel.hass = null;
    } catch (_) {}
    _activeEnderScreenModal.remove();
    _activeEnderScreenModal = null;
  }
  if (shell) shell.unmount();
}

export function updateEnderScreenModal(hass) {
  if (!_activeEnderScreenModal || !hass) return;
  if (typeof _activeEnderScreenModal._bhUpdate === "function") {
    _activeEnderScreenModal._bhUpdate(hass);
  }
}

export function openEnderScreenModal(hass, opts = {}) {
  closeEnderScreenModal();
  if (!hass) return;

  const p = String(opts.prefix || "ender_s1_plus").trim();
  const mainsailUrl = String(opts.mainsail_url || SITE.mainsailUrl).trim();
  const moonrakerUrl = String(opts.moonraker_url || DEFAULT_MOONRAKER_URL).trim();
  const getViewMode = typeof opts.getViewMode === "function" ? opts.getViewMode : () => "auto";
  const setViewMode = typeof opts.setViewMode === "function" ? opts.setViewMode : () => {};
  const light = isLightTheme(hass);

  const overlay = document.createElement("div");
  overlay.className = `bh-scr-modal-overlay${light ? " bh-light" : ""}`;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Ender 3 S1 Plus Status and Live Thermals");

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
        --sm-err-bg: rgba(239, 68, 68, 0.14);
        --sm-err-bd: rgba(239, 68, 68, 0.50);
        --sm-err-fg: #F87171;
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
        --sm-err-bg: rgba(220, 38, 38, 0.10);
        --sm-err-bd: rgba(220, 38, 38, 0.45);
        --sm-err-fg: #B91C1C;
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
      .bh-sm-hero { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; width: 100%; }
      .bh-sm-hero-pct { font-size: 24px; font-weight: 800; color: var(--sm-accent-fg); font-variant-numeric: tabular-nums; line-height: 1; }
      .bh-sm-hero-rem { font-size: 18px; font-weight: 700; color: var(--sm-text); font-variant-numeric: tabular-nums; line-height: 1.1; }
      .bh-sm-hero-sub { font-size: 11.5px; color: var(--sm-muted); white-space: nowrap; }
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
      }
      .bh-scr-title { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 700; color: var(--sm-text); }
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
      .bh-scr-body { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px 14px; overflow-y: auto; flex: 1 1 auto; min-height: 0; }
      .bh-scr-stats { background: var(--sm-surface); border: 1px solid var(--sm-border); border-radius: 5px; overflow: hidden; flex-shrink: 0; }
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
      .bh-sm-badge.err { background: var(--sm-err-bg); border-color: var(--sm-err-bd); color: var(--sm-err-fg); }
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
        text-decoration: none;
      }
      .bh-sm-btn:hover:not(:disabled) { border-color: var(--sm-text); }
      .bh-sm-btn:disabled { opacity: 0.42; cursor: not-allowed; }
      .bh-sm-btn.on { background: var(--sm-accent-bg); border-color: var(--sm-accent-bd); color: var(--sm-accent-fg); }
      .bh-sm-btn.danger { background: var(--sm-err-bg); border-color: var(--sm-err-bd); color: var(--sm-err-fg); }
      .bh-sm-btn.info { background: var(--sm-info-bg); border-color: var(--sm-info-bd); color: var(--sm-info-fg); }
      .bh-sm-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; max-width: 100%; }
      .bh-sm-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr)) repeat(2, minmax(150px, 1.35fr));
        align-items: stretch;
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
      .bh-sm-pick-lbl { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .bh-sm-meta {
        display: flex;
        align-items: center;
        gap: 14px;
        flex-wrap: wrap;
        padding: 6px 12px;
        border-top: 1px solid var(--sm-border);
        font-size: 11.5px;
        color: var(--sm-muted);
      }
      .bh-sm-meta b { color: var(--sm-text); }
      .bh-sm-mini-btn {
        appearance: none;
        background: var(--sm-bg);
        border: 1px solid var(--sm-border-strong);
        color: var(--sm-text);
        border-radius: 3px;
        padding: 2px 7px;
        font-size: 10.5px;
        font-weight: 700;
        cursor: pointer;
        font-family: inherit;
      }
      .bh-sm-mini-btn:hover:not(:disabled) { border-color: var(--sm-text); }
      .bh-sm-mini-btn:disabled { opacity: 0.4; cursor: not-allowed; }
      #esm-telemetry-slot { flex: 0 1 auto; min-height: 0; width: 100%; display: flex; flex-direction: column; }
      #esm-telemetry-slot > * { flex: 0 1 auto; width: 100%; }
      @media (max-width: 980px) {
        .bh-scr-modal-overlay { padding: 8px; }
        .bh-scr-dialog { height: auto; max-height: 94dvh; width: 98vw; }
        .bh-sm-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .bh-sm-cell { border-bottom: 1px solid var(--sm-border); }
      }
      @media (max-width: 680px) {
        .bh-scr-modal-overlay { padding: 10px 8px 14px; align-items: flex-start; }
        .bh-scr-dialog { width: 100%; max-height: calc(100dvh - 24px); border-radius: 10px; margin: auto 0; }
        .bh-sm-cell { padding: 5px 6px; }
        .bh-sm-lbl { font-size: 9px; }
        .bh-sm-val { font-size: 13px; }
        .bh-sm-actions { flex: 1 1 100%; width: 100%; gap: 6px; }
        .bh-sm-actions .bh-sm-btn { min-height: 40px; padding: 6px 10px; }
        #esm-telemetry-slot { min-height: 210px; }
      }
    </style>
    <div class="bh-scr-dialog">
      <div class="bh-scr-hdr">
        <div class="bh-scr-title">
          ${mdiIcon("mdi:monitor-dashboard", 18)}
          <span>Ender 3 S1 Plus Thermals &amp; Status</span>
          <span class="bh-sm-badge" id="esm-hdr-badge">IDLE</span>
        </div>
        <button type="button" class="bh-scr-close" id="esm-close" aria-label="Close status modal">${mdiIcon("mdi:close", 16)}</button>
      </div>
      <div class="bh-scr-body">
        <div class="bh-scr-stats">
          <div class="bh-scr-top-row">
            <div id="esm-banner" style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;flex-wrap:wrap;"></div>
            <div class="bh-sm-actions">
              <button type="button" class="bh-sm-btn danger" id="esm-estop">E-Stop</button>
              <button type="button" class="bh-sm-btn" id="esm-fw-restart" data-tip="Reconnect Klipper MCU after turning Ender PSU back on">FW Restart</button>
              <button type="button" class="bh-sm-btn" id="esm-home-all">Home All</button>
              <button type="button" class="bh-sm-btn" id="esm-pre-pla">PLA 200/60</button>
              <button type="button" class="bh-sm-btn" id="esm-pre-petg">PETG 240/80</button>
              <button type="button" class="bh-sm-btn" id="esm-pre-off">Cooldown</button>
              <a class="bh-sm-btn info" href="${escHtml(mainsailUrl)}" target="_blank" rel="noopener noreferrer">Mainsail ↗</a>
            </div>
          </div>
          <div class="bh-sm-grid">
            <div class="bh-sm-cell"><div class="bh-sm-lbl">Nozzle</div><div class="bh-sm-val" id="esm-t-noz">—</div></div>
            <div class="bh-sm-cell"><div class="bh-sm-lbl">Bed</div><div class="bh-sm-val" id="esm-t-bed">—</div></div>
            <div class="bh-sm-cell"><div class="bh-sm-lbl">Position (X/Y/Z)</div><div class="bh-sm-val" id="esm-pos">—</div></div>
            <div class="bh-sm-cell"><div class="bh-sm-lbl">Part / Hotend Fan</div><div class="bh-sm-val" id="esm-fans">—</div></div>
            <div class="bh-sm-cell">
              <div class="bh-sm-lbl">Active Spool</div>
              <button type="button" class="bh-sm-pick" id="esm-sel-spool"><span class="bh-sm-pick-lbl" id="esm-sel-spool-lbl">—</span>${mdiIcon("mdi:chevron-down", 13)}</button>
            </div>
            <div class="bh-sm-cell">
              <div class="bh-sm-lbl">Graphic Mode</div>
              <button type="button" class="bh-sm-pick" id="esm-sel-mode"><span class="bh-sm-pick-lbl" id="esm-sel-mode-lbl">Auto</span>${mdiIcon("mdi:chevron-down", 13)}</button>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border-top:1px solid var(--sm-border);">
            <div class="bh-sm-cell" style="border-bottom:none;">
              <div class="bh-sm-lbl">Build Plate</div>
              <button type="button" class="bh-sm-pick" id="esm-sel-plate"><span style="display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1;"><span id="esm-sel-plate-ic"></span><span class="bh-sm-pick-lbl" id="esm-sel-plate-lbl">Ender S1+ PEI Sheet</span></span>${mdiIcon("mdi:chevron-down", 13)}</button>
            </div>
            <div class="bh-sm-cell" style="border-bottom:none;border-right:none;">
              <div class="bh-sm-lbl">Installed Nozzle</div>
              <button type="button" class="bh-sm-pick" id="esm-sel-nozzle"><span style="display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1;"><span id="esm-sel-nozzle-ic"></span><span class="bh-sm-pick-lbl" id="esm-sel-nozzle-lbl">Ender S1+ 0.4mm Brass</span></span>${mdiIcon("mdi:chevron-down", 13)}</button>
            </div>
          </div>
          <div class="bh-sm-meta">
            <span>Klipper: <b id="esm-klipper">—</b></span>
            <span>MCU Load: <b id="esm-mcu">—</b></span>
            <span>RAM: <b id="esm-ram">—</b></span>
            <span>Filament Sensor: <b id="esm-runout">—</b></span>
            <span style="display:inline-flex;align-items:center;gap:4px;">Home:
              <button type="button" class="bh-sm-mini-btn" data-esm-btn="home_x_axis">X</button>
              <button type="button" class="bh-sm-mini-btn" data-esm-btn="home_y_axis">Y</button>
              <button type="button" class="bh-sm-mini-btn" data-esm-btn="home_z_axis">Z</button>
            </span>
          </div>
        </div>
        <div id="esm-telemetry-slot"></div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  _activeEnderScreenModal = overlay;

  const telSlot = overlay.querySelector("#esm-telemetry-slot");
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
        merge_ams_humidity: false,
        fixed_printer: "ender_s1_plus",
        ender_prefix: p,
        chart_height: window.innerWidth <= 680 ? 215 : 390,
        title: "Live Thermals & Host Telemetry",
      });
    }
    telSlot.appendChild(telCard);
  }

  let curHass = hass;
  let confirmEstop = false;
  let estopTimer = null;
  const armedTemps = new Map();
  const tempBaseLabels = {
    "esm-pre-pla": "PLA 200/60",
    "esm-pre-petg": "PETG 240/80",
    "esm-pre-off": "Cooldown",
  };
  const disarmTemp = (id) => {
    const t = armedTemps.get(id);
    if (t) clearTimeout(t);
    armedTemps.delete(id);
    const el = overlay.querySelector(`#${id}`);
    if (el) {
      el.classList.remove("danger");
      el.textContent = tempBaseLabels[id] || el.textContent;
    }
  };
  const disarmAllTemps = () => {
    for (const id of Array.from(armedTemps.keys())) disarmTemp(id);
  };
  overlay._bhCleanup = () => {
    if (estopTimer) { clearTimeout(estopTimer); estopTimer = null; }
    confirmEstop = false;
    disarmAllTemps();
  };

  const modeLabels = { auto: "Auto (Live)", z: "Z Benchy Preview", xy: "XY Travel Preview", idle: "Idle / Toolhead" };

  const applyUpdate = (nextHass) => {
    curHass = nextHass;
    const st = (id) => curHass.states?.[id] || null;
    overlay.classList.toggle("bh-light", isLightTheme(curHass));
    if (telCard) { try { telCard.hass = curHass; } catch (_) {} }

    const snap = readEnderSnapshot(curHass, p);
    const perms = enderActionPermissions(snap);
    const {
      online,
      pct,
      layer,
      totalLayers,
      filename,
      nozzle: noz,
      nozzleUnit: nozUnit,
      nozzleTarget: nozTgt,
      bed,
      bedUnit,
      bedTarget: bedTgt,
      xPos,
      yPos,
      zPos,
      klipperState: klipper,
      mcuLoad: mcu,
      memPct: mem,
      runout,
      spoolId: sid,
    } = snap;
    const isPrinting = snap.kind === "printing";
    const isPaused = snap.kind === "paused";
    const isErr = snap.kind === "error";
    const isPsuOff = snap.kind === "psu_off";
    const partFan = _num(st(`sensor.${p}_fan_speed`), null);
    const hotFan = _num(st(`sensor.${p}_hotend_fan`), null);

    const hdrBadge = overlay.querySelector("#esm-hdr-badge");
    if (hdrBadge) {
      hdrBadge.className = `bh-sm-badge${isPrinting ? " live" : isPaused ? " warn" : isErr ? " err" : snap.kind === "idle" ? " info" : ""}`;
      hdrBadge.textContent = isPrinting
        ? `PRINTING · ${pct.toFixed(0)}%`
        : isPaused
          ? `PAUSED · ${pct.toFixed(0)}%`
          : isPsuOff
            ? "PSU OFF"
            : isErr
              ? snap.stateLabel.toUpperCase()
              : snap.kind === "idle"
                ? snap.stateLabel.toUpperCase()
                : "OFFLINE";
    }

    const banner = overlay.querySelector("#esm-banner");
    if (banner) {
      const layerTxt = totalLayers ? `L ${layer ?? 0}/${totalLayers}` : (layer != null ? `L ${layer}` : "");
      if (isPrinting || isPaused) {
        const liveE = extractLiveEnderPrint(curHass, p);
        const remLabel = liveE && liveE.rem_ms > 0 ? `${fmtDurMs(liveE.rem_ms)} left` : "";
        const etaLabel = liveE && liveE.rem_ms > 0 && liveE.eta_ms ? fmtFinishEta(liveE.eta_ms, { prefix: "Est. " }) : "ETA —";
        banner.innerHTML = `
          <div class="bh-sm-hero">
            <span class="bh-sm-hero-pct" style="${isPaused ? "color:var(--sm-warn-fg);" : ""}">${pct.toFixed(0)}%</span>
            ${remLabel ? `<span class="bh-sm-hero-rem">${escHtml(remLabel)}</span>` : ""}
            <span class="bh-sm-hero-sub" style="color:var(--sm-text);font-weight:600;">${escHtml(etaLabel)}</span>
            ${layerTxt ? `<span class="bh-sm-hero-sub">${escHtml(layerTxt)}</span>` : ""}
          </div>
          <b style="font-size:12px;overflow:visible;white-space:normal;overflow-wrap:anywhere;max-width:100%;">${escHtml(filename || "Active Print")}</b>
        `;
      } else if (isPsuOff) {
        banner.innerHTML = `<span style="font-size:11.5px;color:var(--sm-muted);">Printer PSU Off · MCU Standby · Power on, then press FW Restart</span>`;
      } else if (isErr) {
        banner.innerHTML = `<span style="font-size:11.5px;color:var(--sm-err-fg);font-weight:700;">Fault · ${escHtml(snap.faultDetail || "Klipper reported an error")}</span>`;
      } else if (snap.kind === "idle") {
        banner.innerHTML = `<span style="font-size:11.5px;color:var(--sm-subtle);">${snap.state === "complete" && filename ? `Last: ${escHtml(filename)}` : "Standby · Monitoring Moonraker"}</span>`;
      } else {
        banner.innerHTML = `<span style="font-size:11.5px;color:var(--sm-subtle);">Offline · Waiting for Moonraker</span>`;
      }
    }

    const nOff = nozTgt == null || nozTgt <= (nozUnit.includes("F") ? 32.5 : 0.5);
    const bOff = bedTgt == null || bedTgt <= (bedUnit.includes("F") ? 32.5 : 0.5);
    const nozEl = overlay.querySelector("#esm-t-noz");
    if (nozEl) {
      nozEl.textContent = noz != null ? `${Math.round(noz)}${nozUnit}${nOff ? "" : ` → ${Math.round(nozTgt)}`}` : "—";
      nozEl.style.color = noz != null && noz > (nozUnit.includes("F") ? 140 : 60) ? "#FF6B35" : "";
    }
    const bedEl = overlay.querySelector("#esm-t-bed");
    if (bedEl) {
      bedEl.textContent = bed != null ? `${Math.round(bed)}${bedUnit}${bOff ? "" : ` → ${Math.round(bedTgt)}`}` : "—";
      bedEl.style.color = bed != null && bed > (bedUnit.includes("F") ? 105 : 40) ? "#F59E0B" : "";
    }
    const posEl = overlay.querySelector("#esm-pos");
    if (posEl) posEl.textContent = xPos != null ? `${Math.round(xPos)} / ${Math.round(yPos ?? 0)} / ${(zPos ?? 0).toFixed(1)}` : "—";
    const fanEl = overlay.querySelector("#esm-fans");
    if (fanEl) fanEl.textContent = partFan != null ? `${Math.round(partFan)}% / ${hotFan != null ? Math.round(hotFan) : 0}%` : "—";

    const spools = getFullSpools(curHass);
    const hit = sid && Array.isArray(spools) ? spools.find((s) => Number(s.id) === sid) : null;
    const spLbl = overlay.querySelector("#esm-sel-spool-lbl");
    if (spLbl) spLbl.textContent = hit ? `#${sid} · ${hit.label || hit.name || hit.material}` : (sid ? `#${sid}` : "None / Unloaded");
    const mLbl = overlay.querySelector("#esm-sel-mode-lbl");
    if (mLbl) mLbl.textContent = modeLabels[getViewMode()] || "Auto (Live)";

    const hwInst = overlay._hwData?.installed || {};
    const curPlate = hwInst["ender_s1_plus:plate"] || null;
    const curNoz = hwInst["ender_s1_plus:nozzle"] || null;
    const pLbl = overlay.querySelector("#esm-sel-plate-lbl");
    if (pLbl) pLbl.textContent = curPlate ? curPlate.name : "Ender S1+ PEI Sheet";
    const pIc = overlay.querySelector("#esm-sel-plate-ic");
    if (pIc) pIc.innerHTML = buildPlateIconSvg(curPlate?.visual_style || "ender_pei", { size: 16, name: curPlate?.name || "PEI", printerId: "ender_s1_plus", accentColor: curPlate?.accent_color || "" });
    const pBtn = overlay.querySelector("#esm-sel-plate");
    if (pBtn && curPlate) pBtn.dataset.tip = formatHardwareTooltip(curPlate);
    const nLbl = overlay.querySelector("#esm-sel-nozzle-lbl");
    if (nLbl) nLbl.textContent = curNoz ? curNoz.name : "Ender S1+ 0.4mm Brass";
    const nIc = overlay.querySelector("#esm-sel-nozzle-ic");
    if (nIc) nIc.innerHTML = nozzleIconSvg(curNoz?.visual_style || "nozzle_brass", { size: 14, name: curNoz?.name || "0.4mm", printerId: "ender_s1_plus" });
    const nBtn = overlay.querySelector("#esm-sel-nozzle");
    if (nBtn && curNoz) nBtn.dataset.tip = formatHardwareTooltip(curNoz);

    const klEl = overlay.querySelector("#esm-klipper");
    if (klEl) klEl.textContent = klipper.toUpperCase();
    const mcuEl = overlay.querySelector("#esm-mcu");
    if (mcuEl) mcuEl.textContent = mcu != null ? `${mcu}%` : "—";
    const ramEl = overlay.querySelector("#esm-ram");
    if (ramEl) ramEl.textContent = mem != null ? `${mem.toFixed(0)}%` : "—";
    const runEl = overlay.querySelector("#esm-runout");
    if (runEl) {
      runEl.textContent = runout === "on" ? "Loaded" : runout === "off" ? "Empty" : "—";
      runEl.style.color = runout === "on" ? "var(--sm-accent-fg)" : runout === "off" ? "var(--sm-warn-fg)" : "";
    }

    if (!perms.needsTempConfirm) disarmAllTemps();
    ["#esm-pre-pla", "#esm-pre-petg", "#esm-pre-off"].forEach((id) => {
      const el = overlay.querySelector(id);
      if (el) el.disabled = !perms.canTempControl;
    });
    const estopEl = overlay.querySelector("#esm-estop");
    if (estopEl) estopEl.disabled = !online;
    const fwEl = overlay.querySelector("#esm-fw-restart");
    if (fwEl) fwEl.disabled = !perms.canFwRestart;
    const ha = overlay.querySelector("#esm-home-all");
    if (ha) ha.disabled = !perms.canHome;
    overlay.querySelectorAll("[data-esm-btn]").forEach((b) => { b.disabled = !perms.canHome; });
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

  const pressBtn = async (suffix) => {
    const isHome = suffix.startsWith("home_");
    if (isHome) {
      const snap = readEnderSnapshot(curHass, p);
      if (!enderActionPermissions(snap).canHome) {
        showToast("Homing is blocked unless the Ender S1+ is idle", { type: "error" });
        return;
      }
    }
    const eid = `button.${p}_${suffix}`;
    if (!curHass?.states?.[eid]) {
      showToast(`Button unavailable: ${suffix}`, { type: "error" });
      return;
    }
    try {
      await curHass.callService("button", "press", { entity_id: eid });
    } catch (err) {
      showToast(`Command failed (${err?.message || suffix})`, { type: "error" });
    }
  };
  const setTempGuarded = async (btnId, nozC, bedC) => {
    const snap = readEnderSnapshot(curHass, p);
    const perms = enderActionPermissions(snap);
    if (!perms.canTempControl) {
      showToast("Temperature controls are unavailable right now", { type: "error" });
      return;
    }
    if (perms.needsTempConfirm && !armedTemps.has(btnId)) {
      disarmAllTemps();
      const el = overlay.querySelector(`#${btnId}`);
      if (el) {
        el.classList.add("danger");
        el.textContent = `Tap again: ${tempBaseLabels[btnId] || "Apply"}`;
      }
      const timer = setTimeout(() => disarmTemp(btnId), 4000);
      armedTemps.set(btnId, timer);
      return;
    }
    disarmTemp(btnId);
    const nSt = curHass?.states?.[`number.${p}_extruder_target`];
    const bSt = curHass?.states?.[`number.${p}_bed_target`];
    const toUnit = (c, s) => (s?.attributes?.unit_of_measurement?.includes("F") ? Math.round((c * 9) / 5 + 32) : c);
    try {
      if (nSt) await curHass.callService("number", "set_value", { entity_id: nSt.entity_id, value: toUnit(nozC, nSt) });
      if (bSt) await curHass.callService("number", "set_value", { entity_id: bSt.entity_id, value: toUnit(bedC, bSt) });
      showToast(nozC === 0 ? "Ender S1+ cooldown set" : `Preheat set: ${nozC}°C / ${bedC}°C`, { type: "info" });
    } catch (err) {
      showToast(`Failed setting temperature (${err?.message || "error"})`, { type: "error" });
    }
  };

  overlay.querySelector("#esm-close")?.addEventListener("click", closeEnderScreenModal);
  overlay.addEventListener("click", (ev) => { if (ev.target === overlay) closeEnderScreenModal(); });
  overlay.querySelector("#esm-pre-pla")?.addEventListener("click", () => setTempGuarded("esm-pre-pla", 200, 60));
  overlay.querySelector("#esm-pre-petg")?.addEventListener("click", () => setTempGuarded("esm-pre-petg", 240, 80));
  overlay.querySelector("#esm-pre-off")?.addEventListener("click", () => setTempGuarded("esm-pre-off", 0, 0));
  overlay.querySelector("#esm-home-all")?.addEventListener("click", () => pressBtn("home_all_axes"));
  overlay.querySelectorAll("[data-esm-btn]").forEach((btn) => {
    btn.addEventListener("click", () => pressBtn(btn.dataset.esmBtn));
  });
  overlay.querySelector("#esm-fw-restart")?.addEventListener("click", async () => {
    const res = await sendEnderFirmwareRestart(curHass, p, moonrakerUrl);
    showToast(res.message, { type: res.ok ? (res.via === "moonraker" ? "success" : "info") : "error" });
  });
  overlay.querySelector("#esm-estop")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    if (!confirmEstop) {
      confirmEstop = true;
      btn.textContent = "Confirm E-Stop";
      if (estopTimer) clearTimeout(estopTimer);
      estopTimer = setTimeout(() => { confirmEstop = false; if (btn.isConnected) btn.textContent = "E-Stop"; }, 4000);
      return;
    }
    confirmEstop = false;
    if (estopTimer) clearTimeout(estopTimer);
    btn.textContent = "E-Stop";
    const res = await sendEnderEmergencyStop(curHass, p, moonrakerUrl);
    showToast(res.message, { type: res.ok ? "success" : "error", duration: res.ok ? 4000 : 10000 });
  });

  overlay.querySelector("#esm-sel-spool")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (isEnderPrintActive(curHass, p)) {
      showToast("Ender S1+ spool swaps are blocked while a print is active", { type: "error" });
      return;
    }
    const spools = getFullSpools(curHass);
    const sidRaw = _str(curHass?.states?.[`sensor.${p}_spool_id`], "");
    const curVal = /^\d+$/.test(sidRaw) ? sidRaw : "";
    const choices = [
      { value: "", label: "Clear / Unload Spool", sublabel: "Clears Moonraker & Spoolman location" },
      ...spools.map((sp) => ({
        value: String(sp.id),
        label: `#${sp.id} · ${sp.label || sp.name || sp.material || "Spool"}`,
        sublabel: `${Math.round(sp.remaining_g || 0)}g · ${sp.material || "PLA"}`,
        color: sp.color || "#3B82F6",
      })),
    ];
    openCustomSelectMenu(ev.currentTarget, choices, curVal, async (val) => {
      try {
        await setEnderActiveSpool(curHass, val ? Number(val) : null, moonrakerUrl);
      } catch (err) {
        showToast(`Failed setting Ender spool (${err.message || "error"})`, { type: "error" });
      }
    }, { light: isLightTheme(curHass) });
  });

  overlay.querySelector("#esm-sel-mode")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const choices = Object.entries(modeLabels).map(([value, label]) => ({ value, label }));
    openCustomSelectMenu(ev.currentTarget, choices, getViewMode(), (val) => {
      setViewMode(val || "auto");
      const mLbl = overlay.querySelector("#esm-sel-mode-lbl");
      if (mLbl) mLbl.textContent = modeLabels[val || "auto"] || "Auto (Live)";
    }, { light: isLightTheme(curHass) });
  });

  overlay.querySelector("#esm-sel-plate")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const act = isPrinterActiveForHardware(curHass, "ender_s1_plus");
    if (act.active) {
      showToast(`Cannot swap Ender S1+ build plate while a print is ${act.status || "active"}`, { type: "error" });
      return;
    }
    const hwItems = (overlay._hwData?.items || []).filter((it) => it.kind === "plate" && it.printer_id === "ender_s1_plus" && it.status !== "retired");
    if (!hwItems.length) {
      showToast("Hardware inventory not available yet", { type: "info" });
      return;
    }
    const cur = overlay._hwData?.installed?.["ender_s1_plus:plate"];
    const opts = hwItems.map((it) => ({
      value: String(it.id),
      label: it.name,
      sublabel: [it.brand, it.spec].filter(Boolean).join(" · "),
      iconHtml: buildPlateIconSvg(it.visual_style, { size: 18, name: it.name, printerId: "ender_s1_plus", accentColor: it.accent_color }),
    }));
    openCustomSelectMenu(ev.currentTarget, opts, cur ? String(cur.id) : "", async (val) => {
      try {
        await installHardwareSlot(curHass, "ender_s1_plus:plate", Number(val));
        await refreshHw(true);
        showToast("Updated Ender S1+ build plate", { type: "success" });
      } catch (err) {
        showToast(`Plate update failed: ${err?.message || err}`, { type: "error" });
      }
    }, { light: isLightTheme(curHass) });
  });

  overlay.querySelector("#esm-sel-nozzle")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const act = isPrinterActiveForHardware(curHass, "ender_s1_plus");
    if (act.active) {
      showToast(`Cannot swap Ender S1+ nozzle while a print is ${act.status || "active"}`, { type: "error" });
      return;
    }
    const hwItems = (overlay._hwData?.items || []).filter((it) => it.kind === "nozzle" && it.printer_id === "ender_s1_plus" && it.status !== "retired");
    if (!hwItems.length) {
      showToast("Hardware inventory not available yet", { type: "info" });
      return;
    }
    const cur = overlay._hwData?.installed?.["ender_s1_plus:nozzle"];
    const opts = hwItems.map((it) => ({
      value: String(it.id),
      label: it.name,
      sublabel: [it.brand, it.spec].filter(Boolean).join(" · "),
      iconHtml: nozzleIconSvg(it.visual_style, { size: 15, name: it.name, printerId: "ender_s1_plus" }),
    }));
    openCustomSelectMenu(ev.currentTarget, opts, cur ? String(cur.id) : "", async (val) => {
      try {
        await installHardwareSlot(curHass, "ender_s1_plus:nozzle", Number(val));
        await refreshHw(true);
        showToast("Updated Ender S1+ nozzle", { type: "success" });
      } catch (err) {
        showToast(`Nozzle update failed: ${err?.message || err}`, { type: "error" });
      }
    }, { light: isLightTheme(curHass) });
  });

  _activeEnderScreenShell = mountModalShell({
    key: "ender-screen",
    hostEl: overlay,
    backdropEl: overlay,
    focusEl: overlay.querySelector("#esm-close"),
    onRequestClose: () => closeEnderScreenModal(),
  });
}
