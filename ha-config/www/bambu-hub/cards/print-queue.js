import { BambuBaseCard } from "../core/base-card.js";
import {
  PREFIX_DEFAULT,
  escHtml,
  getPrintColors,
  openCustomSelectMenu,
  showToast,
  syncThemeClass,
  mdiIcon,
} from "../core/util.js";
import {
  callQueueAction,
  loadPrintQueue,
  getFullSpools,
} from "../core/api.js";
import {
  getEnderActiveSpoolId,
  getPrinterFilter,
  matchesPrinterFilter,
  normalizePrinterId,
  onPrinterFilterChange,
  printerFilterLabel,
  printerFilterPillsHtml,
  SOLE_PRINTER,
  wirePrinterFilterPills,
} from "../core/printer-filter.js";

const CARD_CSS = `
ha-card { width: calc(100% - 24px) !important; max-width: calc(100% - 24px) !important; margin: 8px 12px 14px !important; box-sizing: border-box; }

.q-form {
        display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px;
        padding: 12px 16px; background: var(--bh-surface-2); border-bottom: 1px solid var(--bh-border);
      }
      .q-form label { display: flex; flex-direction: column; gap: 4px; font-size: var(--bh-fs-sm); color: var(--bh-text-muted); font-weight: 600; min-width: 0; }
      .q-list { padding: 10px 16px 12px; display: flex; flex-direction: column; gap: 8px; }
      .q-item {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
        padding: 9px 11px; background: var(--bh-surface-0); border: 1px solid var(--bh-border); border-radius: 3px;
      }
      .q-item.done { opacity: 0.45; }
      .q-item.high { border-left: 3px solid #F59E0B; }
      .q-actions { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; }
      .icon-btn {
        appearance: none; background: var(--bh-surface-1); color: var(--bh-text); border: 1px solid var(--bh-border-strong);
        border-radius: 3px; padding: 3px 8px; font-size: var(--bh-fs-sm); font-weight: 600; cursor: pointer;
      }
      @media (hover: hover) { .icon-btn:hover { border-color: var(--bh-text-muted); } }
      .q-pick { width: 100%; max-width: none !important; overflow: hidden; }
      .q-pick-lbl { overflow: visible; white-space: normal; overflow-wrap: anywhere; }
      @media (max-width: 680px) {
        ha-card { width: calc(100% - 16px) !important; max-width: calc(100% - 16px) !important; margin: 6px 8px 12px !important; }
        .q-form { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 10px 12px; }
        .q-form label, .q-form > div { grid-column: span 2 !important; }
        .q-form label.q-half { grid-column: span 1 !important; }
        .q-list { padding: 10px 12px; }
        .q-item { flex-direction: column; align-items: stretch; gap: 8px; }
        .q-actions { justify-content: flex-end; }
      }
`;

/* =========================================================================
 * 7. <bambu-print-queue-v4> — Persistent Print Queue + Spool/Nozzle Readiness
 * ========================================================================= */
export class BambuPrintQueueCard extends BambuBaseCard {
  constructor() {
    super();
    this._hass = null;
    this._items = [];
    this._showAdd = false;
    this._lastLoadedAt = 0;
    this._selSpool = "";
    this._selPrio = "Normal";
    this._selNoz = "0.4mm";
    this._spoolOpts = [];
    this._printerFilter = getPrinterFilter();
    this._selPrinter = this._printerFilter === "ender_s1_plus" ? "ender_s1_plus" : "x2d";
  }

  setConfig(config) {
    this._config = config || {};
    this._prefix = this._config.printer_prefix || PREFIX_DEFAULT;
    this._compact = this._config.mode === "compact";
    this._showAdd = !this._compact;
    this._buildDOM();
  }

  getCardSize() { return this._compact ? 4 : 8; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }

  connectedCallback() {
    this._onQUpd = (ev) => this._refresh(true, !ev?.detail?.immediate);
    this.listen(window, "bambu-queue-updated", this._onQUpd);
    this.listen(document, "visibilitychange", () => { if (!document.hidden && this._hass) this._refresh(false, false); });
    this.listen(window, "location-changed", () => { if (this._hass) this._refresh(false, false); });
    this._printerFilter = getPrinterFilter();
    this._selPrinter = this._printerFilter === "ender_s1_plus" ? "ender_s1_plus" : "x2d";
    this._unsubPf = onPrinterFilterChange((f) => {
      this._printerFilter = f;
      if (f !== "all") this._selPrinter = f;
      this._syncPfPills();
      this._renderList();
    });
    this._syncPfPills();
  }
  disconnectedCallback() {
    if (typeof this._unsubPf === "function") { this._unsubPf(); this._unsubPf = null; }
    super.disconnectedCallback();
  }

  _syncPfPills() {
    const slot = this.shadowRoot?.getElementById("q-pf-slot");
    if (slot) {
      slot.innerHTML = printerFilterPillsHtml(this._printerFilter, { ariaLabel: "Filter queue by printer" });
      wirePrinterFilterPills(slot, (f) => {
        this._printerFilter = f;
        if (f !== "all") this._selPrinter = f;
        const pl = this.shadowRoot?.getElementById("f-printer-lbl");
        if (pl) pl.textContent = printerFilterLabel(this._selPrinter);
        this._renderList();
      });
    }
    const pl = this.shadowRoot?.getElementById("f-printer-lbl");
    if (pl) pl.textContent = printerFilterLabel(this._selPrinter);
    const cdBtn = this.shadowRoot?.getElementById("btn-clear-done");
    if (cdBtn) {
      cdBtn.textContent = this._printerFilter === "all"
        ? "Clear Done"
        : `Clear Done (${printerFilterLabel(this._printerFilter)})`;
    }
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._root) this._buildDOM();
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), hass);
    const now = Date.now();
    if (now - this._lastLoadedAt > 5000) {
      this._lastLoadedAt = now;
      this._refresh(false, false);
    } else {
      this._renderList();
    }
  }

  async _refresh(force = false, waitShell = false) {
    if (waitShell) await new Promise((r) => setTimeout(r, 350));
    const d = await loadPrintQueue(force, this._hass);
    this._items = d.items || [];
    this._populateSpoolSelect();
    this._renderList();
  }

  _buildDOM() {
    this.applyStyles(CARD_CSS);
    this.shadowRoot.innerHTML = `
      
      <ha-card id="root">
        <div class="hdr">
          <div class="hdr-title">
            <span>${this._compact ? "Up Next in Print Queue" : "Print Queue & Build Planner"}</span>
            <span class="badge" id="q-cnt">0 QUEUED</span>
            <span id="q-pf-slot"></span>
            ${!this._compact ? `<span id="q-ready-strip" style="display:inline-flex;gap:5px;flex-wrap:wrap;"></span>` : ""}
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <button class="pill-btn accent" id="btn-toggle-add">${this._showAdd ? "Hide Form" : "+ Add Job"}</button>
            ${this._compact ? `<button class="pill-btn" id="btn-open-q">Manage Queue ↗</button>` : `<button class="pill-btn" id="btn-clear-done">Clear Done</button>`}
          </div>
        </div>
        <div class="q-form" id="q-form" style="display:${this._showAdd ? "grid" : "none"};">
          <label style="grid-column:span 2;">Job / Model Name<input class="tb-input" id="f-name" placeholder="e.g. Skadis Pegboard Hook x4"></label>
          <label>Spool / Filament<button type="button" class="tb-select q-pick" id="f-spool-btn"><span class="q-pick-lbl" id="f-spool-lbl">Any / Unspecified</span><span style="opacity:0.65;font-size:var(--bh-fs-xs);flex-shrink:0;">▾</span></button></label>
          <label class="q-half">Printer<button type="button" class="tb-select q-pick" id="f-printer-btn"><span class="q-pick-lbl" id="f-printer-lbl">${escHtml(printerFilterLabel(this._selPrinter || "x2d"))}</span><span style="opacity:0.65;font-size:var(--bh-fs-xs);flex-shrink:0;">▾</span></button></label>
          <label class="q-half">Priority<button type="button" class="tb-select q-pick" id="f-prio-btn"><span class="q-pick-lbl" id="f-prio-lbl">${escHtml(this._selPrio)}</span><span style="opacity:0.65;font-size:var(--bh-fs-xs);flex-shrink:0;">▾</span></button></label>
          <label class="q-half">Target Nozzle<button type="button" class="tb-select q-pick" id="f-noz-btn"><span class="q-pick-lbl" id="f-noz-lbl">${escHtml(this._selNoz)}</span><span style="opacity:0.65;font-size:var(--bh-fs-xs);flex-shrink:0;">▾</span></button></label>
          <label class="q-half">Est. Grams<input class="tb-input" id="f-grams" type="number" min="0" step="1" placeholder="45"></label>
          <label class="q-half">Est. Time<input class="tb-input" id="f-dur" placeholder="1h 30m"></label>
          <label style="grid-column:span 2;">Notes<input class="tb-input" id="f-notes" placeholder="Textured plate, brim on, etc."></label>
          <div style="display:flex;align-items:flex-end;"><button class="pill-btn accent" id="btn-submit" style="width:100%;padding:6px 10px;">+ Add to Queue</button></div>
        </div>
        <div class="q-list" id="q-list"></div>
      </ha-card>
    `;
    this._root = this.shadowRoot.getElementById("root");
    this.shadowRoot.getElementById("btn-toggle-add")?.addEventListener("click", () => {
      this._showAdd = !this._showAdd;
      this.shadowRoot.getElementById("q-form").style.display = this._showAdd ? "grid" : "none";
      this.shadowRoot.getElementById("btn-toggle-add").textContent = this._showAdd ? "Hide Form" : "+ Add Job";
    });
    this.shadowRoot.getElementById("btn-open-q")?.addEventListener("click", () => {
      const baseDash = window.location.pathname.split("/").slice(0, -1).join("/") || "/3d-printing";
      window.history.pushState(null, "", `${baseDash}/queue`);
      window.dispatchEvent(new CustomEvent("location-changed"));
    });
    this._syncPfPills();
    const buildRestorePayload = (it, index = undefined) => ({
      id: it.id || "",
      printer_id: normalizePrinterId(it.printer_id),
      name: it.name,
      status: it.status || "queued",
      spool_id: it.spool_id ?? null,
      material: it.material || "PLA",
      filament: it.filament || "",
      color: it.color || "#00AE42",
      nozzle: it.nozzle || "0.4mm",
      est_grams: Number(it.est_grams) || 0,
      est_duration: it.est_duration || "",
      priority: it.priority || "Normal",
      notes: it.notes || "",
      cover_url: it.cover_url || "",
      source_print_id: it.source_print_id ?? null,
      created_ms: it.created_ms || 0,
      ...(Number.isInteger(index) ? { index } : {}),
    });
    this._buildRestorePayload = buildRestorePayload;

    this._runQueueBtn = async (btn, fn, errLabel = "Queue save failed") => {
      if (btn && btn.disabled) return;
      if (btn) btn.disabled = true;
      try {
        return await fn();
      } catch (err) {
        showToast(`${errLabel}: ${err?.message || err}`, { type: "error" });
        return undefined;
      } finally {
        if (btn) btn.disabled = false;
      }
    };

    this.shadowRoot.getElementById("btn-clear-done")?.addEventListener("click", (ev) => {
      const btn = ev.currentTarget;
      this._runQueueBtn(btn, async () => {
        const doneEntries = (this._items || [])
          .map((item, idx) => ({ item, idx }))
          .filter(({ item }) => item.status === "done" && matchesPrinterFilter(item.printer_id, this._printerFilter));
        const clearPayload = this._printerFilter !== "all" ? { printer_id: this._printerFilter } : {};
        await callQueueAction(this._hass, "clear_done", clearPayload);
        if (doneEntries.length) {
          showToast(`Cleared ${doneEntries.length} completed job${doneEntries.length > 1 ? "s" : ""}`, {
            type: "info",
            onUndo: async () => {
              try {
                for (const { item, idx } of doneEntries) {
                  await callQueueAction(this._hass, "restore", buildRestorePayload(item, idx));
                }
                this._refresh(true);
                showToast("Restored cleared jobs", { type: "success" });
              } catch (err) {
                showToast(`Restore failed: ${err?.message || err}`, { type: "error" });
              }
            },
          });
        }
        this._refresh(true);
      }, "Could not clear done jobs");
    });
    this.shadowRoot.getElementById("f-spool-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const opts = this._spoolOpts?.length ? this._spoolOpts : [{ value: "", label: "Any / Unspecified", mat: "PLA", color: "#00AE42", filLabel: "" }];
      openCustomSelectMenu(ev.currentTarget, opts, this._selSpool, (val) => {
        this._selSpool = val;
        const hit = opts.find((o) => String(o.value) === String(val));
        const lbl = this.shadowRoot.getElementById("f-spool-lbl");
        if (lbl) lbl.textContent = hit ? hit.label : "Any / Unspecified";
      });
    });
    this.shadowRoot.getElementById("f-printer-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const opts = [
        { value: "x2d", label: "X2D", sublabel: "Bambu Lab X2D" },
        { value: "ender_s1_plus", label: "S1+", sublabel: "Ender 3 S1 Plus" },
      ].filter((o) => !SOLE_PRINTER || o.value === SOLE_PRINTER);
      openCustomSelectMenu(ev.currentTarget, opts, this._selPrinter || "x2d", (val) => {
        this._selPrinter = normalizePrinterId(val);
        const lbl = this.shadowRoot.getElementById("f-printer-lbl");
        if (lbl) lbl.textContent = printerFilterLabel(this._selPrinter);
      });
    });
    this.shadowRoot.getElementById("f-prio-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const opts = [
        { value: "Normal", label: "Normal" },
        { value: "High", label: "High", color: "#F59E0B" },
        { value: "Low", label: "Low" },
      ];
      openCustomSelectMenu(ev.currentTarget, opts, this._selPrio, (val) => {
        this._selPrio = val;
        const lbl = this.shadowRoot.getElementById("f-prio-lbl");
        if (lbl) lbl.textContent = val;
      });
    });
    this.shadowRoot.getElementById("f-noz-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const opts = ["0.4mm", "0.2mm", "0.6mm", "0.8mm"].map((n) => ({ value: n, label: n }));
      openCustomSelectMenu(ev.currentTarget, opts, this._selNoz, (val) => {
        this._selNoz = val;
        const lbl = this.shadowRoot.getElementById("f-noz-lbl");
        if (lbl) lbl.textContent = val;
      });
    });
    this.shadowRoot.getElementById("f-name")?.addEventListener("input", (ev) => {
      ev.currentTarget.style.borderColor = "";
    });
    this.shadowRoot.getElementById("btn-submit")?.addEventListener("click", (ev) => {
      const btn = ev.currentTarget;
      const nameEl = this.shadowRoot.getElementById("f-name");
      const name = nameEl.value.trim();
      if (!name) {
        nameEl.style.borderColor = "#E05252";
        nameEl.focus();
        showToast("Enter a job name", { type: "error" });
        return;
      }
      nameEl.style.borderColor = "";
      this._runQueueBtn(btn, async () => {
        const opt = (this._spoolOpts || []).find((o) => String(o.value) === String(this._selSpool));
        await callQueueAction(this._hass, "add", {
          printer_id: normalizePrinterId(this._selPrinter),
          name,
          priority: this._selPrio || "Normal",
          nozzle: this._selNoz || "0.4mm",
          est_grams: parseFloat(this.shadowRoot.getElementById("f-grams").value || "0") || 0,
          est_duration: this.shadowRoot.getElementById("f-dur").value.trim(),
          notes: this.shadowRoot.getElementById("f-notes").value.trim(),
          spool_id: opt?.sid ? Number(opt.sid) : null,
          filament: opt?.filLabel || "",
          material: opt?.mat || "PLA",
          color: opt?.swatch || "#00AE42",
        });
        nameEl.value = "";
        this.shadowRoot.getElementById("f-grams").value = "";
        this.shadowRoot.getElementById("f-dur").value = "";
        this.shadowRoot.getElementById("f-notes").value = "";
        this._refresh(true);
      }, "Could not add job");
    });
  }

  _populateSpoolSelect() {
    if (!this._hass) return;
    const spools = getFullSpools(this._hass, () => this._populateSpoolSelect());
    this._spoolOpts = [
      { value: "", label: "Any / Unspecified", sid: null, mat: "PLA", swatch: "#00AE42", filLabel: "" },
      ...spools.map((sp) => ({
        value: String(sp.id),
        label: `${sp.assigned ? "● " : ""}${sp.label}`,
        sublabel: `${sp.remaining_g}g · ${sp.location || "Storage"}`,
        sid: sp.id,
        mat: sp.material || "PLA",
        swatch: sp.color || "#3B82F6",
        color: sp.color || "#3B82F6",
        filLabel: sp.label,
      })),
    ];
  }

  _renderList() {
    const listEl = this.shadowRoot.getElementById("q-list");
    if (!listEl || !this._hass) return;
    const visibleItems = this._items.filter((x) => matchesPrinterFilter(x.printer_id, this._printerFilter));
    const queued = visibleItems.filter((x) => x.status !== "done");
    const totG = queued.reduce((acc, x) => acc + (Number(x.est_grams) || 0), 0);
    this.shadowRoot.getElementById("q-cnt").textContent = `${queued.length} QUEUED${totG > 0 ? ` · ${totG.toFixed(0)}g` : ""}`;

    const lNoz = this._hass.states["input_select.x2d_left_nozzle"]?.state || "";
    const rNoz = this._hass.states["input_select.x2d_right_nozzle"]?.state || "";
    const slots = this._hass.states["sensor.spoolman_inventory_stats"]?.attributes?.tray_slots || [];
    const loadedFilaments = new Set(slots.filter((s) => !s.empty).map((s) => s.label.toLowerCase()));
    const enderSid = getEnderActiveSpoolId(this._hass);
    const allSpools = getFullSpools(this._hass);
    const enderSpool = enderSid && Array.isArray(allSpools) ? allSpools.find((s) => Number(s.id) === enderSid) : null;
    const rStrip = this.shadowRoot.getElementById("q-ready-strip");
    if (rStrip) {
      if (this._printerFilter === "ender_s1_plus") {
        const eTxt = enderSpool
          ? `#${enderSid} ${enderSpool.material || "PLA"}`
          : (enderSid ? `#${enderSid}` : "None");
        rStrip.innerHTML = `<span class="badge info">S1+ Nozzle 0.4mm</span><span class="badge">Loaded: ${escHtml(eTxt)}</span>`;
      } else {
        const lm = lNoz.match(/(\d+\.\d+mm)/)?.[1] || "—";
        const rm = rNoz.match(/(\d+\.\d+mm)/)?.[1] || "—";
        const mats = [...new Set(slots.filter((s) => !s.empty && s.material && s.material !== "-").map((s) => s.material))].join(" · ") || "None";
        rStrip.innerHTML = `<span class="badge info">Nozzles L:${lm} R:${rm}</span><span class="badge">Loaded: ${escHtml(mats)}</span>`;
      }
    }

    const show = this._compact ? queued.slice(0, 4) : visibleItems;
    if (!show.length) {
      listEl.innerHTML = `<div style="padding:10px 2px;color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm);">Queue is empty. Add a job above or click <b>+ Re-Queue Print</b> on any past print.</div>`;
      return;
    }

    listEl.innerHTML = show.map((it) => {
      const isDone = it.status === "done";
      const isEnder = normalizePrinterId(it.printer_id) === "ender_s1_plus";
      const nozOk = isEnder
        ? (!it.nozzle || String(it.nozzle).includes("0.4"))
        : (!it.nozzle || lNoz.includes(it.nozzle) || rNoz.includes(it.nozzle));
      const enderLoadedLabel = String(enderSpool?.label || enderSpool?.name || "").trim().toLowerCase();
      const hasExactSpoolId = it.spool_id != null && String(it.spool_id).trim() !== "";
      const spoolOk = isEnder
        ? (
            hasExactSpoolId
              ? (enderSid != null && Number(it.spool_id) === enderSid)
              : (
                  !it.filament
                  || (Boolean(enderLoadedLabel) && it.filament.split(",").some((f) => enderLoadedLabel.includes(f.trim().toLowerCase()) || f.trim().toLowerCase().includes(enderLoadedLabel)))
                )
          )
        : (!it.filament || it.filament.split(",").some((f) => loadedFilaments.has(f.trim().toLowerCase())));
      const printerTag = isEnder
        ? `<span class="bh-printer-tag is-ender">S1+</span>`
        : (this._printerFilter === "all" && visibleItems.some((x) => normalizePrinterId(x.printer_id) === "ender_s1_plus")
          ? `<span class="bh-printer-tag is-x2d">X2D</span>` : "");
      const readyBadge = isDone
        ? `<span class="badge">DONE</span>`
        : (nozOk && spoolOk)
        ? `<span class="badge live">READY</span>`
        : `<span class="badge warn">${!spoolOk ? "LOAD SPOOL" : "SWAP NOZ"}</span>`;
      const pc = getPrintColors({ color: it.color, filament: it.filament });

      return `
        <div class="q-item ${isDone ? "done" : ""} ${it.priority === "High" && !isDone ? "high" : ""}">
          <div style="display:flex;align-items:center;gap:9px;min-width:0;flex:1;">
            ${it.cover_url ? `<img src="${escHtml(it.cover_url)}" style="width:32px;height:32px;border-radius:3px;object-fit:cover;border:1px solid var(--ha-card-border-color, rgba(255,255,255,0.12));">` : `<span class="leg-swatch" style="width:12px;height:26px;background:${pc.bg};border:1px solid ${pc.borderColor};"></span>`}
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                ${printerTag}<b>${escHtml(it.name)}</b>
                ${readyBadge}
                ${it.priority === "High" && !isDone ? `<span class="badge warn">HIGH</span>` : ""}
              </div>
              <div style="font-size:var(--bh-fs-sm);color:var(--secondary-text-color, #8B939F);margin-top:2px;">
                ${escHtml(it.filament || it.material || "Any filament")}
                ${it.nozzle ? ` · ${escHtml(it.nozzle)}` : ""}
                ${it.est_grams ? ` · ${escHtml(it.est_grams)}g` : ""}
                ${it.est_duration ? ` · ${escHtml(it.est_duration)}` : ""}
                ${it.notes ? ` · <i>${escHtml(it.notes)}</i>` : ""}
              </div>
            </div>
          </div>
          <div class="q-actions">
            ${!isDone ? `<button class="icon-btn" data-act="up" data-id="${escHtml(it.id)}" data-tip="Move up">▲</button><button class="icon-btn" data-act="dn" data-id="${escHtml(it.id)}" data-tip="Move down">▼</button>` : ""}
            <button class="icon-btn" data-act="toggle" data-id="${escHtml(it.id)}" data-cur="${escHtml(it.status)}">${isDone ? "Re-open" : `${mdiIcon("mdi:check", 13)} Done`}</button>
            <button class="icon-btn" data-act="del" data-id="${escHtml(it.id)}" data-tip="Delete">${mdiIcon("mdi:close", 13)}</button>
          </div>
        </div>
      `;
    }).join("");

    listEl.querySelectorAll(".icon-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const act = b.dataset.act, id = b.dataset.id;
        const movePrinter = this._printerFilter || getPrinterFilter();
        this._runQueueBtn(b, async () => {
          if (act === "up" || act === "dn") {
            const visQueued = visibleItems.filter((x) => x.status !== "done");
            const vIdx = visQueued.findIndex((x) => String(x.id) === String(id));
            const movePayload = { id, dir: act === "up" ? -1 : 1, printer_id: movePrinter };
            if (act === "up" && vIdx > 0) movePayload.before_id = String(visQueued[vIdx - 1].id);
            else if (act === "dn" && vIdx >= 0 && vIdx < visQueued.length - 1) movePayload.after_id = String(visQueued[vIdx + 1].id);
            await callQueueAction(this._hass, "move", movePayload);
          } else if (act === "toggle") {
            await callQueueAction(this._hass, "status", { id, status: b.dataset.cur === "done" ? "queued" : "done" });
          } else if (act === "del") {
            const origIdx = (this._items || []).findIndex((x) => String(x.id) === String(id));
            const removed = origIdx >= 0 ? this._items[origIdx] : null;
            await callQueueAction(this._hass, "delete", { id });
            if (removed) {
              showToast(`Removed "${removed.name}" from queue`, {
                type: "warn",
                onUndo: async () => {
                  try {
                    await callQueueAction(this._hass, "restore", this._buildRestorePayload(removed, origIdx));
                    this._refresh(true);
                    showToast(`Restored "${removed.name}"`, { type: "success" });
                  } catch (err) {
                    showToast(`Restore failed: ${err?.message || err}`, { type: "error" });
                  }
                },
              });
            }
          }
          this._refresh(true);
        }, "Queue action failed");
      });
    });
  }
}


