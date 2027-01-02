/* =========================================================================
 * hardware-icons.js — Crisp miniature SVG icons for Build Plates & Nozzles
 * ========================================================================= */

export const PLATE_STYLE_PRESETS = [
  { value: "biqu_glacier", label: "BIQU CryoGrip Pro Glacier", color: "#4A90B8" },
  { value: "biqu_frostbite", label: "BIQU CryoGrip Frostbite", color: "#2563EB" },
  { value: "bambu_textured_pei", label: "Bambu Textured PEI (Gold)", color: "#C9953B" },
  { value: "bambu_smooth_pei", label: "Bambu Smooth PEI (Graphite)", color: "#4B5563" },
  { value: "bambu_cool_plate", label: "Cool Plate / SuperTack", color: "#64748B" },
  { value: "bambu_engineering", label: "Engineering / Carbon Plate", color: "#334155" },
  { value: "ender_pei", label: "Ender Spring Steel PEI", color: "#B8842E" },
  { value: "custom_plate", label: "Custom Build Plate", color: "#64748B" },
];

export const NOZZLE_STYLE_PRESETS = [
  { value: "nozzle_hardened", label: "Hardened Steel", color: "#64748B" },
  { value: "nozzle_stainless", label: "Stainless Steel", color: "#CBD5E1" },
  { value: "nozzle_brass", label: "Brass", color: "#D97706" },
  { value: "nozzle_highflow", label: "High-Flow / Copper", color: "#EA580C" },
  { value: "custom_nozzle", label: "Custom Nozzle", color: "#94A3B8" },
];

export function inferPlateStyle(name, printerId = "x2d", explicitStyle = "") {
  const ex = String(explicitStyle || "").trim().toLowerCase();
  if (ex) return ex;
  const s = String(name || "").toLowerCase();
  if (s.includes("glacier")) return "biqu_glacier";
  if (s.includes("frostbite") || s.includes("cryogrip")) return "biqu_frostbite";
  if (s.includes("supertack") || s.includes("cool")) return "bambu_cool_plate";
  if (s.includes("smooth") || s.includes("high temp")) return "bambu_smooth_pei";
  if (s.includes("engineering") || s.includes("carbon")) return "bambu_engineering";
  if (String(printerId || "").includes("ender") || s === "pei") return "ender_pei";
  if (s.includes("textured") || s.includes("pei")) return "bambu_textured_pei";
  return "custom_plate";
}

export function inferNozzleStyle(name, printerId = "x2d", explicitStyle = "") {
  const ex = String(explicitStyle || "").trim().toLowerCase();
  if (ex) return ex;
  const s = String(name || "").toLowerCase();
  if (s.includes("brass")) return "nozzle_brass";
  if (s.includes("stainless") || s.includes("fah059")) return "nozzle_stainless";
  if (s.includes("high flow") || s.includes("highflow") || s.includes("cht") || s.includes("copper")) return "nozzle_highflow";
  if (s.includes("hardened")) return "nozzle_hardened";
  return String(printerId || "").includes("ender") ? "nozzle_brass" : "nozzle_hardened";
}

function _safeHex(val, fallback) {
  const s = String(val || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s : fallback;
}

/**
 * Render a crisp miniature build plate SVG (16..28px) with distinct surface finish
 * and silhouette (Bambu notched plate vs Ender spring steel).
 */
export function buildPlateIconSvg(style, opts = {}) {
  const size = Math.max(14, Math.min(36, Number(opts.size || 18)));
  const st = inferPlateStyle(opts.name || "", opts.printerId || "x2d", style);
  const accent = _safeHex(opts.accentColor, "");

  // Silhouette: Bambu plates have top-center alignment notch + bottom-center pull tab;
  // Ender plates are a clean square with a wider bottom grab lip.
  const isEnder = st === "ender_pei";
  const platePath = isEnder
    ? "M2.5 3.5 H21.5 V19.5 H15.5 L14.5 21.5 H9.5 L8.5 19.5 H2.5 Z"
    : "M2.5 4 H9.2 L10 5.3 H14 L14.8 4 H21.5 V19 H15 L14.2 21.2 H9.8 L9 19 H2.5 Z";

  let fill = accent || "#475569";
  let stroke = "#94A3B8";
  let detail = "";
  let tabFill = "#CBD5E1";

  if (st === "biqu_glacier") {
    fill = accent || "#3B7FA8";
    stroke = "#7DD3FC";
    tabFill = "#E0F2FE";
    // Crisp glacier micro-texture + icy sheen lines + BIQU corner accent
    detail = `
      <rect x="4" y="6.2" width="16" height="11.2" rx="0.8" fill="#52A3CE" fill-opacity="0.32"/>
      <path d="M5 15.5 L11.5 7 M9.5 16.5 L16 7.5 M14.5 16.5 L19 10.5" stroke="#BAE6FD" stroke-width="0.9" stroke-opacity="0.55" stroke-linecap="square"/>
      <circle cx="6.2" cy="8.5" r="0.65" fill="#E0F2FE" fill-opacity="0.7"/>
      <circle cx="17.8" cy="14.8" r="0.65" fill="#E0F2FE" fill-opacity="0.7"/>
      <rect x="10.2" y="18.8" width="3.6" height="1.4" fill="${tabFill}"/>
    `;
  } else if (st === "biqu_frostbite") {
    fill = accent || "#1D4ED8";
    stroke = "#60A5FA";
    tabFill = "#DBEAFE";
    detail = `
      <path d="M5 8 H19 M5 12 H19 M5 16 H19" stroke="#93C5FD" stroke-width="0.7" stroke-opacity="0.45" stroke-dasharray="1.5 1.5"/>
      <rect x="10.2" y="18.8" width="3.6" height="1.4" fill="${tabFill}"/>
    `;
  } else if (st === "bambu_textured_pei") {
    fill = accent || "#B4812E";
    stroke = "#F3C669";
    tabFill = "#FDE68A";
    // Stippled gold PEI grain
    detail = `
      <rect x="4" y="6.2" width="16" height="11.2" rx="0.6" fill="#7C5318" fill-opacity="0.35"/>
      <circle cx="6.5" cy="8.5" r="0.65" fill="#FDE68A" fill-opacity="0.8"/>
      <circle cx="10.5" cy="9.2" r="0.6" fill="#FDE68A" fill-opacity="0.7"/>
      <circle cx="14.5" cy="8.3" r="0.65" fill="#FDE68A" fill-opacity="0.8"/>
      <circle cx="17.8" cy="9.6" r="0.6" fill="#FDE68A" fill-opacity="0.65"/>
      <circle cx="8" cy="12.5" r="0.65" fill="#FDE68A" fill-opacity="0.75"/>
      <circle cx="12.2" cy="12.8" r="0.6" fill="#FDE68A" fill-opacity="0.8"/>
      <circle cx="16.2" cy="12.2" r="0.65" fill="#FDE68A" fill-opacity="0.75"/>
      <circle cx="6.8" cy="15.6" r="0.6" fill="#FDE68A" fill-opacity="0.7"/>
      <circle cx="11.2" cy="15.8" r="0.65" fill="#FDE68A" fill-opacity="0.75"/>
      <circle cx="15.6" cy="15.5" r="0.6" fill="#FDE68A" fill-opacity="0.8"/>
      <rect x="10.2" y="18.8" width="3.6" height="1.4" fill="${tabFill}"/>
    `;
  } else if (st === "bambu_smooth_pei") {
    fill = accent || "#374151";
    stroke = "#9CA3AF";
    tabFill = "#D1D5DB";
    detail = `
      <path d="M5 10 H19 M5 14 H19 M9.5 6.5 V17.5 M14.5 6.5 V17.5" stroke="#D1D5DB" stroke-width="0.6" stroke-opacity="0.32"/>
      <rect x="10.2" y="18.8" width="3.6" height="1.4" fill="${tabFill}"/>
    `;
  } else if (st === "bambu_cool_plate") {
    fill = accent || "#475569";
    stroke = "#94A3B8";
    tabFill = "#38BDF8";
    detail = `
      <rect x="4" y="6.2" width="16" height="1.6" fill="#38BDF8" fill-opacity="0.7"/>
      <path d="M6 12 H18 M6 15 H15" stroke="#CBD5E1" stroke-width="0.8" stroke-opacity="0.4"/>
      <rect x="10.2" y="18.8" width="3.6" height="1.4" fill="${tabFill}"/>
    `;
  } else if (st === "bambu_engineering") {
    fill = accent || "#1F2937";
    stroke = "#6B7280";
    tabFill = "#9CA3AF";
    detail = `
      <path d="M5 16.5 L15 6.5 M9 17.5 L19 7.5 M5 11.5 L10 6.5 M14 17.5 L19 12.5" stroke="#9CA3AF" stroke-width="0.7" stroke-opacity="0.38"/>
      <rect x="10.2" y="18.8" width="3.6" height="1.4" fill="${tabFill}"/>
    `;
  } else if (st === "ender_pei") {
    fill = accent || "#A17126";
    stroke = "#E5B45B";
    tabFill = "#FCD34D";
    detail = `
      <rect x="4.5" y="5.5" width="15" height="12" rx="0.5" fill="#785016" fill-opacity="0.32"/>
      <circle cx="7.5" cy="8.5" r="0.6" fill="#FDE68A" fill-opacity="0.75"/>
      <circle cx="12" cy="8.5" r="0.6" fill="#FDE68A" fill-opacity="0.75"/>
      <circle cx="16.5" cy="8.5" r="0.6" fill="#FDE68A" fill-opacity="0.75"/>
      <circle cx="9.5" cy="12" r="0.6" fill="#FDE68A" fill-opacity="0.7"/>
      <circle cx="14.5" cy="12" r="0.6" fill="#FDE68A" fill-opacity="0.7"/>
      <circle cx="7.5" cy="15.2" r="0.6" fill="#FDE68A" fill-opacity="0.75"/>
      <circle cx="12" cy="15.2" r="0.6" fill="#FDE68A" fill-opacity="0.75"/>
      <circle cx="16.5" cy="15.2" r="0.6" fill="#FDE68A" fill-opacity="0.75"/>
      <rect x="9.8" y="19.3" width="4.4" height="1.3" fill="${tabFill}"/>
    `;
  } else {
    detail = `
      <path d="M5.5 11.5 H18.5" stroke="#E2E8F0" stroke-width="0.75" stroke-opacity="0.35"/>
      <rect x="10.2" y="18.8" width="3.6" height="1.4" fill="${tabFill}"/>
    `;
  }

  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
    <path d="${platePath}" fill="${fill}" stroke="${stroke}" stroke-width="1.35" stroke-linejoin="miter"/>
    ${detail}
  </svg>`;
}

/**
 * Render a crisp miniature nozzle SVG (14..24px).
 */
export function nozzleIconSvg(style, opts = {}) {
  const size = Math.max(14, Math.min(32, Number(opts.size || 16)));
  const st = inferNozzleStyle(opts.name || "", opts.printerId || "x2d", style);
  const accent = _safeHex(opts.accentColor, "");
  let body = accent || "#64748B";
  let tip = "#94A3B8";
  if (st === "nozzle_brass") {
    body = accent || "#B45309";
    tip = "#FBBF24";
  } else if (st === "nozzle_stainless") {
    body = accent || "#94A3B8";
    tip = "#E2E8F0";
  } else if (st === "nozzle_highflow") {
    body = accent || "#C2410C";
    tip = "#FB923C";
  } else if (st === "nozzle_hardened") {
    body = accent || "#334155";
    tip = "#94A3B8";
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
    <rect x="7" y="3" width="10" height="4" rx="0.8" fill="${body}" stroke="${tip}" stroke-width="1.2"/>
    <rect x="5.5" y="7" width="13" height="6" rx="0.8" fill="${body}" stroke="${tip}" stroke-width="1.2"/>
    <path d="M7.5 13 H16.5 L13.2 20.5 H10.8 Z" fill="${tip}" stroke="${body}" stroke-width="1.1" stroke-linejoin="miter"/>
  </svg>`;
}

/**
 * Format a rich, multi-line Spool-Shelf-style tooltip string for a hardware item
 * (suitable for `data-tip="..."` with `installDataTips`).
 */
export function formatHardwareTooltip(item) {
  if (!item) return "";
  const lines = [item.name || "Hardware"];
  const meta = [item.brand, item.spec].filter(Boolean).join(" · ");
  if (meta) lines.push(meta);
  if (item.kind === "plate" && item.slicer_bed_type) {
    lines.push(`Slicer Profile: ${item.slicer_bed_type}`);
  }
  const st = item.stats || {};
  const prints = Number(st.prints || 0);
  if (prints > 0) {
    const sr = st.success_rate != null ? ` · ${st.success_rate}% ok` : "";
    const gBit = item.kind === "nozzle" && Number(st.grams || 0) > 0 ? ` · ${Math.round(Number(st.grams))}g` : "";
    lines.push(`Usage: ${prints} print${prints === 1 ? "" : "s"} · ${Number(st.hours || 0).toFixed(1)}h${gBit}${sr}`);
    if (st.last_print_id != null || st.last_print_name) {
      const idBit = st.last_print_id != null ? `#${st.last_print_id} · ` : "";
      const stBit = st.last_print_status ? ` (${st.last_print_status})` : "";
      let dtBit = "";
      if (st.last_used) {
        const ms = Date.parse(st.last_used);
        if (Number.isFinite(ms)) {
          const d = new Date(ms);
          dtBit = ` · ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
        }
      }
      lines.push(`Last Print: ${idBit}${st.last_print_name || "Untitled"}${stBit}${dtBit}`);
    }
  } else {
    lines.push("Usage: Unused (0 prints)");
  }
  if (item.notes) lines.push(`Note: ${item.notes}`);
  return lines.join("\n");
}

/**
 * Check whether the target printer is actively printing/preparing/paused so hardware swaps
 * (build plates & nozzles) are blocked until the print ends.
 */
import { SITE } from "./site-config.js";
const DEFAULT_BAMBU_PREFIX = SITE.bambuPrefix || "x2d_00m00a000000000";

export function isPrinterActiveForHardware(hass, printerId, prefix = DEFAULT_BAMBU_PREFIX) {
  const states = hass?.states || {};
  if (String(printerId || "").includes("ender")) {
    const raw = String(states["sensor.ender_s1_plus_current_print_state"]?.state || "").trim().toLowerCase();
    const active = raw === "printing" || raw === "paused";
    return { active, status: raw, label: "Ender S1+" };
  }
  const raw = String(states[`sensor.${prefix}_print_status`]?.state || "").trim().toLowerCase();
  const active = ["running", "prepare", "slicing", "init", "pause", "paused"].includes(raw);
  return { active, status: raw, label: "X2D" };
}

function _bedCategories(text) {
  const s = String(text || "").trim().toLowerCase().replace(/_/g, " ");
  if (!s || s === "unknown" || s === "unavailable" || s === "—") return [];
  const cats = new Set();
  if (s.includes("textured")) cats.add("textured");
  if (s.includes("smooth") || s.includes("high temp") || s.includes("hot plate")) cats.add("smooth");
  if (s.includes("cool") || s.includes("supertack") || s.includes("glacier") || s.includes("frostbite") || s.includes("cryogrip")) cats.add("cool");
  if (s.includes("engineering")) cats.add("engineering");
  return [...cats];
}

/**
 * Compare live X2D printer sensors (bed type & nozzle sizes) against the currently
 * installed hardware items to surface mismatch warnings before/during prints.
 */
export function checkHardwareMismatch(hass, installed = {}, prefix = DEFAULT_BAMBU_PREFIX) {
  const states = hass?.states || {};
  const messages = [];
  let plateMismatch = "";
  let leftNozzleMismatch = "";
  let rightNozzleMismatch = "";

  // 1. Build plate vs printer active/sliced bed type
  const curPlate = installed["x2d:plate"];
  const rawBed = String(
    states[`sensor.${prefix}_active_bed_type`]?.state
    || states[`sensor.${prefix}_print_bed_type`]?.state
    || states[`sensor.${prefix}_bed_type`]?.state
    || ""
  ).trim();
  const hwCats = _bedCategories(rawBed);
  if (curPlate && hwCats.length) {
    const expCats = _bedCategories(curPlate.slicer_bed_type || curPlate.name);
    if (expCats.length && !hwCats.some((c) => expCats.includes(c))) {
      const cleanBed = rawBed.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      plateMismatch = `Plate mismatch: printer reports ${cleanBed}, selected is ${curPlate.name}`;
      messages.push(plateMismatch);
    }
  }

  // 2. Left & Right nozzle sizes vs hardware sensors
  const checkNoz = (side, slotKey, sensorSuffix) => {
    const hwSize = String(states[`sensor.${prefix}_${sensorSuffix}`]?.state || "").trim();
    if (!hwSize || hwSize === "unknown" || hwSize === "unavailable") return "";
    const curNoz = installed[slotKey];
    const selSize = String(curNoz?.nozzle_size_mm || "").trim();
    const selName = String(curNoz?.name || "").trim();
    if (selSize && selSize !== hwSize) {
      return `${side} nozzle mismatch: printer reports ${hwSize}mm, selected is ${selName || `${selSize}mm`}`;
    }
    if (!selSize && selName && !selName.includes(`${hwSize}mm`)) {
      return `${side} nozzle mismatch: printer reports ${hwSize}mm, selected is ${selName}`;
    }
    return "";
  };

  leftNozzleMismatch = checkNoz("Left", "x2d:left", "left_nozzle_size");
  rightNozzleMismatch = checkNoz("Right", "x2d:right", "right_nozzle_size");
  if (leftNozzleMismatch) messages.push(leftNozzleMismatch);
  if (rightNozzleMismatch) messages.push(rightNozzleMismatch);

  return {
    hasMismatch: messages.length > 0,
    plateMismatch,
    leftNozzleMismatch,
    rightNozzleMismatch,
    messages,
  };
}
