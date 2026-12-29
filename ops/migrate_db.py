#!/usr/bin/env python3
"""CLI wrapper for PRAGMA user_version migrations defined in ha-config/prints_schema.py."""
import argparse
import importlib.util
import pathlib

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
STACK_DIR = SCRIPT_DIR.parent
DEFAULT_DB = STACK_DIR / "files" / "db" / "prints.db"
_SCHEMA_PATH = STACK_DIR / "ha-config" / "prints_schema.py"


def _load_schema():
    spec = importlib.util.spec_from_file_location("prints_schema", _SCHEMA_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_schema = _load_schema()
MIGRATIONS = _schema.MIGRATIONS
LATEST_VERSION = _schema.LATEST_VERSION
ensure_schema = _schema.ensure_schema
migrate = _schema.migrate


def main():
    ap = argparse.ArgumentParser(description="Run SQLite schema migrations on prints.db")
    ap.add_argument("--db", type=pathlib.Path, default=DEFAULT_DB)
    ap.add_argument("--no-backup", action="store_true")
    args = ap.parse_args()
    bdir = None if args.no_backup else (STACK_DIR / "backups")
    before, after = migrate(args.db, backup_dir=bdir)
    if before == after:
        print(f"[migrate_db] {args.db} is up to date (user_version={after}).")
    else:
        print(f"[migrate_db] Migrated {args.db}: v{before} -> v{after}.")


if __name__ == "__main__":
    main()
