import React, { useEffect, useMemo, useRef, useState } from 'react';
import { appendAuthQueryParam } from '../lib/apiAuth';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileDown,
  FileText,
  Languages,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  Volume2,
  X,
} from 'lucide-react';
import {
  CallSessionRecord,
  CallTranscriptEntry,
  CallWaveformMarker,
  ComplianceSettings,
} from '../shared/solarData';
import { exportSingleCallQaPdf } from '../lib/auditPdfExport';

interface CallRecordingPlayerProps {
  session: CallSessionRecord;
  redactPii: boolean;
  compliance: ComplianceSettings;
  onClose: () => void;
  onGenerateReplay: (callId: string) => Promise<void>;
  onTranslateEnglish: (callId: string) => Promise<boolean>;
  onRunQaAudit: (callId: string) => Promise<void>;
  onSendSmsRecap: (callId: string) => Promise<void>;
  onOpenWarrantyReport: (session: CallSessionRecord) => void;
  isGenerating: boolean;
  isTranslating: boolean;
  isAuditing: boolean;
  isSendingSms: boolean;
  actionError: string | null;
}

const SPEED_OPTIONS = [1, 1.25, 1.5, 2] as const;

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function maskPii(text: string): string {
  return text
    .replace(/\+?\d[\d\s\-()]{7,}\d/g, '[REDACTED PHONE]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED EMAIL]');
}

function markerColor(kind: CallWaveformMarker['kind']): { dot: string; text: string } {
  if (kind === 'risk') return { dot: 'bg-red-600', text: 'text-red-700' };
  if (kind === 'concerned') return { dot: 'bg-amber-600', text: 'text-amber-700' };
  if (kind === 'positive') return { dot: 'bg-emerald-600', text: 'text-emerald-700' };
  return { dot: 'bg-slate-500', text: 'text-slate-600' };
}

function computeTimedTurns(
  turns: CallTranscriptEntry[],
  totalDuration: number
): Array<CallTranscriptEntry & { resolvedStart: number; resolvedEnd: number }> {
  if (turns.length === 0) return [];
  const safeDur = Math.max(1, totalDuration);
  const allHaveTimes = turns.every(
    (t) => typeof t.startSec === 'number' && typeof t.endSec === 'number'
  );
  if (allHaveTimes) {
    return turns.map((t) => ({
      ...t,
      resolvedStart: t.startSec ?? 0,
      resolvedEnd: t.endSec ?? safeDur,
    }));
  }

  const totalWords = turns.reduce((sum, t) => sum + Math.max(4, t.text.split(/\s+/).length), 0);
  let cursor = 0;
  return turns.map((t) => {
    const share = Math.max(4, t.text.split(/\s+/).length) / totalWords;
    const seg = Math.max(1, share * safeDur);
    const start = cursor;
    const end = Math.min(safeDur, cursor + seg);
    cursor = end;
    return { ...t, resolvedStart: start, resolvedEnd: end };
  });
}

export const CallRecordingPlayer: React.FC<CallRecordingPlayerProps> = ({
  session,
  redactPii,
  compliance,
  onClose,
  onGenerateReplay,
  onTranslateEnglish,
  onRunQaAudit,
  onSendSmsRecap,
  onOpenWarrantyReport,
  isGenerating,
  isTranslating,
  isAuditing,
  isSendingSms,
  actionError,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveformRef = useRef<HTMLDivElement | null>(null);
  const [audioTrack, setAudioTrack] = useState<'original' | 'english'>('original');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(session.durationSec || 0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [hoveredMarker, setHoveredMarker] = useState<CallWaveformMarker | null>(null);
  const [audioLoadError, setAudioLoadError] = useState<string | null>(null);

  const isNonEnglish = session.language.toUpperCase() !== 'EN' && session.language.toUpperCase() !== 'AUTO';

  useEffect(() => {
    setAudioTrack('original');
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(session.durationSec || 0);
    setAudioLoadError(null);
    setHoveredMarker(null);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.playbackRate = playbackRate;
    }
  }, [session.id]);

  const rawAudioUrl =
    audioTrack === 'english' && session.englishRecordingAvailable
      ? session.englishRecordingUrl
      : session.recordingUrl;
  const activeAudioUrl = rawAudioUrl ? appendAuthQueryParam(rawAudioUrl) : undefined;

  const activeHasAudio =
    audioTrack === 'english' ? Boolean(session.englishRecordingAvailable) : Boolean(session.recordingAvailable);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setAudioLoadError(null);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.playbackRate = playbackRate;
    }
  }, [audioTrack, activeAudioUrl]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  const activeTranscriptRaw =
    audioTrack === 'english' && session.englishTranscript?.length
      ? session.englishTranscript
      : session.transcript ?? [];

  const effectiveDuration = duration || session.durationSec || 0;
  const timedTranscript = useMemo(
    () => computeTimedTurns(activeTranscriptRaw, effectiveDuration),
    [activeTranscriptRaw, effectiveDuration]
  );

  const activeTurnIdx = useMemo(() => {
    if (timedTranscript.length === 0) return -1;
    const idx = timedTranscript.findIndex(
      (t) => currentTime >= t.resolvedStart && currentTime < t.resolvedEnd
    );
    if (idx >= 0) return idx;
    if (currentTime >= (timedTranscript[timedTranscript.length - 1]?.resolvedEnd ?? 0) && currentTime > 0) {
      return timedTranscript.length - 1;
    }
    return -1;
  }, [timedTranscript, currentTime]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || !activeHasAudio) return;
    setAudioLoadError(null);
    if (isPlaying) {
      audio.pause();
      return;
    }
    try {
      await audio.play();
    } catch {
      setAudioLoadError('Unable to start audio playback for this session.');
    }
  };

  const skipBy = (deltaSec: number) => {
    const audio = audioRef.current;
    if (!audio || !effectiveDuration) return;
    const next = Math.max(0, Math.min(effectiveDuration, audio.currentTime + deltaSec));
    audio.currentTime = next;
    setCurrentTime(next);
  };

  const seekToSeconds = (targetSec: number, autoPlay = false) => {
    const clamped = Math.max(0, Math.min(effectiveDuration || targetSec, targetSec));
    const audio = audioRef.current;
    if (audio) {
      audio.currentTime = clamped;
      if (autoPlay && activeHasAudio) {
        void audio.play().catch(() => {
          // Ignore browser autoplay restrictions
        });
      }
    }
    setCurrentTime(clamped);
  };

  const handleWaveformClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || !effectiveDuration) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekToSeconds(ratio * effectiveDuration);
  };

  const handleWaveformMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    setHoverRatio(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
  };

  const handleSwitchTrack = async (next: 'original' | 'english') => {
    if (next === 'original') {
      setAudioTrack('original');
      return;
    }
    if (session.englishRecordingAvailable) {
      setAudioTrack('english');
      return;
    }
    const ok = await onTranslateEnglish(session.id);
    if (ok) {
      setAudioTrack('english');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === ' ') {
      e.preventDefault();
      void togglePlay();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      skipBy(-5);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      skipBy(5);
    }
  };

  const peaks =
    audioTrack === 'english' && session.englishWaveformPeaks?.length
      ? session.englishWaveformPeaks
      : session.waveformPeaks && session.waveformPeaks.length > 0
        ? session.waveformPeaks
        : new Array<number>(72).fill(0.18);

  const hasDualLanes =
    audioTrack === 'original' &&
    Boolean(session.callerPeaks?.length) &&
    Boolean(session.agentPeaks?.length);
  const callerPeaks = session.callerPeaks ?? peaks;
  const agentPeaks = session.agentPeaks ?? peaks;
  const progressRatio =
    effectiveDuration > 0 ? Math.max(0, Math.min(1, currentTime / effectiveDuration)) : 0;
  const markers = session.qaAudit?.markers ?? [];

  return (
    <div
      className="px-6 py-5 bg-slate-50/80 border-b border-slate-200 space-y-4 focus:outline-none"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label={`Recording review for ${session.callerName}`}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold text-slate-900">
            <span>{session.callerName}</span>
            <span className="text-slate-300 font-normal">·</span>
            <span className="font-mono text-xs text-slate-600">{session.id}</span>
            <span className="text-slate-300 font-normal">·</span>
            <span className="font-mono text-xs text-slate-600">{session.siteId}</span>
            <span className="text-slate-300 font-normal">·</span>
            <span className="text-xs font-medium text-slate-600">{session.language}</span>
            {session.recordingAvailable && (
              <>
                <span className="text-slate-300 font-normal">·</span>
                <span className="text-xs font-medium text-amber-700">
                  {session.recordingSource === 'live_capture' ? 'Live Capture' : 'AI Audio Replay'}
                </span>
              </>
            )}
            {session.qaAudit && (
              <>
                <span className="text-slate-300 font-normal">·</span>
                <span
                  className={`font-mono text-xs font-semibold tabular-nums ${
                    session.qaAudit.necIecCompliant ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  Safety {session.qaAudit.overallScore}/100
                </span>
              </>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">{session.summary}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Original / English Replay Switcher */}
          {(isNonEnglish || session.englishRecordingAvailable) && (
            <div className="inline-flex items-center p-0.5 bg-slate-200/70 rounded-lg">
              <button
                type="button"
                onClick={() => void handleSwitchTrack('original')}
                className={`h-7 px-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  audioTrack === 'original'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {session.language}
              </button>
              <button
                type="button"
                disabled={isTranslating}
                onClick={() => void handleSwitchTrack('english')}
                className={`h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-colors whitespace-nowrap disabled:opacity-60 ${
                  audioTrack === 'english'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {isTranslating ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Languages className="w-3 h-3" />
                )}
                {session.englishRecordingAvailable ? 'EN Audio' : 'Translate EN'}
              </button>
            </div>
          )}

          {activeHasAudio && activeAudioUrl && (
            <a
              href={activeAudioUrl}
              download={`${session.id}${audioTrack === 'english' ? '-en' : ''}.wav`}
              className="h-8 px-3 rounded-lg bg-white border border-slate-200 hover:border-slate-300 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-slate-500" />
              WAV
            </a>
          )}
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-slate-200/70 text-slate-500 hover:text-slate-900 inline-flex items-center justify-center transition-colors shrink-0"
            aria-label="Close recording player"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Audio Element */}
      {activeHasAudio && activeAudioUrl && (
        <audio
          key={activeAudioUrl}
          ref={audioRef}
          src={activeAudioUrl}
          preload="metadata"
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => {
            setIsPlaying(false);
            if (effectiveDuration > 0) setCurrentTime(effectiveDuration);
          }}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onTimeUpdate={(e) => {
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onError={() => {
            setIsPlaying(false);
            setAudioLoadError('Recording file could not be loaded.');
          }}
        />
      )}

      {/* Waveform Player or Generate Prompt */}
      {!activeHasAudio ? (
        <div className="py-4 px-4 bg-white border border-slate-200 rounded-lg flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <Volume2 className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900">
                No captured WAV archived for this historical session
              </p>
              <p className="text-xs text-slate-500 mt-0.5">
                Generate a dual-speaker audio replay grounded in this session&apos;s language,
                site telemetry, and outcome to listen and scrub the waveform.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isGenerating}
            onClick={() => void onGenerateReplay(session.id)}
            className="h-9 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
          >
            {isGenerating ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                Generating Replay…
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 text-amber-400" />
                Generate Replay Audio
              </>
            )}
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-col md:flex-row md:items-center gap-4">
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => skipBy(-5)}
                className="w-8 h-8 rounded-lg hover:bg-slate-200/70 text-slate-600 hover:text-slate-900 inline-flex items-center justify-center transition-colors"
                aria-label="Back 5 seconds"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => void togglePlay()}
                className="w-10 h-10 rounded-full bg-slate-900 hover:bg-slate-800 text-white inline-flex items-center justify-center transition-colors shrink-0"
                aria-label={isPlaying ? 'Pause recording' : 'Play recording'}
              >
                {isPlaying ? (
                  <Pause className="w-4 h-4 fill-current" />
                ) : (
                  <Play className="w-4 h-4 fill-current ml-0.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => skipBy(5)}
                className="w-8 h-8 rounded-lg hover:bg-slate-200/70 text-slate-600 hover:text-slate-900 inline-flex items-center justify-center transition-colors"
                aria-label="Forward 5 seconds"
              >
                <RotateCw className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-w-0 pt-2">
              <div
                ref={waveformRef}
                role="slider"
                aria-label="Audio playback position"
                aria-valuemin={0}
                aria-valuemax={Math.round(effectiveDuration)}
                aria-valuenow={Math.round(currentTime)}
                onClick={handleWaveformClick}
                onMouseMove={handleWaveformMove}
                onMouseLeave={() => setHoverRatio(null)}
                className="relative h-14 flex items-center gap-[2px] px-1 cursor-pointer select-none"
              >
                {peaks.map((peak, idx) => {
                  const barRatio = (idx + 0.5) / peaks.length;
                  const isPlayed = barRatio <= progressRatio;
                  const cPeak = Math.max(0.06, callerPeaks[idx] ?? peak);
                  const aPeak = Math.max(0.06, agentPeaks[idx] ?? peak);

                  if (hasDualLanes) {
                    return (
                      <div
                        key={idx}
                        className="flex-1 h-full flex flex-col justify-center items-center gap-[2px]"
                      >
                        <div className="w-full h-1/2 flex items-end justify-center">
                          <span
                            style={{ height: `${Math.round(cPeak * 92)}%` }}
                            className={`w-full max-w-[5px] rounded-t-[2px] transition-colors ${
                              isPlayed ? 'bg-slate-800' : 'bg-slate-300'
                            }`}
                          />
                        </div>
                        <div className="w-full h-1/2 flex items-start justify-center">
                          <span
                            style={{ height: `${Math.round(aPeak * 92)}%` }}
                            className={`w-full max-w-[5px] rounded-b-[2px] transition-colors ${
                              isPlayed ? 'bg-amber-600' : 'bg-amber-200/80'
                            }`}
                          />
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div key={idx} className="flex-1 h-full flex items-center justify-center">
                      <span
                        style={{ height: `${Math.round(Math.max(0.1, peak) * 90)}%` }}
                        className={`w-full max-w-[5px] rounded-[2px] transition-colors ${
                          isPlayed ? 'bg-amber-600' : 'bg-slate-300'
                        }`}
                      />
                    </div>
                  );
                })}

                {hasDualLanes && (
                  <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-slate-200" />
                )}

                {/* Sentiment & Risk Markers on Waveform */}
                {effectiveDuration > 0 &&
                  markers.map((marker) => {
                    const leftPct = Math.max(2, Math.min(98, (marker.timeSec / effectiveDuration) * 100));
                    const style = markerColor(marker.kind);
                    return (
                      <button
                        key={marker.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          seekToSeconds(marker.timeSec, true);
                        }}
                        onMouseEnter={() => setHoveredMarker(marker)}
                        onMouseLeave={() => setHoveredMarker(null)}
                        style={{ left: `${leftPct}%` }}
                        title={`${marker.label} (${formatClock(marker.timeSec)}): ${marker.detail}`}
                        className="absolute -top-1.5 bottom-0 -translate-x-1/2 flex flex-col items-center group z-10"
                        aria-label={`Jump to ${marker.label} at ${formatClock(marker.timeSec)}`}
                      >
                        <span className={`w-2.5 h-2.5 rounded-full ${style.dot} ring-2 ring-white`} />
                        <span className={`w-px flex-1 ${style.dot} opacity-45 group-hover:opacity-100`} />
                      </button>
                    );
                  })}

                {/* Playhead line */}
                <div
                  style={{ left: `${progressRatio * 100}%` }}
                  className="pointer-events-none absolute inset-y-0 w-[1.5px] bg-slate-900 z-10"
                />

                {hoverRatio !== null && !hoveredMarker && (
                  <>
                    <div
                      style={{ left: `${hoverRatio * 100}%` }}
                      className="pointer-events-none absolute inset-y-0 w-px bg-amber-600/70"
                    />
                    <div
                      style={{ left: `${Math.min(92, Math.max(8, hoverRatio * 100))}%` }}
                      className="pointer-events-none -translate-x-1/2 absolute -top-5 px-1.5 py-0.5 rounded bg-slate-900 text-white font-mono text-[10px] tabular-nums whitespace-nowrap"
                    >
                      {formatClock(hoverRatio * effectiveDuration)}
                    </div>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 px-1 mt-1">
                <div className="flex flex-wrap items-center gap-3">
                  {hasDualLanes ? (
                    <>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-xs bg-slate-800 inline-block" />
                        Caller
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-xs bg-amber-600 inline-block" />
                        SolarFix Agent
                      </span>
                    </>
                  ) : (
                    <span>{audioTrack === 'english' ? 'English Translated Replay' : 'Combined Audio'}</span>
                  )}
                  {hoveredMarker && (
                    <span className={`font-medium ${markerColor(hoveredMarker.kind).text}`}>
                      · {hoveredMarker.label} ({formatClock(hoveredMarker.timeSec)}) — {hoveredMarker.detail}
                    </span>
                  )}
                </div>
                <span className="font-mono tabular-nums text-slate-700">
                  {formatClock(currentTime)} / {formatClock(effectiveDuration)}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0" role="group" aria-label="Playback speed">
              {SPEED_OPTIONS.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => setPlaybackRate(rate)}
                  className={`h-7 px-2 rounded text-[11px] font-mono tabular-nums whitespace-nowrap shrink-0 transition-colors ${
                    playbackRate === rate
                      ? 'bg-slate-900 text-white font-semibold'
                      : 'text-slate-600 hover:bg-slate-200/70'
                  }`}
                >
                  {rate}×
                </button>
              ))}
            </div>
          </div>

          {audioLoadError && (
            <p className="text-xs text-red-600 inline-flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              {audioLoadError}
            </p>
          )}
        </div>
      )}

      {/* Post-Call Deliverables & Intelligence Action Row */}
      <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isAuditing}
            onClick={() => void onRunQaAudit(session.id)}
            className="h-8 px-3 rounded-lg bg-white border border-slate-200 hover:border-slate-400 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            {isAuditing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            )}
            {session.qaAudit ? 'Re-run Safety Audit' : 'Run NEC/IEC Safety Audit'}
          </button>

          <button
            type="button"
            disabled={isSendingSms}
            onClick={() => void onSendSmsRecap(session.id)}
            className="h-8 px-3 rounded-lg bg-white border border-slate-200 hover:border-slate-400 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            {isSendingSms ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
            ) : (
              <MessageSquare className="w-3.5 h-3.5 text-amber-600" />
            )}
            {session.smsRecap ? 'Resend SMS Recap' : 'Send Homeowner SMS'}
          </button>

          <button
            type="button"
            onClick={() => onOpenWarrantyReport(session)}
            className="h-8 px-3 rounded-lg bg-white border border-slate-200 hover:border-slate-400 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <FileText className="w-3.5 h-3.5 text-slate-600" />
            Warranty Report
          </button>

          <button
            type="button"
            onClick={() => exportSingleCallQaPdf(session, compliance)}
            className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <FileDown className="w-3.5 h-3.5 text-amber-400" />
            QA Audit PDF
          </button>
        </div>

        {actionError && (
          <p className="text-xs text-red-600 inline-flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            {actionError}
          </p>
        )}
      </div>

      {/* NEC / IEC Safety Compliance QA Audit Results */}
      {session.qaAudit && (
        <div className="pt-3 border-t border-slate-200 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-slate-900">NEC / IEC Safety Compliance Audit</span>
              <span className="text-slate-300">·</span>
              <span
                className={`font-mono font-bold tabular-nums ${
                  session.qaAudit.necIecCompliant ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {session.qaAudit.overallScore}/100
              </span>
              <span className="text-slate-300">·</span>
              <span className="text-slate-600 capitalize">
                Sentiment: {session.qaAudit.sentiment}
              </span>
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              Audited {session.qaAudit.auditedAt}
            </span>
          </div>
          <p className="text-xs text-slate-600">{session.qaAudit.summary}</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 pt-1">
            {session.qaAudit.checks.map((ch, idx) => (
              <div key={idx} className="flex items-start gap-2 text-xs">
                {ch.status === 'pass' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 mt-0.5 shrink-0" />
                ) : ch.status === 'warn' ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 mt-0.5 shrink-0" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 text-red-600 mt-0.5 shrink-0" />
                )}
                <div className="min-w-0">
                  <span className="font-semibold text-slate-800">{ch.rule}: </span>
                  <span className="text-slate-600">{ch.note}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Homeowner SMS Recap Deliverable Preview */}
      {session.smsRecap && (
        <div className="pt-3 border-t border-slate-200 space-y-1 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-900">
              Homeowner SMS Recap · {session.smsRecap.id}
            </span>
            <span className="font-mono text-[11px] text-slate-500">
              {redactPii ? maskPii(session.smsRecap.recipientPhone) : session.smsRecap.recipientPhone} ·{' '}
              {session.smsRecap.deliveryStatus === 'simulated'
                ? 'Simulated Demo'
                : session.smsRecap.deliveryStatus === 'failed'
                  ? 'Delivery Failed'
                  : session.smsRecap.deliveryStatus === 'delivered'
                    ? 'Twilio Delivered'
                    : session.smsRecap.deliveryStatus === 'queued'
                      ? 'Twilio Queued'
                      : 'Twilio Sent'}{' '}
              {session.smsRecap.sentAt} ({session.smsRecap.language})
            </span>
          </div>
          <p className="text-slate-800 leading-relaxed">
            {redactPii ? maskPii(session.smsRecap.message) : session.smsRecap.message}
          </p>
          {session.smsRecap.englishSummary && session.language.toUpperCase() !== 'EN' && (
            <p className="text-slate-500">EN Summary: {session.smsRecap.englishSummary}</p>
          )}
        </div>
      )}

      {/* Synced Clickable Transcript */}
      {timedTranscript.length > 0 && (
        <div className="pt-3 border-t border-slate-200 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-semibold text-slate-700">
              Synced Transcript ({audioTrack === 'english' ? 'English' : session.language}) — click any line to seek
            </span>
            <span className="font-mono tabular-nums">{timedTranscript.length} turns</span>
          </div>
          <div className="max-h-44 overflow-y-auto divide-y divide-slate-200/70 pr-1">
            {timedTranscript.map((turn, idx) => {
              const safeText = redactPii ? maskPii(turn.text) : turn.text;
              const isActive = idx === activeTurnIdx;
              return (
                <button
                  key={`${idx}-${turn.timestamp}`}
                  type="button"
                  onClick={() => seekToSeconds(turn.resolvedStart, true)}
                  className={`w-full text-left py-2 px-2 rounded-md flex items-baseline gap-3 text-xs transition-colors ${
                    isActive ? 'bg-amber-100/70' : 'hover:bg-slate-200/50'
                  }`}
                >
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0 w-12">
                    {formatClock(turn.resolvedStart)}
                  </span>
                  <span
                    className={`font-semibold shrink-0 w-14 ${
                      turn.role === 'caller'
                        ? 'text-slate-800'
                        : turn.role === 'agent'
                          ? 'text-amber-700'
                          : 'text-slate-500'
                    }`}
                  >
                    {turn.role === 'caller'
                      ? 'Caller'
                      : turn.role === 'agent'
                        ? 'SolarFix'
                        : 'Tool'}
                  </span>
                  <span className="text-slate-700 leading-relaxed min-w-0 flex-1">{safeText}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
