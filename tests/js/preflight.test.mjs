const mod = await import(process.argv[2]);
const P = "x2d";
const base = () => ({ states: {
  [`sensor.${P}_print_status`]: { state: "finish" },
  [`binary_sensor.${P}_door`]: { state: "off" },
  "binary_sensor.x2d_nozzle_size_mismatch": { state: "off" },
  "input_boolean.x2d_bed_occupied": { state: "on" },
  "sensor.spoolman_inventory_stats": { state: "5", attributes: { tray_slots: [
    { key: "tray_1", empty: false, material: "PLA", color: "#00FF00", colors: [] },
    { key: "tray_2", empty: false, material: "PLA", color: "#0000FF", colors: [] },
    { key: "tray_3", empty: true }, { key: "tray_4", empty: true }, { key: "external_2", empty: true } ] } },
  [`sensor.${P}_ams_1_tray_1`]: { state: "PLA", attributes: { type: "PLA", color: "#00FF00FF" } },
  [`sensor.${P}_ams_1_tray_2`]: { state: "PLA", attributes: { type: "PLA", color: "#0000FFFF" } },
  [`sensor.${P}_ams_1_tray_3`]: { state: "Empty", attributes: { empty: true } },
  [`sensor.${P}_ams_1_tray_4`]: { state: "Empty", attributes: { empty: true } },
  [`sensor.${P}_externalspool2_external_spool`]: { state: "Empty", attributes: { empty: true } },
}});
const assert = (c, m) => { if (!c) { console.error("FAIL", m); process.exit(1); } };
let h = base(); let pf = mod.computePreflight(h, P);
assert(!pf.ready && pf.checks.find(c=>c.key==="bed").ok === false && pf.bedSource === "server", "bed occupied blocks");
h.states["input_boolean.x2d_bed_occupied"].state = "off"; pf = mod.computePreflight(h, P);
assert(pf.ready, "all clear -> ready " + JSON.stringify(pf.checks));
h.states[`sensor.${P}_ams_1_tray_2`].attributes.color = "#00FF00FF"; pf = mod.computePreflight(h, P);
assert(pf.checks.find(c=>c.key==="ams").ok === false, "green in blue slot -> AMS conflict");
delete h.states["input_boolean.x2d_bed_occupied"]; pf = mod.computePreflight(h, P, { fallbackBedOccupied: false, amsConflicts: 0 });
assert(pf.bedSource === "browser" && pf.ready, "--dev fallback uses browser tracker");
pf = mod.computePreflight(h, P); assert(pf.checks.find(c=>c.key==="bed").ok === null && !pf.ready, "no helper + no fallback -> unknown, not ready");
h.states[`sensor.${P}_print_status`].state = "running"; pf = mod.computePreflight(h, P);
assert(pf.printing && !pf.ready, "printing never ready");
assert(mod.preflightPillsHtml(pf).includes("PRINTING"), "pill html");
h = base(); h.states["sensor.spoolman_inventory_stats"].state = "unavailable"; h.states["input_boolean.x2d_bed_occupied"].state="off";
pf = mod.computePreflight(h, P); assert(pf.checks.find(c=>c.key==="ams").ok === null, "spoolman down -> stale");
h = base(); h.states["input_boolean.x2d_bed_occupied"].state = "off"; h.states[`sensor.${P}_print_status`].state = "unavailable";
pf = mod.computePreflight(h, P); assert(!pf.ready && pf.unknown >= 1 && pf.checks.find(c=>c.key==="printer")?.ok === null, "unavailable print_status must never be ready");
console.log("preflight.js: all 9 behavioral checks passed");
