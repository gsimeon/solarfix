"""
SolarFix Voice — FastAPI TestClient Integration Tests (pytest)
Runs end-to-end HTTP + WebSocket tests against the real FastAPI ASGI app
when dependencies from backend/requirements.txt are installed:

    pip install -r backend/requirements.txt
    pytest backend/tests/test_fastapi_integration.py -v
"""
import audioop
import base64
import copy
import json
from pathlib import Path
import struct
import sys
import types
import xml.etree.ElementTree as ET

import pytest

fastapi = pytest.importorskip("fastapi")
pytest.importorskip("httpx")
from fastapi.testclient import TestClient  # noqa: E402

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import main  # noqa: E402
import solar_tools  # noqa: E402


def _make_wav_b64(samples: int = 160, sample_rate: int = 8000) -> str:
    pcm = struct.pack("<" + "h" * samples, *([0] * samples))
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + len(pcm),
        b"WAVE",
        b"fmt ",
        16,
        1,
        1,
        sample_rate,
        sample_rate * 2,
        2,
        16,
        b"data",
        len(pcm),
    )
    return base64.b64encode(header + pcm).decode("ascii")


@pytest.fixture(autouse=True)
def reset_state():
    orig_sessions = copy.deepcopy(solar_tools.CALL_SESSIONS)
    orig_tickets = copy.deepcopy(solar_tools.DISPATCH_TICKETS)
    orig_surge = copy.deepcopy(solar_tools.STORM_SURGE_STATE)
    solar_tools.reset_solar_sites()
    yield
    solar_tools.reset_solar_sites()
    solar_tools.CALL_SESSIONS.clear()
    solar_tools.CALL_SESSIONS.update(orig_sessions)
    solar_tools.DISPATCH_TICKETS[:] = orig_tickets
    solar_tools.STORM_SURGE_STATE.clear()
    solar_tools.STORM_SURGE_STATE.update(orig_surge)


@pytest.fixture()
def client():
    return TestClient(main.app)


def test_health_and_sites(client):
    assert client.get("/health").json()["status"] == "ok"
    data = client.get("/api/sites").json()
    assert len(data["sites"]) == 3
    assert len(data["oem_connectors"]) == 5


def test_twilio_voice_and_whatsapp_twiml(client):
    voice_resp = client.post(
        "/api/twilio/voice",
        headers={"x-forwarded-host": "solarfix.example.com"},
    )
    assert voice_resp.status_code == 200
    assert "application/xml" in voice_resp.headers["content-type"]
    voice_root = ET.fromstring(voice_resp.text)
    assert (
        voice_root.find("./Connect/Stream").attrib["url"]
        == "wss://solarfix.example.com/twilio/media-stream"
    )

    wa_resp = client.post(
        "/api/twilio/whatsapp",
        data={"From": "whatsapp:+15125550199", "Body": "Inverter fault <B-114> & low SoC"},
    )
    assert wa_resp.status_code == 200
    assert "application/xml" in wa_resp.headers["content-type"]
    wa_root = ET.fromstring(wa_resp.text)
    assert "<B-114>" in wa_root.find("./Message").text


def test_recording_upload_validation_and_stream(client, tmp_path, monkeypatch):
    monkeypatch.setattr(main, "RECORDINGS_DIR", tmp_path / "recordings")
    b64 = _make_wav_b64()

    up = client.post(
        "/api/recordings/CALL-808",
        json={"audioBase64": b64, "durationSec": 2, "waveformPeaks": [0.3, 0.7]},
    )
    assert up.status_code == 200
    assert up.json()["ok"] is True

    wav_resp = client.get("/api/recordings/CALL-808.wav")
    assert wav_resp.status_code == 200
    assert wav_resp.content[:4] == b"RIFF"

    assert client.post("/api/recordings/CALL-808", json={"audioBase64": "%%%bad%%%"}).status_code == 400
    assert client.get("/api/recordings/CALL-404.wav").status_code == 404


def test_storm_surge_and_warranty_packet(client):
    assert client.get("/api/warranty-packet/SF-1042").status_code == 200
    assert client.get("/api/warranty-packet/NO-SUCH-SITE").status_code == 404

    trig = client.post("/api/storm-surge/trigger", json={"preset": "eu"}).json()
    assert trig["storm_surge"]["active"] is True
    assert trig["storm_surge"]["region"] == "EU"
    assert trig["priority_queue"][0]["site"]["site_id"] == "SF-2088"

    clr = client.post("/api/storm-surge/clear").json()
    assert clr["storm_surge"]["active"] is False
    assert solar_tools.SOLAR_SITES["SF-2088"]["battery_soc_pct"] == 12


def test_twilio_media_stream_websocket(client, monkeypatch):
    pcm_in = struct.pack("<" + "h" * 160, *([1500] * 160))
    mulaw_b64 = base64.b64encode(audioop.lin2ulaw(pcm_in, 2)).decode("ascii")
    pcm_out = struct.pack("<" + "h" * 480, *([2000] * 480))

    class _Session:
        def __init__(self):
            self.inputs = []

        async def send_realtime_input(self, audio):
            self.inputs.append(audio)

        async def send_tool_response(self, function_responses):
            pass

        async def receive(self):
            yield types.SimpleNamespace(
                server_content=types.SimpleNamespace(
                    interrupted=True,
                    model_turn=types.SimpleNamespace(
                        parts=[types.SimpleNamespace(inline_data=types.SimpleNamespace(data=pcm_out))]
                    ),
                ),
                tool_call=None,
            )

    class _Ctx:
        def __init__(self, sess):
            self._sess = sess

        async def __aenter__(self):
            return self._sess

        async def __aexit__(self, *args):
            return False

    fake_session = _Session()
    fake_client = types.SimpleNamespace(
        aio=types.SimpleNamespace(
            live=types.SimpleNamespace(connect=lambda model, config: _Ctx(fake_session))
        )
    )
    monkeypatch.setattr(main, "get_gemini_client", lambda: fake_client)

    with client.websocket_connect("/twilio/media-stream") as ws:
        ws.send_text(json.dumps({"event": "start", "start": {"streamSid": "MZ-INT-1"}}))
        ws.send_text(json.dumps({"event": "media", "media": {"payload": mulaw_b64}}))
        received = [ws.receive_json(), ws.receive_json()]
        ws.send_text(json.dumps({"event": "stop"}))

    events = [msg["event"] for msg in received]
    assert "clear" in events
    assert "media" in events
    assert len(fake_session.inputs) == 1


def test_twilio_signature_verification_and_predictive_risks(client, monkeypatch):
    import twilio_security

    token = "pytest-twilio-secret"
    monkeypatch.setenv("TWILIO_AUTH_TOKEN", token)

    # Reject unsigned voice webhook with 403
    bad = client.post(
        "/api/twilio/voice",
        headers={"x-forwarded-proto": "https", "x-forwarded-host": "api.solarfix.example"},
    )
    assert bad.status_code == 403

    # Accept properly signed voice webhook
    sig = twilio_security.compute_twilio_signature(
        "https://api.solarfix.example/api/twilio/voice", None, token
    )
    good = client.post(
        "/api/twilio/voice",
        headers={
            "x-forwarded-proto": "https",
            "x-forwarded-host": "api.solarfix.example",
            "x-twilio-signature": sig,
        },
    )
    assert good.status_code == 200

    # Verify predictive risk scoring route
    risk_data = client.get("/api/predictive-risks").json()["predictive_risks"]
    assert risk_data[0]["site"]["site_id"] == "SF-2088"
    assert risk_data[0]["risk_tier"] == "critical"

