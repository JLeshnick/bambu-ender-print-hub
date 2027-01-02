#!/usr/bin/env python3
"""Bambu Studio Master .3mf Project Vault + Shortcuts + MakerWorld Resolver + 3D Extractor (:8124)."""

import contextlib
import csv
import datetime
try:
    import fcntl
except ImportError:  # Windows test runner fallback
    fcntl = None
import hashlib
import http.server
import io
import json
import os
import pathlib
import re
import shutil
import signal
import socket
import sqlite3
import socketserver
import struct
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET
import zipfile

_VAULT_DIR = str(pathlib.Path(__file__).resolve().parent)
if _VAULT_DIR not in sys.path:
    sys.path.insert(0, _VAULT_DIR)
import feeds as _vault_feeds  # noqa: E402
import hardware_store as _vault_hardware_store  # noqa: E402
import queue_store as _vault_queue_store  # noqa: E402
import spool_events as _vault_spool_events  # noqa: E402
import zlib

PROJECTS_DIR = pathlib.Path(os.environ.get("PROJECTS_DIR", "/data/projects"))
PRINTS_DB_PATH = pathlib.Path(os.environ.get("PRINTS_DB_PATH", "/data/db/prints.db"))
LIBRARY_DIR = PROJECTS_DIR / "library"
ARCHIVED_DIR = pathlib.Path(os.environ.get("ARCHIVED_DIR", "/data/printed-3mf"))
WWW_DIR = pathlib.Path(os.environ.get("WWW_DIR", "/www"))
STATE_DIR = pathlib.Path(os.environ.get("STATE_DIR", os.environ.get("WWW_DIR", "/data/state")))
_INITIAL_WWW_DIR = WWW_DIR
_INITIAL_STATE_DIR = STATE_DIR
HA_STORAGE_DIR = pathlib.Path(os.environ.get("HA_STORAGE_DIR", "/ha-storage"))
HA_MEDIA_DIR = WWW_DIR / "media/ha-bambulab"
INDEX_PATH = STATE_DIR / "print_projects.json"
LINKS_OUT_PATH = STATE_DIR / "print_links.json"
TIMELINE_PATH = STATE_DIR / "print_timeline.json"
LINKS_DB_PATH = PROJECTS_DIR / "links.json"
ARCHIVE_MAP_PATH = PROJECTS_DIR / ".archive_map.json"
CLOUD_CACHE_PATH = PROJECTS_DIR / ".cloud_tasks_cache.json"
HA_API_URL = os.environ.get("HA_API_URL", "http://127.0.0.1:8123/api/")
SPOOLMANSYNC_URL = os.environ.get("SPOOLMANSYNC_URL", "http://127.0.0.1:3000").rstrip("/")
SPOOLMAN_URL = os.environ.get("SPOOLMAN_URL", "http://127.0.0.1:7912").rstrip("/")
ENDER_MOONRAKER_URL = os.environ.get("ENDER_MOONRAKER_URL", "").strip().rstrip("/")
ENDER_SPOOL_LOCATION = "Ender S1+ - Spool Holder"
_PRINTERS = {p.strip().lower() for p in os.environ.get("PRINTERS", "").split(",") if p.strip()} or {"bambu", "ender"}
BAMBU_ENABLED = "bambu" in _PRINTERS
PRINTER_PREFIX = os.environ.get("PRINTER_PREFIX", "x2d_00m00a000000000").strip()
_SPOOL_ASSIGN_LOCK = threading.Lock()
PORT = int(os.environ.get("VAULT_PORT", "8124"))
MAX_UPLOAD_BYTES = 150 * 1024 * 1024
MAX_3MF_CONFIG_BYTES = 4 * 1024 * 1024
MAX_GCODE_UNCOMPRESSED_BYTES = 256 * 1024 * 1024


DUP_SUFFIX_RE = re.compile(r"(?:\s*\(\d+\))+")


def _trash_dir() -> pathlib.Path:
    # Derived from PROJECTS_DIR so tests overriding PROJECTS_DIR stay isolated.
    return PROJECTS_DIR / ".trash"


TRASH_RETENTION_DAYS = 30


def _move_to_trash(fpath: pathlib.Path) -> pathlib.Path:
    tdir = _trash_dir()
    tdir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    dest = tdir / f"{stamp}_{fpath.name}"
    idx = 1
    while dest.exists():
        idx += 1
        dest = tdir / f"{stamp}_{idx}_{fpath.name}"
    shutil.move(str(fpath), str(dest))
    return dest


def _prune_trash(max_age_days: int = TRASH_RETENTION_DAYS) -> int:
    tdir = _trash_dir()
    if not tdir.is_dir():
        return 0
    cutoff = time.time() - (max(1, int(max_age_days)) * 86400)
    removed = 0
    for f in list(tdir.iterdir()):
        try:
            if f.is_file() and f.stat().st_mtime < cutoff:
                f.unlink()
                removed += 1
        except OSError:
            continue
    return removed


def _file_sha256(fpath: pathlib.Path) -> str:
    h = hashlib.sha256()
    with fpath.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _unique_keep_both_name(dest_dir: pathlib.Path, filename: str) -> str:
    stem = filename[:-4] if filename.lower().endswith(".3mf") else filename
    ext = ".3mf"
    n = 2
    while True:
        cand = f"{stem[:150]}-{n}{ext}"
        if not (dest_dir / cand).exists():
            return cand
        n += 1


def sanitize_filename(raw_name: str) -> str:
    base = pathlib.Path(raw_name or "project.3mf").name
    # Preserve Unicode letters/digits (\w) while stripping path/control/shell chars.
    clean = re.sub(r"[^\w._ ()-]+", "_", base, flags=re.UNICODE).strip(" ._")
    clean = DUP_SUFFIX_RE.sub("", clean)
    clean = re.sub(r"__+", "_", clean)
    clean = re.sub(r"\s{2,}", " ", clean).strip(" ._")
    if clean.lower().endswith(".3mf"):
        stem = clean[:-4].strip(" ._")
    else:
        stem = clean.strip(" ._")
    if not stem:
        stem = "project"
    return f"{stem[:156]}.3mf"


def _clean_match_key(name: str) -> str:
    s = re.sub(r"^\d+-", "", name or "")
    s = DUP_SUFFIX_RE.sub("", s)
    s = re.sub(r"[_ ]plate[_ ]?\d+$", "", s, flags=re.I)
    for ext in (".gcode.3mf", ".3mf"):
        if s.lower().endswith(ext):
            s = s[:-len(ext)]
    s = re.sub(r"[_ ]plate[_ ]?\d+$", "", s, flags=re.I)
    return re.sub(r"[^a-z0-9]+", "", s.lower())


def _names_match(pk: str, ak: str) -> bool:
    """Shared match rule: exact match always wins (any length); substring needs >=6 chars and >=60% ratio."""
    if not pk or not ak:
        return False
    if pk == ak:
        return True
    shorter = min(len(pk), len(ak))
    longer = max(len(pk), len(ak))
    if shorter < 6 or (shorter / longer) < 0.6:
        return False
    return (pk in ak) or (ak in pk)


def _inspect_3mf_zip(zf: zipfile.ZipFile) -> dict:
    names = zf.namelist()
    is_3mf = "[Content_Types].xml" in names or any(
        n.endswith(".model") or n.startswith("Metadata/") for n in names
    )
    if not is_3mf:
        raise ValueError("Archive does not appear to be a valid .3mf file")
    has_gcode = any(
        n.startswith("Metadata/") and n.endswith(".gcode") for n in names
    )
    plate_count = 0
    objects = []
    if "Metadata/model_settings.config" in names:
        try:
            cfg_bytes = _read_zip_member(zf, "Metadata/model_settings.config", MAX_3MF_CONFIG_BYTES)
            root = ET.fromstring(
                cfg_bytes.decode("utf-8", errors="ignore")
            )
            plate_count = len(root.findall(".//plate"))
            for obj in root.findall(".//object"):
                for md in obj.findall("./metadata"):
                    if md.attrib.get("key") == "name" and md.attrib.get("value"):
                        nm = md.attrib["value"].strip()
                        if nm and nm not in objects:
                            objects.append(nm)
        except (ET.ParseError, KeyError, ValueError, zipfile.BadZipFile, OSError) as exc:
            sys.stderr.write(f"[vault] inspect model_settings.config skipped: {exc}\n")
    design_model_id = ""
    design_profile_id = ""
    designer = ""
    title = ""
    if "3D/3dmodel.model" in names and zf.getinfo("3D/3dmodel.model").file_size < MAX_3MF_CONFIG_BYTES:
        try:
            el = ET.fromstring(zf.read("3D/3dmodel.model").decode("utf-8", errors="ignore"))
            for md in el.findall("./{*}metadata"):
                k = md.attrib.get("name", "")
                v = (md.text or "").strip()
                if k == "DesignModelId":
                    design_model_id = v
                elif k == "DesignProfileId":
                    design_profile_id = v
                elif k == "Designer":
                    designer = v
                elif k == "Title":
                    title = v
        except (ET.ParseError, KeyError, ValueError, zipfile.BadZipFile) as exc:
            sys.stderr.write(f"[vault] inspect 3dmodel.model skipped: {exc}\n")
    return {
        "editable": not has_gcode,
        "has_gcode": has_gcode,
        "plate_count": plate_count or 1,
        "objects": objects[:8],
        "design_model_id": design_model_id,
        "design_profile_id": design_profile_id,
        "designer": designer,
        "title": title,
    }


def _read_zip_member(zf: zipfile.ZipFile, name: str, max_bytes: int) -> bytes:
    info = zf.getinfo(name)
    if info.file_size > max_bytes:
        raise ValueError(f"{name} uncompressed size {info.file_size} exceeds {max_bytes} bytes")
    data = zf.read(name)
    if len(data) > max_bytes:
        raise ValueError(f"{name} uncompressed size {len(data)} exceeds {max_bytes} bytes")
    return data


def _inspect_deflated_zip_member(zip_path: pathlib.Path, zf: zipfile.ZipFile, name: str, max_bytes: int):
    """Return (data_offset, compress_size, crc32, file_size) for ZIP_DEFLATED members, or None."""
    info = zf.getinfo(name)
    if info.file_size > max_bytes:
        raise ValueError(f"{name} uncompressed size {info.file_size} exceeds {max_bytes} bytes")
    if info.compress_type != zipfile.ZIP_DEFLATED:
        return None
    with zip_path.open("rb") as fh:
        fh.seek(info.header_offset)
        lhdr = fh.read(30)
        if len(lhdr) < 30 or lhdr[:4] != b"PK\x03\x04":
            return None
        fname_len, extra_len = struct.unpack("<HH", lhdr[26:30])
    data_offset = info.header_offset + 30 + fname_len + extra_len
    return (data_offset, info.compress_size, info.CRC & 0xFFFFFFFF, info.file_size & 0xFFFFFFFF)


def _gzip_zip_member(zf: zipfile.ZipFile, name: str, max_bytes: int) -> bytes:
    """Stream-compress a ZIP member to gzip without holding the uncompressed file in RAM."""
    info = zf.getinfo(name)
    if info.file_size > max_bytes:
        raise ValueError(f"{name} uncompressed size {info.file_size} exceeds {max_bytes} bytes")
    compressor = zlib.compressobj(level=3, wbits=16 + zlib.MAX_WBITS)
    chunks: list[bytes] = []
    total = 0
    with zf.open(name) as src:
        while True:
            chunk = src.read(256 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ValueError(f"{name} uncompressed size exceeds {max_bytes} bytes")
            out = compressor.compress(chunk)
            if out:
                chunks.append(out)
    tail = compressor.flush()
    if tail:
        chunks.append(tail)
    return b"".join(chunks)


def inspect_3mf_path(fpath: pathlib.Path) -> dict:
    try:
        with zipfile.ZipFile(str(fpath), "r") as zf:
            return _inspect_3mf_zip(zf)
    except (zipfile.BadZipFile, OSError) as exc:
        raise ValueError(f"Invalid .3mf archive: {exc}") from exc


def inspect_3mf(raw_bytes: bytes) -> dict:
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            return _inspect_3mf_zip(zf)
    except zipfile.BadZipFile as exc:
        raise ValueError(f"Invalid .3mf archive: {exc}") from exc


def _resolve_safe_child(base_dir: pathlib.Path, rel_name: str) -> pathlib.Path | None:
    if not rel_name:
        return None
    resolved_base = base_dir.resolve()
    cand = (resolved_base / rel_name).resolve()
    if cand == resolved_base or not cand.is_relative_to(resolved_base):
        return None
    return cand


@contextlib.contextmanager
def _shared_flock(lock_path: pathlib.Path):
    """Exclusive flock on a lock file that may be owned by another uid.

    HA (root) and project-vault (uid 1000) share these lock files. flock() works
    on a read-only descriptor, so open O_RDONLY|O_CREAT: a root-owned 0644 lock
    file created by queue_manager.py / stack_stats.py stays lockable from Vault
    instead of raising PermissionError on an "a+" open.
    """
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(lock_path), os.O_RDONLY | os.O_CREAT, 0o644)
    try:
        if fcntl is not None:
            fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if fcntl is not None:
                fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


@contextlib.contextmanager
def _timeline_lock(www_dir: pathlib.Path):
    with _shared_flock(www_dir / ".print_timeline.lock"):
        yield


_TOKEN_CACHE: dict[str, float] = {}
_TOKEN_CACHE_LOCK = threading.Lock()
TOKEN_CACHE_TTL = 60.0

_DEFAULT_CORS_ORIGINS = {
    "http://homeassistant.local:8123",
    "http://127.0.0.1:8123",
    "http://localhost:8123",
}


def _get_allowed_origins() -> set[str]:
    raw = os.environ.get("VAULT_ALLOWED_ORIGINS", "").strip()
    origins = set(_DEFAULT_CORS_ORIGINS)
    if raw:
        for item in raw.split(","):
            item = item.strip().rstrip("/")
            if item:
                origins.add(item)
    return origins


def is_allowed_origin(origin: str) -> bool:
    o = (origin or "").strip().rstrip("/")
    if not o:
        return False
    return o in _get_allowed_origins()


def verify_ha_token_status(auth_header: str) -> str:
    """Return 'ok' | 'unauthorized' | 'unreachable' so HA outages surface as 503, not 401."""
    if not auth_header or not auth_header.startswith("Bearer "):
        return "unauthorized"
    tok = auth_header[7:].strip()
    if not tok:
        return "unauthorized"
    digest = hashlib.sha256(tok.encode("utf-8")).hexdigest()
    now = time.monotonic()
    with _TOKEN_CACHE_LOCK:
        exp = _TOKEN_CACHE.get(digest)
        if exp and exp > now:
            return "ok"
    req = urllib.request.Request(
        HA_API_URL,
        headers={"Authorization": f"Bearer {tok}"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=4) as resp:
            status = "ok" if resp.status == 200 else "unreachable"
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            return "unauthorized"
        return "unreachable"
    except Exception:
        return "unreachable"
    if status == "ok":
        with _TOKEN_CACHE_LOCK:
            _TOKEN_CACHE[digest] = now + TOKEN_CACHE_TTL
            if len(_TOKEN_CACHE) > 256:
                expired = [k for k, v in _TOKEN_CACHE.items() if v <= now]
                for k in expired:
                    _TOKEN_CACHE.pop(k, None)
                if len(_TOKEN_CACHE) > 256:
                    oldest = sorted(_TOKEN_CACHE.items(), key=lambda kv: kv[1])[: len(_TOKEN_CACHE) - 256]
                    for k, _exp in oldest:
                        _TOKEN_CACHE.pop(k, None)
    return status


def verify_ha_token(auth_header: str) -> bool:
    return verify_ha_token_status(auth_header) == "ok"


_DEFAULT_VERIFY_HA_TOKEN = verify_ha_token


_LINKS_DB_LOCK = threading.RLock()
_INDEX_LOCK = threading.RLock()
_INDEX_CACHE_LOCK = threading.Lock()
_REBUILD_IN_PROGRESS = False
_INDEX_CACHE: dict | None = None
_INDEX_CACHE_TS: float = 0.0
INDEX_CACHE_TTL = 60.0
MAX_CONCURRENT_REQUESTS = 16


def _upload_staging_dir() -> pathlib.Path:
    """Keep partial uploads on the same filesystem as LIBRARY_DIR, outside Syncthing."""
    return LIBRARY_DIR.parent / ".uploads"


def _cleanup_stale_uploads() -> int:
    """Delete any orphaned .upload.*.tmp files left by crashes or dropped connections."""
    removed = 0
    dirs = []
    for d in (_upload_staging_dir(), LIBRARY_DIR):
        if d not in dirs:
            dirs.append(d)
    for d in dirs:
        if not d.is_dir():
            continue
        for f in d.glob(".upload.*.tmp"):
            try:
                f.unlink()
                removed += 1
            except OSError:
                pass
    return removed


def _atomic_write_text(path: pathlib.Path, text: str) -> bool:
    if path.is_file():
        try:
            if path.read_text(encoding="utf-8") == text:
                return False
        except OSError:
            pass
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex[:8]}.tmp"
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
        return True
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def _load_links_db() -> dict:
    with _LINKS_DB_LOCK:
        PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
        LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
        if LINKS_DB_PATH.exists():
            raw = LINKS_DB_PATH.read_text(encoding="utf-8")  # OSError propagates so edits never wipe links.json
            try:
                d = json.loads(raw)
                if isinstance(d, dict):
                    return {"links": d.get("links", {}), "unlinked": d.get("unlinked", {})}
                raise ValueError("unexpected links.json shape")
            except ValueError as exc:
                stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
                bak = LINKS_DB_PATH.with_name(f"{LINKS_DB_PATH.stem}.corrupt-{stamp}{LINKS_DB_PATH.suffix}")
                try:
                    LINKS_DB_PATH.replace(bak)
                    sys.stderr.write(f"[vault] quarantined corrupt {LINKS_DB_PATH} -> {bak}: {exc}\n")
                except OSError as mv_exc:
                    sys.stderr.write(f"[vault] failed quarantining {LINKS_DB_PATH}: {mv_exc}\n")
        return {"links": {}, "unlinked": {}}


def _save_links_db(db: dict):
    with _LINKS_DB_LOCK:
        _atomic_write_text(LINKS_DB_PATH, json.dumps(db, indent=2))


@contextlib.contextmanager
def _edit_links_db():
    """Hold _LINKS_DB_LOCK across the full read-modify-write transaction on links.json."""
    with _LINKS_DB_LOCK:
        db = _load_links_db()
        yield db
        _save_links_db(db)


def _migrate_legacy_per_print_files():
    """Migrate old files/projects/<pid>/*.3mf into canonical files/projects/library/ + links.json."""
    PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
    LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
    with _LINKS_DB_LOCK:
        db = _load_links_db()
        changed = False
        for pdir in sorted(PROJECTS_DIR.iterdir()):
            if not pdir.is_dir() or pdir.name in ("library",) or pdir.name.startswith("."):
                continue
            if not re.fullmatch(r"[A-Za-z0-9_-]+", pdir.name):
                continue
            pid = pdir.name
            for f in sorted(pdir.iterdir()):
                if not f.is_file() or f.name.startswith(".") or not f.name.lower().endswith(".3mf"):
                    continue
                dest = LIBRARY_DIR / f.name
                if not dest.exists():
                    shutil.move(str(f), str(dest))
                elif dest.stat().st_size == f.stat().st_size:
                    f.unlink()
                else:
                    stem = dest.stem
                    dest = LIBRARY_DIR / f"{stem}_{pid}.3mf"
                    shutil.move(str(f), str(dest))
                lst = db["links"].setdefault(pid, [])
                if dest.name not in lst:
                    lst.append(dest.name)
                changed = True
            # Clean up empty legacy folder
            try:
                for mf in (pdir / ".meta.json",):
                    if mf.exists():
                        mf.unlink()
                if not any(pdir.iterdir()):
                    pdir.rmdir()
            except OSError:
                pass
        if changed:
            _save_links_db(db)


def _feed_dir() -> pathlib.Path:
    """Private state directory for JSON feeds; honors legacy tests patching only WWW_DIR."""
    if STATE_DIR != _INITIAL_STATE_DIR:
        return pathlib.Path(STATE_DIR)
    if WWW_DIR != _INITIAL_WWW_DIR:
        return pathlib.Path(WWW_DIR)
    return pathlib.Path(STATE_DIR)


def _load_bambu_auth_token() -> str:
    # Prefer the scoped single-token file synced by the host collector (ARCH-15).
    tok_path = _feed_dir() / ".bambu_cloud_token.json"
    if tok_path.is_file():
        try:
            tok = json.loads(tok_path.read_text(encoding="utf-8")).get("auth_token", "")
            if tok:
                return str(tok)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            sys.stderr.write(f"[vault] failed reading scoped Bambu token: {exc}\n")
    cfg = HA_STORAGE_DIR / "core.config_entries"
    if not cfg.exists():
        return ""
    try:
        for e in json.loads(cfg.read_text(encoding="utf-8")).get("data", {}).get("entries", []):
            if "bambu" in e.get("domain", "").lower():
                tok = ({**e.get("data", {}), **e.get("options", {})}).get("auth_token", "")
                if tok:
                    return str(tok)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        sys.stderr.write(f"[vault] failed reading Bambu auth token: {exc}\n")
    return ""


def _fetch_cloud_tasks_cached(force: bool = False) -> list:
    now = time.time()
    cached = {}
    if CLOUD_CACHE_PATH.exists():
        try:
            cached = json.loads(CLOUD_CACHE_PATH.read_text(encoding="utf-8"))
            if not force and now - float(cached.get("ts", 0)) < 600 and isinstance(cached.get("hits"), list):
                return cached["hits"]
        except Exception:
            cached = {}

    tok = _load_bambu_auth_token()
    if not tok:
        return cached.get("hits", []) if isinstance(cached.get("hits"), list) else []

    try:
        req = urllib.request.Request(
            "https://api.bambulab.com/v1/user-service/my/tasks?limit=100",
            headers={
                "Authorization": f"Bearer {tok}",
                "User-Agent": "bambu_network_agent/01.09.05.01",
            },
        )
        with urllib.request.urlopen(req, timeout=6) as resp:
            new_hits = json.loads(resp.read().decode("utf-8", errors="ignore")).get("hits", [])
            if isinstance(new_hits, list):
                # Merge cumulatively by task id so MakerWorld URLs & model_ids persist past 100 prints
                prev_hits = cached.get("hits", []) if isinstance(cached.get("hits"), list) else []
                merged_by_id = {}
                for h in prev_hits:
                    tid = str(h.get("id") or "")
                    if tid:
                        merged_by_id[tid] = h
                for h in new_hits:
                    tid = str(h.get("id") or "")
                    if tid:
                        merged_by_id[tid] = h
                merged = sorted(
                    merged_by_id.values(),
                    key=lambda x: str(x.get("startTime") or ""),
                    reverse=True,
                )
                _atomic_write_text(CLOUD_CACHE_PATH, json.dumps({"ts": now, "hits": merged}))
                return merged
    except Exception as exc:
        sys.stderr.write(f"[vault] cloud tasks fetch skipped: {exc}\n")

    return cached.get("hits", []) if isinstance(cached.get("hits"), list) else []


def _resolve_makerworld_map(prints: list, cloud_tasks: list) -> dict:
    prints = [p for p in (prints or []) if _normalize_queue_printer_id(p.get("printer_id")) == "x2d"]
    if not prints:
        return {}
    parsed_tasks = []
    for t in cloud_tasks:
        did = t.get("designId")
        if not did:
            continue
        t_ms = 0
        ts_str = str(t.get("startTime") or "")
        if ts_str:
            try:
                t_ms = datetime.datetime.fromisoformat(ts_str.replace("Z", "+00:00")).timestamp() * 1000
            except Exception:
                t_ms = 0
        parsed_tasks.append({
            "t_ms": t_ms,
            "design_id": int(did),
            "profile_id": t.get("profileId"),
            "design_title": str(t.get("designTitle") or "").strip(),
            "model_id": str(t.get("modelId") or "").strip(),
            "key": _clean_match_key(str(t.get("title") or t.get("designTitle") or "")),
        })

    generic_keys = {"", "unknown", "untitledprint", "untitled", "none"}
    # Common third-party calibration/test prints that exist on Thingiverse/Printables/MakerWorld;
    # never inherit their MakerWorld URL across separate prints by sibling name alone.
    no_sibling_keys = {"calibrationcube", "xyzcalibrationcube", "benchy", "3dbenchy", "temptower", "firstlayertest"}
    mw_map = {}
    for p in prints:
        if _normalize_queue_printer_id(p.get("printer_id")) != "x2d":
            continue
        pid = str(p.get("id") or "")
        if not pid:
            continue
        s_ms = p.get("start_ms") or 0
        pk = _clean_match_key(p.get("name") or "")
        if pk in generic_keys:
            continue
        best = None
        for pt in parsed_tasks:
            dt = abs(pt["t_ms"] - s_ms) if pt["t_ms"] and s_ms else 9e12
            tk = pt["key"]
            name_overlap = bool(
                pk and tk and (
                    pk == tk or (len(pk) >= 6 and len(tk) >= 6 and (pk in tk or tk in pk))
                )
            )
            if name_overlap and dt <= 1800000:
                score = (0, dt)
            elif dt <= 180000:
                score = (1, dt)
            elif name_overlap and dt <= 2700000:
                score = (2, dt)
            else:
                continue
            if not best or score < best[0]:
                best = (score, pt)
        if best:
            pt = best[1]
            url = f"https://makerworld.com/en/models/{pt['design_id']}"
            if pt.get("profile_id"):
                url += f"#profileId-{pt['profile_id']}"
            mw_map[pid] = {
                "url": url,
                "design_id": pt["design_id"],
                "profile_id": pt.get("profile_id"),
                "design_title": pt["design_title"],
                "model_id": pt["model_id"],
            }
    # Sibling-name fallback: if another print with the exact same non-generic cleaned name matched MakerWorld, inherit it
    by_name_key = {}
    for p in prints:
        pid = str(p.get("id") or "")
        pk = _clean_match_key(p.get("name") or "")
        if pid in mw_map and pk and pk not in generic_keys and pk not in no_sibling_keys and len(pk) >= 4 and pk not in by_name_key:
            by_name_key[pk] = mw_map[pid]
    for p in prints:
        pid = str(p.get("id") or "")
        if not pid or pid in mw_map:
            continue
        pk = _clean_match_key(p.get("name") or "")
        if pk and pk not in generic_keys and pk in by_name_key:
            mw_map[pid] = dict(by_name_key[pk])
    return mw_map


def _archive_ha_media_3mfs():
    """Persist ha-bambulab cached .gcode.3mf files into ARCHIVED_DIR before 5-file cache rotation."""
    if not HA_MEDIA_DIR.exists():
        return
    try:
        ARCHIVED_DIR.mkdir(parents=True, exist_ok=True)
    except OSError:
        return
    existing_sigs = set()
    for f in ARCHIVED_DIR.rglob("*.3mf"):
        try:
            if f.is_file():
                existing_sigs.add((re.sub(r"^\d+-", "", f.name), f.stat().st_size))
        except OSError:
            continue
    for f in HA_MEDIA_DIR.rglob("*.3mf"):
        if not f.is_file() or f.name.startswith("."):
            continue
        try:
            st = f.stat()
            if st.st_size < 1024:
                continue
            clean = re.sub(r"^\d+-", "", f.name)
            sig = (clean, st.st_size)
            if sig in existing_sigs:
                continue
            stamp = datetime.datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d_%H-%M-%S")
            stem = re.sub(r"[^A-Za-z0-9._ -]+", "_", re.sub(r"(\.gcode)?\.3mf$", "", clean, flags=re.I)).strip(" _")[:45] or "print"
            dest_dir = ARCHIVED_DIR / f"{stamp}_{stem}"
            dest_dir.mkdir(parents=True, exist_ok=True)
            dest = dest_dir / f.name
            tmp = dest_dir / f".{f.name}.tmp.{os.getpid()}"
            shutil.copy2(f, tmp)
            if not zipfile.is_zipfile(tmp):
                try:
                    tmp.unlink()
                except OSError:
                    pass
                continue
            os.replace(tmp, dest)
            existing_sigs.add(sig)
        except OSError:
            continue


def _match_archived_3mfs(prints: list) -> dict:
    prints = [p for p in (prints or []) if _normalize_queue_printer_id(p.get("printer_id")) == "x2d"]
    if not prints:
        return {}
    _archive_ha_media_3mfs()
    candidates = []
    seen_real = set()
    for root in (ARCHIVED_DIR, HA_MEDIA_DIR):
        if not root.exists():
            continue
        for f in root.rglob("*.3mf"):
            if not f.is_file() or f.name.startswith("."):
                continue
            try:
                st = f.stat()
                if st.st_size < 1024 or not zipfile.is_zipfile(f):
                    continue
                ak = _clean_match_key(f.name)
                if not ak:
                    continue
                sig = (re.sub(r"^\d+-", "", f.name), st.st_size)
                if sig in seen_real:
                    continue
                seen_real.add(sig)
                ts_cands = [st.st_mtime]
                m = re.match(r"^(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})_", f.parent.name)
                has_dir_ts = False
                if m:
                    try:
                        dt_naive = datetime.datetime.strptime(m.group(1), "%Y-%m-%d_%H-%M-%S")
                        ts_cands = [
                            dt_naive.timestamp(),
                            dt_naive.replace(tzinfo=datetime.timezone.utc).timestamp(),
                        ]
                        has_dir_ts = True
                    except ValueError:
                        pass
                candidates.append((ak, ts_cands, has_dir_ts, st.st_size, st.st_mtime, f))
            except OSError:
                continue

    # Pre-compute tight owners (<= 300s) for timestamped archive folders so a file
    # downloaded for print #88 (09:20) is never falsely assigned to earlier print #87 (08:25)
    tight_owner = {}
    for ak, ts_cands, has_dir_ts, sz, mtime, f in candidates:
        if not has_dir_ts:
            continue
        f_key = str(f.resolve())
        best_o = None
        for p in prints:
            pid = str(p.get("id") or "")
            pk = _clean_match_key(p.get("name") or "")
            if not pid or pid == "LIVE" or not pk:
                continue
            if not (pk == ak or pk in ak or ak in pk):
                continue
            s_ts = (p.get("start_ms") or 0) / 1000.0
            d = min(abs(tc - s_ts) for tc in ts_cands)
            if d <= 300 and (not best_o or d < best_o[0]):
                best_o = (d, pid)
        if best_o:
            tight_owner[f_key] = best_o[1]

    matched = {}
    for p in prints:
        pid = str(p.get("id") or "")
        if not pid or pid == "LIVE":
            continue
        pk = _clean_match_key(p.get("name") or "")
        if not pk or pk in ("unknown", "untitledprint", "untitled"):
            continue
        s_ts = (p.get("start_ms") or 0) / 1000.0
        best = None
        for ak, ts_cands, has_dir_ts, sz, mtime, f in candidates:
            exact_name = (pk == ak)
            name_hit = _names_match(pk, ak) or (len(pk) >= 12 and len(ak) >= 12 and pk[:12] == ak[:12])
            if not name_hit:
                continue
            diff = min(abs(tc - s_ts) for tc in ts_cands)
            owner = tight_owner.get(str(f.resolve()))
            if owner and owner != pid and diff > 900:
                continue
            if diff <= 7200:
                score = (0 if has_dir_ts else 1, diff)
            elif exact_name or not has_dir_ts:
                score = (2 if exact_name else 3, diff)
            else:
                continue
            if not best or score < best[0]:
                best = (score, sz, mtime, f)
        if best:
            _, sz, mtime, f = best
            clean_name = re.sub(r"^\d+-", "", f.name)
            matched[pid] = {
                "abs_path": str(f.resolve()),
                "item": {
                    "name": clean_name,
                    "size_bytes": sz,
                    "editable": False,
                    "has_gcode": True,
                    "source": "archive",
                    "plate_count": 1,
                    "objects": [],
                    "uploaded_at": datetime.datetime.fromtimestamp(mtime, datetime.timezone.utc).isoformat(),
                    "path": f"/api/archive/{urllib.parse.quote(pid)}/{urllib.parse.quote(clean_name)}",
                },
            }
    return matched


def _sync_makerworld_urls_db(mw_map: dict) -> dict:
    """Persist resolved MakerWorld URLs into prints.db and restore historical URLs rotated out of cloud cache."""
    if not PRINTS_DB_PATH.exists():
        return mw_map
    out = dict(mw_map or {})
    try:
        with contextlib.closing(sqlite3.connect(str(PRINTS_DB_PATH), timeout=10)) as conn:
            cols = {r[1] for r in conn.execute("PRAGMA table_info(prints)").fetchall()}
            if "makerworld_url" not in cols:
                return out
            has_pid_col = "printer_id" in cols
            q_sql = "SELECT id, print_name, makerworld_url, printer_id FROM prints" if has_pid_col else "SELECT id, print_name, makerworld_url, 'x2d' FROM prints"
            rows = conn.execute(q_sql).fetchall()
            updates = []
            for row_id, pname, stored_url, row_printer in rows:
                if _normalize_queue_printer_id(row_printer) != "x2d":
                    continue
                pid = str(row_id)
                cur_url = str(stored_url or "").strip()
                resolved_url = str((out.get(pid) or {}).get("url") or "").strip()
                if resolved_url and resolved_url.startswith("https://makerworld.com/"):
                    if cur_url != resolved_url:
                        updates.append((resolved_url, int(row_id)))
                elif cur_url.startswith("https://makerworld.com/") and pid not in out:
                    out[pid] = {"url": cur_url, "title": str(pname or ""), "model_id": ""}
            if updates:
                conn.executemany("UPDATE prints SET makerworld_url = ? WHERE id = ?", updates)
                conn.commit()
    except (OSError, sqlite3.Error, ValueError, TypeError) as exc:
        sys.stderr.write(f"[vault] failed syncing makerworld_url with prints.db: {exc}\n")
    return out


def rebuild_index(refresh_cloud: bool = False) -> dict:
    """Rebuild the library/project index without holding the cache lock across network I/O."""
    global _REBUILD_IN_PROGRESS
    with _INDEX_CACHE_LOCK:
        _REBUILD_IN_PROGRESS = True
    try:
        # Fetch cloud tasks BEFORE acquiring _INDEX_LOCK so slow internet never stalls readers (VAULT-22).
        cloud_tasks = _fetch_cloud_tasks_cached(force=refresh_cloud)
        with _INDEX_LOCK:
            return _rebuild_index_locked(refresh_cloud=refresh_cloud, cloud_tasks=cloud_tasks)
    finally:
        with _INDEX_CACHE_LOCK:
            _REBUILD_IN_PROGRESS = False


def _rebuild_index_locked(refresh_cloud: bool = False, cloud_tasks: list | None = None) -> dict:
    _migrate_legacy_per_print_files()
    LIBRARY_DIR.mkdir(parents=True, exist_ok=True)
    _feed_dir().mkdir(parents=True, exist_ok=True)

    prints = []
    if TIMELINE_PATH.exists():
        try:
            prints = json.loads(TIMELINE_PATH.read_text(encoding="utf-8")).get("prints", [])
        except Exception:
            prints = []

    db = _load_links_db()
    meta_path = LIBRARY_DIR / ".meta.json"
    lib_meta = {}
    if meta_path.exists():
        try:
            lib_meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            lib_meta = {}

    master_by_name = {}
    meta_dirty = False
    lib_entries = []
    for f in LIBRARY_DIR.iterdir():
        try:
            if not f.is_file() or f.name.startswith(".") or not f.name.lower().endswith(".3mf"):
                continue
            lib_entries.append((f.stat().st_mtime, f))
        except OSError:
            continue
    lib_entries.sort(key=lambda pair: pair[0], reverse=True)
    for _mtime, f in lib_entries:
        try:
            st = f.stat()
        except OSError:
            continue
        fmeta = lib_meta.get(f.name)
        if not isinstance(fmeta, dict) or fmeta.get("_size") != st.st_size or fmeta.get("_mtime") != int(st.st_mtime):
            try:
                fmeta = inspect_3mf_path(f)
            except Exception:
                fmeta = {"editable": True, "has_gcode": False, "plate_count": 1, "objects": []}
            fmeta["_size"] = st.st_size
            fmeta["_mtime"] = int(st.st_mtime)
            lib_meta[f.name] = fmeta
            meta_dirty = True

        master_by_name[f.name] = {
            "name": f.name,
            "size_bytes": st.st_size,
            "mtime": int(st.st_mtime),
            "editable": bool(fmeta.get("editable", True)),
            "has_gcode": bool(fmeta.get("has_gcode", False)),
            "plate_count": int(fmeta.get("plate_count", 1)),
            "objects": fmeta.get("objects", []),
            "design_model_id": fmeta.get("design_model_id", ""),
            "designer": fmeta.get("designer", ""),
            "title": fmeta.get("title", ""),
            "key": _clean_match_key(fmeta.get("title") or f.name),
            "name_key": _clean_match_key(f.name),
            "uploaded_at": datetime.datetime.fromtimestamp(st.st_mtime, datetime.timezone.utc).isoformat(),
            "path": f"/api/master/{urllib.parse.quote(f.name)}",
            "linked_pids": [],
        }

    if meta_dirty:
        try:
            _atomic_write_text(meta_path, json.dumps(lib_meta, indent=2))
        except OSError as exc:
            sys.stderr.write(f"[vault] failed writing {meta_path}: {exc}\n")

    x2d_prints = [p for p in prints if _normalize_queue_printer_id(p.get("printer_id")) == "x2d"]
    if cloud_tasks is None:
        cloud_tasks = _fetch_cloud_tasks_cached(force=refresh_cloud)
    mw_map = _sync_makerworld_urls_db(_resolve_makerworld_map(x2d_prints, cloud_tasks))

    # Combine explicit shortcut links + automatic Master Project matching (respecting unlinks)
    index = {}
    for p in prints:
        pid = str(p.get("id") or "")
        if not pid:
            continue
        explicit = [n for n in db["links"].get(pid, []) if n in master_by_name]
        unlinked = set(db["unlinked"].get(pid, []))
        pk = _clean_match_key(p.get("name") or "")
        mw = mw_map.get(pid) or {}
        p_model_id = mw.get("model_id", "")

        items = []
        seen_names = set()
        for fname in explicit:
            m = master_by_name[fname]
            seen_names.add(fname)
            m["linked_pids"].append(pid)
            items.append({
                "name": m["name"],
                "size_bytes": m["size_bytes"],
                "editable": m["editable"],
                "has_gcode": m["has_gcode"],
                "source": "master",
                "link_type": "linked",
                "plate_count": m["plate_count"],
                "objects": m["objects"],
                "uploaded_at": m["uploaded_at"],
                "path": m["path"],
            })

        # Auto-shortcut any Master Project matching DesignModelId or cleaned name/title
        for fname, m in master_by_name.items():
            if fname in seen_names or fname in unlinked:
                continue
            model_hit = bool(p_model_id and m["design_model_id"] and p_model_id == m["design_model_id"])
            name_hit = bool(
                pk and (_names_match(pk, m["name_key"]) or _names_match(pk, m["key"]))
            )
            if model_hit or name_hit:
                seen_names.add(fname)
                m["linked_pids"].append(pid)
                items.append({
                    "name": m["name"],
                    "size_bytes": m["size_bytes"],
                    "editable": m["editable"],
                    "has_gcode": m["has_gcode"],
                    "source": "master",
                    "link_type": "auto",
                    "plate_count": m["plate_count"],
                    "objects": m["objects"],
                    "uploaded_at": m["uploaded_at"],
                    "path": m["path"],
                })

        if items:
            index[pid] = items

    arch_matches = _match_archived_3mfs(x2d_prints)
    arch_map = {}
    for pid, entry in arch_matches.items():
        arch_map[pid] = {"name": entry["item"]["name"], "abs_path": entry["abs_path"]}
        existing = index.setdefault(pid, [])
        if not any(x["name"] == entry["item"]["name"] for x in existing):
            existing.append(entry["item"])

    try:
        _atomic_write_text(ARCHIVE_MAP_PATH, json.dumps(arch_map, indent=2))
    except OSError as exc:
        sys.stderr.write(f"[vault] failed writing {ARCHIVE_MAP_PATH}: {exc}\n")

    _atomic_write_text(INDEX_PATH, json.dumps(index, indent=2))

    master_list = [
        {k: v for k, v in m.items() if k not in ("key", "name_key")}
        for m in master_by_name.values()
    ]
    _atomic_write_text(LINKS_OUT_PATH, json.dumps({"makerworld": mw_map, "master_files": master_list}, indent=2))

    res = {"projects": index, "master_files": master_list, "makerworld": mw_map}
    global _INDEX_CACHE, _INDEX_CACHE_TS
    with _INDEX_CACHE_LOCK:
        _INDEX_CACHE = res
        _INDEX_CACHE_TS = time.monotonic()
    return res


def get_cached_index(force: bool = False, refresh_cloud: bool = False) -> dict:
    if not force and not refresh_cloud:
        with _INDEX_CACHE_LOCK:
            if _INDEX_CACHE is not None and (
                (time.monotonic() - _INDEX_CACHE_TS) < INDEX_CACHE_TTL or _REBUILD_IN_PROGRESS
            ):
                return _INDEX_CACHE
    return rebuild_index(refresh_cloud=refresh_cloud)


def _resolve_viewer_sources(pid: str, task_hint: str = "", gcode_hint: str = "") -> dict:
    """Locate Master editable .3mf and/or sliced .gcode.3mf for client-side GPU viewer."""
    master_path = None
    archive_path = None
    if str(pid or "").lower() == "live":
        cand = _find_live_cache_3mf(task_hint, gcode_hint)
        if cand and cand.is_file():
            archive_path = cand
    else:
        if INDEX_PATH.exists():
            try:
                proj_idx = json.loads(INDEX_PATH.read_text(encoding="utf-8")).get(pid, [])
                for item in proj_idx:
                    if item.get("source") == "master":
                        cand = LIBRARY_DIR / item["name"]
                        if cand.is_file():
                            master_path = cand
                            break
            except (OSError, ValueError, KeyError, TypeError) as exc:
                sys.stderr.write(f"[vault] failed reading project index for {pid}: {exc}\n")
        if ARCHIVE_MAP_PATH.exists():
            try:
                am = json.loads(ARCHIVE_MAP_PATH.read_text(encoding="utf-8"))
                if pid in am:
                    cand = pathlib.Path(am[pid]["abs_path"])
                    if cand.is_file():
                        archive_path = cand
            except (OSError, ValueError, KeyError, TypeError) as exc:
                sys.stderr.write(f"[vault] failed reading archive map for {pid}: {exc}\n")
    has_gcode = False
    gcode_src = archive_path or master_path
    if gcode_src and gcode_src.is_file():
        try:
            with zipfile.ZipFile(str(gcode_src), "r") as zf:
                has_gcode = any(n.startswith("Metadata/") and n.endswith(".gcode") for n in zf.namelist())
        except (OSError, zipfile.BadZipFile) as exc:
            sys.stderr.write(f"[vault] failed inspecting gcode archive {gcode_src}: {exc}\n")
    return {
        "master_path": master_path,
        "archive_path": archive_path,
        "gcode_path": gcode_src if has_gcode else None,
        "has_master": master_path is not None,
        "master_name": master_path.name if master_path else "",
        "has_gcode": has_gcode,
        "archive_name": archive_path.name if archive_path else "",
    }


def _find_live_cache_3mf(task: str = "", gcode: str = ""):
    media_root = WWW_DIR / "media" / "ha-bambulab"
    if not media_root.exists():
        return None
    cands = []
    for d in media_root.iterdir():
        cdir = d / "prints" / "cache"
        if cdir.is_dir():
            for f in cdir.iterdir():
                if f.is_file() and f.name.endswith(".gcode.3mf"):
                    cands.append(f)
    if not cands:
        return None

    def _norm(s):
        return re.sub(r"[^a-z0-9]+", "", (s or "").lower())

    gcode_base = pathlib.Path(gcode).name if gcode else ""
    # Generic internal .3mf plate paths like "/data/Metadata/plate_1.gcode" are sent
    # for every cloud/multi-plate print and would falsely match older "*_plate_1.gcode.3mf" files.
    is_generic_plate = bool(re.fullmatch(r"plate_?\d+\.gcode(\.3mf)?", gcode_base, re.I))
    ng = "" if is_generic_plate else _norm(gcode_base)
    nt = _norm(task)
    by_mtime = sorted(cands, key=lambda x: x.stat().st_mtime, reverse=True)
    if nt:
        for f in by_mtime:
            fn = _norm(f.name)
            if nt in fn or (fn and fn in nt):
                return f
    if ng:
        for f in by_mtime:
            fn = _norm(f.name)
            if ng in fn or (fn and fn in ng):
                return f
    # VAULT-20: never serve a stale previous print's cached model when caller named a specific job
    if ng or nt or is_generic_plate:
        return None
    return max(cands, key=lambda x: x.stat().st_mtime)


def get_live_gcode(task: str = "", gcode: str = "", target_layer: int = 1) -> dict:
    src = _find_live_cache_3mf(task, gcode)
    if not src:
        return {"error": "No cached .gcode.3mf found yet for active print"}
    target_layer = max(1, int(target_layer or 1))
    lines = []
    cur_layer = 0
    total_layers = 0
    z_height = None
    in_target = False
    total_layer_lines = 0

    def _scan_lines(fp):
        nonlocal cur_layer, total_layers, z_height, in_target, total_layer_lines
        re_lnum = re.compile(r"^;\s*layer\s+num/total_layer_count:\s*(\d+)\s*/\s*(\d+)", re.I)
        re_z = re.compile(r"^;\s*Z_HEIGHT:\s*([0-9.]+)", re.I)
        for raw in fp:
            s = raw.decode("utf-8", errors="ignore").rstrip("\r\n") if isinstance(raw, (bytes, bytearray)) else raw.rstrip("\r\n")
            m_ln = re_lnum.match(s)
            if m_ln:
                cur_layer = int(m_ln.group(1))
                total_layers = int(m_ln.group(2))
                in_target = (cur_layer == target_layer)
                if cur_layer > target_layer and lines:
                    break
            elif s.startswith("; CHANGE_LAYER") and total_layers == 0:
                cur_layer += 1
                in_target = (cur_layer == target_layer)
                if cur_layer > target_layer and lines:
                    break
            if in_target:
                mz = re_z.match(s)
                if mz:
                    z_height = mz.group(1)
                total_layer_lines += 1
                if len(lines) < 280:
                    lines.append(s)

    # Prefer sidecar extracted .gcode if present alongside .gcode.3mf for speed
    sidecar = src.with_name(src.name[:-4] + ".gcode") if src.name.endswith(".3mf") else None
    if sidecar and sidecar.is_file():
        with sidecar.open("rb") as fp:
            _scan_lines(fp)
    else:
        with zipfile.ZipFile(src) as zf:
            gfiles = [n for n in zf.namelist() if n.startswith("Metadata/") and n.endswith(".gcode")]
            if not gfiles:
                return {"error": "No .gcode found inside .gcode.3mf"}
            gfile = max(gfiles, key=lambda n: zf.getinfo(n).file_size)
            with zf.open(gfile) as fp:
                _scan_lines(fp)

    return {
        "src_name": re.sub(r"^\d+-", "", src.name),
        "layer": target_layer,
        "total_layers": total_layers or cur_layer or target_layer,
        "z_height": z_height,
        "total_layer_lines": total_layer_lines,
        "truncated": total_layer_lines > len(lines),
        "lines": lines,
    }


def get_print_details(print_id: int) -> dict | None:
    if not PRINTS_DB_PATH.exists():
        return None
    conn = sqlite3.connect(f"file:{PRINTS_DB_PATH}?mode=ro", uri=True, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        pcols = {r[1] for r in conn.execute("PRAGMA table_info(prints)").fetchall()}
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        ha_col = ", ha_event_log" if "ha_event_log" in pcols else ""
        row = conn.execute(
            f"SELECT id, slicer_settings, raw_telemetry{ha_col} FROM prints WHERE id = ?",
            (int(print_id),),
        ).fetchone()
        if row is None:
            return None
        events: list[dict] = []
        if "print_events" in tables:
            for er in conn.execute(
                "SELECT id, event_type, event_at, progress_pct, layer, from_slot, to_slot,"
                " from_spool_id, to_spool_id, hms_code, summary, details_json"
                " FROM print_events WHERE print_id = ? ORDER BY event_at ASC, id ASC",
                (int(print_id),),
            ).fetchall():
                events.append(
                    {
                        "id": er["id"],
                        "type": er["event_type"] or "",
                        "at": er["event_at"] or "",
                        "pct": er["progress_pct"],
                        "layer": er["layer"],
                        "from_slot": er["from_slot"] or "",
                        "to_slot": er["to_slot"] or "",
                        "from_spool_id": er["from_spool_id"],
                        "to_spool_id": er["to_spool_id"],
                        "hms": er["hms_code"] or "",
                        "summary": er["summary"] or "",
                        "details": er["details_json"] or "",
                    }
                )
        return {
            "id": row["id"],
            "slicer_settings": row["slicer_settings"] or "",
            "raw_telemetry": row["raw_telemetry"] or "",
            "ha_event_log": (row["ha_event_log"] or "") if "ha_event_log" in pcols else "",
            "events": events,
        }
    finally:
        conn.close()


_QUEUE_THREAD_LOCK = threading.RLock()
# MUST match ha-config/queue_manager.py `_queue_lock()` so Vault CRUD and the HA
# shell_command fallback (still used by --dev previews and the queue sensor)
# serialize on the same flock instead of silently racing on print_queue.json.
QUEUE_LOCK_NAME = ".print_queue.lock"


@contextlib.contextmanager
def _queue_file_lock(www_dir: pathlib.Path):
    with _QUEUE_THREAD_LOCK, _shared_flock(www_dir / QUEUE_LOCK_NAME):
        yield


def _normalize_queue_priority(val) -> str:
    return _vault_queue_store.normalize_queue_priority(val)


def _normalize_queue_printer_id(val) -> str:
    return _vault_queue_store.normalize_queue_printer_id(val)


def _load_queue_unlocked(q_path: pathlib.Path) -> dict:
    return _vault_queue_store.load_queue_unlocked(q_path)


def read_queue_data() -> dict:
    return _vault_queue_store.read_queue_data(_feed_dir(), _queue_file_lock)


def mutate_queue_data(action: str, payload: dict) -> tuple[int, dict]:
    return _vault_queue_store.mutate_queue_data(_feed_dir(), _queue_file_lock, _atomic_write_text, action, payload)


def _ping_ha_entity_async(auth_header: str, entity_id: str):
    if not auth_header or not auth_header.lower().startswith("bearer "):
        return

    def _run():
        try:
            url = HA_API_URL.rstrip("/") + "/services/homeassistant/update_entity"
            req = urllib.request.Request(
                url,
                data=json.dumps({"entity_id": entity_id}).encode("utf-8"),
                headers={"Authorization": auth_header, "Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=3) as resp:
                resp.read(64)
        except (OSError, urllib.error.URLError, ValueError):
            pass

    threading.Thread(target=_run, daemon=True).start()


def _sync_ha_input_select_async(auth_header: str, entity_id: str, option: str):
    """Best-effort sync of X2D nozzle input_select so binary_sensor.x2d_nozzle_size_mismatch stays accurate."""
    if not auth_header or not auth_header.lower().startswith("bearer ") or not entity_id or not option:
        return

    def _run():
        try:
            url = HA_API_URL.rstrip("/") + "/services/input_select/select_option"
            req = urllib.request.Request(
                url,
                data=json.dumps({"entity_id": entity_id, "option": option}).encode("utf-8"),
                headers={"Authorization": auth_header, "Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=3) as resp:
                resp.read(64)
        except (OSError, urllib.error.URLError, ValueError):
            pass

    threading.Thread(target=_run, daemon=True).start()


def _parse_sid_list(raw) -> list[int]:
    return [int(x.strip().lstrip("#")) for x in str(raw or "").split(",") if x.strip().lstrip("#").isdigit()]


def _allocate_spool_grams(
    prev_sids: list[int],
    prev_weight: float,
    old_alloc: dict[int, float],
    new_sids: list[int],
    new_weight: float,
) -> tuple[dict[int, float], list[float]]:
    """Single source of truth allocating total print grams across new_sids.

    Returns (new_alloc_by_spool_id, new_row_grams_aligned_to_new_sids).
    """
    new_alloc: dict[int, float] = {}
    new_row_grams: list[float] = []
    tot_w = round(float(new_weight or 0.0), 2)
    if new_sids and tot_w > 0:
        if len(new_sids) == len(prev_sids) and old_alloc and prev_weight > 0:
            prev_seq_g = [old_alloc.get(int(s), prev_weight / len(prev_sids)) for s in prev_sids]
            psum = sum(prev_seq_g) or prev_weight
            new_row_grams = [round(tot_w * (g / psum), 2) for g in prev_seq_g]
        else:
            per = round(tot_w / len(new_sids), 2)
            new_row_grams = [per for _ in new_sids]
        drift = round(tot_w - sum(new_row_grams), 2)
        if drift and new_row_grams:
            new_row_grams[-1] = round(max(0.0, new_row_grams[-1] + drift), 2)
        for sid, gv in zip(new_sids, new_row_grams):
            new_alloc[int(sid)] = round(new_alloc.get(int(sid), 0.0) + gv, 2)
    elif new_sids:
        new_row_grams = [0.0 for _ in new_sids]
    return new_alloc, new_row_grams


def _parse_cal_meta(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except (ValueError, TypeError):
        return {}


def _resync_print_spools(
    conn: sqlite3.Connection,
    print_id: int,
    row_grams: list[float] | None = None,
) -> list[dict] | None:
    """Re-align print_spools to prints.spool_id / filament_weight_g after a manual edit.

    Matches surviving rows by spool_id (not by index) so removing an earlier roll
    preserves the kept roll's slot/extruder/calibration, while newly added/swapped
    rolls start with blank calibration columns. Returns the synced rows in the same
    shape as stack_stats.py, or None if the DB predates schema v4.
    """
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if "print_spools" not in tables:
        return None
    ps_cols = {r[1] for r in conn.execute("PRAGMA table_info(print_spools)").fetchall()}
    has_cal = {"k_value", "flow_rate", "pa_nozzle", "pa_calibrated_at", "cal_meta"}.issubset(ps_cols)
    prow = conn.execute(
        "SELECT filament, filament_id, spool_id, filament_weight_g FROM prints WHERE id = ?", (print_id,)
    ).fetchone()
    if not prow:
        return None
    raw_fil, raw_fid, raw_sid, cur_wg = prow
    sids = _parse_sid_list(raw_sid)
    tot_w = float(cur_wg or 0.0)
    cal_sel = ", k_value, flow_rate, pa_nozzle, pa_calibrated_at, cal_meta" if has_cal else ""
    existing = conn.execute(
        "SELECT id, seq, spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams"
        + cal_sel + " FROM print_spools WHERE print_id = ? ORDER BY seq ASC",
        (print_id,),
    ).fetchall()

    if not sids:
        if existing:
            old_sum = sum(float(r[9] or 0) for r in existing)
            for idx, r in enumerate(existing):
                if old_sum > 0:
                    new_g = round(tot_w * (float(r[9] or 0) / old_sum), 2)
                else:
                    new_g = round(tot_w / len(existing), 2)
                conn.execute("UPDATE print_spools SET spool_id = NULL, grams = ? WHERE id = ?", (new_g, r[0]))
        elif tot_w > 0:
            names = [x.strip() for x in str(raw_fil or "").split(",") if x.strip()]
            fids = [int(x.strip()) for x in str(raw_fid or "").split(",") if x.strip().isdigit()]
            fn_v = names[0] if names else ""
            mat_v = _detect_mat_token(fn_v)
            if has_cal:
                conn.execute(
                    "INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material,"
                    " color_hex, slot_key, extruder, grams, k_value, flow_rate, pa_nozzle, pa_calibrated_at, cal_meta)"
                    " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (print_id, 0, None, fids[0] if fids else None, fn_v, mat_v, "", "", "", round(tot_w, 2), "", "", "", "", ""),
                )
            else:
                conn.execute(
                    "INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material,"
                    " color_hex, slot_key, extruder, grams) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (print_id, 0, None, fids[0] if fids else None, fn_v, mat_v, "", "", "", round(tot_w, 2)),
                )
    else:
        by_sid: dict[int, list[tuple]] = {}
        for r in existing:
            if r[2] not in (None, ""):
                by_sid.setdefault(int(r[2]), []).append(r)

        if row_grams is not None and len(row_grams) == len(sids):
            grams_list = [round(float(g), 2) for g in row_grams]
        elif existing and len(sids) == len(existing) and sum(float(r[9] or 0.0) for r in existing) > 0:
            old_sum = sum(float(r[9] or 0.0) for r in existing)
            grams_list = [round(tot_w * (float(r[9] or 0.0) / old_sum), 2) for r in existing]
            drift = round(tot_w - sum(grams_list), 2)
            if drift and grams_list:
                grams_list[-1] = round(max(0.0, grams_list[-1] + drift), 2)
        else:
            prev_sids = [int(r[2]) for r in existing if r[2] not in (None, "")]
            old_alloc: dict[int, float] = {}
            for r in existing:
                if r[2] not in (None, ""):
                    old_alloc[int(r[2])] = old_alloc.get(int(r[2]), 0.0) + float(r[9] or 0.0)
            old_sum = sum(float(r[9] or 0.0) for r in existing)
            _, grams_list = _allocate_spool_grams(prev_sids, old_sum, old_alloc, sids, tot_w)

        names = [x.strip() for x in str(raw_fil or "").split(",") if x.strip()]
        fids = [int(x.strip()) for x in str(raw_fid or "").split(",") if x.strip().isdigit()]
        if len(names) == 1 and len(sids) > 1:
            names = names * len(sids)
        if len(fids) == 1 and len(sids) > 1:
            fids = fids * len(sids)

        # Allow filling in profile-only (spool_id IS NULL) rows in-place when count matches.
        all_unassigned = bool(existing) and len(sids) == len(existing) and all(r[2] in (None, "") for r in existing)

        conn.execute("DELETE FROM print_spools WHERE print_id = ?", (print_id,))
        for idx, sid in enumerate(sids):
            pool = by_sid.get(int(sid)) or []
            matched = pool.pop(0) if pool else None
            if matched is not None:
                fid_v = matched[3]
                fn_v = matched[4] or (names[idx] if idx < len(names) else "")
                mat_v = matched[5] or _detect_mat_token(fn_v)
                col_v = matched[6] or ""
                slot_v = matched[7] or ""
                ext_v = matched[8] or ""
                cal_vals = (
                    (matched[10] or "", matched[11] or "", matched[12] or "", matched[13] or "", matched[14] or "")
                    if has_cal else ()
                )
            elif all_unassigned:
                base_r = existing[idx]
                fid_v = base_r[3] if base_r[3] is not None else (fids[idx] if idx < len(fids) else None)
                fn_v = base_r[4] or (names[idx] if idx < len(names) else "")
                mat_v = base_r[5] or _detect_mat_token(fn_v)
                col_v = base_r[6] or ""
                slot_v = base_r[7] or ""
                ext_v = base_r[8] or ""
                cal_vals = ("", "", "", "", "") if has_cal else ()
            else:
                fid_v = fids[idx] if idx < len(fids) else None
                fn_v = names[idx] if idx < len(names) else ""
                mat_v = _detect_mat_token(fn_v)
                col_v = ""
                slot_v = ""
                ext_v = ""
                cal_vals = ("", "", "", "", "") if has_cal else ()
            gv = grams_list[idx] if idx < len(grams_list) else 0.0
            if has_cal:
                conn.execute(
                    "INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material,"
                    " color_hex, slot_key, extruder, grams, k_value, flow_rate, pa_nozzle, pa_calibrated_at, cal_meta)"
                    " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (print_id, idx, int(sid), fid_v, fn_v, mat_v, col_v, slot_v, ext_v, gv, *cal_vals),
                )
            else:
                conn.execute(
                    "INSERT INTO print_spools (print_id, seq, spool_id, filament_id, filament_name, material,"
                    " color_hex, slot_key, extruder, grams) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (print_id, idx, int(sid), fid_v, fn_v, mat_v, col_v, slot_v, ext_v, gv),
                )

    out = []
    for r in conn.execute(
        "SELECT spool_id, filament_id, filament_name, material, color_hex, slot_key, extruder, grams"
        + cal_sel + " FROM print_spools WHERE print_id = ? ORDER BY seq ASC",
        (print_id,),
    ).fetchall():
        entry = {
            "spool_id": r[0], "filament_id": r[1], "name": r[2] or "", "material": r[3] or "",
            "color": r[4] or "", "slot": r[5] or "", "extruder": r[6] or "", "grams": round(float(r[7] or 0), 2),
        }
        if has_cal:
            entry["k_value"] = r[8] or ""
            entry["flow_rate"] = r[9] or ""
            entry["pa_nozzle"] = r[10] or ""
            entry["pa_calibrated_at"] = r[11] or ""
            cm = _parse_cal_meta(r[12])
            if cm:
                entry["cal_meta"] = cm
        out.append(entry)
    return out


def _recompute_nozzle_weights(
    old_left: float,
    old_right: float,
    new_weight: float,
    synced_rows: list[dict] | None,
) -> tuple[float, float] | None:
    """Compute updated (left_weight_g, right_weight_g) after a spool/weight edit."""
    tot = round(max(0.0, float(new_weight or 0.0)), 2)
    if tot == 0.0:
        return 0.0, 0.0
    if synced_rows:
        l_sum = sum(float(r.get("grams") or 0.0) for r in synced_rows if str(r.get("extruder") or "").lower() == "left")
        r_sum = sum(float(r.get("grams") or 0.0) for r in synced_rows if str(r.get("extruder") or "").lower() == "right")
        if l_sum + r_sum > 0:
            new_l = round(tot * (l_sum / (l_sum + r_sum)), 2)
            return new_l, round(tot - new_l, 2)
    ol = max(0.0, float(old_left or 0.0))
    or_ = max(0.0, float(old_right or 0.0))
    if ol + or_ > 0:
        new_l = round(tot * (ol / (ol + or_)), 2)
        return new_l, round(tot - new_l, 2)
    return None


def _detect_mat_token(text: str) -> str:
    up = str(text or "").upper()
    for tok in ("PETG-CF", "PLA-CF", "PAHT-CF", "PA-CF", "ASA", "ABS", "TPU", "PETG", "PLA", "PVA", "PC", "PA"):
        if tok in up:
            return tok
    return "PLA"


_PRINT_EDIT_LOCK = threading.Lock()
_DB_WRITE_TIMEOUT_S = 10.0


def _spool_cost_per_gram(sp: dict) -> float:
    fil = sp.get("filament") or {}
    price = sp.get("price") if sp.get("price") not in (None, "", 0, 0.0) else fil.get("price")
    wt = sp.get("initial_weight") or sp.get("initial_g") or fil.get("weight") or 1000.0
    try:
        p = float(price)
        w = float(wt)
        if p > 0 and w > 0:
            return p / w
    except (TypeError, ValueError):
        pass
    return 0.018


def _fmt_sm_fil_name(fil: dict) -> str:
    vendor = ((fil.get("vendor") or {}).get("name") or "").strip()
    mat = str(fil.get("material") or "").strip()
    name = str(fil.get("name") or "").strip()
    nl = name.lower()
    if name and vendor and nl.startswith(vendor.lower()):
        if mat and mat.lower() not in nl:
            return f"{name} ({mat})"
        return name
    if name and mat and (nl.startswith(mat.lower() + " ") or nl == mat.lower()):
        return f"{vendor} {name}".strip() if vendor else name
    prefix = " ".join(x for x in (vendor, mat) if x)
    if prefix and name:
        return f"{prefix} - {name}"
    return name or prefix


def _rollback_spoolman_deltas(applied_deltas: list[tuple[int, float]]) -> list[int]:
    """Reverse previously applied Spoolman /use deltas; returns list of spool IDs whose rollback failed."""
    failed: list[int] = []
    for r_sid, r_d in reversed(applied_deltas):
        try:
            _spoolman_request("PUT", f"/api/v1/spool/{r_sid}/use", {"use_weight": -r_d})
        except Exception as rb_exc:
            failed.append(r_sid)
            sys.stderr.write(f"[vault] rollback failed for spool #{r_sid}: {rb_exc}\n")
    return failed


def update_print_record(print_id: int, body: dict) -> tuple[int, dict]:
    if not PRINTS_DB_PATH.exists():
        return 500, {"error": "prints.db not found"}
    if not isinstance(body, dict):
        return 400, {"error": "Invalid JSON body"}

    dry_run = body.get("dry_run") is True
    sql_sets = []
    sql_vals = []
    tl_patch = {}

    if "status" in body:
        st = str(body.get("status") or "").strip()
        if st not in ("Success", "Failed", "Cancelled"):
            return 400, {"error": "status must be Success, Failed, or Cancelled"}
        sql_sets.append("status = ?")
        sql_vals.append(st)
        tl_patch["status"] = st

    if "notes" in body:
        notes = str(body.get("notes") or "").strip()[:1000]
        sql_sets.append("notes = ?")
        sql_vals.append(notes)
        tl_patch["notes"] = notes

    if "spool_id" in body:
        raw_sids = str(body.get("spool_id") or "").strip()
        if raw_sids:
            parts = [p.strip().lstrip("#") for p in raw_sids.split(",") if p.strip().lstrip("#")]
            if not parts or any(not p.isdigit() or int(p) <= 0 for p in parts):
                return 400, {"error": "spool_id must be comma-separated positive integers (e.g. '24' or '19, 24')"}
            clean_sids = ", ".join(str(int(p)) for p in parts)
        else:
            clean_sids = ""
        sql_sets.append("spool_id = ?")
        sql_vals.append(clean_sids)
        tl_patch["spool_id"] = clean_sids

    if "weight_g" in body:
        try:
            wg = round(float(body.get("weight_g")), 1)
        except (TypeError, ValueError):
            return 400, {"error": "weight_g must be a number"}
        if wg < 0 or wg > 50000:
            return 400, {"error": "weight_g must be between 0 and 50000"}
        sql_sets.append("filament_weight_g = ?")
        sql_vals.append(wg)
        tl_patch["weight_g"] = wg

    if "cost" in body:
        try:
            cst = round(float(body.get("cost")), 2)
        except (TypeError, ValueError):
            return 400, {"error": "cost must be a number"}
        if cst < 0 or cst > 10000:
            return 400, {"error": "cost must be between 0 and 10000"}
        sql_sets.append("filament_cost = ?")
        sql_vals.append(cst)
        tl_patch["cost"] = cst

    if "name" in body:
        nm = str(body.get("name") or "").strip()[:200]
        if not nm:
            return 400, {"error": "name cannot be empty"}
        sql_sets.append("print_name = ?")
        sql_vals.append(nm)
        tl_patch["name"] = nm

    hw_install_slots: list[tuple[str, int | None]] = []
    if any(k in body for k in ("plate_id", "bed_type", "left_nozzle_id", "left_nozzle", "right_nozzle_id", "right_nozzle")):
        with contextlib.closing(sqlite3.connect(str(PRINTS_DB_PATH), timeout=_DB_WRITE_TIMEOUT_S)) as hw_conn:
            hw_conn.row_factory = sqlite3.Row
            _vault_hardware_store._ensure_ready(hw_conn)
            p_row_hw = hw_conn.execute("SELECT printer_id FROM prints WHERE id = ?", (int(print_id),)).fetchone()
            pr_id_hw = _vault_hardware_store._norm_printer(p_row_hw["printer_id"] if p_row_hw else "x2d")

            def _lookup_hw(raw_id, expected_kind: str):
                if raw_id is None or str(raw_id).strip() == "":
                    return None, None
                try:
                    iid = int(raw_id)
                except (TypeError, ValueError):
                    return None, f"{expected_kind}_id must be an integer"
                r = hw_conn.execute("SELECT * FROM hardware_items WHERE id = ?", (iid,)).fetchone()
                if r is None:
                    return None, f"Hardware item #{iid} not found"
                if str(r["kind"]) != expected_kind:
                    return None, f"Hardware item #{iid} is not a {expected_kind}"
                return r, None

            if "plate_id" in body:
                row_p, err_p = _lookup_hw(body.get("plate_id"), "plate")
                if err_p:
                    return 400, {"error": err_p}
                if row_p is not None:
                    sql_sets.extend(["plate_id = ?", "bed_type = ?"])
                    sql_vals.extend([int(row_p["id"]), str(row_p["name"])])
                    tl_patch["plate_id"] = int(row_p["id"])
                    tl_patch["bed"] = str(row_p["name"])
                    tl_patch["plate_style"] = str(row_p["visual_style"] or "")
                    tl_patch["plate_color"] = str(row_p["accent_color"] or "")
                    hw_install_slots.append((f"{pr_id_hw}:plate", int(row_p["id"])))
                else:
                    bed_txt = str(body.get("bed_type") or "").strip()[:120]
                    sql_sets.extend(["plate_id = ?", "bed_type = ?"])
                    sql_vals.extend([None, bed_txt])
                    tl_patch["plate_id"] = None
                    tl_patch["bed"] = bed_txt
                    tl_patch["plate_style"] = ""
                    tl_patch["plate_color"] = ""
            elif "bed_type" in body:
                bed_txt = str(body.get("bed_type") or "").strip()[:120]
                sql_sets.append("bed_type = ?")
                sql_vals.append(bed_txt)
                tl_patch["bed"] = bed_txt

            if "left_nozzle_id" in body:
                row_l, err_l = _lookup_hw(body.get("left_nozzle_id"), "nozzle")
                if err_l:
                    return 400, {"error": err_l}
                if row_l is not None:
                    sql_sets.extend(["left_nozzle_id = ?", "left_nozzle = ?"])
                    sql_vals.extend([int(row_l["id"]), str(row_l["name"])])
                    tl_patch["left_nozzle_id"] = int(row_l["id"])
                    tl_patch["left_nozzle"] = str(row_l["name"])
                    slot_l = "ender_s1_plus:nozzle" if pr_id_hw == "ender_s1_plus" else "x2d:left"
                    hw_install_slots.append((slot_l, int(row_l["id"])))
                else:
                    ln_txt = str(body.get("left_nozzle") or "").strip()[:120]
                    sql_sets.extend(["left_nozzle_id = ?", "left_nozzle = ?"])
                    sql_vals.extend([None, ln_txt])
                    tl_patch["left_nozzle_id"] = None
                    tl_patch["left_nozzle"] = ln_txt
            elif "left_nozzle" in body:
                ln_txt = str(body.get("left_nozzle") or "").strip()[:120]
                sql_sets.append("left_nozzle = ?")
                sql_vals.append(ln_txt)
                tl_patch["left_nozzle"] = ln_txt

            if "right_nozzle_id" in body:
                row_r, err_r = _lookup_hw(body.get("right_nozzle_id"), "nozzle")
                if err_r:
                    return 400, {"error": err_r}
                if row_r is not None:
                    sql_sets.extend(["right_nozzle_id = ?", "right_nozzle = ?"])
                    sql_vals.extend([int(row_r["id"]), str(row_r["name"])])
                    tl_patch["right_nozzle_id"] = int(row_r["id"])
                    tl_patch["right_nozzle"] = str(row_r["name"])
                    if pr_id_hw == "x2d":
                        hw_install_slots.append(("x2d:right", int(row_r["id"])))
                else:
                    rn_txt = str(body.get("right_nozzle") or "").strip()[:120]
                    sql_sets.extend(["right_nozzle_id = ?", "right_nozzle = ?"])
                    sql_vals.extend([None, rn_txt])
                    tl_patch["right_nozzle_id"] = None
                    tl_patch["right_nozzle"] = rn_txt
            elif "right_nozzle" in body:
                rn_txt = str(body.get("right_nozzle") or "").strip()[:120]
                sql_sets.append("right_nozzle = ?")
                sql_vals.append(rn_txt)
                tl_patch["right_nozzle"] = rn_txt

    if not sql_sets and not dry_run:
        return 400, {"error": "No editable fields provided"}

    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    sql_sets.append("updated_at = ?")
    sql_vals.append(now_iso)

    with _PRINT_EDIT_LOCK:
        # Phase A: Read current DB state and close connection BEFORE any Spoolman HTTP call
        # so log_print.py / log_ender_print.py are never blocked by a held SQLite write lock.
        with contextlib.closing(sqlite3.connect(str(PRINTS_DB_PATH), timeout=_DB_WRITE_TIMEOUT_S)) as conn:
            prev = conn.execute(
                "SELECT spool_id, filament_weight_g, filament_cost, left_weight_g, right_weight_g FROM prints WHERE id = ?",
                (int(print_id),),
            ).fetchone()
            if prev is None:
                return 404, {"error": "Print not found"}
            prev_sids_raw = str(prev[0] or "").strip()
            prev_sids = _parse_sid_list(prev_sids_raw)
            prev_weight = float(prev[1] or 0.0)
            prev_cost = float(prev[2] or 0.0)
            prev_left_w = float(prev[3] or 0.0)
            prev_right_w = float(prev[4] or 0.0)

            if not dry_run:
                if "expected_weight_g" in body and body.get("expected_weight_g") is not None:
                    try:
                        exp_w = float(body.get("expected_weight_g"))
                    except (TypeError, ValueError):
                        return 400, {"error": "expected_weight_g must be a number"}
                    if abs(prev_weight - exp_w) > 0.05:
                        return 409, {
                            "error": "This print weight was modified by another edit — reload and try again.",
                            "current_weight_g": prev_weight,
                            "current_spool_id": prev_sids_raw,
                        }
                if "expected_spool_id" in body and body.get("expected_spool_id") is not None:
                    exp_sids = _parse_sid_list(body.get("expected_spool_id"))
                    if exp_sids != prev_sids:
                        return 409, {
                            "error": "This print spool was modified by another edit — reload and try again.",
                            "current_weight_g": prev_weight,
                            "current_spool_id": prev_sids_raw,
                        }

            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            old_alloc: dict[int, float] = {}
            if "print_spools" in tables:
                for sid_r, g_r in conn.execute(
                    "SELECT spool_id, grams FROM print_spools WHERE print_id = ? ORDER BY seq ASC",
                    (int(print_id),),
                ).fetchall():
                    if sid_r is not None:
                        old_alloc[int(sid_r)] = old_alloc.get(int(sid_r), 0.0) + float(g_r or 0.0)
            if not old_alloc and prev_sids and prev_weight > 0:
                per = prev_weight / len(prev_sids)
                for sid in prev_sids:
                    old_alloc[int(sid)] = old_alloc.get(int(sid), 0.0) + per

        new_sids = _parse_sid_list(tl_patch["spool_id"]) if "spool_id" in tl_patch else prev_sids
        new_weight = float(tl_patch["weight_g"]) if "weight_g" in tl_patch else prev_weight
        sid_changed = "spool_id" in tl_patch and new_sids != prev_sids
        w_changed = "weight_g" in tl_patch and abs(new_weight - prev_weight) > 0.05

        want_reconcile = body.get("reconcile_spoolman") is True and (sid_changed or w_changed)
        want_metadata_refresh = (not want_reconcile) and sid_changed and bool(new_sids)
        warnings: list[str] = []
        reconciled_spools: dict[int, dict] = {}
        applied_deltas: list[tuple[int, float]] = []
        new_row_grams: list[float] | None = None
        deltas: dict[int, float] = {}
        est_cost = prev_cost
        final_cost = float(tl_patch["cost"]) if "cost" in tl_patch else prev_cost

        # Phase B: Spoolman lookups / adjustments (NO SQLite transaction held).
        if want_reconcile or (dry_run and (sid_changed or w_changed)):
            new_alloc, new_row_grams = _allocate_spool_grams(
                prev_sids, prev_weight, old_alloc, new_sids, new_weight
            )
            all_sids = sorted(set(old_alloc) | set(new_alloc))
            new_sid_set = set(new_sids)
            raw_deltas = {sid: round(new_alloc.get(sid, 0.0) - old_alloc.get(sid, 0.0), 2) for sid in all_sids}
            deltas = {sid: d for sid, d in raw_deltas.items() if abs(d) >= 0.05}

            before_used: dict[int, float] = {}
            missing_old_sids: set[int] = set()
            for sid in all_sids:
                try:
                    sp = _spoolman_request("GET", f"/api/v1/spool/{sid}")
                    reconciled_spools[sid] = sp
                    if sp.get("used_weight") is not None:
                        before_used[sid] = float(sp["used_weight"])
                except urllib.error.HTTPError as exc:
                    if exc.code == 404:
                        if sid in new_sid_set:
                            return 404, {"error": f"Selected spool #{sid} was not found in Spoolman."}
                        missing_old_sids.add(sid)
                        deltas.pop(sid, None)
                        warnings.append(f"Old spool #{sid} was deleted in Spoolman — skipped refund.")
                    else:
                        return 502, {"error": f"Spoolman lookup failed for spool #{sid}: HTTP {exc.code}"}
                except Exception as exc:
                    return 502, {"error": f"Spoolman lookup failed for spool #{sid}: {exc}"}

            if new_sids:
                calc_cost = 0.0
                for sid, gv in zip(new_sids, new_row_grams or [new_weight / len(new_sids)] * len(new_sids)):
                    calc_cost += gv * _spool_cost_per_gram(reconciled_spools.get(sid) or {})
                est_cost = round(calc_cost, 2)
                if body.get("recalc_cost") is True:
                    final_cost = est_cost
            else:
                est_cost = prev_cost

            if dry_run:
                preview_deltas = []
                for sid, d in deltas.items():
                    sp_obj = reconciled_spools.get(sid) or {}
                    fil_obj = sp_obj.get("filament") or {}
                    lbl = _fmt_sm_fil_name(fil_obj) or f"Spool #{sid}"
                    rem = sp_obj.get("remaining_weight")
                    rem_before = float(rem) if rem is not None else None
                    rem_after = round(max(0.0, rem_before - d), 1) if rem_before is not None else None
                    preview_deltas.append({
                        "spool_id": sid,
                        "label": lbl,
                        "delta_g": d,
                        "remaining_before_g": rem_before,
                        "remaining_after_g": rem_after,
                    })
                return 200, {
                    "dry_run": True,
                    "print_id": int(print_id),
                    "prev_spool_id": prev_sids_raw,
                    "prev_weight_g": prev_weight,
                    "new_spool_id": tl_patch.get("spool_id", prev_sids_raw),
                    "new_weight_g": new_weight,
                    "deltas": preview_deltas,
                    "old_cost": round(prev_cost, 2),
                    "est_cost": est_cost,
                    "final_cost": round(final_cost, 2),
                    "recalc_cost": body.get("recalc_cost") is True,
                    "had_no_spool": not bool(prev_sids),
                    "warnings": warnings,
                }

            try:
                for sid, d in deltas.items():
                    try:
                        _spoolman_request("PUT", f"/api/v1/spool/{sid}/use", {"use_weight": d})
                        applied_deltas.append((sid, d))
                    except (TimeoutError, urllib.error.URLError, OSError) as net_exc:
                        # Re-read before deciding whether Spoolman actually applied the write.
                        if sid in before_used:
                            try:
                                check_sp = _spoolman_request("GET", f"/api/v1/spool/{sid}")
                                cur_used = float(check_sp.get("used_weight"))
                                if abs((cur_used - before_used[sid]) - d) <= 0.1:
                                    reconciled_spools[sid] = check_sp
                                    applied_deltas.append((sid, d))
                                    warnings.append(f"Spool #{sid} timed out but change was confirmed applied.")
                                    continue
                            except (OSError, ValueError, TypeError) as re_exc:
                                sys.stderr.write(f"[vault] re-read after PUT timeout failed for spool #{sid}: {re_exc}\n")
                        raise net_exc
            except Exception as exc:
                failed_rb = _rollback_spoolman_deltas(applied_deltas)
                if failed_rb:
                    return 502, {"error": f"Spoolman failed and rollback also failed for #{failed_rb}: {exc}"}
                return 502, {"error": f"Spoolman reconciliation failed (rolled back): {exc}"}

            if deltas:
                tl_patch["spoolman_deltas"] = {str(k): v for k, v in deltas.items()}

            if new_sids:
                new_fnames = []
                new_fids = []
                for sid in new_sids:
                    fil_obj = (reconciled_spools.get(sid) or {}).get("filament") or {}
                    nm = _fmt_sm_fil_name(fil_obj) or f"Spool #{sid}"
                    fid = fil_obj.get("id")
                    new_fnames.append(nm)
                    new_fids.append(str(fid) if fid is not None else "")
                sql_sets.append("filament = ?")
                sql_vals.append(", ".join(new_fnames))
                tl_patch["filament"] = ", ".join(new_fnames)
                if any(new_fids):
                    sql_sets.append("filament_id = ?")
                    sql_vals.append(", ".join(x for x in new_fids if x))
                    tl_patch["filament_id"] = ", ".join(x for x in new_fids if x)
                if body.get("recalc_cost") is True:
                    if "cost" in tl_patch:
                        ci = sql_sets.index("filament_cost = ?")
                        sql_vals[ci] = est_cost
                    else:
                        sql_sets.append("filament_cost = ?")
                        sql_vals.append(est_cost)
                    tl_patch["cost"] = est_cost

        elif dry_run:
            return 200, {
                "dry_run": True,
                "print_id": int(print_id),
                "prev_spool_id": prev_sids_raw,
                "prev_weight_g": prev_weight,
                "new_spool_id": tl_patch.get("spool_id", prev_sids_raw),
                "new_weight_g": new_weight,
                "deltas": [],
                "old_cost": round(prev_cost, 2),
                "est_cost": round(prev_cost, 2),
                "final_cost": round(final_cost, 2),
                "recalc_cost": False,
                "had_no_spool": not bool(prev_sids),
                "warnings": [],
            }

        elif want_metadata_refresh:
            # vault/V-3: Record-only edits still refresh filament name/color/id from Spoolman.
            for sid in new_sids:
                try:
                    reconciled_spools[sid] = _spoolman_request("GET", f"/api/v1/spool/{sid}")
                except urllib.error.HTTPError as exc:
                    if exc.code == 404:
                        warnings.append(f"Spool #{sid} was not found in Spoolman — kept ID without metadata refresh.")
                    else:
                        warnings.append(f"Could not refresh spool #{sid} metadata (HTTP {exc.code}).")
                except Exception as exc:
                    warnings.append(f"Could not refresh spool #{sid} metadata: {exc}")
            new_fnames = []
            new_fids = []
            any_meta = False
            for sid in new_sids:
                fil_obj = (reconciled_spools.get(sid) or {}).get("filament") or {}
                if fil_obj:
                    any_meta = True
                nm = _fmt_sm_fil_name(fil_obj) or f"Spool #{sid}"
                fid = fil_obj.get("id")
                new_fnames.append(nm)
                new_fids.append(str(fid) if fid is not None else "")
            if any_meta:
                sql_sets.append("filament = ?")
                sql_vals.append(", ".join(new_fnames))
                tl_patch["filament"] = ", ".join(new_fnames)
                if any(new_fids):
                    sql_sets.append("filament_id = ?")
                    sql_vals.append(", ".join(x for x in new_fids if x))
                    tl_patch["filament_id"] = ", ".join(x for x in new_fids if x)

        # Phase C: Commit SQLite update; if SQLite fails, reverse all applied Spoolman deltas!
        try:
            with contextlib.closing(sqlite3.connect(str(PRINTS_DB_PATH), timeout=_DB_WRITE_TIMEOUT_S)) as conn:
                conn.execute(f"UPDATE prints SET {', '.join(sql_sets)} WHERE id = ?", [*sql_vals, int(print_id)])
                if sid_changed or w_changed:
                    synced = _resync_print_spools(conn, int(print_id), row_grams=new_row_grams)
                    nw = _recompute_nozzle_weights(prev_left_w, prev_right_w, new_weight, synced)
                    if nw is not None:
                        nl, nr = nw
                        conn.execute(
                            "UPDATE prints SET left_weight_g = ?, right_weight_g = ? WHERE id = ?",
                            (nl, nr, int(print_id)),
                        )
                        tl_patch["left_weight_g"] = nl
                        tl_patch["right_weight_g"] = nr
                    if synced is not None:
                        if reconciled_spools:
                            for row in synced:
                                rsid = row.get("spool_id")
                                sp_obj = reconciled_spools.get(int(rsid)) if rsid is not None else None
                                if not sp_obj:
                                    continue
                                fil_obj = sp_obj.get("filament") or {}
                                fid = fil_obj.get("id")
                                fname = _fmt_sm_fil_name(fil_obj)
                                mat = str(fil_obj.get("material") or "").strip().upper()
                                chex = str(fil_obj.get("color_hex") or "").strip().lstrip("#")[:6].upper()
                                color = f"#{chex}" if len(chex) == 6 else (row.get("color") or "")
                                conn.execute(
                                    "UPDATE print_spools SET filament_id = ?, filament_name = ?, material = ?, color_hex = ?"
                                    " WHERE print_id = ? AND spool_id = ?",
                                    (fid, fname, mat, color, int(print_id), int(rsid)),
                                )
                                row["filament_id"] = fid
                                row["name"] = fname
                                row["material"] = mat
                                row["color"] = color
                        tl_patch["spools"] = synced
                conn.commit()
        except sqlite3.Error as db_exc:
            failed_rb = _rollback_spoolman_deltas(applied_deltas)
            is_locked = "locked" in str(db_exc).lower() or "busy" in str(db_exc).lower()
            status = 503 if is_locked else 500
            if failed_rb:
                return status, {"error": f"Database save failed ({db_exc}); Spoolman rollback FAILED for #{failed_rb}"}
            msg = f"Database save failed ({db_exc}); Spoolman changes were rolled back." if applied_deltas else f"Database save failed: {db_exc}"
            return status, {"error": msg}

        if deltas:
            for sid, d in deltas.items():
                sp_obj = reconciled_spools.get(sid) or {}
                fil_obj = sp_obj.get("filament") or {}
                lbl = _fmt_sm_fil_name(fil_obj) or f"Spool #{sid}"
                _log_spool_event("adjusted", sid, lbl, "", detail=f"print #{print_id} ({-d:+.1f}g)")

    if body.get("also_install") is True and hw_install_slots:
        installed_slots = []
        for slot_name, hid in hw_install_slots:
            ic, _ = _vault_hardware_store.install_hardware_slot(PRINTS_DB_PATH, slot_name, hid)
            if ic == 200:
                installed_slots.append(slot_name)
        if installed_slots:
            tl_patch["installed_slots"] = installed_slots

    feed_dir = _feed_dir()
    tl_path = feed_dir / "print_timeline.json"
    if tl_path.exists():
        try:
            with _timeline_lock(feed_dir):
                tl = json.loads(tl_path.read_text(encoding="utf-8"))
                for pr in tl.get("prints", []):
                    if str(pr.get("id")) == str(print_id):
                        pr.update(tl_patch)
                        break
                _atomic_write_text(tl_path, json.dumps(tl))
        except (OSError, ValueError, KeyError, TypeError) as exc:
            sys.stderr.write(f"[vault] failed patching print_timeline.json for #{print_id}: {exc}\n")

    resp = {"status": "ok", "print_id": int(print_id), "updated": tl_patch}
    if warnings:
        resp["warnings"] = warnings
    return 200, resp

def update_pause_reason(pause_id: int, reason) -> tuple[int, dict]:
    """11E.4: set the free-text reason on a print_pauses row and patch print_timeline.json."""
    if not PRINTS_DB_PATH.exists():
        return 500, {"error": "prints.db not found"}
    rs = str(reason or "").strip()[:80]
    with contextlib.closing(sqlite3.connect(str(PRINTS_DB_PATH), timeout=10)) as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='print_pauses'").fetchone():
            return 409, {"error": "Pause tracking requires prints.db schema v5 (full 11E deploy)"}
        row = conn.execute("SELECT print_id FROM print_pauses WHERE id = ?", (int(pause_id),)).fetchone()
        if not row:
            return 404, {"error": "Pause not found"}
        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
        conn.execute("UPDATE print_pauses SET reason = ?, updated_at = ? WHERE id = ?", (rs, now_iso, int(pause_id)))
        conn.commit()
    print_id = row[0]
    feed_dir = _feed_dir()
    tl_path = feed_dir / "print_timeline.json"
    if print_id is not None and tl_path.exists():
        try:
            with _timeline_lock(feed_dir):
                tl = json.loads(tl_path.read_text(encoding="utf-8"))
                for pr in tl.get("prints", []):
                    if str(pr.get("id")) == str(print_id):
                        for z in pr.get("pauses") or []:
                            if str(z.get("id")) == str(pause_id):
                                z["reason"] = rs
                        break
                _atomic_write_text(tl_path, json.dumps(tl))
        except (OSError, ValueError, KeyError, TypeError) as exc:
            sys.stderr.write(f"[vault] failed patching pause reason in print_timeline.json: {exc}\n")
    return 200, {"status": "ok", "pause_id": int(pause_id), "print_id": print_id, "reason": rs}


class VaultHandler(http.server.BaseHTTPRequestHandler):
    server_version = "BambuProjectVault/2.1"
    timeout = 60

    def log_message(self, fmt, *args):
        line = fmt % args
        if '"GET /api/health ' in line and '" 200 ' in line:
            return
        sys.stderr.write(f"[vault] {line}\n")

    def _send_cors(self):
        origin = self.headers.get("Origin", "").strip().rstrip("/")
        if is_allowed_origin(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Filename, X-Print-Id, If-None-Match")
        self.send_header("Access-Control-Expose-Headers", "ETag")
        self.send_header("Access-Control-Max-Age", "86400")

    def _send_json(self, code: int, obj: dict, etag: str = ""):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self._send_cors()
        self.send_header("Content-Type", "application/json")
        if etag:
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_cached_json_feed(self, data: dict):
        body = json.dumps(data).encode("utf-8")
        etag = f'"{hashlib.sha256(body).hexdigest()[:16]}"'
        inm = (self.headers.get("If-None-Match") or "").strip()
        if inm and (inm == etag or inm == f"W/{etag}" or etag in [x.strip() for x in inm.split(",")]):
            self.send_response(304)
            self._send_cors()
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            return
        self.send_response(200)
        self._send_cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors()
        self.end_headers()

    _ROUTES = {
        "GET": [
            (re.compile(r"/api/viewer-meta/([A-Za-z0-9_-]+)"), "_get_viewer_meta"),
            (re.compile(r"/api/raw3mf/([A-Za-z0-9_-]+)"), "_get_raw3mf"),
            (re.compile(r"/api/rawgcode/([A-Za-z0-9_-]+)"), "_get_rawgcode"),
            (re.compile(r"/api/print/(\d+)/details"), "_get_print_details"),
            (re.compile(r"/api/export/prints\.(csv|json)"), "_get_export_prints"),
            (re.compile(r"/api/queue"), "_get_queue"),
            (re.compile(r"/api/hardware/(\d+)/details"), "_get_hardware_details"),
            (re.compile(r"/api/hardware"), "_get_hardware"),
            (re.compile(r"/api/timeline"), "_get_timeline_feed"),
            (re.compile(r"/api/projects/index"), "_get_projects_index_feed"),
            (re.compile(r"/api/links/index"), "_get_links_index_feed"),
            (re.compile(r"/api/system/health"), "_get_system_health_feed"),
            (re.compile(r"/api/projects"), "_get_projects"),
            (re.compile(r"/api/master"), "_get_master_list"),
            (re.compile(r"/api/live-gcode"), "_get_live_gcode"),
            (re.compile(r"/api/spoolman/spools"), "_get_spoolman_spools"),
            (re.compile(r"/api/spoolman/history"), "_get_spoolman_history"),
            (re.compile(r"/api/archive/([A-Za-z0-9_-]+)/([^/]+)"), "_get_archive_file"),
            (re.compile(r"/api/master/([^/]+)"), "_get_master_file"),
            (re.compile(r"/api/projects/([A-Za-z0-9_-]+)/([^/]+)"), "_get_project_file"),
        ],
        "POST": [
            (re.compile(r"/api/print/(\d+)/update"), "_post_print_update"),
            (re.compile(r"/api/print/(\d+)/preview"), "_post_print_preview"),
            (re.compile(r"/api/pause/(\d+)/reason"), "_post_pause_reason"),
            (re.compile(r"/api/print/tags"), "_post_print_tags"),
            (re.compile(r"/api/queue"), "_post_queue"),
            (re.compile(r"/api/hardware/install"), "_post_hardware_install"),
            (re.compile(r"/api/hardware/(\d+)/service"), "_post_hardware_service"),
            (re.compile(r"/api/hardware/(\d+)"), "_post_hardware_update"),
            (re.compile(r"/api/hardware"), "_post_hardware_create"),
            (re.compile(r"/api/spoolman/assign"), "_post_spoolman_assign"),
            (re.compile(r"/api/spoolman/unassign"), "_post_spoolman_unassign"),
            (re.compile(r"/api/spoolman/update"), "_post_spoolman_update"),
            (re.compile(r"/api/ender/spool"), "_post_ender_spool"),
            (re.compile(r"/api/clear-logs"), "_post_clear_logs"),
            (re.compile(r"/api/link"), "_post_link"),
            (re.compile(r"/api/master"), "_post_upload"),
            (re.compile(r"/api/projects/([A-Za-z0-9_-]+)"), "_post_upload"),
        ],
        "DELETE": [
            (re.compile(r"/api/hardware/(\d+)"), "_delete_hardware_item"),
            (re.compile(r"/api/link"), "_delete_link"),
            (re.compile(r"/api/master/([^/]+)"), "_delete_master_file"),
            (re.compile(r"/api/projects/([A-Za-z0-9_-]+)/([^/]+)"), "_delete_project_link"),
        ],
    }

    def _dispatch(self, method: str, unknown_msg: str):
        try:
            parsed = urllib.parse.urlparse(self.path)
            if method == "GET" and parsed.path == "/api/health":
                return self._send_json(200, {"status": "ok", **_vault_feeds.probe_db_health(PRINTS_DB_PATH)})
            auth_hdr = self.headers.get("Authorization", "")
            if verify_ha_token is not _DEFAULT_VERIFY_HA_TOKEN:
                auth_state = "ok" if verify_ha_token(auth_hdr) else "unauthorized"
            else:
                auth_state = verify_ha_token_status(auth_hdr)
            if auth_state == "unreachable":
                self._drain_request_body()
                return self._send_json(503, {"error": "Home Assistant unreachable — cannot verify session"})
            if auth_state != "ok":
                self._drain_request_body()
                msg = "Unauthorized" if method == "GET" else "Unauthorized HA session"
                return self._send_json(401, {"error": msg})
            for pattern, handler_name in self._ROUTES.get(method, ()):
                match = pattern.fullmatch(parsed.path)
                if match:
                    return getattr(self, handler_name)(parsed, match)
            return self._send_json(404, {"error": unknown_msg})
        except (BrokenPipeError, ConnectionResetError, TimeoutError, socket.timeout):
            return
        except Exception as exc:
            sys.stderr.write(f"[vault] {method} error: {exc}\n")
            try:
                self._send_json(500, {"error": str(exc)})
            except (BrokenPipeError, ConnectionResetError):
                pass

    def do_GET(self):
        self._dispatch("GET", "Unknown route")

    def do_POST(self):
        self._dispatch("POST", "Unknown upload route")

    def do_DELETE(self):
        self._dispatch("DELETE", "Unknown delete route")

    def _drain_request_body(self, max_drain: int = 1024 * 1024) -> None:
        """Read a bounded slice before sending 401/413 so clients get JSON instead of TCP RST."""
        try:
            remaining = int(self.headers.get("Content-Length", "0") or 0)
        except ValueError:
            return
        to_read = min(max(0, remaining), max_drain)
        while to_read > 0:
            chunk = self.rfile.read(min(to_read, 65536))
            if not chunk:
                break
            to_read -= len(chunk)

    def _read_json_body(self, max_bytes: int = 65536) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length", "0") or 0)
        except ValueError:
            self._send_json(400, {"error": "Invalid Content-Length"})
            return None
        if length < 0 or length > max_bytes:
            self._send_json(413, {"error": f"JSON body too large (max {max_bytes // 1024} KB)"})
            return None
        if length == 0:
            return {}
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except ValueError:
            self._send_json(400, {"error": "Invalid JSON body"})
            return None
        if not isinstance(data, dict):
            self._send_json(400, {"error": "JSON body must be an object"})
            return None
        return data

    def _stream_file(self, fpath: pathlib.Path, content_type: str, download_name: str = "", cache_control: str = ""):
        size = fpath.stat().st_size
        self.send_response(200)
        self._send_cors()
        self.send_header("Content-Type", content_type)
        if download_name:
            safe_disp = re.sub(r'[\r\n"\\]+', "_", download_name)
            self.send_header("Content-Disposition", f'attachment; filename="{safe_disp}"')
        if cache_control:
            self.send_header("Cache-Control", cache_control)
        self.send_header("Content-Length", str(size))
        self.end_headers()
        with fpath.open("rb") as fh:
            shutil.copyfileobj(fh, self.wfile, length=262144)

    def _stream_request_to_temp(self, dest_dir: pathlib.Path, length: int, chunk_size: int = 262144) -> pathlib.Path:
        dest_dir.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(dir=dest_dir, prefix=".upload.", suffix=".tmp")
        tmp_path = pathlib.Path(tmp_name)
        remaining = length
        try:
            os.fchmod(fd, 0o644)
            with os.fdopen(fd, "wb") as out:
                while remaining > 0:
                    chunk = self.rfile.read(min(chunk_size, remaining))
                    if not chunk:
                        raise ValueError("Incomplete upload stream")
                    out.write(chunk)
                    remaining -= len(chunk)
                out.flush()
                os.fsync(out.fileno())
            return tmp_path
        except Exception:
            if tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass
            raise

    def _unlink_shortcut(self, pid: str, fn: str):
        with _edit_links_db() as db:
            if pid in db["links"] and fn in db["links"][pid]:
                db["links"][pid].remove(fn)
            ul = db["unlinked"].setdefault(pid, [])
            if fn not in ul:
                ul.append(fn)
        res = rebuild_index()
        return self._send_json(200, {"status": "unlinked", "items": res["projects"].get(pid, []), "master_files": res["master_files"]})

    # --- GET handlers ---
    def _get_viewer_meta(self, parsed, match):
        qs = urllib.parse.parse_qs(parsed.query)
        src = _resolve_viewer_sources(match.group(1), qs.get("task", [""])[0], qs.get("gcode", [""])[0])
        printed_plate = None
        arch_p = src.get("archive_path") or src.get("gcode_path")
        if arch_p and arch_p.is_file():
            try:
                with zipfile.ZipFile(str(arch_p), "r") as zf:
                    si_name = next((n for n in zf.namelist() if n.lower().endswith("slice_info.config")), None)
                    if si_name:
                        si_txt = _read_zip_member(zf, si_name, MAX_3MF_CONFIG_BYTES).decode("utf-8", errors="ignore")
                        m_idx = re.search(r'<metadata\s+key="index"\s+value="(\d+)"', si_txt)
                        if m_idx:
                            printed_plate = int(m_idx.group(1))
            except (OSError, zipfile.BadZipFile, ValueError) as exc:
                sys.stderr.write(f"[vault] viewer-meta plate read skipped for {arch_p}: {exc}\n")
        return self._send_json(200, {
            "has_master": src["has_master"],
            "master_name": src["master_name"],
            "has_gcode": src["has_gcode"],
            "archive_name": src["archive_name"],
            "printed_plate": printed_plate,
        })

    def _get_raw3mf(self, parsed, match):
        qs = urllib.parse.parse_qs(parsed.query)
        kind = qs.get("kind", ["master"])[0]
        src = _resolve_viewer_sources(match.group(1), qs.get("task", [""])[0], qs.get("gcode", [""])[0])
        fpath = (src["archive_path"] or src["master_path"]) if kind == "archive" else (src["master_path"] or src["archive_path"])
        if not fpath or not fpath.is_file():
            return self._send_json(404, {"error": "No .3mf file available for this print"})
        cache_hdr = "no-store" if str(match.group(1) or "").lower() == "live" else "private, max-age=300"
        self._stream_file(fpath, "model/3mf", cache_control=cache_hdr)

    def _get_rawgcode(self, parsed, match):
        qs = urllib.parse.parse_qs(parsed.query)
        src = _resolve_viewer_sources(match.group(1), qs.get("task", [""])[0], qs.get("gcode", [""])[0])
        gpath = src["gcode_path"]
        if not gpath or not gpath.is_file():
            return self._send_json(404, {"error": "No sliced .gcode available for this print"})
        deflate_info = None
        gz = None
        try:
            with zipfile.ZipFile(str(gpath), "r") as zf:
                gc_names = [n for n in zf.namelist() if n.startswith("Metadata/") and n.endswith(".gcode")]
                if gc_names:
                    gc_names.sort(key=lambda n: zf.getinfo(n).file_size, reverse=True)
                    target = gc_names[0]
                    deflate_info = _inspect_deflated_zip_member(gpath, zf, target, MAX_GCODE_UNCOMPRESSED_BYTES)
                    if deflate_info is None:
                        gz = _gzip_zip_member(zf, target, MAX_GCODE_UNCOMPRESSED_BYTES)
        except ValueError as exc:
            return self._send_json(413, {"error": str(exc)})
        if deflate_info is not None:
            data_offset, compress_size, crc32, file_size = deflate_info
            gz_header = b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff"
            gz_trailer = struct.pack("<II", crc32, file_size)
            total_len = len(gz_header) + compress_size + len(gz_trailer)
            self.send_response(200)
            self._send_cors()
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(total_len))
            cache_hdr = "no-store" if str(match.group(1) or "").lower() == "live" else "private, max-age=300"
            self.send_header("Cache-Control", cache_hdr)
            self.end_headers()
            self.wfile.write(gz_header)
            remaining = compress_size
            with gpath.open("rb") as fh:
                fh.seek(data_offset)
                while remaining > 0:
                    chunk = fh.read(min(262144, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            self.wfile.write(gz_trailer)
            return
        if not gz:
            return self._send_json(404, {"error": "No .gcode stream found inside archive"})
        self.send_response(200)
        self._send_cors()
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(gz)))
        cache_hdr = "no-store" if str(match.group(1) or "").lower() == "live" else "private, max-age=300"
        self.send_header("Cache-Control", cache_hdr)
        self.end_headers()
        self.wfile.write(gz)

    def _get_print_details(self, parsed, match):
        det = get_print_details(int(match.group(1)))
        if det is None:
            return self._send_json(404, {"error": "Print not found"})
        return self._send_json(200, det)

    def _get_timeline_feed(self, parsed, match):
        data = _vault_feeds.read_json_feed(_feed_dir(), "print_timeline.json", {"prints": []})
        return self._send_cached_json_feed(data if isinstance(data, dict) else {"prints": []})

    def _get_projects_index_feed(self, parsed, match):
        data = _vault_feeds.read_json_feed(_feed_dir(), "print_projects.json", {})
        return self._send_cached_json_feed(data if isinstance(data, dict) else {})

    def _get_links_index_feed(self, parsed, match):
        data = _vault_feeds.read_json_feed(_feed_dir(), "print_links.json", {})
        return self._send_cached_json_feed(data if isinstance(data, dict) else {})

    def _get_system_health_feed(self, parsed, match):
        fdir = _feed_dir()
        pi_h = _vault_feeds.read_json_feed(fdir, "pi_health.json", None)
        sv = _vault_feeds.read_json_feed(fdir, "stack_version.json", None)
        return self._send_json(200, {"pi_health": pi_h, "stack_version": sv, "db": _vault_feeds.probe_db_health(PRINTS_DB_PATH)})

    def _get_queue(self, parsed, match):
        return self._send_json(200, read_queue_data())

    def _post_queue(self, parsed, match):
        body = self._read_json_body(max_bytes=65536)
        if body is None:
            return
        action = str(body.get("action") or "").strip()
        payload = body.get("payload") if isinstance(body.get("payload"), dict) else {}
        code, res = mutate_queue_data(action, payload)
        return self._send_json(code, res)

    def _post_print_preview(self, parsed, match):
        body = self._read_json_body(max_bytes=65536)
        if body is None:
            return
        code, payload = update_print_record(int(match.group(1)), {**body, "dry_run": True})
        return self._send_json(code, payload)

    def _post_print_update(self, parsed, match):
        body = self._read_json_body(max_bytes=65536)
        if body is None:
            return
        pid = int(match.group(1))
        code, res = update_print_record(pid, body)
        if code == 200:
            auth = self.headers.get("Authorization", "")
            _ping_ha_entity_async(auth, "sensor.x2d_print_log_stats")
            upd = res.get("updated") or {}
            if body.get("reconcile_spoolman") and upd.get("spoolman_deltas"):
                _ping_ha_entity_async(auth, "sensor.spoolman_inventory_stats")
            if body.get("also_install") is True:
                if upd.get("left_nozzle") and "x2d:left" in (upd.get("installed_slots") or []):
                    _sync_ha_input_select_async(auth, "input_select.x2d_left_nozzle", upd["left_nozzle"])
                if upd.get("right_nozzle") and "x2d:right" in (upd.get("installed_slots") or []):
                    _sync_ha_input_select_async(auth, "input_select.x2d_right_nozzle", upd["right_nozzle"])
        return self._send_json(code, res)

    def _get_hardware(self, parsed, match):
        code, res = _vault_hardware_store.list_hardware(PRINTS_DB_PATH)
        return self._send_json(code, res)

    def _get_hardware_details(self, parsed, match):
        code, res = _vault_hardware_store.get_hardware_details(PRINTS_DB_PATH, int(match.group(1)))
        return self._send_json(code, res)

    def _post_hardware_service(self, parsed, match):
        body = self._read_json_body(max_bytes=4096)
        if body is None:
            return
        code, res = _vault_hardware_store.mark_hardware_serviced(
            PRINTS_DB_PATH, int(match.group(1)), str(body.get("note") or "")
        )
        return self._send_json(code, res)

    def _post_hardware_create(self, parsed, match):
        body = self._read_json_body(max_bytes=16384)
        if body is None:
            return
        code, res = _vault_hardware_store.create_hardware_item(PRINTS_DB_PATH, body)
        if code in (200, 201):
            item = res.get("item") or {}
            slot = item.get("installed_slot") or ""
            auth = self.headers.get("Authorization", "")
            if slot == "x2d:left":
                _sync_ha_input_select_async(auth, "input_select.x2d_left_nozzle", item.get("name", ""))
            elif slot == "x2d:right":
                _sync_ha_input_select_async(auth, "input_select.x2d_right_nozzle", item.get("name", ""))
        return self._send_json(code, res)

    def _post_hardware_update(self, parsed, match):
        body = self._read_json_body(max_bytes=16384)
        if body is None:
            return
        code, res = _vault_hardware_store.update_hardware_item(PRINTS_DB_PATH, int(match.group(1)), body)
        if code == 200:
            item = res.get("item") or {}
            slot = item.get("installed_slot") or ""
            auth = self.headers.get("Authorization", "")
            if slot == "x2d:left":
                _sync_ha_input_select_async(auth, "input_select.x2d_left_nozzle", item.get("name", ""))
            elif slot == "x2d:right":
                _sync_ha_input_select_async(auth, "input_select.x2d_right_nozzle", item.get("name", ""))
        return self._send_json(code, res)

    def _post_hardware_install(self, parsed, match):
        body = self._read_json_body(max_bytes=8192)
        if body is None:
            return
        slot = str(body.get("slot") or "").strip()
        item_id = body.get("item_id")
        if slot.startswith("x2d:") and self._x2d_print_state(allow_paused=False) == "active":
            return self._send_json(409, {"error": "Hardware swaps are blocked while an X2D print is active or paused"})
        if slot.startswith("ender_s1_plus:") and self._is_ender_print_active():
            return self._send_json(409, {"error": "Hardware swaps are blocked while an Ender S1+ print is active or paused"})
        code, res = _vault_hardware_store.install_hardware_slot(PRINTS_DB_PATH, slot, item_id)
        if code == 200:
            item = res.get("item")
            opt = item["name"] if item else "None / Empty"
            auth = self.headers.get("Authorization", "")
            if slot == "x2d:left":
                _sync_ha_input_select_async(auth, "input_select.x2d_left_nozzle", opt)
            elif slot == "x2d:right":
                _sync_ha_input_select_async(auth, "input_select.x2d_right_nozzle", opt)
        return self._send_json(code, res)

    def _delete_hardware_item(self, parsed, match):
        code, res = _vault_hardware_store.delete_hardware_item(PRINTS_DB_PATH, int(match.group(1)))
        return self._send_json(code, res)

    def _post_pause_reason(self, parsed, match):
        body = self._read_json_body(max_bytes=8192)
        if body is None:
            return
        code, res = update_pause_reason(int(match.group(1)), body.get("reason"))
        return self._send_json(code, res)

    def _get_export_prints(self, parsed, match):
        if not PRINTS_DB_PATH.exists():
            return self._send_json(404, {"error": "prints.db not found"})
        with contextlib.closing(sqlite3.connect(f"file:{PRINTS_DB_PATH}?mode=ro", uri=True, timeout=10)) as conn:
            conn.row_factory = sqlite3.Row
            rows = [dict(r) for r in conn.execute("SELECT * FROM prints ORDER BY id DESC").fetchall()]
        day = datetime.datetime.now().strftime("%Y-%m-%d_%H-%M")
        if match.group(1) == "json":
            body = json.dumps(rows, indent=2).encode("utf-8")
            ctype, ext = "application/json; charset=utf-8", "json"
        else:
            cols = [
                "id", "printer_id", "print_name", "status", "started_at", "finished_at", "duration",
                "filament", "filament_id", "spool_id", "filament_weight_g", "filament_cost",
                "bed_type", "left_nozzle", "right_nozzle", "left_weight_g", "right_weight_g",
                "left_k_value", "right_k_value", "tags", "notes", "slicer_settings",
            ]
            buf = io.StringIO()
            w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore")
            w.writeheader()
            for r in rows:
                w.writerow(r)
            body = buf.getvalue().encode("utf-8")
            ctype, ext = "text/csv; charset=utf-8", "csv"
        self.send_response(200)
        self._send_cors()
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Disposition", f'attachment; filename="bambu-prints-{day}.{ext}"')
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _get_projects(self, parsed, match):
        qs = urllib.parse.parse_qs(parsed.query)
        force = qs.get("force", ["0"])[0] in ("1", "true", "yes")
        refresh_cloud = qs.get("refresh_cloud", ["0"])[0] in ("1", "true", "yes")
        return self._send_json(200, get_cached_index(force=force, refresh_cloud=refresh_cloud))

    def _get_master_list(self, parsed, match):
        return self._send_json(200, {"master_files": get_cached_index()["master_files"]})

    def _get_live_gcode(self, parsed, match):
        qs = urllib.parse.parse_qs(parsed.query)
        try:
            lyr = int(qs.get("layer", ["1"])[0])
        except ValueError:
            lyr = 1
        data = get_live_gcode(qs.get("task", [""])[0], qs.get("gcode", [""])[0], lyr)
        return self._send_json(404 if "error" in data else 200, data)

    def _get_archive_file(self, parsed, match):
        pid = match.group(1)
        try:
            am = json.loads(ARCHIVE_MAP_PATH.read_text(encoding="utf-8"))
            entry = am.get(pid)
            fpath = pathlib.Path(entry["abs_path"]).resolve() if entry else None
        except (OSError, ValueError, KeyError, TypeError) as exc:
            sys.stderr.write(f"[vault] failed reading archive map for {pid}: {exc}\n")
            entry, fpath = None, None
        if not entry or not fpath or not fpath.is_file():
            return self._send_json(404, {"error": "Archived 3MF not found"})
        self._stream_file(fpath, "model/3mf", download_name=entry["name"])

    def _get_master_file(self, parsed, match):
        fn = urllib.parse.unquote(match.group(1))
        fpath = _resolve_safe_child(LIBRARY_DIR, fn)
        if not fpath or not fpath.is_file():
            return self._send_json(404, {"error": "Not found"})
        self._stream_file(fpath, "model/3mf", download_name=fpath.name)

    def _get_project_file(self, parsed, match):
        fn = urllib.parse.unquote(match.group(2))
        fpath = _resolve_safe_child(LIBRARY_DIR, fn)
        if not fpath or not fpath.is_file():
            return self._send_json(404, {"error": "Not found"})
        self._stream_file(fpath, "model/3mf", download_name=fpath.name)

    # --- POST handlers ---
    def _post_clear_logs(self, parsed, match):
        fdir = _feed_dir()
        fdir.mkdir(parents=True, exist_ok=True)
        (fdir / ".logs_cleared_ts").write_text(str(int(time.time())), encoding="utf-8")
        ph = fdir / "pi_health.json"
        if ph.exists():
            try:
                d = json.loads(ph.read_text(encoding="utf-8"))
                d["recent_issues"] = {"errors_24h": 0, "warnings_24h": 0, "items": []}
                _atomic_write_text(ph, json.dumps(d, separators=(",", ":")))
            except (OSError, ValueError, TypeError) as exc:
                sys.stderr.write(f"[vault] failed zeroing pi_health.json on clear-logs: {exc}\n")
        return self._send_json(200, {"status": "cleared"})

    def _post_link(self, parsed, match):
        body = self._read_json_body(max_bytes=65536)
        if body is None:
            return
        pid = str(body.get("print_id") or "").strip()
        mname = str(body.get("master_name") or "").strip()
        fpath = _resolve_safe_child(LIBRARY_DIR, mname)
        if not pid or not fpath or not fpath.is_file():
            return self._send_json(400, {"error": "Invalid print_id or master_name"})
        with _edit_links_db() as db:
            lst = db["links"].setdefault(pid, [])
            if mname not in lst:
                lst.append(mname)
            if pid in db["unlinked"] and mname in db["unlinked"][pid]:
                db["unlinked"][pid].remove(mname)
        res = rebuild_index()
        return self._send_json(200, {"status": "linked", "items": res["projects"].get(pid, []), "master_files": res["master_files"]})

    def _post_upload(self, parsed, match):
        try:
            clen = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self._send_json(400, {"error": "Invalid Content-Length"})
        if clen <= 0 or clen > MAX_UPLOAD_BYTES:
            self._drain_request_body()
            return self._send_json(413, {"error": f"File must be 1 byte .. {MAX_UPLOAD_BYTES // 1048576} MB"})

        try:
            tmp_path = self._stream_request_to_temp(_upload_staging_dir(), clen)
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        except (TimeoutError, socket.timeout):
            return

        try:
            info = inspect_3mf_path(tmp_path)
            raw_fn = urllib.parse.unquote(self.headers.get("X-Filename", "project.3mf"))
            safe_fn = sanitize_filename(raw_fn)
            conflict_policy = str(self.headers.get("X-Conflict-Policy") or "").strip().lower()
            reused = False
            replaced = False
            renamed = False
            dest = LIBRARY_DIR / safe_fn
            if dest.exists():
                if _file_sha256(dest) == _file_sha256(tmp_path):
                    reused = True
                    tmp_path.unlink(missing_ok=True)
                    tmp_path = None
                elif conflict_policy == "replace":
                    _move_to_trash(dest)
                    os.replace(tmp_path, dest)
                    tmp_path = None
                    replaced = True
                elif conflict_policy == "keep_both":
                    safe_fn = _unique_keep_both_name(LIBRARY_DIR, safe_fn)
                    dest = LIBRARY_DIR / safe_fn
                    os.replace(tmp_path, dest)
                    tmp_path = None
                    renamed = True
                else:
                    return self._send_json(409, {
                        "error": f"A different file named '{safe_fn}' already exists. Choose Replace or Keep Both.",
                        "conflict": True,
                        "existing_file": safe_fn,
                    })
            else:
                os.replace(tmp_path, dest)
                tmp_path = None
        except ValueError as exc:
            return self._send_json(400, {"error": str(exc)})
        finally:
            if tmp_path is not None and tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass

        pid = match.group(1) if match.lastindex else str(self.headers.get("X-Print-Id") or "").strip()
        if pid:
            with _edit_links_db() as db:
                lst = db["links"].setdefault(pid, [])
                if safe_fn not in lst:
                    lst.append(safe_fn)
                if pid in db["unlinked"] and safe_fn in db["unlinked"][pid]:
                    db["unlinked"][pid].remove(safe_fn)

        res = rebuild_index()
        return self._send_json(200, {
            "status": "ok",
            "file": safe_fn,
            "reused": reused,
            "replaced": replaced,
            "renamed": renamed,
            "info": info,
            "items": res["projects"].get(pid, []) if pid else [],
            "master_files": res["master_files"],
        })

    def _post_print_tags(self, parsed, match):
        body = self._read_json_body(max_bytes=65536)
        if body is None:
            return
        pid = str(body.get("print_id", "")).strip()
        if not pid.isdigit():
            return self._send_json(400, {"error": "Invalid print_id"})
        raw_tags = body.get("tags", [])
        if isinstance(raw_tags, str):
            raw_tags = [t.strip() for t in raw_tags.split(",")]
        elif not isinstance(raw_tags, list):
            return self._send_json(400, {"error": "tags must be a list or comma-separated string"})
        seen = set()
        clean_tags = []
        for t in raw_tags:
            s = str(t).strip()
            if s and s.lower() not in seen:
                seen.add(s.lower())
                clean_tags.append(s)
        tags_str = ", ".join(clean_tags)

        if not PRINTS_DB_PATH.exists():
            return self._send_json(500, {"error": "prints.db not found"})
        with contextlib.closing(sqlite3.connect(str(PRINTS_DB_PATH), timeout=10)) as conn:
            now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
            cur = conn.execute("UPDATE prints SET tags = ?, updated_at = ? WHERE id = ?", (tags_str, now_iso, int(pid)))
            conn.commit()
            if cur.rowcount == 0:
                return self._send_json(404, {"error": "Print not found"})

        feed_dir = _feed_dir()
        tl_path = feed_dir / "print_timeline.json"
        if tl_path.exists():
            try:
                with _timeline_lock(feed_dir):
                    tl = json.loads(tl_path.read_text(encoding="utf-8"))
                    for pr in tl.get("prints", []):
                        if str(pr.get("id")) == pid:
                            pr["tags"] = clean_tags
                            break
                    _atomic_write_text(tl_path, json.dumps(tl))
            except (OSError, ValueError, KeyError, TypeError) as exc:
                sys.stderr.write(f"[vault] failed patching print_timeline.json tags for {pid}: {exc}\n")

        return self._send_json(200, {"status": "ok", "print_id": int(pid), "tags": clean_tags})

    # --- DELETE handlers ---
    def _get_spoolman_spools(self, parsed, match):
        try:
            data = _fetch_spoolman_state()
            conflicts = _detect_dual_printer_conflicts(data, _moonraker_base_url())
            if conflicts:
                data["dual_conflicts"] = conflicts
        except urllib.error.HTTPError as exc:
            return self._send_json(502, {"error": f"SpoolmanSync HTTP {exc.code}"})
        except Exception as exc:
            return self._send_json(502, {"error": f"SpoolmanSync unreachable: {exc}"})
        return self._send_json(200, data)

    def _get_spoolman_history(self, parsed, match):
        return self._send_json(200, {"events": _read_spool_events(500)})

    def _x2d_print_state(self, allow_paused: bool = False) -> str:
        """Three-state X2D check: 'active' | 'idle' | 'unknown' (fails closed)."""
        auth = self.headers.get("Authorization") or ""
        if not auth:
            return "unknown"
        url = f"{HA_API_URL.rstrip('/')}/states/sensor.{PRINTER_PREFIX}_print_status"
        try:
            req = urllib.request.Request(url, headers={"Authorization": auth})
            with urllib.request.urlopen(req, timeout=3) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            state = str(data.get("state") or "").strip().lower()
            safe = ("idle", "finish", "failed", "offline") + (("pause", "paused") if allow_paused else ())
            blocked = ("running", "prepare", "slicing", "init") + (() if allow_paused else ("pause", "paused"))
            if state in blocked:
                return "active"
            if state in safe:
                return "idle"
            return "unknown"
        except Exception as exc:
            print(f"[vault] print_status check unavailable: {exc}", file=sys.stderr)
            return "unknown"

    def _is_print_active(self, allow_paused: bool = False) -> bool:
        return self._x2d_print_state(allow_paused=allow_paused) == "active"

    def _is_ender_print_active(self) -> bool:
        auth = self.headers.get("Authorization") or ""
        if not auth:
            return False
        url = f"{HA_API_URL.rstrip('/')}/states/sensor.ender_s1_plus_current_print_state"
        try:
            req = urllib.request.Request(url, headers={"Authorization": auth})
            with urllib.request.urlopen(req, timeout=3) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            state = str(data.get("state") or "").strip().lower()
            return state in ("printing", "paused")
        except Exception:
            return False

    def _post_spoolman_assign(self, parsed, match):
        body = self._read_json_body()
        if body is None:
            return
        override_offline = body.get("override_offline") is True
        x2d_st = self._x2d_print_state(allow_paused=True)
        if x2d_st == "active":
            return self._send_json(409, {"error": "Tray swaps are blocked while a print is active"})
        if x2d_st == "unknown" and not override_offline:
            return self._send_json(503, {
                "error": "Cannot confirm X2D printer is idle (status unavailable or HA unreachable).",
                "can_override_offline": True,
            })
        spool_id = body.get("spool_id")
        slot_key = str(body.get("slot_key") or "").strip()
        if not isinstance(spool_id, int) or isinstance(spool_id, bool) or spool_id <= 0:
            return self._send_json(400, {"error": "spool_id must be a positive integer"})
        if slot_key not in ("tray_1", "tray_2", "tray_3", "tray_4", "external_2"):
            return self._send_json(400, {"error": "Invalid slot_key"})
        allow_empty = body.get("allow_empty") is True or body.get("force") is True
        do_move = body.get("move") is True
        warnings: list[str] = []
        with _SPOOL_ASSIGN_LOCK:
            try:
                state = _fetch_spoolman_state()
                target = next((x for x in state["spools"] if x.get("id") == spool_id), None)
                if target is None:
                    return self._send_json(404, {"error": f"Spool #{spool_id} not found"})
                if not allow_empty and (target.get("archived") or (target.get("remaining_g") or 0) <= 0):
                    return self._send_json(409, {"error": f"Spool #{spool_id} is empty/archived and cannot be loaded"})
                tray = state["trays"].get(slot_key)
                if not tray or not tray.get("unique_id"):
                    return self._send_json(404, {"error": f"Tray {slot_key} not found in SpoolmanSync"})

                # Identify any spool currently occupying slot_key so direct swaps log 'unloaded' (VAULT-10).
                prev_holder = next(
                    (x for x in state["spools"] if x.get("tray_key") == slot_key and x.get("id") != spool_id),
                    None,
                )
                prev_holder_id = prev_holder.get("id") if prev_holder else None
                prev_holder_lbl = prev_holder.get("label", "") if prev_holder else ""

                # Cross-printer ownership check with offline Spoolman location fallback (VAULT-7).
                mr_base = _moonraker_base_url()
                ender_sid, ender_online = _ender_holder_spool_id(state, mr_base)
                unloaded_from_ender = False
                if ender_sid == spool_id:
                    holder_lbl = "Ender S1+" if ender_online else "Ender S1+ (offline)"
                    if not do_move:
                        return self._send_json(409, {
                            "error": f"Spool #{spool_id} is currently loaded on {holder_lbl}",
                            "current_holder": "ender_s1_plus",
                            "current_holder_slot": "ender_spool",
                            "current_holder_label": holder_lbl,
                            "can_move": True,
                            "ender_online": ender_online,
                        })
                    if not ender_online:
                        return self._send_json(503, {
                            "error": f"Ender S1+ is offline — cannot clear spool #{spool_id} from Moonraker before moving.",
                        })
                    ender_active = _is_ender_print_active(mr_base)
                    if ender_active is True:
                        return self._send_json(409, {"error": "Cannot move spool while Ender S1+ print is active"})
                    if mr_base:
                        _set_moonraker_spool_id(mr_base, None)
                        unloaded_from_ender = True
                        _log_spool_event("unloaded", spool_id, target.get("label", ""), "ender_spool")
                        _ping_ha_entity_async(self.headers.get("Authorization", ""), "sensor.ender_s1_plus_spool_id")

                try:
                    _spoolmansync_request("POST", "/api/spools", {"spoolId": spool_id, "trayId": tray["unique_id"]})
                except Exception as exc:
                    if unloaded_from_ender and mr_base:
                        try:
                            _set_moonraker_spool_id(mr_base, spool_id)
                            _log_spool_event("loaded", spool_id, target.get("label", ""), "ender_spool")
                            return self._send_json(502, {"error": f"Assign to X2D failed (restored spool #{spool_id} to Ender S1+): {exc}"})
                        except Exception as rb_exc:
                            return self._send_json(502, {"error": f"Assign to X2D failed AND Ender restore failed: {exc} / {rb_exc}"})
                    raise

                if prev_holder_id is not None:
                    _log_spool_event("unloaded", int(prev_holder_id), prev_holder_lbl, slot_key)
                _log_spool_event("loaded", spool_id, target.get("label", ""), slot_key, prev_spool_id=prev_holder_id)
                updated = _fetch_spoolman_state()
                conflicts = _detect_dual_printer_conflicts(updated, mr_base)
                if conflicts:
                    updated["dual_conflicts"] = conflicts
                return self._send_json(200, {"ok": True, "slot_key": slot_key, "tray_id": tray["unique_id"], "spool_id": spool_id, "warnings": warnings, **updated})
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", errors="ignore")[:300]
                return self._send_json(502, {"error": f"SpoolmanSync HTTP {exc.code}: {detail}"})
            except Exception as exc:
                return self._send_json(502, {"error": f"Assign failed: {exc}"})

    def _post_spoolman_unassign(self, parsed, match):
        body = self._read_json_body()
        if body is None:
            return
        override_offline = body.get("override_offline") is True
        x2d_st = self._x2d_print_state(allow_paused=True)
        if x2d_st == "active":
            return self._send_json(409, {"error": "Tray swaps are blocked while a print is active"})
        if x2d_st == "unknown" and not override_offline:
            return self._send_json(503, {
                "error": "Cannot confirm X2D printer is idle (status unavailable or HA unreachable).",
                "can_override_offline": True,
            })
        spool_id = body.get("spool_id")
        if not isinstance(spool_id, int) or isinstance(spool_id, bool) or spool_id <= 0:
            return self._send_json(400, {"error": "spool_id must be a positive integer"})
        with _SPOOL_ASSIGN_LOCK:
            try:
                prev_state = _fetch_spoolman_state()
                prev_sp = next((x for x in prev_state["spools"] if x.get("id") == spool_id), {}) or {}
                _spoolmansync_request("DELETE", "/api/spools", {"spoolId": spool_id})
                _log_spool_event("unloaded", spool_id, prev_sp.get("label", ""), prev_sp.get("tray_key") or "")
                updated = _fetch_spoolman_state()
                return self._send_json(200, {"ok": True, "spool_id": spool_id, **updated})
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", errors="ignore")[:300]
                return self._send_json(502, {"error": f"SpoolmanSync HTTP {exc.code}: {detail}"})
            except Exception as exc:
                return self._send_json(502, {"error": f"Unassign failed: {exc}"})

    def _post_ender_spool(self, parsed, match):
        body = self._read_json_body()
        if body is None:
            return
        mr_base = _moonraker_base_url()
        if not mr_base:
            return self._send_json(503, {"error": "ENDER_MOONRAKER_URL not configured"})
        raw_sid = body.get("spool_id")
        if raw_sid in (None, "", 0, "0"):
            next_sid = None
        elif isinstance(raw_sid, int) and not isinstance(raw_sid, bool) and raw_sid > 0:
            next_sid = raw_sid
        else:
            return self._send_json(400, {"error": "spool_id must be null or a positive integer"})
        allow_empty = body.get("allow_empty") is True or body.get("force") is True
        do_move = body.get("move") is True
        override_offline = body.get("override_offline") is True
        target: dict = {}
        warnings: list[str] = []

        with _SPOOL_ASSIGN_LOCK:
            # 1. Active print guard on Ender S1+ (allow swaps while paused for filament runout)
            try:
                with urllib.request.urlopen(f"{mr_base}/printer/objects/query?print_stats", timeout=4) as resp:
                    ps = (json.loads(resp.read().decode("utf-8")).get("result") or {}).get("status", {}).get("print_stats") or {}
                st = str(ps.get("state") or "").strip().lower()
                if st == "printing":
                    return self._send_json(409, {"error": "Ender S1+ spool swaps are blocked while a print is active"})
            except Exception as exc:
                return self._send_json(502, {"error": f"Unable to reach Ender S1+ Moonraker: {exc}"})

            # 2. Validate target spool in Spoolman (block empty/archived unless allow_empty)
            unloaded_x2d_slot = ""
            unloaded_x2d_tray_uid = ""
            if next_sid is not None:
                try:
                    target = _spoolman_request("GET", f"/api/v1/spool/{next_sid}")
                except urllib.error.HTTPError as exc:
                    if exc.code == 404:
                        return self._send_json(404, {"error": f"Spool #{next_sid} not found"})
                    return self._send_json(502, {"error": f"Spoolman HTTP {exc.code}"})
                except Exception as exc:
                    return self._send_json(502, {"error": f"Spoolman lookup failed: {exc}"})
                rem = float(target.get("remaining_weight") or 0.0)
                if not allow_empty and (target.get("archived") or rem <= 0):
                    return self._send_json(409, {"error": f"Spool #{next_sid} is empty/archived and cannot be loaded"})

                # 2b. Cross-printer ownership check: is this roll currently assigned to an X2D tray?
                x2d_slot = ""
                sm_trays: dict[str, dict] = {}
                try:
                    sm_state = _fetch_spoolman_state()
                    sm_trays = sm_state.get("trays") or {}
                    sm_hit = next((x for x in (sm_state.get("spools") or []) if x.get("id") == next_sid), None)
                    x2d_slot = str((sm_hit or {}).get("tray_key") or "").strip()
                except Exception:
                    raw_at = str((target.get("extra") or {}).get("active_tray") or "").strip('"').lower()
                    if raw_at:
                        x2d_slot = _slot_key_from_entity_or_uid(raw_at, raw_at)
                if x2d_slot:
                    slot_lbl = _SLOT_LABELS.get(x2d_slot, x2d_slot)
                    if not do_move:
                        return self._send_json(409, {
                            "error": f"Spool #{next_sid} is currently loaded in X2D ({slot_lbl})",
                            "current_holder": "x2d",
                            "current_holder_slot": x2d_slot,
                            "current_holder_label": f"X2D {slot_lbl}",
                            "can_move": True,
                        })
                    x2d_st = self._x2d_print_state() if hasattr(self, "_x2d_print_state") else ("active" if self._is_print_active() else "idle")
                    if x2d_st == "active":
                        return self._send_json(409, {"error": "Cannot move spool while X2D print is active"})
                    if x2d_st == "unknown" and not override_offline:
                        return self._send_json(503, {
                            "error": "Cannot confirm X2D printer is idle before moving spool.",
                            "can_override_offline": True,
                        })
                    try:
                        _spoolmansync_request("DELETE", "/api/spools", {"spoolId": next_sid})
                        unloaded_x2d_slot = x2d_slot
                        unloaded_x2d_tray_uid = str((sm_trays.get(x2d_slot) or {}).get("unique_id") or "")
                        target["location"] = ""
                    except Exception as exc:
                        return self._send_json(502, {"error": f"Failed unloading spool from X2D before move: {exc}"})

            # 3. Read current active Ender spool ID (best-effort)
            prev_sid = _get_ender_active_spool_id(mr_base)
            prev_sp: dict = {}
            if prev_sid and prev_sid != next_sid:
                try:
                    prev_sp = _spoolman_request("GET", f"/api/v1/spool/{prev_sid}")
                except Exception:
                    prev_sp = {}

            # 4. Update Moonraker active spool_id; roll back X2D unload on failure (VAULT-7).
            try:
                _set_moonraker_spool_id(mr_base, next_sid)
            except Exception as exc:
                if unloaded_x2d_slot and unloaded_x2d_tray_uid and next_sid is not None:
                    try:
                        _spoolmansync_request("POST", "/api/spools", {"spoolId": next_sid, "trayId": unloaded_x2d_tray_uid})
                        return self._send_json(502, {
                            "error": f"Moonraker update failed (restored spool #{next_sid} to X2D {unloaded_x2d_slot}): {exc}",
                        })
                    except Exception as rb_exc:
                        return self._send_json(502, {
                            "error": f"Moonraker update failed AND X2D restore failed for #{next_sid}: {exc} / {rb_exc}",
                        })
                if isinstance(exc, urllib.error.HTTPError):
                    detail = exc.read().decode("utf-8", errors="ignore")[:240]
                    return self._send_json(502, {"error": f"Moonraker HTTP {exc.code}: {detail}"})
                return self._send_json(502, {"error": f"Moonraker spool update failed: {exc}"})

            if unloaded_x2d_slot and next_sid is not None:
                _log_spool_event("unloaded", next_sid, _spool_display_label(target, next_sid), unloaded_x2d_slot)

            # 5. Record Swap Log events for Ender S1+
            if prev_sid and prev_sid != next_sid:
                _log_spool_event("unloaded", prev_sid, _spool_display_label(prev_sp, prev_sid), "ender_spool")
                if prev_sp.get("location") == ENDER_SPOOL_LOCATION:
                    try:
                        _spoolman_request("PATCH", f"/api/v1/spool/{prev_sid}", {"location": ""})
                    except Exception as exc:
                        warnings.append(f"Could not clear old spool #{prev_sid} location: {exc}")
            if next_sid is not None and next_sid != prev_sid:
                _log_spool_event("loaded", next_sid, _spool_display_label(target, next_sid), "ender_spool", prev_spool_id=prev_sid)
            if next_sid is not None:
                try:
                    _spoolman_request("PATCH", f"/api/v1/spool/{next_sid}", {"location": ENDER_SPOOL_LOCATION})
                except Exception as exc:
                    warnings.append(f"Could not set spool #{next_sid} location: {exc}")

            # 6. Ping HA to refresh the Ender spool sensor quickly (best-effort)
            _ping_ha_entity_async(self.headers.get("Authorization", ""), "sensor.ender_s1_plus_spool_id")
            return self._send_json(200, {
                "ok": True,
                "spool_id": next_sid,
                "previous_spool_id": prev_sid,
                "warnings": warnings,
            })

    def _post_spoolman_update(self, parsed, match):
        body = self._read_json_body()
        if body is None:
            return
        spool_id = body.get("spool_id")
        if not isinstance(spool_id, int) or isinstance(spool_id, bool) or spool_id <= 0:
            return self._send_json(400, {"error": "spool_id must be a positive integer"})
        try:
            spool = _spoolman_request("GET", f"/api/v1/spool/{spool_id}")
            spool_patch = {}
            if "comment" in body:
                spool_patch["comment"] = str(body.get("comment") or "")
            if "location" in body:
                spool_patch["location"] = str(body.get("location") or "")
            if "remaining_weight" in body and body.get("remaining_weight") not in (None, ""):
                spool_patch["remaining_weight"] = max(0.0, float(body["remaining_weight"]))
            if spool_patch:
                _spoolman_request("PATCH", f"/api/v1/spool/{spool_id}", spool_patch)

            fil_keys = ("k_value_left", "k_value_right", "flow_rate_left", "flow_rate_right", "pa_nozzle", "pa_nozzle_left", "pa_nozzle_right", "pa_calibrated_at")
            if any(k in body for k in fil_keys):
                fil = spool.get("filament") or {}
                fil_id = fil.get("id")
                if not fil_id:
                    return self._send_json(400, {"error": f"Spool #{spool_id} has no linked filament"})
                cur_extra = dict(fil.get("extra")) if isinstance(fil.get("extra"), dict) else {}
                for k in ("k_value_left", "k_value_right", "flow_rate_left", "flow_rate_right"):
                    if k in body:
                        v = body.get(k)
                        if v is None or str(v).strip() == "":
                            cur_extra.pop(k, None)
                        else:
                            cur_extra[k] = json.dumps(round(float(v), 4))
                for k in ("pa_nozzle", "pa_nozzle_left", "pa_nozzle_right", "pa_calibrated_at"):
                    if k in body:
                        v = str(body.get(k) or "").strip()
                        if v == "":
                            cur_extra.pop(k, None)
                        else:
                            cur_extra[k] = json.dumps(v)
                orig_extra = fil.get("extra") if isinstance(fil.get("extra"), dict) else {}
                meta = _sm_extra_json(orig_extra, "pa_updated_meta")
                now_iso = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
                changed_any = False
                for k in ("k_value_left", "k_value_right", "flow_rate_left", "flow_rate_right", "pa_nozzle_left", "pa_nozzle_right"):
                    if k in body and cur_extra.get(k) != orig_extra.get(k):
                        meta[k] = now_iso
                        changed_any = True
                if changed_any:
                    cur_extra["pa_updated_meta"] = json.dumps(json.dumps(meta))
                    cur_extra["pa_calibrated_at"] = json.dumps(now_iso[:10])
                _spoolman_request("PATCH", f"/api/v1/filament/{int(fil_id)}", {"extra": cur_extra})

            updated = _fetch_spoolman_state()
            return self._send_json(200, {"ok": True, "spool_id": spool_id, **updated})
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="ignore")[:300]
            return self._send_json(502, {"error": f"Spoolman HTTP {exc.code}: {detail}"})
        except (TypeError, ValueError) as exc:
            return self._send_json(400, {"error": f"Invalid field value: {exc}"})
        except Exception as exc:
            return self._send_json(502, {"error": f"Update failed: {exc}"})

    def _delete_link(self, parsed, match):
        body = self._read_json_body(max_bytes=65536)
        if body is None:
            return
        pid = str(body.get("print_id") or "").strip()
        mname = str(body.get("master_name") or "").strip()
        if not pid or not mname:
            return self._send_json(400, {"error": "Missing print_id or master_name"})
        return self._unlink_shortcut(pid, mname)

    def _delete_project_link(self, parsed, match):
        return self._unlink_shortcut(match.group(1), urllib.parse.unquote(match.group(2)))

    def _delete_master_file(self, parsed, match):
        fn = urllib.parse.unquote(match.group(1))
        fpath = _resolve_safe_child(LIBRARY_DIR, fn)
        if not fpath or not fpath.is_file():
            return self._send_json(404, {"error": "Not found"})
        trashed_path = _move_to_trash(fpath)
        with _edit_links_db() as db:
            for pid_k in list(db["links"].keys()):
                if fn in db["links"][pid_k]:
                    db["links"][pid_k].remove(fn)
        res = rebuild_index()
        return self._send_json(200, {
            "status": "trashed",
            "trashed_as": trashed_path.name,
            "retention_days": TRASH_RETENTION_DAYS,
            "master_files": res["master_files"],
        })


class ThreadingVaultServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address, RequestHandlerClass, bind_and_activate=True, max_concurrent: int = MAX_CONCURRENT_REQUESTS):
        self._max_concurrent = max(1, int(max_concurrent))
        self._req_sem = threading.BoundedSemaphore(self._max_concurrent)
        self._active_requests = 0
        self._active_cond = threading.Condition()
        self._shutdown_started = threading.Event()
        super().__init__(server_address, RequestHandlerClass, bind_and_activate=bind_and_activate)

    def process_request(self, request, client_address):
        if not self._req_sem.acquire(blocking=False):
            try:
                body = b'{"error":"Vault busy, try again"}'
                request.sendall(
                    b"HTTP/1.1 503 Service Unavailable\r\n"
                    b"Content-Type: application/json\r\n"
                    + f"Content-Length: {len(body)}\r\n".encode("ascii")
                    + b"Connection: close\r\n\r\n"
                    + body
                )
            except OSError:
                pass
            self.shutdown_request(request)
            return
        with self._active_cond:
            self._active_requests += 1
        try:
            super().process_request(request, client_address)
        except Exception:
            with self._active_cond:
                self._active_requests -= 1
                self._active_cond.notify_all()
            self._req_sem.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            with self._active_cond:
                self._active_requests -= 1
                self._active_cond.notify_all()
            self._req_sem.release()

    def graceful_shutdown(self, timeout: float = 8.0) -> None:
        """Stop accepting new requests and wait for in-flight requests to finish (VAULT-24)."""
        if self._shutdown_started.is_set():
            return
        self._shutdown_started.set()
        self.shutdown()
        deadline = time.monotonic() + max(0.1, float(timeout))
        with self._active_cond:
            while self._active_requests > 0:
                rem = deadline - time.monotonic()
                if rem <= 0:
                    sys.stderr.write(f"[vault] graceful shutdown timed out with {self._active_requests} active request(s)\n")
                    break
                self._active_cond.wait(timeout=rem)
        self.server_close()


def _install_shutdown_handlers(server: ThreadingVaultServer) -> None:
    def _handle_signal(signum, _frame):
        sys.stderr.write(f"[vault] received signal {signum}; draining in-flight requests...\n")
        threading.Thread(target=server.graceful_shutdown, kwargs={"timeout": 8.0}, daemon=True).start()

    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, _handle_signal)
        except (ValueError, OSError):
            pass


_TL_SIG_CACHE: dict = {"key": None, "sig": ("", ())}
_CLOUD_RETRY_DELAY_S = 180.0


def _timeline_content_sig() -> tuple[str, tuple[str, ...]]:
    """Content-keyed timeline signature: (sha256(prints), sorted x2d print ids).

    Ignores volatile top-level timestamps like generated_ms and file mtime so
    unchanged timeline rewrites never trigger index rebuilds or Bambu Cloud calls.
    """
    try:
        if not TIMELINE_PATH.exists():
            return ("", ())
        st = TIMELINE_PATH.stat()
        stat_key = (str(TIMELINE_PATH), st.st_size, st.st_mtime_ns)
        if _TL_SIG_CACHE.get("key") == stat_key:
            return _TL_SIG_CACHE["sig"]
        raw = json.loads(TIMELINE_PATH.read_text(encoding="utf-8"))
        prints = raw.get("prints", []) if isinstance(raw, dict) else []
        if not isinstance(prints, list):
            prints = []
        canon = json.dumps(prints, separators=(",", ":"), sort_keys=True).encode("utf-8")
        digest = hashlib.sha256(canon).hexdigest()
        x2d_ids = tuple(sorted({
            str(p.get("id"))
            for p in prints
            if isinstance(p, dict) and p.get("id") is not None and str(p.get("id")) != ""
            and _normalize_queue_printer_id(p.get("printer_id")) == "x2d"
        }))
        sig = (digest, x2d_ids)
        _TL_SIG_CACHE["key"] = stat_key
        _TL_SIG_CACHE["sig"] = sig
        return sig
    except (OSError, ValueError):
        return ("", ())


def _library_snapshot() -> tuple:
    lib_snap = []
    if LIBRARY_DIR.exists():
        for f in sorted(LIBRARY_DIR.iterdir()):
            if not f.is_file() or f.name.startswith(".") or not f.name.lower().endswith(".3mf"):
                continue
            try:
                st = f.stat()
                lib_snap.append((f.name, st.st_size, st.st_mtime_ns))
            except OSError:
                pass
    tl_sig = _timeline_content_sig()
    media_snap = []
    for root in (ARCHIVED_DIR, HA_MEDIA_DIR):
        if not root.exists():
            continue
        for f in sorted(root.rglob("*.3mf")):
            if not f.is_file() or f.name.startswith("."):
                continue
            try:
                st = f.stat()
                media_snap.append((f.name, st.st_size, st.st_mtime_ns))
            except OSError:
                pass
    return (tuple(lib_snap), tl_sig, tuple(media_snap))


def _new_watch_state() -> dict:
    return {"last_snap": _library_snapshot(), "retry_cloud_at": None}


def _watch_library_step(state: dict, now: float | None = None, retry_delay_s: float = _CLOUD_RETRY_DELAY_S) -> bool:
    now_ts = time.monotonic() if now is None else float(now)
    cur_snap = _library_snapshot()
    last_snap = state["last_snap"]
    if cur_snap != last_snap:
        prev_x2d = set(last_snap[1][1]) if len(last_snap) > 1 and last_snap[1] else set()
        cur_x2d = set(cur_snap[1][1]) if len(cur_snap) > 1 and cur_snap[1] else set()
        new_x2d = bool(cur_x2d - prev_x2d)
        # Assign last_snap only AFTER rebuild_index succeeds so a failed rebuild is retried (V-1).
        rebuild_index(refresh_cloud=new_x2d)
        state["last_snap"] = cur_snap
        if new_x2d:
            state["retry_cloud_at"] = now_ts + float(retry_delay_s)
        sys.stderr.write(f"[vault] Detected vault/timeline/media change (refresh_cloud={new_x2d}); rebuilt index\n")
        return True
    retry_at = state.get("retry_cloud_at")
    if retry_at is not None and now_ts >= retry_at:
        rebuild_index(refresh_cloud=True)
        state["retry_cloud_at"] = None
        sys.stderr.write("[vault] Completed delayed post-print cloud refresh; rebuilt index\n")
        return True
    return False


def _watch_library_loop():
    state = _new_watch_state()
    while True:
        time.sleep(10)
        try:
            _watch_library_step(state)
        except Exception as exc:
            sys.stderr.write(f"[vault] library watcher error: {exc}\n")



def _spoolmansync_request(method: str, path: str, payload: dict | None = None, timeout: int = 10):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{SPOOLMANSYNC_URL}{path}", data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="ignore")
        return json.loads(raw) if raw else {}


def _sm_clean_hex_list(raw) -> list[str]:
    out = []
    for part in str(raw or "").split(","):
        hx = re.sub(r"[^0-9A-Fa-f]", "", part.strip())
        if len(hx) >= 6:
            out.append(f"#{hx[:6].upper()}")
    return out


def _spoolman_request(method: str, path: str, payload: dict | None = None, timeout: int = 10):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{SPOOLMAN_URL}{path}", data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="ignore")
        return json.loads(raw) if raw else {}


def _sm_extra_str(extra: dict | None, key: str) -> str:
    if not isinstance(extra, dict):
        return ""
    val = extra.get(key)
    if val is None:
        return ""
    return str(val).strip('"').strip()


_SPOOL_EVENTS_FILE = pathlib.Path("/data/db/spool_events.jsonl")
_SLOT_LABELS = _vault_spool_events.SLOT_LABELS


def _spool_display_label(sp: dict | None, spool_id: int | None = None) -> str:
    return _vault_spool_events.spool_display_label(sp, spool_id)


def _moonraker_base_url() -> str:
    return (ENDER_MOONRAKER_URL or os.environ.get("ENDER_MOONRAKER_URL", "")).strip().rstrip("/")


def _get_ender_active_spool_id(mr_base: str = "") -> int | None:
    base = (mr_base or _moonraker_base_url()).rstrip("/")
    if not base:
        return None
    try:
        with urllib.request.urlopen(f"{base}/server/spoolman/spool_id", timeout=3) as resp:
            raw_sid = (json.loads(resp.read().decode("utf-8")).get("result") or {}).get("spool_id")
            if isinstance(raw_sid, int) and raw_sid > 0:
                return raw_sid
    except Exception:
        return None
    return None


def _set_moonraker_spool_id(mr_base: str, spool_id: int | None) -> None:
    # Moonraker's /server/spoolman/spool_id calls int(val) whenever "spool_id" is present;
    # omit the key (empty JSON object) to clear/unload the active spool.
    payload = {"spool_id": int(spool_id)} if spool_id is not None else {}
    req = urllib.request.Request(
        f"{mr_base.rstrip('/')}/server/spoolman/spool_id",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        resp.read()


def _get_ender_active_spool_status(mr_base: str = "") -> tuple[int | None, bool]:
    """Return (active_spool_id_or_None, moonraker_reachable)."""
    base = (mr_base or _moonraker_base_url()).rstrip("/")
    if not base:
        return None, False
    try:
        with urllib.request.urlopen(f"{base}/server/spoolman/spool_id", timeout=3) as resp:
            raw_sid = (json.loads(resp.read().decode("utf-8")).get("result") or {}).get("spool_id")
            if isinstance(raw_sid, int) and raw_sid > 0:
                return raw_sid, True
            return None, True
    except Exception:
        return None, False


def _ender_holder_spool_id(sm_state: dict | None, mr_base: str = "") -> tuple[int | None, bool]:
    """Return (ender_spool_id, ender_online). Falls back to Spoolman location when Moonraker is down."""
    sid, online = _get_ender_active_spool_status(mr_base)
    if online:
        return sid, True
    for sp in (sm_state or {}).get("spools") or []:
        loc = str(sp.get("location") or "").strip().lower()
        if loc and (loc == ENDER_SPOOL_LOCATION.lower() or "ender" in loc):
            sp_id = sp.get("id")
            if isinstance(sp_id, int) and sp_id > 0:
                return sp_id, False
    return None, False


def _detect_dual_printer_conflicts(sm_state: dict | None, mr_base: str = "") -> list[dict]:
    """Return spools simultaneously active on X2D and Ender S1+ (ARCH-9)."""
    ender_sid, ender_online = _ender_holder_spool_id(sm_state, mr_base)
    if ender_sid is None:
        return []
    conflicts = []
    tray_by_sid = {
        tr.get("assigned_spool_id"): sk
        for sk, tr in ((sm_state or {}).get("trays") or {}).items()
        if tr.get("assigned_spool_id") is not None
    }
    for sp in (sm_state or {}).get("spools") or []:
        slot = sp.get("tray_key") or tray_by_sid.get(sp.get("id"))
        if sp.get("id") == ender_sid and slot:
            conflicts.append({
                "spool_id": ender_sid,
                "label": sp.get("label") or f"Spool #{ender_sid}",
                "x2d_slot": slot,
                "ender_online": ender_online,
            })
    return conflicts


def _is_ender_print_active(mr_base: str = "") -> bool | None:
    """Return True if Ender is printing/paused, False if idle, None if unreachable."""
    base = (mr_base or _moonraker_base_url()).rstrip("/")
    if not base:
        return None
    try:
        with urllib.request.urlopen(f"{base}/printer/objects/query?print_stats", timeout=4) as resp:
            ps = (json.loads(resp.read().decode("utf-8")).get("result") or {}).get("status", {}).get("print_stats") or {}
        return str(ps.get("state") or "").strip().lower() in ("printing", "paused")
    except Exception:
        return None


def _sm_extra_json(extra: dict | None, key: str) -> dict:
    if not isinstance(extra, dict):
        return {}
    val = extra.get(key)
    for _ in range(3):
        if isinstance(val, dict):
            return val
        if not isinstance(val, str) or not val.strip():
            return {}
        try:
            val = json.loads(val)
        except Exception:
            return {}
    return val if isinstance(val, dict) else {}


def _log_spool_event(
    action: str,
    spool_id: int,
    label: str = "",
    slot_key: str = "",
    detail: str = "",
    prev_spool_id: int | None = None,
) -> None:
    _vault_spool_events.log_spool_event(
        _SPOOL_EVENTS_FILE, action, spool_id, label, slot_key,
        detail=detail, prev_spool_id=prev_spool_id,
    )


def _read_spool_events(limit: int = 50) -> list[dict]:
    return _vault_spool_events.read_spool_events(_SPOOL_EVENTS_FILE, PRINTS_DB_PATH, limit)


def _sm_extra_num(extra: dict | None, key: str):
    if not isinstance(extra, dict):
        return None
    val = extra.get(key)
    if val is None or val == "":
        return None
    try:
        return round(float(str(val).strip('"')), 4)
    except ValueError:
        return None


def _slot_key_from_entity_or_uid(eid: str, uid: str) -> str | None:
    s = f"{eid} {uid}".lower()
    m = re.search(r"ams_1_tray_([1-4])|_tray_([1-4])\b", s)
    if m:
        return f"tray_{m.group(1) or m.group(2)}"
    if "externalspool2" in s:
        return "external_2"
    return None


def _fetch_spoolman_state() -> dict:
    synced = BAMBU_ENABLED
    if synced:
        try:
            printers_data = _spoolmansync_request("GET", "/api/printers")
            spools_data = _spoolmansync_request("GET", "/api/spools")
        except urllib.error.HTTPError as exc:
            if exc.code != 400:  # 400 = SpoolmanSync running but not connected yet
                raise
            synced = False
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            sys.stderr.write(f"[vault] SpoolmanSync unreachable, falling back to Spoolman: {exc}\n")
            synced = False
    if not synced:
        printers_data = {}
        spools_data = {"spools": _spoolman_request("GET", "/api/v1/spool")}
    trays: dict[str, dict] = {}
    uid_to_slot: dict[str, str] = {}
    for pr in printers_data.get("printers") or []:
        for ams in pr.get("ams_units") or []:
            for tr in ams.get("trays") or []:
                skey = _slot_key_from_entity_or_uid(tr.get("entity_id") or "", tr.get("unique_id") or "")
                if not skey:
                    continue
                uid = str(tr.get("unique_id") or tr.get("entity_id") or "")
                trays[skey] = {
                    "slot_key": skey,
                    "unique_id": uid,
                    "entity_id": tr.get("entity_id") or "",
                    "tray_number": tr.get("tray_number"),
                    "assigned_spool_id": (tr.get("assigned_spool") or {}).get("id"),
                }
                if uid:
                    uid_to_slot[uid] = skey
        for ex in pr.get("external_spools") or []:
            skey = _slot_key_from_entity_or_uid(ex.get("entity_id") or "", ex.get("unique_id") or "")
            if not skey:
                continue
            uid = str(ex.get("unique_id") or ex.get("entity_id") or "")
            trays[skey] = {
                "slot_key": skey,
                "unique_id": uid,
                "entity_id": ex.get("entity_id") or "",
                "tray_number": None,
                "assigned_spool_id": (ex.get("assigned_spool") or {}).get("id"),
            }
            if uid:
                uid_to_slot[uid] = skey

    all_spools = list(spools_data.get("spools") or [])
    # SpoolmanSync omits archived spools; pull those straight from Spoolman.
    try:
        with urllib.request.urlopen(f"{SPOOLMAN_URL}/api/v1/spool?allow_archived=true", timeout=8) as resp:
            seen = {int(x["id"]) for x in all_spools if x.get("id") is not None}
            for x in json.loads(resp.read().decode("utf-8")):
                if x.get("archived") and int(x["id"]) not in seen:
                    all_spools.append(x)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        sys.stderr.write(f"[vault] could not fetch archived spools from Spoolman: {exc}\n")
    spools_out = []
    for s in all_spools:
        fil = s.get("filament") or {}
        vendor = ((fil.get("vendor") or {}).get("name") or "").strip()
        name = (fil.get("name") or f"Spool #{s.get('id')}").strip()
        mat = (fil.get("material") or "").strip()
        rem = round(float(s.get("remaining_weight") or 0), 1)
        init = round(float(s.get("initial_weight") or fil.get("weight") or 1000), 1)
        pct = max(0, min(100, round((rem / init) * 100))) if init > 0 else 0
        raw_loc = str(s.get("location") or "").strip()
        loc = re.sub(r"^X2D_[A-Z0-9]+\s*-\s*", "", raw_loc).strip() or "Unassigned"
        extra = s.get("extra") if isinstance(s.get("extra"), dict) else {}
        active_tray = str(extra.get("active_tray") or "").strip('"')
        tray_key = uid_to_slot.get(active_tray)
        if not tray_key and active_tray:
            tray_key = _slot_key_from_entity_or_uid("", active_tray)
        clist = _sm_clean_hex_list(fil.get("color_hex")) or _sm_clean_hex_list(fil.get("multi_color_hexes"))
        label = name if (vendor and name.lower().startswith(vendor.lower())) else f"{vendor} {name}".strip()
        fextra = fil.get("extra") if isinstance(fil.get("extra"), dict) else {}
        raw_price = s.get("price") if s.get("price") is not None else fil.get("price")
        price_val = None
        if raw_price not in (None, ""):
            try:
                price_val = round(float(raw_price), 2)
            except (TypeError, ValueError):
                price_val = None
        spools_out.append({
            "id": int(s["id"]),
            "archived": bool(s.get("archived")),
            "filament_id": str(fil.get("id")) if fil.get("id") is not None else "",
            "label": label,
            "name": name,
            "vendor": vendor,
            "material": mat,
            "remaining_g": rem,
            "initial_g": init,
            "pct": pct,
            "price": price_val,
            "last_used": s.get("last_used") or None,
            "first_used": s.get("first_used") or None,
            "extruder_temp": fil.get("settings_extruder_temp"),
            "bed_temp": fil.get("settings_bed_temp"),
            "density": fil.get("density"),
            "spool_weight": s.get("spool_weight") if s.get("spool_weight") is not None else fil.get("spool_weight"),
            "comment": (s.get("comment") or "").strip(),
            "location": loc,
            "active_tray": active_tray,
            "tray_key": tray_key,
            "color": clist[0] if clist else "#3B82F6",
            "colors": clist,
            "k_value_left": _sm_extra_num(fextra, "k_value_left"),
            "k_value_right": _sm_extra_num(fextra, "k_value_right"),
            "flow_rate_left": _sm_extra_num(fextra, "flow_rate_left"),
            "flow_rate_right": _sm_extra_num(fextra, "flow_rate_right"),
            "pa_nozzle": _sm_extra_str(fextra, "pa_nozzle"),
            "pa_nozzle_left": _sm_extra_str(fextra, "pa_nozzle_left"),
            "pa_nozzle_right": _sm_extra_str(fextra, "pa_nozzle_right"),
            "purchase_date": _sm_extra_str(extra, "purchase_date"),
            "receipt_url": _sm_extra_str(extra, "receipt_url"),
            "pa_calibrated_at": _sm_extra_str(fextra, "pa_calibrated_at"),
            "pa_updated_meta": _sm_extra_json(fextra, "pa_updated_meta"),
        })
    spools_out.sort(key=lambda x: (0 if x["tray_key"] else 1, x["tray_key"] or "", x["material"].lower(), x["label"].lower()))
    return {"trays": trays, "spools": spools_out}


def _startup_rebuild_and_watch() -> None:
    try:
        removed = _cleanup_stale_uploads()
        if removed:
            sys.stderr.write(f"[vault] cleaned up {removed} stale upload temp file(s)\n")
        _prune_trash(TRASH_RETENTION_DAYS)
        rebuild_index()
    except Exception as exc:
        sys.stderr.write(f"[vault] initial rebuild failed (continuing startup): {exc}\n")
    _watch_library_loop()


if __name__ == "__main__":
    threading.Thread(target=_startup_rebuild_and_watch, daemon=True).start()
    print(f"Starting Bambu Master Project Vault on 0.0.0.0:{PORT} (auto-watching Syncthing library)", flush=True)
    _srv = ThreadingVaultServer(("0.0.0.0", PORT), VaultHandler)
    _install_shutdown_handlers(_srv)
    _srv.serve_forever()
