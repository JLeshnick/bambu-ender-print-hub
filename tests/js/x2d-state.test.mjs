import assert from "node:assert/strict";

globalThis.window ??= { location: { protocol: "http:", hostname: "127.0.0.1" }, addEventListener() {}, removeEventListener() {} };
globalThis.document ??= { getElementById: () => null, createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} }), body: { appendChild() {} } };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const [x2dUrl, enderUrl, utilUrl] = process.argv.slice(2);
const { readX2dSnapshot } = await import(x2dUrl);
const { extractLiveEnderPrint } = await import(enderUrl);
const { evaluateStackAlerts } = await import(utilUrl);

const P = "x2d_00m00a000000000";

// 1. All X2D entities unavailable -> offline, door unknown (never closed), humidity null
const unavailHass = {
  states: {
    [`binary_sensor.${P}_online`]: { state: "unavailable" },
    [`sensor.${P}_print_status`]: { state: "unavailable" },
    [`binary_sensor.${P}_door`]: { state: "unavailable" },
    [`sensor.${P}_ams_1_humidity`]: { state: "unavailable" },
  },
};
const offSnap = readX2dSnapshot(unavailHass, P);
assert.equal(offSnap.online, false);
assert.equal(offSnap.kind, "offline");
assert.equal(offSnap.stateLabel, "OFFLINE");
assert.equal(offSnap.doorState, "unknown");
assert.equal(offSnap.amsHumidity, null);
const offAlerts = evaluateStackAlerts(unavailHass, P);
assert.ok(offAlerts.some((a) => /X2D OFFLINE/i.test(a.title)), "offline X2D must raise alert");

// 2. Failed print_status -> failed (isFault=true), alert raised
const failHass = {
  states: {
    [`binary_sensor.${P}_online`]: { state: "on" },
    [`sensor.${P}_print_status`]: { state: "failed" },
    [`binary_sensor.${P}_door`]: { state: "off" },
    [`sensor.${P}_ams_1_humidity`]: { state: "19" },
  },
};
const failSnap = readX2dSnapshot(failHass, P);
assert.equal(failSnap.kind, "failed");
assert.equal(failSnap.isFault, true);
assert.equal(failSnap.doorState, "closed");
assert.equal(failSnap.amsHumidity, 19);
const failAlerts = evaluateStackAlerts(failHass, P);
assert.ok(failAlerts.some((a) => /X2D PRINT FAILED/i.test(a.title)), "failed X2D must raise alert");

// 3. Finish state -> finished / Done (no fault)
const doneSnap = readX2dSnapshot({
  states: {
    [`binary_sensor.${P}_online`]: { state: "on" },
    [`sensor.${P}_print_status`]: { state: "finish" },
  },
}, P);
assert.equal(doneSnap.kind, "finished");
assert.equal(doneSnap.stateLabel, "Done");
assert.equal(doneSnap.isFault, false);

// 4. Printing state -> printing
const runSnap = readX2dSnapshot({
  states: {
    [`binary_sensor.${P}_online`]: { state: "on" },
    [`sensor.${P}_print_status`]: { state: "running" },
    [`sensor.${P}_print_progress`]: { state: "64" },
  },
}, P);
assert.equal(runSnap.kind, "printing");
assert.equal(runSnap.progress, 64);

// 5. Minimal empty states object -> does not falsely fire X2D offline alert
assert.equal(evaluateStackAlerts({ states: {} }, P).length, 0);

// 6. UX-5: extractLiveEnderPrint returns duration, weight_g=null, activeNozzle, and eta_ms=null when rem_ms===0
const enderLive = extractLiveEnderPrint({
  states: {
    "sensor.ender_s1_plus_current_print_state": { state: "printing" },
    "sensor.ender_s1_plus_printer_state": { state: "ready" },
    "sensor.ender_s1_plus_progress": { state: "42" },
    "sensor.ender_s1_plus_print_duration": { state: "95" },
    "sensor.ender_s1_plus_print_time_left": { state: "0" },
    "sensor.ender_s1_plus_filename": { state: "Bracket.gcode" },
  },
});
assert.equal(enderLive.duration, "1h 35m");
assert.equal(enderLive.weight_g, null);
assert.equal(enderLive.activeNozzle, "Ender");
assert.equal(enderLive.rem_ms, 0);
assert.equal(enderLive.eta_ms, null, "eta_ms must be null when rem_ms is 0");

const enderWithEta = extractLiveEnderPrint({
  states: {
    "sensor.ender_s1_plus_current_print_state": { state: "printing" },
    "sensor.ender_s1_plus_printer_state": { state: "ready" },
    "sensor.ender_s1_plus_progress": { state: "42" },
    "sensor.ender_s1_plus_print_duration": { state: "30" },
    "sensor.ender_s1_plus_print_time_left": { state: "1.5" },
  },
});
assert.equal(enderWithEta.duration, "30m");
assert.ok(enderWithEta.rem_ms > 0 && enderWithEta.eta_ms > Date.now(), "eta_ms computed when rem_ms > 0");

console.log("x2d-state.test.mjs: PASS");
