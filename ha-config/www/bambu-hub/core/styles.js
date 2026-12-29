const SHARED_CSS = `
  :host, ha-card, .backdrop {
    --bh-fs-xs: 11px;
    --bh-fs-sm: 12px;
    --bh-fs-md: 14px;
    --bh-fs-lg: 16px;
    --bh-fs-xl: 20px;
    --bh-surface-0: var(--primary-background-color, #0E1013);
    --bh-surface-1: var(--ha-card-background, var(--card-background-color, #15181D));
    --bh-surface-2: var(--secondary-background-color, #12151A);
    --bh-border: var(--ha-card-border-color, rgba(255, 255, 255, 0.08));
    --bh-border-strong: rgba(255, 255, 255, 0.18);
    --bh-text: var(--primary-text-color, #EEF2F6);
    --bh-text-muted: var(--secondary-text-color, #9AA3B0);
    --bh-text-subtle: #7D8694;
    --bh-accent-fg: #36E875;
    --bh-accent-bg: rgba(0, 174, 66, 0.14);
    --bh-accent-bd: rgba(0, 174, 66, 0.42);
    --bh-info-fg: #93C5FD;
    --bh-info-bg: rgba(59, 130, 246, 0.14);
    --bh-info-bd: rgba(59, 130, 246, 0.38);
    --bh-warn-fg: #FBBF24;
    --bh-warn-bg: rgba(229, 160, 13, 0.14);
    --bh-warn-bd: rgba(229, 160, 13, 0.38);
    --bh-err-fg: #F87171;
    --bh-err-bg: rgba(224, 82, 82, 0.14);
    --bh-err-bd: rgba(224, 82, 82, 0.42);
    --bh-lane-bg: rgba(255, 255, 255, 0.035);
    --bh-lane-border: rgba(255, 255, 255, 0.16);
    --bh-grid-line: rgba(255, 255, 255, 0.06);
    --bh-axis-line: rgba(255, 255, 255, 0.04);
    --bh-tooltip-bg: rgba(14, 16, 19, 0.96);
    --bh-tooltip-shadow: 0 6px 18px rgba(0, 0, 0, 0.55);
    --bh-hover-bg: rgba(255, 255, 255, 0.05);
    --bh-swatch-border: rgba(255, 255, 255, 0.25);
    --bh-row-border: rgba(255, 255, 255, 0.06);
    --bh-badge-bg: rgba(255, 255, 255, 0.06);
    --bh-badge-bd: rgba(255, 255, 255, 0.10);
    --bh-badge-fg: #9AA3B0;
    --bh-pill-bg: #1B1F26;
    --bh-pill-bd: rgba(255, 255, 255, 0.14);
    --bh-pill-fg: #BFC7D1;
  }
  :host {
    display: block;
    width: 100%;
    box-sizing: border-box;
    height: 100%;
    -webkit-tap-highlight-color: transparent;
    font-family: var(--paper-font-body1_-_font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    font-size: var(--bh-fs-sm);
    color: var(--bh-text);
  }
  ha-card {
    height: 100%;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
  }
  button, .tb-btn, .pill-btn, .m-tab, summary,
  tr.click-row, tr.click-row *, .q-item, .q-item *, .bay-chip, .bay-chip *, .p-block, .leg-item {
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    -webkit-tap-highlight-color: transparent;
  }
  .tb-btn, .pill-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-height: 28px;
    line-height: 1;
    box-sizing: border-box;
    white-space: nowrap;
  }
  .tb-input, .tb-date {
    min-height: 28px;
    box-sizing: border-box;
    font-family: inherit;
    color: var(--bh-text);
    font-variant-numeric: tabular-nums;
  }
  :host(.light-theme), ha-card.light-theme, .backdrop.light-theme {
    --bh-surface-0: #EEF2F6;
    --bh-surface-1: #FFFFFF;
    --bh-surface-2: #F8FAFC;
    --bh-border: rgba(15, 23, 42, 0.14);
    --bh-border-strong: rgba(15, 23, 42, 0.26);
    --bh-text: #0F172A;
    --bh-text-muted: #475569;
    --bh-text-subtle: #64748B;
    --bh-accent-fg: #065F26;
    --bh-accent-bg: rgba(0, 158, 60, 0.14);
    --bh-accent-bd: rgba(0, 158, 60, 0.44);
    --bh-info-fg: #1E40AF;
    --bh-info-bg: rgba(37, 99, 235, 0.13);
    --bh-info-bd: rgba(37, 99, 235, 0.38);
    --bh-warn-fg: #92400E;
    --bh-warn-bg: rgba(217, 119, 6, 0.15);
    --bh-warn-bd: rgba(217, 119, 6, 0.42);
    --bh-err-fg: #991B1B;
    --bh-err-bg: rgba(220, 38, 38, 0.14);
    --bh-err-bd: rgba(220, 38, 38, 0.42);
    --bh-lane-bg: rgba(15, 23, 42, 0.045);
    --bh-lane-border: rgba(15, 23, 42, 0.24);
    --bh-grid-line: rgba(15, 23, 42, 0.10);
    --bh-axis-line: rgba(15, 23, 42, 0.06);
    --bh-tooltip-bg: rgba(255, 255, 255, 0.98);
    --bh-tooltip-shadow: 0 6px 18px rgba(15, 23, 42, 0.16);
    --bh-hover-bg: rgba(15, 23, 42, 0.05);
    --bh-swatch-border: rgba(15, 23, 42, 0.25);
    --bh-row-border: rgba(15, 23, 42, 0.14);
    --bh-badge-bg: rgba(15, 23, 42, 0.05);
    --bh-badge-bd: rgba(15, 23, 42, 0.15);
    --bh-badge-fg: #475569;
    --bh-pill-bg: #FFFFFF;
    --bh-pill-bd: rgba(15, 23, 42, 0.24);
    --bh-pill-fg: #0F172A;
  }
  :host(.light-theme) .tb-btn.active,
  :host(.light-theme) .pill-btn.accent,
  ha-card.light-theme .tb-btn.active,
  ha-card.light-theme .pill-btn.accent,
  .backdrop.light-theme .m-tab.active,
  .backdrop.light-theme .btn.accent {
    background: #008A34;
    border-color: #007A2E;
    color: #FFFFFF !important;
  }
  :host(.light-theme) .pill-btn.info,
  :host(.light-theme) .pill-btn.active,
  ha-card.light-theme .pill-btn.info,
  ha-card.light-theme .pill-btn.active,
  .backdrop.light-theme .btn.info,
  .backdrop.light-theme .m-subtab.active {
    background: #1D4ED8;
    border-color: #1E40AF;
    color: #FFFFFF !important;
  }
  :host(.light-theme) input.tb-date,
  :host(.light-theme) select.tb-select,
  :host(.light-theme) button.tb-select,
  :host(.light-theme) input.tb-input,
  ha-card.light-theme input.tb-date,
  ha-card.light-theme select.tb-select,
  ha-card.light-theme button.tb-select,
  ha-card.light-theme input.tb-input,
  .backdrop.light-theme select,
  .backdrop.light-theme input {
    color-scheme: light;
  }
  :host(.light-theme) ha-card,
  ha-card.light-theme {
    background: var(--bh-surface-1);
    border-color: var(--bh-border);
    color: var(--bh-text);
  }
  :host(.light-theme) .hdr,
  :host(.light-theme) .toolbar,
  :host(.light-theme) .hint-bar,
  ha-card.light-theme .hdr,
  ha-card.light-theme .toolbar,
  ha-card.light-theme .hint-bar {
    background: var(--bh-surface-2);
    border-color: var(--bh-border);
    color: var(--bh-text-muted);
  }
  :host(.light-theme) .hdr-title,
  ha-card.light-theme .hdr-title {
    color: var(--bh-text);
  }
  :host(.light-theme) .btn-group,
  ha-card.light-theme .btn-group {
    background: var(--bh-surface-0);
    border-color: var(--bh-border);
  }
  :host(.light-theme) .tb-btn,
  ha-card.light-theme .tb-btn {
    color: var(--bh-text-muted);
    border-right-color: var(--bh-border);
  }
  :host(.light-theme) button.tb-select,
  ha-card.light-theme button.tb-select {
    background: var(--bh-surface-1);
    border-color: var(--bh-border-strong);
    color: var(--bh-text);
  }
  :host(.light-theme) input.tb-date,
  :host(.light-theme) input.tb-input,
  ha-card.light-theme input.tb-date,
  ha-card.light-theme input.tb-input {
    background: var(--bh-surface-1);
    border-color: var(--bh-border-strong);
    color: var(--bh-text);
  }
  :host(.light-theme) .leg-item,
  ha-card.light-theme .leg-item {
    background: var(--bh-lane-bg);
    border-color: var(--bh-border);
    color: var(--bh-text);
  }
  :host(.light-theme) .tooltip,
  ha-card.light-theme .tooltip {
    background: var(--bh-tooltip-bg);
    border-color: var(--bh-border-strong);
    color: var(--bh-text);
    box-shadow: var(--bh-tooltip-shadow);
  }
  :host(.light-theme) .tt-time,
  ha-card.light-theme .tt-time {
    color: var(--bh-text);
    border-bottom-color: var(--bh-border);
  }
  ha-card {
    display: block;
    width: 100%;
    box-sizing: border-box;
    background: var(--ha-card-background, var(--card-background-color, #15181D));
    border: 1px solid var(--ha-card-border-color, rgba(255, 255, 255, 0.08));
    border-radius: 4px;
    box-shadow: none;
    overflow: hidden;
  }
  .hdr {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 12px 16px 10px;
    border-bottom: 1px solid var(--divider-color, rgba(255, 255, 255, 0.06));
    background: var(--secondary-background-color, #12151A);
  }
  .hdr-title {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    font-size: var(--bh-fs-md);
    font-weight: 600;
    letter-spacing: 0.015em;
    color: var(--primary-text-color, #E2E8F0);
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    font-size: var(--bh-fs-xs);
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    border-radius: 3px;
    background: var(--bh-badge-bg, rgba(255, 255, 255, 0.06));
    color: var(--bh-badge-fg, #9AA3B0);
    border: 1px solid var(--bh-badge-bd, rgba(255, 255, 255, 0.09));
    white-space: nowrap;
    max-width: 100%;
  }
  .badge.live {
    background: var(--bh-accent-bg, rgba(0, 174, 66, 0.14));
    color: var(--bh-accent-fg, #2EE56D);
    border-color: var(--bh-accent-bd, rgba(0, 174, 66, 0.42));
  }
  .badge.warn {
    background: var(--bh-warn-bg, rgba(229, 160, 13, 0.14));
    color: var(--bh-warn-fg, #FBBF24);
    border-color: var(--bh-warn-bd, rgba(229, 160, 13, 0.38));
  }
  .badge.err {
    background: var(--bh-err-bg, rgba(224, 82, 82, 0.14));
    color: var(--bh-err-fg, #F87171);
    border-color: var(--bh-err-bd, rgba(224, 82, 82, 0.42));
  }
  .badge.info {
    background: var(--bh-info-bg, rgba(59, 130, 246, 0.14));
    color: var(--bh-info-fg, #93C5FD);
    border-color: var(--bh-info-bd, rgba(59, 130, 246, 0.38));
  }
  .dot-pulse {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #00E055;
    box-shadow: 0 0 6px #00E055;
    animation: bpulse 1.8s infinite ease-in-out;
  }
  @keyframes bpulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 9px 16px;
    background: var(--secondary-background-color, #14171C);
    border-bottom: 1px solid var(--divider-color, rgba(255, 255, 255, 0.05));
  }
  .tb-group-wrap {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
  }
  .btn-group {
    display: inline-flex;
    border: 1px solid var(--ha-card-border-color, rgba(255, 255, 255, 0.11));
    border-radius: 3px;
    overflow: hidden;
    background: var(--primary-background-color, #0E1013);
  }
  .tb-btn {
    appearance: none;
    background: transparent;
    border: none;
    border-right: 1px solid var(--ha-card-border-color, rgba(255, 255, 255, 0.07));
    color: var(--secondary-text-color, #9AA3B0);
    font-size: var(--bh-fs-sm);
    font-weight: 600;
    letter-spacing: 0.02em;
    padding: 5px 10px;
    cursor: pointer;
    font-family: inherit;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .tb-btn:last-child { border-right: none; }
  @media (hover: hover) { .tb-btn:hover { background: var(--bh-hover-bg, rgba(255, 255, 255, 0.06)); color: var(--primary-text-color, #EEF2F6); } }
  .tb-btn.active { background: rgba(0, 174, 66, 0.18); color: var(--bh-accent-fg, #36E875); }
  .pill-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 28px;
    line-height: 1;
    appearance: none;
    background: var(--bh-pill-bg, #1B1F26);
    border: 1px solid var(--bh-pill-bd, rgba(255, 255, 255, 0.14));
    border-radius: 3px;
    color: var(--bh-pill-fg, #BFC7D1);
    font-size: var(--bh-fs-sm);
    font-weight: 600;
    padding: 0 10px;
    cursor: pointer;
    font-family: inherit;
    white-space: nowrap;
    text-decoration: none;
    box-sizing: border-box;
  }
  @media (hover: hover) { .pill-btn:hover { border-color: var(--primary-text-color, rgba(255, 255, 255, 0.28)); color: var(--primary-text-color, #FFF); } }
  .pill-btn.active, .pill-btn.info { background: var(--bh-info-bg); border-color: var(--bh-info-bd); color: var(--bh-info-fg); }
  .pill-btn.accent { background: var(--bh-accent-bg); border-color: var(--bh-accent-bd); color: var(--bh-accent-fg); }
  .pill-btn.danger { background: var(--bh-err-bg); border-color: var(--bh-err-bd); color: var(--bh-err-fg); }
  input.tb-date, select.tb-select, button.tb-select, input.tb-input {
    background: var(--primary-background-color, #0E1013);
    color: var(--primary-text-color, #E2E7EE);
    border: 1px solid var(--ha-card-border-color, rgba(255, 255, 255, 0.13));
    border-radius: 3px;
    font-size: var(--bh-fs-sm);
    font-family: inherit;
    font-variant-numeric: tabular-nums;
    padding: 4.5px 9px;
    box-sizing: border-box;
  }
  select.tb-select, button.tb-select { min-width: 0; max-width: 360px; cursor: pointer; display: inline-flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 28px; text-align: left; }
  input.tb-date:focus, select.tb-select:focus, button.tb-select:focus, input.tb-input:focus { outline: none; border-color: #00AE42; }
  .spacer { flex: 1 1 auto; }
  .live-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 9px 16px;
    background: linear-gradient(90deg, rgba(0, 174, 66, 0.13), rgba(0, 174, 66, 0.03));
    border-bottom: 1px solid rgba(0, 174, 66, 0.25);
    font-size: var(--bh-fs-sm);
  }
  .live-banner.paused {
    background: linear-gradient(90deg, rgba(229, 160, 13, 0.16), rgba(229, 160, 13, 0.03));
    border-bottom-color: rgba(229, 160, 13, 0.35);
  }
  .live-banner.idle-strip {
    background: rgba(255, 255, 255, 0.015);
    border-bottom: 1px solid var(--divider-color, rgba(255, 255, 255, 0.05));
    padding: 7px 16px;
    color: var(--secondary-text-color, #8B939F);
    font-size: var(--bh-fs-sm);
  }
  .prog-wrap { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
  .live-actions { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
  @media (max-width: 680px) {
    .live-banner { padding: 7px 10px; gap: 6px; }
    .prog-wrap { width: 100%; gap: 6px; }
    .prog-track { min-width: 64px; flex: 1 1 80px; }
    .live-actions { width: 100%; display: flex; gap: 6px; }
    .live-actions .pill-btn { flex: 1 1 0; min-height: 28px; padding: 3px 8px !important; font-size: 11px !important; }
  }
  .prog-track { flex: 1; height: 6px; background: rgba(255, 255, 255, 0.10); border-radius: 2px; overflow: hidden; min-width: 90px; }
  .prog-fill { height: 100%; background: #00C84D; }
  .pane { padding: 12px 16px 14px; border-bottom: 1px solid var(--divider-color, rgba(255, 255, 255, 0.05)); position: relative; }
  .pane:last-child { border-bottom: none; }
  .pane-hdr { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
  .pane-title { font-size: var(--bh-fs-sm); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--secondary-text-color, #9AA3B0); }
  .legend-row { display: flex; flex-wrap: wrap; gap: 6px; }
  .leg-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border-radius: 3px;
    background: rgba(255, 255, 255, 0.035);
    border: 1px solid var(--ha-card-border-color, rgba(255, 255, 255, 0.07));
    font-size: var(--bh-fs-sm);
    color: var(--primary-text-color, #D8DFE8);
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
  }
  .leg-item.off { opacity: 0.38; }
  .leg-swatch { width: 8px; height: 8px; border-radius: 2px; display: inline-block; flex-shrink: 0; }
  .leg-val { color: var(--secondary-text-color, #8B939F); font-size: var(--bh-fs-xs); }
  .svg-stage { position: relative; width: 100%; user-select: none; }
  svg.chart-svg { display: block; width: 100%; height: 100%; overflow: hidden; cursor: crosshair; touch-action: pan-y; }
  .scrub-bar {
    display: none;
    position: absolute;
    top: 4px;
    left: 6px;
    right: 6px;
    z-index: 25;
    pointer-events: none;
    background: var(--bh-tooltip-bg, rgba(14, 16, 19, 0.96));
    border: 1px solid var(--bh-border-strong, rgba(255, 255, 255, 0.22));
    border-radius: 4px;
    padding: 5px 8px;
    font-size: var(--bh-fs-xs);
    line-height: 1.3;
    color: var(--bh-text, #EEF2F6);
    box-shadow: var(--bh-tooltip-shadow, 0 4px 12px rgba(0, 0, 0, 0.45));
    font-variant-numeric: tabular-nums;
  }
  .scrub-bar.visible { display: block; }
  .scrub-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-weight: 700; margin-bottom: 3px; white-space: normal; overflow-wrap: break-word; }
  .scrub-vals { display: flex; flex-wrap: wrap; gap: 3px 10px; align-items: center; }
  .scrub-kv { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
  svg.chart-svg .pbar-hit { cursor: pointer; }
  @media (hover: hover) { svg.chart-svg .pbar-hit:hover rect.pbar-fill { filter: brightness(1.22); } }
  .tooltip {
    position: absolute;
    z-index: 20;
    pointer-events: none;
    background: var(--bh-tooltip-bg, rgba(14, 16, 19, 0.96));
    border: 1px solid var(--bh-lane-border, rgba(255, 255, 255, 0.18));
    border-radius: 4px;
    padding: 8px 10px;
    font-size: var(--bh-fs-sm);
    line-height: 1.45;
    color: var(--primary-text-color, #EEF2F6);
    min-width: 200px;
    max-width: 310px;
    box-shadow: var(--bh-tooltip-shadow, 0 6px 18px rgba(0, 0, 0, 0.55));
    display: none;
  }
  .tt-time {
    font-weight: 600;
    color: var(--primary-text-color, #D8DFE8);
    border-bottom: 1px solid var(--ha-card-border-color, rgba(255, 255, 255, 0.08));
    padding-bottom: 4px;
    margin-bottom: 5px;
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }
  .tt-print {
    background: rgba(0, 174, 66, 0.14);
    border-left: 2px solid #00AE42;
    padding: 4px 7px;
    margin: 5px 0;
    border-radius: 2px;
    font-size: var(--bh-fs-xs);
  }
  .tt-print.failed { background: rgba(224, 82, 82, 0.15); border-left-color: #E05252; }
  .tt-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .hint-bar {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 8px 16px 10px;
    font-size: var(--bh-fs-xs);
    color: var(--bh-text-subtle);
    background: var(--secondary-background-color, #12151A);
  }

  @media (max-width: 680px) {
    .hdr { padding: 8px 10px; gap: 6px; }
    .hdr-title { font-size: 13px; gap: 6px; }
    .toolbar { padding: 6px 10px; gap: 5px; }
    .btn-group { flex-wrap: nowrap; overflow-x: auto; max-width: 100%; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
    .btn-group::-webkit-scrollbar { display: none; }
    .tb-btn { padding: 4px 8px; font-size: var(--bh-fs-xs); min-height: 28px; }
    .pill-btn { height: 28px; min-height: 28px; padding: 0 8px; font-size: var(--bh-fs-xs); }
    .badge { padding: 1px 5px; font-size: 10px; }
    .pane { padding: 8px 6px 10px; }
    .pane-hdr { gap: 4px; margin-bottom: 5px; padding: 0 4px; }
    .pane-title { font-size: var(--bh-fs-xs); }
    .legend-row { gap: 4px; }
    .leg-item { padding: 2px 6px; font-size: var(--bh-fs-xs); gap: 4px; line-height: 1.2; }
    .hint-bar { padding: 6px 10px; }
    .tooltip { min-width: 165px; max-width: min(290px, calc(100vw - 24px)); }
    .live-banner { padding: 7px 10px; gap: 6px; }
    .prog-wrap { min-width: 140px; flex: 1 1 100%; }
  }
  @media (max-width: 680px), (pointer: coarse) {
    .hint-desktop { display: none !important; }
  }
  @media (pointer: coarse), (hover: none) {
    :host, *, *::before, *::after {
      user-select: none !important;
      -webkit-user-select: none !important;
      -webkit-touch-callout: none !important;
      -webkit-tap-highlight-color: transparent !important;
    }
    input, textarea, pre, code {
      user-select: text !important;
      -webkit-user-select: text !important;
    }
    .tb-btn, .pill-btn, .m-tab, .m-subtab, .icon-btn {
      min-height: 28px !important;
      padding-top: 3px !important;
      padding-bottom: 3px !important;
    }
    select.tb-select, button.tb-select, input.tb-input, input.tb-date, .btn {
      min-height: 30px !important;
      padding-top: 4px !important;
      padding-bottom: 4px !important;
    }
    .tog {
      min-height: 24px !important;
      padding-top: 2px !important;
      padding-bottom: 2px !important;
    }
    .ctrl-btn {
      min-height: 34px !important;
      padding-top: 5px !important;
      padding-bottom: 5px !important;
    }
    .leg-item { min-height: 22px; padding: 2px 6px; }
    .row-tag-btn, .btn-3mf, .btn-3mf-add, .tag-tog { min-height: 26px; padding: 2px 6px; }
    .m-close {
      min-width: 36px !important;
      min-height: 36px !important;
    }
  }
  @keyframes bh-shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }
  .bh-skel {
    border-radius: 3px;
    background: linear-gradient(90deg, var(--bh-surface-1, rgba(255,255,255,0.04)) 25%, var(--bh-surface-2, rgba(255,255,255,0.09)) 50%, var(--bh-surface-1, rgba(255,255,255,0.04)) 75%);
    background-size: 200% 100%;
    animation: bh-shimmer 1.4s ease-in-out infinite;
  }
`;


let _sharedSheet = null;
const _extraSheets = new Map();

export function getSharedSheet() {
  if (_sharedSheet) return _sharedSheet;
  if (typeof CSSStyleSheet !== "undefined" && typeof CSSStyleSheet.prototype.replaceSync === "function") {
    _sharedSheet = new CSSStyleSheet();
    _sharedSheet.replaceSync(_SHARED_CSS_WITH_PF);
  }
  return _sharedSheet;
}

export function applySharedStyles(shadowRoot, extraCss = "") {
  if (!shadowRoot) return;
  const shared = getSharedSheet();
  if (shared && "adoptedStyleSheets" in shadowRoot) {
    if (extraCss) {
      let extra = _extraSheets.get(extraCss);
      if (!extra) {
        extra = new CSSStyleSheet();
        extra.replaceSync(extraCss);
        _extraSheets.set(extraCss, extra);
      }
      shadowRoot.adoptedStyleSheets = [shared, extra];
    } else {
      shadowRoot.adoptedStyleSheets = [shared];
    }
    return;
  }
  if (!shadowRoot.querySelector("style[data-bh-shared]")) {
    const st = document.createElement("style");
    st.setAttribute("data-bh-shared", "1");
    st.textContent = _SHARED_CSS_WITH_PF + (extraCss ? "\n" + extraCss : "");
    shadowRoot.prepend(st);
  }
}

const _PF_CSS = `
.bh-pf-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 4px;
  border: 1px solid var(--bh-border-strong, rgba(255,255,255,0.14));
  background: var(--bh-surface-0, #0E1013);
  flex-shrink: 0;
}
.bh-pf-pill {
  border: none;
  background: transparent;
  color: var(--bh-text-muted, #9AA3B0);
  font-size: 11px;
  font-weight: 700;
  padding: 3px 10px;
  border-radius: 3px;
  cursor: pointer;
  line-height: 1.25;
  font-family: inherit;
  transition: background 120ms ease, color 120ms ease;
}
.bh-pf-pill:hover { color: var(--bh-text, #EEF2F6); }
.bh-pf-pill.is-active {
  background: var(--bh-accent-bg, rgba(0,200,77,0.16));
  color: var(--bh-accent-fg, #36E875);
}
.bh-pf-pill.is-active[data-printer-filter="ender_s1_plus"] {
  background: var(--bh-info-bg, rgba(56,189,248,0.16));
  color: var(--bh-info-fg, #60A5FA);
}
.bh-printer-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.03em;
  vertical-align: middle;
  border: 1px solid var(--bh-accent-bd, rgba(0,200,77,0.45));
  background: var(--bh-accent-bg, rgba(0,200,77,0.14));
  color: var(--bh-accent-fg, #36E875);
  margin-right: 5px;
}
.bh-printer-tag.is-ender {
  border-color: var(--bh-info-bd, rgba(56,189,248,0.48));
  background: var(--bh-info-bg, rgba(56,189,248,0.14));
  color: var(--bh-info-fg, #60A5FA);
}
`;

const _SHARED_CSS_WITH_PF = SHARED_CSS + "\n" + _PF_CSS;
export { _SHARED_CSS_WITH_PF as SHARED_CSS };
