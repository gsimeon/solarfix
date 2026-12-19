"""
SolarFix Voice — Global FastAPI Backend Entry Point
Bridges Twilio Media Streams (8kHz u-law PSTN), Twilio WhatsApp Business,
Proactive Outbound Fault Calls, and OEM Adapters into Gemini Live API.
"""
import asyncio
import audioop
import base64
import binascii
import json
import math
import os
from pathlib import Path
import re
from xml.sax.saxutils import escape
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect, Request
from fastapi.responses import FileResponse, Response
from google import genai
from google.genai import types
from contextlib import asynccontextmanager
from dotenv import load_dotenv

from database import DB_PATH, init_db
from oem_adapters import OEM_CONNECTORS, sync_oem_connector
from solar_tools import (
    CALL_SESSIONS,
    DISPATCH_TICKETS,
    SOLAR_SITES,
    STORM_SURGE_STATE,
    build_warranty_packet,
    compute_predictive_risk_scores,
    compute_storm_priority_queue,
    lookup_site_telemetry,
    reset_solar_sites,
    run_remote_inverter_command,
    schedule_technician_dispatch,
    verify_inverter_fault_code,
)
from twilio_security import (
    is_twilio_verification_enforced,
    reconstruct_request_url,
    sanitize_host_header,
    verify_twilio_signature,
)

RECORDINGS_DIR = Path(__file__).resolve().parent / "recordings"
CALL_ID_RE = re.compile(r"^[A-Za-z0-9_-]{2,40}$")
MAX_RECORDING_BYTES = 20 * 1024 * 1024
MAX_WS_MEDIA_BYTES = 64 * 1024
ALLOWED_STORM_PRESETS = {"na", "eu", "global"}

load_dotenv()

@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(title="SolarFix Voice Global API", version="2.0.0", lifespan=lifespan)

gemini_client = None


def get_gemini_client():
    """Lazily initialize the Gemini client so module imports work without an API key."""
    global gemini_client
    if gemini_client is None:
        gemini_client = genai.Client(
            api_key=os.environ.get("GEMINI_API_KEY"),
            http_options={"api_version": "v1beta"},
        )
    return gemini_client

SOLAR_SYSTEM_INSTRUCTION = (
    "You are SolarFix Voice, a multilingual AI Solar Support Engineer serving global EPCs "
    "across North America (IEEE 1547 240V/60Hz), Europe (VDE-AR-N 4105 / EN 50549 230V/50Hz), "
    "LATAM, and APAC. Automatically respond in the caller's language, announce recording consent, "
    "read any shared inverter camera/photo frames, enforce NEC/IEC arc-fault safety gates, "
    "and dispatch certified technicians when required."
)

TOOL_DECLARATIONS = [
    {
        "function_declarations": [
            {
                "name": "lookup_site_telemetry",
                "description": "Look up solar site telemetry by site ID, name, or phone.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {"query": {"type": "STRING"}},
                    "required": ["query"],
                },
            },
            {
                "name": "verify_inverter_fault_code",
                "description": "Check safety severity, NEC/IEC rule, and guided steps for a fault code.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {"fault_code": {"type": "STRING"}},
                    "required": ["fault_code"],
                },
            },
            {
                "name": "run_remote_inverter_command",
                "description": "Execute soft_reboot or clear_latching_fault remotely.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "site_id": {"type": "STRING"},
                        "command": {"type": "STRING"},
                    },
                    "required": ["site_id", "command"],
                },
            },
            {
                "name": "schedule_technician_dispatch",
                "description": "Dispatch a certified solar technician for hardware service.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "site_id": {"type": "STRING"},
                        "issue_summary": {"type": "STRING"},
                        "priority": {"type": "STRING"},
                        "preferred_window": {"type": "STRING"},
                    },
                    "required": ["site_id", "issue_summary", "priority"],
                },
            },
        ]
    }
]


@app.get("/health")
async def health() -> dict:
    return {
        "status": "ok",
        "service": "SolarFix Voice Global FastAPI",
        "sqlite_initialized": DB_PATH.exists(),
    }


@app.get("/api/sites")
async def list_sites() -> dict:
    return {
        "sites": list(SOLAR_SITES.values()),
        "tickets": DISPATCH_TICKETS,
        "oem_connectors": OEM_CONNECTORS,
    }


@app.post("/api/oem/sync")
async def trigger_oem_sync(payload: dict) -> dict:
    return sync_oem_connector(payload.get("connector_id", ""))


def _enforce_twilio_signature(request: Request, params: dict | None = None) -> None:
    if not is_twilio_verification_enforced():
        return
    signature = request.headers.get("x-twilio-signature", "")
    url_obj = getattr(request, "url", None)
    path = getattr(url_obj, "path", "/api/twilio/voice")
    query = getattr(url_obj, "query", "")
    full_url = reconstruct_request_url(dict(request.headers), path, query)
    if not verify_twilio_signature(full_url, params, signature):
        raise HTTPException(status_code=403, detail="Invalid Twilio webhook signature.")


@app.post("/api/twilio/voice")
async def twilio_voice_webhook(request: Request) -> Response:
    _enforce_twilio_signature(request, None)
    raw_host = request.headers.get("x-forwarded-host") or request.headers.get("host", "localhost:8000")
    safe_host = escape(sanitize_host_header(raw_host, fallback="localhost:8000"), {'"': "&quot;"})
    twiml = f"""<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <Stream url="wss://{safe_host}/twilio/media-stream" />
  </Connect>
</Response>"""
    return Response(content=twiml, media_type="application/xml")


@app.post("/api/twilio/whatsapp")
async def twilio_whatsapp_webhook(request: Request) -> Response:
    form = await request.form()
    params = {str(k): str(v) for k, v in form.items()}
    _enforce_twilio_signature(request, params)
    body_text = escape(params.get("Body", ""))
    sender = escape(params.get("From", "WhatsApp Caller"))
    reply = (
        f"SolarFix Voice received your message from {sender}: '{body_text}'. "
        "Telemetry triage has been queued."
    )
    twiml = f"""<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Message>{reply}</Message>
</Response>"""
    return Response(content=twiml, media_type="application/xml")


@app.post("/api/outbound/trigger")
async def trigger_proactive_outbound(payload: dict) -> dict:
    site_id = str(payload.get("site_id", "SF-1042")).upper()
    site = SOLAR_SITES.get(site_id)
    if not site:
        raise HTTPException(status_code=404, detail=f"Site {site_id} not found")
    return {
        "ok": True,
        "site_id": site_id,
        "customer_name": site["customer_name"],
        "status": "proactive_call_dispatched",
    }


def _validate_call_id(call_id: str) -> str:
    if not CALL_ID_RE.match(call_id):
        raise HTTPException(status_code=400, detail="Invalid call ID.")
    return call_id


def _resolve_recording_path(call_id: str) -> Path:
    _validate_call_id(call_id)
    base_dir = RECORDINGS_DIR.resolve()
    target = (base_dir / f"{call_id}.wav").resolve()
    if not str(target).startswith(str(base_dir) + os.sep):
        raise HTTPException(status_code=400, detail="Invalid recording path.")
    return target


def _parse_json_object(raw_text: str | None) -> dict:
    cleaned = (raw_text or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE).strip()
    if not cleaned:
        return {}
    try:
        parsed = json.loads(cleaned)
        return parsed if isinstance(parsed, dict) else {"data": parsed}
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=502, detail="AI model returned invalid JSON.") from exc


def _sanitize_peaks(raw_peaks: object) -> list[float]:
    if not isinstance(raw_peaks, list):
        return []
    safe: list[float] = []
    for item in raw_peaks[:72]:
        try:
            val = float(item)
        except (TypeError, ValueError):
            continue
        if math.isfinite(val):
            safe.append(round(max(0.0, min(1.0, val)), 3))
    return safe


@app.post("/api/recordings/{call_id}")
async def upload_recording(call_id: str, payload: dict) -> dict:
    target = _resolve_recording_path(call_id)
    audio_b64 = str(payload.get("audioBase64", ""))
    if not audio_b64:
        raise HTTPException(status_code=400, detail="audioBase64 WAV payload required.")
    clean_b64 = audio_b64.split(",", 1)[-1].strip()
    if len(clean_b64) > int(MAX_RECORDING_BYTES * 1.4):
        raise HTTPException(status_code=413, detail="Recording exceeds 20 MB limit.")
    try:
        wav_bytes = base64.b64decode(clean_b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Invalid base64 audio payload.") from exc
    if len(wav_bytes) > MAX_RECORDING_BYTES:
        raise HTTPException(status_code=413, detail="Recording exceeds 20 MB limit.")
    if len(wav_bytes) < 44 or wav_bytes[:4] != b"RIFF" or wav_bytes[8:12] != b"WAVE":
        raise HTTPException(status_code=400, detail="Invalid WAV payload.")
    raw_duration = payload.get("durationSec", 1)
    try:
        duration_sec = max(1, min(36000, int(raw_duration)))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="durationSec must be an integer.") from exc

    RECORDINGS_DIR.mkdir(parents=True, exist_ok=True)
    target.write_bytes(wav_bytes)
    session = CALL_SESSIONS.setdefault(
        call_id,
        {"id": call_id, "site_id": "SF-1042", "caller_name": "Live Caller", "language": "EN"},
    )
    session["recording_url"] = f"/api/recordings/{call_id}.wav"
    session["duration_sec"] = duration_sec
    session["waveform_peaks"] = _sanitize_peaks(payload.get("waveformPeaks", []))
    return {"ok": True, "session": session}


@app.get("/api/recordings/{call_id}.wav")
async def stream_recording(call_id: str) -> FileResponse:
    path = _resolve_recording_path(call_id)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Recording not found.")
    return FileResponse(path, media_type="audio/wav", filename=f"{call_id}.wav")


@app.post("/api/recordings/{call_id}/qa-audit")
async def run_recording_qa_audit(call_id: str) -> dict:
    _validate_call_id(call_id)
    session = CALL_SESSIONS.get(call_id)
    if not session:
        raise HTTPException(status_code=404, detail="Call session not found.")
    safe_summary = str(session.get("summary", ""))[:1200]
    prompt = (
        f"Audit solar call {call_id} ({safe_summary}) for NEC 690 / IEC 62109 "
        "safety compliance and caller sentiment. Return compact JSON with overall_score, "
        "nec_iec_compliant, sentiment, summary, checks, and timestamped markers."
    )
    resp = await asyncio.to_thread(
        get_gemini_client().models.generate_content,
        model="gemini-4-hydrogen",
        contents=prompt,
        config=types.GenerateContentConfig(response_mime_type="application/json"),
    )
    audit = _parse_json_object(resp.text)
    session["qa_audit"] = audit
    return {"ok": True, "qa_audit": audit, "session": session}


@app.post("/api/recordings/{call_id}/translate-english")
async def translate_recording_english(call_id: str) -> dict:
    _validate_call_id(call_id)
    session = CALL_SESSIONS.get(call_id)
    if not session:
        raise HTTPException(status_code=404, detail="Call session not found.")
    safe_payload = {
        "id": session.get("id"),
        "site_id": session.get("site_id"),
        "language": session.get("language"),
        "summary": str(session.get("summary", ""))[:1200],
        "transcript": session.get("transcript", [])[:60],
    }
    prompt = (
        "Translate this solar call summary and transcript into clear English JSON "
        f"(preserve fault codes): {json.dumps(safe_payload)}"
    )
    resp = await asyncio.to_thread(
        get_gemini_client().models.generate_content,
        model="gemini-4-hydrogen",
        contents=prompt,
        config=types.GenerateContentConfig(response_mime_type="application/json"),
    )
    session["english_transcript"] = _parse_json_object(resp.text)
    return {"ok": True, "session": session}


@app.post("/api/recordings/{call_id}/sms-recap")
async def send_recording_sms_recap(call_id: str) -> dict:
    _validate_call_id(call_id)
    session = CALL_SESSIONS.get(call_id)
    if not session:
        raise HTTPException(status_code=404, detail="Call session not found.")
    safe_lang = str(session.get("language", "EN"))[:16]
    safe_site = str(session.get("site_id", ""))[:24]
    safe_summary = str(session.get("summary", ""))[:800]
    prompt = (
        f"Write a concise <=300 char homeowner SMS recap in {safe_lang} "
        f"for solar site {safe_site} summarizing: {safe_summary}"
    )
    resp = await asyncio.to_thread(
        get_gemini_client().models.generate_content,
        model="gemini-4-hydrogen",
        contents=prompt,
    )
    recap = {"message": (resp.text or "").strip()[:320], "language": safe_lang}
    session["sms_recap"] = recap
    return {"ok": True, "sms_recap": recap, "session": session}


@app.get("/api/warranty-packet/{site_id}")
async def get_warranty_packet(site_id: str) -> dict:
    packet = build_warranty_packet(site_id)
    if not packet.get("ok"):
        raise HTTPException(status_code=404, detail=packet.get("error", "Site not found"))
    return packet


@app.get("/api/storm-surge")
async def get_storm_surge() -> dict:
    return {
        "storm_surge": STORM_SURGE_STATE,
        "priority_queue": compute_storm_priority_queue(),
    }


@app.get("/api/predictive-risks")
async def get_predictive_risks() -> dict:
    return {"predictive_risks": compute_predictive_risk_scores()}


@app.post("/api/storm-surge/trigger")
async def trigger_storm_surge(payload: dict) -> dict:
    raw_preset = str(payload.get("preset", "global")).strip().lower()
    preset = raw_preset if raw_preset in ALLOWED_STORM_PRESETS else "global"
    STORM_SURGE_STATE["active"] = True
    STORM_SURGE_STATE["storm_name"] = f"{preset.upper()} Grid Disturbance"
    STORM_SURGE_STATE["region"] = preset.upper() if preset in {"na", "eu"} else "ALL"
    STORM_SURGE_STATE["affected_count"] = len(SOLAR_SITES)
    for site in SOLAR_SITES.values():
        if site["site_id"] == "SF-2088":
            site["battery_soc_pct"] = 9
            site["active_fault_code"] = "B-114"
        elif site["site_id"] == "SF-1042":
            site["battery_soc_pct"] = 18
            site["grid_voltage_v"] = 261.4
            site["active_fault_code"] = "E-031"
    return {
        "ok": True,
        "storm_surge": STORM_SURGE_STATE,
        "priority_queue": compute_storm_priority_queue(),
    }


@app.post("/api/storm-surge/clear")
async def clear_storm_surge() -> dict:
    STORM_SURGE_STATE["active"] = False
    STORM_SURGE_STATE["storm_name"] = ""
    STORM_SURGE_STATE["affected_count"] = 0
    STORM_SURGE_STATE["region"] = "ALL"
    reset_solar_sites()
    return {
        "ok": True,
        "storm_surge": STORM_SURGE_STATE,
        "priority_queue": compute_storm_priority_queue(),
    }


@app.websocket("/twilio/media-stream")
async def twilio_media_stream(websocket: WebSocket) -> None:
    await websocket.accept()
    stream_sid: str = ""
    resample_state_in = None
    resample_state_out = None

    config = types.LiveConnectConfig(
        response_modalities=[types.Modality.AUDIO],
        speech_config=types.SpeechConfig(
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name="Zephyr")
            )
        ),
        system_instruction=SOLAR_SYSTEM_INSTRUCTION,
        tools=TOOL_DECLARATIONS,
    )

    async with get_gemini_client().aio.live.connect(model="gemini-4-live", config=config) as session:
        async def receive_from_twilio() -> None:
            nonlocal stream_sid, resample_state_in
            try:
                while True:
                    raw = await websocket.receive_text()
                    if len(raw) > MAX_WS_MEDIA_BYTES:
                        continue
                    try:
                        data = json.loads(raw)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(data, dict):
                        continue
                    event = data.get("event")
                    if event == "start":
                        stream_sid = str(data.get("start", {}).get("streamSid", ""))[:128]
                    elif event == "media":
                        payload = data.get("media", {}).get("payload", "")
                        if not payload or not isinstance(payload, str):
                            continue
                        try:
                            mulaw_bytes = base64.b64decode(payload, validate=True)
                        except (binascii.Error, ValueError):
                            continue
                        try:
                            pcm_8k = audioop.ulaw2lin(mulaw_bytes, 2)
                            pcm_16k, resample_state_in = audioop.ratecv(
                                pcm_8k, 2, 1, 8000, 16000, resample_state_in
                            )
                        except audioop.error:
                            continue
                        await session.send_realtime_input(
                            audio=types.Blob(data=pcm_16k, mime_type="audio/pcm;rate=16000")
                        )
                    elif event == "stop":
                        break
            except WebSocketDisconnect:
                pass

        async def send_to_twilio() -> None:
            nonlocal resample_state_out
            try:
                async for message in session.receive():
                    server_content = message.server_content
                    if server_content and server_content.interrupted and stream_sid:
                        await websocket.send_json({"event": "clear", "streamSid": stream_sid})

                    if server_content and server_content.model_turn:
                        for part in server_content.model_turn.parts:
                            if part.inline_data and part.inline_data.data and stream_sid:
                                pcm_24k = part.inline_data.data
                                try:
                                    pcm_8k, resample_state_out = audioop.ratecv(
                                        pcm_24k, 2, 1, 24000, 8000, resample_state_out
                                    )
                                    mulaw_8k = audioop.lin2ulaw(pcm_8k, 2)
                                except audioop.error:
                                    continue
                                await websocket.send_json(
                                    {
                                        "event": "media",
                                        "streamSid": stream_sid,
                                        "media": {"payload": base64.b64encode(mulaw_8k).decode("ascii")},
                                    }
                                )

                    if message.tool_call and message.tool_call.function_calls:
                        responses = []
                        for call in message.tool_call.function_calls:
                            args = dict(call.args or {})
                            if call.name == "lookup_site_telemetry":
                                res = lookup_site_telemetry(str(args.get("query", "")))
                            elif call.name == "verify_inverter_fault_code":
                                res = verify_inverter_fault_code(str(args.get("fault_code", "")))
                            elif call.name == "run_remote_inverter_command":
                                res = run_remote_inverter_command(
                                    str(args.get("site_id", "")),
                                    str(args.get("command", "soft_reboot")),
                                )
                            elif call.name == "schedule_technician_dispatch":
                                res = schedule_technician_dispatch(
                                    str(args.get("site_id", "")),
                                    str(args.get("issue_summary", "")),
                                    str(args.get("priority", "standard")),
                                    str(args.get("preferred_window", "Tomorrow 9:00 AM - 11:00 AM")),
                                )
                            else:
                                res = {"error": f"Unknown tool {call.name}"}
                            responses.append(
                                types.FunctionResponse(id=call.id, name=call.name, response=res)
                            )
                        await session.send_tool_response(function_responses=responses)
            except WebSocketDisconnect:
                pass

        recv_task = asyncio.create_task(receive_from_twilio())
        send_task = asyncio.create_task(send_to_twilio())
        done, pending = await asyncio.wait(
            {recv_task, send_task}, return_when=asyncio.FIRST_COMPLETED
        )
        # On clean caller stop, give queued outbound frames/tool responses a short window to flush
        # before cancelling so live streams never leak a zombie task.
        if send_task in pending:
            try:
                await asyncio.wait_for(asyncio.shield(send_task), timeout=0.25)
            except (asyncio.TimeoutError, asyncio.CancelledError):
                send_task.cancel()
        for task in pending:
            if not task.done():
                task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        for task in done:
            exc = task.exception()
            if exc and not isinstance(exc, asyncio.CancelledError):
                raise exc
