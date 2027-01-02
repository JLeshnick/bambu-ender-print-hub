/* Asset manifest and frame-selection helpers for the Ender 3 S1 Plus sprites.
 * Defaults to realistic WebP sprites; switches to crisp vector SVG drawings
 * when Artwork Style is toggled to Vector SVG on the System tab.
 */

export const ENDER_BED_MM = Object.freeze({ x: 300, y: 300, z: 300 });

function _useVectorArt() {
  try { return globalThis.localStorage?.getItem("bh_x2d_vector_art_v1") === "1"; } catch (_) { return false; }
}

function _ext(fileName) {
  return _useVectorArt() ? fileName.replace(/\.webp$/i, ".svg") : fileName;
}

export const ENDER_ASSETS = Object.freeze({
  empty: Object.freeze({ file: "ender-empty.webp", w: 419, h: 588 }),
  toolhead: Object.freeze({ file: "ender-toolhead.webp", w: 201, h: 180 }),
  xy: Object.freeze({
    w: 429,
    h: 588,
    frames: Object.freeze([
      "ender-xy-0.webp",
      "ender-xy-1.webp",
      "ender-xy-2.webp",
      "ender-xy-3.webp",
      "ender-xy-4.webp",
      "ender-xy-5.webp",
    ]),
  }),
  z: Object.freeze({
    w: 420,
    h: 588,
    frames: Object.freeze([
      "ender-z-0.webp",
      "ender-z-1.webp",
      "ender-z-2.webp",
      "ender-z-3.webp",
      "ender-z-4.webp",
      "ender-z-5.webp",
    ]),
  }),
});

export const DEFAULT_ASSETS_BASE = "/local/bambu-hub/assets";

export function enderAssetUrl(fileName, basePath = DEFAULT_ASSETS_BASE) {
  const cleanBase = String(basePath || DEFAULT_ASSETS_BASE).replace(/\/+$/, "");
  const cleanFile = _ext(String(fileName || "").replace(/^\/+/, ""));
  return `${cleanBase}/${cleanFile}`;
}

export function enderZFrameIndex(progressPct) {
  const p = Number(progressPct);
  if (!Number.isFinite(p) || p <= 0) return 0;
  if (p >= 100) return ENDER_ASSETS.z.frames.length - 1;
  return Math.min(
    ENDER_ASSETS.z.frames.length - 1,
    Math.floor((p / 100) * ENDER_ASSETS.z.frames.length)
  );
}

export function enderXyFrameIndex(xMm, maxX = ENDER_BED_MM.x) {
  const x = Number(xMm);
  const span = Number(maxX) > 0 ? Number(maxX) : ENDER_BED_MM.x;
  if (!Number.isFinite(x) || x <= 0) return 0;
  if (x >= span) return ENDER_ASSETS.xy.frames.length - 1;
  return Math.min(
    ENDER_ASSETS.xy.frames.length - 1,
    Math.round((x / span) * (ENDER_ASSETS.xy.frames.length - 1))
  );
}

export function enderZFrameUrl(progressPct, basePath = DEFAULT_ASSETS_BASE) {
  return enderAssetUrl(ENDER_ASSETS.z.frames[enderZFrameIndex(progressPct)], basePath);
}

export function enderXyFrameUrl(xMm, basePath = DEFAULT_ASSETS_BASE, maxX = ENDER_BED_MM.x) {
  return enderAssetUrl(ENDER_ASSETS.xy.frames[enderXyFrameIndex(xMm, maxX)], basePath);
}

export function allEnderAssetFiles() {
  return [
    ENDER_ASSETS.empty.file,
    ENDER_ASSETS.toolhead.file,
    ...ENDER_ASSETS.xy.frames,
    ...ENDER_ASSETS.z.frames,
  ];
}
