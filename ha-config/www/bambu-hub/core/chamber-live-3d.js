/* Lightweight client-side Three.js front-view chamber preview renderer.
 * Fetches the active print's cached G-code from Project Vault once per print,
 * slices it to the real current layer, lowers the build plate by layerZ, and
 * exports a crisp transparent PNG for compositing inside the X2D SVG chamber.
 * Zero CPU/RAM load on the Pi; zero continuous WebGL animation loop.
 */

let _THREE = null;
let _renderer = null;
let _scene = null;
let _camera = null;
let _plateGroup = null;
let _modelObj = null;
let _lastKey = "";
let _parsed = null;
let _lastRenderedSig = "";
let _lastDataUrl = null;
let _inFlightKey = "";

const CANVAS_W = 470;
const CANVAS_H = 588;
const CHAMBER_SVG_Y = 708;
const CAM_POS = { x: 128, y: 60, z: 585 };
const CAM_LOOK = { x: 128, y: -58, z: -128 };
const CAM_FOV_DEG = 34;
// Shifts plate y=0 (active top layer at bed center z=-128) up onto the nozzle tip pixel
// of chamber-toolhead.webp (local y=170 -> SVG y=886 -> canvas y=178).
const NOZZLE_TIP_Y = 28;
const MAX_VISUAL_DROP_MM = 228;
let _lastCurZ = 0;

/**
 * Pure perspective projection of the build plate top surface (center plane z=-128)
 * into X2D hero SVG Y coordinates, keeping the SVG Z-height gauge locked to the 3D bed.
 */
export function projectChamberBedSvgY(zMm = 0) {
  const z = Math.max(0, Number(zMm) || 0);
  const wy = NOZZLE_TIP_Y - Math.min(MAX_VISUAL_DROP_MM, z);
  const wz = -128;
  const fx = CAM_LOOK.x - CAM_POS.x;
  const fy = CAM_LOOK.y - CAM_POS.y;
  const fz = CAM_LOOK.z - CAM_POS.z;
  const fl = Math.hypot(fx, fy, fz);
  const fnx = fx / fl, fny = fy / fl, fnz = fz / fl;
  const rx = -fnz, rz = fnx;
  const rl = Math.hypot(rx, rz);
  const rnx = rx / rl, rnz = rz / rl;
  const uy = rnz * fnx - rnx * fnz;
  const uz = rnx * fny;
  const py = wy - CAM_POS.y;
  const pz = wz - CAM_POS.z;
  const vy = py * uy + pz * uz;
  const vz = py * fny + pz * fnz;
  const t = Math.tan(((CAM_FOV_DEG * Math.PI) / 180) / 2);
  const ndcY = vy / (vz * t);
  const canvasY = (0.5 - ndcY * 0.5) * CANVAS_H;
  return CHAMBER_SVG_Y + canvasY;
}

async function ensureThree() {
  if (_THREE) return _THREE;
  _THREE = await import("/local/vendor/three/three.module.min.js");
  return _THREE;
}

function hexToRgb01(THREE, hex) {
  try {
    const c = new THREE.Color(hex || "#00AE42");
    // Lift pitch-black/matte-black filaments slightly to deep charcoal so
    // studio lighting and layer contours remain readable against the dark chamber.
    const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    if (lum < 0.045) {
      const lift = 0.055 - lum;
      return [
        Math.min(1, c.r + lift),
        Math.min(1, c.g + lift * 1.02),
        Math.min(1, c.b + lift * 1.08),
      ];
    }
    return [c.r, c.g, c.b];
  } catch (_) {
    return [0, 0.68, 0.26];
  }
}

function makePeiTexture(THREE) {
  try {
    const size = 256;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    // Warm matte-bronze Bambu textured PEI base matching chamber-z-*.webp
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, "#7E6949");
    grad.addColorStop(0.55, "#8E7755");
    grad.addColorStop(1, "#9B8360");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    // Fine deterministic PEI powder-coat grain
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 4200; i++) {
      const x = Math.floor(rand() * size);
      const y = Math.floor(rand() * size);
      const bright = rand() > 0.5;
      ctx.fillStyle = bright ? "rgba(235,214,176,0.12)" : "rgba(42,32,18,0.14)";
      ctx.fillRect(x, y, 2, 2);
    }
    // Subtle Bambu PEI perimeter silkscreen line & corner marks
    ctx.strokeStyle = "rgba(232, 224, 206, 0.26)";
    ctx.lineWidth = 2;
    ctx.strokeRect(10, 10, size - 20, size - 20);
    // Front edge wipe-zone / calibration tick accents
    ctx.fillStyle = "rgba(240, 232, 214, 0.32)";
    ctx.fillRect(size * 0.38, size - 14, size * 0.24, 3);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  } catch (_) {
    return null;
  }
}

function buildPlate(THREE) {
  const grp = new THREE.Group();
  const peiTex = makePeiTexture(THREE);

  // Textured warm-bronze PEI magnetic spring-steel sheet (256x256mm)
  const plateGeo = new THREE.BoxGeometry(256, 2.2, 256);
  const plateMat = new THREE.MeshStandardMaterial({
    color: peiTex ? 0xffffff : 0x8e7755,
    map: peiTex || null,
    roughness: 0.78,
    metalness: 0.22,
  });
  const plate = new THREE.Mesh(plateGeo, plateMat);
  plate.position.set(128, -1.1, -128);
  grp.add(plate);

  // Small front-center PEI pull tab (matches realistic Bambu PEI plate lip)
  const tabGeo = new THREE.BoxGeometry(44, 2.0, 7);
  const tabMat = new THREE.MeshStandardMaterial({
    color: 0x9b8360,
    roughness: 0.72,
    metalness: 0.25,
  });
  const tab = new THREE.Mesh(tabGeo, tabMat);
  tab.position.set(128, -1.2, 3.0);
  grp.add(tab);

  // Clean light-gray aluminum bed carriage frame (matches chamber-z-*.webp)
  const frameGeo = new THREE.BoxGeometry(256, 11.5, 256);
  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x9ea5ae,
    roughness: 0.46,
    metalness: 0.32,
  });
  const frame = new THREE.Mesh(frameGeo, frameMat);
  frame.position.set(128, -8.0, -128);
  grp.add(frame);

  // Subtle brighter top-front bevel highlight on the aluminum carriage
  const bevelGeo = new THREE.BoxGeometry(256, 1.8, 2.0);
  const bevelMat = new THREE.MeshStandardMaterial({
    color: 0xc2c8d0,
    roughness: 0.35,
    metalness: 0.42,
  });
  const bevel = new THREE.Mesh(bevelGeo, bevelMat);
  bevel.position.set(128, -2.9, 2.8);
  grp.add(bevel);

  // Dark recessed heated-bed under-pan
  const panGeo = new THREE.BoxGeometry(246, 5.5, 246);
  const panMat = new THREE.MeshStandardMaterial({
    color: 0x2f343b,
    roughness: 0.7,
    metalness: 0.25,
  });
  const pan = new THREE.Mesh(panGeo, panMat);
  pan.position.set(128, -16.2, -128);
  grp.add(pan);

  // Two dark front leveling knobs under the carriage (matches realistic plate)
  const knobGeo = new THREE.CylinderGeometry(11, 11, 6.5, 16);
  const knobMat = new THREE.MeshStandardMaterial({
    color: 0x262a30,
    roughness: 0.65,
    metalness: 0.35,
  });
  for (const kx of [34, 222]) {
    const knob = new THREE.Mesh(knobGeo, knobMat);
    knob.position.set(kx, -17.5, -16);
    grp.add(knob);
  }

  // Symmetric left & right Z-leadscrew mounting arms + collars aligned dead-on the X2D front leadscrews
  // (223px from center in the 470px chamber overlay => ±140mm at z=-10 from camera z=585)
  const bracketMat = new THREE.MeshStandardMaterial({
    color: 0x353a42,
    roughness: 0.58,
    metalness: 0.45,
  });
  const collarMat = new THREE.MeshStandardMaterial({
    color: 0x262a30,
    roughness: 0.5,
    metalness: 0.55,
  });
  const armGeo = new THREE.BoxGeometry(14, 9.5, 18);
  const collarGeo = new THREE.CylinderGeometry(7.8, 7.8, 14.5, 16);
  for (const side of [-1, 1]) {
    const arm = new THREE.Mesh(armGeo, bracketMat);
    arm.position.set(side < 0 ? -6.0 : 262.0, -8.2, -10);
    grp.add(arm);
    const collar = new THREE.Mesh(collarGeo, collarMat);
    collar.position.set(side < 0 ? -12.0 : 268.0, -8.2, -10);
    grp.add(collar);
  }
  // Back-center Z-leadscrew bracket + collar aligned to the rear center leadscrew (x=128)
  const rearArm = new THREE.Mesh(new THREE.BoxGeometry(18, 9.5, 14), bracketMat);
  rearArm.position.set(128, -8.2, -261);
  grp.add(rearArm);
  const rearCollar = new THREE.Mesh(collarGeo, collarMat);
  rearCollar.position.set(128, -8.2, -267);
  grp.add(rearCollar);

  return grp;
}

function ensureScene(THREE) {
  if (_renderer) return;
  const canvas = document.createElement("canvas");
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;

  _renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
    powerPreference: "low-power",
  });
  _renderer.setPixelRatio(2); // crisp on high-density screens
  _renderer.setSize(CANVAS_W, CANVAS_H, false);
  _renderer.setClearColor(0x000000, 0);

  _scene = new THREE.Scene();

  // Front-facing slight downward camera centered dead-on x=128 (aligns with center Z-screw at x=525)
  // At z=585 with 470x588 aspect, visible width at front edge is 286mm (±143mm), so the 256mm bed
  // + symmetric Z-leadscrew collars at ±136mm align directly onto both front Z-leadscrews.
  _camera = new THREE.PerspectiveCamera(CAM_FOV_DEG, CANVAS_W / CANVAS_H, 1, 2000);
  _camera.position.set(CAM_POS.x, CAM_POS.y, CAM_POS.z);
  _camera.lookAt(CAM_LOOK.x, CAM_LOOK.y, CAM_LOOK.z);

  // Clean chamber studio lighting with crisp rim highlight for dark filaments
  _scene.add(new THREE.AmbientLight(0xffffff, 0.8));
  const key = new THREE.DirectionalLight(0xfffaf0, 1.0);
  key.position.set(190, 260, 240);
  _scene.add(key);
  const fill = new THREE.DirectionalLight(0xdbeafe, 0.5);
  fill.position.set(-140, 120, 160);
  _scene.add(fill);
  const rim = new THREE.DirectionalLight(0xeef4ff, 0.58);
  rim.position.set(128, 160, -260);
  _scene.add(rim);

  _plateGroup = new THREE.Group();
  _plateGroup.add(buildPlate(THREE));
  _scene.add(_plateGroup);
}

function parseGcodeCompact(THREE, text, fallbackColorsHex = []) {
  const lines = text.split(/\r?\n/);
  const segs = [];
  const layerSegEnds = [];
  const layerZ = [];

  let x = 0, y = 0, z = 0, e = 0;
  let absE = true;
  let tool = 0;
  let gcodePaletteHex = [];
  let minZ = Infinity, maxZ = -Infinity;
  let curLayerHas = false;
  let curLayerZ = 0;

  const markLayer = () => {
    if (curLayerHas) {
      layerSegEnds.push(segs.length);
      layerZ.push(curLayerZ);
      curLayerHas = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    if (ln[0] === ";") {
      if (ln.startsWith("; CHANGE_LAYER") || ln.startsWith(";LAYER_CHANGE")) markLayer();
      else if (ln.startsWith("; filament_colour =") || ln.startsWith(";filament_colour =")) {
        const raw = ln.split("=")[1] || "";
        const parsed = raw.split(/[;,]/).map((s) => s.trim()).filter((s) => /^#[0-9a-fA-F]{6}$/.test(s));
        if (parsed.length) gcodePaletteHex = parsed;
      }
      continue;
    }
    const semi = ln.indexOf(";");
    const cmd = semi >= 0 ? ln.slice(0, semi).trim() : ln;
    if (!cmd) continue;
    if (cmd === "M82") { absE = true; continue; }
    if (cmd === "M83") { absE = false; continue; }
    if (cmd.startsWith("M620 ")) {
      const mS = cmd.match(/\bS(\d+)/);
      if (mS) {
        const si = parseInt(mS[1], 10);
        if (Number.isFinite(si) && si >= 0 && si < 16) tool = si;
      }
      continue;
    }
    if (cmd[0] === "T" && cmd.length <= 4) {
      const ti = parseInt(cmd.slice(1), 10);
      if (Number.isFinite(ti) && ti >= 0 && ti < 16) tool = ti;
      continue;
    }
    if (cmd.startsWith("G92")) {
      const mE = cmd.match(/E(-?\d*\.?\d+)/);
      if (mE) e = parseFloat(mE[1]);
      continue;
    }
    if (!(cmd.startsWith("G0 ") || cmd.startsWith("G1 "))) continue;

    let nx = x, ny = y, nz = z, ne = e;
    let hasMove = false, hasE = false;
    const parts = cmd.split(/\s+/);
    for (let k = 1; k < parts.length; k++) {
      const p = parts[k];
      const ch = p[0];
      const val = parseFloat(p.slice(1));
      if (!Number.isFinite(val)) continue;
      if (ch === "X") { nx = val; hasMove = true; }
      else if (ch === "Y") { ny = val; hasMove = true; }
      else if (ch === "Z") { nz = val; }
      else if (ch === "E") { ne = val; hasE = true; }
    }
    const dE = hasE ? (absE ? ne - e : ne) : 0;
    if (hasMove && hasE && dE > 0.0005 && nz <= 270) {
      // Skip prime purge line right at front/left edge outside typical view? Keep all on plate
      segs.push([x, y, z, nx, ny, nz, tool]);
      if (nz < minZ) minZ = nz;
      if (nz > maxZ) maxZ = nz;
      curLayerZ = nz;
      curLayerHas = true;
    }
    x = nx; y = ny; z = nz;
    if (hasE) e = absE ? ne : e + ne;
  }
  markLayer();

  if (!segs.length) return null;

  const usedTools = new Set();
  for (let i = 0; i < segs.length; i++) usedTools.add(segs[i][6]);
  const isMultiColor = usedTools.size > 1 && gcodePaletteHex.length > 1;

  // Prefer live printed filament colors for single-color prints or when full multi-color list is known;
  // never let a 1-color active_tray hint flatten a multi-color G-code's embedded palette.
  const useFallbackCols = Boolean(
    Array.isArray(fallbackColorsHex) && fallbackColorsHex.length &&
    (!isMultiColor || fallbackColorsHex.length >= gcodePaletteHex.length)
  );
  const paletteHex = useFallbackCols
    ? fallbackColorsHex
    : (gcodePaletteHex.length ? gcodePaletteHex : ["#00AE42"]);
  const paletteRgb = paletteHex.map((hx) => hexToRgb01(THREE, hx));

  // Build volumetric vertical ribbon quads for solid 3D look on mobile GPU.
  // Keep geometry compact: above 40,000 segments, join consecutive connected segments
  // instead of dropping them (dropping leaves see-through gaps in the walls).
  const maxSegs = 40000;
  const stride = segs.length > maxSegs ? Math.ceil(segs.length / maxSegs) : 1;

  const keptSegs = [];
  const keptLayerEnds = [];
  let sIdx = 0;
  for (let l = 0; l < layerSegEnds.length; l++) {
    const end = layerSegEnds[l];
    while (sIdx < end) {
      const first = segs[sIdx];
      let last = first;
      let k = 1;
      while (k < stride && sIdx + k < end) {
        const nxt = segs[sIdx + k];
        if (nxt[0] !== last[3] || nxt[1] !== last[4] || nxt[6] !== first[6]) break;
        last = nxt;
        k += 1;
      }
      keptSegs.push(k === 1 ? first : [first[0], first[1], first[2], last[3], last[4], last[5], first[6]]);
      sIdx += k;
    }
    keptLayerEnds.push(keptSegs.length);
  }

  const N = keptSegs.length;
  // 1 vertical extrusion bead quad (2 tris = 6 verts) per segment
  const vertsPerSeg = 6;
  const pos = new Float32Array(N * vertsPerSeg * 3);
  const col = new Float32Array(N * vertsPerSeg * 3);
  const nrm = new Float32Array(N * vertsPerSeg * 3);
  // Beads must be at least one layer tall, or thick layers show horizontal gaps
  const layerH = layerZ.length > 1 ? (layerZ[layerZ.length - 1] - layerZ[0]) / (layerZ.length - 1) : 0.2;
  const hh = Math.max(0.28, layerH);
  let o = 0;

  for (let i = 0; i < N; i++) {
    const [x1, y1, z1, x2, y2, z2, t] = keptSegs[i];
    const rgb = paletteRgb[t % paletteRgb.length] || paletteRgb[0];
    // Bambu G-code coords: X right (0..256), Y back (0..256 -> -Z), Z up (Y)
    const ax = x1, ay = z1, az = -y1;
    const bx = x2, by = z2, bz = -y2;
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;

    // Quad from bottom (ay-hh) to top (ay+hh*0.35)
    const yLo = -hh * 0.75;
    const yHi = hh * 0.35;
    const pts = [
      [ax, ay + yLo, az], [bx, by + yLo, bz], [bx, by + yHi, bz],
      [ax, ay + yLo, az], [bx, by + yHi, bz], [ax, ay + yHi, az],
    ];
    for (let v = 0; v < 6; v++) {
      pos[o] = pts[v][0];
      pos[o + 1] = pts[v][1];
      pos[o + 2] = pts[v][2];
      col[o] = rgb[0];
      col[o + 1] = rgb[1];
      col[o + 2] = rgb[2];
      nrm[o] = nx;
      nrm[o + 1] = 0.15;
      nrm[o + 2] = nz;
      o += 3;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.45,
    metalness: 0.08,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  return {
    obj: mesh,
    layerEnds: keptLayerEnds.map((n) => n * vertsPerSeg),
    layerZ,
    maxZ: Number.isFinite(maxZ) ? maxZ : 0,
    totalLayers: keptLayerEnds.length,
  };
}

function getVaultBase() {
  try {
    if (window.location.hostname.endsWith(".ts.net")) {
      return `${window.location.protocol}//${window.location.hostname}:8443`;
    }
    return `${window.location.protocol}//${window.location.hostname}:8124`;
  } catch (_) {
    return "";
  }
}

function getHaToken(hass) {
  return hass?.auth?.data?.access_token || "";
}

/**
 * Returns a cached transparent PNG dataURL of the real active print sliced to
 * its exact current layer (or triggers an async load and invokes onReady()).
 */
let _retryAfterMs = 0;
let _retryAttempts = 0;
const _MAX_LIVE_RETRIES = 5;
const _SNAP_STORAGE_NAME = "bh_live_3d_snap_v2";
const _META_STORAGE_NAME = "bh_live_3d_meta_v1";

function _readCachedMeta(jobKey) {
  if (!jobKey) return null;
  for (const store of [() => localStorage, () => sessionStorage]) {
    try {
      const raw = store().getItem(_META_STORAGE_NAME);
      if (!raw) continue;
      const obj = JSON.parse(raw);
      if (obj && obj.jobKey === jobKey && Number(obj.maxZ) > 0) return obj;
    } catch (_) {}
  }
  return null;
}

function _writeCachedMeta(jobKey, totalLayers, maxZ, curZ) {
  if (!jobKey || !(Number(maxZ) > 0)) return;
  const payload = JSON.stringify({ jobKey, totalLayers: Number(totalLayers) || 0, maxZ: Number(maxZ), curZ: Number(curZ) || 0 });
  try { localStorage.setItem(_META_STORAGE_NAME, payload); } catch (_) {}
  try { sessionStorage.setItem(_META_STORAGE_NAME, payload); } catch (_) {}
}

function _readCachedSnap(jobKey) {
  if (!jobKey) return null;
  for (const store of [() => localStorage, () => sessionStorage]) {
    try {
      const raw = store().getItem(_SNAP_STORAGE_NAME);
      if (!raw) continue;
      const obj = JSON.parse(raw);
      if (obj && obj.jobKey === jobKey && typeof obj.url === "string" && obj.url.startsWith("data:image/png;")) {
        return obj.url;
      }
    } catch (_) {}
  }
  return null;
}

function _writeCachedSnap(jobKey, url) {
  if (!jobKey || !url || url.length >= 400000) return;
  const payload = JSON.stringify({ jobKey, url });
  try { localStorage.setItem(_SNAP_STORAGE_NAME, payload); } catch (_) {}
  try { sessionStorage.setItem(_SNAP_STORAGE_NAME, payload); } catch (_) {}
}

export function getLiveChamber3DPreview({ hass, printId = "live", taskName, gcodeFile, currentLayer, totalLayers, progress, filamentColors, isFinished, onReady }) {
  const rawPid = String(printId || "live");
  const pid = rawPid.toLowerCase() === "live" ? "live" : rawPid;
  const colKey = Array.isArray(filamentColors) && filamentColors.length ? filamentColors.join(",") : "";
  const jobKey = `${pid}|${taskName || ""}`;
  const key = `${pid}|${taskName || ""}|${gcodeFile || ""}|${colKey}`;
  if (pid === "live" && (!taskName && !gcodeFile)) return null;

  const isRetryDue = key === _lastKey && !_parsed && _retryAttempts > 0 && _retryAttempts < _MAX_LIVE_RETRIES && Date.now() >= _retryAfterMs;
  if ((key !== _lastKey || isRetryDue) && key !== _inFlightKey) {
    if (key !== _lastKey) {
      _retryAttempts = 0;
      _retryAfterMs = 0;
    }
    _inFlightKey = key;
    _lastRenderedSig = "";
    (async () => {
      try {
        const THREE = await ensureThree();
        ensureScene(THREE);
        const vaultBase = getVaultBase();
        const tok = getHaToken(hass);
        const qs = new URLSearchParams();
        if (taskName) qs.set("task", taskName);
        if (gcodeFile) qs.set("gcode", gcodeFile);
        const qStr = qs.toString();
        const url = `${vaultBase}/api/rawgcode/${encodeURIComponent(pid)}${qStr ? `?${qStr}` : ""}`;
        const res = await fetch(url, {
          headers: tok ? { Authorization: `Bearer ${tok}` } : {},
          cache: String(pid).toLowerCase() === "live" ? "no-store" : "default",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        const parsed = parseGcodeCompact(THREE, text, filamentColors);
        if (!parsed) throw new Error("Empty G-code");

        if (_modelObj) {
          _plateGroup.remove(_modelObj);
          _modelObj.geometry?.dispose?.();
          _modelObj.material?.dispose?.();
        }
        _modelObj = parsed.obj;
        _plateGroup.add(_modelObj);
        _parsed = parsed;
        _lastKey = key;
        _retryAttempts = 0;
        _retryAfterMs = 0;
        _lastRenderedSig = "";
        if (typeof onReady === "function") onReady({ ok: true, key, totalLayers: parsed.totalLayers, maxZ: parsed.maxZ });
      } catch (err) {
        // Leave _parsed null so UI falls back to Benchy spritesheet and retry with backoff (VAULT-4 / VAULT-20)
        _lastKey = key;
        _parsed = null;
        _retryAttempts += 1;
        const delayMs = Math.min(30000, 5000 * Math.pow(2, _retryAttempts - 1));
        _retryAfterMs = Date.now() + delayMs;
        console.debug("[chamber-live-3d] fallback to spritesheet:", err?.message || err);
        if (typeof onReady === "function") onReady({ ok: false, key, error: String(err?.message || err) });
      } finally {
        _inFlightKey = "";
      }
    })();
    return _readCachedSnap(jobKey);
  }

  if (!_parsed || !_modelObj || !_renderer || key !== _lastKey) return _readCachedSnap(jobKey);

  // Determine exact layer to show
  const tot = _parsed.totalLayers || 1;
  let targetLayer = tot;
  if (!isFinished) {
    if (Number(currentLayer) > 0 && Number(totalLayers) > 0) {
      targetLayer = Math.round((Number(currentLayer) / Number(totalLayers)) * tot);
    } else if (Number(progress) > 0) {
      targetLayer = Math.round((Math.min(100, Math.max(0, Number(progress))) / 100) * tot);
    } else {
      targetLayer = 1;
    }
  }
  targetLayer = Math.max(1, Math.min(tot, targetLayer));

  const sig = `${key}|L${targetLayer}|F${isFinished ? 1 : 0}`;
  if (sig === _lastRenderedSig && _lastDataUrl) return _lastDataUrl;

  // Slice geometry cleanly to exact active layer
  _modelObj.geometry.setDrawRange(0, _parsed.layerEnds[targetLayer - 1] || 0);

  // Position build plate so active top layer sits flush against the toolhead nozzle tip.
  const zMm = _parsed.layerZ[targetLayer - 1] ?? 0;
  _lastCurZ = zMm;
  const plateY = isFinished
    ? NOZZLE_TIP_Y - Math.min(MAX_VISUAL_DROP_MM, Math.max(76, zMm + 48))
    : NOZZLE_TIP_Y - Math.min(MAX_VISUAL_DROP_MM, zMm);
  _plateGroup.position.set(0, plateY, 0);

  _renderer.render(_scene, _camera);
  _lastDataUrl = _renderer.domElement.toDataURL("image/png");
  _lastRenderedSig = sig;
  _writeCachedSnap(jobKey, _lastDataUrl);
  _writeCachedMeta(jobKey, _parsed.totalLayers, _parsed.maxZ, zMm);
  return _lastDataUrl;
}

export function getLiveChamber3DMeta(printId = "LIVE", taskName = "", gcodeFile = "") {
  const rawPid = String(printId || "live");
  const pid = rawPid.toLowerCase() === "live" ? "live" : rawPid;
  const prefix = `${pid}|${taskName || ""}|${gcodeFile || ""}|`;
  if (_lastKey.startsWith(prefix) && _parsed) {
    return {
      loaded: true,
      loading: false,
      failed: false,
      key: _lastKey,
      totalLayers: _parsed.totalLayers,
      maxZ: _parsed.maxZ,
      curZ: _lastCurZ,
    };
  }
  const jobKey = `${pid}|${taskName || ""}`;
  const cached = _readCachedMeta(jobKey);
  if (cached) {
    return {
      loaded: true,
      cached: true,
      loading: Boolean(_inFlightKey && _inFlightKey.startsWith(prefix)),
      failed: false,
      key: jobKey,
      totalLayers: cached.totalLayers,
      maxZ: cached.maxZ,
      curZ: cached.curZ,
    };
  }
  const loading = Boolean(_inFlightKey && _inFlightKey.startsWith(prefix));
  const failed = Boolean(!loading && _lastKey.startsWith(prefix) && !_parsed && _retryAttempts > 0);
  return { loaded: false, loading, failed, key: prefix };
}
