// Click through Home Assistant the way docs/SETUP.md describes, taking a screenshot at each step.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE = process.env.HA_BASE;
const HOST = new URL(BASE).hostname;
const SHOTS = process.env.SHOTS;
const PROFILE = "/tmp/ha-profile";
const part = process.argv[2];
const soft = [];

const ctx = await chromium.launchPersistentContext(PROFILE, { viewport: { width: 1200, height: 760 }, colorScheme: "light" });
const page = ctx.pages()[0] || (await ctx.newPage());
page.setDefaultTimeout(20000);

const wait = (ms) => page.waitForTimeout(ms);
const shot = (name, opts = {}) => page.screenshot({ path: path.join(SHOTS, `${name}.png`), ...opts });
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

async function restartHa() {
  await page.evaluate(() => document.querySelector("home-assistant").hass.callService("homeassistant", "restart")).catch(() => {});
  await wait(15000);
  for (let i = 0; i < 60; i += 1) {
    const ok = await fetch(`${BASE}/manifest.json`).then((r) => r.ok).catch(() => false);
    if (ok) break;
    await wait(2000);
  }
  await wait(15000);
}

async function install(query, card, slug) {
  await page.goto(`${BASE}/config/marketplace`);
  await wait(4000);
  await shot(`${slug}-0-marketplace`);
  const search = page.getByRole("textbox").or(page.getByRole("searchbox")).first();
  await search.fill(query);
  await wait(3000);
  await shot(`${slug}-1-search`);
  await page.getByText(card, { exact: true }).first().click();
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
    await page.getByLabel(/^name/i).first().fill("Alex");
    await page.getByLabel(/^username/i).first().fill("alex");
    await page.getByLabel(/^password/i).first().fill("install-test-only");
    await page.getByLabel(/confirm password/i).first().fill("install-test-only");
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
    const token = await ws({ type: "auth/long_lived_access_token", client_name: "print-hub", lifespan: 3650 });
    fs.writeFileSync("/tmp/ha_token", token, { mode: 0o600 });
    console.log("::add-mask::" + token);
    await ws({ type: "config/core/update", unit_system: "us_customary" });
  });
  await step("settings page", async () => {
    await page.goto(`${BASE}/config/dashboard`);
    await wait(4000);
    await shot("ha-5-settings");
  }, { required: false });
  await step("marketplace consent", async () => {
    await page.goto(`${BASE}/config/marketplace`);
    await wait(5000);
    await shot("mp-1-consent");
    fs.writeFileSync(path.join(SHOTS, "mp-1.txt"), await page.locator("body").ariaSnapshot());
    const box = page.getByRole("checkbox").first();
    if (await box.isVisible().catch(() => false)) await box.click();
    await btn(/continue/i).click({ timeout: 5000 }).catch(() => {});
    await wait(20000);
    await shot("mp-2-browse");
    fs.writeFileSync(path.join(SHOTS, "mp-2.txt"), await page.locator("body").ariaSnapshot());
  });
  await step("install Bambu Lab", () => install("Bambu Lab", "Bambu Lab", "bambu"), { required: false });
  await step("install Moonraker", () => install("Moonraker", "Moonraker", "moonraker"));
  await step("restart", restartHa);
  await step("add Moonraker integration", async () => {
    await page.goto(`${BASE}/config/integrations/dashboard`);
    await wait(5000);
    await shot("int-1-list");
    await btn(/add integration/i).click();
    await wait(2500);
    await page.getByRole("textbox").or(page.getByRole("searchbox")).last().fill("Moonraker");
    await wait(2000);
    await shot("int-2-search");
    await page.getByText("Moonraker", { exact: true }).last().click();
    await wait(3000);
    await shot("int-3-form-blank");
    fs.writeFileSync(path.join(SHOTS, "int-3.txt"), await page.locator("body").ariaSnapshot());
    await page.getByLabel(/^(host|url)/i).last().fill(HOST);
    await page.getByLabel(/name/i).last().fill("Ender S1 Plus");
    await wait(500);
    await shot("int-4-form");
    await btn(/submit/i).click();
    await wait(8000);
    await shot("int-5-done");
    await btn(/finish|skip and finish/i).click({ timeout: 5000 }).catch(() => {});
    await wait(3000);
    const ids = await page.evaluate(() => Object.keys(document.querySelector("home-assistant").hass.states).filter((e) => e.includes("ender")));
    fs.writeFileSync(path.join(SHOTS, "ender-entities.txt"), ids.join("\n"));
    if (!ids.includes("sensor.ender_s1_plus_current_print_state")) throw new Error(`entities: ${ids.slice(0, 5)} (${ids.length})`);
  });
  await step("Bambu wizard", async () => {
    await page.goto(`${BASE}/config/integrations/dashboard`);
    await wait(4000);
    await btn(/add integration/i).click();
    await wait(2500);
    await page.getByRole("textbox").or(page.getByRole("searchbox")).last().fill("Bambu Lab");
    await wait(2000);
    await page.getByText("Bambu Lab", { exact: true }).last().click();
    await wait(4000);
    await shot("bambu-5-wizard");
    fs.writeFileSync(path.join(SHOTS, "bambu-5.txt"), await page.locator("body").ariaSnapshot());
  }, { required: false });
  await step("token page", async () => {
    await page.goto(`${BASE}/profile/security`);
    await wait(4000);
    await btn(/create token/i).scrollIntoViewIfNeeded();
    await shot("token-1-page");
    await btn(/create token/i).click();
    await wait(1500);
    await page.getByRole("textbox").last().fill("print-hub");
    await shot("token-2-name");
  }, { required: false });
}

if (part === "states") {
  await step("developer tools states", async () => {
    await page.goto(`${BASE}/developer-tools/state`);
    await wait(5000);
    await page.getByRole("textbox").or(page.getByRole("searchbox")).first().waitFor();
    await shot("states-1-all");
    fs.writeFileSync(path.join(SHOTS, "states.txt"), (await page.locator("body").ariaSnapshot()).slice(0, 6000));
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
    await page.locator('[data-printer-filter="ender_s1_plus"]').first().click();
    await wait(3000);
    await shot("dash-ender");
  });
  await step("spoolman", async () => {
    await page.goto(`http://${HOST}:7912`);
    await wait(5000);
    await shot("spoolman-1-home");
    await page.goto(`http://${HOST}:7912/spool`);
    await wait(4000);
    await shot("spoolman-2-spools");
  }, { required: false });
  await step("spoolmansync", async () => {
    await page.goto(`http://${HOST}:3000`);
    await wait(6000);
    await shot("sync-1-home");
    fs.writeFileSync(path.join(SHOTS, "sync-1.txt"), `${page.url()}\n${await page.locator("body").ariaSnapshot()}`);
    await page.goto(`http://${HOST}:3000/settings`);
    await wait(4000);
    await shot("sync-2-settings", { fullPage: true });
    fs.writeFileSync(path.join(SHOTS, "sync-2.txt"), await page.locator("body").ariaSnapshot());
  }, { required: false });
}

await ctx.close();
if (soft.length) console.log(`Steps needing a look: ${soft.join(", ")}`);
