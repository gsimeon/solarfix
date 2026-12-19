"""
SolarFix Voice — Zero-Dependency Unit Test Suite (stdlib unittest + asyncio)
Covers FastAPI route handlers, Twilio TwiML webhooks, /twilio/media-stream WebSocket
audio transcoding/barge-in/tool-calling, solar_tools, oem_adapters, and SQLite schema.

Runs cleanly with standard Python 3.11+ even when optional pip deps are not installed:
    python3 -m unittest discover -s backend/tests -p "test_backend_unit.py" -v
"""
import asyncio
import audioop
import base64
import copy
import json
from pathlib import Path
import sqlite3
import struct
import sys
import tempfile
import types
import unittest
from unittest import mock
import xml.etree.ElementTree as ET

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _ensure_optional_stubs() -> None:
    """Provide minimal stubs only when third-party FastAPI/GenAI deps aren't installed."""
    if "dotenv" not in sys.modules:
        try:
            import dotenv  # noqa: F401
        except ModuleNotFoundError:
            dotenv_mod = types.ModuleType("dotenv")
            dotenv_mod.load_dotenv = lambda *a, **kw: False
            sys.modules["dotenv"] = dotenv_mod

    if "fastapi" not in sys.modules:
        try:
            import fastapi  # noqa: F401
        except ModuleNotFoundError:
            fastapi_mod = types.ModuleType("fastapi")
            responses_mod = types.ModuleType("fastapi.responses")

            class HTTPException(Exception):
                def __init__(self, status_code: int, detail: str = ""):
                    super().__init__(detail)
                    self.status_code = status_code
                    self.detail = detail

            class FastAPI:
                def __init__(self, title: str = "", version: str = "", lifespan=None):
                    self.title = title
                    self.version = version
                    self.lifespan = lifespan
                    self.routes = {}

                def _register(self, method: str, path: str):
                    def decorator(fn):
                        self.routes[(method, path)] = fn
                        return fn
                    return decorator

                def get(self, path: str):
                    return self._register("GET", path)

                def post(self, path: str):
                    return self._register("POST", path)

                def websocket(self, path: str):
                    return self._register("WS", path)

            class WebSocket:
                pass

            class WebSocketDisconnect(Exception):
                pass

            class Request:
                pass

            class Response:
                def __init__(self, content: str = "", media_type: str = "text/plain", status_code: int = 200):
                    self.content = content
                    self.body = content.encode("utf-8") if isinstance(content, str) else content
                    self.media_type = media_type
                    self.status_code = status_code

            class FileResponse:
                def __init__(self, path, media_type: str = "application/octet-stream", filename: str = ""):
                    self.path = Path(path)
                    self.media_type = media_type
                    self.filename = filename
                    self.status_code = 200

            fastapi_mod.FastAPI = FastAPI
            fastapi_mod.HTTPException = HTTPException
            fastapi_mod.WebSocket = WebSocket
            fastapi_mod.WebSocketDisconnect = WebSocketDisconnect
            fastapi_mod.Request = Request
            responses_mod.FileResponse = FileResponse
            responses_mod.Response = Response
            sys.modules["fastapi"] = fastapi_mod
            sys.modules["fastapi.responses"] = responses_mod

    if "google.genai" not in sys.modules:
        try:
            from google import genai  # noqa: F401
        except ModuleNotFoundError:
            google_mod = sys.modules.get("google") or types.ModuleType("google")
            genai_mod = types.ModuleType("google.genai")
            gtypes_mod = types.ModuleType("google.genai.types")

            class _SimpleObj:
                def __init__(self, **kwargs):
                    self.__dict__.update(kwargs)

            class _FakeClient:
                def __init__(self, *args, **kwargs):
                    self.args = args
                    self.kwargs = kwargs

            gtypes_mod.GenerateContentConfig = _SimpleObj
            gtypes_mod.LiveConnectConfig = _SimpleObj
            gtypes_mod.Modality = types.SimpleNamespace(AUDIO="AUDIO", TEXT="TEXT")
            gtypes_mod.SpeechConfig = _SimpleObj
            gtypes_mod.VoiceConfig = _SimpleObj
            gtypes_mod.PrebuiltVoiceConfig = _SimpleObj
            gtypes_mod.Blob = _SimpleObj
            gtypes_mod.FunctionResponse = _SimpleObj
            genai_mod.Client = _FakeClient
            genai_mod.types = gtypes_mod
            google_mod.genai = genai_mod
            sys.modules["google"] = google_mod
            sys.modules["google.genai"] = genai_mod
            sys.modules["google.genai.types"] = gtypes_mod


_ensure_optional_stubs()

import os  # noqa: E402
from fastapi import HTTPException  # noqa: E402
import database  # noqa: E402
import main  # noqa: E402
import oem_adapters  # noqa: E402
import solar_tools  # noqa: E402
import twilio_security  # noqa: E402


def _make_minimal_wav(samples: int = 160, sample_rate: int = 8000) -> bytes:
    """Build a valid PCM16 mono RIFF/WAVE payload for recording tests."""
    pcm = struct.pack("<" + "h" * samples, *([0] * samples))
    byte_rate = sample_rate * 2
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + len(pcm),
        b"WAVE",
        b"fmt ",
        16,
        1,  # PCM
        1,  # mono
        sample_rate,
        byte_rate,
        2,  # block align
        16,  # bits per sample
        b"data",
        len(pcm),
    )
    return header + pcm


def _make_pcm16_tone(samples: int = 160, amplitude: int = 6000) -> bytes:
    return struct.pack(
        "<" + "h" * samples,
        *[amplitude if (i // 8) % 2 == 0 else -amplitude for i in range(samples)],
    )


class _FakeRequest:
    def __init__(self, headers=None, form_data=None, path="/api/twilio/voice", query=""):
        self.headers = {k.lower(): v for k, v in (headers or {}).items()}
        self._form_data = form_data or {}
        self.url = types.SimpleNamespace(path=path, query=query)

    async def form(self):
        return self._form_data


class _FakeWebSocket:
    def __init__(self, incoming_messages):
        self.accepted = False
        self.sent_json = []
        self._queue = asyncio.Queue()
        for msg in incoming_messages:
            self._queue.put_nowait(msg)

    async def accept(self):
        self.accepted = True

    async def receive_text(self) -> str:
        item = await self._queue.get()
        if isinstance(item, BaseException):
            raise item
        return item if isinstance(item, str) else json.dumps(item)

    async def send_json(self, data: dict):
        self.sent_json.append(data)


class _FakeLiveSession:
    def __init__(self, outgoing_messages):
        self._outgoing = outgoing_messages
        self.realtime_inputs = []
        self.tool_responses = []

    async def send_realtime_input(self, audio):
        self.realtime_inputs.append(audio)

    async def send_tool_response(self, function_responses):
        self.tool_responses.extend(function_responses)

    async def receive(self):
        for msg in self._outgoing:
            await asyncio.sleep(0)
            yield msg


class _FakeLiveContext:
    def __init__(self, session):
        self._session = session

    async def __aenter__(self):
        return self._session

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _FakeGeminiClient:
    def __init__(self, content_text: str = "{}", live_session=None):
        self._content_text = content_text
        self.last_prompt = None
        self.last_model = None
        self.models = types.SimpleNamespace(generate_content=self._generate_content)
        self.aio = types.SimpleNamespace(
            live=types.SimpleNamespace(
                connect=lambda model, config: _FakeLiveContext(live_session)
            )
        )

    def _generate_content(self, model, contents, config=None):
        self.last_model = model
        self.last_prompt = contents
        return types.SimpleNamespace(text=self._content_text)


class BackendStateTestCase(unittest.TestCase):
    def setUp(self):
        self._orig_sessions = copy.deepcopy(solar_tools.CALL_SESSIONS)
        self._orig_tickets = copy.deepcopy(solar_tools.DISPATCH_TICKETS)
        self._orig_surge = copy.deepcopy(solar_tools.STORM_SURGE_STATE)
        self._orig_oems = copy.deepcopy(oem_adapters.OEM_CONNECTORS)
        solar_tools.reset_solar_sites()

    def tearDown(self):
        solar_tools.reset_solar_sites()
        solar_tools.CALL_SESSIONS.clear()
        solar_tools.CALL_SESSIONS.update(self._orig_sessions)
        solar_tools.DISPATCH_TICKETS[:] = self._orig_tickets
        solar_tools.STORM_SURGE_STATE.clear()
        solar_tools.STORM_SURGE_STATE.update(self._orig_surge)
        oem_adapters.OEM_CONNECTORS[:] = self._orig_oems


class TestSolarTools(BackendStateTestCase):
    def test_lookup_site_by_id_name_phone_and_miss(self):
        by_id = solar_tools.lookup_site_telemetry("sf-1042")
        self.assertTrue(by_id["found"])
        self.assertEqual(by_id["site"]["customer_name"], "Marcus Vance")

        by_name = solar_tools.lookup_site_telemetry("rostova")
        self.assertTrue(by_name["found"])
        self.assertEqual(by_name["site"]["site_id"], "SF-2088")

        by_phone = solar_tools.lookup_site_telemetry("1830")
        self.assertTrue(by_phone["found"])
        self.assertEqual(by_phone["site"]["site_id"], "SF-3190")

        short_miss = solar_tools.lookup_site_telemetry("44")
        self.assertFalse(short_miss["found"])
        self.assertIn("SF-1042", short_miss["available_ids"])

    def test_verify_inverter_fault_code(self):
        e031 = solar_tools.verify_inverter_fault_code(" e-031 ")
        self.assertTrue(e031["found"])
        self.assertTrue(e031["fault"]["recoverable_by_homeowner"])

        unknown = solar_tools.verify_inverter_fault_code("X-999")
        self.assertFalse(unknown["found"])
        self.assertTrue(unknown["requires_certified_tech"])

    def test_remote_command_blocks_b114_and_clears_e031(self):
        blocked = solar_tools.run_remote_inverter_command("SF-2088", "soft_reboot")
        self.assertFalse(blocked["ok"])
        self.assertTrue(blocked["blocked_by_safety_policy"])
        self.assertEqual(solar_tools.SOLAR_SITES["SF-2088"]["active_fault_code"], "B-114")

        cleared = solar_tools.run_remote_inverter_command("SF-1042", "clear_latching_fault")
        self.assertTrue(cleared["ok"])
        self.assertEqual(cleared["cleared_fault"], "E-031")
        self.assertIsNone(solar_tools.SOLAR_SITES["SF-1042"]["active_fault_code"])

        missing = solar_tools.run_remote_inverter_command("SF-0000", "soft_reboot")
        self.assertFalse(missing["ok"])

    def test_schedule_dispatch_and_warranty_packet(self):
        res = solar_tools.schedule_technician_dispatch(
            "sf-2088", "Arc fault inspection", priority="emergency"
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["ticket"]["site_id"], "SF-2088")
        self.assertTrue(res["ticket"]["id"].startswith("TKT-"))

        packet = solar_tools.build_warranty_packet("SF-2088")
        self.assertTrue(packet["ok"])
        self.assertEqual(len(packet["dispatch_tickets"]), 1)
        self.assertIsNotNone(packet["fault_definition"])

        missing = solar_tools.build_warranty_packet("UNKNOWN")
        self.assertFalse(missing["ok"])

    def test_storm_priority_queue_ranks_critical_first(self):
        queue = solar_tools.compute_storm_priority_queue()
        self.assertEqual(len(queue), 3)
        self.assertEqual(queue[0]["site"]["site_id"], "SF-2088")
        self.assertEqual(queue[0]["tier"], "critical")
        self.assertGreaterEqual(queue[0]["priority_score"], queue[1]["priority_score"])
        self.assertGreaterEqual(queue[1]["priority_score"], queue[2]["priority_score"])

    def test_reset_solar_sites_restores_baseline(self):
        solar_tools.SOLAR_SITES["SF-1042"]["battery_soc_pct"] = 5
        solar_tools.SOLAR_SITES["SF-1042"]["active_fault_code"] = None
        solar_tools.reset_solar_sites()
        self.assertEqual(solar_tools.SOLAR_SITES["SF-1042"]["battery_soc_pct"], 34)
        self.assertEqual(solar_tools.SOLAR_SITES["SF-1042"]["active_fault_code"], "E-031")


class TestOemAdaptersAndDatabase(BackendStateTestCase):
    def test_oem_sync_valid_and_missing(self):
        ok_res = oem_adapters.sync_oem_connector("oem-enphase")
        self.assertTrue(ok_res["ok"])
        self.assertTrue(ok_res["connector"]["last_sync_at"].endswith("UTC"))

        miss_res = oem_adapters.sync_oem_connector("oem-nonexistent")
        self.assertFalse(miss_res["ok"])

    def test_sqlite_schema_init_foreign_keys_and_allowlist(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_db = Path(tmp) / "test_solarfix.db"
            with mock.patch.object(database, "DB_PATH", tmp_db):
                database.init_db()
                settings = database.fetch_all("compliance_settings")
                self.assertEqual(len(settings), 1)
                self.assertEqual(settings[0]["enforce_nec_iec_safety_gate"], 1)

                expected_tables = {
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
                with database.get_connection() as conn:
                    rows = conn.execute(
                        "SELECT name FROM sqlite_master WHERE type='table'"
                    ).fetchall()
                    actual_tables = {r["name"] for r in rows}
                    self.assertTrue(expected_tables.issubset(actual_tables))

                    with self.assertRaises(sqlite3.IntegrityError):
                        conn.execute(
                            "INSERT INTO call_sessions (id, tenant_id, caller_name) VALUES (?, ?, ?)",
                            ("BAD-CALL", "MISSING-TENANT", "Test"),
                        )

                with self.assertRaises(ValueError):
                    database.fetch_all("solar_sites; DROP TABLE solar_sites;--")


class TestFastApiRoutesAndTwilioWebhooks(BackendStateTestCase):
    def test_lazy_gemini_client_starts_unset(self):
        self.assertTrue(callable(main.get_gemini_client))
        self.assertIsNone(main.gemini_client)

    def test_health_sites_oem_and_outbound_routes(self):
        health = asyncio.run(main.health())
        self.assertEqual(health["status"], "ok")

        sites = asyncio.run(main.list_sites())
        self.assertEqual(len(sites["sites"]), 3)
        self.assertEqual(len(sites["oem_connectors"]), 5)

        sync = asyncio.run(main.trigger_oem_sync({"connector_id": "oem-solaredge"}))
        self.assertTrue(sync["ok"])

        outbound_ok = asyncio.run(main.trigger_proactive_outbound({"site_id": "sf-1042"}))
        self.assertTrue(outbound_ok["ok"])
        self.assertEqual(outbound_ok["status"], "proactive_call_dispatched")

        with self.assertRaises(HTTPException) as outbound_miss:
            asyncio.run(main.trigger_proactive_outbound({"site_id": "SF-9999"}))
        self.assertEqual(outbound_miss.exception.status_code, 404)

    def test_twilio_voice_webhook_twiml_and_escaping(self):
        req = _FakeRequest(
            headers={"x-forwarded-host": "voice.solarfix.example", "host": "internal:8000"}
        )
        resp = asyncio.run(main.twilio_voice_webhook(req))
        self.assertEqual(resp.media_type, "application/xml")
        root = ET.fromstring(resp.content)
        stream = root.find("./Connect/Stream")
        self.assertIsNotNone(stream)
        self.assertEqual(stream.attrib["url"], "wss://voice.solarfix.example/twilio/media-stream")

        # Malicious header must remain valid escaped XML without injecting elements
        evil_req = _FakeRequest(headers={"host": 'bad.host" /><Hangup /><Stream url="evil\r\nignored'})
        evil_resp = asyncio.run(main.twilio_voice_webhook(evil_req))
        evil_root = ET.fromstring(evil_resp.content)
        self.assertIsNone(evil_root.find("./Hangup"))
        self.assertEqual(len(evil_root.findall("./Connect/Stream")), 1)

    def test_twilio_whatsapp_webhook_twiml_and_xml_escaping(self):
        req = _FakeRequest(
            form_data={
                "From": "whatsapp:+14155550100",
                "Body": "Error <E-031> & voltage > 255V!",
            }
        )
        resp = asyncio.run(main.twilio_whatsapp_webhook(req))
        self.assertEqual(resp.media_type, "application/xml")
        root = ET.fromstring(resp.content)
        msg = root.find("./Message")
        self.assertIsNotNone(msg)
        self.assertIn("Error <E-031> & voltage > 255V!", msg.text)
        self.assertIn("whatsapp:+14155550100", msg.text)
        self.assertNotIn("<E-031>", resp.content)

    def test_upload_and_stream_recording_validation(self):
        wav = _make_minimal_wav()
        b64 = base64.b64encode(wav).decode("ascii")
        with tempfile.TemporaryDirectory() as tmp:
            rec_dir = Path(tmp) / "recordings"
            with mock.patch.object(main, "RECORDINGS_DIR", rec_dir):
                res = asyncio.run(
                    main.upload_recording(
                        "CALL-777",
                        {
                            "audioBase64": f"data:audio/wav;base64,{b64}",
                            "durationSec": 4,
                            "waveformPeaks": [0.2, 0.8, 0.4],
                        },
                    )
                )
                self.assertTrue(res["ok"])
                self.assertEqual(res["session"]["recording_url"], "/api/recordings/CALL-777.wav")
                self.assertTrue((rec_dir / "CALL-777.wav").exists())

                stream_res = asyncio.run(main.stream_recording("CALL-777"))
                self.assertEqual(stream_res.media_type, "audio/wav")
                self.assertEqual(stream_res.filename, "CALL-777.wav")

                with self.assertRaises(HTTPException) as missing_exc:
                    asyncio.run(main.stream_recording("CALL-404"))
                self.assertEqual(missing_exc.exception.status_code, 404)

                for bad_id in ["../secret", "a", "bad/id", "bad id"]:
                    with self.assertRaises(HTTPException) as id_exc:
                        asyncio.run(main.upload_recording(bad_id, {"audioBase64": b64}))
                    self.assertEqual(id_exc.exception.status_code, 400)

                with self.assertRaises(HTTPException) as empty_exc:
                    asyncio.run(main.upload_recording("CALL-778", {}))
                self.assertEqual(empty_exc.exception.status_code, 400)

                with self.assertRaises(HTTPException) as b64_exc:
                    asyncio.run(main.upload_recording("CALL-778", {"audioBase64": "%%%NOT_BASE64%%%"}))
                self.assertEqual(b64_exc.exception.status_code, 400)

                bad_header = base64.b64encode(b"NOT-A-WAV-FILE" * 10).decode("ascii")
                with self.assertRaises(HTTPException) as wav_exc:
                    asyncio.run(main.upload_recording("CALL-778", {"audioBase64": bad_header}))
                self.assertEqual(wav_exc.exception.status_code, 400)

    def test_qa_audit_translate_and_sms_recap_with_mocked_gemini(self):
        qa_payload = {
            "overall_score": 92,
            "nec_iec_compliant": True,
            "sentiment": "calm",
            "summary": "Safe remote reset.",
            "checks": [],
            "markers": [],
        }
        fake_qa = _FakeGeminiClient(content_text=json.dumps(qa_payload))
        with mock.patch.object(main, "get_gemini_client", return_value=fake_qa):
            res = asyncio.run(main.run_recording_qa_audit("CALL-412"))
        self.assertTrue(res["ok"])
        self.assertEqual(res["qa_audit"]["overall_score"], 92)
        self.assertEqual(solar_tools.CALL_SESSIONS["CALL-412"]["qa_audit"]["sentiment"], "calm")

        tr_payload = {"summary": "Spanish triage confirmed CT sync.", "turns": []}
        fake_tr = _FakeGeminiClient(content_text=json.dumps(tr_payload))
        with mock.patch.object(main, "get_gemini_client", return_value=fake_tr):
            tr_res = asyncio.run(main.translate_recording_english("CALL-411"))
        self.assertTrue(tr_res["ok"])
        self.assertIn("CT sync", tr_res["session"]["english_transcript"]["summary"])

        fake_sms = _FakeGeminiClient(content_text="  SolarFix recap: Site SF-3190 back online.  ")
        with mock.patch.object(main, "get_gemini_client", return_value=fake_sms):
            sms_res = asyncio.run(main.send_recording_sms_recap("CALL-412"))
        self.assertTrue(sms_res["ok"])
        self.assertEqual(sms_res["sms_recap"]["message"], "SolarFix recap: Site SF-3190 back online.")

        with self.assertRaises(HTTPException) as not_found:
            asyncio.run(main.run_recording_qa_audit("CALL-999"))
        self.assertEqual(not_found.exception.status_code, 404)

    def test_warranty_packet_and_storm_surge_lifecycle(self):
        ok_pkt = asyncio.run(main.get_warranty_packet("SF-1042"))
        self.assertTrue(ok_pkt["ok"])

        with self.assertRaises(HTTPException) as missing_pkt:
            asyncio.run(main.get_warranty_packet("NO-SITE"))
        self.assertEqual(missing_pkt.exception.status_code, 404)

        triggered = asyncio.run(main.trigger_storm_surge({"preset": "na"}))
        self.assertTrue(triggered["ok"])
        self.assertTrue(triggered["storm_surge"]["active"])
        self.assertEqual(triggered["storm_surge"]["region"], "NA")
        self.assertEqual(solar_tools.SOLAR_SITES["SF-2088"]["battery_soc_pct"], 9)
        self.assertEqual(solar_tools.SOLAR_SITES["SF-1042"]["grid_voltage_v"], 261.4)
        self.assertEqual(triggered["priority_queue"][0]["site"]["site_id"], "SF-2088")

        fetched = asyncio.run(main.get_storm_surge())
        self.assertTrue(fetched["storm_surge"]["active"])

        cleared = asyncio.run(main.clear_storm_surge())
        self.assertTrue(cleared["ok"])
        self.assertFalse(cleared["storm_surge"]["active"])
        self.assertEqual(cleared["storm_surge"]["region"], "ALL")
        self.assertEqual(solar_tools.SOLAR_SITES["SF-2088"]["battery_soc_pct"], 12)
        self.assertEqual(solar_tools.SOLAR_SITES["SF-1042"]["grid_voltage_v"], 256.8)


class TestTwilioMediaStreamWebSocket(BackendStateTestCase):
    def test_bidirectional_audio_barge_in_and_tool_dispatch(self):
        # Caller sends 8kHz μ-law audio frame (160 samples = 20ms)
        caller_pcm_8k = _make_pcm16_tone(samples=160)
        caller_mulaw = audioop.lin2ulaw(caller_pcm_8k, 2)
        caller_b64 = base64.b64encode(caller_mulaw).decode("ascii")

        # Gemini sends back: barge-in interrupted, 24kHz PCM16 audio chunk, and 5 tool calls
        gemini_pcm_24k = _make_pcm16_tone(samples=480)
        outgoing = [
            types.SimpleNamespace(
                server_content=types.SimpleNamespace(interrupted=True, model_turn=None),
                tool_call=None,
            ),
            types.SimpleNamespace(
                server_content=types.SimpleNamespace(
                    interrupted=False,
                    model_turn=types.SimpleNamespace(
                        parts=[
                            types.SimpleNamespace(
                                inline_data=types.SimpleNamespace(data=gemini_pcm_24k)
                            )
                        ]
                    ),
                ),
                tool_call=None,
            ),
            types.SimpleNamespace(
                server_content=None,
                tool_call=types.SimpleNamespace(
                    function_calls=[
                        types.SimpleNamespace(
                            id="fc-1", name="lookup_site_telemetry", args={"query": "SF-1042"}
                        ),
                        types.SimpleNamespace(
                            id="fc-2", name="verify_inverter_fault_code", args={"fault_code": "E-031"}
                        ),
                        types.SimpleNamespace(
                            id="fc-3",
                            name="run_remote_inverter_command",
                            args={"site_id": "SF-2088", "command": "soft_reboot"},
                        ),
                        types.SimpleNamespace(
                            id="fc-4",
                            name="schedule_technician_dispatch",
                            args={
                                "site_id": "SF-2088",
                                "issue_summary": "Arc-fault lockout",
                                "priority": "emergency",
                            },
                        ),
                        types.SimpleNamespace(
                            id="fc-5", name="unknown_tool", args={}
                        ),
                    ]
                ),
            ),
        ]

        incoming = [
            {"event": "start", "start": {"streamSid": "MZ-TEST-001"}},
            {"event": "media", "media": {"payload": "%%%BAD_BASE64%%%"}},
            {"event": "media", "media": {"payload": caller_b64}},
            {"event": "stop"},
        ]

        ws = _FakeWebSocket(incoming)
        live_session = _FakeLiveSession(outgoing)
        fake_client = _FakeGeminiClient(live_session=live_session)

        with mock.patch.object(main, "get_gemini_client", return_value=fake_client):
            asyncio.run(main.twilio_media_stream(ws))

        self.assertTrue(ws.accepted)

        # Verify 8kHz μ-law -> 16kHz PCM16 upsampling
        self.assertEqual(len(live_session.realtime_inputs), 1)
        blob = live_session.realtime_inputs[0]
        self.assertEqual(blob.mime_type, "audio/pcm;rate=16000")
        # 160 samples at 8kHz upsampled 2x via audioop.ratecv yields 319 samples (638 bytes) on the first streaming chunk
        self.assertEqual(len(blob.data) % 2, 0)
        self.assertIn(len(blob.data), (638, 640))

        # Verify barge-in sent Twilio clear event and 24kHz PCM -> 8kHz μ-law media frame
        events = [m["event"] for m in ws.sent_json]
        self.assertIn("clear", events)
        self.assertIn("media", events)
        clear_msg = next(m for m in ws.sent_json if m["event"] == "clear")
        self.assertEqual(clear_msg["streamSid"], "MZ-TEST-001")

        media_msg = next(m for m in ws.sent_json if m["event"] == "media")
        self.assertEqual(media_msg["streamSid"], "MZ-TEST-001")
        out_mulaw = base64.b64decode(media_msg["media"]["payload"])
        # 480 samples at 24kHz downsampled 3x to 160 μ-law bytes at 8kHz
        self.assertEqual(len(out_mulaw), 160)

        # Verify all tool calls returned structured FunctionResponse payloads
        self.assertEqual(len(live_session.tool_responses), 5)
        by_id = {r.id: r for r in live_session.tool_responses}
        self.assertTrue(by_id["fc-1"].response["found"])
        self.assertTrue(by_id["fc-2"].response["found"])
        self.assertTrue(by_id["fc-3"].response["blocked_by_safety_policy"])
        self.assertTrue(by_id["fc-4"].response["ok"])
        self.assertIn("error", by_id["fc-5"].response)


class TestTwilioSignatureAndPredictiveRisk(BackendStateTestCase):
    def test_compute_and_verify_twilio_signature_spec(self):
        token = "test-twilio-auth-token-123"
        url = "https://voice.solarfix.example/api/twilio/whatsapp"
        params = {"From": "whatsapp:+14155550100", "Body": "Fault E-031"}
        sig = twilio_security.compute_twilio_signature(url, params, token)

        self.assertTrue(twilio_security.verify_twilio_signature(url, params, sig, auth_token=token))
        self.assertFalse(
            twilio_security.verify_twilio_signature(
                url, {**params, "Body": "Tampered"}, sig, auth_token=token
            )
        )
        self.assertFalse(
            twilio_security.verify_twilio_signature(url, params, sig, auth_token="wrong-token")
        )
        self.assertFalse(twilio_security.verify_twilio_signature(url, params, "", auth_token=token))

    def test_reconstruct_request_url_with_proxy_headers(self):
        url = twilio_security.reconstruct_request_url(
            {"X-Forwarded-Proto": "https", "X-Forwarded-Host": "demo.solarfix.app"},
            "/api/twilio/voice",
            "tenant=na",
        )
        self.assertEqual(url, "https://demo.solarfix.app/api/twilio/voice?tenant=na")

    def test_twilio_webhooks_enforce_signature_when_token_set(self):
        token = "unit-secret-token"
        voice_url = "https://voice.solarfix.app/api/twilio/voice"
        wa_url = "https://voice.solarfix.app/api/twilio/whatsapp"
        wa_params = {"From": "whatsapp:+14155550123", "Body": "Inverter B-114 alert"}

        with mock.patch.dict(os.environ, {"TWILIO_AUTH_TOKEN": token}, clear=False):
            # Missing signature -> 403
            missing_req = _FakeRequest(
                headers={"x-forwarded-proto": "https", "x-forwarded-host": "voice.solarfix.app"},
                path="/api/twilio/voice",
            )
            with self.assertRaises(HTTPException) as exc_voice:
                asyncio.run(main.twilio_voice_webhook(missing_req))
            self.assertEqual(exc_voice.exception.status_code, 403)

            # Valid voice signature -> 200 TwiML
            valid_voice_sig = twilio_security.compute_twilio_signature(voice_url, None, token)
            ok_voice_req = _FakeRequest(
                headers={
                    "x-forwarded-proto": "https",
                    "x-forwarded-host": "voice.solarfix.app",
                    "x-twilio-signature": valid_voice_sig,
                },
                path="/api/twilio/voice",
            )
            voice_resp = asyncio.run(main.twilio_voice_webhook(ok_voice_req))
            self.assertEqual(voice_resp.status_code, 200)
            self.assertIn("wss://voice.solarfix.app/twilio/media-stream", voice_resp.content)

            # Valid WhatsApp signature -> 200 TwiML
            valid_wa_sig = twilio_security.compute_twilio_signature(wa_url, wa_params, token)
            ok_wa_req = _FakeRequest(
                headers={
                    "x-forwarded-proto": "https",
                    "x-forwarded-host": "voice.solarfix.app",
                    "x-twilio-signature": valid_wa_sig,
                },
                form_data=wa_params,
                path="/api/twilio/whatsapp",
            )
            wa_resp = asyncio.run(main.twilio_whatsapp_webhook(ok_wa_req))
            self.assertEqual(wa_resp.status_code, 200)
            self.assertIn("Inverter B-114 alert", wa_resp.content)

            # Tampered WhatsApp body with old signature -> 403
            tampered_req = _FakeRequest(
                headers={
                    "x-forwarded-proto": "https",
                    "x-forwarded-host": "voice.solarfix.app",
                    "x-twilio-signature": valid_wa_sig,
                },
                form_data={**wa_params, "Body": "Forged payload"},
                path="/api/twilio/whatsapp",
            )
            with self.assertRaises(HTTPException) as exc_wa:
                asyncio.run(main.twilio_whatsapp_webhook(tampered_req))
            self.assertEqual(exc_wa.exception.status_code, 403)

    def test_predictive_risk_scoring_endpoint(self):
        res = asyncio.run(main.get_predictive_risks())
        risks = res["predictive_risks"]
        self.assertEqual(len(risks), 3)
        # SF-2088 has B-114 + severe DC imbalance + 12% SoC -> highest critical risk
        self.assertEqual(risks[0]["site"]["site_id"], "SF-2088")
        self.assertEqual(risks[0]["risk_tier"], "critical")
        self.assertGreaterEqual(risks[0]["risk_score"], 70)
        self.assertGreaterEqual(risks[0]["risk_score"], risks[1]["risk_score"])


if __name__ == "__main__":
    unittest.main()
