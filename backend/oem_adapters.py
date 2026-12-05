"""
SolarFix Voice — Global OEM Inverter Telemetry & Command Adapters
Supports SolarEdge, Enphase Enlighten, Fronius Solar.web, SMA ennexOS, and Huawei FusionSolar.
"""
from datetime import datetime
from typing import Any, Dict, List

OEM_CONNECTORS: List[Dict[str, Any]] = [
    {
        "id": "oem-solaredge",
        "vendor": "SolarEdge Monitoring API",
        "protocol": "REST + SunSpec Modbus",
        "status": "connected",
        "managed_sites": 1420,
        "last_sync_at": "1 min ago",
    },
    {
        "id": "oem-enphase",
        "vendor": "Enphase Enlighten v4",
        "protocol": "REST Webhook + Envoy",
        "status": "connected",
        "managed_sites": 2180,
        "last_sync_at": "40 secs ago",
    },
    {
        "id": "oem-fronius",
        "vendor": "Fronius Solar.web",
        "protocol": "Solar API JSON v1",
        "status": "connected",
        "managed_sites": 890,
        "last_sync_at": "30 secs ago",
    },
    {
        "id": "oem-sma",
        "vendor": "SMA Sunny Portal (ennexOS)",
        "protocol": "ennexOS REST + VDE Telemetry",
        "status": "connected",
        "managed_sites": 640,
        "last_sync_at": "2 mins ago",
    },
    {
        "id": "oem-huawei",
        "vendor": "Huawei FusionSolar",
        "protocol": "Northbound OpenAPI v1",
        "status": "connected",
        "managed_sites": 1150,
        "last_sync_at": "1 min ago",
    },
]


def sync_oem_connector(connector_id: str) -> Dict[str, Any]:
    for c in OEM_CONNECTORS:
        if c["id"] == connector_id:
            c["last_sync_at"] = datetime.utcnow().strftime("%H:%M:%S UTC")
            return {"ok": True, "connector": c}
    return {"ok": False, "error": f"Connector {connector_id} not found"}
