/**
 * Remote Pre-Flight readiness (11E.2).
 *
 * Pure function of `hass.states` so both the Printer tab (ams-graphic.js) and the
 * Queue tab (print-queue.js) agree on "is it safe to start the next job remotely?".
 *
 * Bed state prefers the server-persisted `input_boolean.x2d_bed_occupied`
 * (set on finish, cleared by a door open->close cycle while idle — see
 * automations.yaml `x2d_bed_occupied_*`). When that helper does not exist yet
 * (e.g. a `--dev` preview against master's HA config) the caller can pass a
 * `fallbackBedOccupied` boolean (the legacy per-browser localStorage tracker).
 */
export const BED_OCCUPIED_ENTITY = "input_boolean.x2d_bed_occupied";

const ACTIVE_STATES = new Set(["running", "pause", "paused", "prepare", "slicing", "init"]);

function _unavail(s) {
  const v = String(s ?? "").trim().toLowerCase();
  return !v || v === "unavailable" || v === "unknown";
}

/** Euclidean RGB distance threshold shared with check_filament_mismatch.py (> 120). */
export const COLOR_MISMATCH_DIST = 120;

function _hex(h) {
  const m = String(h || "").trim().replace(/^#/, "").match(/^([0-9a-f]{6})/i);
  return m ? `#${m[1].toUpperCase()}` : "";
}

function _dist(a, b) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
}

const SLOT_SENSORS = {
  tray_1: "ams_1_tray_1",
  tray_2: "ams_1_tray_2",
  tray_3: "ams_1_tray_3",
  tray_4: "ams_1_tray_4",
  external_2: "externalspool2_external_spool",
};

/**
 * Count Printer vs SpoolmanSync slot conflicts from `sensor.spoolman_inventory_stats.tray_slots`
 * using the same rules as ams-graphic.js bays (empty/assigned, material, color > 120).
 * Returns { conflicts, stale } — stale when tray telemetry or the Spoolman sensor is unavailable.
 */
export function countSlotConflicts(hass, prefix) {
  const states = hass?.states || {};
  const sp = states["sensor.spoolman_inventory_stats"];
  if (!sp || _unavail(sp.state)) return { conflicts: 0, stale: true };
  const slots = Array.isArray(sp.attributes?.tray_slots) ? sp.attributes.tray_slots : [];
  const byKey = Object.fromEntries(slots.map((s) => [s.key, s]));
  let conflicts = 0;
  let stale = false;
  for (const [key, suf] of Object.entries(SLOT_SENSORS)) {
    const hw = states[`sensor.${prefix}_${suf}`];
    if (!hw || _unavail(hw.state)) { stale = true; continue; }
    const ha = hw.attributes || {};
    const s = byKey[key];
    const hwEmpty = Boolean(ha.empty) || String(hw.state).toLowerCase() === "empty";
    const spEmpty = !s || s.empty;
    if (hwEmpty && spEmpty) continue;
    if (hwEmpty !== spEmpty) {
      // Right external holder has no RFID; an unassigned-but-loaded ext spool is still a conflict
      conflicts++;
      continue;
    }
    const hwMat = String(ha.type || "").trim().toLowerCase();
    const spMat = String(s.material || "").trim().toLowerCase();
    const matBad = hwMat && spMat && hwMat !== spMat && !spMat.includes(hwMat) && !hwMat.includes(spMat);
    const hwCol = _hex(ha.color);
    const spCols = (Array.isArray(s.colors) && s.colors.length ? s.colors : [s.color]).map(_hex).filter(Boolean);
    const colBad = Boolean(hwCol && spCols.length && spCols.every((c) => _dist(hwCol, c) > COLOR_MISMATCH_DIST));
    if (matBad || colBad) conflicts++;
  }
  return { conflicts, stale };
}

/**
 * @returns {{
 *   ready: boolean, blocking: number, unknown: number, printing: boolean,
 *   bedSource: "server"|"browser"|"none",
 *   checks: Array<{key:string,label:string,ok:boolean|null,detail:string}>
 * }}
 */
export function computePreflight(hass, prefix, opts = {}) {
  const states = hass?.states || {};
  const st = (eid) => states[eid];
  const pStatusObj = st(`sensor.${prefix}_print_status`);
  const pStatus = String(pStatusObj?.state || "").toLowerCase();
  const statusUnavail = !pStatusObj || _unavail(pStatusObj.state);
  const printing = !statusUnavail && ACTIVE_STATES.has(pStatus);
  const checks = [];
  if (statusUnavail) {
    checks.push({ key: "printer", label: "Printer", ok: null, detail: "Printer status unavailable" });
  }

  // 1. Bed clear
  const bedEnt = st(BED_OCCUPIED_ENTITY);
  let bedSource = "none";
  let bedOk = null;
  let bedDetail = "Bed state unknown";
  if (bedEnt && !_unavail(bedEnt.state)) {
    bedSource = "server";
    bedOk = bedEnt.state === "off";
    bedDetail = bedOk ? "Bed clear" : "Part still on bed (open + close door to clear)";
  } else if (typeof opts.fallbackBedOccupied === "boolean") {
    bedSource = "browser";
    bedOk = !opts.fallbackBedOccupied;
    bedDetail = bedOk ? "Bed clear (this browser)" : "Part likely on bed (this browser only)";
  }
  if (printing) {
    bedOk = null;
    bedDetail = "Printing";
  }
  checks.push({ key: "bed", label: "Bed", ok: bedOk, detail: bedDetail });

  // 2. Door closed
  const door = st(`binary_sensor.${prefix}_door`);
  const doorOk = door && !_unavail(door.state) ? door.state === "off" : null;
  checks.push({ key: "door", label: "Door", ok: doorOk, detail: doorOk === null ? "Door sensor unavailable" : (doorOk ? "Door closed" : "Door open") });

  // 3. Nozzles match the HA dropdowns
  const nozMm = st("binary_sensor.x2d_nozzle_size_mismatch");
  const nozOk = nozMm && !_unavail(nozMm.state) ? nozMm.state === "off" : null;
  checks.push({
    key: "nozzle",
    label: "Nozzles",
    ok: nozOk,
    detail: nozOk === null ? "Nozzle check unavailable" : (nozOk ? "Nozzles match HA" : String(nozMm?.attributes?.detail || "Nozzle size mismatch")),
  });

  // 4. AMS / SpoolmanSync in sync (caller may pass its own bay count; else derive from tray_slots)
  let amsConflicts = opts.amsConflicts;
  let amsStale = opts.amsStale;
  if (!Number.isFinite(amsConflicts)) {
    const derived = countSlotConflicts(hass, prefix);
    amsConflicts = derived.conflicts;
    amsStale = amsStale || (derived.stale && derived.conflicts === 0);
  }
  let amsOk = amsConflicts === 0;
  let amsDetail = amsOk ? "AMS matches Spoolman" : `${amsConflicts} slot mismatch${amsConflicts > 1 ? "es" : ""}`;
  if (amsStale && amsConflicts === 0) {
    amsOk = null;
    amsDetail = "AMS telemetry stale";
  }
  checks.push({ key: "ams", label: "AMS", ok: amsOk, detail: amsDetail });

  const blocking = checks.filter((c) => c.ok === false).length;
  const unknown = checks.filter((c) => c.ok === null).length;
  return { ready: !printing && blocking === 0 && unknown === 0, blocking, unknown, printing, bedSource, checks };
}

/** Compact pill row HTML (uses existing `.badge` classes: live / warn / default). */
export function preflightPillsHtml(pf, escHtml) {
  const esc = typeof escHtml === "function" ? escHtml : (s) => String(s);
  const head = pf.printing
    ? `<span class="badge info" data-tip="Pre-flight is evaluated when the printer is idle">PRE-FLIGHT · PRINTING</span>`
    : (pf.ready
      ? `<span class="badge live" data-tip="Bed clear, door closed, nozzles matched, AMS synced">PRE-FLIGHT READY</span>`
      : `<span class="badge warn" data-tip="${esc(pf.checks.filter((c) => c.ok !== true).map((c) => c.detail).join(" · "))}">PRE-FLIGHT ${pf.blocking ? `${pf.blocking} BLOCKER${pf.blocking > 1 ? "S" : ""}` : "CHECK"}</span>`);
  const pills = pf.printing ? "" : pf.checks.map((c) => {
    const cls = c.ok === true ? "" : (c.ok === false ? "warn" : "");
    const mark = c.ok === true ? "✓" : (c.ok === false ? "✕" : "?");
    return `<span class="badge ${cls}" data-pf="${esc(c.key)}" data-tip="${esc(c.detail)}" style="${c.ok === null ? "opacity:0.7;" : ""}">${mark} ${esc(c.label)}</span>`;
  }).join("");
  return head + pills;
}
