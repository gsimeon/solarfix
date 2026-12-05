# SolarFix Voice — FastAPI + Twilio Media Streams + Gemini Live Backend

Standalone Python FastAPI service for PSTN telephony integration (zero Supabase dependency).

## Setup & Run

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
export GEMINI_API_KEY="your-key"
uvicorn main:app --host 0.0.0.0 --port 8000
```

## Twilio Phone Number Webhook

Point your Twilio Voice webhook (`A CALL COMES IN`) to:
`POST https://<your-domain>/api/twilio/voice`

Twilio opens a bidirectional Media Stream WebSocket to `/twilio/media-stream`, transcoding 8kHz G.711 μ-law PSTN audio to 16kHz/24kHz PCM for `gemini-4-live` with autonomous solar tool calling.
