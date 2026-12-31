import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const PORT = 3465;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const API_KEY = 'safety-test-service-key';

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
  throw new Error('Safety test server did not become healthy.');
}

describe('SolarFix safety engine, recovery truthfulness & persistence health', () => {
  before(async () => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solarfix-safety-'));
    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    serverProc = spawn(tsxBin, ['server.ts', '--port', String(PORT), '--host', '127.0.0.1'], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(PORT),
        SOLARFIX_DATA_DIR: tempDataDir,
        SOLARFIX_API_KEY: API_KEY,
        TWILIO_AUTH_TOKEN: 'safety-test-twilio-token',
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

  it('reports explicit persistence health on /api/health', async () => {
    const res = await fetch(`${BASE_URL}/api/health`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      status: string;
      persistenceHealthy: boolean;
      persistenceError: string | null;
    };
    assert.equal(data.status, 'ok');
    assert.equal(data.persistenceHealthy, true);
    assert.equal(data.persistenceError, null);
  });

  it('blocks unsafe remote resets on B-114 DC arc-fault and requires certified technician', async () => {
    for (const command of ['soft_reboot', 'clear_latching_fault']) {
      const res = await fetch(`${BASE_URL}/api/tools/run-command`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({ siteId: 'SF-2088', command }),
      });
      assert.equal(res.status, 409, `${command} must be blocked on B-114`);
      const body = (await res.json()) as {
        ok: boolean;
        blockedBySafetyPolicy: boolean;
        recoveryStatus: string;
        physicallyVerified: boolean;
      };
      assert.equal(body.ok, false);
      assert.equal(body.blockedBySafetyPolicy, true);
      assert.equal(body.recoveryStatus, 'technician_required');
      assert.equal(body.physicallyVerified, false);
    }
  });

  it('rejects disallowed commands outside the strict allowlist', async () => {
    for (const command of ['factory_reset', 'disable_arc_fault', 'firmware_flash']) {
      const res = await fetch(`${BASE_URL}/api/tools/run-command`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({ siteId: 'SF-1042', command }),
      });
      assert.equal(res.status, 400, `${command} must be rejected`);
    }
  });

  it('marks read-only checks as diagnostic_completed and simulated resets as simulated_recovery', async () => {
    const readRes = await fetch(`${BASE_URL}/api/tools/run-command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({ siteId: 'SF-1042', command: 'read_dc_string_balance' }),
    });
    assert.equal(readRes.status, 200);
    const readBody = (await readRes.json()) as {
      ok: boolean;
      recoveryStatus: string;
      executionMode: string;
      physicallyVerified: boolean;
    };
    assert.equal(readBody.ok, true);
    assert.equal(readBody.recoveryStatus, 'diagnostic_completed');
    assert.equal(readBody.executionMode, 'simulated_demo');
    assert.equal(readBody.physicallyVerified, false);

    const beforeState = (await (
      await fetch(`${BASE_URL}/api/state`, {
        headers: { Authorization: `Bearer ${API_KEY}` },
      })
    ).json()) as {
      sites: Array<{
        siteId: string;
        status: string;
        activeFaultCode: string | null;
        gridVoltageV: number;
      }>;
    };
    const beforeSite = beforeState.sites.find((s) => s.siteId === 'SF-1042');
    assert.ok(beforeSite, 'SF-1042 must exist');

    const beforeAnalytics = (await (
      await fetch(`${BASE_URL}/api/analytics`, {
        headers: { Authorization: `Bearer ${API_KEY}` },
      })
    ).json()) as { resolvedRemotely: number; simulatedRecoveries?: number; totalSavingsUsd: number };

    const simRes = await fetch(`${BASE_URL}/api/tools/run-command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({ siteId: 'SF-1042', command: 'soft_reboot' }),
    });
    assert.equal(simRes.status, 200);
    const simBody = (await simRes.json()) as {
      ok: boolean;
      recoveryStatus: string;
      executionMode: string;
      physicallyVerified: boolean;
      hardwareStatusUnchanged: boolean;
      siteHardwareStatus: string;
      siteActiveFaultCode: string | null;
    };
    assert.equal(simBody.ok, true);
    assert.equal(simBody.recoveryStatus, 'simulated_recovery');
    assert.equal(simBody.executionMode, 'simulated_demo');
    assert.equal(simBody.hardwareStatusUnchanged, true);
    assert.equal(simBody.siteHardwareStatus, beforeSite.status);
    assert.equal(simBody.siteActiveFaultCode, beforeSite.activeFaultCode);
    assert.equal(
      simBody.physicallyVerified,
      false,
      'Simulated demo commands must never claim physical verification'
    );

    const afterState = (await (
      await fetch(`${BASE_URL}/api/state`, {
        headers: { Authorization: `Bearer ${API_KEY}` },
      })
    ).json()) as {
      sites: Array<{
        siteId: string;
        status: string;
        activeFaultCode: string | null;
        gridVoltageV: number;
        lastSimulatedAction?: { command: string };
      }>;
    };
    const afterSite = afterState.sites.find((s) => s.siteId === 'SF-1042');
    assert.ok(afterSite, 'SF-1042 must still exist');
    assert.equal(
      afterSite.status,
      beforeSite.status,
      'Simulated recovery must never overwrite confirmed site status'
    );
    assert.equal(
      afterSite.activeFaultCode,
      beforeSite.activeFaultCode,
      'Simulated recovery must never clear confirmed activeFaultCode'
    );
    assert.equal(
      afterSite.gridVoltageV,
      beforeSite.gridVoltageV,
      'Simulated recovery must never overwrite confirmed gridVoltageV'
    );
    assert.equal(afterSite.lastSimulatedAction?.command, 'soft_reboot');

    const afterAnalytics = (await (
      await fetch(`${BASE_URL}/api/analytics`, {
        headers: { Authorization: `Bearer ${API_KEY}` },
      })
    ).json()) as { resolvedRemotely: number; simulatedRecoveries?: number; totalSavingsUsd: number };

    assert.equal(
      (afterAnalytics.simulatedRecoveries ?? 0),
      (beforeAnalytics.simulatedRecoveries ?? 0) + 1,
      'Simulated recovery must be tracked separately in simulatedRecoveries'
    );
    assert.equal(
      afterAnalytics.resolvedRemotely,
      beforeAnalytics.resolvedRemotely,
      'Simulated recovery must not inflate resolvedRemotely'
    );
    assert.equal(
      afterAnalytics.totalSavingsUsd,
      beforeAnalytics.totalSavingsUsd,
      'Simulated recovery must not inflate truck-roll savings'
    );
  });
});
