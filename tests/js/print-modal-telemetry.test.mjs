globalThis.window = globalThis.window || { location: { hostname: "127.0.0.1", protocol: "http:", origin: "http://127.0.0.1" } };
const { buildModalTelemetryView } = await import(process.argv[2]);
const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exit(1); } };

const startMs = Date.UTC(2026, 11, 20, 12, 0, 0);
const endMs = startMs + 3600 * 1000;
const view = buildModalTelemetryView({
  hass: { themes: { darkMode: true }, states: {} },
  p: { start_ms: startMs, end_ms: endMs, isLive: false },
  pc: { name: "Test", cols: ["#00AE42"] },
  isEnderPrint: false,
  telCache: {
    winStart: startMs - 60000,
    winEnd: endMs + 60000,
    defs: {
      thermals: [{ id: "nozzle", name: "Nozzle", unit: "°F", color: "#FF6B35", axis: "left" }],
    },
    seriesData: {
      nozzle: [
        { ts: startMs, v: 400 },
        { ts: startMs + 1800 * 1000, v: 410 },
        { ts: endMs, v: 405 },
      ],
    },
  },
  telGroup: "thermals",
  telHidden: new Set(),
  stage: { clientWidth: 640 },
});

assert(view.hasAnyPts === true, "view reports points present");
assert(view.printEndMs === endMs, `buildModalTelemetryView must return printEndMs=${endMs}, got ${view.printEndMs}`);
console.log("print-modal-telemetry.js: all checks passed");
