import { BambuBaseCard } from "../core/base-card.js";
import {
  PREFIX_DEFAULT,
  SYNCTHING_URL,
  escHtml,
  openCustomSelectMenu,
  syncThemeClass,
  mdiIcon,
} from "../core/util.js";
import {
  downloadVaultExport,
  loadPiHealthAndVersion,
  vaultFetch,
} from "../core/api.js";
import {
  buildDeployOptions,
  describeDeployBadge,
  evaluateDeployWatchTick,
  getDeployOutcome,
  resolveSelectedDeployRef,
  stepDeployConfirm,
} from "../core/deploy-ui.js";

const CARD_CSS = `
ha-card { width: calc(100% - 24px) !important; max-width: calc(100% - 24px) !important; margin: 8px 12px 14px !important; box-sizing: border-box; }
.sys-ref-lbl-short { display: none; }
@media (max-width: 680px) {
  ha-card { width: calc(100% - 16px) !important; max-width: calc(100% - 16px) !important; margin: 6px 8px calc(16px + env(safe-area-inset-bottom, 0px)) !important; }
  .sys-hdr { flex-wrap: nowrap !important; align-items: center !important; gap: 8px !important; }
  .sys-hdr .hdr-title { min-width: 0; flex: 1 1 auto; gap: 4px 6px; }
  .sys-ref-lbl-full { display: none; }
  .sys-ref-lbl-short { display: inline; }
  #btn-ref-all { flex-shrink: 0; padding: 3px 8px !important; font-size: 11px !important; min-height: 26px !important; height: 26px !important; }
}
.sys-fresh-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; padding: 10px 14px 4px; }
.sys-fresh-cell { padding: 8px 10px; border: 1px solid var(--bh-border); border-radius: 4px; background: var(--bh-surface-2); min-width: 0; }
.sys-fresh-lbl { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--bh-text-muted); }
.sys-fresh-val { font-size: 12.5px; font-weight: 700; color: var(--bh-text); margin-top: 2px; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@media (max-width: 720px) { .sys-fresh-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 8px 10px 2px; } }
.kv-plain { font-variant-numeric: tabular-nums; font-weight: 600; }
.kv-plain.ok { color: var(--bh-accent-fg, #36E875); }
.kv-plain.info { color: var(--bh-info-fg, #60A5FA); }
.kv-plain.warn { color: var(--bh-warn-fg, #FBBF24); }
.fw-list { display: flex; flex-direction: column; gap: 2px; }
.fw-hist-details { margin-top: 8px; border-top: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.06)); padding-top: 6px; }
.fw-hist-sum { cursor: pointer; font-size: var(--bh-fs-xs); font-weight: 700; color: var(--secondary-text-color, #9AA3B0); list-style: none; display: flex; justify-content: space-between; align-items: center; }
.fw-hist-sum::-webkit-details-marker { display: none; }
.fw-hist-row { display: flex; justify-content: space-between; gap: 8px; font-size: var(--bh-fs-xs); padding: 3px 0; border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.04)); font-variant-numeric: tabular-nums; }
.fw-hist-row:last-child { border-bottom: none; }

.sys-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr));
      }
      .sys-col {
        padding: 12px 16px 14px;
        border-right: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.06));
      }
      .sys-col:last-child { border-right: none; }
      .col-title {
        font-size: var(--bh-fs-sm); font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em;
        color: var(--secondary-text-color, #9AA3B0); margin-bottom: 10px;
      }
      .kv { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 5px 0; border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.04)); font-size: var(--bh-fs-sm); }
      .kv:last-child { border-bottom: none; }
      .kv-k { color: var(--secondary-text-color, #8B939F); }
      .kv-v { color: var(--primary-text-color, #EEF2F6); font-weight: 600; text-align: right; }
      .disk-bar { height: 7px; background: var(--input-fill-color, rgba(255,255,255,0.08)); border-radius: 2px; overflow: hidden; margin: 6px 0 4px; }
      .disk-fill { height: 100%; }
      .sw-row {
        display: flex; justify-content: space-between; align-items: center; gap: 10px;
        padding: 5px 0; border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.04)); font-size: var(--bh-fs-sm);
      }
      .sw-row:last-child { border-bottom: none; }
      .tog {
        appearance: none; border-radius: 3px; padding: 2px 8px; font-size: var(--bh-fs-xs); font-weight: 700; cursor: pointer;
        border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.12)); background: var(--input-fill-color, #1B1F26); color: var(--secondary-text-color, #8B939F);
      }
      .tog.on { background: var(--bh-accent-bg); border-color: var(--bh-accent-bd); color: var(--bh-accent-fg); }
      :host(.light-theme) .tog.on, ha-card.light-theme .tog.on { background: #008A34; border-color: #007A2E; color: #FFFFFF; }
      .dep-tip-wrap { position: relative; display: inline-flex; align-items: center; }
      .dep-tip-btn {
        display: inline-flex; align-items: center; justify-content: center;
        width: 16px; height: 16px; border-radius: 3px; font-size: var(--bh-fs-xs); font-weight: 800;
        border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.2));
        background: var(--input-fill-color, rgba(255,255,255,0.06));
        color: var(--secondary-text-color, #9AA3B0); cursor: help; padding: 0;
      }
      .dep-tip-pop {
        display: none; position: absolute; left: 0; bottom: calc(100% + 8px); z-index: 50;
        width: 340px; max-width: min(340px, calc(100vw - 32px)); padding: 10px 12px; border-radius: 4px;
        background: var(--bh-tooltip-bg, var(--card-background-color, #161A20));
        color: var(--bh-text, var(--primary-text-color, #EEF2F6));
        border: 1px solid var(--bh-border-strong, rgba(255,255,255,0.16));
        box-shadow: var(--bh-tooltip-shadow, 0 10px 28px rgba(0,0,0,0.45));
        font-size: var(--bh-fs-sm); line-height: 1.48; font-weight: 400; text-transform: none; letter-spacing: 0;
      }
      .sys-sec { padding: 12px 16px 14px; border-top: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); }
      .sys-dep { padding: 10px 16px 12px; border-top: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.06)); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
      .pi-spark-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); gap: 10px; }
      .diag-sum { cursor: pointer; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px 8px; font-size: var(--bh-fs-sm); list-style: none; }
      .diag-sum::-webkit-details-marker { display: none; }
      .diag-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .diag-actions .pill-btn, .diag-actions .badge {
        height: 24px !important;
        min-height: 24px !important;
        padding: 0 8px !important;
        font-size: var(--bh-fs-xs) !important;
        line-height: 1 !important;
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
      }
      .dep-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; max-width: 100%; }
      #deploy-ref-btn { max-width: 100%; overflow: hidden; }
      #deploy-ref-lbl { overflow: visible; white-space: normal; overflow-wrap: anywhere; }
      @media (max-width: 680px) {
        .sys-col { padding: 8px 10px 10px; border-right: none; border-bottom: 1px solid var(--bh-border); }
        .sys-col:last-child { border-bottom: none; }
        .col-title { margin-bottom: 6px; font-size: var(--bh-fs-xs); }
        .kv, .sw-row { padding: 4px 0; font-size: var(--bh-fs-xs); gap: 6px; }
        .kv-v { overflow-wrap: anywhere; }
        .sys-sec { padding: 8px 10px 10px; }
        .sys-dep { padding: 8px 10px 10px; gap: 8px; }
        .pi-spark-grid { grid-template-columns: repeat(auto-fit, minmax(min(148px, 100%), 1fr)); gap: 6px; }
        .dep-controls { width: 100%; }
        #deploy-ref-btn { flex: 1 1 160px; min-width: 0 !important; }
        .dep-tip-pop { left: 0; right: auto; transform: none; width: min(300px, calc(100vw - 28px)); }
      }
      .dep-tip-wrap:hover .dep-tip-pop,
      .dep-tip-wrap:focus-within .dep-tip-pop,
      .dep-tip-wrap.open .dep-tip-pop { display: block; }
      .dep-tip-pop b { color: var(--bh-text, #EEF2F6); }
      .dep-tip-pop ul { margin: 5px 0 0; padding-left: 15px; }
      .dep-tip-pop li { margin-bottom: 4px; }
`;

/* =========================================================================
 * 8. <bambu-system-health-v4> — Unified Industrial System, Backup, Hardware
 *    & Automation Controls Card (replaces 5 fragmented Telemetry cards)
 * ========================================================================= */
export class BambuSystemHealthCard extends BambuBaseCard {
  constructor() {
    super();
    this._hass = null;
    this._lastSig = "";
    this._piHealth = null;
    this._stackVer = null;
    this._dbHealth = null;
    this._piFetchedAt = 0;
    this._piFetching = false;
    this._deployWatchTimer = null;
    this._deployUiStatus = "";
    this._deployArmed = null;
    this._deployArmTimer = null;
    this._diagOpen = false;
    this._expandedLogs = new Set();
    this._tipOpen = false;
    this._lastStructSig = "";
    this._lastRiSig = "";
    this._lastPiLiveSig = "";
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this._deployWatchTimer) {
      clearInterval(this._deployWatchTimer);
      this._deployWatchTimer = null;
    }
    if (this._deployArmTimer) {
      clearTimeout(this._deployArmTimer);
      this._deployArmTimer = null;
    }
    this._deployArmed = null;
  }

  _startDeployWatch(targetRef, prevDeployedAt, prevCommit, prevJsVer, prevAttemptAt = "") {
    if (this._deployWatchTimer) clearInterval(this._deployWatchTimer);
    this._deployUiStatus = `Queued ${targetRef} (≤1m)…`;
    this._lastSig = "";
    this._render();
    const startedAt = Date.now();
    const tick = async () => {
      const elapsed = Date.now() - startedAt;
      if (elapsed > 900000 || (elapsed > 300000 && !this._stackVer?.deploying_ref)) {
        clearInterval(this._deployWatchTimer);
        this._deployWatchTimer = null;
        this._deployUiStatus = "";
        this._lastSig = "";
        this._render();
        return;
      }
      try {
        const res = await fetch(`/local/deploy_status.json?t=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) return;
        const pub = await res.json();
        const sv = { ...(this._stackVer || {}), ...pub };
        this._stackVer = sv;
        const resTick = evaluateDeployWatchTick(sv, targetRef, {
          attemptAt: prevAttemptAt,
          deployedAt: prevDeployedAt,
          commit: prevCommit,
          jsVer: prevJsVer,
        });
        if (resTick.done) {
          clearInterval(this._deployWatchTimer);
          this._deployWatchTimer = null;
          this._deployUiStatus = resTick.ok ? resTick.statusText : "";
          this._lastSig = "";
          this._render();
          if (resTick.reload) {
            setTimeout(() => window.location.reload(), 600);
          }
          return;
        }
        if (resTick.statusText) {
          this._deployUiStatus = resTick.statusText;
          this._lastSig = "";
          this._render();
        }
      } catch (_) {
        // HA may be restarting — keep polling until it returns
        this._deployUiStatus = `Deploying ${targetRef} (restarting HA)…`;
        this._lastSig = "";
        this._render();
      }
    };
    this._deployWatchTimer = setInterval(tick, 3000);
  }

  async _fetchPiHealth(force = false) {
    const now = Date.now();
    if (this._piFetching) return;
    if (!force && this._piHealth && (now - this._piFetchedAt) < 55000) return;
    this._piFetching = true;
    try {
      const { piHealth, stackVer, dbHealth } = await loadPiHealthAndVersion(force, this._hass);
      if (piHealth) this._piHealth = piHealth;
      if (stackVer) this._stackVer = stackVer;
      if (dbHealth) this._dbHealth = dbHealth;
      if (piHealth || stackVer) {
        this._piFetchedAt = Date.now();
        this._lastSig = "";
        this._render();
      }
    } catch (_) {
    } finally {
      this._piFetching = false;
    }
  }

  _sparklineSvg(points, color, minFloor, maxCeil, unit) {
    if (!points || points.length < 2) {
      return `<div style="height:44px;display:flex;align-items:center;justify-content:center;font-size:var(--bh-fs-sm);color:var(--secondary-text-color,#8B939F);">Collecting 24h history…</div>`;
    }
    const w = 240, h = 44, pad = 3;
    const vals = points.map((v) => Number(v) || 0);
    const lo = Math.min(minFloor, ...vals);
    const hi = Math.max(maxCeil, ...vals, lo + 1);
    const coords = vals.map((v, i) => {
      const x = pad + (i / (vals.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - lo) / (hi - lo)) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const area = `${pad},${h - pad} ${coords.join(" ")} ${(w - pad).toFixed(1)},${h - pad}`;
    const minV = Math.min(...vals).toFixed(1);
    const maxV = Math.max(...vals).toFixed(1);
    return `
      <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:44px;display:block;" preserveAspectRatio="none">
        <polygon points="${area}" fill="${color}" fill-opacity="0.14"></polygon>
        <polyline points="${coords.join(" ")}" fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke"></polyline>
      </svg>
      <div style="display:flex;justify-content:space-between;font-size:var(--bh-fs-xs);color:var(--secondary-text-color,#8B939F);margin-top:2px;font-variant-numeric:tabular-nums;">
        <span>min ${minV}${unit}</span>
        <span>max ${maxV}${unit}</span>
      </div>
    `;
  }

  setConfig(config) {
    this._config = config || {};
    this._prefix = this._config.printer_prefix || PREFIX_DEFAULT;
  }

  getCardSize() { return 6; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 12 }; }

  set hass(hass) {
    this._hass = hass;
    this._fetchPiHealth(false);
    this._render();
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), hass);
  }

  _render() {
    if (!this._hass) return;
    const p = this._prefix;
    const st = (eid) => this._hass.states[eid];
    const bk = st("sensor.stack_backup_status");
    const bka = bk?.attributes || {};
    const bkState = bk?.state || "Unknown";
    const diskPct = Number(bka.disk_use_pct || 0);

    const fwUpdateAvail = st(`binary_sensor.${p}_firmware`)?.state === "on";
    const devLanOff = (st(`binary_sensor.${p}_developer_lan_mode`)?.state || "off") === "off";
    const hwRows = [
      ["MQTT Mode", st(`sensor.${p}_mqtt_connection_mode`)?.state || "—", "plain-info"],
      ["Developer LAN", devLanOff ? "OFF (Hybrid)" : "ON", devLanOff ? "plain-ok" : "warn"],
      ["Wi-Fi Signal", `${st(`sensor.${p}_wi_fi_signal`)?.state || "—"} dBm`, ""],
      ["SD Card", st(`sensor.${p}_sd_card_status`)?.state || "—", ""],
      ["Firmware Status", fwUpdateAvail ? "Update Available" : "Up to Date", fwUpdateAvail ? "warn" : "plain-ok"],
      ["Left Extruder", `${st(`sensor.${p}_left_nozzle_size`)?.state || "?"}mm ${(st(`sensor.${p}_left_nozzle_type`)?.state || "").replace(/_/g, " ")} · ${st(`binary_sensor.${p}_left_extruder_filament`)?.state === "on" ? "Loaded" : "Empty"}`, ""],
      ["Right Extruder", `${st(`sensor.${p}_right_nozzle_size`)?.state || "?"}mm ${(st(`sensor.${p}_right_nozzle_type`)?.state || "").replace(/_/g, " ")} · ${st(`binary_sensor.${p}_right_extruder_filament`)?.state === "on" ? "Loaded" : "Empty"}`, ""],
    ];
    const fwDevices = Array.isArray(this._piHealth?.firmware) ? this._piHealth.firmware : [];
    const fwHistory = Array.isArray(this._piHealth?.firmware_history) ? [...this._piHealth.firmware_history].reverse() : [];

    // Resolve automations by their stable automations.yaml `id:` (exposed by HA as
    // attributes.id), not by entity_id: HA derives entity_id from the alias at creation
    // time, so a hardcoded entity_id silently breaks when an alias is renamed.
    const autoById = {};
    for (const [eid, obj] of Object.entries(this._hass?.states || {})) {
      if (eid.startsWith("automation.") && obj?.attributes?.id) autoById[obj.attributes.id] = eid;
    }
    const autoEid = (cfgId, fallbackEid) => autoById[cfgId] || fallbackEid;
    const autos = [
      [`switch.${p}_camera`, "Camera Feed (needed for finish & alert photos)"],
      [autoEid("x2d_mark_print_start", "automation.x2d_record_print_start_time"), "Track Print Start Time"],
      [autoEid("x2d_log_print_to_nocodb", "automation.x2d_log_finished_print_to_nocodb"), "Auto-Log Prints & Photos"],
      [autoEid("x2d_check_filament_mismatch", "automation.x2d_check_filament_spoolmansync_mismatch"), "Filament / Tray Mismatch Check"],
      [autoEid("x2d_door_chamber_light", "automation.x2d_chamber_light_on_door_open_close"), "Door Chamber Light"],
      [autoEid("x2d_print_chamber_light", "automation.x2d_auto_chamber_light_for_print_lifecycle"), "Print Lifecycle Light"],
      [autoEid("x2d_refresh_spoolman_on_tray_change", "automation.x2d_instant_spoolman_stats_refresh_on_tray_or_print_change"), "Instant Spoolman Refresh"],
      [autoEid("x2d_urgent_print_paused", "automation.x2d_urgent_discord_alert_on_print_pause"), "Urgent Pause Alert"],
      [autoEid("x2d_urgent_printer_error", "automation.x2d_urgent_discord_alert_on_printer_or_hms_error"), "Urgent HMS / Error Alert"],
      [autoEid("x2d_urgent_nozzle_mismatch", "automation.x2d_urgent_discord_alert_on_nozzle_size_mismatch"), "Urgent Nozzle Mismatch Alert"],
      [autoEid("x2d_urgent_backup_stale", "automation.x2d_urgent_discord_alert_on_backup_stale_or_failed"), "Backup Stale / Failed Alert"],
      [autoEid("x2d_urgent_stack_health_alert", "automation.x2d_urgent_hourly_alert_on_stack_service_or_disk_failure"), "Stack Health Alert (Hourly)"],
      [autoEid("x2d_low_spool_alert", "automation.x2d_daily_discord_alert_on_low_filament_spools"), "Daily Low Spool Alert"],
      // 11E Remote-Site Safety Pack — 3rd element `true` = optional: hidden until a full deploy creates it (--dev safe)
      [autoEid("x2d_watchdog_stuck_pause", "automation.x2d_watchdog_stuck_pause_30_min"), "Stuck-Pause Watchdog (30m)", true],
      [autoEid("x2d_watchdog_offline_mid_print", "automation.x2d_watchdog_printer_offline_mid_print_5_min"), "Offline Mid-Print Watchdog (5m)", true],
      [autoEid("x2d_pause_log", "automation.x2d_log_pause_resume_intervals"), "Pause / Resume Logging", true],
      [autoEid("x2d_bed_occupied_on_finish", "automation.x2d_mark_part_on_bed_when_print_ends"), "Bed-Occupied Interlock", true],
    ];

    const sv = this._stackVer || {};
    const loadedJsVer = (() => {
      try {
        const v = new URL(import.meta.url).searchParams.get("v") || window._bambuHubBoot?.ver;
        return v ? Number(v) : null;
      } catch (_) { return null; }
    })();
    const staleCache = Boolean(window._bambuHubBoot?.distFallback || (loadedJsVer && sv.js_version && loadedJsVer < Number(sv.js_version)));
    const verBadge = (() => {
      const b = describeDeployBadge(sv);
      if (!b) return "";
      return `<span class="badge ${b.cls}" data-tip="${escHtml(b.tip)}">${escHtml(b.text)}</span>`;
    })();
    const ri = this._piHealth?.recent_issues || {};
    const riItems = Array.isArray(ri.items) ? ri.items : [];
    const riSig = JSON.stringify({ e: ri.errors_24h || 0, w: ri.warnings_24h || 0, items: riItems });
    const svSig = JSON.stringify({
      v: sv.version || "", b: sv.branch || "", c: sv.commit || "", d: Boolean(sv.dirty),
      t: sv.deploy_tag || "", j: sv.js_version || 0, vs: sv.verify_status || "",
      dr: sv.deploying_ref || "", da: sv.deployed_at || "",
      la: sv.last_attempt ? `${sv.last_attempt.result}|${sv.last_attempt.step}|${sv.last_attempt.deployed_at}` : "",
      br: Array.isArray(sv.branches) ? sv.branches : [],
      ti: Array.isArray(sv.tag_info) ? sv.tag_info.length : 0,
    });
    const fwSig = (this._piHealth?.firmware || []).map((d) => `${d.name}:${d.sw_ver}`).join(",");
    const structSig = JSON.stringify({
      bkState,
      autoStates: autos.map(([e]) => st(e)?.state),
      svSig,
      hasPi: Boolean(this._piHealth),
      depSt: this._deployUiStatus || "",
    });
    const liveSig = JSON.stringify({ structSig, bka, hwRows, piTs: this._piHealth?.ts || 0, riSig });
    if (liveSig === this._lastSig) return;
    this._lastSig = liveSig;

    const renderPiLiveHtml = (pi) => {
      const m = pi.mem || {};
      const s = pi.stack_ram || {};
      const vsc = pi.vscode || {};
      const totMb = Math.max(1, Number(m.total_mb || 3796));
      const stackPct = Math.min(100, (Number(s.total_mb || 0) / totMb) * 100);
      const vscPct = Math.min(100 - stackPct, (Number(vsc.ram_mb || 0) / totMb) * 100);
      const rawSys = Number(m.used_mb || 0) - Number(s.total_mb || 0) - Number(vsc.ram_mb || 0);
      const sysMb = rawSys > 30 ? rawSys : Number(m.kernel_mb || 140);
      const sysPct = Math.min(100 - stackPct - vscPct, (sysMb / totMb) * 100);
      const hist = Array.isArray(pi.history) ? pi.history : [];
      const tempF = pi.temp?.f;
      const tempC = pi.temp?.c;
      const tempBadge = tempC >= 75 ? "err" : tempC >= 68 ? "warn" : "live";
      const vscWarn = (vsc.orphaned > 0) || (vsc.ram_mb > 700);
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <div class="col-title" style="margin:0;">Raspberry Pi Host &amp; Performance · ${escHtml(pi.model || "Raspberry Pi")}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;font-size:var(--bh-fs-sm);">
            <span class="badge info">Uptime ${escHtml(pi.uptime?.human || "—")}</span>
            <span class="badge ${tempBadge}">CPU ${tempF != null ? `${tempF}°F (${tempC}°C)` : "—"}</span>
            <span class="badge ${pi.throttled === "OK" ? "live" : "err"}">Throttle: ${escHtml(pi.throttled || "—")}</span>
            <span class="badge">Load ${(pi.load || []).join(" / ")}</span>
          </div>
        </div>
        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;font-size:var(--bh-fs-sm);margin-bottom:4px;flex-wrap:wrap;gap:6px;">
            <span style="color:var(--secondary-text-color,#8B939F);">
              Memory Breakdown ·
              <b style="color:#00AE42;">Stack ${s.total_mb ?? 0} MB</b> ·
              <b style="color:#F59E0B;">VS Code ${vsc.ram_mb ?? 0} MB</b> ·
              <b style="color:#64748B;">OS ${sysMb.toFixed(0)} MB</b>
            </span>
            <b style="font-variant-numeric:tabular-nums;">${(m.used_mb / 1024).toFixed(2)} / ${(totMb / 1024).toFixed(2)} GiB (${m.used_pct}%) · zram ${m.swap_used_mb ?? 0} MB</b>
          </div>
          <div style="height:8px;background:var(--input-fill-color,rgba(255,255,255,0.08));border-radius:2px;overflow:hidden;display:flex;">
            <div style="width:${stackPct.toFixed(1)}%;background:#00AE42;" data-tip="3D Print Stack"></div>
            <div style="width:${vscPct.toFixed(1)}%;background:#F59E0B;" data-tip="VS Code Server"></div>
            <div style="width:${sysPct.toFixed(1)}%;background:#64748B;" data-tip="OS &amp; Other"></div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;font-size:var(--bh-fs-xs);color:var(--secondary-text-color,#9AA3B0);font-variant-numeric:tabular-nums;">
            <span>HA <b>${s.homeassistant ?? 0}M</b></span>
            <span>Syncthing <b>${s.syncthing ?? 0}M</b></span>
            <span>Spoolman <b>${s.spoolman ?? 0}M</b></span>
            <span>SpoolmanSync <b>${s.spoolmansync ?? 0}M</b></span>
            <span>Vault <b>${s.project_vault ?? 0}M</b></span>
            <span style="margin-left:auto;color:${vscWarn ? "#F59E0B" : "inherit"};">
              VS Code Remote: <b>${vsc.active ?? 0} active</b>${vsc.orphaned ? ` · <b style="color:#E05252;">${vsc.orphaned} orphaned</b>` : ""} (${vsc.ram_mb ?? 0}M)${vsc.orphaned ? ` — run <code>scripts/cleanup-vscode.sh</code>` : ""}
            </span>
          </div>
        </div>
        ${(() => {
          const ep = pi.ender_pi;
          if (!ep || !ep.configured) return "";
          const epBak = ep.last_backup_ts ? new Date(ep.last_backup_ts * 1000).toLocaleDateString() : "Pending";
          const epTempC = ep.cpu_temp_c;
          const epTempF = epTempC != null ? Math.round((epTempC * 9 / 5) + 32) : null;
          const epMem = ep.mem_used_mb != null && ep.mem_total_mb ? `${ep.mem_used_mb} / ${ep.mem_total_mb} MB` : "—";
          return `
            <div style="margin:0 0 12px;padding:8px 10px;border:1px solid var(--ha-card-border-color,rgba(255,255,255,0.10));border-radius:6px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;font-size:var(--bh-fs-xs);background:rgba(59,130,246,0.05);">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <b style="font-size:var(--bh-fs-sm);">Ender Host (${escHtml(ep.hostname || "klipper-pi")})</b>
                <span class="badge ${ep.online ? "live" : "warn"}">${ep.online ? "ONLINE" : "OFFLINE"}</span>
                ${ep.online ? `<span class="badge info">Klipper: ${escHtml(ep.klipper_state || "—")}</span>` : ""}
                ${ep.online && ep.klipper_version ? `<span class="badge">${escHtml(ep.klipper_version)}</span>` : ""}
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;color:var(--secondary-text-color,#9AA3B0);font-variant-numeric:tabular-nums;">
                ${ep.online ? `<span>RAM <b>${escHtml(epMem)}</b></span>` : ""}
                ${ep.online && epTempC != null ? `<span>CPU <b>${epTempF}°F (${epTempC}°C)</b></span>` : ""}
                <span>Cfg Backup <b>${escHtml(epBak)}</b></span>
                ${ep.url ? `<a href="${escHtml(ep.url.replace(":7125", ""))}" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;text-decoration:none;font-weight:700;">Mainsail ↗</a>` : ""}
              </div>
            </div>
          `;
        })()}
        <div class="pi-spark-grid">
          <div style="padding:8px 10px;border:1px solid var(--ha-card-border-color,rgba(255,255,255,0.07));border-radius:4px;">
            <div style="display:flex;justify-content:space-between;font-size:var(--bh-fs-sm);margin-bottom:4px;">
              <span style="color:var(--secondary-text-color,#8B939F);text-transform:uppercase;font-weight:700;">CPU Usage (24h)</span>
              <b style="color:#38BDF8;font-variant-numeric:tabular-nums;">${pi.cpu_pct ?? 0}%</b>
            </div>
            ${this._sparklineSvg(hist.map((x) => x.cpu), "#38BDF8", 0, 50, "%")}
          </div>
          <div style="padding:8px 10px;border:1px solid var(--ha-card-border-color,rgba(255,255,255,0.07));border-radius:4px;">
            <div style="display:flex;justify-content:space-between;font-size:var(--bh-fs-sm);margin-bottom:4px;">
              <span style="color:var(--secondary-text-color,#8B939F);text-transform:uppercase;font-weight:700;">RAM Usage (24h)</span>
              <b style="color:#00AE42;font-variant-numeric:tabular-nums;">${m.used_pct ?? 0}%</b>
            </div>
            ${this._sparklineSvg(hist.map((x) => x.ram_pct), "#00AE42", 0, 100, "%")}
          </div>
          <div style="padding:8px 10px;border:1px solid var(--ha-card-border-color,rgba(255,255,255,0.07));border-radius:4px;">
            <div style="display:flex;justify-content:space-between;font-size:var(--bh-fs-sm);margin-bottom:4px;">
              <span style="color:var(--secondary-text-color,#8B939F);text-transform:uppercase;font-weight:700;">CPU Temp (24h)</span>
              <b style="color:#F59E0B;font-variant-numeric:tabular-nums;">${tempF ?? "—"}°F</b>
            </div>
            ${this._sparklineSvg(hist.map((x) => x.temp_f), "#F59E0B", 100, 175, "°F")}
          </div>
        </div>
      `;
    };

    const renderDiagItemsHtml = (items) => {
      if (!items.length) return `<div style="color:var(--bh-accent-fg);padding:4px 0;">${mdiIcon("mdi:check-circle-outline", 14)} No errors or warnings across stack containers in the last 24 hours.</div>`;
      return items.map((it, idx) => {
        const fullMsg = String(it.msg || "");
        const isLong = fullMsg.length > 150;
        const lvlColor = it.lvl === "ERR" ? "#E05252" : "#F59E0B";
        if (!isLong) {
          return `
            <div style="padding:4px 0;border-bottom:1px solid var(--ha-card-border-color,rgba(255,255,255,0.04));word-break:break-word;">
              <span style="color:var(--secondary-text-color,#8B939F);">${escHtml(it.ts || "")}</span>
              <span style="color:${lvlColor};font-weight:700;">[${escHtml(it.svc)} ${escHtml(it.lvl)}]</span>
              <span>${escHtml(fullMsg)}</span>
            </div>
          `;
        }
        const logKey = `${it.ts || ""}|${it.svc || ""}|${fullMsg.slice(0, 48)}|${idx}`;
        const isOpen = this._expandedLogs.has(logKey);
        return `
          <details class="diag-item-details" data-log-key="${escHtml(logKey)}" ${isOpen ? "open" : ""} style="padding:4px 0;border-bottom:1px solid var(--ha-card-border-color,rgba(255,255,255,0.04));">
            <summary style="cursor:pointer;list-style:none;word-break:break-word;">
              <span style="color:var(--secondary-text-color,#8B939F);">${escHtml(it.ts || "")}</span>
              <span style="color:${lvlColor};font-weight:700;">[${escHtml(it.svc)} ${escHtml(it.lvl)}]</span>
              <span style="white-space:normal;overflow-wrap:anywhere;">${escHtml(fullMsg)}</span>
              <span style="color:var(--secondary-text-color,#8B939F);font-size:var(--bh-fs-xs);">(expand)</span>
            </summary>
            <pre style="margin:6px 0 2px;padding:8px;border-radius:4px;background:rgba(0,0,0,0.28);white-space:pre-wrap;word-break:break-word;font-size:var(--bh-fs-xs);line-height:1.4;user-select:text;-webkit-user-select:text;">${escHtml(fullMsg)}</pre>
          </details>
        `;
      }).join("");
    };

    const bindDiagItemListeners = () => {
      this.shadowRoot.querySelectorAll(".diag-item-details").forEach((det) => {
        det.addEventListener("toggle", () => {
          const k = det.dataset.logKey;
          if (!k) return;
          if (det.open) this._expandedLogs.add(k);
          else this._expandedLogs.delete(k);
        });
      });
    };

    if (structSig === this._lastStructSig && this.shadowRoot.querySelector("ha-card")) {
      // In-place update: never blow away <details>, tooltips, or open menus on Wi-Fi dBm or 1-min telemetry ticks
      hwRows.forEach(([, v, cls], idx) => {
        const el = this.shadowRoot.getElementById(`hw-val-${idx}`);
        if (el) el.innerHTML = cls ? `<span class="badge ${cls}">${escHtml(v)}</span>` : escHtml(v);
      });
      const bkLast = this.shadowRoot.getElementById("bk-last-run");
      if (bkLast) bkLast.textContent = bka.last_run_local || "Unknown";
      const bkDb = this.shadowRoot.getElementById("bk-db-sz");
      if (bkDb) bkDb.textContent = `${bka.db_size_mb ?? 0} MB`;
      const bkCfg = this.shadowRoot.getElementById("bk-cfg-sz");
      if (bkCfg) bkCfg.textContent = `${bka.config_size_kb ?? 0} KB`;
      const bkDisk = this.shadowRoot.getElementById("bk-disk-txt");
      if (bkDisk) bkDisk.textContent = `${bka.disk_used_gb ?? "?"} GB / ${diskPct}% (${bka.disk_avail_gb ?? "?"} GB free)`;
      const bkFill = this.shadowRoot.getElementById("bk-disk-fill");
      if (bkFill) {
        bkFill.style.width = `${Math.min(100, Math.max(0, diskPct))}%`;
        bkFill.style.background = diskPct > 82 ? "#E05252" : diskPct > 65 ? "#F59E0B" : "#00AE42";
      }
      if (this._piHealth) {
        const piLiveSig = JSON.stringify({ ts: this._piHealth.ts || 0, cpu: this._piHealth.cpu_pct });
        if (piLiveSig !== this._lastPiLiveSig) {
          this._lastPiLiveSig = piLiveSig;
          const piWrap = this.shadowRoot.getElementById("pi-live-wrap");
          if (piWrap) piWrap.innerHTML = renderPiLiveHtml(this._piHealth);
        }
        if (riSig !== this._lastRiSig) {
          this._lastRiSig = riSig;
          const errs = Number(ri.errors_24h || 0);
          const warns = Number(ri.warnings_24h || 0);
          const badgeCls = errs > 0 ? "err" : warns > 0 ? "warn" : "live";
          const dBadge = this.shadowRoot.getElementById("diag-badge");
          if (dBadge) {
            dBadge.className = `badge ${badgeCls}`;
            dBadge.textContent = `${errs} Errors · ${warns} Warnings`;
          }
          const dBody = this.shadowRoot.getElementById("diag-items-list");
          if (dBody) {
            dBody.innerHTML = renderDiagItemsHtml(riItems);
            bindDiagItemListeners();
          }
        }
      }
      return;
    }
    this._lastStructSig = structSig;
    this._lastRiSig = riSig;
    this._lastPiLiveSig = JSON.stringify({ ts: this._piHealth?.ts || 0, cpu: this._piHealth?.cpu_pct });

    this.applyStyles(CARD_CSS);
    this.shadowRoot.innerHTML = `
      
      <ha-card>
        <div class="hdr sys-hdr">
          <div class="hdr-title">
            <span>Stack Health &amp; Diagnostics</span>
            ${bkState === "OK" ? "" : `<span class="badge warn">Backup: ${escHtml(bkState)}</span>`}
            ${verBadge}
            ${staleCache ? `<button class="pill-btn" id="btn-reload-stale" style="border-color:#F59E0B;color:#F59E0B;cursor:pointer;">Reload (${window._bambuHubBoot?.distFallback ? "fallback" : `v${loadedJsVer}`} → v${sv.js_version})</button>` : ""}
          </div>
          <button class="pill-btn" id="btn-ref-all" style="border-color:var(--bh-accent-bd);color:var(--bh-accent-fg);"><span class="sys-ref-lbl-full">↻ Refresh Hub Sensors</span><span class="sys-ref-lbl-short">↻ Refresh</span></button>
        </div>
        ${(() => {
          const dbh = this._dbHealth || {};
          const lastPrintStr = dbh.last_print_at ? String(dbh.last_print_at).replace("T", " ").slice(0, 16) : (st("sensor.x2d_print_log_stats")?.attributes?.last_print_at || "—");
          const bkFresh = bkState === "OK" ? `${bka.last_run_local || "OK"}${bka.age_hours != null ? ` (${bka.age_hours}h)` : ""}` : `${bkState}`;
          const depFresh = sv?.commit ? `${sv.version || ""} · ${sv.commit} (${sv.verify_status || "—"})` : "—";
          const dbFresh = dbh.prints_db_ok != null ? `${dbh.prints_db_ok ? "OK" : "ERR"} · v${dbh.user_version || 0} (${dbh.print_count ?? 0})` : "Connected";
          return `
            <div class="sys-fresh-strip">
              <div class="sys-fresh-cell"><div class="sys-fresh-lbl">Last Captured Print</div><div class="sys-fresh-val">${escHtml(lastPrintStr)}</div></div>
              <div class="sys-fresh-cell"><div class="sys-fresh-lbl">Last Verified Backup</div><div class="sys-fresh-val ${bkState === "OK" ? "kv-plain ok" : "kv-plain warn"}">${escHtml(bkFresh)}</div></div>
              <div class="sys-fresh-cell"><div class="sys-fresh-lbl">Deployed Release</div><div class="sys-fresh-val">${escHtml(depFresh)}</div></div>
              <div class="sys-fresh-cell"><div class="sys-fresh-lbl">prints.db Readiness</div><div class="sys-fresh-val ${dbh.prints_db_ok === false ? "kv-plain warn" : "kv-plain ok"}">${escHtml(dbFresh)}</div></div>
            </div>
          `;
        })()}
        <div class="sys-grid">
          <div class="sys-col">
            <div class="col-title">Nightly Backup & Pi Storage</div>
            <div class="kv"><span class="kv-k">Status</span><span class="kv-v">${bkState === "OK" ? `<span class="kv-plain ok">OK</span>` : `<span class="badge warn">${escHtml(bkState)}</span>`}</span></div>
            <div class="kv"><span class="kv-k">Last Backup</span><span class="kv-v" id="bk-last-run">${escHtml(bka.last_run_local || "Unknown")}</span></div>
            <div class="kv"><span class="kv-k">DB Snapshot</span><span class="kv-v" id="bk-db-sz">${bka.db_size_mb ?? 0} MB</span></div>
            <div class="kv"><span class="kv-k">Config Archive</span><span class="kv-v" id="bk-cfg-sz">${bka.config_size_kb ?? 0} KB</span></div>
            <div style="margin-top:10px;">
              <div style="display:flex;justify-content:space-between;font-size:var(--bh-fs-sm);">
                <span style="color:var(--secondary-text-color, #8B939F);">microSD Usage</span>
                <b id="bk-disk-txt">${bka.disk_used_gb ?? "?"} GB / ${diskPct}% (${bka.disk_avail_gb ?? "?"} GB free)</b>
              </div>
              <div class="disk-bar"><div class="disk-fill" id="bk-disk-fill" style="width:${Math.min(100, Math.max(0, diskPct))}%;background:${diskPct > 82 ? "#E05252" : diskPct > 65 ? "#F59E0B" : "#00AE42"};"></div></div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;">
              <button class="pill-btn" id="btn-run-backup" style="cursor:pointer;">Run Backup Now</button>
              <button class="pill-btn" id="btn-rebuild-vault" style="cursor:pointer;">Rebuild Vault Index</button>
              <button class="pill-btn" id="btn-sys-export-csv" style="cursor:pointer;">Export CSV ↓</button>
              <button class="pill-btn" id="btn-sys-export-json" style="cursor:pointer;">Export JSON ↓</button>
              <a class="pill-btn" href="${SYNCTHING_URL}" target="_blank" rel="noopener" style="text-decoration:none;">Syncthing ↗</a>
            </div>
          </div>
          <div class="sys-col">
            <div class="col-title">Printer, Cloud & Extruders</div>
            ${hwRows.map(([k, v, cls], idx) => `
              <div class="kv">
                <span class="kv-k">${escHtml(k)}</span>
                <span class="kv-v" id="hw-val-${idx}">${cls === "plain-ok" ? `<span class="kv-plain ok">${escHtml(v)}</span>` : cls === "plain-info" ? `<span class="kv-plain info">${escHtml(v)}</span>` : cls ? `<span class="badge ${cls}">${escHtml(v)}</span>` : escHtml(v)}</span>
              </div>
            `).join("")}
          </div>
          <div class="sys-col">
            <div class="col-title">Firmware Versions &amp; History</div>
            ${fwDevices.length ? `<div class="fw-list">${fwDevices.map((d) => `
              <div class="kv">
                <span class="kv-k">${escHtml(d.model || d.name)}${d.hw_ver ? ` <span style="opacity:0.65;font-size:10.5px;">(${escHtml(d.hw_ver)})</span>` : ""}</span>
                <span class="kv-v kv-plain">${escHtml(d.sw_ver)}</span>
              </div>`).join("")}</div>` : `<div class="kv"><span class="kv-k">Collecting firmware data…</span><span class="kv-v">—</span></div>`}
            ${fwHistory.length ? `
              <details class="fw-hist-details">
                <summary class="fw-hist-sum"><span>Update History (${fwHistory.length})</span><span style="opacity:0.7;">▾</span></summary>
                <div style="margin-top:4px;">
                  ${fwHistory.slice(0, 12).map((h) => `
                    <div class="fw-hist-row">
                      <span style="color:var(--secondary-text-color,#9AA3B0);">${escHtml(h.model || h.device)} · ${escHtml((h.date || "").slice(0, 10))}</span>
                      <span style="font-weight:600;color:var(--primary-text-color,#EEF2F6);">${h.from_ver ? `${escHtml(h.from_ver)} → ${escHtml(h.to_ver)}` : `${escHtml(h.to_ver)} (baseline)`}</span>
                    </div>`).join("")}
                </div>
              </details>
            ` : ""}
          </div>
          <div class="sys-col">
            <div class="col-title">Automations & Camera</div>
            ${autos.filter(([eid, , optional]) => !optional || Boolean(st(eid))).map(([eid, lbl]) => {
              const isOn = st(eid)?.state === "on";
              return `
                <div class="sw-row">
                  <span>${escHtml(lbl)}</span>
                  <button class="tog ${isOn ? "on" : ""}" data-eid="${eid}">${isOn ? "ON" : "OFF"}</button>
                </div>
              `;
            }).join("")}
          </div>
        </div>
        ${(() => {
          const pi = this._piHealth;
          if (!pi) {
            return `<div style="padding:10px 16px;border-top:1px solid var(--ha-card-border-color,rgba(255,255,255,0.06));font-size:var(--bh-fs-sm);color:var(--secondary-text-color,#8B939F);">Loading Raspberry Pi host telemetry…</div>`;
          }
          const errs = Number(ri.errors_24h || 0);
          const warns = Number(ri.warnings_24h || 0);
          const badgeCls = errs > 0 ? "err" : warns > 0 ? "warn" : "live";
          return `
            <div class="sys-sec">
              <div id="pi-live-wrap">${renderPiLiveHtml(pi)}</div>
              <details id="diag-details" ${this._diagOpen ? "open" : ""} style="margin-top:10px;border:1px solid var(--ha-card-border-color,rgba(255,255,255,0.07));border-radius:4px;padding:7px 10px;">
                <summary class="diag-sum">
                  <span style="font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--secondary-text-color,#9AA3B0);">Stack Logs &amp; Diagnostics (24h)</span>
                  <div class="diag-actions">
                    <button class="pill-btn" id="btn-copy-diag" type="button" style="cursor:pointer;">Copy Logs</button>
                    <button class="pill-btn" id="btn-clear-diag" type="button" style="cursor:pointer;border-color:rgba(245,158,11,0.45);color:var(--bh-warn-fg);">Clear Logs</button>
                    <span class="badge ${badgeCls}" id="diag-badge">${errs} Errors · ${warns} Warnings</span>
                  </div>
                </summary>
                <div style="margin-top:8px;font-size:var(--bh-fs-sm);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;user-select:text;-webkit-user-select:text;">
                  <div id="diag-items-list">${renderDiagItemsHtml(riItems)}</div>
                  <div style="margin-top:6px;color:var(--secondary-text-color,#8B939F);font-family:inherit;">
                    Time-slice debugger: <code>~/3dprint-stack/scripts/debug-slice.py "YYYY-MM-DD HH:MM"</code> (7d raw HA logs · 30d error &amp; telemetry archive)
                  </div>
                </div>
              </details>
            </div>
          `;
        })()}
        ${(() => {
          const curBranch = sv.branch || "master";
          this._selectedDeployRef = resolveSelectedDeployRef(sv, this._selectedDeployRef);
          const selRef = this._selectedDeployRef;
          const outcome = getDeployOutcome(sv);
          const depTime = outcome.deployed_at ? outcome.deployed_at.replace("T", " ").replace("+00:00", " UTC") : "Not yet run via deploy.sh";
          const outcomeBadge = outcome.result && outcome.result !== "PASS"
            ? `<span class="badge ${outcome.result === "REFUSED" ? "warn" : "err"}" style="margin-left:4px;">${escHtml(outcome.result)}</span>`
            : "";
          const outcomeErr = outcome.result && outcome.result !== "PASS" && (outcome.step || outcome.error)
            ? `<div style="margin-top:4px;color:var(--bh-err-fg,#F87171);overflow-wrap:anywhere;">Last attempt ${escHtml(outcome.result)}${outcome.step ? ` at <code>${escHtml(outcome.step)}</code>` : ""}${outcome.error ? `: ${escHtml(outcome.error)}` : ""}</div>`
            : "";
          return `
            <div class="sys-dep">
              <div style="display:flex;flex-direction:column;gap:2px;font-size:var(--bh-fs-sm);">
                <div style="display:flex;align-items:center;gap:6px;font-size:var(--bh-fs-sm);font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--secondary-text-color,#9AA3B0);">
                  <span>Stack Deployment (deploy.sh)</span>
                  <span class="dep-tip-wrap" id="dep-tip-wrap">
                    <button type="button" class="dep-tip-btn" id="dep-tip-btn" aria-label="How stack deployment works">?</button>
                    <div class="dep-tip-pop">
                      <b>How Pi Deployment Works</b>
                      <ul>
                        <li><b>Merging on GitHub does NOT auto-update the Pi</b> (prevents surprise restarts mid-print).</li>
                        <li><b>After merging a PR to <code>master</code>:</b> Pick <code>master</code> and click <b>Deploy</b> (runs in ≤1 min) — or ask Antigravity to run <code>./deploy.sh master</code> over SSH for the same result right away.</li>
                        <li><b>Test-drive an unmerged branch:</b> Pick a branch in the dropdown and click <b>Deploy</b>. The badge turns amber (<b>TEST</b>). Select <code>master</code> and click <b>Deploy</b> when done or to roll back.</li>
                        <li><b>Safety:</b> Refuses to deploy while a print is running. Every <code>master</code> deploy stamps a <code>deploy-*</code> rollback tag.</li>
                      </ul>
                    </div>
                  </span>
                </div>
                <div style="color:var(--secondary-text-color,#8B939F);overflow-wrap:anywhere;">
                  Ref: <b style="color:var(--primary-text-color,#EEF2F6);">${escHtml(curBranch)}</b> @ <code>${escHtml(sv.commit || "—")}</code>
                  ${sv.deploy_tag ? ` · Tag: <code>${escHtml(sv.deploy_tag)}</code>` : ""}
                  ${outcome.result ? ` · ${outcome.result === "PASS" ? "Deployed" : "Last attempt"}: <b>${escHtml(outcome.result)}</b>` : ""}${outcomeBadge}
                  · ${escHtml(depTime)}${outcome.deployed_by ? ` (${escHtml(outcome.deployed_by)})` : ""}
                </div>
                ${outcomeErr}
              </div>
              <div class="dep-controls">
                <button type="button" class="pill-btn" id="deploy-ref-btn" style="cursor:pointer;display:inline-flex;align-items:center;gap:6px;min-width:130px;justify-content:space-between;">
                  <span id="deploy-ref-lbl">${escHtml(selRef)}</span>
                  <span style="opacity:0.65;font-size:var(--bh-fs-xs);">▾</span>
                </button>
                <button class="pill-btn ${this._deployArmed && this._deployArmed.ref === selRef && this._deployArmed.expiresAt > Date.now() ? "warn" : "accent"}" id="btn-deploy-ref" style="cursor:pointer;" ${this._deployUiStatus || sv.deploying_ref ? "disabled" : ""}>${escHtml(this._deployUiStatus || (sv.deploying_ref ? `Deploying ${sv.deploying_ref}…` : (this._deployArmed && this._deployArmed.ref === selRef && this._deployArmed.expiresAt > Date.now() ? `Tap again to deploy ${selRef}` : "Deploy")))}</button>
              </div>
            </div>
          `;
        })()}
        ${(() => {
          let beta3d = false;
          let vectorArt = false;
          try { beta3d = localStorage.getItem("bh_chamber_3d_beta_v1") === "1"; } catch (_) {}
          try { vectorArt = localStorage.getItem("bh_x2d_vector_art_v1") === "1"; } catch (_) {}
          return `
            <div style="border-top:1px solid var(--ha-card-border-color,rgba(255,255,255,0.08));padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:var(--bh-fs-xs);">
              <div style="min-width:200px;flex:1;">
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;">
                  <span style="font-weight:700;color:var(--primary-text-color,#EEF2F6);">Live 3D Chamber</span>
                  <span class="badge ${beta3d ? "live" : ""}" id="beta-3d-badge">${beta3d ? "3D PART" : "BENCHY"}</span>
                </div>
                <div style="color:var(--secondary-text-color,#8B939F);">
                  Show your actual 3D G-code part growing layer-by-layer in the X2D chamber, or turn off for the representative progress Benchy (saved per device).
                </div>
              </div>
              <button type="button" class="pill-btn ${beta3d ? "accent" : ""}" id="btn-toggle-beta-3d" style="cursor:pointer;">${beta3d ? "Live 3D Chamber: ON" : "Enable Live 3D Chamber"}</button>
            </div>
            <div style="border-top:1px solid var(--ha-card-border-color,rgba(255,255,255,0.08));padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:var(--bh-fs-xs);">
              <div style="min-width:200px;flex:1;">
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;">
                  <span style="font-weight:700;color:var(--primary-text-color,#EEF2F6);">X2D Artwork Style</span>
                  <span class="badge ${vectorArt ? "live" : ""}" id="x2d-art-badge">${vectorArt ? "VECTOR SVG" : "REALISTIC"}</span>
                </div>
                <div style="color:var(--secondary-text-color,#8B939F);">
                  Try the crisp vector SVG X2D &amp; chamber drawings, or keep the default realistic WebP photos &amp; Benchy spritesheets (saved per device).
                </div>
              </div>
              <button type="button" class="pill-btn ${vectorArt ? "accent" : ""}" id="btn-toggle-x2d-art" style="cursor:pointer;">${vectorArt ? "Vector SVG: ON" : "Try Vector SVG"}</button>
            </div>
          `;
        })()}
      </ha-card>
    `;

    this.shadowRoot.getElementById("btn-toggle-beta-3d")?.addEventListener("click", () => {
      let cur = false;
      try { cur = localStorage.getItem("bh_chamber_3d_beta_v1") === "1"; } catch (_) {}
      const next = !cur;
      try { localStorage.setItem("bh_chamber_3d_beta_v1", next ? "1" : "0"); } catch (_) {}
      const btn = this.shadowRoot.getElementById("btn-toggle-beta-3d");
      const badge = this.shadowRoot.getElementById("beta-3d-badge");
      if (btn) {
        btn.className = `pill-btn ${next ? "accent" : ""}`;
        btn.textContent = next ? "Live 3D Chamber: ON" : "Enable Live 3D Chamber";
      }
      if (badge) {
        badge.className = `badge ${next ? "live" : ""}`;
        badge.textContent = next ? "3D PART" : "BENCHY";
      }
    });
    this.shadowRoot.getElementById("btn-toggle-x2d-art")?.addEventListener("click", () => {
      let cur = false;
      try { cur = localStorage.getItem("bh_x2d_vector_art_v1") === "1"; } catch (_) {}
      const next = !cur;
      try { localStorage.setItem("bh_x2d_vector_art_v1", next ? "1" : "0"); } catch (_) {}
      const btn = this.shadowRoot.getElementById("btn-toggle-x2d-art");
      const badge = this.shadowRoot.getElementById("x2d-art-badge");
      if (btn) {
        btn.className = `pill-btn ${next ? "accent" : ""}`;
        btn.textContent = next ? "Vector SVG: ON" : "Try Vector SVG";
      }
      if (badge) {
        badge.className = `badge ${next ? "live" : ""}`;
        badge.textContent = next ? "VECTOR SVG" : "REALISTIC";
      }
    });
    this.shadowRoot.getElementById("btn-ref-all")?.addEventListener("click", () => {
      this._hass.callService("script", "refresh_bambu_hub_stats", {});
      this._fetchPiHealth(true);
    });
    this.shadowRoot.getElementById("btn-reload-stale")?.addEventListener("click", () => {
      window.location.reload();
    });
    const diagDet = this.shadowRoot.getElementById("diag-details");
    if (diagDet) {
      diagDet.addEventListener("toggle", () => { this._diagOpen = diagDet.open; });
    }
    bindDiagItemListeners();
    if (this._tipOpen) this.shadowRoot.getElementById("dep-tip-wrap")?.classList.add("open");
    this.shadowRoot.getElementById("dep-tip-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const w = this.shadowRoot.getElementById("dep-tip-wrap");
      if (w) { w.classList.toggle("open"); this._tipOpen = w.classList.contains("open"); }
    });
    this.shadowRoot.getElementById("deploy-ref-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const btn = ev.currentTarget;
      const opts = buildDeployOptions(sv);
      openCustomSelectMenu(btn, opts, resolveSelectedDeployRef(sv, this._selectedDeployRef), (val) => {
        this._selectedDeployRef = val;
        if (this._deployArmTimer) { clearTimeout(this._deployArmTimer); this._deployArmTimer = null; }
        this._deployArmed = null;
        const lbl = this.shadowRoot.getElementById("deploy-ref-lbl");
        if (lbl) lbl.textContent = val;
        const depBtn = this.shadowRoot.getElementById("btn-deploy-ref");
        if (depBtn && !this._deployUiStatus && !sv.deploying_ref) {
          depBtn.textContent = "Deploy";
          depBtn.classList.remove("warn");
          depBtn.classList.add("accent");
        }
      });
    });
    this.shadowRoot.getElementById("btn-deploy-ref")?.addEventListener("click", () => {
      const ref = resolveSelectedDeployRef(sv, this._selectedDeployRef).trim();
      if (!ref || ref === "detached" || !/^[A-Za-z0-9._\/-]+$/.test(ref) || ref.includes("..")) return;
      const step = stepDeployConfirm(this._deployArmed, ref, Date.now(), 8000);
      if (this._deployArmTimer) { clearTimeout(this._deployArmTimer); this._deployArmTimer = null; }
      this._deployArmed = step.armed;
      if (!step.confirmed) {
        const depBtn = this.shadowRoot.getElementById("btn-deploy-ref");
        if (depBtn) {
          depBtn.textContent = step.label;
          depBtn.classList.remove("accent");
          depBtn.classList.add("warn");
        }
        this._deployArmTimer = setTimeout(() => {
          this._deployArmed = null;
          this._deployArmTimer = null;
          const b = this.shadowRoot?.getElementById("btn-deploy-ref");
          if (b && !this._deployUiStatus && !this._stackVer?.deploying_ref) {
            b.textContent = "Deploy";
            b.classList.remove("warn");
            b.classList.add("accent");
          }
        }, 8000);
        return;
      }
      this._hass.callService("shell_command", "trigger_stack_deploy", { ref });
      this._startDeployWatch(ref, sv.deployed_at, sv.commit, sv.js_version, sv.last_attempt?.deployed_at || "");
    });
    this.shadowRoot.getElementById("btn-run-backup")?.addEventListener("click", (ev) => {
      const btn = ev.currentTarget;
      this._hass.callService("shell_command", "trigger_stack_backup", {});
      btn.textContent = "Backup Queued (<=1m)";
      btn.disabled = true;
      setTimeout(() => { btn.textContent = "Run Backup Now"; btn.disabled = false; }, 10000);
    });
    this.shadowRoot.getElementById("btn-rebuild-vault")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      btn.textContent = "Rebuilding...";
      try {
        const res = await vaultFetch(this._hass, "/api/projects?force=1", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        btn.textContent = "Vault Rebuilt";
      } catch (_) {
        btn.textContent = "Vault Error";
      }
      setTimeout(() => { btn.textContent = "Rebuild Vault Index"; }, 3000);
    });
    this.shadowRoot.getElementById("btn-sys-export-csv")?.addEventListener("click", (ev) => downloadVaultExport(this._hass, "csv", ev.currentTarget));
    this.shadowRoot.getElementById("btn-sys-export-json")?.addEventListener("click", (ev) => downloadVaultExport(this._hass, "json", ev.currentTarget));
    this.shadowRoot.getElementById("btn-copy-diag")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const btn = ev.currentTarget;
      const pi = this._piHealth || {};
      const m = pi.mem || {};
      const s = pi.stack_ram || {};
      const v = pi.vscode || {};
      const ri = pi.recent_issues || {};
      const lines = [
        `=== Raspberry Pi Diagnostics (${new Date().toLocaleString()}) ===`,
        `Model: ${pi.model || "?"} | Uptime: ${pi.uptime?.human || "?"} | Throttle: ${pi.throttled || "?"}`,
        `CPU: ${pi.cpu_pct ?? "?"}% | Load: ${(pi.load || []).join("/")} | Temp: ${pi.temp?.f ?? "?"}F (${pi.temp?.c ?? "?"}C)`,
        `RAM: ${m.used_mb ?? "?"}/${m.total_mb ?? "?"}MB (${m.used_pct ?? "?"}%) | zram: ${m.swap_used_mb ?? "?"}MB | Stack: ${s.total_mb ?? "?"}MB | VSCode: ${v.ram_mb ?? "?"}MB (${v.active ?? 0} active, ${v.orphaned ?? 0} orphaned)`,
        `24h Logs: ${ri.errors_24h ?? 0} errors, ${ri.warnings_24h ?? 0} warnings`,
        ...(ri.items || []).map((it) => `[${it.ts || ""}] [${it.svc} ${it.lvl}] ${it.msg}`),
      ];
      const text = lines.join("\n");
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        }
        btn.textContent = "Copied!";
      } catch (_) {
        btn.textContent = "Copy Failed";
      }
      setTimeout(() => { btn.textContent = "Copy Logs"; }, 2500);
    });
    this.shadowRoot.getElementById("btn-clear-diag")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const btn = ev.currentTarget;
      btn.textContent = "Clearing...";
      try {
        const res = await vaultFetch(this._hass, "/api/clear-logs", { method: "POST" });
        if (res.ok) {
          btn.textContent = "Cleared!";
          this._fetchPiHealth(true);
        } else {
          btn.textContent = "Error";
        }
      } catch (_) {
        btn.textContent = "Error";
      }
      setTimeout(() => { btn.textContent = "Clear Logs"; }, 2500);
    });
    this.shadowRoot.querySelectorAll(".tog").forEach((b) => {
      b.addEventListener("click", () => {
        const eid = b.dataset.eid;
        const dom = eid.split(".")[0];
        this._hass.callService(dom, "toggle", { entity_id: eid });
      });
    });
    this.syncTheme();
  }
}


