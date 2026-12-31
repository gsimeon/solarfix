import { useCallback, useEffect, useRef, useState } from 'react';
import { CallAudioRecorder } from '../lib/callAudioRecorder';
import { apiFetch, appendAuthQueryParam  } from '../lib/apiAuth';
import { LanguageCode, ToolExecutionLog } from '../shared/solarData';

export type VoiceCallStatus = 'idle' | 'connecting' | 'live' | 'error';

export interface TranscriptTurn {
  id: string;
  role: 'caller' | 'agent' | 'tool';
  text: string;
  timestamp: string;
  toolLog?: ToolExecutionLog;
  imageUrl?: string;
}

function pcmFloatTo16BitBase64(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}

export function useGeminiLiveVoice(onStateDirty?: () => void) {
  const [status, setStatus] = useState<VoiceCallStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [voiceName, setVoiceName] = useState('Zephyr');
  const [language, setLanguage] = useState<LanguageCode>('auto');
  const [transcript, setTranscript] = useState<TranscriptTurn[]>([]);
  const [durationSec, setDurationSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [isUploadingRecording, setIsUploadingRecording] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const videoElementRef = useRef<HTMLVideoElement | null>(null);
  const videoIntervalRef = useRef<number | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const isMutedRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const onStateDirtyRef = useRef(onStateDirty);
  const recorderRef = useRef<CallAudioRecorder>(new CallAudioRecorder());
  const callIdRef = useRef<string | null>(null);
  const transcriptRef = useRef<TranscriptTurn[]>([]);
  const hasUploadedRef = useRef(false);

  useEffect(() => {
    onStateDirtyRef.current = onStateDirty;
  }, [onStateDirty]);

  useEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  const stopAllPlayback = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // Ignore
      }
    }
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
  }, []);

  const stopCamera = useCallback(() => {
    if (videoIntervalRef.current) {
      window.clearInterval(videoIntervalRef.current);
      videoIntervalRef.current = null;
    }
    if (cameraStreamRef.current) {
      for (const t of cameraStreamRef.current.getTracks()) {
        t.stop();
      }
      cameraStreamRef.current = null;
    }
    if (videoElementRef.current) {
      videoElementRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: 640, height: 480 },
      });
      cameraStreamRef.current = stream;
      setCameraActive(true);

      if (videoElementRef.current) {
        videoElementRef.current.srcObject = stream;
        await videoElementRef.current.play();
      }

      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 480;
      const ctx = canvas.getContext('2d');

      if (videoIntervalRef.current) {
        window.clearInterval(videoIntervalRef.current);
      }
      // Stream at 1 FPS as required by Gemini Live video rules
      videoIntervalRef.current = window.setInterval(() => {
        if (
          !videoElementRef.current ||
          !ctx ||
          !wsRef.current ||
          wsRef.current.readyState !== WebSocket.OPEN
        ) {
          return;
        }
        ctx.drawImage(videoElementRef.current, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
        const base64 = dataUrl.split(',')[1];
        if (base64) {
          wsRef.current.send(JSON.stringify({ video: base64 }));
        }
      }, 1000);
    } catch {
      setErrorMessage('Camera unavailable — you can still upload or test a sample fault photo.');
      setCameraActive(false);
    }
  }, []);

  const sendVideoFrame = useCallback((base64Jpeg: string, previewUrl?: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const cleanBase64 = base64Jpeg.replace(/^data:image\/\w+;base64,/, '');
    wsRef.current.send(JSON.stringify({ video: cleanBase64 }));
    wsRef.current.send(
      JSON.stringify({
        text: 'I just shared an image of my solar inverter display. Can you read the fault code and tell me what to do?',
      })
    );
    setTranscript((prev) => [
      ...prev,
      {
        id: `caller-img-${Date.now()}`,
        role: 'caller',
        text: 'Shared inverter display photo for live multimodal inspection.',
        imageUrl: previewUrl,
        timestamp: new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      },
    ]);
  }, []);

  const playAudioChunk = useCallback((base64Pcm: string) => {
    const ctx = outputCtxRef.current;
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const float32 = base64Pcm16ToFloat32(base64Pcm);
    if (float32.length === 0) return;

    if (recorderRef.current.isActive()) {
      recorderRef.current.appendAgentPcm(float32, 24000);
    }

    let peak = 0;
    for (let i = 0; i < float32.length; i += 8) {
      const v = Math.abs(float32[i]);
      if (v > peak) peak = v;
    }
    setAudioLevel(Math.min(1, peak * 1.8));

    const buffer = ctx.createBuffer(1, float32.length, 24000);
    buffer.getChannelData(0).set(float32);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.02, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + buffer.duration;

    activeSourcesRef.current.add(source);
    source.onended = () => {
      activeSourcesRef.current.delete(source);
      if (activeSourcesRef.current.size === 0) {
        setAudioLevel(0);
      }
    };
  }, []);

  const appendTranscriptChunk = useCallback(
    (role: 'caller' | 'agent', textChunk: string) => {
      if (!textChunk) return;
      const nowLabel = new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });

      setTranscript((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.role === role && !last.imageUrl) {
          const updated = [...prev];
          updated[updated.length - 1] = {
            ...last,
            text: `${last.text}${textChunk}`,
          };
          return updated;
        }
        return [
          ...prev,
          {
            id: `${role}-${Date.now()}-${Math.random()}`,
            role,
            text: textChunk.trimStart(),
            timestamp: nowLabel,
          },
        ];
      });
    },
    []
  );

  const cleanupResources = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    stopAllPlayback();
    stopCamera();
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      void inputCtxRef.current.close();
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      void outputCtxRef.current.close();
      outputCtxRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setAudioLevel(0);
  }, [stopAllPlayback, stopCamera]);

  const uploadRecordingIfAny = useCallback(async () => {
    if (hasUploadedRef.current) return;
    const activeCallId = callIdRef.current;
    const artifact = recorderRef.current.finalize();
    if (!activeCallId || !artifact) return;

    hasUploadedRef.current = true;
    const transcriptSnapshot = transcriptRef.current.map((t) => ({
      role: t.role,
      text: t.text,
      timestamp: t.timestamp,
    }));

    setIsUploadingRecording(true);
    try {
      const res = await apiFetch(`/api/recordings/${encodeURIComponent(activeCallId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: artifact.wavBase64,
          durationSec: artifact.durationSec,
          waveformPeaks: artifact.waveformPeaks,
          callerPeaks: artifact.callerPeaks,
          agentPeaks: artifact.agentPeaks,
          transcript: transcriptSnapshot,
        }),
      });
      if (res.ok) {
        onStateDirtyRef.current?.();
      }
    } catch {
      // Non-fatal; call ended cleanly even if upload failed
    } finally {
      setIsUploadingRecording(false);
    }
  }, []);

  const endCall = useCallback(() => {
    void uploadRecordingIfAny();
    cleanupResources();
    setStatus('idle');
  }, [cleanupResources, uploadRecordingIfAny]);

  const startCall = useCallback(
    async (opts?: { voice?: string; language?: LanguageCode; tenantId?: string }) => {
      const chosenVoice = opts?.voice || voiceName;
      const chosenLang = opts?.language || language;
      const chosenTenant = opts?.tenantId || 'EPC-ALL';

      cleanupResources();
      callIdRef.current = null;
      hasUploadedRef.current = false;
      setErrorMessage(null);
      setStatus('connecting');
      setDurationSec(0);
      setTranscript([]);

      try {
        const inputCtx = new AudioContext({ sampleRate: 16000 });
        const outputCtx = new AudioContext({ sampleRate: 24000 });
        inputCtxRef.current = inputCtx;
        outputCtxRef.current = outputCtx;
        nextStartTimeRef.current = outputCtx.currentTime;

        let micStream: MediaStream | null = null;
        try {
          micStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          });
          mediaStreamRef.current = micStream;
        } catch {
          setErrorMessage(
            'Microphone access unavailable — connected in listen + quick-prompt mode.'
          );
        }

        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(
          appendAuthQueryParam(
            `${wsProto}//${window.location.host}/live?voice=${encodeURIComponent(chosenVoice)}&language=${encodeURIComponent(chosenLang)}&tenantId=${encodeURIComponent(chosenTenant)}`
          )
        );
        wsRef.current = ws;

        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data) as {
            ready?: boolean;
            callId?: string;
            audio?: string;
            inputTranscript?: string;
            outputTranscript?: string;
            interrupted?: boolean;
            toolEvent?: ToolExecutionLog;
            error?: string;
            sessionClosed?: boolean;
          };

          if (msg.ready) {
            callIdRef.current = msg.callId || null;
            hasUploadedRef.current = false;
            recorderRef.current.start();
            setStatus('live');
            timerRef.current = window.setInterval(() => {
              setDurationSec((d) => d + 1);
            }, 1000);

            if (micStream && inputCtxRef.current) {
              const source = inputCtxRef.current.createMediaStreamSource(micStream);
              const processor = inputCtxRef.current.createScriptProcessor(4096, 1, 1);
              processorRef.current = processor;
              source.connect(processor);
              processor.connect(inputCtxRef.current.destination);

              processor.onaudioprocess = (audioEvent) => {
                if (isMutedRef.current || ws.readyState !== WebSocket.OPEN) return;
                const channel = audioEvent.inputBuffer.getChannelData(0);
                if (recorderRef.current.isActive()) {
                  recorderRef.current.appendCallerPcm(channel, 16000);
                }
                let rms = 0;
                for (let i = 0; i < channel.length; i += 16) {
                  rms += channel[i] * channel[i];
                }
                const level = Math.sqrt(rms / (channel.length / 16));
                if (activeSourcesRef.current.size === 0) {
                  setAudioLevel(Math.min(1, level * 5));
                }
                ws.send(JSON.stringify({ audio: pcmFloatTo16BitBase64(channel) }));
              };
            }
          }

          if (msg.audio) playAudioChunk(msg.audio);
          if (msg.interrupted) stopAllPlayback();
          if (msg.inputTranscript) appendTranscriptChunk('caller', msg.inputTranscript);
          if (msg.outputTranscript) appendTranscriptChunk('agent', msg.outputTranscript);
          if (msg.toolEvent) {
            const toolLog = msg.toolEvent;
            setTranscript((prev) => [
              ...prev,
              {
                id: toolLog.id,
                role: 'tool',
                text: toolLog.resultSummary,
                timestamp: toolLog.timestamp,
                toolLog,
              },
            ]);
            onStateDirtyRef.current?.();
          }
          if (msg.error) {
            setErrorMessage(msg.error);
            setStatus('error');
            cleanupResources();
          }
          if (msg.sessionClosed) {
            void uploadRecordingIfAny();
            setStatus('idle');
            cleanupResources();
          }
        };

        ws.onerror = () => {
          setErrorMessage('WebSocket connection to SolarFix Live failed.');
          setStatus('error');
          cleanupResources();
        };
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to start voice session.');
        setStatus('error');
        cleanupResources();
      }
    },
    [
      appendTranscriptChunk,
      cleanupResources,
      language,
      playAudioChunk,
      stopAllPlayback,
      uploadRecordingIfAny,
      voiceName,
    ]
  );

  const sendCallerText = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    setTranscript((prev) => [
      ...prev,
      {
        id: `caller-text-${Date.now()}`,
        role: 'caller',
        text: trimmed,
        timestamp: new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      },
    ]);
    wsRef.current.send(JSON.stringify({ text: trimmed }));
  }, []);

  useEffect(() => {
    return () => cleanupResources();
  }, [cleanupResources]);

  return {
    status,
    errorMessage,
    isMuted,
    setIsMuted,
    cameraActive,
    startCamera,
    stopCamera,
    videoElementRef,
    sendVideoFrame,
    voiceName,
    setVoiceName,
    language,
    setLanguage,
    transcript,
    durationSec,
    audioLevel,
    isUploadingRecording,
    startCall,
    endCall,
    sendCallerText,
  };
}
