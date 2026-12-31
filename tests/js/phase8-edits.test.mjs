import assert from "node:assert/strict";

const utilUrl = process.argv[2];
if (!utilUrl) {
  console.error("Usage: node tests/js/phase8-edits.test.mjs <util.js file url>");
  process.exit(2);
}

globalThis.window = { location: { hostname: "127.0.0.1", protocol: "http:", search: "" } };
const { mergeRowTagSelection, computeRequeueEstimate } = await import(utilUrl);

// FEL-10: row tag replacement preserves other tags
assert.deepEqual(
  mergeRowTagSelection(["Personal", "Favorite", "Gift"], "Personal", "Spare"),
  ["Spare", "Favorite", "Gift"]
);
assert.deepEqual(
  mergeRowTagSelection(["Personal", "Favorite", "Gift"], "Personal", ""),
  ["Favorite", "Gift"]
);
assert.deepEqual(
  mergeRowTagSelection([], "", "Personal"),
  ["Personal"]
);
assert.deepEqual(
  mergeRowTagSelection(["Personal", "Spare"], "Personal", "Spare"),
  ["Spare"]
);

// C-3: re-queue uses sliced total (or % scale) for failed/cancelled prints
const c3Sliced = computeRequeueEstimate({
  id: 105,
  status: "Cancelled",
  weight_g: 9.2,
  duration: "29m",
  duration_mins: 29,
  notes: "Cancelled at 42%, layer 21/50 (22.00g sliced total)",
});
assert.equal(c3Sliced.est_grams, 22);
assert.equal(c3Sliced.est_duration, "1h 9m");
assert.match(c3Sliced.notes, /sliced total/i);

const c3Pct = computeRequeueEstimate({
  id: 105,
  status: "Cancelled",
  weight_g: 9.2,
  duration: "29m",
  duration_mins: 29,
  notes: "Cancelled at 42%, layer 21/50",
});
assert.equal(c3Pct.est_grams, 21.9);
assert.equal(c3Pct.est_duration, "1h 9m");
assert.match(c3Pct.notes, /42%/);

const c3Success = computeRequeueEstimate({
  id: 108,
  status: "Success",
  weight_g: 42.5,
  duration: "1h 32m",
  duration_mins: 92,
  notes: "Clean print",
});
assert.equal(c3Success.est_grams, 42.5);
assert.equal(c3Success.est_duration, "1h 32m");
assert.equal(c3Success.notes, "Re-queued from Print #108");

console.log("phase8-edits.test.mjs: ALL PASSED");
