"""Authenticated JSON feed readers and SQLite readiness probes for Project Vault."""
import contextlib
import json
import pathlib
import sqlite3


def probe_db_health(db_path: pathlib.Path) -> dict:
    """Fast read-only readiness probe for prints.db."""
    p = pathlib.Path(db_path)
    if not p.is_file():
        return {"prints_db_ok": False, "user_version": 0, "print_count": 0, "last_print_at": ""}
    try:
        with contextlib.closing(sqlite3.connect(f"file:{p}?mode=ro", uri=True, timeout=3)) as con:
            uv = int(con.execute("PRAGMA user_version").fetchone()[0] or 0)
            row = con.execute("SELECT COUNT(*), coalesce(MAX(finished_at), '') FROM prints").fetchone()
            return {
                "prints_db_ok": True,
                "user_version": uv,
                "print_count": int(row[0] or 0),
                "last_print_at": str(row[1] or ""),
            }
    except Exception as exc:
        return {
            "prints_db_ok": False,
            "user_version": 0,
            "print_count": 0,
            "last_print_at": "",
            "db_error": str(exc)[:200],
        }


def read_json_feed(www_dir: pathlib.Path, filename: str, default):
    """Read a JSON feed file from WWW_DIR without raising on missing/corrupt files."""
    p = pathlib.Path(www_dir) / filename
    if not p.is_file():
        return default
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default
