import { TEMP_UNIT } from "./site-config.js";
import {
  PREFIX_DEFAULT,
  AMS_TEMP_F_SWITCH_MS,
  downsamplePoints,
  binaryValueAtPoints,
} from "./util.js";

const _tlCache = { ts: 0, data: null, promise: null, stale: false, error: "" };
const _qCache = { ts: 0, data: null, promise: null };
const _histCache = new Map();
const _piCache = { ts: 0, piHealth: null, stackVer: null, promise: null };

export function getTimelineCache() {
  return _tlCache;
}

export async function vaultFetch(hass, path, opts = {}) {
  if (typeof path !== "string" || !path.startsWith("/api/")) {
    throw new Error("Invalid vault API path");
  }
  const { timeoutMs = 10000, ...fetchOpts } = opts || {};
  const doReq = async (forceRefresh) => {
    try {
      if (forceRefresh && typeof hass?.auth?.refreshAccessToken === "function") {
        await hass.auth.refreshAccessToken();
      } else {
        await ensureHaToken(hass);
      }
    } catch (_) {}
    const tok = getHaToken(hass);
    const headers = { ...(fetchOpts.headers || {}) };
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const canAbort = typeof AbortController === "function" && !fetchOpts.signal && Number(timeoutMs) > 0;
    const ctrl = canAbort ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(new Error(`Vault request timed out after ${timeoutMs}ms`)), timeoutMs) : null;
    try {
      return await fetch(`${getVaultBase()}${path}`, {
        ...fetchOpts,
        headers,
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  let res = await doReq(false);
  if (res.status === 401 && typeof hass?.auth?.refreshAccessToken === "function") {
    res = await doReq(true);
  }
  return res;
}

export async function downloadVaultExport(hass, fmt, btnEl) {
  const ext = fmt === "json" ? "json" : "csv";
  const orig = btnEl ? btnEl.textContent : "";
  if (btnEl) { btnEl.textContent = "Exporting..."; btnEl.disabled = true; }
  try {
    const res = await vaultFetch(hass, `/api/export/prints.${ext}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const blob = await res.blob();
    const disp = res.headers.get("Content-Disposition") || "";
    const m = disp.match(/filename="([^"]+)"/);
    const fname = m ? m[1] : `bambu-prints.${ext}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (_) {
    if (btnEl) btnEl.textContent = "Export Error";
    setTimeout(() => { if (btnEl) { btnEl.textContent = orig; btnEl.disabled = false; } }, 2500);
    return;
  }
  if (btnEl) { btnEl.textContent = orig; btnEl.disabled = false; }
}

export async function savePrintTags(hass, printId, tags) {
  const res = await vaultFetch(hass, "/api/print/tags", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ print_id: printId, tags }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.tags || [];
}

export async function updatePrintRecord(hass, printId, fields) {
  const res = await vaultFetch(hass, `/api/print/${encodeURIComponent(printId)}/update`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields || {}),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // Older Vault builds answer unknown POST routes with 404 {"error": "Unknown upload route"};
    // the real endpoint only 404s with "Print not found".
    if (res.status === 404 && !/print not found/i.test(String(data?.error || ""))) {
      throw new Error("Print Edit backend not yet deployed (previewing --dev against master Vault)");
    }
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  const updated = data?.updated || {};
  if (_tlCache.data?.prints) {
    const hit = _tlCache.data.prints.find((x) => String(x.id) === String(printId));
    if (hit) Object.assign(hit, updated);
  }
  window.dispatchEvent(new CustomEvent("bambu-print-updated", { detail: { id: printId, updated } }));
  return updated;
}

export async function savePauseReason(hass, pauseId, reason) {
  const res = await vaultFetch(hass, `/api/pause/${encodeURIComponent(pauseId)}/reason`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 404 && !/pause not found/i.test(String(data?.error || ""))) {
      throw new Error("Pause reason backend not yet deployed (previewing --dev against master Vault)");
    }
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  if (_tlCache.data?.prints && data?.print_id != null) {
    const hit = _tlCache.data.prints.find((x) => String(x.id) === String(data.print_id));
    for (const z of hit?.pauses || []) if (String(z.id) === String(pauseId)) z.reason = data.reason;
  }
  return data;
}

export function getVaultBase() {
  const port = window.location.protocol === "https:" ? 8443 : 8124;
  return `${window.location.protocol}//${window.location.hostname}:${port}`;
}

export function getHaToken(hass) {
  return hass?.auth?.data?.access_token || "";
}

export async function ensureHaToken(hass) {
  try {
    if (hass?.auth?.expired && typeof hass.auth.refreshAccessToken === "function") {
      await hass.auth.refreshAccessToken();
    }
  } catch (_) {}
  return hass?.auth?.data?.access_token || "";
}

let _activeHass = null;
export function setApiHass(hass) {
  if (hass?.auth) _activeHass = hass;
}

function _resolveHass(hass) {
  if (hass?.auth) {
    _activeHass = hass;
    return hass;
  }
  if (_activeHass?.auth) return _activeHass;
  const docHass = typeof document !== "undefined" ? document.querySelector?.("home-assistant")?.hass : null;
  if (docHass?.auth) {
    _activeHass = docHass;
    return docHass;
  }
  return hass || _activeHass || docHass || null;
}

const _etagCache = new Map();

async function _fetchAuthedFeedChecked(hass, vaultPath) {
  const h = _resolveHass(hass);
  if (!h?.auth) return { ok: false, data: null };
  try {
    const cached = _etagCache.get(vaultPath);
    const headers = cached?.etag ? { "If-None-Match": cached.etag } : {};
    const vr = await vaultFetch(h, vaultPath, { cache: "no-cache", headers });
    if (vr.status === 304 && cached) {
      return { ok: true, data: cached.data };
    }
    if (vr.ok) {
      const data = await vr.json();
      const etag = vr.headers?.get?.("ETag") || "";
      if (etag) _etagCache.set(vaultPath, { etag, data });
      return { ok: true, data };
    }
  } catch (_) {}
  return { ok: false, data: null };
}

async function _fetchAuthedFeed(hass, vaultPath, fallback) {
  const res = await _fetchAuthedFeedChecked(hass, vaultPath);
  return res.ok ? res.data : fallback;
}

export async function loadPrintTimeline(force = false, hass = null) {
  const now = Date.now();
  if (!force && _tlCache.data && now - _tlCache.ts < 8000) return _tlCache.data;
  if (!force && _tlCache.promise) return _tlCache.promise;
  _tlCache.promise = Promise.all([
    _fetchAuthedFeedChecked(hass, "/api/timeline"),
    _fetchAuthedFeed(hass, "/api/projects/index", {}),
    _fetchAuthedFeed(hass, "/api/links/index", {}),
  ]).then(([tlRes, projIdx, linksData]) => {
    const valid = tlRes.ok && tlRes.data && Array.isArray(tlRes.data.prints);
    const prevPrints = Array.isArray(_tlCache.data?.prints) ? _tlCache.data.prints : [];
    const suspiciousEmpty = valid && tlRes.data.prints.length === 0 && prevPrints.length > 0;
    if (!valid || suspiciousEmpty) {
      const errMsg = suspiciousEmpty
        ? "Timeline returned empty — keeping cached history"
        : "Could not refresh print history — retrying";
      _tlCache.stale = true;
      _tlCache.error = errMsg;
      if (_tlCache.data) {
        return { ..._tlCache.data, stale: true, error: errMsg };
      }
      return { prints: [], stale: true, error: errMsg };
    }
    const data = tlRes.data;
    const pmap = projIdx && typeof projIdx === "object" ? projIdx : {};
    const mwMap = linksData?.makerworld && typeof linksData.makerworld === "object" ? linksData.makerworld : {};
    data.master_files = Array.isArray(linksData?.master_files) ? linksData.master_files : [];
    data.prints.forEach((p) => {
      p.project_files = Array.isArray(pmap[String(p.id)]) ? pmap[String(p.id)] : (p.project_files || []);
      const mw = mwMap[String(p.id)];
      if (mw?.url) {
        p.makerworld_url = mw.url;
        p.makerworld_title = mw.design_title || "";
      }
    });
    data.stale = false;
    data.error = "";
    _tlCache.data = data;
    _tlCache.ts = Date.now();
    _tlCache.stale = false;
    _tlCache.error = "";
    return _tlCache.data;
  }).finally(() => {
    _tlCache.promise = null;
  });
  return _tlCache.promise;
}

export async function uploadProjectFile(hass, printId, file) {
  const path = printId
    ? `/api/projects/${encodeURIComponent(printId)}`
    : `/api/master`;
  const res = await vaultFetch(hass, path, {
    method: "POST",
    headers: { "X-Filename": encodeURIComponent(file.name) },
    body: file,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Upload failed (${res.status})`);
  await loadPrintTimeline(true);
  window.dispatchEvent(new CustomEvent("bambu-projects-updated", { detail: { printId, items: json.items || [] } }));
  return json;
}

export async function linkMasterFile(hass, printId, masterName) {
  const res = await vaultFetch(hass, "/api/link", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ print_id: String(printId), master_name: masterName }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Link failed (${res.status})`);
  await loadPrintTimeline(true);
  window.dispatchEvent(new CustomEvent("bambu-projects-updated", { detail: { printId, items: json.items || [] } }));
  return json;
}

export async function deleteMasterFile(hass, masterName) {
  const res = await vaultFetch(hass, `/api/master/${encodeURIComponent(masterName)}`, {
    method: "DELETE",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Delete failed (${res.status})`);
  await loadPrintTimeline(true);
  window.dispatchEvent(new CustomEvent("bambu-projects-updated", { detail: {} }));
  return json;
}

export async function downloadProjectFile(hass, item) {
  if (!item || typeof item.path !== "string" || !item.path.startsWith("/api/")) {
    throw new Error("Invalid project download path");
  }
  const res = await vaultFetch(hass, item.path);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = item.name || "project.3mf";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function deleteProjectFile(hass, printId, filename) {
  const res = await vaultFetch(hass, `/api/projects/${encodeURIComponent(printId)}/${encodeURIComponent(filename)}`, {
    method: "DELETE",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Delete failed (${res.status})`);
  await loadPrintTimeline(true);
  window.dispatchEvent(new CustomEvent("bambu-projects-updated", { detail: { printId, items: json.items || [] } }));
  return json;
}


export async function loadPrintQueue(force = false, hass = null) {
  const now = Date.now();
  if (!force && _qCache.data && now - _qCache.ts < 5000) return _qCache.data;
  if (!force && _qCache.promise) return _qCache.promise;
  const h = _resolveHass(hass);
  _qCache.promise = (async () => {
    if (h?.auth) {
      try {
        const vr = await vaultFetch(h, "/api/queue", { cache: "no-store" });
        if (vr.ok) {
          const d = await vr.json();
          const res = Array.isArray(d?.items) ? d : { items: [] };
          _qCache.data = res;
          _qCache.ts = Date.now();
          return res;
        }
      } catch (_) {}
    }
    return _qCache.data || { items: [] };
  })().finally(() => {
    _qCache.promise = null;
  });
  return _qCache.promise;
}

// master's queue_manager.py (pre-11A) only knows "add"; "restore" there is a silent no-op,
// so when falling back to shell_command we downgrade restore -> add (fields still preserved
// as far as the old backend accepts them) instead of losing the Undo entirely in --dev.
const _SHELL_QUEUE_ACTION_FALLBACK = { restore: "add" };

export async function callQueueAction(hass, action, payload = {}) {
  if (!hass) return;
  let vr = null;
  try {
    vr = await vaultFetch(hass, "/api/queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, payload }),
    });
  } catch (_) {
    vr = null; // Network/CORS error -> Vault unreachable, use HA shell_command
  }
  if (vr && vr.ok) {
    const data = await vr.json().catch(() => ({}));
    if (Array.isArray(data?.queue?.items)) {
      _qCache.data = data.queue;
      _qCache.ts = Date.now();
    } else {
      _qCache.ts = 0;
    }
    window.dispatchEvent(new CustomEvent("bambu-queue-updated", { detail: { immediate: true } }));
    return data;
  }
  // Only 404 (route missing on an older Vault, e.g. --dev against master) or no response
  // falls back. Real validation errors (400/401/413/500) must surface, never re-run via shell.
  if (vr && vr.status !== 404) {
    const errData = await vr.json().catch(() => ({}));
    throw new Error(errData.error || `Queue HTTP ${vr.status}`);
  }
  await hass.callService("shell_command", "manage_print_queue", {
    action: _SHELL_QUEUE_ACTION_FALLBACK[action] || action,
    payload: JSON.stringify(payload),
  });
  _qCache.ts = 0;
  window.dispatchEvent(new CustomEvent("bambu-queue-updated", { detail: { immediate: false } }));
}

async function _fetchTelemetryUncached(hass, prefix, startMs, endMs, entityIds, opts = {}) {
  const queryEndMs = Math.min(endMs, Date.now());
  const spanMs = Math.max(60000, queryEndMs - startMs);
  const ageFromNowDays = (Date.now() - startMs) / 86400000;
  const preferRaw = spanMs <= 4.1 * 86400 * 1000 && ageFromNowDays <= 120;
  const maxBuckets = opts.maxBuckets || 560;
  const dryEid = `binary_sensor.${prefix || PREFIX_DEFAULT}_ams_1_drying`;

  let loadedRaw = false;
  let dryingSpans = [];
  let resolutionLabel = "RAW HIGH-RES";
  const seriesData = {};

  if (preferRaw && queryEndMs > startMs) {
    try {
      const sIso = new Date(startMs).toISOString();
      const eIso = new Date(queryEndMs).toISOString();
      const allEids = opts.includeDrying ? [...entityIds, dryEid].join(",") : entityIds.join(",");
      const url = `history/period/${encodeURIComponent(sIso)}?end_time=${encodeURIComponent(eIso)}&filter_entity_id=${encodeURIComponent(allEids)}&minimal_response&no_attributes`;
      const raw = await hass.callApi("GET", url);
      let totalPts = 0;
      if (Array.isArray(raw)) {
        for (const arr of raw) {
          if (!Array.isArray(arr) || !arr.length) continue;
          const eid = arr[0].entity_id;
          const isAmsTemp = eid.endsWith("_ams_1_temperature");
          if (opts.includeDrying && eid === dryEid) {
            const bpts = arr.map((it) => ({
              ts: it.lu ? Math.round(it.lu * 1000) : Date.parse(it.last_changed || it.last_updated),
              s: it.s ?? it.state,
            })).filter((x) => Number.isFinite(x.ts));
            dryingSpans = binaryValueAtPoints(bpts);
            continue;
          }
          const pts = [];
          for (const it of arr) {
            const rawVal = it.s !== undefined ? it.s : it.state;
            let v = parseFloat(rawVal);
            if (!Number.isFinite(v)) continue;
            const ts = it.lu ? Math.round(it.lu * 1000) : Date.parse(it.last_changed || it.last_updated);
            if (!Number.isFinite(ts)) continue;
            if (isAmsTemp && ts < AMS_TEMP_F_SWITCH_MS && v <= 68) v = v * 1.8 + 32;
            pts.push({ ts, v });
          }
          if (pts.length) {
            const last = pts[pts.length - 1];
            if (last.ts < queryEndMs - 2000) pts.push({ ts: queryEndMs, v: last.v });
            seriesData[eid] = downsamplePoints(pts, maxBuckets);
            totalPts += pts.length;
          }
        }
      }
      if (totalPts > 4) {
        loadedRaw = true;
        resolutionLabel = "RAW HIGH-RES";
      }
    } catch (_) {}
  }

  if (!loadedRaw && queryEndMs > startMs) {
    const period = spanMs <= 15 * 86400 * 1000 ? "5minute" : "hour";
    try {
      const wsRes = await hass.callWS({
        type: "recorder/statistics_during_period",
        start_time: new Date(startMs).toISOString(),
        end_time: new Date(queryEndMs).toISOString(),
        statistic_ids: entityIds,
        period,
        types: ["mean", "min", "max"],
        units: { temperature: TEMP_UNIT },
      });
      if (wsRes && typeof wsRes === "object") {
        for (const eid of entityIds) {
          const rows = wsRes[eid] || [];
          const pts = [];
          for (const r of rows) {
            const ts = typeof r.start === "number" ? (r.start < 1e11 ? r.start * 1000 : r.start) : Date.parse(r.start);
            const v = r.mean ?? r.max ?? r.min;
            if (Number.isFinite(ts) && Number.isFinite(v)) pts.push({ ts, v, min: r.min ?? v, max: r.max ?? v });
          }
          if (pts.length) seriesData[eid] = pts;
        }
      }
    } catch (_) {}
    resolutionLabel = period === "5minute" ? "5-MIN STATS (MIN–MAX)" : "ALL-TIME HOURLY (MIN–MAX)";
  }

  return { seriesData, dryingSpans, resolutionLabel };
}


export async function fetchTelemetryHistory(hass, prefix, startMs, endMs, entityIds, opts = {}) {
  const spanMs = Math.max(60000, Math.min(endMs, Date.now()) - startMs);
  const bucket = Math.floor(Date.now() / 12000);
  const key = `${prefix || PREFIX_DEFAULT}|${Math.round(startMs / 30000)}|${Math.round(spanMs / 60000)}|${entityIds.join(",")}|${opts.includeDrying ? 1 : 0}|${opts.maxBuckets || 560}|${bucket}`;
  const hit = _histCache.get(key);
  if (hit) return hit;
  if (_histCache.size > 16) {
    const firstKey = _histCache.keys().next().value;
    _histCache.delete(firstKey);
  }
  const p = _fetchTelemetryUncached(hass, prefix, startMs, endMs, entityIds, opts).catch((err) => {
    _histCache.delete(key);
    throw err;
  });
  _histCache.set(key, p);
  return p;
}

export async function loadPiHealthAndVersion(force = false, hass = null) {
  const now = Date.now();
  if (!force && _piCache.piHealth && (now - _piCache.ts) < 10000) {
    return { piHealth: _piCache.piHealth, stackVer: _piCache.stackVer, updated: false };
  }
  if (!force && _piCache.promise) return _piCache.promise;
  const h = _resolveHass(hass);
  _piCache.promise = (async () => {
    let updated = false;
    if (h?.auth) {
      try {
        const vr = await vaultFetch(h, `/api/system/health?t=${now}`, { cache: "no-store" });
        if (vr.ok) {
          const d = await vr.json();
          if (d?.pi_health) { _piCache.piHealth = d.pi_health; updated = true; }
          if (d?.stack_version) { _piCache.stackVer = d.stack_version; updated = true; }
          if (d?.db) _piCache.dbHealth = d.db;
          if (updated) {
            _piCache.ts = Date.now();
            return { piHealth: _piCache.piHealth, stackVer: _piCache.stackVer, dbHealth: _piCache.dbHealth, updated };
          }
        }
      } catch (_) {}
    }
    return { piHealth: _piCache.piHealth, stackVer: _piCache.stackVer, dbHealth: _piCache.dbHealth || null, updated };
  })().finally(() => {
    _piCache.promise = null;
  });
  return _piCache.promise;
}
const _detailsCache = new Map();

export async function loadPrintDetails(hass, printId) {
  const key = String(printId || "");
  if (!key) return { slicer_settings: "", raw_telemetry: "" };
  if (_detailsCache.has(key)) return _detailsCache.get(key);
  const res = await vaultFetch(hass, `/api/print/${encodeURIComponent(key)}/details`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Details HTTP ${res.status}`);
  const data = await res.json();
  if (_detailsCache.size > 50) {
    const first = _detailsCache.keys().next().value;
    _detailsCache.delete(first);
  }
  _detailsCache.set(key, data);
  return data;
}

let _lastSmRefreshAt = 0;
let _smRefreshPromise = null;
export function triggerSpoolmanRefresh(hass, force = false) {
  if (!hass || typeof hass.callService !== "function") return Promise.resolve();
  const now = Date.now();
  if (!force && now - _lastSmRefreshAt < 2500) return _smRefreshPromise || Promise.resolve();
  if (_smRefreshPromise && !force) return _smRefreshPromise;
  _lastSmRefreshAt = now;
  _smRefreshPromise = Promise.resolve(
    hass.callService("homeassistant", "update_entity", { entity_id: "sensor.spoolman_inventory_stats" })
  ).catch(() => {}).finally(() => {
    _smRefreshPromise = null;
  });
  return _smRefreshPromise;
}

export async function loadSpoolmanInventory(hass) {
  const res = await vaultFetch(hass, "/api/spoolman/spools", { cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Spoolman HTTP ${res.status}`);
  return data;
}

export function isSpoolLocationLoaded(location, activeTray = "") {
  if (String(activeTray || "").trim()) return true;
  const loc = String(location || "").trim().toLowerCase();
  if (!loc || loc === "unassigned") return false;
  if (/\btray\s*[1-4]\b/.test(loc) || /\bexternal\s*2?\b/.test(loc)) return true;
  if (/\bender\b|\bs1\+|\bs1\s*plus\b|\bs1_plus\b/.test(loc)) return true;
  return false;
}

// Full active-spool list for cards that read the capped HA sensor attribute.
// When the sensor list is trimmed (HA drops attributes > 16 KB), fall back to
// the uncapped vault feed (same source as the Spool Shelf), cached 20 s.
const _fullSpoolCache = { at: 0, spools: null, busy: false };
export function getFullSpools(hass, onUpdate) {
  const ent = hass?.states?.["sensor.spoolman_inventory_stats"];
  const sensorSpools = ent?.attributes?.spools || [];
  const total = Number(ent?.state);
  const truncated = Number.isFinite(total) && sensorSpools.length < total;
  if (!truncated) return sensorSpools;
  if (!_fullSpoolCache.busy && Date.now() - _fullSpoolCache.at > 20000) {
    _fullSpoolCache.busy = true;
    loadSpoolmanInventory(hass)
      .then((data) => {
        _fullSpoolCache.spools = (data?.spools || [])
          .filter((sp) => !sp.archived)
          .map((sp) => ({ ...sp, assigned: Boolean(sp.tray_key) || isSpoolLocationLoaded(sp.location, sp.active_tray) }));
      })
      .catch(() => {})
      .finally(() => {
        _fullSpoolCache.at = Date.now();
        _fullSpoolCache.busy = false;
        try { onUpdate?.(); } catch (_) {}
      });
  }
  return _fullSpoolCache.spools || sensorSpools;
}

export async function assignSpoolToSlot(hass, spoolId, slotKey, opts = false) {
  const allowEmpty = typeof opts === "object" && opts !== null ? Boolean(opts.allowEmpty || opts.force) : opts === true;
  const move = typeof opts === "object" && opts !== null ? Boolean(opts.move) : false;
  const res = await vaultFetch(hass, "/api/spoolman/assign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      spool_id: Number(spoolId),
      slot_key: String(slotKey),
      allow_empty: allowEmpty,
      force: allowEmpty,
      move,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Assign HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function loadSpoolmanHistory(hass) {
  const res = await vaultFetch(hass, "/api/spoolman/history", { cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return [];
  return Array.isArray(data?.events) ? data.events : [];
}

export async function updateSpoolmanProperties(hass, payload) {
  const res = await vaultFetch(hass, "/api/spoolman/update", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error || `Update HTTP ${res.status}`;
    if (res.status === 404 && msg.includes("Unknown")) {
      throw new Error("Vault update endpoint not deployed on master yet");
    }
    throw new Error(msg);
  }
  return data;
}

export async function unassignSpoolFromSlot(hass, spoolId) {
  const res = await vaultFetch(hass, "/api/spoolman/unassign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ spool_id: Number(spoolId) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Unassign HTTP ${res.status}`);
  return data;
}

/* =========================================================================
 * Hardware Inventory API (Build Plates + Nozzles, SQLite v11)
 * ========================================================================= */
const _hwCache = { data: null, at: 0, promise: null };

export function invalidateHardwareCache() {
  _hwCache.data = null;
  _hwCache.at = 0;
}

export async function loadHardwareInventory(hass, force = false) {
  if (!force && _hwCache.data && (Date.now() - _hwCache.at) < 15000) {
    return _hwCache.data;
  }
  if (!force && _hwCache.promise) return _hwCache.promise;
  const p = (async () => {
    try {
      const res = await vaultFetch(hass, "/api/hardware", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 404 && String(data?.error || "").includes("Unknown")) {
          return { items: [], installed: {}, unsupported: true };
        }
        throw new Error(data.error || `Hardware HTTP ${res.status}`);
      }
      _hwCache.data = data;
      _hwCache.at = Date.now();
      return data;
    } finally {
      if (_hwCache.promise === p) _hwCache.promise = null;
    }
  })();
  _hwCache.promise = p;
  return p;
}

export async function installHardwareSlot(hass, slot, itemId) {
  const res = await vaultFetch(hass, "/api/hardware/install", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slot: String(slot), item_id: itemId === "" || itemId == null ? null : Number(itemId) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Install HTTP ${res.status}`);
  invalidateHardwareCache();
  try { window.dispatchEvent(new CustomEvent("bambu-hardware-updated", { detail: { slot, item: data.item || null } })); } catch (_) {}
  return data;
}

export async function createHardwareItem(hass, payload) {
  const res = await vaultFetch(hass, "/api/hardware", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Create HTTP ${res.status}`);
  invalidateHardwareCache();
  try { window.dispatchEvent(new CustomEvent("bambu-hardware-updated", { detail: { item: data.item || null } })); } catch (_) {}
  return data;
}

export async function updateHardwareItem(hass, id, payload) {
  const res = await vaultFetch(hass, `/api/hardware/${encodeURIComponent(String(id))}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Update HTTP ${res.status}`);
  invalidateHardwareCache();
  try { window.dispatchEvent(new CustomEvent("bambu-hardware-updated", { detail: { item: data.item || null } })); } catch (_) {}
  return data;
}

export async function deleteHardwareItem(hass, id) {
  const res = await vaultFetch(hass, `/api/hardware/${encodeURIComponent(String(id))}`, {
    method: "DELETE",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Delete HTTP ${res.status}`);
  invalidateHardwareCache();
  try { window.dispatchEvent(new CustomEvent("bambu-hardware-updated", { detail: { deletedId: id } })); } catch (_) {}
  return data;
}

export async function loadHardwareDetails(hass, id) {
  const res = await vaultFetch(hass, `/api/hardware/${encodeURIComponent(String(id))}/details`, { cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Details HTTP ${res.status}`);
  return data;
}

export async function markHardwareServiced(hass, id, note = "") {
  const res = await vaultFetch(hass, `/api/hardware/${encodeURIComponent(String(id))}/service`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ note: String(note || "") }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Service HTTP ${res.status}`);
  invalidateHardwareCache();
  try { window.dispatchEvent(new CustomEvent("bambu-hardware-updated", { detail: { item: data.item || null } })); } catch (_) {}
  return data;
}
