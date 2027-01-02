import { BambuBaseCard } from "../core/base-card.js";
import {
  createHardwareItem,
  deleteHardwareItem,
  installHardwareSlot,
  loadHardwareInventory,
  updateHardwareItem,
} from "../core/api.js";
import {
  NOZZLE_STYLE_PRESETS,
  PLATE_STYLE_PRESETS,
  buildPlateIconSvg,
  formatHardwareTooltip,
  isPrinterActiveForHardware,
  nozzleIconSvg,
} from "../core/hardware-icons.js";
import { installDataTips } from "../core/tip.js";
import { openHardwareModal } from "../modal/hardware-modal.js";
import {
  escHtml,
  isLightTheme,
  mdiIcon,
  openCustomSelectMenu,
  showToast,
  syncThemeClass,
} from "../core/util.js";

const CARD_CSS = `
:host { display: block; }
.hw-wrap { display: flex; flex-direction: column; gap: 10px; color: var(--bh-text); max-width: 1200px; }

.hw-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  padding: 7px 10px; border: 1px solid var(--bh-border); border-radius: 4px; background: var(--bh-surface-1);
}
.hw-grp { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.hw-div { width: 1px; height: 16px; background: var(--bh-border); margin: 0 4px; }
.hw-pill {
  appearance: none; padding: 4px 9px; border-radius: 4px; font-size: var(--bh-fs-xs); font-weight: 700;
  border: 1px solid transparent; background: transparent; color: var(--bh-text-muted); cursor: pointer; font-family: inherit;
}
.hw-pill:hover { color: var(--bh-text); background: var(--bh-surface-2); }
.hw-pill.active {
  border-color: var(--bh-accent-bd, rgba(0,200,77,0.45));
  background: var(--bh-accent-bg, rgba(0,200,77,0.12));
  color: var(--bh-accent-fg, #36E875);
}
.hw-btn {
  appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  padding: 4px 9px; height: 26px; border-radius: 4px; font-size: var(--bh-fs-xs); font-weight: 700;
  border: 1px solid var(--bh-border); background: var(--bh-surface-2); color: var(--bh-text); cursor: pointer; font-family: inherit;
}
.hw-btn:hover { border-color: var(--bh-border-strong); }
.hw-btn.primary {
  border-color: var(--bh-accent-bd, rgba(0,200,77,0.45));
  background: var(--bh-accent-bg, rgba(0,200,77,0.12));
  color: var(--bh-accent-fg, #36E875);
}
.hw-btn.icon { width: 26px; padding: 0; color: var(--bh-text-muted); }
.hw-btn.icon:hover { color: var(--bh-text); }
.hw-btn.icon.danger:hover { color: var(--bh-err-fg, #F87171); border-color: rgba(248,113,113,0.4); }

.hw-inst-panel {
  border: 1px solid var(--bh-border); border-radius: 4px; background: var(--bh-surface-1);
  display: flex; flex-direction: column;
}
.hw-inst-row {
  display: flex; align-items: center; gap: 10px; padding: 7px 10px; flex-wrap: wrap;
  border-bottom: 1px solid var(--bh-border);
}
.hw-inst-row:last-child { border-bottom: none; }
.hw-inst-pr {
  font-size: 10.5px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase;
  color: var(--bh-text-muted); min-width: 68px; flex-shrink: 0;
}
.hw-inst-slots {
  display: flex; align-items: center; gap: 8px; flex: 1; flex-wrap: wrap; min-width: 0;
}
.hw-slot-chip {
  appearance: none; display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 8px; border-radius: 4px; border: 1px solid var(--bh-border); background: var(--bh-surface-2);
  color: var(--bh-text); font-size: var(--bh-fs-xs); font-weight: 600; cursor: pointer; font-family: inherit;
  max-width: 100%; min-width: 0;
}
.hw-slot-chip:hover { border-color: var(--bh-border-strong); }
.hw-slot-tag {
  font-size: 9.5px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase;
  color: var(--bh-text-muted); padding-right: 4px; border-right: 1px solid var(--bh-border); flex-shrink: 0;
}
.hw-slot-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px; }

.hw-sec {
  border: 1px solid var(--bh-border); border-radius: 4px; background: var(--bh-surface-1); overflow: hidden;
}
.hw-sec-hdr {
  padding: 6px 10px; border-bottom: 1px solid var(--bh-border);
  display: flex; align-items: center; justify-content: space-between;
  font-size: 10.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.07em; color: var(--bh-text-muted);
}
.hw-rows { display: flex; flex-direction: column; }
.hw-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 7px 10px; border-bottom: 1px solid var(--bh-border); transition: background 0.12s; cursor: pointer;
}
.hw-row:last-child { border-bottom: none; }
.hw-row:hover { background: var(--bh-surface-2); }
.hw-row.is-retired { opacity: 0.55; }
.hw-row-main { display: flex; align-items: center; gap: 9px; min-width: 0; flex: 1; }
.hw-row-txt { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.hw-row-top { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.hw-row-name { font-size: var(--bh-fs-sm); font-weight: 700; color: var(--bh-text); overflow-wrap: anywhere; }
.hw-row-sub { font-size: 11px; color: var(--bh-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hw-tag {
  font-size: 9.5px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase;
  padding: 1px 5px; border-radius: 3px; border: 1px solid var(--bh-border); color: var(--bh-text-muted); white-space: nowrap;
}
.hw-tag.live { border-color: var(--bh-accent-bd, rgba(0,200,77,0.45)); background: var(--bh-accent-bg, rgba(0,200,77,0.12)); color: var(--bh-accent-fg, #36E875); }
.hw-tag.pr { border-color: rgba(96,165,250,0.35); color: var(--bh-info-fg, #93C5FD); }

.hw-row-right { display: flex; align-items: center; gap: 12px; flex-shrink: 0; }
.hw-metrics {
  display: flex; flex-direction: column; align-items: flex-end; gap: 1px;
  font-size: 11px; color: var(--bh-text-muted); font-variant-numeric: tabular-nums; white-space: nowrap;
}
.hw-metrics b { color: var(--bh-text); font-weight: 700; }
.hw-last { font-size: 10px; color: var(--bh-text-muted); opacity: 0.82; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hw-acts { display: inline-flex; align-items: center; gap: 4px; }

.hw-form {
  padding: 10px 12px; border: 1px solid var(--bh-accent-bd, rgba(0,200,77,0.45)); border-radius: 4px;
  background: var(--bh-surface-1); display: flex; flex-direction: column; gap: 8px;
}
.hw-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; }
.hw-field { display: flex; flex-direction: column; gap: 3px; }
.hw-field label { font-size: 10px; font-weight: 700; color: var(--bh-text-muted); text-transform: uppercase; letter-spacing: 0.05em; }
.hw-input, .hw-sel-btn {
  padding: 5px 8px; height: 28px; border-radius: 4px; border: 1px solid var(--bh-border); background: var(--bh-surface-2);
  color: var(--bh-text); font-size: var(--bh-fs-xs); font-family: inherit; box-sizing: border-box; width: 100%;
}
.hw-sel-btn { display: flex; align-items: center; justify-content: space-between; cursor: pointer; font-weight: 600; }
.hw-empty { padding: 14px; text-align: center; color: var(--bh-text-muted); font-size: var(--bh-fs-xs); }

@media (max-width: 680px) {
  .hw-row { flex-direction: column; align-items: stretch; gap: 6px; }
  .hw-row-right { justify-content: space-between; }
  .hw-metrics { align-items: flex-start; }
  .hw-slot-name { max-width: 150px; }
}
`;

const SLOT_DEFS = [
  { slot: "x2d:plate", short: "PLATE", label: "X2D Build Plate", kind: "plate", printer_id: "x2d" },
  { slot: "x2d:left", short: "L NOZ", label: "X2D Left Nozzle", kind: "nozzle", printer_id: "x2d" },
  { slot: "x2d:right", short: "R NOZ", label: "X2D Right Nozzle", kind: "nozzle", printer_id: "x2d" },
  { slot: "ender_s1_plus:plate", short: "PLATE", label: "Ender S1+ Build Plate", kind: "plate", printer_id: "ender_s1_plus" },
  { slot: "ender_s1_plus:nozzle", short: "NOZZLE", label: "Ender S1+ Nozzle", kind: "nozzle", printer_id: "ender_s1_plus" },
];

function _slotBadge(slot) {
  if (slot === "x2d:left") return "LEFT";
  if (slot === "x2d:right") return "RIGHT";
  if (slot) return "ACTIVE";
  return "";
}

function _slotLabel(slot) {
  const m = SLOT_DEFS.find((s) => s.slot === slot);
  return m ? m.label : slot;
}

export class BambuHardwareInventoryCard extends BambuBaseCard {
  constructor() {
    super();
    this._hass = null;
    this._items = [];
    this._installed = {};
    this._loading = false;
    this._error = "";
    this._printerFilter = "all";
    this._kindFilter = "all";
    this._showRetired = false;
    this._editing = null;
    this._onHwUpdated = () => this._load(true);
  }

  connectedCallback() {
    super.connectedCallback?.();
    window.addEventListener("bambu-hardware-updated", this._onHwUpdated);
  }

  disconnectedCallback() {
    window.removeEventListener("bambu-hardware-updated", this._onHwUpdated);
    super.disconnectedCallback();
  }

  setConfig(config) {
    this._config = config || {};
  }

  getCardSize() { return 8; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 12 }; }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first) {
      this._load(true);
    } else {
      this.syncTheme(hass);
      syncThemeClass(this.shadowRoot?.querySelector(".hw-wrap"), hass);
    }
  }

  async _load(force = false) {
    if (!this._hass) return;
    this._loading = true;
    this._error = "";
    this._render();
    try {
      const data = await loadHardwareInventory(this._hass, force);
      if (data?.unsupported) {
        this._error = "Hardware inventory API is not deployed on this Vault yet.";
        this._items = [];
        this._installed = {};
      } else {
        this._items = Array.isArray(data?.items) ? data.items : [];
        this._installed = data?.installed || {};
      }
    } catch (err) {
      this._error = err?.message || "Failed to load hardware inventory";
    } finally {
      this._loading = false;
      this._render();
    }
  }

  _itemIcon(item, size = 18) {
    if (item.kind === "plate") {
      return buildPlateIconSvg(item.visual_style, {
        size,
        name: item.name,
        printerId: item.printer_id,
        accentColor: item.accent_color,
      });
    }
    return nozzleIconSvg(item.visual_style, {
      size,
      name: item.name,
      printerId: item.printer_id,
      accentColor: item.accent_color,
    });
  }

  _openAddForm(kind = "plate") {
    const printerId = this._printerFilter === "ender_s1_plus" ? "ender_s1_plus" : "x2d";
    this._editing = {
      isNew: true,
      kind,
      printer_id: printerId,
      name: "",
      brand: "",
      spec: "",
      nozzle_size_mm: kind === "nozzle" ? "0.4" : "",
      slicer_bed_type: "",
      visual_style: kind === "plate"
        ? (printerId === "ender_s1_plus" ? "ender_pei" : "biqu_glacier")
        : (printerId === "ender_s1_plus" ? "nozzle_brass" : "nozzle_hardened"),
      accent_color: "",
      status: "active",
      notes: "",
    };
    this._render();
  }

  _openEditForm(item) {
    this._editing = { isNew: false, ...item };
    this._render();
  }

  async _saveForm() {
    if (!this._editing) return;
    const f = this._editing;
    if (!String(f.name || "").trim()) {
      showToast("Name is required", { type: "error" });
      return;
    }
    const payload = {
      kind: f.kind,
      printer_id: f.printer_id,
      name: String(f.name || "").trim(),
      brand: String(f.brand || "").trim(),
      spec: String(f.spec || "").trim(),
      nozzle_size_mm: String(f.nozzle_size_mm || "").trim(),
      slicer_bed_type: String(f.slicer_bed_type || "").trim(),
      visual_style: f.visual_style || "",
      accent_color: String(f.accent_color || "").trim(),
      status: f.status || "active",
      notes: String(f.notes || "").trim(),
    };
    try {
      if (f.isNew) {
        await createHardwareItem(this._hass, payload);
        showToast(`Added ${payload.name}`, { type: "success" });
      } else {
        await updateHardwareItem(this._hass, f.id, payload);
        showToast(`Updated ${payload.name}`, { type: "success" });
      }
      this._editing = null;
      await this._load(true);
    } catch (err) {
      showToast(`Save failed: ${err?.message || err}`, { type: "error" });
    }
  }

  _renderForm() {
    const f = this._editing;
    if (!f) return "";
    const isPlate = f.kind === "plate";
    const stylePresets = isPlate ? PLATE_STYLE_PRESETS : NOZZLE_STYLE_PRESETS;
    const curStyle = stylePresets.find((p) => p.value === f.visual_style) || stylePresets[0];
    const previewIcon = isPlate
      ? buildPlateIconSvg(f.visual_style, { size: 18, name: f.name, printerId: f.printer_id, accentColor: f.accent_color })
      : nozzleIconSvg(f.visual_style, { size: 16, name: f.name, printerId: f.printer_id, accentColor: f.accent_color });

    return `
      <div class="hw-form" id="hw-form">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <div style="display:flex;align-items:center;gap:7px;font-weight:700;font-size:var(--bh-fs-sm);">
            ${previewIcon}
            <span>${f.isNew ? `Add ${isPlate ? "Build Plate" : "Nozzle"}` : `Edit: ${escHtml(f.name)}`}</span>
          </div>
          <button type="button" class="hw-btn" id="hw-form-cancel">Cancel</button>
        </div>
        <div class="hw-form-grid">
          ${f.isNew ? `
            <div class="hw-field">
              <label>Type</label>
              <button type="button" class="hw-sel-btn" id="hw-f-kind"><span>${isPlate ? "Build Plate" : "Nozzle"}</span><span>▼</span></button>
            </div>
            <div class="hw-field">
              <label>Printer</label>
              <button type="button" class="hw-sel-btn" id="hw-f-printer"><span>${f.printer_id === "ender_s1_plus" ? "Ender 3 S1 Plus" : "Bambu X2D"}</span><span>▼</span></button>
            </div>
          ` : ""}
          <div class="hw-field">
            <label>Name</label>
            <input class="hw-input" id="hw-f-name" value="${escHtml(f.name || "")}" placeholder="${isPlate ? "BIQU CryoGrip Pro Glacier" : "Bambu 0.4mm Hardened"}">
          </div>
          <div class="hw-field">
            <label>Brand</label>
            <input class="hw-input" id="hw-f-brand" value="${escHtml(f.brand || "")}" placeholder="${isPlate ? "BIQU / Bambu Lab" : "Bambu Lab / E3D / Creality"}">
          </div>
          <div class="hw-field">
            <label>Spec</label>
            <input class="hw-input" id="hw-f-spec" value="${escHtml(f.spec || "")}" placeholder="${isPlate ? "257×257mm · Glacier Cool" : "0.4mm Hardened Steel"}">
          </div>
          ${isPlate ? `
            <div class="hw-field">
              <label>Slicer Plate Profile</label>
              <input class="hw-input" id="hw-f-slicer" value="${escHtml(f.slicer_bed_type || "")}" placeholder="Smooth PEI / Cool Plate">
            </div>
          ` : `
            <div class="hw-field">
              <label>Nozzle Size (mm)</label>
              <input class="hw-input" id="hw-f-size" value="${escHtml(f.nozzle_size_mm || "")}" placeholder="0.4">
            </div>
          `}
          <div class="hw-field">
            <label>Icon Style</label>
            <button type="button" class="hw-sel-btn" id="hw-f-style">
              <span style="display:inline-flex;align-items:center;gap:6px;">${previewIcon}<span>${escHtml(curStyle.label)}</span></span>
              <span>▼</span>
            </button>
          </div>
          <div class="hw-field">
            <label>Status</label>
            <button type="button" class="hw-sel-btn" id="hw-f-status"><span>${escHtml(String(f.status || "active").toUpperCase())}</span><span>▼</span></button>
          </div>
        </div>
        <div class="hw-field">
          <label>Notes</label>
          <input class="hw-input" id="hw-f-notes" value="${escHtml(f.notes || "")}" placeholder="Adhesion notes, purchase date, wear observations...">
        </div>
        <div style="display:flex;gap:6px;justify-content:flex-end;">
          <button type="button" class="hw-btn primary" id="hw-form-save">${mdiIcon("mdi:check", 13)} Save</button>
        </div>
      </div>
    `;
  }

  _render() {
    this.applyStyles(CARD_CSS);
    const printerGroups = [
      { id: "x2d", label: "X2D", slots: SLOT_DEFS.filter((s) => s.printer_id === "x2d") },
      { id: "ender_s1_plus", label: "Ender S1+", slots: SLOT_DEFS.filter((s) => s.printer_id === "ender_s1_plus") },
    ].filter((g) => this._printerFilter === "all" || g.id === this._printerFilter);

    const filtered = this._items.filter((it) => {
      if (this._printerFilter !== "all" && it.printer_id !== this._printerFilter) return false;
      if (this._kindFilter !== "all" && it.kind !== this._kindFilter) return false;
      if (!this._showRetired && it.status === "retired") return false;
      return true;
    });
    const plates = filtered.filter((it) => it.kind === "plate");
    const nozzles = filtered.filter((it) => it.kind === "nozzle");

    const renderRow = (it) => {
      const st = it.stats || {};
      const prints = Number(st.prints || 0);
      const srTxt = st.success_rate != null ? ` · ${st.success_rate}%` : "";
      const gTxt = it.kind === "nozzle" && Number(st.grams || 0) > 0 ? ` · ${Math.round(Number(st.grams))}g` : "";
      const metricLine = prints > 0
        ? `<b>${prints}p</b> · ${Number(st.hours || 0).toFixed(1)}h${gTxt}${srTxt}`
        : `<span>Unused</span>`;
      const lastLine = st.last_print_name
        ? `Last: ${st.last_print_id != null ? `#${st.last_print_id} ` : ""}${st.last_print_name}`
        : "";
      const tip = formatHardwareTooltip(it);
      const slotTag = _slotBadge(it.installed_slot);
      const quickSlots = SLOT_DEFS.filter((s) => s.kind === it.kind && s.printer_id === it.printer_id);

      return `
        <div class="hw-row ${it.status === "retired" ? "is-retired" : ""}" data-hw-open="${it.id}" data-tip="${escHtml(tip)}">
          <div class="hw-row-main">
            ${this._itemIcon(it, 20)}
            <div class="hw-row-txt">
              <div class="hw-row-top">
                <span class="hw-row-name">${escHtml(it.name)}</span>
                ${this._printerFilter === "all" ? `<span class="hw-tag pr">${it.printer_id === "ender_s1_plus" ? "S1+" : "X2D"}</span>` : ""}
                ${slotTag ? `<span class="hw-tag live">${slotTag}</span>` : (it.status === "retired" ? `<span class="hw-tag">RETIRED</span>` : "")}
              </div>
              <div class="hw-row-sub">${escHtml([it.brand, it.spec].filter(Boolean).join(" · ") || "—")}</div>
            </div>
          </div>
          <div class="hw-row-right">
            <div class="hw-metrics">
              <span>${metricLine}</span>
              ${lastLine ? `<span class="hw-last">${escHtml(lastLine)}</span>` : ""}
            </div>
            <div class="hw-acts">
              ${it.status !== "retired" ? quickSlots.map((qs) => {
                const isHere = it.installed_slot === qs.slot;
                const lbl = qs.slot === "x2d:left" ? "L" : (qs.slot === "x2d:right" ? "R" : "Use");
                if (isHere) {
                  return `<button type="button" class="hw-btn" data-hw-uninst="${escHtml(qs.slot)}" data-tip="Remove from ${escHtml(qs.label)}" aria-label="Remove from ${escHtml(qs.label)}">${mdiIcon("mdi:check", 13)}</button>`;
                }
                return `<button type="button" class="hw-btn primary" data-hw-inst="${escHtml(qs.slot)}" data-hw-id="${it.id}" data-tip="Install in ${escHtml(qs.label)}">${lbl}</button>`;
              }).join("") : ""}
              <button type="button" class="hw-btn icon" data-hw-edit="${it.id}" data-tip="Edit hardware" aria-label="Edit">${mdiIcon("mdi:pencil-outline", 14)}</button>
              <button type="button" class="hw-btn icon danger" data-hw-del="${it.id}" data-tip="${it.status === "retired" ? "Delete permanently" : "Retire (keeps print history)"}" aria-label="${it.status === "retired" ? "Delete" : "Retire"}">${mdiIcon(it.status === "retired" ? "mdi:delete-outline" : "mdi:archive-outline", 14)}</button>
            </div>
          </div>
        </div>
      `;
    };

    this.shadowRoot.innerHTML = `
      <div class="hw-wrap">
        <div class="hw-bar">
          <div class="hw-grp">
            <button type="button" class="hw-pill ${this._printerFilter === "all" ? "active" : ""}" data-pf="all">All</button>
            <button type="button" class="hw-pill ${this._printerFilter === "x2d" ? "active" : ""}" data-pf="x2d">X2D</button>
            <button type="button" class="hw-pill ${this._printerFilter === "ender_s1_plus" ? "active" : ""}" data-pf="ender_s1_plus">S1+</button>
            <span class="hw-div"></span>
            <button type="button" class="hw-pill ${this._kindFilter === "all" ? "active" : ""}" data-kf="all">All</button>
            <button type="button" class="hw-pill ${this._kindFilter === "plate" ? "active" : ""}" data-kf="plate">Plates</button>
            <button type="button" class="hw-pill ${this._kindFilter === "nozzle" ? "active" : ""}" data-kf="nozzle">Nozzles</button>
          </div>
          <div class="hw-grp">
            <button type="button" class="hw-pill ${this._showRetired ? "active" : ""}" id="hw-tog-ret">Retired</button>
            <button type="button" class="hw-btn primary" id="hw-add-btn">${mdiIcon("mdi:plus", 14)} Add</button>
            <button type="button" class="hw-btn icon" id="hw-refresh" data-tip="Refresh inventory" aria-label="Refresh">${mdiIcon("mdi:refresh", 14)}</button>
          </div>
        </div>

        ${this._error ? `<div class="hw-empty" style="color:var(--bh-warn-fg,#FBBF24);">${escHtml(this._error)}</div>` : ""}

        ${this._renderForm()}

        <div class="hw-inst-panel">
          ${printerGroups.map((g) => `
            <div class="hw-inst-row">
              <span class="hw-inst-pr">${escHtml(g.label)}</span>
              <div class="hw-inst-slots">
                ${g.slots.map((sd) => {
                  const cur = this._installed[sd.slot] || null;
                  const ic = cur
                    ? this._itemIcon(cur, 16)
                    : (sd.kind === "plate" ? buildPlateIconSvg("custom_plate", { size: 16 }) : nozzleIconSvg("custom_nozzle", { size: 14 }));
                  const tip = cur ? formatHardwareTooltip(cur) : `${sd.label}: Empty — click to install`;
                  return `
                    <button type="button" class="hw-slot-chip" data-slot-pick="${escHtml(sd.slot)}" data-tip="${escHtml(tip)}">
                      <span class="hw-slot-tag">${escHtml(sd.short)}</span>
                      ${ic}
                      <span class="hw-slot-name">${escHtml(cur ? cur.name : "Empty")}</span>
                      <span style="opacity:0.5;font-size:9px;">▼</span>
                    </button>
                  `;
                }).join("")}
              </div>
            </div>
          `).join("")}
        </div>

        ${this._loading && !this._items.length ? `<div class="hw-empty">Loading hardware inventory…</div>` : ""}

        ${(this._kindFilter === "all" || this._kindFilter === "plate") ? `
          <div class="hw-sec">
            <div class="hw-sec-hdr"><span>Build Plates (${plates.length})</span><span>Click row for full analytics</span></div>
            ${plates.length ? `<div class="hw-rows">${plates.map(renderRow).join("")}</div>` : `<div class="hw-empty">No build plates match the current filter.</div>`}
          </div>
        ` : ""}

        ${(this._kindFilter === "all" || this._kindFilter === "nozzle") ? `
          <div class="hw-sec">
            <div class="hw-sec-hdr"><span>Nozzles (${nozzles.length})</span><span>Click row for full analytics</span></div>
            ${nozzles.length ? `<div class="hw-rows">${nozzles.map(renderRow).join("")}</div>` : `<div class="hw-empty">No nozzles match the current filter.</div>`}
          </div>
        ` : ""}
      </div>
    `;

    syncThemeClass(this.shadowRoot.querySelector(".hw-wrap"), this._hass);
    installDataTips(this);

    this.shadowRoot.querySelectorAll("[data-pf]").forEach((b) => {
      b.addEventListener("click", () => { this._printerFilter = b.dataset.pf; this._render(); });
    });
    this.shadowRoot.querySelectorAll("[data-kf]").forEach((b) => {
      b.addEventListener("click", () => { this._kindFilter = b.dataset.kf; this._render(); });
    });
    this.shadowRoot.getElementById("hw-tog-ret")?.addEventListener("click", () => {
      this._showRetired = !this._showRetired;
      this._render();
    });
    this.shadowRoot.getElementById("hw-add-btn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openCustomSelectMenu(ev.currentTarget, [
        { value: "plate", label: "Add Build Plate", iconHtml: buildPlateIconSvg("biqu_glacier", { size: 16 }) },
        { value: "nozzle", label: "Add Nozzle", iconHtml: nozzleIconSvg("nozzle_hardened", { size: 15 }) },
      ], "", (val) => this._openAddForm(val), { light: isLightTheme(this._hass) });
    });
    this.shadowRoot.getElementById("hw-refresh")?.addEventListener("click", () => this._load(true));

    this.shadowRoot.querySelectorAll("[data-slot-pick]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const slot = btn.dataset.slotPick;
        const sd = SLOT_DEFS.find((s) => s.slot === slot);
        if (!sd) return;
        const act = isPrinterActiveForHardware(this._hass, sd.printer_id);
        if (act.active) {
          showToast(`Cannot swap ${act.label} hardware while a print is ${act.status || "active"}`, { type: "error" });
          return;
        }
        const cur = this._installed[slot];
        const choices = [
          { value: "", label: "— None / Empty —" },
          ...this._items
            .filter((it) => it.kind === sd.kind && it.printer_id === sd.printer_id && it.status !== "retired")
            .map((it) => ({
              value: String(it.id),
              label: it.name,
              sublabel: [it.brand, it.spec].filter(Boolean).join(" · "),
              iconHtml: this._itemIcon(it, 18),
            })),
        ];
        openCustomSelectMenu(btn, choices, cur ? String(cur.id) : "", async (val) => {
          try {
            await installHardwareSlot(this._hass, slot, val ? Number(val) : null);
            showToast(`Updated ${sd.label}`, { type: "success" });
            await this._load(true);
          } catch (err) {
            showToast(`Failed: ${err?.message || err}`, { type: "error" });
          }
        }, { light: isLightTheme(this._hass) });
      });
    });

    this.shadowRoot.querySelectorAll("[data-hw-open]").forEach((rowEl) => {
      rowEl.addEventListener("click", (ev) => {
        if (ev.target.closest("button")) return;
        const tipEl = this.shadowRoot?.querySelector(".bh-tip");
        if (tipEl) tipEl.style.display = "none";
        const id = Number(rowEl.dataset.hwOpen);
        openHardwareModal(this._hass, id, {
          onEdit: (item) => this._openEditForm(item),
        });
      });
    });

    this.shadowRoot.querySelectorAll("[data-hw-inst]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const slot = btn.dataset.hwInst;
        const prId = slot.startsWith("ender") ? "ender_s1_plus" : "x2d";
        const act = isPrinterActiveForHardware(this._hass, prId);
        if (act.active) {
          showToast(`Cannot swap ${act.label} hardware while a print is ${act.status || "active"}`, { type: "error" });
          return;
        }
        try {
          await installHardwareSlot(this._hass, slot, Number(btn.dataset.hwId));
          showToast(`Installed in ${_slotLabel(slot)}`, { type: "success" });
          await this._load(true);
        } catch (err) {
          showToast(`Install failed: ${err?.message || err}`, { type: "error" });
        }
      });
    });
    this.shadowRoot.querySelectorAll("[data-hw-uninst]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const slot = btn.dataset.hwUninst;
        const prId = slot.startsWith("ender") ? "ender_s1_plus" : "x2d";
        const act = isPrinterActiveForHardware(this._hass, prId);
        if (act.active) {
          showToast(`Cannot swap ${act.label} hardware while a print is ${act.status || "active"}`, { type: "error" });
          return;
        }
        try {
          await installHardwareSlot(this._hass, slot, null);
          showToast(`Cleared ${_slotLabel(slot)}`, { type: "info" });
          await this._load(true);
        } catch (err) {
          showToast(`Failed: ${err?.message || err}`, { type: "error" });
        }
      });
    });
    this.shadowRoot.querySelectorAll("[data-hw-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const it = this._items.find((x) => String(x.id) === String(btn.dataset.hwEdit));
        if (it) this._openEditForm(it);
      });
    });
    this.shadowRoot.querySelectorAll("[data-hw-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.hwDel);
        try {
          const res = await deleteHardwareItem(this._hass, id);
          showToast(res?.retired ? "Retired hardware item (kept linked to print history)" : "Deleted hardware item", { type: "info" });
          await this._load(true);
        } catch (err) {
          showToast(`Failed: ${err?.message || err}`, { type: "error" });
        }
      });
    });

    if (this._editing) {
      const bindInput = (id, key) => {
        const el = this.shadowRoot.getElementById(id);
        if (el) el.addEventListener("input", () => { if (this._editing) this._editing[key] = el.value; });
      };
      bindInput("hw-f-name", "name");
      bindInput("hw-f-brand", "brand");
      bindInput("hw-f-spec", "spec");
      bindInput("hw-f-slicer", "slicer_bed_type");
      bindInput("hw-f-size", "nozzle_size_mm");
      bindInput("hw-f-notes", "notes");

      this.shadowRoot.getElementById("hw-form-cancel")?.addEventListener("click", () => {
        this._editing = null;
        this._render();
      });
      this.shadowRoot.getElementById("hw-form-save")?.addEventListener("click", () => this._saveForm());
      this.shadowRoot.getElementById("hw-f-kind")?.addEventListener("click", (ev) => {
        openCustomSelectMenu(ev.currentTarget, [
          { value: "plate", label: "Build Plate" },
          { value: "nozzle", label: "Nozzle" },
        ], this._editing.kind, (val) => {
          this._editing.kind = val;
          this._editing.visual_style = val === "plate" ? "biqu_glacier" : "nozzle_hardened";
          this._render();
        }, { light: isLightTheme(this._hass) });
      });
      this.shadowRoot.getElementById("hw-f-printer")?.addEventListener("click", (ev) => {
        openCustomSelectMenu(ev.currentTarget, [
          { value: "x2d", label: "Bambu X2D" },
          { value: "ender_s1_plus", label: "Ender 3 S1 Plus" },
        ], this._editing.printer_id, (val) => {
          this._editing.printer_id = val;
          this._render();
        }, { light: isLightTheme(this._hass) });
      });
      this.shadowRoot.getElementById("hw-f-style")?.addEventListener("click", (ev) => {
        const isPlate = this._editing.kind === "plate";
        const presets = isPlate ? PLATE_STYLE_PRESETS : NOZZLE_STYLE_PRESETS;
        const opts = presets.map((p) => ({
          value: p.value,
          label: p.label,
          iconHtml: isPlate ? buildPlateIconSvg(p.value, { size: 18 }) : nozzleIconSvg(p.value, { size: 16 }),
        }));
        openCustomSelectMenu(ev.currentTarget, opts, this._editing.visual_style, (val) => {
          this._editing.visual_style = val;
          this._render();
        }, { light: isLightTheme(this._hass) });
      });
      this.shadowRoot.getElementById("hw-f-status")?.addEventListener("click", (ev) => {
        openCustomSelectMenu(ev.currentTarget, [
          { value: "active", label: "ACTIVE" },
          { value: "spare", label: "SPARE" },
          { value: "retired", label: "RETIRED" },
        ], this._editing.status, (val) => {
          this._editing.status = val;
          this._render();
        }, { light: isLightTheme(this._hass) });
      });
    }
  }
}
