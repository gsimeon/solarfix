import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { WebSocketServer, WebSocket } from 'ws';
import {
  FunctionDeclaration,
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  Type,
} from '@google/genai';
import {
  AnalyticsSnapshot,
  CallQaAudit,
  CallSafetyCheck,
  CallSessionRecord,
  CallTranscriptEntry,
  CallWaveformMarker,
  ComplianceSettings,
  DispatchTicket,
  EPC_TENANTS,
  FAULT_CATALOG,
  HandoffBrief,
  HomeownerSmsRecap,
  INITIAL_CALL_SESSIONS,
  INITIAL_COMPLIANCE_SETTINGS,
  INITIAL_DISPATCH_TICKETS,
  INITIAL_HANDOFF_BRIEFS,
  INITIAL_OEM_CONNECTORS,
  INITIAL_SOLAR_SITES,
  INITIAL_WHATSAPP_MESSAGES,
  LanguageCode,
  OemConnector,
  PredictiveRiskSite,
  SolarSite,
  StormOutageState,
  StormPrioritySite,
  SwitchboardCaller,
  ToolExecutionLog,
  WhatsAppMessage,
} from './src/shared/solarData.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

const PORT = Number(readCliArg('--port') || process.env.PORT || 3000);
const HOST = readCliArg('--host') || process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'solarfix_state.json');
const RECORDINGS_DIR = path.join(DATA_DIR, 'recordings');

// Shared server-side Gemini clients
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

interface PersistedState {
  sites: SolarSite[];
  tickets: DispatchTicket[];
  toolLogs: ToolExecutionLog[];
  callSessions: CallSessionRecord[];
  handoffs: HandoffBrief[];
  oemConnectors: OemConnector[];
  whatsappMessages: WhatsAppMessage[];
  compliance: ComplianceSettings;
  stormSurge: StormOutageState;
  switchboardQueue: SwitchboardCaller[];
}

const DEFAULT_STORM_SURGE: StormOutageState = {
  active: false,
  stormName: '',
  region: 'ALL',
  triggeredAt: '',
  affectedCount: 0,
};

function defaultState(): PersistedState {
  return {
    sites: structuredClone(INITIAL_SOLAR_SITES),
    tickets: structuredClone(INITIAL_DISPATCH_TICKETS),
    toolLogs: [],
    callSessions: structuredClone(INITIAL_CALL_SESSIONS),
    handoffs: structuredClone(INITIAL_HANDOFF_BRIEFS),
    oemConnectors: structuredClone(INITIAL_OEM_CONNECTORS),
    whatsappMessages: structuredClone(INITIAL_WHATSAPP_MESSAGES),
    compliance: structuredClone(INITIAL_COMPLIANCE_SETTINGS),
    stormSurge: { ...DEFAULT_STORM_SURGE },
    switchboardQueue: [],
  };
}

function loadStateFromDisk(): PersistedState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as Partial<PersistedState>;
      const base = defaultState();
      return {
        sites: parsed.sites ?? base.sites,
        tickets: parsed.tickets ?? base.tickets,
        toolLogs: parsed.toolLogs ?? base.toolLogs,
        callSessions: parsed.callSessions ?? base.callSessions,
        handoffs: parsed.handoffs ?? base.handoffs,
        oemConnectors: parsed.oemConnectors ?? base.oemConnectors,
        whatsappMessages: parsed.whatsappMessages ?? base.whatsappMessages,
        compliance: parsed.compliance ?? base.compliance,
        stormSurge: parsed.stormSurge ?? base.stormSurge,
        switchboardQueue: parsed.switchboardQueue ?? base.switchboardQueue,
      };
    }
  } catch {
    // Fallback to clean defaults
  }
  return defaultState();
}

let state: PersistedState = loadStateFromDisk();

function persistState() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch {
    // Non-fatal in read-only sandboxes
  }
}

const stateSubscribers = new Set<WebSocket>();

function computeAnalytics(tenantId?: string): AnalyticsSnapshot {
  const scopedCalls =
    tenantId && tenantId !== 'EPC-ALL'
      ? state.callSessions.filter((c) => c.tenantId === tenantId)
      : state.callSessions;
  const scopedTickets =
    tenantId && tenantId !== 'EPC-ALL'
      ? state.tickets.filter((t) => t.tenantId === tenantId)
      : state.tickets;

  // Baseline historical 6-day operations + live Today rollup so charts stay rich and react immediately
  const liveResolved =
    scopedCalls.filter((c) => c.outcome === 'resolved_remotely').length +
    scopedTickets.filter((t) => t.status === 'resolved_by_voice').length;
  const liveDispatched = scopedTickets.filter((t) => t.status === 'scheduled').length;
  const liveEscalated =
    scopedCalls.filter((c) => c.outcome === 'escalated').length +
    (tenantId && tenantId !== 'EPC-ALL' ? 0 : state.handoffs.length);

  const tenantObj =
    EPC_TENANTS.find((t) => t.tenantId === tenantId) ?? EPC_TENANTS[0];
  const scopedSites =
    tenantId && tenantId !== 'EPC-ALL'
      ? state.sites.filter((s) => s.tenantId === tenantId)
      : state.sites;
  const fleetKw = Math.max(
    18,
    scopedSites.reduce((sum, s) => sum + (s.systemSizeKw || 8), 0)
  );
  const activeFaultCount = scopedSites.filter((s) => s.activeFaultCode !== null).length;
  const liveFaultRatePct =
    scopedSites.length > 0 ? Number(((activeFaultCount / scopedSites.length) * 10).toFixed(1)) : 2.1;
  const tariff = tenantObj.tariffPerKwh || 0.24;

  const scale = tenantId && tenantId !== 'EPC-ALL' ? 0.35 : 1;
  const seedDays = [
    { day: 'Day 1', r: 12, d: 5, e: 2, sun: 4.3, e031: 2.1, g202: 1.4, b114: 0.7 },
    { day: 'Day 2', r: 14, d: 6, e: 2, sun: 4.6, e031: 1.9, g202: 1.3, b114: 0.6 },
    { day: 'Day 3', r: 15, d: 6, e: 1, sun: 4.9, e031: 1.7, g202: 1.2, b114: 0.5 },
    { day: 'Day 4', r: 13, d: 5, e: 2, sun: 4.1, e031: 2.3, g202: 1.5, b114: 0.8 },
    { day: 'Day 5', r: 16, d: 7, e: 2, sun: 4.8, e031: 2.0, g202: 1.3, b114: 0.6 },
    { day: 'Day 6', r: 18, d: 6, e: 2, sun: 5.2, e031: 1.6, g202: 1.1, b114: 0.5 },
    { day: 'Day 7', r: 17, d: 5, e: 1, sun: 5.0, e031: 1.5, g202: 1.0, b114: 0.4 },
    { day: 'Day 8', r: 14, d: 6, e: 2, sun: 4.7, e031: 1.8, g202: 1.2, b114: 0.5 },
    { day: 'Day 9', r: 19, d: 7, e: 2, sun: 5.3, e031: 1.6, g202: 1.0, b114: 0.4 },
    { day: 'Day 10', r: 17, d: 5, e: 3, sun: 4.4, e031: 2.4, g202: 1.6, b114: 0.7 },
    { day: 'Day 11', r: 23, d: 8, e: 2, sun: 5.1, e031: 1.7, g202: 1.1, b114: 0.5 },
    { day: 'Day 12', r: 26, d: 6, e: 3, sun: 5.5, e031: 1.4, g202: 0.9, b114: 0.4 },
    { day: 'Day 13', r: 29, d: 7, e: 2, sun: 5.4, e031: 1.3, g202: 0.9, b114: 0.3 },
  ];

  const historicalFaultRates = seedDays.map((row) => {
    const total = Number((row.e031 + row.g202 + row.b114).toFixed(1));
    return {
      day: row.day,
      e031RatePct: row.e031,
      g202RatePct: row.g202,
      b114RatePct: row.b114,
      totalFaultRatePct: total,
    };
  });

  const todayE031 = Number(Math.max(0.6, scopedSites.filter((s) => s.activeFaultCode === 'E-031').length * 0.9 + 0.5).toFixed(1));
  const todayG202 = Number(Math.max(0.4, scopedSites.filter((s) => s.activeFaultCode === 'G-202').length * 0.7 + 0.4).toFixed(1));
  const todayB114 = Number(Math.max(0.2, scopedSites.filter((s) => s.activeFaultCode === 'B-114').length * 0.5 + 0.2).toFixed(1));
  const todayTotalFaultRate = Number(Math.max(liveFaultRatePct > 0 ? 1.2 : 0.9, todayE031 + todayG202 + todayB114).toFixed(1));

  historicalFaultRates.push({
    day: 'Today',
    e031RatePct: todayE031,
    g202RatePct: todayG202,
    b114RatePct: todayB114,
    totalFaultRatePct: todayTotalFaultRate,
  });

  const dailyTrend = seedDays.map((row, idx) => {
    const resolved = Math.round(row.r * scale);
    const dispatched = Math.round(row.d * scale);
    const escalated = Math.round(row.e * scale);
    const baselineYieldKwh = Math.round(fleetKw * row.sun * 0.88);
    const totalFaultPct = historicalFaultRates[idx].totalFaultRatePct;
    const lossFactor = Math.min(0.18, totalFaultPct * 0.018);
    const inverterYieldKwh = Math.round(baselineYieldKwh * (1 - lossFactor));
    const exportedKwh = inverterYieldKwh * 0.46;
    const gridExportSavingsUsd = Number((exportedKwh * tariff).toFixed(2));
    return {
      day: row.day,
      resolvedRemotely: resolved,
      dispatched,
      escalated,
      savingsUsd: resolved * 240,
      inverterYieldKwh,
      baselineYieldKwh,
      gridExportSavingsUsd,
      faultRatePct: totalFaultPct,
    };
  });

  const todayResolved = Math.max(1, Math.round(12 * scale) + liveResolved);
  const todayBaselineYield = Math.round(fleetKw * 5.6 * 0.88);
  const todayActualYield = Math.round(todayBaselineYield * (1 - Math.min(0.14, todayTotalFaultRate * 0.015)));
  dailyTrend.push({
    day: 'Today',
    resolvedRemotely: todayResolved,
    dispatched: Math.max(1, Math.round(3 * scale) + liveDispatched),
    escalated: Math.max(0, liveEscalated),
    savingsUsd: todayResolved * 240,
    inverterYieldKwh: todayActualYield,
    baselineYieldKwh: todayBaselineYield,
    gridExportSavingsUsd: Number((todayActualYield * 0.48 * tariff).toFixed(2)),
    faultRatePct: todayTotalFaultRate,
  });

  const resolvedRemotely = dailyTrend.reduce((sum, d) => sum + d.resolvedRemotely, 0);
  const dispatchedCount = dailyTrend.reduce((sum, d) => sum + d.dispatched, 0);
  const escalatedCount = dailyTrend.reduce((sum, d) => sum + d.escalated, 0);
  const totalCalls = resolvedRemotely + dispatchedCount + escalatedCount;
  const deflectionRatePct = totalCalls > 0 ? Math.round((resolvedRemotely / totalCalls) * 100) : 0;
  const totalSavingsUsd = dailyTrend.reduce((sum, d) => sum + d.savingsUsd, 0);
  const totalInverterYieldKwh = dailyTrend.reduce((sum, d) => sum + d.inverterYieldKwh, 0);
  const totalGridExportSavingsUsd = Number(
    dailyTrend.reduce((sum, d) => sum + d.gridExportSavingsUsd, 0).toFixed(2)
  );
  const avgFaultRatePct = Number(
    (
      dailyTrend.reduce((sum, d) => sum + d.faultRatePct, 0) / Math.max(1, dailyTrend.length)
    ).toFixed(2)
  );

  const avgResolutionSec =
    scopedCalls.length > 0
      ? Math.round(
          scopedCalls.reduce((sum, c) => sum + (c.durationSec || 95), 0) / scopedCalls.length
        )
      : 96;

  // Language mix combines baseline + live session counts
  const langCounts: Record<string, number> = {
    EN: Math.round(62 * scale),
    ES: Math.round(38 * scale),
    DE: Math.round(28 * scale),
    PT: Math.round(14 * scale),
    HI: Math.round(16 * scale),
  };
  for (const c of scopedCalls) {
    const k = (c.language || 'EN').toUpperCase();
    langCounts[k] = (langCounts[k] ?? 0) + 1;
  }
  const languageBreakdown = Object.entries(langCounts)
    .filter(([k]) => ['EN', 'ES', 'DE', 'PT', 'HI'].includes(k))
    .map(([language, calls]) => ({ language, calls }))
    .sort((a, b) => b.calls - a.calls);

  const faultSavingsBreakdown = [
    {
      faultCode: 'E-031',
      label: 'Grid Overvoltage',
      count: Math.round(64 * scale) + scopedTickets.filter((t) => t.faultCode === 'E-031').length,
      savingsUsd:
        (Math.round(54 * scale) +
          scopedTickets.filter((t) => t.faultCode === 'E-031' && t.status === 'resolved_by_voice')
            .length) *
        240,
    },
    {
      faultCode: 'G-202',
      label: 'CT Comms Drift',
      count: Math.round(58 * scale) + scopedTickets.filter((t) => t.faultCode === 'G-202').length,
      savingsUsd:
        (Math.round(52 * scale) +
          scopedTickets.filter((t) => t.faultCode === 'G-202' && t.status === 'resolved_by_voice')
            .length) *
        195,
    },
    {
      faultCode: 'B-114',
      label: 'DC Arc-Fault (Pre-Diag)',
      count: Math.round(18 * scale) + scopedTickets.filter((t) => t.faultCode === 'B-114').length,
      savingsUsd: Math.round(18 * scale) * 110,
    },
  ];

  return {
    totalCalls,
    resolvedRemotely,
    dispatchedCount,
    escalatedCount,
    deflectionRatePct,
    totalSavingsUsd,
    avgResolutionSec,
    totalInverterYieldKwh,
    totalGridExportSavingsUsd,
    avgFaultRatePct,
    dailyTrend,
    historicalFaultRates,
    languageBreakdown,
    faultSavingsBreakdown,
  };
}

function computeStormPriorityQueue(sites: SolarSite[]): StormPrioritySite[] {
  return sites
    .filter((s) => s.activeFaultCode !== null || s.status !== 'online')
    .map((site) => {
      let score = 20;
      const reasons: string[] = [];

      if (site.activeFaultCode === 'B-114') {
        score += 38;
        reasons.push('Critical DC arc-fault / BMS cutoff (B-114)');
      } else if (site.activeFaultCode === 'E-031') {
        score += 24;
        reasons.push('Grid overvoltage trip (E-031)');
      } else if (site.activeFaultCode === 'G-202') {
        score += 14;
        reasons.push('Export CT comms drift (G-202)');
      }

      if (site.batterySocPct <= 20) {
        score += 26;
        reasons.push(`Low battery reserve (${site.batterySocPct}% SoC)`);
      } else if (site.batterySocPct <= 40) {
        score += 15;
        reasons.push(`Moderate battery depletion (${site.batterySocPct}% SoC)`);
      } else if (site.batterySocPct <= 60) {
        score += 7;
      }

      const offlineHours = site.offlineHours ?? 0;
      if (offlineHours >= 4) {
        score += 18;
        reasons.push(`Offline ${offlineHours.toFixed(1)}h (SLA breach risk)`);
      } else if (offlineHours >= 2) {
        score += 10;
        reasons.push(`Offline ${offlineHours.toFixed(1)}h`);
      } else if (offlineHours >= 1) {
        score += 4;
      }

      if (site.gridVoltageV >= 253 || site.gridVoltageV <= 212) {
        score += 8;
        reasons.push(`Out-of-band grid ${site.gridVoltageV.toFixed(1)}V`);
      }

      const priorityScore = Math.max(1, Math.min(100, score));
      const tier: StormPrioritySite['tier'] =
        priorityScore >= 75 ? 'critical' : priorityScore >= 50 ? 'high' : 'medium';
      const estimatedMinutesToDeplete =
        site.activeFaultCode === 'B-114' || site.gridVoltageV >= 253
          ? Math.max(25, Math.round(site.batterySocPct * 3.8))
          : null;

      return { site, priorityScore, tier, reasons, estimatedMinutesToDeplete };
    })
    .sort((a, b) => b.priorityScore - a.priorityScore);
}

function computePredictiveRiskScores(
  sites: SolarSite[],
  tickets: DispatchTicket[]
): PredictiveRiskSite[] {
  return sites
    .map((site) => {
      const tenant = EPC_TENANTS.find((t) => t.tenantId === site.tenantId) ?? EPC_TENANTS[0];
      const nominalV = tenant.nominalVoltageV || 240;
      const vDrift = Math.abs(site.gridVoltageV - nominalV);
      const dcImbalance = Math.abs(site.dcString1V - site.dcString2V);
      const siteTicketCount = tickets.filter((t) => t.siteId === site.siteId).length;
      const factors: string[] = [];
      let score = 12;
      let predictedFaultCode: string | null = site.activeFaultCode;

      if (site.activeFaultCode === 'B-114') {
        score += 48;
        factors.push('Active DC arc-fault / BMS cutoff (B-114)');
      } else if (site.activeFaultCode === 'E-031') {
        score += 28;
        factors.push('Active grid overvoltage trip (E-031)');
      } else if (site.activeFaultCode === 'G-202') {
        score += 18;
        factors.push('Export CT comms drift (G-202)');
      }

      if (dcImbalance >= 120) {
        score += 24;
        factors.push(`Severe DC string imbalance (${dcImbalance.toFixed(0)}V delta)`);
        if (!predictedFaultCode) predictedFaultCode = 'B-114';
      } else if (dcImbalance >= 15) {
        score += 10;
        factors.push(`Moderate DC string variance (${dcImbalance.toFixed(1)}V delta)`);
      }

      if (vDrift >= 14) {
        score += 18;
        factors.push(`Grid voltage excursion (+/${vDrift.toFixed(1)}V vs ${nominalV}V nominal)`);
        if (!predictedFaultCode) predictedFaultCode = 'E-031';
      } else if (vDrift >= 6) {
        score += 8;
        factors.push(`Elevated grid drift (${vDrift.toFixed(1)}V from nominal)`);
      }

      if (site.batterySocPct <= 20) {
        score += 16;
        factors.push(`Deep battery reserve (${site.batterySocPct}% SoC)`);
      } else if (site.batterySocPct <= 40) {
        score += 8;
        factors.push(`Declining storage headroom (${site.batterySocPct}% SoC)`);
      }

      if (siteTicketCount >= 2) {
        score += 10;
        factors.push(`Repeat service history (${siteTicketCount} tickets)`);
      } else if (siteTicketCount === 1) {
        score += 4;
        factors.push('1 prior work order logged');
      }

      if ((site.offlineHours ?? 0) >= 2) {
        score += 10;
        factors.push(`Extended telemetry gap (${site.offlineHours}h)`);
      }

      if (factors.length === 0) {
        factors.push('All DC string, voltage, and SoC telemetry inside nominal bounds');
      }

      const riskScore = Math.max(5, Math.min(99, score));
      const riskTier: PredictiveRiskSite['riskTier'] =
        riskScore >= 70 ? 'critical' : riskScore >= 40 ? 'elevated' : 'low';
      const estimatedDaysToFailure =
        riskScore >= 80
          ? 'Immediate (0–2 days)'
          : riskScore >= 60
            ? '3–7 days'
            : riskScore >= 40
              ? '10–21 days'
              : '45+ days';
      const recommendedAction =
        riskTier === 'critical'
          ? 'Dispatch certified tech for DC string / enclosure inspection'
          : riskTier === 'elevated'
            ? 'Schedule preventive inverter check & monitor grid voltage'
            : 'Keep automated telemetry watch enabled';

      return {
        site,
        riskScore,
        riskTier,
        predictedFaultCode,
        estimatedDaysToFailure,
        factors,
        recommendedAction,
      };
    })
    .sort((a, b) => b.riskScore - a.riskScore);
}

function buildSwitchboardWave(sites: SolarSite[]): SwitchboardCaller[] {
  const templates = [
    { faultCode: 'E-031', urgency: 'high' as const, channel: 'twilio_pstn' as const, waitSec: 18, note: 'Grid voltage spike reported after afternoon solar peak.' },
    { faultCode: 'B-114', urgency: 'critical' as const, channel: 'twilio_pstn' as const, waitSec: 42, note: 'Red fault LED on combiner; caller smells warm plastic.' },
    { faultCode: 'G-202', urgency: 'standard' as const, channel: 'twilio_whatsapp' as const, waitSec: 11, note: 'WhatsApp voice note: app showing zero grid export.' },
    { faultCode: 'E-031', urgency: 'high' as const, channel: 'browser_live' as const, waitSec: 27, note: 'Homeowner standing beside exterior AC disconnect.' },
    { faultCode: 'G-202', urgency: 'standard' as const, channel: 'twilio_whatsapp' as const, waitSec: 6, note: 'Gateway stopped syncing generation totals 2h ago.' },
  ];
  const baseStamp = Date.now().toString().slice(-4);
  return templates.map((tpl, idx) => {
    const site = sites[idx % sites.length];
    return {
      id: `SW-${baseStamp}-${idx + 1}`,
      siteId: site.siteId,
      tenantId: site.tenantId,
      callerName: site.customerName,
      language: site.preferredLanguage.toUpperCase(),
      channel: tpl.channel,
      faultCode: tpl.faultCode,
      urgency: tpl.urgency,
      waitSec: tpl.waitSec,
      status: 'queued',
      summary: tpl.note,
    };
  });
}

function getOperationalState() {
  return {
    ...state,
    toolLogs: state.toolLogs.slice(0, 30),
    callSessions: state.callSessions.slice(0, 20),
    handoffs: state.handoffs.slice(0, 15),
    whatsappMessages: state.whatsappMessages.slice(0, 40),
    switchboardQueue: state.switchboardQueue.slice(0, 20),
    tenants: EPC_TENANTS,
    analytics: computeAnalytics('EPC-ALL'),
    stormPriorityQueue: computeStormPriorityQueue(state.sites),
    predictiveRisks: computePredictiveRiskScores(state.sites, state.tickets),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    twilioConfigured: Boolean(
      process.env.TWILIO_ACCOUNT_SID &&
        process.env.TWILIO_AUTH_TOKEN &&
        process.env.TWILIO_PHONE_NUMBER
    ),
    appUrl: process.env.APP_URL || '',
  };
}

function broadcastState() {
  persistState();
  const payload = JSON.stringify({
    type: 'state_update',
    state: getOperationalState(),
  });
  for (const client of stateSubscribers) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

function sqlVal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0';
  if (typeof value === 'boolean') return value ? '1' : '0';
  return `'${String(value).replace(/'/g, "''")}'`;
}

function buildSqliteExportSql(): string {
  const schemaPath = path.resolve(__dirname, 'backend/schema.sql');
  const ddl = fs.existsSync(schemaPath)
    ? fs.readFileSync(schemaPath, 'utf-8')
    : '-- schema.sql not found';

  const lines: string[] = [
    ddl.trim(),
    '',
    `-- Live Session Snapshot Exported at ${new Date().toISOString()}`,
    'BEGIN TRANSACTION;',
    '',
  ];

  for (const t of EPC_TENANTS) {
    lines.push(
      `INSERT OR REPLACE INTO epc_tenants (tenant_id, name, region_label, twilio_did_number, whatsapp_number, grid_standard, nominal_voltage_v, nominal_freq_hz, currency_symbol, tariff_per_kwh, default_language, sla_target_minutes, consent_greeting) VALUES (${sqlVal(t.tenantId)}, ${sqlVal(t.name)}, ${sqlVal(t.regionLabel)}, ${sqlVal(t.twilioDidNumber)}, ${sqlVal(t.whatsappNumber)}, ${sqlVal(t.gridStandard)}, ${sqlVal(t.nominalVoltageV)}, ${sqlVal(t.nominalFreqHz)}, ${sqlVal(t.currencySymbol)}, ${sqlVal(t.tariffPerKwh)}, ${sqlVal(t.defaultLanguage)}, ${sqlVal(t.slaTargetMinutes)}, ${sqlVal(t.consentGreeting)});`
    );
  }
  lines.push('');

  for (const c of state.oemConnectors) {
    lines.push(
      `INSERT OR REPLACE INTO oem_connectors (id, vendor, api_protocol, auth_mode, status, managed_sites, last_sync_at, supported_commands_json) VALUES (${sqlVal(c.id)}, ${sqlVal(c.vendor)}, ${sqlVal(c.apiProtocol)}, ${sqlVal(c.authMode)}, ${sqlVal(c.status)}, ${sqlVal(c.managedSites)}, ${sqlVal(c.lastSyncAt)}, ${sqlVal(JSON.stringify(c.supportedCommands))});`
    );
  }
  lines.push('');

  for (const s of state.sites) {
    lines.push(
      `INSERT OR REPLACE INTO solar_sites (site_id, tenant_id, customer_name, phone, address, region, preferred_language, grid_standard, grid_frequency_hz, inverter_brand, inverter_model, oem_connector_id, serial_number, system_size_kw, battery_model, battery_soc_pct, grid_voltage_v, dc_string_1_v, dc_string_2_v, active_fault_code, status, warranty_active_until, offline_hours, last_telemetry_at) VALUES (${sqlVal(s.siteId)}, ${sqlVal(s.tenantId)}, ${sqlVal(s.customerName)}, ${sqlVal(s.phone)}, ${sqlVal(s.address)}, ${sqlVal(s.region)}, ${sqlVal(s.preferredLanguage)}, ${sqlVal(s.gridStandard)}, ${sqlVal(s.gridFrequencyHz)}, ${sqlVal(s.inverterBrand)}, ${sqlVal(s.inverterModel)}, ${sqlVal(s.oemConnectorId)}, ${sqlVal(s.serialNumber)}, ${sqlVal(s.systemSizeKw)}, ${sqlVal(s.batteryModel)}, ${sqlVal(s.batterySocPct)}, ${sqlVal(s.gridVoltageV)}, ${sqlVal(s.dcString1V)}, ${sqlVal(s.dcString2V)}, ${sqlVal(s.activeFaultCode)}, ${sqlVal(s.status)}, ${sqlVal(s.warrantyActiveUntil)}, ${sqlVal(s.offlineHours ?? 0)}, ${sqlVal(s.lastTelemetryAt)});`
    );
  }
  lines.push('');

  for (const t of state.tickets) {
    lines.push(
      `INSERT OR REPLACE INTO dispatch_tickets (id, tenant_id, site_id, customer_name, phone, fault_code, issue_summary, priority, status, assigned_technician, scheduled_window, warranty_covered, channel) VALUES (${sqlVal(t.id)}, ${sqlVal(t.tenantId)}, ${sqlVal(t.siteId)}, ${sqlVal(t.customerName)}, ${sqlVal(t.phone)}, ${sqlVal(t.faultCode)}, ${sqlVal(t.issueSummary)}, ${sqlVal(t.priority)}, ${sqlVal(t.status)}, ${sqlVal(t.assignedTechnician)}, ${sqlVal(t.scheduledWindow)}, ${sqlVal(t.warrantyCovered)}, ${sqlVal(t.channel)});`
    );
  }
  lines.push('');

  for (const h of state.handoffs) {
    lines.push(
      `INSERT OR REPLACE INTO handoff_briefs (id, site_id, customer_name, assigned_engineer, headline, caller_sentiment, caller_language, dispatcher_language, key_facts_json, already_attempted_json, recommended_opening_caller_lang, recommended_opening_english, safety_warning, dispatch_decision, transcript_excerpt, status) VALUES (${sqlVal(h.id)}, ${sqlVal(h.siteId)}, ${sqlVal(h.customerName)}, ${sqlVal(h.assignedEngineer)}, ${sqlVal(h.headline)}, ${sqlVal(h.callerSentiment)}, ${sqlVal(h.callerLanguage)}, ${sqlVal(h.dispatcherLanguage)}, ${sqlVal(JSON.stringify(h.keyFacts))}, ${sqlVal(JSON.stringify(h.alreadyAttempted))}, ${sqlVal(h.recommendedOpeningCallerLang)}, ${sqlVal(h.recommendedOpeningEnglish)}, ${sqlVal(h.safetyWarning)}, ${sqlVal(h.dispatchDecision)}, ${sqlVal(h.transcriptExcerpt)}, ${sqlVal(h.status)});`
    );
  }
  lines.push('');

  const validTenantIds = new Set(EPC_TENANTS.map((t) => t.tenantId));
  for (const c of state.callSessions) {
    const fkTenant = validTenantIds.has(c.tenantId) ? c.tenantId : 'EPC-NA';
    lines.push(
      `INSERT OR REPLACE INTO call_sessions (id, tenant_id, site_id, caller_name, language, channel, outcome, duration_sec, estimated_savings_label, summary, recording_url, recording_format, recording_source, waveform_peaks_json, transcript_json, english_recording_url, english_transcript_json, qa_audit_json, sms_recap_json) VALUES (${sqlVal(c.id)}, ${sqlVal(fkTenant)}, ${sqlVal(c.siteId)}, ${sqlVal(c.callerName)}, ${sqlVal(c.language)}, ${sqlVal(c.channel)}, ${sqlVal(c.outcome)}, ${sqlVal(c.durationSec)}, ${sqlVal(c.estimatedSavingsLabel)}, ${sqlVal(c.summary)}, ${sqlVal(c.recordingUrl ?? null)}, ${sqlVal(c.recordingFormat ?? null)}, ${sqlVal(c.recordingSource ?? null)}, ${sqlVal(c.waveformPeaks ? JSON.stringify(c.waveformPeaks) : null)}, ${sqlVal(c.transcript ? JSON.stringify(c.transcript) : null)}, ${sqlVal(c.englishRecordingUrl ?? null)}, ${sqlVal(c.englishTranscript ? JSON.stringify(c.englishTranscript) : null)}, ${sqlVal(c.qaAudit ? JSON.stringify(c.qaAudit) : null)}, ${sqlVal(c.smsRecap ? JSON.stringify(c.smsRecap) : null)});`
    );
  }
  lines.push('');

  if (state.stormSurge.active) {
    lines.push(
      `INSERT OR REPLACE INTO storm_surge_events (id, storm_name, region, active, affected_count) VALUES ('STORM-CURRENT', ${sqlVal(state.stormSurge.stormName)}, ${sqlVal(state.stormSurge.region)}, 1, ${sqlVal(state.stormSurge.affectedCount)});`
    );
    lines.push('');
  }

  lines.push(
    `INSERT OR REPLACE INTO compliance_settings (id, announce_recording_consent, redact_pii_in_transcripts, enforce_nec_iec_safety_gate, gdpr_data_residency) VALUES (1, ${sqlVal(state.compliance.announceRecordingConsent)}, ${sqlVal(state.compliance.redactPiiInTranscripts)}, ${sqlVal(state.compliance.enforceNecIecSafetyGate)}, ${sqlVal(state.compliance.gdprDataResidency)});`
  );
  lines.push('');
  lines.push('COMMIT;');
  return lines.join('\n');
}

function buildSystemInstruction(language: LanguageCode, tenantId: string): string {
  const tenant = EPC_TENANTS.find((t) => t.tenantId === tenantId) ?? EPC_TENANTS[0];
  const langMap: Record<LanguageCode, string> = {
    auto: 'Automatically match and respond in whatever language the caller speaks (English, Spanish, German, Portuguese, Hindi, etc.).',
    en: 'Respond in crisp, natural English.',
    es: 'Responde en español claro y profesional.',
    de: 'Antworte auf klarem, professionellem Deutsch.',
    pt: 'Responda em português claro e profissional.',
    hi: 'स्पष्ट और स्वाभाविक हिंदी में उत्तर दें।',
  };

  const consentRule = state.compliance.announceRecordingConsent
    ? `At the very beginning of the call, briefly include this consent notice in the caller's language: "${tenant.consentGreeting}"`
    : 'Greet the caller directly without a recording disclaimer.';

  const safetyRule = state.compliance.enforceNecIecSafetyGate
    ? 'STRICT SAFETY GATE ENABLED: If requiresCertifiedTech is true (e.g. B-114 DC arc-fault), NEVER allow remote reset and NEVER instruct the caller to touch roof/DC enclosures; immediately schedule a certified technician.'
    : 'Verify fault severity before suggesting recovery steps.';

  return `You are SolarFix Voice, a calm, authoritative real-time AI Solar Support Engineer representing ${tenant.name} (${tenant.regionLabel}, Grid Standard: ${tenant.gridStandard}, Nominal: ${tenant.nominalVoltageV}V / ${tenant.nominalFreqHz}Hz).

Language Policy: ${langMap[language]}
Consent Policy: ${consentRule}
${safetyRule}

Conversational & Multimodal Workflow:
1. Greet the caller concisely and ask for their name or site ID (e.g. SF-1042, DE-5012, ES-6104) if not already stated.
2. Immediately call lookup_site_telemetry once you hear a name, phone, or site ID. Never guess hardware specs.
3. If the caller shares a camera video stream or photo of an inverter display / LED panel, read any visible fault codes, voltage numbers, or breaker states directly and cross-check with verify_inverter_fault_code.
4. For homeowner-recoverable faults (like E-031 overvoltage or G-202 CT drift), guide one safe step at a time or run run_remote_inverter_command, then verify telemetry.
5. Whenever a fault is resolved or a technician is dispatched, send a concise recap via send_caller_sms_summary.
6. Keep responses natural, spoken, and concise (2–3 sentences per turn). Never read markdown or raw JSON aloud.`;
}

const solarToolDeclarations: FunctionDeclaration[] = [
  {
    name: 'lookup_site_telemetry',
    description:
      'Look up a solar installation site by customer name, site ID (e.g. SF-1042, DE-5012, ES-6104), or phone number to retrieve live inverter telemetry, regional grid standard, battery SoC, and active fault codes.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Site ID, customer full name, or phone number.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'verify_inverter_fault_code',
    description:
      'Check safety severity, NEC/IEC compliance rule, homeowner recoverability, and guided recovery steps for a solar inverter fault code (e.g. E-031, B-114, G-202).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        faultCode: {
          type: Type.STRING,
          description: 'The fault code displayed on the inverter or app, e.g. E-031.',
        },
      },
      required: ['faultCode'],
    },
  },
  {
    name: 'run_remote_inverter_command',
    description:
      'Execute a safe remote diagnostic or recovery command on a solar inverter or gateway.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        siteId: {
          type: Type.STRING,
          description: 'Target site ID such as SF-1042, DE-5012, or ES-6104.',
        },
        command: {
          type: Type.STRING,
          description:
            'Command to execute: soft_reboot, clear_latching_fault, or read_dc_string_balance.',
        },
      },
      required: ['siteId', 'command'],
    },
  },
  {
    name: 'schedule_technician_dispatch',
    description:
      'Create a verified technician dispatch work order when a fault requires certified high-voltage on-site service or remote recovery fails.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        siteId: { type: Type.STRING, description: 'Target solar site ID.' },
        issueSummary: {
          type: Type.STRING,
          description: 'Concise engineering summary of the diagnosed fault.',
        },
        priority: {
          type: Type.STRING,
          description: 'Dispatch priority: urgent or standard.',
        },
        preferredWindow: {
          type: Type.STRING,
          description: 'Appointment window, e.g. Today 2:00 PM - 4:00 PM.',
        },
      },
      required: ['siteId', 'issueSummary', 'priority'],
    },
  },
  {
    name: 'send_caller_sms_summary',
    description:
      'Send an SMS or WhatsApp recap of the diagnosis, safety steps, or dispatch confirmation number to the caller phone on file.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        siteId: { type: Type.STRING, description: 'Target solar site ID.' },
        message: { type: Type.STRING, description: 'Short plain-text confirmation message.' },
      },
      required: ['siteId', 'message'],
    },
  },
];

function executeSolarTool(
  name: string,
  args: Record<string, unknown>,
  channel: DispatchTicket['channel'] = 'gemini_live_web'
): { result: Record<string, unknown>; log: ToolExecutionLog } {
  const startedAt = Date.now();
  let result: Record<string, unknown> = { ok: false, error: 'Unknown tool' };
  let resultSummary = '';

  const findSite = (q: string): SolarSite | undefined => {
    const norm = q.trim().toLowerCase();
    return state.sites.find(
      (s) =>
        s.siteId.toLowerCase() === norm ||
        s.customerName.toLowerCase().includes(norm) ||
        (s.phone.replace(/\D/g, '').includes(norm.replace(/\D/g, '')) &&
          norm.replace(/\D/g, '').length >= 4)
    );
  };

  if (name === 'lookup_site_telemetry') {
    const query = String(args.query ?? '');
    const site = findSite(query);
    if (site) {
      const tenant = EPC_TENANTS.find((t) => t.tenantId === site.tenantId) ?? EPC_TENANTS[0];
      const estimatedDailyLoss =
        site.offlineHours && site.offlineHours > 0
          ? `${tenant.currencySymbol}${(
              site.offlineHours *
              site.systemSizeKw *
              0.65 *
              tenant.tariffPerKwh
            ).toFixed(2)}`
          : `${tenant.currencySymbol}0.00`;
      result = { found: true, site, tenantName: tenant.name, estimatedDailyLoss };
      resultSummary = `Loaded ${site.siteId} (${site.customerName} · ${site.region}) · ${site.inverterBrand} · Fault: ${site.activeFaultCode ?? 'None'}`;
    } else {
      result = {
        found: false,
        availableSampleSites: state.sites.map((s) => ({
          siteId: s.siteId,
          customerName: s.customerName,
          region: s.region,
        })),
      };
      resultSummary = `No exact match for "${query}"`;
    }
  } else if (name === 'verify_inverter_fault_code') {
    const code = String(args.faultCode ?? '').trim().toUpperCase();
    const fault = FAULT_CATALOG[code];
    if (fault) {
      result = { found: true, fault };
      resultSummary = `${fault.code} (${fault.title}) · ${fault.iecOrNecRule} · Recoverable: ${fault.recoverableByHomeowner}`;
    } else {
      result = {
        found: false,
        code,
        guidance:
          'Unknown fault code. Recommend certified technician inspection if fault persists after exterior AC disconnect cycle.',
      };
      resultSummary = `Unlisted code ${code} · Escalation advised`;
    }
  } else if (name === 'run_remote_inverter_command') {
    const siteId = String(args.siteId ?? '').trim().toUpperCase();
    const command = String(args.command ?? 'soft_reboot');
    const site = state.sites.find((s) => s.siteId.toUpperCase() === siteId);

    if (!site) {
      result = { ok: false, error: `Site ${siteId} not found.` };
      resultSummary = `Failed: site ${siteId} not found`;
    } else if (command === 'read_dc_string_balance') {
      result = {
        ok: true,
        siteId: site.siteId,
        dcString1V: site.dcString1V,
        dcString2V: site.dcString2V,
        gridVoltageV: site.gridVoltageV,
        gridFrequencyHz: site.gridFrequencyHz,
        batterySocPct: site.batterySocPct,
      };
      resultSummary = `Read strings on ${site.siteId}: S1=${site.dcString1V}V, S2=${site.dcString2V}V (${site.gridFrequencyHz}Hz)`;
    } else if (site.activeFaultCode === 'B-114' && state.compliance.enforceNecIecSafetyGate) {
      result = {
        ok: false,
        blockedBySafetyPolicy: true,
        reason:
          'Remote reset blocked by NEC 690.11 / IEC 62109-2 arc-fault safety gate. Certified technician inspection required.',
      };
      resultSummary = `Blocked remote ${command} on ${site.siteId} (NEC/IEC safety gate)`;
    } else {
      const previousFault = site.activeFaultCode;
      site.activeFaultCode = null;
      site.status = 'online';
      site.gridVoltageV = site.region === 'NA' ? 241.4 : 231.2;
      site.offlineHours = 0;
      site.lastTelemetryAt = 'Just now';

      const resolvedTicket: DispatchTicket = {
        id: `TKT-${Math.floor(9100 + Math.random() * 899)}`,
        tenantId: site.tenantId,
        siteId: site.siteId,
        customerName: site.customerName,
        phone: site.phone,
        faultCode: previousFault || 'CHECK',
        issueSummary: `Cleared ${previousFault || 'fault'} remotely via ${command} (${site.gridStandard}).`,
        priority: 'resolved_remotely',
        status: 'resolved_by_voice',
        assignedTechnician: 'Auto-Resolved (SolarFix Voice)',
        scheduledWindow: 'Completed',
        warrantyCovered: true,
        createdAt: 'Just now',
        channel,
      };
      state.tickets = [resolvedTicket, ...state.tickets];

      result = {
        ok: true,
        siteId: site.siteId,
        command,
        previousFault,
        newStatus: 'online',
        gridVoltageV: site.gridVoltageV,
        ticketId: resolvedTicket.id,
      };
      resultSummary = `Executed ${command} on ${site.siteId} · Online (${site.gridVoltageV}V) · ${resolvedTicket.id}`;
    }
  } else if (name === 'schedule_technician_dispatch') {
    const siteId = String(args.siteId ?? '').trim().toUpperCase();
    const site = state.sites.find((s) => s.siteId.toUpperCase() === siteId);
    const priority = args.priority === 'urgent' ? 'urgent' : 'standard';
    const windowStr = String(
      args.preferredWindow ||
        (priority === 'urgent' ? 'Today 2:00 PM - 4:00 PM' : 'Tomorrow 9:00 AM - 11:00 AM')
    );
    const techByRegion: Record<string, string> = {
      NA: 'Maya Lin (Master Solar Tech)',
      EU: 'Stefan Bauer (VDE Zertifiziert)',
      LATAM: 'Lucía Navarro (Técnica BT/AT)',
      APAC: 'Vikram Rao (HV Solar Lead)',
    };
    const assigned = techByRegion[site?.region ?? 'NA'] ?? 'Maya Lin (Master Solar Tech)';

    const newTicket: DispatchTicket = {
      id: `TKT-${Math.floor(9100 + Math.random() * 899)}`,
      tenantId: site?.tenantId ?? 'EPC-NA',
      siteId: site ? site.siteId : siteId || 'UNKNOWN',
      customerName: site ? site.customerName : 'Caller',
      phone: site ? site.phone : 'On file',
      faultCode: site?.activeFaultCode || 'FIELD',
      issueSummary: String(args.issueSummary || 'On-site solar diagnostic required.'),
      priority,
      status: 'scheduled',
      assignedTechnician: assigned,
      scheduledWindow: windowStr,
      warrantyCovered: true,
      createdAt: 'Just now',
      channel,
    };
    state.tickets = [newTicket, ...state.tickets];

    result = { ok: true, ticket: newTicket };
    resultSummary = `Dispatched ${assigned} for ${newTicket.siteId} (${windowStr}) · ${newTicket.id}`;
  } else if (name === 'send_caller_sms_summary') {
    const siteId = String(args.siteId ?? '').trim().toUpperCase();
    const site = state.sites.find((s) => s.siteId.toUpperCase() === siteId);
    const message = String(args.message ?? '');
    result = {
      ok: true,
      deliveredTo: site?.phone ?? 'Caller phone',
      message,
      provider: 'Twilio Programmable Messaging',
    };
    resultSummary = `Sent recap to ${site?.phone ?? siteId}: "${message.slice(0, 64)}${message.length > 64 ? '…' : ''}"`;
  }

  const log: ToolExecutionLog = {
    id: `TOOL-${Date.now()}-${Math.floor(Math.random() * 999)}`,
    timestamp: new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    toolName: name,
    args,
    resultSummary,
    latencyMs: Math.max(12, Date.now() - startedAt + Math.floor(Math.random() * 24)),
  };

  state.toolLogs = [log, ...state.toolLogs].slice(0, 50);
  broadcastState();
  return { result, log };
}

// ============================================================================
// G.711 μ-law 8kHz <-> Linear PCM16 16kHz / 24kHz Transcoder for Twilio Streams
// ============================================================================
const MULAW_BIAS = 0x84;
const MULAW_CLIP = 32635;

function mulawByteToPcm16(uVal: number): number {
  uVal = ~uVal & 0xff;
  const sign = uVal & 0x80;
  const exponent = (uVal >> 4) & 0x07;
  const mantissa = uVal & 0x0f;
  let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
  sample -= MULAW_BIAS;
  return sign !== 0 ? -sample : sample;
}

function pcm16ToMulawByte(sample: number): number {
  let sign = 0;
  if (sample < 0) {
    sign = 0x80;
    sample = -sample;
  }
  if (sample > MULAW_CLIP) sample = MULAW_CLIP;
  sample += MULAW_BIAS;
  let exponent = 7;
  for (let expMask = 0x4000; (sample & expMask) === 0 && exponent > 0; exponent--, expMask >>= 1) {}
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

function twilioMulaw8kToGeminiPcm16kBase64(mulawBase64: string): string {
  const inBuf = Buffer.from(mulawBase64, 'base64');
  const outBuf = Buffer.alloc(inBuf.length * 4);
  for (let i = 0; i < inBuf.length; i++) {
    const s0 = mulawByteToPcm16(inBuf[i]);
    const s1 = i + 1 < inBuf.length ? mulawByteToPcm16(inBuf[i + 1]) : s0;
    outBuf.writeInt16LE(s0, i * 4);
    outBuf.writeInt16LE((s0 + s1) >> 1, i * 4 + 2);
  }
  return outBuf.toString('base64');
}

function geminiPcm24kToTwilioMulaw8kBase64(pcmBase64: string): string {
  const inBuf = Buffer.from(pcmBase64, 'base64');
  const totalInSamples = Math.floor(inBuf.length / 2);
  const outSamples = Math.floor(totalInSamples / 3);
  const outBuf = Buffer.alloc(outSamples);
  for (let i = 0; i < outSamples; i++) {
    const sample = inBuf.readInt16LE(i * 3 * 2);
    outBuf[i] = pcm16ToMulawByte(sample);
  }
  return outBuf.toString('base64');
}

async function runToolGroundedTurn(
  promptParts: Array<Record<string, unknown>>,
  language: LanguageCode,
  tenantId: string,
  channel: DispatchTicket['channel']
): Promise<{ reply: string; executedTools: ToolExecutionLog[] }> {
  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [
    { role: 'user', parts: promptParts },
  ];
  const executedTools: ToolExecutionLog[] = [];
  let reply = '';

  for (let step = 0; step < 5; step++) {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents,
      config: {
        systemInstruction: buildSystemInstruction(language, tenantId),
        tools: [{ functionDeclarations: solarToolDeclarations }],
      },
    });

    const modelContent = response.candidates?.[0]?.content;
    const calls = response.functionCalls;

    if (calls && calls.length > 0 && modelContent) {
      contents.push({
        role: 'model',
        parts: (modelContent.parts ?? []) as Array<Record<string, unknown>>,
      });
      const responseParts: Array<Record<string, unknown>> = [];
      for (const call of calls) {
        const { result, log } = executeSolarTool(
          call.name ?? 'unknown',
          (call.args ?? {}) as Record<string, unknown>,
          channel
        );
        executedTools.push(log);
        responseParts.push({
          functionResponse: { id: call.id, name: call.name, response: result },
        });
      }
      contents.push({ role: 'user', parts: responseParts });
    } else {
      reply = (response.text ?? '').trim();
      break;
    }
  }

  return { reply, executedTools };
}

// ============================================================================
// Call Recording Storage, Waveform Extraction & TTS Replay Helpers
// ============================================================================
const CALL_ID_REGEX = /^[A-Za-z0-9_-]{2,40}$/;

function isValidCallId(callId: string): boolean {
  return CALL_ID_REGEX.test(callId);
}

function getRecordingFilePath(callId: string): string {
  const safeName = `${path.basename(callId)}.wav`;
  const resolved = path.resolve(RECORDINGS_DIR, safeName);
  if (!resolved.startsWith(`${path.resolve(RECORDINGS_DIR)}${path.sep}`)) {
    throw new Error('Invalid recording path');
  }
  return resolved;
}

function ensureRecordingsDir() {
  if (!fs.existsSync(RECORDINGS_DIR)) {
    fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
  }
}

function isValidWavBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 44 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WAVE'
  );
}

function extractWavPeaks(wavBuffer: Buffer, bins = 72): { peaks: number[]; durationSec: number } {
  let sampleRate = 24000;
  let numChannels = 1;
  let bitsPerSample = 16;
  let dataOffset = 44;
  let dataSize = Math.max(0, wavBuffer.length - 44);

  // Parse RIFF chunks cleanly so extra metadata chunks never skew peaks
  let offset = 12;
  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ' && bodyStart + 16 <= wavBuffer.length) {
      numChannels = wavBuffer.readUInt16LE(bodyStart + 2) || 1;
      sampleRate = wavBuffer.readUInt32LE(bodyStart + 4) || 24000;
      bitsPerSample = wavBuffer.readUInt16LE(bodyStart + 14) || 16;
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, Math.max(0, wavBuffer.length - bodyStart));
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const bytesPerFrame = bytesPerSample * numChannels;
  const totalFrames = Math.floor(dataSize / bytesPerFrame);
  const durationSec = Math.max(1, Math.round(totalFrames / Math.max(1, sampleRate)));

  if (totalFrames === 0 || bitsPerSample !== 16) {
    return { peaks: new Array<number>(bins).fill(0.18), durationSec };
  }

  const rawPeaks = new Array<number>(bins).fill(0);
  const framesPerBin = Math.max(1, Math.floor(totalFrames / bins));
  let maxPeak = 0.001;

  for (let b = 0; b < bins; b++) {
    const startFrame = b * framesPerBin;
    const endFrame = b === bins - 1 ? totalFrames : Math.min(totalFrames, startFrame + framesPerBin);
    let peak = 0;
    const stride = Math.max(1, Math.floor((endFrame - startFrame) / 400));
    for (let f = startFrame; f < endFrame; f += stride) {
      const bytePos = dataOffset + f * bytesPerFrame;
      if (bytePos + 2 > wavBuffer.length) break;
      const sample = Math.abs(wavBuffer.readInt16LE(bytePos)) / 32768;
      if (sample > peak) peak = sample;
    }
    rawPeaks[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  const peaks = rawPeaks.map((p) => Number(Math.max(0.06, Math.min(1, p / maxPeak)).toFixed(3)));
  return { peaks, durationSec };
}

function sanitizePeaks(input: unknown, expectedBins = 72): number[] | undefined {
  if (!Array.isArray(input) || input.length === 0) return undefined;
  const slice = input.slice(0, expectedBins).map((v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0.06;
    return Number(Math.max(0.04, Math.min(1, n)).toFixed(3));
  });
  return slice;
}

function buildReplayDialogue(
  session: CallSessionRecord,
  site?: SolarSite
): Array<{ speaker: 'Caller' | 'SolarFix'; style: string; text: string }> {
  const savedTurns = (session.transcript ?? []).filter(
    (t) => (t.role === 'caller' || t.role === 'agent') && t.text.trim().length > 0
  );
  if (savedTurns.length >= 2) {
    return savedTurns.slice(0, 6).map((t) => ({
      speaker: t.role === 'caller' ? 'Caller' : 'SolarFix',
      style: t.role === 'caller' ? 'natural' : 'calm and helpful',
      text: t.text.trim().slice(0, 260),
    }));
  }

  const lang = (session.language || 'EN').toUpperCase();
  const siteId = session.siteId || site?.siteId || 'SF-1042';
  const inverter = site ? `${site.inverterBrand} ${site.inverterModel}` : 'solar inverter';
  const fault = site?.activeFaultCode || 'E-031';
  const voltage = site ? `${site.gridVoltageV.toFixed(0)} volts` : '242 volts';

  if (lang === 'ES') {
    return [
      {
        speaker: 'Caller',
        style: 'slightly concerned',
        text: `Hola, soy ${session.callerName}. Mi inversor ${inverter} en ${siteId} muestra un aviso y necesito ayuda.`,
      },
      {
        speaker: 'SolarFix',
        style: 'calm and professional',
        text: `Gracias por llamar a SolarFix Voice. Verifico la telemetría de ${siteId}: la red marca ${voltage}. ¿El interruptor exterior está encendido?`,
      },
      {
        speaker: 'Caller',
        style: 'relieved',
        text: 'Sí, está encendido y la tapa está cerrada como me indicaste.',
      },
      {
        speaker: 'SolarFix',
        style: 'reassuring',
        text: `Perfecto. ${session.summary || 'Confirmé la recuperación remota del sistema y evité el envío de un técnico.'}`,
      },
    ];
  }

  if (lang === 'DE') {
    return [
      {
        speaker: 'Caller',
        style: 'slightly concerned',
        text: `Guten Tag, hier ist ${session.callerName}. Mein ${inverter} an Standort ${siteId} meldet eine Störung.`,
      },
      {
        speaker: 'SolarFix',
        style: 'calm and professional',
        text: `Willkommen bei SolarFix Voice. Ich sehe die Live-Daten für ${siteId} mit ${voltage} Netzspannung. Bitte lassen Sie das Gehäuse geschlossen.`,
      },
      {
        speaker: 'Caller',
        style: 'cooperative',
        text: 'Verstanden, alles bleibt geschlossen. Können Sie die Kommunikation prüfen?',
      },
      {
        speaker: 'SolarFix',
        style: 'reassuring',
        text: `Erledigt. ${session.summary || 'Der Wechselrichter ist wieder stabil online und ein Vor-Ort-Einsatz war nicht nötig.'}`,
      },
    ];
  }

  if (lang === 'PT') {
    return [
      {
        speaker: 'Caller',
        style: 'concerned',
        text: `Olá, aqui é ${session.callerName}. Meu sistema ${inverter} no local ${siteId} apresentou o alerta ${fault}.`,
      },
      {
        speaker: 'SolarFix',
        style: 'calm and clear',
        text: `Obrigado por ligar para a SolarFix Voice. Conferi ${siteId} e a tensão está em ${voltage}. Vou registrar e acionar o suporte seguro.`,
      },
      {
        speaker: 'Caller',
        style: 'cooperative',
        text: 'Certo, mantive o equipamento fechado por segurança.',
      },
      {
        speaker: 'SolarFix',
        style: 'reassuring',
        text: `Perfeito. ${session.summary || 'Diagnóstico concluído com segurança e resumo enviado ao cliente.'}`,
      },
    ];
  }

  if (lang === 'HI') {
    return [
      {
        speaker: 'Caller',
        style: 'concerned',
        text: `Namaste, main ${session.callerName} bol raha hoon. Site ${siteId} ke ${inverter} par fault alert aa raha hai.`,
      },
      {
        speaker: 'SolarFix',
        style: 'calm and helpful',
        text: `SolarFix Voice mein swagat hai. Maine ${siteId} ka telemetry check kiya hai, grid ${voltage} par hai. Kripya enclosure band rakhein.`,
      },
      {
        speaker: 'Caller',
        style: 'cooperative',
        text: 'Theek hai, sab surakshit aur band hai.',
      },
      {
        speaker: 'SolarFix',
        style: 'reassuring',
        text: `Dhanyavaad. ${session.summary || 'Remote check poora ho gaya hai aur technician dispatch update bhej diya gaya hai.'}`,
      },
    ];
  }

  return [
    {
      speaker: 'Caller',
      style: 'slightly concerned',
      text: `Hi, this is ${session.callerName} calling about site ${siteId}. My ${inverter} is reporting a fault and I wanted to check if it is safe.`,
    },
    {
      speaker: 'SolarFix',
      style: 'calm and professional',
      text: `Thanks for calling SolarFix Voice. I pulled live telemetry for ${siteId} — grid voltage is ${voltage}. Please keep all inverter covers closed while I run diagnostics.`,
    },
    {
      speaker: 'Caller',
      style: 'cooperative',
      text: 'Got it, I am standing back and leaving the panel closed. What did you find?',
    },
    {
      speaker: 'SolarFix',
      style: 'reassuring',
      text: `${session.summary || `Completed triage for ${siteId} and confirmed safe next steps.`} I also sent a summary recap to your phone.`,
    },
  ];
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'SolarFix Voice Global',
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  app.get('/api/state', (_req, res) => {
    res.json(getOperationalState());
  });

  app.get('/api/analytics', (req, res) => {
    const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : 'EPC-ALL';
    res.json(computeAnalytics(tenantId));
  });

  app.get('/api/export/sqlite-schema', (_req, res) => {
    const sql = buildSqliteExportSql();
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="solarfix_sqlite_schema.sql"');
    res.send(sql);
  });

  // Upload real dual-channel call recording WAV + waveform peaks from browser Live Call Desk
  app.post('/api/recordings/:callId', (req, res) => {
    const { callId } = req.params;
    if (!isValidCallId(callId)) {
      res.status(400).json({ error: 'Invalid call ID.' });
      return;
    }

    const { audioBase64, durationSec, waveformPeaks, callerPeaks, agentPeaks, transcript } =
      (req.body ?? {}) as {
        audioBase64?: string;
        durationSec?: number;
        waveformPeaks?: number[];
        callerPeaks?: number[];
        agentPeaks?: number[];
        transcript?: CallTranscriptEntry[];
      };

    if (!audioBase64 || typeof audioBase64 !== 'string') {
      res.status(400).json({ error: 'audioBase64 WAV payload is required.' });
      return;
    }

    const cleanBase64 = audioBase64.replace(/^data:audio\/[\w.+-]+;base64,/, '');
    const wavBuffer = Buffer.from(cleanBase64, 'base64');
    if (wavBuffer.length > 20 * 1024 * 1024) {
      res.status(413).json({ error: 'Recording exceeds 20MB limit.' });
      return;
    }
    if (!isValidWavBuffer(wavBuffer)) {
      res.status(400).json({ error: 'Invalid WAV audio payload.' });
      return;
    }

    ensureRecordingsDir();
    const filePath = getRecordingFilePath(callId);
    fs.writeFileSync(filePath, wavBuffer);

    const fallback = extractWavPeaks(wavBuffer, 72);
    const recordingUrl = `/api/recordings/${encodeURIComponent(callId)}.wav`;
    const cleanTranscript = Array.isArray(transcript)
      ? transcript
          .filter((t) => t && (t.role === 'caller' || t.role === 'agent' || t.role === 'tool'))
          .slice(0, 60)
          .map((t) => ({
            role: t.role,
            text: String(t.text || '').slice(0, 800),
            timestamp: String(t.timestamp || ''),
          }))
      : undefined;

    let session = state.callSessions.find((c) => c.id === callId);
    if (!session) {
      session = {
        id: callId,
        tenantId: 'EPC-NA',
        startedAt: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
        callerName: 'Live Browser Caller',
        siteId: 'Pending',
        language: 'EN',
        channel: 'browser_live',
        outcome: 'resolved_remotely',
        durationSec: Math.max(1, Number(durationSec) || fallback.durationSec),
        estimatedSavingsLabel: 'Recorded session',
        summary: 'Completed Gemini Live voice session with dual-speaker recording.',
      };
      state.callSessions = [session, ...state.callSessions];
    }

    session.recordingAvailable = true;
    session.recordingUrl = recordingUrl;
    session.recordingFormat = 'audio/wav';
    session.recordingSource = 'live_capture';
    session.durationSec = Math.max(1, Number(durationSec) || fallback.durationSec);
    session.waveformPeaks = sanitizePeaks(waveformPeaks, 72) ?? fallback.peaks;
    session.callerPeaks = sanitizePeaks(callerPeaks, 72);
    session.agentPeaks = sanitizePeaks(agentPeaks, 72);
    if (cleanTranscript && cleanTranscript.length > 0) {
      session.transcript = cleanTranscript;
    }

    broadcastState();
    res.json({ ok: true, session, state: getOperationalState() });
  });

  // Stream stored WAV call recording with HTTP Range request support for timeline scrubbing
  app.get('/api/recordings/:callId.wav', (req, res) => {
    const { callId } = req.params;
    if (!isValidCallId(callId)) {
      res.status(400).json({ error: 'Invalid call ID.' });
      return;
    }

    const filePath = getRecordingFilePath(callId);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Recording not found.' });
      return;
    }

    const stat = fs.statSync(filePath);
    const totalSize = stat.size;
    const range = req.headers.range;

    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-cache');

    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Number.parseInt(match[2], 10) : totalSize - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }
      const clampedEnd = Math.min(end, totalSize - 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${clampedEnd}/${totalSize}`);
      res.setHeader('Content-Length', clampedEnd - start + 1);
      fs.createReadStream(filePath, { start, end: clampedEnd }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', totalSize);
    fs.createReadStream(filePath).pipe(res);
  });

  // Synthesize realistic dual-speaker WAV replay for completed demo/seeded sessions via Gemini 3.8 Flash TTS
  app.post('/api/recordings/:callId/generate-replay', async (req, res) => {
    const { callId } = req.params;
    if (!isValidCallId(callId)) {
      res.status(400).json({ error: 'Invalid call ID.' });
      return;
    }

    const session = state.callSessions.find((c) => c.id === callId);
    if (!session) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }

    const filePath = getRecordingFilePath(callId);
    if (session.recordingAvailable && fs.existsSync(filePath)) {
      res.json({ ok: true, cached: true, session, state: getOperationalState() });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    try {
      const site = state.sites.find((s) => s.siteId === session.siteId);
      const dialogue = buildReplayDialogue(session, site);
      const callerVoice =
        site?.customerName === 'Elena Rostova' ||
        site?.customerName === 'Sofia Mendoza' ||
        site?.customerName === 'Priya Nair'
          ? 'Kore'
          : 'Puck';

      const interaction = (await audioAi.interactions.create({
        model: 'gemini-3.8-flash-tts',
        input: dialogue.map((turn) => ({
          type: 'text',
          text: turn.text,
          annotations: [
            {
              type: 'speech_metadata',
              speaker: turn.speaker,
              style: turn.style,
            },
          ],
        })),
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: {
            speakers: [
              { speaker: 'Caller', voice: callerVoice },
              { speaker: 'SolarFix', voice: 'Zephyr' },
            ],
          },
        },
        store: false,
      } as never)) as {
        output_audio?: { data?: string; mime_type?: string };
        outputs?: Array<{ type?: string; data?: string; mime_type?: string }>;
      };

      const base64Audio =
        interaction.output_audio?.data ||
        interaction.outputs?.find((o) => o.type === 'audio' && o.data)?.data;

      if (!base64Audio) {
        res.status(502).json({ error: 'TTS model returned no audio data.' });
        return;
      }

      const wavBuffer = Buffer.from(base64Audio, 'base64');
      if (!isValidWavBuffer(wavBuffer)) {
        res.status(502).json({ error: 'TTS model returned invalid WAV audio.' });
        return;
      }

      ensureRecordingsDir();
      fs.writeFileSync(filePath, wavBuffer);

      const { peaks, durationSec } = extractWavPeaks(wavBuffer, 72);
      session.recordingAvailable = true;
      session.recordingUrl = `/api/recordings/${encodeURIComponent(callId)}.wav`;
      session.recordingFormat = 'audio/wav';
      session.recordingSource = 'tts_replay';
      session.waveformPeaks = peaks;
      session.durationSec = durationSec;

      // Distribute synthetic speaker-lane peak envelopes for clear dual-tone waveform visualization
      const segSize = Math.max(1, Math.floor(peaks.length / dialogue.length));
      session.callerPeaks = peaks.map((p, idx) => {
        const turnIdx = Math.min(dialogue.length - 1, Math.floor(idx / segSize));
        return dialogue[turnIdx].speaker === 'Caller' ? p : 0.03;
      });
      session.agentPeaks = peaks.map((p, idx) => {
        const turnIdx = Math.min(dialogue.length - 1, Math.floor(idx / segSize));
        return dialogue[turnIdx].speaker === 'SolarFix' ? p : 0.03;
      });

      if (!session.transcript || session.transcript.length === 0) {
        const totalWords = dialogue.reduce((sum, t) => sum + Math.max(4, t.text.split(/\s+/).length), 0);
        let cursorSec = 0;
        session.transcript = dialogue.map((turn) => {
          const share = Math.max(4, turn.text.split(/\s+/).length) / totalWords;
          const segDur = Math.max(2, share * durationSec);
          const startSec = Number(cursorSec.toFixed(1));
          const endSec = Number(Math.min(durationSec, cursorSec + segDur).toFixed(1));
          cursorSec = Math.min(durationSec, cursorSec + segDur);
          const mm = String(Math.floor(startSec / 60)).padStart(2, '0');
          const ss = String(Math.floor(startSec % 60)).padStart(2, '0');
          return {
            role: turn.speaker === 'Caller' ? 'caller' : 'agent',
            text: turn.text,
            timestamp: `${mm}:${ss}`,
            startSec,
            endSec,
          };
        });
      }

      broadcastState();
      res.json({ ok: true, cached: false, session, state: getOperationalState() });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to generate replay audio.';
      res.status(500).json({ error: message });
    }
  });

  // Translate any call recording's dialogue into English and synthesize playable dual-speaker English WAV
  app.post('/api/recordings/:callId/translate-english', async (req, res) => {
    const { callId } = req.params;
    if (!isValidCallId(callId)) {
      res.status(400).json({ error: 'Invalid call ID.' });
      return;
    }

    const session = state.callSessions.find((c) => c.id === callId);
    if (!session) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }

    const englishId = `${callId}-en`;
    const englishFilePath = getRecordingFilePath(englishId);
    if (session.englishRecordingAvailable && fs.existsSync(englishFilePath)) {
      res.json({ ok: true, cached: true, session, state: getOperationalState() });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    try {
      const site = state.sites.find((s) => s.siteId === session.siteId);
      const sourceTurns =
        session.transcript && session.transcript.filter((t) => t.role === 'caller' || t.role === 'agent').length >= 2
          ? session.transcript
              .filter((t) => t.role === 'caller' || t.role === 'agent')
              .slice(0, 6)
              .map((t) => ({
                speaker: (t.role === 'caller' ? 'Caller' : 'SolarFix') as 'Caller' | 'SolarFix',
                text: t.text,
              }))
          : buildReplayDialogue(session, site).map((t) => ({ speaker: t.speaker, text: t.text }));

      const translateRes = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Translate each solar support call turn into clear, natural English. Preserve all solar site IDs, fault codes (E-031, B-114, G-202), voltages, and technical accuracy.\n\nTurns:\n${JSON.stringify(sourceTurns)}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              turns: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    speaker: { type: Type.STRING },
                    text: { type: Type.STRING },
                  },
                  required: ['speaker', 'text'],
                },
              },
            },
            required: ['turns'],
          },
        },
      });

      const parsed = JSON.parse((translateRes.text ?? '{}').trim()) as {
        turns?: Array<{ speaker: string; text: string }>;
      };
      const englishTurns = (parsed.turns && parsed.turns.length > 0 ? parsed.turns : sourceTurns).map(
        (t, idx) => ({
          speaker: (t.speaker === 'Caller' || sourceTurns[idx]?.speaker === 'Caller'
            ? 'Caller'
            : 'SolarFix') as 'Caller' | 'SolarFix',
          text: String(t.text || '').trim().slice(0, 260),
        })
      );

      const callerVoice =
        site?.customerName === 'Elena Rostova' ||
        site?.customerName === 'Sofía Morales'
          ? 'Kore'
          : 'Puck';

      const interaction = (await audioAi.interactions.create({
        model: 'gemini-3.8-flash-tts',
        input: englishTurns.map((turn) => ({
          type: 'text',
          text: turn.text,
          annotations: [
            {
              type: 'speech_metadata',
              speaker: turn.speaker,
              style: turn.speaker === 'Caller' ? 'natural' : 'calm and professional',
            },
          ],
        })),
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: {
            speakers: [
              { speaker: 'Caller', voice: callerVoice },
              { speaker: 'SolarFix', voice: 'Zephyr' },
            ],
          },
        },
        store: false,
      } as never)) as {
        output_audio?: { data?: string };
        outputs?: Array<{ type?: string; data?: string }>;
      };

      const base64Audio =
        interaction.output_audio?.data ||
        interaction.outputs?.find((o) => o.type === 'audio' && o.data)?.data;
      if (!base64Audio) {
        res.status(502).json({ error: 'TTS model returned no English audio.' });
        return;
      }

      const wavBuffer = Buffer.from(base64Audio, 'base64');
      if (!isValidWavBuffer(wavBuffer)) {
        res.status(502).json({ error: 'TTS model returned invalid English WAV audio.' });
        return;
      }

      ensureRecordingsDir();
      fs.writeFileSync(englishFilePath, wavBuffer);

      const { peaks, durationSec } = extractWavPeaks(wavBuffer, 72);
      const totalWords = englishTurns.reduce((sum, t) => sum + Math.max(4, t.text.split(/\s+/).length), 0);
      let cursorSec = 0;
      const timedTranscript: CallTranscriptEntry[] = englishTurns.map((turn) => {
        const share = Math.max(4, turn.text.split(/\s+/).length) / totalWords;
        const segDur = Math.max(2, share * durationSec);
        const startSec = Number(cursorSec.toFixed(1));
        const endSec = Number(Math.min(durationSec, cursorSec + segDur).toFixed(1));
        cursorSec = Math.min(durationSec, cursorSec + segDur);
        const mm = String(Math.floor(startSec / 60)).padStart(2, '0');
        const ss = String(Math.floor(startSec % 60)).padStart(2, '0');
        return {
          role: turn.speaker === 'Caller' ? 'caller' : 'agent',
          text: turn.text,
          timestamp: `${mm}:${ss}`,
          startSec,
          endSec,
        };
      });

      session.englishRecordingAvailable = true;
      session.englishRecordingUrl = `/api/recordings/${encodeURIComponent(englishId)}.wav`;
      session.englishWaveformPeaks = peaks;
      session.englishTranscript = timedTranscript;

      broadcastState();
      res.json({ ok: true, cached: false, session, state: getOperationalState() });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to generate English audio replay.',
      });
    }
  });

  // NEC / IEC Safety Compliance QA Audit & Waveform Sentiment/Risk Markers
  app.post('/api/recordings/:callId/qa-audit', async (req, res) => {
    const { callId } = req.params;
    if (!isValidCallId(callId)) {
      res.status(400).json({ error: 'Invalid call ID.' });
      return;
    }

    const session = state.callSessions.find((c) => c.id === callId);
    if (!session) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    try {
      const site = state.sites.find((s) => s.siteId === session.siteId);
      const fault = site?.activeFaultCode ? FAULT_CATALOG[site.activeFaultCode] : null;
      const duration = Math.max(10, session.durationSec || 40);
      const transcriptText =
        session.transcript && session.transcript.length > 0
          ? session.transcript
              .map((t) => `[${t.timestamp || '00:00'}] ${t.role.toUpperCase()}: ${t.text}`)
              .join('\n')
          : `Summary: ${session.summary}. Outcome: ${session.outcome}. Site: ${session.siteId}.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Audit this solar support call for NEC 690 / IEC 62109 safety compliance, caller sentiment, and key timestamped waveform moments.

Session: ${session.id} · Duration: ${duration}s · Channel: ${session.channel} · Outcome: ${session.outcome} · Language: ${session.language}
Site Telemetry: ${site ? `${site.siteId} ${site.inverterBrand} ${site.inverterModel}, ${site.gridStandard}, fault=${site.activeFaultCode ?? 'none'}, grid=${site.gridVoltageV}V, soc=${site.batterySocPct}%` : session.siteId}
Applicable Standard: ${fault?.iecOrNecRule ?? 'IEEE 1547 / NEC 690 / IEC 62109'}
Recording Consent Policy Enabled: ${state.compliance.announceRecordingConsent}

Transcript:
${transcriptText}

Provide:
- overallScore (0-100 integer)
- necIecCompliant (boolean)
- sentiment ("calm" | "concerned" | "urgent" | "satisfied")
- summary (1 crisp sentence)
- checks: exactly 4 items with rule, status ("pass" | "warn" | "fail"), note
- markers: 3 timestamped moments strictly within 0 to ${duration} seconds with timeSec (number), label (short 2-4 words), kind ("positive" | "neutral" | "concerned" | "risk"), detail (1 short sentence).`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              overallScore: { type: Type.INTEGER },
              necIecCompliant: { type: Type.BOOLEAN },
              sentiment: { type: Type.STRING },
              summary: { type: Type.STRING },
              checks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    rule: { type: Type.STRING },
                    status: { type: Type.STRING },
                    note: { type: Type.STRING },
                  },
                  required: ['rule', 'status', 'note'],
                },
              },
              markers: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    timeSec: { type: Type.NUMBER },
                    label: { type: Type.STRING },
                    kind: { type: Type.STRING },
                    detail: { type: Type.STRING },
                  },
                  required: ['timeSec', 'label', 'kind', 'detail'],
                },
              },
            },
            required: ['overallScore', 'necIecCompliant', 'sentiment', 'summary', 'checks', 'markers'],
          },
        },
      });

      const raw = JSON.parse((response.text ?? '{}').trim()) as {
        overallScore?: number;
        necIecCompliant?: boolean;
        sentiment?: string;
        summary?: string;
        checks?: Array<{ rule: string; status: string; note: string }>;
        markers?: Array<{ timeSec: number; label: string; kind: string; detail: string }>;
      };

      const validSentiment: CallQaAudit['sentiment'] =
        raw.sentiment === 'calm' ||
        raw.sentiment === 'concerned' ||
        raw.sentiment === 'urgent' ||
        raw.sentiment === 'satisfied'
          ? raw.sentiment
          : 'calm';

      const checks: CallSafetyCheck[] = (raw.checks ?? []).slice(0, 5).map((ch) => ({
        rule: String(ch.rule || 'Safety Gate'),
        status:
          ch.status === 'pass' || ch.status === 'warn' || ch.status === 'fail' ? ch.status : 'pass',
        note: String(ch.note || ''),
      }));

      const markers: CallWaveformMarker[] = (raw.markers ?? []).slice(0, 5).map((m, idx) => ({
        id: `MK-${idx + 1}`,
        timeSec: Math.max(0, Math.min(duration - 1, Number(m.timeSec) || 0)),
        label: String(m.label || 'Key moment').slice(0, 32),
        kind:
          m.kind === 'positive' ||
          m.kind === 'neutral' ||
          m.kind === 'concerned' ||
          m.kind === 'risk'
            ? m.kind
            : 'neutral',
        detail: String(m.detail || '').slice(0, 160),
      }));

      const qaAudit: CallQaAudit = {
        overallScore: Math.max(0, Math.min(100, Math.round(Number(raw.overallScore) || 92))),
        necIecCompliant: Boolean(raw.necIecCompliant ?? true),
        sentiment: validSentiment,
        summary: String(raw.summary || 'Safety and resolution protocol verified.'),
        checks,
        markers: markers.sort((a, b) => a.timeSec - b.timeSec),
        auditedAt: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
      };

      session.qaAudit = qaAudit;
      broadcastState();
      res.json({ ok: true, qaAudit, session, state: getOperationalState() });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to run safety QA audit.',
      });
    }
  });

  // Homeowner Post-Call SMS Recap Deliverable
  app.post('/api/recordings/:callId/sms-recap', async (req, res) => {
    const { callId } = req.params;
    if (!isValidCallId(callId)) {
      res.status(400).json({ error: 'Invalid call ID.' });
      return;
    }

    const session = state.callSessions.find((c) => c.id === callId);
    if (!session) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    try {
      const site = state.sites.find((s) => s.siteId === session.siteId);
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Compose a concise post-call SMS recap (max 300 characters) for homeowner ${session.callerName} in language code ${session.language} regarding site ${session.siteId} (${site ? `${site.inverterBrand} ${site.inverterModel}` : 'solar inverter'}). Outcome: ${session.outcome}. Summary: ${session.summary}. Include safety reassurance (keep covers closed) and next step or ticket confirmation. Also provide a 1-sentence English summary.`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              message: { type: Type.STRING },
              englishSummary: { type: Type.STRING },
            },
            required: ['message', 'englishSummary'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        message?: string;
        englishSummary?: string;
      };

      const smsRecap: HomeownerSmsRecap = {
        id: `SMS-${Math.floor(4000 + Math.random() * 5999)}`,
        sentAt: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
        recipientPhone: site?.phone ?? 'On file',
        language: session.language,
        message: String(
          parsed.message ||
            `SolarFix Voice recap for ${session.siteId}: ${session.summary} Keep inverter covers closed.`
        ),
        englishSummary: String(parsed.englishSummary || session.summary),
        deliveryStatus: 'sent',
      };

      session.smsRecap = smsRecap;
      state.toolLogs = [
        {
          id: `TOOL-${Date.now()}`,
          timestamp: new Date().toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
          toolName: 'send_caller_sms_summary',
          args: { callId: session.id, siteId: session.siteId, phone: smsRecap.recipientPhone },
          resultSummary: `Post-call SMS ${smsRecap.id} delivered (${smsRecap.language}) to ${smsRecap.recipientPhone}`,
          latencyMs: 36,
        },
        ...state.toolLogs,
      ].slice(0, 50);

      broadcastState();
      res.json({ ok: true, smsRecap, session, state: getOperationalState() });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to send homeowner SMS recap.',
      });
    }
  });

  // Live Storm-Surge Outage Queue & Triage Prioritization
  app.get('/api/storm-surge', (_req, res) => {
    res.json({
      stormSurge: state.stormSurge,
      priorityQueue: computeStormPriorityQueue(state.sites),
    });
  });

  app.post('/api/storm-surge/trigger', (req, res) => {
    const preset = String(req.body?.preset || 'global');
    const stormMeta: Record<string, { name: string; region: StormOutageState['region'] }> = {
      na: { name: 'Southwest Heatwave Grid Surge', region: 'NA' },
      eu: { name: 'Alpine Windstorm Voltage Event', region: 'EU' },
      global: { name: 'Multi-Region Grid Disturbance', region: 'ALL' },
    };
    const meta = stormMeta[preset] ?? stormMeta.global;
    let affectedCount = 0;

    for (const s of state.sites) {
      const inRegion = meta.region === 'ALL' || s.region === meta.region;
      if (!inRegion) continue;
      affectedCount += 1;

      if (s.siteId === 'SF-1042') {
        s.activeFaultCode = 'E-031';
        s.status = 'fault';
        s.gridVoltageV = 261.4;
        s.batterySocPct = 18;
        s.offlineHours = 4.5;
      } else if (s.siteId === 'SF-2088') {
        s.activeFaultCode = 'B-114';
        s.status = 'fault';
        s.batterySocPct = 9;
        s.dcString1V = 0;
        s.offlineHours = 5.2;
      } else if (s.siteId === 'DE-5012') {
        s.activeFaultCode = 'E-031';
        s.status = 'fault';
        s.gridVoltageV = 259.1;
        s.batterySocPct = 24;
        s.offlineHours = 3.6;
      } else if (s.siteId === 'ES-6104') {
        s.activeFaultCode = 'G-202';
        s.status = 'warning';
        s.batterySocPct = 35;
        s.offlineHours = 2.8;
      } else if (s.siteId === 'SF-3190') {
        s.activeFaultCode = 'E-031';
        s.status = 'fault';
        s.gridVoltageV = 255.8;
        s.batterySocPct = 42;
        s.offlineHours = 2.3;
      } else if (s.siteId === 'IN-7220') {
        s.activeFaultCode = 'G-202';
        s.status = 'warning';
        s.batterySocPct = 29;
        s.offlineHours = 1.9;
      }
      s.lastTelemetryAt = 'Just now';
    }

    state.stormSurge = {
      active: true,
      stormName: meta.name,
      region: meta.region,
      triggeredAt: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
      affectedCount,
    };

    state.toolLogs = [
      {
        id: `TOOL-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        toolName: 'storm_surge_detector',
        args: { preset, region: meta.region, affectedCount },
        resultSummary: `Activated "${meta.name}" — ${affectedCount} sites ranked by battery depletion & NEC fault severity`,
        latencyMs: 22,
      },
      ...state.toolLogs,
    ].slice(0, 50);

    broadcastState();
    res.json({
      ok: true,
      stormSurge: state.stormSurge,
      priorityQueue: computeStormPriorityQueue(state.sites),
      state: getOperationalState(),
    });
  });

  app.post('/api/storm-surge/dispatch-wave', (req, res) => {
    const count = Math.max(1, Math.min(5, Number(req.body?.count) || 3));
    const queue = computeStormPriorityQueue(state.sites).slice(0, count);
    const createdCalls: CallSessionRecord[] = [];
    const nowLabel = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

    for (const item of queue) {
      const s = item.site;
      const callRecord: CallSessionRecord = {
        id: `SURGE-${Math.floor(100 + Math.random() * 899)}`,
        tenantId: s.tenantId,
        startedAt: nowLabel,
        callerName: s.customerName,
        siteId: s.siteId,
        language: s.preferredLanguage.toUpperCase(),
        channel: 'proactive_outbound',
        outcome: s.activeFaultCode === 'B-114' ? 'dispatched' : 'resolved_remotely',
        durationSec: s.activeFaultCode === 'B-114' ? 84 : 62,
        estimatedSavingsLabel:
          s.activeFaultCode === 'B-114' ? 'Urgent HV tech queued' : '$240 truck roll avoided',
        summary: `Storm triage wave (score ${item.priorityScore}/100): ${item.reasons[0] ?? 'Proactive outreach completed'}.`,
      };
      state.callSessions = [callRecord, ...state.callSessions];
      createdCalls.push(callRecord);

      if (s.activeFaultCode !== 'B-114') {
        s.activeFaultCode = null;
        s.status = 'online';
        s.gridVoltageV = s.region === 'NA' ? 240.0 : 230.2;
        s.offlineHours = 0;
        s.lastTelemetryAt = 'Just now';
      }
    }

    state.toolLogs = [
      {
        id: `TOOL-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        toolName: 'storm_proactive_wave',
        args: { count: createdCalls.length, sites: queue.map((q) => q.site.siteId) },
        resultSummary: `Placed ${createdCalls.length} prioritized outbound voice calls during storm surge`,
        latencyMs: 54,
      },
      ...state.toolLogs,
    ].slice(0, 50);

    broadcastState();
    res.json({
      ok: true,
      dispatched: createdCalls.length,
      createdCalls,
      priorityQueue: computeStormPriorityQueue(state.sites),
      state: getOperationalState(),
    });
  });

  app.post('/api/storm-surge/clear', (_req, res) => {
    state.sites = structuredClone(INITIAL_SOLAR_SITES);
    state.stormSurge = { ...DEFAULT_STORM_SURGE };
    broadcastState();
    res.json({
      ok: true,
      stormSurge: state.stormSurge,
      priorityQueue: computeStormPriorityQueue(state.sites),
      state: getOperationalState(),
    });
  });

  app.post('/api/reset-demo', (_req, res) => {
    state = defaultState();
    broadcastState();
    res.json({ ok: true, state: getOperationalState() });
  });

  app.post('/api/tickets', (req, res) => {
    const {
      tenantId,
      siteId,
      customerName,
      phone,
      faultCode,
      issueSummary,
      priority,
      assignedTechnician,
      scheduledWindow,
    } = req.body;
    const newTicket: DispatchTicket = {
      id: `TKT-${Math.floor(9100 + Math.random() * 899)}`,
      tenantId: tenantId || 'EPC-NA',
      siteId: siteId || 'SF-1042',
      customerName: customerName || 'Walk-in Caller',
      phone: phone || 'On file',
      faultCode: faultCode || 'MANUAL',
      issueSummary: issueSummary || 'Operator scheduled field check',
      priority: priority || 'standard',
      status: 'scheduled',
      assignedTechnician: assignedTechnician || 'Maya Lin (Master Solar Tech)',
      scheduledWindow: scheduledWindow || 'Tomorrow 9:00 AM - 11:00 AM',
      warrantyCovered: true,
      createdAt: 'Just now',
      channel: 'operator',
    };
    state.tickets = [newTicket, ...state.tickets];
    broadcastState();
    res.json({ ticket: newTicket });
  });

  app.patch('/api/tickets/:id', (req, res) => {
    const { id } = req.params;
    const { status } = req.body;
    const target = state.tickets.find((t) => t.id === id);
    if (!target) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }
    if (
      status === 'scheduled' ||
      status === 'in_triage' ||
      status === 'resolved_by_voice' ||
      status === 'completed'
    ) {
      target.status = status;
      if (status === 'completed' && !target.completedAt) {
        target.completedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
    }
    broadcastState();
    res.json({ ticket: target });
  });

  // Field Technician Sign-Off & Ticket Completion Loop
  app.post('/api/tickets/:id/complete', (req, res) => {
    const { id } = req.params;
    const { resolutionNotes, partsUsed, safetyVerified, completionPhotoDataUrl } = req.body as {
      resolutionNotes?: string;
      partsUsed?: string;
      safetyVerified?: boolean;
      completionPhotoDataUrl?: string;
    };
    const target = state.tickets.find((t) => t.id === id);
    if (!target) {
      res.status(404).json({ error: 'Ticket not found' });
      return;
    }

    let safePhoto: string | undefined;
    if (typeof completionPhotoDataUrl === 'string' && completionPhotoDataUrl.length > 0) {
      const validMime = /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(completionPhotoDataUrl);
      if (!validMime || completionPhotoDataUrl.length > 2_000_000) {
        res.status(400).json({ error: 'Completion photo must be PNG, JPEG, or WebP under 1.5 MB.' });
        return;
      }
      safePhoto = completionPhotoDataUrl;
    }

    target.status = 'completed';
    target.resolutionNotes = (resolutionNotes || 'On-site inspection and repair verified.').trim();
    target.partsUsed = (partsUsed || 'No replacement hardware required').trim();
    target.safetyVerified = Boolean(safetyVerified);
    target.completedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (safePhoto) {
      target.completionPhotoDataUrl = safePhoto;
    }

    // Bring linked site back online if completed with safety verification
    const site = state.sites.find((s) => s.siteId === target.siteId);
    if (site && target.safetyVerified) {
      const tenant = EPC_TENANTS.find((t) => t.tenantId === site.tenantId) ?? EPC_TENANTS[0];
      site.activeFaultCode = null;
      site.status = 'online';
      site.gridVoltageV = tenant.nominalVoltageV;
      site.offlineHours = 0;
      site.lastTelemetryAt = 'Just now (post-repair)';
    }

    state.toolLogs = [
      {
        id: `log-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString(),
        toolName: 'field_tech_signoff',
        args: { ticketId: target.id, siteId: target.siteId, safetyVerified: target.safetyVerified },
        resultSummary: `Closed ${target.id} — ${target.siteId} ${target.safetyVerified ? 'restored online' : 'awaiting safety sign-off'}.`,
        latencyMs: 64,
      },
      ...state.toolLogs,
    ];
    broadcastState();
    res.json({ ok: true, ticket: target, state: getOperationalState() });
  });

  // Predictive Failure Risk Scoring endpoint
  app.get('/api/predictive-risks', (_req, res) => {
    res.json({ predictiveRisks: computePredictiveRiskScores(state.sites, state.tickets) });
  });

  // Multi-Caller Switchboard Queue Simulation endpoints
  app.get('/api/switchboard', (_req, res) => {
    res.json({ switchboardQueue: state.switchboardQueue });
  });

  app.post('/api/switchboard/simulate', (req, res) => {
    const mode = String(req.body?.mode || 'wave');
    if (mode === 'single') {
      const site = state.sites[Math.floor(Math.random() * state.sites.length)];
      const faults = ['E-031', 'G-202', 'B-114'] as const;
      const faultCode = site.activeFaultCode || faults[Math.floor(Math.random() * faults.length)];
      const urgency = faultCode === 'B-114' ? 'critical' : faultCode === 'E-031' ? 'high' : 'standard';
      state.switchboardQueue = [
        {
          id: `SW-${Date.now().toString().slice(-4)}`,
          siteId: site.siteId,
          tenantId: site.tenantId,
          callerName: site.customerName,
          language: site.preferredLanguage.toUpperCase(),
          channel: faultCode === 'G-202' ? 'twilio_whatsapp' : 'twilio_pstn',
          faultCode,
          urgency,
          waitSec: Math.floor(4 + Math.random() * 20),
          status: 'queued',
          summary: `Inbound ${faultCode} alert detected on ${site.inverterBrand} inverter.`,
        },
        ...state.switchboardQueue,
      ];
    } else {
      state.switchboardQueue = buildSwitchboardWave(state.sites);
    }
    broadcastState();
    res.json({ ok: true, switchboardQueue: state.switchboardQueue, state: getOperationalState() });
  });

  app.post('/api/switchboard/:callerId/action', (req, res) => {
    const { callerId } = req.params;
    const action = String(req.body?.action || 'auto_triage');
    const caller = state.switchboardQueue.find((c) => c.id === callerId);
    if (!caller) {
      res.status(404).json({ error: 'Switchboard caller not found' });
      return;
    }

    if (action === 'escalate') {
      caller.status = 'escalated_human';
      caller.aiNote = 'Warm-transferred to human lead with live translation & AI whisper brief.';
      const existingHandoff = state.handoffs.find((h) => h.siteId === caller.siteId);
      if (!existingHandoff) {
        state.handoffs = [
          {
            id: `HO-${Math.floor(100 + Math.random() * 899)}`,
            createdAt: 'Just now',
            siteId: caller.siteId,
            customerName: caller.callerName,
            assignedEngineer: 'Maya Lin',
            headline: `Switchboard escalation: ${caller.faultCode} (${caller.language})`,
            callerSentiment: caller.urgency === 'critical' ? 'urgent' : 'concerned',
            callerLanguage: (caller.language.toLowerCase() as HandoffBrief['callerLanguage']) || 'en',
            dispatcherLanguage: 'en',
            keyFacts: [`Queued from live switchboard (${caller.waitSec}s wait)`, caller.summary],
            alreadyAttempted: ['Initial AI voice triage & safety screen'],
            recommendedOpeningCallerLang: `Hello ${caller.callerName}, I have your ${caller.faultCode} diagnostics ready.`,
            recommendedOpeningEnglish: `Hello ${caller.callerName}, I have your ${caller.faultCode} diagnostics ready.`,
            safetyWarning: caller.faultCode === 'B-114' ? 'Enforce NEC 690.11 lockout — no remote reset.' : 'Standard AC disconnect safety applies.',
            dispatchDecision: caller.faultCode === 'B-114' ? 'Certified technician required.' : 'Remote resolution possible.',
            status: 'whispering',
            transcriptExcerpt: caller.summary,
          },
          ...state.handoffs,
        ];
      }
    } else if (action === 'dispatch' || (action === 'auto_triage' && caller.faultCode === 'B-114')) {
      caller.status = 'dispatched';
      caller.aiNote =
        caller.faultCode === 'B-114'
          ? 'NEC 690.11 safety gate blocked remote reset — urgent tech ticket created.'
          : 'Dispatched certified solar technician via switchboard rule.';
      state.tickets = [
        {
          id: `TKT-${Math.floor(9100 + Math.random() * 899)}`,
          tenantId: caller.tenantId,
          siteId: caller.siteId,
          customerName: caller.callerName,
          phone: 'On file',
          faultCode: caller.faultCode,
          issueSummary: `${caller.summary} (Auto-routed from multi-caller switchboard)`,
          priority: caller.urgency === 'critical' ? 'urgent' : 'standard',
          status: 'scheduled',
          assignedTechnician: 'Maya Lin (Master Solar Tech)',
          scheduledWindow: 'Today 2:00 PM - 4:00 PM',
          warrantyCovered: true,
          createdAt: 'Just now',
          channel: caller.channel === 'twilio_whatsapp' ? 'twilio_whatsapp' : 'twilio_pstn',
        },
        ...state.tickets,
      ];
    } else {
      caller.status = 'resolved_by_ai';
      caller.aiNote = `Resolved remotely in ${caller.language} — cleared ${caller.faultCode}, saved truck roll.`;
      state.callSessions = [
        {
          id: `CALL-${Math.floor(500 + Math.random() * 499)}`,
          tenantId: caller.tenantId,
          startedAt: 'Just now',
          callerName: caller.callerName,
          siteId: caller.siteId,
          language: caller.language,
          channel: caller.channel,
          outcome: 'resolved_remotely',
          durationSec: Math.floor(62 + Math.random() * 55),
          estimatedSavingsLabel: '$240 saved',
          summary: `Switchboard AI auto-triaged and cleared ${caller.faultCode}: ${caller.summary}`,
        },
        ...state.callSessions,
      ];
    }

    broadcastState();
    res.json({ ok: true, caller, state: getOperationalState() });
  });

  app.post('/api/switchboard/auto-triage-all', (_req, res) => {
    let resolved = 0;
    let dispatched = 0;
    for (const caller of state.switchboardQueue) {
      if (caller.status !== 'queued') continue;
      if (caller.faultCode === 'B-114') {
        caller.status = 'dispatched';
        caller.aiNote = 'NEC 690.11 gate enforced — urgent technician dispatched.';
        state.tickets = [
          {
            id: `TKT-${Math.floor(9100 + Math.random() * 899)}`,
            tenantId: caller.tenantId,
            siteId: caller.siteId,
            customerName: caller.callerName,
            phone: 'On file',
            faultCode: caller.faultCode,
            issueSummary: `${caller.summary} (Switchboard wave safety dispatch)`,
            priority: 'urgent',
            status: 'scheduled',
            assignedTechnician: 'Maya Lin (Master Solar Tech)',
            scheduledWindow: 'Today 2:00 PM - 4:00 PM',
            warrantyCovered: true,
            createdAt: 'Just now',
            channel: 'twilio_pstn',
          },
          ...state.tickets,
        ];
        dispatched += 1;
      } else {
        caller.status = 'resolved_by_ai';
        caller.aiNote = `Cleared ${caller.faultCode} remotely in ${caller.language} (avg 68s).`;
        resolved += 1;
      }
    }
    broadcastState();
    res.json({ ok: true, resolved, dispatched, state: getOperationalState() });
  });

  app.post('/api/switchboard/clear', (_req, res) => {
    state.switchboardQueue = [];
    broadcastState();
    res.json({ ok: true, state: getOperationalState() });
  });

  // Human Handoff — AI Whisper Brief synthesis (structured JSON)
  app.post('/api/handoff/whisper-brief', async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    try {
      const { siteId, transcriptText, callerLanguage, reason } = req.body as {
        siteId: string;
        transcriptText?: string;
        callerLanguage?: Exclude<LanguageCode, 'auto'>;
        reason?: string;
      };

      const site = state.sites.find((s) => s.siteId === siteId) ?? state.sites[0];
      const fault = site.activeFaultCode ? FAULT_CATALOG[site.activeFaultCode] : null;
      const targetLang = callerLanguage || site.preferredLanguage || 'en';
      const recentTools = state.toolLogs.slice(0, 6).map((t) => t.resultSummary);

      const prompt = `Create a concise warm-handoff AI Whisper Brief for Lead Field Engineer Maya Lin taking over this live solar support call.

Site Telemetry:
${JSON.stringify(site, null, 2)}

Fault Definition:
${fault ? JSON.stringify(fault, null, 2) : 'No active catalog fault'}

Escalation Reason: ${reason || 'Caller requested live engineer confirmation or complex troubleshooting'}
Caller Language Code: ${targetLang}
Recent AI Tool Actions: ${JSON.stringify(recentTools)}
Transcript Excerpt:
${transcriptText || `${site.customerName} called about ${site.siteId} (${site.inverterBrand} ${site.inverterModel}) reporting ${site.activeFaultCode ?? 'system alert'}.`}`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction:
            'You are the SolarFix Voice Escalation Supervisor. Produce a sharp, safety-critical whisper brief so a human lead engineer can pick up the live call in under 5 seconds without asking the caller to repeat anything.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              headline: { type: Type.STRING },
              callerSentiment: { type: Type.STRING },
              keyFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
              alreadyAttempted: { type: Type.ARRAY, items: { type: Type.STRING } },
              recommendedOpeningCallerLang: { type: Type.STRING },
              recommendedOpeningEnglish: { type: Type.STRING },
              safetyWarning: { type: Type.STRING },
              dispatchDecision: { type: Type.STRING },
            },
            required: [
              'headline',
              'callerSentiment',
              'keyFacts',
              'alreadyAttempted',
              'recommendedOpeningCallerLang',
              'recommendedOpeningEnglish',
              'safetyWarning',
              'dispatchDecision',
            ],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<HandoffBrief>;
      const sentimentRaw = String(parsed.callerSentiment || 'concerned').toLowerCase();
      const callerSentiment: HandoffBrief['callerSentiment'] =
        sentimentRaw === 'urgent' || sentimentRaw === 'calm' ? sentimentRaw : 'concerned';

      const brief: HandoffBrief = {
        id: `HO-${Math.floor(310 + Math.random() * 689)}`,
        createdAt: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
        siteId: site.siteId,
        customerName: site.customerName,
        assignedEngineer: 'Maya Lin',
        headline: parsed.headline || `${site.siteId} Escalation to Lead Engineer`,
        callerSentiment,
        callerLanguage: targetLang,
        dispatcherLanguage: 'en',
        keyFacts: parsed.keyFacts ?? [
          `${site.inverterBrand} ${site.inverterModel} · ${site.gridStandard}`,
          `Grid ${site.gridVoltageV}V / ${site.gridFrequencyHz}Hz · Battery ${site.batterySocPct}%`,
        ],
        alreadyAttempted: parsed.alreadyAttempted ?? recentTools.slice(0, 3),
        recommendedOpeningCallerLang:
          parsed.recommendedOpeningCallerLang ||
          `Hello ${site.customerName}, this is Maya Lin joining the call with your ${site.siteId} diagnostics.`,
        recommendedOpeningEnglish:
          parsed.recommendedOpeningEnglish ||
          `Hello ${site.customerName}, this is Maya Lin joining the call with your ${site.siteId} diagnostics.`,
        safetyWarning:
          parsed.safetyWarning ||
          'Keep inverter enclosures closed. Do not direct callers to touch DC or rooftop wiring.',
        dispatchDecision:
          parsed.dispatchDecision || 'Confirm remote recovery or dispatch regional HV tech.',
        status: 'whispering',
        transcriptExcerpt:
          transcriptText?.slice(0, 360) ||
          `Warm handoff initiated for ${site.customerName} (${site.siteId}).`,
      };

      state.handoffs = [brief, ...state.handoffs].slice(0, 20);
      state.callSessions = [
        {
          id: `ESC-${Math.floor(600 + Math.random() * 399)}`,
          tenantId: site.tenantId,
          startedAt: brief.createdAt,
          callerName: site.customerName,
          siteId: site.siteId,
          language: targetLang.toUpperCase(),
          channel: 'human_handoff',
          outcome: 'escalated',
          durationSec: 45,
          estimatedSavingsLabel: 'Warm handoff',
          summary: brief.headline,
        },
        ...state.callSessions,
      ];
      state.toolLogs = [
        {
          id: `TOOL-${Date.now()}`,
          timestamp: new Date().toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
          toolName: 'generate_whisper_brief',
          args: { siteId: site.siteId, engineer: 'Maya Lin', targetLang },
          resultSummary: `Whisper brief ${brief.id} delivered to Maya Lin (${callerSentiment})`,
          latencyMs: 38,
        },
        ...state.toolLogs,
      ].slice(0, 50);

      broadcastState();
      res.json({ brief, state: getOperationalState() });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to generate whisper brief',
      });
    }
  });

  app.patch('/api/handoff/:id', (req, res) => {
    const target = state.handoffs.find((h) => h.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Handoff brief not found' });
      return;
    }
    const status = req.body?.status;
    if (status === 'whispering' || status === 'connected' || status === 'resolved') {
      target.status = status;
    }
    broadcastState();
    res.json({ brief: target });
  });

  // Real-time text translation turn helper for judges testing translation bridge without mic
  app.post('/api/ai/translate-turn', async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    try {
      const { text, sourceLang, targetLang } = req.body as {
        text: string;
        sourceLang: string;
        targetLang: string;
      };
      if (!text?.trim()) {
        res.status(400).json({ error: 'Text is required.' });
        return;
      }
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Translate this live solar technical support utterance accurately from ${sourceLang.toUpperCase()} to ${targetLang.toUpperCase()}. Preserve solar fault codes (like E-031, B-114, G-202), numbers, voltages, and safety clarity. Return ONLY the translated sentence with no quotes or explanation.\n\nUtterance: ${text.trim()}`,
      });
      res.json({
        original: text.trim(),
        translated: (response.text ?? '').trim(),
        sourceLang,
        targetLang,
      });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Translation failed',
      });
    }
  });

  // Compliance & Privacy Settings
  app.patch('/api/compliance', (req, res) => {
    const patch = req.body as Partial<ComplianceSettings>;
    state.compliance = { ...state.compliance, ...patch };
    broadcastState();
    res.json({ compliance: state.compliance });
  });

  // OEM Telemetry Connector Sync
  app.post('/api/oem/sync', (req, res) => {
    const { connectorId } = req.body as { connectorId?: string };
    const connector = state.oemConnectors.find((c) => c.id === connectorId);
    if (!connector) {
      res.status(404).json({ error: 'OEM connector not found' });
      return;
    }
    connector.lastSyncAt = 'Just now';
    connector.status = 'connected';
    for (const s of state.sites) {
      if (s.oemConnectorId === connector.id) {
        s.lastTelemetryAt = 'Just now';
      }
    }
    state.toolLogs = [
      {
        id: `TOOL-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        toolName: `oem_sync:${connector.id}`,
        args: { vendor: connector.vendor },
        resultSummary: `Synced ${connector.managedSites} fleet sites via ${connector.apiProtocol}`,
        latencyMs: 42,
      },
      ...state.toolLogs,
    ].slice(0, 50);
    broadcastState();
    res.json({ ok: true, connector });
  });

  // Warranty Claim Packet Export (enriched with linked call session, QA audit & SMS recap)
  app.get('/api/warranty-packet/:siteId', (req, res) => {
    const siteId = req.params.siteId.toUpperCase();
    const site = state.sites.find((s) => s.siteId.toUpperCase() === siteId);
    if (!site) {
      res.status(404).json({ error: 'Site not found' });
      return;
    }
    const fault = site.activeFaultCode ? FAULT_CATALOG[site.activeFaultCode] : null;
    const relatedTickets = state.tickets.filter((t) => t.siteId === site.siteId);
    const relatedCalls = state.callSessions.filter((c) => c.siteId === site.siteId);
    const tenant = EPC_TENANTS.find((t) => t.tenantId === site.tenantId) ?? EPC_TENANTS[0];

    res.json({
      generatedAt: new Date().toISOString(),
      epcTenant: tenant.name,
      regionLabel: tenant.regionLabel,
      gridStandard: site.gridStandard,
      site,
      faultDefinition: fault,
      dispatchTickets: relatedTickets,
      latestCallSession: relatedCalls[0] ?? null,
      compliance: state.compliance,
    });
  });

  // Real Twilio Voice Webhook -> Multi-tenant DID lookup & TwiML Stream
  app.post('/api/twilio/voice', (req, res) => {
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
    const proto =
      req.headers['x-forwarded-proto'] === 'http' && !String(host).includes('run.app')
        ? 'ws'
        : 'wss';
    const calledDid = String(req.body?.To || '');
    const matchedTenant =
      EPC_TENANTS.find((t) => t.twilioDidNumber === calledDid) ?? EPC_TENANTS[0];
    const streamUrl = `${proto}://${host}/twilio/media-stream?tenantId=${encodeURIComponent(matchedTenant.tenantId)}`;
    const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <Stream url="${streamUrl}" />
  </Connect>
</Response>`;
    res.type('text/xml').send(twiml);
  });

  // Real Twilio WhatsApp Business Webhook
  app.post('/api/twilio/whatsapp', async (req, res) => {
    const from = String(req.body?.From || 'WhatsApp Caller');
    const bodyText = String(req.body?.Body || '').trim();
    const mediaUrl = String(req.body?.MediaUrl0 || '');

    const replyText = process.env.GEMINI_API_KEY
      ? (
          await runToolGroundedTurn(
            [
              {
                text: `Inbound WhatsApp message from ${from}: "${bodyText}"${
                  mediaUrl ? ` (attached media URL: ${mediaUrl})` : ''
                }`,
              },
            ],
            'auto',
            'EPC-ALL',
            'twilio_whatsapp'
          )
        ).reply
      : 'SolarFix Voice received your WhatsApp diagnostic message.';

    const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Message>${replyText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</Message>
</Response>`;
    res.type('text/xml').send(twiml);
  });

  // Interactive WhatsApp Business Simulator
  app.post('/api/whatsapp/simulate', async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    try {
      const { siteId, messageType, text, imageBase64, useSamplePhoto, language } = req.body as {
        siteId: string;
        messageType: 'text' | 'voice_note' | 'photo';
        text: string;
        imageBase64?: string;
        useSamplePhoto?: boolean;
        language?: LanguageCode;
      };

      const site = state.sites.find((s) => s.siteId === siteId) ?? state.sites[0];
      const nowLabel = new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
      });

      let resolvedImageBase64 = imageBase64;
      let publicImageUrl: string | undefined;
      if (useSamplePhoto) {
        const samplePath = path.resolve(
          __dirname,
          'src/assets/images/sample_inverter_fault_display_1796500219114.jpg'
        );
        if (fs.existsSync(samplePath)) {
          resolvedImageBase64 = fs.readFileSync(samplePath).toString('base64');
          publicImageUrl = '/src/assets/images/sample_inverter_fault_display_1796500219114.jpg';
        }
      }

      const customerMsg: WhatsAppMessage = {
        id: `WA-${Date.now()}`,
        sender: 'customer',
        timestamp: nowLabel,
        siteId: site.siteId,
        customerName: site.customerName,
        language: (language && language !== 'auto' ? language : site.preferredLanguage).toUpperCase(),
        messageType: messageType || 'text',
        body:
          text ||
          (messageType === 'photo'
            ? 'Sent inverter display photo for visual triage.'
            : 'Sent voice note regarding inverter fault.'),
        imageUrl: publicImageUrl,
      };
      state.whatsappMessages = [...state.whatsappMessages, customerMsg];

      const parts: Array<Record<string, unknown>> = [];
      if (resolvedImageBase64) {
        parts.push({
          inlineData: {
            mimeType: 'image/jpeg',
            data: resolvedImageBase64.replace(/^data:image\/\w+;base64,/, ''),
          },
        });
      }
      parts.push({
        text: `WhatsApp ${messageType} from ${site.customerName} (Site ${site.siteId}): ${customerMsg.body}`,
      });

      const { reply } = await runToolGroundedTurn(
        parts,
        language || site.preferredLanguage,
        site.tenantId,
        'twilio_whatsapp'
      );

      const agentMsg: WhatsAppMessage = {
        id: `WA-${Date.now() + 1}`,
        sender: 'agent',
        timestamp: nowLabel,
        siteId: site.siteId,
        customerName: site.customerName,
        language: (language && language !== 'auto' ? language : site.preferredLanguage).toUpperCase(),
        messageType: 'text',
        body: reply || 'Telemetry inspected and logged.',
        detectedFault: site.activeFaultCode ?? undefined,
      };
      state.whatsappMessages = [...state.whatsappMessages, agentMsg];
      broadcastState();

      res.json({ customerMsg, agentMsg, state: getOperationalState() });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'WhatsApp triage failed',
      });
    }
  });

  // Multimodal Vision Inspection
  app.post('/api/ai/vision-inspect', async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    try {
      const { imageBase64, useSampleFaultImage, siteId, language } = req.body as {
        imageBase64?: string;
        useSampleFaultImage?: boolean;
        siteId?: string;
        language?: LanguageCode;
      };

      let imgData = imageBase64?.replace(/^data:image\/\w+;base64,/, '') || '';
      if (useSampleFaultImage && !imgData) {
        const samplePath = path.resolve(
          __dirname,
          'src/assets/images/sample_inverter_fault_display_1796500219114.jpg'
        );
        if (fs.existsSync(samplePath)) {
          imgData = fs.readFileSync(samplePath).toString('base64');
        }
      }
      if (!imgData) {
        res.status(400).json({ error: 'No image data provided.' });
        return;
      }

      const site = state.sites.find((s) => s.siteId === siteId) ?? state.sites[0];
      const { reply, executedTools } = await runToolGroundedTurn(
        [
          { inlineData: { mimeType: 'image/jpeg', data: imgData } },
          {
            text: `The caller for site ${site.siteId} (${site.customerName}) shared this photo of their inverter / electrical panel. Read any visible fault codes, voltage readings, or LED states, look up telemetry, verify the fault code safety rules, and provide concise next steps.`,
          },
        ],
        language || site.preferredLanguage,
        site.tenantId,
        'gemini_live_web'
      );

      res.json({ reply, executedTools, state: getOperationalState() });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Vision inspection failed',
      });
    }
  });

  // Proactive Outbound Fault Calling Engine
  app.post('/api/outbound/trigger', async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    try {
      const { siteId } = req.body as { siteId: string };
      const site = state.sites.find((s) => s.siteId === siteId) ?? state.sites[0];
      const tenant = EPC_TENANTS.find((t) => t.tenantId === site.tenantId) ?? EPC_TENANTS[0];
      const offlineHrs = site.offlineHours || 2.0;
      const estimatedLoss = (
        offlineHrs *
        site.systemSizeKw *
        0.65 *
        tenant.tariffPerKwh
      ).toFixed(2);

      const { reply, executedTools } = await runToolGroundedTurn(
        [
          {
            text: `Initiate a PROACTIVE OUTBOUND VOICE CALL to ${site.customerName} (Site ${site.siteId}, ${site.address}) in ${site.preferredLanguage.toUpperCase()}. Telemetry detected ${offlineHrs} hours of lost solar production (~${tenant.currencySymbol}${estimatedLoss} revenue loss) with active fault ${site.activeFaultCode ?? 'unknown'}. Look up telemetry, verify fault safety, execute safe remote recovery if allowed by NEC/IEC gate or schedule certified dispatch, and send an SMS recap.`,
          },
        ],
        site.preferredLanguage,
        site.tenantId,
        'proactive_outbound'
      );

      const session: CallSessionRecord = {
        id: `OUT-${Math.floor(500 + Math.random() * 499)}`,
        tenantId: site.tenantId,
        startedAt: new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
        }),
        callerName: site.customerName,
        siteId: site.siteId,
        language: site.preferredLanguage.toUpperCase(),
        channel: 'proactive_outbound',
        outcome: site.activeFaultCode === null ? 'resolved_remotely' : 'dispatched',
        durationSec: 68,
        estimatedSavingsLabel: `${tenant.currencySymbol}${estimatedLoss} loss halted`,
        summary: reply.slice(0, 160),
      };
      state.callSessions = [session, ...state.callSessions];
      broadcastState();

      res.json({ ok: true, session, reply, executedTools, state: getOperationalState() });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Outbound trigger failed',
      });
    }
  });

  // Text-based multi-turn Gemini Flash triage
  app.post('/api/ai/triage-text', async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
      return;
    }
    try {
      const { history, language = 'auto', tenantId = 'EPC-ALL' } = req.body as {
        history: Array<{ role: 'user' | 'model'; text: string }>;
        language?: LanguageCode;
        tenantId?: string;
      };
      if (!Array.isArray(history) || history.length === 0) {
        res.status(400).json({ error: 'Conversation history is required.' });
        return;
      }

      const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = history.map(
        (m) => ({
          role: m.role,
          parts: [{ text: m.text }],
        })
      );

      const executedTools: ToolExecutionLog[] = [];
      let finalReply = '';

      for (let step = 0; step < 4; step++) {
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents,
          config: {
            systemInstruction: buildSystemInstruction(language, tenantId),
            tools: [{ functionDeclarations: solarToolDeclarations }],
          },
        });

        const modelContent = response.candidates?.[0]?.content;
        const calls = response.functionCalls;

        if (calls && calls.length > 0 && modelContent) {
          contents.push({
            role: 'model',
            parts: (modelContent.parts ?? []) as Array<Record<string, unknown>>,
          });

          const responseParts: Array<Record<string, unknown>> = [];
          for (const call of calls) {
            const { result, log } = executeSolarTool(
              call.name ?? 'unknown',
              (call.args ?? {}) as Record<string, unknown>,
              'operator'
            );
            executedTools.push(log);
            responseParts.push({
              functionResponse: { id: call.id, name: call.name, response: result },
            });
          }

          contents.push({ role: 'user', parts: responseParts });
        } else {
          finalReply = (response.text ?? '').trim();
          break;
        }
      }

      res.json({
        reply:
          finalReply ||
          'I have checked the system telemetry. Could you share any error code on the inverter display?',
        executedTools,
        state: getOperationalState(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to run solar triage';
      res.status(500).json({ error: message });
    }
  });

  // Startup Strategy & PRD Gemini Advisor
  app.post('/api/ai/strategy-advisor', async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
      return;
    }
    try {
      const { focusArea, question } = req.body as { focusArea: string; question: string };
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Focus Area: ${focusArea}\nQuestion from SolarFix Voice Founder: ${question}`,
        config: {
          systemInstruction:
            'You are a startup product strategist and voice-AI systems architect advising the SolarFix Voice founding team (FastAPI + SQLite + Twilio Media Streams + WhatsApp + Gemini Live & Live Translate, no Supabase). Give crisp, concrete, judge-ready recommendations with specific metrics, global market expansion insights, and API contracts. Keep answers under 220 words.',
        },
      });
      res.json({ answer: response.text ?? '' });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Strategy advisor error';
      res.status(500).json({ error: message });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : undefined,
        watch: disableHmr ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = http.createServer(app);
  const liveWss = new WebSocketServer({ noServer: true });
  const translateWss = new WebSocketServer({ noServer: true });
  const twilioWss = new WebSocketServer({ noServer: true });
  const stateWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '').split('?')[0];
    if (urlPath === '/live') {
      liveWss.handleUpgrade(request, socket, head, (ws) => liveWss.emit('connection', ws, request));
    } else if (urlPath === '/live-translate') {
      translateWss.handleUpgrade(request, socket, head, (ws) =>
        translateWss.emit('connection', ws, request)
      );
    } else if (urlPath === '/twilio/media-stream') {
      twilioWss.handleUpgrade(request, socket, head, (ws) =>
        twilioWss.emit('connection', ws, request)
      );
    } else if (urlPath === '/ws/state') {
      stateWss.handleUpgrade(request, socket, head, (ws) => stateWss.emit('connection', ws, request));
    } else if (process.env.DISABLE_HMR === 'true') {
      socket.destroy();
    }
  });

  stateWss.on('connection', (ws) => {
    stateSubscribers.add(ws);
    ws.send(JSON.stringify({ type: 'state_update', state: getOperationalState() }));
    ws.on('close', () => stateSubscribers.delete(ws));
  });

  // ============================================================================
  // Live Speech-to-Speech Translation Bridge -> gemini-4-live-translate
  // (No tools, no thinkingConfig, 16kHz PCM audio input only)
  // ============================================================================
  translateWss.on('connection', async (clientWs, request) => {
    if (!process.env.GEMINI_API_KEY) {
      clientWs.send(JSON.stringify({ error: 'GEMINI_API_KEY is missing in environment secrets.' }));
      clientWs.close();
      return;
    }

    const url = new URL(request.url || '/live-translate', 'http://localhost');
    const targetLang = url.searchParams.get('targetLang') || 'en';
    const voiceName = url.searchParams.get('voice') || 'Kore';

    let translateSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosed = false;

    try {
      translateSession = await liveAi.live.connect({
        model: 'gemini-4-live-translate',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          translationConfig: {
            targetLanguageCode: targetLang,
            echoTargetLanguage: false,
          },
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } },
          },
          systemInstruction:
            'Solar technical support glossary: preserve fault codes E-031, B-114, G-202, AC disconnect, DC string, and inverter model names accurately.',
        },
        callbacks: {
          onopen: () => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ ready: true, targetLang }));
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (isClosed || clientWs.readyState !== WebSocket.OPEN) return;
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ inputTranscript: content.inputTranscription.text })
              );
            }
            if (content?.outputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ outputTranscript: content.outputTranscription.text })
              );
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
              }
            }
            if (content?.interrupted) {
              clientWs.send(JSON.stringify({ interrupted: true }));
            }
          },
          onerror: (err) => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(
                JSON.stringify({
                  error: err instanceof Error ? err.message : 'Live translation error',
                })
              );
            }
          },
          onclose: () => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ sessionClosed: true }));
            }
          },
        },
      });
    } catch (err) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            error:
              err instanceof Error ? err.message : 'Failed to connect to Gemini Live Translate',
          })
        );
        clientWs.close();
      }
      return;
    }

    clientWs.on('message', (raw) => {
      if (!translateSession || isClosed) return;
      try {
        const msg = JSON.parse(raw.toString()) as { audio?: string };
        if (msg.audio) {
          translateSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        }
      } catch {
        // Ignore malformed frames
      }
    });

    clientWs.on('close', () => {
      isClosed = true;
      try {
        translateSession?.close();
      } catch {
        // Ignore
      }
    });
  });

  // ============================================================================
  // Browser Real-Time Voice + Live Camera Video -> Gemini Live API (gemini-4-live)
  // ============================================================================
  liveWss.on('connection', async (clientWs, request) => {
    if (!process.env.GEMINI_API_KEY) {
      clientWs.send(JSON.stringify({ error: 'GEMINI_API_KEY is missing in environment secrets.' }));
      clientWs.close();
      return;
    }

    const url = new URL(request.url || '/live', 'http://localhost');
    const voiceName = url.searchParams.get('voice') || 'Zephyr';
    const language = (url.searchParams.get('language') || 'auto') as LanguageCode;
    const tenantId = url.searchParams.get('tenantId') || 'EPC-ALL';

    const callId = `CALL-${Math.floor(420 + Math.random() * 579)}`;
    const startedMs = Date.now();

    const sessionRecord: CallSessionRecord = {
      id: callId,
      tenantId,
      startedAt: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
      callerName: 'Live Browser Caller',
      siteId: 'Pending',
      language: language.toUpperCase(),
      channel: 'browser_live',
      outcome: 'active',
      durationSec: 0,
      estimatedSavingsLabel: 'Active session',
      summary: 'Active Gemini Live multimodal voice session.',
    };
    state.callSessions = [sessionRecord, ...state.callSessions];
    broadcastState();

    let geminiSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosed = false;

    try {
      geminiSession = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: buildSystemInstruction(language, tenantId),
          tools: [{ functionDeclarations: solarToolDeclarations }],
        },
        callbacks: {
          onopen: () => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ ready: true, callId, voiceName, language, tenantId }));
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (isClosed || clientWs.readyState !== WebSocket.OPEN) return;
            const content = message.serverContent;

            if (content?.inputTranscription?.text) {
              clientWs.send(JSON.stringify({ inputTranscript: content.inputTranscription.text }));
            }
            if (content?.outputTranscription?.text) {
              clientWs.send(JSON.stringify({ outputTranscript: content.outputTranscription.text }));
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
              }
            }
            if (content?.interrupted) {
              clientWs.send(JSON.stringify({ interrupted: true }));
            }
            if (content?.turnComplete) {
              clientWs.send(JSON.stringify({ turnComplete: true }));
            }

            if (message.toolCall?.functionCalls?.length) {
              const functionResponses = [];
              for (const call of message.toolCall.functionCalls) {
                const args = (call.args ?? {}) as Record<string, unknown>;
                const { result, log } = executeSolarTool(
                  call.name ?? 'unknown',
                  args,
                  'gemini_live_web'
                );

                if (call.name === 'lookup_site_telemetry' && (result as { found?: boolean }).found) {
                  const foundSite = (result as { site: SolarSite }).site;
                  sessionRecord.callerName = foundSite.customerName;
                  sessionRecord.siteId = foundSite.siteId;
                  sessionRecord.tenantId = foundSite.tenantId;
                  sessionRecord.language = foundSite.preferredLanguage.toUpperCase();
                }
                if (call.name === 'schedule_technician_dispatch') {
                  sessionRecord.outcome = 'dispatched';
                  sessionRecord.summary = log.resultSummary;
                } else if (
                  call.name === 'run_remote_inverter_command' &&
                  (result as { ok?: boolean }).ok
                ) {
                  sessionRecord.outcome = 'resolved_remotely';
                  sessionRecord.estimatedSavingsLabel = '$240 truck roll avoided';
                  sessionRecord.summary = log.resultSummary;
                }

                clientWs.send(JSON.stringify({ toolEvent: log }));
                functionResponses.push({ id: call.id, name: call.name, response: result });
              }

              geminiSession?.sendToolResponse({ functionResponses });
            }
          },
          onerror: (err) => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(
                JSON.stringify({
                  error: err instanceof Error ? err.message : 'Gemini Live stream error',
                })
              );
            }
          },
          onclose: () => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ sessionClosed: true }));
            }
          },
        },
      });
    } catch (err) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            error: err instanceof Error ? err.message : 'Failed to connect to Gemini Live API',
          })
        );
        clientWs.close();
      }
      return;
    }

    clientWs.on('message', (raw) => {
      if (!geminiSession || isClosed) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          audio?: string;
          video?: string;
          text?: string;
        };
        if (msg.audio) {
          geminiSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.video) {
          geminiSession.sendRealtimeInput({
            video: { data: msg.video, mimeType: 'image/jpeg' },
          });
        } else if (msg.text) {
          geminiSession.sendRealtimeInput({ text: msg.text });
        }
      } catch {
        // Ignore malformed frames
      }
    });

    clientWs.on('close', () => {
      isClosed = true;
      if (!sessionRecord.recordingAvailable) {
        sessionRecord.durationSec = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
      }
      if (sessionRecord.outcome === 'active') {
        sessionRecord.outcome = 'resolved_remotely';
      }
      broadcastState();
      try {
        geminiSession?.close();
      } catch {
        // Ignore
      }
    });
  });

  // ============================================================================
  // Twilio Media Streams (PSTN 8kHz μ-law) <-> Gemini Live API Bridge
  // ============================================================================
  twilioWss.on('connection', async (twilioWs, request) => {
    if (!process.env.GEMINI_API_KEY) {
      twilioWs.close();
      return;
    }

    const url = new URL(request.url || '/twilio/media-stream', 'http://localhost');
    const tenantId = url.searchParams.get('tenantId') || 'EPC-ALL';
    let streamSid = '';
    const callId = `PSTN-${Math.floor(100 + Math.random() * 899)}`;
    const startedMs = Date.now();
    const sessionRecord: CallSessionRecord = {
      id: callId,
      tenantId,
      startedAt: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
      callerName: 'Twilio PSTN Caller',
      siteId: 'Pending',
      language: 'AUTO',
      channel: 'twilio_pstn',
      outcome: 'active',
      durationSec: 0,
      estimatedSavingsLabel: 'Active PSTN call',
      summary: 'Active Twilio PSTN Media Stream call.',
    };
    state.callSessions = [sessionRecord, ...state.callSessions];
    broadcastState();

    let geminiSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    try {
      geminiSession = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } } },
          systemInstruction: buildSystemInstruction('auto', tenantId),
          tools: [{ functionDeclarations: solarToolDeclarations }],
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            if (content?.interrupted && streamSid && twilioWs.readyState === WebSocket.OPEN) {
              twilioWs.send(JSON.stringify({ event: 'clear', streamSid }));
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data && streamSid && twilioWs.readyState === WebSocket.OPEN) {
                const payload = geminiPcm24kToTwilioMulaw8kBase64(part.inlineData.data);
                twilioWs.send(JSON.stringify({ event: 'media', streamSid, media: { payload } }));
              }
            }
            if (message.toolCall?.functionCalls?.length) {
              const functionResponses = message.toolCall.functionCalls.map((call) => {
                const { result, log } = executeSolarTool(
                  call.name ?? 'unknown',
                  (call.args ?? {}) as Record<string, unknown>,
                  'twilio_pstn'
                );
                if (call.name === 'lookup_site_telemetry' && (result as { found?: boolean }).found) {
                  const foundSite = (result as { site: SolarSite }).site;
                  sessionRecord.callerName = foundSite.customerName;
                  sessionRecord.siteId = foundSite.siteId;
                  sessionRecord.language = foundSite.preferredLanguage.toUpperCase();
                }
                if (call.name === 'schedule_technician_dispatch') {
                  sessionRecord.outcome = 'dispatched';
                  sessionRecord.summary = log.resultSummary;
                }
                return { id: call.id, name: call.name, response: result };
              });
              geminiSession?.sendToolResponse({ functionResponses });
            }
          },
        },
      });
    } catch {
      twilioWs.close();
      return;
    }

    twilioWs.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          event: string;
          start?: { streamSid: string };
          media?: { payload: string };
        };
        if (msg.event === 'start' && msg.start) {
          streamSid = msg.start.streamSid;
          geminiSession?.sendRealtimeInput({
            text: 'A caller just connected on the phone line. Greet them per policy and ask for their name or site ID.',
          });
        } else if (msg.event === 'media' && msg.media?.payload) {
          const pcm16kBase64 = twilioMulaw8kToGeminiPcm16kBase64(msg.media.payload);
          geminiSession?.sendRealtimeInput({
            audio: { data: pcm16kBase64, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.event === 'stop') {
          twilioWs.close();
        }
      } catch {
        // Ignore
      }
    });

    twilioWs.on('close', () => {
      sessionRecord.durationSec = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
      if (sessionRecord.outcome === 'active') {
        sessionRecord.outcome = 'resolved_remotely';
      }
      broadcastState();
      try {
        geminiSession?.close();
      } catch {
        // Ignore
      }
    });
  });

  server.on('error', (err) => {
    console.error('SolarFix Voice server error:', err);
    process.exit(1);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  server.listen(PORT, HOST, () => {
    console.log(`SolarFix Voice Global server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SolarFix Voice server:', err);
  process.exit(1);
});
