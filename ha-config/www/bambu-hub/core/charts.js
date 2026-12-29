/** Pure analytics helpers (A.2 reliability matrix, A.5 activity heatmap). No DOM access. */

/** 7 (Mon..Sun) x 24 grid of print starts. */
export function activityHeatmap(prints) {
  const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
  let total = 0;
  for (const p of Array.isArray(prints) ? prints : []) {
    const ms = Number(p?.start_ms || p?.end_ms || 0);
    if (!ms) continue;
    const d = new Date(ms);
    grid[(d.getDay() + 6) % 7][d.getHours()]++;
    total++;
  }
  const max = Math.max(0, ...grid.flat());
  return { grid, max, total };
}

/** Success/fail/cancel/pause counts grouped by material (A.2). Success rate excludes cancels (decision 8.2). */
export function reliabilityMatrix(prints, detectMaterial) {
  const rows = new Map();
  for (const p of Array.isArray(prints) ? prints : []) {
    const mat = detectMaterial(p?.filament || "") || "Unknown";
    const r = rows.get(mat) || { material: mat, prints: 0, ok: 0, fail: 0, cancel: 0, paused: 0 };
    const st = String(p?.status || "").toLowerCase();
    r.prints++;
    if (st === "success") r.ok++;
    else if (st === "cancelled") r.cancel++;
    else r.fail++;
    if (Array.isArray(p?.pauses) && p.pauses.length) r.paused++;
    rows.set(mat, r);
  }
  return [...rows.values()]
    .map((r) => ({ ...r, rate: r.ok + r.fail ? Math.round((100 * r.ok) / (r.ok + r.fail)) : null }))
    .sort((a, b) => b.prints - a.prints);
}

/** A.1: filament spend, money lost on failed/cancelled prints, failure-adjusted cost per good print. */
export function costSummary(prints) {
  let total = 0, wasted = 0, ok = 0, n = 0;
  const byMat = new Map();
  for (const p of Array.isArray(prints) ? prints : []) {
    const c = Number(p?.cost) || 0;
    const st = String(p?.status || "").toLowerCase();
    n++; total += c;
    if (st === "success") ok++; else wasted += c;
  }
  return { prints: n, ok, total, wasted, perGood: ok ? total / ok : null, wastePct: total ? (100 * wasted) / total : 0, byMat };
}

/** A.3: grams per physical spool across prints (spool_id may be comma-separated). Newest-used first. */
export function spoolUsage(prints, limit = 8) {
  const m = new Map();
  for (const p of Array.isArray(prints) ? prints : []) {
    const t = Number(p?.end_ms || p?.start_ms || 0);
    const srows = Array.isArray(p?.spools) ? p.spools.filter((s) => s && s.spool_id != null && String(s.spool_id).trim() !== "") : [];
    if (srows.length) {
      const seenInPrint = new Set();
      for (const s of srows) {
        const id = String(s.spool_id).trim();
        const g = Number(s.grams) || 0;
        const r = m.get(id) || { id, grams: 0, prints: 0, last: 0, color: s.color || p?.color || "#888", filament: s.name || p?.filament || "" };
        r.grams += g;
        if (!seenInPrint.has(id)) { r.prints++; seenInPrint.add(id); }
        if (t >= r.last) { r.last = t; r.color = s.color || p?.color || r.color; r.filament = s.name || p?.filament || r.filament; }
        m.set(id, r);
      }
      continue;
    }
    const ids = String(p?.spool_id || "").split(",").map((x) => x.trim()).filter(Boolean);
    if (!ids.length) continue;
    const g = (Number(p?.weight_g) || 0) / ids.length;
    for (const id of ids) {
      const r = m.get(id) || { id, grams: 0, prints: 0, last: 0, color: p?.color || "#888", filament: p?.filament || "" };
      r.grams += g; r.prints++;
      if (t >= r.last) { r.last = t; r.color = p?.color || r.color; r.filament = p?.filament || r.filament; }
      m.set(id, r);
    }
  }
  return [...m.values()].map((r) => ({ ...r, avgG: r.prints ? r.grams / r.prints : 0 })).sort((a, b) => b.grams - a.grams).slice(0, limit);
}

/** A.4: grams printed per color, as waffle cells (100 cells) with per-color tallies. */
export function colorWaffle(prints, familyOf, cells = 100) {
  const m = new Map();
  let tot = 0;
  for (const p of Array.isArray(prints) ? prints : []) {
    const g = Number(p?.weight_g) || 0;
    if (g <= 0) continue;
    const hex = String(p?.color || (Array.isArray(p?.colors) && p.colors[0]) || "").trim();
    const fam = familyOf(hex);
    const r = m.get(fam) || { family: fam, grams: 0, prints: 0, hex };
    r.grams += g; r.prints++; tot += g;
    m.set(fam, r);
  }
  const list = [...m.values()].sort((a, b) => b.grams - a.grams);
  let used = 0;
  for (const r of list) { r.cells = Math.max(1, Math.round((r.grams / tot) * cells)); used += r.cells; }
  while (used > cells && list.length) { const big = list[0]; if (big.cells > 1) { big.cells--; used--; } else break; }
  return { list, total: tot };
}
