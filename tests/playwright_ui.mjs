/* Automated Playwright UI & listener-leak test against dev/harness.html */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
};

const { chromium } = await import("playwright");
const BAMBU_IMG_ROOT = path.resolve(ROOT, "ha-config/custom_components/bambu_lab/frontend/images");
// 1x1 transparent PNG stub for gitignored ha-bambulab image assets on CI runners
const TRANSPARENT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || "/").split("?")[0]).replace(/^\/+/, "");
  if (rel === "favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }
  let baseRoot = ROOT;
  let targetRel = rel || "dev/harness.html";
  const isBambuImg = rel.startsWith("bambu_lab/images/");
  if (isBambuImg) {
    baseRoot = BAMBU_IMG_ROOT;
    targetRel = rel.slice("bambu_lab/images/".length);
  } else if (rel.startsWith("local/")) {
    baseRoot = path.resolve(ROOT, "ha-config/www");
    targetRel = rel.slice("local/".length);
  }
  const filePath = path.resolve(baseRoot, targetRel);
  const basePrefix = baseRoot.endsWith(path.sep) ? baseRoot : `${baseRoot}${path.sep}`;
  const insideRoot = filePath === baseRoot || filePath.startsWith(basePrefix);
  if (!insideRoot || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    if (isBambuImg && insideRoot) {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(TRANSPARENT_PNG);
      return;
    }
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/dev/harness.html`;
const shotDir = process.env.UI_SHOT_DIR || "/tmp/bambu-ui-shots";
fs.mkdirSync(shotDir, { recursive: true });

const browser = await chromium.launch();
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("response", (resp) => {
    if (resp.status() >= 400) errors.push(`http ${resp.status()}: ${resp.url()}`);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const loc = msg.location()?.url ? ` (${msg.location().url})` : "";
      errors.push(`console.error: ${msg.text()}${loc}`);
    }
  });

  await page.goto(url, { waitUntil: "networkidle" });
  try {
    await page.waitForFunction(() => Boolean(window.__bambuHarness), { timeout: 15000 });
  } catch (err) {
    const detail = errors.length ? "\nBrowser errors:\n" + errors.join("\n") : "";
    throw new Error(`Harness failed to initialize: ${err.message}${detail}`);
  }

  const leakDelta = await page.evaluate(() => window.__bambuHarness.runLeakCheck());
  if (leakDelta !== 0) throw new Error(`Listener leak detected: delta=${leakDelta}`);

  for (const [label, width, height] of [["phone", 390, 844], ["tablet", 820, 1180], ["desktop", 1440, 900]]) {
    await page.setViewportSize({ width, height });
    for (const dark of [true, false]) {
      await page.evaluate((d) => {
        window.__bambuHarness.setTheme(d);
        window.__bambuHarness.setView("all");
      }, dark);
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(shotDir, `all-${label}-${dark ? "dark" : "light"}.png`), fullPage: true });
    }
  }

  // Test simulated global alerts banner + modal open/close
  await page.evaluate(() => {
    window.__bambuHarness.setAlerts(true);
    window.__bambuHarness.setView("overview");
  });
  await page.waitForTimeout(150);
  const hasAlert = await page.evaluate(() => {
    const b = document.querySelector("bambu-alert-banner-v4");
    return Boolean(b?.shadowRoot?.querySelector(".bh-global-alert"));
  });
  if (!hasAlert) throw new Error("Global alert banner did not render when simulated alerts enabled");

  // The print in the chamber must grow while a job runs, not stay at the stage it was opened at
  const chamberStages = await page.evaluate(async () => {
    window.__bambuHarness.setAlerts(false);
    window.__bambuHarness.setView("overview");
    await new Promise((r) => setTimeout(r, 200));
    const hub = document.querySelector("bambu-printer-hub-v4");
    const ams = hub.shadowRoot.querySelector("bambu-ams-graphic-v4");
    const p = ams._prefix;
    const at = async (pct) => {
      const o = hub._hass;
      hub.hass = { ...o, states: { ...o.states, [`sensor.${p}_print_status`]: { state: "running" }, [`sensor.${p}_print_progress`]: { state: String(pct) } } };
      await new Promise((r) => setTimeout(r, 120));
      return ams.shadowRoot.getElementById("x2d-anim-z")?.getAttribute("href")?.split("/").pop() || "missing";
    };
    return [await at(10), await at(60), await at(95)];
  });
  if (new Set(chamberStages).size !== 3 || chamberStages.includes("missing")) {
    throw new Error(`Chamber print did not grow with progress: ${chamberStages.join(", ")}`);
  }
  await page.evaluate(() => window.__bambuHarness.setAlerts(true));

  // Verify System Health Deploy dropdown opens cleanly via openCustomSelectMenu
  await page.evaluate(() => window.__bambuHarness.setView("system"));
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    const sh = document.querySelector("bambu-system-health-v4");
    sh?.shadowRoot?.getElementById("deploy-ref-btn")?.click();
  });
  await page.waitForTimeout(100);
  const menuOpen = await page.evaluate(() => Boolean(document.body.querySelector('[role="listbox"]')));
  if (!menuOpen) throw new Error("System Health Deploy custom dropdown did not open");

  // Verify 390px phone Printer Hub (X2D | S1+ only, no All) & S1+ mobile Spool Shelf matches X2D bottom-stacked UX
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.__bambuHarness.setView("overview"));
  await page.waitForTimeout(200);
  const mobileShelfCheck = await page.evaluate(() => {
    const hub = document.querySelector("bambu-printer-hub-v4");
    if (!hub || !hub.shadowRoot) return { ok: false, reason: "missing bambu-printer-hub-v4" };
    const hasAllPill = Boolean(hub.shadowRoot.querySelector('[data-printer-filter="all"]'));
    const s1Btn = hub.shadowRoot.querySelector('[data-printer-filter="ender_s1_plus"]');
    if (!s1Btn) return { ok: false, reason: "missing S1+ pill" };
    s1Btn.click();
    const enderCard = hub.shadowRoot.querySelector("bambu-ender-card-v4");
    const eShelfBtn = enderCard?.shadowRoot?.getElementById("btn-es-shelf");
    const eRail = enderCard?.shadowRoot?.getElementById("btn-es-rail");
    const eDrawer = enderCard?.shadowRoot?.getElementById("es-shelf-drawer");
    const eCard = enderCard?.shadowRoot?.querySelector("ha-card");
    if (!eShelfBtn || !eDrawer || !eCard) return { ok: false, reason: "missing Ender shelf elements" };
    eShelfBtn.click();
    const railHidden = eRail ? getComputedStyle(eRail).display === "none" : true;
    const cardOpen = eCard.classList.contains("shelf-open-card");
    const drawerW = eDrawer.getBoundingClientRect().width;
    eShelfBtn.click();
    const x2dBtn = hub.shadowRoot.querySelector('[data-printer-filter="x2d"]');
    if (x2dBtn) x2dBtn.click();
    return {
      ok: !hasAllPill && railHidden && cardOpen && drawerW > 250 && drawerW <= 392,
      hasAllPill,
      railHidden,
      cardOpen,
      drawerW,
    };
  });
  if (!mobileShelfCheck.ok) {
    throw new Error("Mobile printer hub / S1+ shelf check failed: " + JSON.stringify(mobileShelfCheck));
  }

  // Phase 2 interaction checks: Ender guards, E-Stop reachability on phones, and AMS selectedSlot reset
  const phase2Check = await page.evaluate(async () => {
    const hub = document.querySelector("bambu-printer-hub-v4");
    const s1Btn = hub?.shadowRoot?.querySelector('[data-printer-filter="ender_s1_plus"]');
    if (s1Btn) s1Btn.click();
    const enderCard = hub?.shadowRoot?.querySelector("bambu-ender-card-v4");
    if (!enderCard?.shadowRoot) return { ok: false, reason: "missing enderCard" };

    const calls = [];
    const baseHass = (ps, ks, extra = {}) => ({
      themes: { darkMode: true },
      auth: { data: { access_token: "t" }, expired: false, refreshAccessToken: async () => "t" },
      states: {
        "sensor.ender_s1_plus_current_print_state": { state: ps },
        "sensor.ender_s1_plus_printer_state": { state: ks },
        "sensor.ender_s1_plus_progress": { state: "42" },
        "sensor.ender_s1_plus_extruder_temperature": { state: "400", attributes: { unit_of_measurement: "°F" } },
        "sensor.ender_s1_plus_bed_temperature": { state: "140", attributes: { unit_of_measurement: "°F" } },
        "number.ender_s1_plus_extruder_target": { entity_id: "number.ender_s1_plus_extruder_target", state: "392", attributes: { unit_of_measurement: "°F" } },
        "number.ender_s1_plus_bed_target": { entity_id: "number.ender_s1_plus_bed_target", state: "140", attributes: { unit_of_measurement: "°F" } },
        "button.ender_s1_plus_pause_print": { state: "unknown" },
        "button.ender_s1_plus_resume_print": { state: "unknown" },
        "button.ender_s1_plus_cancel_print": { state: "unknown" },
        "button.ender_s1_plus_home_all_axes": { state: "unknown" },
        "button.ender_s1_plus_home_x_axis": { state: "unknown" },
        "button.ender_s1_plus_home_y_axis": { state: "unknown" },
        "button.ender_s1_plus_home_z_axis": { state: "unknown" },
        "button.ender_s1_plus_firmware_restart": { state: "unknown" },
        "button.ender_s1_plus_emergency_stop": { state: "unknown" },
        ...extra,
      },
      callService: async (d, s, data) => { calls.push([d, s, data?.entity_id]); },
    });

    // 1. Cancel requires two taps and survives a live nozzle temp tick (UX-1, V-UX-2)
    enderCard.hass = baseHass("printing", "ready");
    const cancelBtn1 = enderCard.shadowRoot.getElementById("ec-cancel-btn");
    if (!cancelBtn1) return { ok: false, reason: "missing ec-cancel-btn" };
    cancelBtn1.click();
    if (calls.length !== 0) return { ok: false, reason: "one tap sent cancel_print" };
    if (!/tap again/i.test(cancelBtn1.textContent || "")) return { ok: false, reason: "cancel did not arm" };
    // Simulate a live temperature tick
    enderCard.hass = baseHass("printing", "ready", {
      "sensor.ender_s1_plus_extruder_temperature": { state: "405", attributes: { unit_of_measurement: "°F" } },
    });
    const cancelBtn2 = enderCard.shadowRoot.getElementById("ec-cancel-btn");
    if (cancelBtn1 !== cancelBtn2) return { ok: false, reason: "temp tick replaced cancel button element" };
    if (!/tap again/i.test(cancelBtn2.textContent || "")) return { ok: false, reason: "temp tick dropped armed state" };
    cancelBtn2.click();
    if (calls.length !== 1 || calls[0][2] !== "button.ender_s1_plus_cancel_print") {
      return { ok: false, reason: "second tap did not send cancel_print", calls };
    }

    // 2. Open modal in psu_off -> never IDLE READY, FW Restart enabled, Home disabled
    enderCard.hass = baseHass("complete", "shutdown", {
      "sensor.ender_s1_plus_printer_message": { state: "Lost communication with MCU 'mcu'" },
    });
    enderCard.shadowRoot.getElementById("ec-screen-hit")?.click();
    const modal = document.querySelector(".bh-scr-modal-overlay");
    if (!modal) return { ok: false, reason: "ender modal did not open" };
    const psuBadge = modal.querySelector("#esm-hdr-badge")?.textContent?.trim();
    const psuHomeDis = modal.querySelector("#esm-home-all")?.disabled;
    const psuFwDis = modal.querySelector("#esm-fw-restart")?.disabled;
    if (psuBadge !== "PSU OFF" || !psuHomeDis || psuFwDis) {
      return { ok: false, reason: "psu_off modal state wrong", psuBadge, psuHomeDis, psuFwDis };
    }

    // 3. Error state shows ERROR + fault text, never IDLE READY
    enderCard.hass = baseHass("error", "ready", {
      "sensor.ender_s1_plus_current_print_message": { state: "Heater extruder not heating" },
    });
    const errBadge = modal.querySelector("#esm-hdr-badge")?.textContent?.trim();
    const errBanner = modal.querySelector("#esm-banner")?.textContent || "";
    if (!/ERROR/i.test(errBadge || "") || !/Heater extruder/i.test(errBanner)) {
      return { ok: false, reason: "error modal state wrong", errBadge, errBanner };
    }

    // 4. Paused state disables Home All and Home X/Y/Z and FW Restart (FEL-1, FEL-4)
    enderCard.hass = baseHass("paused", "ready");
    const pauseHomeDis = modal.querySelector("#esm-home-all")?.disabled;
    const pauseZDis = modal.querySelector('[data-esm-btn="home_z_axis"]')?.disabled;
    const pauseFwDis = modal.querySelector("#esm-fw-restart")?.disabled;
    if (!pauseHomeDis || !pauseZDis || !pauseFwDis) {
      return { ok: false, reason: "paused modal guards wrong", pauseHomeDis, pauseZDis, pauseFwDis };
    }

    // 5. E-Stop two taps sends button.press and shows toast (V-2)
    calls.length = 0;
    const estop = modal.querySelector("#esm-estop");
    estop.click();
    if (calls.length !== 0) return { ok: false, reason: "one tap sent estop" };
    estop.click();
    await new Promise((r) => setTimeout(r, 20));
    if (calls.length !== 1 || calls[0][2] !== "button.ender_s1_plus_emergency_stop") {
      return { ok: false, reason: "two-tap estop failed", calls };
    }
    const toastTxt = document.getElementById("bambu-hub-toast-host")?.textContent || "";
    if (!/E-Stop/i.test(toastTxt)) return { ok: false, reason: "estop missing toast feedback", toastTxt };

    return { ok: true };
  });
  if (!phase2Check.ok) throw new Error("Phase 2 Ender check failed: " + JSON.stringify(phase2Check));

  // Verify E-Stop, FW Restart, Home All are reachable at 360px, 390px, and 430px (FEL-3)
  for (const w of [360, 390, 430]) {
    await page.setViewportSize({ width: w, height: 800 });
    await page.waitForTimeout(80);
    const reach = await page.evaluate(() => {
      const modal = document.querySelector(".bh-scr-modal-overlay");
      const out = {};
      for (const id of ["esm-estop", "esm-fw-restart", "esm-home-all"]) {
        const el = modal?.querySelector(`#${id}`);
        if (!el) { out[id] = false; continue; }
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        out[id] = r.width > 0 && r.height > 0 && (hit === el || el.contains(hit));
      }
      return out;
    });
    if (!reach["esm-estop"] || !reach["esm-fw-restart"] || !reach["esm-home-all"]) {
      throw new Error(`Ender modal controls clipped at ${w}px: ${JSON.stringify(reach)}`);
    }
  }
  await page.evaluate(() => document.querySelector("#esm-close")?.click());

  // Verify AMS graphic clears _selectedSlot after successful assign (FEP-3)
  const fep3Check = await page.evaluate(async () => {
    const hub = document.querySelector("bambu-printer-hub-v4");
    const x2dBtn = hub?.shadowRoot?.querySelector('[data-printer-filter="x2d"]');
    if (x2dBtn) x2dBtn.click();
    const ams = hub?.shadowRoot?.querySelector("bambu-ams-graphic-v4") || document.querySelector("bambu-ams-graphic-v4");
    if (!ams) return { ok: true, skipped: true };
    const origFetch = window.fetch;
    const assignPosts = [];
    window.fetch = async (url, init) => {
      if (String(url).includes("/api/spoolman/assign")) {
        assignPosts.push(JSON.parse(init?.body || "{}"));
        return new Response(JSON.stringify({ ok: true, spools: [{ id: 20, label: "Black PLA", remaining_g: 500 }, { id: 25, label: "Blue PLA", remaining_g: 500 }], trays: { tray_1: 20 } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return origFetch(url, init);
    };
    try {
      ams._invSpools = [{ id: 20, label: "Black PLA", remaining_g: 500 }, { id: 25, label: "Blue PLA", remaining_g: 500 }];
      ams._selectedSlot = "tray_1";
      ams._armedSpoolId = 20;
      await ams._handleAssign(20, "tray_1");
      return {
        ok: assignPosts.length === 1 && ams._selectedSlot === null && ams._armedSpoolId === null,
        assignCount: assignPosts.length,
        selectedSlot: ams._selectedSlot,
        armedSpoolId: ams._armedSpoolId,
      };
    } finally {
      window.fetch = origFetch;
    }
  });
  if (!fep3Check.ok) throw new Error("FEP-3 selectedSlot check failed: " + JSON.stringify(fep3Check));

  // Verify X2D Spool Shelf search keeps focus & text during live temp tick (FEP-1)
  const fep1Check = await page.evaluate(async () => {
    const hub = document.querySelector("bambu-printer-hub-v4");
    const x2dBtn = hub?.shadowRoot?.querySelector('[data-printer-filter="x2d"]');
    if (x2dBtn) x2dBtn.click();
    const ams = hub?.shadowRoot?.querySelector("bambu-ams-graphic-v4") || document.querySelector("bambu-ams-graphic-v4");
    if (!ams) return { ok: true, skipped: true };
    ams._toggleShelf(true);
    await new Promise((r) => setTimeout(r, 420));
    const search = ams.shadowRoot?.querySelector("[data-sh-search]");
    if (!search) return { ok: false, reason: "no [data-sh-search] input" };
    search.focus();
    search.value = "pla";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const before = ams.shadowRoot?.activeElement === search;
    // Simulate a 1-degree nozzle temp tick
    const p = ams._config?.entity_prefix || "x2d_00m00a000000000";
    const orig = ams._hass;
    const prevTemp = Number(orig?.states?.[`sensor.${p}_left_nozzle_temperature`]?.state || 77);
    ams.hass = {
      ...orig,
      states: {
        ...orig.states,
        [`sensor.${p}_left_nozzle_temperature`]: { state: String(prevTemp + 1) },
      },
    };
    const afterSearch = ams.shadowRoot?.querySelector("[data-sh-search]");
    const sameNode = afterSearch === search;
    const stillFocused = ams.shadowRoot?.activeElement === afterSearch;
    const valOk = afterSearch?.value === "pla";
    // Also verify silent refresh with cached spools never blanks shelf to "Loading"
    ams._invLoading = true;
    ams._lastSig = "";
    ams._lastShelfSig = "";
    ams._render();
    const gridTxt = ams.shadowRoot?.querySelector("[data-sh-grid]")?.textContent || "";
    const noLoadingFlash = !gridTxt.includes("Loading Spoolman shelf");
    ams._invLoading = false;
    ams._toggleShelf(false);
    await new Promise((r) => setTimeout(r, 400));
    ams.hass = orig;
    return { ok: before && sameNode && stillFocused && valOk && noLoadingFlash, before, sameNode, stillFocused, valOk, noLoadingFlash };
  });
  if (!fep1Check.ok) throw new Error("FEP-1 shelf focus check failed: " + JSON.stringify(fep1Check));

  // Verify Commit 3: UX-25 error toast color, FEP-2 visible X2D toast, V-4 styled S1+ badge, FEP-6 override unlocks trays
  const c3Check = await page.evaluate(async () => {
    const { showToast } = await import("/local/bambu-hub/core/util.js");
    const t = showToast("Test error border", { type: "error", duration: 5000 });
    const host = document.getElementById("bambu-hub-toast-host");
    const lastToast = host?.lastElementChild;
    const errorBorder = lastToast ? getComputedStyle(lastToast).borderLeftColor : "";
    t?.dismiss?.();

    const hub = document.querySelector("bambu-printer-hub-v4");
    const ams = hub?.shadowRoot?.querySelector("bambu-ams-graphic-v4") || document.querySelector("bambu-ams-graphic-v4");
    let badgeOk = true;
    let toastVisible = true;
    let overrideOk = true;
    if (ams) {
      ams._shelfState.showEmpty = true;
      ams._toggleShelf(true);
      await new Promise((r) => setTimeout(r, 420));
      const enderBadge = ams.shadowRoot?.querySelector(".spool-ender-badge");
      if (enderBadge) {
        const cs = getComputedStyle(enderBadge);
        badgeOk = cs.fontSize === "9px" && cs.borderTopWidth === "1px" && !cs.backgroundColor.endsWith(", 0)");
      }
      const errH = ams._setToast("err", "Simulated swap failure", 5000);
      toastVisible = Boolean(host?.textContent?.includes("Simulated swap failure"));
      errH?.dismiss?.();

      // Open details sheet for empty roll (#9) and confirm override twice -> tray buttons unlocked, no auto-assign
      const infoBtn = ams.shadowRoot?.querySelector('.spool-roll[data-spool-id="9"] .spool-info-btn');
      if (infoBtn) {
        infoBtn.click();
        await new Promise((r) => setTimeout(r, 50));
        const ov = document.getElementById("sheet-override");
        const destBefore = getComputedStyle(document.getElementById("sheet-dest-wrap")).display;
        ov?.click();
        ov?.click();
        const destAfter = getComputedStyle(document.getElementById("sheet-dest-wrap")).display;
        const sheetStillOpen = Boolean(document.getElementById("bh-spool-sheet-bg"));
        const x2dBtns = document.querySelectorAll("[data-sheet-x2d]").length;
        overrideOk = destBefore === "none" && destAfter !== "none" && sheetStillOpen && x2dBtns === 5;
        document.getElementById("sheet-close")?.click();
      }
      ams._shelfState.showEmpty = false;
      ams._toggleShelf(false);
      await new Promise((r) => setTimeout(r, 400));
    }
    // Verify toggling X2D Spool Shelf Empty filter button re-renders immediately (no stale _lastStructSig skip)
    let filterRerenderOk = true;
    if (ams) {
      ams._toggleShelf(true);
      await new Promise((r) => setTimeout(r, 420));
      const emptyBtn = ams.shadowRoot?.querySelector("[data-sh-empty]");
      if (emptyBtn) {
        const beforeActive = emptyBtn.classList.contains("active");
        emptyBtn.click();
        await new Promise((r) => setTimeout(r, 40));
        const afterBtn = ams.shadowRoot?.querySelector("[data-sh-empty]");
        const afterActive = afterBtn?.classList.contains("active");
        filterRerenderOk = afterActive !== beforeActive;
        if (afterActive !== beforeActive) afterBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      }
      ams._toggleShelf(false);
      await new Promise((r) => setTimeout(r, 400));
    }
    return {
      ok: errorBorder === "rgb(224, 82, 82)" && badgeOk && toastVisible && overrideOk && filterRerenderOk,
      errorBorder,
      badgeOk,
      toastVisible,
      overrideOk,
      filterRerenderOk,
    };
  });
  if (!c3Check.ok) throw new Error("Commit 3 shelf checks failed: " + JSON.stringify(c3Check));

  // Verify Commit 4: UX-3 X2D offline state & modal, UX-6 printer switcher live labels
  const c4Check = await page.evaluate(() => {
    const hub = document.querySelector("bambu-printer-hub-v4");
    const ams = hub?.shadowRoot?.querySelector("bambu-ams-graphic-v4") || document.querySelector("bambu-ams-graphic-v4");
    if (!hub || !ams) return { ok: true, skipped: true };
    const orig = hub._hass;
    const p = ams._config?.entity_prefix || "x2d_00m00a000000000";
    const offStates = { ...orig.states };
    offStates[`binary_sensor.${p}_online`] = { state: "unavailable" };
    offStates[`sensor.${p}_print_status`] = { state: "unavailable" };
    offStates[`binary_sensor.${p}_door`] = { state: "unavailable" };
    offStates[`sensor.${p}_ams_1_humidity`] = { state: "unavailable" };
    offStates["sensor.ender_s1_plus_current_print_state"] = { state: "paused" };
    offStates["sensor.ender_s1_plus_printer_state"] = { state: "ready" };
    hub.hass = { ...orig, states: offStates };
    const x2dScrTxt = ams.shadowRoot?.getElementById("x2d-scr-status")?.textContent?.trim();
    const x2dPill = hub.shadowRoot?.querySelector('[data-printer-filter="x2d"]')?.textContent?.trim() || "";
    const enderPill = hub.shadowRoot?.querySelector('[data-printer-filter="ender_s1_plus"]')?.textContent?.trim() || "";
    ams.shadowRoot?.getElementById("x2d-screen-trigger")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const smBadge = document.querySelector("#sm-hdr-badge")?.textContent?.trim() || "";
    const smDoor = document.querySelector("#sm-door")?.textContent?.trim() || "";
    const smHum = document.querySelector("#sm-ams-hum")?.textContent?.trim() || "";
    document.querySelector("#sm-close")?.click();
    hub.hass = orig;
    return {
      ok: x2dScrTxt === "OFFLINE" && x2dPill.includes("Offline") && enderPill.includes("Paused") && smBadge === "OFFLINE" && smDoor === "—" && smHum === "—",
      x2dScrTxt, x2dPill, enderPill, smBadge, smDoor, smHum,
    };
  });
  if (!c4Check.ok) throw new Error("Commit 4 honest state check failed: " + JSON.stringify(c4Check));

  // Verify Commit 5: FEP-12 temp tick patches SVG in place (no rebuild), UX-17 scroll not trapped on phone
  const c5Check = await page.evaluate(() => {
    const hub = document.querySelector("bambu-printer-hub-v4");
    const ams = hub?.shadowRoot?.querySelector("bambu-ams-graphic-v4") || document.querySelector("bambu-ams-graphic-v4");
    const ec = hub?.shadowRoot?.querySelector("bambu-ender-card-v4") || document.querySelector("bambu-ender-card-v4");
    if (!hub || !ams) return { ok: true, skipped: true };
    const x2dBtn = hub.shadowRoot?.querySelector('[data-printer-filter="x2d"]');
    if (x2dBtn) x2dBtn.click();
    const svgBefore = ams.shadowRoot?.querySelector("svg.x2d-hero-svg");
    const orig = hub._hass;
    const p = ams._config?.entity_prefix || "x2d_00m00a000000000";
    const curBed = Number(orig?.states?.[`sensor.${p}_bed_temperature`]?.state || 75);
    hub.hass = { ...orig, states: { ...orig.states, [`sensor.${p}_bed_temperature`]: { state: String(curBed + 5) } } };
    const svgAfter = ams.shadowRoot?.querySelector("svg.x2d-hero-svg");
    const scrT1 = ams.shadowRoot?.getElementById("x2d-scr-t1")?.textContent || "";
    const noSvgRebuild = Boolean(svgBefore && svgAfter === svgBefore);
    const patchedTemp = scrT1.includes(String(Math.round(curBed + 5)));
    hub.hass = orig;
    const wrap = ams.shadowRoot?.querySelector(".x2d-svg-wrap");
    const card = ams.shadowRoot?.querySelector("ha-card");
    const pane = ec?.shadowRoot?.querySelector(".stage-pane");
    const eCard = ec?.shadowRoot?.querySelector("ha-card");
    return {
      ok: noSvgRebuild && patchedTemp && wrap && card && pane && eCard,
      noSvgRebuild, patchedTemp, scrT1,
    };
  });
  if (!c5Check.ok) throw new Error("Commit 5 FEP-12 check failed: " + JSON.stringify(c5Check));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  const ux17Check = await page.evaluate(() => {
    const hub = document.querySelector("bambu-printer-hub-v4");
    const ams = hub?.shadowRoot?.querySelector("bambu-ams-graphic-v4") || document.querySelector("bambu-ams-graphic-v4");
    const ec = hub?.shadowRoot?.querySelector("bambu-ender-card-v4") || document.querySelector("bambu-ender-card-v4");
    if (!ams || !ec) return { ok: true, skipped: true };
    const wCs = getComputedStyle(ams.shadowRoot.querySelector(".x2d-svg-wrap"));
    const cCs = getComputedStyle(ams.shadowRoot.querySelector("ha-card"));
    const pCs = getComputedStyle(ec.shadowRoot.querySelector(".stage-pane"));
    const ecCs = getComputedStyle(ec.shadowRoot.querySelector("ha-card"));
    return {
      ok: wCs.touchAction === "pan-y" && cCs.overscrollBehavior === "auto" && pCs.touchAction === "pan-y" && ecCs.overscrollBehavior === "auto",
      x2dTouch: wCs.touchAction, x2dOverscroll: cCs.overscrollBehavior,
      enderTouch: pCs.touchAction, enderOverscroll: ecCs.overscrollBehavior,
    };
  });
  if (!ux17Check.ok) throw new Error("UX-17 phone scroll check failed: " + JSON.stringify(ux17Check));
  await page.setViewportSize({ width: 1440, height: 900 });

  // Verify X2D camera modal shows clean unavailable fallback (no broken image icon)
  const camCheck = await page.evaluate(() => {
    const hub = document.querySelector("bambu-printer-hub-v4");
    const ams = hub?.shadowRoot?.querySelector("bambu-ams-graphic-v4") || document.querySelector("bambu-ams-graphic-v4");
    const trigger = ams?.shadowRoot?.getElementById("x2d-chamber-trigger");
    if (!ams || !trigger) return { ok: true, skipped: true };
    const origHass = ams._hass;
    const prefix = ams._config?.prefix || "x2d_00m00a000000000";
    const nextStates = {
      ...(origHass?.states || {}),
      [`switch.${prefix}_camera`]: { state: "on" },
      [`camera.${prefix}_camera`]: { state: "unavailable", attributes: {} },
    };
    ams._hass = { ...origHass, states: nextStates };
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const modal = document.querySelector(".bh-cam-modal-overlay");
    if (!modal) { ams._hass = origHass; return { ok: false, reason: "camera modal did not open" }; }
    const unavail = modal.querySelector("#cm-unavail");
    const feedImg = modal.querySelector("img.bh-cam-feed");
    const hdrTitle = modal.querySelector("#cm-hdr-title")?.textContent?.trim();
    const tabCam = modal.querySelector("#cm-tab-cam");
    const tab3d = modal.querySelector("#cm-tab-3d");
    const pill = modal.querySelector("#cm-live-txt")?.textContent?.trim();
    const retry = modal.querySelector("#cm-stage-retry");
    const ok = Boolean(
      unavail && getComputedStyle(unavail).display !== "none" &&
      /unavailable/i.test(unavail.textContent || "") &&
      feedImg && feedImg.classList.contains("is-hidden") &&
      hdrTitle && tabCam && tab3d && pill === "UNAVAILABLE" && retry
    );
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    ams._hass = origHass;
    return { ok, hdrTitle, pill, imgHidden: feedImg?.classList.contains("is-hidden") };
  });
  if (!camCheck.ok) throw new Error("Camera unavailable fallback check failed: " + JSON.stringify(camCheck));

  if (errors.length) throw new Error("Browser errors:\n" + errors.join("\n"));
  console.log(`Playwright UI harness PASS (0 errors, 0 leaked listeners, screenshots in ${shotDir})`);
} finally {
  await browser.close();
  server.close();
}
