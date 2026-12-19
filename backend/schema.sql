-- SolarFix Voice — Production SQLite Relational Schema
-- Zero external dependencies (compatible with SQLite 3.35+, FastAPI sqlite3/SQLAlchemy, and D1/Turso)

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS epc_tenants (
    tenant_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    region_label TEXT NOT NULL,
    twilio_did_number TEXT NOT NULL UNIQUE,
    whatsapp_number TEXT NOT NULL,
    grid_standard TEXT NOT NULL,
    nominal_voltage_v INTEGER NOT NULL DEFAULT 240,
    nominal_freq_hz INTEGER NOT NULL DEFAULT 60,
    currency_symbol TEXT NOT NULL DEFAULT '$',
    tariff_per_kwh REAL NOT NULL DEFAULT 0.32,
    default_language TEXT NOT NULL DEFAULT 'auto',
    sla_target_minutes INTEGER NOT NULL DEFAULT 60,
    consent_greeting TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS oem_connectors (
    id TEXT PRIMARY KEY,
    vendor TEXT NOT NULL,
    api_protocol TEXT NOT NULL,
    auth_mode TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('connected', 'syncing', 'attention')),
    managed_sites INTEGER NOT NULL DEFAULT 0,
    last_sync_at TEXT,
    supported_commands_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS solar_sites (
    site_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES epc_tenants(tenant_id) ON DELETE CASCADE,
    customer_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    address TEXT NOT NULL,
    region TEXT NOT NULL CHECK (region IN ('NA', 'EU', 'LATAM', 'APAC')),
    preferred_language TEXT NOT NULL DEFAULT 'en',
    grid_standard TEXT NOT NULL,
    grid_frequency_hz REAL NOT NULL DEFAULT 60.0,
    inverter_brand TEXT NOT NULL,
    inverter_model TEXT NOT NULL,
    oem_connector_id TEXT REFERENCES oem_connectors(id),
    serial_number TEXT NOT NULL UNIQUE,
    system_size_kw REAL NOT NULL,
    battery_model TEXT,
    battery_soc_pct INTEGER NOT NULL DEFAULT 0,
    grid_voltage_v REAL NOT NULL,
    dc_string_1_v REAL NOT NULL DEFAULT 0.0,
    dc_string_2_v REAL NOT NULL DEFAULT 0.0,
    active_fault_code TEXT,
    status TEXT NOT NULL CHECK (status IN ('online', 'fault', 'warning')),
    warranty_active_until TEXT,
    offline_hours REAL NOT NULL DEFAULT 0.0,
    last_telemetry_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS dispatch_tickets (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES epc_tenants(tenant_id),
    site_id TEXT NOT NULL REFERENCES solar_sites(site_id),
    customer_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    fault_code TEXT NOT NULL,
    issue_summary TEXT NOT NULL,
    priority TEXT NOT NULL CHECK (priority IN ('urgent', 'standard', 'resolved_remotely')),
    status TEXT NOT NULL CHECK (status IN ('scheduled', 'in_triage', 'resolved_by_voice')),
    assigned_technician TEXT NOT NULL,
    scheduled_window TEXT NOT NULL,
    warranty_covered INTEGER NOT NULL DEFAULT 1,
    channel TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS call_sessions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES epc_tenants(tenant_id),
    site_id TEXT,
    caller_name TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'EN',
    channel TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('resolved_remotely', 'dispatched', 'escalated', 'active')),
    duration_sec INTEGER NOT NULL DEFAULT 0,
    estimated_savings_label TEXT,
    summary TEXT,
    recording_url TEXT,
    recording_format TEXT,
    recording_source TEXT CHECK (recording_source IS NULL OR recording_source IN ('live_capture', 'tts_replay')),
    waveform_peaks_json TEXT,
    transcript_json TEXT,
    english_recording_url TEXT,
    english_transcript_json TEXT,
    qa_audit_json TEXT,
    sms_recap_json TEXT,
    started_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS handoff_briefs (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES solar_sites(site_id),
    customer_name TEXT NOT NULL,
    assigned_engineer TEXT NOT NULL,
    headline TEXT NOT NULL,
    caller_sentiment TEXT NOT NULL CHECK (caller_sentiment IN ('calm', 'concerned', 'urgent')),
    caller_language TEXT NOT NULL,
    dispatcher_language TEXT NOT NULL DEFAULT 'en',
    key_facts_json TEXT NOT NULL DEFAULT '[]',
    already_attempted_json TEXT NOT NULL DEFAULT '[]',
    recommended_opening_caller_lang TEXT NOT NULL,
    recommended_opening_english TEXT NOT NULL,
    safety_warning TEXT NOT NULL,
    dispatch_decision TEXT NOT NULL,
    transcript_excerpt TEXT,
    status TEXT NOT NULL CHECK (status IN ('whispering', 'connected', 'resolved')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tool_execution_logs (
    id TEXT PRIMARY KEY,
    tool_name TEXT NOT NULL,
    args_json TEXT NOT NULL,
    result_summary TEXT NOT NULL,
    latency_ms INTEGER NOT NULL,
    executed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS whatsapp_messages (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES solar_sites(site_id),
    customer_name TEXT NOT NULL,
    sender TEXT NOT NULL CHECK (sender IN ('customer', 'agent')),
    language TEXT NOT NULL,
    message_type TEXT NOT NULL CHECK (message_type IN ('text', 'voice_note', 'photo')),
    body TEXT NOT NULL,
    image_url TEXT,
    detected_fault TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS compliance_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    announce_recording_consent INTEGER NOT NULL DEFAULT 1,
    redact_pii_in_transcripts INTEGER NOT NULL DEFAULT 0,
    enforce_nec_iec_safety_gate INTEGER NOT NULL DEFAULT 1,
    gdpr_data_residency TEXT NOT NULL DEFAULT 'eu-central',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS storm_surge_events (
    id TEXT PRIMARY KEY,
    storm_name TEXT NOT NULL,
    region TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    affected_count INTEGER NOT NULL DEFAULT 0,
    triggered_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sites_tenant ON solar_sites(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tickets_site ON dispatch_tickets(site_id);
CREATE INDEX IF NOT EXISTS idx_calls_outcome ON call_sessions(outcome);
CREATE INDEX IF NOT EXISTS idx_handoffs_site ON handoff_briefs(site_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_site ON whatsapp_messages(site_id);
