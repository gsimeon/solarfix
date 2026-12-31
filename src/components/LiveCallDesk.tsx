import { apiFetch } from '../lib/apiAuth';
import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  FileDown,
  ImagePlus,
  Mic,
  MicOff,
  Phone,
  PhoneForwarded,
  PhoneOff,
  PhoneOutgoing,
  Play,
  Search,
  Send,
  ShieldCheck,
  Volume2,
  Wrench,
} from 'lucide-react';
import { AnnotatedPhotoCard } from './AnnotatedPhotoCard';
import { CallRecordingPlayer } from './CallRecordingPlayer';
import { MultiCallerSwitchboard } from './MultiCallerSwitchboard';
import { WarrantyClaimReportModal } from './WarrantyClaimReportModal';
import { exportComplianceAndQaAuditPdf } from '../lib/auditPdfExport';
import {
  AnnotatedPhotoDiagnostic,
  CallSessionRecord,
  ComplianceSettings,
  EpcTenant,
  isRtlLanguage,
  LanguageCode,
  PhotoHotspot,
  QUICK_SCENARIOS,
  SAMPLE_FAULT_IMAGE_PATH,
  SolarSite,
  SwitchboardCaller,
  ToolExecutionLog,
} from '../shared/solarData';
import { TranscriptTurn, VoiceCallStatus } from '../hooks/useGeminiLiveVoice';

interface LiveCallDeskProps {
  sites: SolarSite[];
  activeTenant: EpcTenant;
  compliance: ComplianceSettings;
  toolLogs: ToolExecutionLog[];
  callSessions: CallSessionRecord[];
  switchboardQueue: SwitchboardCaller[];
  twilioConfigured?: boolean;
  voiceState: {
    status: VoiceCallStatus;
    errorMessage: string | null;
    isMuted: boolean;
    setIsMuted: (v: boolean) => void;
    cameraActive: boolean;
    startCamera: () => Promise<void>;
    stopCamera: () => void;
    videoElementRef: React.MutableRefObject<HTMLVideoElement | null>;
    sendVideoFrame: (base64Jpeg: string, previewUrl?: string) => void;
    voiceName: string;
    setVoiceName: (v: string) => void;
    language: LanguageCode;
    setLanguage: (lang: LanguageCode) => void;
    transcript: TranscriptTurn[];
    durationSec: number;
    audioLevel: number;
    isUploadingRecording?: boolean;
    startCall: (opts?: {
      voice?: string;
      language?: LanguageCode;
      tenantId?: string;
    }) => Promise<void>;
    endCall: () => void;
    sendCallerText: (text: string) => void;
  };
  onStateRefresh: () => void;
  onEscalateToHandoff: (siteId: string, transcriptText: string) => void;
}

const VOICE_OPTIONS = [
  { id: 'Zephyr', label: 'Zephyr · Lead Engineer' },
  { id: 'Kore', label: 'Kore · Warm Specialist' },
  { id: 'Puck', label: 'Puck · Dispatch Ops' },
  { id: 'Charon', label: 'Charon · Deep Technical' },
];

const LANGUAGE_OPTIONS: Array<{ id: LanguageCode; label: string }> = [
  { id: 'auto', label: 'Auto-Detect Language' },
  { id: 'en', label: 'English (EN)' },
  { id: 'es', label: 'Español (ES)' },
  { id: 'de', label: 'Deutsch (DE)' },
  { id: 'fr', label: 'Français (FR)' },
  { id: 'pt', label: 'Português (PT)' },
  { id: 'pt-br', label: 'Português BR (PT-BR)' },
  { id: 'ar', label: 'العربية (AR · RTL)' },
  { id: 'hi', label: 'हिन्दी (HI)' },
  { id: 'ja', label: '日本語 (JA)' },
];

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function redactPii(text: string): string {
  return text
    .replace(/\+?\d[\d\s\-()]{7,}\d/g, '[REDACTED PHONE]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED EMAIL]');
}

export const LiveCallDesk: React.FC<LiveCallDeskProps> = ({
  sites,
  activeTenant,
  compliance,
  toolLogs,
  callSessions,
  switchboardQueue,
  twilioConfigured = false,
  voiceState,
  onStateRefresh,
  onEscalateToHandoff,
}) => {
  const [textInput, setTextInput] = useState('');
  const [selectedSiteId, setSelectedSiteId] = useState<string>(sites[0]?.siteId ?? 'SF-1042');
  const [fallbackMessages, setFallbackMessages] = useState<TranscriptTurn[]>([]);
  const [isSendingFallback, setIsSendingFallback] = useState(false);
  const [isInspectingVision, setIsInspectingVision] = useState(false);
  const [isTriggeringOutbound, setIsTriggeringOutbound] = useState(false);
  const [selectedRecordingId, setSelectedRecordingId] = useState<string | null>(null);
  const [generatingReplayId, setGeneratingReplayId] = useState<string | null>(null);
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [auditingId, setAuditingId] = useState<string | null>(null);
  const [sendingSmsId, setSendingSmsId] = useState<string | null>(null);
  const [recordingActionError, setRecordingActionError] = useState<string | null>(null);
  const [sessionSearch, setSessionSearch] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<string>('all');
  const [langFilter, setLangFilter] = useState<string>('all');
  const [warrantyModalSession, setWarrantyModalSession] = useState<CallSessionRecord | null>(null);
  const [annotatedDiagnostic, setAnnotatedDiagnostic] = useState<AnnotatedPhotoDiagnostic | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const tenantSites =
    activeTenant.tenantId === 'EPC-ALL'
      ? sites
      : sites.filter((s) => s.tenantId === activeTenant.tenantId);
  const availableSites = tenantSites.length > 0 ? tenantSites : sites;
  const activeSite =
    availableSites.find((s) => s.siteId === selectedSiteId) ?? availableSites[0];
  const isInterrupted = voiceState.status === 'interrupted';
  const isReconnecting = voiceState.status === 'reconnecting';
  const isEnded = voiceState.status === 'ended';
  const isError = voiceState.status === 'error';
  const isLive = voiceState.status === 'live' || isInterrupted;
  const isConnecting = voiceState.status === 'connecting' || isReconnecting;
  const selectedSession =
    selectedRecordingId
      ? callSessions.find((c) => c.id === selectedRecordingId) ?? null
      : null;

  const filteredSessions = callSessions.filter((c) => {
    if (outcomeFilter !== 'all' && c.outcome !== outcomeFilter) return false;
    if (langFilter !== 'all' && c.language.toUpperCase() !== langFilter) return false;
    if (!sessionSearch.trim()) return true;
    const q = sessionSearch.toLowerCase();
    const transcriptHit = (c.transcript ?? []).some((t) => t.text.toLowerCase().includes(q));
    return (
      c.id.toLowerCase().includes(q) ||
      c.callerName.toLowerCase().includes(q) ||
      c.siteId.toLowerCase().includes(q) ||
      c.summary.toLowerCase().includes(q) ||
      transcriptHit
    );
  });

  const handleGenerateReplay = async (callId: string) => {
    setGeneratingReplayId(callId);
    setRecordingActionError(null);
    try {
      const res = await apiFetch(`/api/recordings/${encodeURIComponent(callId)}/generate-replay`, {
        method: 'POST',
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setRecordingActionError(data.error || 'Failed to generate replay audio.');
        return;
      }
      onStateRefresh();
    } catch {
      setRecordingActionError('Network error while generating replay audio.');
    } finally {
      setGeneratingReplayId(null);
    }
  };

  const handleTranslateEnglish = async (callId: string): Promise<boolean> => {
    setTranslatingId(callId);
    setRecordingActionError(null);
    try {
      const res = await apiFetch(`/api/recordings/${encodeURIComponent(callId)}/translate-english`, {
        method: 'POST',
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setRecordingActionError(data.error || 'Failed to generate English audio.');
        return false;
      }
      onStateRefresh();
      return true;
    } catch {
      setRecordingActionError('Network error while translating recording.');
      return false;
    } finally {
      setTranslatingId(null);
    }
  };

  const handleRunQaAudit = async (callId: string) => {
    setAuditingId(callId);
    setRecordingActionError(null);
    try {
      const res = await apiFetch(`/api/recordings/${encodeURIComponent(callId)}/qa-audit`, {
        method: 'POST',
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setRecordingActionError(data.error || 'Failed to run safety audit.');
        return;
      }
      onStateRefresh();
    } catch {
      setRecordingActionError('Network error while running safety audit.');
    } finally {
      setAuditingId(null);
    }
  };

  const handleSendSmsRecap = async (callId: string) => {
    setSendingSmsId(callId);
    setRecordingActionError(null);
    try {
      const res = await apiFetch(`/api/recordings/${encodeURIComponent(callId)}/sms-recap`, {
        method: 'POST',
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setRecordingActionError(data.error || 'Failed to send homeowner SMS recap.');
        return;
      }
      onStateRefresh();
    } catch {
      setRecordingActionError('Network error while sending SMS recap.');
    } finally {
      setSendingSmsId(null);
    }
  };

  const handleSelectRecording = (session: CallSessionRecord) => {
    if (session.outcome === 'active') return;
    setRecordingActionError(null);
    setSelectedRecordingId((prev) => (prev === session.id ? null : session.id));
  };

  const displayedTranscript =
    voiceState.transcript.length > 0 ? voiceState.transcript : fallbackMessages;

  const handleSendText = async (utterance: string, overrideLang?: LanguageCode) => {
    const trimmed = utterance.trim();
    if (!trimmed) return;

    if (isLive) {
      voiceState.sendCallerText(trimmed);
      setTextInput('');
      return;
    }

    const nowLabel = new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const nextUserTurn: TranscriptTurn = {
      id: `caller-sim-${Date.now()}`,
      role: 'caller',
      text: trimmed,
      timestamp: nowLabel,
    };
    const nextHistory = [...fallbackMessages, nextUserTurn];
    setFallbackMessages(nextHistory);
    setTextInput('');
    setIsSendingFallback(true);

    try {
      const apiHistory = nextHistory
        .filter((t) => t.role === 'caller' || t.role === 'agent')
        .map((t) => ({
          role: t.role === 'caller' ? ('user' as const) : ('model' as const),
          text: t.text,
        }));

      const res = await apiFetch('/api/ai/triage-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          history: apiHistory,
          language: overrideLang || voiceState.language,
          tenantId: activeTenant.tenantId,
        }),
      });
      const data = (await res.json()) as {
        reply?: string;
        executedTools?: ToolExecutionLog[];
        error?: string;
      };

      const additions: TranscriptTurn[] = [];
      for (const t of data.executedTools ?? []) {
        additions.push({
          id: t.id,
          role: 'tool',
          text: t.resultSummary,
          timestamp: t.timestamp,
          toolLog: t,
        });
      }
      additions.push({
        id: `agent-sim-${Date.now()}`,
        role: 'agent',
        text: data.error
          ? `System notice: ${data.error}`
          : data.reply || 'Telemetry checked.',
        timestamp: new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      });
      setFallbackMessages((prev) => [...prev, ...additions]);
      onStateRefresh();
    } catch {
      setFallbackMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'agent',
          text: 'Could not reach triage service. Please check server status.',
          timestamp: nowLabel,
        },
      ]);
    } finally {
      setIsSendingFallback(false);
    }
  };

  const handleScenarioClick = (scenario: (typeof QUICK_SCENARIOS)[number]) => {
    setSelectedSiteId(scenario.siteId);
    void handleSendText(scenario.utterance, scenario.language);
  };

  const handleInspectPhoto = async (opts: { imageBase64?: string; useSample?: boolean; previewUrl?: string }) => {
    if (isLive && opts.imageBase64) {
      voiceState.sendVideoFrame(opts.imageBase64, opts.previewUrl);
      return;
    }

    setIsInspectingVision(true);
    const nowLabel = new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

    if (isLive && opts.useSample) {
      // Fetch sample image bytes and push into live Gemini session
      try {
        const imgResp = await fetch(SAMPLE_FAULT_IMAGE_PATH);
        const blob = await imgResp.blob();
        const reader = new FileReader();
        reader.onloadend = () => {
          const dataUrl = String(reader.result || '');
          if (dataUrl.includes(',')) {
            voiceState.sendVideoFrame(dataUrl.split(',')[1], SAMPLE_FAULT_IMAGE_PATH);
          }
          setIsInspectingVision(false);
        };
        reader.readAsDataURL(blob);
        return;
      } catch {
        // Fallback to REST vision inspection
      }
    }

    setFallbackMessages((prev) => [
      ...prev,
      {
        id: `caller-photo-${Date.now()}`,
        role: 'caller',
        text: 'Shared inverter display photo for multimodal fault inspection.',
        imageUrl: opts.previewUrl || (opts.useSample ? SAMPLE_FAULT_IMAGE_PATH : undefined),
        timestamp: nowLabel,
      },
    ]);

    try {
      const res = await apiFetch('/api/ai/vision-inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: opts.imageBase64,
          useSampleFaultImage: opts.useSample,
          siteId: activeSite.siteId,
          language: voiceState.language,
        }),
      });
      const data = (await res.json()) as {
        reply?: string;
        executedTools?: ToolExecutionLog[];
        hotspots?: PhotoHotspot[];
        annotationSource?: 'gemini_vision' | 'diagnostic_overlay';
        faultCode?: string | null;
        error?: string;
      };

      if (data.hotspots && data.hotspots.length > 0) {
        setAnnotatedDiagnostic({
          imageUrl: opts.previewUrl || SAMPLE_FAULT_IMAGE_PATH,
          siteId: activeSite.siteId,
          faultCode: data.faultCode ?? activeSite.activeFaultCode,
          summary: data.reply || 'Inverter photo analyzed with safety hotspot overlays.',
          hotspots: data.hotspots,
          source: data.annotationSource || 'diagnostic_overlay',
        });
      }

      const additions: TranscriptTurn[] = [];
      for (const t of data.executedTools ?? []) {
        additions.push({
          id: t.id,
          role: 'tool',
          text: t.resultSummary,
          timestamp: t.timestamp,
          toolLog: t,
        });
      }
      additions.push({
        id: `agent-vision-${Date.now()}`,
        role: 'agent',
        text: data.error ? `Vision notice: ${data.error}` : data.reply || 'Photo inspected.',
        timestamp: nowLabel,
      });
      setFallbackMessages((prev) => [...prev, ...additions]);
      onStateRefresh();
    } finally {
      setIsInspectingVision(false);
    }
  };

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.split(',')[1];
      if (base64) {
        void handleInspectPhoto({ imageBase64: base64, previewUrl: dataUrl });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleTriggerProactiveOutbound = async () => {
    setIsTriggeringOutbound(true);
    try {
      const res = await apiFetch('/api/outbound/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId: activeSite.siteId, tenantId: activeTenant.tenantId }),
      });
      const data = (await res.json()) as {
        reply?: string;
        executedTools?: ToolExecutionLog[];
        providerMode?: 'twilio_live' | 'simulated_demo';
        error?: string;
      };
      const nowLabel = new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const additions: TranscriptTurn[] = [];
      for (const t of data.executedTools ?? []) {
        additions.push({
          id: t.id,
          role: 'tool',
          text: t.resultSummary,
          timestamp: t.timestamp,
          toolLog: t,
        });
      }
      if (data.error) {
        additions.push({
          id: `outbound-err-${Date.now()}`,
          role: 'agent',
          text: `[Outbound Trigger Error] ${data.error}`,
          timestamp: nowLabel,
        });
      } else if (data.reply) {
        const prefix =
          data.providerMode === 'twilio_live'
            ? `Twilio Live Outbound Call to ${activeSite.customerName}`
            : `Simulated Outbound Demo for ${activeSite.customerName}`;
        additions.push({
          id: `outbound-${Date.now()}`,
          role: 'agent',
          text: `[${prefix}] ${data.reply}`,
          timestamp: nowLabel,
        });
      }
      setFallbackMessages((prev) => [...prev, ...additions]);
      onStateRefresh();
    } finally {
      setIsTriggeringOutbound(false);
    }
  };

  const bars = Array.from({ length: 24 }, (_, idx) => {
    const centerBias = 1 - Math.abs(idx - 11.5) / 12;
    const base = isLive ? 0.14 + voiceState.audioLevel * 0.86 * centerBias : 0.08;
    const jitter = isLive ? ((idx * 37) % 10) * 0.025 * voiceState.audioLevel : 0;
    return Math.min(1, base + jitter);
  });

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left 7 Columns: Live Voice + Multimodal Camera Desk */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
          <div className="p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span>{activeTenant.name}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{activeTenant.gridStandard}</span>
                {voiceState.status === 'connecting' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5 text-amber-700 font-medium">
                      <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                      Connecting…
                    </span>
                  </>
                )}
                {voiceState.status === 'reconnecting' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5 text-amber-700 font-medium">
                      <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping" />
                      Reconnecting…
                    </span>
                  </>
                )}
                {voiceState.status === 'live' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                      <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse" />
                      Live {formatDuration(voiceState.durationSec)}
                    </span>
                  </>
                )}
                {isInterrupted && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5 text-amber-700 font-medium">
                      <span className="w-2 h-2 rounded-full bg-amber-500" />
                      Interrupted · Listening {formatDuration(voiceState.durationSec)}
                    </span>
                  </>
                )}
                {isEnded && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
                      Call Ended · {formatDuration(voiceState.durationSec)}
                    </span>
                  </>
                )}
                {isError && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5 text-red-700 font-medium">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      Connection Failed
                    </span>
                  </>
                )}
              </div>
              <h2 className="text-xl font-bold text-slate-900 mt-1">
                Multimodal Solar Support Line
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Language Preference"
                value={voiceState.language}
                disabled={isLive || isConnecting}
                onChange={(e) => voiceState.setLanguage(e.target.value as LanguageCode)}
                className="h-10 px-3 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg disabled:opacity-60"
              >
                {LANGUAGE_OPTIONS.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
              {isRtlLanguage(voiceState.language) && (
                <span className="text-[11px] font-mono font-semibold text-amber-700 px-2">
                  RTL Mode
                </span>
              )}

              <select
                aria-label="Agent Voice Persona"
                value={voiceState.voiceName}
                disabled={isLive || isConnecting}
                onChange={(e) => voiceState.setVoiceName(e.target.value)}
                className="h-10 px-3 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg disabled:opacity-60"
              >
                {VOICE_OPTIONS.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>

              {isLive || isReconnecting ? (
                <>
                  {isLive && (
                    <button
                      type="button"
                      onClick={() => voiceState.setIsMuted(!voiceState.isMuted)}
                      className={`h-10 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                        voiceState.isMuted
                          ? 'bg-amber-50 border-amber-300 text-amber-800'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {voiceState.isMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                      {voiceState.isMuted ? 'Unmute' : 'Mute'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={voiceState.endCall}
                    className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                  >
                    <PhoneOff className="w-4 h-4" />
                    End Call
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={isConnecting}
                  onClick={() =>
                    void voiceState.startCall({
                      voice: voiceState.voiceName,
                      language: voiceState.language,
                      tenantId: activeTenant.tenantId,
                    })
                  }
                  className="h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                >
                  <Phone className="w-4 h-4" />
                  {isConnecting
                    ? 'Connecting…'
                    : isError
                      ? 'Retry Call'
                      : isEnded
                        ? 'Start New Call'
                        : 'Start Live Call'}
                </button>
              )}
            </div>
          </div>

          {/* Acoustic Waveform + Compliance Notice Strip */}
          <div className="px-6 py-3.5 bg-slate-900 text-slate-100 flex items-center justify-between gap-6">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0">
                <Volume2 className="w-4 h-4 text-amber-400" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate flex items-center gap-2">
                  {voiceState.status === 'connecting' ? (
                    <span className="text-amber-300">Establishing live Gemini voice session…</span>
                  ) : isReconnecting ? (
                    <span className="text-amber-300">Connection interrupted — attempting automatic recovery…</span>
                  ) : isLive ? (
                    <>
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-red-400 tabular-nums shrink-0">
                        <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                        REC {formatDuration(voiceState.durationSec)}
                      </span>
                      <span className="text-slate-500">·</span>
                      <span className="truncate">
                        {isInterrupted
                          ? 'Caller interrupted — clearing audio buffer & listening'
                          : 'Bidirectional Audio + 1 FPS Vision Stream Ready'}
                      </span>
                    </>
                  ) : voiceState.isUploadingRecording ? (
                    <span>Saving dual-speaker call recording…</span>
                  ) : isError ? (
                    <span className="text-red-300">Live voice session failed — ready to retry</span>
                  ) : isEnded ? (
                    <span className="text-slate-200">
                      Call ended ({formatDuration(voiceState.durationSec)}) — transcript preserved below
                    </span>
                  ) : (
                    `DID ${activeTenant.twilioDidNumber} · Consent: ${
                      compliance.announceRecordingConsent ? 'Enforced' : 'Off'
                    } · Safety Gate: ${compliance.enforceNecIecSafetyGate ? 'Active' : 'Advisory'}`
                  )}
                </p>
                <p className="text-xs text-slate-400 truncate">
                  {voiceState.errorMessage
                    ? voiceState.errorMessage
                    : 'Model: gemini-4-live · Multilingual barge-in + camera & photo fault reading'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 h-8 shrink-0" aria-hidden="true">
              {bars.map((val, idx) => (
                <span
                  key={idx}
                  style={{ transform: `scaleY(${val})` }}
                  className={`w-1 h-7 rounded-sm origin-center transition-transform duration-100 ${
                    isLive ? 'bg-amber-400' : 'bg-slate-700'
                  }`}
                />
              ))}
            </div>
          </div>

          {/* Multimodal Camera & Photo Controls */}
          <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {isLive && (
                <button
                  type="button"
                  onClick={() =>
                    voiceState.cameraActive ? voiceState.stopCamera() : void voiceState.startCamera()
                  }
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                    voiceState.cameraActive
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-200 hover:border-amber-500'
                  }`}
                >
                  {voiceState.cameraActive ? (
                    <CameraOff className="w-3.5 h-3.5" />
                  ) : (
                    <Camera className="w-3.5 h-3.5" />
                  )}
                  {voiceState.cameraActive ? 'Stop 1 FPS Camera' : 'Stream Live Camera'}
                </button>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handlePhotoUpload}
                className="hidden"
              />
              <button
                type="button"
                disabled={isInspectingVision}
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:border-amber-500 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <ImagePlus className="w-3.5 h-3.5 text-amber-600" />
                Upload Inverter Photo
              </button>

              <button
                type="button"
                disabled={isInspectingVision}
                onClick={() => void handleInspectPhoto({ useSample: true })}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:border-amber-500 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Camera className="w-3.5 h-3.5 text-amber-600" />
                {isInspectingVision ? 'Inspecting Photo…' : 'Test Sample E-031 Display Photo'}
              </button>
            </div>
          </div>

          {/* Live Camera Preview Strip when active */}
          <div className={voiceState.cameraActive ? 'p-4 bg-slate-950 border-b border-slate-800 flex items-center gap-4' : 'hidden'}>
            <video
              ref={voiceState.videoElementRef}
              muted
              playsInline
              className="w-36 h-24 object-cover rounded-lg border border-slate-700 bg-black"
            />
            <div className="text-xs text-slate-300 space-y-1">
              <p className="font-semibold text-white">Live Camera Triage Active (1 FPS)</p>
              <p>Point your camera at an inverter display, LED indicators, or exterior AC disconnect.</p>
            </div>
          </div>

          {/* Quick Global Scenarios */}
          <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-500 mr-1">Global Scenarios:</span>
            {QUICK_SCENARIOS.map((sc) => (
              <button
                key={sc.id}
                type="button"
                disabled={isSendingFallback}
                onClick={() => handleScenarioClick(sc)}
                className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md hover:border-amber-500 hover:bg-white transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {sc.label}
              </button>
            ))}
          </div>

          {/* Transcript Stream */}
          <div
            role="log"
            aria-live="polite"
            aria-label="Live call transcript"
            className="flex-1 p-6 space-y-4 min-h-[300px] max-h-[390px] overflow-y-auto bg-white"
          >
            {displayedTranscript.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-8 px-4">
                <p className="text-sm font-semibold text-slate-900">
                  Ready for global voice or multimodal inspection
                </p>
                <p className="text-xs text-slate-500 max-w-md mt-1 leading-relaxed">
                  Click <span className="font-semibold text-slate-800">Start Live Call</span> to speak in
                  any language, click <span className="font-semibold text-slate-800">Test Sample E-031 Display Photo</span> to
                  inspect an inverter LCD screen visually, or test a regional caller scenario above.
                </p>
              </div>
            ) : (
              displayedTranscript.map((turn) => {
                const safeText = compliance.redactPiiInTranscripts ? redactPii(turn.text) : turn.text;

                if (turn.role === 'tool') {
                  return (
                    <div
                      key={turn.id}
                      className="px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-lg flex items-start justify-between gap-3"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <Wrench className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-mono text-slate-500">
                            {turn.toolLog?.toolName} · {turn.toolLog?.latencyMs} ms
                          </div>
                          <p className="text-xs font-medium text-slate-800 mt-0.5">{safeText}</p>
                        </div>
                      </div>
                      <span className="text-xs font-mono text-slate-400 shrink-0 tabular-nums">
                        {turn.timestamp}
                      </span>
                    </div>
                  );
                }

                const isCaller = turn.role === 'caller';
                return (
                  <div
                    key={turn.id}
                    className={`flex flex-col ${isCaller ? 'items-end' : 'items-start'}`}
                  >
                    <div className="flex items-center gap-2 text-xs text-slate-400 mb-1">
                      <span className="font-medium text-slate-600">
                        {isCaller ? 'Homeowner Caller' : 'SolarFix Voice Agent'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{turn.timestamp}</span>
                    </div>
                    <div
                      className={`max-w-[88%] px-4 py-2.5 rounded-xl text-sm leading-relaxed space-y-2 ${
                        isCaller
                          ? 'bg-slate-900 text-white'
                          : 'bg-slate-100 text-slate-900 border border-slate-200'
                      }`}
                    >
                      {turn.imageUrl && (
                        <img
                          src={turn.imageUrl}
                          alt="Caller submitted inverter photo"
                          referrerPolicy="no-referrer"
                          className="w-48 h-32 object-cover rounded-lg border border-slate-700"
                        />
                      )}
                      <p>{safeText}</p>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendText(textInput);
            }}
            className="p-4 border-t border-slate-200 bg-slate-50 flex items-center gap-3"
          >
            <input
              type="text"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder={
                isLive
                  ? 'Type an utterance to inject into the active Gemini Live call…'
                  : 'Or type a message in EN, ES, DE, PT, or HI to test tool-calling triage…'
              }
              className="flex-1 h-10 px-3.5 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            />
            <button
              type="submit"
              disabled={!textInput.trim() || isSendingFallback}
              className="h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              {isSendingFallback ? 'Running…' : 'Send'}
            </button>
          </form>
        </div>

        {/* Right 5 Columns: Live Site Context, Proactive Outbound & Tool Feed */}
        <div className="lg:col-span-5 flex flex-col gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-500">
                  {activeSite.region} · {activeSite.gridStandard}
                </p>
                <h3 className="text-lg font-bold text-slate-900 mt-0.5">
                  {activeSite.customerName}
                </h3>
              </div>
              <select
                aria-label="Inspect Solar Site"
                value={activeSite.siteId}
                onChange={(e) => setSelectedSiteId(e.target.value)}
                className="h-9 px-3 text-xs font-mono font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
              >
                {availableSites.map((s) => (
                  <option key={s.siteId} value={s.siteId}>
                    {s.siteId} · {s.customerName} ({s.region})
                  </option>
                ))}
              </select>
            </div>

            <div className="relative h-40 rounded-lg overflow-hidden border border-slate-200 bg-slate-100">
              <img
                src="/src/assets/images/solar_inverter_hardware_1796499532057.jpg"
                alt="Hybrid solar inverter installation"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/45 to-transparent p-3.5 flex items-end justify-between gap-2">
                <div className="text-white">
                  <p className="text-xs font-mono text-slate-200">{activeSite.serialNumber}</p>
                  <p className="text-sm font-semibold">
                    {activeSite.inverterBrand} {activeSite.inverterModel}
                  </p>
                </div>
                <p className="text-xs font-mono text-white tabular-nums">
                  {activeSite.systemSizeKw} kW
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <p className="text-xs text-slate-500">Active Fault</p>
                <div className="mt-1 flex items-center gap-1.5">
                  {activeSite.activeFaultCode ? (
                    <>
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                      <span className="text-sm font-mono font-semibold text-red-700 tabular-nums">
                        {activeSite.activeFaultCode}
                      </span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span className="text-sm font-mono font-semibold text-emerald-700">
                        Nominal
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <p className="text-xs text-slate-500">Grid Voltage / Freq</p>
                <p className="mt-1 text-sm font-mono font-semibold text-slate-900 tabular-nums">
                  {activeSite.gridVoltageV.toFixed(1)}V · {activeSite.gridFrequencyHz}Hz
                </p>
              </div>
            </div>

            {activeSite.activeFaultCode && (
              <button
                type="button"
                disabled={isTriggeringOutbound}
                onClick={() => void handleTriggerProactiveOutbound()}
                className="w-full h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <PhoneOutgoing className="w-3.5 h-3.5 text-amber-400" />
                {isTriggeringOutbound
                  ? 'Placing Proactive Outbound Call…'
                  : twilioConfigured
                    ? `Place Live Twilio Outbound Call (${activeSite.preferredLanguage.toUpperCase()})`
                    : `Run Simulated Outbound Demo (${activeSite.preferredLanguage.toUpperCase()})`}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                const excerpt = displayedTranscript
                  .filter((t) => t.role === 'caller' || t.role === 'agent')
                  .slice(-6)
                  .map((t) => `${t.role === 'caller' ? 'Caller' : 'AI'}: ${t.text}`)
                  .join('\n');
                onEscalateToHandoff(activeSite.siteId, excerpt);
              }}
              className="w-full h-10 px-4 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
            >
              <PhoneForwarded className="w-3.5 h-3.5 text-amber-700" />
              Escalate to Maya Lin (Whisper Brief + Translate)
            </button>

            <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                Warranty until {activeSite.warrantyActiveUntil}
              </span>
              <span className="font-mono tabular-nums">{activeSite.lastTelemetryAt}</span>
            </div>
          </div>

          {/* Autonomous Tool Feed */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 flex-1 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-bold text-slate-900">Autonomous Tool Execution Feed</h3>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {toolLogs.length} calls
              </span>
            </div>

            {toolLogs.length === 0 ? (
              <p className="text-xs text-slate-500 leading-relaxed">
                Gemini Live invokes telemetry lookup, NEC/IEC safety verification, remote reboot,
                and regional dispatch mid-conversation.
              </p>
            ) : (
              <div className="space-y-3 max-h-52 overflow-y-auto pr-1">
                {toolLogs.slice(0, 6).map((log) => (
                  <div
                    key={log.id}
                    className="pb-2.5 border-b border-slate-100 last:border-b-0 last:pb-0"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-medium text-amber-700">{log.toolName}</span>
                      <span className="font-mono text-slate-400 tabular-nums">
                        {log.latencyMs} ms
                      </span>
                    </div>
                    <p className="text-xs text-slate-700 mt-0.5">{log.resultSummary}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {annotatedDiagnostic && (
        <AnnotatedPhotoCard
          diagnostic={annotatedDiagnostic}
          onDismiss={() => setAnnotatedDiagnostic(null)}
        />
      )}

      {/* Multi-Caller Switchboard Queue Simulation */}
      <MultiCallerSwitchboard
        callers={switchboardQueue}
        tenantId={activeTenant.tenantId}
        onRefreshState={onStateRefresh}
        onEscalateToHandoff={onEscalateToHandoff}
      />

      {/* Bottom Row: Global Call Sessions + Waveform Playback */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-baseline gap-2.5 min-w-0">
            <h3 className="text-sm font-bold text-slate-900">Global Voice & Proactive Sessions</h3>
            <span className="text-xs text-slate-500 hidden sm:inline">
              Select any completed session to review audio, safety QA, and deliverables
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={sessionSearch}
                onChange={(e) => setSessionSearch(e.target.value)}
                placeholder="Search calls or transcript…"
                className="h-8 pl-8 pr-3 w-48 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              />
            </div>
            <select
              aria-label="Filter calls by outcome"
              value={outcomeFilter}
              onChange={(e) => setOutcomeFilter(e.target.value)}
              className="h-8 px-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="all">All Outcomes</option>
              <option value="resolved_remotely">Verified Remote Resolution</option>
              <option value="simulated_recovery">Simulated Recovery (Demo)</option>
              <option value="dispatched">Dispatched</option>
              <option value="escalated">Escalated</option>
              <option value="caller_disconnected">Caller Disconnected</option>
              <option value="abandoned">Abandoned / No Answer</option>
              <option value="technical_failure">Technical Failure</option>
              <option value="unresolved">Unresolved</option>
            </select>
            <select
              aria-label="Filter calls by language"
              value={langFilter}
              onChange={(e) => setLangFilter(e.target.value)}
              className="h-8 px-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="all">All Langs</option>
              <option value="EN">EN</option>
              <option value="ES">ES</option>
              <option value="DE">DE</option>
              <option value="PT">PT</option>
              <option value="HI">HI</option>
            </select>
            <span className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap shrink-0 pl-1">
              {callSessions.filter((c) => c.recordingAvailable).length}/{callSessions.length} audio
            </span>
            <button
              type="button"
              onClick={() =>
                exportComplianceAndQaAuditPdf({
                  tenant: activeTenant,
                  compliance,
                  callSessions: filteredSessions,
                  windowLabel: 'Filtered Call Recordings',
                })
              }
              className="h-8 px-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <FileDown className="w-3.5 h-3.5 text-amber-400" />
              Audit PDF
            </button>
          </div>
        </div>

        {selectedSession && (
          <CallRecordingPlayer
            session={selectedSession}
            redactPii={compliance.redactPiiInTranscripts}
            compliance={compliance}
            onClose={() => {
              setSelectedRecordingId(null);
              setRecordingActionError(null);
            }}
            onGenerateReplay={handleGenerateReplay}
            onTranslateEnglish={handleTranslateEnglish}
            onRunQaAudit={handleRunQaAudit}
            onSendSmsRecap={handleSendSmsRecap}
            onOpenWarrantyReport={(sess) => setWarrantyModalSession(sess)}
            isGenerating={generatingReplayId === selectedSession.id}
            isTranslating={translatingId === selectedSession.id}
            isAuditing={auditingId === selectedSession.id}
            isSendingSms={sendingSmsId === selectedSession.id}
            actionError={recordingActionError}
          />
        )}

        <div className="overflow-x-auto">
          {filteredSessions.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              No recorded sessions match your search or filters.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                  <th className="py-2.5 px-6">Session</th>
                  <th className="py-2.5 px-4">Caller & Site</th>
                  <th className="py-2.5 px-4">Lang</th>
                  <th className="py-2.5 px-4">Channel</th>
                  <th className="py-2.5 px-4">Outcome</th>
                  <th className="py-2.5 px-4">Recording</th>
                  <th className="py-2.5 px-6">Impact / QA</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredSessions.map((c) => {
                  const isSelected = selectedRecordingId === c.id;
                  return (
                    <tr
                      key={c.id}
                      className={`transition-colors ${
                        isSelected ? 'bg-amber-50/50' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <td className="py-3 px-6 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {c.id} · {c.startedAt}
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">
                        {c.callerName}{' '}
                        <span className="font-mono text-xs text-slate-500">({c.siteId})</span>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {c.language}
                        {c.englishRecordingAvailable ? ' · EN' : ''}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                        {c.channel === 'twilio_pstn'
                          ? 'Twilio PSTN'
                          : c.channel === 'twilio_whatsapp'
                            ? 'WhatsApp Business'
                            : c.channel === 'proactive_outbound'
                              ? 'Proactive Outbound'
                              : c.channel === 'human_handoff'
                                ? 'Human Handoff'
                                : 'Browser Gemini Live'}
                        {c.providerMode === 'twilio_live' && (
                          <span className="ml-1.5 text-[11px] font-mono text-emerald-700">
                            · Live
                          </span>
                        )}
                        {c.providerMode === 'simulated_demo' && (
                          <span className="ml-1.5 text-[11px] font-mono text-amber-700">
                            · Demo
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs font-medium whitespace-nowrap">
                        {c.outcome === 'resolved_remotely' && (
                          <span className="text-emerald-700">{c.estimatedSavingsLabel}</span>
                        )}
                        {c.outcome === 'simulated_recovery' && (
                          <span className="text-amber-700">
                            Simulated Demo (Hardware unchanged) · {c.estimatedSavingsLabel}
                          </span>
                        )}
                        {c.outcome === 'dispatched' && (
                          <span className="text-amber-700">Tech Dispatched</span>
                        )}
                        {c.outcome === 'escalated' && (
                          <span className="text-slate-800">Whisper Escalated</span>
                        )}
                        {c.outcome === 'caller_disconnected' && (
                          <span className="text-slate-500">Caller Disconnected</span>
                        )}
                        {c.outcome === 'abandoned' && (
                          <span className="text-slate-500">Abandoned / No Answer</span>
                        )}
                        {c.outcome === 'technical_failure' && (
                          <span className="text-red-700">Technical Failure</span>
                        )}
                        {c.outcome === 'unresolved' && (
                          <span className="text-red-700">Unresolved</span>
                        )}
                        {c.outcome === 'active' && (
                          <span className="text-slate-900">Active Call</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs whitespace-nowrap">
                        {c.outcome === 'active' ? (
                          <span className="font-mono text-red-600 tabular-nums">Recording…</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleSelectRecording(c)}
                            className={`inline-flex items-center gap-1.5 font-medium transition-colors whitespace-nowrap shrink-0 ${
                              isSelected
                                ? 'text-amber-800'
                                : c.recordingAvailable
                                  ? 'text-slate-900 hover:text-amber-700'
                                  : 'text-slate-500 hover:text-slate-900'
                            }`}
                          >
                            <Play
                              className={`w-3.5 h-3.5 ${
                                c.recordingAvailable ? 'text-amber-600 fill-amber-600/20' : 'text-slate-400'
                              }`}
                            />
                            {isSelected
                              ? 'Reviewing'
                              : c.recordingAvailable
                                ? `Play · ${formatDuration(c.durationSec)}`
                                : 'Review'}
                          </button>
                        )}
                      </td>
                      <td className="py-3 px-6 text-xs text-slate-600 max-w-md truncate">
                        {c.qaAudit && (
                          <span
                            className={`font-mono font-semibold mr-2 tabular-nums ${
                              c.qaAudit.necIecCompliant ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            QA {c.qaAudit.overallScore}
                          </span>
                        )}
                        {c.smsRecap && (
                          <span className="font-mono text-amber-700 mr-2">SMS</span>
                        )}
                        {c.summary}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {warrantyModalSession && (
        <WarrantyClaimReportModal
          siteId={warrantyModalSession.siteId === 'Pending' ? activeSite.siteId : warrantyModalSession.siteId}
          sessionOverride={warrantyModalSession}
          onClose={() => setWarrantyModalSession(null)}
        />
      )}
    </div>
  );
};
