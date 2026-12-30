/* Pure G-code parser for Bambu 3D viewer: handles G0/G1 moves, G2/G3 arcs (with I/J & spiral Z), and ; FEATURE: / ; TYPE: comments. */

export const FEATURE_COLORS = {
  outer:   [1.00, 0.55, 0.10], // #FF8C1A Outer wall (OrcaSlicer orange)
  inner:   [0.96, 0.77, 0.19], // #F5C430 Inner wall (amber)
  infill:  [0.88, 0.32, 0.32], // #E05252 Sparse/internal infill
  surface: [0.22, 0.74, 0.97], // #38BDF8 Top/bottom surface
  support: [0.00, 0.68, 0.26], // #00AE42 Support (Bambu green)
  bridge:  [0.38, 0.65, 0.98], // #60A5FA Bridge / overhang
  skirt:   [0.65, 0.55, 0.98], // #A78BFA Skirt / brim / prime tower
  other:   [0.58, 0.64, 0.72], // #94A3B8 Other extrusion
};

export function classifyFeature(raw) {
  const s = (raw || "").toLowerCase();
  if (s.includes("outer wall")) return "outer";
  if (s.includes("inner wall") || s.includes("overhang wall")) return "inner";
  if (s.includes("top") || s.includes("bottom") || s.includes("ironing")) return "surface";
  if (s.includes("support")) return "support";
  if (s.includes("bridge")) return "bridge";
  if (s.includes("infill")) return "infill";
  if (s.includes("skirt") || s.includes("brim") || s.includes("prime")) return "skirt";
  return "other";
}

const FEATURE_OR_TYPE_RE = /^;\s*(?:FEATURE|TYPE):\s*(.+)/i;
const NUM_CFG_RE = /^;\s*(layer_height|line_width)\s*=\s*([0-9.]+)/i;
const NOZ_MAP_RE = /^;\s*filament_nozzle_map\s*=\s*(.+)/i;
const FIL_MAP_RE = /^;\s*filament_map\s*=\s*(.+)/i;

export function parseGcodeSegments(text) {
  const lines = String(text || "").split(/\r?\n/);
  const segs = []; // [x1, y1, z1, x2, y2, z2, feat, tool]
  const layerSegEnds = [];
  const layerZ = [];

  let x = 0, y = 0, z = 0, e = 0;
  let absE = true;
  let feat = "other";
  let tool = 0;
  let gcodePaletteHex = [];
  let filamentNozzleMap = [];
  let filamentMapFallback = [];
  let layerHeight = 0.2;
  let lineWidth = 0.44;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let curLayerHasSegs = false;

  const markLayer = (zVal) => {
    if (curLayerHasSegs) {
      layerSegEnds.push(segs.length);
      layerZ.push(zVal);
      curLayerHasSegs = false;
    }
  };

  const pushSeg = (ax, ay, az, bx, by, bz) => {
    const dx = bx - ax, dy = by - ay;
    if (dx * dx + dy * dy <= 1e-6) return;
    segs.push([ax, ay, az, bx, by, bz, feat, tool]);
    if (bx < minX) minX = bx; if (bx > maxX) maxX = bx;
    if (by < minY) minY = by; if (by > maxY) maxY = by;
    if (bz < minZ) minZ = bz; if (bz > maxZ) maxZ = bz;
    curLayerHasSegs = true;
  };

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    if (ln[0] === ";") {
      if (ln.startsWith("; CHANGE_LAYER") || ln.startsWith(";LAYER_CHANGE")) {
        markLayer(z);
      } else {
        const fm = ln.match(FEATURE_OR_TYPE_RE);
        if (fm) {
          feat = classifyFeature(fm[1]);
        } else if (ln.startsWith("; filament_colour =") || ln.startsWith(";filament_colour =")) {
          const rawCols = ln.split("=")[1] || "";
          const parsed = rawCols
            .split(/[;,]/)
            .map((s) => s.trim())
            .filter((s) => /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(s))
            .map((s) => s.slice(0, 7));
          if (parsed.length) gcodePaletteHex = parsed;
        } else {
          const cm = ln.match(NUM_CFG_RE);
          if (cm) {
            const v = parseFloat(cm[2]);
            if (Number.isFinite(v) && v > 0) {
              if (cm[1].toLowerCase() === "layer_height") layerHeight = v;
              else lineWidth = v;
            }
          } else {
            const nm = ln.match(NOZ_MAP_RE);
            if (nm) {
              const vals = nm[1].split(/[;,\s]+/).map((s) => parseInt(s, 10)).filter((n) => Number.isFinite(n) && n >= 0);
              if (vals.length) filamentNozzleMap = vals;
            } else {
              const fm2 = ln.match(FIL_MAP_RE);
              if (fm2) {
                const vals = fm2[1].split(/[;,\s]+/).map((s) => parseInt(s, 10)).filter((n) => Number.isFinite(n) && n >= 1);
                if (vals.length) filamentMapFallback = vals.map((n) => n - 1);
              }
            }
          }
        }
      }
      continue;
    }
    const semi = ln.indexOf(";");
    const cmdLine = semi >= 0 ? ln.slice(0, semi).trim() : ln;
    if (!cmdLine) continue;

    if (cmdLine === "M82") { absE = true; continue; }
    if (cmdLine === "M83") { absE = false; continue; }
    if (cmdLine.startsWith("M620 ")) {
      const mS = cmdLine.match(/\bS(\d+)/);
      if (mS) {
        const si = parseInt(mS[1], 10);
        if (Number.isFinite(si) && si >= 0 && si < 16) tool = si;
      }
      continue;
    }
    if (cmdLine[0] === "T" && cmdLine.length <= 4) {
      const ti = parseInt(cmdLine.slice(1), 10);
      if (Number.isFinite(ti) && ti >= 0 && ti < 16) tool = ti;
      continue;
    }
    if (cmdLine.startsWith("G92")) {
      const mE = cmdLine.match(/E(-?\d*\.?\d+)/);
      if (mE) e = parseFloat(mE[1]);
      continue;
    }

    const isG0 = cmdLine.startsWith("G0 ") || cmdLine === "G0";
    const isG1 = cmdLine.startsWith("G1 ") || cmdLine === "G1";
    const isG2 = cmdLine.startsWith("G2 ") || cmdLine === "G2";
    const isG3 = cmdLine.startsWith("G3 ") || cmdLine === "G3";
    if (!isG0 && !isG1 && !isG2 && !isG3) continue;

    let nx = x, ny = y, nz = z, ne = e;
    let iOff = 0, jOff = 0;
    let hasXY = false, hasE = false, hasIJ = false;

    const toks = cmdLine.split(/\s+/);
    for (let k = 1; k < toks.length; k++) {
      const t = toks[k];
      if (!t || t.length < 2) continue;
      const c = t[0];
      const v = parseFloat(t.slice(1));
      if (!Number.isFinite(v)) continue;
      if (c === "X") { nx = v; hasXY = true; }
      else if (c === "Y") { ny = v; hasXY = true; }
      else if (c === "Z") { nz = v; }
      else if (c === "E") { ne = absE ? v : e + v; hasE = true; }
      else if (c === "I") { iOff = v; hasIJ = true; }
      else if (c === "J") { jOff = v; hasIJ = true; }
    }

    const extruding = hasE && (ne > e + 1e-5);
    if ((isG2 || isG3) && hasIJ) {
      const cx = x + iOff;
      const cy = y + jOff;
      const r = Math.hypot(x - cx, y - cy);
      if (r > 1e-5) {
        const a0 = Math.atan2(y - cy, x - cx);
        const a1 = Math.atan2(ny - cy, nx - cx);
        let da = a1 - a0;
        const isFullCircle = Math.hypot(nx - x, ny - y) < 1e-4;
        if (isG2) {
          if (isFullCircle) da = -2 * Math.PI;
          else if (da >= 0) da -= 2 * Math.PI;
        } else {
          if (isFullCircle) da = 2 * Math.PI;
          else if (da <= 0) da += 2 * Math.PI;
        }
        const arcLen = Math.abs(da) * r;
        const steps = Math.max(2, Math.min(128, Math.ceil(arcLen / 0.8)));
        if (extruding) {
          let px = x, py = y, pz = z;
          for (let s = 1; s <= steps; s++) {
            const f = s / steps;
            const ang = a0 + da * f;
            const sx = s === steps ? nx : cx + Math.cos(ang) * r;
            const sy = s === steps ? ny : cy + Math.sin(ang) * r;
            const sz = z + (nz - z) * f;
            pushSeg(px, py, pz, sx, sy, sz);
            px = sx; py = sy; pz = sz;
          }
        }
      }
    } else if ((isG1 || isG2 || isG3) && hasXY && extruding) {
      pushSeg(x, y, z, nx, ny, nz);
    }

    // Always advance position even for non-extruding arcs or moves with spiral Z.
    x = nx; y = ny; z = nz; e = ne;
  }
  markLayer(z);

  const bounds = {
    minX: Number.isFinite(minX) ? minX : 0, maxX: Number.isFinite(maxX) ? maxX : 256,
    minY: Number.isFinite(minY) ? minY : 0, maxY: Number.isFinite(maxY) ? maxY : 256,
    minZ: Number.isFinite(minZ) ? minZ : 0, maxZ: Number.isFinite(maxZ) ? maxZ : 50,
  };
  const resolvedNozMap = filamentNozzleMap.length ? filamentNozzleMap : filamentMapFallback;
  return { segs, layerSegEnds, layerZ, gcodePaletteHex, bounds, layerHeight, lineWidth, filamentNozzleMap: resolvedNozMap };
}

function _chainMergeAtTol(segs, layerSegEnds, tol) {
  const out = [];
  const outLayerEnds = [];
  const tolSq = tol * tol;
  let start = 0;

  for (let li = 0; li < layerSegEnds.length; li++) {
    const end = layerSegEnds[li];
    let ax = 0, ay = 0, az = 0;
    let px = 0, py = 0, pz = 0;
    let pFeat = "", pTool = -1;
    let hasChain = false;

    const flush = () => {
      if (!hasChain) return;
      const dx = px - ax, dy = py - ay;
      if (dx * dx + dy * dy > 1e-6) {
        out.push([ax, ay, az, px, py, pz, pFeat, pTool]);
      }
      hasChain = false;
    };

    for (let i = start; i < end; i++) {
      const s = segs[i];
      const [x1, y1, z1, x2, y2, z2, fKey, tIdx] = s;
      const sameChain = hasChain
        && fKey === pFeat
        && tIdx === pTool
        && Math.abs(x1 - px) <= 0.02
        && Math.abs(y1 - py) <= 0.02
        && Math.abs(z1 - pz) <= 0.02;
      if (!sameChain) {
        flush();
        ax = x1; ay = y1; az = z1;
        px = x2; py = y2; pz = z2;
        pFeat = fKey; pTool = tIdx;
        hasChain = true;
      } else {
        px = x2; py = y2; pz = z2;
      }
      const dx = px - ax, dy = py - ay;
      if (dx * dx + dy * dy >= tolSq) {
        out.push([ax, ay, az, px, py, pz, pFeat, pTool]);
        ax = px; ay = py; az = pz;
      }
    }
    flush();
    outLayerEnds.push(out.length);
    start = end;
  }

  return { segs: out, layerSegEnds: outLayerEnds };
}

export function simplifyGcodeSegments(parsed, maxSegs = 450000) {
  const origCount = parsed.segs.length;
  if (origCount <= maxSegs) {
    return { ...parsed, originalSegs: origCount, simplified: false, mergeTol: 0 };
  }
  const tols = [0.2, 0.3, 0.45, 0.65, 0.9, 1.2, 1.6, 2.2, 3.0, 4.0];
  let best = null;
  let usedTol = tols[tols.length - 1];
  for (const tol of tols) {
    const merged = _chainMergeAtTol(parsed.segs, parsed.layerSegEnds, tol);
    best = merged;
    usedTol = tol;
    if (merged.segs.length <= maxSegs) break;
  }
  // Keep layerZ aligned even if an empty layer collapses during heavy simplification
  const nonEmptyEnds = [];
  const nonEmptyZ = [];
  let prev = 0;
  for (let i = 0; i < best.layerSegEnds.length; i++) {
    if (best.layerSegEnds[i] > prev) {
      nonEmptyEnds.push(best.layerSegEnds[i]);
      nonEmptyZ.push(parsed.layerZ[i] ?? 0);
      prev = best.layerSegEnds[i];
    }
  }
  return {
    ...parsed,
    segs: best.segs,
    layerSegEnds: nonEmptyEnds.length ? nonEmptyEnds : best.layerSegEnds,
    layerZ: nonEmptyZ.length ? nonEmptyZ : parsed.layerZ,
    originalSegs: origCount,
    simplified: true,
    mergeTol: usedTol,
  };
}
