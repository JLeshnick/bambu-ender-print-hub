"""Shared Spoolman filament name and cost helpers for X2D and Ender loggers."""

DEFAULT_CPG = 0.018


def format_filament_name(fil: dict | None) -> str:
    """Format a concise Spoolman filament name consistently across both printers."""
    if not isinstance(fil, dict):
        return ""
    vendor = str((fil.get("vendor") or {}).get("name") or "").strip()
    material = str(fil.get("material") or "").strip()
    fname = str(fil.get("name") or "").strip()
    if not fname:
        return " ".join(x for x in (vendor, material) if x)
    fl = fname.lower()
    if vendor and fl.startswith(vendor.lower()):
        if material and material.lower() not in fl:
            return f"{fname} ({material})"
        return fname
    if material and (fl.startswith(material.lower() + " ") or fl == material.lower()):
        return f"{vendor} {fname}".strip() if vendor else fname
    prefix = " ".join(x for x in (vendor, material) if x)
    return f"{prefix} - {fname}" if prefix else fname


def spool_cost_per_gram(spool: dict | None) -> float:
    """Return USD per gram for a Spoolman spool, falling back to DEFAULT_CPG ($18/kg)."""
    if not isinstance(spool, dict):
        return DEFAULT_CPG
    fil = spool.get("filament") or {}
    price = spool.get("price") if spool.get("price") not in (None, "", 0, 0.0) else fil.get("price")
    wt = spool.get("initial_weight") or spool.get("initial_g") or fil.get("weight") or 1000.0
    try:
        p = float(price)
        w = float(wt)
        if p > 0 and w > 0:
            return p / w
    except (TypeError, ValueError):
        pass
    return DEFAULT_CPG


def estimate_spool_cost(spool: dict | None, grams: float) -> float:
    """Estimate USD filament cost for a given weight using the shared pricing rule."""
    try:
        g = float(grams or 0.0)
    except (TypeError, ValueError):
        return 0.0
    if g <= 0:
        return 0.0
    return round(g * spool_cost_per_gram(spool), 2)
