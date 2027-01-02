/* Shared modal lifecycle shell: Esc, backdrop drag guard, Back/navigation close, focus trap, inert background, cleanup. */

const FOCUSABLE_SEL = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function deepActiveElement(root = document) {
  let el = root?.activeElement || null;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) {
    el = el.shadowRoot.activeElement;
  }
  return el;
}

function isVisible(el) {
  if (!el || typeof el.getBoundingClientRect !== "function") return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function getFocusable(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SEL)).filter(isVisible);
}

const _SKIP_INERT_IDS = new Set([
  "bambu-hub-toast-host",
  "bambu-hub-tip",
  "bambu-pl-hover-tip",
]);
const _inertRefCount = new Map();

export function mountModalShell({
  key,
  hostEl,
  backdropEl = null,
  focusEl = null,
  onRequestClose,
  onEscape = null,
  onCleanup = null,
  pushHistory = true,
  trapFocus = true,
}) {
  let unmounted = false;
  const prevFocus = deepActiveElement(document);
  const scopeRoot = hostEl?.shadowRoot || hostEl;

  // Track history entry so Back closes the modal without navigating underneath (FEL-20).
  const prevState = window.history.state;
  let pushedEntry = false;
  if (pushHistory) {
    try {
      const nextState = {
        ...(prevState && typeof prevState === "object" ? prevState : {}),
        __bhModal: key,
      };
      window.history.pushState(nextState, "", window.location.href);
      pushedEntry = true;
    } catch (_) {}
  }

  // Mark sibling body children inert so background buttons cannot receive Tab/clicks (FEL-27).
  // Ref-counted so modal-to-modal handoffs (Live Camera <-> Live 3D) never flash background inert state.
  const inerted = [];
  if (trapFocus && document.body && hostEl) {
    for (const child of Array.from(document.body.children)) {
      if (child === hostEl) continue;
      if (_SKIP_INERT_IDS.has(child.id)) continue;
      if (child.getAttribute?.("role") === "listbox") continue;
      if (child.id === "bambu-print-modal-host" || child.classList?.contains("bh-cam-modal-overlay")) continue;
      const cur = _inertRefCount.get(child) || 0;
      if (cur === 0 && child.inert) continue;
      _inertRefCount.set(child, cur + 1);
      child.inert = true;
      inerted.push(child);
    }
  }

  const reqClose = (reason) => {
    if (unmounted) return;
    if (typeof onRequestClose === "function") onRequestClose(reason);
  };

  let bdPointerDown = false;
  const onBdDown = (ev) => {
    bdPointerDown = ev.target === backdropEl;
  };
  const onBdClick = (ev) => {
    if (bdPointerDown && ev.target === backdropEl) reqClose("backdrop");
    bdPointerDown = false;
  };
  if (backdropEl) {
    backdropEl.addEventListener("pointerdown", onBdDown);
    backdropEl.addEventListener("click", onBdClick);
  }

  const onKeyDown = (ev) => {
    if (unmounted) return;
    if (ev.key === "Escape") {
      if (ev.defaultPrevented) return;
      if (typeof onEscape === "function" && onEscape(ev)) return;
      reqClose("escape");
      return;
    }
    if (trapFocus && ev.key === "Tab") {
      const items = getFocusable(scopeRoot);
      if (!items.length) return;
      const cur = deepActiveElement(document);
      const idx = items.indexOf(cur);
      if (ev.shiftKey) {
        if (idx <= 0 || !scopeRoot.contains(cur)) {
          ev.preventDefault();
          items[items.length - 1].focus();
        }
      } else {
        if (idx < 0 || idx >= items.length - 1 || !scopeRoot.contains(cur)) {
          ev.preventDefault();
          items[0].focus();
        }
      }
    }
  };

  const onPopState = () => {
    if (unmounted) return;
    pushedEntry = false; // Browser already popped our synthetic entry.
    reqClose("popstate");
  };

  const onLocationChanged = () => {
    if (unmounted) return;
    pushedEntry = false;
    reqClose("navigation");
  };

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("popstate", onPopState);
  window.addEventListener("location-changed", onLocationChanged);

  // Move focus into the modal on open (close button preferred).
  try {
    const target = focusEl || getFocusable(scopeRoot)[0];
    target?.focus?.({ preventScroll: true });
  } catch (_) {}

  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("popstate", onPopState);
    window.removeEventListener("location-changed", onLocationChanged);
    if (backdropEl) {
      backdropEl.removeEventListener("pointerdown", onBdDown);
      backdropEl.removeEventListener("click", onBdClick);
    }
    for (const child of inerted) {
      const next = (_inertRefCount.get(child) || 1) - 1;
      if (next <= 0) {
        _inertRefCount.delete(child);
        try { child.inert = false; } catch (_) {}
      } else {
        _inertRefCount.set(child, next);
      }
    }
    inerted.length = 0;
    if (pushedEntry) {
      pushedEntry = false;
      try {
        if (window.history.state?.__bhModal === key) {
          window.history.replaceState(prevState, "", window.location.href);
        }
      } catch (_) {}
    }
    if (typeof onCleanup === "function") {
      try { onCleanup(); } catch (_) {}
    }
    try {
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === "function") {
        prevFocus.focus({ preventScroll: true });
      }
    } catch (_) {}
  };

  return { unmount };
}
