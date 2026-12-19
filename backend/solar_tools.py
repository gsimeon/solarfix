"""
SolarFix Voice — Solar Site Telemetry, Fault Triage & Dispatch Tools
Pure Python domain service (no Supabase dependency).
"""
import copy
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

INITIAL_SOLAR_SITES: Dict[str, Dict[str, Any]] = copy.deepcopy(SOLAR_SITES)


def reset_solar_sites() -> None:
    """Restore SOLAR_SITES to its baseline telemetry snapshot."""
    SOLAR_SITES.clear()
    SOLAR_SITES.update(copy.deepcopy(INITIAL_SOLAR_SITES))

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
    if not norm:
        return {"found": False, "available_ids": list(SOLAR_SITES.keys())}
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


CALL_SESSIONS: Dict[str, Dict[str, Any]] = {
    "CALL-412": {
        "id": "CALL-412",
        "site_id": "SF-3190",
        "caller_name": "David Chen",
        "language": "EN",
        "channel": "twilio_pstn",
        "outcome": "resolved_remotely",
        "duration_sec": 118,
        "summary": "Verified G-202 CT comms drift, executed remote gateway reboot.",
    },
    "CALL-411": {
        "id": "CALL-411",
        "site_id": "ES-6104",
        "caller_name": "Sofía Morales",
        "language": "ES",
        "channel": "twilio_whatsapp",
        "outcome": "resolved_remotely",
        "duration_sec": 92,
        "summary": "Spanish WhatsApp voice & photo triage confirmed Huawei SUN2000 CT sync.",
    },
}

STORM_SURGE_STATE: Dict[str, Any] = {
    "active": False,
    "storm_name": "",
    "region": "ALL",
    "triggered_at": "",
    "affected_count": 0,
}


def compute_storm_priority_queue() -> List[Dict[str, Any]]:
    ranked: List[Dict[str, Any]] = []
    for site in SOLAR_SITES.values():
        fault = site.get("active_fault_code")
        if not fault:
            continue
        score = 20
        reasons: List[str] = []
        if fault == "B-114":
            score += 38
            reasons.append("Critical DC arc-fault / BMS cutoff (B-114)")
        elif fault == "E-031":
            score += 24
            reasons.append("Grid overvoltage trip (E-031)")
        elif fault == "G-202":
            score += 14
            reasons.append("Export CT comms drift (G-202)")

        soc = int(site.get("battery_soc_pct", 50))
        if soc <= 20:
            score += 26
            reasons.append(f"Low battery reserve ({soc}% SoC)")
        elif soc <= 40:
            score += 15
            reasons.append(f"Moderate battery depletion ({soc}% SoC)")

        voltage = float(site.get("grid_voltage_v", 240.0))
        if voltage >= 253 or voltage <= 212:
            score += 8
            reasons.append(f"Out-of-band grid {voltage:.1f}V")

        clamped = max(1, min(100, score))
        tier = "critical" if clamped >= 75 else "high" if clamped >= 50 else "medium"
        ranked.append(
            {
                "site": site,
                "priority_score": clamped,
                "tier": tier,
                "reasons": reasons,
            }
        )
    ranked.sort(key=lambda item: item["priority_score"], reverse=True)
    return ranked


def build_warranty_packet(site_id: str) -> Dict[str, Any]:
    site = SOLAR_SITES.get(site_id.strip().upper())
    if not site:
        return {"ok": False, "error": f"Site {site_id} not found"}
    fault_code = site.get("active_fault_code")
    related_tickets = [t for t in DISPATCH_TICKETS if t.get("site_id") == site["site_id"]]
    related_calls = [c for c in CALL_SESSIONS.values() if c.get("site_id") == site["site_id"]]
    return {
        "ok": True,
        "generated_at": datetime.utcnow().isoformat(),
        "site": site,
        "fault_definition": FAULT_CATALOG.get(fault_code) if fault_code else None,
        "dispatch_tickets": related_tickets,
        "latest_call_session": related_calls[0] if related_calls else None,
    }


def compute_predictive_risk_scores() -> List[Dict[str, Any]]:
    """Compute explainable 0-99 predictive failure risk scores per solar site."""
    results: List[Dict[str, Any]] = []
    for site in SOLAR_SITES.values():
        score = 12
        factors: List[str] = []
        fault = site.get("active_fault_code")
        predicted_fault = fault

        if fault == "B-114":
            score += 48
            factors.append("Active DC arc-fault / BMS cutoff (B-114)")
        elif fault == "E-031":
            score += 28
            factors.append("Active grid overvoltage trip (E-031)")
        elif fault == "G-202":
            score += 18
            factors.append("Export CT comms drift (G-202)")

        dc_delta = abs(float(site.get("dc_string_1_v", 0)) - float(site.get("dc_string_2_v", 0)))
        if dc_delta >= 120:
            score += 24
            factors.append(f"Severe DC string imbalance ({dc_delta:.0f}V delta)")
            if not predicted_fault:
                predicted_fault = "B-114"
        elif dc_delta >= 15:
            score += 10
            factors.append(f"Moderate DC string variance ({dc_delta:.1f}V delta)")

        v_drift = abs(float(site.get("grid_voltage_v", 240.0)) - 240.0)
        if v_drift >= 14:
            score += 18
            factors.append(f"Grid voltage excursion ({v_drift:.1f}V vs nominal)")
            if not predicted_fault:
                predicted_fault = "E-031"
        elif v_drift >= 6:
            score += 8
            factors.append(f"Elevated grid drift ({v_drift:.1f}V from nominal)")

        soc = int(site.get("battery_soc_pct", 50))
        if soc <= 20:
            score += 16
            factors.append(f"Deep battery reserve ({soc}% SoC)")
        elif soc <= 40:
            score += 8
            factors.append(f"Declining storage headroom ({soc}% SoC)")

        clamped = max(5, min(99, score))
        tier = "critical" if clamped >= 70 else "elevated" if clamped >= 40 else "low"
        days = (
            "Immediate (0-2 days)"
            if clamped >= 80
            else "3-7 days"
            if clamped >= 60
            else "10-21 days"
            if clamped >= 40
            else "45+ days"
        )
        results.append(
            {
                "site": site,
                "risk_score": clamped,
                "risk_tier": tier,
                "predicted_fault_code": predicted_fault,
                "estimated_days_to_failure": days,
                "factors": factors or ["Telemetry nominal"],
            }
        )
    results.sort(key=lambda item: item["risk_score"], reverse=True)
    return results


