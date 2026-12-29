/** Pure Bambu Lab X2D state & telemetry snapshot helper (mirrors core/ender-state.js). */
import { SITE } from "./site-config.js";

const _UNAVAIL = new Set(["", "unknown", "unavailable", "none", "offline"]);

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
 * Classifies X2D readiness into one of:
 *  - "offline"  : printer offline entity is off/unavailable, or print_status missing/unavailable/offline
 *  - "printing" : running or prepare
 *  - "paused"   : pause or paused
 *  - "failed"   : failed (isFault=true)
 *  - "finished" : finish
 *  - "idle"     : idle / standby / ready
 */
export function readX2dSnapshot(hass, prefix = SITE.bambuPrefix) {
  const states = hass?.states || {};
  const p = prefix || SITE.bambuPrefix;
  const onlineEnt = states[`binary_sensor.${p}_online`];
  const printEnt = states[`sensor.${p}_print_status`];
  const present = Boolean(onlineEnt || printEnt);

  const onlineRaw = String(onlineEnt?.state ?? "").trim().toLowerCase();
  const printStatusRaw = String(printEnt?.state ?? "").trim().toLowerCase();
  const onlineFlagOff = onlineEnt ? (onlineRaw === "off" || _UNAVAIL.has(onlineRaw)) : false;
  const statusMissing = _UNAVAIL.has(printStatusRaw);
  const online = Boolean(present && !onlineFlagOff && !statusMissing);

  const doorEnt = states[`binary_sensor.${p}_door`];
  const doorRaw = String(doorEnt?.state ?? "").trim().toLowerCase();
  const doorState = doorRaw === "on" ? "open" : (doorRaw === "off" ? "closed" : "unknown");

  const amsHumidity = _num(states[`sensor.${p}_ams_1_humidity`], null);
  const amsHumidityIndex = _str(states[`sensor.${p}_ams_1_humidity_index`], "");
  const progress = Math.max(0, Math.min(100, _num(states[`sensor.${p}_print_progress`], 0) ?? 0));

  let kind = "offline";
  let stateLabel = "OFFLINE";
  let isFault = false;
  let faultDetail = "";

  if (online) {
    if (printStatusRaw === "running" || printStatusRaw === "prepare") {
      kind = "printing";
      stateLabel = printStatusRaw === "prepare" ? "Preparing" : "Printing";
    } else if (printStatusRaw === "pause" || printStatusRaw === "paused") {
      kind = "paused";
      stateLabel = "Paused";
    } else if (printStatusRaw === "failed") {
      kind = "failed";
      stateLabel = "Failed";
      isFault = true;
      faultDetail = "X2D reported a failed print.";
    } else if (printStatusRaw === "finish") {
      kind = "finished";
      stateLabel = "Done";
    } else {
      kind = "idle";
      stateLabel = "Idle";
    }
  } else if (present) {
    faultDetail = onlineFlagOff
      ? "X2D is offline (unreachable over MQTT/Wi-Fi)."
      : "X2D print status telemetry is unavailable.";
  }

  return {
    present,
    online,
    status: printStatusRaw || "offline",
    kind,
    stateLabel,
    isFault,
    faultDetail,
    progress,
    doorState,
    doorOpen: doorState === "open",
    amsHumidity,
    amsHumidityIndex,
  };
}
