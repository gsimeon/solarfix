import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import WebSocket from 'ws';

const TWILIO_TOKEN = 'test-twilio-media-stream-secret-2027';

function signTwilio(url: string, params: Record<string, string>, token: string): string {
  let payload = url;
  for (const key of Object.keys(params).sort()) {
    payload += `${key}${params[key]}`;
  }
  return crypto.createHmac('sha1', token).update(payload, 'utf8').digest('base64');
}

function forgeStreamToken(
  payload: { jti: string; streamId: string; tenantId: string; callSid: string; exp: number },
  secret: string
): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body, 'utf8').digest('base64url');
  return `${body}.${sig}`;
}

async function waitForHealth(baseUrl: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Test server at ${baseUrl} did not become healthy.`);
}

function startIsolatedServer(port: number, envOverrides: Record<string, string>) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `solarfix-tw-${port}-`));
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
  const proc = spawn(tsxBin, ['server.ts', '--port', String(port), '--host', '127.0.0.1'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SOLARFIX_DATA_DIR: dataDir,
      SOLARFIX_ADMIN_EMAIL: '',
      SOLARFIX_ADMIN_PASSCODE: '',
      SOLARFIX_SESSION_SECRET: '',
      SOLARFIX_API_KEY: '',
      TWILIO_ALLOWED_HOSTS: `127.0.0.1:${port}`,
      GEMINI_API_KEY: '',
      ...envOverrides,
    },
    detached: true,
    stdio: 'ignore',
  });
  return {
    proc,
    stop: () => {
      if (proc.pid) {
        try {
          process.kill(-proc.pid, 'SIGTERM');
        } catch {
          proc.kill('SIGTERM');
        }
      }
      if (fs.existsSync(dataDir)) {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    },
  };
}

function connectWsExpectHttpStatus(
  url: string,
  headers?: Record<string, string>
): Promise<number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.on('open', () => {
      resolve(101);
      ws.close();
    });
    ws.on('error', () => {
      // Handled via unexpected-response or close
    });
  });
}

function sendStartAndAwaitClose(
  url: string,
  headers: Record<string, string>,
  startPayload: {
    streamSid?: string;
    callSid?: string;
    customParameters?: Record<string, string>;
  }
): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.on('open', () => {
      ws.send(JSON.stringify({ event: 'connected', protocol: 'Call', version: '1.0.0' }));
      ws.send(JSON.stringify({ event: 'start', start: startPayload }));
    });
    ws.on('close', (code, reasonBuf) => {
      resolve({ code, reason: reasonBuf.toString('utf8') });
    });
    ws.on('error', reject);
  });
}

describe('SolarFix Sprint 1 — Twilio Media Streams fail-closed & lifecycle', () => {
  const PORT_FAIL_CLOSED = 3461;
  const BASE_FAIL_CLOSED = `http://127.0.0.1:${PORT_FAIL_CLOSED}`;
  const WS_FAIL_CLOSED = `ws://127.0.0.1:${PORT_FAIL_CLOSED}`;

  let failClosedServer: { proc: ChildProcess; stop: () => void };

  before(async () => {
    failClosedServer = startIsolatedServer(PORT_FAIL_CLOSED, {
      TWILIO_AUTH_TOKEN: '',
      TWILIO_VERIFY_SIGNATURE: '',
    });
    await waitForHealth(BASE_FAIL_CLOSED);
  });

  after(() => {
    failClosedServer.stop();
  });

  it('fails closed in production when TWILIO_AUTH_TOKEN is missing', async () => {
    const voiceRes = await fetch(`${BASE_FAIL_CLOSED}/api/twilio/voice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: '+14155550192', CallSid: 'CA_NO_TOKEN' }),
    });
    assert.equal(voiceRes.status, 403);

    const wsStatus = await connectWsExpectHttpStatus(`${WS_FAIL_CLOSED}/twilio/media-stream`);
    assert.equal(wsStatus, 403);
  });
});

describe('SolarFix Sprint 1 — Twilio <Parameter>, handshake HMAC & CallSid binding', () => {
  const PORT = 3462;
  const BASE = `http://127.0.0.1:${PORT}`;
  const WS_URL = `ws://127.0.0.1:${PORT}/twilio/media-stream`;
  const VOICE_URL = `${BASE}/api/twilio/voice`;
  const API_KEY = 'twilio-stream-test-api-key';

  let serverHandle: { proc: ChildProcess; stop: () => void };

  before(async () => {
    serverHandle = startIsolatedServer(PORT, {
      TWILIO_AUTH_TOKEN: TWILIO_TOKEN,
      TWILIO_VERIFY_SIGNATURE: 'true',
      SOLARFIX_API_KEY: API_KEY,
    });
    await waitForHealth(BASE);
  });

  after(() => {
    serverHandle.stop();
  });

  async function requestVoiceTwiml(callSid: string, outboundSiteId?: string) {
    const reqUrl = outboundSiteId
      ? `${VOICE_URL}?tenantId=EPC-NA&outboundSiteId=${encodeURIComponent(outboundSiteId)}`
      : VOICE_URL;
    const params = { To: '+14155550192', CallSid: callSid };
    const sig = signTwilio(reqUrl, params, TWILIO_TOKEN);
    const res = await fetch(reqUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': sig,
      },
      body: new URLSearchParams(params),
    });
    assert.equal(res.status, 200);
    return res.text();
  }

  it('emits clean TwiML <Stream url="..."> with nested <Parameter> tags and no query string', async () => {
    const twiml = await requestVoiceTwiml('CA_TWIML_PARAMS_1', 'SF-1042');
    const streamMatch = /<Stream url="([^"]+)">/.exec(twiml);
    assert.ok(streamMatch, 'TwiML must contain <Stream url="...">');
    assert.equal(streamMatch[1], WS_URL);
    assert.ok(!streamMatch[1].includes('?'), 'Stream URL must not embed query parameters');
    assert.ok(twiml.includes('<Parameter name="tenantId" value="EPC-NA" />'));
    assert.ok(twiml.includes('<Parameter name="streamToken" value="'));
    assert.ok(twiml.includes('<Parameter name="callSid" value="CA_TWIML_PARAMS_1" />'));
    assert.ok(twiml.includes('<Parameter name="siteId" value="SF-1042" />'));
  });

  it('rejects WebSocket handshake with missing or invalid X-Twilio-Signature', async () => {
    assert.equal(await connectWsExpectHttpStatus(WS_URL), 403);
    assert.equal(
      await connectWsExpectHttpStatus(WS_URL, { 'X-Twilio-Signature': 'bad-signature' }),
      403
    );
    const validSig = signTwilio(WS_URL, {}, TWILIO_TOKEN);
    assert.equal(
      await connectWsExpectHttpStatus(WS_URL, { 'X-Twilio-Signature': validSig }),
      101
    );
  });

  it('rejects missing, tampered, expired, mismatched tenant, mismatched CallSid, and replayed tokens', async () => {
    const twiml = await requestVoiceTwiml('CA_BIND_001');
    const streamToken = /<Parameter name="streamToken" value="([^"]+)"/.exec(twiml)?.[1] ?? '';
    assert.ok(streamToken);
    const wsHeaders = { 'X-Twilio-Signature': signTwilio(WS_URL, {}, TWILIO_TOKEN) };

    // Missing token
    const missingRes = await sendStartAndAwaitClose(WS_URL, wsHeaders, {
      streamSid: 'MZ_MISSING',
      callSid: 'CA_BIND_001',
      customParameters: { tenantId: 'EPC-NA' },
    });
    assert.equal(missingRes.code, 1008);

    // Tampered token
    const tamperedRes = await sendStartAndAwaitClose(WS_URL, wsHeaders, {
      streamSid: 'MZ_TAMPER',
      callSid: 'CA_BIND_001',
      customParameters: { tenantId: 'EPC-NA', streamToken: `${streamToken}x` },
    });
    assert.equal(tamperedRes.code, 1008);

    // Expired token signed with server secret
    const expiredToken = forgeStreamToken(
      {
        jti: crypto.randomUUID(),
        streamId: 'STR-EXPIRED',
        tenantId: 'EPC-NA',
        callSid: 'CA_BIND_001',
        exp: Date.now() - 5_000,
      },
      TWILIO_TOKEN
    );
    const expiredRes = await sendStartAndAwaitClose(WS_URL, wsHeaders, {
      streamSid: 'MZ_EXPIRED',
      callSid: 'CA_BIND_001',
      customParameters: { tenantId: 'EPC-NA', streamToken: expiredToken },
    });
    assert.equal(expiredRes.code, 1008);

    // Tenant mismatch must fail without consuming the real token
    const wrongTenantRes = await sendStartAndAwaitClose(WS_URL, wsHeaders, {
      streamSid: 'MZ_TENANT',
      callSid: 'CA_BIND_001',
      customParameters: { tenantId: 'EPC-EU', streamToken },
    });
    assert.equal(wrongTenantRes.code, 1008);

    // Missing CallSid must fail without consuming the real token
    const missingCallSidRes = await sendStartAndAwaitClose(WS_URL, wsHeaders, {
      streamSid: 'MZ_NO_SID',
      customParameters: { tenantId: 'EPC-NA', streamToken },
    });
    assert.equal(missingCallSidRes.code, 1008);

    // Wrong CallSid must fail without consuming the real token
    const wrongCallSidRes = await sendStartAndAwaitClose(WS_URL, wsHeaders, {
      streamSid: 'MZ_BAD_SID',
      callSid: 'CA_IMPOSTER',
      customParameters: { tenantId: 'EPC-NA', streamToken },
    });
    assert.equal(wrongCallSidRes.code, 1008);

    // Valid token + matching tenant + matching CallSid passes auth (closes 1011 since GEMINI_API_KEY is unset)
    const okRes = await sendStartAndAwaitClose(WS_URL, wsHeaders, {
      streamSid: 'MZ_VALID',
      callSid: 'CA_BIND_001',
      customParameters: { tenantId: 'EPC-NA', streamToken },
    });
    assert.equal(okRes.code, 1011);

    // Replaying the exact same token must be rejected with 1008
    const replayRes = await sendStartAndAwaitClose(WS_URL, wsHeaders, {
      streamSid: 'MZ_REPLAY',
      callSid: 'CA_BIND_001',
      customParameters: { tenantId: 'EPC-NA', streamToken },
    });
    assert.equal(replayRes.code, 1008);

    // Verify failed call is recorded as technical_failure, never resolved_remotely
    const stateRes = await fetch(`${BASE}/api/state`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    assert.equal(stateRes.status, 200);
    const stateData = (await stateRes.json()) as {
      callSessions: Array<{ id: string; outcome: string; twilioCallSid?: string }>;
    };
    const recorded = stateData.callSessions.find((c) => c.twilioCallSid === 'CA_BIND_001');
    assert.ok(recorded, 'Authenticated stream call should be recorded');
    assert.equal(recorded.outcome, 'technical_failure');
    assert.notEqual(recorded.outcome, 'resolved_remotely');
  });
});
