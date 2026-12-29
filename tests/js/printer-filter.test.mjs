import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const pfPath = process.argv[2];
const eaPath = process.argv[3];
const pf = await import(pfPath);
const ea = await import(eaPath);

// Minimal localStorage + event target shims for Node
const store = new Map();
const listeners = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
  }
};
globalThis.addEventListener = (t, fn) => {
  if (!listeners.has(t)) listeners.set(t, new Set());
  listeners.get(t).add(fn);
};
globalThis.removeEventListener = (t, fn) => listeners.get(t)?.delete(fn);
globalThis.dispatchEvent = (ev) => {
  for (const fn of listeners.get(ev.type) || []) fn(ev);
  return true;
};

// 1. Normalization
assert.equal(pf.normalizePrinterId("ender"), "ender_s1_plus");
assert.equal(pf.normalizePrinterId("S1+"), "ender_s1_plus");
assert.equal(pf.normalizePrinterId("Ender 3 S1 Plus"), "ender_s1_plus");
assert.equal(pf.normalizePrinterId(""), "x2d");
assert.equal(pf.normalizePrinterId("unknown"), "x2d");
assert.equal(pf.normalizePrinterFilter("both"), "all");
assert.equal(pf.normalizePrinterFilter("S1+"), "ender_s1_plus");
assert.equal(pf.normalizePrinterFilter("bambu"), "x2d");

// 2. Reactive persistence + event broadcast
const seen = [];
const unsub = pf.onPrinterFilterChange((f) => seen.push(f));
assert.equal(pf.getPrinterFilter(), "all");
assert.equal(pf.setPrinterFilter("S1+"), "ender_s1_plus");
assert.equal(pf.getPrinterFilter(), "ender_s1_plus");
assert.equal(pf.matchesPrinterFilter("ender_s1_plus"), true);
assert.equal(pf.matchesPrinterFilter("x2d"), false);
assert.equal(pf.setPrinterFilter("all"), "all");
assert.equal(pf.matchesPrinterFilter("x2d"), true);
assert.equal(pf.matchesPrinterFilter("ender_s1_plus"), true);
assert.deepEqual(seen, ["ender_s1_plus", "all"]);
unsub();
pf.setPrinterFilter("x2d");
assert.deepEqual(seen, ["ender_s1_plus", "all"]);

// 3. Labels & pill HTML
assert.equal(pf.printerFilterLabel("x2d"), "X2D");
assert.equal(pf.printerFilterLabel("ender_s1_plus"), "S1+");
assert.equal(pf.printerFilterLabel("ender_s1_plus", true), "Ender 3 S1 Plus");
const html = pf.printerFilterPillsHtml("ender_s1_plus");
assert.match(html, /data-printer-filter="ender_s1_plus" aria-pressed="true"/);
assert.match(html, />All</);
assert.match(html, />X2D</);
assert.match(html, />S1\+</);

// 4. Ender asset manifest & frame indices + verify every WebP file exists on disk
assert.equal(ea.enderZFrameIndex(0), 0);
assert.equal(ea.enderZFrameIndex(1), 0);
assert.equal(ea.enderZFrameIndex(50), 3);
assert.equal(ea.enderZFrameIndex(99), 5);
assert.equal(ea.enderZFrameIndex(100), 5);
assert.equal(ea.enderXyFrameIndex(0), 0);
assert.equal(ea.enderXyFrameIndex(150), 3);
assert.equal(ea.enderXyFrameIndex(300), 5);
assert.equal(
  ea.enderZFrameUrl(100, "/local/bambu-hub-dev/assets/"),
  "/local/bambu-hub-dev/assets/ender-z-5.webp"
);
const eaFsPath = eaPath.startsWith("file://") ? new URL(eaPath).pathname : eaPath;
const assetsDir = path.resolve(path.dirname(eaFsPath), "..", "assets");
const files = ea.allEnderAssetFiles();
assert.equal(files.length, 14);
for (const f of files) {
  const full = path.join(assetsDir, f);
  assert.ok(fs.existsSync(full), `missing asset ${full}`);
  assert.ok(fs.statSync(full).size > 1000, `suspiciously small asset ${full}`);
}


// 5. Analytics custom date Span filter works for All (d-only stack_stats rows) and X2D/S1+ (d + date) (STAT-1)
assert.equal(typeof pf.sliceDailyHistory, "function", "sliceDailyHistory exported");
const pyRows = [
  { d: "2026-11-28", ts: 1, grams: 10, hours: 1, cost: 0.2, ok: 1, fail: 0, canc: 0 },
  { d: "2026-12-01", ts: 2, grams: 20, hours: 2, cost: 0.4, ok: 1, fail: 0, canc: 0 },
  { d: "2026-12-15", ts: 3, grams: 30, hours: 3, cost: 0.6, ok: 1, fail: 0, canc: 0 },
  { d: "2026-12-28", ts: 4, grams: 40, hours: 4, cost: 0.8, ok: 1, fail: 0, canc: 0 },
];
const jsRows = pyRows.map((r) => ({ ...r, date: r.d }));
assert.deepEqual(pf.sliceDailyHistory(pyRows, -1, "2026-12-01", "2026-12-28").map((r) => r.d), ["2026-12-01", "2026-12-15", "2026-12-28"], "All (d-only) From+To");
assert.deepEqual(pf.sliceDailyHistory(pyRows, -1, "", "2026-12-01").map((r) => r.d), ["2026-11-28", "2026-12-01"], "All (d-only) To-only");
assert.deepEqual(pf.sliceDailyHistory(pyRows, -1, "2026-12-15", "").map((r) => r.d), ["2026-12-15", "2026-12-28"], "All (d-only) From-only");
assert.deepEqual(pf.sliceDailyHistory(jsRows, -1, "2026-12-01", "2026-12-15").map((r) => r.d), ["2026-12-01", "2026-12-15"], "X2D/S1+ (d+date) From+To");
assert.deepEqual(pf.sliceDailyHistory([{ grams: 5 }, ...pyRows], -1, "", "2026-12-01").map((r) => r.d), ["2026-11-28", "2026-12-01"], "Missing date dropped when bound set");
assert.equal(pf.sliceDailyHistory(pyRows, 2).length, 2, "Rolling window slice");

console.log("printer-filter.js & ender-assets.js: all behavioral checks passed");
