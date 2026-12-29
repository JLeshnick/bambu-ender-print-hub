/** Pure Ender 3 S1 Plus (Klipper/Moonraker) state & live-job helpers. */
import { SITE, TEMP_UNIT } from "./site-config.js";

const _UNAVAIL = new Set(["", "unknown", "unavailable", "none"]);

function _str(st, fb = "") {
  if (!st || st.state == null) return fb;
  const s = String(st.state).trim();
  return _UNAVAIL.has(s.toLowerCase()) ? fb : s;
}

function _num(st, fb = null) {
  if (!st || st.state == null) return fb;
  const n = Number(st.state);
  return Number.isFinite(n) ? n : fb;
}

/**
 * 4-state Ender power/readiness classifier:
 *  - kind="offline" : Pi / Moonraker entities unavailable
 *  - kind="psu_off" : Klipper in shutdown due to MCU disconnect while not printing (printer power switch off)
 *  - kind="error"   : True print error or Klipper fault (isFault=true -> raises global alert banner)
 *  - kind="printing" | "paused" | "idle" : Normal live operation
 */
export function readEnderSnapshot(hass, prefix = "ender_s1_plus") {
  const states = hass?.states || {};
  const ent = (eid) => states[eid] || null;
  const p = prefix || "ender_s1_plus";

  const printObj = ent(`sensor.${p}_current_print_state`);
  const klipperObj = ent(`sensor.${p}_printer_state`);
  const printState = _str(printObj, "").toLowerCase();
  const klipperState = _str(klipperObj, "").toLowerCase();
  const printerMsg = _str(ent(`sensor.${p}_printer_message`), "");
  const printMsg = _str(ent(`sensor.${p}_current_print_message`), "");
  const online = Boolean(printState || klipperState);

  const pct = Math.max(0, Math.min(100, _num(ent(`sensor.${p}_progress`), 0) ?? 0));
  const layer = _num(ent(`sensor.${p}_current_layer`), null);
  const totalLayers = _num(ent(`sensor.${p}_total_layer`), null);
  const nozzleSt = ent(`sensor.${p}_extruder_temperature`);
  const nozzleUnit = nozzleSt?.attributes?.unit_of_measurement || TEMP_UNIT;
  const nozzle = _num(nozzleSt, null);
  const nozzleTarget = _num(ent(`number.${p}_extruder_target`), null);
  const bedSt = ent(`sensor.${p}_bed_temperature`);
  const bedUnit = bedSt?.attributes?.unit_of_measurement || TEMP_UNIT;
  const bed = _num(bedSt, null);
  const bedTarget = _num(ent(`number.${p}_bed_target`), null);
  const xPos = _num(ent(`sensor.${p}_toolhead_position_x`), null);
  const yPos = _num(ent(`sensor.${p}_toolhead_position_y`), null);
  const zPos = _num(ent(`sensor.${p}_toolhead_position_z`), null);
  const filename = _str(ent(`sensor.${p}_filename`), "");
  const mcuLoad = _num(ent(`sensor.${p}_mcu_load`), null);
  const memPct = _num(ent(`sensor.${p}_memory_used`), null);
  const runout = ent(`binary_sensor.${p}_e0_sensor`)?.state || null;
  const spoolIdRaw = _str(ent(`sensor.${p}_spool_id`), "");
  const spoolId = /^\d+$/.test(spoolIdRaw) ? Number(spoolIdRaw) : null;

  const isPrintActive = printState.includes("print") || printState === "running";
  const isPaused = printState.includes("pause");
  const isMcuOffMsg = /lost communication with mcu|unable to connect|mcu .* disconnected|printer is not ready/i.test(printerMsg);

  let kind = "offline";
  let stateLabel = "Pi Offline";
  let isFault = false;
  let faultDetail = "";

  if (online) {
    if (printState === "error") {
      kind = "error";
      stateLabel = "Error";
      isFault = true;
      faultDetail = printMsg || printerMsg || "Ender S1+ reported a print error.";
    } else if (isPrintActive) {
      if (klipperState === "shutdown" || klipperState === "error") {
        kind = "error";
        stateLabel = "Fault";
        isFault = true;
        faultDetail = printerMsg || "Klipper entered shutdown/error during an active print.";
      } else {
        kind = "printing";
        stateLabel = "Printing";
      }
    } else if (isPaused) {
      kind = "paused";
      stateLabel = "Paused";
    } else if (klipperState === "shutdown" && isMcuOffMsg) {
      kind = "psu_off";
      stateLabel = "PSU Off";
      isFault = false;
    } else if (klipperState === "error" || klipperState === "shutdown") {
      kind = "error";
      stateLabel = klipperState === "shutdown" ? "Shutdown" : "Error";
      isFault = true;
      faultDetail = printerMsg || `Klipper state is ${klipperState}.`;
    } else {
      kind = "idle";
      stateLabel = printState === "complete" ? "Complete" : (printState === "standby" || !printState ? "Ready" : printState);
    }
  }

  return {
    online,
    state: printState || klipperState || "offline",
    klipperState: klipperState || "offline",
    printerMsg,
    printMsg,
    kind,
    stateLabel,
    isFault,
    faultDetail,
    pct,
    layer,
    totalLayers,
    nozzle,
    nozzleUnit,
    nozzleTarget,
    bed,
    bedUnit,
    bedTarget,
    xPos,
    yPos,
    zPos,
    filename,
    mcuLoad,
    memPct,
    runout,
    spoolId,
  };
}

export function extractLiveEnderPrint(hass, prefix = "ender_s1_plus") {
  const snap = readEnderSnapshot(hass, prefix);
  if (snap.kind !== "printing" && snap.kind !== "paused") return null;
  const states = hass?.states || {};
  const p = prefix || "ender_s1_plus";
  const now = Date.now();
  const durMin = _num(states[`sensor.${p}_print_duration`], 0) || 0;
  const remHr = _num(states[`sensor.${p}_print_time_left`], 0) || _num(states[`sensor.${p}_slicer_print_time_left_estimate`], 0) || 0;
  const remMs = Math.max(0, Math.round(remHr * 3600 * 1000));
  const startMs = durMin > 0 ? now - Math.round(durMin * 60 * 1000) : now - 60000;
  const etaMs = remMs > 0 ? now + remMs : null;
  const durH = Math.floor(durMin / 60);
  const durM = Math.round(durMin % 60);
  const duration = durMin > 0 ? (durH > 0 ? `${durH}h ${durM}m` : `${durM}m`) : "";
  const cleanName = (snap.filename || "Active Ender Print").replace(/\.gcode$/i, "");
  return {
    id: "LIVE_ENDER",
    printer_id: "ender_s1_plus",
    isLive: true,
    isPaused: snap.kind === "paused",
    name: cleanName,
    status: snap.kind === "paused" ? "Paused" : "Printing",
    progress: snap.pct,
    curLayer: snap.layer || 0,
    totLayer: snap.totalLayers || 0,
    stage: snap.stateLabel,
    duration,
    weight_g: null,
    activeNozzle: "Ender",
    filament: snap.spoolId ? `Spool #${snap.spoolId}` : "Ender S1+",
    spool_id: snap.spoolId ? String(snap.spoolId) : "",
    start_ms: startMs,
    end_ms: now,
    eta_ms: etaMs,
    rem_ms: remMs,
  };
}

/**
 * Safe command permissions derived from readEnderSnapshot().
 * Homing is idle-only (CR-Touch over a paused part ruins the print).
 * FW Restart is only allowed when PSU is off or Klipper is faulted.
 * Cancel always requires two-tap confirmation; preheat/cooldown confirm mid-print.
 */
export function enderActionPermissions(snap) {
  const online = Boolean(snap?.online);
  const kind = snap?.kind || "offline";
  const isActive = kind === "printing" || kind === "paused";
  return {
    canPause: online && kind === "printing",
    canResume: online && kind === "paused",
    canCancel: online && isActive,
    canHome: online && kind === "idle",
    canFwRestart: kind === "psu_off" || kind === "error",
    canTempControl: online && kind !== "psu_off",
    needsTempConfirm: isActive,
    needsCancelConfirm: true,
  };
}

/**
 * Shared Ender Firmware Restart helper for card and modal.
 * Re-checks printer state before sending so it can never interrupt an active print.
 */
export async function sendEnderFirmwareRestart(
  hass,
  prefix = "ender_s1_plus",
  moonrakerUrl = SITE.moonrakerUrl,
  fetchImpl = (...args) => globalThis.fetch(...args),
) {
  const p = String(prefix || "ender_s1_plus").trim();
  const snap = readEnderSnapshot(hass, p);
  const perms = enderActionPermissions(snap);
  if (!perms.canFwRestart) {
    return {
      ok: false,
      blocked: true,
      via: "guard",
      message: "FW Restart is only allowed when the Ender PSU is off or Klipper is faulted",
    };
  }
  const btnEid = `button.${p}_firmware_restart`;
  if (hass?.states?.[btnEid] && typeof hass.callService === "function") {
    try {
      await hass.callService("button", "press", { entity_id: btnEid });
      return { ok: true, blocked: false, via: "ha", message: "Sent Firmware Restart to Klipper" };
    } catch (_) {
      // Fall through to Moonraker HTTP fallback.
    }
  }
  try {
    const mrBase = String(moonrakerUrl || SITE.moonrakerUrl).replace(/\/+$/, "");
    const r = await fetchImpl(`${mrBase}/printer/firmware_restart`, { method: "POST" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return { ok: true, blocked: false, via: "moonraker", message: "Sent Firmware Restart to Klipper" };
  } catch (err) {
    return {
      ok: false,
      blocked: false,
      via: "moonraker",
      message: `Firmware Restart failed (${err?.message || "check printer power"})`,
    };
  }
}

/**
 * Emergency stop helper with explicit feedback and Moonraker HTTP fallback.
 * If the HA button is missing or fails, POST /printer/emergency_stop directly.
 */
export async function sendEnderEmergencyStop(
  hass,
  prefix = "ender_s1_plus",
  moonrakerUrl = SITE.moonrakerUrl,
  fetchImpl = (...args) => globalThis.fetch(...args),
) {
  const p = String(prefix || "ender_s1_plus").trim();
  const btnEid = `button.${p}_emergency_stop`;
  if (hass?.states?.[btnEid] && typeof hass.callService === "function") {
    try {
      await hass.callService("button", "press", { entity_id: btnEid });
      return { ok: true, via: "ha", message: "E-Stop sent to Ender S1+" };
    } catch (_) {
      // Fall through to Moonraker HTTP fallback.
    }
  }
  try {
    const mrBase = String(moonrakerUrl || SITE.moonrakerUrl).replace(/\/+$/, "");
    const r = await fetchImpl(`${mrBase}/printer/emergency_stop`, { method: "POST" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return { ok: true, via: "moonraker", message: "E-Stop sent via Moonraker" };
  } catch (err) {
    return {
      ok: false,
      via: "none",
      message: `E-Stop FAILED (${err?.message || "unreachable"}) — cut printer power immediately!`,
    };
  }
}
