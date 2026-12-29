#!/usr/bin/env python3
"""Check whether loaded AMS/external trays match SpoolmanSync and send urgent Discord alert."""
import hashlib, json, math, pathlib, sys

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
import log_print as ltn
import notify_discord

CONFIG_DIR = pathlib.Path("/config") if pathlib.Path("/config/configuration.yaml").exists() else SCRIPT_DIR
STATE_FILE = CONFIG_DIR / ".filament_mismatch_alert_state.json"


def _norm_hex(raw):
    if not raw:
        return ""
    s = str(raw).strip().lstrip("#").upper()
    if len(s) == 8:
        s = s[:6]
    if len(s) == 6 and all(c in "0123456789ABCDEF" for c in s):
        return s
    return ""


def _hex_dist(h1, h2):
    r1, g1, b1 = int(h1[0:2], 16), int(h1[2:4], 16), int(h1[4:6], 16)
    r2, g2, b2 = int(h2[0:2], 16), int(h2[2:4], 16), int(h2[4:6], 16)
    return math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2)


def main():
    force = "--force" in sys.argv
    raw_states = json.loads(ltn.ha_get("/api/states")[0].decode("utf-8"))
    states = {s["entity_id"]: s for s in raw_states}

    def find_state(domain, suffix, default=""):
        eid = f"{domain}.{ltn.PRINTER_PREFIX}_{suffix}"
        if eid in states:
            return states[eid]
        for k, v in states.items():
            if k.startswith(f"{domain}.") and k.endswith(f"_{suffix}"):
                return v
        return {"state": default, "attributes": {}}

    p_status = str(find_state("sensor", "print_status", "")["state"]).strip().lower()
    if p_status in ("", "unknown", "unavailable"):
        print(f"Printer status unavailable ({p_status!r}); skipping filament mismatch check (preserving alert state).")
        return
    gcode_file = str(find_state("sensor", "gcode_filename", "")["state"]).strip()
    print_type = str(find_state("sensor", "print_type", "")["state"]).strip().lower()
    task = str(find_state("sensor", "task_name", "Untitled Print")["state"]).strip()
    if p_status == "running" and (gcode_file.startswith("/usr/etc/print/") or print_type == "system"):
        print(f"System job ({task}); skipping filament mismatch check.")
        return

    all_spools = ltn.fetch_spoolman_spools()
    spools = [s for s in (all_spools or []) if not s.get("archived")]
    if not all_spools:
        print("Spoolman unreachable or empty; skipping mismatch check.")
        return

    # Always inspect all 4 AMS 1 trays + Right External Spool (ExternalSpool2) when present
    trays_to_check = []
    for tnum in range(1, 5):
        eid = f"sensor.{ltn.PRINTER_PREFIX}_ams_1_tray_{tnum}"
        if eid in states:
            trays_to_check.append((f"AMS Tray {tnum}", f"tray {tnum}", states[eid]))

    ext2_eid = f"sensor.{ltn.PRINTER_PREFIX}_externalspool2_external_spool"
    ext2 = states.get(ext2_eid)
    if ext2 is None:
        ext2 = next((v for k, v in states.items() if k.startswith("sensor.") and k.endswith("_externalspool2_external_spool")), None)
    if ext2 is not None and not (ext2.get("attributes") or {}).get("empty", False):
        trays_to_check.append(("Right External Spool", "external 2", ext2))

    stale_telemetry = False
    mismatches = []
    for label, sub, ha_obj in trays_to_check:
        attrs = ha_obj.get("attributes") or {}
        raw_state = str(ha_obj.get("state") or "").strip().lower()
        if raw_state in ("unknown", "unavailable", ""):
            stale_telemetry = True
            continue
        is_empty = bool(attrs.get("empty")) or raw_state == "empty"
        sp = ltn._find_spool_for_tray(spools, sub)

        if is_empty:
            if sp:
                fil = sp.get("filament") or {}
                s_name = ltn._format_filament_name(fil)
                mismatches.append(
                    f"• **{label}**: Printer reports **Empty**, but SpoolmanSync still has **{s_name}** (Spool #{sp.get('id')}) assigned!"
                )
            continue

        p_type = str(attrs.get("type") or ha_obj.get("state") or "").strip()
        p_hex = _norm_hex(attrs.get("color"))
        p_name = str(attrs.get("name") or p_type or "Unknown").strip()

        if not sp:
            mismatches.append(
                f"• **{label}**: Printer has `{p_name}` (`{p_type}`), but **no Spoolman spool** is mapped here!"
            )
            continue

        fil = sp.get("filament") or {}
        s_mat = str(fil.get("material") or "").strip()
        s_name = ltn._format_filament_name(fil)
        s_hex = _norm_hex(fil.get("color_hex"))
        is_multi = bool(fil.get("multi_color_hexes"))

        reasons = []
        p_low, s_low = p_type.lower(), s_mat.lower()
        if p_low and s_low and p_low != s_low and s_low not in p_low and p_low not in s_low:
            reasons.append(f"material `{p_type}` vs Spoolman `{s_mat}`")
        if p_hex and s_hex and not is_multi and _hex_dist(p_hex, s_hex) > 120:
            reasons.append(f"color `#{p_hex}` vs Spoolman `#{s_hex}`")

        if reasons:
            mismatches.append(
                f"• **{label}**: Printer has `{p_name}` (`{p_type}`), SpoolmanSync is mapped to **{s_name}** (Spool #{sp.get('id')}) — {', '.join(reasons)}."
            )

    sig = hashlib.sha256("\n".join(sorted(mismatches)).encode("utf-8")).hexdigest() if mismatches else ""
    prev_sig = ""
    if STATE_FILE.exists():
        try:
            prev_sig = json.loads(STATE_FILE.read_text(encoding="utf-8")).get("sig", "")
        except Exception:
            prev_sig = ""

    if not mismatches:
        if prev_sig and not stale_telemetry:
            STATE_FILE.unlink(missing_ok=True)
        msg_tail = " (some tray telemetry unavailable; alert state preserved)" if stale_telemetry else ""
        print(f"No filament/tray mismatch detected.{msg_tail}")
        return

    if sig == prev_sig and not force:
        print("Filament mismatch unchanged; skipping duplicate urgent alert.")
        return

    ctx = f"while printing **{task}**" if p_status == "running" else "in AMS / External feed"
    msg = (
        f"Immediate filament discrepancy detected {ctx}:\n\n"
        + "\n".join(mismatches)
        + "\n\nUpdate SpoolmanSync / AMS mapping immediately so filament tracking stays accurate."
    )
    ok, info = notify_discord.send_urgent_alert(
        "URGENT: AMS ↔ SpoolmanSync Filament Discrepancy",
        msg,
        level="error",
    )
    if ok:
        STATE_FILE.write_text(json.dumps({"sig": sig, "mismatches": mismatches}), encoding="utf-8")
    print(f"Mismatch alert sent: ok={ok} ({info})")


if __name__ == "__main__":
    main()
