# SolarFix Voice — Multilingual Solar Support & Dispatch Agent

SolarFix Voice is a real-time Voice AI solar diagnostics and technician dispatch platform built on **Twilio Programmable Voice (Media Streams & Messaging)**, **Google Gemini Live API**, **Express + WebSockets**, and **React**.

Instead of acting as a generic Q&A chatbot, SolarFix identifies solar installations mid-call, verifies inverter fault codes against **NEC 690.11 / IEC 62109** arc-fault safety policies, runs allowlisted remote telemetry/diagnostic tools, dispatches certified field technicians, escalates complex cases with structured whisper handoff briefs, and delivers post-call SMS recaps.

## Architecture

```
Caller Phone / Twilio PSTN
  │
  ├─► POST /api/twilio/voice (HMAC-SHA1 verified, DID-to-tenant routing, signed stream token)
  │       └─► TwiML <Connect>
  │                 <Stream url="wss://.../twilio/media-stream">
  │                   <Parameter name="tenantId" value="..." />
  │                   <Parameter name="streamToken" value="..." />
  │                   <Parameter name="callSid" value="..." />
  │                 </Stream>
  │               </Connect>
  │
  ├─► WS /twilio/media-stream (X-Twilio-Signature handshake verified, one-time CallSid-bound token,
  │       8 kHz μ-law ⇄ 16 kHz / 24 kHz PCM, barge-in clear)
  │       └─► Google Gemini Live API + Tool Calling (tenant-scoped & command-allowlisted)
  │             ├─ lookup_site_telemetry
  │             ├─ verify_inverter_fault_code
  │             ├─ run_remote_inverter_command (blocks B-114 DC arc-fault resets; labels simulated recovery)
  │             ├─ schedule_technician_dispatch
  │             └─ send_caller_sms_summary (Twilio Messages REST API when configured)
  │
  ├─► POST /api/twilio/status (real call duration & outcome reconciliation)
  ├─► POST /api/twilio/sms-status (real SMS delivery status callback)
  └─► POST /api/outbound/trigger (Twilio Calls REST API when configured; labeled demo otherwise)
```

> **Authoritative Runtime:** `server.ts` (Node.js + Express + `ws` + React SPA) is the primary runtime used in development, Render, and Railway deployments. The `backend/` directory contains a standalone Python FastAPI reference implementation and unit test suite.

## Key Features

- **Inbound & Outbound Twilio Voice:** Verified HTTP webhooks and WebSocket handshakes (failing closed in production when `TWILIO_AUTH_TOKEN` is missing), nested TwiML `<Parameter>` stream binding, 8 kHz μ-law ↔ 16/24 kHz PCM transcoding, and caller barge-in interruption handling (`clear` event).
- **NEC / IEC Safety Gates & Truthful Recovery States:** Hard server-side blocks prevent unsafe remote resets on high-voltage DC arc-fault codes (`B-114`) and non-recoverable faults, escalating to certified technician dispatch. Simulated inverter commands are tagged `simulated_recovery` (`executionMode: "simulated_demo"`, `physicallyVerified: false`) so demo state is never presented as a physically verified repair.
- **Multi-Tenant Isolation & RBAC:** Server-verified sessions with strict tenant scoping across sites, tickets, calls, handoffs, tool logs, OEM connectors, van inventory, WhatsApp messages, storm surge state, predictive risks, and audit events.
- **Persistence & Health Monitoring:** Atomic state writes with explicit failure logging and `/api/health` reporting (`persistenceHealthy`). Note: configure a persistent disk (`SOLARFIX_DATA_DIR`) or migrate to managed PostgreSQL before relying on single-node JSON state in production.
- **Operator & Field Tech Console:** Live Call Desk with accurate voice lifecycle states (`connecting`, `live`, `interrupted`, `reconnecting`, `ended`, `error`), dual-speaker call recording/QA audits, Human Whisper Handoff, Analytics with PDF compliance audit export, WhatsApp triage, Fleet Dispatch & Storm Surge queue, and offline-capable PWA sign-offs.

## Quick Start (Local Development)

1. **Install dependencies:**
   ```bash
   npm ci
   ```
2. **Configure environment variables:** Copy `.env.example` to `.env` and set:
   - `GEMINI_API_KEY` *(required for Gemini Live / Flash / TTS)*
   - `APP_URL` *(public `https://...` URL required for live Twilio outbound calls and webhooks)*
   - `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` *(required for live PSTN/SMS; webhooks and Media Streams fail closed in production when `TWILIO_AUTH_TOKEN` is unset)*
   - `TWILIO_ALLOWED_HOSTS` *(recommended comma-separated hostname allowlist)*
   - `SOLARFIX_ADMIN_EMAIL`, `SOLARFIX_ADMIN_PASSCODE`, `SOLARFIX_SESSION_SECRET` *(recommended for production deployments)*
3. **Run the full-stack dev server (port 3000):**
   ```bash
   npm run dev
   ```
4. **Build & run in production mode (Render / Railway):**
   ```bash
   npm run build:render
   npm run start:render
   ```

## Verification & Tests

- **TypeScript check:** `npm run typecheck`
- **Production frontend build:** `npm run build`
- **Backend unit suite (20 tests):** `npm test`
- **Security & tenant isolation suite:** `npm run test:security`
- **Twilio Media Streams suite:** `npm run test:twilio`
- **Safety & recovery integrity suite:** `npm run test:safety`

## License

Released under the [MIT License](./LICENSE).
