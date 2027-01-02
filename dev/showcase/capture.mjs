// Log in to a demo install and photograph every screen in light and dark, on desktop and phone.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE = process.env.HA_BASE;
const OUT = process.env.SHOTS;
const HERE = path.dirname(new URL(import.meta.url).pathname);
const { spans, featured } = JSON.parse(fs.readFileSync("/tmp/demo_spans.json", "utf8"));
const tokens = JSON.parse(fs.readFileSync("/tmp/ha_tokens.json", "utf8"));
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const camSamplePath = path.join(HERE, "sample-chamber-cam.jpg");
const camSample = fs.existsSync(camSamplePath) ? fs.readFileSync(camSamplePath) : null;

// Believable temperature history: heat up for each sample print, cool down after it.
const hash = (n) => { const x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x); };
function reading(eid, ts) {
  const ender = eid.includes("ender_s1_plus");
  const list = spans.filter((s) => s.printer === (ender ? "ender_s1_plus" : "x2d"));
  const liveStart = Date.now() - 2.4 * 3600e3;
  const all = [...list, { start: liveStart, end: Date.now() + 1e9 }];
  const cur = all.find((s) => ts >= s.start && ts <= s.end);
  const prev = all.filter((s) => s.end < ts).pop();
  const since = cur ? (ts - cur.start) / 60000 : 0;
  const cooled = prev ? (ts - prev.end) / 60000 : 1e6;
  const noise = (hash(Math.floor(ts / 90000) + eid.length) - 0.5);
  const heat = (target, idle, up, down, wobble) => {
    if (/target/.test(eid)) return cur ? target : 0;
    if (cur) return idle + (target - idle) * (1 - Math.exp(-since / up)) + noise * wobble;
    return idle + (target - idle) * Math.exp(-cooled / down) + noise * 0.8;
  };
  if (/left_nozzle_temp|left_nozzle_target|extruder_te|extruder_target/.test(eid)) return heat(ender ? 419 : 428, 77, 1.6, 9, 3);
  if (/right_nozzle/.test(eid)) return /target/.test(eid) ? 0 : (cur ? 100 : 77) + noise * 3;
  if (/bed_te|bed_target/.test(eid)) return heat(140, 75, 3, 34, 1.2);
  if (/chamber/.test(eid)) return /target/.test(eid) ? 0 : heat(97, 74, 40, 55, 1);
  if (/humidity/.test(eid)) return 14 + 2.5 * Math.sin(ts / 2.1e7) + noise;
  if (/ams_1_temperature/.test(eid)) return 79 + 2.5 * Math.sin(ts / 1.6e7) + noise * 0.6;
  if (/mcu_load/.test(eid)) return cur ? 5 + noise * 2 : 1;
  if (/memory_used/.test(eid)) return 39 + 2 * Math.sin(ts / 3e7);
  if (/heatbreak|hotend_fan/.test(eid)) return cur ? 100 : 0;
  if (/part_fan|_fan_speed/.test(eid)) return cur && since > 6 ? (/right_aux/.test(eid) ? 0 : /exhaust/.test(eid) ? 30 : /left_aux/.test(eid) ? 40 : 80 + Math.round(noise * 20)) : 0;
  return 0;
}

// Frames of the print growing in the realistic X2D chamber, for an animated picture.
async function recordGrowth(page) {
  await page.evaluate(() => {
    const find = (root, sel) => {
      for (const el of root.querySelectorAll("*")) {
        if (el.matches(sel)) return el;
        const hit = el.shadowRoot && find(el.shadowRoot, sel);
        if (hit) return hit;
      }
      return null;
    };
    const hub = find(document, "bambu-printer-hub-v4");
    const ams = hub.shadowRoot.querySelector("bambu-ams-graphic-v4");
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ams), "hass").set;
    const base = ams._hass;
    Object.defineProperty(ams, "hass", { set() {}, get: () => base, configurable: true }); // ignore live updates
    window.__frame = (t) => {
      const p = ams._prefix;
      const layer = Math.max(1, Math.round(270 * t));
      const states = { ...base.states };
      const put = (k, v) => { states[`sensor.${p}_${k}`] = { ...states[`sensor.${p}_${k}`], state: String(v) }; };
      put("print_progress", Math.round(100 * t));
      put("current_layer", layer);
      put("remaining_time", (3.53 * (1 - t)).toFixed(2));
      setter.call(ams, { ...base, states });
      const head = ams.shadowRoot.querySelector(".x2d-head-runner");
      if (head) head.setAttribute("style", `animation:none;transform:translateX(${(Math.sin(t * 55) * 88).toFixed(1)}px)`);
      return ams.shadowRoot.getElementById("x2d-anim-3d") ? "3d" : "drawing";
    };
  });
  const svg = page.locator("svg.x2d-hero-svg").first();
  const n = 48;
  for (let i = 0; i < n; i += 1) {
    const kind = await page.evaluate((t) => window.__frame(t), (i + 1) / n);
    if (kind !== "3d") throw new Error("live model missing");
    await page.waitForTimeout(70);
    await svg.screenshot({ path: path.join(OUT, `grow-${String(i).padStart(2, "0")}.png`) });
  }
}

const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--font-render-hinting=none"] });

async function open({ dark, phone }) {
  const ctx = await browser.newContext({
    viewport: phone ? { width: 402, height: 874 } : { width: 1440, height: 900 },
    deviceScaleFactor: phone ? 3 : 2,
    isMobile: phone, hasTouch: phone,
    colorScheme: dark ? "dark" : "light",
    timezoneId: "America/New_York",
  });
  await ctx.addInitScript(({ t, d }) => {
    localStorage.setItem("hassTokens", JSON.stringify(t));
    localStorage.setItem("dockedSidebar", JSON.stringify("auto"));
    localStorage.setItem("selectedTheme", JSON.stringify({ theme: d ? "Bambu Studio Dark" : "Bambu Studio", dark: d }));
    localStorage.setItem("bh_chamber_3d_beta_v1", "1");
    localStorage.setItem("bh_x2d_vector_art_v1", "0");
    localStorage.setItem("bambuHub.printerFilter", "all");
  }, { t: tokens, d: dark });
  if (camSample) {
    await ctx.route("**/api/camera_proxy/**", async (route) => {
      await route.fulfill({ status: 200, contentType: "image/jpeg", body: camSample });
    });
  }
  await ctx.route("**/api/history/period/**", async (route) => {
    const u = new URL(route.request().url());
    const start = Date.parse(decodeURIComponent(u.pathname.split("/history/period/")[1]));
    const end = Math.min(Date.now(), Date.parse(u.searchParams.get("end_time")));
    const stepMs = Math.max(20000, (end - start) / 900);
    const body = u.searchParams.get("filter_entity_id").split(",").map((eid) => {
      const rows = [];
      if (/drying/.test(eid)) return [{ entity_id: eid, state: "off", last_changed: new Date(start).toISOString() }];
      for (let ts = start; ts <= end; ts += stepMs) rows.push({ entity_id: eid, state: reading(eid, ts).toFixed(1), last_changed: new Date(ts).toISOString() });
      return rows;
    });
    await route.fulfill({ json: body });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(25000);
  const suffix = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
  const wait = (ms) => page.waitForTimeout(ms);
  const go = async (view, ms = 6000) => { await page.goto(`${BASE}/3d-printing/${view}`); await wait(ms); };
  const shot = async (name) => { await page.screenshot({ path: path.join(OUT, `${name}-${suffix}.png`) }); console.log(`ok   ${name}-${suffix}`); };
  const step = async (name, fn) => {
    if (only && !only.test(`${name}-${suffix}`)) return;
    try { await fn(); await shot(name); } catch (err) {
      console.log(`FAIL ${name}-${suffix}: ${String(err.message).split("\n")[0]}`);
      await page.screenshot({ path: path.join(OUT, `FAIL-${name}-${suffix}.png`) }).catch(() => {});
    }
  };
  const openPrint = async (model, tab, ms) => {
    await page.goto(`${BASE}/3d-printing/history?print=${featured[model]}`);
    await wait(6000);
    if (tab) await page.locator(`#bambu-print-modal-host [data-tab="${tab}"]`).first().click();
    await wait(ms);
  };
  return { ctx, page, wait, go, step, openPrint };
}

for (const dark of [true, false]) {
  const d = await open({ dark, phone: false });
  await d.step("printer", async () => {
    await d.go("overview", 14000);
    await d.page.locator("#x2d-anim-3d").first().waitFor({ state: "attached", timeout: 90000 });
    await d.wait(1500);
  });
  if (dark) await d.step("growth", () => recordGrowth(d.page));
  if (dark) await d.go("overview", 14000);
  await d.step("camera", async () => {
    await d.page.locator("#x2d-chamber-trigger").first().click();
    await d.page.locator(".bh-cam-modal-overlay img.bh-cam-feed").first().waitFor({ state: "visible", timeout: 15000 });
    await d.wait(2000);
  });
  await d.step("live-3d", async () => {
    await d.page.locator("#cm-tab-3d").first().click();
    const slider = d.page.locator("#bambu-print-modal-host #v3-slider").first();
    await slider.waitFor({ state: "visible", timeout: 45000 });
    await d.page.waitForFunction(() => {
      const host = document.querySelector("#bambu-print-modal-host");
      const el = host?.shadowRoot?.querySelector("#v3-slider") || host?.querySelector("#v3-slider");
      return el && Number(el.max || 0) > 10;
    }, { timeout: 45000 });
    await d.wait(6000);
    await slider.evaluate((el) => {
      const target = Math.max(10, Math.round(Number(el.max || 240) * 0.44));
      el.value = String(target);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await d.wait(3500);
  });
  await d.step("shelf", async () => {
    await d.go("overview", 10000);
    await d.page.locator("#btn-toggle-shelf").first().click();
    await d.wait(4000);
  });
  await d.step("custom-tooltip", async () => {
    await d.page.locator('.spool-roll[data-spool-id="3"]').first().hover();
    await d.wait(1200);
  });
  await d.step("ender", async () => {
    await d.go("overview", 9000);
    await d.page.locator('[data-printer-filter="ender_s1_plus"]').first().click();
    await d.wait(3000);
  });
  await d.step("queue", () => d.go("queue"));
  await d.step("log", () => d.go("history"));
  await d.step("custom-dropdown", async () => {
    const btn = d.page.locator(".row-tag-btn").first();
    await btn.click();
    await d.page.mouse.move(10, 10);
    await d.wait(600);
  });
  await d.step("detail-vase", () => d.openPrint("Spiral Vase", "model3d", 18000));
  await d.step("detail-impeller", async () => {
    await d.openPrint("Turbine Impeller", "model3d", 20000);
    await d.page.locator("#bambu-print-modal-host #v3-slider").first().evaluate((el) => {
      const target = Math.max(10, Math.round(Number(el.max || 116) * 0.72));
      el.value = String(target);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await d.wait(3000);
  });
  await d.step("detail-gears", () => d.openPrint("Planetary Gear Set", "model3d", 18000));
  await d.step("detail-curves", () => d.openPrint("Twisted Planter", "telemetry", 5000));
  await d.step("analytics", () => d.go("analytics", 8000));
  await d.step("breakdown", async () => {
    await d.go("analytics", 6000);
    await d.page.locator("bambu-breakdown-v4").first().evaluate((el) => el.scrollIntoView({ block: "start" }));
    await d.wait(2500);
  });
  await d.step("schedule", async () => {
    await d.page.locator("bambu-schedule-v4").first().evaluate((el) => el.scrollIntoView({ block: "start" }));
    await d.wait(2500);
  });
  await d.step("telemetry", () => d.go("telemetry", 8000));
  await d.step("hardware", async () => {
    await d.go("spoolman", 5000);
    await d.page.locator('.if-tab-btn', { hasText: "Hardware" }).first().click();
    await d.wait(4000);
  });
  await d.step("system", () => d.go("system"));
  await d.ctx.close();

  const m = await open({ dark, phone: true });
  await m.step("printer", async () => {
    await m.go("overview", 14000);
    await m.page.locator("#x2d-anim-3d").first().waitFor({ state: "attached", timeout: 90000 });
    await m.wait(1500);
  });
  await m.step("camera", async () => {
    await m.page.locator("#x2d-chamber-trigger").first().click();
    await m.page.locator(".bh-cam-modal-overlay img.bh-cam-feed").first().waitFor({ state: "visible", timeout: 15000 });
    await m.wait(1500);
  });
  await m.step("ender", async () => {
    await m.go("overview", 9000);
    await m.page.locator('[data-printer-filter="ender_s1_plus"]').first().click();
    await m.wait(3000);
  });
  await m.step("detail-impeller", async () => {
    await m.openPrint("Turbine Impeller", "model3d", 20000);
    await m.page.locator("#bambu-print-modal-host #v3-slider").first().evaluate((el) => {
      const target = Math.max(10, Math.round(Number(el.max || 116) * 0.72));
      el.value = String(target);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await m.wait(2500);
  });
  await m.step("analytics", () => m.go("analytics", 8000));
  await m.ctx.close();
}
await browser.close();
