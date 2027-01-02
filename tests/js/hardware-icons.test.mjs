import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPlateIconSvg,
  checkHardwareMismatch,
  formatHardwareTooltip,
  inferNozzleStyle,
  inferPlateStyle,
  isPrinterActiveForHardware,
  nozzleIconSvg,
} from "../../ha-config/www/bambu-hub/core/hardware-icons.js";

test("inferPlateStyle classifies Glacier, Textured PEI, and Ender plates", () => {
  assert.equal(inferPlateStyle("BIQU CryoGrip Pro Glacier", "x2d"), "biqu_glacier");
  assert.equal(inferPlateStyle("Textured Plate", "x2d"), "bambu_textured_pei");
  assert.equal(inferPlateStyle("PEI", "ender_s1_plus"), "ender_pei");
  assert.equal(inferPlateStyle("Cool Plate SuperTack", "x2d"), "bambu_cool_plate");
  assert.equal(inferPlateStyle("Anything", "x2d", "biqu_frostbite"), "biqu_frostbite");
});

test("inferNozzleStyle classifies hardened, stainless, brass, highflow", () => {
  assert.equal(inferNozzleStyle("Bambu 0.4mm Hardened (Stock #1)", "x2d"), "nozzle_hardened");
  assert.equal(inferNozzleStyle("Bambu 0.2mm Stainless (FAH059)", "x2d"), "nozzle_stainless");
  assert.equal(inferNozzleStyle("Ender S1+ 0.4mm Brass", "ender_s1_plus"), "nozzle_brass");
});

test("buildPlateIconSvg and nozzleIconSvg return valid inline SVG markup", () => {
  const glacier = buildPlateIconSvg("biqu_glacier", { size: 18 });
  assert.ok(glacier.startsWith("<svg "));
  assert.ok(glacier.includes('width="18"'));
  assert.ok(glacier.includes("#3B7FA8"));

  const pei = buildPlateIconSvg("bambu_textured_pei", { size: 16 });
  assert.ok(pei.includes("#B4812E"));

  const noz = nozzleIconSvg("nozzle_brass", { size: 15 });
  assert.ok(noz.startsWith("<svg "));
  assert.ok(noz.includes('width="15"'));
});

test("formatHardwareTooltip includes usage stats and last print details", () => {
  const tip = formatHardwareTooltip({
    kind: "plate",
    name: "BIQU CryoGrip Pro Glacier",
    brand: "BIQU",
    spec: "257x257mm",
    slicer_bed_type: "Smooth PEI",
    notes: "Wash with dish soap",
    stats: {
      prints: 4,
      hours: 6.5,
      success_rate: 100,
      last_print_id: 165,
      last_print_name: "Twisted Planter",
      last_print_status: "Success",
      last_used: "2027-01-01T13:41:00-06:00",
    },
  });
  assert.ok(tip.includes("BIQU CryoGrip Pro Glacier"));
  assert.ok(tip.includes("4 prints · 6.5h · 100% ok"));
  assert.ok(tip.includes("Last Print: #165 · Twisted Planter (Success)"));
  assert.ok(tip.includes("Note: Wash with dish soap"));
});

test("isPrinterActiveForHardware blocks active/paused prints on X2D and Ender", () => {
  const hassActive = {
    states: {
      "sensor.x2d_00m00a000000000_print_status": { state: "running" },
      "sensor.ender_s1_plus_current_print_state": { state: "paused" },
    },
  };
  assert.equal(isPrinterActiveForHardware(hassActive, "x2d").active, true);
  assert.equal(isPrinterActiveForHardware(hassActive, "ender_s1_plus").active, true);

  const hassIdle = {
    states: {
      "sensor.x2d_00m00a000000000_print_status": { state: "finish" },
      "sensor.ender_s1_plus_current_print_state": { state: "standby" },
    },
  };
  assert.equal(isPrinterActiveForHardware(hassIdle, "x2d").active, false);
  assert.equal(isPrinterActiveForHardware(hassIdle, "ender_s1_plus").active, false);
});

test("checkHardwareMismatch flags plate and nozzle mismatches cleanly", () => {
  const hass = {
    states: {
      "sensor.x2d_00m00a000000000_print_bed_type": { state: "textured_plate" },
      "sensor.x2d_00m00a000000000_left_nozzle_size": { state: "0.6" },
      "sensor.x2d_00m00a000000000_right_nozzle_size": { state: "0.4" },
    },
  };
  const installed = {
    "x2d:plate": { name: "BIQU CryoGrip Pro Glacier", slicer_bed_type: "Cool Plate / Smooth PEI" },
    "x2d:left": { name: "Bambu 0.4mm Hardened (Stock #1)", nozzle_size_mm: "0.4" },
    "x2d:right": { name: "Bambu 0.4mm Hardened (Stock #2)", nozzle_size_mm: "0.4" },
  };
  const mm = checkHardwareMismatch(hass, installed);
  assert.equal(mm.hasMismatch, true);
  assert.ok(mm.plateMismatch.includes("Textured Plate"));
  assert.ok(mm.leftNozzleMismatch.includes("0.6mm"));
  assert.equal(mm.rightNozzleMismatch, "");

  // Matching plate & nozzles -> no mismatch
  const okHass = {
    states: {
      "sensor.x2d_00m00a000000000_print_bed_type": { state: "supertack_plate" },
      "sensor.x2d_00m00a000000000_left_nozzle_size": { state: "0.4" },
      "sensor.x2d_00m00a000000000_right_nozzle_size": { state: "0.4" },
    },
  };
  assert.equal(checkHardwareMismatch(okHass, installed).hasMismatch, false);
});
