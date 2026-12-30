import assert from "node:assert/strict";

const modUrl = process.argv[2];
if (!modUrl) {
  console.error("Usage: node tests/js/phase8-viewer.test.mjs <gcode-parse.js file url>");
  process.exit(2);
}

const { parseGcodeSegments, simplifyGcodeSegments, FEATURE_COLORS } = await import(modUrl);

// FEL-18: Bambu-style "; FEATURE: Outer wall" sets feature to "outer" (orange), not "other" (grey)
const featRes = parseGcodeSegments([
  "M83",
  "G0 X0 Y0 Z0.2",
  "; FEATURE: Outer wall",
  "G1 X20 Y0 E1.0",
  "; TYPE: Sparse infill",
  "G1 X20 Y20 E1.0",
  "; FEATURE: Inner wall",
  "G1 X0 Y20 E1.0",
].join("\n"));
assert.equal(featRes.segs.length, 3);
assert.equal(featRes.segs[0][6], "outer");
assert.deepEqual(FEATURE_COLORS[featRes.segs[0][6]], [1.0, 0.55, 0.1]);
assert.equal(featRes.segs[1][6], "infill");
assert.equal(featRes.segs[2][6], "inner");

// FEL-17: Full-circle G3 arc emits smooth segments (never 0) and updates bounds
const cylRes = parseGcodeSegments([
  "M83",
  "; CHANGE_LAYER",
  "; FEATURE: Outer wall",
  "G0 X10 Y0 Z0.2",
  "G3 X10 Y0 I-10 J0 E2.5",
].join("\n"));
assert.ok(cylRes.segs.length >= 20, `expected >=20 arc segments, got ${cylRes.segs.length}`);
assert.equal(cylRes.layerSegEnds.length, 1);
assert.ok(cylRes.bounds.minX < -9.5 && cylRes.bounds.maxX > 9.5);
assert.ok(cylRes.bounds.minY < -9.5 && cylRes.bounds.maxY > 9.5);

// FEL-17: Non-extruding G3 spiral arc updates position & Z so next wall starts at the new point
const spiralRes = parseGcodeSegments([
  "M83",
  "G0 X80 Y10 Z0.2",
  "G3 X90 Y20 Z0.6 I0 J10",
  "G1 X90 Y40 E1.0",
].join("\n"));
assert.equal(spiralRes.segs.length, 1);
assert.equal(spiralRes.segs[0][0], 90);
assert.equal(spiralRes.segs[0][1], 20);
assert.ok(Math.abs(spiralRes.segs[0][2] - 0.6) < 1e-6);

// FEL-17: Quarter-circle G2 corner connects seamlessly to following G1 move
const cornerRes = parseGcodeSegments([
  "M83",
  "G0 X80 Y10 Z0.2",
  "G2 X90 Y0 I0 J-10 E0.8",
  "G1 X90 Y-20 E1.0",
].join("\n"));
assert.ok(cornerRes.segs.length >= 5);
const lastArc = cornerRes.segs[cornerRes.segs.length - 2];
const nextWall = cornerRes.segs[cornerRes.segs.length - 1];
assert.ok(Math.abs(lastArc[3] - nextWall[0]) < 1e-4);
assert.ok(Math.abs(lastArc[4] - nextWall[1]) < 1e-4);

// 8-digit RGBA Bambu filament_colour + layer_height/line_width metadata parsing
const metaRes = parseGcodeSegments([
  "; filament_colour = #7C4B00FF;#AE835B;#F72323FF",
  "; layer_height = 0.12",
  "; line_width = 0.42",
  "M83",
  "G0 X0 Y0 Z0.12",
  "G1 X10 Y0 E0.5",
].join("\n"));
assert.deepEqual(metaRes.gcodePaletteHex, ["#7C4B00", "#AE835B", "#F72323"]);
assert.equal(metaRes.layerHeight, 0.12);
assert.equal(metaRes.lineWidth, 0.42);

// Dense sub-mm print simplification keeps layer count & endpoints intact while fitting budget
const denseLines = ["M83", "; CHANGE_LAYER"];
for (let i = 0; i <= 500; i++) {
  denseLines.push(`G1 X${(i * 0.1).toFixed(2)} Y0 Z0.12 E0.01`);
}
const denseRaw = parseGcodeSegments(denseLines.join("\n"));
assert.equal(denseRaw.segs.length, 500);
const simp = simplifyGcodeSegments(denseRaw, 150);
assert.equal(simp.simplified, true);
assert.ok(simp.segs.length <= 150, `expected <=150 segs after simplify, got ${simp.segs.length}`);
assert.equal(simp.segs[0][0], 0);
assert.ok(Math.abs(simp.segs[simp.segs.length - 1][3] - 50) < 1e-4);
assert.equal(simp.layerSegEnds.length, 1);

// X2D physical nozzle mapping (filament_nozzle_map / filament_map) so AMS slot 3 (M620 S3A) maps to Left Nozzle 0
const nozRes = parseGcodeSegments([
  "; filament_nozzle_map = 0,0,0,0,0,0",
  "M83",
  "M620 S3A H-1 B",
  "G0 X0 Y0 Z0.2",
  "G1 X10 Y0 E0.5",
].join("\n"));
assert.deepEqual(nozRes.filamentNozzleMap, [0, 0, 0, 0, 0, 0]);
assert.equal(nozRes.filamentNozzleMap[nozRes.segs[0][7]], 0);

const dualMapRes = parseGcodeSegments([
  "; filament_map = 2,1",
  "M83",
  "M620 S0A",
  "G0 X0 Y0 Z0.2",
  "G1 X10 Y0 E0.5",
  "M620 S1A",
  "G1 X10 Y10 E0.5",
].join("\n"));
assert.deepEqual(dualMapRes.filamentNozzleMap, [1, 0]);
assert.equal(dualMapRes.filamentNozzleMap[dualMapRes.segs[0][7]], 1);
assert.equal(dualMapRes.filamentNozzleMap[dualMapRes.segs[1][7]], 0);

console.log("phase8-viewer.test.mjs: ALL PASSED");
