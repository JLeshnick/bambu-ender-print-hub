/**
 * Shared sleek tooltip: any element with data-tip="Title\nline\nline" shows the card-styled `.tooltip`
 * popover (same look as chart tooltips). Delegated on the shadow root so it survives innerHTML re-renders.
 */
export function installDataTips(card) {
  const root = card.shadowRoot;
  if (!root || root.__bhTips) return;
  root.__bhTips = true;
  const host = () => root.querySelector("ha-card") || root;
  const el = () => {
    let t = root.querySelector(".bh-tip");
    if (!t) {
      t = document.createElement("div");
      t.className = "bh-tip";
      t.style.cssText = "position:fixed;z-index:2147483000;pointer-events:none;display:none;box-sizing:border-box;min-width:0;max-width:min(280px,calc(100vw - 24px));padding:7px 10px;border-radius:4px;font:12px/1.45 var(--paper-font-body1_-_font-family,system-ui,sans-serif);background:var(--bh-tooltip-bg,rgba(14,16,19,0.96));color:var(--bh-text,var(--primary-text-color,#EEF2F6));border:1px solid var(--bh-lane-border,rgba(255,255,255,0.18));box-shadow:var(--bh-tooltip-shadow,0 6px 18px rgba(0,0,0,0.55));";
      host().appendChild(t);
    }
    return t;
  };
  let lastTarget = null;
  let lastRaw = "";
  let lastW = 0;
  let lastH = 0;
  const hide = () => {
    lastTarget = null;
    lastRaw = "";
    const t = root.querySelector(".bh-tip");
    if (t) t.style.display = "none";
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]));
  const place = (t, ev) => {
    const x = Math.max(6, Math.min(window.innerWidth - lastW - 6, ev.clientX + 12));
    const y = ev.clientY - lastH - 12 < 6 ? ev.clientY + 16 : ev.clientY - lastH - 12;
    t.style.left = x + "px"; t.style.top = y + "px";
  };
  const show = (target, ev) => {
    const raw = target.getAttribute("data-tip");
    if (!raw) return hide();
    const t = el();
    if (target !== lastTarget || raw !== lastRaw) {
      const [head, ...rest] = raw.split("\n");
      t.innerHTML = `<div style="font-weight:700;${rest.length ? "border-bottom:1px solid var(--bh-border,rgba(255,255,255,0.12));padding-bottom:3px;margin-bottom:3px;" : ""}">${esc(head)}</div>` +
        rest.map((l) => `<div style="color:var(--bh-text-muted,var(--secondary-text-color,#8B939F));">${esc(l)}</div>`).join("");
      t.style.display = "block";
      lastW = t.offsetWidth;
      lastH = t.offsetHeight;
      lastTarget = target;
      lastRaw = raw;
    } else {
      t.style.display = "block";
    }
    place(t, ev);
  };
  const find = (ev) => {
    const n = ev.target?.closest?.("[data-tip],[title]");
    if (!n) return null;
    if (!n.hasAttribute("data-tip") && n.hasAttribute("title") && card._tipTitles) {
      n.setAttribute("data-tip", n.getAttribute("title")); n.removeAttribute("title");
    }
    return n.hasAttribute("data-tip") ? n : null;
  };
  const move = (ev) => { const n = find(ev); n ? show(n, ev) : hide(); };
  root.addEventListener("mouseover", move);
  root.addEventListener("mousemove", move);
  root.addEventListener("mouseleave", hide);
  root.addEventListener("click", (ev) => { if (ev.pointerType === "touch" || window.matchMedia?.("(pointer: coarse)").matches) move(ev); });
  root.addEventListener("scroll", hide, true);
}
