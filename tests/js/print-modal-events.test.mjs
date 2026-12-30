import assert from "node:assert/strict";

globalThis.window = globalThis.window || { location: { hostname: "127.0.0.1", protocol: "http:", origin: "http://127.0.0.1" } };

const eventsUrl = process.argv[2];
const telemetryUrl = process.argv[3];
assert.ok(eventsUrl && telemetryUrl, "Pass file URLs to print-modal-events.js and print-modal-telemetry.js");

const evMod = await import(eventsUrl);
const telMod = await import(telemetryUrl);

// 1. parseHaEventArchive
assert.equal(evMod.parseHaEventArchive(""), null);
assert.equal(evMod.parseHaEventArchive("{bad json"), null);

const sampleArchive = {
  v: 1,
  prefix: "x2d_00m00a000000000",
  captured_at: "2026-12-29T18:46:00+00:00",
  events: [
    { t: 1798557704000, e: "task_name", s: "From MakerLab", a: { ams_mapping: [{ ams: 0, tray: 1 }] } },
    { t: 1798558533000, e: "ams_1_tray_2", s: "Empty", a: { empty: true, active: false, state: 26 } },
    { t: 1798558951000, e: "bin:hms_errors", s: "on", a: { "1-Code": "HMS_0700_2100_0003_0002", "1-Error": "AMS A Slot 2 filament has run out and automatically switched." } },
    { t: 1798558952000, e: "active_tray", s: "Generic PLA", a: { ams_index: 0, tray_index: 0, color: "#161616FF" } },
  ],
  progress: [
    [1798558458000, 5, 2],
    [1798558920000, 8, 3],
  ],
  series: {
    left_nozzle_temperature: [
      [1798557704000, 428.0],
      [1798569954000, 428.2],
    ],
  },
};

const parsed = evMod.parseHaEventArchive(JSON.stringify(sampleArchive));
assert.ok(parsed);
assert.equal(parsed.events.length, 4);

// 2. archivedSeriesToTelemetry fallback
const telSeries = evMod.archivedSeriesToTelemetry(parsed, "x2d_00m00a000000000");
assert.ok(telSeries);
assert.equal(telSeries["sensor.x2d_00m00a000000000_left_nozzle_temperature"].length, 2);

// 3. buildHaEventLogView renders banner + filters cleanly
const printObj = {
  id: 148,
  start_ms: 1798557660000,
  end_ms: 1798569955000,
  events: [
    {
      type: "ams_auto_refill",
      at: "2026-12-29T15:42:30+00:00",
      pct: 8,
      layer: 3,
      from_slot: "tray_2",
      to_slot: "tray_1",
      from_spool_id: 12,
      to_spool_id: 33,
      hms: "0700_2100_0003_0002",
      summary: "AMS auto-refill: Tray 2 (#12) ran out at 8% L3 → switched to Tray 1 (#33)",
    },
  ],
};

const htmlAll = evMod.buildHaEventLogView({ p: printObj, archive: parsed, filter: "all", query: "" });
assert.ok(htmlAll.includes("AMS Auto-Refill"), "should render Auto-Refill banner");
assert.ok(htmlAll.includes("Tray 2 (#12)"), "should include outgoing tray & spool");
assert.ok(htmlAll.includes("Tray 1 (#33)"), "should include incoming tray & spool");
assert.ok(htmlAll.includes("HMS_0700_2100_0003_0002"), "should include raw HMS code");
assert.ok(htmlAll.includes("8% · L3"), "should correlate progress and layer at event timestamp");

const htmlHms = evMod.buildHaEventLogView({ p: printObj, archive: parsed, filter: "hms", query: "" });
assert.ok(htmlHms.includes("Showing <strong>1</strong> transition"), "HMS filter should narrow to 1 event");

const htmlMissing = evMod.buildHaEventLogView({ p: printObj, archive: null, filter: "all", query: "" });
assert.ok(htmlMissing.includes("No archived HA Event Timeline"), "missing archive should degrade cleanly");

// 4. Telemetry curves overlay REFILL marker
const view = telMod.buildModalTelemetryView({
  hass: { themes: { darkMode: true } },
  p: printObj,
  pc: { cols: ["#38BDF8"] },
  isEnderPrint: false,
  telCache: {
    winStart: 1798557600000,
    winEnd: 1798570000000,
    defs: {
      thermals: [{ id: "sensor.x2d_00m00a000000000_left_nozzle_temperature", name: "Left Nozzle", color: "#FF6B35", unit: "°F" }],
      fans: [],
      ams: [],
    },
    seriesData: telSeries,
  },
  telGroup: "thermals",
  telHidden: new Set(),
  stage: { clientWidth: 720, clientHeight: 420 },
});
assert.ok(view.hasAnyPts);
assert.ok(view.html.includes("REFILL T2→T1"), "telemetry SVG should overlay REFILL marker");

console.log("print-modal-events.test.mjs: ALL PASSED");
