const mod = await import(process.argv[2]);
const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exit(1); } };

// 1. PSU off while Pi stays on -> psu_off (NOT ready, NOT fault!)
let s = mod.readEnderSnapshot({ states: {
  "sensor.ender_s1_plus_current_print_state": { state: "complete" },
  "sensor.ender_s1_plus_printer_state": { state: "shutdown" },
  "sensor.ender_s1_plus_printer_message": { state: "Lost communication with MCU 'mcu'\nPrinter is shutdown" },
}});
assert(s.kind === "psu_off" && !s.isFault && s.stateLabel === "PSU Off", "MCU lost while idle -> psu_off, not fault");

// 2. Real Klipper shutdown mid-print -> error + isFault
s = mod.readEnderSnapshot({ states: {
  "sensor.ender_s1_plus_current_print_state": { state: "printing" },
  "sensor.ender_s1_plus_printer_state": { state: "shutdown" },
  "sensor.ender_s1_plus_printer_message": { state: "Lost communication with MCU 'mcu'" },
}});
assert(s.kind === "error" && s.isFault, "MCU lost mid-print -> fault");

// 3. Print state error -> error + isFault
s = mod.readEnderSnapshot({ states: {
  "sensor.ender_s1_plus_current_print_state": { state: "error" },
  "sensor.ender_s1_plus_printer_state": { state: "ready" },
  "sensor.ender_s1_plus_current_print_message": { state: "Heater extruder not heating at expected rate" },
}});
assert(s.kind === "error" && s.isFault && s.faultDetail.includes("Heater"), "print error -> fault");

// 4. Printing -> extractLiveEnderPrint returns live job
const lp = mod.extractLiveEnderPrint({ states: {
  "sensor.ender_s1_plus_current_print_state": { state: "printing" },
  "sensor.ender_s1_plus_printer_state": { state: "ready" },
  "sensor.ender_s1_plus_filename": { state: "benchy.gcode" },
  "sensor.ender_s1_plus_progress": { state: "42" },
  "sensor.ender_s1_plus_print_duration": { state: "15" },
  "sensor.ender_s1_plus_print_time_left": { state: "0.5" },
}});
assert(lp && lp.id === "LIVE_ENDER" && lp.name === "benchy" && lp.progress === 42, "live ender print extracted");

// 5. Action permissions guard Home, FW Restart, Cancel and temp controls (UX-1, FEL-1, FEL-4, UX-4)
assert(typeof mod.enderActionPermissions === "function", "enderActionPermissions exported");
const mkHass = (ps, ks, msg = "") => ({
  states: {
    "sensor.ender_s1_plus_current_print_state": { state: ps },
    "sensor.ender_s1_plus_printer_state": { state: ks },
    ...(msg ? { "sensor.ender_s1_plus_printer_message": { state: msg } } : {}),
  },
});
const pIdle = mod.enderActionPermissions(mod.readEnderSnapshot(mkHass("standby", "ready")));
assert(pIdle.canHome === true && pIdle.canFwRestart === false && pIdle.canCancel === false && pIdle.needsTempConfirm === false && pIdle.canTempControl === true, "idle perms");

const pPrint = mod.enderActionPermissions(mod.readEnderSnapshot(mkHass("printing", "ready")));
assert(pPrint.canHome === false && pPrint.canFwRestart === false && pPrint.canPause === true && pPrint.canCancel === true && pPrint.needsTempConfirm === true && pPrint.needsCancelConfirm === true, "printing perms");

const pPaused = mod.enderActionPermissions(mod.readEnderSnapshot(mkHass("paused", "ready")));
assert(pPaused.canHome === false && pPaused.canFwRestart === false && pPaused.canResume === true && pPaused.canCancel === true && pPaused.needsTempConfirm === true && pPaused.needsCancelConfirm === true, "paused perms");

const pPsuOff = mod.enderActionPermissions(mod.readEnderSnapshot(mkHass("complete", "shutdown", "Lost communication with MCU 'mcu'")));
assert(pPsuOff.canHome === false && pPsuOff.canFwRestart === true && pPsuOff.canTempControl === false, "psu_off perms");

const pErr = mod.enderActionPermissions(mod.readEnderSnapshot(mkHass("error", "ready", "Heater fault")));
assert(pErr.canHome === false && pErr.canFwRestart === true, "error perms");

const pOff = mod.enderActionPermissions(mod.readEnderSnapshot({ states: {} }));
assert(pOff.canHome === false && pOff.canFwRestart === false && pOff.canTempControl === false && pOff.canCancel === false, "offline perms");

// 6. Shared FW restart helper refuses while printing/paused, works for psu_off/error, falls back to Moonraker
assert(typeof mod.sendEnderFirmwareRestart === "function", "sendEnderFirmwareRestart exported");
let calls = [];
let res = await mod.sendEnderFirmwareRestart(
  { ...mkHass("printing", "ready"), callService: async (...a) => { calls.push(a); } },
  "ender_s1_plus",
  "http://mr.local",
  async () => { calls.push(["fetch"]); return { ok: true }; },
);
assert(res.ok === false && res.blocked === true && calls.length === 0, "fw restart blocked while printing");

res = await mod.sendEnderFirmwareRestart(
  { ...mkHass("paused", "ready"), callService: async (...a) => { calls.push(a); } },
  "ender_s1_plus",
  "http://mr.local",
  async () => { calls.push(["fetch"]); return { ok: true }; },
);
assert(res.ok === false && res.blocked === true && calls.length === 0, "fw restart blocked while paused");

const mrHass = mkHass("complete", "shutdown", "Lost communication with MCU 'mcu'");
mrHass.states["button.ender_s1_plus_firmware_restart"] = { state: "unknown" };
mrHass.callService = async (dom, svc, data) => { calls.push([dom, svc, data]); };
res = await mod.sendEnderFirmwareRestart(mrHass, "ender_s1_plus", "http://mr.local", async () => { calls.push(["fetch"]); return { ok: true }; });
assert(res.ok === true && res.via === "ha" && calls.length === 1 && calls[0][2].entity_id === "button.ender_s1_plus_firmware_restart", "fw restart via HA button");

calls = [];
const mrOnly = mkHass("complete", "shutdown", "Lost communication with MCU 'mcu'");
res = await mod.sendEnderFirmwareRestart(mrOnly, "ender_s1_plus", "http://mr.local/", async (url, opt) => { calls.push([url, opt.method]); return { ok: true }; });
assert(res.ok === true && res.via === "moonraker" && calls[0][0] === "http://mr.local/printer/firmware_restart" && calls[0][1] === "POST", "fw restart Moonraker fallback");

calls = [];
const failHa = mkHass("error", "ready", "fault");
failHa.states["button.ender_s1_plus_firmware_restart"] = { state: "unknown" };
failHa.callService = async () => { throw new Error("boom"); };
res = await mod.sendEnderFirmwareRestart(failHa, "ender_s1_plus", "http://mr.local", async (url) => { calls.push(url); return { ok: true }; });
assert(res.ok === true && res.via === "moonraker" && calls.length === 1, "fw restart falls back when HA callService throws");


// 7. E-Stop helper gives explicit ok/fail result and falls back to Moonraker (fe-log-modals/V-2)
assert(typeof mod.sendEnderEmergencyStop === "function", "sendEnderEmergencyStop exported");
calls = [];
const esHa = { states: { "button.ender_s1_plus_emergency_stop": { state: "unknown" } }, callService: async (d, s, data) => { calls.push([d, s, data]); } };
res = await mod.sendEnderEmergencyStop(esHa, "ender_s1_plus", "http://mr.local", async () => { calls.push(["fetch"]); return { ok: true }; });
assert(res.ok === true && res.via === "ha" && calls.length === 1 && calls[0][2].entity_id === "button.ender_s1_plus_emergency_stop", "e-stop via HA");

calls = [];
const esMissing = { states: {} };
res = await mod.sendEnderEmergencyStop(esMissing, "ender_s1_plus", "http://mr.local/", async (url, opt) => { calls.push([url, opt.method]); return { ok: true }; });
assert(res.ok === true && res.via === "moonraker" && calls[0][0] === "http://mr.local/printer/emergency_stop" && calls[0][1] === "POST", "e-stop Moonraker fallback when entity missing");

calls = [];
const esThrow = { states: { "button.ender_s1_plus_emergency_stop": { state: "unknown" } }, callService: async () => { throw new Error("ws down"); } };
res = await mod.sendEnderEmergencyStop(esThrow, "ender_s1_plus", "http://mr.local", async (url) => { calls.push(url); return { ok: true }; });
assert(res.ok === true && res.via === "moonraker" && calls.length === 1, "e-stop Moonraker fallback when callService throws");

res = await mod.sendEnderEmergencyStop(esThrow, "ender_s1_plus", "http://mr.local", async () => { throw new Error("offline"); });
assert(res.ok === false && /power/i.test(res.message), "e-stop total failure tells user to cut power");

console.log("ender-state.js: all 7 behavioral checks passed");
