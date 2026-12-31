import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import WebSocket from 'ws';

const TEST_PORT = 3456;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_BASE = `ws://127.0.0.1:${TEST_PORT}`;
const TWILIO_TOKEN = 'test-twilio-auth-token-sprint1';

let serverProc: ChildProcess | null = null;
let tempDataDir = '';

function signTwilioWebhook(url: string, params: Record<string, string>, token: string): string {
  const keys = Object.keys(params).sort();
  let payload = url;
  for (const key of keys) {
    payload += `${key}${params[key]}`;
  }
  return crypto.createHmac('sha1', token).update(payload, 'utf8').digest('base64');
}

async function waitForHealth(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Test server did not become healthy in time.');
}

async function connectWsExpectStatus(url: string): Promise<{ status: number; closeCode?: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.on('unexpected-response', (_req, res) => {
      resolve({ status: res.statusCode ?? 0 });
    });
    ws.on('open', () => {
      resolve({ status: 101 });
      ws.close();
    });
    ws.on('error', () => {
      // Handled by unexpected-response / close
    });
  });
}

describe('SolarFix Sprint 1 security & access control', () => {
  let adminToken = '';
  let euAdminToken = '';
  let viewerToken = '';

  before(async () => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solarfix-sec-'));
    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    serverProc = spawn(tsxBin, ['server.ts', '--port', String(TEST_PORT), '--host', '127.0.0.1'], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(TEST_PORT),
        SOLARFIX_DATA_DIR: tempDataDir,
        SOLARFIX_ADMIN_EMAIL: '',
        SOLARFIX_ADMIN_PASSCODE: '',
        SOLARFIX_API_KEY: '',
        TWILIO_AUTH_TOKEN: TWILIO_TOKEN,
        TWILIO_VERIFY_SIGNATURE: 'true',
        TWILIO_ALLOWED_HOSTS: `127.0.0.1:${TEST_PORT}`,
        GEMINI_API_KEY: '',
      },
      detached: true,
      stdio: 'ignore',
    });
    await waitForHealth();
  });

  after(() => {
    if (serverProc?.pid) {
      try {
        process.kill(-serverProc.pid, 'SIGTERM');
      } catch {
        serverProc.kill('SIGTERM');
      }
    }
    if (tempDataDir && fs.existsSync(tempDataDir)) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  it('rejects unauthenticated REST and WebSocket access with 401', async () => {
    for (const [method, route] of [
      ['GET', '/api/state'],
      ['GET', '/api/analytics'],
      ['POST', '/api/reset-demo'],
      ['POST', '/api/outbound/trigger'],
      ['GET', '/api/audit-events'],
      ['POST', '/api/auth/ws-ticket'],
    ]) {
      const res = await fetch(`${BASE_URL}${route}`, { method });
      assert.equal(res.status, 401, `${method} ${route} should require authentication`);
    }

    for (const wsPath of ['/ws/state', '/live', '/live-translate']) {
      const result = await connectWsExpectStatus(`${WS_BASE}${wsPath}`);
      assert.equal(result.status, 401, `${wsPath} should reject unauthenticated upgrade`);
    }
    const twilioWsRes = await connectWsExpectStatus(`${WS_BASE}/twilio/media-stream`);
    assert.equal(twilioWsRes.status, 403, '/twilio/media-stream should reject unsigned upgrade');
  });

  it('claims one-time first-run admin setup and locks itself afterward', async () => {
    const statusRes = await fetch(`${BASE_URL}/api/auth/status`);
    const status = (await statusRes.json()) as { needsSetup: boolean };
    assert.equal(status.needsSetup, true);

    const setupRes = await fetch(`${BASE_URL}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Sprint Admin',
        email: 'admin@solarfix.test',
        password: 'StrongPassword!123',
      }),
    });
    assert.equal(setupRes.status, 201);
    const setupData = (await setupRes.json()) as { token: string; user: { role: string } };
    assert.ok(setupData.token);
    assert.equal(setupData.user.role, 'platform_admin');
    adminToken = setupData.token;

    const secondSetup = await fetch(`${BASE_URL}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'attacker@solarfix.test',
        password: 'AnotherPassword!123',
      }),
    });
    assert.equal(secondSetup.status, 409);
  });

  it('verifies login passwords and revokes sessions on logout', async () => {
    const badLogin = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@solarfix.test', password: 'WrongPassword!' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@solarfix.test', password: 'StrongPassword!123' }),
    });
    assert.equal(goodLogin.status, 200);
    const { token: tempToken } = (await goodLogin.json()) as { token: string };

    const logoutRes = await fetch(`${BASE_URL}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tempToken}` },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${tempToken}` },
    });
    assert.equal(afterLogout.status, 401);
  });

  it('enforces RBAC and strict multi-tenant isolation across REST and /ws/state', async () => {
    const createEuAdmin = await fetch(`${BASE_URL}/api/admin/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: 'EU Admin',
        email: 'eu-admin@solarfix.test',
        password: 'EuPassword!123',
        role: 'epc_admin',
        tenantId: 'EPC-EU',
      }),
    });
    assert.equal(createEuAdmin.status, 201);

    const createViewer = await fetch(`${BASE_URL}/api/admin/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: 'NA Viewer',
        email: 'viewer@solarfix.test',
        password: 'ViewerPassword!123',
        role: 'viewer',
        tenantId: 'EPC-NA',
      }),
    });
    assert.equal(createViewer.status, 201);

    euAdminToken = (
      (await (
        await fetch(`${BASE_URL}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'eu-admin@solarfix.test', password: 'EuPassword!123' }),
        })
      ).json()) as { token: string }
    ).token;

    viewerToken = (
      (await (
        await fetch(`${BASE_URL}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'viewer@solarfix.test', password: 'ViewerPassword!123' }),
        })
      ).json()) as { token: string }
    ).token;

    // Generate NA-scoped tool log and confirm it never leaks to EU admin
    const naCmd = await fetch(`${BASE_URL}/api/tools/run-command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ siteId: 'SF-1042', command: 'read_dc_string_balance' }),
    });
    assert.equal(naCmd.status, 200);

    // EU admin only sees EPC-EU records across EVERY collection in /api/state
    const euState = (await (
      await fetch(`${BASE_URL}/api/state`, {
        headers: { Authorization: `Bearer ${euAdminToken}` },
      })
    ).json()) as {
      sites: Array<{ siteId: string; tenantId: string; oemConnectorId: string }>;
      tickets: Array<{ tenantId: string }>;
      callSessions: Array<{ tenantId: string }>;
      handoffs: Array<{ siteId: string }>;
      whatsappMessages: Array<{ siteId: string }>;
      stormSurge: { active: boolean; region?: string };
      predictiveRisks: Array<{ site: { tenantId: string } }>;
      toolLogs: Array<{ tenantId?: string }>;
      oemConnectors: Array<{ id: string }>;
      vanInventory: Array<{ tenantId?: string; id: string }>;
      switchboardQueue: Array<{ tenantId: string }>;
      users?: unknown;
    };
    assert.equal(euState.users, undefined, 'Password hashes/users must never leak in /api/state');
    assert.ok(euState.sites.length > 0);
    assert.ok(euState.sites.every((s) => s.tenantId === 'EPC-EU'));
    const euSiteIds = new Set(euState.sites.map((s) => s.siteId));
    assert.ok(euState.tickets.every((t) => t.tenantId === 'EPC-EU'));
    assert.ok(euState.callSessions.every((c) => c.tenantId === 'EPC-EU'));
    assert.ok(euState.switchboardQueue.every((q) => q.tenantId === 'EPC-EU'));
    assert.ok(
      euState.handoffs.every((h) => euSiteIds.has(h.siteId)),
      'Handoffs from other tenants must never leak'
    );
    assert.ok(
      euState.whatsappMessages.every((m) => euSiteIds.has(m.siteId)),
      'WhatsApp messages from other tenants must never leak'
    );
    assert.ok(
      euState.predictiveRisks.every((r) => r.site.tenantId === 'EPC-EU'),
      'Predictive risks from other tenants must never leak'
    );
    assert.ok(
      !euState.stormSurge.active || euState.stormSurge.region === 'ALL' || euState.stormSurge.region === 'EU',
      'Active storm surge from other regions must never leak'
    );
    assert.ok(
      euState.toolLogs.every((l) => l.tenantId === 'EPC-EU'),
      'Tool logs from other tenants must never leak'
    );
    const euConnectorIds = new Set(euState.sites.map((s) => s.oemConnectorId));
    assert.ok(
      euState.oemConnectors.every((c) => euConnectorIds.has(c.id)),
      'OEM connectors not linked to tenant sites must never leak'
    );
    assert.ok(euState.vanInventory.length > 0);
    assert.ok(
      euState.vanInventory.every((i) => i.tenantId === 'EPC-EU'),
      'Van inventory items from other tenants must never leak'
    );

    // EU admin audit trail must never leak EPC-NA events
    const euAuditData = (await (
      await fetch(`${BASE_URL}/api/audit-events`, {
        headers: { Authorization: `Bearer ${euAdminToken}` },
      })
    ).json()) as { events: Array<{ tenantId: string }> };
    assert.ok(
      euAuditData.events.every((e) => e.tenantId === 'EPC-EU'),
      'Audit events from other tenants must never leak'
    );

    // Cross-tenant requests rejected with 403
    const crossOutbound = await fetch(`${BASE_URL}/api/outbound/trigger`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${euAdminToken}`,
      },
      body: JSON.stringify({ siteId: 'SF-1042' }),
    });
    assert.equal(crossOutbound.status, 403);

    const crossWarranty = await fetch(`${BASE_URL}/api/warranty-packet/SF-1042`, {
      headers: { Authorization: `Bearer ${euAdminToken}` },
    });
    assert.equal(crossWarranty.status, 403);

    const crossAnalytics = await fetch(`${BASE_URL}/api/analytics?tenantId=EPC-NA`, {
      headers: { Authorization: `Bearer ${euAdminToken}` },
    });
    assert.equal(crossAnalytics.status, 403);

    const crossInventoryPatch = await fetch(`${BASE_URL}/api/inventory/INV-101`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${euAdminToken}`,
      },
      body: JSON.stringify({ delta: -1 }),
    });
    assert.equal(crossInventoryPatch.status, 403);

    const crossOemSync = await fetch(`${BASE_URL}/api/oem/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${euAdminToken}`,
      },
      body: JSON.stringify({ connectorId: 'oem-solaredge' }),
    });
    assert.equal(crossOemSync.status, 403);

    const crossCommand = await fetch(`${BASE_URL}/api/tools/run-command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${euAdminToken}`,
      },
      body: JSON.stringify({ siteId: 'SF-1042', command: 'read_dc_string_balance' }),
    });
    assert.equal(crossCommand.status, 403);

    const euCompliancePatch = await fetch(`${BASE_URL}/api/compliance`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${euAdminToken}`,
      },
      body: JSON.stringify({ enforceNecIecSafetyGate: false }),
    });
    assert.equal(euCompliancePatch.status, 403, 'Tenant admins must not disable global safety gate');

    const euStormTrigger = await fetch(`${BASE_URL}/api/storm-surge/trigger`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${euAdminToken}`,
      },
      body: JSON.stringify({ preset: 'na' }),
    });
    assert.equal(euStormTrigger.status, 403);

    // Role escalations and forbidden mutations blocked
    const euReset = await fetch(`${BASE_URL}/api/reset-demo`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${euAdminToken}` },
    });
    assert.equal(euReset.status, 403);

    const escalateRole = await fetch(`${BASE_URL}/api/admin/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${euAdminToken}`,
      },
      body: JSON.stringify({
        name: 'Rogue Admin',
        email: 'rogue@solarfix.test',
        password: 'RoguePassword!123',
        role: 'platform_admin',
      }),
    });
    assert.equal(escalateRole.status, 403);

    const viewerTicket = await fetch(`${BASE_URL}/api/tickets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${viewerToken}`,
      },
      body: JSON.stringify({ siteId: 'SF-1042' }),
    });
    assert.equal(viewerTicket.status, 403);

    // Cross-tenant ticket POST and PATCH rejected with 403
    const euCrossTicketCreate = await fetch(`${BASE_URL}/api/tickets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${euAdminToken}`,
      },
      body: JSON.stringify({ siteId: 'SF-1042', issueSummary: 'Cross-tenant attempt' }),
    });
    assert.equal(euCrossTicketCreate.status, 403, 'Cross-tenant POST /api/tickets must be rejected');

    const naTicketCreateRes = await fetch(`${BASE_URL}/api/tickets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ siteId: 'SF-1042', issueSummary: 'Admin NA ticket' }),
    });
    assert.equal(naTicketCreateRes.status, 200);
    const { ticket: naTicket } = (await naTicketCreateRes.json()) as { ticket: { id: string } };

    const euCrossTicketPatch = await fetch(`${BASE_URL}/api/tickets/${naTicket.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${euAdminToken}`,
      },
      body: JSON.stringify({ dispatchStatus: 'assigned', assignedTechnician: 'EU Tech' }),
    });
    assert.equal(euCrossTicketPatch.status, 403, 'Cross-tenant PATCH /api/tickets/:id must be rejected');

    // Long-lived session token in WS query string must now be rejected
    const rawQueryWs = await connectWsExpectStatus(
      `${WS_BASE}/ws/state?sessionToken=${encodeURIComponent(euAdminToken)}`
    );
    assert.equal(rawQueryWs.status, 401, 'WS upgrade must reject long-lived sessionToken query param');

    // Authenticated /ws/state uses a short-lived, single-use WS ticket
    const ticketRes = await fetch(`${BASE_URL}/api/auth/ws-ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${euAdminToken}` },
    });
    assert.equal(ticketRes.status, 200);
    const { ticket: wsTicket } = (await ticketRes.json()) as { ticket: string };
    assert.ok(wsTicket);

    const wsSites = await new Promise<Array<{ tenantId: string }>>((resolve, reject) => {
      const ws = new WebSocket(`${WS_BASE}/ws/state?wsTicket=${encodeURIComponent(wsTicket)}`);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { state: { sites: Array<{ tenantId: string }> } };
        ws.close();
        resolve(msg.state.sites);
      });
      ws.on('error', reject);
    });
    assert.ok(wsSites.length > 0);
    assert.ok(wsSites.every((s) => s.tenantId === 'EPC-EU'));

    // Replaying the consumed single-use ticket must be rejected with 401
    const replayWs = await connectWsExpectStatus(
      `${WS_BASE}/ws/state?wsTicket=${encodeURIComponent(wsTicket)}`
    );
    assert.equal(replayWs.status, 401, 'Replayed single-use WS ticket must be rejected');
  });

  it('validates Twilio webhook signatures, rejects unknown DIDs, and blocks stream token replay', async () => {
    const voiceUrl = `${BASE_URL}/api/twilio/voice`;
    const unsignedRes = await fetch(voiceUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: '+14155550192', CallSid: 'CA_TEST_1' }),
    });
    assert.equal(unsignedRes.status, 403);

    const unknownParams = { To: '+19995550000', CallSid: 'CA_UNKNOWN' };
    const unknownSig = signTwilioWebhook(voiceUrl, unknownParams, TWILIO_TOKEN);
    const unknownDidRes = await fetch(voiceUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': unknownSig,
      },
      body: new URLSearchParams(unknownParams),
    });
    assert.equal(unknownDidRes.status, 200);
    const unknownXml = await unknownDidRes.text();
    assert.ok(unknownXml.includes('<Hangup/>'));

    // Known tenant DID receives clean <Stream url="..."> with nested <Parameter> elements
    const validParams = { To: '+14155550192', CallSid: 'CA_REPLAY_TEST' };
    const validSig = signTwilioWebhook(voiceUrl, validParams, TWILIO_TOKEN);
    const validRes = await fetch(voiceUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': validSig,
      },
      body: new URLSearchParams(validParams),
    });
    assert.equal(validRes.status, 200);
    const twiml = await validRes.text();
    const urlMatch = /<Stream url="([^"]+)">/.exec(twiml);
    assert.ok(urlMatch, 'TwiML must contain <Stream url="...">');
    assert.ok(!urlMatch[1].includes('?'), 'Stream URL must not include custom query parameters');

    const streamTokenMatch = /<Parameter name="streamToken" value="([^"]+)"/.exec(twiml);
    const tenantMatch = /<Parameter name="tenantId" value="([^"]+)"/.exec(twiml);
    assert.ok(streamTokenMatch && tenantMatch, 'TwiML must include streamToken and tenantId parameters');
    const streamToken = streamTokenMatch[1];
    const tenantId = tenantMatch[1];
    const streamUrl = urlMatch[1];
    const wsSig = signTwilioWebhook(streamUrl, {}, TWILIO_TOKEN);

    const sendStartAndGetCloseCode = (customParameters: Record<string, string>, callSid: string) =>
      new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(streamUrl, {
          headers: { 'X-Twilio-Signature': wsSig },
        });
        ws.on('open', () => {
          ws.send(JSON.stringify({ event: 'connected' }));
          ws.send(
            JSON.stringify({
              event: 'start',
              start: { streamSid: 'MZ_SEC_TEST', callSid, customParameters },
            })
          );
        });
        ws.on('close', (code) => resolve(code));
        ws.on('error', reject);
      });

    // Tenant mismatch must be rejected without burning the legitimate token
    const mismatchCode = await sendStartAndGetCloseCode(
      { tenantId: 'EPC-EU', streamToken },
      'CA_REPLAY_TEST'
    );
    assert.equal(mismatchCode, 1008);

    // Legitimate start succeeds auth (then closes 1011 because GEMINI_API_KEY is unset in test)
    const firstCode = await sendStartAndGetCloseCode(
      { tenantId, streamToken },
      'CA_REPLAY_TEST'
    );
    assert.equal(firstCode, 1011);

    // Replaying the same token must now be rejected with 1008
    const replayCode = await sendStartAndGetCloseCode(
      { tenantId, streamToken },
      'CA_REPLAY_TEST'
    );
    assert.equal(replayCode, 1008, 'Replayed Twilio stream token must be rejected');
  });
});
