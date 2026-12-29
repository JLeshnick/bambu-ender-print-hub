globalThis.window = globalThis.window || {
  location: { hostname: "127.0.0.1", protocol: "http:", origin: "http://127.0.0.1" },
  addEventListener() {},
  dispatchEvent() {},
};
const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exit(1); } };

let fakeNow = 1_000_000;
Date.now = () => fakeNow;

let queueItems = [{ id: "q1", name: "First" }];
let queueFetches = 0;
let failQueue = false;
let failTimeline = false;
let tlFetches = 0;

globalThis.fetch = async (url) => {
  const s = String(url);
  if (s.includes("/api/queue")) {
    queueFetches += 1;
    if (failQueue) throw new Error("vault down");
    return { ok: true, status: 200, json: async () => ({ items: queueItems }) };
  }
  if (s.includes("/local/print_queue.json")) {
    return { ok: true, status: 200, json: async () => ({ items: queueItems }) };
  }
  if (s.includes("/api/timeline") || s.includes("/local/print_timeline.json")) {
    tlFetches += 1;
    if (failTimeline) return { ok: true, status: 200, json: async () => { throw new Error("bad json"); } };
    return { ok: true, status: 200, json: async () => ({ prints: [{ id: 1 }] }) };
  }
  return { ok: true, status: 200, json: async () => ({}) };
};

const api = await import(process.argv[2]);
const hass = {
  auth: { data: { access_token: "tok" } },
  states: {},
};

// 1. loadPrintQueue must refresh after TTL once server data changes (FEP-10)
const r1 = await api.loadPrintQueue(false, hass);
assert(r1.items.length === 1, `expected 1 item on first load, got ${r1.items.length}`);

queueItems = [{ id: "q1", name: "First" }, { id: "q2", name: "Second" }];
fakeNow += 60_000; // 1 minute later (well past 5s TTL)
const r2 = await api.loadPrintQueue(false, hass);
assert(r2.items.length === 2, `expected 2 items after TTL refresh, got ${r2.items.length} (fetches=${queueFetches})`);
assert(queueFetches === 2, `expected 2 /api/queue fetches, got ${queueFetches}`);

// 2. loadPrintQueue must clear promise even when first call fails
fakeNow += 60_000;
failQueue = true;
await api.loadPrintQueue(false, hass);
failQueue = false;
fakeNow += 60_000;
const r3 = await api.loadPrintQueue(false, hass);
assert(r3.items.length === 2, "queue recovered after failed fetch");

// 3. loadPrintTimeline must clear _tlCache.promise after resolving or failing
failTimeline = true;
await api.loadPrintTimeline(true, hass);
assert(api.getTimelineCache().promise === null, "_tlCache.promise cleared after failure");
failTimeline = false;
fakeNow += 15_000;
const tl = await api.loadPrintTimeline(false, hass);
assert(Array.isArray(tl.prints) && tl.prints.length === 1, `timeline refreshed cleanly (fetches=${tlFetches})`);
assert(api.getTimelineCache().promise === null, "_tlCache.promise cleared after success");
console.log("api.js cache refresh: all checks passed");
