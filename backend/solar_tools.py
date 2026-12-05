"""
SolarFix Voice — Solar Site Telemetry, Fault Triage & Dispatch Tools
Pure Python domain service (no Supabase dependency).
"""
from datetime import datetime
from typing import Any, Dict, List
import random

SOLAR_SITES: Dict[str, Dict[str, Any]] = {
    "SF-1042": {
        "site_id": "SF-1042",
        "customer_name": "Marcus Vance",
        "phone": "+1 (415) 890-4412",
        "inverter": "SolarEdge SE7600H-US HD-Wave",
        "battery_soc_pct": 34,
        "grid_voltage_v": 256.8,
        "dc_string_1_v": 382.0,
        "dc_string_2_v": 379.5,
        "active_fault_code": "E-031",
        "warranty_active_until": "2034-06-15",
    },
    "SF-2088": {
        "site_id": "SF-2088",
        "customer_name": "Elena Rostova",
        "phone": "+1 (512) 443-9021",
        "inverter": "Enphase IQ8+ Combiner 4C",
        "battery_soc_pct": 12,
        "grid_voltage_v": 241.2,
        "dc_string_1_v": 0.0,
        "dc_string_2_v": 410.4,
        "active_fault_code": "B-114",
        "warranty_active_until": "2035-11-01",
    },
    "SF-3190": {
        "site_id": "SF-3190",
        "customer_name": "David Chen",
        "phone": "+1 (602) 774-1830",
        "inverter": "Fronius Primo GEN24 10.0 Plus",
        "battery_soc_pct": 78,
        "grid_voltage_v": 240.1,
        "dc_string_1_v": 445.2,
        "dc_string_2_v": 443.8,
        "active_fault_code": "G-202",
        "warranty_active_until": "2033-03-20",
    },
}

FAULT_CATALOG: Dict[str, Dict[str, Any]] = {
    "E-031": {
        "title": "AC Grid Overvoltage Trip",
        "severity": "warning",
        "recoverable_by_homeowner": True,
        "requires_certified_tech": False,
        "steps": [
            "Confirm caller is standing safely at the exterior solar AC disconnect.",
            "Toggle AC solar breaker OFF, wait 45 seconds, then toggle ON.",
            "Run clear_latching_fault remotely and verify grid voltage <= 250V.",
        ],
    },
    "B-114": {
        "title": "DC String 1 Arc-Fault / BMS Cutoff",
        "severity": "critical",
        "recoverable_by_homeowner": False,
        "requires_certified_tech": True,
        "steps": [
            "Instruct caller NOT to open enclosures or touch DC/roof wiring.",
            "Dispatch certified high-voltage technician immediately.",
            "Send SMS arrival & safety recap.",
        ],
    },
    "G-202": {
        "title": "Zero-Export CT Clamp / Comms Drift",
        "severity": "warning",
        "recoverable_by_homeowner": True,
        "requires_certified_tech": False,
        "steps": [
            "Run remote soft_reboot on the monitoring gateway.",
            "Confirm export telemetry resumes and send SMS confirmation.",
        ],
    },
}

DISPATCH_TICKETS: List[Dict[str, Any]] = []


def lookup_site_telemetry(query: str) -> Dict[str, Any]:
    norm = query.strip().lower()
    for site in SOLAR_SITES.values():
        if (
            site["site_id"].lower() == norm
            or norm in site["customer_name"].lower()
            or (len(norm) >= 4 and norm in site["phone"])
        ):
            return {"found": True, "site": site}
    return {"found": False, "available_ids": list(SOLAR_SITES.keys())}


def verify_inverter_fault_code(fault_code: str) -> Dict[str, Any]:
    code = fault_code.strip().upper()
    if code in FAULT_CATALOG:
        return {"found": True, "code": code, "fault": FAULT_CATALOG[code]}
    return {"found": False, "code": code, "requires_certified_tech": True}


def run_remote_inverter_command(site_id: str, command: str) -> Dict[str, Any]:
    site = SOLAR_SITES.get(site_id.strip().upper())
    if not site:
        return {"ok": False, "error": f"Site {site_id} not found"}
    if site["active_fault_code"] == "B-114":
        return {
            "ok": False,
            "blocked_by_safety_policy": True,
            "reason": "NEC arc-fault lock requires on-site certified technician.",
        }
    prev = site["active_fault_code"]
    site["active_fault_code"] = None
    site["grid_voltage_v"] = 241.6
    return {
        "ok": True,
        "site_id": site["site_id"],
        "command": command,
        "cleared_fault": prev,
        "new_status": "online",
    }


def schedule_technician_dispatch(
    site_id: str,
    issue_summary: str,
    priority: str = "standard",
    preferred_window: str = "Tomorrow 9:00 AM - 11:00 AM",
) -> Dict[str, Any]:
    ticket = {
        "id": f"TKT-{random.randint(9100, 9999)}",
        "site_id": site_id.upper(),
        "issue_summary": issue_summary,
        "priority": priority,
        "preferred_window": preferred_window,
        "assigned_technician": "Maya Lin (Master Solar Tech)",
        "created_at": datetime.utcnow().isoformat(),
    }
    DISPATCH_TICKETS.insert(0, ticket)
    return {"ok": True, "ticket": ticket}
