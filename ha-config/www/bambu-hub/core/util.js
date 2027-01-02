import { SITE, TEMP_UNIT } from "./site-config.js";
import { readEnderSnapshot } from "./ender-state.js";
import { readX2dSnapshot } from "./x2d-state.js";
export const PREFIX_DEFAULT = SITE.bambuPrefix;
export const AMS_TEMP_F_SWITCH_MS = 1796955690000;
export const _HOST = window.location.hostname || "localhost";
export const IS_TS_HTTPS = window.location.protocol === "https:" && window.location.hostname.endsWith(".ts.net");
export function getServiceUrl(lanPort, tsHttpsPort) {
  return IS_TS_HTTPS
    ? `https://${window.location.hostname}:${tsHttpsPort}`
    : `http://${_HOST}:${lanPort}`;
}
export const SYNCTHING_URL = getServiceUrl(8384, 8446);

export function evaluateStackAlerts(hass, prefix = PREFIX_DEFAULT) {
  if (!hass || !hass.states) return [];
  const st = (eid) => hass.states[eid];
  const alerts = [];

  const bk = st("sensor.stack_backup_status");
  const bka = bk?.attributes || {};
  const bkState = bk?.state;
  if (bk && bkState === "Unknown") {
    alerts.push({
      level: "warn",
      title: "NO BACKUP YET",
      detail: "Run ./backup-3dprints.sh once on the Pi to initialize backup status.",
      nav: "system",
      navLabel: "System Tab ↗",
    });
  } else if (bk && bkState && bkState !== "OK" && bkState !== "unknown") {
    const errDetail = bka.gdrive_error ? `Drive error: ${bka.gdrive_error}` : `Last run: ${bka.last_run_local || "Unknown"} (${bka.age_hours ?? "?"}h ago)`;
    alerts.push({
      level: "err",
      title: `BACKUP ${bkState.toUpperCase()}`,
      detail: `${errDetail}. Check System tab / backups/backup.log.`,
      nav: "system",
      navLabel: "System Tab ↗",
    });
  }
  if (bka.vault_ok === false) {
    alerts.push({
      level: "err",
      title: "PROJECT VAULT OFFLINE (:8124)",
      detail: `Vault API unreachable${bka.vault_error ? ` (${bka.vault_error})` : ""}. 3MF library, exports & 3D preview degraded.`,
      nav: "system",
      navLabel: "System Tab ↗",
    });
  }
  if (bka.spoolman_ok === false) {
    alerts.push({
      level: "warn",
      title: "SPOOLMAN OFFLINE (:7912)",
      detail: "Spool inventory & AMS filament deduction API unreachable.",
      nav: "spoolman",
      navLabel: "Spools Tab ↗",
    });
  }
  const pStats = st("sensor.x2d_print_log_stats");
  if (pStats?.attributes?.stale === true) {
    const err = pStats.attributes.error ? ` (${pStats.attributes.error})` : "";
    alerts.push({
      level: "warn",
      title: "PRINT STATS STALE",
      detail: `Showing cached print stats${err}. Waiting for next successful poll.`,
      nav: "log",
      navLabel: "Print Log ↗",
    });
  }
  const sStats = st("sensor.spoolman_inventory_stats");
  if (sStats?.attributes?.stale === true) {
    const err = sStats.attributes.error ? ` (${sStats.attributes.error})` : "";
    alerts.push({
      level: "warn",
      title: "SPOOL INVENTORY STALE",
      detail: `Showing cached spool data${err}. Waiting for next successful poll.`,
      nav: "spoolman",
      navLabel: "Spools Tab ↗",
    });
  }
  const diskPct = Number(bka.disk_use_pct || 0);
  if (diskPct >= 88) {
    alerts.push({
      level: "err",
      title: `microSD CRITICAL (${diskPct}% USED)`,
      detail: `Only ${bka.disk_avail_gb ?? "?"} GB free on Pi root filesystem.`,
      nav: "system",
      navLabel: "System Tab ↗",
    });
  }
  if (st(`binary_sensor.${prefix}_hms_errors`)?.state === "on") {
    alerts.push({
      level: "err",
      title: "PRINTER HMS ERROR ACTIVE",
      detail: "X2D reported a hardware/HMS alert. Inspect printer immediately.",
      nav: "overview",
      navLabel: "Printer Tab ↗",
    });
  }
  if (st(`binary_sensor.${prefix}_print_error`)?.state === "on") {
    alerts.push({
      level: "err",
      title: "PRINT ERROR DETECTED",
      detail: "X2D reported an active print fault.",
      nav: "overview",
      navLabel: "Printer Tab ↗",
    });
  }
  if (st("binary_sensor.x2d_nozzle_size_mismatch")?.state === "on") {
    const det = st("binary_sensor.x2d_nozzle_size_mismatch")?.attributes?.detail || "Installed nozzle dropdown disagrees with printer sensor.";
    alerts.push({
      level: "warn",
      title: "NOZZLE SIZE MISMATCH",
      detail: det,
      nav: "overview",
      navLabel: "Printer Tab ↗",
    });
  }
  const x2dSnap = readX2dSnapshot(hass, prefix);
  if (x2dSnap.present && x2dSnap.kind === "offline") {
    alerts.push({
      level: "warn",
      title: "X2D OFFLINE",
      detail: x2dSnap.faultDetail || "X2D is unreachable or print status telemetry is unavailable.",
      nav: "overview",
      navLabel: "Printer Tab ↗",
    });
  } else if (x2dSnap.kind === "failed") {
    alerts.push({
      level: "err",
      title: "X2D PRINT FAILED",
      detail: x2dSnap.faultDetail || "X2D reported a failed print.",
      nav: "overview",
      navLabel: "Printer Tab ↗",
    });
  }
  const enderSnap = readEnderSnapshot(hass, "ender_s1_plus");
  if (enderSnap.isFault) {
    alerts.push({
      level: "err",
      title: `ENDER S1+ ${enderSnap.stateLabel.toUpperCase()}`,
      detail: enderSnap.faultDetail || "Ender 3 S1 Plus reported a Klipper or print fault.",
      nav: "overview",
      navLabel: "Printer Tab ↗",
    });
  }
  return alerts;
}

export function renderAlertBannerHtml(alerts, light = false) {
  if (!alerts || !alerts.length) return "";
  const hasCrit = alerts.some((a) => a.level === "err");
  const borderCol = hasCrit ? "#EF4444" : "#F59E0B";
  const bgCol = hasCrit ? (light ? "rgba(220,38,38,0.10)" : "rgba(239,68,68,0.14)") : (light ? "rgba(217,119,6,0.10)" : "rgba(245,158,11,0.14)");
  const hdrCol = hasCrit ? (light ? "#991B1B" : "#FCA5A5") : (light ? "#92400E" : "#FCD34D");
  const rowDiv = light ? "rgba(15,23,42,0.12)" : "rgba(255,255,255,0.08)";
  const detCol = light ? "#0F172A" : "var(--bh-text,#EEF2F6)";
  return `
    <div class="bh-global-alert" style="border:1px solid ${borderCol};border-left:5px solid ${borderCol};background:${bgCol};border-radius:4px;padding:10px 14px;display:flex;flex-direction:column;gap:8px;box-sizing:border-box;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:8px;font-size:var(--bh-fs-sm,12px);font-weight:800;letter-spacing:0.05em;text-transform:uppercase;color:${hdrCol};">
          <span>${mdiIcon("mdi:alert", 16)} STACK ALERT (${alerts.length})</span>
        </div>
      </div>
      ${alerts.map((a) => {
        const badgeBg = a.level === "err" ? (light ? "rgba(220,38,38,0.14)" : "rgba(239,68,68,0.22)") : (light ? "rgba(217,119,6,0.14)" : "rgba(245,158,11,0.22)");
        const badgeFg = a.level === "err" ? (light ? "#991B1B" : "#FCA5A5") : (light ? "#92400E" : "#FCD34D");
        const badgeBd = a.level === "err" ? "rgba(220,38,38,0.45)" : "rgba(217,119,6,0.45)";
        return `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding-top:6px;border-top:1px solid ${rowDiv};">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;flex:1;">
              <span style="padding:2px 7px;border-radius:3px;font-size:var(--bh-fs-xs,11px);font-weight:800;letter-spacing:0.04em;background:${badgeBg};color:${badgeFg};border:1px solid ${badgeBd};white-space:nowrap;">${escHtml(a.title)}</span>
              <span style="font-size:var(--bh-fs-sm,12px);color:${detCol};">${escHtml(a.detail)}</span>
            </div>
            ${a.nav ? `<button type="button" class="pill-btn bh-alert-nav" data-nav="${escHtml(a.nav)}" style="cursor:pointer;flex-shrink:0;border-color:${badgeBd};color:${badgeFg};${light ? "background:#FFFFFF;" : ""}">${escHtml(a.navLabel || "Open ↗")}</button>` : ""}
          </div>
        `;
      }).join("")}
    </div>
  `;
}
export const RAINBOW_PALETTE = ["#EC4899", "#F59E0B", "#10B981", "#3B82F6", "#8B5CF6"];
export const DEFAULT_TAG_PRESETS = [
  { name: "Engineering", color: "#38BDF8" },
  { name: "Functional", color: "#34D399" },
  { name: "Workshop", color: "#F59E0B" },
  { name: "Prototype", color: "#A78BFA" },
  { name: "Household", color: "#2DD4BF" },
  { name: "Gift", color: "#F472B6" },
];
export const TAG_FALLBACK_COLORS = ["#C084FC", "#FDBA74", "#38BDF8", "#34D399", "#F472B6"];

export function normalizeTagPresets(rawList) {
  const src = Array.isArray(rawList) && rawList.length ? rawList : DEFAULT_TAG_PRESETS;
  const out = [];
  src.forEach((entry, idx) => {
    if (typeof entry === "string" && entry.trim()) {
      out.push({ name: entry.trim(), color: TAG_FALLBACK_COLORS[idx % TAG_FALLBACK_COLORS.length] });
    } else if (entry && typeof entry === "object" && String(entry.name || "").trim()) {
      out.push({
        name: String(entry.name).trim(),
        color: String(entry.color || TAG_FALLBACK_COLORS[idx % TAG_FALLBACK_COLORS.length]).trim(),
      });
    }
  });
  return out.length ? out : DEFAULT_TAG_PRESETS;
}

export function getTagPresets(config) {
  if (config && Array.isArray(config.tag_presets) && config.tag_presets.length) {
    window._bambuTagPresets = normalizeTagPresets(config.tag_presets);
  }
  return Array.isArray(window._bambuTagPresets) && window._bambuTagPresets.length
    ? window._bambuTagPresets
    : DEFAULT_TAG_PRESETS;
}

export function getTagPalette(tagName, presets = getTagPresets(), isLight = false) {
  const nameL = String(tagName || "").trim().toLowerCase();
  const match = presets.find((t) => t.name.toLowerCase() === nameL);
  const rawFg = match ? match.color : "#00C84D";
  const hex = rawFg.replace("#", "");
  if (hex.length === 6) {
    let r = parseInt(hex.slice(0, 2), 16);
    let g = parseInt(hex.slice(2, 4), 16);
    let b = parseInt(hex.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      let fg = rawFg;
      if (isLight) {
        // Darken pastel/bright tag hues on white backgrounds so text stays crisp
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum > 118) {
          const factor = 105 / Math.max(lum, 1);
          const dr = Math.max(12, Math.round(r * factor));
          const dg = Math.max(12, Math.round(g * factor));
          const db = Math.max(12, Math.round(b * factor));
          fg = `rgb(${dr},${dg},${db})`;
        }
        return { fg, bg: `rgba(${r},${g},${b},0.16)`, bd: `rgba(${r},${g},${b},0.46)` };
      }
      return { fg, bg: `rgba(${r},${g},${b},0.18)`, bd: `rgba(${r},${g},${b},0.50)` };
    }
  }
  return isLight
    ? { fg: "#065F26", bg: "rgba(0,158,60,0.12)", bd: "rgba(0,158,60,0.40)" }
    : { fg: rawFg, bg: "rgba(0,200,77,0.16)", bd: "rgba(0,200,77,0.45)" };
}

export function navigateHaTab(viewPath) {
  const parts = (window.location.pathname || "").split("/").filter(Boolean);
  const dash = parts[0] || "lovelace-3d-printing";
  window.history.pushState(null, "", `/${dash}/${viewPath}`);
  window.dispatchEvent(new CustomEvent("location-changed", { bubbles: true, composed: true }));
}

export function isLightTheme(hass) {
  const h = hass || document.querySelector("home-assistant")?.hass;
  return h?.themes?.darkMode === false;
}

export function syncThemeClass(el, hass) {
  const light = isLightTheme(hass);
  if (el) {
    el.classList.toggle("light-theme", light);
    const root = el.getRootNode?.();
    if (root && root.host) root.host.classList.toggle("light-theme", light);
  }
}

export function renderRawDetailsHtml(p) {
  let rawObj = null;
  try {
    if (p.raw_telemetry) rawObj = typeof p.raw_telemetry === "string" ? JSON.parse(p.raw_telemetry) : p.raw_telemetry;
  } catch (_) {}

  const decoded = [];
  if (p.id != null) decoded.push(["Print ID", `#${p.id}`]);
  if (p.status) decoded.push(["Final Status", p.status]);
  if (p.duration) decoded.push(["Duration", p.duration]);
  if (p.weight_g != null) decoded.push(["Total Filament Weight", `${p.weight_g} g (L: ${p.left_g || 0} g · R: ${p.right_g || 0} g)`]);
  if (p.cost != null) decoded.push(["Estimated Filament Cost", `$${Number(p.cost || 0).toFixed(2)}`]);
  if (p.spool_id) decoded.push(["Spool ID(s)", String(p.spool_id).split(",").map((x) => `#${x.trim()}`).join(", ")]);
  if (p.filament_id) decoded.push(["Spoolman Filament ID(s)", p.filament_id]);
  if (p.left_nozzle || p.right_nozzle) decoded.push(["Installed Nozzles", `L: ${p.left_nozzle || "—"} | R: ${p.right_nozzle || "—"}`]);
  if (p.left_k != null || p.right_k != null) decoded.push(["Flow / K-Values", `L: ${p.left_k ?? "—"} | R: ${p.right_k ?? "—"}`]);
  if (p.bed) decoded.push(["Build Plate", p.bed]);

  if (rawObj && typeof rawObj === "object") {
    // raw_telemetry is keyed by HA entity_id -> { s: state, a: attributes }
    for (const [eid, entry] of Object.entries(rawObj)) {
      if (!entry || typeof entry !== "object") continue;
      const st = entry.s;
      const attrs = entry.a && typeof entry.a === "object" ? entry.a : {};
      if (st === undefined || st === null || st === "" || st === "unknown" || st === "unavailable") continue;
      // Skip noisy internal sensors unless meaningful
      const shortName = eid
        .replace(/^(sensor|binary_sensor|input_select|switch|light)\./, "")
        .replace(/^x2d_[a-z0-9]+_/, "")
        .replace(/_/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
      const unit = attrs.unit_of_measurement ? ` ${attrs.unit_of_measurement}` : "";
      let valStr = `${st}${unit}`;
      if (eid.includes("_tray_") && attrs.name) {
        valStr = `${attrs.name} (${attrs.type || st}${attrs.remain != null ? `, ${attrs.remain}%` : ""})`;
      } else if (eid.includes("externalspool") && attrs.name) {
        valStr = `${attrs.name} (${attrs.type || st})`;
      } else if (Array.isArray(attrs.ams_mapping) && attrs.ams_mapping.length) {
        const slots = attrs.ams_mapping
          .filter((m) => m && typeof m === "object" && Number(m.ams) >= 0 && Number(m.ams) < 16)
          .map((m) => `AMS ${Number(m.ams) + 1} Tray ${Number(m.tray) + 1}`);
        if (slots.length) valStr += ` [${slots.join(", ")}]`;
      }
      decoded.push([shortName, valStr]);
    }
  }

  const slicerLines = (p.slicer_settings || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const rawJsonText = rawObj ? JSON.stringify(rawObj, null, 2) : (p.raw_telemetry || p.slicer_settings || "No raw telemetry logged for this print.");

  return `
    <div class="sl-wrap">
      <div class="sl-sec">
        <div class="sl-sec-hdr">
          <span>Human-Readable Deciphered Telemetry (${decoded.length} fields)</span>
          <button class="btn" id="btn-copy-raw" style="padding:3px 9px;font-size:var(--bh-fs-xs,11px);">Copy Raw JSON</button>
        </div>
        <div class="sl-grid" style="grid-template-columns:repeat(auto-fill,minmax(195px,1fr));">
          ${decoded.map(([k, v]) => `
            <div class="sl-kv">
              <div style="font-size:var(--bh-fs-xs,11px);text-transform:uppercase;letter-spacing:0.04em;color:var(--secondary-text-color, #8B939F);">${escHtml(k)}</div>
              <div style="font-size:var(--bh-fs-sm,12px);font-weight:600;color:var(--primary-text-color, #EEF2F6);margin-top:2px;word-break:break-word;">${escHtml(v)}</div>
            </div>
          `).join("")}
        </div>
      </div>
      ${slicerLines.length ? `
        <div class="sl-sec">
          <div class="sl-sec-hdr"><span>Slicer Settings Summary</span></div>
          <div style="font-size:var(--bh-fs-sm,12px);line-height:1.5;color:var(--primary-text-color, #EEF2F6);">
            ${slicerLines.map((l) => `<div>${escHtml(l)}</div>`).join("")}
          </div>
        </div>
      ` : ""}
      <div class="sl-sec">
        <div class="sl-sec-hdr"><span>Raw Telemetry JSON</span></div>
        <pre style="margin:0;padding:10px;background:var(--secondary-background-color, #0E1013);border:1px solid var(--ha-card-border-color, rgba(255,255,255,0.08));border-radius:3px;font-size:var(--bh-fs-xs,11px);line-height:1.45;overflow-x:auto;color:var(--primary-text-color, #D8DFE8);white-space:pre-wrap;word-break:break-word;max-height:320px;overflow-y:auto;">${escHtml(rawJsonText)}</pre>
      </div>
    </div>
  `;
}


export function mdiIcon(name, size = 15, cls = "") {
  const icon = String(name || "").startsWith("mdi:") ? name : `mdi:${name}`;
  return `<ha-icon icon="${escHtml(icon)}"${cls ? ` class="${escHtml(cls)}"` : ""} style="--mdc-icon-size:${Number(size) || 15}px;width:${Number(size) || 15}px;height:${Number(size) || 15}px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;vertical-align:middle;"></ha-icon>`;
}

export function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function isSafeMakerWorldUrl(url) {
  return typeof url === "string" && /^https:\/\/(?:www\.)?makerworld\.com\//i.test(url.trim());
}

export function normHex(raw) {
  if (!raw || typeof raw !== "string") return "";
  let c = raw.trim().replace(/^#/, "");
  if (c.length === 8) c = c.slice(0, 6);
  if (c.length === 6 && /^[0-9a-f]{6}$/i.test(c)) return `#${c.toUpperCase()}`;
  return "";
}

export function isVeryDark(hex) {
  const c = normHex(hex).slice(1);
  if (c.length !== 6) return false;
  const r = parseInt(c.slice(0, 2), 16), g = parseInt(c.slice(2, 4), 16), b = parseInt(c.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) < 42;
}

export function isLightColor(hex) {
  const c = normHex(hex).slice(1);
  if (c.length !== 6) return false;
  const r = parseInt(c.slice(0, 2), 16), g = parseInt(c.slice(2, 4), 16), b = parseInt(c.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) > 125;
}

export function getPrintColors(p) {
  let cols = Array.isArray(p?.colors) ? p.colors.map(normHex).filter(Boolean) : [];
  const fname = String(p?.filament || "").toLowerCase();
  if (!cols.length && (fname.includes("rainbow") || fname.includes("multi-color"))) {
    cols = RAINBOW_PALETTE;
  }
  if (!cols.length) {
    const fallback = normHex(p?.color) || (p?.isLive ? "#00C84D" : p?.status === "Failed" ? "#E05252" : p?.status === "Cancelled" ? "#E5A00D" : "#3B82F6");
    cols = [fallback];
  }
  // Render true black as rich matte charcoal (#191D24) with crisp light-slate rim so it stays unmistakably black
  const dispCols = cols.map((c) => (isVeryDark(c) ? "#1A1E26" : c));
  let bg;
  if (dispCols.length === 1) {
    bg = dispCols[0];
  } else {
    const stops = dispCols.map((c, i) => {
      const p1 = Math.round((i / dispCols.length) * 100);
      const p2 = Math.round(((i + 1) / dispCols.length) * 100);
      return `${c} ${p1}%, ${c} ${p2}%`;
    });
    bg = `linear-gradient(125deg, ${stops.join(", ")})`;
  }
  const primary = dispCols[0];
  const borderColor = p?.isLive
    ? "#6EFF9F"
    : p?.status === "Failed"
    ? "#E05252"
    : p?.status === "Cancelled"
    ? "#E5A00D"
    : isVeryDark(cols[0])
    ? "rgba(255,255,255,0.45)"
    : isLightColor(cols[0])
    ? "rgba(15,23,42,0.38)"
    : "rgba(128,128,128,0.35)";
  const lightCount = cols.filter(isLightColor).length;
  const textColor = lightCount > cols.length / 2 ? "#111418" : "#F8FAFC";
  const textShadow = lightCount > cols.length / 2 ? "none" : "0 1px 2px rgba(0,0,0,0.85)";
  return { cols, dispCols, primary, bg, borderColor, textColor, textShadow };
}

export function hexToRgba(hex, alpha) {
  const c = (normHex(hex) || "#00AE42").replace("#", "");
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function downsamplePoints(pts, maxBuckets = 560) {
  if (!pts || pts.length <= maxBuckets) return pts;
  if (pts[0].min !== undefined) return pts;
  const firstTs = pts[0].ts;
  const lastTs = pts[pts.length - 1].ts;
  const span = Math.max(1, lastTs - firstTs);
  const bucketMs = span / (maxBuckets / 2);
  const out = [pts[0]];
  let bStart = firstTs;
  let minPt = null, maxPt = null, lastPt = null;
  const flush = () => {
    if (minPt && maxPt) {
      if (minPt.ts <= maxPt.ts) { out.push(minPt); if (maxPt !== minPt) out.push(maxPt); }
      else { out.push(maxPt); if (minPt !== maxPt) out.push(minPt); }
    } else if (lastPt) out.push(lastPt);
    minPt = null; maxPt = null; lastPt = null;
  };
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    if (p.ts - bStart > bucketMs) { flush(); bStart = p.ts; }
    if (!minPt || p.v < minPt.v) minPt = p;
    if (!maxPt || p.v > maxPt.v) maxPt = p;
    lastPt = p;
  }
  flush();
  out.push(pts[pts.length - 1]);
  return out;
}

export function fmtDateInput(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function fmtClock(ms, withDate = false, withSeconds = false) {
  const d = new Date(ms);
  const opts = { hour: "numeric", minute: "2-digit" };
  if (withSeconds) opts.second = "2-digit";
  const t = d.toLocaleTimeString([], opts);
  if (!withDate) return t;
  const md = d.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${md}, ${t}`;
}

export function mergeRowTagSelection(existingTags, oldPrimary, newPrimary) {
  const list = Array.isArray(existingTags) ? existingTags.filter((t) => String(t || "").trim()) : [];
  const oldL = String(oldPrimary || "").trim().toLowerCase();
  const nextVal = String(newPrimary || "").trim();
  const nextL = nextVal.toLowerCase();
  const out = [];
  let replaced = false;
  for (const t of list) {
    const tl = String(t).trim().toLowerCase();
    if (oldL && tl === oldL && !replaced) {
      replaced = true;
      if (nextVal && !out.some((x) => x.toLowerCase() === nextL)) out.push(nextVal);
      continue;
    }
    if (!out.some((x) => x.toLowerCase() === tl)) out.push(String(t).trim());
  }
  if (!replaced && nextVal && !out.some((x) => x.toLowerCase() === nextL)) {
    out.unshift(nextVal);
  }
  return out;
}

export function computeRequeueEstimate(p) {
  const rawW = Number(p?.weight_g) || 0;
  const rawDurMins = Number(p?.duration_mins) || 0;
  const rawDur = String(p?.duration || "").trim();
  const status = String(p?.status || "Success").trim();
  const notes = String(p?.notes || "");
  if (status === "Success") {
    return {
      est_grams: rawW,
      est_duration: rawDur,
      notes: `Re-queued from Print #${p?.id}`,
    };
  }
  const fmtMins = (mins) => {
    const m = Math.max(1, Math.round(mins));
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return h > 0 ? (rem > 0 ? `${h}h ${rem}m` : `${h}h`) : `${rem}m`;
  };
  const slicedMatch = notes.match(/\(([0-9]+(?:\.[0-9]+)?)\s*g\s+sliced\s+total\)/i);
  if (slicedMatch) {
    const planned = Number(slicedMatch[1]);
    if (Number.isFinite(planned) && planned > 0) {
      const scaledDur = (rawW > 0 && rawDurMins > 0)
        ? fmtMins(rawDurMins * (planned / rawW))
        : "";
      return {
        est_grams: Math.round(planned * 10) / 10,
        est_duration: scaledDur,
        notes: `Re-queued from Print #${p?.id} (est. from sliced total)`,
      };
    }
  }
  const pctMatch = notes.match(/(?:cancelled|failed)\s+at\s+([0-9]+(?:\.[0-9]+)?)\s*%/i);
  if (pctMatch) {
    const pct = Number(pctMatch[1]);
    if (Number.isFinite(pct) && pct > 0 && pct < 100) {
      const ratio = 100 / pct;
      return {
        est_grams: rawW > 0 ? Math.round(rawW * ratio * 10) / 10 : 0,
        est_duration: rawDurMins > 0 ? fmtMins(rawDurMins * ratio) : "",
        notes: `Re-queued from Print #${p?.id} (est. scaled from ${Math.round(pct)}%)`,
      };
    }
  }
  return {
    est_grams: rawW,
    est_duration: rawDur,
    notes: `Re-queued from Print #${p?.id} (partial ${status.toLowerCase()} estimate)`,
  };
}

export async function copyTextToClipboard(text) {
  const value = String(text ?? "");
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (_) {
      // Fall through to execCommand on plain-HTTP LAN origins or denied clipboard permissions.
    }
  }
  if (typeof document === "undefined") return false;
  const ta = document.createElement("textarea");
  ta.value = value;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0;";
  document.body.appendChild(ta);
  try {
    ta.select();
    ta.setSelectionRange(0, value.length);
    return Boolean(document.execCommand && document.execCommand("copy"));
  } catch (_) {
    return false;
  } finally {
    ta.remove();
  }
}

export function fmtAxisTick(ms, spanMs) {
  const d = new Date(ms);
  if (spanMs <= 36 * 3600 * 1000) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (spanMs <= 10 * 86400 * 1000) {
    return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${d.toLocaleTimeString([], { hour: "numeric" })}`;
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function fmtFinishEta(ms, opts = {}) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "";
  const d = new Date(n);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const timeStr = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (sameDay) return opts.prefix ? `${opts.prefix}${timeStr}` : timeStr;
  const diffDays = (d.getTime() - now.getTime()) / 86400000;
  const dayStr = diffDays < 6
    ? d.toLocaleDateString([], { weekday: "short" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${opts.prefix || ""}${dayStr} ${timeStr}`;
}

export function fmtOriginLabel(printType) {
  const t = String(printType || "").trim().toLowerCase();
  if (!t || t === "unknown" || t === "unavailable") return "";
  if (t === "local") return "Local / Printer";
  if (t === "cloud") return "Cloud (App / Studio)";
  if (t === "timelapse") return "Timelapse";
  if (t === "system") return "System";
  return t.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function fmtDurMs(ms) {
  const mins = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(mins / 60), m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}


let _activeCustomMenu = null;
let _activeCustomAnchor = null;

export function closeCustomSelectMenu() {
  if (_activeMenuCleanup) { try { _activeMenuCleanup(); } catch (_) {} _activeMenuCleanup = null; }
  if (_activeCustomMenu) {
    _activeCustomMenu.remove();
    _activeCustomMenu = null;
    _activeCustomAnchor = null;
  }
}
/** Pair filament names with their Spoolman filament IDs and physical spool IDs (by index). */
export function filamentPairs(p) {
  if (Array.isArray(p?.spools) && p.spools.length > 0 && p.spools.some((s) => s?.name)) {
    return p.spools.filter((s) => s?.name).map((s) => ({
      name: s.name,
      id: s.filament_id != null ? String(s.filament_id) : "",
      spool: s.spool_id != null ? `#${s.spool_id}` : "",
      grams: s.grams || 0,
    }));
  }
  const split = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
  const names = split(p?.filament);
  const ids = split(p?.filament_id);
  const spools = split(p?.spool_id);
  const idOk = ids.length === names.length;
  const spoolOk = spools.length === names.length;
  const spoolAll = names.length === 1 && spools.length > 1 ? spools.map((x) => `#${x}`).join(" ") : "";
  return names.map((name, i) => ({
    name,
    id: idOk ? ids[i] : (ids.length === 1 ? ids[0] : ""),
    spool: spoolOk ? `#${spools[i]}` : spoolAll,
  }));
}

/**
 * Compact ID tag. Spool IDs (the physical roll, matches shelf labels) show as `#14`;
 * filament-profile IDs show as `F13`. detail=true renders both as sleek chips.
 */
export function filamentIdTagHtml(f, detail = false) {
  if (!f) return "";
  const base = "font-size:var(--bh-fs-xs);font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;";
  const muted = "var(--secondary-text-color,#8B939F)";
  const strong = "var(--primary-text-color,#EEF2F6)";
  const chip = (txt, color, bd) => `<span style="${base}color:${color};border:1px solid ${bd};border-radius:3px;padding:0 4px;margin-left:5px;line-height:1.5;">${escHtml(txt)}</span>`;
  const bdStrong = "var(--ha-card-border-color,rgba(255,255,255,0.28))";
  if (detail) {
    const sNum = f.spool ? f.spool.replace(/^#/, "S") : "";
    const fNum = f.id ? `F${f.id}` : "";
    const txt = [sNum, fNum].filter(Boolean).join("/");
    return txt ? ` <span style="${base}color:${muted};opacity:0.9;">${escHtml(txt)}</span>` : "";
  }
  if (f.spool) return ` <span style="${base}color:${strong};">${escHtml(f.spool)}</span>`;
  if (f.id) return ` <span style="${base}color:${muted};">F${escHtml(f.id)}</span>`;
  return "";
}

/** Remove native browser tooltips inside elements that show a custom tooltip (keeps a11y via aria-label). */
export function stripNativeTitles(root) {
  root?.querySelectorAll?.("[title]").forEach((el) => {
    const t = el.getAttribute("title");
    if (t && !el.hasAttribute("aria-label")) el.setAttribute("aria-label", t);
    el.removeAttribute("title");
  });
}

export function isTouchDevice() {
  return Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
}

export function isLightElement(anchorEl) {
  if (anchorEl?.closest?.("ha-card.light-theme, .backdrop.light-theme")) return true;
  if (document.body?.classList?.contains("light")) return true;
  const ha = document.querySelector("home-assistant");
  if (ha?.hass?.themes?.darkMode === false) return true;
  const hostEl = anchorEl?.closest?.("ha-card, .backdrop, .modal") || document.body;
  try {
    const bg = getComputedStyle(hostEl).backgroundColor || "";
    const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\)/);
    if (m && (m[4] === undefined || parseFloat(m[4]) > 0.2)) {
      const lum = 0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3];
      if (lum > 140) return true;
    }
  } catch (_) {}
  return false;
}

function readableMenuTextColor(rawCol, isLight, defText, subText) {
  const hex = normHex(rawCol);
  if (!hex) return isLight ? defText : (rawCol || defText);
  if (!isLight) return isVeryDark(hex) ? "#CBD5E1" : hex;
  if (hex === "#D8DFE8" || hex === "#EEF2F6") return defText;
  if (hex === "#9AA3B0" || hex === "#8B939F") return subText;
  if (hex === "#36E875" || hex === "#2EE56D" || hex === "#00E055") return "#065F26";
  if (hex === "#93C5FD" || hex === "#38BDF8" || hex === "#60A5FA") return "#1D4ED8";
  if (hex === "#FBBF24" || hex === "#F59E0B") return "#92400E";
  if (hex === "#F87171") return "#991B1B";
  if (isLightColor(hex)) return defText;
  return hex;
}

let _activeMenuCleanup = null;
export function openCustomSelectMenu(anchorEl, options, currentVal, onSelect) {
  if (_activeCustomMenu && _activeCustomAnchor === anchorEl) {
    closeCustomSelectMenu();
    return;
  }
  closeCustomSelectMenu();
  if (_activeMenuCleanup) { try { _activeMenuCleanup(); } catch (_) {} _activeMenuCleanup = null; }
  // Hide any active hover tooltips so they never sit behind/above an open dropdown menu.
  try {
    const plTip = document.getElementById("bambu-pl-hover-tip");
    if (plTip) plTip.style.display = "none";
    const root = anchorEl?.getRootNode?.();
    const bhTip = root?.querySelector?.(".bh-tip");
    if (bhTip) bhTip.style.display = "none";
    const spTip = root?.getElementById?.("spool-tt");
    if (spTip) spTip.classList.remove("visible");
  } catch (_) {}
  _activeCustomAnchor = anchorEl;
  const rect = anchorEl.getBoundingClientRect();
  const menu = document.createElement("div");
  menu.setAttribute("role", "listbox");
  menu.tabIndex = -1;
  const isLight = isLightElement(anchorEl);
  const isCoarse = isTouchDevice();
  const bgMenu = isLight ? "#FFFFFF" : "#15181D";
  const bdMenu = isLight ? "rgba(15,23,42,0.22)" : "rgba(255,255,255,0.16)";
  const shMenu = isLight ? "0 10px 28px rgba(15,23,42,0.18)" : "0 10px 28px rgba(0,0,0,0.75)";
  const hoverBg = isLight ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.12)";
  const activeBg = isLight ? "rgba(15,23,42,0.05)" : "rgba(255,255,255,0.08)";
  const defText = isLight ? "#0F172A" : "#EEF2F6";
  const subText = isLight ? "#475569" : "#9AA3B0";
  const swBorder = isLight ? "rgba(15,23,42,0.28)" : "rgba(255,255,255,0.30)";

  menu.style.cssText = [
    "position:fixed",
    "top:0px",
    "left:0px",
    "visibility:hidden",
    "min-width:" + Math.max(124, Math.round(rect.width)) + "px",
    "max-width:min(440px, calc(100vw - 24px))",
    "z-index:99999",
    "background:" + bgMenu,
    "border:1px solid " + bdMenu,
    "border-radius:4px",
    "box-shadow:" + shMenu,
    "padding:4px",
    "display:flex",
    "flex-direction:column",
    "gap:2px",
    "max-height:min(340px, calc(100vh - 24px))",
    "overflow-y:auto",
    "overflow-x:hidden",
    "box-sizing:border-box",
    "font-family:inherit",
    "outline:none",
  ].join(";");

  const curL = String(currentVal ?? "").toLowerCase();
  const items = [];
  const cleanup = () => {
    document.removeEventListener("click", onDocClick, true);
    document.removeEventListener("keydown", onKeyDown, true);
    _activeMenuCleanup = null;
  };
  const choose = (val) => {
    cleanup();
    closeCustomSelectMenu();
    onSelect(val);
  };

  for (const opt of options) {
    const val = String(typeof opt === "string" ? opt : (opt.value ?? ""));
    const lbl = typeof opt === "string" ? (opt || "—") : opt.label;
    const sub = typeof opt === "object" && opt.sublabel ? String(opt.sublabel) : "";
    const iconHtml = typeof opt === "object" && opt.iconHtml ? String(opt.iconHtml) : "";
    const presetMatch = getTagPresets().find((t) => t.name.toLowerCase() === val.toLowerCase());
    const rawCol = typeof opt === "object" && opt.color ? opt.color : (presetMatch ? presetMatch.color : "");
    const swatchCol = typeof opt === "object" && opt.swatch ? opt.swatch : (rawCol && normHex(rawCol) ? rawCol : "");
    const col = rawCol ? readableMenuTextColor(rawCol, isLight, defText, subText) : defText;
    const active = val.toLowerCase() === curL;

    const item = document.createElement("button");
    item.type = "button";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", active ? "true" : "false");
    const mainLine = document.createElement("div");
    mainLine.style.cssText = "display:flex;align-items:center;gap:6px;";
    const chk = document.createElement("span");
    chk.style.cssText = "width:14px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;";
    if (active) chk.innerHTML = mdiIcon("mdi:check", 14);
    mainLine.appendChild(chk);
    if (iconHtml) {
      const ic = document.createElement("span");
      ic.style.cssText = "display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;";
      ic.innerHTML = iconHtml;
      mainLine.appendChild(ic);
    } else if (swatchCol && !["#D8DFE8", "#EEF2F6", "#9AA3B0", "#8B939F"].includes(normHex(swatchCol))) {
      const sw = document.createElement("span");
      sw.style.cssText = `width:9px;height:9px;border-radius:2px;flex-shrink:0;background:${swatchCol};border:1px solid ${swBorder};`;
      mainLine.appendChild(sw);
    }
    const txt = document.createElement("span");
    txt.textContent = lbl;
    mainLine.appendChild(txt);
    item.appendChild(mainLine);
    if (sub) {
      const subLine = document.createElement("div");
      subLine.textContent = sub;
      subLine.style.cssText = `font-size:var(--bh-fs-xs,11px);font-weight:400;color:${subText};margin-top:2px;padding-left:20px;white-space:normal;word-break:break-word;line-height:1.35;`;
      item.appendChild(subLine);
    }
    item.style.cssText = [
      "appearance:none",
      "text-align:left",
      "background:" + (active ? activeBg : "transparent"),
      "color:" + col,
      "border:none",
      "border-radius:3px",
      "padding:" + (isCoarse ? "10px 10px" : "6px 8px"),
      "min-height:" + (isCoarse ? "40px" : "28px"),
      "font-size:var(--bh-fs-sm,12px)",
      "font-weight:700",
      "cursor:pointer",
      "white-space:normal",
      "word-break:break-word",
      "line-height:1.3",
      "outline-offset:-2px",
    ].join(";");
    item.addEventListener("mouseenter", () => { item.style.background = hoverBg; });
    item.addEventListener("mouseleave", () => { item.style.background = active ? activeBg : "transparent"; });
    item.addEventListener("focus", () => { item.style.background = hoverBg; item.style.outline = "2px solid #00AE42"; });
    item.addEventListener("blur", () => { item.style.background = active ? activeBg : "transparent"; item.style.outline = "none"; });
    item.addEventListener("click", (ev) => {
      ev.stopPropagation();
      choose(val);
    });
    items.push({ item, val });
    menu.appendChild(item);
  }
  document.body.appendChild(menu);
  const mr = menu.getBoundingClientRect();
  let leftPos = rect.left;
  if (leftPos + mr.width > window.innerWidth - 12) {
    leftPos = rect.right - mr.width;
  }
  leftPos = Math.max(12, Math.min(leftPos, window.innerWidth - mr.width - 12));
  let topPos = rect.bottom + 4;
  if (topPos + mr.height > window.innerHeight - 12 && rect.top - 4 - mr.height >= 12) {
    topPos = rect.top - mr.height - 4;
  } else {
    topPos = Math.max(12, Math.min(topPos, window.innerHeight - mr.height - 12));
  }
  menu.style.left = `${Math.round(leftPos)}px`;
  menu.style.top = `${Math.round(topPos)}px`;
  menu.style.visibility = "visible";
  _activeCustomMenu = menu;

  let focusIdx = Math.max(0, items.findIndex((x) => x.val.toLowerCase() === curL));
  function onDocClick(ev) {
    const path = typeof ev.composedPath === "function" ? ev.composedPath() : [ev.target];
    if (!path.includes(menu) && !path.includes(anchorEl)) {
      cleanup();
      closeCustomSelectMenu();
    }
  }
  function onKeyDown(ev) {
    if (!_activeCustomMenu) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      cleanup();
      closeCustomSelectMenu();
      anchorEl?.focus?.();
    } else if (ev.key === "ArrowDown" && items.length) {
      ev.preventDefault();
      focusIdx = (focusIdx + 1) % items.length;
      items[focusIdx].item.focus();
    } else if (ev.key === "ArrowUp" && items.length) {
      ev.preventDefault();
      focusIdx = (focusIdx - 1 + items.length) % items.length;
      items[focusIdx].item.focus();
    } else if (ev.key === "Home" && items.length) {
      ev.preventDefault();
      focusIdx = 0;
      items[0].item.focus();
    } else if (ev.key === "End" && items.length) {
      ev.preventDefault();
      focusIdx = items.length - 1;
      items[focusIdx].item.focus();
    } else if (ev.key === "Enter" && document.activeElement && menu.contains(document.activeElement)) {
      ev.preventDefault();
      document.activeElement.click();
    }
  }
  _activeMenuCleanup = cleanup;
  setTimeout(() => {
    document.addEventListener("click", onDocClick, true);
    document.addEventListener("keydown", onKeyDown, true);
  }, 0);
}


export function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

export function renderSlicerSettingsHtml(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return `<div style="color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm,12px);padding:18px;">No slicer metadata recorded for this print.</div>`;

  const secRegex = /^\[([^\]]+)\]\s*$/gm;
  const blocks = [];
  let lastTitle = "General";
  let lastIdx = 0;
  let match;
  while ((match = secRegex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      const chunk = text.slice(lastIdx, match.index).trim();
      if (chunk) blocks.push({ title: lastTitle, body: chunk });
    }
    lastTitle = match[1].trim();
    lastIdx = secRegex.lastIndex;
  }
  const tail = text.slice(lastIdx).trim();
  if (tail) blocks.push({ title: lastTitle, body: tail });

  const sectionHtml = blocks.map(({ title, body }) => {
    if (title.toLowerCase().includes("modified")) {
      if (/^None\b/i.test(body)) {
        return `
          <div class="sl-sec">
            <div class="sl-sec-hdr"><span>${escHtml(title)}</span><span class="sl-pill">Default Profile</span></div>
            <div style="color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm,12px);">No manual slicer overrides detected from base profile.</div>
          </div>
        `;
      }
      const groups = [];
      let curGrp = null;
      for (const rawLine of body.split("\n")) {
        const line = rawLine.trimEnd();
        if (!line.trim()) continue;
        if (!rawLine.startsWith(" ") && line.endsWith(":")) {
          curGrp = { name: line.slice(0, -1).trim(), rows: [] };
          groups.push(curGrp);
        } else {
          const cleaned = line.trim();
          const ci = cleaned.indexOf(":");
          if (!curGrp) { curGrp = { name: "Overrides", rows: [] }; groups.push(curGrp); }
          if (ci > 0) curGrp.rows.push([cleaned.slice(0, ci).trim(), cleaned.slice(ci + 1).trim()]);
          else curGrp.rows.push(["Setting", cleaned]);
        }
      }
      return `
        <div class="sl-sec">
          <div class="sl-sec-hdr"><span>${escHtml(title)}</span><span class="sl-pill warn">${groups.reduce((a, g) => a + g.rows.length, 0)} Overrides</span></div>
          ${groups.map((g) => `
            <div style="margin-bottom:7px;">
              <div style="font-size:var(--bh-fs-xs,11px);font-weight:700;text-transform:uppercase;color:#FBBF24;margin-bottom:4px;">${escHtml(g.name)}</div>
              <div class="sl-grid">${g.rows.map(([k, v]) => `<div class="sl-kv"><div class="sl-k">${escHtml(k)}</div><div class="sl-v">${escHtml(v)}</div></div>`).join("")}</div>
            </div>
          `).join("")}
        </div>
      `;
    }

    const kvPairs = [];
    const filaments = [];
    for (const rawLine of body.split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      const fm = line.match(/^(Filament(?:\s+\d+)?):\s*(.+?)(?:\s*\[([^\]]+)\])?$/);
      if (fm) {
        const label = fm[1];
        const desc = fm[2].trim();
        const exParts = (fm[3] || "").split("|").map((x) => x.trim()).filter(Boolean);
        const hex = exParts.find((x) => /^#[0-9A-Fa-f]{6}/.test(x)) || "#64748B";
        const rest = exParts.filter((x) => x !== hex);
        filaments.push({ label, desc, hex: hex.slice(0, 7), rest });
        continue;
      }
      const parts = line.split("|").map((x) => x.trim()).filter(Boolean);
      let supPrefix = false;
      for (const part of parts) {
        const ci = part.indexOf(":");
        if (ci > 0) {
          const k = part.slice(0, ci).trim();
          const v = part.slice(ci + 1).trim();
          if (k === "Supports") supPrefix = true;
          kvPairs.push([k, v]);
        } else if (supPrefix) {
          kvPairs.push(["Support Mode", part]);
        } else {
          kvPairs.push(["Note", part]);
        }
      }
    }

    const filHtml = filaments.length ? `
      <div class="sl-fil-list">
        ${filaments.map((f) => `
          <div class="sl-fil">
            <span class="sl-fil-dot" style="background:${escHtml(f.hex)};"></span>
            <div style="min-width:0;flex:1;">
              <div style="font-size:var(--bh-fs-sm,12px);font-weight:600;color:var(--primary-text-color, #EEF2F6);white-space:normal;overflow-wrap:anywhere;">${escHtml(f.desc)}</div>
              <div style="font-size:var(--bh-fs-xs,11px);color:var(--secondary-text-color, #8B939F);">${escHtml(f.label)}${f.rest.length ? ` · ${escHtml(f.rest.join(" · "))}` : ""}</div>
            </div>
          </div>
        `).join("")}
      </div>
    ` : "";

    const kvHtml = kvPairs.length ? `
      <div class="sl-grid">
        ${kvPairs.map(([k, v]) => `<div class="sl-kv"><div class="sl-k">${escHtml(k)}</div><div class="sl-v">${escHtml(v)}</div></div>`).join("")}
      </div>
    ` : "";

    return `
      <div class="sl-sec">
        <div class="sl-sec-hdr"><span>${escHtml(title)}</span></div>
        ${filHtml}
        ${kvHtml}
      </div>
    `;
  }).join("");

  return `
    <div class="sl-wrap">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
        <span style="font-size:var(--bh-fs-xs,11px);text-transform:uppercase;letter-spacing:0.04em;color:var(--secondary-text-color, #8B939F);font-weight:700;">Sliced Parameters & Overrides</span>
        <button class="m-subtab" id="btn-copy-slicer">Copy Raw</button>
      </div>
      ${sectionHtml}
    </div>
  `;
}


export function formatBedType(raw) {
  const s = String(raw || "").trim();
  if (!s || ["unknown", "unavailable", "none", "—"].includes(s.toLowerCase())) return "";
  const map = {
    textured_plate: "Textured PEI Plate",
    textured_pei_plate: "Textured PEI Plate",
    smooth_plate: "Smooth PEI Plate",
    smooth_pei_plate: "Smooth PEI Plate",
    high_temp_plate: "Smooth PEI / High Temp",
    cool_plate: "Cool Plate",
    supertack_plate: "Cool Plate SuperTack",
    engineering_plate: "Engineering Plate",
    pei_plate: "PEI Plate",
  };
  const key = s.toLowerCase().replace(/\s+/g, "_");
  if (map[key]) return map[key];
  return s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function getLiveBedType(hass, prefix) {
  const st = (suf) => hass?.states?.[`sensor.${prefix}_${suf}`]?.state;
  for (const suf of ["active_bed_type", "print_bed_type", "bed_type"]) {
    const v = String(st(suf) || "").trim();
    if (v && !["unknown", "unavailable", "none"].includes(v.toLowerCase())) return v;
  }
  return "";
}

function fmtNozSensor(sizeRaw, typeRaw) {
  const sz = String(sizeRaw || "").trim();
  if (!sz || ["unknown", "unavailable", "none"].includes(sz.toLowerCase())) return "";
  const ty = String(typeRaw || "").trim();
  const cleanTy = ty && !["unknown", "unavailable", "none"].includes(ty.toLowerCase())
    ? ty.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
    : "";
  return `${sz.endsWith("mm") ? sz : `${sz}mm`}${cleanTy ? ` ${cleanTy}` : ""}`;
}

export function extractLivePrint(hass, prefix) {
  if (!hass || !hass.states) return null;
  const st = (suf) => hass.states[`sensor.${prefix}_${suf}`];
  const pStatus = (st("print_status")?.state || "").toLowerCase();
  const pType = (st("print_type")?.state || "").toLowerCase();
  const gFile = st("gcode_filename")?.state || "";
  if (!["running", "pause", "paused", "prepare", "slicing", "init"].includes(pStatus)) return null;
  const isSysCalib = gFile.startsWith("/usr/etc/print/") || (pType === "system" && gFile.includes("calibrate"));
  const task = st("task_name")?.state || (isSysCalib ? "System Calibration" : "Active Print");
  const prog = parseFloat(st("print_progress")?.state || "0") || 0;
  const curL = parseInt(st("current_layer")?.state || "0", 10) || 0;
  const totL = parseInt(st("total_layer_count")?.state || "0", 10) || 0;
  const stageRaw = st("current_stage")?.state || pStatus;
  const stage = stageRaw.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const remRaw = parseFloat(st("remaining_time")?.state || "0") || 0;
  const remUnit = st("remaining_time")?.attributes?.unit_of_measurement || "h";
  const remMs = (remUnit === "min" || remUnit === "m" ? remRaw * 60 : remRaw * 3600) * 1000;
  const startRaw = st("start_time")?.state;
  let startMs = startRaw && !["unknown", "unavailable"].includes(startRaw) ? Date.parse(startRaw) : NaN;
  const now = Date.now();
  if (!Number.isFinite(startMs) || startMs > now || now - startMs > 7 * 86400 * 1000) {
    startMs = prog > 2 && remMs > 0 ? now - (remMs * (prog / Math.max(1, 100 - prog))) : now - 15 * 60000;
  }
  const etaMs = remMs > 0 ? now + remMs : now + 10 * 60000;
  const weightG = isSysCalib ? 0 : parseFloat(st("print_weight")?.state || "0") || 0;
  const actNoz = (st("active_nozzle")?.state || "left").toUpperCase();
  const trayObj = st("active_tray");
  const trayColor = normHex(trayObj?.attributes?.color) || "#00C84D";
  const trayName = trayObj?.attributes?.name || trayObj?.state || "";
  const bedRaw = getLiveBedType(hass, prefix);
  const bedLabel = formatBedType(bedRaw);
  const leftNozSensor = fmtNozSensor(st("left_nozzle_size")?.state, st("left_nozzle_type")?.state);
  const rightNozSensor = fmtNozSensor(st("right_nozzle_size")?.state, st("right_nozzle_type")?.state);

  // Collect all filament colors & tray keys used in the active print (for multicolor live swimlane + modal enrichment)
  const liveColors = [];
  const liveFilNames = [];
  const liveTrays = [];
  const pwAttrs = st("print_weight")?.attributes || {};
  const trayMap = [
    ["tray 1", "ams_1_tray_1", "tray_1", "left"],
    ["tray 2", "ams_1_tray_2", "tray_2", "left"],
    ["tray 3", "ams_1_tray_3", "tray_3", "left"],
    ["tray 4", "ams_1_tray_4", "tray_4", "left"],
    ["external spool 2", "externalspool2_external_spool", "external_2", "right"],
    ["external 2", "externalspool2_external_spool", "external_2", "right"],
    ["externalspool2", "externalspool2_external_spool", "external_2", "right"],
    ["external spool", "externalspool_external_spool", "external_1", "left"],
  ];
  const seenSlots = new Set();
  for (const [k, v] of Object.entries(pwAttrs)) {
    const g = parseFloat(v);
    if (!Number.isFinite(g) || g <= 0) continue;
    const kl = String(k || "").toLowerCase();
    for (const [needle, suf, slotKey, extruder] of trayMap) {
      if (kl.includes(needle) && !seenSlots.has(suf)) {
        seenSlots.add(suf);
        const tEnt = st(suf);
        const cHex = normHex(tEnt?.attributes?.color);
        if (cHex) liveColors.push(cHex);
        const nm = tEnt?.attributes?.name || tEnt?.state || "";
        const validNm = nm && !["none", "empty", "unknown", "unavailable"].includes(String(nm).toLowerCase()) ? nm : "";
        if (validNm) liveFilNames.push(validNm);
        liveTrays.push({ slot_key: slotKey, extruder, grams: g, color: cHex || "", name: validNm });
        break;
      }
    }
  }
  if (!liveTrays.length) {
    const amsMap = st("task_name")?.attributes?.ams_mapping;
    if (Array.isArray(amsMap)) {
      for (const m of amsMap) {
        if (m && typeof m === "object") {
          const amsIdx = parseInt(m.ams, 10);
          const tIdx = parseInt(m.tray, 10);
          if (Number.isFinite(amsIdx) && amsIdx >= 0 && amsIdx < 16 && Number.isFinite(tIdx) && tIdx >= 0 && tIdx < 4) {
            const slotKey = `tray_${tIdx + 1}`;
            const suf = `ams_1_${slotKey}`;
            if (!seenSlots.has(suf)) {
              seenSlots.add(suf);
              const tEnt = st(suf);
              const cHex = normHex(tEnt?.attributes?.color);
              const nm = tEnt?.attributes?.name || tEnt?.state || "";
              const validNm = nm && !["none", "empty", "unknown", "unavailable"].includes(String(nm).toLowerCase()) ? nm : "";
              if (cHex) liveColors.push(cHex);
              if (validNm) liveFilNames.push(validNm);
              liveTrays.push({ slot_key: slotKey, extruder: "left", grams: 0, color: cHex || "", name: validNm });
            }
          }
        }
      }
    }
  }
  if (!liveTrays.length && trayObj?.attributes) {
    const amsIdx = parseInt(trayObj.attributes.ams_index, 10);
    const tIdx = parseInt(trayObj.attributes.tray_index, 10);
    if (actNoz === "RIGHT") {
      liveTrays.push({ slot_key: "external_2", extruder: "right", grams: weightG, color: trayColor, name: trayName });
    } else if (Number.isFinite(amsIdx) && amsIdx >= 0 && amsIdx < 16 && Number.isFinite(tIdx) && tIdx >= 0 && tIdx < 4) {
      liveTrays.push({ slot_key: `tray_${tIdx + 1}`, extruder: "left", grams: weightG, color: trayColor, name: trayName });
    } else if (amsIdx === 255) {
      liveTrays.push({ slot_key: "external_1", extruder: "left", grams: weightG, color: trayColor, name: trayName });
    }
  }
  if (!liveColors.length) liveColors.push(trayColor);
  const liveFilamentLabel = liveFilNames.length > 1
    ? liveFilNames.join(", ")
    : (trayName && trayName !== "none" ? trayName : (liveFilNames[0] || ""));

  return {
    id: "LIVE",
    isLive: true,
    isPaused: pStatus.startsWith("pause"),
    isSysCalib,
    name: task,
    status: pStatus.startsWith("pause") ? "Paused" : "Printing",
    stage,
    progress: Math.min(100, Math.max(0, Math.round(prog))),
    curLayer: curL,
    totLayer: totL,
    start_ms: startMs,
    end_ms: now,
    eta_ms: etaMs,
    rem_ms: remMs,
    duration: fmtDurMs(now - startMs),
    weight_g: weightG,
    activeNozzle: actNoz,
    bed_raw: bedRaw,
    bed: bedLabel || "—",
    left_nozzle: leftNozSensor,
    right_nozzle: rightNozSensor,
    left_g: liveTrays.filter((t) => t.extruder === "left").reduce((a, t) => a + (Number(t.grams) || 0), 0) || (actNoz !== "RIGHT" ? weightG : 0),
    right_g: liveTrays.filter((t) => t.extruder === "right").reduce((a, t) => a + (Number(t.grams) || 0), 0) || (actNoz === "RIGHT" ? weightG : 0),
    liveTrays,
    trayColor,
    filament: liveFilamentLabel,
    color: liveColors[0] || trayColor,
    colors: liveColors,
    gcode_file: gFile,
    print_type: pType,
    origin_label: fmtOriginLabel(pType),
  };
}

export function binaryValueAtPoints(seriesArr) {
  const intervals = [];
  let openTs = null;
  for (const pt of seriesArr) {
    const on = pt.s === "on" || pt.v === 1;
    if (on && openTs === null) openTs = pt.ts;
    else if (!on && openTs !== null) {
      if (pt.ts > openTs) intervals.push([openTs, pt.ts]);
      openTs = null;
    }
  }
  if (openTs !== null) intervals.push([openTs, Date.now()]);
  return intervals;
}

export function sampleAt(pts, ts) {
  if (!pts || !pts.length) return null;
  let lo = 0, hi = pts.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].ts <= ts) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  if (ans === -1) return pts[0].ts - ts < 600000 ? pts[0] : null;
  return pts[ans];
}

/* =========================================================================
 * SHARED TELEMETRY SERIES & HISTORY HELPERS
 * ========================================================================= */
export function getTelemetrySeriesDefs(prefix) {
  const p = prefix || PREFIX_DEFAULT;
  return {
    thermals: [
      { id: `sensor.${p}_left_nozzle_temperature`, targetId: `sensor.${p}_left_nozzle_target_temperature`, name: "Left Nozzle", color: "#FF6B35", unit: TEMP_UNIT },
      { id: `sensor.${p}_right_nozzle_temperature`, targetId: `sensor.${p}_right_nozzle_target_temperature`, name: "Right Nozzle", color: "#38BDF8", unit: TEMP_UNIT },
      { id: `sensor.${p}_bed_temperature`, targetId: `sensor.${p}_bed_target_temperature`, name: "Build Plate", color: "#F59E0B", unit: TEMP_UNIT },
      { id: `sensor.${p}_chamber_temperature`, targetId: `sensor.${p}_chamber_target_temperature`, name: "Chamber", color: "#00C84D", unit: TEMP_UNIT },
    ],
    ams: [
      { id: `sensor.${p}_ams_1_humidity`, name: "AMS Humidity", color: "#22D3EE", unit: "%", axis: "left" },
      { id: `sensor.${p}_ams_1_temperature`, name: "AMS Temp", color: "#FBBF24", unit: TEMP_UNIT, axis: "right" },
    ],
    fans: [
      { id: `sensor.${p}_part_fan_speed`, name: "Part Fan", color: "#38BDF8", unit: "%" },
      { id: `sensor.${p}_left_aux_fan_speed`, name: "Left Aux", color: "#A78BFA", unit: "%" },
      { id: `sensor.${p}_right_aux_fan_speed`, name: "Right Aux", color: "#C084FC", unit: "%" },
      { id: `sensor.${p}_exhaust_fan_speed`, name: "Exhaust", color: "#34D399", unit: "%" },
      { id: `sensor.${p}_heatbreak_fan_speed`, name: "Heatbreak", color: "#94A3B8", unit: "%" },
    ],
  };
}


export function getEnderTelemetrySeriesDefs(enderPrefix = "ender_s1_plus", hass = null) {
  const e = enderPrefix || "ender_s1_plus";
    const nozU = hass?.states?.[`sensor.${e}_extruder_temperature`]?.attributes?.unit_of_measurement || TEMP_UNIT;
    const bedU = hass?.states?.[`sensor.${e}_bed_temperature`]?.attributes?.unit_of_measurement || TEMP_UNIT;
  return {
    thermals: [
      { id: `sensor.${e}_extruder_temperature`, targetId: `number.${e}_extruder_target`, name: "S1+ Nozzle", color: "#60A5FA", unit: nozU },
      { id: `sensor.${e}_bed_temperature`, targetId: `number.${e}_bed_target`, name: "S1+ Bed", color: "#34D399", unit: bedU },
    ],
    ams: [
      { id: `sensor.${e}_mcu_load`, name: "S1+ MCU Load", color: "#A78BFA", unit: "%", axis: "left" },
      { id: `sensor.${e}_memory_used`, name: "S1+ RAM Used", color: "#FBBF24", unit: "%", axis: "right" },
    ],
    fans: [
      { id: `sensor.${e}_fan_speed`, name: "S1+ Part Fan", color: "#38BDF8", unit: "%" },
      { id: `sensor.${e}_hotend_fan`, name: "S1+ Hotend Fan", color: "#94A3B8", unit: "%" },
    ],
  };
}

export function getCombinedTelemetrySeriesDefs(prefix, enderPrefix = "ender_s1_plus") {
  const x = getTelemetrySeriesDefs(prefix);
  const e = getEnderTelemetrySeriesDefs(enderPrefix);
  return {
    thermals: [...x.thermals, ...e.thermals],
    // Keep left axis pure °F (X2D AMS Temp) and right axis pure % (AMS Humidity + S1+ MCU/RAM)
    ams: [...x.ams, ...e.ams.map((s) => ({ ...s, axis: "right" }))],
    fans: [...x.fans, ...e.fans],
  };
}

export function computeTelemetryBounds(defs, seriesData, hiddenSet, startMs, endMs, fMin, fMax, includeTargets = false) {
  let mn = Infinity, mx = -Infinity;
  for (const s of defs) {
    if (hiddenSet && hiddenSet.has(s.id)) continue;
    for (const pt of (seriesData[s.id] || [])) {
      if (pt.ts < startMs - 3600000 || pt.ts > endMs + 3600000) continue;
      const lo = pt.min !== undefined ? pt.min : pt.v;
      const hi = pt.max !== undefined ? pt.max : pt.v;
      if (lo < mn) mn = lo;
      if (hi > mx) mx = hi;
    }
    if (includeTargets && s.targetId) {
      for (const pt of (seriesData[s.targetId] || [])) {
        if (pt.v > 40 && pt.v > mx) mx = pt.v;
      }
    }
  }
  if (!Number.isFinite(mn) || !Number.isFinite(mx)) { mn = fMin ?? 0; mx = fMax ?? 100; }
  if (fMin !== undefined) mn = Math.min(mn, fMin);
  if (fMax !== undefined) mx = Math.max(mx, fMax);
  const pad = Math.max(4, (mx - mn) * 0.08);
  mn = fMin !== undefined && mn >= fMin ? Math.max(0, Math.floor((mn - pad * 0.4) / 10) * 10) : mn - pad * 0.4;
  mx = Math.ceil((mx + pad) / 10) * 10;
  if (mx <= mn) mx = mn + 20;
  return [mn, mx];
}
/* =========================================================================
 * SHARED TOUCH CHART SCRUBBING (horizontal intent lock, pan-y safe, auto-hide)
 * ========================================================================= */
export function attachChartTouchScrub(svg, { onMove, onEnd }) {
  if (!svg) return;
  svg.style.touchAction = "pan-y";
  let startX = 0, startY = 0, locked = null, active = false;

  svg.addEventListener("touchstart", (ev) => {
    const t = ev.touches?.[0];
    if (!t) return;
    startX = t.clientX;
    startY = t.clientY;
    locked = null;
    active = true;
    onMove(t.clientX, { isTouch: true });
  }, { passive: true });

  svg.addEventListener("touchmove", (ev) => {
    if (!active) return;
    const t = ev.touches?.[0];
    if (!t) return;
    const dx = Math.abs(t.clientX - startX);
    const dy = Math.abs(t.clientY - startY);
    if (locked === null && (dx > 4 || dy > 4)) {
      locked = dx >= dy * 0.85 ? "h" : "v";
    }
    if (locked === "v") {
      active = false;
      onEnd();
      return;
    }
    if (locked === "h") {
      ev.preventDefault();
      ev.stopPropagation();
    }
    onMove(t.clientX, { isTouch: true });
  }, { passive: false });

  const finish = () => {
    if (!active && locked === null) return;
    active = false;
    locked = null;
    onEnd();
  };
  svg.addEventListener("touchend", finish, { passive: true });
  svg.addEventListener("touchcancel", finish, { passive: true });
}

/* =========================================================================
 * SHARED INDUSTRIAL TOAST & UNDO NOTIFICATIONS (Roadmap 6.2 & 6.3)
 * ========================================================================= */
export function showToast(message, opts = {}) {
  const normOpts = typeof opts === "string" ? { type: opts === "ok" ? "success" : opts } : (opts || {});
  const { type = "info", duration, undoLabel = "Undo", onUndo = null } = normOpts;
  const ttl = duration ?? (onUndo ? 5500 : 3200);
  let host = document.getElementById("bambu-hub-toast-host");
  if (!host) {
    host = document.createElement("div");
    host.id = "bambu-hub-toast-host";
    Object.assign(host.style, {
      position: "fixed",
      bottom: "max(14px, env(safe-area-inset-bottom))",
      right: "14px",
      left: "14px",
      zIndex: "999999",
      display: "flex",
      flexDirection: "column",
      alignItems: "flex-end",
      gap: "8px",
      pointerEvents: "none",
      fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif",
    });
    document.body.appendChild(host);
  }
  while (host.children.length >= 3) host.firstElementChild?.remove();

  const isLight = document.documentElement.classList.contains("light-theme") ||
    (window.getComputedStyle(document.body).backgroundColor || "").startsWith("rgb(2");
  const accentMap = {
    success: "#00AE42",
    warn: "#F59E0B",
    err: "#E05252",
    error: "#E05252",
    info: "#3B82F6",
  };
  const accent = accentMap[type] || accentMap.info;

  const el = document.createElement("div");
  Object.assign(el.style, {
    pointerEvents: "auto",
    display: "flex",
    alignItems: "center",
    gap: "10px",
    maxWidth: "min(420px, calc(100vw - 28px))",
    padding: "9px 12px",
    borderRadius: "4px",
    border: isLight ? "1px solid rgba(15,23,42,0.18)" : "1px solid rgba(255,255,255,0.16)",
    borderLeft: `3px solid ${accent}`,
    background: isLight ? "rgba(255,255,255,0.98)" : "rgba(18,21,26,0.97)",
    color: isLight ? "#0F172A" : "#EEF2F6",
    boxShadow: isLight ? "0 8px 24px rgba(15,23,42,0.16)" : "0 8px 24px rgba(0,0,0,0.55)",
    fontSize: "12.5px",
    fontWeight: "500",
    lineHeight: "1.35",
    opacity: "0",
    transform: "translateY(8px)",
    transition: "opacity 0.16s ease, transform 0.16s ease",
  });

  const msgSpan = document.createElement("span");
  msgSpan.style.flex = "1";
  msgSpan.textContent = String(message || "");
  el.appendChild(msgSpan);

  let dismissed = false;
  let timer = null;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    if (timer) clearTimeout(timer);
    el.style.opacity = "0";
    el.style.transform = "translateY(6px)";
    setTimeout(() => el.remove(), 170);
  };

  if (typeof onUndo === "function") {
    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.textContent = undoLabel;
    Object.assign(undoBtn.style, {
      appearance: "none",
      background: "rgba(0, 174, 66, 0.16)",
      border: "1px solid rgba(0, 174, 66, 0.45)",
      color: isLight ? "#065F26" : "#36E875",
      borderRadius: "3px",
      padding: "4px 10px",
      fontSize: "12px",
      fontWeight: "700",
      cursor: "pointer",
      whiteSpace: "nowrap",
      fontFamily: "inherit",
    });
    undoBtn.addEventListener("click", () => {
      dismiss();
      try { onUndo(); } catch (e) { console.warn("[bambu-hub] undo failed:", e); }
    });
    el.appendChild(undoBtn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Dismiss");
  closeBtn.textContent = "✕";
  Object.assign(closeBtn.style, {
    appearance: "none",
    background: "transparent",
    border: "none",
    color: isLight ? "#64748B" : "#9AA3B0",
    fontSize: "12px",
    cursor: "pointer",
    padding: "2px 4px",
    lineHeight: "1",
  });
  closeBtn.addEventListener("click", dismiss);
  el.appendChild(closeBtn);

  host.appendChild(el);
  requestAnimationFrame(() => {
    el.style.opacity = "1";
    el.style.transform = "translateY(0)";
  });
  if (ttl > 0) timer = setTimeout(dismiss, ttl);
  return { dismiss };
}

export const KNOWN_MATERIALS = ["PETG-CF", "PLA-CF", "PA-CF", "PETG", "PLA", "ABS", "ASA", "TPU", "PA", "PC"];

const _MATERIAL_PATTERNS = [
  ["PETG-CF", /(?<![A-Z0-9])PETG[-_\s]?CF(?![A-Z0-9])/],
  ["PLA-CF", /(?<![A-Z0-9])PLA[-_\s]?CF(?![A-Z0-9])/],
  ["PA-CF", /(?<![A-Z0-9])PA[-_\s]?CF(?![A-Z0-9])/],
  ["PETG", /(?<![A-Z0-9])PETG(?![A-Z0-9])/],
  ["PLA", /(?<![A-Z0-9])PLA(?![A-Z0-9])/],
  ["ABS", /(?<![A-Z0-9])ABS(?![A-Z0-9])/],
  ["ASA", /(?<![A-Z0-9])ASA(?![A-Z0-9])/],
  ["TPU", /(?<![A-Z0-9])TPU(?![A-Z0-9])/],
  ["PA", /(?<![A-Z0-9])PA(?:HT|\d+)?(?![A-Z0-9])/],
  ["PC", /(?<![A-Z0-9])PC(?![A-Z0-9])/],
];

export function detectMaterial(filStr) {
  const u = String(filStr || "").toUpperCase();
  for (const [m, rx] of _MATERIAL_PATTERNS) {
    if (rx.test(u)) return m;
  }
  return "Other";
}
