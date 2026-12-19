"""
SolarFix Voice — Lightweight SQLite Database Layer (FastAPI / stdlib sqlite3)
Bootstraps solarfix.db directly from schema.sql with zero Supabase or ORM overhead.
"""
from pathlib import Path
import sqlite3
from typing import Any, Dict, List

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "solarfix.db"
SCHEMA_PATH = BASE_DIR / "schema.sql"


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    return conn


def init_db() -> None:
    if not SCHEMA_PATH.exists():
        return
    schema_sql = SCHEMA_PATH.read_text(encoding="utf-8")
    with get_connection() as conn:
        conn.executescript(schema_sql)
        conn.execute(
            """
            INSERT OR IGNORE INTO compliance_settings (id, announce_recording_consent, redact_pii_in_transcripts, enforce_nec_iec_safety_gate, gdpr_data_residency)
            VALUES (1, 1, 0, 1, 'eu-central');
            """
        )
        conn.commit()


def fetch_all(table: str) -> List[Dict[str, Any]]:
    allowed = {
        "epc_tenants",
        "oem_connectors",
        "solar_sites",
        "dispatch_tickets",
        "call_sessions",
        "handoff_briefs",
        "tool_execution_logs",
        "whatsapp_messages",
        "compliance_settings",
        "storm_surge_events",
    }
    if table not in allowed:
        raise ValueError(f"Unsupported table: {table}")
    with get_connection() as conn:
        rows = conn.execute(f"SELECT * FROM {table}").fetchall()
        return [dict(r) for r in rows]
