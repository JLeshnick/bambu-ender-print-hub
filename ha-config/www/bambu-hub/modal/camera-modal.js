import { TEMP_UNIT } from "../core/site-config.js";
import {
  PREFIX_DEFAULT,
  escHtml,
  extractLivePrint,
  fmtDurMs,
  formatBedType,
  getLiveBedType,
  isLightTheme,
  mdiIcon,
} from "../core/util.js";
import { loadHardwareInventory } from "../core/api.js";
import { checkHardwareMismatch } from "../core/hardware-icons.js";
import { installDataTips } from "../core/tip.js";
import { mountModalShell } from "../core/modal-shell.js";
import { openPrintModal } from "./print-modal.js";

let _activeCamModal = null;
let _activeCamShell = null;
let _camPollTimer = null;

export function closeCameraModal() {
  if (_camPollTimer) {
    clearTimeout(_camPollTimer);
    _camPollTimer = null;
  }
  const shell = _activeCamShell;
  _activeCamShell = null;
  if (_activeCamModal) {
    const img = _activeCamModal.querySelector("img.bh-cam-feed");
    if (img) {
      img.onload = null;
      img.onerror = null;
      img.src = "";
    }
    _activeCamModal.remove();
    _activeCamModal = null;
  }
  if (shell) shell.unmount();
}

export function updateCameraModal(hass) {
  if (!_activeCamModal || !hass) return;
  if (typeof _activeCamModal._bhUpdate === "function") {
    _activeCamModal._bhUpdate(hass);
  }
}

export function openCameraModal(hass, prefix = PREFIX_DEFAULT, opts = {}) {
  closeCameraModal();
  if (!hass) return;

  const p = prefix || PREFIX_DEFAULT;
  const camEid = `camera.${p}_camera`;
  const light = isLightTheme(hass);
  const MIN_FRAME_INTERVAL_MS = 250;
  const STALE_AFTER_MS = 3000;
  let disposed = false;
  let myPollTimer = null;
  let lastGoodFrameMs = 0;
  let lastFetchStartMs = 0;

  const overlay = document.createElement("div");
  overlay.className = `bh-cam-modal-overlay${light ? " bh-light" : ""}`;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "X2D Live Chamber Camera");

  overlay.innerHTML = `
    <style>
      .bh-cam-modal-overlay {
        --cm-bg: #111419;
        --cm-surface: #171B22;
        --cm-surface-2: #1E242E;
        --cm-border: #2A313D;
        --cm-border-strong: #3A4352;
        --cm-text: #EEF2F6;
        --cm-muted: #9AA3B0;
        --cm-subtle: #6E7887;
        --cm-accent-bg: rgba(0, 200, 77, 0.14);
        --cm-accent-bd: rgba(0, 200, 77, 0.48);
        --cm-accent-fg: #36E875;
        --cm-warn-bg: rgba(245, 158, 11, 0.14);
        --cm-warn-bd: rgba(245, 158, 11, 0.48);
        --cm-warn-fg: #FBBF24;
        --cm-info-bg: rgba(56, 189, 248, 0.14);
        --cm-info-bd: rgba(56, 189, 248, 0.45);
        --cm-info-fg: #60A5FA;
        position: fixed;
        inset: 0;
        z-index: 9990;
        background: rgba(5, 7, 10, 0.80);
        backdrop-filter: blur(6px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: max(14px, env(safe-area-inset-top, 0px)) max(14px, env(safe-area-inset-right, 0px)) max(14px, env(safe-area-inset-bottom, 0px)) max(14px, env(safe-area-inset-left, 0px));
        box-sizing: border-box;
        font-family: var(--paper-font-body1_-_font-family, system-ui, -apple-system, sans-serif);
        color: var(--cm-text);
      }
      .bh-cam-modal-overlay.bh-light {
        --cm-bg: #FFFFFF;
        --cm-surface: #F8FAFC;
        --cm-surface-2: #F1F5F9;
        --cm-border: #E2E8F0;
        --cm-border-strong: #CBD5E1;
        --cm-text: #0F172A;
        --cm-muted: #475569;
        --cm-subtle: #64748B;
        --cm-accent-bg: rgba(22, 163, 74, 0.12);
        --cm-accent-bd: rgba(22, 163, 74, 0.42);
        --cm-accent-fg: #15803D;
        --cm-warn-bg: rgba(217, 119, 6, 0.12);
        --cm-warn-bd: rgba(217, 119, 6, 0.42);
        --cm-warn-fg: #B45309;
        --cm-info-bg: rgba(2, 132, 199, 0.12);
        --cm-info-bd: rgba(2, 132, 199, 0.4);
        --cm-info-fg: #0369A1;
        background: rgba(15, 23, 42, 0.56);
      }
      .bh-cam-dialog {
        width: min(1420px, 96vw);
        max-height: 92vh;
        display: flex;
        flex-direction: column;
        background: var(--cm-bg);
        border: 1px solid var(--cm-border-strong);
        border-radius: 6px;
        overflow: hidden;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.58);
      }
      .bh-cam-hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        height: 48px;
        box-sizing: border-box;
        padding: 0 14px;
        background: var(--cm-surface-2);
        border-bottom: 1px solid var(--cm-border);
        flex-shrink: 0;
      }
      .bh-cam-title { white-space: normal; overflow-wrap: anywhere; min-width: 0;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 14px;
        font-weight: 700;
        color: var(--cm-text);
      }
      .bh-cam-hdr-right {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .bh-cam-seg {
        display: inline-flex;
        align-items: center;
        padding: 2px;
        border-radius: 4px;
        background: var(--cm-bg);
        border: 1px solid var(--cm-border-strong);
        gap: 2px;
      }
      .bh-cam-seg-btn {
        appearance: none;
        background: transparent;
        border: 1px solid transparent;
        border-radius: 3px;
        color: var(--cm-muted);
        height: 24px;
        padding: 0 9px;
        font-size: 11.5px;
        font-weight: 700;
        font-family: inherit;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        white-space: nowrap;
      }
      .bh-cam-seg-btn:hover:not(:disabled) { color: var(--cm-text); }
      .bh-cam-seg-btn.active {
        background: var(--cm-accent-bg);
        border-color: var(--cm-accent-bd);
        color: var(--cm-accent-fg);
      }
      .bh-cam-seg-btn:disabled { opacity: 0.42; cursor: default; }
      .bh-cam-close {
        appearance: none;
        background: var(--cm-surface);
        border: 1px solid var(--cm-border-strong);
        color: var(--cm-text);
        border-radius: 4px;
        width: 30px;
        height: 30px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .bh-cam-close:hover { border-color: var(--cm-text); }
      .bh-cam-body {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 280px;
        min-height: 0;
        flex: 1 1 auto;
        overflow: hidden;
      }
      .bh-cam-stage {
        position: relative;
        background: #090B0E;
        display: flex;
        align-items: center;
        justify-content: center;
        aspect-ratio: 16 / 9;
        width: 100%;
        max-height: calc(92vh - 52px);
        overflow: hidden;
      }
      .bh-cam-stage img.bh-cam-feed {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .bh-cam-stage img.bh-cam-feed.is-hidden {
        display: none;
      }
      .bh-cam-stage img.bh-cam-feed.is-stale {
        opacity: 0.62;
        filter: grayscale(0.35);
      }
      .bh-cam-sub {
        max-width: 420px;
        font-size: 11.5px;
        line-height: 1.45;
        color: #7D8796;
      }
      .bh-cam-live-pill {
        position: absolute;
        top: 10px;
        left: 10px;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 8px;
        border-radius: 4px;
        background: rgba(10, 13, 18, 0.72);
        border: 1px solid rgba(255, 255, 255, 0.16);
        color: #F8FAFC;
        font-size: 10.5px;
        font-weight: 700;
        letter-spacing: 0.04em;
        pointer-events: none;
      }
      .bh-cam-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #36E875;
      }
      .bh-cam-dot.warn { background: #F59E0B; }
      .bh-cam-off {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        padding: 24px;
        color: #9AA3B0;
        text-align: center;
        font-size: 13px;
      }
      .bh-cam-side {
        display: flex;
        flex-direction: column;
        background: var(--cm-surface);
        border-left: 1px solid var(--cm-border);
        min-width: 0;
        overflow-y: auto;
      }
      .bh-cm-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 7px;
        border-radius: 3px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.03em;
        border: 1px solid var(--cm-border-strong);
        background: var(--cm-surface);
        color: var(--cm-muted);
      }
      .bh-cm-badge.live { background: var(--cm-accent-bg); border-color: var(--cm-accent-bd); color: var(--cm-accent-fg); }
      .bh-cm-badge.warn { background: var(--cm-warn-bg); border-color: var(--cm-warn-bd); color: var(--cm-warn-fg); }
      .bh-cm-banner {
        padding: 10px 12px;
        border-bottom: 1px solid var(--cm-border);
        background: var(--cm-surface-2);
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .bh-cm-prog { height: 5px; border-radius: 3px; background: var(--cm-border); overflow: hidden; }
      .bh-cm-prog-fill { height: 100%; background: var(--cm-accent-fg); }
      .bh-cm-ctrls {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 8px;
        padding: 10px 12px;
        border-bottom: 1px solid var(--cm-border);
      }
      .bh-cm-btn {
        appearance: none;
        background: var(--cm-bg);
        border: 1px solid var(--cm-border-strong);
        border-radius: 4px;
        color: var(--cm-text);
        padding: 7px 8px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        font-family: inherit;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
      }
      .bh-cm-btn:hover { border-color: var(--cm-text); }
      .bh-cm-btn.on { background: var(--cm-accent-bg); border-color: var(--cm-accent-bd); color: var(--cm-accent-fg); }
      .bh-cm-btn.info { background: var(--cm-info-bg); border-color: var(--cm-info-bd); color: var(--cm-info-fg); }
      .bh-cm-therms {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        border-bottom: 1px solid var(--cm-border);
      }
      .bh-cm-tcell {
        padding: 9px 10px;
        border-right: 1px solid var(--cm-border);
        border-bottom: 1px solid var(--cm-border);
      }
      .bh-cm-tcell:nth-child(2n) { border-right: none; }
      .bh-cm-tcell:nth-last-child(-n+2) { border-bottom: none; }
      .bh-cm-tlbl { font-size: 10px; font-weight: 700; color: var(--cm-subtle); text-transform: uppercase; letter-spacing: 0.04em; }
      .bh-cm-tval { font-size: 16px; font-weight: 700; color: var(--cm-text); margin-top: 2px; font-variant-numeric: tabular-nums; }
      .bh-cm-hw {
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 7px;
        font-size: 12px;
      }
      .bh-cm-kv { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .bh-cm-kv span:first-child { color: var(--cm-subtle); font-weight: 600; }
      .bh-cm-kv span:last-child { color: var(--cm-text); font-weight: 700; text-align: right; overflow: visible; white-space: normal; overflow-wrap: anywhere; }
      @media (max-width: 900px) {
        .bh-cam-modal-overlay { padding: max(10px, env(safe-area-inset-top, 0px)) max(8px, env(safe-area-inset-right, 0px)) max(14px, env(safe-area-inset-bottom, 0px)) max(8px, env(safe-area-inset-left, 0px)); }
        .bh-cam-body { grid-template-columns: 1fr; overflow-y: auto; }
        .bh-cam-side { border-left: none; border-top: 1px solid var(--cm-border); }
      }
    </style>
    <div class="bh-cam-dialog">
      <div class="bh-cam-hdr">
        <div class="bh-cam-title" id="cm-hdr-title-wrap">
          <span id="cm-hdr-swatches" style="display:inline-flex;align-items:center;gap:3px;flex-shrink:0;"></span>
          <span id="cm-hdr-title">Chamber · Idle</span>
        </div>
        <div class="bh-cam-hdr-right">
          <div class="bh-cam-seg" role="tablist" aria-label="Chamber view mode">
            <button type="button" class="bh-cam-seg-btn active" role="tab" aria-selected="true" id="cm-tab-cam" data-tip="Viewing live chamber camera">${mdiIcon("mdi:cctv", 14)}<span>Live Camera</span></button>
            <button type="button" class="bh-cam-seg-btn" role="tab" aria-selected="false" id="cm-tab-3d" data-tip="Switch to live 3D model and layer G-code">${mdiIcon("mdi:cube-scan", 14)}<span>Live 3D</span></button>
          </div>
          <button type="button" class="bh-cam-close" id="cm-close" aria-label="Close camera modal" data-tip="Close (Esc)">${mdiIcon("mdi:close", 16)}</button>
        </div>
      </div>
      <div class="bh-cam-body">
        <div class="bh-cam-stage" id="cm-stage"></div>
        <div class="bh-cam-side">
          <div class="bh-cm-banner" id="cm-banner"></div>
          <div class="bh-cm-ctrls">
            <button type="button" class="bh-cm-btn" id="cm-btn-light"></button>
            <button type="button" class="bh-cm-btn" id="cm-btn-cam" data-tip="Turning the camera off also disables finish photos and alert photos"></button>
          </div>
          <div class="bh-cm-therms">
            <div class="bh-cm-tcell"><div class="bh-cm-tlbl">Left Nozzle</div><div class="bh-cm-tval" id="cm-t-l">—</div></div>
            <div class="bh-cm-tcell"><div class="bh-cm-tlbl">Right Nozzle</div><div class="bh-cm-tval" id="cm-t-r">—</div></div>
            <div class="bh-cm-tcell"><div class="bh-cm-tlbl">Heatbed</div><div class="bh-cm-tval" id="cm-t-b">—</div></div>
            <div class="bh-cm-tcell"><div class="bh-cm-tlbl">Chamber</div><div class="bh-cm-tval" id="cm-t-c">—</div></div>
          </div>
          <div class="bh-cm-hw">
            <div class="bh-cm-kv"><span>Door</span><span id="cm-door">—</span></div>
            <div class="bh-cm-kv"><span>Active Nozzle</span><span id="cm-noz">—</span></div>
            <div class="bh-cm-kv"><span>Build Plate</span><span id="cm-bed">—</span></div>
            <div class="bh-cm-kv"><span>Airduct</span><span id="cm-air">—</span></div>
            <div class="bh-cm-kv"><span>AMS Hum</span><span id="cm-ams-hum">—</span></div>
            <div class="bh-cm-kv"><span>AMS Temp</span><span id="cm-ams-temp">—</span></div>
          </div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  installDataTips({ shadowRoot: overlay });
  _activeCamModal = overlay;

  let curHass = hass;
  let camRenderedOn = null;
  let feedImg = null;
  let unavailBox = null;
  let inFlight = false;
  let failCount = 0;
  let hasFrame = false;
  let hwInstalled = null;
  const stopPolling = () => {
    if (myPollTimer) { clearTimeout(myPollTimer); myPollTimer = null; }
    if (_camPollTimer) { clearTimeout(_camPollTimer); _camPollTimer = null; }
  };

  const updateStaleBadge = () => {
    if (!hasFrame || !lastGoodFrameMs) return;
    const ageMs = Date.now() - lastGoodFrameMs;
    if (ageMs >= STALE_AFTER_MS) {
      const secs = Math.max(3, Math.round(ageMs / 1000));
      setPill(`STALE · last frame ${secs}s ago`, true);
      if (feedImg) feedImg.classList.add("is-stale");
    } else if (feedImg) {
      feedImg.classList.remove("is-stale");
    }
  };

  const staleTicker = setInterval(() => {
    if (disposed || _activeCamModal !== overlay) return;
    if (!document.hidden && hasFrame) updateStaleBadge();
  }, 1000);

  const onVisChange = () => {
    if (disposed || _activeCamModal !== overlay) return;
    if (document.hidden) {
      stopPolling();
    } else if (camRenderedOn) {
      scheduleNextFrame(0);
    }
  };
  document.addEventListener("visibilitychange", onVisChange);

  const scheduleNextFrame = (delayMs = MIN_FRAME_INTERVAL_MS) => {
    stopPolling();
    if (disposed || _activeCamModal !== overlay || document.hidden) return;
    const t = setTimeout(loadNextFrame, delayMs);
    myPollTimer = t;
    _camPollTimer = t;
  };

  const isCamEntityUnavailable = (camObj) => {
    const s = String(camObj?.state || "").toLowerCase();
    return !camObj || s === "unavailable" || s === "unknown";
  };

  const setPill = (text, warn = false) => {
    const statusEl = overlay.querySelector("#cm-live-txt");
    const dotEl = overlay.querySelector(".bh-cam-dot");
    if (statusEl) statusEl.textContent = text;
    if (dotEl) dotEl.classList.toggle("warn", Boolean(warn));
  };

  const showUnavailableOverlay = (show) => {
    if (feedImg) feedImg.classList.toggle("is-hidden", Boolean(show));
    if (unavailBox) unavailBox.style.display = show ? "flex" : "none";
  };

  const loadNextFrame = (manual = false) => {
    if (disposed || _activeCamModal !== overlay || !feedImg || inFlight) return;
    if (!manual && document.hidden) return;
    const camObj = curHass?.states?.[camEid];
    const camOn = curHass?.states?.[`switch.${p}_camera`]?.state === "on";
    if (!camOn) return;
    if (!manual && isCamEntityUnavailable(camObj)) {
      failCount = Math.max(failCount, 1);
      if (hasFrame) updateStaleBadge();
      else {
        showUnavailableOverlay(true);
        setPill("UNAVAILABLE", true);
      }
      scheduleNextFrame(5000);
      return;
    }
    const tok = camObj?.attributes?.access_token || "";
    const url = tok
      ? `/api/camera_proxy/${camEid}?token=${encodeURIComponent(tok)}&_t=${Date.now()}`
      : (camObj?.attributes?.entity_picture ? `${camObj.attributes.entity_picture}&_t=${Date.now()}` : `/api/camera_proxy/${camEid}?_t=${Date.now()}`);
    inFlight = true;
    lastFetchStartMs = Date.now();
    const loader = new Image();
    loader.onload = () => {
      if (disposed || _activeCamModal !== overlay) return;
      inFlight = false;
      failCount = 0;
      hasFrame = true;
      lastGoodFrameMs = Date.now();
      if (feedImg) {
        feedImg.src = loader.src;
        feedImg.classList.remove("is-stale");
        showUnavailableOverlay(false);
        setPill("LIVE · 1080P", false);
      }
      const elapsed = Date.now() - lastFetchStartMs;
      scheduleNextFrame(Math.max(0, MIN_FRAME_INTERVAL_MS - elapsed));
    };
    loader.onerror = () => {
      if (disposed || _activeCamModal !== overlay) return;
      inFlight = false;
      failCount += 1;
      if (!hasFrame) {
        showUnavailableOverlay(true);
        setPill("UNAVAILABLE", true);
        scheduleNextFrame(5000);
      } else {
        updateStaleBadge();
        scheduleNextFrame(failCount >= 3 ? 2500 : 800);
      }
    };
    loader.src = url;
  };

  const renderCameraStage = (camOn, camObj) => {
    const stage = overlay.querySelector("#cm-stage");
    if (!stage) return;
    const camUnavail = isCamEntityUnavailable(camObj);
    if (!camOn) {
      if (camRenderedOn !== false) {
        camRenderedOn = false;
        hasFrame = false;
        failCount = 0;
        if (feedImg) {
          feedImg.onload = null;
          feedImg.onerror = null;
          feedImg.src = "";
          feedImg = null;
        }
        unavailBox = null;
        stopPolling();
        stage.innerHTML = `
          <div class="bh-cam-off">
            ${mdiIcon("mdi:video-off-outline", 36)}
            <div>Chamber camera is currently <b>OFF</b>.</div>
            <button type="button" class="bh-cm-btn info" id="cm-stage-turn-on">${mdiIcon("mdi:cctv", 15)} <span>Turn Camera ON</span></button>
          </div>
        `;
        stage.querySelector("#cm-stage-turn-on")?.addEventListener("click", () => {
          curHass.callService("switch", "turn_on", { entity_id: `switch.${p}_camera` });
        });
      }
      return;
    }

    if (camRenderedOn !== true || !feedImg) {
      camRenderedOn = true;
      hasFrame = false;
      failCount = 0;
      stage.innerHTML = `
        <div class="bh-cam-live-pill"><span class="bh-cam-dot${camUnavail ? " warn" : ""}"></span><span id="cm-live-txt">${camUnavail ? "UNAVAILABLE" : "CONNECTING..."}</span></div>
        <div class="bh-cam-off" id="cm-unavail" style="display:${camUnavail ? "flex" : "none"};">
          ${mdiIcon("mdi:video-off-outline", 36)}
          <div><b>Camera stream unavailable</b></div>
          <div class="bh-cam-sub">Home Assistant cannot reach the printer&apos;s local RTSPS feed (port 322). Bambu Handy uses the cloud relay, so check <b>Live View</b> on the printer or restart the X2D when idle (keep Hybrid Mode on).</div>
          <button type="button" class="bh-cm-btn info" id="cm-stage-retry">${mdiIcon("mdi:refresh", 15)} <span>Retry Now</span></button>
        </div>
      `;
      const img = document.createElement("img");
      img.className = "bh-cam-feed is-hidden";
      img.alt = "X2D Live Chamber Camera";
      stage.insertBefore(img, stage.firstChild);
      feedImg = img;
      unavailBox = stage.querySelector("#cm-unavail");
      stage.querySelector("#cm-stage-retry")?.addEventListener("click", () => {
        setPill("CONNECTING...", false);
        stopPolling();
        loadNextFrame(true);
      });
      if (camUnavail) {
        scheduleNextFrame(5000);
      } else {
        loadNextFrame(false);
      }
    } else if (camUnavail) {
      showUnavailableOverlay(true);
      setPill("UNAVAILABLE", true);
    } else if (unavailBox && unavailBox.style.display !== "none" && !inFlight) {
      failCount = 0;
      setPill("CONNECTING...", false);
      stopPolling();
      loadNextFrame(false);
    }
  };

  const applyUpdate = (nextHass) => {
    curHass = nextHass;
    const st = (id) => curHass.states[id];
    overlay.classList.toggle("bh-light", isLightTheme(curHass));

    const camObj = st(camEid);
    const camOn = st(`switch.${p}_camera`)?.state === "on";
    const lightOn = st(`light.${p}_chamber_light`)?.state === "on";
    const doorOpen = st(`binary_sensor.${p}_door`)?.state === "on";
    const lTemp = parseFloat(st(`sensor.${p}_left_nozzle_temperature`)?.state ?? "");
    const rTemp = parseFloat(st(`sensor.${p}_right_nozzle_temperature`)?.state ?? "");
    const bTemp = parseFloat(st(`sensor.${p}_bed_temperature`)?.state ?? "");
    const cTemp = parseFloat(st(`sensor.${p}_chamber_temperature`)?.state ?? "");
    const actNoz = st(`sensor.${p}_active_nozzle`)?.state || "—";
    const bedRaw = getLiveBedType(curHass, p);
    const bedFormatted = formatBedType(bedRaw);
    const installedPlate = hwInstalled?.["x2d:plate"] || null;
    const hwMismatch = hwInstalled ? checkHardwareMismatch(curHass, hwInstalled, p) : { plateMismatch: "" };
    const airduct = st(`sensor.${p}_airduct_mode`)?.state || "—";
    const spdRaw = st(`sensor.${p}_speed_profile`)?.state || "";
    const live = extractLivePrint(curHass, p);

    renderCameraStage(camOn, camObj);

    const hdrTitle = overlay.querySelector("#cm-hdr-title");
    const hdrSwatches = overlay.querySelector("#cm-hdr-swatches");
    if (hdrTitle) {
      hdrTitle.textContent = live ? (live.name || "Active Print") : "Chamber · Idle";
    }
    if (hdrSwatches) {
      if (live) {
        const cols = Array.isArray(live.colors) && live.colors.length ? live.colors : [live.color || "#36E875"];
        hdrSwatches.innerHTML = cols.slice(0, 4).map((c) => `<span style="display:inline-block;width:11px;height:11px;border-radius:2px;background:${escHtml(c)};border:1px solid rgba(255,255,255,0.3);"></span>`).join("");
      } else {
        hdrSwatches.innerHTML = mdiIcon("mdi:cctv", 16);
      }
    }

    const tab3d = overlay.querySelector("#cm-tab-3d");
    if (tab3d) {
      tab3d.disabled = !live;
      tab3d.setAttribute("data-tip", live ? "Switch to live 3D model and layer G-code" : "Live 3D is available during an active print");
    }

    const banner = overlay.querySelector("#cm-banner");
    if (banner) {
      const spdProf = (spdRaw || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      const remLabel = live && live.rem_ms > 0 ? `Rem ${fmtDurMs(live.rem_ms)}` : "";
      banner.innerHTML = live ? `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <span class="bh-cm-badge ${live.isPaused ? "warn" : "live"}">${escHtml(live.status)} · ${live.progress}%</span>
          <span style="font-size:11px;color:var(--cm-muted);white-space:nowrap;">${live.totLayer > 0 ? `L ${live.curLayer}/${live.totLayer}` : escHtml(live.stage)}${remLabel ? ` · ${escHtml(remLabel)}` : ""}</span>
        </div>
        <div style="font-size:12.5px;font-weight:700;overflow:visible;white-space:normal;overflow-wrap:anywhere;">${escHtml(live.name)}</div>
        <div class="bh-cm-prog"><div class="bh-cm-prog-fill" style="width:${live.progress}%;"></div></div>
        <div style="font-size:11px;color:var(--cm-subtle);">${spdProf && spdProf !== "Unknown" ? escHtml(spdProf) : "Active job"}</div>
      ` : `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span class="bh-cm-badge">IDLE · READY</span>
          <span style="font-size:11px;color:var(--cm-subtle);">Standby · MQTT</span>
        </div>
      `;
    }

    const btnLight = overlay.querySelector("#cm-btn-light");
    if (btnLight) {
      btnLight.classList.toggle("on", lightOn);
      btnLight.innerHTML = `${mdiIcon(lightOn ? "mdi:lightbulb-on-outline" : "mdi:lightbulb-outline", 15)} <span>Light: ${lightOn ? "ON" : "OFF"}</span>`;
    }
    const btnCam = overlay.querySelector("#cm-btn-cam");
    if (btnCam) {
      btnCam.classList.toggle("on", camOn);
      btnCam.innerHTML = `${mdiIcon("mdi:cctv", 15)} <span>Cam: ${camOn ? "ON" : "OFF"}</span>`;
    }

    const fT = (v) => (Number.isFinite(v) ? `${Math.round(v)}${TEMP_UNIT}` : "—");
    overlay.querySelector("#cm-t-l").textContent = fT(lTemp);
    overlay.querySelector("#cm-t-l").style.color = lTemp > 140 ? "#FF6B35" : "";
    overlay.querySelector("#cm-t-r").textContent = fT(rTemp);
    overlay.querySelector("#cm-t-r").style.color = rTemp > 140 ? "#38BDF8" : "";
    overlay.querySelector("#cm-t-b").textContent = fT(bTemp);
    overlay.querySelector("#cm-t-b").style.color = bTemp > 105 ? "#F59E0B" : "";
    overlay.querySelector("#cm-t-c").textContent = fT(cTemp);

    const doorEl = overlay.querySelector("#cm-door");
    doorEl.textContent = doorOpen ? "Open" : "Closed";
    doorEl.style.color = doorOpen ? "var(--cm-warn-fg)" : "var(--cm-accent-fg)";
    overlay.querySelector("#cm-noz").textContent = actNoz;
    const bedEl = overlay.querySelector("#cm-bed");
    if (bedEl) {
      if (installedPlate?.name) {
        const subLine = bedFormatted
          ? `<div style="font-size:10px;font-weight:500;color:${hwMismatch.plateMismatch ? "var(--cm-warn-fg)" : "var(--cm-subtle)"};margin-top:1px;">Slicer: ${escHtml(bedFormatted)}</div>`
          : "";
        bedEl.innerHTML = `${escHtml(installedPlate.name)}${subLine}`;
        bedEl.setAttribute("data-tip", hwMismatch.plateMismatch || `Installed: ${installedPlate.name}${bedFormatted ? ` · Slicer: ${bedFormatted}` : ""}`);
      } else {
        bedEl.textContent = bedFormatted || "—";
        if (bedFormatted) bedEl.setAttribute("data-tip", bedFormatted);
        else bedEl.removeAttribute("data-tip");
      }
    }
    overlay.querySelector("#cm-air").textContent = airduct;
    const amsHum = st(`sensor.${p}_ams_1_humidity`)?.state ?? "—";
    const amsHumIdx = st(`sensor.${p}_ams_1_humidity_index`)?.state ?? "";
    const amsTempVal = parseFloat(st(`sensor.${p}_ams_1_ams_temperature`)?.state ?? st(`sensor.${p}_ams_1_temperature`)?.state ?? "");
    const amsTemp = Number.isFinite(amsTempVal) ? `${amsTempVal.toFixed(1)}${TEMP_UNIT}` : "—";
    const humEl = overlay.querySelector("#cm-ams-hum");
    if (humEl) humEl.textContent = amsHum !== "—" ? `${amsHum}%${amsHumIdx ? ` (lvl ${amsHumIdx}/5)` : ""}` : "—";
    const tempEl = overlay.querySelector("#cm-ams-temp");
    if (tempEl) tempEl.textContent = amsTemp;
  };

  overlay._bhUpdate = applyUpdate;
  applyUpdate(hass);

  const loadHw = (force = false) => {
    loadHardwareInventory(curHass, force)
      .then((data) => {
        if (disposed || _activeCamModal !== overlay) return;
        hwInstalled = data?.installed && typeof data.installed === "object" ? data.installed : {};
        applyUpdate(curHass);
      })
      .catch(() => {});
  };
  loadHw(false);
  const onHwUpdated = () => loadHw(true);
  window.addEventListener("bambu-hardware-updated", onHwUpdated);

  overlay.querySelector("#cm-close")?.addEventListener("click", closeCameraModal);
  overlay.querySelector("#cm-tab-3d")?.addEventListener("click", () => {
    const curLive = extractLivePrint(curHass, p);
    if (!curLive) return;
    // Mount Live 3D modal before closing Camera modal so backdrop never flashes.
    openPrintModal(curHass, p, curLive, "model3d", null, { pushHistory: false });
    closeCameraModal();
  });
  overlay.querySelector("#cm-btn-light")?.addEventListener("click", () => {
    curHass.callService("light", "toggle", { entity_id: `light.${p}_chamber_light` });
  });
  overlay.querySelector("#cm-btn-cam")?.addEventListener("click", () => {
    curHass.callService("switch", "toggle", { entity_id: `switch.${p}_camera` });
  });

  _activeCamShell = mountModalShell({
    key: "camera",
    hostEl: overlay,
    backdropEl: overlay,
    focusEl: overlay.querySelector("#cm-close"),
    pushHistory: opts?.pushHistory !== false,
    onRequestClose: () => closeCameraModal(),
    onCleanup: () => {
      disposed = true;
      stopPolling();
      clearInterval(staleTicker);
      document.removeEventListener("visibilitychange", onVisChange);
      window.removeEventListener("bambu-hardware-updated", onHwUpdated);
    },
  });
}
