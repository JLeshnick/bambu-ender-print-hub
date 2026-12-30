/* Shared persisted analytics date-range store and calendar-day window helpers.
 * Keeps Analytics, Breakdown, Schedule, and Print Log aligned on the exact same
 * local calendar-day window (STAT-2, STAT-14, STAT-16, STAT-18, STAT-22).
 */
import { normalizePrinterFilter, printerFilterLabel } from "./printer-filter.js";

export const ANALYTICS_SPAN_KEY = "bambuHub.analyticsSpan";
export const ANALYTICS_SPAN_EVENT = "bambu-analytics-span";

const DEFAULT_SPAN = Object.freeze({ rangeDays: 0, dateFrom: "", dateTo: "" });

function _parseLocalDate(str, endOfDay = false) {
  const m = String(str || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  if (endOfDay) return new Date(y, mo, d, 23, 59, 59, 999);
  return new Date(y, mo, d, 0, 0, 0, 0);
}

export function normalizeAnalyticsSpan(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rd = Number.isFinite(Number(src.rangeDays)) ? Math.trunc(Number(src.rangeDays)) : 0;
  const rangeDays = rd === -1 || rd > 0 ? rd : 0;
  return {
    rangeDays,
    dateFrom: rangeDays === -1 ? String(src.dateFrom || "").trim() : "",
    dateTo: rangeDays === -1 ? String(src.dateTo || "").trim() : "",
  };
}

export function getAnalyticsSpan() {
  try {
    if (globalThis.window?.__bambuAnalyticsSpan) {
      return normalizeAnalyticsSpan(globalThis.window.__bambuAnalyticsSpan);
    }
  } catch (_) {}
  try {
    const raw = globalThis.localStorage?.getItem(ANALYTICS_SPAN_KEY);
    if (raw) {
      const parsed = normalizeAnalyticsSpan(JSON.parse(raw));
      if (globalThis.window) globalThis.window.__bambuAnalyticsSpan = parsed;
      return parsed;
    }
  } catch (_) {}
  return { ...DEFAULT_SPAN };
}

export function setAnalyticsSpan(next) {
  const normalized = normalizeAnalyticsSpan(next);
  try {
    if (globalThis.window) globalThis.window.__bambuAnalyticsSpan = normalized;
  } catch (_) {}
  try {
    globalThis.localStorage?.setItem(ANALYTICS_SPAN_KEY, JSON.stringify(normalized));
  } catch (_) {}
  try {
    const target = globalThis.window || globalThis;
    if (typeof target.dispatchEvent === "function" && typeof globalThis.CustomEvent === "function") {
      target.dispatchEvent(new globalThis.CustomEvent(ANALYTICS_SPAN_EVENT, { detail: normalized }));
    }
  } catch (_) {}
  return normalized;
}

export function onAnalyticsSpanChange(handler) {
  const target = globalThis.window || globalThis;
  if (typeof handler !== "function" || typeof target.addEventListener !== "function") {
    return () => {};
  }
  const listener = (ev) => {
    handler(normalizeAnalyticsSpan(ev?.detail ?? getAnalyticsSpan()));
  };
  target.addEventListener(ANALYTICS_SPAN_EVENT, listener);
  return () => {
    try {
      target.removeEventListener?.(ANALYTICS_SPAN_EVENT, listener);
    } catch (_) {}
  };
}

/**
 * Resolve a range selector into local calendar-day boundaries.
 * - rangeDays === 0: all time (startMs: 0, endMs: Infinity)
 * - rangeDays > 0: [today - (rangeDays - 1) 00:00:00.000, today 23:59:59.999]
 * - rangeDays === -1: custom [dateFrom 00:00:00.000, dateTo 23:59:59.999]
 */
export function resolveWindow(rangeDays = 0, dateFrom = "", dateTo = "", nowMs = Date.now()) {
  const now = new Date(nowMs);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  const rd = Number.isFinite(Number(rangeDays)) ? Math.trunc(Number(rangeDays)) : 0;

  if (rd === -1) {
    const fromDt = _parseLocalDate(dateFrom, false);
    const toDt = _parseLocalDate(dateTo, true);
    const startDayMs = fromDt ? fromDt.getTime() : 0;
    const endDayStart = toDt
      ? new Date(toDt.getFullYear(), toDt.getMonth(), toDt.getDate(), 0, 0, 0, 0).getTime()
      : todayStart.getTime();
    const dayCount = fromDt
      ? Math.max(1, Math.round((endDayStart - startDayMs) / 86400000) + 1)
      : 0;
    return {
      startMs: fromDt ? fromDt.getTime() : 0,
      endMs: toDt ? toDt.getTime() : Infinity,
      startDayMs,
      endDayMs: endDayStart,
      dayCount,
    };
  }

  if (rd > 0) {
    const startDt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (rd - 1), 0, 0, 0, 0);
    return {
      startMs: startDt.getTime(),
      endMs: todayEnd.getTime(),
      startDayMs: startDt.getTime(),
      endDayMs: todayStart.getTime(),
      dayCount: rd,
    };
  }

  return {
    startMs: 0,
    endMs: Infinity,
    startDayMs: 0,
    endDayMs: todayStart.getTime(),
    dayCount: 0,
  };
}

export function isInWindow(ts, win) {
  const t = Number(ts || 0);
  if (!t || !win) return false;
  return t >= win.startMs && t <= win.endMs;
}

export function formatSpanLabel(rangeDays = 0, dateFrom = "", dateTo = "", printerFilter = "all") {
  const rd = Number.isFinite(Number(rangeDays)) ? Math.trunc(Number(rangeDays)) : 0;
  let spanTxt = "ALL TIME";
  if (rd === -1) spanTxt = `${dateFrom || "…"} → ${dateTo || "…"}`;
  else if (rd > 0) spanTxt = `LAST ${rd}D`;
  const pf = normalizePrinterFilter(printerFilter);
  if (pf === "all") return spanTxt;
  return `${printerFilterLabel(pf)} · ${spanTxt}`;
}

/**
 * Split a print interval [startMs, endMs] across local calendar days (DST-safe).
 * Returns [{ d: 'YYYY-MM-DD', ts: noonMs, hours }].
 */
export function splitPrintHoursByDay(startMs, endMs) {
  const s = Number(startMs || 0);
  const e = Number(endMs || 0);
  if (!s || !e || e <= s) return [];
  const out = [];
  let cur = s;
  let guard = 0;
  while (cur < e && guard < 400) {
    guard++;
    const dt = new Date(cur);
    const nextMidnight = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + 1, 0, 0, 0, 0).getTime();
    const segEnd = Math.min(e, nextMidnight);
    const dk = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    const noonTs = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 12, 0, 0, 0).getTime();
    out.push({ d: dk, ts: noonTs, hours: (segEnd - cur) / 3600000 });
    cur = segEnd;
  }
  return out;
}
