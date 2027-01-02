import {
  installHardwareSlot,
  loadHardwareDetails,
  loadPrintTimeline,
  markHardwareServiced,
} from "../core/api.js";
import { buildPlateIconSvg, isPrinterActiveForHardware, nozzleIconSvg } from "../core/hardware-icons.js";
import { mountModalShell } from "../core/modal-shell.js";
import { installDataTips } from "../core/tip.js";
import {
  PREFIX_DEFAULT,
  escHtml,
  fmtClock,
  getPrintColors,
  isLightTheme,
  mdiIcon,
  showToast,
} from "../core/util.js";
import { openPrintModal } from "./print-modal.js";

let _activeHwModal = null;
let _activeHwShell = null;

export function closeHardwareModal() {
  const sh = _activeHwShell;
  _activeHwShell = null;
  if (_activeHwModal) {
    _activeHwModal.remove();
    _activeHwModal = null;
  }
  if (sh) sh.unmount();
}

function _fmtDateShort(iso) {
  if (!iso) return "Never";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso.slice(0, 10);
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function _slotLabel(slot) {
  if (slot === "x2d:plate") return "X2D Plate";
  if (slot === "x2d:left") return "X2D Left";
  if (slot === "x2d:right") return "X2D Right";
  if (slot === "ender_s1_plus:plate") return "Ender S1+ Plate";
  if (slot === "ender_s1_plus:nozzle") return "Ender S1+ Nozzle";
  return slot || "";
}

function _renderTimelineSvg(timeline, unit) {
  if (!Array.isArray(timeline) || !timeline.length) {
    return `<div class="hwm-empty">No print history recorded yet.</div>`;
  }
  const maxP = Math.max(1, ...timeline.map((b) => Number(b.prints || 0)));
  const bars = timeline.map((b) => {
    const p = Number(b.prints || 0);
    const h = Number(b.hours || 0);
    const pct = Math.max(6, Math.round((p / maxP) * 100));
    const hasFail = Number(b.fail || 0) > 0;
    const tip = `${b.label} (${unit === "week" ? "Week" : "Month"})\n${p} print${p === 1 ? "" : "s"} · ${h.toFixed(1)} h\n${b.ok || 0} ok · ${b.fail || 0} failed`;
    return `
      <div class="hwm-bar-col" data-tip="${escHtml(tip)}">
        <div class="hwm-bar-val">${p}</div>
        <div class="hwm-bar-track">
          <div class="hwm-bar-fill ${hasFail ? "has-fail" : ""}" style="height:${pct}%;"></div>
        </div>
        <div class="hwm-bar-lbl">${escHtml(b.label)}</div>
      </div>
    `;
  }).join("");
  return `<div class="hwm-chart">${bars}</div>`;
}

export function openHardwareModal(hass, itemId, opts = {}) {
  closeHardwareModal();

  const overlay = document.createElement("div");
  overlay.className = `bh-hwm-overlay${isLightTheme(hass) ? " bh-light" : ""}`;
  overlay.innerHTML = `
    <style>
      .bh-hwm-overlay {
        --hwm-bg: #0E1013;
        --hwm-surface: #15181D;
        --hwm-surface-2: #1B1F26;
        --hwm-border: rgba(255,255,255,0.10);
        --hwm-border-strong: rgba(255,255,255,0.20);
        --hwm-text: #EEF2F6;
        --hwm-muted: #9AA3B0;
        --hwm-accent-fg: #36E875;
        --hwm-accent-bg: rgba(0,200,77,0.14);
        --hwm-accent-bd: rgba(0,200,77,0.48);
        --hwm-warn-fg: #FBBF24;
        --hwm-err-fg: #F87171;
        --hwm-info-fg: #93C5FD;
        position: fixed; inset: 0; z-index: 9998;
        background: rgba(6,8,12,0.82); backdrop-filter: blur(4px);
        display: flex; align-items: center; justify-content: center; padding: 16px;
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-variant-numeric: tabular-nums;
        color: var(--hwm-text);
      }
      .bh-hwm-overlay.bh-light {
        --hwm-bg: #EEF2F6;
        --hwm-surface: #FFFFFF;
        --hwm-surface-2: #F8FAFC;
        --hwm-border: rgba(15,23,42,0.12);
        --hwm-border-strong: rgba(15,23,42,0.24);
        --hwm-text: #0F172A;
        --hwm-muted: #475569;
        --hwm-accent-fg: #065F26;
        --hwm-accent-bg: rgba(0,174,66,0.12);
        --hwm-accent-bd: rgba(0,174,66,0.45);
        --hwm-warn-fg: #92400E;
        --hwm-err-fg: #991B1B;
        --hwm-info-fg: #1E40AF;
        background: rgba(15,23,42,0.52);
      }
      .hwm-dlg {
        width: min(860px, 100%); max-height: calc(100vh - 32px);
        background: var(--hwm-surface); border: 1px solid var(--hwm-border-strong);
        border-radius: 5px; display: flex; flex-direction: column; overflow: hidden;
        box-shadow: 0 22px 54px rgba(0,0,0,0.62);
      }
      .hwm-hdr {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
        padding: 11px 14px; border-bottom: 1px solid var(--hwm-border); background: var(--hwm-surface-2);
      }
      .hwm-title-grp { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }
      .hwm-name { font-size: 15px; font-weight: 800; color: var(--hwm-text); }
      .hwm-sub { font-size: 11.5px; color: var(--hwm-muted); }
      .hwm-hdr-acts { display: flex; align-items: center; gap: 6px; flex-shrink: 0; flex-wrap: wrap; }
      .hwm-btn {
        appearance: none; display: inline-flex; align-items: center; gap: 5px;
        height: 28px; padding: 0 10px; border-radius: 4px;
        border: 1px solid var(--hwm-border-strong); background: var(--hwm-bg);
        color: var(--hwm-text); font-size: 11.5px; font-weight: 700; cursor: pointer; font-family: inherit;
      }
      .hwm-btn:hover { border-color: var(--hwm-text); }
      .hwm-btn.primary { background: var(--hwm-accent-bg); border-color: var(--hwm-accent-bd); color: var(--hwm-accent-fg); }
      .hwm-close {
        appearance: none; width: 28px; height: 28px; border-radius: 4px;
        border: 1px solid var(--hwm-border); background: transparent; color: var(--hwm-muted);
        display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
      }
      .hwm-close:hover { color: var(--hwm-text); border-color: var(--hwm-border-strong); }
      .hwm-body {
        padding: 12px 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px;
      }
      .hwm-kpis {
        display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px;
      }
      .hwm-kpi {
        padding: 8px 10px; border: 1px solid var(--hwm-border); border-radius: 4px; background: var(--hwm-surface-2);
        display: flex; flex-direction: column; gap: 2px;
      }
      .hwm-kpi-lbl { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--hwm-muted); }
      .hwm-kpi-val { font-size: 16px; font-weight: 800; color: var(--hwm-text); }
      .hwm-kpi-sub { font-size: 10.5px; color: var(--hwm-muted); }
      .hwm-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .hwm-sec {
        border: 1px solid var(--hwm-border); border-radius: 4px; background: var(--hwm-surface-2);
        padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;
      }
      .hwm-sec-t {
        font-size: 10.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.07em;
        color: var(--hwm-muted); display: flex; justify-content: space-between; align-items: center;
      }
      .hwm-bar-row { display: flex; flex-direction: column; gap: 3px; }
      .hwm-bar-head { display: flex; justify-content: space-between; gap: 8px; font-size: 11.5px; }
      .hwm-track { height: 6px; border-radius: 2px; background: rgba(128,128,128,0.18); overflow: hidden; display: flex; }
      .hwm-fill { height: 100%; background: #38BDF8; }
      .hwm-fill.ok { background: #22C55E; }
      .hwm-fill.warn { background: #F59E0B; }
      .hwm-fill.err { background: #EF4444; }
      .hwm-chart {
        display: flex; align-items: flex-end; gap: 6px; height: 112px; padding-top: 14px;
      }
      .hwm-bar-col {
        flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; align-items: center; gap: 3px;
      }
      .hwm-bar-val { font-size: 10px; font-weight: 700; color: var(--hwm-muted); }
      .hwm-bar-track {
        flex: 1; width: 100%; max-width: 28px; display: flex; align-items: flex-end;
        background: rgba(128,128,128,0.10); border-radius: 2px; overflow: hidden;
      }
      .hwm-bar-fill { width: 100%; background: #38BDF8; border-radius: 2px 2px 0 0; }
      .hwm-bar-fill.has-fail { background: linear-gradient(180deg, #F59E0B 0%, #38BDF8 45%); }
      .hwm-bar-lbl { font-size: 9.5px; color: var(--hwm-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
      .hwm-prints { display: flex; flex-direction: column; max-height: 240px; overflow-y: auto; }
      .hwm-pr-row {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 6px 8px; border-bottom: 1px solid var(--hwm-border); cursor: pointer; font-size: 12px;
      }
      .hwm-pr-row:last-child { border-bottom: none; }
      .hwm-pr-row:hover { background: var(--hwm-bg); }
      .hwm-badge {
        font-size: 10px; font-weight: 800; padding: 1px 6px; border-radius: 3px;
        border: 1px solid var(--hwm-border); color: var(--hwm-muted); white-space: nowrap;
      }
      .hwm-badge.live { border-color: var(--hwm-accent-bd); background: var(--hwm-accent-bg); color: var(--hwm-accent-fg); }
      .hwm-badge.fail { border-color: rgba(248,113,113,0.45); color: var(--hwm-err-fg); }
      .hwm-badge.warn { border-color: rgba(251,191,36,0.45); color: var(--hwm-warn-fg); }
      .hwm-empty { padding: 14px; text-align: center; color: var(--hwm-muted); font-size: 12px; }
      @media (max-width: 720px) {
        .hwm-grid { grid-template-columns: 1fr; }
      }
    </style>
    <div class="hwm-dlg" role="dialog" aria-modal="true" aria-label="Hardware Details">
      <div class="hwm-hdr">
        <div class="hwm-title-grp" id="hwm-hdr-title"><span class="hwm-name">Loading hardware…</span></div>
        <div class="hwm-hdr-acts" id="hwm-hdr-acts">
          <button type="button" class="hwm-close" id="hwm-close" aria-label="Close">${mdiIcon("mdi:close", 16)}</button>
        </div>
      </div>
      <div class="hwm-body" id="hwm-body">
        <div class="hwm-empty">Loading hardware analytics…</div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  _activeHwModal = overlay;
  installDataTips({ shadowRoot: overlay });

  const renderData = (data) => {
    const it = data.item;
    const st = it.stats || {};
    const isPlate = it.kind === "plate";
    const ic = isPlate
      ? buildPlateIconSvg(it.visual_style, { size: 26, name: it.name, printerId: it.printer_id, accentColor: it.accent_color })
      : nozzleIconSvg(it.visual_style, { size: 24, name: it.name, printerId: it.printer_id, accentColor: it.accent_color });
    const titleEl = overlay.querySelector("#hwm-hdr-title");
    if (titleEl) {
      titleEl.innerHTML = `
        ${ic}
        <div style="min-width:0;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="hwm-name">${escHtml(it.name)}</span>
            <span class="hwm-badge">${it.printer_id === "ender_s1_plus" ? "S1+" : "X2D"}</span>
            ${it.installed_slot ? `<span class="hwm-badge live">INSTALLED · ${escHtml(_slotLabel(it.installed_slot))}</span>` : `<span class="hwm-badge">${escHtml(String(it.status || "active").toUpperCase())}</span>`}
          </div>
          <div class="hwm-sub">${escHtml([it.brand, it.spec, isPlate && it.slicer_bed_type ? `Slicer: ${it.slicer_bed_type}` : ""].filter(Boolean).join(" · "))}</div>
        </div>
      `;
    }

    const actsEl = overlay.querySelector("#hwm-hdr-acts");
    if (actsEl) {
      const slotBtns = [];
      if (it.status !== "retired") {
        if (isPlate) {
          const sl = `${it.printer_id}:plate`;
          if (it.installed_slot !== sl) {
            slotBtns.push(`<button type="button" class="hwm-btn primary" data-hwm-inst="${escHtml(sl)}">Set Active Plate</button>`);
          }
        } else if (it.printer_id === "x2d") {
          if (it.installed_slot !== "x2d:left") slotBtns.push(`<button type="button" class="hwm-btn primary" data-hwm-inst="x2d:left">Install Left</button>`);
          if (it.installed_slot !== "x2d:right") slotBtns.push(`<button type="button" class="hwm-btn primary" data-hwm-inst="x2d:right">Install Right</button>`);
        } else {
          if (it.installed_slot !== "ender_s1_plus:nozzle") slotBtns.push(`<button type="button" class="hwm-btn primary" data-hwm-inst="ender_s1_plus:nozzle">Set Active</button>`);
        }
      }
      const svcLabel = isPlate ? "Mark Washed" : "Mark Serviced";
      actsEl.innerHTML = `
        ${slotBtns.join("")}
        <button type="button" class="hwm-btn" id="hwm-mark-svc" data-tip="Reset ${isPlate ? "wash/cleaning" : "maintenance"} counter to now">${mdiIcon(isPlate ? "mdi:water-check-outline" : "mdi:wrench-check-outline", 14)} ${svcLabel}</button>
        ${typeof opts.onEdit === "function" ? `<button type="button" class="hwm-btn" id="hwm-edit-btn">${mdiIcon("mdi:pencil-outline", 14)} Edit</button>` : ""}
        <button type="button" class="hwm-close" id="hwm-close" aria-label="Close">${mdiIcon("mdi:close", 16)}</button>
      `;
      actsEl.querySelector("#hwm-close")?.addEventListener("click", closeHardwareModal);
      actsEl.querySelector("#hwm-edit-btn")?.addEventListener("click", () => {
        closeHardwareModal();
        opts.onEdit(it);
      });
      actsEl.querySelectorAll("[data-hwm-inst]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const act = isPrinterActiveForHardware(hass, it.printer_id);
          if (act.active) {
            showToast(`Cannot swap ${act.label} hardware while a print is ${act.status || "active"}`, { type: "error" });
            return;
          }
          try {
            await installHardwareSlot(hass, btn.dataset.hwmInst, it.id);
            showToast(`Installed ${it.name}`, { type: "success" });
            await reload();
          } catch (err) {
            showToast(`Install failed: ${err?.message || err}`, { type: "error" });
          }
        });
      });
      actsEl.querySelector("#hwm-mark-svc")?.addEventListener("click", async () => {
        try {
          await markHardwareServiced(hass, it.id, isPlate ? "Washed" : "Serviced");
          showToast(isPlate ? "Marked plate washed — counter reset" : "Marked nozzle serviced — counter reset", { type: "success" });
          await reload();
        } catch (err) {
          showToast(`Failed: ${err?.message || err}`, { type: "error" });
        }
      });
    }

    const wear = data.wear;
    const mats = Array.isArray(data.materials) ? data.materials : [];
    const maxMatP = Math.max(1, ...mats.map((m) => Number(m.prints || 0)));
    const prints = Number(st.prints || 0);
    const avgMin = prints > 0 ? Math.round((Number(st.hours || 0) * 60) / prints) : 0;
    const srTxt = st.success_rate != null ? `${st.success_rate}%` : "—";
    const svcPrints = Number(st.prints_since_service || 0);
    const svcHours = Number(st.hours_since_service || 0);
    const svcWarn = isPlate ? svcPrints >= 15 : svcHours >= 100;

    const wearHtml = wear ? (() => {
      const pct = Number(wear.wear_pct || 0);
      const cls = pct >= 80 ? "err" : (pct >= 50 ? "warn" : "ok");
      const totG = Math.max(1, Number(wear.total_g || 0));
      const abrPct = Math.round((Number(wear.abrasive_g || 0) / totG) * 100);
      return `
        <div class="hwm-sec">
          <div class="hwm-sec-t"><span>Nozzle Wear Estimate</span><span>${escHtml(wear.tier)}</span></div>
          <div class="hwm-bar-row">
            <div class="hwm-bar-head">
              <b>${pct.toFixed(1)}% of service interval</b>
              <span style="color:var(--hwm-muted);">${Math.round(wear.total_g)}g printed (${Math.round(wear.abrasive_g)}g abrasive · ${abrPct}%)</span>
            </div>
            <div class="hwm-track"><div class="hwm-fill ${cls}" style="width:${Math.max(2, pct)}%;"></div></div>
          </div>
          <div style="font-size:10.5px;color:var(--hwm-muted);">
            Abrasive filaments (CF/GF/Glow/Marble) are weighted higher for ${escHtml(wear.tier.toLowerCase())}.
          </div>
        </div>
      `;
    })() : "";

    const matHtml = `
      <div class="hwm-sec">
        <div class="hwm-sec-t"><span>${isPlate ? "Material Adhesion & Reliability" : "Material Mix"}</span><span>${mats.length} material${mats.length === 1 ? "" : "s"}</span></div>
        ${mats.length ? mats.slice(0, 8).map((m) => {
          const w = Math.max(4, Math.round((m.prints / maxMatP) * 100));
          const rTxt = m.rate != null ? `${m.rate}% ok` : "n/a";
          const cls = m.rate == null ? "" : (m.rate >= 90 ? "ok" : (m.rate >= 70 ? "warn" : "err"));
          return `
            <div class="hwm-bar-row" data-tip="${escHtml(m.material)}\n${m.prints} prints · ${m.grams}g · ${m.hours}h\n${m.ok} ok · ${m.fail} failed · ${m.cancel} cancelled">
              <div class="hwm-bar-head">
                <span><b>${escHtml(m.material)}</b>${m.abrasive ? ` <span class="hwm-badge warn">ABRASIVE</span>` : ""}</span>
                <span style="color:var(--hwm-muted);">${m.prints}p · ${m.grams}g · ${escHtml(rTxt)}</span>
              </div>
              <div class="hwm-track"><div class="hwm-fill ${cls}" style="width:${w}%;"></div></div>
            </div>
          `;
        }).join("") : `<div class="hwm-empty">No material data yet.</div>`}
      </div>
    `;

    const tlHtml = `
      <div class="hwm-sec">
        <div class="hwm-sec-t"><span>Usage Over Time</span><span>by ${escHtml(data.timeline_unit || "month")}</span></div>
        ${_renderTimelineSvg(data.timeline, data.timeline_unit)}
      </div>
    `;

    const recList = Array.isArray(data.recent_prints) ? data.recent_prints : [];
    const recHtml = `
      <div class="hwm-sec" style="padding:0;overflow:hidden;">
        <div class="hwm-sec-t" style="padding:8px 12px;border-bottom:1px solid var(--hwm-border);">
          <span>Recent Prints (${recList.length})</span>
          <span>Click a print to inspect</span>
        </div>
        ${recList.length ? `<div class="hwm-prints">${recList.map((pr) => {
          const pc = getPrintColors({ color: pr.color, filament: pr.filament });
          const stL = String(pr.status || "").toLowerCase();
          const bCls = stL === "success" ? "live" : (stL === "cancelled" ? "warn" : "fail");
          const dtMs = Date.parse(pr.started_at || "");
          const dtStr = Number.isFinite(dtMs) ? fmtClock(dtMs, true) : (pr.started_at || "").slice(0, 10);
          return `
            <div class="hwm-pr-row" data-hwm-pid="${pr.id}">
              <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;">
                <span style="width:9px;height:9px;border-radius:2px;flex-shrink:0;background:${pc.bg};border:1px solid ${pc.borderColor};"></span>
                <span style="color:var(--hwm-muted);font-weight:700;flex-shrink:0;">#${pr.id}</span>
                <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(pr.name)}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;font-size:11px;color:var(--hwm-muted);">
                <span>${escHtml(dtStr)}</span>
                <span>${escHtml(pr.duration || "—")}</span>
                <span>${pr.weight_g}g</span>
                <span class="hwm-badge ${bCls}">${escHtml(pr.status || "—")}</span>
              </div>
            </div>
          `;
        }).join("")}</div>` : `<div class="hwm-empty">No prints logged on this ${isPlate ? "build plate" : "nozzle"} yet.</div>`}
      </div>
    `;

    const bodyEl = overlay.querySelector("#hwm-body");
    if (bodyEl) {
      bodyEl.innerHTML = `
        <div class="hwm-kpis">
          <div class="hwm-kpi">
            <div class="hwm-kpi-lbl">Total Prints</div>
            <div class="hwm-kpi-val">${prints}</div>
            <div class="hwm-kpi-sub">${st.ok || 0} ok · ${st.fail || 0} fail · ${st.cancel || 0} canc</div>
          </div>
          <div class="hwm-kpi">
            <div class="hwm-kpi-lbl">Print Time</div>
            <div class="hwm-kpi-val">${Number(st.hours || 0).toFixed(1)}h</div>
            <div class="hwm-kpi-sub">${avgMin ? `~${avgMin}m avg / print` : "—"}</div>
          </div>
          <div class="hwm-kpi">
            <div class="hwm-kpi-lbl">${isPlate ? "Success Rate" : "Filament Printed"}</div>
            <div class="hwm-kpi-val">${isPlate ? escHtml(srTxt) : `${Math.round(Number(st.grams || 0))}g`}</div>
            <div class="hwm-kpi-sub">${isPlate ? `${Math.round(Number(st.grams || 0))}g total` : `${escHtml(srTxt)} success`}</div>
          </div>
          <div class="hwm-kpi" style="${svcWarn ? "border-color:rgba(251,191,36,0.5);" : ""}">
            <div class="hwm-kpi-lbl">${isPlate ? "Since Last Wash" : "Since Last Service"}</div>
            <div class="hwm-kpi-val" style="${svcWarn ? "color:var(--hwm-warn-fg);" : ""}">${svcPrints}p · ${svcHours.toFixed(1)}h</div>
            <div class="hwm-kpi-sub">${it.last_serviced_at ? `Last: ${_fmtDateShort(it.last_serviced_at)}` : "Not marked yet"}</div>
          </div>
        </div>
        ${it.notes ? `<div style="padding:7px 10px;border:1px solid var(--hwm-border);border-radius:4px;background:var(--hwm-surface-2);font-size:12px;color:var(--hwm-muted);"><b style="color:var(--hwm-text);">Notes:</b> ${escHtml(it.notes)}</div>` : ""}
        ${wearHtml}
        <div class="hwm-grid">
          ${matHtml}
          ${tlHtml}
        </div>
        ${recHtml}
      `;

      bodyEl.querySelectorAll("[data-hwm-pid]").forEach((rowEl) => {
        rowEl.addEventListener("click", async () => {
          const pid = rowEl.dataset.hwmPid;
          try {
            const tl = await loadPrintTimeline(false, hass);
            const found = (tl?.prints || []).find((x) => String(x.id) === String(pid));
            if (found) {
              closeHardwareModal();
              openPrintModal(hass, PREFIX_DEFAULT, found);
            } else {
              const tlFresh = await loadPrintTimeline(true, hass);
              const foundFresh = (tlFresh?.prints || []).find((x) => String(x.id) === String(pid));
              if (foundFresh) {
                closeHardwareModal();
                openPrintModal(hass, PREFIX_DEFAULT, foundFresh);
              } else {
                showToast(`Print #${pid} not found in timeline`, { type: "info" });
              }
            }
          } catch (_err) {
            showToast(`Could not open print #${pid}`, { type: "error" });
          }
        });
      });
    }
  };

  const reload = async () => {
    try {
      const data = await loadHardwareDetails(hass, itemId);
      renderData(data);
    } catch (err) {
      const bodyEl = overlay.querySelector("#hwm-body");
      if (bodyEl) bodyEl.innerHTML = `<div class="hwm-empty" style="color:var(--hwm-err-fg);">${escHtml(err?.message || "Failed to load hardware details")}</div>`;
    }
  };

  overlay.querySelector("#hwm-close")?.addEventListener("click", closeHardwareModal);
  reload();

  _activeHwShell = mountModalShell({
    key: "hardware-detail",
    hostEl: overlay,
    backdropEl: overlay,
    focusEl: overlay.querySelector("#hwm-close"),
    onRequestClose: () => closeHardwareModal(),
  });
}
