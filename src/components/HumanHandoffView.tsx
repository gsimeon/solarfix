import { apiFetch } from '../lib/apiAuth';
import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Languages,
  Mic,
  MicOff,
  PhoneForwarded,
  Send,
  ShieldAlert,
  Volume2,
} from 'lucide-react';
import {
  HandoffBrief,
  isRtlLanguage,
  LANGUAGE_LABELS,
  LanguageCode,
  SolarSite,
  TRANSLATE_QUICK_PHRASES,
} from '../shared/solarData';
import {
  TranslatedCaption,
  useLiveTranslateBridge,
} from '../hooks/useLiveTranslateBridge';

interface HumanHandoffViewProps {
  sites: SolarSite[];
  handoffs: HandoffBrief[];
  activeHandoffSiteId: string;
  onRefreshState: () => void;
}

const LANG_OPTIONS: Array<{ id: Exclude<LanguageCode, 'auto'>; label: string }> = [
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

export const HumanHandoffView: React.FC<HumanHandoffViewProps> = ({
  sites,
  handoffs,
  activeHandoffSiteId,
  onRefreshState,
}) => {
  const [selectedSiteId, setSelectedSiteId] = useState(
    activeHandoffSiteId || sites[0]?.siteId || 'DE-5012'
  );
  const [selectedBriefId, setSelectedBriefId] = useState<string>(handoffs[0]?.id ?? '');
  const [generatingBrief, setGeneratingBrief] = useState(false);
  const [briefReason, setBriefReason] = useState('');
  const [briefError, setBriefError] = useState<string | null>(null);

  const [translateInput, setTranslateInput] = useState('');
  const [translating, setTranslating] = useState(false);
  const [captions, setCaptions] = useState<TranslatedCaption[]>([
    {
      id: 'cap-seed-1',
      timestamp: '11:12:08',
      direction: 'caller_to_dispatcher',
      sourceLang: 'DE',
      targetLang: 'EN',
      original:
        'Mein SMA Sunny Tripower zeigt wieder Fehler E-031 bei 254 Volt. Kann ein Techniker kurz sprechen?',
      translated:
        'My SMA Sunny Tripower is showing fault E-031 at 254 volts again. Can a technician speak briefly?',
      via: 'live_audio',
    },
  ]);

  const bridge = useLiveTranslateBridge();

  const activeSite = sites.find((s) => s.siteId === selectedSiteId) ?? sites[0];
  const activeBrief = handoffs.find((h) => h.id === selectedBriefId) ?? handoffs[0] ?? null;

  const isCallerToDispatcher = bridge.direction === 'caller_to_dispatcher';
  const sourceLang: Exclude<LanguageCode, 'auto'> = isCallerToDispatcher
    ? activeSite.preferredLanguage === 'en'
      ? 'es'
      : activeSite.preferredLanguage
    : 'en';
  const targetLang: Exclude<LanguageCode, 'auto'> = isCallerToDispatcher
    ? 'en'
    : activeSite.preferredLanguage === 'en'
      ? 'es'
      : activeSite.preferredLanguage;

  const handleGenerateBrief = async () => {
    setGeneratingBrief(true);
    setBriefError(null);
    try {
      const res = await apiFetch('/api/handoff/whisper-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          siteId: activeSite.siteId,
          callerLanguage: activeSite.preferredLanguage,
          reason:
            briefReason.trim() ||
            'Caller requested live lead engineer verification before AC disconnect reset.',
        }),
      });
      const data = (await res.json()) as { brief?: HandoffBrief; error?: string };
      if (data.error) {
        setBriefError(data.error);
      } else if (data.brief) {
        setSelectedBriefId(data.brief.id);
        setBriefReason('');
        onRefreshState();
      }
    } finally {
      setGeneratingBrief(false);
    }
  };

  const handleUpdateBriefStatus = async (id: string, status: HandoffBrief['status']) => {
    await apiFetch(`/api/handoff/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    onRefreshState();
  };

  const handleTranslateText = async (
    text: string,
    src: Exclude<LanguageCode, 'auto'>,
    tgt: Exclude<LanguageCode, 'auto'>,
    dir: 'caller_to_dispatcher' | 'dispatcher_to_caller'
  ) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setTranslating(true);
    try {
      const res = await apiFetch('/api/ai/translate-turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: trimmed, sourceLang: src, targetLang: tgt }),
      });
      const data = (await res.json()) as {
        original?: string;
        translated?: string;
        error?: string;
      };
      const entry: TranslatedCaption = {
        id: `cap-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        direction: dir,
        sourceLang: src.toUpperCase(),
        targetLang: tgt.toUpperCase(),
        original: trimmed,
        translated: data.error ? `Error: ${data.error}` : data.translated || trimmed,
        via: 'text_demo',
      };
      setCaptions((prev) => [entry, ...prev]);
      setTranslateInput('');
    } finally {
      setTranslating(false);
    }
  };

  const isBridgeLive = bridge.status === 'live';
  const bars = Array.from({ length: 18 }, (_, idx) => {
    const centerBias = 1 - Math.abs(idx - 8.5) / 9;
    return Math.min(1, isBridgeLive ? 0.16 + bridge.audioLevel * 0.84 * centerBias : 0.08);
  });

  return (
    <div className="space-y-6">
      {/* Top 2-Column Split: AI Whisper Brief (Left 6) + Live Translate Bridge (Right 6) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Human Handoff & AI Whisper Brief */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
          <div className="p-6 border-b border-slate-200 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs text-slate-500">
                  Warm Escalation · Lead Field Engineer
                </p>
                <h2 className="text-xl font-bold text-slate-900 mt-0.5">
                  AI Whisper Brief
                </h2>
              </div>
              <div className="flex items-center gap-2.5">
                <img
                  src="/src/assets/images/field_technician_avatar_1796499531517.jpg"
                  alt="Maya Lin, Lead Field Engineer"
                  referrerPolicy="no-referrer"
                  className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
                />
                <div className="text-right">
                  <p className="text-xs font-semibold text-slate-900">Maya Lin</p>
                  <p className="text-xs text-slate-500">On-Call Lead (EN)</p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Site for warm handoff"
                value={selectedSiteId}
                onChange={(e) => setSelectedSiteId(e.target.value)}
                className="h-9 px-3 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
              >
                {sites.map((s) => (
                  <option key={s.siteId} value={s.siteId}>
                    {s.siteId} · {s.customerName} ({s.preferredLanguage.toUpperCase()})
                  </option>
                ))}
              </select>

              <input
                type="text"
                value={briefReason}
                onChange={(e) => setBriefReason(e.target.value)}
                placeholder="Reason (optional, e.g. caller anxious about breaker)"
                className="flex-1 min-w-[160px] h-9 px-3 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400"
              />

              <button
                type="button"
                disabled={generatingBrief}
                onClick={() => void handleGenerateBrief()}
                className="h-9 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                <PhoneForwarded className="w-3.5 h-3.5" />
                {generatingBrief ? 'Briefing…' : 'Generate Brief'}
              </button>
            </div>
            {briefError && <p className="text-xs text-red-700">{briefError}</p>}
          </div>

          {activeBrief ? (
            <div className="p-6 space-y-5 flex-1 flex flex-col justify-between">
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <span className="font-mono font-semibold text-slate-900">
                      {activeBrief.id}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{activeBrief.siteId}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Sentiment:{' '}
                      <strong
                        className={
                          activeBrief.callerSentiment === 'urgent'
                            ? 'text-red-700'
                            : activeBrief.callerSentiment === 'concerned'
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }
                      >
                        {activeBrief.callerSentiment}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">
                      {activeBrief.callerLanguage.toUpperCase()} → EN
                    </span>
                  </div>

                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    {(['whispering', 'connected', 'resolved'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => void handleUpdateBriefStatus(activeBrief.id, st)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap shrink-0 ${
                          activeBrief.status === st
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-500 hover:text-slate-900'
                        }`}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>

                <h3 className="text-base font-bold text-slate-900 leading-snug">
                  {activeBrief.headline}
                </h3>

                {/* Safety Gate Callout */}
                <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                  <div className="text-xs text-red-900 leading-relaxed">
                    <span className="font-semibold">Safety Constraint:</span>{' '}
                    {activeBrief.safetyWarning}
                  </div>
                </div>

                {/* Recommended Opening Line in Both Languages */}
                <div className="p-4 bg-slate-900 text-white rounded-lg space-y-2">
                  <p className="text-xs font-mono text-amber-400">
                    Whispered Opening Line for Maya Lin
                  </p>
                  <p className="text-sm font-medium leading-relaxed">
                    “{activeBrief.recommendedOpeningCallerLang}”
                  </p>
                  {activeBrief.callerLanguage !== 'en' && (
                    <p className="text-xs text-slate-300 border-t border-slate-700 pt-2">
                      EN: “{activeBrief.recommendedOpeningEnglish}”
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <div>
                    <p className="text-xs font-semibold text-slate-900 mb-1.5">
                      Verified Telemetry Facts
                    </p>
                    <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4 leading-relaxed">
                      {activeBrief.keyFacts.map((fact, idx) => (
                        <li key={idx}>{fact}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-slate-900 mb-1.5">
                      Already Completed by AI
                    </p>
                    <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4 leading-relaxed">
                      {activeBrief.alreadyAttempted.map((step, idx) => (
                        <li key={idx}>{step}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>

              <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-3 text-xs text-slate-600">
                <span>
                  <strong className="text-slate-900">Decision:</strong>{' '}
                  {activeBrief.dispatchDecision}
                </span>
                <CheckCircle2
                  className={`w-4 h-4 shrink-0 ${
                    activeBrief.status === 'resolved' ? 'text-emerald-600' : 'text-slate-300'
                  }`}
                />
              </div>
            </div>
          ) : (
            <div className="p-10 text-center text-sm text-slate-500">
              Generate a whisper brief to hand off a live call seamlessly to Maya Lin.
            </div>
          )}
        </div>

        {/* Right: Real-Time Speech-to-Speech Translation Bridge */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
          <div className="p-6 border-b border-slate-200 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <Languages className="w-3.5 h-3.5 text-amber-600" />
                  <span>Gemini Live Translate Bridge</span>
                  {isBridgeLive && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                        <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse" />
                        Audio Live
                      </span>
                    </>
                  )}
                </div>
                <h2 className="text-xl font-bold text-slate-900 mt-0.5">
                  Real-Time Language Bridge
                </h2>
              </div>

              {isBridgeLive ? (
                <button
                  type="button"
                  onClick={bridge.stopBridge}
                  className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                >
                  <MicOff className="w-4 h-4" />
                  Stop Bridge
                </button>
              ) : (
                <button
                  type="button"
                  disabled={bridge.status === 'connecting'}
                  onClick={() =>
                    void bridge.startBridge(bridge.targetLang, (inp, out) => {
                      if (inp.trim() && out.trim()) {
                        setCaptions((prev) => {
                          const existing = prev[0];
                          if (existing && existing.via === 'live_audio' && existing.id === 'live-now') {
                            return [
                              { ...existing, original: inp, translated: out },
                              ...prev.slice(1),
                            ];
                          }
                          return [
                            {
                              id: 'live-now',
                              timestamp: new Date().toLocaleTimeString('en-US', {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              }),
                              direction: bridge.direction,
                              sourceLang: isCallerToDispatcher ? 'AUTO' : 'EN',
                              targetLang: bridge.targetLang.toUpperCase(),
                              original: inp,
                              translated: out,
                              via: 'live_audio',
                            },
                            ...prev,
                          ];
                        });
                      }
                    })
                  }
                  className="h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                >
                  <Mic className="w-4 h-4 text-amber-400" />
                  {bridge.status === 'connecting' ? 'Connecting…' : 'Start Live Voice Translate'}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next =
                    bridge.direction === 'caller_to_dispatcher'
                      ? 'dispatcher_to_caller'
                      : 'caller_to_dispatcher';
                  bridge.setDirection(next);
                  bridge.setTargetLang(
                    next === 'caller_to_dispatcher'
                      ? 'en'
                      : activeSite.preferredLanguage === 'en'
                        ? 'es'
                        : activeSite.preferredLanguage
                  );
                }}
                className="h-9 px-3 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ArrowLeftRight className="w-3.5 h-3.5 text-amber-600" />
                {isCallerToDispatcher ? 'Caller → Engineer (EN)' : 'Engineer (EN) → Caller'}
              </button>

              <select
                aria-label="Target Translation Language"
                value={bridge.targetLang}
                disabled={isBridgeLive}
                onChange={(e) =>
                  bridge.setTargetLang(e.target.value as Exclude<LanguageCode, 'auto'>)
                }
                className="h-9 px-3 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-800 disabled:opacity-60"
              >
                {LANG_OPTIONS.map((l) => (
                  <option key={l.id} value={l.id}>
                    Output: {l.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Acoustic Interpreter Strip */}
          <div className="px-6 py-3 bg-slate-900 text-slate-100 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <Volume2 className="w-4 h-4 text-amber-400 shrink-0" />
              <p className="text-xs text-slate-200 truncate">
                {bridge.errorMessage
                  ? bridge.errorMessage
                  : isBridgeLive
                    ? `Speaking into mic translates live into ${LANGUAGE_LABELS[bridge.targetLang]} audio`
                    : 'Model: gemini-4-live-translate · Speak or click a demo phrase below'}
              </p>
            </div>
            <div className="flex items-center gap-1 h-7 shrink-0" aria-hidden="true">
              {bars.map((val, idx) => (
                <span
                  key={idx}
                  style={{ transform: `scaleY(${val})` }}
                  className={`w-1 h-6 rounded-sm origin-center transition-transform duration-100 ${
                    isBridgeLive ? 'bg-amber-400' : 'bg-slate-700'
                  }`}
                />
              ))}
            </div>
          </div>

          {/* Quick Zero-Mic Demo Phrases */}
          <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-slate-500 mr-1">Demo Turns:</span>
            {TRANSLATE_QUICK_PHRASES.map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={translating}
                onClick={() =>
                  void handleTranslateText(p.text, p.sourceLang, p.targetLang, p.direction)
                }
                className="px-2.5 py-1 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-700 hover:border-amber-500 whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Dual Live Captions */}
          <div className="flex-1 p-6 space-y-3 min-h-[260px] max-h-[380px] overflow-y-auto bg-white">
            {captions.map((cap) => (
              <div
                key={cap.id}
                className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5"
              >
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="font-medium text-slate-700">
                    {cap.direction === 'caller_to_dispatcher'
                      ? 'Caller → Maya Lin'
                      : 'Maya Lin → Caller'}
                  </span>
                  <span className="font-mono tabular-nums">
                    {cap.sourceLang} → {cap.targetLang} · {cap.timestamp}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs leading-relaxed">
                  <div
                    className="p-2.5 bg-white border border-slate-200 rounded-md"
                    dir={isRtlLanguage(cap.sourceLang) ? 'rtl' : 'ltr'}
                  >
                    <p className="font-mono text-[11px] text-slate-400 mb-1" dir="ltr">
                      Original ({cap.sourceLang})
                    </p>
                    <p className="text-slate-700">{cap.original}</p>
                  </div>
                  <div
                    className="p-2.5 bg-slate-900 text-slate-100 rounded-md"
                    dir={isRtlLanguage(cap.targetLang) ? 'rtl' : 'ltr'}
                  >
                    <p className="font-mono text-[11px] text-amber-400 mb-1" dir="ltr">
                      Translated ({cap.targetLang})
                    </p>
                    <p>{cap.translated}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Manual Utterance Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleTranslateText(
                translateInput,
                sourceLang,
                bridge.targetLang,
                bridge.direction
              );
            }}
            className="p-4 border-t border-slate-200 bg-slate-50 flex items-center gap-3"
          >
            <input
              type="text"
              dir={isRtlLanguage(sourceLang) ? 'rtl' : 'ltr'}
              value={translateInput}
              onChange={(e) => setTranslateInput(e.target.value)}
              placeholder={`Type in ${LANGUAGE_LABELS[sourceLang]} to translate instantly into ${LANGUAGE_LABELS[bridge.targetLang]}…`}
              className="flex-1 h-10 px-3.5 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            />
            <button
              type="submit"
              disabled={translating || !translateInput.trim()}
              className="h-10 px-4 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              {translating ? 'Translating…' : 'Translate'}
            </button>
          </form>
        </div>
      </div>

      {/* Escalation History Strip */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">Recent Human Handoff Briefs</h3>
          <span className="text-xs font-mono text-slate-500 tabular-nums">
            {handoffs.length} total
          </span>
        </div>
        <div className="divide-y divide-slate-100">
          {handoffs.map((h) => (
            <button
              key={h.id}
              type="button"
              onClick={() => setSelectedBriefId(h.id)}
              className={`w-full px-6 py-3.5 text-left flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50 transition-colors ${
                activeBrief?.id === h.id ? 'bg-slate-50' : ''
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="font-mono font-semibold text-slate-900">{h.id}</span>
                  <span aria-hidden="true">·</span>
                  <span>{h.customerName} ({h.siteId})</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{h.callerLanguage.toUpperCase()} → EN</span>
                </div>
                <p className="text-sm font-medium text-slate-900 truncate mt-0.5">{h.headline}</p>
              </div>
              <div className="flex items-center gap-2 text-xs shrink-0">
                {h.callerSentiment === 'urgent' && (
                  <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
                )}
                <span className="font-mono text-slate-600 capitalize">{h.status}</span>
                <span className="text-slate-400 font-mono tabular-nums">{h.createdAt}</span>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
