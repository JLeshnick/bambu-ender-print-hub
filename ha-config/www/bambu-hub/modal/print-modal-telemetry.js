import {
  computeTelemetryBounds,
  escHtml,
  fmtAxisTick,
  fmtClock,
  hexToRgba,
  isLightTheme,
  isVeryDark,
} from "../core/util.js";

/**
 * Pure telemetry curve renderer for the Print Detail modal.
 * Returns { hasAnyPts, html, W, H, padL, padR, padT, padB, plotW, plotH, spanMs, leftBounds, rightBounds, groupList, isAms, xOf, yOf }.
 */
export function buildModalTelemetryView({ hass, p, pc, isEnderPrint, telCache, telGroup, telHidden, stage }) {
  const { winStart, winEnd, defs, seriesData } = telCache;
  const groupList = defs[telGroup] || defs.thermals;
  const isAms = telGroup === "ams";
  const isFans = telGroup === "fans";
  const fixedMin = isFans ? 0 : (telGroup === "thermals" && !isEnderPrint ? 50 : undefined);
  const fixedMax = isFans ? 100 : undefined;

  const W = Math.max(300, Math.round((stage.clientWidth || 720) - 24));
  const H = Math.max(240, Math.round((stage.clientHeight || 420) - 105));
  const padL = 44, padR = isAms ? 42 : 14, padT = 18, padB = 24;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const spanMs = Math.max(60000, winEnd - winStart);
  const xOf = (ts) => padL + ((ts - winStart) / spanMs) * plotW;

  const leftBounds = isAms
    ? computeTelemetryBounds(groupList.filter((s) => s.axis !== "right"), seriesData, telHidden, winStart, winEnd, 0, isEnderPrint ? 100 : 50)
    : computeTelemetryBounds(groupList, seriesData, telHidden, winStart, winEnd, fixedMin, fixedMax);
  const rightBounds = isAms
    ? computeTelemetryBounds(groupList.filter((s) => s.axis === "right"), seriesData, telHidden, winStart, winEnd, isEnderPrint ? 0 : 60, isEnderPrint ? 100 : 130)
    : null;

  const yOf = (val, b) => {
    const [mn, mx] = b;
    return padT + plotH - Math.max(0, Math.min(1, (val - mn) / Math.max(1e-6, mx - mn))) * plotH;
  };

  const printEndMs = p.isLive ? Math.min(Date.now(), p.end_ms || Date.now()) : p.end_ms;
  const px1 = Math.max(padL, Math.min(padL + plotW, xOf(p.start_ms)));
  const px2 = Math.max(px1 + 2, Math.min(padL + plotW, xOf(printEndMs)));
  const bandCol = isVeryDark(pc.cols[0]) ? "#38BDF8" : pc.cols[0];

  const light = isLightTheme(hass);
  const svgGrid = light ? "rgba(15,23,42,0.10)" : "rgba(255,255,255,0.06)";
  const svgAxis = light ? "rgba(15,23,42,0.06)" : "rgba(255,255,255,0.04)";
  const svgTxt = light ? "#475569" : "#8B939F";
  const svgHdrTxt = light ? "#334155" : "#9AA3B0";
  const svgXh = light ? "rgba(15,23,42,0.45)" : "rgba(255,255,255,0.5)";
  const svgDotBg = light ? "#FFFFFF" : "#080A0D";
  const svgRightTxt = light ? "#B45309" : "#D4A74A";

  const svgParts = [];
  svgParts.push(`<defs><clipPath id="m-tel-clip"><rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}"/></clipPath></defs>`);
  svgParts.push(`<rect x="${px1.toFixed(1)}" y="${padT}" width="${(px2 - px1).toFixed(1)}" height="${plotH}" fill="${hexToRgba(bandCol, 0.08)}"/>`);
  svgParts.push(`<rect x="${px1.toFixed(1)}" y="${padT - 3}" width="${(px2 - px1).toFixed(1)}" height="3" fill="${bandCol}" fill-opacity="0.85"/>`);
  svgParts.push(`<text x="${px1.toFixed(1)}" y="11" fill="${svgHdrTxt}" font-size="9.5" font-weight="700" text-anchor="start">START</text>`);
  svgParts.push(`<text x="${px2.toFixed(1)}" y="11" fill="${svgHdrTxt}" font-size="9.5" font-weight="700" text-anchor="end">${p.isLive ? "NOW" : "END"}</text>`);

  for (let i = 0; i <= 4; i++) {
    const y = padT + (plotH * i) / 4;
    svgParts.push(`<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="${svgGrid}" stroke-width="1"/>`);
    const lv = leftBounds[1] - ((leftBounds[1] - leftBounds[0]) * i) / 4;
    const unit = isAms ? "%" : (groupList[0]?.unit || "");
    svgParts.push(`<text x="${padL - 5}" y="${(y + 3.5).toFixed(1)}" fill="${svgTxt}" font-size="10" text-anchor="end">${Math.round(lv)}${escHtml(unit)}</text>`);
    if (isAms && rightBounds) {
      const rv = rightBounds[1] - ((rightBounds[1] - rightBounds[0]) * i) / 4;
      const rUnit = groupList.find((s) => s.axis === "right")?.unit || "°";
      svgParts.push(`<text x="${padL + plotW + 5}" y="${(y + 3.5).toFixed(1)}" fill="${svgRightTxt}" font-size="10" text-anchor="start">${Math.round(rv)}${escHtml(rUnit)}</text>`);
    }
  }

  for (let i = 0; i <= 4; i++) {
    const ts = winStart + (spanMs * i) / 4;
    const x = padL + (plotW * i) / 4;
    svgParts.push(`<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" stroke="${svgAxis}" stroke-width="1"/>`);
    const anchor = i === 0 ? "start" : (i === 4 ? "end" : "middle");
    svgParts.push(`<text x="${x.toFixed(1)}" y="${padT + plotH + 15}" fill="${svgTxt}" font-size="10" text-anchor="${anchor}">${escHtml(fmtAxisTick(ts, spanMs))}</text>`);
  }

  svgParts.push(`<g clip-path="url(#m-tel-clip)">`);
  for (const s of groupList) {
    if (telHidden.has(s.id)) continue;
    const b = isAms && s.axis === "right" ? rightBounds : leftBounds;
    const pts = seriesData[s.id] || [];
    if (pts.length >= 2) {
      if (pts[0].min !== undefined && pts[0].max !== undefined) {
        const top = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(pt.ts).toFixed(1)},${yOf(pt.max, b).toFixed(1)}`).join("");
        const bot = [...pts].reverse().map((pt) => `L${xOf(pt.ts).toFixed(1)},${yOf(pt.min, b).toFixed(1)}`).join("");
        svgParts.push(`<path d="${top}${bot}Z" fill="${hexToRgba(s.color, 0.14)}" stroke="none"/>`);
      }
      const d = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(pt.ts).toFixed(1)},${yOf(pt.v, b).toFixed(1)}`).join("");
      svgParts.push(`<path d="${d}" fill="none" stroke="${s.color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>`);
    }
  }
  svgParts.push(`</g>`);
  // Overlay mid-print structured events (AMS auto-refills & HMS errors) as vertical dashed markers.
  // Stagger labels vertically into non-overlapping lanes so closely-spaced events never collide.
  const evList = (Array.isArray(p?.events) ? p.events : [])
    .map((ev) => ({ ev, ts: ev && ev.at ? Date.parse(ev.at) : NaN }))
    .filter((item) => Number.isFinite(item.ts) && item.ts >= winStart && item.ts <= winEnd)
    .sort((a, b) => a.ts - b.ts);
  const laneRightX = [-Infinity, -Infinity, -Infinity, -Infinity];
  for (let idx = 0; idx < evList.length; idx++) {
    const { ev, ts: evTs } = evList[idx];
    const ex = xOf(evTs);
    const isRefill = ev.type === "ams_auto_refill";
    const mCol = isRefill ? "#F59E0B" : "#F87171";
    const mLbl = isRefill
      ? `REFILL ${String(ev.from_slot || "").replace(/^tray_/, "T")}→${String(ev.to_slot || "").replace(/^tray_/, "T")}`
      : (ev.hms ? `HMS ${ev.hms.slice(-4)}` : "HMS");
    svgParts.push(`<line x1="${ex.toFixed(1)}" y1="${padT}" x2="${ex.toFixed(1)}" y2="${padT + plotH}" stroke="${mCol}" stroke-width="1.3" stroke-dasharray="4 3" stroke-opacity="0.85"/>`);
    const anchor = ex > (padL + plotW * 0.78) ? "end" : "start";
    const estW = mLbl.length * 5.6 + 8;
    const tx = anchor === "end" ? ex - 4 : ex + 4;
    const boxL = anchor === "end" ? tx - estW : tx - 2;
    const boxR = boxL + estW;
    let lane = laneRightX.findIndex((rx) => boxL >= rx + 4);
    if (lane < 0) lane = idx % laneRightX.length;
    laneRightX[lane] = Math.max(laneRightX[lane], boxR);
    const ty = padT + 11 + lane * 13;
    svgParts.push(`<rect x="${boxL.toFixed(1)}" y="${(ty - 9).toFixed(1)}" width="${estW.toFixed(1)}" height="12" rx="2" fill="${svgDotBg}" fill-opacity="0.82"/>`);
    svgParts.push(`<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" fill="${mCol}" font-size="9.5" font-weight="700" text-anchor="${anchor}">${escHtml(mLbl)}</text>`);
  }
  svgParts.push(`<line id="m-xh" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="${svgXh}" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>`);
  groupList.forEach((s, idx) => {
    svgParts.push(`<circle id="m-dot-${idx}" r="3.5" fill="${s.color}" stroke="${svgDotBg}" stroke-width="1.4" visibility="hidden"/>`);
  });

  const legHtml = groupList.map((s) => {
    const pts = (seriesData[s.id] || []).filter((pt) => pt.ts >= p.start_ms && pt.ts <= printEndMs);
    let pkStr = "—";
    if (pts.length) {
      let mx = -Infinity, sum = 0;
      for (const pt of pts) {
        const hi = pt.max !== undefined ? pt.max : pt.v;
        if (hi > mx) mx = hi;
        sum += pt.v;
      }
      const avg = sum / pts.length;
      pkStr = `avg ${avg.toFixed(0)}${s.unit} · pk ${mx.toFixed(0)}${s.unit}`;
    }
    return `
      <span class="m-leg-item ${telHidden.has(s.id) ? "off" : ""}" data-eid="${escHtml(s.id)}">
        <span class="m-leg-sw" style="background:${s.color};"></span>
        <span>${escHtml(s.name)}</span>
        <span style="color:var(--secondary-text-color, #8B939F);">${pkStr}</span>
      </span>
    `;
  }).join("");

  const hasAnyPts = groupList.some((s) => (seriesData[s.id] || []).length >= 2);
  const html = `
    <div class="m-tel-wrap">
      <div class="m-tel-bar">
        <div class="m-subtabs">
          <button class="m-subtab ${telGroup === "thermals" ? "active" : ""}" data-tg="thermals">Thermals</button>
          <button class="m-subtab ${telGroup === "fans" ? "active" : ""}" data-tg="fans">Fans</button>
          <button class="m-subtab ${telGroup === "ams" ? "active" : ""}" data-tg="ams">${isEnderPrint ? "Host (MCU/RAM)" : "AMS Env"}</button>
        </div>
      </div>
      <div class="m-tel-leg">${legHtml}</div>
      <div class="m-tel-svgbox">
        ${hasAnyPts
          ? `<svg class="m-tel-svg" id="m-tel-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${svgParts.join("")}</svg>`
          : `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--secondary-text-color, #8B939F);font-size:var(--bh-fs-sm);">No telemetry points retained for this print window.</div>`
        }
        <div class="m-tel-tt" id="m-tel-tt"></div>
      </div>
    </div>
  `;
  return { hasAnyPts, html, W, H, padL, padR, padT, padB, plotW, plotH, spanMs, printEndMs, leftBounds, rightBounds, groupList, isAms, xOf, yOf, fmtClock };
}
