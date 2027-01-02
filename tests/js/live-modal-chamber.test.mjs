import assert from "node:assert/strict";
import test from "node:test";

if (!globalThis.window) {
  globalThis.window = {
    location: { hostname: "192.168.1.20", protocol: "http:", href: "http://192.168.1.20:8123/" },
  };
}

const {
  extractLivePrint,
  formatBedType,
  getLiveBedType,
} = await import("../../ha-config/www/bambu-hub/core/util.js");
const { projectChamberBedSvgY } = await import("../../ha-config/www/bambu-hub/core/chamber-live-3d.js");

const P = "x2d_00m00a000000000";

test("formatBedType formats Bambu bed slugs cleanly", () => {
  assert.equal(formatBedType("supertack_plate"), "Cool Plate SuperTack");
  assert.equal(formatBedType("textured_plate"), "Textured PEI Plate");
  assert.equal(formatBedType("unknown"), "");
  assert.equal(formatBedType(""), "");
  assert.equal(formatBedType("custom_satin_plate"), "Custom Satin Plate");
});

test("getLiveBedType prefers active_bed_type then print_bed_type then bed_type", () => {
  assert.equal(
    getLiveBedType({ states: { [`sensor.${P}_print_bed_type`]: { state: "supertack_plate" } } }, P),
    "supertack_plate"
  );
  assert.equal(
    getLiveBedType({
      states: {
        [`sensor.${P}_active_bed_type`]: { state: "unknown" },
        [`sensor.${P}_print_bed_type`]: { state: "textured_plate" },
        [`sensor.${P}_bed_type`]: { state: "cool_plate" },
      },
    }, P),
    "textured_plate"
  );
});

test("extractLivePrint populates bed, nozzles, and liveTrays from HA states", () => {
  const hass = {
    states: {
      [`sensor.${P}_print_status`]: { state: "running" },
      [`sensor.${P}_task_name`]: { state: "Kleine_Drawer(2)_Middle", attributes: { ams_mapping: [{ ams: 0, tray: 0 }] } },
      [`sensor.${P}_print_progress`]: { state: "74" },
      [`sensor.${P}_current_layer`]: { state: "527" },
      [`sensor.${P}_total_layer_count`]: { state: "729" },
      [`sensor.${P}_current_stage`]: { state: "printing" },
      [`sensor.${P}_remaining_time`]: { state: "1.2", attributes: { unit_of_measurement: "h" } },
      [`sensor.${P}_print_weight`]: { state: "200.31", attributes: { "AMS 1 Tray 1": 200.31 } },
      [`sensor.${P}_active_nozzle`]: { state: "left" },
      [`sensor.${P}_left_nozzle_size`]: { state: "0.4" },
      [`sensor.${P}_left_nozzle_type`]: { state: "hardened_steel" },
      [`sensor.${P}_right_nozzle_size`]: { state: "0.4" },
      [`sensor.${P}_right_nozzle_type`]: { state: "hardened_steel" },
      [`sensor.${P}_print_bed_type`]: { state: "supertack_plate" },
      [`sensor.${P}_active_tray`]: { state: "Generic PLA", attributes: { ams_index: 0, tray_index: 0, color: "#FFFFFFFF", name: "Generic PLA" } },
      [`sensor.${P}_ams_1_tray_1`]: { state: "Generic PLA", attributes: { color: "#FFFFFFFF", name: "Generic PLA" } },
    },
  };
  const live = extractLivePrint(hass, P);
  assert.ok(live);
  assert.equal(live.bed_raw, "supertack_plate");
  assert.equal(live.bed, "Cool Plate SuperTack");
  assert.equal(live.left_nozzle, "0.4mm Hardened Steel");
  assert.equal(live.right_nozzle, "0.4mm Hardened Steel");
  assert.equal(live.liveTrays.length, 1);
  assert.equal(live.liveTrays[0].slot_key, "tray_1");
  assert.equal(live.liveTrays[0].grams, 200.31);
  assert.equal(live.left_g, 200.31);
});

test("projectChamberBedSvgY locks z=0 to nozzle tip and scales 0..256mm monotonically", () => {
  const y0 = projectChamberBedSvgY(0);
  const y126 = projectChamberBedSvgY(126.4);
  const y256 = projectChamberBedSvgY(256);
  assert.ok(y0 >= 885 && y0 <= 889, `expected y0 near 886-888, got ${y0}`);
  assert.ok(y126 > y0 + 100, `expected y126 well below y0, got ${y126}`);
  assert.ok(y256 > y126 + 100 && y256 < 1248, `expected y256 above camera pill, got ${y256}`);
});
