// Click through Home Assistant the way docs/SETUP.md describes, taking a screenshot at each step.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE = process.env.HA_BASE;
const HOST = new URL(BASE).hostname;
const SHOTS = process.env.SHOTS;
const PROFILE = "/tmp/ha-profile";
const part = process.argv[2];
const MODE = process.env.MODE || "both";
const has = (p) => MODE === "both" || MODE === p;
const soft = [];

const ctx = await chromium.launchPersistentContext(PROFILE, { viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2, colorScheme: "light" });
const page = ctx.pages()[0] || (await ctx.newPage());
page.setDefaultTimeout(20000);

const wait = (ms) => page.waitForTimeout(ms);
const shot = async (name, opts = {}) => {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), ...opts });
  const aria = await page.locator("body").ariaSnapshot().catch(() => "");
  fs.writeFileSync(path.join(SHOTS, `${name}.txt`), `${page.url()}\n${aria.slice(0, 20000)}`);
};
const field = (name) => page.getByRole("textbox", { name }).last();
const btn = (name) => page.getByRole("button", { name }).first();

async function step(name, fn, { required = true } = {}) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    await shot(`FAIL-${name.replace(/\W+/g, "-")}`).catch(() => {});
    const aria = await page.locator("body").ariaSnapshot().catch(() => "");
    fs.writeFileSync(path.join(SHOTS, `FAIL-${name.replace(/\W+/g, "-")}.txt`), `${page.url()}\n${err.message}\n\n${aria}`);
    console.log(`FAIL ${name}: ${String(err.message).split("\n")[0]}`);
    if (required) { await ctx.close(); process.exit(1); }
    soft.push(name);
  }
}

// Run a Home Assistant WebSocket command as the logged-in user.
const ws = (msg) => page.evaluate((m) => document.querySelector("home-assistant").hass.callWS(m), msg);

async function openMarketplace() {
  await page.goto(`${BASE}/config/dashboard`);
  await page.getByText("Marketplace", { exact: true }).first().click();
  await wait(4000);
}

async function install(query, card, slug) {
  await openMarketplace();
  await shot(`${slug}-0-marketplace`);
  const search = page.getByPlaceholder(/^search \d+/i);
  await search.fill(query);
  await wait(3000);
  await shot(`${slug}-1-search`);
  await page.getByRole("button", { name: card, exact: true }).first().click();
  await wait(3000);
  await shot(`${slug}-2-detail`);
  await btn(/^install$/i).click();
  await wait(2000);
  await shot(`${slug}-3-confirm`);
  await page.getByRole("button", { name: /^install$/i }).last().click();
  await wait(12000);
  await shot(`${slug}-4-installed`);
}

if (part === "first") {
  await step("onboarding welcome", async () => {
    await page.goto(BASE);
    await btn(/create my smart home/i).waitFor({ timeout: 60000 });
    await wait(1500);
    await shot("ha-1-welcome");
    await btn(/create my smart home/i).click();
  });
  await step("onboarding account", async () => {
    await field(/^name/i).fill("Alex");
    await field(/^username/i).fill("alex");
    await field(/^password/i).fill("install-test-only");
    await field(/confirm password/i).fill("install-test-only");
    await wait(500);
    await shot("ha-2-account");
    await btn(/create account/i).click();
  });
  for (let i = 0; i < 6; i += 1) {
    await wait(4000);
    if (!page.url().includes("onboarding")) break;
    await shot(`ha-3-onboarding-${i}`);
    await step(`onboarding next ${i}`, async () => {
      await page.getByRole("button", { name: /^(next|finish)$/i }).last().click({ timeout: 8000 });
    }, { required: false });
  }
  await step("home", async () => {
    await wait(6000);
    await shot("ha-4-home");
    await ws({ type: "config/core/update", unit_system: "us_customary" });
  });
  await step("settings page", async () => {
    await page.goto(`${BASE}/config/dashboard`);
    await wait(4000);
    await shot("ha-5-settings");
  }, { required: false });
  await step("marketplace consent", async () => {
    await openMarketplace();
    await shot("mp-1-consent");
    await page.getByText("I understand the risks and agree").click();
    await wait(500);
    await shot("mp-1-consent-ticked");
    await btn(/^continue$/i).click();
    await wait(3000);
    await shot("mp-2-browse");
  });
  if (has("bambu")) await step("install Bambu Lab", () => install("Bambu Lab", "Bambu Lab", "bambu"), { required: false });
  if (has("ender")) await step("connect the Ender through Moonraker", async () => {
    await install("Moonraker", "Moonraker", "moonraker");
    await field(/^host/i).fill(HOST);
    await wait(300);
    await shot("moonraker-5-host");
    await field(/printer.s name/i).fill("Ender S1 Plus");
    await field(/printer.s name/i).scrollIntoViewIfNeeded();
    await wait(500);
    await shot("moonraker-6-name");
    await btn(/^submit$/i).click();
    await wait(8000);
    await shot("moonraker-7-done");
    await btn(/finish/i).click({ timeout: 5000 }).catch(() => {});
    await wait(5000);
    const ids = await page.evaluate(() => Object.keys(document.querySelector("home-assistant").hass.states).filter((e) => e.includes("ender")));
    fs.writeFileSync(path.join(SHOTS, "ender-entities.txt"), ids.join("\n"));
    if (!ids.includes("sensor.ender_s1_plus_current_print_state")) throw new Error(`entities: ${ids.slice(0, 5)} (${ids.length})`);
  });
  await step("integrations page", async () => {
    await page.goto(`${BASE}/config/integrations/dashboard`);
    await wait(5000);
    await shot("int-1-list");
  }, { required: false });
  await step("token page", async () => {
    await page.goto(`${BASE}/profile/security`);
    await wait(4000);
    await btn(/create token/i).scrollIntoViewIfNeeded();
    await shot("token-1-page");
    await btn(/create token/i).click();
    await wait(1500);
    await page.getByRole("textbox").last().fill("print-hub");
    await wait(500);
    await shot("token-2-name");
    await btn(/^cancel$/i).click();
  }, { required: false });
}

if (part === "first") {
  await step("create token", async () => {
    const token = await ws({ type: "auth/long_lived_access_token", client_name: "print-hub", lifespan: 3650 });
    console.log("::add-mask::" + token);
    fs.writeFileSync("/tmp/ha_token", token, { mode: 0o600 });
  });
}

if (part === "states") {
  await step("developer tools states", async () => {
    await page.goto(`${BASE}/developer-tools/state`);
    await wait(5000);
    await page.getByRole("textbox").or(page.getByRole("searchbox")).first().waitFor();
    await shot("states-1-all");
    const f = page.getByRole("textbox", { name: /filter entities|^entity/i }).first();
    await f.fill("print_status");
    await wait(2000);
    await shot("states-2-filtered");
  }, { required: false });
}

if (part === "dashboard") {
  await page.setViewportSize({ width: 1400, height: 900 });
  for (const v of ["overview", "queue", "history", "analytics", "telemetry", "spoolman", "system"]) {
    await step(`dashboard ${v}`, async () => {
      await page.goto(`${BASE}/3d-printing/${v}`);
      await wait(v === "overview" ? 12000 : 7000);
      await shot(`dash-${v}`);
    }, { required: false });
  }
  await step("printer card rendered", async () => {
    await page.goto(`${BASE}/3d-printing/overview`);
    await page.locator("bambu-printer-hub-v4").waitFor({ state: "attached", timeout: 30000 });
    if (MODE === "both") await page.locator('[data-printer-filter="ender_s1_plus"]').first().click();
    await wait(3000);
    await shot("dash-last-printer");
    const card = MODE === "bambu" ? "bambu-ams-graphic-v4" : "bambu-ender-card-v4";
    await page.locator(card).waitFor({ state: "visible", timeout: 5000 });
  });
  await step("spoolman", async () => {
    await page.goto(`http://${HOST}:7912`);
    await wait(5000);
    await shot("spoolman-1-home");
    await btn(/add spools/i).click();
    await wait(3000);
    await shot("spoolman-2-add");
  }, { required: false });
  if (has("bambu")) await step("spoolmansync", async () => {
    await page.goto(`http://${HOST}:3000`);
    await wait(6000);
    await shot("sync-1-home");
    await page.goto(`http://${HOST}:3000/settings`);
    await wait(4000);
    await shot("sync-2-settings");
    await page.getByPlaceholder("http://homeassistant.local:8123").fill(BASE);
    await btn(/connect with home assistant/i).click();
    await wait(6000);
    await shot("sync-3-authorize");
    if (page.url().startsWith(BASE)) {
      await field(/^username/i).fill("alex", { timeout: 5000 }).catch(() => {});
      await field(/^password/i).fill("install-test-only", { timeout: 5000 }).catch(() => {});
      await btn(/^(log in|authorize|allow)/i).click();
      await wait(8000);
    }
    await shot("sync-4-ha-connected");
    await page.goto(`http://${HOST}:3000/settings`);
    await wait(3000);
    await page.getByPlaceholder("http://localhost:7912").fill("http://spoolman:8000");
    await page.getByRole("button", { name: "Connect", exact: true }).last().click();
    await wait(4000);
    await shot("sync-5-both-connected");
    await page.goto(`http://${HOST}:3000`);
    await wait(4000);
    await shot("sync-6-dashboard");
  }, { required: false });
}

await ctx.close();
if (soft.length) console.log(`Steps needing a look: ${soft.join(", ")}`);
