"""
SolarFix Voice — Global FastAPI Backend Entry Point
Bridges Twilio Media Streams (8kHz u-law PSTN), Twilio WhatsApp Business,
Proactive Outbound Fault Calls, and OEM Adapters into Gemini Live API.
"""
import asyncio
import audioop
import base64
import json
import os
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Request
from fastapi.responses import Response
from google import genai
from google.genai import types
from dotenv import load_dotenv

from oem_adapters import OEM_CONNECTORS, sync_oem_connector
from solar_tools import (
    DISPATCH_TICKETS,
    SOLAR_SITES,
    lookup_site_telemetry,
    run_remote_inverter_command,
    schedule_technician_dispatch,
    verify_inverter_fault_code,
)

load_dotenv()

app = FastAPI(title="SolarFix Voice Global API", version="2.0.0")

gemini_client = genai.Client(
    api_key=os.environ.get("GEMINI_API_KEY"),
    http_options={"api_version": "v1beta"},
)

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
    return {"status": "ok", "service": "SolarFix Voice Global FastAPI"}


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


@app.post("/api/twilio/voice")
async def twilio_voice_webhook(request: Request) -> Response:
    host = request.headers.get("x-forwarded-host") or request.headers.get("host", "localhost:8000")
    twiml = f"""<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <Stream url="wss://{host}/twilio/media-stream" />
  </Connect>
</Response>"""
    return Response(content=twiml, media_type="application/xml")


@app.post("/api/twilio/whatsapp")
async def twilio_whatsapp_webhook(request: Request) -> Response:
    form = await request.form()
    body_text = str(form.get("Body", ""))
    sender = str(form.get("From", "WhatsApp Caller"))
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
        return {"ok": False, "error": f"Site {site_id} not found"}
    return {
        "ok": True,
        "site_id": site_id,
        "customer_name": site["customer_name"],
        "status": "proactive_call_dispatched",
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

    async with gemini_client.aio.live.connect(model="gemini-4-live", config=config) as session:
        async def receive_from_twilio() -> None:
            nonlocal stream_sid, resample_state_in
            try:
                while True:
                    raw = await websocket.receive_text()
                    data = json.loads(raw)
                    event = data.get("event")
                    if event == "start":
                        stream_sid = data["start"]["streamSid"]
                    elif event == "media":
                        mulaw_bytes = base64.b64decode(data["media"]["payload"])
                        pcm_8k = audioop.ulaw2lin(mulaw_bytes, 2)
                        pcm_16k, resample_state_in = audioop.ratecv(
                            pcm_8k, 2, 1, 8000, 16000, resample_state_in
                        )
                        await session.send_realtime_input(
                            audio=types.Blob(data=pcm_16k, mime_type="audio/pcm;rate=16000")
                        )
                    elif event == "stop":
                        break
            except WebSocketDisconnect:
                pass

        async def send_to_twilio() -> None:
            nonlocal resample_state_out
            async for message in session.receive():
                server_content = message.server_content
                if server_content and server_content.interrupted and stream_sid:
                    await websocket.send_json({"event": "clear", "streamSid": stream_sid})

                if server_content and server_content.model_turn:
                    for part in server_content.model_turn.parts:
                        if part.inline_data and part.inline_data.data and stream_sid:
                            pcm_24k = part.inline_data.data
                            pcm_8k, resample_state_out = audioop.ratecv(
                                pcm_24k, 2, 1, 24000, 8000, resample_state_out
                            )
                            mulaw_8k = audioop.lin2ulaw(pcm_8k, 2)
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
                            res = lookup_site_telemetry(args.get("query", ""))
                        elif call.name == "verify_inverter_fault_code":
                            res = verify_inverter_fault_code(args.get("fault_code", ""))
                        elif call.name == "run_remote_inverter_command":
                            res = run_remote_inverter_command(
                                args.get("site_id", ""), args.get("command", "soft_reboot")
                            )
                        elif call.name == "schedule_technician_dispatch":
                            res = schedule_technician_dispatch(
                                args.get("site_id", ""),
                                args.get("issue_summary", ""),
                                args.get("priority", "standard"),
                                args.get("preferred_window", "Tomorrow 9:00 AM - 11:00 AM"),
                            )
                        else:
                            res = {"error": f"Unknown tool {call.name}"}
                        responses.append(
                            types.FunctionResponse(id=call.id, name=call.name, response=res)
                        )
                    await session.send_tool_response(function_responses=responses)

        await asyncio.gather(receive_from_twilio(), send_to_twilio())
