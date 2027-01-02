/* Shared reactive printer filter store for unified All | X2D | S1+ views.
 * Standalone core module. Persists choice in localStorage and broadcasts a
 * window CustomEvent so every mounted card stays synchronized.
 */

import { HAS_BAMBU, HAS_ENDER } from "./site-config.js";

export const PRINTER_FILTER_KEY = "bambuHub.printerFilter";
export const PRINTER_FILTER_EVENT = "bambu-printer-filter-change";

export const PRINTER_IDS = Object.freeze({
  X2D: "x2d",
  ENDER_S1_PLUS: "ender_s1_plus",
});

export const PRINTER_META = Object.freeze({
  all: Object.freeze({ id: "all", label: "All", fullLabel: "All Printers" }),
  [PRINTER_IDS.X2D]: Object.freeze({
    id: PRINTER_IDS.X2D,
    label: "X2D",
    fullLabel: "Bambu Lab X2D",
  }),
  [PRINTER_IDS.ENDER_S1_PLUS]: Object.freeze({
    id: PRINTER_IDS.ENDER_S1_PLUS,
    label: "S1+",
    fullLabel: "Ender 3 S1 Plus",
  }),
});

export const PRINTER_OPTIONS = Object.freeze([
  PRINTER_META.all,
  PRINTER_META[PRINTER_IDS.X2D],
  PRINTER_META[PRINTER_IDS.ENDER_S1_PLUS],
]);

/** The only printer on this install, or null when both are enabled. */
export const SOLE_PRINTER = HAS_BAMBU && HAS_ENDER ? null : (HAS_ENDER ? PRINTER_IDS.ENDER_S1_PLUS : PRINTER_IDS.X2D);

const _ENDER_ALIASES = new Set([
  "ender",
  "ender_s1_plus",
  "ender3_s1_plus",
  "ender_3_s1_plus",
  "ender3s1plus",
  "s1",
  "s1+",
  "s1_plus",
  "s1plus",
]);

export function normalizePrinterId(val) {
  const s = String(val || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (_ENDER_ALIASES.has(s)) return PRINTER_IDS.ENDER_S1_PLUS;
  return PRINTER_IDS.X2D;
}

export function normalizePrinterFilter(val) {
  const s = String(val || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (!s || s === "all" || s === "both" || s === "combined") return "all";
  if (_ENDER_ALIASES.has(s)) return PRINTER_IDS.ENDER_S1_PLUS;
  if (s === "x2d" || s === "bambu" || s === "bambu_x2d") return PRINTER_IDS.X2D;
  return "all";
}

export function printerFilterLabel(idOrFilter, full = false) {
  const key = idOrFilter === "all" ? "all" : normalizePrinterId(idOrFilter);
  const meta = PRINTER_META[key] || PRINTER_META[PRINTER_IDS.X2D];
  return full ? meta.fullLabel : meta.label;
}

export function getPrinterFilter() {
  if (SOLE_PRINTER) return SOLE_PRINTER;
  try {
    return normalizePrinterFilter(globalThis.localStorage?.getItem(PRINTER_FILTER_KEY));
  } catch (_) {
    return "all";
  }
}

export function setPrinterFilter(next) {
  const normalized = normalizePrinterFilter(next);
  try {
    globalThis.localStorage?.setItem(PRINTER_FILTER_KEY, normalized);
  } catch (_) {}
  try {
    if (typeof globalThis.dispatchEvent === "function" && typeof globalThis.CustomEvent === "function") {
      globalThis.dispatchEvent(
        new globalThis.CustomEvent(PRINTER_FILTER_EVENT, { detail: { filter: normalized } })
      );
    }
  } catch (_) {}
  return normalized;
}

export function matchesPrinterFilter(printerId, filter = getPrinterFilter()) {
  const f = normalizePrinterFilter(filter);
  if (f === "all") return true;
  return normalizePrinterId(printerId) === f;
}

export function onPrinterFilterChange(handler) {
  if (typeof handler !== "function" || typeof globalThis.addEventListener !== "function") {
    return () => {};
  }
  const listener = (ev) => {
    handler(normalizePrinterFilter(ev?.detail?.filter ?? getPrinterFilter()));
  };
  globalThis.addEventListener(PRINTER_FILTER_EVENT, listener);
  return () => {
    try {
      globalThis.removeEventListener?.(PRINTER_FILTER_EVENT, listener);
    } catch (_) {}
  };
}

export function printerFilterPillsHtml(activeFilter = getPrinterFilter(), opts = {}) {
  if (SOLE_PRINTER) return ""; // nothing to switch between
  const includeAll = opts.includeAll !== false;
  const rawActive = normalizePrinterFilter(activeFilter);
  const active = (!includeAll && rawActive === "all") ? PRINTER_IDS.X2D : rawActive;
  const ariaLabel = String(opts.ariaLabel || "Filter by printer");
  const list = includeAll ? PRINTER_OPTIONS : PRINTER_OPTIONS.filter((o) => o.id !== "all");
  const customLabels = opts.labels && typeof opts.labels === "object" ? opts.labels : null;
  const btns = list.map((opt) => {
    const isSel = opt.id === active;
    const cls = isSel ? "bh-pf-pill is-active" : "bh-pf-pill";
    const lbl = customLabels?.[opt.id] ? String(customLabels[opt.id]) : opt.label;
    return `<button type="button" class="${cls}" data-printer-filter="${opt.id}" aria-pressed="${isSel}" data-tip="${opt.fullLabel}">${lbl}</button>`;
  }).join("");
  return `<div class="bh-pf-group" role="group" aria-label="${ariaLabel}">${btns}</div>`;
}

const _X2D_TRAY_SHORT = {
  tray_1: "T1",
  tray_2: "T2",
  tray_3: "T3",
  tray_4: "T4",
  external_2: "EXT",
  external: "EXT",
};

export function getEnderActiveSpoolId(hass, prefix = "ender_s1_plus") {
  const st = hass?.states?.[`sensor.${prefix}_spool_id`];
  const raw = String(st?.state || "").trim();
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

export function getX2dTrayBySpool(hass) {
  const map = new Map();
  const slots = hass?.states?.["sensor.spoolman_inventory_stats"]?.attributes?.tray_slots;
  if (Array.isArray(slots)) {
    for (const s of slots) {
      if (s && !s.empty && s.spool_id != null && /^\d+$/.test(String(s.spool_id))) {
        map.set(Number(s.spool_id), _X2D_TRAY_SHORT[s.key] || String(s.slot || s.key || "X2D"));
      }
    }
  }
  return map;
}

export function wirePrinterFilterPills(root, onChange) {
  if (!root || typeof root.querySelectorAll !== "function") return;
  root.querySelectorAll("[data-printer-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = setPrinterFilter(btn.dataset.printerFilter);
      if (typeof onChange === "function") onChange(next);
    });
  });
}

/**
 * Slice daily history rows by rolling day count or custom date span (rangeDays === -1).
 * Supports both Python stack_stats.py rows ({ d }) and JS-built rows ({ d, date }).
 */
export function sliceDailyHistory(full, rangeDays = 0, dateFrom = "", dateTo = "") {
  if (!Array.isArray(full) || !full.length) return [];
  if (rangeDays === -1) {
    const from = String(dateFrom || "").trim();
    const to = String(dateTo || "").trim();
    return full
      .filter((x) => {
        const d = String(x?.d || x?.date || "");
        if ((from || to) && !d) return false;
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
      })
      .map((x) => ({ ...x }));
  }
  return (rangeDays > 0 ? full.slice(-rangeDays) : full.slice()).map((x) => ({ ...x }));
}
