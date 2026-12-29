import { BambuBaseCard } from "../core/base-card.js";
import {
  escHtml,
  openCustomSelectMenu,
  syncThemeClass,
} from "../core/util.js";

/* =========================================================================
 * 11. <bambu-reference-v4> — Interactive Material Radar, X2D Specs &
 *     Troubleshooting Cheat Sheet (Light & Dark Theme Aware)
 * ========================================================================= */
export class BambuReferenceCard extends BambuBaseCard {
  constructor() {
    super();
    this._hass = null;
    this._matA = "PLA";
    this._matB = "PETG";
    this._rendered = false;
  }
  setConfig(config) { this._config = config || {}; }
  getCardSize() { return 8; }
  getGridOptions() { return { columns: "full", rows: "auto", min_columns: 6 }; }
  connectedCallback() {
    if (this.parentElement?.tagName === "HUI-CARD") this.parentElement.style.height = "100%";
    if (!this._rendered) this._render();
  }
  set hass(hass) {
    this._hass = hass;
    if (!this._rendered) this._render();
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), hass);
  }

  _render() {
    this._rendered = true;
    const MATS = {
      "PLA":      { strength: 6, stiffness: 8, heat: 3, impact: 4, ease: 10, noz: "190–230°C", bed: "55–65°C", dry: "50°C · 4–6h", ams: "Yes", enc: "Open / Vented", plate: "Textured / Smooth PEI", note: "Crisp detail, low warp, brittle under load or >55°C." },
      "PETG":     { strength: 7, stiffness: 6, heat: 6, impact: 7, ease: 8,  noz: "230–260°C", bed: "70–80°C", dry: "65°C · 6–8h", ams: "Yes", enc: "Optional",      plate: "Textured PEI (glue on Smooth)", note: "Great all-rounder; hygroscopic—dry before printing." },
      "ABS":      { strength: 7, stiffness: 7, heat: 8, impact: 7, ease: 5,  noz: "240–270°C", bed: "90–100°C", dry: "65°C · 6–8h", ams: "Yes", enc: "Closed",       plate: "Textured / Smooth PEI", note: "Heat & impact resistant; needs enclosed chamber." },
      "ASA":      { strength: 7, stiffness: 7, heat: 8, impact: 7, ease: 5,  noz: "240–270°C", bed: "90–100°C", dry: "65°C · 6–8h", ams: "Yes", enc: "Closed",       plate: "Textured / Smooth PEI", note: "UV-resistant outdoor ABS; requires closed chamber." },
      "TPU 95A":  { strength: 5, stiffness: 2, heat: 5, impact: 10, ease: 5, noz: "210–230°C", bed: "35–45°C", dry: "55°C · 6–8h", ams: "No (Ext)", enc: "Open",     plate: "Textured PEI + Glue", note: "Flexible & virtually unbreakable; feed via External Spool." },
      "PAHT-CF":  { strength: 10, stiffness: 9, heat: 10, impact: 8, ease: 4, noz: "270–300°C", bed: "80–100°C", dry: "80°C · 8–12h", ams: "Yes (Hardened)", enc: "Closed", plate: "Engineering / Textured PEI", note: "Industrial nylon-CF; requires 0.4mm+ Hardened nozzle." },
      "PC":       { strength: 9, stiffness: 8, heat: 9, impact: 9, ease: 4,  noz: "260–280°C", bed: "100–110°C", dry: "80°C · 8h",  ams: "Yes", enc: "Closed",       plate: "Engineering / Smooth PEI", note: "High temp & toughness; prone to warp without preheat." },
      "PETG-CF":  { strength: 8, stiffness: 8, heat: 6, impact: 6, ease: 7,  noz: "240–270°C", bed: "70–80°C", dry: "65°C · 8h",   ams: "Yes (Hardened)", enc: "Optional", plate: "Textured PEI", note: "Matte finish, stiffer than PETG; use Hardened nozzle." },
    };
    const keys = Object.keys(MATS);
    const a = MATS[this._matA] || MATS.PLA;
    const b = MATS[this._matB] || MATS.PETG;
    const axes = [
      { k: "strength", lbl: "Strength" },
      { k: "stiffness", lbl: "Stiffness" },
      { k: "heat", lbl: "Heat Res" },
      { k: "impact", lbl: "Toughness" },
      { k: "ease", lbl: "Ease" },
    ];
    const cx = 135, cy = 112, rad = 74;
    const pts = (m) => axes.map((ax, i) => {
      const val = (m[ax.k] || 0) / 10;
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length;
      return `${(cx + rad * val * Math.cos(ang)).toFixed(1)},${(cy + rad * val * Math.sin(ang)).toFixed(1)}`;
    }).join(" ");
    const grid = [0.25, 0.5, 0.75, 1.0].map((f) => {
      const gpts = axes.map((_, i) => {
        const ang = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length;
        return `${(cx + rad * f * Math.cos(ang)).toFixed(1)},${(cy + rad * f * Math.sin(ang)).toFixed(1)}`;
      }).join(" ");
      return `<polygon points="${gpts}" fill="none" stroke="var(--ha-card-border-color, rgba(128,128,128,0.22))" stroke-width="1"/>`;
    }).join("");
    const axSvg = axes.map((ax, i) => {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / axes.length;
      const x2 = cx + rad * Math.cos(ang), y2 = cy + rad * Math.sin(ang);
      const lx = cx + (rad + 25) * Math.cos(ang), ly = cy + (rad + 18) * Math.sin(ang);
      return `<line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="var(--ha-card-border-color, rgba(128,128,128,0.24))" stroke-width="1"/>
              <text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" fill="var(--secondary-text-color, #9AA3B0)" font-size="10" font-weight="700">${ax.lbl}</text>
              <line class="ref-hit" data-ax="${ax.lbl}" data-va="${a[ax.k]}/10" data-vb="${b[ax.k]}/10" x1="${cx}" y1="${cy}" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="transparent" stroke-width="24" style="cursor:crosshair;"/>`;
    }).join("");

    this.syncTheme();
    this.applyStyles(`
:host { display: block; height: auto !important; } ha-card { width: calc(100% - 24px) !important; max-width: calc(100% - 24px) !important; margin: 8px 12px 20px !important; height: auto !important; min-height: 0 !important; box-sizing: border-box; }
@media (max-width: 680px) { ha-card { width: calc(100% - 16px) !important; max-width: calc(100% - 16px) !important; margin: 6px 8px 12px !important; } }
`);
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; font-variant-numeric: tabular-nums; }
        ha-card {
          background: var(--ha-card-background, var(--card-background-color, #15181D));
          border: 1px solid var(--ha-card-border-color, rgba(128,128,128,0.18));
          border-radius: 4px;
          padding: 14px 16px;
          color: var(--primary-text-color, #EEF2F6);
        }
        .sec-hdr { font-size: var(--bh-fs-sm); font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--secondary-text-color, #9AA3B0); margin-bottom: 8px; }
        .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr)); gap: 14px; }
        .panel { background: var(--secondary-background-color, rgba(128,128,128,0.06)); border: 1px solid var(--ha-card-border-color, rgba(128,128,128,0.16)); border-radius: 4px; padding: 12px 14px; }
        .sel { background: var(--ha-card-background, #191D24); color: var(--primary-text-color, #EEF2F6); border: 1px solid var(--ha-card-border-color, rgba(128,128,128,0.24)); border-radius: 3px; padding: 4px 8px; font-size: var(--bh-fs-sm); font-weight: 700; cursor: pointer; }
        table { width: 100%; border-collapse: collapse; font-size: var(--bh-fs-sm); }
        th, td { padding: 5px 6px; border-bottom: 1px solid var(--ha-card-border-color, rgba(128,128,128,0.14)); text-align: left; }
        th { font-size: var(--bh-fs-xs); text-transform: uppercase; letter-spacing: 0.05em; color: var(--secondary-text-color, #9AA3B0); }
        .pill { display: inline-block; padding: 1px 6px; border-radius: 3px; font-size: var(--bh-fs-xs); font-weight: 700; border: 1px solid var(--ha-card-border-color, rgba(128,128,128,0.24)); }
      </style>
      <ha-card>
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;padding-bottom:8px;border-bottom:1px solid var(--ha-card-border-color, rgba(128,128,128,0.16));">
          <div style="font-size:var(--bh-fs-md);font-weight:700;">Bambu X2D Material & Calibration Reference</div>
          <div style="display:flex;align-items:center;gap:8px;font-size:var(--bh-fs-sm);">
            <span style="color:#00C84D;font-weight:700;">●</span>
            <button type="button" class="sel" id="sel-a"><span>${escHtml(this._matA)}</span><span style="opacity:0.65;font-size:var(--bh-fs-xs);">▼</span></button>
            <span style="color:var(--secondary-text-color,#9AA3B0);font-weight:700;">vs</span>
            <span style="color:#38BDF8;font-weight:700;">●</span>
            <button type="button" class="sel" id="sel-b"><span>${escHtml(this._matB)}</span><span style="opacity:0.65;font-size:var(--bh-fs-xs);">▼</span></button>
          </div>
        </div>

        <div class="grid-2">
          <div class="panel" style="display:flex;flex-direction:column;justify-content:center;">
            <div class="sec-hdr">5-Axis Material Properties Radar</div>
            <div id="ref-wrap" style="position:relative;display:flex;justify-content:center;">
              <svg viewBox="0 0 270 224" style="width:100%;max-width:300px;height:auto;display:block;">
                ${grid}
                <polygon points="${pts(a)}" fill="rgba(0,200,77,0.22)" stroke="#00C84D" stroke-width="2"/>
                <polygon points="${pts(b)}" fill="rgba(56,189,248,0.22)" stroke="#38BDF8" stroke-width="2"/>
                ${axSvg}
              </svg>
              <div id="ref-tt" style="display:none;position:absolute;pointer-events:none;z-index:20;background:var(--bh-tooltip-bg,#111419);color:var(--bh-text,#EEF2F6);border:1px solid var(--bh-border-strong,rgba(128,128,128,0.28));border-radius:4px;padding:6px 9px;font-size:var(--bh-fs-sm);box-shadow:var(--bh-tooltip-shadow,0 8px 24px rgba(0,0,0,0.45));min-width:125px;"></div>
            </div>
          </div>

          <div class="panel">
            <div class="sec-hdr">Print & Drying Specs (${escHtml(this._matA)} vs ${escHtml(this._matB)})</div>
            <table>
              <thead><tr><th>Spec</th><th style="color:#00C84D;">${escHtml(this._matA)}</th><th style="color:#38BDF8;">${escHtml(this._matB)}</th></tr></thead>
              <tbody>
                <tr><td>Nozzle Temp</td><td><b>${a.noz}</b></td><td><b>${b.noz}</b></td></tr>
                <tr><td>Bed Temp</td><td><b>${a.bed}</b></td><td><b>${b.bed}</b></td></tr>
                <tr><td>Drying</td><td>${a.dry}</td><td>${b.dry}</td></tr>
                <tr><td>AMS / Enclosure</td><td>${a.ams} · ${a.enc}</td><td>${b.ams} · ${b.enc}</td></tr>
                <tr><td>Build Plate</td><td>${a.plate}</td><td>${b.plate}</td></tr>
              </tbody>
            </table>
            <div style="margin-top:8px;font-size:var(--bh-fs-sm);color:var(--secondary-text-color,#9AA3B0);line-height:1.4;">
              <div><b style="color:#00C84D;">${escHtml(this._matA)}:</b> ${escHtml(a.note)}</div>
              <div style="margin-top:3px;"><b style="color:#38BDF8;">${escHtml(this._matB)}:</b> ${escHtml(b.note)}</div>
            </div>
          </div>
        </div>

        <div class="grid-2" style="margin-top:14px;">
          <div class="panel">
            <div class="sec-hdr">X2D Nozzle & Hardware Rules</div>
            <table>
              <thead><tr><th>Nozzle</th><th>Best For</th><th>Rule</th></tr></thead>
              <tbody>
                <tr><td><span class="pill">0.2mm SS</span></td><td>Miniatures, fine text</td><td>No CF/GF/glow abrasives</td></tr>
                <tr><td><span class="pill">0.4mm Hardened</span></td><td>Daily driver + CF/GF</td><td>Default for PLA/PETG/PA-CF</td></tr>
                <tr><td><span class="pill">0.6mm Hardened</span></td><td>Fast functional, wood/CF</td><td>Prevents CF clogs</td></tr>
                <tr><td><span class="pill">0.8mm Hardened</span></td><td>Vase mode, draft parts</td><td>Max volumetric flow</td></tr>
              </tbody>
            </table>
          </div>

          <div class="panel">
            <div class="sec-hdr">Calibration & Troubleshooting Cheat Sheet</div>
            <table>
              <thead><tr><th>Symptom</th><th>Likely Cause</th><th>Fix</th></tr></thead>
              <tbody>
                <tr><td>Bulging corners</td><td>K-Value (PA) too low</td><td>Increase K-Value (+0.005)</td></tr>
                <tr><td>Gaps at seams</td><td>K-Value (PA) too high</td><td>Decrease K-Value (-0.005)</td></tr>
                <tr><td>Stringing / blobs</td><td>Wet filament / temp high</td><td>Dry spool + drop 5–10°C</td></tr>
                <tr><td>Corner warping</td><td>Drafts / dirty plate</td><td>Wash PEI w/ dish soap + brim</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </ha-card>
    `;

    const matOpts = keys.map((k) => ({ value: k, label: k }));
    this.shadowRoot.getElementById("sel-a")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openCustomSelectMenu(ev.currentTarget, matOpts, this._matA, (val) => { this._matA = val; this._render(); });
    });
    this.shadowRoot.getElementById("sel-b")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openCustomSelectMenu(ev.currentTarget, matOpts, this._matB, (val) => { this._matB = val; this._render(); });
    });
    const wrap = this.shadowRoot.getElementById("ref-wrap");
    const tt = this.shadowRoot.getElementById("ref-tt");
    if (wrap && tt) {
      wrap.querySelectorAll(".ref-hit").forEach((el) => {
        el.addEventListener("mousemove", (ev) => {
          const rect = wrap.getBoundingClientRect();
          tt.innerHTML = `<div style="font-weight:700;margin-bottom:3px;border-bottom:1px solid var(--ha-card-border-color,rgba(128,128,128,0.2));padding-bottom:2px;">${escHtml(el.dataset.ax)}</div>` +
            `<div style="display:flex;justify-content:space-between;gap:10px;"><span style="color:#00C84D;">● ${escHtml(this._matA)}</span><b>${escHtml(el.dataset.va)}</b></div>` +
            `<div style="display:flex;justify-content:space-between;gap:10px;"><span style="color:#38BDF8;">● ${escHtml(this._matB)}</span><b>${escHtml(el.dataset.vb)}</b></div>`;
          tt.style.display = "block";
          tt.style.left = Math.min(rect.width - 135, Math.max(4, ev.clientX - rect.left + 10)) + "px";
          tt.style.top = Math.max(4, ev.clientY - rect.top - 44) + "px";
        });
        el.addEventListener("mouseleave", () => { tt.style.display = "none"; });
      });
    }
    syncThemeClass(this.shadowRoot?.querySelector("ha-card"), this._hass);
  }
}

