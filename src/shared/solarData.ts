export type LanguageCode =
  | 'auto'
  | 'en'
  | 'es'
  | 'de'
  | 'fr'
  | 'pt'
  | 'pt-br'
  | 'ar'
  | 'hi'
  | 'ja';

export function isRtlLanguage(lang?: string | null): boolean {
  if (!lang) return false;
  return lang.toLowerCase().startsWith('ar');
}

export interface EpcTenant {
  tenantId: string;
  name: string;
  regionLabel: string;
  twilioDidNumber: string;
  whatsappNumber: string;
  gridStandard: string;
  nominalVoltageV: number;
  nominalFreqHz: number;
  currencySymbol: string;
  tariffPerKwh: number;
  defaultLanguage: LanguageCode;
  slaTargetMinutes: number;
  consentGreeting: string;
}

export interface SolarSite {
  siteId: string;
  tenantId: string;
  customerName: string;
  phone: string;
  address: string;
  city?: string;
  lat?: number;
  lng?: number;
  region: 'NA' | 'EU' | 'LATAM' | 'MENA' | 'APAC';
  preferredLanguage: Exclude<LanguageCode, 'auto'>;
  gridStandard: string;
  gridFrequencyHz: number;
  inverterBrand: string;
  inverterModel: string;
  oemConnectorId: string;
  serialNumber: string;
  systemSizeKw: number;
  batteryModel: string;
  batterySocPct: number;
  gridVoltageV: number;
  dcString1V: number;
  dcString2V: number;
  activeFaultCode: string | null;
  status: 'online' | 'fault' | 'warning';
  warrantyActiveUntil: string;
  lastTelemetryAt: string;
  offlineHours?: number;
  outboundConsent?: boolean;
  lastSimulatedAction?: {
    command: string;
    at: string;
    projectedStatus: 'online';
    ticketId?: string;
  };
}

export interface FaultDefinition {
  code: string;
  title: string;
  severity: 'critical' | 'warning' | 'info';
  recoverableByHomeowner: boolean;
  requiresCertifiedTech: boolean;
  iecOrNecRule: string;
  diagnosticSummary: string;
  voiceGuidedSteps: string[];
  estimatedTruckRollCostUsd: number;
}

export type WorkspaceRole = 'executive' | 'dispatcher' | 'field_tech';

export type DispatchLifecycleStatus =
  | 'requested'
  | 'assigned'
  | 'accepted'
  | 'en_route'
  | 'arrived'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'failed';

export interface DispatchTicket {
  id: string;
  tenantId: string;
  siteId: string;
  customerName: string;
  phone: string;
  faultCode: string;
  issueSummary: string;
  priority: 'urgent' | 'standard' | 'resolved_remotely';
  status: 'scheduled' | 'in_triage' | 'resolved_by_voice' | 'completed';
  dispatchStatus?: DispatchLifecycleStatus;
  technicianAcknowledgedAt?: string;
  executionMode?: 'simulated_demo' | 'live_oem';
  recoveryStatus?: RecoveryStatus;
  assignedTechnician: string;
  scheduledWindow: string;
  warrantyCovered: boolean;
  createdAt: string;
  channel:
    | 'gemini_live_web'
    | 'twilio_pstn'
    | 'twilio_whatsapp'
    | 'proactive_outbound'
    | 'human_handoff'
    | 'operator';
  resolutionNotes?: string;
  partsUsed?: string;
  completedAt?: string;
  safetyVerified?: boolean;
  completionPhotoDataUrl?: string;
}

export interface PredictiveRiskSite {
  site: SolarSite;
  riskScore: number;
  riskTier: 'low' | 'elevated' | 'critical';
  predictedFaultCode: string | null;
  estimatedDaysToFailure: string;
  factors: string[];
  recommendedAction: string;
}

export interface SwitchboardCaller {
  id: string;
  siteId: string;
  tenantId: string;
  callerName: string;
  language: string;
  channel: 'twilio_pstn' | 'twilio_whatsapp' | 'browser_live';
  faultCode: string;
  urgency: 'critical' | 'high' | 'standard';
  waitSec: number;
  status: 'queued' | 'ai_triaging' | 'resolved_by_ai' | 'escalated_human' | 'dispatched';
  summary: string;
  aiNote?: string;
}

export interface PhotoHotspot {
  id: string;
  label: string;
  severity: 'critical' | 'warning' | 'info';
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  finding: string;
  safetyAction: string;
}

export interface AnnotatedPhotoDiagnostic {
  imageUrl: string;
  siteId: string;
  faultCode: string | null;
  summary: string;
  hotspots: PhotoHotspot[];
  source: 'gemini_vision' | 'diagnostic_overlay';
}

export type RecoveryStatus =
  | 'diagnostic_completed'
  | 'simulated_recovery'
  | 'command_requested'
  | 'hardware_confirmed'
  | 'physically_verified'
  | 'technician_required';

export interface VanInventoryItem {
  id: string;
  tenantId?: string;
  sku: string;
  partName: string;
  category: 'inverter' | 'breaker' | 'connector' | 'battery' | 'sensor';
  truckId: string;
  quantity: number;
  minStock: number;
  unitCostUsd: number;
  compatibleBrands: string;
}

export interface ToolExecutionLog {
  id: string;
  tenantId?: string;
  timestamp: string;
  toolName: string;
  args: Record<string, unknown>;
  resultSummary: string;
  latencyMs: number;
  recoveryStatus?: RecoveryStatus;
  executionMode?: 'simulated_demo' | 'live_oem';
}

export interface CallTranscriptEntry {
  role: 'caller' | 'agent' | 'tool';
  text: string;
  timestamp: string;
  startSec?: number;
  endSec?: number;
}

export interface CallWaveformMarker {
  id: string;
  timeSec: number;
  label: string;
  kind: 'positive' | 'neutral' | 'concerned' | 'risk';
  detail: string;
}

export interface CallSafetyCheck {
  rule: string;
  status: 'pass' | 'warn' | 'fail';
  note: string;
}

export interface CallQaAudit {
  overallScore: number;
  necIecCompliant: boolean;
  sentiment: 'calm' | 'concerned' | 'urgent' | 'satisfied';
  summary: string;
  checks: CallSafetyCheck[];
  markers: CallWaveformMarker[];
  auditedAt: string;
}

export interface HomeownerSmsRecap {
  id: string;
  sentAt: string;
  recipientPhone: string;
  language: string;
  message: string;
  englishSummary?: string;
  deliveryStatus: 'queued' | 'sent' | 'delivered' | 'failed' | 'simulated';
  providerSid?: string;
  providerError?: string;
}

export interface StormOutageState {
  active: boolean;
  stormName: string;
  region: 'ALL' | 'NA' | 'EU' | 'LATAM' | 'MENA' | 'APAC';
  triggeredAt: string;
  affectedCount: number;
}

export interface StormPrioritySite {
  site: SolarSite;
  priorityScore: number;
  tier: 'critical' | 'high' | 'medium';
  reasons: string[];
  estimatedMinutesToDeplete: number | null;
}

export interface CallSessionRecord {
  id: string;
  tenantId: string;
  startedAt: string;
  callerName: string;
  siteId: string;
  language: string;
  channel:
    | 'browser_live'
    | 'twilio_pstn'
    | 'proactive_outbound'
    | 'twilio_whatsapp'
    | 'human_handoff';
  outcome:
    | 'resolved_remotely'
    | 'simulated_recovery'
    | 'dispatched'
    | 'escalated'
    | 'active'
    | 'caller_disconnected'
    | 'technical_failure'
    | 'abandoned'
    | 'unresolved';
  recoveryStatus?: RecoveryStatus;
  executionMode?: 'simulated_demo' | 'live_oem';
  durationSec: number;
  estimatedSavingsLabel: string;
  summary: string;
  twilioCallSid?: string;
  providerMode?: 'twilio_live' | 'simulated_demo';
  recordingAvailable?: boolean;
  recordingUrl?: string;
  recordingFormat?: string;
  recordingSource?: 'live_capture' | 'tts_replay';
  waveformPeaks?: number[];
  callerPeaks?: number[];
  agentPeaks?: number[];
  transcript?: CallTranscriptEntry[];
  englishRecordingAvailable?: boolean;
  englishRecordingUrl?: string;
  englishWaveformPeaks?: number[];
  englishTranscript?: CallTranscriptEntry[];
  qaAudit?: CallQaAudit;
  smsRecap?: HomeownerSmsRecap;
}

export interface HandoffBrief {
  id: string;
  createdAt: string;
  siteId: string;
  customerName: string;
  assignedEngineer: string;
  headline: string;
  callerSentiment: 'calm' | 'concerned' | 'urgent';
  callerLanguage: Exclude<LanguageCode, 'auto'>;
  dispatcherLanguage: Exclude<LanguageCode, 'auto'>;
  keyFacts: string[];
  alreadyAttempted: string[];
  recommendedOpeningCallerLang: string;
  recommendedOpeningEnglish: string;
  safetyWarning: string;
  dispatchDecision: string;
  status: 'whispering' | 'connected' | 'resolved';
  transcriptExcerpt: string;
}

export interface OemConnector {
  id: string;
  vendor: string;
  apiProtocol: string;
  authMode: string;
  status: 'connected' | 'syncing' | 'attention';
  integrationMode?: 'simulated_demo' | 'live_oem';
  managedSites: number;
  lastSyncAt: string;
  supportedCommands: string[];
}

export interface WhatsAppMessage {
  id: string;
  sender: 'customer' | 'agent';
  timestamp: string;
  siteId: string;
  customerName: string;
  language: string;
  messageType: 'text' | 'voice_note' | 'photo';
  body: string;
  imageUrl?: string;
  detectedFault?: string;
}

export type DataResidencyRegion =
  | 'eu-central'
  | 'us-west'
  | 'br-south'
  | 'me-central'
  | 'apac-south'
  | 'jp-east';

export interface ComplianceSettings {
  announceRecordingConsent: boolean;
  redactPiiInTranscripts: boolean;
  enforceNecIecSafetyGate: boolean;
  gdprDataResidency: DataResidencyRegion;
}

export interface JurisdictionComplianceRule {
  id: string;
  region: string;
  framework: string;
  residencyKey: DataResidencyRegion;
  gridCode: string;
  consentType: 'Two-Party Explicit' | 'Prior Notice (Opt-Out)' | 'Localized Statutory Notice';
  recordingRule: string;
  languages: string;
  status: 'enforced' | 'advisory';
}

export interface DailyAnalyticsPoint {
  day: string;
  resolvedRemotely: number;
  dispatched: number;
  escalated: number;
  savingsUsd: number;
  inverterYieldKwh: number;
  baselineYieldKwh: number;
  gridExportSavingsUsd: number;
  faultRatePct: number;
}

export interface HistoricalFaultRatePoint {
  day: string;
  e031RatePct: number;
  g202RatePct: number;
  b114RatePct: number;
  totalFaultRatePct: number;
}

export interface AnalyticsSnapshot {
  totalCalls: number;
  resolvedRemotely: number;
  simulatedRecoveries?: number;
  savingsBasis?: 'demo_baseline' | 'estimated' | 'verified';
  dispatchedCount: number;
  escalatedCount: number;
  deflectionRatePct: number;
  totalSavingsUsd: number;
  avgResolutionSec: number;
  totalInverterYieldKwh: number;
  totalGridExportSavingsUsd: number;
  avgFaultRatePct: number;
  dailyTrend: DailyAnalyticsPoint[];
  historicalFaultRates: HistoricalFaultRatePoint[];
  languageBreakdown: Array<{ language: string; calls: number }>;
  faultSavingsBreakdown: Array<{ faultCode: string; label: string; savingsUsd: number; count: number }>;
}

export const EPC_TENANTS: EpcTenant[] = [
  {
    tenantId: 'EPC-ALL',
    name: 'Global Operations Hub (All Tenants)',
    regionLabel: 'Multi-Region',
    twilioDidNumber: '+1 (415) 555-0192',
    whatsappNumber: 'whatsapp:+14155550192',
    gridStandard: 'IEEE 1547 / EN 50549 / AS 4777',
    nominalVoltageV: 240,
    nominalFreqHz: 60,
    currencySymbol: '$',
    tariffPerKwh: 0.32,
    defaultLanguage: 'auto',
    slaTargetMinutes: 45,
    consentGreeting:
      'This support line is powered by SolarFix Voice AI and may be recorded for safety and warranty documentation.',
  },
  {
    tenantId: 'EPC-NA',
    name: 'SunPeak West EPC',
    regionLabel: 'North America · US West & Southwest',
    twilioDidNumber: '+1 (415) 555-0192',
    whatsappNumber: 'whatsapp:+14155550192',
    gridStandard: 'IEEE 1547 · NEC 690',
    nominalVoltageV: 240,
    nominalFreqHz: 60,
    currencySymbol: '$',
    tariffPerKwh: 0.34,
    defaultLanguage: 'en',
    slaTargetMinutes: 60,
    consentGreeting:
      'Thank you for calling SunPeak West Support powered by SolarFix Voice. Calls are logged for NEC safety and warranty verification.',
  },
  {
    tenantId: 'EPC-EU',
    name: 'HeliosNetz GmbH',
    regionLabel: 'Europe · DACH (Germany / Austria)',
    twilioDidNumber: '+49 89 2154 8810',
    whatsappNumber: 'whatsapp:+498921548810',
    gridStandard: 'VDE-AR-N 4105 · EN 50549',
    nominalVoltageV: 230,
    nominalFreqHz: 50,
    currencySymbol: '€',
    tariffPerKwh: 0.38,
    defaultLanguage: 'de',
    slaTargetMinutes: 45,
    consentGreeting:
      'Willkommen bei HeliosNetz Support (SolarFix Voice). Gemäß DSGVO wird dieses Gespräch zur Störungsbehebung protokolliert.',
  },
  {
    tenantId: 'EPC-LATAM',
    name: 'SolAndes Energía',
    regionLabel: 'Spain & Latin America',
    twilioDidNumber: '+34 91 904 2210',
    whatsappNumber: 'whatsapp:+34919042210',
    gridStandard: 'RD 1699 · IEC 62109',
    nominalVoltageV: 230,
    nominalFreqHz: 50,
    currencySymbol: '€',
    tariffPerKwh: 0.25,
    defaultLanguage: 'es',
    slaTargetMinutes: 60,
    consentGreeting:
      'Gracias por llamar a SolAndes Energía con SolarFix Voice. Esta llamada se registra para diagnóstico técnico y garantía.',
  },
  {
    tenantId: 'EPC-MENA',
    name: 'NoorSolar Gulf LLC',
    regionLabel: 'Middle East & North Africa',
    twilioDidNumber: '+971 4 512 8840',
    whatsappNumber: 'whatsapp:+97145128840',
    gridStandard: 'DEWA DRRG · IEC 62109',
    nominalVoltageV: 230,
    nominalFreqHz: 50,
    currencySymbol: 'AED ',
    tariffPerKwh: 0.38,
    defaultLanguage: 'ar',
    slaTargetMinutes: 45,
    consentGreeting:
      'مرحباً بكم في دعم نور سولار من SolarFix Voice. يتم تسجيل هذه المكالمة لتوثيق السلامة والضمان وفق اللوائح المحلية.',
  },
  {
    tenantId: 'EPC-APAC',
    name: 'SuryaGrid Renewables',
    regionLabel: 'India, Japan & APAC',
    twilioDidNumber: '+91 80 4568 9102',
    whatsappNumber: 'whatsapp:+918045689102',
    gridStandard: 'CEA Regs · JET/JESC · AS/NZS 4777',
    nominalVoltageV: 230,
    nominalFreqHz: 50,
    currencySymbol: '₹',
    tariffPerKwh: 8.5,
    defaultLanguage: 'en',
    slaTargetMinutes: 90,
    consentGreeting:
      'Welcome to SuryaGrid Renewables Voice Support. This diagnostic call is logged for inverter safety compliance.',
  },
];

export const INITIAL_SOLAR_SITES: SolarSite[] = [
  {
    siteId: 'SF-1042',
    tenantId: 'EPC-NA',
    customerName: 'Marcus Vance',
    phone: '+1 (415) 890-4412',
    address: '742 Cedar Ridge Ln, Palo Alto, CA',
    city: 'Palo Alto, USA',
    lat: 37.4419,
    lng: -122.143,
    region: 'NA',
    preferredLanguage: 'en',
    gridStandard: 'IEEE 1547 · 240V/60Hz',
    gridFrequencyHz: 60.02,
    inverterBrand: 'SolarEdge',
    inverterModel: 'SE7600H-US HD-Wave',
    oemConnectorId: 'oem-solaredge',
    serialNumber: 'SE-7600-994821A',
    systemSizeKw: 8.4,
    batteryModel: 'LG RESU 10H Prime',
    batterySocPct: 34,
    gridVoltageV: 256.8,
    dcString1V: 382.0,
    dcString2V: 379.5,
    activeFaultCode: 'E-031',
    status: 'fault',
    warrantyActiveUntil: '2034-06-15',
    lastTelemetryAt: '2 mins ago',
    offlineHours: 2.6,
  },
  {
    siteId: 'SF-2088',
    tenantId: 'EPC-NA',
    customerName: 'Elena Rostova',
    phone: '+1 (512) 443-9021',
    address: '1109 Barton Springs Rd, Austin, TX',
    city: 'Austin, USA',
    lat: 30.2672,
    lng: -97.7431,
    region: 'NA',
    preferredLanguage: 'en',
    gridStandard: 'IEEE 1547 · 240V/60Hz',
    gridFrequencyHz: 59.98,
    inverterBrand: 'Enphase',
    inverterModel: 'IQ8+ Combiner 4C',
    oemConnectorId: 'oem-enphase',
    serialNumber: 'ENP-IQ8-551029C',
    systemSizeKw: 11.2,
    batteryModel: 'Enphase IQ Battery 5P x2',
    batterySocPct: 12,
    gridVoltageV: 241.2,
    dcString1V: 0.0,
    dcString2V: 410.4,
    activeFaultCode: 'B-114',
    status: 'fault',
    warrantyActiveUntil: '2035-11-01',
    lastTelemetryAt: '1 min ago',
    offlineHours: 3.1,
  },
  {
    siteId: 'SF-3190',
    tenantId: 'EPC-NA',
    customerName: 'David Chen',
    phone: '+1 (602) 774-1830',
    address: '4820 Camelback Vista, Scottsdale, AZ',
    city: 'Scottsdale, USA',
    lat: 33.4942,
    lng: -111.9261,
    region: 'NA',
    preferredLanguage: 'en',
    gridStandard: 'IEEE 1547 · 240V/60Hz',
    gridFrequencyHz: 60.0,
    inverterBrand: 'Fronius',
    inverterModel: 'Primo GEN24 10.0 Plus',
    oemConnectorId: 'oem-fronius',
    serialNumber: 'FRN-G24-301144F',
    systemSizeKw: 10.0,
    batteryModel: 'BYD Battery-Box HVM 11.0',
    batterySocPct: 78,
    gridVoltageV: 240.1,
    dcString1V: 445.2,
    dcString2V: 443.8,
    activeFaultCode: 'G-202',
    status: 'warning',
    warrantyActiveUntil: '2033-03-20',
    lastTelemetryAt: '30 secs ago',
    offlineHours: 1.4,
  },
  {
    siteId: 'DE-5012',
    tenantId: 'EPC-EU',
    customerName: 'Lukas Weber',
    phone: '+49 89 4120 7731',
    address: 'Sonnenstraße 18, 80331 München, DE',
    city: 'Munich, Germany',
    lat: 48.1351,
    lng: 11.582,
    region: 'EU',
    preferredLanguage: 'de',
    gridStandard: 'VDE-AR-N 4105 · 230V/50Hz',
    gridFrequencyHz: 50.01,
    inverterBrand: 'SMA',
    inverterModel: 'Sunny Tripower Smart Energy 10.0',
    oemConnectorId: 'oem-sma',
    serialNumber: 'SMA-STP-440912D',
    systemSizeKw: 12.6,
    batteryModel: 'SMA Home Storage 9.8 kWh',
    batterySocPct: 48,
    gridVoltageV: 254.2,
    dcString1V: 512.0,
    dcString2V: 509.4,
    activeFaultCode: 'E-031',
    status: 'fault',
    warrantyActiveUntil: '2035-08-12',
    lastTelemetryAt: '3 mins ago',
    offlineHours: 2.2,
  },
  {
    siteId: 'FR-4210',
    tenantId: 'EPC-EU',
    customerName: 'Camille Laurent',
    phone: '+33 4 72 80 11 45',
    address: '14 Rue de la République, 69002 Lyon, FR',
    city: 'Lyon, France',
    lat: 45.764,
    lng: 4.8357,
    region: 'EU',
    preferredLanguage: 'fr',
    gridStandard: 'UTE C 15-712-1 · EN 50549 · 230V/50Hz',
    gridFrequencyHz: 50.0,
    inverterBrand: 'SMA',
    inverterModel: 'Sunny Boy 6.0 AV-41',
    oemConnectorId: 'oem-sma',
    serialNumber: 'SMA-FR-619204L',
    systemSizeKw: 6.0,
    batteryModel: 'BYD Battery-Box HVS 7.7',
    batterySocPct: 72,
    gridVoltageV: 231.8,
    dcString1V: 412.5,
    dcString2V: 410.1,
    activeFaultCode: null,
    status: 'online',
    warrantyActiveUntil: '2036-04-10',
    lastTelemetryAt: '45 secs ago',
    offlineHours: 0,
  },
  {
    siteId: 'ES-6104',
    tenantId: 'EPC-LATAM',
    customerName: 'Sofía Morales',
    phone: '+34 612 884 390',
    address: 'Calle de Alcalá 214, Madrid, ES',
    city: 'Madrid, Spain',
    lat: 40.4168,
    lng: -3.7038,
    region: 'LATAM',
    preferredLanguage: 'es',
    gridStandard: 'RD 1699 · 230V/50Hz',
    gridFrequencyHz: 49.99,
    inverterBrand: 'Huawei',
    inverterModel: 'SUN2000-8KTL-M1',
    oemConnectorId: 'oem-huawei',
    serialNumber: 'HW-SUN2K-771203E',
    systemSizeKw: 8.0,
    batteryModel: 'Huawei LUNA2000 10kWh',
    batterySocPct: 62,
    gridVoltageV: 231.4,
    dcString1V: 468.0,
    dcString2V: 466.5,
    activeFaultCode: 'G-202',
    status: 'warning',
    warrantyActiveUntil: '2034-12-01',
    lastTelemetryAt: '1 min ago',
    offlineHours: 2.1,
  },
  {
    siteId: 'BR-8105',
    tenantId: 'EPC-LATAM',
    customerName: 'Rafael Oliveira',
    phone: '+55 11 98741-2209',
    address: 'Av. Paulista 1578, São Paulo, SP, BR',
    city: 'São Paulo, Brazil',
    lat: -23.5505,
    lng: -46.6333,
    region: 'LATAM',
    preferredLanguage: 'pt-br',
    gridStandard: 'ANEEL REN 1000 / ABNT NBR 16149 · 220V/60Hz',
    gridFrequencyHz: 60.01,
    inverterBrand: 'Fronius',
    inverterModel: 'Primo 8.2-1',
    oemConnectorId: 'oem-fronius',
    serialNumber: 'FRN-BR-442891S',
    systemSizeKw: 9.6,
    batteryModel: 'BYD Battery-Box HVM 8.3',
    batterySocPct: 41,
    gridVoltageV: 243.6,
    dcString1V: 392.0,
    dcString2V: 389.7,
    activeFaultCode: 'E-031',
    status: 'fault',
    warrantyActiveUntil: '2035-07-01',
    lastTelemetryAt: '2 mins ago',
    offlineHours: 1.8,
  },
  {
    siteId: 'AE-9014',
    tenantId: 'EPC-MENA',
    customerName: 'Tariq Al-Mansoor',
    phone: '+971 50 482 1190',
    address: 'Jumeirah Village Circle, Dubai, UAE',
    city: 'Dubai, UAE',
    lat: 25.2048,
    lng: 55.2708,
    region: 'MENA',
    preferredLanguage: 'ar',
    gridStandard: 'DEWA DRRG · IEC 62109 · 230V/50Hz',
    gridFrequencyHz: 50.0,
    inverterBrand: 'Huawei',
    inverterModel: 'SUN2000-10KTL-M1',
    oemConnectorId: 'oem-huawei',
    serialNumber: 'HW-AE-903418D',
    systemSizeKw: 14.0,
    batteryModel: 'Huawei LUNA2000 15kWh',
    batterySocPct: 26,
    gridVoltageV: 249.5,
    dcString1V: 486.0,
    dcString2V: 342.1,
    activeFaultCode: 'G-202',
    status: 'warning',
    warrantyActiveUntil: '2036-01-20',
    lastTelemetryAt: '1 min ago',
    offlineHours: 1.1,
  },
  {
    siteId: 'IN-7220',
    tenantId: 'EPC-APAC',
    customerName: 'Aarav Mehta',
    phone: '+91 98450 22194',
    address: 'Indiranagar 100ft Rd, Bengaluru, IN',
    city: 'Bengaluru, India',
    lat: 12.9716,
    lng: 77.5946,
    region: 'APAC',
    preferredLanguage: 'hi',
    gridStandard: 'CEA Regs · 230V/50Hz',
    gridFrequencyHz: 50.03,
    inverterBrand: 'Fronius',
    inverterModel: 'Primo 8.2-1',
    oemConnectorId: 'oem-fronius',
    serialNumber: 'FRN-IN-908812H',
    systemSizeKw: 8.2,
    batteryModel: 'Luminous Lithium 10kWh',
    batterySocPct: 81,
    gridVoltageV: 232.0,
    dcString1V: 398.4,
    dcString2V: 396.1,
    activeFaultCode: null,
    status: 'online',
    warrantyActiveUntil: '2036-02-15',
    lastTelemetryAt: 'Just now',
    offlineHours: 0,
  },
  {
    siteId: 'JP-6308',
    tenantId: 'EPC-APAC',
    customerName: 'Kenji Takahashi',
    phone: '+81 3 5550 1842',
    address: 'Setagaya-ku, Tokyo 154-0024, JP',
    city: 'Tokyo, Japan',
    lat: 35.6762,
    lng: 139.6503,
    region: 'APAC',
    preferredLanguage: 'ja',
    gridStandard: 'JET / JESC E0019 · 100/200V/50Hz',
    gridFrequencyHz: 50.01,
    inverterBrand: 'SolarEdge',
    inverterModel: 'SE5000H-JP',
    oemConnectorId: 'oem-solaredge',
    serialNumber: 'SE-JP-550129T',
    systemSizeKw: 6.4,
    batteryModel: 'Omron KP-BT10 9.8kWh',
    batterySocPct: 68,
    gridVoltageV: 202.4,
    dcString1V: 365.0,
    dcString2V: 362.8,
    activeFaultCode: null,
    status: 'online',
    warrantyActiveUntil: '2036-09-01',
    lastTelemetryAt: '40 secs ago',
    offlineHours: 0,
  },
];

export const FAULT_CATALOG: Record<string, FaultDefinition> = {
  'E-031': {
    code: 'E-031',
    title: 'AC Grid Overvoltage Trip',
    severity: 'warning',
    recoverableByHomeowner: true,
    requiresCertifiedTech: false,
    iecOrNecRule: 'IEEE 1547 (>253V) / VDE-AR-N 4105 (>253V 10-min avg)',
    diagnosticSummary:
      'Grid line voltage peaked above 253V AC during midday solar export, triggering protective inverter relay disconnect.',
    voiceGuidedSteps: [
      'Confirm the homeowner is standing safely at the exterior solar AC disconnect switch (never open the inverter cover).',
      'Ask them to toggle the exterior AC solar breaker OFF, wait 45 seconds for capacitor bleed, and toggle it back ON.',
      'Check live telemetry via run_remote_inverter_command (clear_latching_fault) to verify grid voltage settled within regional grid limits.',
      'If grid voltage remains elevated, schedule a utility voltage profile adjustment or technician inspection.',
    ],
    estimatedTruckRollCostUsd: 240,
  },
  'B-114': {
    code: 'B-114',
    title: 'DC String 1 Arc-Fault / BMS Cutoff',
    severity: 'critical',
    recoverableByHomeowner: false,
    requiresCertifiedTech: true,
    iecOrNecRule: 'NEC 690.11 AFCI / IEC 62109-2 Mandatory Isolation',
    diagnosticSummary:
      'Zero voltage detected on DC String 1 alongside low battery BMS protection state. Potential MC4 connector or arc-fault trip.',
    voiceGuidedSteps: [
      'Instruct the homeowner NOT to touch roof wiring or open DC combiner enclosures.',
      'Verify if there is any burning odor or visible breaker trip at the battery wall.',
      'Confirm warranty coverage and immediately dispatch a certified high-voltage technician via schedule_technician_dispatch.',
      'Send SMS or WhatsApp safety & arrival confirmation via send_caller_sms_summary.',
    ],
    estimatedTruckRollCostUsd: 380,
  },
  'G-202': {
    code: 'G-202',
    title: 'Zero-Export CT Clamp Polarity / Comms Drift',
    severity: 'warning',
    recoverableByHomeowner: true,
    requiresCertifiedTech: false,
    iecOrNecRule: 'Export Limit Gateway Sync (Modbus / SunSpec)',
    diagnosticSummary:
      'Gateway telemetry shows export throttling despite healthy DC strings; CT monitor communication needs a soft gateway reboot.',
    voiceGuidedSteps: [
      'Explain that panels are healthy and this is a monitoring gateway sync issue, not hardware damage.',
      'Run a remote gateway soft reboot immediately using run_remote_inverter_command.',
      'Confirm export telemetry resumes and send a recap confirmation.',
    ],
    estimatedTruckRollCostUsd: 195,
  },
};

export const INITIAL_DISPATCH_TICKETS: DispatchTicket[] = [
  {
    id: 'TKT-9081',
    tenantId: 'EPC-NA',
    siteId: 'SF-3190',
    customerName: 'David Chen',
    phone: '+1 (602) 774-1830',
    faultCode: 'G-202',
    issueSummary: 'Gateway CT comms drift cleared via remote soft reboot during voice triage.',
    priority: 'resolved_remotely',
    status: 'resolved_by_voice',
    assignedTechnician: 'Auto-Resolved (SolarFix Voice)',
    scheduledWindow: 'Completed',
    warrantyCovered: true,
    createdAt: '14 mins ago',
    channel: 'twilio_pstn',
  },
  {
    id: 'TKT-9078',
    tenantId: 'EPC-NA',
    siteId: 'SF-2088',
    customerName: 'Elena Rostova',
    phone: '+1 (512) 443-9021',
    faultCode: 'B-114',
    issueSummary: 'DC String 1 zero-voltage arc-fault cutoff; BMS at 12% SoC. Certified tech required.',
    priority: 'urgent',
    status: 'in_triage',
    assignedTechnician: 'Pending Dispatch',
    scheduledWindow: 'Awaiting Caller Confirmation',
    warrantyCovered: true,
    createdAt: '32 mins ago',
    channel: 'gemini_live_web',
  },
  {
    id: 'TKT-9075',
    tenantId: 'EPC-EU',
    siteId: 'DE-5012',
    customerName: 'Lukas Weber',
    phone: '+49 89 4120 7731',
    faultCode: 'E-031',
    issueSummary: 'VDE-AR-N 4105 254.2V overvoltage trip detected in Munich; queued for proactive call.',
    priority: 'standard',
    status: 'in_triage',
    assignedTechnician: 'Pending Voice Triage',
    scheduledWindow: 'Proactive Call Ready',
    warrantyCovered: true,
    createdAt: '45 mins ago',
    channel: 'proactive_outbound',
  },
];

export const INITIAL_CALL_SESSIONS: CallSessionRecord[] = [
  {
    id: 'CALL-412',
    tenantId: 'EPC-NA',
    startedAt: '11:24 AM',
    callerName: 'David Chen',
    siteId: 'SF-3190',
    language: 'EN',
    channel: 'twilio_pstn',
    outcome: 'resolved_remotely',
    durationSec: 118,
    estimatedSavingsLabel: '$195 truck roll avoided',
    summary: 'Verified G-202 CT comms drift, executed remote gateway reboot.',
  },
  {
    id: 'CALL-411',
    tenantId: 'EPC-LATAM',
    startedAt: '10:51 AM',
    callerName: 'Sofía Morales',
    siteId: 'ES-6104',
    language: 'ES',
    channel: 'twilio_whatsapp',
    outcome: 'resolved_remotely',
    durationSec: 92,
    estimatedSavingsLabel: '€180 dispatch avoided',
    summary: 'Spanish WhatsApp voice & photo triage confirmed Huawei SUN2000 CT sync.',
  },
];

export const INITIAL_HANDOFF_BRIEFS: HandoffBrief[] = [
  {
    id: 'HO-301',
    createdAt: '11:12 AM',
    siteId: 'DE-5012',
    customerName: 'Lukas Weber',
    assignedEngineer: 'Maya Lin',
    headline: 'Munich VDE-AR-N 4105 Overvoltage Persistence — Live German Bridge Ready',
    callerSentiment: 'concerned',
    callerLanguage: 'de',
    dispatcherLanguage: 'en',
    keyFacts: [
      'SMA Sunny Tripower 10.0 reporting E-031 at 254.2V AC (50.01Hz).',
      'DC Strings 1 & 2 balanced (512V / 509V); Home Storage SoC at 48%.',
      'Warranty active through 2035-08-12 under HeliosNetz GmbH.',
    ],
    alreadyAttempted: [
      'Verified live telemetry and VDE-AR-N 4105 10-minute rolling voltage rule.',
      'Prepared exterior AC disconnect reset guidance; caller asked to confirm with a live engineer.',
    ],
    recommendedOpeningCallerLang:
      'Hallo Herr Weber, hier ist Maya Lin von HeliosNetz. Ich habe die Telemetrie Ihrer Anlage DE-5012 vorliegen und helfe Ihnen jetzt direkt beim sicheren Reset.',
    recommendedOpeningEnglish:
      'Hello Mr. Weber, this is Maya Lin from HeliosNetz. I have your DE-5012 telemetry right in front of me and will guide you through the safe reset now.',
    safetyWarning: 'Keep inverter cover closed; use exterior AC disconnect switch only.',
    dispatchDecision: 'Hold truck roll pending 45-second breaker cycle; escalate to utility if >253V persists.',
    status: 'connected',
    transcriptExcerpt:
      'Lukas Weber: Mein SMA Sunny Tripower zeigt wieder Fehler E-031 bei 254 Volt. Kann ein Techniker kurz sprechen?',
  },
];

export const INITIAL_OEM_CONNECTORS: OemConnector[] = [
  {
    id: 'oem-solaredge',
    vendor: 'SolarEdge Monitoring API',
    apiProtocol: 'REST + SunSpec Modbus',
    authMode: 'OAuth 2.0 / API Key',
    status: 'connected',
    integrationMode: 'simulated_demo',
    managedSites: 1420,
    lastSyncAt: 'Simulated sample',
    supportedCommands: ['read_telemetry', 'clear_latching_fault', 'set_export_limit'],
  },
  {
    id: 'oem-enphase',
    vendor: 'Enphase Enlighten v4',
    apiProtocol: 'REST Webhook + Envoy Local',
    authMode: 'OAuth 2.0 PKCE',
    status: 'connected',
    integrationMode: 'simulated_demo',
    managedSites: 2180,
    lastSyncAt: 'Simulated sample',
    supportedCommands: ['read_microinverters', 'bms_status', 'gateway_reboot'],
  },
  {
    id: 'oem-fronius',
    vendor: 'Fronius Solar.web',
    apiProtocol: 'Solar API JSON v1',
    authMode: 'Partner Access Token',
    status: 'connected',
    integrationMode: 'simulated_demo',
    managedSites: 890,
    lastSyncAt: 'Simulated sample',
    supportedCommands: ['soft_reboot', 'read_dc_strings', 'clear_latching_fault'],
  },
  {
    id: 'oem-sma',
    vendor: 'SMA Sunny Portal (ennexOS)',
    apiProtocol: 'ennexOS REST + VDE Telemetry',
    authMode: 'mTLS + OAuth Client',
    status: 'connected',
    integrationMode: 'simulated_demo',
    managedSites: 640,
    lastSyncAt: 'Simulated sample',
    supportedCommands: ['read_grid_profile', 'soft_reboot', 'export_event_log'],
  },
  {
    id: 'oem-huawei',
    vendor: 'Huawei FusionSolar',
    apiProtocol: 'Northbound OpenAPI v1',
    authMode: 'Token Session + HMAC',
    status: 'connected',
    integrationMode: 'simulated_demo',
    managedSites: 1150,
    lastSyncAt: 'Simulated sample',
    supportedCommands: ['read_luna_bms', 'soft_reboot', 'read_dc_strings'],
  },
];

export const INITIAL_WHATSAPP_MESSAGES: WhatsAppMessage[] = [
  {
    id: 'WA-101',
    sender: 'customer',
    timestamp: '11:18 AM',
    siteId: 'ES-6104',
    customerName: 'Sofía Morales',
    language: 'ES',
    messageType: 'text',
    body: 'Hola, mi inversor Huawei SUN2000 en Madrid muestra alerta G-202 y no está exportando a la red.',
  },
  {
    id: 'WA-102',
    sender: 'agent',
    timestamp: '11:18 AM',
    siteId: 'ES-6104',
    customerName: 'Sofía Morales',
    language: 'ES',
    messageType: 'text',
    body: 'Hola Sofía, soy SolarFix Voice. Revisé tu sistema ES-6104: tus paneles están sanos (468V DC) y la batería está al 62%. Voy a reiniciar remotamente la pasarela CT ahora mismo. Confirmado: exportación restablecida bajo RD 1699 (231.4V / 50Hz).',
    detectedFault: 'G-202',
  },
];

export const INITIAL_COMPLIANCE_SETTINGS: ComplianceSettings = {
  announceRecordingConsent: true,
  redactPiiInTranscripts: false,
  enforceNecIecSafetyGate: true,
  gdprDataResidency: 'eu-central',
};

export const QUICK_SCENARIOS = [
  {
    id: 'e031',
    label: 'US · E-031 Overvoltage',
    siteId: 'SF-1042',
    language: 'en' as LanguageCode,
    utterance:
      'Hi, my name is Marcus Vance, site SF-1042. My SolarEdge inverter has a red fault light showing code E-031 and stopped producing power.',
  },
  {
    id: 'b114',
    label: 'US · Critical Arc-Fault B-114',
    siteId: 'SF-2088',
    language: 'en' as LanguageCode,
    utterance:
      'Hello, this is Elena Rostova at site SF-2088. My Enphase battery is down to 12 percent and the app says fault B-114 on string one.',
  },
  {
    id: 'de-e031',
    label: 'DE · München E-031 (Deutsch)',
    siteId: 'DE-5012',
    language: 'de' as LanguageCode,
    utterance:
      'Hallo, hier ist Lukas Weber, Anlage DE-5012 in München. Mein SMA Sunny Tripower zeigt Fehler E-031 Netzüberspannung bei 254 Volt.',
  },
  {
    id: 'es-g202',
    label: 'ES · Madrid G-202 (Español)',
    siteId: 'ES-6104',
    language: 'es' as LanguageCode,
    utterance:
      'Hola, soy Sofía Morales del sitio ES-6104 en Madrid. Mi inversor Huawei marca el código G-202 y no exporta energía.',
  },
];

export const TRANSLATE_QUICK_PHRASES: Array<{
  id: string;
  direction: 'caller_to_dispatcher' | 'dispatcher_to_caller';
  sourceLang: Exclude<LanguageCode, 'auto'>;
  targetLang: Exclude<LanguageCode, 'auto'>;
  label: string;
  text: string;
}> = [
  {
    id: 'de-caller',
    direction: 'caller_to_dispatcher',
    sourceLang: 'de',
    targetLang: 'en',
    label: 'DE Caller · E-031',
    text: 'Mein Wechselrichter blinkt rot und zeigt 254 Volt Überspannung. Soll ich den AC-Trennschalter draußen abschalten?',
  },
  {
    id: 'en-dispatch-de',
    direction: 'dispatcher_to_caller',
    sourceLang: 'en',
    targetLang: 'de',
    label: 'EN Engineer → DE',
    text: 'Yes, please turn only the exterior AC disconnect switch off, wait 45 seconds, and turn it back on. Do not open the inverter cover.',
  },
  {
    id: 'es-caller',
    direction: 'caller_to_dispatcher',
    sourceLang: 'es',
    targetLang: 'en',
    label: 'ES Caller · G-202',
    text: 'Hola, mi sistema no exporta energía desde el mediodía y la batería sigue al sesenta por ciento.',
  },
  {
    id: 'en-dispatch-es',
    direction: 'dispatcher_to_caller',
    sourceLang: 'en',
    targetLang: 'es',
    label: 'EN Engineer → ES',
    text: 'Your solar panels are healthy. I am sending a remote gateway reboot right now and confirming export telemetry in thirty seconds.',
  },
  {
    id: 'hi-caller',
    direction: 'caller_to_dispatcher',
    sourceLang: 'hi',
    targetLang: 'en',
    label: 'HI Caller · Status',
    text: 'नमस्ते, मेरे इन्वर्टर की स्क्रीन बंद है लेकिन बैटरी इंडिकेटर हरे रंग में चमक रहा है। क्या मुझे तकनीशियन चाहिए?',
  },
  {
    id: 'fr-caller',
    direction: 'caller_to_dispatcher',
    sourceLang: 'fr',
    targetLang: 'en',
    label: 'FR Caller · Status',
    text: 'Bonjour, mon onduleur SMA à Lyon affiche une alerte tension. Est-ce que je dois couper le disjoncteur AC extérieur ?',
  },
  {
    id: 'pt-br-caller',
    direction: 'caller_to_dispatcher',
    sourceLang: 'pt-br',
    targetLang: 'en',
    label: 'PT-BR Caller · E-031',
    text: 'Olá, meu inversor Fronius em São Paulo mostrou o código E-031 por sobretensão na rede. Pode verificar a telemetria?',
  },
  {
    id: 'ar-caller',
    direction: 'caller_to_dispatcher',
    sourceLang: 'ar',
    targetLang: 'en',
    label: 'AR Caller · G-202',
    text: 'مرحباً، نظام الطاقة الشمسية في دبي لا يصدّر الكهرباء للشبكة ويظهر رمز G-202. هل يمكن إعادة تشغيل البوابة عن بُعد؟',
  },
  {
    id: 'ja-caller',
    direction: 'caller_to_dispatcher',
    sourceLang: 'ja',
    targetLang: 'en',
    label: 'JA Caller · Check',
    text: 'こんにちは。東京の自宅パワコンの通信ステータスを確認していただけますか？電池残量は68%です。',
  },
];

export const SAMPLE_FAULT_IMAGE_PATH =
  '/src/assets/images/sample_inverter_fault_display_1796500219114.jpg';

export const LANGUAGE_LABELS: Record<Exclude<LanguageCode, 'auto'>, string> = {
  en: 'English',
  es: 'Español',
  de: 'Deutsch',
  fr: 'Français',
  pt: 'Português',
  'pt-br': 'Português (BR)',
  ar: 'العربية',
  hi: 'हिन्दी',
  ja: '日本語',
};

export const DATA_RESIDENCY_LABELS: Record<DataResidencyRegion, string> = {
  'eu-central': 'eu-central (Frankfurt · GDPR)',
  'us-west': 'us-west (Oregon · CCPA / Two-Party)',
  'br-south': 'br-south (São Paulo · LGPD)',
  'me-central': 'me-central (Dubai · UAE PDPL)',
  'apac-south': 'apac-south (Mumbai · India DPDP)',
  'jp-east': 'jp-east (Tokyo · Japan APPI)',
};

export const JURISDICTION_COMPLIANCE_MATRIX: JurisdictionComplianceRule[] = [
  {
    id: 'eu-gdpr',
    region: 'EU / EEA',
    framework: 'GDPR Art. 13 & ePrivacy',
    residencyKey: 'eu-central',
    gridCode: 'VDE-AR-N 4105 · UTE C 15-712-1',
    consentType: 'Two-Party Explicit',
    recordingRule: 'Play localized notice & record purpose before diagnostics; 90-day erasure right.',
    languages: 'DE, FR, ES',
    status: 'enforced',
  },
  {
    id: 'us-two-party',
    region: 'United States',
    framework: 'FCC & CA/FL/WA Two-Party Consent',
    residencyKey: 'us-west',
    gridCode: 'IEEE 1547 · NEC 690.11',
    consentType: 'Two-Party Explicit',
    recordingRule: 'Mandatory audible AI & recording disclosure at call pickup in all-party states.',
    languages: 'EN, ES',
    status: 'enforced',
  },
  {
    id: 'br-lgpd',
    region: 'Brazil',
    framework: 'LGPD (Law 13.709/2018)',
    residencyKey: 'br-south',
    gridCode: 'ANEEL REN 1000 · ABNT NBR 16149',
    consentType: 'Localized Statutory Notice',
    recordingRule: 'Document legal basis for maintenance logs; PT-BR consent greeting required.',
    languages: 'PT-BR',
    status: 'enforced',
  },
  {
    id: 'in-dpdp',
    region: 'India',
    framework: 'DPDP Act 2023',
    residencyKey: 'apac-south',
    gridCode: 'CEA Technical Regs',
    consentType: 'Localized Statutory Notice',
    recordingRule: 'Itemized English/Hindi notice with PII redaction option for warranty transcripts.',
    languages: 'EN, HI',
    status: 'enforced',
  },
  {
    id: 'ae-pdpl',
    region: 'UAE / MENA',
    framework: 'Federal Decree-Law 45/2021 (PDPL)',
    residencyKey: 'me-central',
    gridCode: 'DEWA DRRG · IEC 62109',
    consentType: 'Two-Party Explicit',
    recordingRule: 'Arabic-first RTL consent prompt & GCC regional retention controls.',
    languages: 'AR, EN',
    status: 'enforced',
  },
  {
    id: 'jp-appi',
    region: 'Japan',
    framework: 'APPI (2022 Amendment)',
    residencyKey: 'jp-east',
    gridCode: 'JET / JESC E0019',
    consentType: 'Prior Notice (Opt-Out)',
    recordingRule: 'State purpose of telemetry recording clearly in Japanese before remote checks.',
    languages: 'JA',
    status: 'enforced',
  },
];

export const INITIAL_VAN_INVENTORY: VanInventoryItem[] = [
  {
    id: 'INV-101',
    tenantId: 'EPC-NA',
    sku: 'SE-7600H-SWAP',
    partName: 'SolarEdge HD-Wave 7.6kW Inverter',
    category: 'inverter',
    truckId: 'Van-01 · SF Bay',
    quantity: 1,
    minStock: 2,
    unitCostUsd: 1480,
    compatibleBrands: 'SolarEdge',
  },
  {
    id: 'INV-102',
    tenantId: 'EPC-NA',
    sku: 'ENP-IQ8P-4PK',
    partName: 'Enphase IQ8+ Microinverter Pack (4x)',
    category: 'inverter',
    truckId: 'Van-02 · Austin',
    quantity: 3,
    minStock: 2,
    unitCostUsd: 690,
    compatibleBrands: 'Enphase',
  },
  {
    id: 'INV-103',
    tenantId: 'EPC-NA',
    sku: 'MC4-HV-PAIR',
    partName: 'MC4 1500V DC Connector Pair',
    category: 'connector',
    truckId: 'Van-02 · Austin',
    quantity: 4,
    minStock: 10,
    unitCostUsd: 14,
    compatibleBrands: 'Universal DC',
  },
  {
    id: 'INV-104',
    tenantId: 'EPC-NA',
    sku: 'FUSE-DC-20A',
    partName: '20A gPV Solar String Fuse',
    category: 'breaker',
    truckId: 'Van-01 · SF Bay',
    quantity: 12,
    minStock: 6,
    unitCostUsd: 19,
    compatibleBrands: 'Universal DC',
  },
  {
    id: 'INV-105',
    tenantId: 'EPC-EU',
    sku: 'AC-DISC-60A',
    partName: 'Exterior 60A Fusible AC Disconnect',
    category: 'breaker',
    truckId: 'Van-03 · Munich',
    quantity: 2,
    minStock: 3,
    unitCostUsd: 125,
    compatibleBrands: 'SMA / Fronius / Huawei',
  },
  {
    id: 'INV-106',
    tenantId: 'EPC-EU',
    sku: 'CT-CLAMP-200A',
    partName: 'Zero-Export Split-Core CT Sensor',
    category: 'sensor',
    truckId: 'Van-03 · Munich',
    quantity: 6,
    minStock: 4,
    unitCostUsd: 68,
    compatibleBrands: 'Huawei / Fronius / SMA',
  },
];
