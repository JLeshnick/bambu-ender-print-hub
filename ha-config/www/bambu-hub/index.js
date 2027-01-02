import { BambuAmsGraphicCard } from "./cards/ams-graphic.js";
import { BambuTelemetryExplorer } from "./cards/telemetry-explorer.js";
import { BambuPrintSchedule } from "./cards/print-schedule.js";
import { BambuAnalyticsExplorer } from "./cards/analytics-explorer.js";
import { BambuSpoolDeck } from "./cards/spool-deck.js";
import { BambuPrintLogTable } from "./cards/print-log.js";
import { BambuPrintQueueCard } from "./cards/print-queue.js";
import { BambuSystemHealthCard } from "./cards/system-health.js";
import { BambuBreakdownCard } from "./cards/breakdown.js";
import { BambuReferenceCard } from "./cards/reference.js";
import { BambuAlertBannerCard } from "./cards/alert-banner.js";
import { BambuIframeCard } from "./cards/iframe.js";
import { BambuEnderCard } from "./cards/ender-card.js";
import { BambuPrinterHubCard } from "./cards/printer-hub.js";
import { BambuHardwareInventoryCard } from "./cards/hardware-inventory.js";

const _idxUrl = new URL(import.meta.url);
const _suffix = _idxUrl.searchParams.get("suffix") || window._bambuHubBoot?.suffix || "";

[
  ["bambu-ams-graphic-v4", BambuAmsGraphicCard],
  ["bambu-telemetry-v4", BambuTelemetryExplorer],
  ["bambu-schedule-v4", BambuPrintSchedule],
  ["bambu-analytics-v4", BambuAnalyticsExplorer],
  ["bambu-spools-v4", BambuSpoolDeck],
  ["bambu-print-log-v4", BambuPrintLogTable],
  ["bambu-print-queue-v4", BambuPrintQueueCard],
  ["bambu-system-health-v4", BambuSystemHealthCard],
  ["bambu-breakdown-v4", BambuBreakdownCard],
  ["bambu-reference-v4", BambuReferenceCard],
  ["bambu-alert-banner-v4", BambuAlertBannerCard],
  ["bambu-iframe-v4", BambuIframeCard],
  ["bambu-ender-card-v4", BambuEnderCard],
  ["bambu-printer-hub-v4", BambuPrinterHubCard],
  ["bambu-hardware-v4", BambuHardwareInventoryCard],
].forEach(([baseTag, cls]) => {
  const tag = `${baseTag}${_suffix}`;
  if (!customElements.get(tag)) customElements.define(tag, cls);
});
