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
  CallSessionRecord,
  ComplianceSettings,
  DispatchTicket,
  EPC_TENANTS,
  FAULT_CATALOG,
  INITIAL_CALL_SESSIONS,
  INITIAL_COMPLIANCE_SETTINGS,
  INITIAL_DISPATCH_TICKETS,
  INITIAL_OEM_CONNECTORS,
  INITIAL_SOLAR_SITES,
  INITIAL_WHATSAPP_MESSAGES,
  LanguageCode,
  OemConnector,
  SolarSite,
  ToolExecutionLog,
  WhatsAppMessage,
} from './src/shared/solarData.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'solarfix_state.json');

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

interface PersistedState {
  sites: SolarSite[];
  tickets: DispatchTicket[];
  toolLogs: ToolExecutionLog[];
  callSessions: CallSessionRecord[];
  oemConnectors: OemConnector[];
  whatsappMessages: WhatsAppMessage[];
  compliance: ComplianceSettings;
}

function defaultState(): PersistedState {
  return {
    sites: structuredClone(INITIAL_SOLAR_SITES),
    tickets: structuredClone(INITIAL_DISPATCH_TICKETS),
    toolLogs: [],
    callSessions: structuredClone(INITIAL_CALL_SESSIONS),
    oemConnectors: structuredClone(INITIAL_OEM_CONNECTORS),
    whatsappMessages: structuredClone(INITIAL_WHATSAPP_MESSAGES),
    compliance: structuredClone(INITIAL_COMPLIANCE_SETTINGS),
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
        oemConnectors: parsed.oemConnectors ?? base.oemConnectors,
        whatsappMessages: parsed.whatsappMessages ?? base.whatsappMessages,
        compliance: parsed.compliance ?? base.compliance,
      };
    }
  } catch {
    // Fallback to clean defaults if state file is corrupted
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

function getOperationalState() {
  return {
    ...state,
    toolLogs: state.toolLogs.slice(0, 30),
    callSessions: state.callSessions.slice(0, 20),
    whatsappMessages: state.whatsappMessages.slice(0, 40),
    tenants: EPC_TENANTS,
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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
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
    if (status === 'scheduled' || status === 'in_triage' || status === 'resolved_by_voice') {
      target.status = status;
    }
    broadcastState();
    res.json({ ticket: target });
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

  // Warranty Claim Packet Export
  app.get('/api/warranty-packet/:siteId', (req, res) => {
    const siteId = req.params.siteId.toUpperCase();
    const site = state.sites.find((s) => s.siteId.toUpperCase() === siteId);
    if (!site) {
      res.status(404).json({ error: 'Site not found' });
      return;
    }
    const fault = site.activeFaultCode ? FAULT_CATALOG[site.activeFaultCode] : null;
    const relatedTickets = state.tickets.filter((t) => t.siteId === site.siteId);
    const tenant = EPC_TENANTS.find((t) => t.tenantId === site.tenantId) ?? EPC_TENANTS[0];

    res.json({
      generatedAt: new Date().toISOString(),
      epcTenant: tenant.name,
      gridStandard: site.gridStandard,
      site,
      faultDefinition: fault,
      dispatchTickets: relatedTickets,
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

  // Real Twilio WhatsApp Business Webhook (Text, Voice Notes, & Media Photos)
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

  // Interactive WhatsApp Business Simulator (Text, Voice Note, or Inverter Fault Photo)
  app.post('/api/whatsapp/simulate', async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    try {
      const {
        siteId,
        messageType,
        text,
        imageBase64,
        useSamplePhoto,
        language,
      } = req.body as {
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

  // Multimodal Vision Inspection (for inverter photo upload or sample fault image)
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
            'You are a startup product strategist and voice-AI systems architect advising the SolarFix Voice founding team (FastAPI + Twilio Media Streams + WhatsApp + Gemini Live API, no Supabase). Give crisp, concrete, judge-ready recommendations with specific metrics, global market expansion insights, and API contracts. Keep answers under 220 words.',
        },
      });
      res.json({ answer: response.text ?? '' });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Strategy advisor error';
      res.status(500).json({ error: message });
    }
  });

  // Vite in dev or dist in production
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = http.createServer(app);
  const liveWss = new WebSocketServer({ noServer: true });
  const twilioWss = new WebSocketServer({ noServer: true });
  const stateWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '').split('?')[0];
    if (urlPath === '/live') {
      liveWss.handleUpgrade(request, socket, head, (ws) => liveWss.emit('connection', ws, request));
    } else if (urlPath === '/twilio/media-stream') {
      twilioWss.handleUpgrade(request, socket, head, (ws) =>
        twilioWss.emit('connection', ws, request)
      );
    } else if (urlPath === '/ws/state') {
      stateWss.handleUpgrade(request, socket, head, (ws) => stateWss.emit('connection', ws, request));
    }
  });

  stateWss.on('connection', (ws) => {
    stateSubscribers.add(ws);
    ws.send(JSON.stringify({ type: 'state_update', state: getOperationalState() }));
    ws.on('close', () => stateSubscribers.delete(ws));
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
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } },
          },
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
        // Ignore malformed client frames
      }
    });

    clientWs.on('close', () => {
      isClosed = true;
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

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SolarFix Voice Global server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
