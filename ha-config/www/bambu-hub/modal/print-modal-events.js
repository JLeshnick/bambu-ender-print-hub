import {
  escHtml,
  fmtClock,
  fmtDurMs,
  mdiIcon,
} from "../core/util.js";

/**
 * Parse a print's archived `ha_event_log` JSON string (or object).
 * Returns null if empty/unparseable.
 */
export function parseHaEventArchive(raw) {
  if (!raw) return null;
  if (typeof raw === "object") {
    return (Array.isArray(raw.events) || Array.isArray(raw.progress) || (raw.series && typeof raw.series === "object"))
      ? raw
      : null;
  }
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && (Array.isArray(parsed.events) || Array.isArray(parsed.progress) || parsed.series)) {
      return parsed;
    }
  } catch (_) {}
  return null;
}

/**
 * Convert an archived `ha_event_log.series` map into the `{ [entityId]: [{ts, v}] }`
 * shape expected by `buildModalTelemetryView` when HA Recorder has purged old states (>120d).
 */
export function archivedSeriesToTelemetry(archive, prefix) {
  if (!archive || !archive.series || typeof archive.series !== "object") return null;
  const p = archive.prefix || prefix || "x2d_00m00a000000000";
  const out = {};
  let any = false;
  for (const [skey, pts] of Object.entries(archive.series)) {
    if (!Array.isArray(pts) || pts.length < 2) continue;
    const eid = skey.includes(".") ? skey : `sensor.${p}_${skey}`;
    out[eid] = pts
      .filter((pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
      .map((pt) => ({ ts: Number(pt[0]), v: Number(pt[1]) }));
    if (out[eid].length >= 2) any = true;
  }
  return any ? out : null;
}

export function formatSlotShort(slotKey) {
  const s = String(slotKey || "").trim();
  const m = s.match(/^tray_(\d+)$/i);
  if (m) return `T${m[1]}`;
  if (s === "external_2") return "Ext 2";
  if (s === "external_1") return "Ext 1";
  return s;
}

export function formatSlotLabel(slotKey) {
  const s = String(slotKey || "").trim();
  const m = s.match(/^tray_(\d+)$/i);
  if (m) return `Tray ${m[1]}`;
  if (s === "external_2") return "External 2";
  if (s === "external_1") return "External 1";
  return s;
}

export function classifyEventEntity(entityKey) {
  const e = String(entityKey || "").toLowerCase();
  if (e.includes("hms") || e.includes("error")) return "hms";
  if (e.includes("tray") || e.includes("ams") || e.includes("externalspool") || e.includes("extruder_filament") || e.includes("active_nozzle")) return "tray";
  if (e === "print_progress" || e === "current_layer" || e === "total_layer_count") return "progress";
  if (e === "print_status" || e === "current_stage" || e === "task_name" || e === "print_weight" || e === "gcode_filename" || e === "skipped_objects" || e.includes("door")) return "stage";
  return "other";
}

function lookupProgressAt(progressRows, tsMs) {
  if (!Array.isArray(progressRows) || !progressRows.length) return { pct: null, layer: null };
  let lo = 0, hi = progressRows.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (Number(progressRows[mid]?.[0] || 0) <= tsMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (ans < 0) return { pct: null, layer: null };
  const row = progressRows[ans];
  return {
    pct: row[1] != null ? Number(row[1]) : null,
    layer: row[2] != null ? Number(row[2]) : null,
  };
}

function formatEntityLabel(entityKey) {
  return String(entityKey || "")
    .replace(/^bin:/, "")
    .replace(/^ams_1_/, "AMS ")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function summarizeAttrs(entityKey, attrs) {
  if (!attrs || typeof attrs !== "object") return "";
  const e = String(entityKey || "").toLowerCase();
  if (e === "active_tray") {
    const parts = [];
    if (attrs.ams_index != null && attrs.tray_index != null) {
      const a = Number(attrs.ams_index);
      const t = Number(attrs.tray_index);
      if (a >= 0 && a < 16) parts.push(`AMS ${a + 1} Tray ${t + 1}`);
      else if (a === 254 || a === 255) parts.push(`Ext (${a})`);
    }
    if (attrs.color) parts.push(String(attrs.color).slice(0, 7));
    if (attrs.type) parts.push(String(attrs.type));
    return parts.join(" · ");
  }
  if (e.startsWith("ams_1_tray_")) {
    const parts = [];
    if (attrs.empty === true) parts.push("empty");
    if (attrs.active === true) parts.push("active");
    if (attrs.state != null) parts.push(`state=${attrs.state}`);
    if (attrs.color && attrs.color !== "#00000000") parts.push(String(attrs.color).slice(0, 7));
    return parts.join(" · ");
  }
  if (e === "task_name" && Array.isArray(attrs.ams_mapping)) {
    const slots = attrs.ams_mapping
      .map((m) => (m && typeof m === "object" && Number(m.ams) >= 0 && Number(m.ams) < 16 ? `T${Number(m.tray) + 1}` : "—"))
      .join(", ");
    return `ams_mapping=[${slots}]`;
  }
  if (e === "print_weight") {
    const trays = Object.entries(attrs)
      .filter(([k]) => /tray|external/i.test(k))
      .map(([k, v]) => `${k}: ${v}g`);
    return trays.join(" · ");
  }
  if (e.includes("hms_errors")) {
    const code = attrs["1-Code"] || "";
    const err = attrs["1-Error"] || "";
    if (code || err) return [code, err].filter(Boolean).join(" — ");
    if (attrs.Count != null) return `Count=${attrs.Count}`;
  }
  const keys = Object.keys(attrs).slice(0, 4);
  return keys.map((k) => {
    const v = attrs[k];
    const vs = typeof v === "object" ? JSON.stringify(v) : String(v);
    return `${k}=${vs.length > 48 ? `${vs.slice(0, 45)}…` : vs}`;
  }).join(" · ");
}

/**
 * Build interactive HTML for the HA Event Timeline inside the Print Detail modal's Raw Details tab.
 */
export function buildHaEventLogView({ p, archive, filter = "all", query = "" }) {
  const eventsList = Array.isArray(p?.events) ? p.events : [];
  const refillEvents = eventsList.filter((ev) => ev && ev.type === "ams_auto_refill");
  const hmsEvents = eventsList.filter((ev) => ev && ev.type === "hms_error");

  const startMs = Number(p?.start_ms) || 0;
  const rawDiscrete = Array.isArray(archive?.events) ? archive.events : [];
  const progressRows = Array.isArray(archive?.progress) ? archive.progress : [];

  // Build unified row list; include progress ticks only when filter === "progress"
  let rows = [];
  if (filter === "progress") {
    rows = progressRows.map((pr) => ({
      t: Number(pr[0]) || 0,
      e: "progress",
      cat: "progress",
      s: `${pr[1] != null ? `${pr[1]}%` : "—"}${pr[2] != null ? ` · Layer ${pr[2]}` : ""}`,
      a: null,
      pct: pr[1],
      layer: pr[2],
    }));
  } else {
    rows = rawDiscrete.map((ev) => {
      const ts = Number(ev.t) || 0;
      const pos = lookupProgressAt(progressRows, ts);
      return {
        t: ts,
        e: String(ev.e || ""),
        cat: classifyEventEntity(ev.e),
        s: String(ev.s ?? ""),
        a: ev.a && typeof ev.a === "object" ? ev.a : null,
        pct: pos.pct,
        layer: pos.layer,
      };
    });
    if (filter !== "all") {
      rows = rows.filter((r) => r.cat === filter);
    }
  }

  const q = String(query || "").trim().toLowerCase();
  if (q) {
    rows = rows.filter((r) => {
      const hay = `${r.e} ${r.s} ${r.a ? JSON.stringify(r.a) : ""}`.toLowerCase();
      return hay.includes(q);
    });
  }

  const counts = {
    all: rawDiscrete.length,
    tray: rawDiscrete.filter((ev) => classifyEventEntity(ev.e) === "tray").length,
    hms: rawDiscrete.filter((ev) => classifyEventEntity(ev.e) === "hms").length,
    stage: rawDiscrete.filter((ev) => classifyEventEntity(ev.e) === "stage").length,
    progress: progressRows.length,
  };

  const catBadgeStyle = (cat, stateStr) => {
    const sl = String(stateStr || "").toLowerCase();
    if (cat === "hms" && sl === "on") {
      return "background:rgba(224,82,82,0.16);color:var(--bh-err-fg,#F87171);border:1px solid rgba(224,82,82,0.40);";
    }
    if (cat === "tray") {
      return "background:rgba(245,158,11,0.14);color:var(--bh-warn-fg,#FBBF24);border:1px solid rgba(245,158,11,0.35);";
    }
    if (cat === "hms") {
      return "background:rgba(148,163,184,0.14);color:var(--bh-text-muted,#9AA3B0);border:1px solid var(--bh-border);";
    }
    if (cat === "progress") {
      return "background:rgba(0,174,66,0.14);color:var(--bh-accent-fg,#36E875);border:1px solid rgba(0,174,66,0.35);";
    }
    return "background:rgba(59,130,246,0.14);color:var(--bh-info-fg,#93C5FD);border:1px solid rgba(59,130,246,0.35);";
  };

  const summaryBanners = [
    ...refillEvents.map((ev) => {
      const fromLbl = `${formatSlotLabel(ev.from_slot)}${ev.from_spool_id != null ? ` (#${ev.from_spool_id})` : ""}`;
      const toLbl = `${formatSlotLabel(ev.to_slot)}${ev.to_spool_id != null ? ` (#${ev.to_spool_id})` : ""}`;
      const atTs = ev.at ? Date.parse(ev.at) : NaN;
      const atStr = Number.isFinite(atTs) ? fmtClock(atTs, false, true) : "";
      const posStr = [ev.pct != null ? `${Math.round(Number(ev.pct))}%` : "", ev.layer ? `L${ev.layer}` : ""].filter(Boolean).join(" · ");
      return `
        <div style="display:flex;align-items:flex-start;gap:8px;padding:7px 10px;border-radius:4px;border:1px solid rgba(245,158,11,0.42);border-left:3px solid #F59E0B;background:rgba(245,158,11,0.10);font-size:var(--bh-fs-sm,12px);">
          <span style="color:var(--bh-warn-fg,#FBBF24);margin-top:1px;">${mdiIcon("mdi:swap-horizontal", 15)}</span>
          <div style="min-width:0;flex:1;line-height:1.35;">
            <div style="font-weight:700;color:var(--bh-warn-fg,#FBBF24);">AMS Auto-Refill · ${escHtml(fromLbl)} → ${escHtml(toLbl)}</div>
            <div style="font-size:var(--bh-fs-xs,11px);color:var(--bh-text-muted,#9AA3B0);margin-top:2px;">
              ${[atStr, posStr, ev.hms ? `HMS ${ev.hms}` : ""].filter(Boolean).map(escHtml).join(" · ")}
            </div>
          </div>
        </div>
      `;
    }),
    ...hmsEvents.map((ev) => {
      const atTs = ev.at ? Date.parse(ev.at) : NaN;
      const atStr = Number.isFinite(atTs) ? fmtClock(atTs, false, true) : "";
      const posStr = [ev.pct != null ? `${Math.round(Number(ev.pct))}%` : "", ev.layer ? `L${ev.layer}` : ""].filter(Boolean).join(" · ");
      return `
        <div style="display:flex;align-items:flex-start;gap:8px;padding:7px 10px;border-radius:4px;border:1px solid rgba(224,82,82,0.42);border-left:3px solid #E05252;background:rgba(224,82,82,0.10);font-size:var(--bh-fs-sm,12px);">
          <span style="color:var(--bh-err-fg,#F87171);margin-top:1px;">${mdiIcon("mdi:alert-outline", 15)}</span>
          <div style="min-width:0;flex:1;line-height:1.35;">
            <div style="font-weight:700;color:var(--bh-err-fg,#F87171);">${escHtml(ev.summary || `HMS ${ev.hms}`)}</div>
            <div style="font-size:var(--bh-fs-xs,11px);color:var(--bh-text-muted,#9AA3B0);margin-top:2px;">
              ${[atStr, posStr].filter(Boolean).map(escHtml).join(" · ")}
            </div>
          </div>
        </div>
      `;
    }),
  ].join("");

  if (!archive || (!rawDiscrete.length && !progressRows.length)) {
    return `
      <div style="display:flex;flex-direction:column;gap:10px;">
        ${summaryBanners}
        <div style="padding:18px 14px;border:1px solid var(--bh-border);border-radius:4px;background:var(--bh-surface-2);color:var(--bh-text-muted);font-size:var(--bh-fs-sm,12px);line-height:1.5;">
          <div style="font-weight:700;color:var(--bh-text);margin-bottom:4px;">No archived HA Event Timeline for this print yet</div>
          <div>New prints automatically capture all HA state &amp; attribute transitions into <code>prints.db</code> at finish so they stay inspectable past HA Recorder's 120-day retention window.</div>
          <div style="margin-top:6px;">For recent prints still inside HA Recorder, run <code>python3 scripts/backfill_ha_events.py --id ${escHtml(p?.id ?? "")}</code> on the Pi, or switch to <b>End-of-Print Snapshot</b> above.</div>
        </div>
      </div>
    `;
  }

  const seriesCount = archive.series ? Object.keys(archive.series).length : 0;
  const filterBtns = [
    ["all", `All (${counts.all})`],
    ["tray", `Tray & AMS (${counts.tray})`],
    ["hms", `HMS & Errors (${counts.hms})`],
    ["stage", `Stages & Job (${counts.stage})`],
    ["progress", `Progress & Layers (${counts.progress})`],
  ];

  const rowsHtml = rows.length ? rows.map((r) => {
    const relMs = startMs ? (r.t - startMs) : null;
    const relStr = relMs != null ? (relMs >= 0 ? `T+${fmtDurMs(relMs) || "0m"}` : `-${fmtDurMs(Math.abs(relMs))}`) : "";
    const posStr = filter === "progress"
      ? ""
      : [r.pct != null ? `${Math.round(r.pct)}%` : "", r.layer ? `L${r.layer}` : ""].filter(Boolean).join(" · ");
    const attrSum = r.a ? summarizeAttrs(r.e, r.a) : "";
    const rawAttrJson = r.a ? JSON.stringify(r.a, null, 2) : "";
    const isHighlight = (r.cat === "hms" && r.s.toLowerCase() === "on") || (r.e.startsWith("ams_1_tray_") && r.a?.empty === true);
    const rowBg = isHighlight ? "background:rgba(245,158,11,0.06);" : "";

    return `
      <tr style="${rowBg}">
        <td style="padding:5px 7px;border-bottom:1px solid var(--bh-border);white-space:nowrap;font-variant-numeric:tabular-nums;vertical-align:top;">
          <div style="font-weight:600;color:var(--bh-text);">${escHtml(fmtClock(r.t, false, true))}</div>
          ${relStr ? `<div style="font-size:10px;color:var(--bh-text-muted);">${escHtml(relStr)}</div>` : ""}
        </td>
        <td style="padding:5px 7px;border-bottom:1px solid var(--bh-border);white-space:nowrap;font-variant-numeric:tabular-nums;color:var(--bh-text-muted);vertical-align:top;">
          ${posStr ? escHtml(posStr) : "—"}
        </td>
        <td style="padding:5px 7px;border-bottom:1px solid var(--bh-border);white-space:nowrap;vertical-align:top;">
          <span style="display:inline-block;padding:1px 6px;border-radius:3px;font-size:10.5px;font-weight:700;${catBadgeStyle(r.cat, r.s)}">${escHtml(formatEntityLabel(r.e))}</span>
        </td>
        <td style="padding:5px 7px;border-bottom:1px solid var(--bh-border);vertical-align:top;min-width:180px;">
          <div style="display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;">
            <strong style="color:var(--bh-text);word-break:break-word;">${escHtml(r.s)}</strong>
            ${attrSum ? `<span style="font-size:11px;color:var(--bh-text-muted);word-break:break-word;">${escHtml(attrSum)}</span>` : ""}
          </div>
          ${rawAttrJson ? `
            <details style="margin-top:3px;">
              <summary style="cursor:pointer;font-size:10.5px;color:var(--bh-info-fg,#93C5FD);user-select:none;">raw attributes</summary>
              <pre style="margin:4px 0 2px;padding:6px 8px;background:var(--bh-surface-0);border:1px solid var(--bh-border);border-radius:3px;font-size:10.5px;line-height:1.4;overflow-x:auto;color:var(--bh-text);white-space:pre-wrap;word-break:break-word;">${escHtml(rawAttrJson)}</pre>
            </details>
          ` : ""}
        </td>
      </tr>
    `;
  }).join("") : `<tr><td colspan="4" style="padding:16px;text-align:center;color:var(--bh-text-muted);font-size:var(--bh-fs-sm,12px);">No events match the current filter.</td></tr>`;

  return `
    <div style="display:flex;flex-direction:column;gap:9px;">
      ${summaryBanners}
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;">
        <div style="display:flex;flex-wrap:wrap;gap:4px;" id="ha-ev-filters">
          ${filterBtns.map(([fk, flbl]) => `<button type="button" class="m-subtab ${filter === fk ? "active" : ""}" data-evf="${fk}">${escHtml(flbl)}</button>`).join("")}
        </div>
        <div style="display:flex;align-items:center;gap:5px;flex:1 1 180px;justify-content:flex-end;">
          <input type="text" id="ha-ev-search" value="${escHtml(query)}" placeholder="Search entity, state, HMS…" style="height:26px;padding:0 8px;min-width:130px;max-width:210px;width:100%;box-sizing:border-box;background:var(--bh-surface-1);color:var(--bh-text);border:1px solid var(--bh-border-strong);border-radius:3px;font-size:var(--bh-fs-xs,11px);font-family:inherit;" />
          <button type="button" class="btn" id="btn-copy-ha-log" style="height:26px;padding:0 8px;font-size:var(--bh-fs-xs,11px);">Copy JSON</button>
        </div>
      </div>
      <div style="font-size:11px;color:var(--bh-text-muted);display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;">
        <span>Showing <strong>${rows.length}</strong> transition${rows.length === 1 ? "" : "s"}${seriesCount ? ` · ${seriesCount} numeric sensor curves archived` : ""}</span>
        ${archive.captured_at ? `<span>Archived ${escHtml(fmtClock(Date.parse(archive.captured_at), true))}</span>` : ""}
      </div>
      <div style="border:1px solid var(--bh-border);border-radius:4px;overflow-x:auto;background:var(--bh-surface-2);">
        <table style="width:100%;border-collapse:collapse;font-size:var(--bh-fs-sm,12px);text-align:left;">
          <thead>
            <tr style="background:var(--bh-surface-1);color:var(--bh-text-muted);font-size:10.5px;text-transform:uppercase;letter-spacing:0.04em;">
              <th style="padding:6px 7px;border-bottom:1px solid var(--bh-border);">Time</th>
              <th style="padding:6px 7px;border-bottom:1px solid var(--bh-border);">Pos</th>
              <th style="padding:6px 7px;border-bottom:1px solid var(--bh-border);">Entity</th>
              <th style="padding:6px 7px;border-bottom:1px solid var(--bh-border);">State &amp; Raw Attributes</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;
}
