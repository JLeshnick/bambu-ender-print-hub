import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Minimal browser shims for importing hub ES modules in Node.
const _store = new Map();
const _listeners = new Map();
globalThis.localStorage = {
  getItem: (k) => (_store.has(k) ? _store.get(k) : null),
  setItem: (k, v) => _store.set(k, String(v)),
  removeItem: (k) => _store.delete(k),
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
  }
};
globalThis.window = {
  location: { hostname: "127.0.0.1", protocol: "http:", origin: "http://127.0.0.1", pathname: "/3d-printing/analytics" },
  addEventListener: (t, fn) => {
    if (!_listeners.has(t)) _listeners.set(t, new Set());
    _listeners.get(t).add(fn);
  },
  removeEventListener: (t, fn) => _listeners.get(t)?.delete(fn),
  dispatchEvent: (ev) => {
    for (const fn of _listeners.get(ev.type) || []) fn(ev);
    return true;
  },
};
globalThis.addEventListener = globalThis.window.addEventListener;
globalThis.removeEventListener = globalThis.window.removeEventListener;
globalThis.dispatchEvent = globalThis.window.dispatchEvent;
globalThis.HTMLElement = class HTMLElement {
  constructor() { this.shadowRoot = null; this.style = {}; }
  attachShadow() { this.shadowRoot = { innerHTML: "", getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} }; return this.shadowRoot; }
};
globalThis.document = {
  hidden: false,
  querySelector: () => null,
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, appendChild() {}, remove() {}, setAttribute() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
};

const root = process.cwd();
const coreUrl = (rel) => pathToFileURL(path.resolve(root, "ha-config/www/bambu-hub", rel)).href;

const statsPath = process.argv[2];
const tlPath = process.argv[3];
if (!statsPath || !tlPath) {
  console.error("Usage: node tests/js/phase7-stats.test.mjs <stats.json> <timeline.json>");
  process.exit(2);
}

const stats = JSON.parse(fs.readFileSync(statsPath, "utf8"));
const tl = JSON.parse(fs.readFileSync(tlPath, "utf8"));

// 1. Verify top-level contract keys between stack_stats.py and cards
for (const key of ["total_prints", "success_rate", "total_grams", "daily_history", "filament_stats", "material_stats", "nozzle_usage", "tag_stats", "by_printer"]) {
  assert.ok(key in stats, `stack_stats.py missing key: ${key}`);
}
assert.ok(Array.isArray(tl.prints) && tl.prints.length >= 6, `expected >= 6 timeline prints, got ${tl.prints?.length}`);
for (const p of tl.prints) {
  for (const key of ["id", "printer_id", "name", "status", "start_ms", "end_ms", "weight_g", "color", "colors", "spools", "snapshot_url", "pauses"]) {
    assert.ok(key in p, `timeline print missing key: ${key}`);
  }
}

// 2. Shared calendar-day window helper & persisted span store (STAT-2, STAT-22)
const spanMod = await import(coreUrl("core/analytics-span.js"));
const fixedNow = new Date(2026, 11, 28, 12, 0, 0, 0).getTime(); // 2026-12-28 12:00 local
const win7 = spanMod.resolveWindow(7, "", "", fixedNow);
const expectedStart = new Date(2026, 11, 22, 0, 0, 0, 0).getTime(); // Dec 22 00:00 (7 calendar days: 22..28)
const expectedEnd = new Date(2026, 11, 28, 23, 59, 59, 999).getTime();
assert.equal(win7.startMs, expectedStart, "7D window must start at Dec 22 00:00 local");
assert.equal(win7.endMs, expectedEnd, "7D window must end at Dec 28 23:59:59.999 local");

// A print late on Dec 21 is excluded from 7D calendar window; one on Dec 22 00:05 is included
const lateDec21 = new Date(2026, 11, 21, 22, 0, 0, 0).getTime();
const earlyDec22 = new Date(2026, 11, 22, 0, 5, 0, 0).getTime();
assert.equal(lateDec21 >= win7.startMs && lateDec21 <= win7.endMs, false, "Dec 21 22:00 must be outside 7D");
assert.equal(earlyDec22 >= win7.startMs && earlyDec22 <= win7.endMs, true, "Dec 22 00:05 must be inside 7D");

// Persisted span store survives simulated card rebuild (STAT-22)
const seenSpans = [];
const unsub = spanMod.onAnalyticsSpanChange((s) => seenSpans.push(s));
spanMod.setAnalyticsSpan({ rangeDays: 7, dateFrom: "", dateTo: "" });
assert.deepEqual(spanMod.getAnalyticsSpan(), { rangeDays: 7, dateFrom: "", dateTo: "" });
assert.equal(seenSpans.length, 1);
assert.equal(spanMod.formatSpanLabel(0, "", "", "x2d"), "X2D · ALL TIME");
assert.equal(spanMod.formatSpanLabel(0, "", "", "all"), "ALL TIME");
assert.equal(spanMod.formatSpanLabel(7, "", "", "ender_s1_plus"), "S1+ · LAST 7D");
unsub();

// 3. Material detection & reliabilityMatrix (STAT-3)
const utilMod = await import(coreUrl("core/util.js"));
const chartsMod = await import(coreUrl("core/charts.js"));
const colorMod = await import(coreUrl("core/color.js"));
const breakdownMod = await import(coreUrl("cards/breakdown.js"));

assert.equal(utilMod.detectMaterial("Polymaker Space Gray"), "Other", "Space must not match PA");
assert.equal(utilMod.detectMaterial("Polymaker Panchroma Matte"), "Other", "Panchroma must not match PA");
assert.equal(utilMod.detectMaterial("Hatchbox Matte Black"), "Other");
assert.equal(utilMod.detectMaterial("Bambu PA6-CF"), "PA");
assert.equal(utilMod.detectMaterial("Bambu PAHT-CF"), "PA");
assert.equal(utilMod.detectMaterial("PA12"), "PA");
assert.equal(utilMod.detectMaterial("Polymaker PLA Pro"), "PLA");
assert.equal(utilMod.detectMaterial("Bambu PETG-CF"), "PETG-CF");

const rm = chartsMod.reliabilityMatrix(tl.prints, utilMod.detectMaterial);
const rmByMat = Object.fromEntries(rm.map((r) => [r.material, r]));
assert.ok(rmByMat.PLA && rmByMat.PLA.fail === 2, `expected PLA fail=2 (MultiMat Fail + Retry B), got ${JSON.stringify(rmByMat.PLA)}`);
assert.ok(rmByMat.PETG && rmByMat.PETG.fail === 1, `expected PETG fail=1, got ${JSON.stringify(rmByMat.PETG)}`);
assert.equal(rmByMat.PA, undefined, "Ender 'Polymaker Space Gray' must use spools[].material=PLA, not PA");
assert.equal(rmByMat.TPU?.rate, null, "cancelled-only TPU must have null reliability rate");

// STAT-20 JS helper matches Python _is_spool_loaded
const apiMod = await import(coreUrl("core/api.js"));
assert.equal(apiMod.isSpoolLocationLoaded("Dry Box", ""), false);
assert.equal(apiMod.isSpoolLocationLoaded("Unassigned", ""), false);
assert.equal(apiMod.isSpoolLocationLoaded("AMS 1 Tray 2", ""), true);
assert.equal(apiMod.isSpoolLocationLoaded("Ender S1+ - Spool Holder", ""), true);
assert.equal(apiMod.isSpoolLocationLoaded("Dry Box", "sensor.x2d_ams_1_tray_1"), true);

// 4. Color waffle splits multi-color prints by spool grams (STAT-5)
const mmPrint = tl.prints.find((p) => p.name === "MultiMat Fail");
assert.ok(mmPrint, "missing MultiMat Fail print");
const cw = chartsMod.colorWaffle([mmPrint], colorMod.colorFamily);
const cwByFam = Object.fromEntries(cw.list.map((r) => [r.family, r]));
assert.ok(cwByFam.White && Math.abs(cwByFam.White.grams - 95) < 0.5, `expected ~95g White, got ${JSON.stringify(cwByFam.White)}`);
assert.ok(cwByFam.Red && Math.abs(cwByFam.Red.grams - 5) < 0.5, `expected ~5g Red, got ${JSON.stringify(cwByFam.Red)}`);

// 5. Nozzle side comparison uses left_g / right_g for X2D only (STAT-4)
assert.equal(typeof breakdownMod.computeX2dNozzleSides, "function", "computeX2dNozzleSides exported");
const sides = breakdownMod.computeX2dNozzleSides(tl.prints);
assert.equal(sides.right.prints, 1, `expected right side prints=1 (only MultiMat Fail), got ${sides.right.prints}`);
assert.equal(sides.right.grams, 5, `expected right side grams=5, got ${sides.right.grams}`);
assert.ok(sides.left.grams < 1000, `Ender 2100g must not be counted in X2D left nozzle (got ${sides.left.grams})`);

// 6. Pause with unknown progress must NOT land in 0-10% bucket (STAT-19)
const ps = breakdownMod.summarizePauses(tl.prints);
assert.deepEqual(ps.buckets, new Array(10).fill(0), `unknown progress pause must not bucket as 0-10%: ${JSON.stringify(ps.buckets)}`);

// 7. Split print hours across midnight (STAT-16)
const s30 = new Date(2026, 11, 20, 18, 0, 0, 0).getTime();
const e30 = s30 + 30 * 3600000;
const parts = spanMod.splitPrintHoursByDay(s30, e30);
assert.equal(parts.length, 2, "30h starting at 18:00 must span 2 days");
assert.equal(parts[0].hours, 6);
assert.equal(parts[1].hours, 24);

// 8. Duty cycle divides by printer count in All view (STAT-8) & DST day count (STAT-18)
const schedMod = await import(coreUrl("cards/print-schedule.js"));
assert.equal(typeof schedMod.computeDutyMetrics, "function", "computeDutyMetrics exported");
const wStart = new Date(2026, 11, 20, 0, 0, 0, 0).getTime();
const wEnd = wStart + 7 * 86400000;
const overlapJobs = [];
for (let d = 0; d < 7; d++) {
  const ds = wStart + d * 86400000;
  overlapJobs.push({ printer_id: "x2d", start_ms: ds, end_ms: ds + 12 * 3600000 });
  overlapJobs.push({ printer_id: "ender_s1_plus", start_ms: ds, end_ms: ds + 12 * 3600000 });
}
const mAll = schedMod.computeDutyMetrics(overlapJobs, wStart, wEnd, "all");
assert.equal(mAll.utilPct, "50.0", `two half-busy printers in All view must read 50.0%, got ${mAll.utilPct}`);
assert.equal(mAll.byPrinter.x2dPct, "50.0");
assert.equal(mAll.byPrinter.enderPct, "50.0");
const mX2d = schedMod.computeDutyMetrics(overlapJobs, wStart, wEnd, "x2d");
assert.equal(mX2d.utilPct, "50.0");

// DST spring-forward count: Mar 10..Mar 19 local must be 10 days (not 9)
assert.equal(typeof schedMod.calendarDaySpanCount, "function", "calendarDaySpanCount exported");
const mar10 = new Date(2027, 2, 10, 0, 0, 0, 0).getTime();
const mar19 = new Date(2027, 2, 19, 0, 0, 0, 0).getTime();
assert.equal(schedMod.calendarDaySpanCount(mar10, mar19), 10, "DST span Mar 10..19 must be 10 days");

// STAT-14: label is ALL TIME, never LAST 0D
assert.equal(spanMod.formatSpanLabel(0, "", "", "x2d"), "X2D · ALL TIME");
assert.equal(spanMod.formatSpanLabel(0, "", "", "ender_s1_plus"), "S1+ · ALL TIME");

// 9. Failed timeline refresh keeps last-good prints with stale flag (FEL-11)
let _mockTlMode = "ok";
globalThis.fetch = async (url) => {
  const s = String(url);
  if (s.includes("/api/timeline") || s.includes("/local/print_timeline.json")) {
    if (_mockTlMode === "fail") throw new Error("network down");
    if (_mockTlMode === "empty") return { ok: true, status: 200, json: async () => ({ prints: [] }) };
    return { ok: true, status: 200, json: async () => ({ prints: [{ id: 1, name: "KeepMe" }, { id: 2, name: "AlsoKeep" }] }) };
  }
  return { ok: true, status: 200, json: async () => ({}) };
};
const hassMock = { auth: { data: { access_token: "tok" } }, states: {} };
const tlGood = await apiMod.loadPrintTimeline(true, hassMock);
assert.equal(tlGood.prints.length, 2);
assert.equal(Boolean(tlGood.stale), false);

_mockTlMode = "fail";
const tlFail = await apiMod.loadPrintTimeline(true, hassMock);
assert.equal(tlFail.prints.length, 2, "failed fetch must keep last-good cached prints");
assert.equal(tlFail.stale, true, "failed fetch must mark stale=true");
assert.ok(tlFail.error, "failed fetch must include error message");

_mockTlMode = "empty";
const tlEmpty = await apiMod.loadPrintTimeline(true, hassMock);
assert.equal(tlEmpty.prints.length, 2, "unexpectedly empty 200 response must not wipe cached non-empty prints");
assert.equal(tlEmpty.stale, true, "unexpectedly empty response must mark stale=true");

// 10. evaluateStackAlerts surfaces stale stats / spoolman banners (STAT-9)
const alerts = utilMod.evaluateStackAlerts({
  states: {
    "sensor.x2d_print_log_stats": { state: "10", attributes: { stale: true, error: "database is locked" } },
    "sensor.spoolman_inventory_stats": { state: "5", attributes: { stale: true, error: "connection refused" } },
  },
});
assert.ok(alerts.some((a) => /PRINT STATS STALE/i.test(a.title)), "expected PRINT STATS STALE alert");
assert.ok(alerts.some((a) => /SPOOL INVENTORY STALE/i.test(a.title)), "expected SPOOL INVENTORY STALE alert");

console.log("phase7-stats.test.mjs (commit 4): all checks passed");
