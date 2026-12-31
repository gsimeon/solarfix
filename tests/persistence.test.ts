import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const PORT = 3467;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const API_KEY = 'persistence-test-service-key';

let tempDataDir = '';

function startServer(dataDir: string): ChildProcess {
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
  return spawn(tsxBin, ['server.ts', '--port', String(PORT), '--host', '127.0.0.1'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(PORT),
      SOLARFIX_DATA_DIR: dataDir,
      SOLARFIX_API_KEY: API_KEY,
      TWILIO_AUTH_TOKEN: 'persistence-test-twilio-token',
      TWILIO_VERIFY_SIGNATURE: 'true',
      GEMINI_API_KEY: '',
    },
    detached: true,
    stdio: 'ignore',
  });
}

function stopServer(proc: ChildProcess | null): Promise<void> {
  return new Promise((resolve) => {
    if (!proc?.pid) {
      resolve();
      return;
    }
    proc.once('exit', () => resolve());
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      proc.kill('SIGTERM');
    }
    setTimeout(resolve, 1500).unref();
  });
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
  throw new Error('Persistence test server did not become healthy.');
}

describe('SolarFix state persistence & restart durability', () => {
  after(() => {
    if (tempDataDir && fs.existsSync(tempDataDir)) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  it('persists tickets, inventory, and claimed admin accounts across server restart', async () => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solarfix-persist-'));
    let proc = startServer(tempDataDir);
    await waitForHealth();

    const setupRes = await fetch(`${BASE_URL}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Durable Admin',
        email: 'durable@solarfix.test',
        password: 'DurablePassword!123',
      }),
    });
    assert.equal(setupRes.status, 201);

    const ticketRes = await fetch(`${BASE_URL}/api/tickets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        siteId: 'SF-1042',
        tenantId: 'EPC-NA',
        faultCode: 'E-031',
        issueSummary: 'Persist across restart verification ticket.',
      }),
    });
    assert.equal(ticketRes.status, 200);
    const { ticket } = (await ticketRes.json()) as { ticket: { id: string } };

    const invRes = await fetch(`${BASE_URL}/api/inventory`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        sku: 'TEST-PERSIST-01',
        partName: 'Durable DC Disconnect',
        category: 'breaker',
        tenantId: 'EPC-NA',
        quantity: 7,
      }),
    });
    assert.equal(invRes.status, 201);

    await stopServer(proc);

    // Restart cleanly on the exact same SOLARFIX_DATA_DIR
    proc = startServer(tempDataDir);
    await waitForHealth();

    try {
      const authStatus = (await (await fetch(`${BASE_URL}/api/auth/status`)).json()) as {
        needsSetup: boolean;
      };
      assert.equal(authStatus.needsSetup, false, 'Admin setup claim must survive restart');

      const stateData = (await (
        await fetch(`${BASE_URL}/api/state`, {
          headers: { Authorization: `Bearer ${API_KEY}` },
        })
      ).json()) as {
        tickets: Array<{ id: string; issueSummary: string }>;
        vanInventory: Array<{ sku: string; quantity: number }>;
      };
      assert.ok(
        stateData.tickets.some((t) => t.id === ticket.id),
        'Created dispatch ticket must survive restart'
      );
      assert.ok(
        stateData.vanInventory.some((i) => i.sku === 'TEST-PERSIST-01' && i.quantity === 7),
        'Created inventory item must survive restart'
      );
    } finally {
      await stopServer(proc);
    }
  });
});
