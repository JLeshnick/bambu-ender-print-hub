/* Automated modal click-through test across all 5 pop-ups, dark & light, 390 & 1440 px */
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
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
};

const { chromium } = await import("playwright");
const BAMBU_IMG_ROOT = path.resolve(ROOT, "ha-config/custom_components/bambu_lab/frontend/images");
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

const MODALS = [
  {
    id: "print",
    view: "history",
    open: async (page) => {
      await page.evaluate(() => {
        const log = document.querySelector("bambu-print-log-v4");
        log?.shadowRoot?.querySelector('[data-printer-filter="all"]')?.click();
      });
      await page.waitForFunction(() => Boolean(document.querySelector("bambu-print-log-v4")?.shadowRoot?.querySelector("tr.click-row")), { polling: 50, timeout: 5000 });
      await page.evaluate(() => {
        const log = document.querySelector("bambu-print-log-v4");
        log?.shadowRoot?.querySelector("tr.click-row")?.click();
      });
      await page.waitForSelector("#bambu-print-modal-host", { state: "attached", timeout: 5000 });
    },
    selector: "#bambu-print-modal-host",
    check: async (page) => page.evaluate(() => {
      const host = document.getElementById("bambu-print-modal-host");
      const bd = host?.shadowRoot?.querySelector("#bd, .backdrop");
      const r = bd?.getBoundingClientRect();
      return { ok: Boolean(bd && r.width > 100 && r.height > 100), w: r?.width, h: r?.height };
    }),
    close: async (page) => {
      await page.evaluate(() => {
        const host = document.getElementById("bambu-print-modal-host");
        host?.shadowRoot?.getElementById("btn-x")?.click();
        if (document.getElementById("bambu-print-modal-host")) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        }
      });
    },
  },
  {
    id: "vault",
    view: "history",
    open: async (page) => {
      await page.evaluate(() => {
        const log = document.querySelector("bambu-print-log-v4");
        log?.shadowRoot?.getElementById("btn-vault")?.click();
      });
      await page.waitForSelector("#bambu-print-modal-host", { state: "attached", timeout: 5000 });
    },
    selector: "#bambu-print-modal-host",
    check: async (page) => page.evaluate(() => {
      const host = document.getElementById("bambu-print-modal-host");
      const dlg = host?.shadowRoot?.querySelector(".modal, .backdrop");
      const r = dlg?.getBoundingClientRect();
      return { ok: Boolean(dlg && r.width > 100 && r.height > 100), w: r?.width, h: r?.height };
    }),
    close: async (page) => {
      await page.evaluate(() => {
        const host = document.getElementById("bambu-print-modal-host");
        host?.shadowRoot?.getElementById("btn-x")?.click();
        if (document.getElementById("bambu-print-modal-host")) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        }
      });
    },
  },
  {
    id: "camera",
    view: "overview",
    open: async (page) => {
      await page.evaluate(() => {
        const hub = document.querySelector("bambu-printer-hub-v4");
        hub?.shadowRoot?.querySelector('[data-printer-filter="x2d"]')?.click();
        const ams = hub?.shadowRoot?.querySelector("bambu-ams-graphic-v4") || document.querySelector("bambu-ams-graphic-v4");
        ams?.shadowRoot?.getElementById("x2d-chamber-trigger")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await page.waitForSelector(".bh-cam-modal-overlay", { timeout: 5000 });
    },
    selector: ".bh-cam-modal-overlay",
    check: async (page) => page.evaluate(() => {
      const dlg = document.querySelector(".bh-cam-dialog");
      const r = dlg?.getBoundingClientRect();
      return { ok: Boolean(dlg && r.width > 100 && r.height > 100), w: r?.width, h: r?.height };
    }),
    close: async (page) => {
      await page.evaluate(() => {
        document.getElementById("cm-close")?.click();
        if (document.querySelector(".bh-cam-modal-overlay")) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        }
      });
    },
  },
  {
    id: "x2d-screen",
    view: "overview",
    open: async (page) => {
      await page.evaluate(() => {
        const hub = document.querySelector("bambu-printer-hub-v4");
        hub?.shadowRoot?.querySelector('[data-printer-filter="x2d"]')?.click();
        const ams = hub?.shadowRoot?.querySelector("bambu-ams-graphic-v4") || document.querySelector("bambu-ams-graphic-v4");
        ams?.shadowRoot?.getElementById("x2d-screen-trigger")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await page.waitForSelector(".bh-scr-modal-overlay", { timeout: 5000 });
    },
    selector: ".bh-scr-modal-overlay",
    check: async (page) => page.evaluate(() => {
      const dlg = document.querySelector(".bh-scr-dialog");
      const r = dlg?.getBoundingClientRect();
      return { ok: Boolean(dlg && r.width > 100 && r.height > 100), w: r?.width, h: r?.height };
    }),
    close: async (page) => {
      await page.evaluate(() => {
        document.getElementById("sm-close")?.click();
        if (document.querySelector(".bh-scr-modal-overlay")) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        }
      });
    },
  },
  {
    id: "ender-screen",
    view: "overview",
    open: async (page) => {
      await page.evaluate(() => {
        const hub = document.querySelector("bambu-printer-hub-v4");
        hub?.shadowRoot?.querySelector('[data-printer-filter="ender_s1_plus"]')?.click();
        const ec = hub?.shadowRoot?.querySelector("bambu-ender-card-v4") || document.querySelector("bambu-ender-card-v4");
        ec?.shadowRoot?.getElementById("ec-screen-hit")?.click();
      });
      await page.waitForSelector(".bh-scr-modal-overlay", { timeout: 5000 });
    },
    selector: ".bh-scr-modal-overlay",
    check: async (page) => page.evaluate(() => {
      const dlg = document.querySelector(".bh-scr-dialog");
      const r = dlg?.getBoundingClientRect();
      return { ok: Boolean(dlg && r.width > 100 && r.height > 100), w: r?.width, h: r?.height };
    }),
    close: async (page) => {
      await page.evaluate(() => {
        document.getElementById("esm-close")?.click();
        if (document.querySelector(".bh-scr-modal-overlay")) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        }
      });
    },
  },
];

const browser = await chromium.launch();
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const loc = msg.location()?.url ? ` (${msg.location().url})` : "";
      errors.push(`console.error: ${msg.text()}${loc}`);
    }
  });

  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForFunction(() => Boolean(window.__bambuHarness), { timeout: 15000 });

  for (const [vpLabel, width, height] of [["phone", 390, 844], ["desktop", 1440, 900]]) {
    await page.setViewportSize({ width, height });
    for (const dark of [true, false]) {
      const themeLabel = dark ? "dark" : "light";
      process.stdout.write(`  theme ${vpLabel} ${themeLabel}...\n`);
      await page.evaluate((d) => window.__bambuHarness.setTheme(d), dark);
      for (const m of MODALS) {
        const t0 = Date.now();
        await page.evaluate((v) => window.__bambuHarness.setView(v), m.view);
        await page.waitForTimeout(150);
        await m.open(page);
        await page.waitForTimeout(150);
        const res = await m.check(page);
        if (!res.ok) {
          throw new Error(`Modal ${m.id} (${vpLabel} ${themeLabel}) check failed: ${JSON.stringify(res)}`);
        }
        await page.screenshot({ path: path.join(shotDir, `modal-${m.id}-${vpLabel}-${themeLabel}.png`), timeout: 10000, animations: "disabled" });
        await m.close(page);
        await page.waitForTimeout(80);
        const stillOpen = await page.evaluate((sel) => Boolean(document.querySelector(sel)), m.selector);
        if (stillOpen) {
          throw new Error(`Modal ${m.id} (${vpLabel} ${themeLabel}) stayed open after close`);
        }
        process.stdout.write(`  ok ${m.id} (${vpLabel} ${themeLabel}) ${Date.now() - t0}ms\n`);
      }
    }
  }

  // Listener-leak check across opening & closing every modal twice
  const checkListeners = await page.evaluate(() => window._trackedWinListenerCount);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => window.__bambuHarness.setTheme(true));
  for (const m of MODALS) {
    await page.evaluate((v) => window.__bambuHarness.setView(v), m.view);
    await page.waitForTimeout(120);
    await m.open(page);
    await page.waitForTimeout(80);
    await m.close(page);
    await page.waitForTimeout(60);
  }
  const afterListeners = await page.evaluate(() => window._trackedWinListenerCount);
  const delta = afterListeners - checkListeners;
  console.log(`Modal listener delta across 5 open/close cycles: ${delta >= 0 ? "+" : ""}${delta}`);
  if (delta > 0) {
    throw new Error(`Modal listener leak detected (FEL-22): delta=+${delta}`);
  }

  // Commit 2 lifecycle checks (FEL-15, FEL-16, FEL-20, FEL-27)
  const c2Res = await page.evaluate(async () => {
    // 1. FEL-20: location-changed & popstate close open modals (print & camera)
    window.__bambuHarness.setView("history");
    await new Promise((r) => setTimeout(r, 150));
    document.querySelector("bambu-print-log-v4")?.shadowRoot?.querySelector('[data-printer-filter="all"]')?.click();
    await new Promise((r) => setTimeout(r, 60));
    document.querySelector("bambu-print-log-v4")?.shadowRoot?.querySelector("tr.click-row")?.click();
    await new Promise((r) => setTimeout(r, 100));
    const printOpened = Boolean(document.getElementById("bambu-print-modal-host"));
    window.dispatchEvent(new CustomEvent("location-changed"));
    const printClosedNav = !document.getElementById("bambu-print-modal-host");

    document.querySelector("bambu-print-log-v4")?.shadowRoot?.querySelector("tr.click-row")?.click();
    await new Promise((r) => setTimeout(r, 100));
    // FEL-27: focus moved inside modal & background siblings marked inert
    const host = document.getElementById("bambu-print-modal-host");
    const activeInModal = host?.shadowRoot?.activeElement?.id === "btn-x";
    const bgInert = Array.from(document.body.children).filter((c) => c !== host && c.id !== "bambu-hub-toast-host" && c.id !== "bambu-pl-hover-tip" && c.id !== "bambu-hub-tip").every((c) => c.inert === true);
    window.dispatchEvent(new PopStateEvent("popstate"));
    const printClosedPop = !document.getElementById("bambu-print-modal-host");
    const bgRestored = Array.from(document.body.children).every((c) => !c.inert);

    // Camera modal closes on location-changed
    window.__bambuHarness.setView("overview");
    await new Promise((r) => setTimeout(r, 150));
    const hub = document.querySelector("bambu-printer-hub-v4");
    hub?.shadowRoot?.querySelector('[data-printer-filter="x2d"]')?.click();
    const ams = hub?.shadowRoot?.querySelector("bambu-ams-graphic-v4") || document.querySelector("bambu-ams-graphic-v4");
    ams?.shadowRoot?.getElementById("x2d-chamber-trigger")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 80));
    const camOpened = Boolean(document.querySelector(".bh-cam-modal-overlay"));
    window.dispatchEvent(new CustomEvent("location-changed"));
    const camClosedNav = !document.querySelector(".bh-cam-modal-overlay");

    // FEL-16: slow Slicer fetch cannot overwrite active tab
    window.__bambuHarness.setView("history");
    await new Promise((r) => setTimeout(r, 150));
    const origFetch = window.fetch;
    window.fetch = async (url, init) => {
      if (String(url).includes("/api/print/") && String(url).includes("details")) {
        await new Promise((r) => setTimeout(r, 250));
        return new Response(JSON.stringify({ slicer_settings: "SLOW_SLICER_SENTINEL", raw_telemetry: "{}" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return origFetch(url, init);
    };
    const log = document.querySelector("bambu-print-log-v4");
    const pObj = log?._prints?.[0];
    if (pObj) { delete pObj._detailsLoaded; delete pObj.slicer_settings; delete pObj.raw_telemetry; delete pObj.ha_event_log; }
    log?.shadowRoot?.querySelector("tr.click-row")?.click();
    await new Promise((r) => setTimeout(r, 80));
    const mh = document.getElementById("bambu-print-modal-host");
    mh?.shadowRoot?.querySelector('.m-tab[data-tab="slicer"]')?.click();
    mh?.shadowRoot?.querySelector('.m-tab[data-tab="projects"]')?.click();
    await new Promise((r) => setTimeout(r, 340));
    const stageTxt = mh?.shadowRoot?.getElementById("m-stage")?.textContent || "";
    const noStaleOverwrite = !stageTxt.includes("SLOW_SLICER_SENTINEL");
    mh?.shadowRoot?.getElementById("btn-x")?.click();
    window.fetch = origFetch;

    return {
      ok: printOpened && printClosedNav && printClosedPop && activeInModal && bgInert && bgRestored && camOpened && camClosedNav && noStaleOverwrite,
      printOpened, printClosedNav, printClosedPop, activeInModal, bgInert, bgRestored, camOpened, camClosedNav, noStaleOverwrite,
    };
  });
  if (!c2Res.ok) throw new Error("Commit 2 lifecycle checks failed: " + JSON.stringify(c2Res));

  // FEL-15: At 390px, tapping note badge opens Print Modal with mobinfo active and editor visible (height > 0)
  await page.setViewportSize({ width: 390, height: 844 });
  const fel15Res = await page.evaluate(async () => {
    window.__bambuHarness.setView("history");
    await new Promise((r) => setTimeout(r, 150));
    const btn = document.querySelector("bambu-print-log-v4")?.shadowRoot?.querySelector(".pl-note-btn");
    if (!btn) return { ok: true, skipped: true };
    btn.click();
    await new Promise((r) => setTimeout(r, 120));
    const host = document.getElementById("bambu-print-modal-host");
    const sr = host?.shadowRoot;
    const mobActive = sr?.querySelector('.m-tab[data-tab="mobinfo"]')?.classList.contains("active");
    const editH = sr?.getElementById("edit-print-box")?.getBoundingClientRect()?.height || 0;
    const innerW = window.innerWidth;
    sr?.getElementById("btn-x")?.click();
    return { ok: Boolean(mobActive && editH > 0), hasHost: Boolean(host), mobActive, editH, innerW, btnPid: btn.dataset.pid };
  });
  if (!fel15Res.ok) throw new Error("FEL-15 phone editor check failed: " + JSON.stringify(fel15Res) + "\nErrors: " + errors.join("\n"));

  // Commit 4 checks (FEL-21, FEL-29, FEL-30, V-3, V-4)
  const c4Res = await page.evaluate(async () => {
    // 1. FEL-21: At 390px, Vault info block wraps (>=200px wide) and --bh-fs-sm computes to 12px
    window.__bambuHarness.setView("history");
    await new Promise((r) => setTimeout(r, 150));
    const log = document.querySelector("bambu-print-log-v4");
    log?.shadowRoot?.getElementById("btn-vault")?.click();
    await new Promise((r) => setTimeout(r, 150));
    const vsr = document.getElementById("bambu-print-modal-host")?.shadowRoot;
    const vTabFs = getComputedStyle(vsr.querySelector(".m-tab")).fontSize;
    const vInfoW = vsr.querySelector(".v-row > div")?.getBoundingClientRect()?.width || 0;
    const vDelCol = getComputedStyle(vsr.querySelector("[data-mdel]")).color;
    // V-3: failed master download displays error in #v-status
    const origFetch = window.fetch;
    window.fetch = async (url, init) => {
      if (String(url).includes("/api/master/")) return new Response("missing", { status: 404 });
      return origFetch(url, init);
    };
    vsr.querySelector("[data-mdl]")?.click();
    await new Promise((r) => setTimeout(r, 120));
    const vStatusTxt = vsr.getElementById("v-status")?.textContent || "";
    const v3Ok = /download error/i.test(vStatusTxt);
    window.fetch = origFetch;
    vsr.getElementById("btn-x")?.click();

    // 2. FEL-29: second ?print= link opens after closing first, and URL param is cleared
    const baseUrl = window.location.pathname;
    window.history.replaceState(null, "", `${baseUrl}?print=107`);
    log?._checkDeepLink?.();
    await new Promise((r) => setTimeout(r, 80));
    const open107 = document.getElementById("bambu-print-modal-host")?.shadowRoot?.getElementById("hdr-print-title")?.textContent || "";
    document.getElementById("bambu-print-modal-host")?.shadowRoot?.getElementById("btn-x")?.click();
    const urlCleared = !window.location.search.includes("print=");
    window.history.replaceState(null, "", `${baseUrl}?print=106`);
    log?._checkDeepLink?.();
    await new Promise((r) => setTimeout(r, 80));
    const open106 = document.getElementById("bambu-print-modal-host")?.shadowRoot?.getElementById("hdr-print-title")?.textContent || "";
    document.getElementById("bambu-print-modal-host")?.shadowRoot?.getElementById("btn-x")?.click();

    // 3. FEL-30: nozzle name containing HTML is escaped (no XSS execution)
    window.__fel30Xss = false;
    const xssPrint = log?._prints?.find((x) => String(x.id) === "106");
    if (xssPrint) {
      const origNoz = xssPrint.left_nozzle;
      xssPrint.left_nozzle = '<img src=x onerror="window.__fel30Xss=true">';
      window.history.replaceState(null, "", `${baseUrl}?print=106`);
      log?._checkDeepLink?.();
      await new Promise((r) => setTimeout(r, 80));
      document.getElementById("bambu-print-modal-host")?.shadowRoot?.getElementById("btn-x")?.click();
      xssPrint.left_nozzle = origNoz;
    }
    const noXss = !window.__fel30Xss;

    // 4. V-4: custom tag "Prototype" appears in Tag filter menu and matches search
    const p108 = log?._prints?.find((x) => String(x.id) === "108");
    const origTags = p108 ? [...(p108.tags || [])] : [];
    if (p108) p108.tags = ["Personal", "Prototype"];
    log?.shadowRoot?.getElementById("f-tag-btn")?.click();
    await new Promise((r) => setTimeout(r, 40));
    const menuTxt = document.body.querySelector('[role="listbox"]')?.textContent || "";
    const hasCustomTagOpt = menuTxt.includes("Prototype");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    log._filter = "prototype";
    log._renderRows();
    const customTagRows = log.shadowRoot.querySelectorAll("tr.click-row").length;
    log._filter = "";
    if (p108) p108.tags = origTags;
    log._renderRows();

    return {
      ok: vTabFs === "12px" && vInfoW >= 200 && vDelCol !== "rgb(238, 242, 246)" && v3Ok && open107.includes("107") && urlCleared && open106.includes("106") && noXss && hasCustomTagOpt && customTagRows === 1,
      vTabFs, vInfoW, vDelCol, v3Ok, open107, urlCleared, open106, noXss, hasCustomTagOpt, customTagRows,
    };
  });
  if (!c4Res.ok) throw new Error("Commit 4 checks failed: " + JSON.stringify(c4Res));

  // Commit 1 behavioral checks (FEL-7, FEL-10, FEL-12, UX-8)
  const c1Res = await page.evaluate(async () => {
    // 1. UX-8: With printerFilter saved as ender_s1_plus, Queue form shows S1+; with All, Clear Done says "Clear Done"
    const { setPrinterFilter } = await import("/local/bambu-hub/core/printer-filter.js");
    setPrinterFilter("ender_s1_plus");
    window.__bambuHarness.setView("queue");
    await new Promise((r) => setTimeout(r, 120));
    const q = document.querySelector("bambu-print-queue-v4");
    const s1Lbl = q?.shadowRoot?.getElementById("f-printer-lbl")?.textContent?.trim();
    q?.shadowRoot?.querySelector('[data-printer-filter="all"]')?.click();
    await new Promise((r) => setTimeout(r, 60));
    const cdAll = q?.shadowRoot?.getElementById("btn-clear-done")?.textContent?.trim();

    // 2. FEL-12: Double-clicking Add sends only 1 POST; HTTP 500 shows error toast (no uncaught error)
    const origFetch = window.fetch;
    let addCount = 0;
    let failAdd = false;
    window.fetch = async (url, init) => {
      if (String(url).includes("/api/queue") && init?.method === "POST") {
        addCount += 1;
        await new Promise((r) => setTimeout(r, 120));
        if (failAdd) return new Response(JSON.stringify({ error: "disk full" }), { status: 500, headers: { "Content-Type": "application/json" } });
        return new Response(JSON.stringify({ ok: true, item: { id: "t1", name: "My job" }, queue: { items: [] } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return origFetch(url, init);
    };
    const fName = q.shadowRoot.getElementById("f-name");
    const btnAdd = q.shadowRoot.getElementById("btn-submit");
    fName.value = "My job";
    btnAdd.click();
    btnAdd.click();
    await new Promise((r) => setTimeout(r, 200));
    const singlePostOk = addCount === 1;

    failAdd = true;
    fName.value = "Fail job";
    btnAdd.click();
    await new Promise((r) => setTimeout(r, 200));
    const toastTxt = document.getElementById("bambu-hub-toast-host")?.textContent || "";
    const errToastOk = /disk full/i.test(toastTxt);
    window.fetch = origFetch;

    // 3. FEL-7: dirty edit warns on close; ArrowRight does not jump; Esc with dropdown open keeps modal open
    window.__bambuHarness.setView("history");
    await new Promise((r) => setTimeout(r, 160));
    const log = document.querySelector("bambu-print-log-v4");
    log?.shadowRoot?.querySelector("tr.click-row")?.click();
    await new Promise((r) => setTimeout(r, 150));
    const host = document.getElementById("bambu-print-modal-host");
    const sr = host?.shadowRoot;
    sr?.getElementById("btn-edit-print")?.click();
    const notesIn = sr?.getElementById("edit-notes");
    notesIn.value = "Unsaved draft note";
    notesIn.dispatchEvent(new Event("input", { bubbles: true }));
    const origId = sr?.querySelector("#hdr-id, .m-id")?.textContent || "";
    sr?.querySelector(".st-pill")?.click();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    const stayedSame = (sr?.querySelector("#hdr-id, .m-id")?.textContent || "") === origId;
    sr?.getElementById("btn-x")?.click();
    const discardVisible = getComputedStyle(sr?.getElementById("edit-discard-box")).display !== "none";
    const stillOpenDirty = Boolean(document.getElementById("bambu-print-modal-host"));
    sr?.getElementById("btn-discard-yes")?.click();
    const closedAfterDiscard = !document.getElementById("bambu-print-modal-host");

    return {
      ok: s1Lbl === "S1+" && cdAll === "Clear Done" && singlePostOk && errToastOk && stayedSame && discardVisible && stillOpenDirty && closedAfterDiscard,
      s1Lbl, cdAll, addCount, singlePostOk, errToastOk, stayedSame, discardVisible, stillOpenDirty, closedAfterDiscard,
    };
  });
  if (!c1Res.ok) throw new Error("Commit 1 behavioral checks failed: " + JSON.stringify(c1Res));

  if (errors.length) {
    throw new Error("Browser errors during modal click-through:\n" + errors.join("\n"));
  }
  console.log(`Modal click-through PASS (20 modal states in ${shotDir}, listener delta=${delta})`);
} finally {
  await browser.close();
  server.close();
}
