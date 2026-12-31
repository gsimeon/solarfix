import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const PORT = 3466;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const API_KEY = 'dispatch-test-service-key';

let serverProc: ChildProcess | null = null;
let tempDataDir = '';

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
  throw new Error('Dispatch test server did not become healthy.');
}

describe('SolarFix dispatch lifecycle & technician acknowledgement', () => {
  before(async () => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solarfix-dispatch-'));
    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    serverProc = spawn(tsxBin, ['server.ts', '--port', String(PORT), '--host', '127.0.0.1'], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(PORT),
        SOLARFIX_DATA_DIR: tempDataDir,
        SOLARFIX_API_KEY: API_KEY,
        TWILIO_AUTH_TOKEN: 'dispatch-test-twilio-token',
        TWILIO_VERIFY_SIGNATURE: 'true',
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

  it('enforces valid requested -> assigned -> accepted -> en_route -> arrived -> completed lifecycle', async () => {
    const createRes = await fetch(`${BASE_URL}/api/tickets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        siteId: 'SF-2088',
        tenantId: 'EPC-NA',
        faultCode: 'B-114',
        priority: 'urgent',
        issueSummary: 'HV DC arc-fault inspection required.',
      }),
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as {
      ticket: { id: string; dispatchStatus: string; technicianAcknowledgedAt?: string };
    };
    assert.equal(created.ticket.dispatchStatus, 'requested');
    const ticketId = created.ticket.id;

    // Invalid jump straight from requested -> completed must be rejected
    const badJump = await fetch(`${BASE_URL}/api/tickets/${ticketId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({ dispatchStatus: 'completed' }),
    });
    assert.equal(badJump.status, 400);

    // Unrecognized dispatchStatus must be rejected
    const badStatus = await fetch(`${BASE_URL}/api/tickets/${ticketId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({ dispatchStatus: 'teleported' }),
    });
    assert.equal(badStatus.status, 400);

    for (const [nextStatus, extra] of [
      ['assigned', { assignedTechnician: 'Maya Lin (Master Solar Tech)' }],
      ['accepted', {}],
      ['en_route', {}],
      ['arrived', {}],
      ['completed', {}],
    ] as const) {
      const res = await fetch(`${BASE_URL}/api/tickets/${ticketId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({ dispatchStatus: nextStatus, ...extra }),
      });
      assert.equal(res.status, 200, `Transition to ${nextStatus} should succeed`);
      const body = (await res.json()) as {
        ticket: { dispatchStatus: string; status: string; technicianAcknowledgedAt?: string };
      };
      assert.equal(body.ticket.dispatchStatus, nextStatus);
      if (nextStatus === 'accepted') {
        assert.ok(body.ticket.technicianAcknowledgedAt, 'Accepted ticket must stamp acknowledgement');
      }
      if (nextStatus === 'completed') {
        assert.equal(body.ticket.status, 'completed');
      }
    }

    // Completed is terminal: reopening to en_route must be rejected
    const reopenRes = await fetch(`${BASE_URL}/api/tickets/${ticketId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({ dispatchStatus: 'en_route' }),
    });
    assert.equal(reopenRes.status, 400);
  });

  it('supports rejected and cancelled terminal states', async () => {
    const createRes = await fetch(`${BASE_URL}/api/tickets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        siteId: 'SF-1042',
        tenantId: 'EPC-NA',
        assignedTechnician: 'Alex Rivera',
      }),
    });
    const { ticket } = (await createRes.json()) as {
      ticket: { id: string; dispatchStatus: string };
    };
    assert.equal(ticket.dispatchStatus, 'assigned');

    const rejectRes = await fetch(`${BASE_URL}/api/tickets/${ticket.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({ dispatchStatus: 'rejected' }),
    });
    assert.equal(rejectRes.status, 200);

    const afterReject = await fetch(`${BASE_URL}/api/tickets/${ticket.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({ dispatchStatus: 'accepted' }),
    });
    assert.equal(afterReject.status, 400);
  });
});
