#!/usr/bin/env python3
"""Capture per-print Home Assistant raw state timelines and detect AMS auto-refills.

Used by:
- `ha-config/log_print.py` (at print completion, to archive the print-window HA
  history permanently into `prints.ha_event_log` and populate `print_events` +
  split `print_spools` when AMS auto-refill switched trays mid-print).
- `scripts/backfill_ha_events.py` (to retroactively archive HA history & events
  for recent prints still inside HA Recorder's 120-day retention window).
"""
from __future__ import annotations

import datetime
import json
import re
import urllib.parse
from typing import Any, Callable


DISCRETE_SUFFIXES = (
    ("sensor", "print_status"),
    ("sensor", "current_stage"),
    ("sensor", "active_tray"),
    ("sensor", "active_nozzle"),
    ("sensor", "ams_1_tray_1"),
    ("sensor", "ams_1_tray_2"),
    ("sensor", "ams_1_tray_3"),
    ("sensor", "ams_1_tray_4"),
    ("sensor", "externalspool_external_spool"),
    ("sensor", "externalspool2_external_spool"),
    ("sensor", "task_name"),
    ("sensor", "print_weight"),
    ("sensor", "gcode_filename"),
    ("sensor", "skipped_objects"),
    ("binary_sensor", "hms_errors"),
    ("binary_sensor", "print_error"),
    ("binary_sensor", "door"),
    ("binary_sensor", "ams_1_active"),
    ("binary_sensor", "externalspool2_active"),
    ("binary_sensor", "left_extruder_filament"),
    ("binary_sensor", "right_extruder_filament"),
)

MILESTONE_SUFFIXES = (
    ("sensor", "print_progress"),
    ("sensor", "current_layer"),
    ("sensor", "total_layer_count"),
)

NUMERIC_SERIES_SUFFIXES = (
    ("sensor", "left_nozzle_temperature"),
    ("sensor", "right_nozzle_temperature"),
    ("sensor", "bed_temperature"),
    ("sensor", "chamber_temperature"),
    ("sensor", "ams_1_humidity"),
    ("sensor", "ams_1_temperature"),
    ("sensor", "part_fan_speed"),
    ("sensor", "left_aux_fan_speed"),
    ("sensor", "right_aux_fan_speed"),
    ("sensor", "exhaust_fan_speed"),
    ("sensor", "heatbreak_fan_speed"),
)

# Boilerplate HA attributes stripped from archived discrete events to keep payloads compact
_STRIP_ATTRS = {
    "friendly_name",
    "icon",
    "device_class",
    "state_class",
    "supported_features",
    "editable",
    "entity_picture",
    "attribution",
    "options",
}

# HMS codes indicating AMS filament runout / auto-refill switchover
HMS_AUTO_REFILL_CODES = {
    "0700_2100_0003_0002",
    "0700_2000_0003_0002",
    "0701_2100_0003_0002",
    "0702_2100_0003_0002",
    "0703_2100_0003_0002",
}
HMS_RUNOUT_PURGE_CODES = {
    "0700_2100_0003_0001",
    "0700_2000_0003_0001",
    "0701_2100_0003_0001",
    "0702_2100_0003_0001",
    "0703_2100_0003_0001",
}


def tracked_entity_ids(prefix: str) -> list[str]:
    """Return all HA entity IDs archived for an X2D print."""
    eids: list[str] = []
    for group in (DISCRETE_SUFFIXES, MILESTONE_SUFFIXES, NUMERIC_SERIES_SUFFIXES):
        for domain, suf in group:
            eids.append(f"{domain}.{prefix}_{suf}")
    return eids


def _short_entity_key(entity_id: str, prefix: str) -> str:
    s = str(entity_id or "")
    dom = ""
    if "." in s:
        dom, rest = s.split(".", 1)
    else:
        rest = s
    if prefix and rest.startswith(f"{prefix}_"):
        rest = rest[len(prefix) + 1 :]
    if dom == "binary_sensor":
        return f"bin:{rest}"
    return rest


def _parse_iso_ms(raw: str | None) -> int | None:
    if not raw:
        return None
    s = str(raw).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return int(round(dt.timestamp() * 1000))
    except ValueError:
        return None


def _filter_attrs(short_key: str, attrs: dict | None) -> dict:
    if not isinstance(attrs, dict):
        return {}
    out: dict[str, Any] = {}
    for k, v in attrs.items():
        if k in _STRIP_ATTRS or v is None:
            continue
        if short_key == "current_stage" and k == "planned_stages":
            continue
        if short_key.startswith("ams_1_tray_") and k in (
            "bed_temp",
            "cols",
            "ctype",
            "dry_temp",
            "dry_time",
            "filament_diameter",
            "nozzle_temp_min",
            "nozzle_temp_max",
            "remain_enabled",
            "tag_uid",
            "tray_uuid",
            "tray_weight",
            "remaining_weight_g",
        ):
            continue
        if short_key == "active_tray" and k in (
            "bed_temp",
            "cols",
            "ctype",
            "dry_temp",
            "dry_time",
            "filament_diameter",
            "nozzle_temp_min",
            "nozzle_temp_max",
            "remain_enabled",
            "tag_uid",
            "tray_uuid",
            "tray_weight",
            "remaining_weight_g",
        ):
            continue
        out[k] = v
    return out


def _downsample_numeric(points: list[tuple[int, float]], max_points: int = 120) -> list[list[float | int]]:
    if not points:
        return []
    if len(points) <= max_points:
        return [[ts, round(val, 2)] for ts, val in points]
    step = (len(points) - 1) / float(max_points - 1)
    out: list[list[float | int]] = []
    seen_idx: set[int] = set()
    for i in range(max_points):
        idx = min(len(points) - 1, int(round(i * step)))
        if idx in seen_idx:
            continue
        seen_idx.add(idx)
        ts, val = points[idx]
        out.append([ts, round(val, 2)])
    if points[-1][0] != out[-1][0]:
        out.append([points[-1][0], round(points[-1][1], 2)])
    return out


def build_ha_event_archive(
    history_payload: list[list[dict]],
    prefix: str,
    start_ts: float,
    end_ts: float,
    max_series_points: int = 120,
) -> dict:
    """Normalize raw HA `/api/history/period` JSON into a compact, permanent archive dict."""
    discrete_keys = {
        (f"bin:{suf}" if dom == "binary_sensor" else suf) for dom, suf in DISCRETE_SUFFIXES
    }
    milestone_keys = {suf for _, suf in MILESTONE_SUFFIXES}
    numeric_keys = {suf for _, suf in NUMERIC_SERIES_SUFFIXES}

    events: list[dict] = []
    prog_ticks: list[tuple[int, str, float]] = []  # (ts_ms, 'p'|'l', val)
    total_layers: int | None = None
    series_raw: dict[str, list[tuple[int, float]]] = {}

    for entity_states in history_payload or []:
        if not isinstance(entity_states, list) or not entity_states:
            continue
        eid = str(entity_states[0].get("entity_id") or "")
        skey = _short_entity_key(eid, prefix)

        if skey in numeric_keys:
            pts: list[tuple[int, float]] = []
            last_v: float | None = None
            for st in entity_states:
                raw_s = str(st.get("state") or "").strip()
                try:
                    fv = float(raw_s)
                except (ValueError, TypeError):
                    continue
                ts_ms = _parse_iso_ms(st.get("last_updated") or st.get("last_changed"))
                if ts_ms is None:
                    continue
                if last_v is not None and abs(fv - last_v) < 0.05 and pts and (ts_ms - pts[-1][0]) < 30000:
                    continue
                pts.append((ts_ms, fv))
                last_v = fv
            if pts:
                series_raw[skey] = pts
            continue

        if skey in milestone_keys:
            last_s = None
            for st in entity_states:
                raw_s = str(st.get("state") or "").strip()
                if raw_s == last_s:
                    continue
                last_s = raw_s
                ts_ms = _parse_iso_ms(st.get("last_updated") or st.get("last_changed"))
                if ts_ms is None:
                    continue
                try:
                    fv = float(raw_s)
                except (ValueError, TypeError):
                    continue
                if skey == "print_progress":
                    prog_ticks.append((ts_ms, "p", fv))
                elif skey == "current_layer":
                    prog_ticks.append((ts_ms, "l", fv))
                elif skey == "total_layer_count" and fv > 0:
                    total_layers = int(round(fv))
            continue

        if skey in discrete_keys or skey:
            last_sig = None
            for st in entity_states:
                raw_s = str(st.get("state") or "").strip()
                f_attrs = _filter_attrs(skey, st.get("attributes"))
                sig = (raw_s, json.dumps(f_attrs, sort_keys=True, separators=(",", ":")))
                if sig == last_sig:
                    continue
                last_sig = sig
                ts_ms = _parse_iso_ms(st.get("last_updated") or st.get("last_changed"))
                if ts_ms is None:
                    continue
                rec: dict[str, Any] = {"t": ts_ms, "e": skey, "s": raw_s}
                if f_attrs:
                    rec["a"] = f_attrs
                events.append(rec)

    events.sort(key=lambda x: (x["t"], x["e"]))

    # Collapse progress & layer ticks into compact chronological [ts_ms, pct, layer] list
    prog_ticks.sort(key=lambda x: x[0])
    progress_rows: list[list[Any]] = []
    cur_p: float | None = None
    cur_l: int | None = None
    for ts_ms, kind, val in prog_ticks:
        if kind == "p":
            cur_p = round(val, 1)
        else:
            cur_l = int(round(val))
        if progress_rows and progress_rows[-1][0] == ts_ms:
            progress_rows[-1][1] = cur_p
            progress_rows[-1][2] = cur_l
        else:
            progress_rows.append([ts_ms, cur_p, cur_l])

    series_out = {
        k: _downsample_numeric(pts, max_points=max_series_points)
        for k, pts in series_raw.items()
    }

    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    start_iso = datetime.datetime.fromtimestamp(start_ts, tz=datetime.timezone.utc).isoformat(timespec="seconds")
    end_iso = datetime.datetime.fromtimestamp(end_ts, tz=datetime.timezone.utc).isoformat(timespec="seconds")

    archive: dict[str, Any] = {
        "v": 1,
        "prefix": prefix,
        "start_iso": start_iso,
        "end_iso": end_iso,
        "captured_at": now_iso,
        "events": events,
        "progress": progress_rows,
        "series": series_out,
    }
    if total_layers is not None:
        archive["total_layers"] = total_layers
    return archive


def fetch_print_ha_archive(
    ha_get_fn: Callable[[str, int], tuple[bytes, Any]],
    prefix: str,
    start_ts: float,
    end_ts: float,
    pad_before_s: int = 120,
    pad_after_s: int = 60,
    timeout: int = 12,
) -> dict | None:
    """Query HA `/api/history/period` for a print window and build the compact archive."""
    if not start_ts or not end_ts or end_ts < start_ts:
        return None
    w_start = max(0.0, float(start_ts) - pad_before_s)
    w_end = float(end_ts) + pad_after_s
    start_iso = datetime.datetime.fromtimestamp(w_start, tz=datetime.timezone.utc).isoformat(timespec="seconds")
    end_iso = datetime.datetime.fromtimestamp(w_end, tz=datetime.timezone.utc).isoformat(timespec="seconds")
    eids = tracked_entity_ids(prefix)
    qs = urllib.parse.urlencode(
        {
            "end_time": end_iso,
            "filter_entity_id": ",".join(eids),
            "significant_changes_only": "0",
        }
    )
    path = f"/api/history/period/{urllib.parse.quote(start_iso)}?{qs}"
    raw, _ = ha_get_fn(path, timeout)
    payload = json.loads(raw.decode("utf-8"))
    if not isinstance(payload, list):
        return None
    return build_ha_event_archive(payload, prefix, start_ts, end_ts)


def _lookup_progress_at(progress_rows: list[list[Any]], ts_ms: int) -> tuple[float | None, int | None]:
    """Return latest (progress_pct, layer) at or before ts_ms."""
    if not progress_rows:
        return None, None
    best_p: float | None = None
    best_l: int | None = None
    for row in progress_rows:
        if not row or row[0] > ts_ms:
            break
        if row[1] is not None:
            best_p = float(row[1])
        if row[2] is not None:
            best_l = int(row[2])
    return best_p, best_l


def _norm_hms_code(raw: str) -> str:
    s = str(raw or "").strip().upper().replace("-", "_")
    m = re.search(r"([0-9A-F]{4})_?([0-9A-F]{4})_?([0-9A-F]{4})_?([0-9A-F]{4})", s)
    if m:
        return f"{m.group(1)}_{m.group(2)}_{m.group(3)}_{m.group(4)}"
    m2 = re.search(r"([0-9A-F]{4})_?([0-9A-F]{4})", s)
    if m2:
        return f"{m2.group(1)}_{m2.group(2)}"
    return ""


def _extract_hms_entries(attrs: dict | None) -> list[tuple[str, str]]:
    """Return list of (normalized_code, description) from binary_sensor.*_hms_errors attrs."""
    if not isinstance(attrs, dict):
        return []
    by_idx: dict[str, dict[str, str]] = {}
    for k, v in attrs.items():
        ks = str(k)
        m = re.match(r"^(\d+)-(Code|Error)$", ks, re.IGNORECASE)
        if m:
            by_idx.setdefault(m.group(1), {})[m.group(2).lower()] = str(v or "").strip()
    out: list[tuple[str, str]] = []
    for idx in sorted(by_idx.keys(), key=lambda x: int(x)):
        item = by_idx[idx]
        code = _norm_hms_code(item.get("code") or item.get("error") or "")
        desc = item.get("error") or ""
        if code or desc:
            out.append((code, desc))
    if not out:
        for k, v in sorted(attrs.items()):
            if "error" in str(k).lower() and not str(k).lower().endswith("wiki"):
                code = _norm_hms_code(str(v))
                if code:
                    out.append((code, str(v)))
    return out


def _slot_from_ams_tray(ams_val: Any, tray_val: Any) -> str:
    try:
        a = int(ams_val)
        t = int(tray_val)
    except (ValueError, TypeError):
        return ""
    if 0 <= a < 16 and 0 <= t <= 15:
        return f"tray_{t + 1}"
    return ""


def _mapping_slots(ams_mapping: Any) -> list[str]:
    if not isinstance(ams_mapping, list):
        return []
    out: list[str] = []
    for entry in ams_mapping:
        if isinstance(entry, dict):
            sk = _slot_from_ams_tray(entry.get("ams"), entry.get("tray"))
            if sk:
                out.append(sk)
    return out


def _slot_label(slot_key: str) -> str:
    m = re.match(r"^tray_(\d+)$", str(slot_key or ""))
    if m:
        return f"Tray {m.group(1)}"
    if slot_key == "external_2":
        return "External 2"
    if slot_key == "external_1":
        return "External 1"
    return str(slot_key or "")


def _ms_to_iso(ts_ms: int, tz: datetime.tzinfo | None = None) -> str:
    tzi = tz or datetime.timezone.utc
    return datetime.datetime.fromtimestamp(ts_ms / 1000.0, tz=tzi).isoformat(timespec="seconds")


def detect_print_events_and_refills(
    archive: dict | None,
    start_ts: float,
    end_ts: float,
    slot_spool_lookup: Callable[[str], int | None] | None = None,
    tz: datetime.tzinfo | None = None,
) -> tuple[list[dict], list[dict]]:
    """Analyze a print's HA event archive and return (print_events, refill_switches).

    `print_events` contains structured rows ready for the `print_events` SQLite table
    (types: `ams_auto_refill`, `hms_error`).

    `refill_switches` contains chronological refill switch records:
        {
          "ts_ms": int,
          "from_slot": "tray_2",
          "to_slot": "tray_1",
          "from_spool_id": int | None,
          "to_spool_id": int | None,
          "progress_pct": float | None,
          "layer": int | None,
          "hms_code": str,
        }
    which `log_print.py` uses to split planned slot weights across outgoing & incoming spools.
    """
    if not isinstance(archive, dict):
        return [], []
    events_raw = archive.get("events") or []
    progress_rows = archive.get("progress") or []
    if not events_raw:
        return [], []

    start_ms = int(round(float(start_ts) * 1000)) - 15000
    end_ms = int(round(float(end_ts) * 1000)) + 15000
    lookup_spool = slot_spool_lookup or (lambda _slot: None)

    # Track state across the print window
    print_events: list[dict] = []
    refill_switches: list[dict] = []

    seen_hms: set[tuple[str, int]] = set()
    initial_mapping_slots: list[str] | None = None
    last_mapping_slots: list[str] = []
    last_valid_ams_slot: str = ""
    emptied_slots: dict[str, int] = {}  # slot_key -> ts_ms
    pending_refill_hms: dict[str, Any] | None = None  # {"ts_ms", "code", "desc", "from_slot"}
    in_print_window = False
    recorded_switch_keys: set[tuple[str, str, int]] = set()

    def _record_switch(
        ts_ms: int,
        from_slot: str,
        to_slot: str,
        hms_code: str = "",
        hms_desc: str = "",
        reason: str = "ams_auto_refill",
    ) -> None:
        if not from_slot or not to_slot or from_slot == to_slot:
            return
        bucket = ts_ms // 60000
        key = (from_slot, to_slot, bucket)
        if key in recorded_switch_keys:
            return
        recorded_switch_keys.add(key)

        pct, layer = _lookup_progress_at(progress_rows, ts_ms)
        from_sid = lookup_spool(from_slot)
        to_sid = lookup_spool(to_slot)
        f_lbl = _slot_label(from_slot) + (f" (#{from_sid})" if from_sid is not None else "")
        t_lbl = _slot_label(to_slot) + (f" (#{to_sid})" if to_sid is not None else "")
        at_bits = []
        if pct is not None:
            at_bits.append(f"{pct:.0f}%")
        if layer is not None and layer > 0:
            at_bits.append(f"L{layer}")
        at_str = f" at {' '.join(at_bits)}" if at_bits else ""
        summary = f"AMS auto-refill: {f_lbl} ran out{at_str} → switched to {t_lbl}"

        sw = {
            "ts_ms": ts_ms,
            "from_slot": from_slot,
            "to_slot": to_slot,
            "from_spool_id": from_sid,
            "to_spool_id": to_sid,
            "progress_pct": pct,
            "layer": layer,
            "hms_code": hms_code,
        }
        refill_switches.append(sw)
        print_events.append(
            {
                "event_type": "ams_auto_refill",
                "event_at": _ms_to_iso(ts_ms, tz),
                "progress_pct": pct,
                "layer": layer,
                "from_slot": from_slot,
                "to_slot": to_slot,
                "from_spool_id": from_sid,
                "to_spool_id": to_sid,
                "hms_code": hms_code,
                "summary": summary,
                "details_json": json.dumps(
                    {
                        "reason": reason,
                        "hms_desc": hms_desc,
                        "ts_ms": ts_ms,
                    },
                    separators=(",", ":"),
                ),
            }
        )

    for ev in events_raw:
        ts_ms = int(ev.get("t") or 0)
        if ts_ms < start_ms or ts_ms > end_ms:
            continue
        ekey = str(ev.get("e") or "")
        st = str(ev.get("s") or "")
        attrs = ev.get("a") if isinstance(ev.get("a"), dict) else {}

        if ekey == "print_status" and st.lower() in ("running", "prepare"):
            in_print_window = True
        elif ekey == "current_stage" and st.lower() == "printing":
            in_print_window = True

        # Track tray empty transitions
        m_tray = re.match(r"^ams_1_(tray_\d+)$", ekey)
        if m_tray:
            sk = m_tray.group(1)
            is_empty = bool(attrs.get("empty")) or st.lower() == "empty"
            if is_empty and in_print_window:
                emptied_slots[sk] = ts_ms
            continue

        # Track task_name.ams_mapping mutations during the print
        if ekey == "task_name" and "ams_mapping" in attrs:
            slots = _mapping_slots(attrs.get("ams_mapping"))
            if slots:
                if initial_mapping_slots is None and in_print_window:
                    initial_mapping_slots = list(slots)
                elif initial_mapping_slots is None and ts_ms >= start_ms:
                    # Mapping often lands 1-5s before print_status flips to running
                    last_mapping_slots = list(slots)
                if last_mapping_slots and slots != last_mapping_slots and in_print_window:
                    # Detect 1-for-1 slot substitution (e.g. [tray_2] -> [tray_1])
                    if len(slots) == len(last_mapping_slots):
                        for old_s, new_s in zip(last_mapping_slots, slots):
                            if old_s != new_s and (
                                old_s in emptied_slots
                                or (pending_refill_hms and ts_ms - pending_refill_hms["ts_ms"] <= 180000)
                            ):
                                _record_switch(
                                    ts_ms,
                                    old_s,
                                    new_s,
                                    hms_code=(pending_refill_hms or {}).get("code", ""),
                                    hms_desc=(pending_refill_hms or {}).get("desc", ""),
                                    reason="ams_mapping_substitution",
                                )
                                pending_refill_hms = None
                last_mapping_slots = list(slots)
            continue

        # Track HMS errors (both refill-specific and general errors)
        if ekey == "bin:hms_errors" and st.lower() == "on":
            entries = _extract_hms_entries(attrs)
            for code, desc in entries:
                desc_low = desc.lower()
                slot_m = re.search(r"slot\s*(\d+)", desc, re.IGNORECASE)
                hms_from_slot = f"tray_{slot_m.group(1)}" if slot_m else last_valid_ams_slot

                is_auto_refill_hms = (
                    code in HMS_AUTO_REFILL_CODES
                    or "automatically switched" in desc_low
                    or "auto switch" in desc_low
                )
                is_runout_purge_hms = code in HMS_RUNOUT_PURGE_CODES or (
                    "filament has run out" in desc_low and "purged" in desc_low
                )

                if is_auto_refill_hms:
                    # If we already recorded the switch via ams_mapping 1-2s ago, enrich/upgrade its hms_code
                    enriched = False
                    for pe in reversed(print_events):
                        if pe["event_type"] == "ams_auto_refill" and abs(
                            json.loads(pe["details_json"]).get("ts_ms", 0) - ts_ms
                        ) <= 15000:
                            if code and (not pe["hms_code"] or pe["hms_code"] in HMS_RUNOUT_PURGE_CODES):
                                pe["hms_code"] = code
                                if refill_switches and abs(refill_switches[-1]["ts_ms"] - ts_ms) <= 15000:
                                    refill_switches[-1]["hms_code"] = code
                            if desc:
                                dj = json.loads(pe["details_json"])
                                dj["hms_desc"] = desc
                                pe["details_json"] = json.dumps(dj, separators=(",", ":"))
                            enriched = True
                            break
                    if not enriched:
                        pending_refill_hms = {
                            "ts_ms": ts_ms,
                            "code": code,
                            "desc": desc,
                            "from_slot": hms_from_slot,
                        }
                    continue

                if is_runout_purge_hms:
                    pending_refill_hms = {
                        "ts_ms": ts_ms,
                        "code": code,
                        "desc": desc,
                        "from_slot": hms_from_slot,
                    }
                    continue

                # Non-refill HMS error: log as structured hms_error event (dedupe per code/minute)
                dedupe_k = (code or desc[:32], ts_ms // 60000)
                if dedupe_k in seen_hms:
                    continue
                seen_hms.add(dedupe_k)
                pct, layer = _lookup_progress_at(progress_rows, ts_ms)
                print_events.append(
                    {
                        "event_type": "hms_error",
                        "event_at": _ms_to_iso(ts_ms, tz),
                        "progress_pct": pct,
                        "layer": layer,
                        "from_slot": hms_from_slot,
                        "to_slot": "",
                        "from_spool_id": lookup_spool(hms_from_slot) if hms_from_slot else None,
                        "to_spool_id": None,
                        "hms_code": code,
                        "summary": f"HMS {code}: {desc}" if code and desc else (desc or f"HMS {code}"),
                        "details_json": json.dumps({"ts_ms": ts_ms, "hms_desc": desc}, separators=(",", ":")),
                    }
                )
            continue

        # Track active_tray transitions
        if ekey == "active_tray":
            sk = _slot_from_ams_tray(attrs.get("ams_index"), attrs.get("tray_index"))
            if sk:
                if (
                    in_print_window
                    and pending_refill_hms
                    and ts_ms - pending_refill_hms["ts_ms"] <= 180000
                ):
                    from_s = pending_refill_hms.get("from_slot") or last_valid_ams_slot
                    if from_s and from_s != sk:
                        _record_switch(
                            ts_ms,
                            from_s,
                            sk,
                            hms_code=pending_refill_hms.get("code", ""),
                            hms_desc=pending_refill_hms.get("desc", ""),
                            reason="hms_auto_refill",
                        )
                        pending_refill_hms = None
                elif (
                    in_print_window
                    and last_valid_ams_slot
                    and sk != last_valid_ams_slot
                    and last_valid_ams_slot in emptied_slots
                    and (ts_ms - emptied_slots[last_valid_ams_slot]) <= 900000
                    and (initial_mapping_slots is None or sk not in initial_mapping_slots)
                ):
                    _record_switch(
                        ts_ms,
                        last_valid_ams_slot,
                        sk,
                        reason="empty_tray_switch",
                    )
                last_valid_ams_slot = sk

    return print_events, refill_switches


def apply_refills_to_spool_rows(
    spool_rows: list[dict],
    refill_switches: list[dict],
    archive: dict | None,
    build_row_for_slot: Callable[[str, float, int], dict],
    final_progress_pct: float = 100.0,
) -> list[dict]:
    """Split outgoing slot grams across incoming auto-refill slot(s) proportional to progress.

    Preserves all unrelated slots (e.g. other colors or right extruder) untouched.
    Supports chained refills (e.g. tray_2 -> tray_1 -> tray_3) in a single print.
    """
    if not spool_rows or not refill_switches:
        return spool_rows

    # Determine end progress from archive if available
    end_pct = float(final_progress_pct or 100.0)
    if isinstance(archive, dict) and archive.get("progress"):
        max_p = max((float(r[1]) for r in archive["progress"] if r and r[1] is not None), default=0.0)
        if max_p > 0:
            end_pct = max(end_pct, max_p) if final_progress_pct >= 99.0 else max_p
    end_pct = max(1.0, min(100.0, end_pct))

    rows = [dict(r) for r in spool_rows]
    # Track progress start for each slot so chained refills compute accurate segment fractions
    slot_start_pct: dict[str, float] = {str(r.get("slot_key") or ""): 0.0 for r in rows}

    for sw in refill_switches:
        from_slot = str(sw.get("from_slot") or "")
        to_slot = str(sw.get("to_slot") or "")
        if not from_slot or not to_slot or from_slot == to_slot:
            continue

        # Find the outgoing slot row (must be left extruder / AMS)
        src_idx = next(
            (i for i, r in enumerate(rows) if r.get("slot_key") == from_slot and r.get("extruder") == "left"),
            None,
        )
        if src_idx is None:
            continue

        src_row = rows[src_idx]
        src_grams = float(src_row.get("grams") or 0.0)
        if src_grams <= 0:
            continue

        sw_pct = sw.get("progress_pct")
        p0 = slot_start_pct.get(from_slot, 0.0)
        if sw_pct is None or float(sw_pct) <= p0:
            frac_used = 0.5
            sw_pct_f = p0 + (end_pct - p0) * 0.5
        else:
            sw_pct_f = max(p0 + 0.5, min(end_pct - 0.5, float(sw_pct)))
            span = max(1.0, end_pct - p0)
            frac_used = max(0.01, min(0.99, (sw_pct_f - p0) / span))

        used_from = round(src_grams * frac_used, 2)
        used_to = round(max(0.0, src_grams - used_from), 2)
        src_row["grams"] = used_from

        # Merge into existing row for to_slot if already present (e.g. switched to a slot also used in print)
        dst_idx = next(
            (i for i, r in enumerate(rows) if r.get("slot_key") == to_slot and r.get("extruder") == "left"),
            None,
        )
        if dst_idx is not None:
            rows[dst_idx]["grams"] = round(float(rows[dst_idx].get("grams") or 0.0) + used_to, 2)
        else:
            new_row = build_row_for_slot(to_slot, used_to, len(rows))
            rows.append(new_row)
        slot_start_pct[to_slot] = sw_pct_f

    for seq, r in enumerate(rows):
        r["seq"] = seq
    return rows
