#!/usr/bin/env python3
import contextlib
import sqlite3
import datetime, ftplib, hashlib, http.client, importlib.util, io, json, os, pathlib, re, socket, ssl, sys, time, urllib.error, urllib.request, zipfile
import xml.etree.ElementTree as ET
from zoneinfo import ZoneInfo

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
CONFIG_DIR = pathlib.Path("/config") if pathlib.Path("/config/configuration.yaml").exists() else SCRIPT_DIR


def load_env():
    env = dict(os.environ)
    for cand in (CONFIG_DIR / ".env", SCRIPT_DIR.parent / ".env", pathlib.Path("/config/.env")):
        if cand.exists():
            try:
                for line in cand.read_text(encoding="utf-8").splitlines():
                    line = line.strip()
                    if line and not line.startswith("#") and "=" in line:
                        k, v = line.split("=", 1)
                        env.setdefault(k.strip(), v.strip().strip("'\""))
            except OSError as exc:
                print(f"[log_print] failed reading {cand}: {exc}", file=sys.stderr)
    return env


ENV = load_env()
HA_URL = ENV.get("HA_URL", "http://127.0.0.1:8123").rstrip("/")
HA_TOKEN = ENV.get("HA_TOKEN", "")
PRINTER_PREFIX = ENV.get("PRINTER_PREFIX", "x2d_00m00a000000000")
MAX_3MF_CONFIG_BYTES = 4 * 1024 * 1024


def _read_zip_member(zf, name, max_bytes=MAX_3MF_CONFIG_BYTES):
    info = zf.getinfo(name)
    if info.file_size > max_bytes:
        raise ValueError(f"{name} uncompressed size {info.file_size} exceeds {max_bytes} bytes")
    data = zf.read(name)
    if len(data) > max_bytes:
        raise ValueError(f"{name} uncompressed size {len(data)} exceeds {max_bytes} bytes")
    return data


def _assert_ftps_pin(ftp) -> None:
    pin = (ENV.get("BAMBU_FTPS_CERT_SHA256") or os.environ.get("BAMBU_FTPS_CERT_SHA256") or "").strip().replace(":", "").lower()
    if not pin:
        return
    der = ftp.sock.getpeercert(binary_form=True) if ftp.sock else None
    digest = hashlib.sha256(der or b"").hexdigest()
    if digest != pin:
        raise ssl.SSLError("Bambu FTPS certificate fingerprint mismatch")
LOCAL_TZ = ZoneInfo(ENV.get("TZ", "America/Chicago"))

SNAPSHOT_DIR = CONFIG_DIR / "www/snapshots" if (CONFIG_DIR / "www").exists() else (SCRIPT_DIR.parent / "files/snapshots")
START_MARKER = CONFIG_DIR / ".last_print_start"
DEDUP_FILE = CONFIG_DIR / ".last_logged_print.json"


class ImplicitFTPS(ftplib.FTP_TLS):
    def connect(self, host="", port=990, timeout=-999, source_address=None):
        if host:
            self.host = host
        if port > 0:
            self.port = port
        if timeout != -999:
            self.timeout = timeout
        if source_address is not None:
            self.source_address = source_address
        self.sock = socket.create_connection((self.host, self.port), self.timeout, source_address=self.source_address)
        self.af = self.sock.family
        self.sock = self.context.wrap_socket(self.sock, server_hostname=self.host)
        self.file = self.sock.makefile("r", encoding=self.encoding)
        self.welcome = self.getresp()
        return self.welcome

    def ntransfercmd(self, cmd, rest=None):
        conn, size = ftplib.FTP.ntransfercmd(self, cmd, rest)
        if self._prot_p:
            conn = self.context.wrap_socket(conn, server_hostname=self.host, session=self.sock.session)
        return conn, size


def _valid_sensor_text(raw):
    s = str(raw or "").strip()
    return "" if s.lower() in ("", "unknown", "unavailable", "none") else s


def _should_skip_phantom_failure(status, raw_task_valid, dur_secs, weight, progress):
    """Suppress brief (<=45s) 0g unknown/untitled Failed MQTT glitches."""
    if str(status or "") not in ("Failed", "Cancelled"):
        return False
    if raw_task_valid:
        return False
    try:
        d = float(dur_secs or 0)
        w = float(weight or 0)
        p = float(progress or 0)
    except (TypeError, ValueError):
        return False
    return d <= 45.0 and w <= 0.0 and p <= 1.0


def _deduct_fallback_spoolman_usage(spool_rows, initial_planned_w, final_weight, status, spoolman_url=None):
    """Deduct recovered filament grams in Spoolman ONLY when HA print_weight was 0.

    When ha-bambulab reports 0g (e.g. Bambu Handy / cache reprints), SpoolmanSync
    explicitly skips deduction ("Home Assistant never reported this print's weight").
    When log_print recovers the true weight from an archived .3mf or prior print,
    this fallback keeps Spoolman in sync without ever double-deducting normal prints.
    """
    if str(status or "") != "Success":
        return []
    try:
        if float(initial_planned_w or 0) > 0 or float(final_weight or 0) <= 0:
            return []
    except (TypeError, ValueError):
        return []
    base = (spoolman_url or ENV.get("SPOOLMAN_URL") or os.environ.get("SPOOLMAN_URL") or "http://127.0.0.1:7912").rstrip("/")
    deducted = []
    for row in (spool_rows or []):
        sid = row.get("spool_id")
        grams = float(row.get("grams") or 0)
        if not sid or grams <= 0:
            continue
        try:
            sid_int = int(sid)
            if sid_int <= 0:
                continue
        except (TypeError, ValueError):
            continue
        try:
            req = urllib.request.Request(
                f"{base}/api/v1/spool/{sid_int}/use",
                data=json.dumps({"use_weight": round(grams, 2)}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="PUT",
            )
            with urllib.request.urlopen(req, timeout=6) as resp:
                resp.read(128)
            deducted.append((sid_int, round(grams, 2)))
        except Exception as exc:
            print(f"[log_print] fallback Spoolman deduction failed for spool #{sid_int}: {exc}", file=sys.stderr)
    return deducted


def _recover_prior_print_weight(task, status, db_path=None):
    """Recover planned weight from the most recent identical successful X2D print when 0g."""
    if str(status or "") != "Success":
        return 0.0
    name = _valid_sensor_text(task)
    if not name or name == "Untitled Print":
        return 0.0
    path = pathlib.Path(db_path) if db_path else _resolve_prints_db()
    if not path.is_file():
        return 0.0
    try:
        with contextlib.closing(sqlite3.connect(str(path), timeout=5)) as con:
            row = con.execute(
                "SELECT filament_weight_g FROM prints "
                "WHERE lower(trim(print_name)) = lower(trim(?)) "
                "AND status = 'Success' "
                "AND coalesce(printer_id, 'x2d') = 'x2d' "
                "AND filament_weight_g > 0 "
                "ORDER BY id DESC LIMIT 1",
                (name,),
            ).fetchone()
            if row and float(row[0] or 0) > 0:
                return round(float(row[0]), 2)
    except Exception as exc:
        print(f"[log_print] prior weight lookup skipped: {exc}", file=sys.stderr)
    return 0.0


def _clean_match_key(raw):
    if not raw or raw in ("unknown", "unavailable", "Untitled Print"):
        return ""
    s = pathlib.Path(str(raw).strip()).name
    s = re.sub(r"^\d+-", "", s)
    for ext in (".gcode.3mf", ".gcode.gcode", ".3mf", ".gcode"):
        if s.lower().endswith(ext):
            s = s[: -len(ext)]
    if re.fullmatch(r"plate_\d+", s.lower()):
        return ""
    return re.sub(r"[^A-Za-z0-9]+", "", s).lower()


def _select_plate_element(root, plate_index=None):
    """Return (plate_elem, ambiguous) from slice_info.config XML root."""
    plates = root.findall(".//plate")
    if not plates:
        return None, False
    if len(plates) == 1:
        return plates[0], False
    if plate_index is not None:
        want = str(plate_index).strip()
        for pl in plates:
            for m in pl.findall("./metadata"):
                if m.attrib.get("key") == "index" and str(m.attrib.get("value") or "").strip() == want:
                    return pl, False
    return None, True


def _3mf_tokens(raw_s):
    return {
        t for t in re.findall(r"[a-z0-9]{3,}", str(raw_s or "").lower())
        if t not in ("gcode", "3mf", "plate", "print", "file")
    }


def _rank_3mf_match(candidate_name, keys, q_toks=None):
    """Rank a .3mf filename against normalized keys: 3=exact, 2=exact_tokens, 1=strict_prefix, 0=none."""
    cfn = _clean_match_key(candidate_name)
    if not cfn:
        return 0, ""
    if cfn in keys:
        return 3, "exact"
    if q_toks and len(q_toks) >= 2:
        ct = _3mf_tokens(candidate_name)
        if ct and ct == q_toks:
            return 2, "exact_tokens"
    for k in keys:
        if len(cfn) >= 8 and len(k) >= 8 and (cfn.startswith(k) or k.startswith(cfn)):
            return 1, "fuzzy"
    return 0, ""


def _plate_weight_acceptable(raw_3mf, expected_weight_g, plate_index=None, tol=0.05):
    if not expected_weight_g or float(expected_weight_g) <= 0:
        return True
    _, sw = parse_slicer_metadata(raw_3mf, plate_index=plate_index)
    if not sw or sw <= 0:
        return True
    return abs(float(sw) - float(expected_weight_g)) / float(expected_weight_g) <= tol


def fetch_latest_3mf_info(task_name, gcode_file, gcode_downloaded="", expected_weight_g=0.0, deadline=None):
    """Return (raw_3mf_bytes_or_None, match_kind) ranking exact matches before fuzzy matches."""
    keys = [k for k in dict.fromkeys([
        _clean_match_key(gcode_downloaded),
        _clean_match_key(gcode_file),
        _clean_match_key(task_name),
    ]) if k]
    q_toks = set()
    for raw_q in (gcode_downloaded, gcode_file, task_name):
        if _valid_sensor_text(raw_q):
            q_toks |= _3mf_tokens(raw_q)
    plate_idx = _extract_plate_index(gcode_file)

    def _pick_best_local(cands):
        ranked = []
        for mtime, f in cands:
            rank, kind = _rank_3mf_match(f.name, keys, q_toks)
            if rank > 0:
                ranked.append((rank, mtime, kind, f))
        ranked.sort(key=lambda x: (x[0], x[1]), reverse=True)
        for rank, _, kind, f in ranked:
            try:
                data = f.read_bytes()
            except OSError:
                continue
            if not _plate_weight_acceptable(data, expected_weight_g, plate_index=plate_idx):
                continue
            return data, kind
        return None, ""

    # Fast local lookup first (ha-bambulab downloads .3mf automatically at print start)
    for fast_root in (CONFIG_DIR / "www/media/ha-bambulab", SCRIPT_DIR / "www/media/ha-bambulab"):
        if fast_root.exists():
            fast_cands = []
            for f in fast_root.rglob("*.3mf"):
                try:
                    fast_cands.append((f.stat().st_mtime, f))
                except OSError:
                    continue
            data, kind = _pick_best_local(fast_cands)
            if data is not None:
                return data, kind

    # Live printer FTPS lookup
    host, access_code = ENV.get("BAMBU_HOST", ""), ENV.get("BAMBU_ACCESS_CODE", "")
    cfg_path = CONFIG_DIR / ".storage/core.config_entries"
    if not access_code and cfg_path.exists():
        try:
            for e in json.loads(cfg_path.read_text(encoding="utf-8")).get("data", {}).get("entries", []):
                if "bambu" in e.get("domain", "").lower():
                    d = {**e.get("data", {}), **e.get("options", {})}
                    host = d.get("host") or d.get("ip_address") or host
                    access_code = d.get("access_code") or access_code
                    if access_code:
                        break
        except (OSError, ValueError, KeyError, TypeError) as exc:
            print(f"[log_print] failed reading Bambu config entry: {exc}", file=sys.stderr)

    if access_code and (deadline is None or time.monotonic() < deadline):
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        ftp = ImplicitFTPS(context=ctx)
        try:
            rem = max(2.0, min(12.0, (deadline - time.monotonic()))) if deadline is not None else 12.0
            ftp.connect(host, 990, timeout=rem)
            _assert_ftps_pin(ftp)
            ftp.login("bblp", access_code)
            ftp.prot_p()
            cands = []
            for folder in ("/cache", "/model", "/print", "/"):
                if deadline is not None and time.monotonic() >= deadline:
                    break
                try:
                    if deadline is not None and ftp.sock:
                        ftp.sock.settimeout(max(1.0, min(10.0, deadline - time.monotonic())))
                    ftp.cwd(folder)
                    lines = []
                    ftp.retrlines("LIST", lines.append)
                    for line in lines:
                        p = line.split(None, 8)
                        if len(p) >= 9 and p[8].strip().lower().endswith(".3mf"):
                            cands.append((p[8].strip(), f"{folder.rstrip('/')}/{p[8].strip()}"))
                except (socket.timeout, TimeoutError):
                    # Stop trying further folders on first timeout (CAP-5)
                    break
                except Exception:
                    continue
            if cands:
                ranked = []
                for idx, (fn, fp) in enumerate(cands):
                    rank, kind = _rank_3mf_match(fn, keys, q_toks)
                    if rank > 0:
                        ranked.append((rank, idx, kind, fp))
                ranked.sort(key=lambda x: (x[0], x[1]), reverse=True)
                for _, _, kind, fp in ranked[:2]:
                    if deadline is not None and time.monotonic() >= deadline:
                        break
                    if deadline is not None and ftp.sock:
                        ftp.sock.settimeout(max(1.0, min(12.0, deadline - time.monotonic())))
                    buf = io.BytesIO()
                    ftp.retrbinary(f"RETR {fp}", buf.write)
                    data = buf.getvalue()
                    if _plate_weight_acceptable(data, expected_weight_g, plate_index=plate_idx):
                        return data, kind
        except Exception as exc:
            print(f"FTPS .3mf fetch skipped: {exc}", file=sys.stderr)
        finally:
            try:
                ftp.quit()
            except (OSError,) + ftplib.all_errors:
                pass

    # Fallback: archived printed-3mf & local cache copies
    arch_roots = (
        pathlib.Path("/media/printed-3mf"),
        pathlib.Path("/media/.x2d-3mf-cache"),
        CONFIG_DIR / ".x2d-3mf-cache",
        pathlib.Path("/data/printed-3mf"),
        SCRIPT_DIR.parent / "files/.x2d-3mf-cache",
        SCRIPT_DIR.parent / "files/printed-3mf",
    )
    arch_cands = []
    for arch_root in arch_roots:
        if arch_root.exists():
            for f in arch_root.rglob("*.3mf"):
                try:
                    arch_cands.append((f.stat().st_mtime, f))
                except OSError:
                    continue
    data, kind = _pick_best_local(arch_cands)
    if data is not None:
        return data, kind
    return None, ""


def fetch_latest_3mf(task_name, gcode_file, gcode_downloaded=""):
    data, _ = fetch_latest_3mf_info(task_name, gcode_file, gcode_downloaded)
    return data

_ORIG_FETCH_LATEST_3MF = fetch_latest_3mf


def first_val(v):
    if isinstance(v, list):
        items = [str(x).strip() for x in v if str(x).strip()]
        if not items:
            return ""
        unique = list(dict.fromkeys(items))
        return " / ".join(unique)
    return str(v).strip() if v is not None else ""


def first_single(v):
    if isinstance(v, list):
        for x in v:
            s = str(x).strip()
            if s:
                return s
        return ""
    return str(v).strip() if v is not None else ""


def parse_slicer_metadata(raw_3mf, nozzle_summary="", plate_index=None):
    """Returns (slicer_settings_text, sliced_weight_g)."""
    if not raw_3mf:
        return "", 0.0
    try:
        proj, sm, header_meta, gcode_meta = {}, {}, {}, {}
        filaments_xml = []
        nozzles_xml = []
        with zipfile.ZipFile(io.BytesIO(raw_3mf)) as zf:
            names = zf.namelist()
            if "Metadata/project_settings.config" in names:
                proj = json.loads(_read_zip_member(zf, "Metadata/project_settings.config").decode("utf-8", errors="ignore"))
            if "Metadata/slice_info.config" in names:
                root = ET.fromstring(_read_zip_member(zf, "Metadata/slice_info.config").decode("utf-8", errors="ignore"))
                for h in root.findall(".//header/header_item"):
                    if h.attrib.get("key") and h.attrib.get("value"):
                        header_meta[h.attrib["key"]] = h.attrib["value"]
                plate_el, plate_amb = _select_plate_element(root, plate_index)
                if plate_amb:
                    return "", 0.0
                if plate_el is not None:
                    for m in plate_el.findall("./metadata"):
                        if m.attrib.get("key") and m.attrib.get("value"):
                            sm[m.attrib["key"]] = m.attrib["value"]
                    for fil in plate_el.findall("./filament"):
                        filaments_xml.append(dict(fil.attrib))
                    for noz in plate_el.findall("./nozzle"):
                        nozzles_xml.append(dict(noz.attrib))
            pidx = sm.get("index", "")
            pjson = f"Metadata/plate_{pidx}.json" if pidx else ""
            if pjson and pjson in names:
                try:
                    pj = json.loads(_read_zip_member(zf, pjson).decode("utf-8", errors="ignore"))
                    if pj.get("bed_type") and not sm.get("bed_type"):
                        sm["bed_type"] = str(pj["bed_type"])
                except (OSError, KeyError, ValueError, zipfile.BadZipFile) as exc:
                    print(f"[log_print] failed reading plate json {pjson}: {exc}", file=sys.stderr)
            gcode_files = [n for n in names if n.startswith("Metadata/") and n.endswith(".gcode")]
            if gcode_files:
                try:
                    with zf.open(gcode_files[0]) as gf:
                        for _ in range(120):
                            raw_ln = gf.readline()
                            if not raw_ln:
                                break
                            ln = raw_ln.decode("utf-8", errors="ignore").strip()
                            if ln.startswith("; total layer number:"):
                                gcode_meta["total_layers"] = ln.split(":", 1)[1].strip()
                            elif ln.startswith("; max_z_height:"):
                                gcode_meta["max_z_height"] = ln.split(":", 1)[1].strip()
                            elif ln.startswith("; model printing time:"):
                                gcode_meta["model_time"] = ln.split(":", 1)[1].strip()
                except (OSError, KeyError, ValueError, zipfile.BadZipFile) as exc:
                    print(f"[log_print] failed reading gcode header: {exc}", file=sys.stderr)

        sliced_weight = 0.0
        try:
            sliced_weight = float(sm.get("weight", 0) or 0)
        except (ValueError, TypeError):
            sliced_weight = 0.0

        sections = []

        # 1. Profile, Extruder & Filament(s)
        gen = []
        prof = first_single(proj.get("print_settings_id"))
        printer_prof = first_single(proj.get("printer_settings_id"))
        client_ver = header_meta.get("X-BBL-Client-Version", "")
        if prof:
            gen.append(f"Profile: {prof}" + (f" (Studio v{client_ver})" if client_ver else ""))
        if printer_prof:
            gen.append(f"Printer Profile: {printer_prof}")

        plate_meta_bits = []
        bed_t = sm.get("bed_type") or first_single(proj.get("curr_bed_type"))
        if bed_t:
            plate_meta_bits.append(f"Plate: {bed_t}")
        if gcode_meta.get("total_layers"):
            plate_meta_bits.append(f"Layers: {gcode_meta['total_layers']}")
        if gcode_meta.get("max_z_height"):
            plate_meta_bits.append(f"Max Z: {gcode_meta['max_z_height']} mm")
        try:
            pred_s = int(float(sm.get("prediction", 0) or 0))
            if pred_s > 0:
                ph, pm = pred_s // 3600, (pred_s % 3600) // 60
                plate_meta_bits.append(f"Est. Time: {ph}h {pm}m" if ph else f"Est. Time: {pm}m")
        except (ValueError, TypeError):
            pass
        if plate_meta_bits:
            gen.append(" | ".join(plate_meta_bits))

        f_profs = proj.get("filament_settings_id") if isinstance(proj.get("filament_settings_id"), list) else []
        if filaments_xml:
            for idx, f in enumerate(filaments_xml):
                fid = f.get("id", str(idx + 1))
                ftype = f.get("type", "")
                fcolor = f.get("color", "")
                fused_g = f.get("used_g", "")
                fused_m = f.get("used_m", "")
                fsup = f.get("used_for_support", "false").lower() == "true"
                fobj = f.get("used_for_object", "true").lower() == "true"
                try:
                    p_idx = max(0, int(fid) - 1)
                except ValueError:
                    p_idx = idx
                fprof = str(f_profs[p_idx]).strip() if p_idx < len(f_profs) else first_single(proj.get("filament_settings_id"))
                label = f"Filament {fid}" if len(filaments_xml) > 1 else "Filament"
                desc = f"{ftype} ({fprof})" if (ftype and fprof) else (ftype or fprof or "Unknown")
                extras = []
                if fcolor:
                    if len(fcolor) == 9 and fcolor.startswith("#") and fcolor.upper().endswith("FF"):
                        fcolor = fcolor[:7]
                    extras.append(fcolor)
                if fused_g:
                    extras.append(f"{fused_g}g" + (f" / {fused_m}m" if fused_m else ""))
                if fsup and not fobj:
                    extras.append("Support Only")
                elif fsup:
                    extras.append("Object + Support")
                gen.append(f"{label}: {desc}" + (f" [{' | '.join(extras)}]" if extras else ""))
        else:
            f_type = first_val(proj.get("filament_type"))
            f_prof = first_val(proj.get("filament_settings_id"))
            if f_type or f_prof:
                gen.append(f"Filament: {f_type} ({f_prof})" if f_type and f_prof else f"Filament: {f_type or f_prof}")

        noz_desc = ""
        if nozzles_xml:
            parts = []
            for nz in nozzles_xml:
                ext_id = nz.get("extruder_id", "")
                side = "Left" if ext_id == "1" else ("Right" if ext_id in ("0", "2") else f"Ext {ext_id}".strip())
                dia = nz.get("nozzle_diameter", "")
                vol = nz.get("volume_type", "")
                v_str = f" {vol}" if vol and vol.lower() != "standard" else ""
                parts.append(f"{side} {dia} mm{v_str}".strip())
            noz_desc = " + ".join(dict.fromkeys(parts))
        elif nozzle_summary:
            noz_desc = nozzle_summary
        else:
            n_dia = first_val(proj.get("nozzle_diameter")) or sm.get("nozzle_diameters", "")
            if n_dia:
                noz_desc = f"{n_dia} mm"

        flow = first_val(proj.get("filament_flow_ratio"))
        max_vol = first_val(proj.get("filament_max_volumetric_speed"))
        flush_mult = first_single(proj.get("flush_multiplier"))
        prime_tw = first_single(proj.get("enable_prime_tower"))
        prime_w = first_single(proj.get("prime_tower_width"))
        hw_bits = [
            f"Nozzle: {noz_desc}" if noz_desc else "",
            f"Flow: {flow}" if flow else "",
            f"Max Vol Speed: {max_vol} mm³/s" if max_vol else "",
            f"Flush Mult: {flush_mult}" if flush_mult and flush_mult != "1" else "",
            f"Prime Tower: {prime_w} mm" if prime_tw in ("1", "true", "True") and prime_w else ("Prime Tower: On" if prime_tw in ("1", "true", "True") else ""),
        ]
        hw_line = " | ".join(x for x in hw_bits if x)
        if hw_line:
            gen.append(hw_line)
        if gen:
            sections.append("[Profile & Filament]\n" + "\n".join(gen))

        # 2. Quality & Strength
        qual = []
        lh = first_single(proj.get("layer_height"))
        ilh = first_single(proj.get("initial_layer_print_height"))
        lw = first_single(proj.get("line_width"))
        if lh:
            lh_str = f"Layer Height: {lh} mm"
            if ilh:
                lh_str += f" (First: {ilh} mm)"
            if lw:
                lh_str += f" | Line Width: {lw} mm"
            qual.append(lh_str)

        walls = first_single(proj.get("wall_loops"))
        top_l = first_single(proj.get("top_shell_layers"))
        bot_l = first_single(proj.get("bottom_shell_layers"))
        wgen = first_single(proj.get("wall_generator"))
        shell_bits = [
            f"Walls: {walls}" if walls else "",
            f"Top/Bottom Shells: {top_l}/{bot_l}" if (top_l or bot_l) else "",
            f"Generator: {wgen}" if wgen else "",
        ]
        shell_line = " | ".join(x for x in shell_bits if x)
        if shell_line:
            qual.append(shell_line)

        inf = first_single(proj.get("sparse_infill_density"))
        pat = first_single(proj.get("sparse_infill_pattern"))
        top_p = first_single(proj.get("top_surface_pattern"))
        seam = first_single(proj.get("seam_position"))
        iron = first_single(proj.get("ironing_type"))
        inf_bits = [
            (f"Infill: {inf} ({pat})" if pat else f"Infill: {inf}") if inf else "",
            f"Top Pattern: {top_p}" if top_p else "",
            f"Seam: {seam}" if seam else "",
            f"Ironing: {iron}" if iron and iron.lower() not in ("no_ironing", "no ironing") else "",
        ]
        inf_line = " | ".join(x for x in inf_bits if x)
        if inf_line:
            qual.append(inf_line)
        ow_lw = first_single(proj.get("outer_wall_line_width"))
        iw_lw = first_single(proj.get("inner_wall_line_width"))
        in_lw = first_single(proj.get("sparse_infill_line_width"))
        wseq = first_single(proj.get("wall_sequence"))
        thin_w = first_single(proj.get("detect_thin_wall"))
        ele_comp = first_single(proj.get("elefant_foot_compensation"))
        fuzzy = first_single(proj.get("fuzzy_skin"))
        prec_bits = [
            f"Line Widths (Out/In/Inf): {ow_lw}/{iw_lw}/{in_lw} mm" if (ow_lw and iw_lw and in_lw) else "",
            f"Wall Order: {wseq}" if wseq else "",
            "Thin Wall: On" if thin_w in ("1", "true", "True") else "",
            f"Elephant Foot: {ele_comp} mm" if ele_comp and ele_comp != "0" else "",
            f"Fuzzy Skin: {fuzzy}" if fuzzy and fuzzy.lower() != "none" else "",
        ]
        prec_line = " | ".join(x for x in prec_bits if x)
        if prec_line:
            qual.append(prec_line)
        if qual:
            sections.append("[Quality & Strength]\n" + "\n".join(qual))

        # 3. Temperatures & Cooling
        temps = []
        n_tmp = first_val(proj.get("nozzle_temperature"))
        n_init = first_val(proj.get("nozzle_temperature_initial_layer"))
        b_tmp = first_val(proj.get("textured_plate_temp") or proj.get("hot_plate_temp") or proj.get("bed_temperature"))
        b_init = first_val(proj.get("textured_plate_temp_initial_layer") or proj.get("hot_plate_temp_initial_layer"))
        c_tmp = first_val(proj.get("chamber_temperature"))
        t_bits = [
            (f"Nozzle: {n_tmp}°C (First: {n_init}°C)" if n_init and n_init != n_tmp else f"Nozzle: {n_tmp}°C") if n_tmp else "",
            (f"Bed: {b_tmp}°C (First: {b_init}°C)" if b_init and b_init != b_tmp else f"Bed: {b_tmp}°C") if b_tmp else "",
            f"Chamber: {c_tmp}°C" if c_tmp and c_tmp != "0" else "",
        ]
        t_line = " | ".join(x for x in t_bits if x)
        if t_line:
            temps.append(t_line)

        f_min = first_val(proj.get("fan_min_speed"))
        f_max = first_val(proj.get("fan_max_speed"))
        f_ovh = first_val(proj.get("overhang_fan_speed"))
        f_off = first_val(proj.get("close_fan_the_first_x_layers"))
        fan_bits = [
            f"Part Fan: {f_min}-{f_max}%" if (f_min or f_max) else "",
            f"Overhang Fan: {f_ovh}%" if f_ovh else "",
            f"Fan Off First {f_off} Layers" if f_off else "",
        ]
        fan_line = " | ".join(x for x in fan_bits if x)
        if fan_line:
            temps.append(fan_line)
        if temps:
            sections.append("[Temperatures & Cooling]\n" + "\n".join(temps))

        # 4. Speeds & Motion
        spd_bits = [
            f"First Layer: {first_single(proj.get('initial_layer_speed'))} mm/s" if first_single(proj.get("initial_layer_speed")) else "",
            f"Outer Wall: {first_single(proj.get('outer_wall_speed'))} mm/s" if first_single(proj.get("outer_wall_speed")) else "",
            f"Inner Wall: {first_single(proj.get('inner_wall_speed'))} mm/s" if first_single(proj.get("inner_wall_speed")) else "",
            f"Infill: {first_single(proj.get('sparse_infill_speed'))} mm/s" if first_single(proj.get("sparse_infill_speed")) else "",
            f"Top Surface: {first_single(proj.get('top_surface_speed'))} mm/s" if first_single(proj.get("top_surface_speed")) else "",
            f"Bridge: {first_single(proj.get('bridge_speed'))} mm/s" if first_single(proj.get("bridge_speed")) else "",
            f"Travel: {first_single(proj.get('travel_speed'))} mm/s" if first_single(proj.get("travel_speed")) else "",
        ]
        spd_lines = []
        spd_line = " | ".join(x for x in spd_bits if x)
        if spd_line:
            spd_lines.append(spd_line)
        acc_def = first_val(proj.get("default_acceleration"))
        acc_ow = first_val(proj.get("outer_wall_acceleration"))
        acc_trv = first_val(proj.get("travel_acceleration"))
        ret_len = first_val(proj.get("retraction_length"))
        zhop = first_val(proj.get("z_hop"))
        mot_bits = [
            f"Default Accel: {acc_def} mm/s²" if acc_def else "",
            f"Outer Accel: {acc_ow} mm/s²" if acc_ow else "",
            f"Travel Accel: {acc_trv} mm/s²" if acc_trv else "",
            f"Retraction: {ret_len} mm" if ret_len else "",
            f"Z-Hop: {zhop} mm" if zhop and zhop != "0" else "",
        ]
        mot_line = " | ".join(x for x in mot_bits if x)
        if mot_line:
            spd_lines.append(mot_line)
        if spd_lines:
            sections.append("[Speeds & Motion]\n" + "\n".join(spd_lines))

        # 5. Supports & Adhesion
        adh = []
        sup = first_single(proj.get("enable_support"))
        stype = first_single(proj.get("support_type"))
        sstyle = first_single(proj.get("support_style"))
        sangle = first_single(proj.get("support_threshold_angle"))
        splate = first_single(proj.get("support_on_build_plate_only"))
        if sup in ("1", "true", "True"):
            s_desc = f"Supports: On ({stype}" + (f", {sstyle}" if sstyle else "") + ")"
            if sangle:
                s_desc += f" | Threshold: {sangle}°"
            if splate in ("1", "true", "True"):
                s_desc += " | Build Plate Only"
            adh.append(s_desc)
        elif sup in ("0", "false", "False"):
            adh.append("Supports: Off")

        brim = first_single(proj.get("brim_type"))
        bwidth = first_single(proj.get("brim_width"))
        skirt = first_single(proj.get("skirt_loops"))
        adh_bits = [
            (f"Brim: {brim} ({bwidth} mm)" if bwidth and brim not in ("", "no_brim") else f"Brim: {brim}") if brim else "",
            f"Skirt Loops: {skirt}" if skirt and skirt != "0" else "",
        ]
        adh_line = " | ".join(x for x in adh_bits if x)
        if adh_line:
            adh.append(adh_line)
        if adh:
            sections.append("[Supports & Adhesion]\n" + "\n".join(adh))

        # 6. Modified from Default
        mod_blocks = []
        diff_list = proj.get("different_settings_to_system")
        if isinstance(diff_list, list):
            total_scopes = len(diff_list)
            for idx, raw_keys in enumerate(diff_list):
                if not isinstance(raw_keys, str) or not raw_keys.strip():
                    continue
                is_printer = total_scopes >= 2 and idx == total_scopes - 1
                if idx == 0:
                    scope = "Process"
                elif is_printer:
                    scope = "Printer"
                else:
                    scope = f"Filament {idx}"
                scope_items = []
                for key in (k.strip() for k in raw_keys.split(";")):
                    if not key or key not in proj or proj[key] is None:
                        continue
                    raw_val = proj[key]
                    if idx >= 1 and not is_printer and isinstance(raw_val, list):
                        fil_idx = idx - 1
                        val = str(raw_val[fil_idx]).strip() if fil_idx < len(raw_val) else first_val(raw_val)
                    else:
                        val = first_val(raw_val)
                    if not val:
                        continue
                    label = key.replace("_", " ").title()
                    scope_items.append(f"  {label}: {val}")
                if scope_items:
                    mod_blocks.append(f"{scope}:\n" + "\n".join(scope_items))
        if mod_blocks:
            sections.append("[Modified from Default]\n" + "\n".join(mod_blocks))
        else:
            sections.append("[Modified from Default]\nNone (default profile)")

        return "\n\n".join(sections), sliced_weight
    except Exception as exc:
        print(f"Slicer settings parse skipped: {exc}", file=sys.stderr)
        return "", 0.0


def ha_get(path, timeout=20):
    req = urllib.request.Request(f"{HA_URL}{path}", headers={"Authorization": f"Bearer {HA_TOKEN}"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read(), resp.headers.get_content_type()


def _ha_get_with_retry(path, timeout=20, attempts=3, retry_delay=1.5):
    last_exc = None
    for idx in range(max(1, attempts)):
        try:
            return ha_get(path, timeout=timeout)
        except (OSError, urllib.error.URLError, http.client.HTTPException, TimeoutError) as exc:
            last_exc = exc
            if idx < attempts - 1:
                time.sleep(retry_delay * (idx + 1))
    raise last_exc


def _extract_plate_index(gcode_file):
    """Extract 1-based plate index from a Bambu gcode_filename (e.g. /data/Metadata/plate_2.gcode)."""
    s = str(gcode_file or "")
    m = re.search(r"plate[_-]?(\d+)", s, re.IGNORECASE)
    if m:
        try:
            val = int(m.group(1))
            if val > 0:
                return val
        except ValueError:
            pass
    return None


def _is_internal_calibration(task, gcode_file, print_type):
    gf = str(gcode_file or "")
    pt = str(print_type or "").strip().lower()
    tn = str(task or "").strip()
    return gf.startswith("/usr/etc/print/") or (pt == "system" and tn.endswith(".gcode") and "calibrate" in tn.lower())


def _append_review_note(existing: str, reason: str) -> str:
    msg = f"Needs review: {reason}" if not str(reason or "").startswith("Needs review:") else str(reason)
    cur = str(existing or "").strip()
    if msg in cur:
        return cur
    return f"{cur} | {msg}" if cur else msg


def ha_post(path, payload):
    req = urllib.request.Request(
        f"{HA_URL}{path}",
        data=json.dumps(payload).encode("utf-8"),
        method="POST",
        headers={"Authorization": f"Bearer {HA_TOKEN}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.read()


def format_seconds(total_seconds):
    secs = max(0, int(round(total_seconds)))
    h, rem = divmod(secs, 3600)
    m, s = divmod(rem, 60)
    return f"{h}h {m}m" if h > 0 else (f"{m}m" if m > 0 else f"{s}s")


def _parse_iso_ts(raw):
    if not raw or raw in ("unknown", "unavailable", "None"):
        return None
    try:
        dt = datetime.datetime.fromisoformat(str(raw).strip())
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.timestamp()
    except ValueError:
        return None


def _last_logged_x2d_end_ts(db_path=None):
    """Return finished_at epoch of the latest logged X2D print, or None."""
    path = pathlib.Path(db_path) if db_path else _resolve_prints_db()
    if path.is_file():
        try:
            with contextlib.closing(sqlite3.connect(str(path), timeout=5)) as con:
                cols = {r[1] for r in con.execute("PRAGMA table_info(prints)").fetchall()}
                if cols:
                    where = "WHERE coalesce(printer_id, 'x2d') = 'x2d' AND finished_at != ''" if "printer_id" in cols else "WHERE finished_at != ''"
                    row = con.execute(f"SELECT finished_at FROM prints {where} ORDER BY id DESC LIMIT 1").fetchone()
                    if row and row[0]:
                        ts = _parse_iso_ts(row[0])
                        if ts is not None:
                            return ts
        except sqlite3.Error as exc:
            print(f"[log_print] last logged end lookup skipped: {exc}", file=sys.stderr)
    return None


def get_timing(find_state, task="", status="Success", is_retro=False, last_end_ts=None):
    """Return (duration_str, start_ts, end_ts) for the current/latest print."""
    now = time.time()
    sensor_start_ts = _parse_iso_ts(find_state("sensor", "start_time", "")["state"])
    sensor_end_ts = _parse_iso_ts(find_state("sensor", "end_time", "")["state"])

    marker_ts = None
    if START_MARKER.exists():
        try:
            v = float(START_MARKER.read_text().strip())
            if 0 < (now - v) < 7 * 86400:
                marker_ts = v
        except ValueError:
            pass

    prev_end = last_end_ts if last_end_ts is not None else _last_logged_x2d_end_ts()
    if not is_retro and prev_end is not None:
        if marker_ts is not None and marker_ts <= prev_end:
            marker_ts = None
        if sensor_start_ts is not None and sensor_start_ts <= prev_end:
            sensor_start_ts = None

    start_ts = None
    if marker_ts and sensor_start_ts:
        if abs(marker_ts - sensor_start_ts) <= 600:
            start_ts = marker_ts
        elif sensor_start_ts < marker_ts:
            if prev_end is None or sensor_start_ts > prev_end:
                start_ts = sensor_start_ts
            else:
                start_ts = marker_ts
        else:
            start_ts = sensor_start_ts
    else:
        start_ts = marker_ts or sensor_start_ts

    if not start_ts:
        return "", None, now

    end_ts = now
    if status == "Success" and sensor_end_ts and start_ts < sensor_end_ts <= (now + 120):
        if is_retro or (now - sensor_end_ts) > 180:
            end_ts = sensor_end_ts
    elif is_retro and DEDUP_FILE.exists():
        try:
            prev = json.loads(DEDUP_FILE.read_text())
            prev_ts = float(prev.get("ts", 0))
            if prev.get("task") == task and start_ts < prev_ts <= now:
                end_ts = prev_ts
        except (OSError, ValueError, TypeError):
            pass

    delta = end_ts - start_ts
    return (format_seconds(delta) if delta > 0 else ""), start_ts, end_ts


def fetch_camera_frame(eid, attempts=4, retry_delay=2.5, prev_hash=None, deadline=None):
    last_exc = None
    for idx in range(attempts):
        if deadline is not None:
            left = deadline - time.monotonic()
            if left <= 0.25:
                break
            req_timeout = max(0.5, min(6.0, left))
        else:
            req_timeout = 6.0
        try:
            img_bytes, ctype = ha_get(f"/api/camera_proxy/{eid}", timeout=req_timeout)
            if img_bytes and len(img_bytes) >= 500:
                if prev_hash and hashlib.sha256(img_bytes).hexdigest() == prev_hash:
                    last_exc = RuntimeError("Camera returned stale frame matching previous snapshot")
                else:
                    return img_bytes, ctype
        except Exception as exc:
            last_exc = exc
        if idx < attempts - 1:
            wait_s = retry_delay
            if deadline is not None:
                wait_s = min(retry_delay, max(0.0, deadline - time.monotonic()))
                if wait_s <= 0.05:
                    break
            time.sleep(wait_s)
    if last_exc:
        raise last_exc
    return b"", ""


def capture_chamber_photo(states, safe_name, stamp, dry_run=False, deadline=None):
    """Save a chamber snapshot within a strict time budget; returns its path or None."""
    # C-9: if camera switch is off, skip slow retries immediately
    cam_sw = str((states.get(f"switch.{PRINTER_PREFIX}_camera") or {}).get("state") or "").strip().lower()
    if cam_sw == "off":
        print("[log_print] camera switch is off; skipping finish photo", file=sys.stderr)
        return None

    light_eid = f"light.{PRINTER_PREFIX}_chamber_light"
    light_was_off = states.get(light_eid, {}).get("state") == "off"
    turned_light_on = False

    cands = [("camera", eid, obj) for eid, obj in states.items() if eid.startswith(f"camera.{PRINTER_PREFIX}")]
    cands += [
        ("image", eid, obj)
        for eid, obj in states.items()
        if eid.startswith(f"image.{PRINTER_PREFIX}") and not any(s in eid for s in ("cover_image", "pick_image"))
    ]
    if not cands:
        return None

    prev_hash = None
    latest_path = SNAPSHOT_DIR / "latest.jpg"
    if latest_path.exists():
        try:
            prev_hash = hashlib.sha256(latest_path.read_bytes()).hexdigest()
        except Exception:
            prev_hash = None

    own_budget = 10.0 if dry_run else 26.0
    cam_deadline = time.monotonic() + own_budget
    if deadline is not None:
        cam_deadline = min(cam_deadline, deadline)
    try:
        if not dry_run:
            if light_was_off and (cam_deadline - time.monotonic()) > 6.0:
                try:
                    ha_post("/api/services/light/turn_on", {"entity_id": light_eid})
                    turned_light_on = True
                    time.sleep(min(2.0, max(0.0, cam_deadline - time.monotonic() - 4.0)))
                except Exception as exc:
                    print(f"Chamber light turn_on skipped: {exc}", file=sys.stderr)
            # Wake RTSPS stream and wait for its buffer + toolhead parking to settle after print finish
            if cands[0][0] == "camera" and (cam_deadline - time.monotonic()) > 8.0:
                try:
                    ha_get(f"/api/camera_proxy/{cands[0][1]}", timeout=min(6.0, max(1.0, cam_deadline - time.monotonic() - 2.0)))
                except (OSError, urllib.error.URLError, ValueError) as exc:
                    print(f"[log_print] camera wake-up failed: {exc}", file=sys.stderr)
                if (cam_deadline - time.monotonic()) > 9.0:
                    time.sleep(min(8.0, max(0.0, cam_deadline - time.monotonic() - 8.0)))
                if (cam_deadline - time.monotonic()) > 6.0:
                    try:
                        ha_get(f"/api/camera_proxy/{cands[0][1]}", timeout=min(5.0, max(1.0, cam_deadline - time.monotonic() - 1.0)))
                    except (OSError, urllib.error.URLError, ValueError) as exc:
                        print(f"[log_print] camera prime failed: {exc}", file=sys.stderr)
                    if (cam_deadline - time.monotonic()) > 2.5:
                        time.sleep(min(1.5, max(0.0, cam_deadline - time.monotonic() - 1.5)))

        for kind, eid, obj in cands:
            rem = cam_deadline - time.monotonic()
            if rem <= 0.5:
                print("Camera snapshot time budget exceeded; logging print without chamber photo.", file=sys.stderr)
                break
            try:
                if kind == "camera":
                    img_bytes, ctype = fetch_camera_frame(
                        eid, attempts=(1 if dry_run else 2), retry_delay=2.0, prev_hash=prev_hash, deadline=cam_deadline
                    )
                else:
                    pic = obj.get("attributes", {}).get("entity_picture")
                    if not pic:
                        continue
                    img_bytes, ctype = ha_get(pic, timeout=min(6.0, max(0.5, rem)))
                    if prev_hash and img_bytes and hashlib.sha256(img_bytes).hexdigest() == prev_hash:
                        print(f"Camera image {eid} returned stale frame matching previous snapshot", file=sys.stderr)
                        continue
                if not img_bytes or len(img_bytes) < 500:
                    continue
                ext = "jpg" if "jpeg" in ctype or "jpg" in ctype else "png"
                ctype = "image/jpeg" if ext == "jpg" else "image/png"
                if dry_run:
                    print(f"[dry-run] Would save chamber snapshot ({len(img_bytes)} bytes) from {eid}")
                    return None
                SNAPSHOT_DIR.mkdir(parents=True, exist_ok=True)
                snap_path = SNAPSHOT_DIR / f"{stamp}_{safe_name}.{ext}"
                snap_path.write_bytes(img_bytes)
                latest_path.write_bytes(img_bytes)
                return snap_path
            except Exception as exc:
                print(f"Camera snapshot attempt failed on {eid}: {exc}", file=sys.stderr)
        return None
    finally:
        if turned_light_on:
            try:
                ha_post("/api/services/light/turn_off", {"entity_id": light_eid})
            except (OSError, urllib.error.URLError, ValueError) as exc:
                print(f"[log_print] failed turning off chamber light: {exc}", file=sys.stderr)

def parse_extruder_details(raw_3mf, plate_index=None):
    """Returns (left_g, right_g, used_left, used_right, per_fil_grams, ambiguous) for printed plate."""
    if not raw_3mf:
        return 0.0, 0.0, False, False, [], False
    try:
        with zipfile.ZipFile(io.BytesIO(raw_3mf)) as zf:
            if "Metadata/slice_info.config" not in zf.namelist():
                return 0.0, 0.0, False, False, [], False
            root = ET.fromstring(_read_zip_member(zf, "Metadata/slice_info.config").decode("utf-8", errors="ignore"))
        plate_el, ambiguous = _select_plate_element(root, plate_index)
        if ambiguous or plate_el is None:
            return 0.0, 0.0, False, False, [], ambiguous
        group_to_side = {}
        used_left = False
        used_right = False
        for nz in plate_el.findall("./nozzle"):
            nid = nz.get("id", "")
            ext_id = nz.get("extruder_id", "")
            if ext_id == "1":
                group_to_side[nid] = "left"
                used_left = True
            elif ext_id in ("0", "2"):
                group_to_side[nid] = "right"
                used_right = True
        fmap_raw = ""
        for m in plate_el.findall("./metadata"):
            if m.attrib.get("key") == "filament_maps":
                fmap_raw = m.attrib.get("value", "")
                break
        fmap = fmap_raw.split() if fmap_raw else []
        left_g = 0.0
        right_g = 0.0
        per_fil = []
        for fil in plate_el.findall("./filament"):
            try:
                ug = float(fil.get("used_g", 0) or 0)
            except (ValueError, TypeError):
                ug = 0.0
            gid = fil.get("group_id", "")
            fid = str(fil.get("id", "") or "").strip()
            side = group_to_side.get(gid)
            if not side and fmap:
                try:
                    fidx = int(fid or "1") - 1
                    if 0 <= fidx < len(fmap):
                        side = "right" if fmap[fidx] in ("0", "2") else "left"
                except ValueError:
                    pass
            if side == "right":
                right_g += ug
                if ug > 0:
                    used_right = True
                per_fil.append((fid, "right", round(ug, 2)))
            else:
                left_g += ug
                if ug > 0:
                    used_left = True
                per_fil.append((fid, "left", round(ug, 2)))
        return round(left_g, 2), round(right_g, 2), used_left, used_right, per_fil, False
    except Exception:
        return 0.0, 0.0, False, False, [], False


def parse_extruder_weights(raw_3mf, plate_index=None):
    """Returns (left_g, right_g, used_left, used_right) from .3mf slice_info.config."""
    lg, rg, ul, ur, _, _ = parse_extruder_details(raw_3mf, plate_index=plate_index)
    return lg, rg, ul, ur

def fetch_spoolman_spools():
    """Fetch spools from Spoolman, active first then archived (returns [] on error).

    Archived spools are included as a fallback so a roll that was archived
    mid-print (e.g. it ran past 0 g) still resolves for filament IDs, names,
    costs and K-values. Active spools sort first so a stale archived spool that
    kept its tray location can never shadow the roll currently loaded.
    """
    spoolman_url = ENV.get("SPOOLMAN_URL", "http://127.0.0.1:7912").rstrip("/")
    try:
        req = urllib.request.Request(f"{spoolman_url}/api/v1/spool?allow_archived=true")
        with urllib.request.urlopen(req, timeout=5) as r:
            data = json.loads(r.read().decode("utf-8"))
        return sorted(data, key=lambda sp: bool(sp.get("archived")))
    except Exception:
        return []


def _parse_extra_float(extra, key):
    raw = (extra or {}).get(key)
    if raw is None or raw == "":
        return None
    try:
        val = json.loads(raw) if isinstance(raw, str) else raw
        if val is None or val == "":
            return None
        return round(float(val), 4)
    except Exception:
        return None


def _parse_extra_str(extra, key):
    raw = (extra or {}).get(key)
    if raw is None or raw == "":
        return ""
    try:
        val = json.loads(raw) if isinstance(raw, str) else raw
        return str(val).strip() if val is not None else ""
    except (ValueError, TypeError):
        return str(raw).strip().strip('"')


def _parse_extra_json(extra, key):
    raw = (extra or {}).get(key)
    if not raw:
        return {}
    val = raw
    for _ in range(2):
        if isinstance(val, dict):
            return val
        if isinstance(val, str):
            try:
                val = json.loads(val)
            except (ValueError, TypeError):
                return {}
        else:
            return {}
    return val if isinstance(val, dict) else {}


def extract_spool_calibration(spool, extruder):
    """Extract calibration snapshot for a single spool on the given extruder side."""
    side = "right" if extruder == "right" else "left"
    fil = (spool or {}).get("filament") or {}
    extra = fil.get("extra") if isinstance(fil.get("extra"), dict) else {}
    k_key = f"k_value_{side}"
    f_key = f"flow_rate_{side}"
    n_key = f"pa_nozzle_{side}"
    k_val = _parse_extra_float(extra, k_key)
    flow_val = _parse_extra_float(extra, f_key)
    pa_nozzle = _parse_extra_str(extra, n_key) or _parse_extra_str(extra, "pa_nozzle")
    pa_cal_at = _parse_extra_str(extra, "pa_calibrated_at")
    raw_meta = _parse_extra_json(extra, "pa_updated_meta")
    cal_meta = {}
    for out_k, src_k in (("k_value", k_key), ("flow_rate", f_key), ("pa_nozzle", n_key)):
        ts = str(raw_meta.get(src_k) or "").strip()
        if ts:
            cal_meta[out_k] = ts
    return {
        "k_value": "" if k_val is None else str(k_val),
        "flow_rate": "" if flow_val is None else str(flow_val),
        "pa_nozzle": pa_nozzle,
        "pa_calibrated_at": pa_cal_at,
        "cal_meta": json.dumps(cal_meta, separators=(",", ":")) if cal_meta else "",
    }


def detect_flow_cal_mode(find_state):
    """Return 'auto' if current_stage planned_stages includes extrusion flow calibration, else ''."""
    st = find_state("sensor", "current_stage", "") or {}
    attrs = st.get("attributes") or {}
    planned = attrs.get("planned_stages") or []
    cur = str(st.get("state") or "").strip().lower()
    stages = {cur}
    if isinstance(planned, (list, tuple)):
        stages.update(str(s or "").strip().lower() for s in planned)
    if "calibrating_extrusion_flow" in stages or "calibrating_extrusion" in stages:
        return "auto"
    return ""


def _is_valid_ams_unit(val):
    if val is None:
        return True
    try:
        return 0 <= int(val) < 16
    except (ValueError, TypeError):
        return False


def _active_left_tray_num(find_state):
    tray_num = None
    act_obj = find_state("sensor", "active_tray", "")
    act_state = str(act_obj.get("state") or "").strip().lower()
    act_attrs = act_obj.get("attributes") or {}
    if act_state not in ("", "none", "unknown", "unavailable") and act_attrs.get("tray_index") is not None and _is_valid_ams_unit(act_attrs.get("ams_index", 0)):
        try:
            t = int(act_attrs["tray_index"]) + 1
            if 1 <= t <= 16:
                tray_num = t
        except (ValueError, TypeError):
            pass
    if tray_num is None:
        ams_map = (find_state("sensor", "task_name", "").get("attributes") or {}).get("ams_mapping") or []
        if isinstance(ams_map, list):
            for entry in ams_map:
                if isinstance(entry, dict) and entry.get("tray") is not None and _is_valid_ams_unit(entry.get("ams")):
                    try:
                        t = int(entry["tray"]) + 1
                        if 1 <= t <= 16:
                            tray_num = t
                            break
                    except (ValueError, TypeError):
                        pass
    return tray_num


def _find_spool_for_tray(spools, loc_substr):
    """Find the Spoolman spool assigned to an X2D tray, preferring SpoolmanSync extra.active_tray."""
    sub = loc_substr.lower()
    sub_us = sub.replace(" ", "_")
    # Pass 1: authoritative SpoolmanSync extra.active_tray
    for s in spools:
        tray = str((s.get("extra") or {}).get("active_tray") or "").strip('"').lower()
        if not tray:
            continue
        if sub_us in tray or (sub in ("external 2", "externalspool2") and ("externalspool2" in tray or "external_2" in tray)):
            return s
    # Pass 2: fallback to Spoolman location substring only for spools without conflicting active_tray
    for s in spools:
        tray = str((s.get("extra") or {}).get("active_tray") or "").strip('"').lower()
        if tray:
            continue
        loc = str(s.get("location") or "").lower()
        if sub in loc:
            return s
    return None


try:
    from spool_format import (
        format_filament_name as _format_filament_name,
        spool_cost_per_gram as _shared_spool_cpg,
    )
except ImportError:
    _dir = os.path.dirname(os.path.abspath(__file__))
    if _dir not in sys.path:
        sys.path.insert(0, _dir)
    from spool_format import (
        format_filament_name as _format_filament_name,
        spool_cost_per_gram as _shared_spool_cpg,
    )


def resolve_used_spool_rows(
    states,
    find_state,
    spools,
    used_left: bool,
    used_right: bool,
    left_w: float = 0.0,
    right_w: float = 0.0,
    filament_grams_hints: list | None = None,
) -> tuple[str, str, str, list[dict]]:
    """Return index-aligned (filament_ids, filament_names, spool_ids, spool_rows) for all spools used."""
    slot_entries = []  # list of (loc_substr, slot_key, extruder, tray_grams_hint)
    if used_left:
        pw_attrs = find_state("sensor", "print_weight", "").get("attributes") or {}
        left_slots = []
        for k, v in pw_attrs.items():
            m = re.search(r"tray\s*(\d+)", str(k), re.IGNORECASE)
            if m:
                try:
                    gv = float(v)
                    if gv > 0:
                        tnum = int(m.group(1))
                        left_slots.append((f"tray {tnum}", f"tray_{tnum}", "left", gv))
                except (ValueError, TypeError):
                    pass
        if not left_slots:
            ams_map = (find_state("sensor", "task_name", "").get("attributes") or {}).get("ams_mapping") or []
            hint_by_pos = {}
            if filament_grams_hints:
                for pos_i, h_item in enumerate(filament_grams_hints):
                    if isinstance(h_item, tuple) and len(h_item) == 3:
                        h_fid, h_side, h_g = h_item
                        if h_side != "left":
                            continue
                        try:
                            idx_key = int(h_fid) - 1 if h_fid else pos_i
                        except ValueError:
                            idx_key = pos_i
                        hint_by_pos[idx_key] = float(h_g or 0.0)
            if isinstance(ams_map, list):
                slot_idx_map = {}
                for m_idx, entry in enumerate(ams_map):
                    if isinstance(entry, dict) and entry.get("tray") is not None and _is_valid_ams_unit(entry.get("ams")):
                        try:
                            t = int(entry["tray"]) + 1
                            sk = f"tray_{t}"
                            g_h = float(hint_by_pos.get(m_idx, 0.0))
                            if 1 <= t <= 16:
                                if sk in slot_idx_map:
                                    si = slot_idx_map[sk]
                                    prev_t = left_slots[si]
                                    left_slots[si] = (prev_t[0], prev_t[1], prev_t[2], round(prev_t[3] + g_h, 2))
                                else:
                                    slot_idx_map[sk] = len(left_slots)
                                    left_slots.append((f"tray {t}", sk, "left", round(g_h, 2)))
                        except (ValueError, TypeError):
                            pass
        if not left_slots:
            tray_num = _active_left_tray_num(find_state)
            if tray_num:
                left_slots.append((f"tray {tray_num}", f"tray_{tray_num}", "left", 0.0))
            else:
                left_slots.append(("external 1", "external_1", "left", 0.0))
        slot_entries.extend(left_slots)

    if used_right:
        slot_entries.append(("external 2", "external_2", "right", float(right_w or 0.0)))

    matched = []
    seen_spool_keys = set()
    for sub, slot_key, extr, g_hint in slot_entries:
        s = _find_spool_for_tray(spools, sub)
        if not s and extr == "right":
            s = _find_spool_for_tray(spools, "externalspool2")
        if s is not None:
            sid_raw = s.get("id")
            dedup_k = f"spool:{sid_raw}" if sid_raw is not None else f"slot:{slot_key}"
        else:
            dedup_k = f"slot:{slot_key}"
        if dedup_k in seen_spool_keys:
            continue
        seen_spool_keys.add(dedup_k)
        matched.append((s, slot_key, extr, g_hint))

    left_matched = [m for m in matched if m[2] == "left"]
    left_hint_sum = sum(m[3] for m in left_matched if m[3] > 0)

    ids, names, spool_ids, rows = [], [], [], []
    for seq, (s, slot_key, extr, g_hint) in enumerate(matched):
        if s is None:
            # CAP-8: keep unmapped slot with spool_id=None so mapped spools are never overcharged
            if slot_key.startswith("tray_"):
                tray_obj = find_state("sensor", f"ams_1_{slot_key}", "") or {}
            elif slot_key == "external_2":
                tray_obj = find_state("sensor", "externalspool2_external_spool", "") or {}
            else:
                tray_obj = {}
            t_attrs = tray_obj.get("attributes") or {}
            t_mat = str(t_attrs.get("type") or "").strip().upper() or ""
            t_col = str(t_attrs.get("color") or "").strip().lstrip("#")[:6].upper()
            t_label = slot_key.replace("_", " ").title()
            t_name = str(t_attrs.get("name") or "").strip()
            cname = f"Unmapped {t_label}" + (f" ({t_name or t_mat})" if (t_name or t_mat) else "")
            sid_int = None
            fid_int = None
            mat = t_mat or "PLA"
            chex = t_col
        else:
            sid_int = int(s["id"]) if s.get("id") is not None and str(s.get("id")).isdigit() else None
            fil = s.get("filament") or {}
            fid_raw = fil.get("id")
            fid_int = int(fid_raw) if fid_raw is not None and str(fid_raw).isdigit() else None
            cname = _format_filament_name(fil) or f"Spool #{sid_int or seq + 1}"
            mat = str(fil.get("material") or "").strip().upper() or "PLA"
            chex = str(fil.get("color_hex") or "").strip().lstrip("#")[:6].upper()
        if extr == "right":
            grams = round(float(right_w or g_hint or 0.0), 2)
        elif left_hint_sum > 0 and g_hint > 0 and left_w > 0:
            grams = round(float(left_w) * (g_hint / left_hint_sum), 2)
        elif left_matched:
            grams = round(float(left_w or 0.0) / len(left_matched), 2)
        else:
            grams = 0.0

        ids.append(str(fid_int) if fid_int is not None else "")
        names.append(cname)
        if sid_int is not None:
            spool_ids.append(str(sid_int))
        cal = extract_spool_calibration(s, extr) if s is not None else {}
        rows.append({
            "seq": seq,
            "spool_id": sid_int,
            "filament_id": fid_int,
            "filament_name": cname,
            "material": mat,
            "color_hex": f"#{chex}" if len(chex) == 6 else "",
            "slot_key": slot_key,
            "extruder": extr,
            "grams": grams,
            **cal,
        })

    clean_ids = ", ".join(x for x in ids if x) if len([x for x in ids if x]) == len(rows) else ", ".join(dict.fromkeys(x for x in ids if x))
    return clean_ids, ", ".join(names), ", ".join(spool_ids), rows


def lookup_used_filaments(states, find_state, spools, used_left, used_right):
    """Return index-aligned (filament_ids, filament_names, spool_ids) strings for all Spoolman spools used."""
    fids, fnames, sids, _ = resolve_used_spool_rows(states, find_state, spools, used_left, used_right)
    return fids, fnames, sids


def lookup_k_values(states, find_state, spools):
    """Return (left_k, right_k) from Spoolman filament extra fields (or HA k_value fallback)."""
    tray_num = _active_left_tray_num(find_state)
    left_substr = f"tray {tray_num}" if tray_num else "external 1"

    def find_spool_k(loc_substr, extra_key):
        s = _find_spool_for_tray(spools, loc_substr)
        if s:
            return _parse_extra_float((s.get("filament") or {}).get("extra"), extra_key)
        return None

    left_k = find_spool_k(left_substr, "k_value_left")
    right_k = find_spool_k("external 2", "k_value_right") or find_spool_k("externalspool2", "k_value_right")

    if left_k is None:
        raw = (find_state("sensor", "active_tray", "").get("attributes") or {}).get("k_value")
        if raw is not None:
            try:
                left_k = round(float(raw), 4)
            except (ValueError, TypeError):
                pass
    if right_k is None:
        raw = (find_state("sensor", "externalspool2_external_spool", "").get("attributes") or {}).get("k_value")
        if raw is not None:
            try:
                right_k = round(float(raw), 4)
            except (ValueError, TypeError):
                pass
    return left_k, right_k


def estimate_filament_cost(states, find_state, weight, left_w, right_w, spools=None):
    """Estimate USD filament cost from Spoolman spool/filament prices ($18/kg fallback)."""
    DEFAULT_CPG = 0.018
    if spools is None:
        spools = fetch_spoolman_spools()

    def spool_cpg(sp):
        return _shared_spool_cpg(sp)

    def lookup_cpg(substr):
        return spool_cpg(_find_spool_for_tray(spools, substr))

    # Multi-tray weighted left cost if HA print_weight reports per-tray grams
    pw_attrs = find_state("sensor", "print_weight", "").get("attributes") or {}
    tray_grams = []
    for k, v in pw_attrs.items():
        m = re.search(r"tray\s*(\d+)", str(k), re.IGNORECASE)
        if m:
            try:
                gv = float(v)
                if gv > 0:
                    tray_grams.append((f"tray {m.group(1)}", gv))
            except (ValueError, TypeError):
                pass

    if tray_grams:
        tot_tg = sum(g for _, g in tray_grams)
        left_cpg = sum(lookup_cpg(ts) * (g / tot_tg) for ts, g in tray_grams) if tot_tg > 0 else DEFAULT_CPG
    else:
        tray_num = _active_left_tray_num(find_state)
        left_cpg = lookup_cpg(f"tray {tray_num}") if tray_num else lookup_cpg("external 1")

    right_cpg = spool_cpg(_find_spool_for_tray(spools, "external 2") or _find_spool_for_tray(spools, "externalspool2"))

    if left_w > 0 or right_w > 0:
        return round(left_w * left_cpg + right_w * right_cpg, 2)
    return round(weight * left_cpg, 2)


def build_raw_telemetry(states):
    """Build a compact JSON-serializable dict of relevant X2D & nozzle HA entities."""
    snap = {}
    for eid, obj in sorted(states.items()):
        if PRINTER_PREFIX in eid or eid in ("input_select.x2d_left_nozzle", "input_select.x2d_right_nozzle"):
            if eid.startswith(("image.", "camera.")):
                continue
            attrs = {}
            for k, v in (obj.get("attributes") or {}).items():
                if k in ("entity_picture", "access_token", "options", "friendly_name", "icon", "device_class", "state_class"):
                    continue
                attrs[k] = v
            entry = {"s": obj.get("state")}
            if attrs:
                entry["a"] = attrs
            snap[eid] = entry
    return snap


def build_nozzle_summary(find_state):
    active = str(find_state("sensor", "active_nozzle", "")["state"]).strip().lower()
    if active in ("left", "right"):
        dia = str(find_state("sensor", f"{active}_nozzle_size", "")["state"]).strip()
        ntype = str(find_state("sensor", f"{active}_nozzle_type", "")["state"]).strip().replace("_", " ").title()
        bits = [active.title(), f"{dia} mm" if dia and dia not in ("unknown", "unavailable") else ""]
        base = " ".join(b for b in bits if b)
        return f"{base} ({ntype})" if ntype and ntype.lower() not in ("unknown", "unavailable") else base
    dia = str(find_state("sensor", "nozzle_size", "")["state"]).strip()
    return f"{dia} mm" if dia and dia not in ("unknown", "unavailable") else ""


def compute_weight_and_notes(find_state, status, planned_weight):
    if status == "Success" or planned_weight <= 0:
        return round(planned_weight, 2), ""

    prog_raw = find_state("sensor", "print_progress", "")["state"]
    cur_l_raw = find_state("sensor", "current_layer", "")["state"]
    tot_l_raw = find_state("sensor", "total_layer_count", "")["state"]

    ratio = None
    pct_display = None
    try:
        prog = float(prog_raw)
        if 0.0 <= prog <= 100.0:
            ratio = prog / 100.0
            pct_display = int(round(prog))
    except (ValueError, TypeError):
        pass

    layer_str = ""
    try:
        cur_l = int(float(cur_l_raw))
        tot_l = int(float(tot_l_raw))
        if tot_l > 0 and 0 <= cur_l <= tot_l:
            layer_str = f", layer {cur_l}/{tot_l}"
            if ratio is None or (ratio == 0.0 and cur_l > 0):
                ratio = cur_l / tot_l
                pct_display = int(round(ratio * 100))
    except (ValueError, TypeError):
        pass

    if ratio is None:
        return round(planned_weight, 2), ""

    est_weight = round(planned_weight * ratio, 2)
    note = f"{status} at {pct_display}%{layer_str} ({planned_weight:.2f}g sliced total)"
    return est_weight, note


def extract_skipped_objects_note(find_state) -> str:
    """Detect mid-print skipped/excluded objects from HA sensors and format an actionable note."""
    sk_st = find_state("sensor", "skipped_objects", "0") or {}
    pr_st = find_state("sensor", "printable_objects", "0") or {}
    sk_attrs = sk_st.get("attributes") or {}
    pr_attrs = pr_st.get("attributes") or {}

    def _extract_names(raw_objs) -> list[str]:
        out: list[str] = []
        if isinstance(raw_objs, dict):
            for k, v in raw_objs.items():
                if isinstance(v, dict):
                    cand = str(v.get("name") or v.get("identify_id") or k).strip()
                elif isinstance(v, str) and v.strip():
                    cand = v.strip()
                else:
                    cand = str(k).strip()
                if cand and cand not in out:
                    out.append(cand)
        elif isinstance(raw_objs, (list, tuple, set)):
            for item in raw_objs:
                if isinstance(item, dict):
                    cand = str(item.get("name") or item.get("id") or "").strip()
                else:
                    cand = str(item or "").strip()
                if cand and cand not in out:
                    out.append(cand)
        return out

    skipped_names = _extract_names(sk_attrs.get("objects"))
    printable_names = _extract_names(pr_attrs.get("objects"))

    try:
        skipped_cnt = int(float(sk_st.get("state") or 0))
    except (ValueError, TypeError):
        skipped_cnt = 0
    if skipped_cnt <= 0 and skipped_names:
        skipped_cnt = len(skipped_names)
    if skipped_cnt <= 0:
        return ""

    try:
        total_cnt = int(float(pr_st.get("state") or 0))
    except (ValueError, TypeError):
        total_cnt = 0
    if total_cnt <= 0 and printable_names:
        total_cnt = len(printable_names)

    cnt_lbl = f"{skipped_cnt}/{total_cnt}" if (total_cnt >= skipped_cnt and total_cnt > 0) else str(skipped_cnt)
    noun = "object" if skipped_cnt == 1 else "objects"
    if skipped_names:
        shown = skipped_names[:4]
        extra = f" +{len(skipped_names) - 4} more" if len(skipped_names) > 4 else ""
        names_sfx = f" ({', '.join(shown)}{extra})"
    else:
        names_sfx = ""
    return (
        f"⚠ Skipped {cnt_lbl} {noun} mid-print{names_sfx} — "
        f"full plate weight deducted; edit weight in Print Log to credit Spoolman"
    )


def _resolve_prints_db() -> pathlib.Path:
    for cand in (
        pathlib.Path(os.environ.get("PRINTS_DB_PATH", "/data/db/prints.db")),
        SCRIPT_DIR.parent / "files/db/prints.db",
    ):
        if cand.parent.exists():
            return cand
    return pathlib.Path("/data/db/prints.db")


_PRINTS_SCHEMA_MOD = None


def _load_prints_schema():
    global _PRINTS_SCHEMA_MOD
    if _PRINTS_SCHEMA_MOD is None:
        schema_path = SCRIPT_DIR / "prints_schema.py"
        spec = importlib.util.spec_from_file_location("prints_schema", schema_path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _PRINTS_SCHEMA_MOD = mod
    return _PRINTS_SCHEMA_MOD


def _bed_categories(text: str) -> set[str]:
    s = str(text or "").strip().lower().replace("_", " ")
    if not s or s in ("unknown", "unavailable"):
        return set()
    cats: set[str] = set()
    if "textured" in s:
        cats.add("textured")
    if "smooth" in s or "high temp" in s or "hot plate" in s:
        cats.add("smooth")
    if any(k in s for k in ("cool", "supertack", "glacier", "frostbite", "cryogrip")):
        cats.add("cool")
    if "engineering" in s:
        cats.add("engineering")
    return cats


def _detect_hardware_mismatch_note(
    conn: sqlite3.Connection,
    bed_raw: str,
    l_hw_size: str,
    r_hw_size: str,
    used_left: bool,
    used_right: bool,
) -> str:
    """Compare printer-reported bed type & nozzle sizes against installed hardware_items."""
    ps_mod = _load_prints_schema()
    inst = ps_mod.resolve_installed_hardware_full(conn, "x2d")
    msgs: list[str] = []
    plate = inst.get("plate")
    if plate and bed_raw:
        hw_cats = _bed_categories(bed_raw)
        exp_cats = _bed_categories(plate.get("slicer_bed_type") or plate.get("name") or "")
        if hw_cats and exp_cats and not (hw_cats & exp_cats):
            clean_bed = bed_raw.replace("_", " ").title()
            msgs.append(f"plate sliced as {clean_bed} vs installed {plate['name']}")
    if used_left and l_hw_size and l_hw_size not in ("unknown", "unavailable"):
        ln = inst.get("left")
        if ln:
            sel_sz = ln.get("nozzle_size_mm") or ""
            if (sel_sz and sel_sz != l_hw_size) or (not sel_sz and f"{l_hw_size}mm" not in ln["name"]):
                msgs.append(f"left nozzle reported {l_hw_size}mm vs installed {ln['name']}")
    if used_right and r_hw_size and r_hw_size not in ("unknown", "unavailable"):
        rn = inst.get("right")
        if rn:
            sel_sz = rn.get("nozzle_size_mm") or ""
            if (sel_sz and sel_sz != r_hw_size) or (not sel_sz and f"{r_hw_size}mm" not in rn["name"]):
                msgs.append(f"right nozzle reported {r_hw_size}mm vs installed {rn['name']}")
    return f"Hardware mismatch: {'; '.join(msgs)}" if msgs else ""


def _ensure_prints_schema(conn: sqlite3.Connection) -> None:
    _load_prints_schema().ensure_schema(conn)


def format_used_spool_remaining(spools: list, spool_ids: str, filament_ids: str) -> str:
    """Format remaining grams for the physical spool(s) used, falling back to non-archived filament matches."""
    rem_bits = []
    used_sids = [x.strip() for x in str(spool_ids or "").split(",") if x.strip()]
    by_sid = {str(sp.get("id")): sp for sp in (spools or []) if sp.get("id") is not None}
    for sid in used_sids:
        sp = by_sid.get(sid)
        if sp and sp.get("remaining_weight") is not None:
            try:
                rem_bits.append(f"#{sid}: {float(sp['remaining_weight']):.1f}g left")
            except (ValueError, TypeError):
                pass
    if not rem_bits:
        used_fids = {x.strip() for x in str(filament_ids or "").split(",") if x.strip()}
        for sp in (spools or []):
            if sp.get("archived"):
                continue
            fid_s = str((sp.get("filament") or {}).get("id") or "")
            if fid_s in used_fids and sp.get("remaining_weight") is not None:
                try:
                    rem_bits.append(f"{float(sp['remaining_weight']):.1f}g left")
                except (ValueError, TypeError):
                    pass
    return ", ".join(rem_bits[:3])


def build_run_key(find_state, start_ts: float | None, task: str) -> str:
    """Build a unique per-run dedupe token from job/subtask ID and run start timestamp."""
    job_id = ""
    for suffix in ("task_name", "print_status"):
        attrs = (find_state("sensor", suffix, "") or {}).get("attributes") or {}
        for k in ("subtask_id", "job_id", "task_id", "project_id"):
            val = str(attrs.get(k) or "").strip()
            if val and val not in ("0", "unknown", "unavailable", "None"):
                job_id = val
                break
        if job_id:
            break
    slug = re.sub(r"[^A-Za-z0-9_-]+", "_", str(task or "").strip()).strip("_")[:48] or "job"
    if start_ts and start_ts > 0:
        return f"run:{int(round(float(start_ts)))}:{job_id or slug}"
    if job_id:
        return f"job:{job_id}:{slug}"
    return ""


def _write_print_spools_rows(conn: sqlite3.Connection, print_id: int, spool_rows: list[dict] | None) -> None:
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if "print_spools" not in tables:
        return
    conn.execute("DELETE FROM print_spools WHERE print_id = ?", (int(print_id),))
    if not spool_rows:
        return
    ps_cols = {r[1] for r in conn.execute("PRAGMA table_info(print_spools)").fetchall()}
    has_cal = {"k_value", "flow_rate", "pa_nozzle", "pa_calibrated_at", "cal_meta"}.issubset(ps_cols)
    if has_cal:
        conn.executemany(
            """
            INSERT INTO print_spools (
                print_id, seq, spool_id, filament_id, filament_name,
                material, color_hex, slot_key, extruder, grams,
                k_value, flow_rate, pa_nozzle, pa_calibrated_at, cal_meta
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            [
                (
                    int(print_id),
                    int(r.get("seq", idx)),
                    r.get("spool_id"),
                    r.get("filament_id"),
                    str(r.get("filament_name") or ""),
                    str(r.get("material") or ""),
                    str(r.get("color_hex") or ""),
                    str(r.get("slot_key") or ""),
                    str(r.get("extruder") or ""),
                    round(float(r.get("grams") or 0.0), 2),
                    str(r.get("k_value") or ""),
                    str(r.get("flow_rate") or ""),
                    str(r.get("pa_nozzle") or ""),
                    str(r.get("pa_calibrated_at") or ""),
                    str(r.get("cal_meta") or ""),
                )
                for idx, r in enumerate(spool_rows)
            ],
        )
    else:
        conn.executemany(
            """
            INSERT INTO print_spools (
                print_id, seq, spool_id, filament_id, filament_name,
                material, color_hex, slot_key, extruder, grams
            ) VALUES (?,?,?,?,?,?,?,?,?,?)
            """,
            [
                (
                    int(print_id),
                    int(r.get("seq", idx)),
                    r.get("spool_id"),
                    r.get("filament_id"),
                    str(r.get("filament_name") or ""),
                    str(r.get("material") or ""),
                    str(r.get("color_hex") or ""),
                    str(r.get("slot_key") or ""),
                    str(r.get("extruder") or ""),
                    round(float(r.get("grams") or 0.0), 2),
                )
                for idx, r in enumerate(spool_rows)
            ],
        )


def _insert_sqlite_print(
    record: dict,
    cover_bytes: bytes | None = None,
    snap_file: pathlib.Path | None = None,
    run_key: str = "",
    spool_rows: list[dict] | None = None,
) -> int:
    db_path = _resolve_prints_db()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with contextlib.closing(sqlite3.connect(str(db_path), timeout=15)) as conn:
        _ensure_prints_schema(conn)
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
        cols = {r[1] for r in conn.execute("PRAGMA table_info(prints)").fetchall()}
        has_rk = "run_key" in cols
        has_hw = {"plate_id", "left_nozzle_id", "right_nozzle_id"}.issubset(cols)
        plate_id = None
        left_noz_id = None
        right_noz_id = None
        bed_val = str(record.get("Bed Type") or "")
        l_noz_val = str(record.get("Left Nozzle") or "")
        r_noz_val = str(record.get("Right Nozzle") or "")
        if has_hw:
            ps_mod = _load_prints_schema()
            inst = ps_mod.resolve_installed_hardware(conn, "x2d")
            if "plate" in inst:
                plate_id, bed_val = inst["plate"]
                record["Bed Type"] = bed_val
            if l_noz_val:
                left_noz_id = ps_mod.match_hardware_id(conn, "nozzle", "x2d", l_noz_val)
                if left_noz_id is None and "left" in inst:
                    left_noz_id, l_noz_val = inst["left"]
                    record["Left Nozzle"] = l_noz_val
            if r_noz_val:
                right_noz_id = ps_mod.match_hardware_id(conn, "nozzle", "x2d", r_noz_val)
                if right_noz_id is None and "right" in inst:
                    right_noz_id, r_noz_val = inst["right"]
                    record["Right Nozzle"] = r_noz_val
            # Flag hardware mismatch in Notes if printer bed/nozzle disagreed with installed inventory
            mm_note = _detect_hardware_mismatch_note(
                conn,
                str(record.get("_raw_bed_type") or ""),
                str(record.get("_raw_left_nozzle_size") or ""),
                str(record.get("_raw_right_nozzle_size") or ""),
                bool(l_noz_val),
                bool(r_noz_val),
            )
            if mm_note and mm_note not in str(record.get("Notes") or ""):
                cur_notes = str(record.get("Notes") or "").strip()
                record["Notes"] = f"{cur_notes} | {mm_note}" if cur_notes else mm_note
        if has_rk:
            cur = conn.execute("""
                INSERT INTO prints (
                    print_name, status, started_at, finished_at, duration,
                    filament, filament_id, spool_id, filament_weight_g, filament_cost,
                    bed_type, left_nozzle, right_nozzle, left_weight_g, right_weight_g,
                    left_k_value, right_k_value, tags, notes, slicer_settings,
                    raw_telemetry, cover_file, snapshot_file, run_key, created_at, updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, (
                str(record.get("Print Name") or ""),
                str(record.get("Status") or ""),
                str(record.get("Started At") or ""),
                str(record.get("Finished At") or ""),
                str(record.get("Duration") or ""),
                str(record.get("Filament") or ""),
                str(record.get("Filament ID") or ""),
                str(record.get("Spool ID") or ""),
                float(record.get("Filament Weight (g)") or 0.0),
                float(record.get("Filament Cost ($)") or 0.0),
                bed_val,
                l_noz_val,
                r_noz_val,
                float(record.get("Left Weight (g)") or 0.0),
                float(record.get("Right Weight (g)") or 0.0),
                "" if record.get("Left K-Value") is None else str(record.get("Left K-Value")),
                "" if record.get("Right K-Value") is None else str(record.get("Right K-Value")),
                str(record.get("Tags") or ""),
                str(record.get("Notes") or ""),
                str(record.get("Slicer Settings") or ""),
                str(record.get("Raw Telemetry") or ""),
                "",
                snap_file.name if snap_file else "",
                str(run_key or ""),
                now_iso,
                now_iso,
            ))
            if has_hw:
                conn.execute(
                    "UPDATE prints SET plate_id = ?, left_nozzle_id = ?, right_nozzle_id = ? WHERE id = ?",
                    (plate_id, left_noz_id, right_noz_id, int(cur.lastrowid)),
                )
        else:
            cur = conn.execute("""
                INSERT INTO prints (
                    print_name, status, started_at, finished_at, duration,
                    filament, filament_id, spool_id, filament_weight_g, filament_cost,
                    bed_type, left_nozzle, right_nozzle, left_weight_g, right_weight_g,
                    left_k_value, right_k_value, tags, notes, slicer_settings,
                    raw_telemetry, cover_file, snapshot_file, created_at, updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, (
                str(record.get("Print Name") or ""),
                str(record.get("Status") or ""),
                str(record.get("Started At") or ""),
                str(record.get("Finished At") or ""),
                str(record.get("Duration") or ""),
                str(record.get("Filament") or ""),
                str(record.get("Filament ID") or ""),
                str(record.get("Spool ID") or ""),
                float(record.get("Filament Weight (g)") or 0.0),
                float(record.get("Filament Cost ($)") or 0.0),
                str(record.get("Bed Type") or ""),
                str(record.get("Left Nozzle") or ""),
                str(record.get("Right Nozzle") or ""),
                float(record.get("Left Weight (g)") or 0.0),
                float(record.get("Right Weight (g)") or 0.0),
                "" if record.get("Left K-Value") is None else str(record.get("Left K-Value")),
                "" if record.get("Right K-Value") is None else str(record.get("Right K-Value")),
                str(record.get("Tags") or ""),
                str(record.get("Notes") or ""),
                str(record.get("Slicer Settings") or ""),
                str(record.get("Raw Telemetry") or ""),
                "",
                snap_file.name if snap_file else "",
                now_iso,
                now_iso,
            ))
        new_id = int(cur.lastrowid)
        cal_updates = []
        cal_vals = []
        for col, rkey in (
            ("left_flow_rate", "Left Flow Rate"),
            ("right_flow_rate", "Right Flow Rate"),
            ("pa_calibrated_at", "PA Calibrated"),
            ("flow_cal_mode", "Flow Cal Mode"),
        ):
            if col in cols:
                cal_updates.append(f"{col} = ?")
                v = record.get(rkey)
                cal_vals.append("" if v is None else str(v))
        if cal_updates:
            cal_vals.append(new_id)
            conn.execute(f"UPDATE prints SET {', '.join(cal_updates)} WHERE id = ?", cal_vals)
        _write_print_spools_rows(conn, new_id, spool_rows)
        if cover_bytes and len(cover_bytes) > 200:
            covers_dir = SNAPSHOT_DIR / "covers"
            covers_dir.mkdir(parents=True, exist_ok=True)
            (covers_dir / f"{new_id}.png").write_bytes(cover_bytes)
            conn.execute("UPDATE prints SET cover_file = ? WHERE id = ?", (f"covers/{new_id}.png", new_id))
        conn.commit()
    return new_id


def _write_print_events_rows(conn: sqlite3.Connection, print_id: int, event_rows: list[dict] | None) -> None:
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if "print_events" not in tables:
        return
    conn.execute("DELETE FROM print_events WHERE print_id = ?", (int(print_id),))
    if not event_rows:
        return
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    conn.executemany(
        """
        INSERT INTO print_events (
            print_id, event_type, event_at, progress_pct, layer,
            from_slot, to_slot, from_spool_id, to_spool_id,
            hms_code, summary, details_json, created_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        [
            (
                int(print_id),
                str(r.get("event_type") or ""),
                str(r.get("event_at") or ""),
                r.get("progress_pct"),
                r.get("layer"),
                str(r.get("from_slot") or ""),
                str(r.get("to_slot") or ""),
                r.get("from_spool_id"),
                r.get("to_spool_id"),
                str(r.get("hms_code") or ""),
                str(r.get("summary") or ""),
                str(r.get("details_json") or ""),
                str(r.get("created_at") or now_iso),
            )
            for r in event_rows
        ],
    )


def _load_start_trays_snapshot(run_key: str) -> dict:
    """Return initial {slot_key: {spool_id, filament_id, name, material, color_hex}} from print_runs."""
    db_path = _resolve_prints_db()
    if not db_path.is_file():
        return {}
    try:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=5)) as conn:
            if not _has_print_runs_table(conn):
                return {}
            row = None
            if run_key:
                row = conn.execute(
                    "SELECT spool_snapshot FROM print_runs WHERE printer_id = 'x2d' AND run_key = ? ORDER BY id DESC LIMIT 1",
                    (run_key,),
                ).fetchone()
            if not row:
                row = conn.execute(
                    "SELECT spool_snapshot FROM print_runs WHERE printer_id = 'x2d' AND status = 'active' ORDER BY id DESC LIMIT 1"
                ).fetchone()
            if not row or not row[0]:
                return {}
            entries = json.loads(row[0])
            if isinstance(entries, list) and entries and isinstance(entries[0], dict):
                trays = entries[0].get("trays")
                if isinstance(trays, dict):
                    return trays
    except (sqlite3.Error, ValueError):
        return {}
    return {}


def _build_spool_row_for_slot(
    slot_key: str,
    grams: float,
    seq: int,
    spools: list,
    start_trays: dict,
    find_state,
) -> dict:
    """Resolve a single AMS/external slot into a print_spools row dict."""
    extr = "right" if slot_key == "external_2" else "left"
    sub = slot_key.replace("_", " ")
    s = _find_spool_for_tray(spools, sub)
    if not s and extr == "right":
        s = _find_spool_for_tray(spools, "externalspool2")
    if not s and isinstance(start_trays, dict):
        st_ent = start_trays.get(slot_key)
        if isinstance(st_ent, dict) and st_ent.get("spool_id") is not None:
            want_sid = str(st_ent["spool_id"])
            s = next((sp for sp in (spools or []) if str(sp.get("id")) == want_sid), None)
            if s is None:
                chex = str(st_ent.get("color_hex") or "").strip().lstrip("#")[:6].upper()
                return {
                    "seq": seq,
                    "spool_id": int(st_ent["spool_id"]) if str(st_ent["spool_id"]).isdigit() else None,
                    "filament_id": int(st_ent["filament_id"]) if str(st_ent.get("filament_id") or "").isdigit() else None,
                    "filament_name": str(st_ent.get("name") or f"Spool #{want_sid}"),
                    "material": str(st_ent.get("material") or "PLA").upper(),
                    "color_hex": f"#{chex}" if len(chex) == 6 else "",
                    "slot_key": slot_key,
                    "extruder": extr,
                    "grams": round(float(grams or 0.0), 2),
                }
    if s is None:
        tray_obj = find_state("sensor", f"ams_1_{slot_key}", "") if slot_key.startswith("tray_") else {}
        t_attrs = (tray_obj or {}).get("attributes") or {}
        t_mat = str(t_attrs.get("type") or "").strip().upper() or "PLA"
        t_col = str(t_attrs.get("color") or "").strip().lstrip("#")[:6].upper()
        t_label = slot_key.replace("_", " ").title()
        t_name = str(t_attrs.get("name") or "").strip()
        return {
            "seq": seq,
            "spool_id": None,
            "filament_id": None,
            "filament_name": f"Unmapped {t_label}" + (f" ({t_name or t_mat})" if (t_name or t_mat) else ""),
            "material": t_mat,
            "color_hex": f"#{t_col}" if len(t_col) == 6 else "",
            "slot_key": slot_key,
            "extruder": extr,
            "grams": round(float(grams or 0.0), 2),
        }
    sid_int = int(s["id"]) if s.get("id") is not None and str(s.get("id")).isdigit() else None
    fil = s.get("filament") or {}
    fid_raw = fil.get("id")
    fid_int = int(fid_raw) if fid_raw is not None and str(fid_raw).isdigit() else None
    cname = _format_filament_name(fil) or f"Spool #{sid_int or seq + 1}"
    mat = str(fil.get("material") or "").strip().upper() or "PLA"
    chex = str(fil.get("color_hex") or "").strip().lstrip("#")[:6].upper()
    cal = extract_spool_calibration(s, extr)
    return {
        "seq": seq,
        "spool_id": sid_int,
        "filament_id": fid_int,
        "filament_name": cname,
        "material": mat,
        "color_hex": f"#{chex}" if len(chex) == 6 else "",
        "slot_key": slot_key,
        "extruder": extr,
        "grams": round(float(grams or 0.0), 2),
        **cal,
    }


def _summarize_spool_rows(spool_rows: list[dict]) -> tuple[str, str, str]:
    ids = [str(r["filament_id"]) for r in spool_rows if r.get("filament_id") is not None]
    names = [str(r.get("filament_name") or "") for r in spool_rows if r.get("filament_name")]
    sids = [str(r["spool_id"]) for r in spool_rows if r.get("spool_id") is not None]
    clean_ids = ", ".join(ids) if len(ids) == len(spool_rows) else ", ".join(dict.fromkeys(ids))
    return clean_ids, ", ".join(names), ", ".join(sids)


def _estimate_cost_from_spool_rows(spool_rows: list[dict], spools: list) -> float:
    by_sid = {str(s.get("id")): s for s in (spools or []) if s.get("id") is not None}
    total = 0.0
    for r in spool_rows or []:
        g = float(r.get("grams") or 0.0)
        if g <= 0:
            continue
        sp = by_sid.get(str(r.get("spool_id"))) if r.get("spool_id") is not None else None
        total += g * _shared_spool_cpg(sp)
    return round(total, 2)


def _reconcile_ha_events_and_refills(
    archive: dict | None,
    start_ts: float | None,
    end_ts: float | None,
    spool_rows: list[dict],
    spools: list,
    start_trays: dict,
    find_state,
    final_progress_pct: float = 100.0,
) -> tuple[list[dict], list[dict], bool]:
    """Detect structured HA print events (AMS auto-refills & HMS) and split spool_rows if refilled."""
    if not archive or not start_ts or not end_ts:
        return spool_rows, [], False
    try:
        import ha_event_archive
    except ImportError as exc:
        print(f"[log_print] ha_event_archive unavailable: {exc}", file=sys.stderr)
        return spool_rows, [], False

    def _slot_spool_lookup(slot_key: str) -> int | None:
        if isinstance(start_trays, dict):
            ent = start_trays.get(slot_key)
            if isinstance(ent, dict) and ent.get("spool_id") is not None and str(ent["spool_id"]).isdigit():
                return int(ent["spool_id"])
        sub = slot_key.replace("_", " ")
        sp = _find_spool_for_tray(spools, sub)
        if sp and sp.get("id") is not None and str(sp["id"]).isdigit():
            return int(sp["id"])
        return None

    event_rows, refill_switches = ha_event_archive.detect_print_events_and_refills(
        archive,
        start_ts,
        end_ts,
        slot_spool_lookup=_slot_spool_lookup,
        tz=LOCAL_TZ,
    )
    if not refill_switches:
        return spool_rows, event_rows, False

    def _build_for_slot(slot_key: str, grams: float, seq: int) -> dict:
        return _build_spool_row_for_slot(slot_key, grams, seq, spools, start_trays, find_state)

    updated_rows = ha_event_archive.apply_refills_to_spool_rows(
        spool_rows,
        refill_switches,
        archive,
        build_row_for_slot=_build_for_slot,
        final_progress_pct=final_progress_pct,
    )
    return updated_rows, event_rows, True


def _update_sqlite_enrichment(
    print_id: int,
    record: dict,
    cover_bytes: bytes | None,
    snap_file: pathlib.Path | None,
    spool_rows: list[dict] | None,
    expected_updated_at: str | None = None,
    event_rows: list[dict] | None = None,
) -> None:
    db_path = _resolve_prints_db()
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    cover_rel = ""
    if cover_bytes and len(cover_bytes) > 200:
        covers_dir = SNAPSHOT_DIR / "covers"
        covers_dir.mkdir(parents=True, exist_ok=True)
        (covers_dir / f"{print_id}.png").write_bytes(cover_bytes)
        cover_rel = f"covers/{print_id}.png"
    snap_rel = snap_file.name if (snap_file and snap_file.exists()) else ""
    ha_log_str = str(record.get("HA Event Log") or "")

    with contextlib.closing(sqlite3.connect(str(db_path), timeout=15)) as conn:
        pcols = {r[1] for r in conn.execute("PRAGMA table_info(prints)").fetchall()}
        if expected_updated_at is not None:
            row_u = conn.execute("SELECT updated_at FROM prints WHERE id = ?", (int(print_id),)).fetchone()
            if row_u and str(row_u[0] or "") != str(expected_updated_at):
                # User edited this row while enrichment ran: only fill non-editable artifacts
                conn.execute(
                    """
                    UPDATE prints
                    SET slicer_settings = CASE WHEN slicer_settings = '' THEN ? ELSE slicer_settings END,
                        cover_file = CASE WHEN ? != '' THEN ? ELSE cover_file END,
                        snapshot_file = CASE WHEN ? != '' THEN ? ELSE snapshot_file END
                    WHERE id = ?
                    """,
                    (
                        str(record.get("Slicer Settings") or ""),
                        cover_rel, cover_rel,
                        snap_rel, snap_rel,
                        int(print_id),
                    ),
                )
                if ha_log_str and "ha_event_log" in pcols:
                    conn.execute(
                        "UPDATE prints SET ha_event_log = CASE WHEN ha_event_log = '' THEN ? ELSE ha_event_log END WHERE id = ?",
                        (ha_log_str, int(print_id)),
                    )
                if event_rows:
                    _write_print_events_rows(conn, print_id, event_rows)
                conn.commit()
                print(f"[log_print] preserved user edit on Id={print_id}; updated artifacts only")
                return
        conn.execute(
            """
            UPDATE prints
            SET filament = ?, filament_id = ?, spool_id = ?,
                filament_weight_g = ?, filament_cost = ?,
                left_nozzle = ?, right_nozzle = ?,
                left_weight_g = ?, right_weight_g = ?,
                left_k_value = ?, right_k_value = ?,
                notes = ?, slicer_settings = ?,
                cover_file = CASE WHEN ? != '' THEN ? ELSE cover_file END,
                snapshot_file = CASE WHEN ? != '' THEN ? ELSE snapshot_file END,
                updated_at = ?
            WHERE id = ?
            """,
            (
                str(record.get("Filament") or ""),
                str(record.get("Filament ID") or ""),
                str(record.get("Spool ID") or ""),
                float(record.get("Filament Weight (g)") or 0.0),
                float(record.get("Filament Cost ($)") or 0.0),
                str(record.get("Left Nozzle") or ""),
                str(record.get("Right Nozzle") or ""),
                float(record.get("Left Weight (g)") or 0.0),
                float(record.get("Right Weight (g)") or 0.0),
                "" if record.get("Left K-Value") is None else str(record.get("Left K-Value")),
                "" if record.get("Right K-Value") is None else str(record.get("Right K-Value")),
                str(record.get("Notes") or ""),
                str(record.get("Slicer Settings") or ""),
                cover_rel, cover_rel,
                snap_rel, snap_rel,
                now_iso,
                int(print_id),
            ),
        )
        u_cols = {r[1] for r in conn.execute("PRAGMA table_info(prints)").fetchall()}
        if {"left_nozzle_id", "right_nozzle_id"}.issubset(u_cols):
            ps_mod = _load_prints_schema()
            l_id_u = ps_mod.match_hardware_id(conn, "nozzle", "x2d", str(record.get("Left Nozzle") or ""))
            r_id_u = ps_mod.match_hardware_id(conn, "nozzle", "x2d", str(record.get("Right Nozzle") or ""))
            conn.execute(
                "UPDATE prints SET left_nozzle_id = ?, right_nozzle_id = ? WHERE id = ?",
                (l_id_u, r_id_u, int(print_id)),
            )
        cal_updates = []
        cal_vals = []
        for col, rkey in (
            ("left_flow_rate", "Left Flow Rate"),
            ("right_flow_rate", "Right Flow Rate"),
            ("pa_calibrated_at", "PA Calibrated"),
            ("flow_cal_mode", "Flow Cal Mode"),
        ):
            if col in pcols:
                cal_updates.append(f"{col} = ?")
                v = record.get(rkey)
                cal_vals.append("" if v is None else str(v))
        if ha_log_str and "ha_event_log" in pcols:
            cal_updates.append("ha_event_log = ?")
            cal_vals.append(ha_log_str)
        if cal_updates:
            cal_vals.append(int(print_id))
            conn.execute(f"UPDATE prints SET {', '.join(cal_updates)} WHERE id = ?", cal_vals)
        _write_print_spools_rows(conn, print_id, spool_rows)
        if event_rows is not None:
            _write_print_events_rows(conn, print_id, event_rows)
        conn.commit()


def _update_sqlite_artifacts(print_id: int, cover_bytes: bytes | None, snap_file: pathlib.Path | None) -> None:
    """Save cover/snapshot filenames only; never touches user-editable columns or print_spools."""
    cover_rel = ""
    if cover_bytes and len(cover_bytes) > 200:
        covers_dir = SNAPSHOT_DIR / "covers"
        covers_dir.mkdir(parents=True, exist_ok=True)
        (covers_dir / f"{print_id}.png").write_bytes(cover_bytes)
        cover_rel = f"covers/{print_id}.png"
    snap_rel = snap_file.name if (snap_file and snap_file.exists()) else ""
    if not cover_rel and not snap_rel:
        return
    with contextlib.closing(sqlite3.connect(str(_resolve_prints_db()), timeout=15)) as conn:
        conn.execute(
            """
            UPDATE prints
            SET cover_file = CASE WHEN ? != '' THEN ? ELSE cover_file END,
                snapshot_file = CASE WHEN ? != '' THEN ? ELSE snapshot_file END
            WHERE id = ?
            """,
            (cover_rel, cover_rel, snap_rel, snap_rel, int(print_id)),
        )
        conn.commit()


def _finalize_print_pauses(print_id: int, run_key: str, started_iso: str, finished_iso: str) -> None:
    """11E.4: close pauses still open at print end (ended_paused) and link the run's pauses to print_id."""
    try:
        import remote_triage
    except ImportError as exc:
        print(f"[log_print] pause tracking unavailable: {exc}", file=sys.stderr)
        return
    try:
        with contextlib.closing(sqlite3.connect(str(_resolve_prints_db()), timeout=15)) as conn:
            closed = remote_triage.close_open_pauses(conn, None, end_reason="ended_paused")
            linked = remote_triage.link_pauses_to_print(conn, print_id, run_key, started_iso, finished_iso)
        if closed or linked:
            print(f"Pause log: closed {closed} open, linked {linked} pause(s) to Id={print_id}")
    except sqlite3.Error as exc:
        print(f"[log_print] warning: pause linking failed for Id={print_id}: {exc}", file=sys.stderr)


def resolve_final_status(requested_status: str, find_state) -> str:
    """Reclassify Bambu 'Failed' -> 'Cancelled' when telemetry indicates user abort.

    Bambu printers emit MQTT gcode_state=FAILED on user cancellation rather than
    running->idle. Reclassify when print_error reports 0500_400E / 'cancelled',
    or when both print_error and hms_errors are off (manual stop with no fault).
    """
    if requested_status != "Failed":
        return requested_status
    pe = find_state("binary_sensor", "print_error", "") or {}
    hms = find_state("binary_sensor", "hms_errors", "") or {}
    pe_state = str(pe.get("state", "")).strip().lower()
    pe_attrs = pe.get("attributes") or {}
    pe_code = str(pe_attrs.get("code", "")).strip().upper()
    pe_msg = str(pe_attrs.get("error", "")).strip().lower()
    hms_state = str(hms.get("state", "")).strip().lower()
    try:
        hms_count = int((hms.get("attributes") or {}).get("Count", 0) or 0)
    except (ValueError, TypeError):
        hms_count = 0
    if pe_code == "0500_400E" or "cancel" in pe_msg:
        return "Cancelled"
    if pe_state == "off" and hms_state == "off" and hms_count == 0:
        return "Cancelled"
    return requested_status


def _make_find_state(states: dict):
    def find_state(domain, suffix, default=""):
        exact = f"{domain}.{PRINTER_PREFIX}_{suffix}"
        if exact in states:
            return states[exact]
        for eid, obj in states.items():
            if eid.startswith(f"{domain}.{PRINTER_PREFIX}") and eid.endswith(suffix):
                return obj
        return {"state": default, "attributes": {}}
    return find_state


def _has_print_runs_table(conn: sqlite3.Connection) -> bool:
    return bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='print_runs'").fetchone())


def _snapshot_trays(spools: list) -> dict:
    snap = {}
    for slot_key, substr in (
        ("tray_1", "tray 1"),
        ("tray_2", "tray 2"),
        ("tray_3", "tray 3"),
        ("tray_4", "tray 4"),
        ("external_2", "external 2"),
    ):
        sp = _find_spool_for_tray(spools, substr)
        if not sp and slot_key == "external_2":
            sp = _find_spool_for_tray(spools, "externalspool2")
        if sp:
            fil = sp.get("filament") or {}
            snap[slot_key] = {
                "spool_id": sp.get("id"),
                "filament_id": fil.get("id"),
                "name": _format_filament_name(fil),
                "material": str(fil.get("material") or "").strip().upper(),
                "color_hex": str(fil.get("color_hex") or "").strip(),
                "remaining_g": round(float(sp.get("remaining_weight") or 0), 2),
            }
    return snap


def _merge_spool_snapshot(raw_json: str, trays: dict, progress_pct: float | None, now_iso: str) -> str:
    try:
        entries = json.loads(raw_json) if raw_json else []
        if not isinstance(entries, list):
            entries = []
    except ValueError:
        entries = []
    if not entries or entries[-1].get("trays") != trays:
        entries.append({"at": now_iso, "progress": progress_pct, "trays": trays})
    return json.dumps(entries, separators=(",", ":"))


def _insert_sqlite_print_with_retry(record, cover_bytes=None, snap_file=None, run_key="", spool_rows=None, attempts=4):
    last_exc = None
    for idx in range(max(1, attempts)):
        try:
            return _insert_sqlite_print(record, cover_bytes=cover_bytes, snap_file=snap_file, run_key=run_key, spool_rows=spool_rows)
        except sqlite3.OperationalError as exc:
            last_exc = exc
            if idx < attempts - 1 and any(w in str(exc).lower() for w in ("locked", "busy")):
                time.sleep(0.5 * (idx + 1))
                continue
            raise
    raise last_exc


def _apply_mid_print_spool_swaps(
    spool_rows: list[dict],
    run_key: str,
    current_spools: list,
    final_progress_pct: float = 100.0,
) -> tuple[list[dict], list[str], bool]:
    """Auto-split spool_rows when a slot swapped spools mid-print (e.g. filament runout).

    Returns (updated_spool_rows, swap_descriptions, did_split).
    """
    db_path = _resolve_prints_db()
    if not db_path.is_file():
        return spool_rows, [], False
    entries = []
    pause_pct = None
    try:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=5)) as conn:
            if not _has_print_runs_table(conn):
                return spool_rows, [], False
            row = None
            if run_key:
                row = conn.execute(
                    "SELECT spool_snapshot FROM print_runs WHERE printer_id = 'x2d' AND run_key = ? ORDER BY id DESC LIMIT 1",
                    (run_key,),
                ).fetchone()
            if not row:
                row = conn.execute(
                    "SELECT spool_snapshot FROM print_runs WHERE printer_id = 'x2d' AND status = 'active' ORDER BY id DESC LIMIT 1"
                ).fetchone()
            if row and row[0]:
                parsed = json.loads(row[0])
                if isinstance(parsed, list):
                    entries = parsed
            if run_key and conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='print_pauses'").fetchone():
                pr = conn.execute(
                    "SELECT progress_pct FROM print_pauses WHERE run_key = ? AND progress_pct > 0 ORDER BY id DESC LIMIT 1",
                    (run_key,),
                ).fetchone()
                if pr and pr[0] is not None:
                    pause_pct = float(pr[0])
    except (sqlite3.Error, ValueError):
        return spool_rows, [], False

    if not entries:
        return spool_rows, [], False

    cur_trays = _snapshot_trays(current_spools)
    first_trays = entries[0].get("trays") or {}
    all_keys = set(first_trays.keys()) | set(cur_trays.keys())
    for e in entries[1:]:
        all_keys |= set((e.get("trays") or {}).keys())

    swap_map: dict[str, tuple[dict, dict, float | None]] = {}
    descs: list[str] = []
    for sk in sorted(all_keys):
        seq_meta: list[dict] = []
        swap_prog: float | None = None
        for e in entries:
            tm = (e.get("trays") or {}).get(sk)
            sid = tm.get("spool_id") if isinstance(tm, dict) else None
            if sid is not None and (not seq_meta or seq_meta[-1].get("spool_id") != sid):
                if seq_meta and e.get("progress") is not None:
                    try:
                        swap_prog = float(e.get("progress"))
                    except (TypeError, ValueError):
                        pass
                seq_meta.append(tm)
        cm = cur_trays.get(sk)
        csid = cm.get("spool_id") if isinstance(cm, dict) else None
        if csid is not None and (not seq_meta or seq_meta[-1].get("spool_id") != csid):
            seq_meta.append(cm)
        if len(seq_meta) >= 2:
            swap_map[sk] = (seq_meta[0], seq_meta[-1], swap_prog if swap_prog is not None else pause_pct)

    if not swap_map:
        return spool_rows, [], False

    spools_by_id = {s.get("id"): s for s in (current_spools or []) if s.get("id") is not None}
    updated: list[dict] = []
    did_split = False
    for r in spool_rows:
        sk = str(r.get("slot_key") or "")
        total_g = float(r.get("grams") or 0)
        if sk not in swap_map or total_g <= 0.2:
            updated.append(r)
            continue
        old_meta, new_meta, prog_at_swap = swap_map[sk]
        old_sid = old_meta.get("spool_id")
        new_sid = new_meta.get("spool_id")
        # Priority 1: exact runout remainder recorded on the old spool at print start
        old_start_rem = old_meta.get("remaining_g")
        old_g = None
        if isinstance(old_start_rem, (int, float)) and 0.1 <= float(old_start_rem) < total_g - 0.1:
            old_g = round(float(old_start_rem), 2)
        # Priority 2: pause/snapshot progress percentage when the swap happened
        if old_g is None and prog_at_swap is not None and 0 < prog_at_swap < max(1.0, final_progress_pct):
            frac = max(0.05, min(0.95, prog_at_swap / max(1.0, final_progress_pct)))
            old_g = round(total_g * frac, 2)
        if old_g is None:
            old_g = round(total_g * 0.5, 2)
        new_g = round(max(0.01, total_g - old_g), 2)

        old_sp = spools_by_id.get(old_sid) or {}
        old_fil = old_sp.get("filament") or {}
        old_col = str(old_meta.get("color_hex") or old_fil.get("color_hex") or r.get("color_hex") or "").strip()
        if old_col and not old_col.startswith("#"):
            old_col = f"#{old_col}"
        old_row = dict(r)
        old_row.update({
            "spool_id": old_sid,
            "filament_id": old_meta.get("filament_id") or old_fil.get("id"),
            "filament_name": old_meta.get("name") or _format_filament_name(old_fil) or r.get("filament_name") or "",
            "material": old_meta.get("material") or str(old_fil.get("material") or r.get("material") or "").strip().upper(),
            "color_hex": old_col or r.get("color_hex") or "",
            "grams": old_g,
        })
        new_row = dict(r)
        new_row["grams"] = new_g
        updated.append(old_row)
        updated.append(new_row)
        did_split = True
        descs.append(f"{sk} (#{old_sid} {old_g}g -> #{new_sid} {new_g}g)")

    if not did_split:
        for sk, (om, nm, _) in swap_map.items():
            descs.append(f"{sk} (#{om.get('spool_id')} -> #{nm.get('spool_id')})")
    return updated, descs, did_split


def _detect_mid_print_spool_swaps(run_key: str, current_spools: list) -> list[str]:
    """Compare saved print_runs spool snapshots with finish-time spools; return swap descriptions."""
    db_path = _resolve_prints_db()
    if not db_path.is_file():
        return []
    try:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=5)) as conn:
            if not _has_print_runs_table(conn):
                return []
            row = None
            if run_key:
                row = conn.execute(
                    "SELECT spool_snapshot FROM print_runs WHERE printer_id = 'x2d' AND run_key = ? ORDER BY id DESC LIMIT 1",
                    (run_key,),
                ).fetchone()
            if not row:
                row = conn.execute(
                    "SELECT spool_snapshot FROM print_runs WHERE printer_id = 'x2d' AND status = 'active' ORDER BY id DESC LIMIT 1"
                ).fetchone()
            if not row or not row[0]:
                return []
            entries = json.loads(row[0])
            if not isinstance(entries, list) or not entries:
                return []
    except (sqlite3.Error, ValueError):
        return []

    cur_trays = _snapshot_trays(current_spools)
    swaps = []
    seen = set()
    first_trays = entries[0].get("trays") or {}
    all_keys = set(first_trays.keys()) | set(cur_trays.keys())
    for e in entries[1:]:
        all_keys |= set((e.get("trays") or {}).keys())
    for sk in sorted(all_keys):
        seq = []
        for e in entries:
            sid = (e.get("trays") or {}).get(sk, {}).get("spool_id")
            if sid is not None and (not seq or seq[-1] != sid):
                seq.append(sid)
        csid = cur_trays.get(sk, {}).get("spool_id")
        if csid is not None and (not seq or seq[-1] != csid):
            seq.append(csid)
        if len(seq) >= 2:
            desc = f"{sk} (" + " -> ".join(f"#{x}" for x in seq) + ")"
            if desc not in seen:
                seen.add(desc)
                swaps.append(desc)
    return swaps


def _mark_run_logged(run_key: str, print_id: int, status: str = "logged", needs_review: bool = False, review_reason: str = "") -> None:
    db_path = _resolve_prints_db()
    if not db_path.is_file():
        return
    now_iso = datetime.datetime.now(LOCAL_TZ).isoformat(timespec="seconds")
    try:
        with contextlib.closing(sqlite3.connect(str(db_path), timeout=15)) as conn:
            if not _has_print_runs_table(conn):
                return
            if run_key:
                cur = conn.execute(
                    "UPDATE print_runs SET status = ?, print_id = ?, needs_review = ?, review_reason = ?, updated_at = ? "
                    "WHERE printer_id = 'x2d' AND run_key = ? AND status = 'active'",
                    (status, int(print_id), 1 if needs_review else 0, review_reason, now_iso, run_key),
                )
                if cur.rowcount == 0:
                    conn.execute(
                        "UPDATE print_runs SET status = ?, print_id = ?, needs_review = ?, review_reason = ?, updated_at = ? "
                        "WHERE printer_id = 'x2d' AND status = 'active'",
                        (status, int(print_id), 1 if needs_review else 0, review_reason, now_iso),
                    )
            else:
                conn.execute(
                    "UPDATE print_runs SET status = ?, print_id = ?, needs_review = ?, review_reason = ?, updated_at = ? "
                    "WHERE printer_id = 'x2d' AND status = 'active'",
                    (status, int(print_id), 1 if needs_review else 0, review_reason, now_iso),
                )
            conn.commit()
    except sqlite3.Error as exc:
        print(f"[log_print] warning: failed updating print_runs: {exc}", file=sys.stderr)


def cmd_start() -> int:
    raw_states, _ = _ha_get_with_retry("/api/states")
    states = {item["entity_id"]: item for item in json.loads(raw_states.decode("utf-8"))}
    find_state = _make_find_state(states)
    gcode_file = _valid_sensor_text(find_state("sensor", "gcode_filename", "")["state"])
    gcode_dl = _valid_sensor_text(find_state("sensor", "gcode_file_downloaded", "")["state"])
    print_type = str(find_state("sensor", "print_type", "")["state"]).strip().lower()
    raw_task = _valid_sensor_text(find_state("sensor", "task_name", "")["state"])
    task = raw_task or gcode_dl or gcode_file or "Untitled Print"
    if _is_internal_calibration(task, gcode_file, print_type):
        print(f"[log_print] skipping print_runs start for internal calibration job: {task}")
        return 0

    now = time.time()
    now_iso = datetime.datetime.fromtimestamp(now, tz=LOCAL_TZ).isoformat(timespec="seconds")
    sensor_start_ts = _parse_iso_ts(find_state("sensor", "start_time", "")["state"])
    prev_end = _last_logged_x2d_end_ts()
    if sensor_start_ts and 0 < (now - sensor_start_ts) < 7 * 86400 and (prev_end is None or sensor_start_ts > prev_end):
        start_ts = sensor_start_ts
    else:
        start_ts = now
    cur_status = str(find_state("sensor", "print_status", "running")["state"] or "running").strip().lower()
    try:
        prog = float(find_state("sensor", "print_progress", "")["state"])
    except (ValueError, TypeError):
        prog = None
    plate_idx = _extract_plate_index(gcode_file)
    spools = fetch_spoolman_spools()
    trays_snap = _snapshot_trays(spools)

    db_path = _resolve_prints_db()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with contextlib.closing(sqlite3.connect(str(db_path), timeout=15)) as conn:
        _ensure_prints_schema(conn)
        active = conn.execute(
            "SELECT id, run_key, task_name, gcode_file, start_ts, spool_snapshot FROM print_runs "
            "WHERE printer_id = 'x2d' AND status = 'active' ORDER BY id DESC LIMIT 1"
        ).fetchone()
        if active:
            aid, a_rk, a_task, a_gf, a_sts, a_snap = active
            same_job = (
                (task and a_task and task.lower() == a_task.lower())
                or (gcode_file and a_gf and gcode_file == a_gf)
            )
            near_time = (not sensor_start_ts) or abs(float(a_sts or 0) - float(sensor_start_ts)) <= 600 or float(a_sts or 0) <= float(sensor_start_ts)
            if same_job and near_time and (now - float(a_sts or 0)) < 7 * 86400:
                merged = _merge_spool_snapshot(a_snap, trays_snap, prog, now_iso)
                conn.execute(
                    "UPDATE print_runs SET last_seen_at = ?, last_status = ?, last_progress = ?, spool_snapshot = ?, updated_at = ? WHERE id = ?",
                    (now_iso, cur_status, prog, merged, now_iso, aid),
                )
                conn.commit()
                START_MARKER.write_text(str(float(a_sts)))
                print(f"[log_print] kept active print_runs id={aid} (run_key={a_rk})")
                return 0
            conn.execute(
                "UPDATE print_runs SET status = 'abandoned', updated_at = ? WHERE id = ?",
                (now_iso, aid),
            )

        run_key = build_run_key(find_state, start_ts, task)
        started_iso = datetime.datetime.fromtimestamp(start_ts, tz=LOCAL_TZ).isoformat(timespec="seconds")
        snap_json = _merge_spool_snapshot("", trays_snap, prog, now_iso)
        cur = conn.execute(
            """INSERT INTO print_runs (
                printer_id, run_key, status, task_name, gcode_file, plate_index,
                started_at, start_ts, last_seen_at, last_status, last_progress,
                spool_snapshot, created_at, updated_at
            ) VALUES ('x2d', ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (run_key, task, gcode_file, plate_idx, started_iso, float(start_ts), now_iso, cur_status, prog, snap_json, now_iso, now_iso),
        )
        conn.commit()
        START_MARKER.write_text(str(float(start_ts)))
        print(f"[log_print] started print_runs id={cur.lastrowid} (run_key={run_key})")
    return 0


def cmd_reconcile() -> int:
    db_path = _resolve_prints_db()
    if not db_path.is_file():
        return 0
    raw_states, _ = _ha_get_with_retry("/api/states")
    states = {item["entity_id"]: item for item in json.loads(raw_states.decode("utf-8"))}
    find_state = _make_find_state(states)
    cur_status = str(find_state("sensor", "print_status", "")["state"] or "").strip().lower()
    cur_task = _valid_sensor_text(find_state("sensor", "task_name", "")["state"])
    sensor_end_ts = _parse_iso_ts(find_state("sensor", "end_time", "")["state"])
    try:
        cur_prog = float(find_state("sensor", "print_progress", "")["state"])
    except (ValueError, TypeError):
        cur_prog = None

    now = time.time()
    now_iso = datetime.datetime.fromtimestamp(now, tz=LOCAL_TZ).isoformat(timespec="seconds")

    with contextlib.closing(sqlite3.connect(str(db_path), timeout=15)) as conn:
        _ensure_prints_schema(conn)
        active_rows = conn.execute(
            "SELECT id, run_key, task_name, gcode_file, plate_index, started_at, start_ts, last_seen_at, last_progress, spool_snapshot "
            "FROM print_runs WHERE printer_id = 'x2d' AND status = 'active' ORDER BY id ASC"
        ).fetchall()
        if not active_rows:
            return 0

        for rid, r_rk, r_task, _r_gf, _r_plate, r_started_iso, r_start_ts, r_last_seen, r_last_prog, r_snap in active_rows:
            # 1. Check if already logged in prints table
            existing = None
            if r_rk:
                existing = conn.execute("SELECT id FROM prints WHERE run_key = ? LIMIT 1", (r_rk,)).fetchone()
            if existing:
                conn.execute(
                    "UPDATE print_runs SET status = 'logged', print_id = ?, updated_at = ? WHERE id = ?",
                    (int(existing[0]), now_iso, rid),
                )
                conn.commit()
                continue

            # 2. If printer is still busy, refresh heartbeat + spool snapshot
            if cur_status in ("running", "pause", "paused", "prepare", "slicing", "init"):
                spools = fetch_spoolman_spools()
                merged = _merge_spool_snapshot(r_snap, _snapshot_trays(spools), cur_prog, now_iso)
                conn.execute(
                    "UPDATE print_runs SET last_seen_at = ?, last_status = ?, last_progress = ?, spool_snapshot = ?, updated_at = ? WHERE id = ?",
                    (now_iso, cur_status, cur_prog, merged, now_iso, rid),
                )
                conn.commit()
                continue

            # 3. If telemetry is still unreachable, keep waiting
            if cur_status in ("unavailable", "offline", "unknown", ""):
                continue

            # 4. Printer is finish / failed / idle -> print ended during outage
            if cur_status in ("finish", "failed", "idle"):
                same_task = (not cur_task) or (r_task and cur_task.lower() == r_task.lower())
                reasons = ["recovered after outage"]
                if cur_status == "finish" and same_task:
                    inferred_status = "Success"
                elif cur_status == "failed" and same_task:
                    inferred_status = resolve_final_status("Failed", find_state)
                else:
                    inferred_status = "Failed"
                    reasons.append(f"printer returned {cur_status}")

                start_ts = float(r_start_ts or _parse_iso_ts(r_started_iso) or now)
                if same_task and sensor_end_ts and start_ts < sensor_end_ts <= (now + 120):
                    end_ts = sensor_end_ts
                else:
                    ls_ts = _parse_iso_ts(r_last_seen)
                    end_ts = ls_ts if (ls_ts and ls_ts > start_ts) else now
                    reasons.append("end time estimated")

                dur_str = format_seconds(max(0.0, end_ts - start_ts))
                started_iso = r_started_iso or datetime.datetime.fromtimestamp(start_ts, tz=LOCAL_TZ).isoformat(timespec="seconds")
                finished_iso = datetime.datetime.fromtimestamp(end_ts, tz=LOCAL_TZ).isoformat(timespec="seconds")
                review_reason = "; ".join(reasons)
                note = _append_review_note("", review_reason)

                weight = 0.0
                if same_task:
                    try:
                        weight = max(0.0, float(find_state("sensor", "print_weight", "0")["state"] or 0))
                    except (ValueError, TypeError):
                        weight = 0.0
                if inferred_status != "Success" and weight > 0 and r_last_prog is not None:
                    weight = round(weight * max(0.0, min(1.0, float(r_last_prog) / 100.0)), 2)

                record = {
                    "Print Name": r_task or "Untitled Print",
                    "Status": inferred_status,
                    "Started At": started_iso,
                    "Finished At": finished_iso,
                    "Duration": dur_str,
                    "Filament Weight (g)": round(weight, 2),
                    "Filament Cost ($)": 0.0,
                    "Notes": note,
                    "Raw Telemetry": json.dumps({"recovered_from_run_id": rid, "cur_status": cur_status}, separators=(",", ":")),
                }
                # Fail-safe CAP-6: ensure bed-occupied flag is ON after a missed finish
                try:
                    ha_post("/api/services/input_boolean/turn_on", {"entity_id": "input_boolean.x2d_bed_occupied"})
                except (OSError, urllib.error.URLError, ValueError) as exc:
                    print(f"[log_print] warning: failed setting bed occupied during reconcile: {exc}", file=sys.stderr)

                try:
                    new_id = _insert_sqlite_print_with_retry(record, run_key=r_rk)
                except sqlite3.IntegrityError:
                    ex2 = conn.execute("SELECT id FROM prints WHERE run_key = ? LIMIT 1", (r_rk,)).fetchone()
                    conn.execute(
                        "UPDATE print_runs SET status = 'logged', print_id = ?, updated_at = ? WHERE id = ?",
                        (int(ex2[0]) if ex2 else None, now_iso, rid),
                    )
                    conn.commit()
                    continue

                _finalize_print_pauses(new_id, r_rk, started_iso, finished_iso)
                conn.execute(
                    "UPDATE print_runs SET status = 'recovered', print_id = ?, needs_review = 1, review_reason = ?, last_seen_at = ?, last_status = ?, updated_at = ? WHERE id = ?",
                    (new_id, review_reason, now_iso, cur_status, now_iso, rid),
                )
                conn.commit()
                print(f"[log_print] recovered missed print Id={new_id} from print_runs id={rid} ({inferred_status})")
                try:
                    import notify_discord
                    notify_discord.send_print_notification(record, print_id=new_id)
                except Exception as exc:
                    print(f"[log_print] reconcile Discord notify skipped: {exc}", file=sys.stderr)
                try:
                    ha_post(
                        "/api/services/homeassistant/update_entity",
                        {"entity_id": ["sensor.x2d_print_log_stats", "sensor.spoolman_inventory_stats"]},
                    )
                except (OSError, urllib.error.URLError, ValueError):
                    pass
    return 0


def main():
    if not HA_TOKEN:
        print("Missing HA_TOKEN in environment/.env", file=sys.stderr)
        sys.exit(1)

    is_force = "--force" in sys.argv
    dry_run = "--dry-run" in sys.argv
    pos_args = [a for a in sys.argv[1:] if not a.startswith("-")]
    if pos_args and pos_args[0].strip().lower() == "start":
        cmd_start()
        return
    if pos_args and pos_args[0].strip().lower() == "reconcile":
        cmd_reconcile()
        return
    status = pos_args[0] if pos_args else "Success"

    raw_states, _ = _ha_get_with_retry("/api/states")
    states = {item["entity_id"]: item for item in json.loads(raw_states.decode("utf-8"))}

    def find_state(domain, suffix, default=""):
        exact = f"{domain}.{PRINTER_PREFIX}_{suffix}"
        if exact in states:
            return states[exact]
        for eid, obj in states.items():
            if eid.startswith(f"{domain}.{PRINTER_PREFIX}") and eid.endswith(suffix):
                return obj
        return {"state": default, "attributes": {}}

    status = resolve_final_status(status, find_state)

    gcode_file = _valid_sensor_text(find_state("sensor", "gcode_filename", "")["state"])
    gcode_dl = _valid_sensor_text(find_state("sensor", "gcode_file_downloaded", "")["state"])
    print_type = str(find_state("sensor", "print_type", "")["state"]).strip().lower()
    raw_task = _valid_sensor_text(find_state("sensor", "task_name", "")["state"])
    raw_task_valid = bool(raw_task or gcode_dl or gcode_file)
    task = raw_task or gcode_dl or gcode_file or "Untitled Print"

    # Skip internal firmware/motion calibration routines (/usr/etc/print/...) that carry stale print_weight
    if not is_force and not dry_run and (gcode_file.startswith("/usr/etc/print/") or (print_type == "system" and task.endswith(".gcode") and "calibrate" in task.lower())):
        print(f"Skipping internal system calibration job: {task} (type={print_type}, file={gcode_file})")
        return

    dur_str, start_ts, end_ts = get_timing(find_state, task=task, status=status, is_retro=(is_force or dry_run))
    allow_deduct = (not is_force) or ("--deduct" in sys.argv)
    run_key = build_run_key(find_state, start_ts, task) if not dry_run else ""

    if not is_force and not dry_run and DEDUP_FILE.exists():
        try:
            prev = json.loads(DEDUP_FILE.read_text())
            prev_rk = str(prev.get("run_key") or "")
            if run_key and prev_rk:
                if prev_rk == run_key and prev.get("status") == status:
                    print(f"Skipping duplicate log for run_key={run_key} ({status})")
                    return
            elif prev.get("task") == task and prev.get("status") == status and (time.time() - float(prev.get("ts", 0))) < 600:
                print(f"Skipping duplicate log for {task} ({status})")
                return
        except (OSError, ValueError, TypeError):
            pass

    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", task).strip("_")[:45] or "print"
    now_local = datetime.datetime.now(LOCAL_TZ)
    stamp = now_local.strftime("%Y-%m-%d_%H-%M-%S")
    finished_iso = datetime.datetime.fromtimestamp(end_ts, tz=LOCAL_TZ).isoformat(timespec="seconds") if end_ts else now_local.isoformat(timespec="seconds")
    started_iso = datetime.datetime.fromtimestamp(start_ts, tz=LOCAL_TZ).isoformat(timespec="seconds") if start_ts else finished_iso

    weight_raw = find_state("sensor", "print_weight", "0")["state"]
    try:
        initial_planned_w = float(weight_raw)
    except (ValueError, TypeError):
        initial_planned_w = 0.0
    weight, auto_note = compute_weight_and_notes(find_state, status, initial_planned_w)
    skipped_note = extract_skipped_objects_note(find_state)
    if skipped_note:
        auto_note = f"{auto_note} | {skipped_note}" if auto_note else skipped_note
    dur_secs = max(0.0, float(end_ts - start_ts)) if (start_ts and end_ts) else 0.0
    try:
        prog_pct = float(find_state("sensor", "print_progress", "0")["state"] or 0)
    except (ValueError, TypeError):
        prog_pct = 0.0
    if not is_force and not dry_run and _should_skip_phantom_failure(status, raw_task_valid, dur_secs, weight, prog_pct):
        print(f"Skipping phantom unknown failure: task={task} dur={dur_secs:.0f}s weight={weight}g prog={prog_pct}%")
        return

    bed_raw = str(find_state("sensor", "print_bed_type", "")["state"]).strip()
    bed_type = bed_raw.replace("_", " ").title() if bed_raw and bed_raw not in ("unknown", "unavailable") else ""

    act_noz = str(find_state("sensor", "active_nozzle", "left")["state"]).strip().lower()
    used_left_init = act_noz != "right"
    used_right_init = act_noz == "right"
    left_w_init = round(weight, 2) if used_left_init else 0.0
    right_w_init = round(weight, 2) if used_right_init else 0.0

    left_noz_sel = str(states.get("input_select.x2d_left_nozzle", {}).get("state") or "Bambu 0.4mm Hardened (Stock #1)").strip()
    right_noz_sel = str(states.get("input_select.x2d_right_nozzle", {}).get("state") or "Bambu 0.4mm Hardened (Stock #2)").strip()
    if left_noz_sel in ("unknown", "unavailable", ""):
        left_noz_sel = "Bambu 0.4mm Hardened (Stock #1)"
    if right_noz_sel in ("unknown", "unavailable", ""):
        right_noz_sel = "Bambu 0.4mm Hardened (Stock #2)"

    spools = fetch_spoolman_spools()
    left_k, right_k = lookup_k_values(states, find_state, spools)
    flow_cal_mode = detect_flow_cal_mode(find_state)
    filament_ids, filament_names, spool_ids, spool_rows = resolve_used_spool_rows(
        states, find_state, spools, used_left_init, used_right_init, left_w_init, right_w_init
    )
    def _side_cal(srows, side):
        flows = [r.get("flow_rate") for r in srows if r.get("extruder") == side and r.get("flow_rate")]
        return flows[0] if flows else None
    def _latest_cal_at(srows):
        dates = sorted({str(r.get("pa_calibrated_at") or "").strip() for r in srows if r.get("pa_calibrated_at")})
        return dates[-1] if dates else ""
    left_flow_init = _side_cal(spool_rows, "left")
    right_flow_init = _side_cal(spool_rows, "right")
    pa_cal_init = _latest_cal_at(spool_rows)
    raw_telemetry_str = json.dumps(build_raw_telemetry(states), separators=(",", ":"))

    record = {
        "Print Name": task,
        "Status": status,
        "Started At": started_iso,
        "Finished At": finished_iso,
        "Duration": dur_str,
        "Filament Weight (g)": weight,
        "Filament Cost ($)": estimate_filament_cost(states, find_state, weight, left_w_init, right_w_init, spools=spools),
        **({"Filament ID": filament_ids} if filament_ids else {}),
        **({"Spool ID": spool_ids} if spool_ids else {}),
        **({"Filament": filament_names} if filament_names else {}),
        "Left Nozzle": left_noz_sel if used_left_init else "",
        "Right Nozzle": right_noz_sel if used_right_init else "",
        "Left Weight (g)": left_w_init,
        "Right Weight (g)": right_w_init,
        **({"Left K-Value": left_k} if (used_left_init and left_k is not None) else {}),
        **({"Right K-Value": right_k} if (used_right_init and right_k is not None) else {}),
        **({"Left Flow Rate": left_flow_init} if (used_left_init and left_flow_init is not None) else {}),
        **({"Right Flow Rate": right_flow_init} if (used_right_init and right_flow_init is not None) else {}),
        **({"PA Calibrated": pa_cal_init} if pa_cal_init else {}),
        **({"Flow Cal Mode": flow_cal_mode} if flow_cal_mode else {}),
        "Bed Type": bed_type,
        "_raw_bed_type": bed_raw if bed_raw not in ("unknown", "unavailable") else "",
        "_raw_left_nozzle_size": str(find_state("sensor", "left_nozzle_size", "")["state"]).strip(),
        "_raw_right_nozzle_size": str(find_state("sensor", "right_nozzle_size", "")["state"]).strip(),
        "Slicer Settings": "",
        "Notes": auto_note,
        "Raw Telemetry": raw_telemetry_str,
    }

    # 11D.1: Persist core print row + print_spools BEFORE slow .3mf FTPS / cover / 26s RTSPS enrichment
    new_id = None
    insert_updated_at = None
    if not dry_run:
        try:
            new_id = _insert_sqlite_print_with_retry(record, run_key=run_key, spool_rows=spool_rows)
        except sqlite3.IntegrityError:
            if is_force and run_key:
                with contextlib.closing(sqlite3.connect(str(_resolve_prints_db()), timeout=15)) as _con:
                    _ex = _con.execute("SELECT id FROM prints WHERE run_key = ? LIMIT 1", (run_key,)).fetchone()
                    if _ex:
                        new_id = int(_ex[0])
                        print(f"--force updating existing print row Id={new_id} (run_key={run_key})")
            if new_id is None:
                print(f"Skipping duplicate print run_key in SQLite: {run_key}")
                return
        else:
            with contextlib.closing(sqlite3.connect(str(_resolve_prints_db()), timeout=15)) as _con:
                _ru = _con.execute("SELECT updated_at FROM prints WHERE id = ?", (int(new_id),)).fetchone()
                insert_updated_at = str(_ru[0] or "") if _ru else None
        DEDUP_FILE.write_text(json.dumps({"task": task, "status": status, "run_key": run_key, "ts": time.time()}))
        print(f"Logged core print row to SQLite prints.db: Id={new_id} (run_key={run_key or 'none'})")
        _mark_run_logged(run_key, new_id)
        _finalize_print_pauses(new_id, run_key, started_iso, finished_iso)

    # Optional enrichment: .3mf slicer & dual-extruder weights, cover thumbnail, and chamber RTSPS photo.
    # The core row is already committed, so a malformed .3mf / parser bug here must degrade to the
    # initial record instead of aborting before the HA refresh + Discord finish notice below.
    overall_deadline = time.monotonic() + 50.0
    cam_sw_off = str((states.get(f"switch.{PRINTER_PREFIX}_camera") or {}).get("state") or "").strip().lower() == "off"
    if cam_sw_off:
        cam_note = "Camera is off (no finish photo captured)"
        cur_n = str(record.get("Notes") or "").strip()
        if cam_note not in cur_n:
            record["Notes"] = f"{cur_n} | {cam_note}" if cur_n else cam_note

    spool_rows_final = spool_rows
    event_rows_final: list[dict] | None = None
    start_trays_snap = _load_start_trays_snapshot(run_key)
    ha_archive_obj = None
    if start_ts and end_ts:
        try:
            import ha_event_archive
            ha_archive_obj = ha_event_archive.fetch_print_ha_archive(
                ha_get, PRINTER_PREFIX, start_ts, end_ts, timeout=8
            )
            if ha_archive_obj:
                record["HA Event Log"] = json.dumps(ha_archive_obj, separators=(",", ":"))
        except (ImportError, OSError, urllib.error.URLError, ValueError, KeyError) as exc:
            print(f"[log_print] warning: HA event archive skipped for Id={new_id}: {exc}", file=sys.stderr)
    try:
        plate_idx = _extract_plate_index(gcode_file)
        if fetch_latest_3mf is _ORIG_FETCH_LATEST_3MF:
            raw_3mf, match_kind = fetch_latest_3mf_info(
                task, gcode_file, gcode_dl, expected_weight_g=initial_planned_w, deadline=overall_deadline - 12.0
            )
        else:
            raw_3mf = fetch_latest_3mf(task, gcode_file, gcode_dl)
            match_kind = "exact" if raw_3mf else ""
        slicer_text, sliced_weight = parse_slicer_metadata(raw_3mf, nozzle_summary=build_nozzle_summary(find_state), plate_index=plate_idx)
        left_sliced_g, right_sliced_g, used_left, used_right, per_fil_grams, plate_amb = parse_extruder_details(raw_3mf, plate_index=plate_idx)
        if plate_amb:
            sliced_weight = 0.0
            allow_deduct = False
        if match_kind == "fuzzy":
            allow_deduct = False

        planned_weight = initial_planned_w if initial_planned_w > 0 else (sliced_weight if (sliced_weight > 0 and match_kind != "fuzzy") else 0.0)
        recovered_note = ""
        if planned_weight <= 0 and status == "Success":
            prior_w = _recover_prior_print_weight(task, status)
            if prior_w > 0:
                planned_weight = prior_w
                recovered_note = f"Weight recovered ({prior_w:.2f}g) from prior identical print"
        weight, auto_note = compute_weight_and_notes(find_state, status, planned_weight)
        if recovered_note:
            auto_note = f"{auto_note} | {recovered_note}" if auto_note else recovered_note
        if skipped_note:
            auto_note = f"{auto_note} | {skipped_note}" if auto_note else skipped_note
        if plate_amb:
            auto_note = _append_review_note(auto_note, "multi-plate .3mf plate ambiguous; skipped auto-deduction")
        elif match_kind == "fuzzy":
            auto_note = _append_review_note(auto_note, "fuzzy .3mf match; skipped auto-deduction")

        if not used_left and not used_right:
            used_left, used_right = used_left_init, used_right_init
            left_sliced_g = planned_weight if used_left else 0.0
            right_sliced_g = planned_weight if used_right else 0.0

        tot_sliced = (left_sliced_g if used_left else 0.0) + (right_sliced_g if used_right else 0.0)
        scale = (weight / tot_sliced) if (weight > 0 and tot_sliced > 0) else 1.0
        left_w = round(left_sliced_g * scale, 2) if used_left else 0.0
        right_w = round(right_sliced_g * scale, 2) if used_right else 0.0
        if used_left and used_right and weight > 0:
            right_w = round(max(0.0, weight - left_w), 2)
        elif used_left and not used_right and weight > 0:
            left_w = round(weight, 2)
        elif used_right and not used_left and weight > 0:
            right_w = round(weight, 2)

        filament_ids, filament_names, spool_ids, spool_rows = resolve_used_spool_rows(
            states, find_state, spools, used_left, used_right, left_w, right_w,
            filament_grams_hints=per_fil_grams,
        )
        spool_rows, event_rows_final, did_refill = _reconcile_ha_events_and_refills(
            ha_archive_obj,
            start_ts,
            end_ts,
            spool_rows,
            spools,
            start_trays_snap,
            find_state,
            final_progress_pct=prog_pct if prog_pct > 0 else (100.0 if status == "Success" else 0.0),
        )
        if did_refill:
            filament_ids, filament_names, spool_ids = _summarize_spool_rows(spool_rows)
            est_cost = _estimate_cost_from_spool_rows(spool_rows, spools)
        else:
            est_cost = estimate_filament_cost(states, find_state, weight, left_w, right_w, spools=spools)
        if initial_planned_w <= 0 and len([r for r in spool_rows if r.get("extruder") == "left"]) > 1:
            left_hints = [h for h in (per_fil_grams or []) if h[1] == "left" and h[2] > 0]
            if not left_hints:
                allow_deduct = False
                auto_note = _append_review_note(auto_note, "multi-colour gram split unknown; skipped auto-deduction")
        unmapped_slots = [r.get("slot_key") for r in spool_rows if r.get("spool_id") is None and r.get("slot_key")]
        if unmapped_slots:
            auto_note = _append_review_note(auto_note, f"unmapped tray(s) had no Spoolman spool: {', '.join(unmapped_slots)}")
        spool_rows, swap_descs, did_swap_split = _apply_mid_print_spool_swaps(
            spool_rows,
            run_key,
            spools,
            final_progress_pct=prog_pct if prog_pct > 0 else (100.0 if status == "Success" else 0.0),
        )
        if did_swap_split:
            filament_ids, filament_names, spool_ids = _summarize_spool_rows(spool_rows)
            est_cost = _estimate_cost_from_spool_rows(spool_rows, spools)
            auto_note = _append_review_note(auto_note, f"mid-print spool swap auto-split on {', '.join(swap_descs)}")
        elif swap_descs:
            auto_note = _append_review_note(auto_note, f"spool swap mid-print on {', '.join(swap_descs)}; confirm split")
        record.update({
            "Filament Weight (g)": weight,
            "Filament Cost ($)": est_cost,
            "Left Nozzle": left_noz_sel if used_left else "",
            "Right Nozzle": right_noz_sel if used_right else "",
            "Left Weight (g)": left_w,
            "Right Weight (g)": right_w,
            "Slicer Settings": slicer_text,
            "Notes": auto_note,
        })
        for opt_k, opt_v in (
            ("Filament ID", filament_ids),
            ("Spool ID", spool_ids),
            ("Filament", filament_names),
            ("Left K-Value", left_k if used_left else None),
            ("Right K-Value", right_k if used_right else None),
            ("Left Flow Rate", _side_cal(spool_rows, "left") if used_left else None),
            ("Right Flow Rate", _side_cal(spool_rows, "right") if used_right else None),
            ("PA Calibrated", _latest_cal_at(spool_rows) or None),
            ("Flow Cal Mode", flow_cal_mode or None),
        ):
            if opt_v not in (None, ""):
                record[opt_k] = opt_v
            else:
                record.pop(opt_k, None)

        spool_rows_final = spool_rows
    except (OSError, ValueError, KeyError, TypeError, IndexError, zipfile.BadZipFile, ET.ParseError) as exc:
        print(f"[log_print] warning: .3mf enrichment failed for Id={new_id}; keeping core record: {exc}", file=sys.stderr)
    spool_rows = spool_rows_final

    if dry_run:
        capture_chamber_photo(states, safe_name, stamp, dry_run=True, deadline=overall_deadline - 2.0)
        print(json.dumps(record, indent=2))
        return

    if cam_sw_off:
        cam_note = "Camera is off (no finish photo captured)"
        cur_n = str(record.get("Notes") or "").strip()
        if cam_note not in cur_n:
            record["Notes"] = f"{cur_n} | {cam_note}" if cur_n else cam_note

    # CAP-5: persist 0 g deduction + 3MF enrichment BEFORE slow cover/camera calls
    if allow_deduct and initial_planned_w <= 0 and float(record.get("Filament Weight (g)") or 0) > 0 and status == "Success":
        fb_deducted = _deduct_fallback_spoolman_usage(
            spool_rows, initial_planned_w, record.get("Filament Weight (g)"), status
        )
        if fb_deducted:
            parts = ", ".join(f"#{sid} (-{g:.2f}g)" for sid, g in fb_deducted)
            fb_note = f"Auto-deducted in Spoolman (HA reported 0g): {parts}"
            cur_note = str(record.get("Notes") or "").strip()
            record["Notes"] = f"{cur_note} | {fb_note}" if cur_note else fb_note
            spools = fetch_spoolman_spools() or spools

    try:
        _update_sqlite_enrichment(
            new_id, record, None, None, spool_rows,
            expected_updated_at=insert_updated_at, event_rows=event_rows_final,
        )
    except Exception as exc:
        print(f"[log_print] warning: enrichment update failed for Id={new_id} (core row safe): {exc}", file=sys.stderr)

    cover_bytes = None
    pic_url = find_state("image", "cover_image").get("attributes", {}).get("entity_picture")
    if pic_url and (overall_deadline - time.monotonic()) > 3.0:
        try:
            img_bytes, _ = ha_get(pic_url, timeout=min(8.0, max(1.0, overall_deadline - time.monotonic() - 2.0)))
            if img_bytes and len(img_bytes) > 200:
                cover_bytes = img_bytes
        except (OSError, urllib.error.URLError, ValueError) as exc:
            print(f"[log_print] failed fetching cover image: {exc}", file=sys.stderr)

    snap_file = capture_chamber_photo(states, safe_name, stamp, dry_run=False, deadline=overall_deadline - 3.0)
    try:
        _update_sqlite_artifacts(new_id, cover_bytes, snap_file)
    except Exception as exc:
        print(f"[log_print] warning: artifact update failed for Id={new_id}: {exc}", file=sys.stderr)

    try:
        ha_post(
            "/api/services/homeassistant/update_entity",
            {"entity_id": ["sensor.x2d_print_log_stats", "sensor.spoolman_inventory_stats"]},
        )
    except (OSError, urllib.error.URLError, ValueError) as exc:
        print(f"[log_print] failed triggering HA sensor refresh: {exc}", file=sys.stderr)

    # Trigger immediate project-vault re-index so auto .gcode.3mf & MakerWorld link appear right away
    try:
        vreq = urllib.request.Request(
            "http://127.0.0.1:8124/api/projects?force=1&refresh_cloud=1",
            headers={"Authorization": f"Bearer {HA_TOKEN}"},
        )
        with urllib.request.urlopen(vreq, timeout=8) as _vresp:
            _vresp.read(256)
    except (OSError, urllib.error.URLError, ValueError) as exc:
        print(f"[log_print] failed pinging project-vault refresh: {exc}", file=sys.stderr)

    # CAP-10: always re-fetch spools & low_spools right before Discord so post-deduction grams are shown
    fresh_spools = fetch_spoolman_spools()
    if fresh_spools:
        spools = fresh_spools
    low_spools = (states.get("sensor.spoolman_inventory_stats", {}).get("attributes") or {}).get("low_spools") or []
    try:
        _sm_raw, _ = ha_get("/api/states/sensor.spoolman_inventory_stats", timeout=4)
        _sm_obj = json.loads(_sm_raw.decode("utf-8"))
        if isinstance(_sm_obj.get("attributes"), dict) and "low_spools" in _sm_obj["attributes"]:
            low_spools = _sm_obj["attributes"]["low_spools"] or []
    except (OSError, urllib.error.URLError, ValueError):
        pass

    try:
        import notify_discord
        spool_rem_str = format_used_spool_remaining(spools, spool_ids, filament_ids)
        ok_d, info_d = notify_discord.send_print_notification(
            record,
            snapshot_path=snap_file if (snap_file and snap_file.exists()) else None,
            low_spools=low_spools,
            spool_remaining_str=spool_rem_str,
            print_id=new_id,
        )
        print(f"Discord notify: ok={ok_d} ({info_d})")
    except Exception as exc:
        print(f"Discord notify skipped: {exc}", file=sys.stderr)


if __name__ == "__main__":
    main()
