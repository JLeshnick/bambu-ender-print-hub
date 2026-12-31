/* Lightweight client-side Three.js front-view chamber preview renderer.
 * Fetches the active print's cached G-code from Project Vault once per print,
 * slices it to the real current layer, lowers the build plate by layerZ, and
 * exports a crisp transparent PNG for compositing inside the X2D SVG chamber.
 * Zero CPU/RAM load on print-pi; zero continuous WebGL animation loop.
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

const CANVAS_W = 442;
const CANVAS_H = 588;

async function ensureThree() {
  if (_THREE) return _THREE;
  _THREE = await import("/local/vendor/three/three.module.min.js");
  return _THREE;
}

function hexToRgb01(THREE, hex) {
  try {
    const c = new THREE.Color(hex || "#00AE42");
    return [c.r, c.g, c.b];
  } catch (_) {
    return [0, 0.68, 0.26];
  }
}

function buildPlate(THREE) {
  const grp = new THREE.Group();
  // Dark-gold textured PEI top sheet (256x256mm)
  const plateGeo = new THREE.BoxGeometry(256, 3.2, 256);
  const plateMat = new THREE.MeshStandardMaterial({
    color: 0x8f7a52,
    roughness: 0.62,
    metalness: 0.35,
  });
  const plate = new THREE.Mesh(plateGeo, plateMat);
  plate.position.set(128, -1.6, -128);
  grp.add(plate);

  // Dark aluminum bed carriage underneath
  const baseGeo = new THREE.BoxGeometry(262, 10, 260);
  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x4b5158,
    roughness: 0.55,
    metalness: 0.55,
  });
  const base = new THREE.Mesh(baseGeo, baseMat);
  base.position.set(128, -8.2, -128);
  grp.add(base);

  // Subtle front edge trim
  const trimGeo = new THREE.BoxGeometry(256, 2.2, 2.2);
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x9aa3ad,
    roughness: 0.4,
    metalness: 0.7,
  });
  const trim = new THREE.Mesh(trimGeo, trimMat);
  trim.position.set(128, -1.6, 0.4);
  grp.add(trim);

  // Subtle build area grid lines on top
  const grid = new THREE.GridHelper(240, 6, 0xb8a378, 0x6b5c40);
  grid.position.set(128, 0.15, -128);
  if (grid.material) {
    grid.material.transparent = true;
    grid.material.opacity = 0.28;
  }
  grp.add(grid);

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

  // Front-facing slight downward camera looking right into the X2D chamber
  _camera = new THREE.PerspectiveCamera(34, CANVAS_W / CANVAS_H, 1, 2000);
  // Look straight down the X center (128), slightly above the nozzle plane (y=28)
  _camera.position.set(128, 56, 468);
  _camera.lookAt(128, -62, -128);

  // Clean chamber studio lighting
  _scene.add(new THREE.AmbientLight(0xffffff, 0.72));
  const key = new THREE.DirectionalLight(0xfffaf0, 0.95);
  key.position.set(190, 260, 240);
  _scene.add(key);
  const fill = new THREE.DirectionalLight(0xdbeafe, 0.45);
  fill.position.set(-140, 120, 160);
  _scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffffff, 0.28);
  rim.position.set(128, -40, -240);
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

  const markLayer = (zVal) => {
    if (curLayerHas) {
      layerSegEnds.push(segs.length);
      layerZ.push(zVal);
      curLayerHas = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    if (ln[0] === ";") {
      if (ln.startsWith("; CHANGE_LAYER") || ln.startsWith(";LAYER_CHANGE")) markLayer(z);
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
      curLayerHas = true;
    }
    x = nx; y = ny; z = nz;
    if (hasE) e = absE ? ne : e + ne;
  }
  markLayer(z);

  if (!segs.length) return null;

  // Prefer live printed filament colors when provided, else G-code embedded palette
  const paletteHex = (Array.isArray(fallbackColorsHex) && fallbackColorsHex.length)
    ? fallbackColorsHex
    : (gcodePaletteHex.length ? gcodePaletteHex : ["#00AE42"]);
  const paletteRgb = paletteHex.map((hx) => hexToRgb01(THREE, hx));

  // Build volumetric vertical ribbon quads for solid 3D look on mobile GPU
  // Keep geometry compact: stride only if > 55,000 segments
  const maxSegs = 55000;
  const stride = segs.length > maxSegs ? Math.ceil(segs.length / maxSegs) : 1;
  const useQuads = segs.length / stride <= 40000;

  const keptSegs = [];
  const keptLayerEnds = [];
  let sIdx = 0;
  for (let l = 0; l < layerSegEnds.length; l++) {
    const end = layerSegEnds[l];
    while (sIdx < end) {
      keptSegs.push(segs[sIdx]);
      sIdx += stride;
    }
    keptLayerEnds.push(keptSegs.length);
  }

  const N = keptSegs.length;
  if (useQuads) {
    // 1 vertical extrusion bead quad (2 tris = 6 verts) per segment
    const vertsPerSeg = 6;
    const pos = new Float32Array(N * vertsPerSeg * 3);
    const col = new Float32Array(N * vertsPerSeg * 3);
    const nrm = new Float32Array(N * vertsPerSeg * 3);
    const hh = 0.28 * Math.min(3, stride);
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
  } else {
    const pos = new Float32Array(N * 6);
    const col = new Float32Array(N * 6);
    let o = 0;
    for (let i = 0; i < N; i++) {
      const [x1, y1, z1, x2, y2, z2, t] = keptSegs[i];
      const rgb = paletteRgb[t % paletteRgb.length] || paletteRgb[0];
      pos[o] = x1; pos[o + 1] = z1; pos[o + 2] = -y1;
      pos[o + 3] = x2; pos[o + 4] = z2; pos[o + 5] = -y2;
      col[o] = rgb[0]; col[o + 1] = rgb[1]; col[o + 2] = rgb[2];
      col[o + 3] = rgb[0]; col[o + 4] = rgb[1]; col[o + 5] = rgb[2];
      o += 6;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true });
    const linesObj = new THREE.LineSegments(geo, mat);
    return {
      obj: linesObj,
      layerEnds: keptLayerEnds.map((n) => n * 2),
      layerZ,
      maxZ: Number.isFinite(maxZ) ? maxZ : 0,
      totalLayers: keptLayerEnds.length,
    };
  }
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

export function getLiveChamber3DPreview({ hass, printId = "live", taskName, gcodeFile, currentLayer, totalLayers, progress, filamentColors, isFinished, onReady }) {
  const rawPid = String(printId || "live");
  const pid = rawPid.toLowerCase() === "live" ? "live" : rawPid;
  const key = `${pid}|${taskName || ""}|${gcodeFile || ""}`;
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
        const res = await fetch(url, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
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
    return null;
  }

  if (!_parsed || !_modelObj || !_renderer || key !== _lastKey) return null;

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

  // Position build plate so active top layer sits cleanly under the nozzle!
  // Nozzle tip sits near y=0 in our scene camera framing; finished print lowers slightly for presentation.
  const zMm = _parsed.layerZ[targetLayer - 1] ?? 0;
  const maxVisualDrop = 165;
  const plateY = isFinished
    ? -Math.min(maxVisualDrop, Math.max(48, zMm + 22))
    : -Math.min(maxVisualDrop, zMm);
  _plateGroup.position.set(0, plateY, 0);

  _renderer.render(_scene, _camera);
  _lastDataUrl = _renderer.domElement.toDataURL("image/png");
  _lastRenderedSig = sig;
  return _lastDataUrl;
}

export function getLiveChamber3DMeta(printId = "LIVE", taskName = "", gcodeFile = "") {
  const key = `${String(printId || "LIVE")}|${taskName || ""}|${gcodeFile || ""}`;
  if (key === _lastKey && _parsed) {
    return { loaded: true, key, totalLayers: _parsed.totalLayers, maxZ: _parsed.maxZ };
  }
  return { loaded: false, key };
}
