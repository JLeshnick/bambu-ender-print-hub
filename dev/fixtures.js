/* Offline fixture data & mock Home Assistant / Vault backend for dev/harness.html */

export const PREFIX = "x2d_00m00a000000000";

const NOW = Date.now();
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

export const FIXTURE_TIMELINE = {
  generated_ms: NOW,
  tz: "America/Chicago",
  total_prints: 8,
  first_print_ms: NOW - 14 * DAY,
  prints: [
    {
      id: 108,
      name: "Skadis_Dual_Hook_v3.gcode.3mf",
      status: "Success",
      start_ms: NOW - 6 * HOUR,
      end_ms: NOW - 4.5 * HOUR,
      duration: "1h 32m",
      duration_mins: 92,
      weight_g: 42.5,
      left_g: 30.0,
      right_g: 12.5,
      cost: 0.94,
      filament: "Bambu PLA Matte Charcoal, Sunlu PETG Clear",
      filament_id: "1,2",
      color: "#334155",
      bar_color: "#334155",
      colors: ["#334155", "#E2E8F0"],
      left_nozzle: "Bambu 0.4mm Hardened (Stock #1)",
      right_nozzle: "Bambu 0.4mm Hardened (Stock #2)",
      left_k: "0.020",
      right_k: "0.042",
      bed: "Textured PEI Plate",
      notes: "Clean dual-nozzle print",
      // 11E.4 print_pauses (schema v5) — one resumed tangle + one unlabeled HMS pause
      pauses: [
        { id: 501, at: new Date(NOW - 5.6 * HOUR).toISOString(), s: 540, pct: 34, layer: 61, layers: 180, hms: "0700_2000_0002_0001", err: "", reason: "Spool tangle / jam", end: "resumed" },
        { id: 502, at: new Date(NOW - 5.0 * HOUR).toISOString(), s: 180, pct: 71, layer: 128, layers: 180, hms: "0700_8010", err: "", reason: "", end: "resumed" },
      ],
      slicer_settings: "layer_height = 0.2\ninfill_density = 20%\nwall_loops = 3",
      raw_telemetry: JSON.stringify({ print_type: "cloud", nozzle_diameter: "0.4" }),
      cover_url: "",
      snapshot_url: "",
      timelapse_file: "",
      tags: ["Personal"],
      project_files: [
        { name: "Skadis_Dual_Hook.3mf", source: "master", editable: true, size_bytes: 1482000, path: "/api/master/Skadis_Dual_Hook.3mf" },
      ],
      makerworld_url: "https://makerworld.com/en/models/123456",
      makerworld_title: "Skadis Modular Hook Set",
    },
    {
      id: 107,
      name: "Desk Cable Clip.gcode.3mf",
      status: "Success",
      start_ms: NOW - 1 * DAY - 3 * HOUR,
      end_ms: NOW - 1 * DAY - 1.2 * HOUR,
      duration: "1h 44m",
      duration_mins: 104,
      weight_g: 31.1,
      left_g: 31.1,
      right_g: 0,
      cost: 0.31,
      filament: "Sunlu PLA - Matte Sunny Orange",
      filament_id: "3",
      color: "#F97316",
      bar_color: "#F97316",
      colors: ["#F97316"],
      left_nozzle: "Bambu 0.4mm Hardened (Stock #1)",
      right_nozzle: "None / Empty",
      left_k: "0.022",
      right_k: null,
      bed: "Textured PEI Plate",
      notes: "",
      slicer_settings: "layer_height = 0.16\ninfill_density = 15%",
      raw_telemetry: JSON.stringify({ print_type: "cloud" }),
      cover_url: "",
      snapshot_url: "",
      timelapse_file: "",
      tags: ["Gift"],
      project_files: [],
    },
    {
      id: 106,
      name: "Gridfinity_2x3_Bin.gcode.3mf",
      status: "Failed",
      start_ms: NOW - 2 * DAY - 5 * HOUR,
      end_ms: NOW - 2 * DAY - 4 * HOUR,
      duration: "58m",
      duration_mins: 58,
      weight_g: 18.4,
      left_g: 18.4,
      right_g: 0,
      cost: 0.35,
      filament: "Bambu PLA Basic Jade White",
      filament_id: "4",
      color: "#E2E8F0",
      bar_color: "#E2E8F0",
      colors: ["#E2E8F0"],
      left_nozzle: "Bambu 0.4mm Hardened (Stock #1)",
      right_nozzle: "",
      left_k: "0.020",
      right_k: null,
      bed: "Textured PEI Plate",
      notes: "Bed adhesion slip on corner",
      slicer_settings: "layer_height = 0.2",
      raw_telemetry: JSON.stringify({ print_type: "cloud" }),
      cover_url: "",
      snapshot_url: "",
      timelapse_file: "",
      tags: ["Personal"],
      project_files: [],
    },
    {
      id: 105,
      name: "Cable_Clip_Mini_x12.gcode.3mf",
      status: "Cancelled",
      start_ms: NOW - 4 * DAY - 2 * HOUR,
      end_ms: NOW - 4 * DAY - 1.5 * HOUR,
      duration: "29m",
      duration_mins: 29,
      weight_g: 9.2,
      left_g: 9.2,
      right_g: 0,
      cost: 0.19,
      filament: "Polymaker PETG Teal",
      filament_id: "5",
      color: "#14B8A6",
      bar_color: "#14B8A6",
      colors: ["#14B8A6"],
      left_nozzle: "Aftermarket 0.6mm Hardened",
      right_nozzle: "",
      left_k: "0.035",
      right_k: null,
      bed: "Textured PEI Plate",
      notes: "Cancelled at 42%, layer 21/50",
      slicer_settings: "layer_height = 0.28",
      raw_telemetry: JSON.stringify({ print_type: "cloud" }),
      cover_url: "",
      snapshot_url: "",
      timelapse_file: "",
      tags: ["Gift"],
      project_files: [],
    },
  ],
};

export const FIXTURE_LINKS = {
  master_files: [
    { name: "Skadis_Dual_Hook.3mf", size_bytes: 1482000, mtime_ms: NOW - 7 * HOUR, linked_print_ids: [108] },
    { name: "Gridfinity_Baseplate_5x5.3mf", size_bytes: 942100, mtime_ms: NOW - 3 * DAY, linked_print_ids: [] },
  ],
  makerworld: {
    "108": { url: "https://makerworld.com/en/models/123456", design_title: "Skadis Modular Hook Set" },
  },
};

export const FIXTURE_QUEUE = {
  queued_count: 2,
  total_count: 3,
  updated_ms: NOW,
  items: [
    {
      id: "q-1",
      name: "AMS Desiccant Pod x4",
      spool_id: "1",
      filament: "Bambu PLA Matte Charcoal",
      color: "#334155",
      priority: "High",
      nozzle: "0.4mm",
      est_grams: 48,
      est_duration: "1h 50m",
      notes: "Textured PEI, 3 walls",
      status: "queued",
      created_ms: NOW - 5 * HOUR,
    },
    {
      id: "q-2",
      name: "Nozzle Wiper Tray",
      spool_id: "2",
      filament: "Sunlu PETG Clear",
      color: "#E2E8F0",
      priority: "Normal",
      nozzle: "0.4mm",
      est_grams: 22,
      est_duration: "45m",
      notes: "PETG on right nozzle",
      status: "queued",
      created_ms: NOW - 2 * HOUR,
    },
    {
      id: "q-3",
      name: "Bench Calibration Cube",
      spool_id: "3",
      filament: "Sunlu PLA - Matte Sunny Orange",
      color: "#F97316",
      priority: "Low",
      nozzle: "0.4mm",
      est_grams: 12,
      est_duration: "22m",
      notes: "",
      status: "done",
      created_ms: NOW - 1 * DAY,
    },
  ],
};

export const FIXTURE_PI_HEALTH = {
  ts: Math.floor(NOW / 1000),
  model: "Raspberry Pi 4 Model B Rev 1.4 (4 GB)",
  uptime: { human: "6d 14h" },
  cpu_pct: 6.4,
  load: [0.34, 0.28, 0.24],
  temp: { c: 51.2, f: 124.2 },
  throttled: "OK",
  mem: { total_mb: 3796, used_mb: 1620, avail_mb: 2176, kernel_mb: 168, used_pct: 42.7, swap_used_mb: 18 },
  stack_ram: { total_mb: 890, homeassistant: 620, syncthing: 98, spoolman: 76, spoolmansync: 54, project_vault: 42 },
  vscode: { active: 1, orphaned: 0, ram_mb: 280 },
  recent_issues: {
    errors_24h: 0,
    warnings_24h: 1,
    items: [
      {
        ts: "2026-12-15 05:32:10",
        svc: "project-vault",
        lvl: "WARN",
        msg: "Cloud tasks index skipped optional thumbnail refresh because offline fixture mode is active for testing expandable log panels (>150 chars so you can verify that expanding this log detail panel survives live sensor ticks without collapsing).",
      },
    ],
  },
  history: Array.from({ length: 24 }, (_, idx) => ({
    ts: Math.floor((NOW - (23 - idx) * HOUR) / 1000),
    cpu: 4 + (idx % 5) * 1.4,
    ram_pct: 41 + (idx % 4) * 0.8,
    temp_f: 121 + (idx % 6) * 0.9,
  })),
};

export const FIXTURE_STACK_VERSION = {
  version: "2.2.0",
  branch: "feat/5.3-local-ui-harness",
  commit: "dev0000",
  subject: "Local UI harness fixture",
  deployed_at: new Date(NOW - 30 * 60000).toISOString(),
  deployed_by: "harness",
  dirty: false,
  deploy_tag: "deploy-2026-12-15-2052",
  js_version: 75,
  verify_status: "PASS",
  branches: ["master", "feat/5.1-5.2-frontend-modules", "feat/5.3-local-ui-harness"],
  branch_info: [
    { name: "master", version: "2.1.0", commit: "abc1234", date: "Dec 15", subject: "Hybrid Tailscale UIs & global alerts" },
    { name: "feat/5.3-local-ui-harness", version: "2.2.0", commit: "dev0000", date: "Dec 15", subject: "Local UI harness" },
  ],
  tag_info: [{ name: "deploy-2026-12-15-2052", version: "2.1.0", commit: "abc1234", date: "Dec 15" }],
};

export const FIXTURE_SPOOLS = [
  { id: 1, filament_id: 1, label: "Bambu PLA Matte Charcoal", name: "PLA Matte Charcoal", vendor: "Bambu Lab", material: "PLA", remaining_g: 760, initial_g: 1000, pct: 76, color: "#334155", colors: ["#334155"], tray_key: "tray_1", location: "AMS 1 Tray 1", price: 19.99, extruder_temp: 220, bed_temp: 55, density: 1.32, spool_weight: 250, k_value_left: 0.02, k_value_right: null, flow_rate_left: 0.98, flow_rate_right: null, pa_nozzle_left: "0.4", pa_nozzle_right: "", comment: "Reliable daily driver", last_used: new Date(NOW - 5 * HOUR).toISOString(), archived: false },
  { id: 2, filament_id: 2, label: "Sunlu PETG Clear", name: "PETG Clear", vendor: "Sunlu", material: "PETG", remaining_g: 140, initial_g: 1000, pct: 14, color: "#E2E8F0", colors: ["#E2E8F0"], tray_key: "external_2", location: "Right External", price: 14.99, extruder_temp: 245, bed_temp: 75, density: 1.27, spool_weight: 200, k_value_left: null, k_value_right: 0.042, flow_rate_left: null, flow_rate_right: 0.95, pa_nozzle_left: "", pa_nozzle_right: "0.4", comment: "Dry at 60C before printing", last_used: new Date(NOW - 6 * HOUR).toISOString(), archived: false },
  { id: 3, filament_id: 3, label: "Sunlu PLA Sunny Orange", name: "PLA Sunny Orange", vendor: "Sunlu", material: "PLA", remaining_g: 580, initial_g: 1000, pct: 58, color: "#F97316", colors: ["#F97316"], tray_key: "tray_2", location: "AMS 1 Tray 2", price: 13.5, extruder_temp: 215, bed_temp: 55, density: 1.24, spool_weight: 200, k_value_left: 0.022, k_value_right: null, flow_rate_left: 0.98, flow_rate_right: null, pa_nozzle_left: "0.4", pa_nozzle_right: "", comment: "", last_used: new Date(NOW - 1 * DAY).toISOString(), archived: false },
  { id: 4, filament_id: 4, label: "Bambu PLA Jade White", name: "PLA Jade White", vendor: "Bambu Lab", material: "PLA", remaining_g: 910, initial_g: 1000, pct: 91, color: "#E2E8F0", colors: ["#E2E8F0"], tray_key: "tray_3", location: "AMS 1 Tray 3", price: 19.99, extruder_temp: 220, bed_temp: 55, density: 1.26, spool_weight: 250, k_value_left: 0.02, k_value_right: null, flow_rate_left: 0.98, flow_rate_right: null, pa_nozzle_left: "0.4", pa_nozzle_right: "", comment: "", last_used: new Date(NOW - 2 * DAY).toISOString(), archived: false },
  { id: 5, filament_id: 5, label: "Polymaker PETG Teal", name: "PETG Teal", vendor: "Polymaker", material: "PETG", remaining_g: 640, initial_g: 1000, pct: 64, color: "#14B8A6", colors: ["#14B8A6"], tray_key: null, location: "Shelf A2", price: 21.99, extruder_temp: 240, bed_temp: 75, density: 1.27, spool_weight: 220, k_value_left: 0.035, k_value_right: null, flow_rate_left: 0.96, flow_rate_right: null, pa_nozzle_left: "0.6", pa_nozzle_right: "", comment: "Great layer adhesion", last_used: new Date(NOW - 4 * DAY).toISOString(), archived: false },
  { id: 6, filament_id: 6, label: "Polymaker Rainbow Silk", name: "Rainbow Silk", vendor: "Polymaker", material: "PLA", remaining_g: 420, initial_g: 1000, pct: 42, color: "#EC4899", colors: ["#EC4899", "#F59E0B", "#10B981"], tray_key: "tray_4", location: "AMS 1 Tray 4", price: 24.99, extruder_temp: 220, bed_temp: 55, density: 1.25, spool_weight: 220, k_value_left: 0.024, k_value_right: null, flow_rate_left: 0.98, flow_rate_right: null, pa_nozzle_left: "0.4", pa_nozzle_right: "", comment: "", last_used: new Date(NOW - 3 * DAY).toISOString(), archived: false },
  { id: 7, filament_id: 7, label: "eSUN PLA+ Cold White", name: "PLA+ Cold White", vendor: "eSUN", material: "PLA", remaining_g: 510, initial_g: 1000, pct: 51, color: "#F8FAFC", colors: ["#F8FAFC"], tray_key: null, location: "Ender S1+ - Spool Holder", price: 16.99, extruder_temp: 210, bed_temp: 60, density: 1.24, spool_weight: 230, k_value_left: null, k_value_right: null, flow_rate_left: null, flow_rate_right: null, pa_nozzle_left: "", pa_nozzle_right: "", comment: "Dedicated Ender roll", last_used: new Date(NOW - 8 * HOUR).toISOString(), archived: false },
  { id: 8, filament_id: 8, label: "Bambu TPU 95A Black", name: "TPU 95A Black", vendor: "Bambu Lab", material: "TPU", remaining_g: 830, initial_g: 1000, pct: 83, color: "#1E293B", colors: ["#1E293B"], tray_key: null, location: "Dry Box 1", price: 29.99, extruder_temp: 230, bed_temp: 40, density: 1.21, spool_weight: 250, k_value_left: null, k_value_right: 0.06, flow_rate_left: null, flow_rate_right: 0.97, pa_nozzle_left: "", pa_nozzle_right: "0.4", comment: "External feed only", last_used: new Date(NOW - 10 * DAY).toISOString(), archived: false },
  { id: 9, filament_id: 9, label: "Sunlu PLA Empty Test Roll", name: "PLA Empty Test Roll", vendor: "Sunlu", material: "PLA", remaining_g: 0, initial_g: 1000, pct: 0, color: "#64748B", colors: ["#64748B"], tray_key: null, location: "Shelf B4", price: 12.99, extruder_temp: 215, bed_temp: 55, density: 1.24, spool_weight: 200, k_value_left: 0.02, k_value_right: null, flow_rate_left: null, flow_rate_right: null, pa_nozzle_left: "", pa_nozzle_right: "", comment: "Empty roll for override tests", last_used: new Date(NOW - 20 * DAY).toISOString(), archived: false },
  { id: 10, filament_id: 10, label: "Overture PLA Matte Blue", name: "PLA Matte Blue", vendor: "Overture", material: "PLA", remaining_g: 700, initial_g: 1000, pct: 70, color: "#2563EB", colors: ["#2563EB"], tray_key: null, location: "Shelf A1", price: 18.99, extruder_temp: 215, bed_temp: 55, density: 1.25, spool_weight: 210, k_value_left: 0.021, k_value_right: null, flow_rate_left: 0.98, flow_rate_right: null, pa_nozzle_left: "0.4", pa_nozzle_right: "", comment: "", last_used: new Date(NOW - 12 * DAY).toISOString(), archived: false },
];

export function buildFixtureSlots(spools) {
  const slots = {};
  for (const key of ["tray_1", "tray_2", "tray_3", "tray_4", "external_2"]) {
    const sp = (spools || []).find((s) => s.tray_key === key);
    slots[key] = { slot_key: key, assigned_spool_id: sp ? sp.id : null };
  }
  return slots;
}

export function installFetchInterceptor(stateRef) {
  if (!Array.isArray(stateRef.spools)) stateRef.spools = structuredClone(FIXTURE_SPOOLS);
  if (!Array.isArray(stateRef.spoolHistory)) stateRef.spoolHistory = [];
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : (input?.url || "");
    const jsonResp = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

    if (url.includes("/local/print_timeline.json")) return jsonResp(stateRef.timeline);
    if (url.includes("/local/print_projects.json")) return jsonResp({});
    if (url.includes("/local/print_links.json")) return jsonResp(stateRef.links);
    if (url.includes("/local/print_queue.json")) return jsonResp(stateRef.queue);
    if (url.includes("/local/pi_health.json")) return jsonResp(stateRef.piHealth);
    if (url.includes("/local/stack_version.json")) return jsonResp(stateRef.stackVersion);

    if (url.includes(":8124/api/") || url.includes(":8443/api/")) {
      if (url.includes("/api/health")) {
        return jsonResp({ ok: true, prints_db_ok: true, user_version: 8, print_count: stateRef.timeline.prints.length });
      }
      if (url.includes("/api/timeline")) return jsonResp(stateRef.timeline);
      if (url.includes("/api/projects/index")) return jsonResp({});
      if (url.includes("/api/links/index")) return jsonResp(stateRef.links);
      if (url.includes("/api/system/health")) {
        return jsonResp({
          pi_health: stateRef.piHealth,
          stack_version: stateRef.stackVersion,
          db: { ok: true, user_version: 8, print_count: stateRef.timeline.prints.length },
        });
      }
      if (url.includes("/api/spoolman/spools")) {
        return jsonResp({ spools: stateRef.spools, trays: buildFixtureSlots(stateRef.spools), slots: buildFixtureSlots(stateRef.spools) });
      }
      if (url.includes("/api/spoolman/assign") && init.method === "POST") {
        const body = JSON.parse(init.body || "{}");
        const sid = Number(body.spool_id);
        const slotKey = String(body.slot_key || "");
        const sp = stateRef.spools.find((s) => Number(s.id) === sid);
        if (!sp) return jsonResp({ error: "Spool not found" }, 404);
        if (sp.location === "Ender S1+ - Spool Holder" && !body.move) {
          return jsonResp({ error: "Spool is on Ender S1+", can_move: true, current_holder_label: "Ender S1+" }, 409);
        }
        for (const other of stateRef.spools) {
          if (other.tray_key === slotKey) other.tray_key = null;
        }
        sp.tray_key = slotKey;
        sp.location = slotKey;
        return jsonResp({ ok: true, spools: stateRef.spools, trays: buildFixtureSlots(stateRef.spools) });
      }
      if (url.includes("/api/spoolman/unassign") && init.method === "POST") {
        const body = JSON.parse(init.body || "{}");
        const sid = Number(body.spool_id);
        const sp = stateRef.spools.find((s) => Number(s.id) === sid);
        if (sp) { sp.tray_key = null; sp.location = ""; }
        return jsonResp({ ok: true, spools: stateRef.spools, trays: buildFixtureSlots(stateRef.spools) });
      }
      if (url.includes("/api/spoolman/update") && init.method === "POST") {
        const body = JSON.parse(init.body || "{}");
        const sid = Number(body.spool_id);
        const sp = stateRef.spools.find((s) => Number(s.id) === sid);
        if (!sp) return jsonResp({ error: "Spool not found" }, 404);
        for (const [k, v] of Object.entries(body)) {
          if (k !== "spool_id") sp[k] = v;
        }
        return jsonResp({ ok: true, spools: stateRef.spools, trays: buildFixtureSlots(stateRef.spools) });
      }
      if (url.includes("/api/ender/spool") && init.method === "POST") {
        const body = JSON.parse(init.body || "{}");
        const sid = body.spool_id != null ? Number(body.spool_id) : null;
        if (sid != null) {
          const sp = stateRef.spools.find((s) => Number(s.id) === sid);
          if (!sp) return jsonResp({ error: "Spool not found" }, 404);
          if (sp.tray_key && !body.move) {
            return jsonResp({ error: "Spool is loaded on X2D", can_move: true, current_holder_label: sp.tray_key }, 409);
          }
          for (const other of stateRef.spools) {
            if (other.location === "Ender S1+ - Spool Holder") other.location = "";
          }
          sp.tray_key = null;
          sp.location = "Ender S1+ - Spool Holder";
        } else {
          for (const other of stateRef.spools) {
            if (other.location === "Ender S1+ - Spool Holder") other.location = "";
          }
        }
        return jsonResp({ ok: true, spool_id: sid, spools: stateRef.spools, trays: buildFixtureSlots(stateRef.spools) });
      }
      if (url.includes("/api/spoolman/history")) return jsonResp({ events: stateRef.spoolHistory });
      if (url.includes("/api/print/tags") && init.method === "POST") {
        const body = JSON.parse(init.body || "{}");
        const pr = stateRef.timeline.prints.find((p) => String(p.id) === String(body.print_id));
        if (pr) pr.tags = body.tags || [];
        return jsonResp({ ok: true, tags: pr?.tags || [] });
      }
      if (url.includes("/api/projects")) return jsonResp({ ok: true, count: stateRef.links.master_files.length });
      // `?vault=master` emulates `deploy.sh <branch> --dev` against master's project-vault:
      // routes added in 11C/11E answer exactly like an old Vault (404 "Unknown ... route").
      const vaultMaster = new URLSearchParams(window.location.search).get("vault") === "master";
      const newRoute = /\/api\/(queue|print\/\d+\/update|pause\/\d+\/reason)(\?|$)/.test(url.split(":8124").pop().split(":8443").pop());
      if (vaultMaster && newRoute) {
        return new Response(JSON.stringify({ error: init.method === "POST" ? "Unknown upload route" : "Unknown route" }), { status: 404, headers: { "Content-Type": "application/json" } });
      }
      const pauseM = url.match(/\/api\/pause\/(\d+)\/reason/);
      if (pauseM && init.method === "POST") {
        const body = JSON.parse(init.body || "{}");
        for (const pr of stateRef.timeline.prints) {
          const z = (pr.pauses || []).find((x) => String(x.id) === pauseM[1]);
          if (z) { z.reason = String(body.reason || "").slice(0, 80); return jsonResp({ status: "ok", pause_id: Number(pauseM[1]), print_id: pr.id, reason: z.reason }); }
        }
        return new Response(JSON.stringify({ error: "Pause not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/queue") && (!init.method || init.method === "GET")) {
        return jsonResp(stateRef.queue);
      }
      if (url.includes("/api/clear-logs")) {
        stateRef.piHealth.recent_issues = { errors_24h: 0, warnings_24h: 0, items: [] };
        return jsonResp({ ok: true });
      }
      return jsonResp({ ok: true });
    }
    return origFetch(input, init);
  };
}

export function makeFakeHass({ darkMode = true, activePrint = false, alerts = false, onUpdate = null } = {}) {
  const states = {
    [`sensor.${PREFIX}_print_status`]: { state: activePrint ? "running" : "finish" },
    [`sensor.${PREFIX}_task_name`]: { state: activePrint ? "Skadis_Dual_Hook_v3.gcode.3mf" : "Desk Cable Clip" },
    [`sensor.${PREFIX}_print_progress`]: { state: activePrint ? "64" : "100" },
    [`sensor.${PREFIX}_current_layer`]: { state: activePrint ? "88" : "140" },
    [`sensor.${PREFIX}_total_layer_count`]: { state: "140" },
    [`sensor.${PREFIX}_current_stage`]: { state: activePrint ? "printing" : "idle" },
    [`sensor.${PREFIX}_remaining_time`]: { state: activePrint ? "0.6" : "0", attributes: { unit_of_measurement: "h" } },
    [`sensor.${PREFIX}_start_time`]: { state: new Date(NOW - 45 * 60000).toISOString() },
    [`sensor.${PREFIX}_print_weight`]: { state: "42.5" },
    [`sensor.${PREFIX}_active_nozzle`]: { state: "left" },
    [`sensor.${PREFIX}_active_tray`]: { state: "1", attributes: { name: "Bambu PLA Matte Charcoal", color: "#334155FF" } },
    [`sensor.${PREFIX}_speed_profile`]: { state: "standard" },
    [`sensor.${PREFIX}_print_bed_type`]: { state: "textured_pei_plate" },
    [`sensor.${PREFIX}_airduct_mode`]: { state: "cooling" },
    [`sensor.${PREFIX}_left_nozzle_temperature`]: { state: activePrint ? "428" : "77" },
    [`sensor.${PREFIX}_left_nozzle_target_temperature`]: { state: activePrint ? "428" : "0" },
    [`sensor.${PREFIX}_right_nozzle_temperature`]: { state: activePrint ? "464" : "78" },
    [`sensor.${PREFIX}_right_nozzle_target_temperature`]: { state: activePrint ? "464" : "0" },
    [`sensor.${PREFIX}_bed_temperature`]: { state: activePrint ? "140" : "75" },
    [`sensor.${PREFIX}_bed_target_temperature`]: { state: activePrint ? "140" : "0" },
    [`sensor.${PREFIX}_chamber_temperature`]: { state: activePrint ? "98" : "76" },
    [`sensor.${PREFIX}_chamber_target_temperature`]: { state: "0" },
    [`sensor.${PREFIX}_ams_1_humidity`]: { state: "18" },
    [`sensor.${PREFIX}_ams_1_temperature`]: { state: "78" },
    [`binary_sensor.${PREFIX}_ams_1_drying`]: { state: "off" },
    [`sensor.${PREFIX}_part_fan_speed`]: { state: activePrint ? "70" : "0" },
    [`sensor.${PREFIX}_left_aux_fan_speed`]: { state: "0" },
    [`sensor.${PREFIX}_right_aux_fan_speed`]: { state: "0" },
    [`sensor.${PREFIX}_exhaust_fan_speed`]: { state: activePrint ? "30" : "0" },
    [`sensor.${PREFIX}_heatbreak_fan_speed`]: { state: activePrint ? "100" : "0" },
    [`sensor.${PREFIX}_wi_fi_signal`]: { state: "-54" },
    [`sensor.${PREFIX}_mqtt_connection_mode`]: { state: "local" },
    [`binary_sensor.${PREFIX}_developer_lan_mode`]: { state: "off" },
    [`binary_sensor.${PREFIX}_online`]: { state: "on" },
    [`sensor.${PREFIX}_sd_card_status`]: { state: "normal" },
    [`binary_sensor.${PREFIX}_firmware`]: { state: "off" },
    [`binary_sensor.${PREFIX}_door`]: { state: "off" },
    // AMS / external tray hardware telemetry (11D.3 mismatch UI + 11E.2 pre-flight).
    // "Alerts" mode reproduces the slot-2 RFID-vs-SpoolmanSync case: X2D reads green, Spoolman has orange #3.
    [`sensor.${PREFIX}_ams_1_tray_1`]: { state: "PLA Matte", attributes: { type: "PLA", name: "PLA Matte", color: "#334155FF", remain: 76, empty: false } },
    [`sensor.${PREFIX}_ams_1_tray_2`]: { state: "PLA Basic", attributes: { type: "PLA", name: "PLA Basic", color: alerts ? "#16A34AFF" : "#F97316FF", remain: 58, empty: false } },
    [`sensor.${PREFIX}_ams_1_tray_3`]: { state: "PLA Basic", attributes: { type: "PLA", name: "PLA Basic", color: "#E2E8F0FF", remain: 91, empty: false } },
    [`sensor.${PREFIX}_ams_1_tray_4`]: { state: "PLA Silk", attributes: { type: "PLA", name: "PLA Silk", color: "#EC4899FF", remain: 42, empty: false } },
    [`sensor.${PREFIX}_externalspool2_external_spool`]: { state: "PETG", attributes: { type: "PETG", name: "PETG", color: "#E2E8F0FF", remain: -1, empty: false } },
    "input_boolean.x2d_bed_occupied": { state: activePrint ? "on" : (alerts ? "on" : "off") },
    [`binary_sensor.${PREFIX}_hms_errors`]: { state: alerts ? "on" : "off" },
    [`binary_sensor.${PREFIX}_print_error`]: { state: "off" },
    [`sensor.${PREFIX}_left_nozzle_size`]: { state: "0.4" },
    [`sensor.${PREFIX}_left_nozzle_type`]: { state: "hardened_steel" },
    [`binary_sensor.${PREFIX}_left_extruder_filament`]: { state: "on" },
    [`sensor.${PREFIX}_right_nozzle_size`]: { state: "0.4" },
    [`sensor.${PREFIX}_right_nozzle_type`]: { state: "hardened_steel" },
    [`binary_sensor.${PREFIX}_right_extruder_filament`]: { state: "on" },
    [`light.${PREFIX}_chamber_light`]: { state: activePrint ? "on" : "off" },
    [`switch.${PREFIX}_camera`]: { state: "on" },
    "input_select.x2d_left_nozzle": {
      state: "Bambu 0.4mm Hardened (Stock #1)",
      attributes: {
        options: [
          "Bambu 0.4mm Hardened (Stock #1)",
          "Bambu 0.4mm Hardened (Stock #2)",
          "Bambu 0.2mm Stainless",
          "Aftermarket 0.6mm Hardened",
          "None / Empty",
        ],
      },
    },
    "input_select.x2d_right_nozzle": {
      state: "Bambu 0.4mm Hardened (Stock #2)",
      attributes: {
        options: [
          "Bambu 0.4mm Hardened (Stock #2)",
          "Bambu 0.4mm Hardened (Stock #1)",
          "Bambu 0.2mm Stainless",
          "Aftermarket 0.6mm Hardened",
          "None / Empty",
        ],
      },
    },
    "binary_sensor.x2d_nozzle_size_mismatch": {
      state: alerts ? "on" : "off",
      attributes: { detail: alerts ? "Left nozzle sensor (0.4mm) disagrees with HA selection." : "" },
    },
    "sensor.stack_backup_status": {
      state: alerts ? "Drive Error" : "OK",
      attributes: {
        last_run_local: "Dec 15, 5:32 AM CST",
        age_hours: alerts ? 28.4 : 15.2,
        db_size_mb: 0.16,
        config_size_kb: 177.6,
        disk_used_gb: 16.3,
        disk_avail_gb: 208.7,
        disk_use_pct: alerts ? 91.2 : 7.0,
        gdrive_ok: !alerts,
        gdrive_error: alerts ? "Simulated rclone 403 rate limit" : "",
        vault_ok: !alerts,
        vault_error: alerts ? "Simulated connection refused" : "",
        spoolman_ok: true,
      },
    },
    "sensor.x2d_print_log_stats": {
      state: "108",
      attributes: {
        success_count: 96,
        failed_count: 7,
        cancelled_count: 5,
        success_rate: 88.9,
        total_grams: 3420,
        total_lbs: 7.54,
        total_cost: 68.4,
        avg_cost: 0.63,
        total_hours: 142.5,
        avg_duration: "1h 19m",
        longest_duration: "8h 40m",
        prints_today: 2,
        prints_7d: 14,
        nozzle_usage: [
          { nozzle: "Bambu 0.4mm Hardened (Stock #1)", prints: 84, grams: 2810, hours: 112.0 },
          { nozzle: "Bambu 0.4mm Hardened (Stock #2)", prints: 24, grams: 610, hours: 30.5 },
        ],
        daily_history: (() => {
          let cumG = 0, cumH = 0, cumC = 0, cumOk = 0, cumTot = 0;
          return Array.from({ length: 14 }, (_, i) => {
            const d = new Date(NOW - (13 - i) * DAY);
            const grams = 80 + (i % 4) * 45;
            const hours = Number((1.2 + (i % 3) * 1.1).toFixed(2));
            const cost = Number((1.5 + (i % 4) * 0.9).toFixed(2));
            const ok = (i % 3) + 1;
            const fail = i % 5 === 0 ? 1 : 0;
            const canc = i % 7 === 0 ? 1 : 0;
            cumG += grams; cumH += hours; cumC += cost; cumOk += ok; cumTot += ok + fail;
            return {
              d: d.toISOString().slice(0, 10),
              ts: d.getTime(),
              grams: Number(grams.toFixed(1)),
              hours,
              cost,
              ok,
              fail,
              canc,
              cum_grams: Number(cumG.toFixed(1)),
              cum_hours: Number(cumH.toFixed(1)),
              cum_cost: Number(cumC.toFixed(2)),
              cum_rate: Number((100 * cumOk / cumTot).toFixed(1)),
            };
          });
        })(),
        material_stats: [
          { material: "PLA", prints: 78, grams: 2490 },
          { material: "PETG", prints: 24, grams: 760 },
          { material: "TPU", prints: 6, grams: 170 },
        ],
        filament_stats: [
          { filament: "Bambu PLA Matte Charcoal", color: "#334155", prints: 34, grams: 1120, success_rate: 94.1 },
          { filament: "Sunlu PLA Sunny Orange", color: "#F97316", prints: 22, grams: 690, success_rate: 90.9 },
          { filament: "Sunlu PETG Clear", color: "#E2E8F0", prints: 18, grams: 540, success_rate: 83.3 },
        ],
        duration_buckets: [
          { label: "< 30m", prints: 28 },
          { label: "30m – 2h", prints: 54 },
          { label: "2h – 6h", prints: 21 },
          { label: "6h+", prints: 5 },
        ],
      },
    },
    "sensor.spoolman_inventory_stats": {
      state: "6",
      attributes: {
        total_remaining_g: 4820,
        total_remaining_lbs: 10.6,
        low_spool_count: 1,
        low_spools: ["Sunlu PETG Clear (140g)"],
        tray_slots: [
          { key: "tray_1", slot: "AMS Tray 1", empty: false, spool_id: 1, label: "Bambu PLA Matte Charcoal", vendor: "Bambu", material: "PLA", remaining_g: 760, initial_g: 1000, pct: 76, color: "#334155", colors: ["#334155"], bar_color: "#334155", k_value_left: "0.020", k_value_right: null, flow_rate_right: null },
          { key: "tray_2", slot: "AMS Tray 2", empty: false, spool_id: 3, label: "Sunlu PLA Sunny Orange", vendor: "Sunlu", material: "PLA", remaining_g: 580, initial_g: 1000, pct: 58, color: "#F97316", colors: ["#F97316"], bar_color: "#F97316", k_value_left: "0.022", k_value_right: null, flow_rate_right: null },
          { key: "tray_3", slot: "AMS Tray 3", empty: false, spool_id: 4, label: "Bambu PLA Jade White", vendor: "Bambu", material: "PLA", remaining_g: 910, initial_g: 1000, pct: 91, color: "#E2E8F0", colors: ["#E2E8F0"], bar_color: "#E2E8F0", k_value_left: "0.020", k_value_right: null, flow_rate_right: null },
          { key: "tray_4", slot: "AMS Tray 4", empty: false, spool_id: 6, label: "Polymaker Rainbow Silk", vendor: "Polymaker", material: "PLA", remaining_g: 420, initial_g: 1000, pct: 42, color: "#EC4899", colors: ["#EC4899", "#F59E0B", "#10B981"], bar_color: "#EC4899", k_value_left: "0.024", k_value_right: null, flow_rate_right: null },
          { key: "external_2", slot: "Right External", empty: false, spool_id: 2, label: "Sunlu PETG Clear", vendor: "Sunlu", material: "PETG", remaining_g: 140, initial_g: 1000, pct: 14, color: "#E2E8F0", colors: ["#E2E8F0"], bar_color: "#E2E8F0", k_value_left: null, k_value_right: "0.042", flow_rate_right: "0.95" },
        ],
        spools: [
          { id: 1, name: "Bambu PLA Matte Charcoal", material: "PLA", remaining_g: 760, initial_g: 1000, pct: 76, color_hex: "334155", location: "AMS 1 Tray 1" },
          { id: 2, name: "Sunlu PETG Clear", material: "PETG", remaining_g: 140, initial_g: 1000, pct: 14, color_hex: "E2E8F0", location: "Right External" },
          { id: 3, name: "Sunlu PLA Sunny Orange", material: "PLA", remaining_g: 580, initial_g: 1000, pct: 58, color_hex: "F97316", location: "AMS 1 Tray 2" },
          { id: 4, name: "Bambu PLA Jade White", material: "PLA", remaining_g: 910, initial_g: 1000, pct: 91, color_hex: "E2E8F0", location: "AMS 1 Tray 3" },
          { id: 6, name: "Polymaker Rainbow Silk", material: "PLA", remaining_g: 420, initial_g: 1000, pct: 42, multi_color_hexes: "EC4899,F59E0B,10B981", location: "AMS 1 Tray 4" },
        ],
      },
    },
    "automation.x2d_record_print_start_time": { state: "on", attributes: { id: "x2d_mark_print_start" } },
    "automation.x2d_log_print_outcome": { state: "on", attributes: { id: "x2d_log_print_outcome" } },
    "automation.x2d_check_filament_spoolmansync_mismatch": { state: "on", attributes: { id: "x2d_check_filament_mismatch" } },
    "automation.x2d_chamber_light_on_door_open_close": { state: "on", attributes: { id: "x2d_door_chamber_light" } },
    "automation.x2d_auto_chamber_light_for_print_lifecycle": { state: "on", attributes: { id: "x2d_print_chamber_light" } },
    "automation.x2d_urgent_discord_alert_on_print_pause": { state: "on", attributes: { id: "x2d_urgent_print_paused" } },
    "automation.x2d_urgent_discord_alert_on_printer_or_hms_error": { state: "on", attributes: { id: "x2d_urgent_printer_error" } },
    "automation.x2d_urgent_discord_alert_on_nozzle_size_mismatch": { state: "on", attributes: { id: "x2d_urgent_nozzle_mismatch" } },
    "automation.x2d_urgent_discord_alert_on_backup_stale_or_failed": { state: "on", attributes: { id: "x2d_urgent_backup_stale" } },
    "automation.x2d_daily_discord_alert_on_low_filament_spools": { state: "on", attributes: { id: "x2d_low_spool_alert" } },
    "automation.x2d_urgent_hourly_alert_on_stack_service_or_disk_failure": { state: "on", attributes: { id: "x2d_urgent_stack_health_alert" } },
    "automation.x2d_instant_spoolman_stats_refresh_on_tray_or_print_change": { state: "on", attributes: { id: "x2d_refresh_spoolman_on_tray_change" } },
  };

  const hass = {
    themes: { darkMode },
    auth: {
      data: { access_token: "harness-dev-token" },
      expired: false,
      refreshAccessToken: async () => "harness-dev-token",
    },
    states,
    callService: async (domain, service, data = {}) => {
      const eid = data.entity_id;
      if (service === "toggle" && eid && states[eid]) {
        states[eid] = { ...states[eid], state: states[eid].state === "on" ? "off" : "on" };
      } else if (domain === "input_select" && service === "select_option" && eid && states[eid]) {
        states[eid] = { ...states[eid], state: data.option };
      }
      if (typeof onUpdate === "function") onUpdate({ domain, service, data });
    },
    callApi: async (_method, path) => {
      const m = String(path || "").match(/filter_entity_id=([^&]+)/);
      const eids = m ? decodeURIComponent(m[1]).split(",") : [];
      return eids.map((eid) => {
        const base = eid.includes("nozzle") ? 410 : eid.includes("bed") ? 138 : eid.includes("chamber") ? 96 : eid.includes("humidity") ? 18 : 40;
        return Array.from({ length: 24 }, (_, i) => ({
          entity_id: eid,
          lu: Math.floor((NOW - (23 - i) * 600000) / 1000),
          s: eid.startsWith("binary_sensor.") ? "off" : String(Math.round(base + Math.sin(i * 0.4) * 6)),
        }));
      });
    },
    callWS: async (msg) => {
      if (msg.type === "recorder/statistics_during_period") {
        const out = {};
        for (const eid of (msg.statistic_ids || [])) {
          out[eid] = Array.from({ length: 12 }, (_, i) => ({
            start: NOW - (11 - i) * HOUR,
            mean: 120 + i,
            min: 115 + i,
            max: 126 + i,
          }));
        }
        return out;
      }
      return {};
    },
  };
  return hass;
}
