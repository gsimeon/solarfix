import { apiFetch } from '../lib/apiAuth';
import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileText,
  Loader2,
  Pause,
  Play,
  Square,
  Volume2,
} from 'lucide-react';
import { EpcTenant } from '../shared/solarData';

interface ExecutiveBriefingCardProps {
  activeTenant: EpcTenant;
}

interface BriefingPayload {
  script: string;
  audioBase64?: string;
  mimeType?: string;
  source: 'gemini_tts' | 'script_only';
  generatedAt: string;
  highlights: {
    activeOutages: number;
    totalSites: number;
    topRiskSiteId: string | null;
    topRiskScore: number | null;
    deflectionRatePct: number;
    totalSavingsLabel: string;
    lowStockCount: number;
  };
}

export const ExecutiveBriefingCard: React.FC<ExecutiveBriefingCardProps> = ({
  activeTenant,
}) => {
  const [briefing, setBriefing] = useState<BriefingPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [showScript, setShowScript] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);

  const stopAllPlayback = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setPlaying(false);
    setProgressPct(0);
  };

  useEffect(() => {
    return () => stopAllPlayback();
  }, []);

  const playPayload = (data: BriefingPayload) => {
    stopAllPlayback();
    if (data.audioBase64 && data.source === 'gemini_tts') {
      const safeMime =
        data.mimeType && /^audio\/(wav|mpeg|mp3|ogg|webm)$/i.test(data.mimeType)
          ? data.mimeType
          : 'audio/wav';
      const audio = new Audio(`data:${safeMime};base64,${data.audioBase64}`);
      audioRef.current = audio;
      audio.ontimeupdate = () => {
        if (audio.duration > 0) {
          setProgressPct(Math.min(100, Math.round((audio.currentTime / audio.duration) * 100)));
        }
      };
      audio.onended = () => {
        setPlaying(false);
        setProgressPct(100);
      };
      audio.onerror = () => {
        setPlaying(false);
      };
      setPlaying(true);
      void audio.play().catch(() => {
        setPlaying(false);
      });
      return;
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const utter = new SpeechSynthesisUtterance(data.script);
      utter.rate = 1.02;
      utter.pitch = 1.0;
      const estimatedMs = Math.max(8000, data.script.length * 60);
      const startedAt = Date.now();
      utter.onstart = () => {
        setPlaying(true);
        timerRef.current = window.setInterval(() => {
          const pct = Math.min(98, Math.round(((Date.now() - startedAt) / estimatedMs) * 100));
          setProgressPct(pct);
        }, 250);
      };
      utter.onend = () => {
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setPlaying(false);
        setProgressPct(100);
      };
      utter.onerror = () => {
        stopAllPlayback();
      };
      window.speechSynthesis.speak(utter);
    } else {
      setShowScript(true);
    }
  };

  const handleGenerate = async () => {
    setLoading(true);
    setError(null);
    stopAllPlayback();
    try {
      const res = await apiFetch('/api/analytics/executive-briefing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId: activeTenant.tenantId }),
      });
      if (!res.ok) {
        throw new Error('Could not generate executive briefing.');
      }
      const data = (await res.json()) as BriefingPayload;
      setBriefing(data);
      playPayload(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Briefing generation failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleTogglePlay = () => {
    if (!briefing) {
      void handleGenerate();
      return;
    }
    if (playing) {
      stopAllPlayback();
    } else {
      playPayload(briefing);
    }
  };

  const handleCopy = async () => {
    if (!briefing) return;
    try {
      await navigator.clipboard.writeText(briefing.script);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Volume2 className="w-4 h-4 text-amber-600 shrink-0" />
            <h3 className="text-sm font-bold text-slate-900">
              30-Second Spoken Executive Morning Briefing
            </h3>
            {briefing && (
              <span className="text-xs font-mono text-slate-500">
                · {briefing.generatedAt} ·{' '}
                {briefing.source === 'gemini_tts' ? 'Studio audio' : 'Browser speech'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Instant audio summary of overnight outages, avoided truck-roll savings, top-risk sites, and van parts alerts for {activeTenant.name}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {briefing && (
            <button
              type="button"
              onClick={() => setShowScript((prev) => !prev)}
              className="h-9 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5"
            >
              <FileText className="w-3.5 h-3.5 text-slate-500" />
              {showScript ? 'Hide Script' : 'Read Script'}
            </button>
          )}
          {playing && (
            <button
              type="button"
              onClick={stopAllPlayback}
              className="h-9 w-9 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 inline-flex items-center justify-center"
              aria-label="Stop briefing"
            >
              <Square className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={briefing ? handleTogglePlay : () => void handleGenerate()}
            className="h-9 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            {loading ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                Preparing Audio…
              </>
            ) : playing ? (
              <>
                <Pause className="w-3.5 h-3.5 text-amber-400" />
                Pause
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 text-amber-400" />
                {briefing ? 'Play Briefing' : 'Play Morning Briefing'}
              </>
            )}
          </button>
          {briefing && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleGenerate()}
              className="h-9 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
            >
              Refresh
            </button>
          )}
        </div>
      </div>

      {error && <p className="text-xs text-red-600">{error}</p>}

      {briefing && (
        <div className="space-y-3">
          <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-amber-600 transition-all duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs pt-1">
            <div>
              <span className="text-slate-500">Active Outages</span>
              <p className="font-mono font-bold text-slate-900 tabular-nums mt-0.5">
                {briefing.highlights.activeOutages} / {briefing.highlights.totalSites} sites
              </p>
            </div>
            <div>
              <span className="text-slate-500">Voice Deflection</span>
              <p className="font-mono font-bold text-emerald-700 tabular-nums mt-0.5">
                {briefing.highlights.deflectionRatePct}%
              </p>
            </div>
            <div>
              <span className="text-slate-500">Truck Rolls Saved</span>
              <p className="font-mono font-bold text-slate-900 tabular-nums mt-0.5">
                {briefing.highlights.totalSavingsLabel}
              </p>
            </div>
            <div>
              <span className="text-slate-500">Top Risk Site</span>
              <p className="font-mono font-bold text-red-700 tabular-nums mt-0.5">
                {briefing.highlights.topRiskSiteId
                  ? `${briefing.highlights.topRiskSiteId} (${briefing.highlights.topRiskScore}/100)`
                  : 'Nominal'}
              </p>
            </div>
          </div>

          {showScript && (
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 leading-relaxed flex flex-col gap-2">
              <p>{briefing.script}</p>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="text-[11px] font-semibold text-slate-700 hover:text-slate-900 inline-flex items-center gap-1"
                >
                  {copied ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      Copy Script
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
