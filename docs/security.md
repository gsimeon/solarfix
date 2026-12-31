# SolarFix Voice — Security Model

## Authentication & Sessions

- All operational REST routes (`/api/*` excluding health, auth login/setup, and HMAC-verified Twilio webhooks) require a server-verified `Authorization: Bearer` session token or `SOLARFIX_API_KEY`.
- Browser session tokens remain strictly in JavaScript memory (`src/lib/apiAuth.ts`) and are never written to `localStorage` or `sessionStorage`.
- Passwords are hashed with per-user random salts via `scrypt` and compared with `crypto.timingSafeEqual`.
- WebSocket upgrades for `/ws/state`, `/live`, and `/live-translate` require a valid session token.

## Role-Based Access & Tenant Isolation

- Roles: `platform_admin`, `epc_admin`, `dispatcher`, `field_tech`, and `viewer`.
- Server determines `tenantScope` from the authenticated user session (`platform_admin` maps to `EPC-ALL`; all other roles are pinned to their assigned tenant).
- Every operational collection (`sites`, `tickets`, `callSessions`, `handoffs`, `toolLogs`, `oemConnectors`, `vanInventory`, `whatsappMessages`, `switchboardQueue`, `stormSurge`, `predictiveRisks`, `auditEvents`) is filtered server-side.
- Global safety compliance (`PATCH /api/compliance`), storm surge controls (`POST /api/storm-surge/*`), and demo resets (`POST /api/reset-demo`) are restricted to `platform_admin`.

## Twilio Webhook & Media Streams Protection

- In production (`NODE_ENV=production`), webhook and WebSocket signature verification **fail closed** (`403`) if `TWILIO_AUTH_TOKEN` is missing or `X-Twilio-Signature` is invalid.
- TwiML passes `tenantId`, `streamToken`, `callSid`, and optional `siteId` via nested `<Parameter>` elements on a clean `<Stream url="...">` without query strings.
- Stream tokens are HMAC-SHA256 signed with a 2-minute TTL, bound to tenant and `CallSid`, and single-use (`jti` consumed only after tenant and `CallSid` checks succeed).
- Connections that fail to authenticate a `start` frame within 10 seconds are closed with `1008`.
