# SolarFix Voice — Architecture

`server.ts` (Node.js + Express + `ws`) is the authoritative runtime for development, Render, and Railway deployments. The React SPA in `src/` connects over authenticated REST (`/api/*`) and WebSocket (`/ws/state`, `/live`, `/live-translate`) endpoints. The `backend/` folder holds a standalone Python FastAPI reference implementation and unit suite.

## Call & Audio Flow

```
Caller Telephone
  └─► Twilio Programmable Voice
        ├─► POST /api/twilio/voice (HMAC-SHA1 verified, strict DID -> tenant lookup)
        │     └─► TwiML <Connect><Stream url="wss://<host>/twilio/media-stream">
        │                   <Parameter name="tenantId" value="..." />
        │                   <Parameter name="streamToken" value="..." />
        │                   <Parameter name="callSid" value="..." />
        │                 </Stream></Connect>
        ├─► WS /twilio/media-stream (X-Twilio-Signature handshake verified, start-event auth)
        │     └─► G.711 μ-law 8 kHz ⇄ PCM 16 kHz / 24 kHz ⇄ Google Gemini Live API
        ├─► POST /api/twilio/status (actual call duration & outcome reconciliation)
        └─► POST /api/twilio/sms-status (actual SMS delivery callbacks)
```

## Service Boundaries

- **Safety Engine (`executeSolarTool`):** Strict allowlist (`read_dc_string_balance`, `soft_reboot`, `clear_latching_fault`). Blocks remote resets for `B-114` and any fault flagged `requiresCertifiedTech` or `recoverableByHomeowner === false`.
- **OEM Simulation Separation:** Simulated resets return `executionMode: "simulated_demo"`, `recoveryStatus: "simulated_recovery"`, and `physicallyVerified: false`. Physical resolution is only recorded when a trusted live OEM adapter verifies hardware acknowledgement.
- **Dispatch Lifecycle:** Enforced server-side transitions (`requested` → `assigned` → `accepted` → `en_route` → `arrived` → `completed`, plus terminal `rejected`, `cancelled`, and `failed`).
- **Persistence:** Atomic JSON state writes under `SOLARFIX_DATA_DIR` with explicit health/error reporting via `/api/health`. For multi-node production deployments, configure PostgreSQL migrations and managed object storage for recordings.
