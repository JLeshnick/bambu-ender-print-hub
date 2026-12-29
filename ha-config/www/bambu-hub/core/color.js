/** Pure color helpers for Spool Shelf (11F.1). */
export function hexToHsl(hex) {
  const c = String(hex || "").trim().replace(/^#/, "").slice(0, 6);
  if (!/^[0-9a-fA-F]{6}$/.test(c)) return null;
  const r = parseInt(c.slice(0, 2), 16) / 255, g = parseInt(c.slice(2, 4), 16) / 255, b = parseInt(c.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1) || 1);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h, s, l };
}

/** Family for a whole spool: Multicolor when its swatches span 2+ distinct families. */
export function spoolFamily(s) {
  const list = Array.isArray(s?.colors) ? s.colors.filter(Boolean) : [];
  if (list.length > 1 && new Set(list.map(colorFamily)).size > 1) return "Multicolor";
  return colorFamily(list.length ? list[0] : s?.color);
}

export function spoolHueKey(s) {
  return spoolFamily(s) === "Multicolor" ? 5000 : hueSortKey(s?.colors?.[0] || s?.color);
}

export const COLOR_FAMILIES = ["Black", "Gray", "White", "Brown", "Red", "Orange", "Yellow", "Green", "Teal", "Blue", "Purple", "Pink"];

export function colorFamily(hex) {
  const c = hexToHsl(hex);
  if (!c) return "Other";
  const { h, s, l } = c;
  if (l < 0.15) return "Black";
  if (l > 0.9) return "White";
  if (s < 0.12) return "Gray";
  if (h < 42 && (l < 0.36 || (s < 0.48 && l < 0.55))) return "Brown";
  if (h < 18 || h >= 342) return "Red";
  if (h < 42) return "Orange";
  if (h < 68) return "Yellow";
  if (h < 160) return "Green";
  if (h < 200) return "Teal";
  if (h < 255) return "Blue";
  if (h < 295) return "Purple";
  return "Pink";
}

/** Stable sort key: neutrals first (by lightness), then chromatic by hue. */
export function hueSortKey(hex) {
  const c = hexToHsl(hex);
  if (!c) return 9999;
  if (c.s < 0.12 || c.l < 0.15 || c.l > 0.9) return c.l * 100;
  return 1000 + c.h * 3 + (1 - c.l);
}

export const STAPLE_FAMILIES = ["Black", "White", "Gray", "Red", "Blue", "Green", "Yellow", "Orange"];

/**
 * Reorder (low stock per material+family) and Fill-Gaps (missing staple families) advice.
 * spools: [{id, material, color, remaining_g, archived}]; queueNeedG optional {"PLA|Black": grams}.
 */
export function shelfAdvice(spools, { lowG = 500, staples = STAPLE_FAMILIES, staplesMaterial = "PLA", queueNeedG = {} } = {}) {
  const groups = new Map();
  for (const s of Array.isArray(spools) ? spools : []) {
    const mat = String(s.material || "").trim().toUpperCase();
    if (!mat) continue;
    const fam = spoolFamily(s);
    const key = `${mat}|${fam}`;
    const g = groups.get(key) || { key, material: mat, family: fam, usableG: 0, rolls: 0 };
    g.rolls++;
    if (!s.archived) g.usableG += Math.max(0, Number(s.remaining_g) || 0);
    groups.set(key, g);
  }
  const reorder = [];
  for (const g of groups.values()) {
    const need = Number(queueNeedG[g.key]) || 0;
    if (g.usableG < lowG || (need && g.usableG < need * 1.1)) {
      reorder.push({ ...g, needG: need, reason: need && g.usableG < need * 1.1 ? "queue" : "low" });
    }
  }
  reorder.sort((a, b) => a.usableG - b.usableG);
  const gaps = staples
    .filter((f) => !(groups.get(`${staplesMaterial}|${f}`)?.usableG > 0))
    .map((f) => ({ key: `${staplesMaterial}|${f}`, material: staplesMaterial, family: f }));
  const lowest = [...groups.values()].filter((g) => g.usableG > 0).sort((a, b) => a.usableG - b.usableG)[0] || null;
  return { reorder, gaps, lowest };
}
