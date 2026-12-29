import assert from "node:assert/strict";

// Minimal browser globals so ES modules importing util.js / spool-shelf-shared.js load cleanly
globalThis.window ??= { location: { protocol: "http:", hostname: "127.0.0.1" }, addEventListener() {}, removeEventListener() {} };
globalThis.document ??= { getElementById: () => null, createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} }), body: { appendChild() {} } };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const [shelfUrl, fixturesUrl] = process.argv.slice(2);
const shelfMod = await import(shelfUrl);
const fixturesMod = await import(fixturesUrl);

const { shelfSignature } = shelfMod;
const { FIXTURE_SPOOLS, buildFixtureSlots } = fixturesMod;

// Fixture inventory is realistic (10 spools: 5 on X2D, 1 on Ender, 1 empty, spares)
assert.ok(FIXTURE_SPOOLS.length >= 8, "fixture inventory should contain realistic spool list");
assert.ok(FIXTURE_SPOOLS.some((s) => s.remaining_g === 0), "fixture should include an empty roll for override tests");
assert.ok(FIXTURE_SPOOLS.some((s) => /ender/i.test(s.location || "")), "fixture should include an Ender-loaded roll");
const slots = buildFixtureSlots(FIXTURE_SPOOLS);
assert.equal(slots.tray_1.assigned_spool_id, 1);
assert.equal(slots.external_2.assigned_spool_id, 2);

// shelfSignature stays stable when nothing changed, changes when K-value / comment / last_used changes (FEP-14)
const fakeHass = { states: {}, themes: { darkMode: true } };
const state = { group: "material", sort: "last_used", showEmpty: false, mat: "ALL", search: "" };
const spoolsA = structuredClone(FIXTURE_SPOOLS);
const sigBase = shelfSignature(spoolsA, state, fakeHass);
assert.equal(shelfSignature(structuredClone(spoolsA), state, fakeHass), sigBase);

const spoolsK = structuredClone(FIXTURE_SPOOLS);
spoolsK[0].k_value_left = 0.035;
assert.notEqual(shelfSignature(spoolsK, state, fakeHass), sigBase, "K-value change must invalidate shelfSignature");

const spoolsNote = structuredClone(FIXTURE_SPOOLS);
spoolsNote[0].comment = "updated note";
assert.notEqual(shelfSignature(spoolsNote, state, fakeHass), sigBase, "comment change must invalidate shelfSignature");

const spoolsUsed = structuredClone(FIXTURE_SPOOLS);
spoolsUsed[0].last_used = new Date(Date.now() + 1000).toISOString();
assert.notEqual(shelfSignature(spoolsUsed, state, fakeHass), sigBase, "last_used change must invalidate shelfSignature");

// FEP-9: slow GET must not undo a newer assign (updateRichSpoolCache bumps seq)
const {
  getInventoryStore,
  getRichShelfData,
  inventoryBackoffMs,
  refreshInventoryStore,
  resetInventoryStoreForTest,
  updateRichSpoolCache,
} = shelfMod;

assert.equal(inventoryBackoffMs(1), 5000);
assert.equal(inventoryBackoffMs(2), 15000);
assert.equal(inventoryBackoffMs(3), 60000);
assert.equal(inventoryBackoffMs(9), 60000);

resetInventoryStoreForTest();
let resolveSlowGet = null;
let fetchCount = 0;
let shouldFail = false;
globalThis.fetch = async (url) => {
  const s = String(url);
  if (s.includes("/api/spoolman/spools")) {
    fetchCount += 1;
    if (shouldFail) throw new Error("vault down");
    return new Promise((resolve) => {
      resolveSlowGet = () => resolve({
        ok: true,
        status: 200,
        json: async () => ({ spools: [{ id: 1, tray_key: "tray_1", remaining_g: 760, label: "Old Roll" }], trays: { tray_1: { assigned_spool_id: 1 } } }),
      });
    });
  }
  return { ok: true, status: 200, json: async () => ({ prints: [] }) };
};

const slowHass = { auth: { data: { access_token: "tok" } }, states: {} };
const slowP = refreshInventoryStore(slowHass, { force: true });
await new Promise((r) => setTimeout(r, 10));
assert.ok(resolveSlowGet, "slow spools GET should be inflight");
// User completes an assign while the slow GET is still inflight
updateRichSpoolCache([{ id: 20, tray_key: "tray_1", remaining_g: 500, label: "New Roll" }], { tray_1: { assigned_spool_id: 20 } });
resolveSlowGet();
await slowP;
const storeAfter = getInventoryStore();
assert.equal(storeAfter.spools[0].id, 20, "stale GET must NOT overwrite assigned spool #20");
assert.equal(storeAfter.trays.tray_1.assigned_spool_id, 20, "stale GET must NOT overwrite assigned tray");

// FEP-8: failed load enters backoff and prevents request loop
resetInventoryStoreForTest();
fetchCount = 0;
shouldFail = true;
const realNow = Date.now;
let fakeNow = 2_000_000;
Date.now = () => fakeNow;
try {
  await refreshInventoryStore(slowHass, { force: true });
  assert.equal(fetchCount, 1);
  assert.equal(getInventoryStore().failCount, 1);
  assert.ok(getInventoryStore().error, "failed load must record error");

  // Repeated getRichShelfData calls inside 5s backoff must NOT fetch again
  getRichShelfData(slowHass, null, false);
  getRichShelfData(slowHass, null, false);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fetchCount, 1, "backoff must suppress loop retries inside 5s");

  // After 5s, retry fires once and backs off to 15s
  fakeNow += 5500;
  await refreshInventoryStore(slowHass, { force: false });
  assert.equal(fetchCount, 2, "retry allowed after 5s backoff");
  assert.equal(getInventoryStore().failCount, 2);
  getRichShelfData(slowHass, null, false);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fetchCount, 2, "second failure must back off for 15s");
} finally {
  Date.now = realNow;
}

// FEP-9: vaultFetch passes an AbortSignal timeout
let sawSignal = false;
globalThis.fetch = async (_url, init) => {
  sawSignal = Boolean(init?.signal);
  return { ok: true, status: 200, json: async () => ({ spools: [] }) };
};
const apiUrl = process.argv[4];
if (apiUrl) {
  const apiMod = await import(apiUrl);
  await apiMod.vaultFetch(slowHass, "/api/spoolman/spools", { timeoutMs: 2500 });
  assert.equal(sawSignal, true, "vaultFetch must attach AbortController signal");
}

// FEP-7: buildChangedSpoolPayload sends ONLY changed fields (never reverts untouched calibration fields)
const { buildChangedSpoolPayload } = shelfMod;
const initVals = { k_value_left: 0.035, k_value_right: null, flow_rate_left: 0.98, flow_rate_right: null, pa_nozzle_left: "0.4", pa_nozzle_right: "", comment: "" };
const curVals = { ...initVals, comment: "dried 4h" };
const diffPayload = buildChangedSpoolPayload(5, initVals, curVals);
assert.deepEqual(diffPayload, { spool_id: 5, comment: "dried 4h" }, "only changed comment must be sent");
const noDiff = buildChangedSpoolPayload(5, initVals, { ...initVals });
assert.deepEqual(noDiff, { spool_id: 5 }, "unchanged form emits only spool_id");

console.log("phase6-shelf.test.mjs: PASS");
