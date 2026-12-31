# SolarFix Voice — Three-Minute Judge Demo Runbook

## Prerequisites

1. Deploy `server.ts` on a public HTTPS host (Render / Railway) with:
   - `GEMINI_API_KEY`
   - `APP_URL` (your public `https://...` URL)
   - `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`
   - `TWILIO_ALLOWED_HOSTS` (your public hostname)
   - `SOLARFIX_ADMIN_EMAIL`, `SOLARFIX_ADMIN_PASSCODE`, `SOLARFIX_SESSION_SECRET`
2. Configure your Twilio phone number webhook:
   - **Voice URL:** `POST https://<your-host>/api/twilio/voice`
   - **Status Callback:** `POST https://<your-host>/api/twilio/status`
3. Verify `GET https://<your-host>/api/health` returns `status: "ok"`, `twilioSignatureEnforced: true`, and `persistenceHealthy: true`.

## Demo Sequence (Under 3 Minutes)

| Time | Action | What Judges See |
| --- | --- | --- |
| 0:00–0:15 | Place a real phone call to the SolarFix Twilio number | Live PSTN call connects over signed Media Streams |
| 0:15–0:40 | Describe the site (`SF-2088`) and warm plastic smell / red LED | Gemini identifies the caller & pulls live telemetry |
| 0:40–1:10 | Ask the agent to reset the inverter remotely | Safety engine blocks `B-114` DC arc-fault reset (`NEC 690.11`) |
| 1:10–1:40 | Interrupt the agent mid-sentence to ask what happens next | Barge-in clears audio playback buffer cleanly |
| 1:40–2:10 | Agent schedules certified technician dispatch | Dispatch ticket transitions truthfully (`requested` / `assigned`) |
| 2:10–2:35 | Check phone SMS recap | Delivery status updates from Twilio callback |
| 2:35–3:00 | Show Live Call Desk transcript, audit log, and safety controls | Clearly distinguishes live Twilio audio from simulated demo OEM control |

## Verification Commands Before Recording

```bash
npm ci
npm run typecheck
npm test
npm run test:security
npm run test:twilio
npm run test:safety
npm run test:dispatch
npm run test:persistence
npm run build:render
```
