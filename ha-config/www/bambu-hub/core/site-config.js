/* Per-install settings for the dashboard. Written by ./setup.py; re-run it to change them.
 * Everything here is served to the browser without login, so never add tokens or passwords.
 */
const DEFAULTS = {
  printers: ["bambu", "ender"],
  bambuPrefix: "x2d_00m00a000000000",
  moonrakerUrl: "http://192.168.1.20:7125",
  mainsailUrl: "http://192.168.1.20",
  tempUnit: "°F",
};

// Tests and the local UI harness pin their own values through this global.
export const SITE = Object.freeze({ ...DEFAULTS, ...(globalThis.__BAMBU_HUB_SITE__ || {}) });

export const HAS_BAMBU = SITE.printers.includes("bambu");
export const HAS_ENDER = SITE.printers.includes("ender");
export const TEMP_UNIT = SITE.tempUnit === "°C" ? "°C" : "°F";
export const IS_CELSIUS = TEMP_UNIT === "°C";
