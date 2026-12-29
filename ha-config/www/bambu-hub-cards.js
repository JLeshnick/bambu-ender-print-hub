/* Bambu Hub Custom Lovelace UI Suite — ES Module Bootstrapper */
(async () => {
  const bootUrl = new URL(import.meta.url);
  const ver = bootUrl.searchParams.get("v") || "";
  const suffix = bootUrl.searchParams.get("suffix") || "";
  window._bambuHubBoot = { ver, suffix, distFallback: false };
  const qs = suffix ? `?suffix=${encodeURIComponent(suffix)}` : "";
  if (ver) {
    const distUrl = `./bambu-hub-dist/v${encodeURIComponent(ver)}/index.js${qs}`;
    try {
      await import(distUrl);
      return;
    } catch (err) {
      window._bambuHubBoot.distFallback = true;
      console.error("[bambu-hub] Failed to load dist bundle, falling back:", distUrl, err);
    }
  }
  const srcQs = ver ? `?v=${encodeURIComponent(ver)}${suffix ? `&suffix=${encodeURIComponent(suffix)}` : ""}` : qs;
  await import(`./bambu-hub/index.js${srcQs}`);
})();
