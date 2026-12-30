import { installDataTips } from "../core/tip.js";
import { mountModalShell } from "../core/modal-shell.js";
import { closePrintModal, openPrintModal, setActiveModal, syncModalThemeColor } from "./print-modal.js";
import {
  escHtml,
  fmtBytes,
  fmtClock,
  isLightTheme,
  openCustomSelectMenu,
  mdiIcon,
} from "../core/util.js";
import {
  deleteMasterFile,
  downloadProjectFile,
  getTimelineCache,
  linkMasterFile,
  loadPrintTimeline,
  uploadProjectFile,
} from "../core/api.js";

export function openVaultBrowserModal(hass, prefix, prints) {
  closePrintModal();
  let list = Array.isArray(prints) ? prints : (getTimelineCache().data?.prints || []);
  let masters = Array.isArray(getTimelineCache().data?.master_files) ? getTimelineCache().data.master_files : [];

  syncModalThemeColor(isLightTheme(hass));
  const host = document.createElement("div");
  host.id = "bambu-print-modal-host";
  const sr = host.attachShadow({ mode: "open" });
  installDataTips({ shadowRoot: sr });

  let modeFilter = "master";
  let sortMode = "newest";
  let query = "";
  let statusMsg = "";
  let statusErr = false;

  const refreshData = async () => {
    const tl = await loadPrintTimeline(true);
    list = tl.prints || [];
    masters = tl.master_files || [];
    renderList();
  };

  const renderList = () => {
    const entries = [];
    for (const p of list) {
      for (const f of (p.project_files || [])) entries.push({ p, f });
    }
    const edCnt = masters.length;
    const archCnt = entries.filter((x) => x.f.source === "archive").length;
    const statsEl = sr.getElementById("v-stats");
    if (statsEl) statsEl.textContent = `${edCnt} MASTER PROJECTS · ${archCnt} AUTO .GCODE.3MF`;

    const stEl = sr.getElementById("v-status");
    if (stEl) {
      stEl.style.display = statusMsg ? "block" : "none";
      stEl.style.color = statusErr ? "#F87171" : "#36E875";
      stEl.textContent = statusMsg;
    }

    const bodyEl = sr.getElementById("v-list");
    if (!bodyEl) return;

    if (modeFilter === "master") {
      const filtM = masters.filter((m) => {
        if (!query) return true;
        const hay = `${m.name} ${m.title || ""} ${m.designer || ""} ${(m.objects || []).join(" ")}`.toLowerCase();
        return hay.includes(query);
      }).sort((a, b) => {
        if (sortMode === "oldest") return (Number(a.mtime) || 0) - (Number(b.mtime) || 0);
        if (sortMode === "az") return String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base" });
        if (sortMode === "za") return String(b.name || "").localeCompare(String(a.name || ""), undefined, { sensitivity: "base" });
        if (sortMode === "size_desc") return (Number(b.size_bytes) || 0) - (Number(a.size_bytes) || 0);
        if (sortMode === "size_asc") return (Number(a.size_bytes) || 0) - (Number(b.size_bytes) || 0);
        return (Number(b.mtime) || 0) - (Number(a.mtime) || 0);
      });
      const mHtml = filtM.length ? filtM.map((m, idx) => {
        const linkedPids = m.linked_pids || [];
        const firstLinked = list.find((p) => String(p.id) === String(linkedPids[0]));
        return `
          <div class="v-row">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1 1 260px;">
              ${firstLinked?.cover_url ? `<img class="v-thumb" src="${escHtml(firstLinked.cover_url)}">` : `<div class="v-thumb" style="display:flex;align-items:center;justify-content:center;color:var(--bh-accent-fg);font-size:var(--bh-fs-xs);font-weight:700;">3MF</div>`}
              <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <b style="font-size:var(--bh-fs-md);color:var(--primary-text-color, #EEF2F6);">${escHtml(m.name)}</b>
                  <span class="sl-pill ok">${m.editable ? "MASTER EDITABLE" : "MASTER SLICED"}</span><span class="sl-pill" style="border-color:rgba(59,130,246,0.45);color:var(--bh-info-fg);">SYNCED</span>
                  ${linkedPids.length ? `<span class="sl-pill">Linked: ${linkedPids.map((id) => `#${escHtml(id)}`).join(", ")}</span>` : `<span class="sl-pill">Unlinked</span>`}
                </div>
                <div style="font-size:var(--bh-fs-sm);color:var(--secondary-text-color, #8B939F);margin-top:3px;">
                  ${fmtBytes(m.size_bytes)}${m.mtime ? ` · ${new Date(m.mtime * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""} · ${m.plate_count || 1} plate${(m.plate_count || 1) > 1 ? "s" : ""}${m.designer ? ` · by ${escHtml(m.designer)}` : ""}${(m.objects && m.objects.length) ? ` · Objects: ${escHtml(m.objects.join(", "))}` : ""}
                </div>
              </div>
            </div>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;flex-shrink:0;">
              <button type="button" class="btn" data-mlk="${idx}" style="height:28px;padding:0 9px;font-size:var(--bh-fs-sm);">+ Link to print ▼</button>
              ${firstLinked ? `<button class="btn info" data-m3d="${idx}">3D View</button>` : ""}
              <button class="btn accent" data-mdl="${idx}">↓ Download</button>
              <button class="btn" data-mdel="${idx}" style="color:var(--bh-err-fg);" data-tip="Delete master file">${mdiIcon("mdi:close", 14)}</button>
            </div>
          </div>
        `;
      }).join("") : `<div style="padding:26px;text-align:center;color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm);">No Master Projects yet. Drop .3mf files above to store canonical editable projects and auto-link matching prints!</div>`;

      bodyEl.innerHTML = mHtml;

      bodyEl.querySelectorAll("[data-mlk]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const m = filtM[parseInt(btn.dataset.mlk, 10)];
          if (!m) return;
          const mKey = String(m.name || "").toLowerCase().replace(/\.3mf$/i, "").replace(/[^a-z0-9]+/g, "");
          const sortedPrints = [...list].sort((a, b) => {
            const ak = String(a.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
            const bk = String(b.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
            const am = (mKey && ak && (ak.includes(mKey) || mKey.includes(ak))) ? 0 : 1;
            const bm = (mKey && bk && (bk.includes(mKey) || mKey.includes(bk))) ? 0 : 1;
            return am !== bm ? am - bm : (Number(b.id) || 0) - (Number(a.id) || 0);
          });
          const opts = sortedPrints.map((pr) => ({
            value: String(pr.id),
            label: `#${pr.id} · ${String(pr.name || "")}`,
          }));
          openCustomSelectMenu(btn, opts, "", async (pid) => {
            if (!pid) return;
            try {
              await linkMasterFile(hass, pid, m.name);
            statusMsg = `Linked ${m.name} → Print #${pid}`; statusErr = false;
            await refreshData();
          } catch (err) { statusMsg = `Link error: ${err?.message || err}`; statusErr = true; renderList(); }
          });
        });
      });
      bodyEl.querySelectorAll("[data-m3d]").forEach((b) => {
        b.addEventListener("click", () => {
          const m = filtM[parseInt(b.dataset.m3d, 10)];
          const p = m?.linked_pids?.length ? list.find((x) => String(x.id) === String(m.linked_pids[0])) : null;
          if (p) openPrintModal(hass, prefix, p, "model3d");
        });
      });
      bodyEl.querySelectorAll("[data-mdl]").forEach((b) => {
        b.addEventListener("click", async () => {
          const m = filtM[parseInt(b.dataset.mdl, 10)];
          if (!m) return;
          b.textContent = "Downloading…";
          try {
            await downloadProjectFile(hass, m);
          } catch (err) {
            statusMsg = `Download error: ${err?.message || err}`;
            statusErr = true;
            renderList();
            return;
          }
          b.textContent = "↓ Download";
        });
      });
      bodyEl.querySelectorAll("[data-mdel]").forEach((b) => {
        b.addEventListener("click", async () => {
          const m = filtM[parseInt(b.dataset.mdel, 10)];
          if (!m || !confirm(`Move master file "${m.name}" to Vault trash for 30 days and remove print shortcuts?\n\nNote: this also removes the file from the Syncthing-synced folder on your Mac.`)) return;
          try {
            await deleteMasterFile(hass, m.name);
            statusMsg = `Moved ${m.name} to trash (kept 30 days)`; statusErr = false;
            await refreshData();
          } catch (err) { statusMsg = `Delete error: ${err?.message || err}`; statusErr = true; renderList(); }
        });
      });
      return;
    }

    const filt = entries.filter(({ p, f }) => {
      if (modeFilter === "linked" && f.source !== "master") return false;
      if (modeFilter === "archive" && f.source !== "archive") return false;
      if (query) {
        const hay = `${p.name} ${f.name} ${(f.objects || []).join(" ")} #${p.id}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    if (!filt.length) {
      bodyEl.innerHTML = `<div style="padding:36px;text-align:center;color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-md);">No matching .3mf entries found.</div>`;
      return;
    }
    filt.sort((a, b) => {
      if (sortMode === "oldest") return (Number(a.p.start_ms) || 0) - (Number(b.p.start_ms) || 0);
      if (sortMode === "az") return String(a.f.name || "").localeCompare(String(b.f.name || ""), undefined, { sensitivity: "base" });
      if (sortMode === "za") return String(b.f.name || "").localeCompare(String(a.f.name || ""), undefined, { sensitivity: "base" });
      if (sortMode === "size_desc") return (Number(b.f.size_bytes) || 0) - (Number(a.f.size_bytes) || 0);
      if (sortMode === "size_asc") return (Number(a.f.size_bytes) || 0) - (Number(b.f.size_bytes) || 0);
      return (Number(b.p.start_ms) || 0) - (Number(a.p.start_ms) || 0);
    });
    bodyEl.innerHTML = filt.map(({ p, f }, idx) => {
      const isArch = f.source === "archive";
      const badgeLbl = f.editable ? (f.link_type === "auto" ? "AUTO-LINKED MASTER" : "LINKED MASTER") : (isArch ? "AUTO .GCODE.3MF" : "MASTER SLICED");
      return `
        <div class="v-row">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1 1 260px;">
            ${p.cover_url ? `<img class="v-thumb" src="${escHtml(p.cover_url)}">` : `<div class="v-thumb" style="display:flex;align-items:center;justify-content:center;color:#64748B;font-size:var(--bh-fs-xs);font-weight:700;">3MF</div>`}
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <b style="font-size:var(--bh-fs-md);color:var(--primary-text-color, #EEF2F6);">${escHtml(f.name)}</b>
                <span class="sl-pill ${f.editable ? "ok" : ""}">${badgeLbl}</span>
              </div>
              <div style="font-size:var(--bh-fs-sm);color:var(--secondary-text-color, #8B939F);margin-top:3px;">
                Print #${escHtml(p.id)} · ${escHtml(p.name)} · ${fmtBytes(f.size_bytes)} · ${fmtClock(p.start_ms, true)}
              </div>
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            <button class="btn info" data-v3d="${idx}">3D View</button>
            <button class="btn accent" data-vdl="${idx}">↓ Download</button>
            <button class="btn" data-vopen="${idx}">Print Card</button>
          </div>
        </div>
      `;
    }).join("");

    bodyEl.querySelectorAll("[data-v3d]").forEach((b) => {
      b.addEventListener("click", () => {
        const item = filt[parseInt(b.dataset.v3d, 10)];
        if (item) openPrintModal(hass, prefix, item.p, "model3d");
      });
    });
    bodyEl.querySelectorAll("[data-vopen]").forEach((b) => {
      b.addEventListener("click", () => {
        const item = filt[parseInt(b.dataset.vopen, 10)];
        if (item) openPrintModal(hass, prefix, item.p, "projects");
      });
    });
      bodyEl.querySelectorAll("[data-vdl]").forEach((b) => {
        b.addEventListener("click", async () => {
          const item = filt[parseInt(b.dataset.vdl, 10)];
          if (!item) return;
          b.textContent = "Downloading…";
          try {
            await downloadProjectFile(hass, item.f);
          } catch (err) {
            statusMsg = `Download error: ${err?.message || err}`;
            statusErr = true;
            renderList();
            return;
          }
          b.textContent = "↓ Download";
        });
      });
  };

  sr.innerHTML = `
    <style>
      .backdrop {
        --bh-fs-xs: 11px;
        --bh-fs-sm: 12px;
        --bh-fs-md: 14px;
        --bh-fs-lg: 16px;
        --bh-fs-xl: 20px;
        --bh-accent-fg: #36E875;
        --bh-info-fg: #93C5FD;
        --bh-warn-fg: #FBBF24;
        --bh-err-fg: #F87171;
        position: fixed; inset: 0; z-index: 9999; background: rgba(8,10,13,0.82); backdrop-filter: blur(4px);
        display: flex; align-items: center; justify-content: center; padding: 18px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-variant-numeric: tabular-nums; font-size: var(--bh-fs-sm); color: var(--primary-text-color, #EEF2F6);
      }
      .modal {
        width: min(1320px, 96vw); height: min(840px, 92vh); display: flex; flex-direction: column;
        background: var(--ha-card-background, var(--card-background-color, #15181D)); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.16)); border-radius: 4px; overflow: hidden;
        box-shadow: 0 24px 60px rgba(0,0,0,0.75);
      }
      .m-hdr {
        display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
        padding: 12px 16px; background: var(--secondary-background-color, #111419); border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08));
      }
      .m-close {
        appearance: none; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; background: var(--input-fill-color, #1E232B); color: var(--primary-text-color, #D8DFE8); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.14));
        border-radius: 3px; width: 28px; height: 28px; font-size: var(--bh-fs-lg); cursor: pointer;
      }
      .v-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
        padding: 10px 16px; background: var(--secondary-background-color, #13161B); border-bottom: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08));
      }
      .v-drop {
        margin: 10px 16px 0; border: 1.5px dashed rgba(255,255,255,0.22); border-radius: 4px;
        background: var(--primary-background-color, #10141A); padding: 12px 14px; text-align: center; cursor: pointer;
      }
      .v-drop.drag { border-color: var(--bh-accent-fg); background: rgba(0,174,66,0.12); }
      .tb-input, .tb-select-sm {
        background: var(--primary-background-color, #0E1013); color: var(--primary-text-color, #E2E7EE); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.13)); border-radius: 3px;
        padding: 5px 9px; font-size: var(--bh-fs-sm); font-family: inherit;
      }
      .tb-input { width: 230px; }
      .tb-select-sm { max-width: 170px; cursor: pointer; }
      .m-tab {
        appearance: none; background: var(--input-fill-color, #191D24); color: var(--secondary-text-color, #9AA3B0); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.10));
        border-radius: 3px; padding: 5px 10px; font-size: var(--bh-fs-sm); font-weight: 600; cursor: pointer;
      }
      .m-tab.active { background: rgba(0,174,66,0.18); border-color: rgba(0,174,66,0.45); color: var(--bh-accent-fg, #36E875); }
      .backdrop.light-theme {
        --bh-surface-0: #EEF2F6; --bh-surface-1: #FFFFFF; --bh-surface-2: #F8FAFC;
        --bh-border: rgba(15, 23, 42, 0.14); --bh-border-strong: rgba(15, 23, 42, 0.26);
        --bh-text: #0F172A; --bh-text-muted: #475569;
        --bh-accent-fg: #065F26; --bh-info-fg: #1E40AF; --bh-warn-fg: #92400E; --bh-err-fg: #991B1B;
        background: rgba(15, 23, 42, 0.55);
      }
      .backdrop.light-theme .modal { background: var(--bh-surface-1); border-color: var(--bh-border-strong); color: var(--bh-text); box-shadow: 0 24px 60px rgba(15,23,42,0.22); }
      .backdrop.light-theme .m-hdr, .backdrop.light-theme .v-bar { background: var(--bh-surface-2); border-color: var(--bh-border); color: var(--bh-text); }
      .backdrop.light-theme .v-row, .backdrop.light-theme .v-drop, .backdrop.light-theme .tb-input { background: var(--bh-surface-0); border-color: var(--bh-border-strong); color: var(--bh-text); }
      .backdrop.light-theme .m-close, .backdrop.light-theme .m-tab, .backdrop.light-theme .btn { background: var(--bh-surface-1); border-color: var(--bh-border-strong); color: var(--bh-text); }
      .backdrop.light-theme .sl-pill { background: var(--bh-surface-0); color: var(--bh-text); border: 1px solid var(--bh-border); }
      .backdrop.light-theme input, .backdrop.light-theme select { color-scheme: light; }
      .backdrop.light-theme .m-tab.active, .backdrop.light-theme .btn.accent { background: #008A34 !important; border-color: #007A2E !important; color: #FFFFFF !important; }
      .backdrop.light-theme .btn.info { background: #1D4ED8 !important; border-color: #1E40AF !important; color: #FFFFFF !important; }
      .backdrop.light-theme .m-subtab.active { background: #1D4ED8 !important; border-color: #1E40AF !important; color: #FFFFFF !important; }
      .backdrop.light-theme .badge { background: rgba(0, 138, 52, 0.14); color: #065F26; border-color: rgba(0, 138, 52, 0.42); }
      .backdrop.light-theme .badge.failed { background: rgba(185, 28, 28, 0.14); color: #991B1B; border-color: rgba(185, 28, 28, 0.42); }
      .backdrop.light-theme .badge.cancelled { background: rgba(180, 83, 9, 0.14); color: #92400E; border-color: rgba(180, 83, 9, 0.42); }
      .backdrop.light-theme .sl-pill.ok { background: rgba(0, 138, 52, 0.14); color: #065F26; border-color: rgba(0, 138, 52, 0.42); }
      .backdrop.light-theme .sl-pill.warn { background: rgba(180, 83, 9, 0.14); color: #92400E; border-color: rgba(180, 83, 9, 0.40); }
      .v-list { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 16px; display: flex; flex-direction: column; gap: 8px; }
      .v-row {
        display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
        padding: 9px 12px; background: var(--primary-background-color, #101318); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.08)); border-radius: 3px;
      }
      .v-thumb {
        width: 40px; height: 40px; border-radius: 3px; object-fit: cover; background: var(--primary-background-color, #0B0D10);
        border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.10)); flex-shrink: 0;
      }
      .sl-pill { font-size: var(--bh-fs-xs); font-weight: 700; padding: 2px 6px; border-radius: 3px; background: var(--input-fill-color, rgba(255,255,255,0.07)); color: var(--primary-text-color, #CBD5E1); }
      .sl-pill.ok { background: rgba(0,174,66,0.16); color: var(--bh-accent-fg, #36E875); border: 1px solid rgba(0,174,66,0.4); }
      .btn {
        appearance: none; background: var(--input-fill-color, #1B1F26); color: var(--primary-text-color, #D8DFE8); border: 1px solid var(--ha-card-border-color, rgba(255,255,255,0.12));
        border-radius: 3px; padding: 5px 10px; font-size: var(--bh-fs-sm); font-weight: 600; cursor: pointer;
      }
      .btn.accent { background: rgba(0,174,66,0.18); border-color: rgba(0,174,66,0.48); color: var(--bh-accent-fg, #36E875); }
      .btn.info { background: rgba(59,130,246,0.16); border-color: rgba(59,130,246,0.45); color: var(--bh-info-fg, #93C5FD); }
      @media (max-width: 680px) {
        .backdrop {
          padding: 0;
          background: var(--app-header-background-color, var(--bh-surface-2, #0E1013));
          backdrop-filter: none;
        }
        .modal { width: 100%; max-width: 100%; height: 100%; max-height: 100%; border-radius: 0; border: none; box-shadow: none; box-sizing: border-box; }
        .m-hdr, .backdrop.light-theme .m-hdr {
          background: var(--app-header-background-color, var(--bh-surface-2, #0E1013));
          padding: calc(10px + env(safe-area-inset-top, 0px)) max(12px, env(safe-area-inset-right, 12px)) 10px max(12px, env(safe-area-inset-left, 12px));
          gap: 8px;
        }
        .v-bar { padding: 8px 12px; }
        .v-list { padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px)); }
        .tb-input { width: 100%; }
      }
      @media (pointer: coarse) {
        .m-tab, .btn, .tb-input { min-height: 40px; }
        .m-close { min-width: 40px; min-height: 40px; }
      }
    </style>
    <div class="backdrop ${isLightTheme(hass) ? "light-theme" : ""}" id="bd">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="m-hdr">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <b style="font-size:var(--bh-fs-lg);">Bambu .3mf Master Projects &amp; Vault</b>
            <span class="sl-pill" id="v-stats"></span>
          </div>
          <button class="m-close" id="btn-x" data-tip="Close (Esc)">${mdiIcon("mdi:close", 16)}</button>
        </div>
        <div class="v-bar">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="m-tab active" data-vf="master">Master Library</button>
            <button class="m-tab" data-vf="linked">Linked Print Shortcuts</button>
            <button class="m-tab" data-vf="archive">Auto .gcode.3mf</button>
            <button class="m-tab" data-vf="all">All</button>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <button type="button" class="m-tab" id="v-sort-btn" style="display:inline-flex;align-items:center;gap:5px;">
              <span id="v-sort-lbl">Sort: Newest</span><span style="opacity:0.65;font-size:var(--bh-fs-xs);">▼</span>
            </button>
            <input type="text" class="tb-input" id="v-q" placeholder="Filter by file, print, or object…">
          </div>
        </div>
        <div class="v-drop" id="v-drop">
          <b style="font-size:var(--bh-fs-sm);color:var(--primary-text-color, #EEF2F6);">+ Bulk Drop Editable .3mf Files to Master Projects Library</b>
          <span style="font-size:var(--bh-fs-sm);color:var(--secondary-text-color, #8B939F);margin-left:8px;">Single source of truth · Auto-links matching print history rows</span>
          <input type="file" id="v-file" accept=".3mf" multiple style="display:none;">
        </div>
        <div id="v-status" style="display:none;font-size:var(--bh-fs-sm);font-weight:600;text-align:center;padding:6px 16px 0;"></div>
        <div class="v-list" id="v-list"></div>
      </div>
    </div>
  `;

  const vDrop = sr.getElementById("v-drop");
  const vInp = sr.getElementById("v-file");
  const handleBulk = async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => f.name.toLowerCase().endsWith(".3mf"));
    if (!files.length) { statusMsg = "Please select .3mf files."; statusErr = true; renderList(); return; }
    for (const f of files) {
      statusMsg = `Uploading ${f.name} (${fmtBytes(f.size)}) to Master Library…`; statusErr = false; renderList();
      try {
        await uploadProjectFile(hass, null, f);
      } catch (err) {
        statusMsg = `Upload error (${f.name}): ${err?.message || err}`; statusErr = true; renderList(); return;
      }
    }
    statusMsg = `Added ${files.length} file(s) to Master Projects Library & updated shortcuts`; statusErr = false;
    await refreshData();
  };
  vDrop?.addEventListener("click", () => vInp?.click());
  vInp?.addEventListener("change", () => handleBulk(vInp.files));
  vDrop?.addEventListener("dragover", (ev) => { ev.preventDefault(); vDrop.classList.add("drag"); });
  vDrop?.addEventListener("dragleave", () => vDrop.classList.remove("drag"));
  vDrop?.addEventListener("drop", (ev) => { ev.preventDefault(); vDrop.classList.remove("drag"); handleBulk(ev.dataTransfer?.files); });

  sr.querySelectorAll("[data-vf]").forEach((b) => {
    b.addEventListener("click", () => {
      modeFilter = b.dataset.vf;
      sr.querySelectorAll("[data-vf]").forEach((x) => x.classList.toggle("active", x === b));
      renderList();
    });
  });
  sr.getElementById("v-q")?.addEventListener("input", (ev) => { query = ev.target.value.toLowerCase(); renderList(); });
  const V_SORT_OPTS = [
    { value: "newest", label: "Newest First" },
    { value: "oldest", label: "Oldest First" },
    { value: "az", label: "Name (A → Z)" },
    { value: "za", label: "Name (Z → A)" },
    { value: "size_desc", label: "Size (Largest)" },
    { value: "size_asc", label: "Size (Smallest)" },
  ];
  sr.getElementById("v-sort-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openCustomSelectMenu(ev.currentTarget, V_SORT_OPTS, sortMode, (val) => {
      sortMode = val;
      const hit = V_SORT_OPTS.find((o) => o.value === val);
      const lbl = sr.getElementById("v-sort-lbl");
      if (lbl) lbl.textContent = `Sort: ${hit ? hit.label.split(" ")[0] : val}`;
      renderList();
    });
  });
  renderList();
  document.body.appendChild(host);
  const shell = mountModalShell({
    key: "vault",
    hostEl: host,
    backdropEl: sr.getElementById("bd"),
    focusEl: sr.getElementById("btn-x"),
    onRequestClose: () => closePrintModal(),
  });
  host._onModalCleanup = () => shell.unmount();
  sr.getElementById("btn-x")?.addEventListener("click", closePrintModal);
  setActiveModal(host);
}

