/* OrcaSlicer-Style Browser-GPU 3D (.3mf Prepare) & Shaded Volumetric G-Code Previewer
 * Runs 100% client-side via self-hosted Three.js + fflate — zero CPU/RAM load on print-pi.
 */
import * as THREE from "/local/vendor/three/three.module.min.js";
import { OrbitControls } from "/local/vendor/three/OrbitControls.js";
import { unzipSync } from "/local/vendor/three/fflate.module.js";

const FEATURE_COLORS = {
  outer:   [1.00, 0.55, 0.10], // #FF8C1A Outer wall (OrcaSlicer orange)
  inner:   [0.96, 0.77, 0.19], // #F5C430 Inner wall (amber)
  infill:  [0.88, 0.32, 0.32], // #E05252 Sparse/internal infill
  surface: [0.22, 0.74, 0.97], // #38BDF8 Top/bottom surface
  support: [0.00, 0.68, 0.26], // #00AE42 Support (Bambu green)
  bridge:  [0.38, 0.65, 0.98], // #60A5FA Bridge / overhang
  skirt:   [0.65, 0.55, 0.98], // #A78BFA Skirt / brim / prime tower
  other:   [0.58, 0.64, 0.72], // #94A3B8 Other extrusion
};

const EXTRUDER_COLORS = [
  [0.00, 0.68, 0.26], // T0 Left: Bambu Green
  [0.22, 0.74, 0.97], // T1 Right: Sky Blue
  [0.96, 0.62, 0.04], // T2: Amber
  [0.93, 0.28, 0.60], // T3: Pink
];

function hexToRgb01(hex) {
  const c = new THREE.Color(hex || "#00AE42");
  return [c.r, c.g, c.b];
}

function classifyFeature(raw) {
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

/* Decode Bambu Studio / PrusaSlicer triangle paint_color bitstring -> 0-based extruder index */
function decodePaintExtruder(pcStr, fallbackExt) {
  if (!pcStr) return fallbackExt;
  const s = pcStr.trim().toUpperCase();
  if (!s) return fallbackExt;
  // Single-nibble solid paint: 4=ext1(0), 8=ext2(1), C=ext3(2)
  if (s.length === 1) {
    if (s === "4") return 0;
    if (s === "8") return 1;
    if (s === "C") return 2;
    return fallbackExt;
  }
  // Two-nibble extended solid paint (e.g. 0C=ext4(3), 1C=ext5(4), ...)
  if (s.length === 2 && s[1] === "C") {
    const hi = parseInt(s[0], 16);
    if (Number.isFinite(hi)) return 3 + hi;
  }
  // Subdivided triangle: tally dominant non-zero paint nibble (4/8/C)
  let c0 = 0, c1 = 0, c2 = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "4") c0++;
    else if (ch === "8") c1++;
    else if (ch === "C") c2++;
  }
  if (c0 === 0 && c1 === 0 && c2 === 0) return fallbackExt;
  if (c2 >= c1 && c2 >= c0) return 2;
  if (c1 >= c0) return 1;
  return 0;
}

/* Rock-solid Bambu Studio / OrcaSlicer .3mf mesh extractor (paint_color, printed colors, multi-plate, negative_part filter) */
function parseBambu3MF(arrayBuf, filHexList = [], colorMode = "printed") {
  const zip = unzipSync(new Uint8Array(arrayBuf));
  const dec = new TextDecoder("utf-8");

  const modelFiles = Object.keys(zip).filter((k) => k.toLowerCase().endsWith(".model"));
  if (!modelFiles.length) throw new Error("No .model geometry files inside .3mf");

  const byFile = new Map();
  const parser = new DOMParser();

  for (const path of modelFiles) {
    const normPath = path.replace(/^\/+/, "");
    const xmlStr = dec.decode(zip[path]);
    const doc = parser.parseFromString(xmlStr, "application/xml");
    const objs = new Map();
    const objNodes = doc.getElementsByTagName("object");

    for (let i = 0; i < objNodes.length; i++) {
      const o = objNodes[i];
      const oid = o.getAttribute("id") || String(i);
      const entry = { positions: null, paintExts: null, hasPaint: false, components: [] };

      const meshEl = o.getElementsByTagName("mesh")[0];
      if (meshEl) {
        const vEls = meshEl.getElementsByTagName("vertex");
        const tEls = meshEl.getElementsByTagName("triangle");
        if (vEls.length > 0 && tEls.length > 0) {
          const verts = new Float32Array(vEls.length * 3);
          for (let vi = 0; vi < vEls.length; vi++) {
            const v = vEls[vi];
            verts[vi * 3]     = parseFloat(v.getAttribute("x")) || 0;
            verts[vi * 3 + 1] = parseFloat(v.getAttribute("y")) || 0;
            verts[vi * 3 + 2] = parseFloat(v.getAttribute("z")) || 0;
          }
          const pos = new Float32Array(tEls.length * 9);
          const pExts = new Int16Array(tEls.length);
          let ptr = 0;
          let tCount = 0;
          let anyPaint = false;
          for (let ti = 0; ti < tEls.length; ti++) {
            const t = tEls[ti];
            const i1 = parseInt(t.getAttribute("v1"), 10) * 3;
            const i2 = parseInt(t.getAttribute("v2"), 10) * 3;
            const i3 = parseInt(t.getAttribute("v3"), 10) * 3;
            if (i1 >= 0 && i2 >= 0 && i3 >= 0 && i1 + 2 < verts.length && i2 + 2 < verts.length && i3 + 2 < verts.length) {
              pos[ptr++] = verts[i1];     pos[ptr++] = verts[i1 + 1]; pos[ptr++] = verts[i1 + 2];
              pos[ptr++] = verts[i2];     pos[ptr++] = verts[i2 + 1]; pos[ptr++] = verts[i2 + 2];
              pos[ptr++] = verts[i3];     pos[ptr++] = verts[i3 + 1]; pos[ptr++] = verts[i3 + 2];
              const pc = t.getAttribute("paint_color");
              if (pc) {
                const pe = decodePaintExtruder(pc, -1);
                pExts[tCount] = pe;
                if (pe >= 0) anyPaint = true;
              } else {
                pExts[tCount] = -1;
              }
              tCount++;
            }
          }
          entry.positions = ptr === pos.length ? pos : pos.subarray(0, ptr);
          if (anyPaint) {
            entry.paintExts = tCount === pExts.length ? pExts : pExts.subarray(0, tCount);
            entry.hasPaint = true;
          }
        }
      }

      const compEls = o.getElementsByTagName("component");
      for (let ci = 0; ci < compEls.length; ci++) {
        const c = compEls[ci];
        const cid = c.getAttribute("objectid") || "";
        const cpath = (c.getAttribute("p:path") || c.getAttribute("path") || normPath).replace(/^\/+/, "");
        const tf = c.getAttribute("transform") || "";
        entry.components.push({ path: cpath, id: cid, transform: tf });
      }
      objs.set(oid, entry);
    }
    byFile.set(normPath, objs);
  }

  const parseMat4 = (tfStr) => {
    const m = new THREE.Matrix4();
    if (!tfStr) return m;
    const n = tfStr.trim().split(/\s+/).map(Number);
    if (n.length === 12 && n.every(Number.isFinite)) {
      m.set(
        n[0], n[3], n[6], n[9],
        n[1], n[4], n[7], n[10],
        n[2], n[5], n[8], n[11],
        0,    0,    0,    1
      );
    }
    return m;
  };

  const fallbackHex = (filHexList && filHexList[0]) || "#00AE42";
  let slicerPalette = [];
  const projKey = Object.keys(zip).find((k) => k.toLowerCase().endsWith("project_settings.config"));
  if (projKey) {
    try {
      const ps = JSON.parse(dec.decode(zip[projKey]));
      if (Array.isArray(ps.filament_colour)) {
        slicerPalette = ps.filament_colour.map((c) => (typeof c === "string" && c.startsWith("#") ? c : fallbackHex));
      }
    } catch (_) {}
  }

  const objExtruder = new Map();       // objectId -> 0-based extruder
  const partExtruder = new Map();      // "parentObjId:partId" -> 0-based extruder
  const skipParts = new Set();         // "parentObjId:partId" for negative/modifier/blocker volumes
  const platesMeta = [];               // [{ id: number, name: string, keys: Set<"objId:instIdx"> }]
  const skipSubtypes = new Set(["negative_part", "modifier_part", "support_blocker", "support_enforcer"]);

  const msKey = Object.keys(zip).find((k) => k.toLowerCase().endsWith("model_settings.config"));
  if (msKey) {
    try {
      const msDoc = parser.parseFromString(dec.decode(zip[msKey]), "application/xml");
      const mObjs = msDoc.getElementsByTagName("object");
      for (let i = 0; i < mObjs.length; i++) {
        const mo = mObjs[i];
        const mid = mo.getAttribute("id") || "";
        let oExt = null;
        for (const ch of mo.children) {
          if (ch.tagName === "metadata" && ch.getAttribute("key") === "extruder") {
            const v = parseInt(ch.getAttribute("value"), 10);
            if (Number.isFinite(v) && v >= 1) oExt = v - 1;
          }
        }
        if (mid && oExt !== null) objExtruder.set(mid, oExt);
        const parts = mo.getElementsByTagName("part");
        for (let pi = 0; pi < parts.length; pi++) {
          const pt = parts[pi];
          const pid = pt.getAttribute("id") || "";
          const sub = (pt.getAttribute("subtype") || "").toLowerCase();
          if (mid && pid && skipSubtypes.has(sub)) {
            skipParts.add(`${mid}:${pid}`);
            continue;
          }
          let pExt = oExt;
          for (const ch of pt.children) {
            if (ch.tagName === "metadata" && ch.getAttribute("key") === "extruder") {
              const v = parseInt(ch.getAttribute("value"), 10);
              if (Number.isFinite(v) && v >= 1) pExt = v - 1;
            }
          }
          if (mid && pid && pExt !== null) partExtruder.set(`${mid}:${pid}`, pExt);
        }
      }

      const pNodes = msDoc.getElementsByTagName("plate");
      for (let i = 0; i < pNodes.length; i++) {
        const pn = pNodes[i];
        let plId = i + 1;
        let plName = "";
        for (const ch of pn.children) {
          if (ch.tagName === "metadata") {
            const k = ch.getAttribute("key");
            const v = ch.getAttribute("value") || "";
            if (k === "plater_id") { const n = parseInt(v, 10); if (Number.isFinite(n)) plId = n; }
            else if (k === "plater_name") plName = v.trim();
          }
        }
        const keys = new Set();
        const insts = pn.getElementsByTagName("model_instance");
        for (let ii = 0; ii < insts.length; ii++) {
          let oid = "", iid = "0";
          for (const ch of insts[ii].children) {
            if (ch.tagName === "metadata") {
              if (ch.getAttribute("key") === "object_id") oid = ch.getAttribute("value") || "";
              else if (ch.getAttribute("key") === "instance_id") iid = ch.getAttribute("value") || "0";
            }
          }
          if (oid) keys.add(`${oid}:${iid}`);
        }
        if (keys.size > 0) platesMeta.push({ id: plId, name: plName, keys });
      }
    } catch (_) {}
  }

  // First pass: collect build items grouped by plate
  const mainKey = modelFiles.find((k) => k.toLowerCase().endsWith("3dmodel.model"));
  const buildItems = []; // { plateIdx, ipath, oid, matrix }
  if (mainKey) {
    const mainNorm = mainKey.replace(/^\/+/, "");
    const mainDoc = parser.parseFromString(dec.decode(zip[mainKey]), "application/xml");
    const items = mainDoc.getElementsByTagName("item");
    const instCounts = new Map();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const oid = it.getAttribute("objectid") || "";
      const instIdx = instCounts.get(oid) || 0;
      instCounts.set(oid, instIdx + 1);
      const ipath = (it.getAttribute("p:path") || it.getAttribute("path") || mainNorm).replace(/^\/+/, "");
      const m = parseMat4(it.getAttribute("transform") || "");
      let plateIdx = 0;
      if (platesMeta.length > 0) {
        const key = `${oid}:${instIdx}`;
        const foundIdx = platesMeta.findIndex((pl) => pl.keys.has(key));
        plateIdx = foundIdx >= 0 ? foundIdx : 0;
      }
      buildItems.push({ plateIdx, ipath, oid, matrix: m });
    }
  }

  // Inspect used extruders & paint_color across a set of items to build the active color palette
  const collectPlateStats = (itemsSubset) => {
    const usedExts = new Set();
    let hasPaint = false;
    const walk = (filePath, oid, rootOid, depth, inheritedExt) => {
      if (depth > 8) return;
      if (depth > 0 && skipParts.has(`${rootOid}:${oid}`)) return;
      const obj = byFile.get(filePath)?.get(oid);
      if (!obj) return;
      const pKey = `${rootOid}:${oid}`;
      const curExt = partExtruder.has(pKey) ? partExtruder.get(pKey) : (objExtruder.has(oid) ? objExtruder.get(oid) : inheritedExt);
      if (obj.positions && obj.positions.length >= 9) {
        if (obj.hasPaint && obj.paintExts) {
          hasPaint = true;
          for (let i = 0; i < obj.paintExts.length; i++) {
            const pe = obj.paintExts[i];
            usedExts.add(pe >= 0 ? pe : (curExt ?? 0));
          }
        } else {
          usedExts.add(curExt ?? 0);
        }
      }
      for (const c of obj.components) walk(c.path, c.id, rootOid, depth + 1, curExt);
    };
    for (const bi of itemsSubset) walk(bi.ipath, bi.oid, bi.oid, 0, null);
    return { usedExts, hasPaint };
  };

  const resolveHex = (extIdx, usedExts, hasPaint) => {
    const idx = extIdx ?? 0;
    if (colorMode === "printed" && filHexList.length > 0) {
      // Single-color print override (e.g. printed purple PETG on a white MakerWorld profile)
      if (filHexList.length === 1 && usedExts.size <= 1 && !hasPaint) {
        return filHexList[0];
      }
      // Single-spool print on a single-extruder model even if project palette had a different slot 1 color
      if (filHexList.length === 1 && !hasPaint) {
        return filHexList[0];
      }
    }
    if (slicerPalette[idx]) return slicerPalette[idx];
    if (filHexList.length > 0) return filHexList[idx % filHexList.length];
    return fallbackHex;
  };

  const buildGroupForItems = (itemsSubset) => {
    const { usedExts, hasPaint } = collectPlateStats(itemsSubset);
    const matCache = new Map();
    const getMat = (hx) => {
      if (!matCache.has(hx)) {
        matCache.set(hx, new THREE.MeshStandardMaterial({
          color: new THREE.Color(hx),
          roughness: 0.38,
          metalness: 0.06,
          side: THREE.DoubleSide,
        }));
      }
      return matCache.get(hx);
    };
    let vColorMat = null;
    const getVColorMat = () => {
      if (!vColorMat) {
        vColorMat = new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.38,
          metalness: 0.06,
          side: THREE.DoubleSide,
        });
      }
      return vColorMat;
    };

    const grp = new THREE.Group();
    let added = 0;

    const addRec = (filePath, oid, rootOid, parentMat, depth, inheritedExt) => {
      if (depth > 8) return;
      if (depth > 0 && skipParts.has(`${rootOid}:${oid}`)) return;
      const obj = byFile.get(filePath)?.get(oid);
      if (!obj) return;
      const pKey = `${rootOid}:${oid}`;
      const curExt = partExtruder.has(pKey) ? partExtruder.get(pKey) : (objExtruder.has(oid) ? objExtruder.get(oid) : inheritedExt);

      if (obj.positions && obj.positions.length >= 9) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(obj.positions, 3));
        geo.computeVertexNormals();
        let mesh;
        if (obj.hasPaint && obj.paintExts) {
          const triCnt = obj.paintExts.length;
          const cols = new Float32Array(triCnt * 9);
          const rgbCache = new Map();
          const getRgb = (eIdx) => {
            if (!rgbCache.has(eIdx)) {
              const c = new THREE.Color(resolveHex(eIdx, usedExts, true));
              rgbCache.set(eIdx, [c.r, c.g, c.b]);
            }
            return rgbCache.get(eIdx);
          };
          const defExt = curExt ?? 0;
          for (let ti = 0; ti < triCnt; ti++) {
            const pe = obj.paintExts[ti];
            const rgb = getRgb(pe >= 0 ? pe : defExt);
            const off = ti * 9;
            cols[off]     = rgb[0]; cols[off + 1] = rgb[1]; cols[off + 2] = rgb[2];
            cols[off + 3] = rgb[0]; cols[off + 4] = rgb[1]; cols[off + 5] = rgb[2];
            cols[off + 6] = rgb[0]; cols[off + 7] = rgb[1]; cols[off + 8] = rgb[2];
          }
          geo.setAttribute("color", new THREE.BufferAttribute(cols, 3));
          mesh = new THREE.Mesh(geo, getVColorMat());
        } else {
          const hx = resolveHex(curExt, usedExts, false);
          mesh = new THREE.Mesh(geo, getMat(hx));
        }
        mesh.applyMatrix4(parentMat);
        grp.add(mesh);
        added++;
      }
      for (const c of obj.components) {
        const cm = parentMat.clone().multiply(parseMat4(c.transform));
        addRec(c.path, c.id, rootOid, cm, depth + 1, curExt);
      }
    };

    for (const bi of itemsSubset) addRec(bi.ipath, bi.oid, bi.oid, bi.matrix, 0, null);
    return { group: grp, meshCount: added };
  };

  // Build list of non-empty plates
  const plateEntries = [];
  if (platesMeta.length > 1 && buildItems.length > 0) {
    platesMeta.forEach((pl, idx) => {
      const subset = buildItems.filter((bi) => bi.plateIdx === idx);
      if (subset.length > 0) {
        plateEntries.push({ id: pl.id, name: pl.name || `Plate ${pl.id}`, items: subset });
      }
    });
  }

  if (plateEntries.length === 0) {
    // Single-plate or fallback direct mesh build
    const built = buildItems.length > 0 ? buildGroupForItems(buildItems) : { group: new THREE.Group(), meshCount: 0 };
    if (built.meshCount === 0) {
      const fallbackMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(fallbackHex), roughness: 0.38, metalness: 0.06, side: THREE.DoubleSide });
      for (const [, objs] of byFile) {
        for (const [, obj] of objs) {
          if (obj.positions && obj.positions.length >= 9) {
            const geo = new THREE.BufferGeometry();
            geo.setAttribute("position", new THREE.BufferAttribute(obj.positions, 3));
            geo.computeVertexNormals();
            built.group.add(new THREE.Mesh(geo, fallbackMat));
            built.meshCount++;
          }
        }
      }
    }
    if (built.meshCount === 0) throw new Error("No 3D triangles found inside .3mf");
    return {
      plates: [{ id: 1, name: "Plate 1", build: () => built.group }],
      buildAll: () => built.group,
    };
  }

  return {
    plates: plateEntries.map((pe) => ({
      id: pe.id,
      name: pe.name,
      build: () => buildGroupForItems(pe.items).group,
    })),
    buildAll: () => buildGroupForItems(buildItems).group,
  };
}

/* Parse Bambu G-code into shaded 3D volumetric extrusion tubes (OrcaSlicer look) or crisp lines for huge prints */
function parseGcodeToGeometry(text, filamentRgbList) {
  const lines = text.split(/\r?\n/);
  const segs = []; // { x1, y1, z1, x2, y2, z2, feat, tool }
  const layerSegEnds = [];
  const layerZ = [];

  let x = 0, y = 0, z = 0, e = 0;
  let absE = true;
  let feat = "other";
  let tool = 0;
  let gcodePaletteHex = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let curLayerHasSegs = false;

  const markLayer = (zVal) => {
    if (curLayerHasSegs) {
      layerSegEnds.push(segs.length);
      layerZ.push(zVal);
      curLayerHasSegs = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    if (ln[0] === ";") {
      if (ln.startsWith("; CHANGE_LAYER") || ln.startsWith(";LAYER_CHANGE")) markLayer(z);
      else if (ln.startsWith("; TYPE:")) feat = classifyFeature(ln.slice(7));
      else if (ln.startsWith(";TYPE:")) feat = classifyFeature(ln.slice(6));
      else if (ln.startsWith("; filament_colour =") || ln.startsWith(";filament_colour =")) {
        const rawCols = ln.split("=")[1] || "";
        const parsed = rawCols.split(/[;,]/).map((s) => s.trim()).filter((s) => /^#[0-9a-fA-F]{6}$/.test(s));
        if (parsed.length) gcodePaletteHex = parsed;
      }
      continue;
    }
    const semi = ln.indexOf(";");
    const cmdLine = semi >= 0 ? ln.slice(0, semi).trim() : ln;
    if (!cmdLine) continue;

    if (cmdLine === "M82") { absE = true; continue; }
    if (cmdLine === "M83") { absE = false; continue; }
    if (cmdLine.startsWith("M620 ")) {
      // Bambu AMS / multi-filament slot change: e.g. M620 S0A, M620 S1A (ignore S255 unload / S65535)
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
    if (!(cmdLine.startsWith("G0 ") || cmdLine.startsWith("G1 "))) continue;

    const isG1 = cmdLine[1] === "1";
    let nx = x, ny = y, nz = z, ne = e;
    let hasXY = false, hasE = false;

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
    }

    if (isG1 && hasXY && hasE && (ne > e + 1e-5)) {
      const dx = nx - x, dy = ny - y;
      if (dx * dx + dy * dy > 1e-6) {
        segs.push([x, y, z, nx, ny, nz, feat, tool]);
        if (nx < minX) minX = nx; if (nx > maxX) maxX = nx;
        if (ny < minY) minY = ny; if (ny > maxY) maxY = ny;
        if (nz < minZ) minZ = nz; if (nz > maxZ) maxZ = nz;
        curLayerHasSegs = true;
      }
    }
    x = nx; y = ny; z = nz; e = ne;
  }
  markLayer(z);

  const bounds = {
    minX: Number.isFinite(minX) ? minX : 0, maxX: Number.isFinite(maxX) ? maxX : 256,
    minY: Number.isFinite(minY) ? minY : 0, maxY: Number.isFinite(maxY) ? maxY : 256,
    minZ: Number.isFinite(minZ) ? minZ : 0, maxZ: Number.isFinite(maxZ) ? maxZ : 50,
  };

  const filCols = (filamentRgbList && filamentRgbList.length && (filamentRgbList.length === 1 || filamentRgbList.length >= gcodePaletteHex.length))
    ? filamentRgbList
    : (gcodePaletteHex.length ? gcodePaletteHex.map(hexToRgb01) : [[0.0, 0.68, 0.26]]);
  const nSegs = segs.length;

  // Build shaded 3D volumetric beads (6 triangles = 18 verts per segment: top + left wall + right wall)
  // Cap volumetric mode at 160k segments (~2.8M verts) so even giant multi-hour prints stay 60fps on Mac/iPhone!
  const useVolumetric = nSegs > 0 && nSegs <= 160000;
  if (useVolumetric) {
    const vertsPerSeg = 18;
    const pos = new Float32Array(nSegs * vertsPerSeg * 3);
    const nrm = new Float32Array(nSegs * vertsPerSeg * 3);
    const colFil = new Float32Array(nSegs * vertsPerSeg * 3);
    const colFeat = new Float32Array(nSegs * vertsPerSeg * 3);
    const colExt = new Float32Array(nSegs * vertsPerSeg * 3);
    const hw = 0.22; // half line width (~0.44mm bead)
    const hh = 0.20; // layer height (~0.20mm)

    let pOff = 0;
    const pushTri = (ax, ay, az, bx, by, bz, cx, cy, cz, nxv, nyv, nzv, cf, cfe, cex) => {
      pos[pOff] = ax; pos[pOff + 1] = ay; pos[pOff + 2] = az;
      pos[pOff + 3] = bx; pos[pOff + 4] = by; pos[pOff + 5] = bz;
      pos[pOff + 6] = cx; pos[pOff + 7] = cy; pos[pOff + 8] = cz;
      for (let m = 0; m < 9; m += 3) {
        nrm[pOff + m] = nxv; nrm[pOff + m + 1] = nyv; nrm[pOff + m + 2] = nzv;
        colFil[pOff + m] = cf[0]; colFil[pOff + m + 1] = cf[1]; colFil[pOff + m + 2] = cf[2];
        colFeat[pOff + m] = cfe[0]; colFeat[pOff + m + 1] = cfe[1]; colFeat[pOff + m + 2] = cfe[2];
        colExt[pOff + m] = cex[0]; colExt[pOff + m + 1] = cex[1]; colExt[pOff + m + 2] = cex[2];
      }
      pOff += 9;
    };

    for (let i = 0; i < nSegs; i++) {
      const [x1, y1, z1, x2, y2, z2, fKey, tIdx] = segs[i];
      // Three.js Y-up: (X, Z, -Y)
      const ax = x1, ay = z1, az = -y1;
      const bx = x2, by = z2, bz = -y2;
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz) || 1;
      // Perpendicular horizontal vector in XZ plane
      const px = (-dz / len) * hw;
      const pz = (dx / len) * hw;
      const sx = -dz / len, sz = dx / len;

      const cf = filCols[tIdx % filCols.length];
      const cfe = FEATURE_COLORS[fKey] || FEATURE_COLORS.other;
      const cex = EXTRUDER_COLORS[tIdx % EXTRUDER_COLORS.length];

      // Top face (normal +Y)
      const t1x = ax + px, t1z = az + pz, t2x = ax - px, t2z = az - pz;
      const t3x = bx + px, t3z = bz + pz, t4x = bx - px, t4z = bz - pz;
      pushTri(t1x, ay, t1z, t2x, ay, t2z, t3x, by, t3z, 0, 1, 0, cf, cfe, cex);
      pushTri(t2x, ay, t2z, t4x, by, t4z, t3x, by, t3z, 0, 1, 0, cf, cfe, cex);

      // Left side wall (normal +perp)
      const by1 = Math.max(0, ay - hh), by2 = Math.max(0, by - hh);
      pushTri(t1x, ay, t1z, t3x, by, t3z, t1x, by1, t1z, sx, 0.15, sz, cf, cfe, cex);
      pushTri(t3x, by, t3z, t3x, by2, t3z, t1x, by1, t1z, sx, 0.15, sz, cf, cfe, cex);

      // Right side wall (normal -perp)
      pushTri(t2x, ay, t2z, t2x, by1, t2z, t4x, by, t4z, -sx, 0.15, -sz, cf, cfe, cex);
      pushTri(t4x, by, t4z, t2x, by1, t2z, t4x, by2, t4z, -sx, 0.15, -sz, cf, cfe, cex);
    }

    return {
      isMesh: true,
      positions: pos,
      normals: nrm,
      colorsFilament: colFil,
      colorsFeature: colFeat,
      colorsExtruder: colExt,
      layerEnds: layerSegEnds.map((n) => n * vertsPerSeg),
      layerZ,
      bounds,
      segments: nSegs,
      paletteHex: gcodePaletteHex,
    };
  }

  // Fallback for ultra-massive >160k-segment prints: crisp line segments
  const pos = new Float32Array(nSegs * 6);
  const colFil = new Float32Array(nSegs * 6);
  const colFeat = new Float32Array(nSegs * 6);
  const colExt = new Float32Array(nSegs * 6);
  for (let i = 0; i < nSegs; i++) {
    const [x1, y1, z1, x2, y2, z2, fKey, tIdx] = segs[i];
    const o = i * 6;
    pos[o] = x1; pos[o + 1] = z1; pos[o + 2] = -y1;
    pos[o + 3] = x2; pos[o + 4] = z2; pos[o + 5] = -y2;
    const cf = filCols[tIdx % filCols.length];
    const cfe = FEATURE_COLORS[fKey] || FEATURE_COLORS.other;
    const cex = EXTRUDER_COLORS[tIdx % EXTRUDER_COLORS.length];
    for (let k = 0; k < 6; k += 3) {
      colFil[o + k] = cf[0]; colFil[o + k + 1] = cf[1]; colFil[o + k + 2] = cf[2];
      colFeat[o + k] = cfe[0]; colFeat[o + k + 1] = cfe[1]; colFeat[o + k + 2] = cfe[2];
      colExt[o + k] = cex[0]; colExt[o + k + 1] = cex[1]; colExt[o + k + 2] = cex[2];
    }
  }
  return {
    isMesh: false,
    positions: pos,
    normals: null,
    colorsFilament: colFil,
    colorsFeature: colFeat,
    colorsExtruder: colExt,
    layerEnds: layerSegEnds.map((n) => n * 2),
    layerZ,
    bounds,
    segments: nSegs,
    paletteHex: gcodePaletteHex,
  };
}

function buildX2DBedPlate(highlightPrinted = false, light = false) {
  const group = new THREE.Group();
  const size = 256;
  const plateGeo = new THREE.PlaneGeometry(size, size);
  const topPlate = new THREE.Mesh(
    plateGeo,
    new THREE.MeshStandardMaterial({
      color: highlightPrinted ? (light ? 0xdcfce7 : 0x132018) : (light ? 0xe2e8f0 : 0x131820),
      roughness: 0.9,
      metalness: 0.1,
      side: THREE.FrontSide,
    })
  );
  topPlate.rotation.x = -Math.PI / 2;
  topPlate.position.set(size / 2, -0.18, -size / 2);
  group.add(topPlate);

  // See-through ghost underside so orbiting under the bed inspects the bottom of the model
  const bottomPlate = new THREE.Mesh(
    plateGeo,
    new THREE.MeshBasicMaterial({
      color: highlightPrinted ? (light ? 0x86efac : 0x1e3a2a) : (light ? 0xcbd5e1 : 0x1e293b),
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.BackSide,
    })
  );
  bottomPlate.rotation.x = -Math.PI / 2;
  bottomPlate.position.set(size / 2, -0.18, -size / 2);
  group.add(bottomPlate);

  const grid = new THREE.GridHelper(size, 25, highlightPrinted ? (light ? 0x16a34a : 0x1f6f3f) : (light ? 0x94a3b8 : 0x334155), light ? 0xcbd5e1 : 0x1e2633);
  grid.position.set(size / 2, -0.05, -size / 2);
  group.add(grid);

  const barCol = highlightPrinted ? 0x36e875 : 0x00ae42;
  const frontBar = new THREE.Mesh(
    new THREE.BoxGeometry(size, 0.5, highlightPrinted ? 2.4 : 1.6),
    new THREE.MeshBasicMaterial({ color: barCol })
  );
  frontBar.position.set(size / 2, 0, 0.8);
  group.add(frontBar);

  if (highlightPrinted) {
    const edgeMat = new THREE.MeshBasicMaterial({ color: 0x36e875 });
    const backBar = new THREE.Mesh(new THREE.BoxGeometry(size, 0.5, 2.0), edgeMat);
    backBar.position.set(size / 2, 0, -size - 0.8);
    group.add(backBar);
    const leftBar = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.5, size + 3.2), edgeMat);
    leftBar.position.set(-0.8, 0, -size / 2);
    group.add(leftBar);
    const rightBar = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.5, size + 3.2), edgeMat);
    rightBar.position.set(size + 0.8, 0, -size / 2);
    group.add(rightBar);
  }
  return group;
}

export function mountBambu3DViewer(containerEl, opts) {
  const {
    vaultBase,
    token,
    printId,
    isLive = false,
    taskHint = "",
    gcodeHint = "",
    defaultColorHex = "#00AE42",
    filamentColors = [],
    currentLayer = 0,
    openSelectMenu = null,
  } = opts;

  const filHexList = (filamentColors && filamentColors.length) ? filamentColors : [defaultColorHex || "#00AE42"];
  const filRgbList = filHexList.map(hexToRgb01);
  const isLight = typeof opts?.light === "boolean"
    ? opts.light
    : Boolean(containerEl?.closest?.(".light-theme, .bh-light") || document.querySelector(".backdrop.light-theme, .bh-light"));
  const T = isLight ? {
    bg: "#EEF2F6",
    sceneBg: 0xeef2f6,
    barBg: "#FFFFFF",
    barBd: "rgba(15,23,42,0.12)",
    btnBg: "#F1F5F9",
    btnFg: "#0F172A",
    btnBd: "rgba(15,23,42,0.18)",
    muted: "#475569",
    text: "#0F172A",
    legendBg: "rgba(255,255,255,0.90)",
    legendBd: "rgba(15,23,42,0.14)",
    cubeBg: "rgba(241,245,249,0.95)",
    cubeBg2: "rgba(226,232,240,0.95)",
    cubeFg: "#1E293B",
    cubeBd: "rgba(100,116,139,0.45)",
    cubeTopBg: "rgba(22,163,74,0.18)",
    cubeTopFg: "#15803D",
    cubeBtmBg: "rgba(203,213,225,0.95)",
    cubeBtmFg: "#475569",
    isoBg: "rgba(255,255,255,0.92)",
    hintFg: "rgba(71,85,105,0.78)",
    playBg: "rgba(22,163,74,0.12)",
    playFg: "#15803D",
    hemiGround: 0xcbd5e1,
    hemiInt: 1.05,
  } : {
    bg: "#080A0D",
    sceneBg: 0x090b0f,
    barBg: "#111419",
    barBd: "rgba(255,255,255,0.08)",
    btnBg: "#191D24",
    btnFg: "#D8DFE8",
    btnBd: "rgba(255,255,255,0.14)",
    muted: "#9AA3B0",
    text: "#EEF2F6",
    legendBg: "rgba(14,16,19,0.84)",
    legendBd: "rgba(255,255,255,0.10)",
    cubeBg: "rgba(28,34,44,0.92)",
    cubeBg2: "rgba(24,30,40,0.92)",
    cubeFg: "#E2E8F0",
    cubeBd: "rgba(148,163,184,0.45)",
    cubeTopBg: "rgba(0,174,66,0.28)",
    cubeTopFg: "#36E875",
    cubeBtmBg: "rgba(20,25,33,0.92)",
    cubeBtmFg: "#94A3B8",
    isoBg: "rgba(21,24,29,0.88)",
    hintFg: "rgba(154,163,176,0.75)",
    playBg: "rgba(0,174,66,0.18)",
    playFg: "#36E875",
    hemiGround: 0x1e293b,
    hemiInt: 0.85,
  };

  let disposed = false;
  let rafId = 0;
  let needsRender = true;
  let playTimer = null;
  let activeObj = null;
  let activeGcodeObj = null;
  let gcodeParsed = null;
  let gcodeColorMode = "filament"; // Default to ACTUAL printed filament color!
  let wireframeOn = false;

  containerEl.innerHTML = `
    <div style="width:100%;height:100%;display:flex;flex-direction:column;position:relative;background:${T.bg};overflow:hidden;">
      <div id="v3-bar" style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;padding:6px 10px;background:${T.barBg};border-bottom:1px solid ${T.barBd};font-size:11px;z-index:3;">
        <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;" id="v3-modes">
          <span style="color:${T.muted};font-weight:600;">Loading 3D viewer…</span>
        </div>
        <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;" id="v3-tools">
          <button type="button" id="v3-plate" style="display:none;appearance:none;background:${T.btnBg};color:${T.btnFg};border:1px solid rgba(0,174,66,0.45);border-radius:3px;height:24px;padding:0 8px;font-size:11px;font-weight:700;cursor:pointer;"></button>
          <button type="button" id="v3-pcol" style="display:none;appearance:none;background:${T.btnBg};color:${T.btnFg};border:1px solid ${T.btnBd};border-radius:3px;height:24px;padding:0 8px;font-size:11px;font-weight:600;cursor:pointer;">Colors: Printed</button>
          <button type="button" id="v3-wire" style="display:none;appearance:none;background:${T.btnBg};color:${T.btnFg};border:1px solid ${T.btnBd};border-radius:3px;height:24px;padding:0 8px;font-size:11px;font-weight:600;cursor:pointer;">Wireframe</button>
          <button type="button" id="v3-colmode" style="display:none;appearance:none;background:${T.btnBg};color:${T.btnFg};border:1px solid ${T.btnBd};border-radius:3px;height:24px;padding:0 8px;font-size:11px;font-weight:600;cursor:pointer;">Color: Filament</button>
          <button type="button" id="v3-reset" style="appearance:none;background:${T.btnBg};color:${T.btnFg};border:1px solid ${T.btnBd};border-radius:3px;height:24px;padding:0 8px;font-size:11px;font-weight:600;cursor:pointer;">Reset View</button>
        </div>
      </div>

      <div id="v3-canvas-wrap" style="flex:1;min-height:0;position:relative;overflow:hidden;">
        <div id="v3-overlay" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:${T.muted};font-size:12px;pointer-events:none;z-index:2;text-align:center;padding:16px;">Loading WebGL scene…</div>
        <div id="v3-legend" style="display:none;position:absolute;left:10px;top:8px;z-index:2;background:${T.legendBg};border:1px solid ${T.legendBd};border-radius:3px;padding:5px 8px;font-size:10px;color:${T.btnFg};pointer-events:none;line-height:1.55;"></div>
        <div id="v3-cube-wrap" style="position:absolute;right:14px;top:12px;z-index:4;display:flex;flex-direction:column;align-items:center;gap:6px;user-select:none;">
          <div style="width:62px;height:62px;perspective:240px;">
            <div id="v3-cube" style="width:46px;height:46px;margin:8px;position:relative;transform-style:preserve-3d;">
              <button type="button" data-face="front"  style="position:absolute;inset:0;background:${T.cubeBg};color:${T.cubeFg};border:1px solid ${T.cubeBd};font-size:9px;font-weight:700;cursor:pointer;backface-visibility:hidden;transform:rotateY(0deg) translateZ(23px);">FRONT</button>
              <button type="button" data-face="back"   style="position:absolute;inset:0;background:${T.cubeBg};color:${T.cubeFg};border:1px solid ${T.cubeBd};font-size:9px;font-weight:700;cursor:pointer;backface-visibility:hidden;transform:rotateY(180deg) translateZ(23px);">BACK</button>
              <button type="button" data-face="right"  style="position:absolute;inset:0;background:${T.cubeBg2};color:${T.cubeFg};border:1px solid ${T.cubeBd};font-size:9px;font-weight:700;cursor:pointer;backface-visibility:hidden;transform:rotateY(90deg) translateZ(23px);">RIGHT</button>
              <button type="button" data-face="left"   style="position:absolute;inset:0;background:${T.cubeBg2};color:${T.cubeFg};border:1px solid ${T.cubeBd};font-size:9px;font-weight:700;cursor:pointer;backface-visibility:hidden;transform:rotateY(-90deg) translateZ(23px);">LEFT</button>
              <button type="button" data-face="top"    style="position:absolute;inset:0;background:${T.cubeTopBg};color:${T.cubeTopFg};border:1px solid rgba(0,174,66,0.65);font-size:9px;font-weight:800;cursor:pointer;backface-visibility:hidden;transform:rotateX(90deg) translateZ(23px);">TOP</button>
              <button type="button" data-face="bottom" style="position:absolute;inset:0;background:${T.cubeBtmBg};color:${T.cubeBtmFg};border:1px solid ${T.cubeBd};font-size:9px;font-weight:700;cursor:pointer;backface-visibility:hidden;transform:rotateX(-90deg) translateZ(23px);">BTM</button>
            </div>
          </div>
          <button type="button" id="v3-iso" style="appearance:none;background:${T.isoBg};color:${T.muted};border:1px solid ${T.btnBd};border-radius:3px;padding:1px 8px;font-size:9.5px;font-weight:700;cursor:pointer;">ISO</button>
        </div>
        <div id="v3-hint" style="position:absolute;right:10px;bottom:8px;z-index:2;font-size:10px;color:${T.hintFg};pointer-events:none;">Drag to orbit · Right-drag to pan · Scroll to zoom</div>
      </div>

      <div id="v3-scrubber" style="display:none;align-items:center;gap:8px;padding:6px 10px;background:${T.barBg};border-top:1px solid ${T.barBd};font-size:11px;font-variant-numeric:tabular-nums;z-index:3;">
        <button type="button" id="v3-play" style="appearance:none;background:${T.playBg};color:${T.playFg};border:1px solid rgba(0,174,66,0.45);border-radius:3px;height:24px;padding:0 9px;font-size:11px;font-weight:700;cursor:pointer;">▶ Play</button>
        <span id="v3-layer-lbl" style="color:${T.text};font-weight:700;min-width:115px;">Layer 0 / 0</span>
        <input type="range" id="v3-slider" min="1" max="1" value="1" style="flex:1;accent-color:#00AE42;cursor:pointer;" />
        <span id="v3-z-lbl" style="color:${T.muted};min-width:62px;text-align:right;">Z 0.0 mm</span>
      </div>
    </div>
  `;

  const wrap = containerEl.querySelector("#v3-canvas-wrap");
  const overlay = containerEl.querySelector("#v3-overlay");
  const modesEl = containerEl.querySelector("#v3-modes");
  const plateBtn = containerEl.querySelector("#v3-plate");
  const pcolBtn = containerEl.querySelector("#v3-pcol");
  const wireBtn = containerEl.querySelector("#v3-wire");
  const colBtn = containerEl.querySelector("#v3-colmode");
  const resetBtn = containerEl.querySelector("#v3-reset");
  const legendEl = containerEl.querySelector("#v3-legend");
  const scrubEl = containerEl.querySelector("#v3-scrubber");
  const sliderEl = containerEl.querySelector("#v3-slider");
  const layerLbl = containerEl.querySelector("#v3-layer-lbl");
  const zLbl = containerEl.querySelector("#v3-z-lbl");
  const playBtn = containerEl.querySelector("#v3-play");

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(T.sceneBg);

  const camera = new THREE.PerspectiveCamera(42, 1, 0.5, 4000);
  camera.position.set(128, 170, 190);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.domElement.style.display = "block";
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  wrap.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.target.set(128, 20, -128);

  // Studio lighting (key + fill + rim) so shaded filament beads & 3MF meshes pop like OrcaSlicer
  scene.add(new THREE.HemisphereLight(0xffffff, T.hemiGround, T.hemiInt));
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
  keyLight.position.set(220, 340, 200);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0xcbd5e1, 0.65);
  fillLight.position.set(-220, 180, 120);
  scene.add(fillLight);
  const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
  rimLight.position.set(-140, 160, -280);
  scene.add(rimLight);
  const underLight = new THREE.DirectionalLight(0xcbd5e1, 0.6);
  underLight.position.set(128, -260, -128);
  scene.add(underLight);

  const defaultBed = buildX2DBedPlate(false, isLight);
  scene.add(defaultBed);

  const resize = () => {
    if (disposed) return;
    const w = Math.max(100, wrap.clientWidth);
    const h = Math.max(100, wrap.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    requestRender(2);
  };
  const ro = new ResizeObserver(resize);

  const cubeEl = containerEl.querySelector("#v3-cube");
  const isoBtn = containerEl.querySelector("#v3-iso");
  const invMat = new THREE.Matrix4();
  const snapFace = (face) => {
    const t = controls.target.clone();
    const dist = Math.max(40, camera.position.distanceTo(t));
    const dirs = {
      front:  new THREE.Vector3(0, 0.001, 1),
      back:   new THREE.Vector3(0, 0.001, -1),
      right:  new THREE.Vector3(1, 0.001, 0),
      left:   new THREE.Vector3(-1, 0.001, 0),
      top:    new THREE.Vector3(0, 1, 0.001),
      bottom: new THREE.Vector3(0, -1, 0.001),
    };
    const d = dirs[face];
    if (!d) return;
    camera.position.copy(t).addScaledVector(d.normalize(), dist);
    controls.update();
  };
  // Make ViewCube directly rotatable by dragging (just like OrcaSlicer!), while a quick click snaps to the face
  let cubeDrag = null;
  let cubeMoved = false;
  const sph = new THREE.Spherical();
  const offsetVec = new THREE.Vector3();
  const onCubeMove = (ev) => {
    if (!cubeDrag) return;
    const dx = ev.clientX - cubeDrag.x;
    const dy = ev.clientY - cubeDrag.y;
    if (Math.hypot(ev.clientX - cubeDrag.sx, ev.clientY - cubeDrag.sy) > 4) cubeMoved = true;
    cubeDrag.x = ev.clientX;
    cubeDrag.y = ev.clientY;
    offsetVec.copy(camera.position).sub(controls.target);
    sph.setFromVector3(offsetVec);
    sph.theta -= dx * 0.012;
    sph.phi = Math.max(0.05, Math.min(Math.PI - 0.05, sph.phi - dy * 0.012));
    offsetVec.setFromSpherical(sph);
    camera.position.copy(controls.target).add(offsetVec);
    controls.update();
  };
  const onCubeUp = () => {
    if (!cubeDrag) return;
    cubeDrag = null;
    window.removeEventListener("pointermove", onCubeMove);
    window.removeEventListener("pointerup", onCubeUp);
  };
  cubeEl?.addEventListener("pointerdown", (ev) => {
    ev.stopPropagation();
    cubeMoved = false;
    cubeDrag = { x: ev.clientX, y: ev.clientY, sx: ev.clientX, sy: ev.clientY };
    window.addEventListener("pointermove", onCubeMove);
    window.addEventListener("pointerup", onCubeUp);
  });
  cubeEl?.querySelectorAll("[data-face]").forEach((btn) => {
    btn.style.cursor = "grab";
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (cubeMoved) { cubeMoved = false; return; }
      snapFace(btn.dataset.face);
    });
  });
  isoBtn?.addEventListener("click", () => {
    camera.position.copy(defaultCamPos);
    controls.target.copy(defaultTarget);
    controls.update();
    requestRender(4);
  });

  let lastCamKey = "";
  function animate() {
    rafId = 0;
    if (disposed) return;
    const damping = controls.update();
    const camKey = `${camera.position.x.toFixed(4)},${camera.position.y.toFixed(4)},${camera.position.z.toFixed(4)},${controls.target.x.toFixed(4)},${controls.target.y.toFixed(4)},${controls.target.z.toFixed(4)}`;
    if (needsRender || camKey !== lastCamKey) {
      needsRender = false;
      lastCamKey = camKey;
      if (cubeEl) {
        invMat.extractRotation(camera.matrixWorldInverse);
        const e = invMat.elements;
        const cssM = [
          e[0], -e[1], e[2], 0,
          -e[4], e[5], -e[6], 0,
          e[8], -e[9], e[10], 0,
          0, 0, 0, 1,
        ].map((n) => (Math.abs(n) < 1e-6 ? 0 : n.toFixed(5))).join(",");
        cubeEl.style.transform = `translateZ(-23px) matrix3d(${cssM})`;
      }
      renderer.render(scene, camera);
    }
    if (damping || needsRender) kickLoop();
  }
  function kickLoop() {
    if (disposed || rafId) return;
    rafId = requestAnimationFrame(animate);
  }
  function requestRender() {
    needsRender = true;
    kickLoop();
  }
  controls.addEventListener("change", requestRender);
  ro.observe(wrap);
  resize();

  let defaultCamPos = new THREE.Vector3(128, 170, 190);
  let defaultTarget = new THREE.Vector3(128, 20, -128);

  const frameBox = (box) => {
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const maxDim = Math.max(size.x, size.y, size.z, 35);
    const dist = maxDim * 1.65;
    defaultTarget.copy(center);
    defaultCamPos.set(center.x + dist * 0.72, center.y + dist * 0.62, center.z + dist * 0.85);
    camera.position.copy(defaultCamPos);
    controls.target.copy(defaultTarget);
    controls.update();
    requestRender(4);
  };

  resetBtn.addEventListener("click", () => {
    camera.position.copy(defaultCamPos);
    controls.target.copy(defaultTarget);
    controls.update();
  });

  const stopPlay = () => {
    if (playTimer) { clearInterval(playTimer); playTimer = null; }
    playBtn.textContent = "▶ Play";
  };

  const clearSceneObj = () => {
    stopPlay();
    if (activeObj) {
      scene.remove(activeObj);
      activeObj.traverse?.((ch) => {
        if (ch.geometry) ch.geometry.dispose();
        if (ch.material) {
          if (Array.isArray(ch.material)) ch.material.forEach((m) => m.dispose());
          else ch.material.dispose();
        }
      });
      activeObj = null;
      activeGcodeObj = null;
    }
  };

  const authHeaders = token ? { Authorization: `Bearer ${token}` } : {};
  const qs = isLive ? `?task=${encodeURIComponent(taskHint)}&gcode=${encodeURIComponent(gcodeHint)}` : "";
  const pidPath = isLive ? "live" : encodeURIComponent(String(printId));

  const updateLegend = () => {
    if (gcodeColorMode === "filament") {
      const showHexes = (gcodeParsed?.paletteHex && gcodeParsed.paletteHex.length) ? gcodeParsed.paletteHex : filHexList;
      legendEl.innerHTML = showHexes.map((hx, i) =>
        `<div><span style="display:inline-block;width:8px;height:8px;background:${hx};border:1px solid rgba(255,255,255,0.35);border-radius:1px;margin-right:5px;"></span>Printed Filament${showHexes.length > 1 ? ` #${i + 1}` : ""}</div>`
      ).join("");
    } else if (gcodeColorMode === "feature") {
      legendEl.innerHTML = `
        <div><span style="display:inline-block;width:8px;height:8px;background:#FF8C1A;border-radius:1px;margin-right:5px;"></span>Outer Wall</div>
        <div><span style="display:inline-block;width:8px;height:8px;background:#F5C430;border-radius:1px;margin-right:5px;"></span>Inner Wall</div>
        <div><span style="display:inline-block;width:8px;height:8px;background:#E05252;border-radius:1px;margin-right:5px;"></span>Infill</div>
        <div><span style="display:inline-block;width:8px;height:8px;background:#38BDF8;border-radius:1px;margin-right:5px;"></span>Top / Bottom</div>
        <div><span style="display:inline-block;width:8px;height:8px;background:#00AE42;border-radius:1px;margin-right:5px;"></span>Support</div>`;
    } else {
      legendEl.innerHTML = `
        <div><span style="display:inline-block;width:8px;height:8px;background:#00AE42;border-radius:1px;margin-right:5px;"></span>Left Nozzle (T0)</div>
        <div><span style="display:inline-block;width:8px;height:8px;background:#38BDF8;border-radius:1px;margin-right:5px;"></span>Right Nozzle (T1)</div>`;
    }
  };

  const setLayer = (layerNum) => {
    if (!gcodeParsed || !activeGcodeObj) return;
    const tot = gcodeParsed.layerEnds.length;
    const clamped = Math.max(1, Math.min(tot, layerNum));
    sliderEl.value = String(clamped);
    activeGcodeObj.geometry.setDrawRange(0, gcodeParsed.layerEnds[clamped - 1] || 0);
    const zVal = gcodeParsed.layerZ[clamped - 1] ?? 0;
    layerLbl.textContent = `Layer ${clamped} / ${tot}`;
    zLbl.textContent = `Z ${Number(zVal).toFixed(2)} mm`;
    requestRender(2);
  };

  sliderEl.addEventListener("input", () => { stopPlay(); setLayer(parseInt(sliderEl.value, 10)); });

  playBtn.addEventListener("click", () => {
    if (!gcodeParsed) return;
    if (playTimer) { stopPlay(); return; }
    const tot = gcodeParsed.layerEnds.length;
    let cur = parseInt(sliderEl.value, 10);
    if (cur >= tot) cur = 1;
    playBtn.textContent = "⏸ Pause";
    const step = Math.max(1, Math.round(tot / 120));
    playTimer = setInterval(() => {
      if (disposed) { stopPlay(); return; }
      cur += step;
      if (cur >= tot) { setLayer(tot); stopPlay(); return; }
      setLayer(cur);
    }, 45);
  });

  colBtn.addEventListener("click", () => {
    if (!gcodeParsed || !activeGcodeObj) return;
    const order = ["filament", "feature", "extruder"];
    gcodeColorMode = order[(order.indexOf(gcodeColorMode) + 1) % order.length];
    const lbls = { filament: "Color: Filament", feature: "Color: Feature", extruder: "Color: Extruder" };
    colBtn.textContent = lbls[gcodeColorMode];
    const attr = gcodeColorMode === "filament"
      ? gcodeParsed.colorsFilament
      : (gcodeColorMode === "feature" ? gcodeParsed.colorsFeature : gcodeParsed.colorsExtruder);
    activeGcodeObj.geometry.setAttribute("color", new THREE.BufferAttribute(attr, 3));
    activeGcodeObj.geometry.attributes.color.needsUpdate = true;
    updateLegend();
    requestRender(2);
  });

  wireBtn.addEventListener("click", () => {
    wireframeOn = !wireframeOn;
    wireBtn.style.borderColor = wireframeOn ? "rgba(0,174,66,0.55)" : "rgba(255,255,255,0.14)";
    wireBtn.style.color = wireframeOn ? "#36E875" : "#D8DFE8";
    if (activeObj) {
      activeObj.traverse?.((ch) => {
        if (ch.isMesh && ch.material) {
          const mats = Array.isArray(ch.material) ? ch.material : [ch.material];
          mats.forEach((m) => { m.wireframe = wireframeOn; });
        }
      });
      requestRender(2);
    }
  });

  let loadSeq = 0;
  let activeAbort = null;
  let prepareColorMode = "printed";
  let last3mfBuf = null;
  let last3mfKind = null;
  let printedPlateHint = null;
  let selectedPlateIdx = 0; // 0..plates.length-1, or -1 for All Plates
  let parsed3mf = null;

  const abortActiveLoad = () => {
    loadSeq++;
    if (activeAbort) { try { activeAbort.abort(); } catch (_) {} activeAbort = null; }
  };

  const countGroupTris = (root) => {
    let tris = 0;
    root.traverse?.((ch) => {
      if (ch.isMesh && ch.geometry?.attributes?.position) {
        tris += ch.geometry.attributes.position.count / 3;
      }
    });
    return tris;
  };

  const renderPreparedPlate = () => {
    if (!parsed3mf) return;
    clearSceneObj();
    const plates = parsed3mf.plates;
    const isAll = selectedPlateIdx === -1 && plates.length > 1;
    const rootWrapper = new THREE.Group();

    if (isAll) {
      defaultBed.visible = false;
      const cols = Math.ceil(Math.sqrt(plates.length));
      const pitch = 290; // 256mm bed + 34mm clean gap between plates
      plates.forEach((pl, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const offX = col * pitch;
        const offZ = -row * pitch;
        const isPrinted = Boolean(printedPlateHint && pl.id === printedPlateHint);

        const cell = new THREE.Group();
        cell.position.set(offX, 0, offZ);
        cell.add(buildX2DBedPlate(isPrinted));

        const obj = pl.build();
        const objWrap = new THREE.Group();
        obj.rotation.x = -Math.PI / 2;
        if (wireframeOn) {
          obj.traverse((ch) => { if (ch.isMesh && ch.material) ch.material.wireframe = true; });
        }
        objWrap.add(obj);
        objWrap.updateMatrixWorld(true);
        const pbox = new THREE.Box3().setFromObject(objWrap);
        const pcenter = new THREE.Vector3();
        pbox.getCenter(pcenter);
        objWrap.position.set(128 - pcenter.x, -pbox.min.y, -128 - pcenter.z);
        cell.add(objWrap);
        rootWrapper.add(cell);
      });
    } else {
      defaultBed.visible = true;
      const obj = plates[Math.max(0, Math.min(plates.length - 1, selectedPlateIdx))].build();
      obj.rotation.x = -Math.PI / 2;
      if (wireframeOn) {
        obj.traverse((ch) => { if (ch.isMesh && ch.material) ch.material.wireframe = true; });
      }
      rootWrapper.add(obj);
      rootWrapper.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(rootWrapper);
      const center = new THREE.Vector3();
      box.getCenter(center);
      rootWrapper.position.set(128 - center.x, -box.min.y, -128 - center.z);
    }

    scene.add(rootWrapper);
    activeObj = rootWrapper;
    rootWrapper.updateMatrixWorld(true);
    frameBox(new THREE.Box3().setFromObject(rootWrapper));
    if (plates.length > 1) {
      plateBtn.style.display = "inline-block";
      if (isAll) {
        plateBtn.textContent = `Plate: All (${plates.length}) ▾`;
      } else {
        const curPl = plates[selectedPlateIdx];
        const isPrinted = printedPlateHint && curPl.id === printedPlateHint;
        const shortNm = curPl.name.length > 18 ? curPl.name.slice(0, 18) + "…" : curPl.name;
        plateBtn.textContent = `Plate ${curPl.id}/${plates.length}${isPrinted ? " ★" : ""}: ${shortNm} ▾`;
      }
    } else {
      plateBtn.style.display = "none";
    }
    pcolBtn.style.display = "inline-block";
    pcolBtn.textContent = prepareColorMode === "printed" ? "Colors: Printed" : "Colors: Project";
    overlay.style.display = "none";
    requestRender(4);
  };

  plateBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (!parsed3mf || parsed3mf.plates.length <= 1) return;
    if (typeof openSelectMenu === "function") {
      const opts = parsed3mf.plates.map((pl, idx) => {
        const isPrinted = printedPlateHint && pl.id === printedPlateHint;
        return {
          value: String(idx),
          label: `Plate ${pl.id}: ${pl.name}${isPrinted ? " ★ (Printed)" : ""}`,
        };
      });
      opts.push({ value: "-1", label: `All Plates (${parsed3mf.plates.length})` });
      openSelectMenu(ev.currentTarget, opts, String(selectedPlateIdx), (val) => {
        selectedPlateIdx = parseInt(val, 10);
        renderPreparedPlate();
      });
    } else {
      if (selectedPlateIdx === -1) selectedPlateIdx = 0;
      else if (selectedPlateIdx + 1 < parsed3mf.plates.length) selectedPlateIdx++;
      else selectedPlateIdx = -1;
      renderPreparedPlate();
    }
  });

  pcolBtn.addEventListener("click", () => {
    if (!last3mfBuf) return;
    prepareColorMode = prepareColorMode === "printed" ? "project" : "printed";
    parsed3mf = parseBambu3MF(last3mfBuf, filHexList, prepareColorMode);
    renderPreparedPlate();
  });

  const pickDefaultPlateIdx = (plates) => {
    if (plates.length <= 1) return 0;
    if (printedPlateHint) {
      const hit = plates.findIndex((pl) => pl.id === printedPlateHint);
      if (hit >= 0) return hit;
    }
    const mHint = String(taskHint || "").match(/plate[_\s-]?(\d+)/i);
    if (mHint) {
      const want = parseInt(mHint[1], 10);
      const hit = plates.findIndex((pl) => pl.id === want);
      if (hit >= 0) return hit;
    }
    const cleanTask = String(taskHint || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (cleanTask.length >= 4) {
      const hit = plates.findIndex((pl) => {
        const cn = String(pl.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
        return cn.length >= 4 && (cleanTask.includes(cn) || cn.includes(cleanTask));
      });
      if (hit >= 0) return hit;
    }
    return 0;
  };

  const loadPrepare3MF = async (kind = "master") => {
    abortActiveLoad();
    const mySeq = loadSeq;
    const ac = new AbortController();
    activeAbort = ac;
    clearSceneObj();
    scrubEl.style.display = "none";
    legendEl.style.display = "none";
    colBtn.style.display = "none";
    plateBtn.style.display = "none";
    pcolBtn.style.display = "none";
    wireBtn.style.display = "inline-block";
    overlay.style.display = "flex";
    overlay.textContent = "Downloading .3mf to browser GPU…";
    try {
      let buf = (last3mfBuf && last3mfKind === kind) ? last3mfBuf : null;
      if (!buf) {
        const sep = qs ? "&" : "?";
        const res = await fetch(`${vaultBase}/api/raw3mf/${pidPath}${qs}${sep}kind=${kind}`, { headers: authHeaders, signal: ac.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        buf = await res.arrayBuffer();
        if (disposed || mySeq !== loadSeq) return;
        last3mfBuf = buf;
        last3mfKind = kind;
      }
      overlay.textContent = "Building shaded 3D mesh on your GPU…";
      await new Promise((r) => setTimeout(r, 10));
      if (disposed || mySeq !== loadSeq) return;

      parsed3mf = parseBambu3MF(buf, filHexList, prepareColorMode);
      selectedPlateIdx = pickDefaultPlateIdx(parsed3mf.plates);
      renderPreparedPlate();
    } catch (err) {
      if (err?.name === "AbortError" || disposed || mySeq !== loadSeq) return;
      overlay.style.display = "flex";
      overlay.textContent = `3D Prepare view unavailable: ${err?.message || err}`;
    }
  };

  const loadGcodePreview = async () => {
    abortActiveLoad();
    const mySeq = loadSeq;
    const ac = new AbortController();
    activeAbort = ac;
    clearSceneObj();
    defaultBed.visible = true;
    wireBtn.style.display = "none";
    plateBtn.style.display = "none";
    pcolBtn.style.display = "none";
    overlay.style.display = "flex";
    overlay.textContent = "Streaming gzipped G-code to browser GPU…";
    try {
      const res = await fetch(`${vaultBase}/api/rawgcode/${pidPath}${qs}`, { headers: authHeaders, signal: ac.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (disposed || mySeq !== loadSeq) return;
      overlay.textContent = "Building 3D shaded extrusion beads…";
      await new Promise((r) => setTimeout(r, 15));
      if (disposed) return;

      gcodeParsed = parseGcodeToGeometry(text, filRgbList);
      if (!gcodeParsed.segments) throw new Error("No extrusion moves found in G-code");

      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(gcodeParsed.positions, 3));
      const cAttr = gcodeColorMode === "filament"
        ? gcodeParsed.colorsFilament
        : (gcodeColorMode === "feature" ? gcodeParsed.colorsFeature : gcodeParsed.colorsExtruder);
      geo.setAttribute("color", new THREE.BufferAttribute(cAttr, 3));

      let obj;
      if (gcodeParsed.isMesh) {
        geo.setAttribute("normal", new THREE.BufferAttribute(gcodeParsed.normals, 3));
        const mat = new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.42,
          metalness: 0.05,
          side: THREE.DoubleSide,
        });
        obj = new THREE.Mesh(geo, mat);
      } else {
        const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.92 });
        obj = new THREE.LineSegments(geo, mat);
      }

      scene.add(obj);
      activeObj = obj;
      activeGcodeObj = obj;

      const totLayers = gcodeParsed.layerEnds.length;
      sliderEl.min = "1";
      sliderEl.max = String(Math.max(1, totLayers));
      const startLayer = (isLive && currentLayer > 0) ? Math.min(currentLayer, totLayers) : totLayers;
      setLayer(startLayer);

      const b = gcodeParsed.bounds;
      frameBox(new THREE.Box3(
        new THREE.Vector3(b.minX, b.minZ, -b.maxY),
        new THREE.Vector3(b.maxX, b.maxZ, -b.minY)
      ));

      updateLegend();
      scrubEl.style.display = "flex";
      legendEl.style.display = "block";
      colBtn.style.display = "inline-block";
      overlay.style.display = "none";
    } catch (err) {
      if (err?.name === "AbortError" || disposed || mySeq !== loadSeq) return;
      overlay.style.display = "flex";
      overlay.textContent = `Sliced G-Code preview unavailable: ${err?.message || err}`;
    }
  };

  (async () => {
    try {
      const res = await fetch(`${vaultBase}/api/viewer-meta/${pidPath}${qs}`, { headers: authHeaders });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const meta = await res.json();
      if (disposed) return;
      printedPlateHint = Number.isFinite(Number(meta.printed_plate)) ? Number(meta.printed_plate) : null;

      const btns = [];
      if (meta.has_master) btns.push({ k: "prepare", lbl: "Prepare (3D Model)" });
      if (meta.has_gcode) btns.push({ k: "gcode", lbl: "Preview (Sliced G-Code)" });
      if (!btns.length && meta.archive_name) btns.push({ k: "prepare_arch", lbl: "3D Model" });

      if (!btns.length) {
        modesEl.innerHTML = `<span style="color:${T.muted};">No .3mf or .gcode available for this print</span>`;
        overlay.textContent = "Drop a .3mf in the 3MF Project tab (or ~/Bambu Projects) to enable 3D view.";
        return;
      }

      let curMode = (isLive && meta.has_gcode) ? "gcode" : btns[0].k;
      const renderModeBtns = () => {
        modesEl.innerHTML = btns.map((b) => `
          <button type="button" data-vm="${b.k}" style="appearance:none;border-radius:3px;height:24px;padding:0 9px;font-size:11px;font-weight:700;cursor:pointer;${
            curMode === b.k
              ? `background:${T.playBg};border:1px solid rgba(0,174,66,0.55);color:${T.playFg};`
              : `background:${T.btnBg};border:1px solid ${T.btnBd};color:${T.muted};`
          }">${b.lbl}</button>
        `).join("");
        modesEl.querySelectorAll("[data-vm]").forEach((btn) => {
          btn.addEventListener("click", () => {
            curMode = btn.dataset.vm;
            renderModeBtns();
            if (curMode === "gcode") loadGcodePreview();
            else if (curMode === "prepare") loadPrepare3MF("master");
            else loadPrepare3MF("archive");
          });
        });
      };

      renderModeBtns();
      if (curMode === "gcode") loadGcodePreview();
      else if (curMode === "prepare") loadPrepare3MF("master");
      else loadPrepare3MF("archive");
    } catch (err) {
      if (disposed) return;
      overlay.textContent = `Could not contact Project Vault: ${err?.message || err}`;
    }
  })();

  return () => {
    disposed = true;
    abortActiveLoad();
    stopPlay();
    cancelAnimationFrame(rafId);
    ro.disconnect();
    clearSceneObj();
    scene.traverse?.((ch) => {
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) {
        if (Array.isArray(ch.material)) ch.material.forEach((m) => m.dispose());
        else ch.material.dispose();
      }
    });
    controls.dispose();
    renderer.dispose();
    if (typeof renderer.forceContextLoss === "function") renderer.forceContextLoss();
  };
}
